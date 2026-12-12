const fs=require('node:fs');
const requests=JSON.parse(fs.readFileSync('/load/storm_requests.json','utf8'));
const host=process.argv[2];
const started=performance.now();
function write(name,value){
  const temporary=`/load/${name}.tmp`;
  fs.writeFileSync(temporary,JSON.stringify(value));
  fs.renameSync(temporary,`/load/${name}.json`);
}
(async()=>{
  const responses=await Promise.all(requests.map(async({token,payload,launch_ms})=>{
    if(launch_ms)await new Promise((resolve)=>setTimeout(resolve,launch_ms));
    const t=performance.now();
    try{
      const response=await fetch(`http://${host}:7350/v2/rpc/thien_dao_finish`,{
        method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
        body:JSON.stringify(JSON.stringify(payload))});
      const body=await response.json();
      return {ms:performance.now()-t,http:response.status,result:JSON.parse(body.payload||'{}')};
    }catch(error){return {ms:performance.now()-t,http:0,error:String(error),
      cause:String(error?.cause||''),code:String(error?.cause?.code||'')};}
  }));
  write('storm_responses',{elapsed_ms:performance.now()-started,responses});
})().catch((error)=>{write('storm_error',{error:String(error)});process.exitCode=1;});
