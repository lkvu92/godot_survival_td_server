"""Isolated Nakama hook coverage smoke. Requires Docker and websocket-client."""
import argparse
from contextlib import nullcontext
from concurrent.futures import ThreadPoolExecutor
import base64
from datetime import datetime,timedelta
import json
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid
from pathlib import Path

import websocket

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'infra/tests'))
from c309_windows import aggregate

MODULE = """
function beforeRpc(ctx,logger,nk,msg){logger.info("C309_RPC_HOOK");return msg;}
function beforePing(ctx,logger,nk,msg){logger.info("C309_PING_HOOK");return msg;}
function afterPing(ctx,logger,nk,msg){logger.info("C309_AFTER_PING");}
function echo(ctx,logger,nk,payload){
 return withRpcDiagnostics("thien_dao_subscribe",function(){return ctx.sessionId ? "ws" : "http";})(ctx,logger,nk,payload);
}
function other(ctx,logger,nk,payload){return ctx.sessionId ? "ws" : "http";}
function sendFixture(ctx,logger,nk,payload){
 nk.notificationSend(ctx.userId,"c309",{sequence:Number(payload)},309,null,true);
 return "sent";
}
function InitModule(ctx,logger,nk,init){
 init.registerRpc("c309_notify",sendFixture);
 init.registerRtBefore("Rpc",beforeRpc);
 init.registerRtBefore("Ping",beforePing);
 init.registerRtAfter("Ping",afterPing);
 init.registerRpc("thien_dao_subscribe",echo);
 init.registerRpc("thien_dao_unsubscribe",other);
 init.registerRpc("thien_dao_announcement_subscribe",other);
 init.registerRpc("thien_dao_announcement_unsubscribe",other);
}
"""


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=90).strip()


def resources(app):
    raw=docker("exec",app,"sh","-ec",
        "ls /proc/1/fd | wc -l; grep '^VmRSS:' /proc/1/status; cat /proc/1/net/tcp /proc/1/net/tcp6")
    fd,rss,*lines=raw.splitlines()
    queues=[]
    for line in lines:
        fields=line.split()
        if fields[3]=="01" and int(fields[1].split(":")[-1],16)==7350:
            queues.append(int(fields[4].split(":")[0],16))
    return dict(fd=int(fd),rss_kib=int(rss.split()[1]),established=len(queues),tcp_tx_bytes=sum(queues))


def reconnect_probe(app,host,connect,opener,token,single):
    headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"}
    def notify(seq):
        request=urllib.request.Request("http://"+host+"/v2/rpc/c309_notify",
            json.dumps(str(seq)).encode(),headers)
        with opener.open(request,timeout=5) as response:
            assert json.load(response)["payload"]=="sent"

    def settled(expected):
        for _ in range(15):
            sample=resources(app)
            if sample["established"]==expected and sample["tcp_tx_bytes"]==0:
                return sample
            time.sleep(.1)
        raise AssertionError(sample)

    baseline=settled(0)
    notify(0)
    samples=[]
    handshake=[]
    ids={}
    for i in range(1,31):
        started=time.perf_counter()
        ws=connect()
        handshake.append(round((time.perf_counter()-started)*1000,3))
        try:
            notify(i)
            event=json.loads(ws.recv())["notifications"]["notifications"]
            assert len(event)==1 and json.loads(event[0]["content"])["sequence"]==i
            assert event[0]["id"] not in ids
            ids[event[0]["id"]]=i
            if i in (1,10,20,30):
                samples.append(dict(cycle=i,connected=settled(1)))
        finally:
            if i%2:
                ws.shutdown()
            else:
                ws.close()
        if i in (1,10,20,30):
            samples[-1]["closed"]=settled(0)

    request=urllib.request.Request("http://"+host+"/v2/notification?limit=50",headers=headers)
    with opener.open(request,timeout=5) as response:
        records=json.load(response)["notifications"]
    assert sorted(json.loads(n["content"])["sequence"] for n in records)==list(range(31))
    persisted={n["id"]:json.loads(n["content"])["sequence"] for n in records}
    assert len(persisted)==31 and {k:v for k,v in persisted.items() if v!=0}==ids
    time.sleep(5)
    idle=settled(0)
    return dict(single_socket=single,baseline=baseline,idle_5s=idle,samples=samples,handshake_ms=handshake,
                received_live=len(ids),persisted=len(records),offline_recovered=1)


def prometheus(opener,url):
    wanted={"go_memstats_heap_alloc_bytes","go_gc_duration_seconds_count","go_goroutines",
            "nakama_sessions","nakama_socket_ws_closed","nakama_socket_ws_opened"}
    values={}
    with opener.open(url,timeout=3) as response:
        for raw in response:
            fields=raw.decode().split()
            if not fields:
                continue
            name=fields[0].split("{")[0]
            if name in wanted:
                values[name]=int(float(fields[1]))
    if values.keys()!=wanted:
        raise ValueError("Missing runtime metrics")
    return values


def sustained(app,host,connect,opener,token,seconds,checkpoint):
    port=docker("port",app,"9100/tcp").split(":")[-1]
    metrics="http://127.0.0.1:"+str(int(port))+"/metrics"
    headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"}
    samples=[]
    latencies=[]
    received=set()
    ws=connect()
    start=time.perf_counter()
    try:
        for tick in range(seconds//5+1):
            time.sleep(max(0,start+tick*5-time.perf_counter()))
            cid=str(tick+1)
            before=time.perf_counter()
            ws.send(json.dumps({"cid":cid,"rpc":{"id":"thien_dao_subscribe","payload":"{}"}}))
            reply=json.loads(ws.recv())
            assert reply["cid"]==cid and reply["rpc"]["payload"]=="ws"
            latencies.append(round(1000*(time.perf_counter()-before),3))
            if tick%3==0:
                seq=100+tick
                req=urllib.request.Request("http://"+host+"/v2/rpc/c309_notify",json.dumps(str(seq)).encode(),headers)
                with opener.open(req,timeout=5) as response:
                    assert json.load(response)["payload"]=="sent"
                event,=json.loads(ws.recv())["notifications"]["notifications"]
                assert json.loads(event["content"])["sequence"]==seq and event["id"] not in received
                received.add(event["id"])
                sample=resources(app)
                assert sample["established"]==1
                samples.append(dict(elapsed_s=round(time.perf_counter()-start,2),**sample,metrics=prometheus(opener,metrics)))
                if checkpoint:
                    checkpoint("sample",sample=samples[-1],rpc_count=len(latencies),
                               rpc_ms=latencies[-3:] if tick else latencies[:],received=len(received))
                if tick%12==0:
                    print(app[-8:],samples[-1],flush=True)
    finally:
        ws.close()
    time.sleep(5)
    idle=resources(app)
    idle["metrics"]=prometheus(opener,metrics)
    assert idle["established"]==0
    return dict(samples=samples,rpc_ms=latencies,received=len(received),idle_5s=idle)


def run(folder, single=False, probe=False, seconds=0, checkpoint=None, ingress=None, recovery=False):
    net = "c309-" + uuid.uuid4().hex
    db, app = net+"-db", net+"-app"
    image = "heroiclabs/nakama:3.24.2"
    addr = ["--database.address", "postgres@"+db+":5432/nakama"]
    build=(Path(__file__).resolve().parents[1]/"nakama/data/build/index.js").read_text(encoding="utf8")
    functions=[]
    for name in ("rpcWindow","withRpcDiagnostics"):
        pos=build.index("function "+name+"(")
        functions.append(build[pos:build.index("\n}",pos)+2])
    module = MODULE
    if recovery:
        # Retain the compiled handlers but limit the isolated runtime to fixture registrations.
        if build.count("function InitModule(") != 1:
            raise RuntimeError("Review runtime entrypoint")
        functions = [build.replace("function InitModule(", "function originalInitModule(")]
        # Only the initial table DDL is needed, not the finance transfer functions.
        link_start = build.index("nk.sqlExec(", build.index("function createAccountLinkTables("))
        link_end = build.index(");", build.index("`",build.index("`",link_start)+1))+2
        functions.append("function fixtureLinkTables(nk){"+build[link_start:link_end]+"}")
        registry = build.index("nk.sqlExec(", build.index("function createServerRegistryTables("))
        registry_end = build.index(");", build.index("`",build.index("`",registry)+1))+2
        tasks = build.index("CREATE TABLE IF NOT EXISTS account_link_server_tasks(")
        functions.append("function fixtureRegistry(nk){"+build[registry:registry_end]+
                         "nk.sqlExec(`"+build[tasks:build.index(";",tasks)]+"`,[]);}")
        module = module.replace('init.registerRpc("c309_notify",sendFixture);', """
 createSingleLoginTable(nk);
 fixtureLinkTables(nk);
 createAccountIdentityTables(nk);
 init.registerBeforeAuthenticateCustom(identityBeforeCustom);
 fixtureRegistry(nk);
 nk.sqlExec("INSERT INTO game_servers(server_id,display_name,status) VALUES ('s001','One','open'),('s002','Two','open'),('s003','Three','open') ON CONFLICT DO NOTHING",[]);
 init.registerAfterAuthenticateCustom(fixtureAfterLogin);
 init.registerRpc("list_servers",linkedRpc_list_servers);
 init.registerRpc("enter_server",linkedRpc_enter_server);
 init.registerRpc("session_status",fixtureStatus);
 init.registerRpc("fixture_mail",fixtureMail);
 init.registerRpc("fixture_mail_list",fixtureMailList);
 init.registerRpc("c309_notify",sendFixture);""")
        functions.append("""
function fixtureAfterLogin(ctx,logger,nk,session,request){
 afterSingleLogin(ctx,logger,nk,session,request);
 if(request.account.id.indexOf("fixture-mail-")===0){
   nk.sqlExec("INSERT INTO player_characters(account_id,server_id,generation,status) SELECT $1::UUID,server_id,generation,'ready' FROM game_servers WHERE server_id IN ('s001','s002') ON CONFLICT DO NOTHING",[ctx.userId]);
 }
}
function fixtureMailList(ctx,logger,nk,payload){
 if(!ctx.userId || requireCurrentLogin(ctx,nk)) throw Error("Session required");
 return serverAdmissionRpc("mail_list",fixtureListRows)(ctx,logger,nk,payload);
}
function fixtureListRows(ctx,logger,nk,payload){
 return mailResponse(nk,ctx.userId,mailList(nk,ctx.userId,{filter:"all",limit:20}));
}
function fixtureMail(ctx,logger,nk,payload){
 if (!ctx.userId || requireCurrentLogin(ctx,nk)) throw Error("Session required");
 var parts=payload.split("/");
 var scope=parts.length===1?"active":parts.shift();
 if(parts.length!==1 || ["active","other","next"].indexOf(scope)<0) throw Error("Unexpected scope");
 payload=parts[0];
 nk=characterRuntime(nk,{accountId:ctx.userId,serverId:scope==="other"?"s002":"s001",generation:scope==="next"?2:1});
 if (payload==="snapshot"){
   var received=[];
   ["local","remote","offline"].forEach(function(source){
     var row=mailRead(nk,ctx.userId,mailId(nk,source));
     if(row && row.value.source_id===source && row.value.body===scope+":"+source) received.push(source);
   });
   var list=mailList(nk,ctx.userId,{limit:20,filter:"all"});
   if(list.has_more) throw Error("Unexpected extra page");
   return JSON.stringify({listed:list.mails.map(function(row){return row.body;}).sort(),received:received,summary:mailSummary(nk,ctx.userId,Date.now())});
 }
 if(["local","remote","offline"].indexOf(payload)<0) throw Error("Unknown test message");
 var sent=deliverMail(nk,ctx.userId,{source_id:payload,title:"Fixture",body:scope+":"+payload});
 return JSON.stringify({duplicate:sent.idempotent});
}
function fixtureStatus(ctx,logger,nk,payload){
 var result=linkedRpc_session_status(ctx,logger,nk,payload);
 if(JSON.parse(result).success===true) logger.info("C309_SESSION_OK");
 return result;
}""")
    Path(folder, "index.js").write_text("\n".join(functions+[module]), encoding="utf8")
    window_key=uuid.uuid4().hex+uuid.uuid4().hex
    docker("network","create",net)
    containers = []
    try:
        containers.append(docker("run","-d","--network",net,"--name",db,"--tmpfs",
            "/var/lib/postgresql/data","-e","POSTGRES_HOST_AUTH_METHOD=trust",
            "-e","POSTGRES_DB=nakama","postgres:16-alpine"))
        for _ in range(40):
            if subprocess.run(["docker","exec",db,"pg_isready","-h","127.0.0.1","-U","postgres"],
                              capture_output=True,timeout=5).returncode == 0:
                break
            time.sleep(.5)
        docker("run","--rm","--network",net,"--entrypoint","/nakama/nakama",image,"migrate","up",*addr)
        containers.append(docker("run","-d","--network",net,"--name",app,"-p","127.0.0.1::7350",
            *(["-p","127.0.0.1::9100"] if seconds else []),
            "--mount","type=bind,src="+folder+",dst=/fixture,readonly",
            "--entrypoint","/nakama/nakama",image,*addr,"--runtime.path","/fixture",
            "--runtime.js_entrypoint","index.js","--socket.max_message_size_bytes","4096",
            "--runtime.env","APP_ENVIRONMENT=test","--runtime.env","C309_WINDOW_KEY="+window_key,
            "--runtime.env","C309_WINDOW_NODE=fixture","--runtime.env","RPC_INGRESS_METRICS=true",
            *(["--session.token_expiry_sec",str(seconds+180),"--metrics.prometheus_port","9100"] if seconds else []),
            *(["--session.token_expiry_sec","900"] if recovery and not seconds else []),
            *(["--runtime.env","MULTI_SERVER_ENABLED=true"] if recovery else []),
            "--socket.outgoing_queue_size","32","--session.single_socket="+str(single).lower()))
        time.sleep(1)
        if docker("inspect","-f","{{.State.Running}}",app)!="true":
            raise RuntimeError(docker("logs",app)[-600:])
        port = docker("inspect","-f",'{{(index (index .NetworkSettings.Ports "7350/tcp") 0).HostPort}}',app)
        host = "127.0.0.1:"+str(int(port))
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(40):
            try:
                with opener.open("http://"+host+"/healthcheck",timeout=2):
                    break
            except OSError:
                time.sleep(.3)
        else:
            raise RuntimeError("Startup failed "+docker("logs",app)[-500:])
        req = urllib.request.Request("http://"+host+"/v2/account/authenticate/custom?create=true",
            b'{"id":"c309-fixture"}',headers={"Content-Type":"application/json",
            "Authorization":"Basic "+base64.b64encode(b"defaultkey:").decode()})
        with opener.open(req,timeout=5) as response:
            token = json.load(response)["token"]
        req = urllib.request.Request("http://"+host+"/v2/rpc/thien_dao_subscribe",
            b'"{}"',headers={"Content-Type":"application/json","Authorization":"Bearer "+token})
        with opener.open(req,timeout=5) as response:
            assert json.load(response)["payload"]=="http"
        def connect():
            return websocket.create_connection("ws://"+host+"/ws?format=json&token="+token,
                                               timeout=5,http_no_proxy=["127.0.0.1"])
        ws = connect()
        try:
            messages = [({"cid":"1","ping":{}},"pong")]
            for suffix in ["subscribe","unsubscribe","announcement_subscribe","announcement_unsubscribe"]:
                messages.append(({"cid":str(len(messages)+1),"rpc":{
                    "id":"thien_dao_"+suffix,"payload":"{}"}},"rpc"))
            for msg, key in messages:
                ws.send(json.dumps(msg))
                result = json.loads(ws.recv())
                assert result["cid"] == msg["cid"] and key in result
                if key=="rpc":
                    assert result[key]["payload"]=="ws"
            replacement = connect()
            try:
                request = json.dumps(messages[1][0])
                replacement.send(request)
                assert json.loads(replacement.recv())["rpc"]["payload"]=="ws"
                if single:
                    try:
                        while True:
                            frame = ws.recv()
                            if not frame:
                                break
                    except websocket.WebSocketConnectionClosedException:
                        pass
                else:
                    ws.send(request)
                    assert json.loads(ws.recv())["rpc"]["payload"]=="ws"
                with opener.open(req,timeout=5) as response:
                    assert json.load(response)["payload"]=="http"
                replacement.send(request)
                assert json.loads(replacement.recv())["rpc"]["payload"]=="ws"
                print("PASS socket handover and HTTP session, single_socket =",single)
            finally:
                replacement.close()
        finally:
            ws.close()
        logs = docker("logs",app)
        observations=[line for line in logs.splitlines() if 'rpc_ingress' in line]
        events=[json.loads(json.loads(line)["msg"]) for line in observations]
        assert len(events)==(5 if single else 6)
        assert {e["transport"] for e in events}=={"ws","http"}
        uid=json.loads(base64.urlsafe_b64decode(token.split('.')[1]+'==='))['uid']
        assert not any(value in line for line in observations for value in (window_key,uid,token))
        times=[datetime.fromisoformat(e['utc'].replace('Z','+00:00')) for e in events]
        start=min(times).replace(second=0,microsecond=0)
        end=max(times).replace(second=0,microsecond=0)+timedelta(minutes=1)
        report=aggregate(observations,start.isoformat(),end.isoformat(),['fixture'])
        assert report['requests']==len(events) and not report['invalid']
        assert report['groups'][0]['active_windows']['60']['samples']==len(set(t.minute for t in times))
        for event in events:
            assert not any(value in json.dumps(event) for value in (window_key,uid,token))
            assert event["window"]["node"]=="fixture" and len(event["window"]["bucket"])==24
        print("PASS authenticated per-minute buckets",len(events))
        print("PASS authenticated ping and session RPC")
        for marker,expected in [("C309_PING_HOOK",1),("C309_AFTER_PING",1),("C309_RPC_HOOK",0)]:
            print(marker,logs.count(marker))
            assert logs.count(marker)==expected, "Review hook coverage on runtime changes"
        if ingress:
            ingress(net,app,opener)
        if probe:
            result=reconnect_probe(app,host,connect,opener,token,single)
            if seconds:
                result["sustained"]=sustained(app,host,connect,opener,token,seconds,checkpoint)
            return result
    finally:
        for cid in reversed(containers):
            docker("rm","-f",cid)
        docker("network","rm",net)


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--reconnect-report",type=Path)
    parser.add_argument("--session-seconds",type=int,default=0)
    args=parser.parse_args()
    if args.session_seconds and (not args.reconnect_report or args.session_seconds%15 or not 15<=args.session_seconds<=14400):
        parser.error("Use --reconnect-report and a multiple of 15 seconds from 15 to 14400")
    if args.reconnect_report and args.reconnect_report.exists():
        parser.error("Report already exists")
    if not __debug__:
        raise RuntimeError("Assertions required")
    def exercise(single):
        path=args.reconnect_report.with_suffix(f".single-{int(single)}.jsonl") if args.session_seconds else None
        with (path.open("x",encoding="utf8") if path else nullcontext()) as stream:
            def checkpoint(event,**values):
                if stream:
                    row=dict(utc=datetime.utcnow().isoformat()+"Z",event=event,single_socket=single,**values)
                    print(json.dumps(row),file=stream,flush=True)
            checkpoint("start",seconds=args.session_seconds)
            try:
                with tempfile.TemporaryDirectory() as directory:
                    result=run(directory,single,bool(args.reconnect_report),args.session_seconds,checkpoint)
            except BaseException as error:
                checkpoint("interrupted",error=type(error).__name__)
                raise
            checkpoint("complete",idle=result["sustained"]["idle_5s"] if args.session_seconds else None)
            return result
    with ThreadPoolExecutor(max_workers=2 if args.session_seconds else 1) as pool:
        results=list(pool.map(exercise,(False,True)))
    if args.reconnect_report:
        with args.reconnect_report.open("x",encoding="utf8") as report:
            json.dump(results,report,indent=2)
        print("PASS reconnect notification recovery in both modes")
