'use strict';
// Full-wave C294 technical fixture runner; no DB, rewards or production changes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const crypto=require('node:crypto');
const workspace=path.resolve(__dirname,'../..'),client=path.join(workspace,'client');
const args=process.argv.slice(2),get=(key,fallback)=>args.find(x=>x.startsWith('--'+key+'='))?.slice(key.length+3)??fallback;
const godot=get('godot',process.env.GODOT_BIN);assert(godot&&fs.existsSync(godot),'--godot executable required');
const fixture=path.resolve(workspace,get('fixture','tmp/c294-campaign-fixture'));
const destination=path.resolve(workspace,get('out','tmp/c294-campaign-technical'));
const stages=JSON.parse(fs.readFileSync(path.join(fixture,'stages.json'),'utf8'));
function fingerprint(){
 const walk=folder=>fs.readdirSync(folder,{withFileTypes:true}).flatMap(row=>row.isDirectory()?walk(path.join(folder,row.name)):[path.join(folder,row.name)]);
 const files=[...walk(path.join(client,'src')).filter(p=>p.endsWith('.gd')),...walk(fixture).filter(p=>p.endsWith('.json')),
  path.join(client,'tests/arc5_mode_campaign_harness.gd'),path.join(client,'tests/campaign_recommendation_harness.gd')].sort();
 const hash=crypto.createHash('sha256');for(const file of files)hash.update(file).update(fs.readFileSync(file));return hash.digest('hex');
}
const source_sha256=fingerprint();
assert.equal(stages.length,10);assert(stages.every(stage=>stage.arc_id==='arc_van_yeu_co_linh'&&stage.waves.length===20));
fs.mkdirSync(destination,{recursive:true});
const cases=stages.flatMap(stage=>['normal','epic','legend'].map(mode=>({stage:stage.id,mode,waves:stage.waves.length})));
const results=[],started_at=new Date().toISOString();let next=0;
const save=status=>fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify({status,started_at,source_sha256,source_unchanged:source_sha256===fingerprint(),scope:'test-only C294 fixture; invulnerable kite full-wave execution, not authenticated publication or balance',results},null,2)+'\n');
save('RUNNING');
async function worker(){while(next<cases.length){
 const item=cases[next++],id=item.stage+'_'+item.mode,output=path.join(destination,id+'.json');
 const run=await new Promise(resolve=>{
  let log='',timed_out=false;
   const child=spawn(godot,['--headless','--fixed-fps','60','--path',client,'--scene','res://tests/Arc5ModeCampaignHarness.tscn',
   '--log-file',path.join(destination,id+'.engine.log'),'--quit-after','200000','--','--data='+fixture,'--stage='+item.stage,
   '--difficulty='+item.mode,'--hero=hero_5','--level=60','--target-wave='+item.waves,'--seed=239',
   '--mortal=false','--movement=kite','--require-max-skills=false','--guarantee-skills=false','--native-elements=true',
   '--speed=12','--timeout=1800','--output='+output],{windowsHide:true});
  const timer=setTimeout(()=>{timed_out=true;child.kill();},180000);
  child.stdout.on('data',bytes=>log+=bytes);child.stderr.on('data',bytes=>log+=bytes);
  child.on('error',error=>{clearTimeout(timer);resolve({status:'ERROR',reason:error.message});});
  child.on('close',code=>{
   clearTimeout(timer);fs.writeFileSync(path.join(destination,id+'.log'),log);
   let report={};try{report=JSON.parse(fs.readFileSync(output,'utf8'));}catch{}
   const clean=!timed_out&&code===0&&report.status==='PASS'&&report.current_wave===item.waves&&
    report.arc_mode_missing_warning===0&&!/SCRIPT ERROR:|ERROR:|instances leaked/.test(log);
   resolve({status:clean?'PASS':'FAIL',exit:code,timed_out,report});
  });
 });
 results.push({...item,...run});save('RUNNING');
 console.log(`${results.length}/${cases.length} ${id} ${run.status}`);
}}
(async()=>{
 await Promise.all(Array.from({length:3},worker));
 const pass=source_sha256===fingerprint()&&results.length===cases.length&&results.every(row=>row.status==='PASS');
 save(pass?'PASS':'FAIL');
 if(!pass)throw new Error('C294 full-wave fixture failure; inspect '+destination);
 console.log('PASS C294 full-wave fixture: 30 stage/mode executions, 600 waves');
})().catch(error=>{console.error(error);process.exitCode=1;});
