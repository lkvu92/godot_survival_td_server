const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execFileAsync=promisify(execFile);

function percentile(values,p){
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*p)-1)]||0;
}
function quote(value){return `'${String(value).replaceAll("'","''")}'`;}

async function runFinishStorm({accounts,sql,pg,nk,dir,port,suffix,awaitSidecar}){
  assert.equal(accounts.length,1000);
  const godotReport=process.argv.includes('--storm-godot-report');
  const realistic=process.argv.includes('--storm-realistic');
  const retry=process.argv.includes('--storm-retry');
  const report=godotReport?JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../../output/c308-soak-report.json'),'utf8')).report:{schema_version:4,result:'loss',elapsed_ms:1000,claimed_damage:10,
    player_hp_end:0,boss_hp_end:53097815,basic_attacks:1,
    damage_buckets:[[0,1,0,10]],hero_casts:[],talisman_casts:[]};
  const hero=`{"heroes":[{"hero_id":"hero_1","owned":true,"level":99,"current_attribute":{"hp":10000,"atk":${godotReport?50000:1000},"def":100}}]}`;
  const inventory='{"items":[{"item_id":"talisman_1","instance_id":"c308-fixture-talisman","is_equipped":true,"quantity":1,"level":5,"durability":100,"current_stats":{"atk":12}}]}';
  fs.copyFileSync(path.join(__dirname,'c308_finish_http_sidecar.cjs'),path.join(dir,'c308_finish_http_sidecar.cjs'));
  for(let offset=0;offset<accounts.length;offset+=100){
    const batch=accounts.slice(offset,offset+100);
    const rows=(collection,key,value)=>batch.map(({uid})=>
      `(${quote(uid)},${quote(collection)},${quote(key)},${quote(value)}::jsonb,'fixture')`).join(',');
    sql(`INSERT INTO storage(user_id,collection,key,value,version) VALUES ${rows('player_heroes','s001:g1:states',hero)}`);
    sql(`INSERT INTO storage(user_id,collection,key,value,version) VALUES ${rows('player_inventory','s001:g1:items',inventory)}`);
  }
  sql(`UPDATE thien_dao_boss_instances SET hp=100000000,max_hp=100000000,
    regen_hp_per_second=0,hp_version=hp_version+1 WHERE server_id='s001'`);
  const build=`(SELECT snapshot->'arena_build' FROM log_economy.thien_dao_fight
    WHERE server_id='s001' AND jsonb_array_length(snapshot->'equipped_items')=1
    ORDER BY started_at LIMIT 1)`;
  assert.equal(sql(`SELECT jsonb_typeof(${build})`),'object');
  if(godotReport){
    report.result='timeout';
    report.player_hp_end=Math.round(Number(sql(`SELECT ${build}->'attributes'->>'hp'`)));
    report.boss_hp_end=53097825-report.claimed_damage;
  }
  const summary=[];
  const max=Number(process.argv.find((arg)=>arg.startsWith('--storm-max='))?.split('=')[1]||1000);
  const only=process.argv.find((arg)=>arg.startsWith('--storm-only='))?.split('=')[1]||'';
  for(const [label,count,offset] of [['finish_100',100,0],['finish_300',300,0],['finish_1000',1000,0],['killing_200',200,800]]){
    if(count>max||(only&&label!==only))continue;
    if(label==='killing_200')sql(`UPDATE thien_dao_boss_instances SET hp=500,hp_version=hp_version+1 WHERE server_id='s001'`);
    const selected=accounts.slice(offset,offset+count);
    for(let authOffset=0;authOffset<selected.length;authOffset+=100){
      await Promise.all(selected.slice(authOffset,authOffset+100).map(async(account)=>{
        const index=accounts.indexOf(account);
        const response=await fetch(`http://127.0.0.1:${port}/v2/account/authenticate/custom?create=false`,{
          method:'POST',headers:{Authorization:'Basic '+Buffer.from('defaultkey:').toString('base64'),
            'Content-Type':'application/json'},body:JSON.stringify({id:`c308-load-${suffix}-${index}`})});
        assert.equal(response.status,200,`refresh load token ${index}`);
        account.token=(await response.json()).token;
      }));
    }
    const fights=[];
    for(let batchStart=0;batchStart<selected.length;batchStart+=100){
      const batch=selected.slice(batchStart,batchStart+100);
      const tuples=batch.map(({uid},i)=>`(${quote(uid)}::uuid,${batchStart+i+offset})`).join(',');
      const result=sql(`SELECT a.uid,(public.thien_dao_admit_fight_built(a.uid,'s001',1,
        'season_1','hero_1','${label}_'||a.i,3,56961983,${build}))->>'fight_id'
        FROM (VALUES ${tuples}) a(uid,i) ORDER BY a.i`);
      const ids=result.split('\n').filter(Boolean).map((line)=>line.split('|'));
      assert.equal(ids.length,batch.length,`admission ${label}`);
      for(let i=0;i<ids.length;i++){
        assert.match(ids[i][1]||'',/^[0-9a-f-]{36}$/,`admission ${label} ${batchStart+i}: ${result.slice(0,500)}`);
        fights.push({account:batch[i],fightId:ids[i][1]});
      }
    }
    if(godotReport)sql(`UPDATE log_economy.thien_dao_fight SET
      started_at=clock_timestamp()-interval '180 seconds',
      expires_at=clock_timestamp()+interval '30 seconds'
      WHERE request_id ~ '^${label}_[0-9]+$'`);
    const before={hp:Number(sql("SELECT hp FROM thien_dao_boss_instances WHERE server_id='s001'")),
      wal:sql('SELECT pg_current_wal_lsn()'),
      receiptBytes:Number(sql('SELECT COALESCE(sum(pg_column_size(r)),0) FROM log_economy.thien_dao_damage_receipt r'))};
    const lockSamples=[];const statsSamples=[];
    let sampling=true;
    const sampler=(async()=>{
      while(sampling){
        try{
          const [activity,stats]=await Promise.all([
            execFileAsync('docker',['exec',pg,'psql','-At','-U','postgres','-d','nakama','-c',
              "SELECT count(*) FROM pg_stat_activity WHERE datname='nakama' AND wait_event_type='Lock'"],{timeout:5000}),
            execFileAsync('docker',['stats','--no-stream','--format','{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}',nk,pg],{timeout:5000})]);
          lockSamples.push(Number(activity.stdout.trim()));
          statsSamples.push(stats.stdout.trim());
        }catch(_error){}
        await new Promise((resolve)=>setTimeout(resolve,100));
      }
    })();
    const requests=fights.map(({account,fightId},index)=>({token:account.token,
      launch_ms:realistic?Math.floor(index*15000/count):0,
      payload:{server_id:'s001',generation:1,app_version:'1.0.0',config_version:1,
        fight_id:fightId,sequence:1,request_id:fightId,report}}));
    fs.writeFileSync(path.join(dir,'storm_requests.json'),JSON.stringify(requests));
    const responsePath=path.join(dir,'storm_responses.json');
    if(fs.existsSync(responsePath))fs.unlinkSync(responsePath);
    const startedAtMs=Date.now();
    await execFileAsync('docker',['run','-d','--rm','--name',`c308-storm-http-${suffix}-${label}`,
      '--network',`c308-match-net-${suffix}`,'-v',`${dir}:/load`,
      'node:22-alpine','node','/load/c308_finish_http_sidecar.cjs',nk],{timeout:30000});
    const measured=await awaitSidecar('storm_responses',120000);
    const responses=measured.responses;
    const elapsedMs=measured.elapsed_ms;
    sampling=false;await sampler;
    const initialErrors=responses.filter((item)=>item.http!==200||item.result?.success!==true);
    const after={hp:Number(sql("SELECT hp FROM thien_dao_boss_instances WHERE server_id='s001'")),
      walBytes:Number(sql(`SELECT pg_wal_lsn_diff(pg_current_wal_lsn(),'${before.wal}')`)),
      receiptBytes:Number(sql('SELECT COALESCE(sum(pg_column_size(r)),0) FROM log_economy.thien_dao_damage_receipt r')),
      hpVersion:Number(sql("SELECT hp_version FROM thien_dao_boss_instances WHERE server_id='s001'"))};
    let retryRecovered=0;
    if(retry){
      const lost=responses.map((item,index)=>item.http===0?index:-1).filter((index)=>index>=0);
      if(lost.length){
        const receiptCount=()=>Number(sql(`SELECT count(*) FROM log_economy.thien_dao_damage_receipt r
          JOIN log_economy.thien_dao_fight f ON f.fight_id=r.fight_id
          WHERE f.request_id ~ '^${label}_[0-9]+$'`));
        for(let attempt=0;attempt<120&&receiptCount()<count;attempt++)
          await new Promise((resolve)=>setTimeout(resolve,250));
        assert.equal(receiptCount(),count,`${label} receipts before transport retry`);
        const hpBeforeRetry=Number(sql("SELECT hp FROM thien_dao_boss_instances WHERE server_id='s001'"));
        fs.writeFileSync(path.join(dir,'storm_requests.json'),JSON.stringify(lost.map((index)=>
          ({...requests[index],launch_ms:0}))));
        fs.unlinkSync(responsePath);
        await execFileAsync('docker',['run','-d','--rm','--name',`c308-storm-http-${suffix}-${label}-retry`,
          '--network',`c308-match-net-${suffix}`,'-v',`${dir}:/load`,
          'node:22-alpine','node','/load/c308_finish_http_sidecar.cjs',nk],{timeout:30000});
        const repeated=(await awaitSidecar('storm_responses',30000)).responses;
        assert.equal(repeated.length,lost.length);
        for(let i=0;i<lost.length;i++){
          if(repeated[i].http===200&&repeated[i].result?.success===true)retryRecovered++;
          responses[lost[i]]=repeated[i];
        }
        assert.equal(Number(sql("SELECT hp FROM thien_dao_boss_instances WHERE server_id='s001'")),hpBeforeRetry,
          `${label} retry applied damage twice`);
        assert.equal(receiptCount(),count,`${label} retry duplicated receipt`);
      }
    }
    const errors=responses.filter((item)=>item.http!==200||item.result?.success!==true);
    const applied=responses.reduce((sum,item)=>sum+Number(item.result?.applied_global_damage||0),0);
    const dbApplied=Number(sql(`SELECT COALESCE(sum(r.applied_global_damage),0)
      FROM log_economy.thien_dao_damage_receipt r
      JOIN log_economy.thien_dao_fight f ON f.fight_id=r.fight_id
      WHERE f.request_id ~ '^${label}_[0-9]+$'`));
    const row={label,count,started_at_ms:startedAtMs,elapsed_ms:Math.round(elapsedMs),p50_ms:Math.round(percentile(responses.map((r)=>r.ms),.5)),
      p95_ms:Math.round(percentile(responses.map((r)=>r.ms),.95)),p99_ms:Math.round(percentile(responses.map((r)=>r.ms),.99)),
      http_500:responses.filter((r)=>r.http>=500).length,initial_errors:initialErrors.length,
      retry_recovered:retryRecovered,errors:errors.length,error_samples:errors.slice(0,5),
      max_lock_waiters:Math.max(0,...lockSamples),lock_samples:lockSamples.length,
      wal_bytes:after.walBytes,receipt_bytes:after.receiptBytes-before.receiptBytes,
      applied,db_applied:dbApplied,hp_before:before.hp,hp_after:after.hp,stats_samples:statsSamples};
    summary.push(row);
    fs.writeFileSync(path.join(dir,'storm_progress.json'),JSON.stringify(summary,null,2));
    if(errors.length){
      const [nakamaLogs,postgresLogs]=await Promise.all([
        execFileAsync('docker',['logs','--tail','120',nk],{timeout:10000}),
        execFileAsync('docker',['logs','--tail','160',pg],{timeout:10000})]);
      row.nakama_log_tail=nakamaLogs.stdout.slice(-12000);
      row.postgres_log_tail=(postgresLogs.stdout+'\n'+postgresLogs.stderr).slice(-20000);
      const diagnostic=path.resolve(__dirname,'../../docs/reports/C308_FINISH_STORM_FAILURE.json');
      fs.writeFileSync(diagnostic,JSON.stringify({at:new Date().toISOString(),summary},null,2)+'\n');
      console.error(`C308 finish storm failure report: ${diagnostic}`);
    }
    assert.equal(row.http_500,0,`${label} HTTP 500`);
    assert.equal(row.errors,0,`${label} errors: ${JSON.stringify(row.error_samples)}`);
    assert.equal(applied,dbApplied,`${label} receipt damage`);
    if(label==='killing_200'){
      assert.equal(after.hp,0);
      assert.ok(applied<=before.hp);
      assert.equal(sql("SELECT count(*) FROM log_economy.thien_dao_outbox WHERE server_id='s001' AND event_type='boss_passed'"),'1');
      assert.equal(sql("SELECT count(*) FROM thien_dao_boss_instances WHERE server_id='s001' AND status='passed' AND finisher_id IS NOT NULL"),'1');
    }else assert.equal(before.hp-after.hp,applied,`${label} HP accounting`);
    console.log(`C308 ${label}: ${row.p50_ms}/${row.p95_ms}/${row.p99_ms} ms p50/p95/p99, `+
      `${row.wal_bytes} WAL bytes, ${row.receipt_bytes} receipt bytes, max lock waiters ${row.max_lock_waiters}`);
  }
  const target={hp_version:Number(sql("SELECT hp_version FROM thien_dao_boss_instances WHERE server_id='s001'"))};
  fs.writeFileSync(path.join(dir,'storm_target.json'),JSON.stringify(target));
  const fanout=await awaitSidecar('storm_final',60000);
  assert.equal(fanout.received,1000);
  fanout.end_to_end_ms=fanout.received_at_ms-summary[summary.length-1].started_at_ms;
  const result={at:new Date().toISOString(),environment:'isolated Docker Nakama 3.24.2/PostgreSQL 16',
    mode:realistic?'realistic_15s':'extreme_simultaneous',retry_enabled:retry,
    subscribers:1000,report_bytes:Buffer.byteLength(JSON.stringify(report)),summary,fanout,
    acceptance:{p95_budget_ms:realistic?2000:null,write_timeout_ms:process.argv.includes('--storm-write-timeout=30000')?30000:10000,
      experimental_fast_lease:process.argv.includes('--storm-fast-lease'),
      data_integrity_pass:true,
      latency_pass:!realistic||summary.every((row)=>row.p95_ms<=2000),
      default_transport_pass:!process.argv.includes('--storm-write-timeout=30000')}};
  result.acceptance.overall_pass=result.acceptance.data_integrity_pass&&
    result.acceptance.latency_pass&&result.acceptance.default_transport_pass&&
    !result.acceptance.experimental_fast_lease;
  return result;
}
module.exports={runFinishStorm};
