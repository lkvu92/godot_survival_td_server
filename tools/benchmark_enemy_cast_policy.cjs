'use strict';
// Explicit test fixtures, real mortal HP; never writes player or catalog data.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const {runtime}=require('./enemy_catalog_db.cjs');
const workspace=path.resolve(__dirname,'../..'),arg=process.argv.find(a=>a.startsWith('--godot='));assert(arg,'--godot required');
const godot=arg.slice(8),root=path.join(workspace,'tmp/c295-mortal'),base=path.join(workspace,'tmp/c294-campaign-fixture');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const campaign=read(path.join(base,'stages.json'));
const stages=['stage_7_05','stage_7_10'].map(id=>{
 const stage=structuredClone(campaign.find(s=>s.id===id));
 const boss=stage.waves.flatMap(w=>w.entries).find(e=>e.boss);assert(boss);
 stage.waves=[{...stage.waves.at(-1),entries:[{...boss,start_delay:0,count:1}]}];return stage;
});
fs.mkdirSync(root,{recursive:true});
const target=read(path.join(workspace,'tmp/c295-local-plan/plan.json')).before;
const old=runtime().ecProject(target).snapshot.framework.skill_atlas;
for(const version of ['current','native_baseline']){
 const folder=path.join(root,version);fs.mkdirSync(folder,{recursive:true});
 for(const file of fs.readdirSync(base).filter(f=>f.endsWith('.json')))fs.copyFileSync(path.join(base,file),path.join(folder,file));
 fs.writeFileSync(path.join(folder,'stages.json'),JSON.stringify(stages));
 if(version==='native_baseline'){
  const progression=read(path.join(folder,'progression.json'));
  for(const [id,skill]of Object.entries(old))if(skill.executor==='enemy_cast')progression.enemy_framework.skill_atlas[id]=skill;
  fs.writeFileSync(path.join(folder,'progression.json'),JSON.stringify(progression));
 }
}
const cases=['native_baseline','current'].flatMap(version=>stages.flatMap(stage=>['normal','epic','legend'].flatMap(mode=>[1,2,3,4,5].map(hero=>({version,stage:stage.id,mode,hero:'hero_'+hero})))));
let next=0;const results=[];
function save(){fs.writeFileSync(path.join(root,'report.json'),JSON.stringify({status:results.length===cases.length?(results.some(r=>!r.engine_clean)?'COMPLETE_WITH_BASELINE_WARNINGS':'COMPLETE'):'RUNNING',
 current_engine_clean:results.filter(r=>r.version==='current').every(r=>r.engine_clean),baseline_unclean:results.filter(r=>r.version==='native_baseline'&&!r.engine_clean).length,
 scope:'Isolated boss encounters, hero70, seed239, ordinary kite, real deaths, battle audio disabled through existing in-memory test experiment. Matched comparison changes native payloads only; both versions use C295 mode additions. Not authenticated balance acceptance or user build reproduction.',results},null,2));}
async function worker(){while(next<cases.length){const c=cases[next++],id=[c.version,c.stage,c.mode,c.hero].join('_'),out=path.join(root,id+'.json');
 if(fs.existsSync(out))fs.unlinkSync(out);
 const run=await new Promise(resolve=>{let log='';const child=spawn(godot,['--headless','--fixed-fps','60','--path',path.join(workspace,'client'),'--scene','res://tests/EnemyCastPolicyMortalHarness.tscn','--log-file',path.join(root,id+'.engine.log'),'--quit-after','60000','--',
 '--data='+path.join(root,c.version),'--stage='+c.stage,'--difficulty='+c.mode,'--hero='+c.hero,'--level=70','--target-wave=1','--seed=239','--mortal=true','--movement=kite','--require-max-skills=false','--guarantee-skills=false','--native-elements=true','--speed=12','--timeout=300','--output='+out],{windowsHide:true});
 const timer=setTimeout(()=>child.kill(),120000);child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);
 child.on('exit',code=>{clearTimeout(timer);fs.writeFileSync(path.join(root,id+'.process.log'),log);resolve({exit:code,engine_clean:!/SCRIPT ERROR:|ERROR:|instances leaked/.test(log),measurement:fs.existsSync(out)?read(out):null});});});
 results.push({...c,...run});save();console.log(results.length+'/'+cases.length+' '+id+' '+run.measurement?.reason);
}}
Promise.all(Array.from({length:3},worker)).then(()=>{assert(results.every(r=>r.exit===0&&r.measurement)&&results.filter(r=>r.version==='current').every(r=>r.engine_clean),'Invalid current mortal measurements');console.log('C295_MORTAL_MEASUREMENTS_COMPLETE cases='+results.length);}).catch(e=>{console.error(e);process.exitCode=1;});
