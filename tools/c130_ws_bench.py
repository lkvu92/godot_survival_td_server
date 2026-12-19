"""Run only against disposable c130pg and loopback Nakama. Python 3.11+, aiohttp."""
import asyncio, aiohttp, json, sys, subprocess, time, uuid, random
from collections import defaultdict, Counter
from time import perf_counter as clock

if subprocess.check_output(['docker','port','c130nk','7350/tcp']).strip()!=b'127.0.0.1:47358':
    raise SystemExit('Start the isolated lab first')
n, rounds = map(int, sys.argv[1:3])
period = float(sys.argv[3])
mixed = "--mixed" in sys.argv
if mixed and (period != 3 or rounds != 10):
    raise SystemExit("Use 10 rounds of 3s for the mixed scenario")
tag = uuid.uuid4().hex[:12]
url = 'http://127.0.0.1:47358'
stats = defaultdict(list)
errors = Counter()
gate = asyncio.Event()
ready = 0

def sql(statement):
    return subprocess.check_output(['docker','exec','-i','c130pg','psql','-XqAt','-v','ON_ERROR_STOP=1','-U','nakama'],input=statement.encode()).decode().strip()

async def auth(i):
    async with limit, session.post(url+'/v2/account/authenticate/custom?create=true',
            auth=aiohttp.BasicAuth('defaultkey',''),json={'id':tag+'_'+str(i)}) as r:
        return (await r.json())['token']

async def fight(i,token):
    global ready
    phase='connect'
    reader=None
    ws=None
    try:
        async with limit:
            ws=await session.ws_connect(url+'/ws?lang=en&status=false&format=json&token='+token)
            # aiohttp services WebSocket PINGs only while reading, even when idle.
            replies=asyncio.Queue()
            async def listen():
                async for msg in ws:
                    if msg.type==aiohttp.WSMsgType.TEXT:
                        await replies.put(json.loads(msg.data))
            reader=asyncio.create_task(listen())
            async def call(name,body):
                start=clock()
                await ws.send_json({'cid':'1','rpc':{'id':name,'payload':json.dumps(body)}})
                reply=await asyncio.wait_for(replies.get(),6)
                if 'rpc' not in reply: raise ValueError(str(reply)[:130])
                result=json.loads(reply['rpc']['payload'])
                if not result.get('success'): raise ValueError(str(result)[:160])
                stats[phase].append((clock()-start)*1000)
                return result
            phase='prepare'
            body={'run_id':tag,'mode':'campaign'}
            p=(await call('prepare_combat_items',body))['pouch']
            assert p['version']==2
        ready+=1
        await gate.wait()
        body.update(current=p['current'],events=[],close=False)
        offset=random.Random(i).random()*period
        schedule=range(rounds)
        if mixed:
            # Synthetic, not measured player behavior. 50% idle, 40% occasional, 10% sustained.
            if i%10 < 5:
                schedule=[]
            elif i%10 < 9:
                schedule=[i//10%4,5+i//10%4]
        for k in schedule:
            phase='batch'
            await asyncio.sleep(max(0,epoch+offset+k*period-clock()))
            for item in (['healing_elixir','shield_elixir'] if k%5==0 else ['attack_talisman','defense_talisman','critical_talisman','slow_talisman'][(k%5)-1:(k%5)]):
                body['current'][item]-=1
                body['events'].append(dict(seq=len(body['events'])+1,item_id=item,t_ms=int(k*period*3000)))
            await call('settle_combat_items',body)
        if schedule: stats['end'].append(clock()-epoch)
        phase='close'
        await asyncio.sleep(max(0,epoch+rounds*period+offset-clock()))
        body['close']=True
        result=await call('settle_combat_items',body)
        assert {r['item_id']:r['quantity'] for r in result['inventory']}==body['current']

    except Exception as e:
        errors[phase+':'+repr(e)[:180]]+=1

    finally:
        if ws is not None:
            await ws.close()
        if reader is not None:
            await asyncio.gather(reader,return_exceptions=True)

async def main():
    global session,limit,epoch
    limit=asyncio.Semaphore(24)
    async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=0)) as session:
        tokens=await asyncio.gather(*(auth(i) for i in range(n)))
        print('auth',len(tokens),flush=True)
        print(sql(f"""
        CREATE TEMP TABLE cohort AS SELECT id FROM users WHERE custom_id LIKE '{tag}%';
        INSERT INTO storage(collection,key,user_id,value,version)
        SELECT c,k,id,v,md5(v::text) FROM cohort CROSS JOIN (VALUES
        ('player_profiles','main','{{"resources":{{"gold":100}}}}'::jsonb),
        ('player_stage_runs','active','{{"run_id":"{tag}","status":"active","combat_items_protocol":1,"expires_at_ms":{int(time.time()*1000)+7200000}}}'::jsonb),
        ('player_inventory','items',(SELECT jsonb_build_object('items',jsonb_agg(jsonb_build_object('item_id',id,'quantity',100))) FROM game_items WHERE attributes->'effect'->>'context'='combat'))
        ) x(c,k,v);
        SELECT count(log_economy.import_profile_resources(user_id,'legacy','main',version)) FROM storage JOIN cohort ON user_id=id WHERE collection='player_profiles';
        UPDATE log_economy.resource_profile_scope SET projection_guard_enabled=true WHERE user_id IN (SELECT id FROM cohort);
        """),flush=True)
        tasks=[asyncio.create_task(fight(i,t)) for i,t in enumerate(tokens)]
        while ready+sum(t.done() for t in tasks)<n: await asyncio.sleep(.1)
        print('ready',ready,flush=True)
        epoch=clock()
        gate.set()
        await asyncio.gather(*tasks)
    duration=max(stats.pop('end',[0]))
    report=dict(mixed=mixed,ccu=n,ready=ready,rounds=rounds,period=period,seconds=duration,errors=dict(errors.most_common(5)),failed=sum(errors.values()))
    for key,values in stats.items():
        values.sort()
        report[key]=dict(count=len(values),**{f'p{q}':round(values[int(len(values)*q/100)],2) for q in [50,95,99]})
    # Reconcile only this cohort. Even a timed-out connection must preserve the ledger.
    report['inventory_drift']=int(sql(f"""
        SELECT count(*) FROM log_economy.resource_balance b JOIN storage s USING(user_id)
        JOIN users u ON u.id=b.user_id WHERE u.custom_id LIKE '{tag}%' AND s.collection='player_inventory'
        AND b.asset_type='item' AND b.balance IS DISTINCT FROM
        (SELECT (i->>'quantity')::int FROM jsonb_array_elements(s.value->'items') i WHERE i->>'item_id'=asset_id)
    """))
    print(json.dumps(report),flush=True)
    if errors or report['inventory_drift']: sys.exit(1)

asyncio.run(main())
