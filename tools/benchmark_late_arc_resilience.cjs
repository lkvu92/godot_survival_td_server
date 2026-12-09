'use strict';
// Six mortal smoke runs, paired fixtures; not a full difficulty calibration.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),arg=key=>process.argv.find(a=>a.startsWith('--'+key+'='))?.slice(key.length+3);
const godot=arg('godot'),out=path.resolve(arg('out')||path.join(root,'output/c306-resilience'));
assert(godot&&fs.existsSync(godot));fs.mkdirSync(out,{recursive:true});
const files=[];
function collect(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())collect(p);else if(p.endsWith('.gd'))files.push(p);}}
collect(path.join(root,'client/src'));
for(const lane of ['before','after'])for(const e of fs.readdirSync(path.join(root,'tmp/c306-benchmark-'+lane)))if(e.endsWith('.json'))files.push(path.join(root,'tmp/c306-benchmark-'+lane,e));
files.sort();
const digest=()=>{const h=crypto.createHash('sha256');for(const file of files)h.update(path.relative(root,file)).update(fs.readFileSync(file));return h.digest('hex');};
const fingerprint=digest(),cases=['before','after'].flatMap(lane=>[8,9,10].map(arc=>({lane,arc}))),results=[];let next=0;
async function worker(workerId){while(next<cases.length){
 const c=cases[next++],id=`c306-${c.lane}-arc${c.arc}`,file=path.join(out,id+'.json');
 if(fs.existsSync(file))fs.unlinkSync(file);
 const args=['--headless','--fixed-fps','60','--user-data-dir='+path.join(root,'tmp/c306-user-'+workerId),'--path',path.join(root,'client'),'--scene','res://tests/CampaignRecommendationHarness.tscn','--quit-after','200000','--','--data='+path.join(root,'tmp/c306-benchmark-'+c.lane),'--stage=stage_'+c.arc+'_10','--difficulty=normal','--hero=hero_1','--level=99','--target-wave=20','--seed=306','--mortal=true','--movement=kite','--native-elements=true','--guarantee-skills=false','--require-max-skills=false','--speed=8','--timeout=1800','--output='+file];
 const code=await new Promise((resolve,reject)=>{let log='';const proc=spawn(godot,args,{windowsHide:true});const timer=setTimeout(()=>{proc.kill();reject(Error('Benchmark wall timeout'));},180000);proc.stdout.on('data',b=>log+=b);proc.stderr.on('data',b=>log+=b);proc.on('error',reject);proc.on('close',code=>{clearTimeout(timer);fs.writeFileSync(path.join(out,id+'.log'),log);resolve({code,log});});});
 const data=JSON.parse(fs.readFileSync(file));
 const valid=code.code===0&&!/SCRIPT ERROR:|ERROR:/.test(code.log)&&data.mortal===true&&data.guarantee_skills===false&&['PASS','FAIL'].includes(data.status)&&(data.status!=='PASS'||data.current_wave===20&&Object.values(data.boss_timing).some(b=>b.lifetime>0));
 results.push({...c,valid,status:data.status,reason:data.reason,wave:data.current_wave,seconds:data.elapsed_game_seconds,boss_timing:data.boss_timing,hero_level:data.persistent_level,power:data.base_combat_power});
 console.log(JSON.stringify(results[results.length-1]));
}}
(async()=>{await Promise.all([worker(0),worker(1)]);const report={fingerprint,source_unchanged:fingerprint===digest(),policy:{hero:'hero_1',level:99,gear:'none',mode:'normal',seed:306,movement:'kite',ordinary_card_offers:true,mortal:true},results:results.sort((a,b)=>a.arc-b.arc||a.lane.localeCompare(b.lane))};fs.writeFileSync(path.join(out,'benchmark.json'),JSON.stringify(report,null,2)+'\n');assert(report.source_unchanged&&results.every(r=>r.valid),'Invalid smoke evidence');})().catch(e=>{console.error(e);process.exitCode=1;});
