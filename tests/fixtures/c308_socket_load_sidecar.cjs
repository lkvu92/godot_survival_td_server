const fs=require('node:fs');

const [base,tokensFile,burstText]=process.argv.slice(2);
const bases=base.split(',');
const tokens=JSON.parse(fs.readFileSync(tokensFile,'utf8'));
const burst=Number(burstText);
const storm=process.argv.includes('--finish-storm');
const latest=2+burst;
const sockets=[];
const counts=new Array(tokens.length).fill(0);
const latestVersions=new Array(tokens.length).fill(0);
const latestVersionAt=new Array(tokens.length).fill(0);
let first=0,second=0,finished=false;
const write=(name,value)=>fs.writeFileSync(`/load/${name}.json`,JSON.stringify(value));
function fail(error){
  if(finished)return;
  finished=true;
  write('failure',{message:String(error),first,second});
  for(const socket of sockets)try{socket.close();}catch(_e){}
  process.exitCode=1;
}
async function connect(index,token){
  const socket=new WebSocket(`${bases[index%bases.length]}/ws?lang=en&status=false&token=${token}`);
  sockets.push(socket);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error(`connect ${index} timeout`)),5000);
    socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener('error',(event)=>{clearTimeout(timer);reject(Error(`connect ${index}: ${String(event.error||event.message||'unknown')}`));},{once:true});
  });
  const subscribed=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error(`subscribe ${index} timeout`)),5000);
    socket.addEventListener('message',(event)=>{
      const packet=JSON.parse(String(event.data));
      if(packet.cid==='load_subscribe'){
        clearTimeout(timer);
        const response=JSON.parse(packet.rpc?.payload||'{}');
        if(response.success!==true)reject(Error(`subscribe ${index}: ${packet.rpc?.payload}`));
        else resolve();
      }
      if(!packet.stream_data)return;
      const payload=JSON.parse(packet.stream_data.data);
      if(packet.stream_data.stream.label!=='c308:s001:g1:season_1')return fail(`scope ${index}`);
      counts[index]++;
      if(storm){
        const version=Number(payload.hp_version);
        if(!Number.isSafeInteger(version)||version<latestVersions[index])return fail(`version regression ${index}`);
        latestVersions[index]=version;
        latestVersionAt[index]=Date.now();
        if(version===2){
          first++;
          if(first===tokens.length)write('first',{received:first,received_at_ms:Date.now()});
        }
        return;
      }
      if(payload.hp_version==='2'){
        first++;
        if(first===tokens.length)write('first',{received:first,received_at_ms:Date.now()});
      }else if(payload.hp_version===String(latest)&&burst){
        second++;
        if(second===tokens.length){
          const receivedAtMs=Date.now();
          setTimeout(()=>{
            if(counts.some((count)=>count!==2))return fail('duplicate or missing stream packet');
            write('second',{received:second,received_at_ms:receivedAtMs,exactly_two:true});
          },500);
        }
      }else fail(`unexpected HP version ${payload.hp_version}`);
    });
  });
  socket.send(JSON.stringify({cid:'load_subscribe',rpc:{id:'thien_dao_subscribe',
    payload:JSON.stringify({server_id:'s001',generation:1,app_version:'1.0.0',config_version:1})}}));
  await subscribed;
}
(async()=>{
  const started=Date.now();
  for(let index=0;index<tokens.length;index++)await connect(index,tokens[index]);
  write('ready',{subscribers:tokens.length,nodes:bases.length,elapsed_ms:Date.now()-started});
  if(storm)setInterval(()=>{
    const targetFile='/load/storm_target.json';
    if(!fs.existsSync(targetFile))return;
    const target=JSON.parse(fs.readFileSync(targetFile,'utf8'));
    const received=latestVersions.filter((version)=>version>=target.hp_version).length;
    if(received===tokens.length){
      write('storm_final',{received,received_at_ms:Math.max(...latestVersionAt),target_version:target.hp_version,
        total_packets:counts.reduce((sum,count)=>sum+count,0)});
    }
  },250);
})().catch(fail);
