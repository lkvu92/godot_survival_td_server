'use strict';
// C301: read-only measurement at published advice, never balance mutation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),client=path.join(root,'client');
const args=process.argv.slice(2),arg=(key,fallback)=>args.find(x=>x.startsWith('--'+key+'='))?.slice(key.length+3)??fallback;
const fixture=path.resolve(arg('fixture',path.join(root,'tmp/c301-power-fixture')));
const out=path.resolve(arg('out',path.join(root,'output/campaign-power/arc9-10')));
const godot=arg('godot',process.env.GODOT_BIN),jobs=Number(arg('jobs','6'));
const seeds=arg('seeds','218,219,220').split(',').map(Number);
assert(godot&&fs.existsSync(godot));assert(Number.isInteger(jobs)&&jobs>=1&&jobs<=8);
assert(seeds.length&&seeds.every(Number.isInteger));
const read=name=>JSON.parse(fs.readFileSync(path.join(fixture,name+'.json'),'utf8'));
const manifest=read('manifest'),arcs=read('arcs'),stages=read('stages'),levels=read('stage_levels'),heroes=read('heroes'),skills=read('skills'),progression=read('progression');
assert.equal(arcs.length,2);assert.equal(stages.length,20);assert.equal(levels.length,60);
assert(arcs.every(x=>[9,10].includes(Number(x.order))));
const {runtime,query}=require('./local_test_accounts.cjs'),ctx=runtime();
const tables=query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE '%wave%'");
fs.mkdirSync(out,{recursive:true});fs.mkdirSync(path.join(out,'cases'),{recursive:true});
// Keep explicit evidence of the source catalog; this task cannot publish changes.
fs.writeFileSync(path.join(out,'source.json'),JSON.stringify({manifest,wave_tables:tables,levels},null,2));
const power=(id,level)=>Number(ctx.calculateCombatPower({level,element_affinities:{},elements:{}},[{hero_id:id,owned:true,level}],[],heroes,skills,progression,[]).score);
const curves=Object.fromEntries(heroes.map(h=>[h.id,Array.from({length:Number(progression.persistent_leveling.max_hero_level)},(_,i)=>({level:i+1,power:power(h.id,i+1)}))]));
const nearest=(id,target)=>curves[id].reduce((best,row)=>Math.abs(Math.log(row.power/target))<Math.abs(Math.log(best.power/target))?row:best);
const cases=[];
for(const row of levels){
 assert(row.recommended_power>0);
 const stage=stages.find(x=>x.id===row.stage_id);assert(stage&&stage.waves.length===20);
 for(const band of [.8,1,1.2])for(const seed of seeds){const hero='hero_1',match=nearest(hero,row.recommended_power*band);cases.push({stage:stage.id,mode:row.level_id,hero,band,seed,level:match.level,predicted_power:match.power,recommended_power:row.recommended_power,role:'full_stage_matrix'});}
 if(/_(05|10)$/.test(stage.id))for(const hero of heroes.map(x=>x.id).filter(x=>x!=='hero_1'))for(const seed of seeds){const match=nearest(hero,row.recommended_power);cases.push({stage:stage.id,mode:row.level_id,hero,band:1,seed,level:match.level,predicted_power:match.power,recommended_power:row.recommended_power,role:'boss_cross_hero'});}
}
const combatDirs=['actors','combat','effects','managers','services','skills','tribulation'];
function gdFiles(dir){return !fs.existsSync(dir)?[]:fs.readdirSync(dir,{withFileTypes:true}).flatMap(x=>x.isDirectory()?gdFiles(path.join(dir,x.name)):x.name.endsWith('.gd')?[path.join(dir,x.name)]:[]);}
const sourceFiles=[...combatDirs.flatMap(d=>gdFiles(path.join(client,'src',d))),path.join(client,'tests/campaign_recommendation_harness.gd')].sort();
const sourceDigest=()=>{const h=crypto.createHash('sha256');for(const f of sourceFiles)h.update(path.relative(client,f)).update(fs.readFileSync(f));return h.digest('hex');};
const sourceHash=sourceDigest();
const fingerprint=crypto.createHash('sha256').update(JSON.stringify({manifest,sourceHash,cases,curves,policy:'fixed60_speed8_mortal_kite_ordinary_cards_no_gear_no_affinity_boss_presence_v2'})).digest('hex');
const metaFile=path.join(out,'run.json');
if(fs.existsSync(metaFile))assert.equal(JSON.parse(fs.readFileSync(metaFile)).fingerprint,fingerprint,'Output belongs to another configuration; use a new --out');
fs.writeFileSync(metaFile,JSON.stringify({status:'RUNNING',fingerprint,sourceHash,manifest,cases:cases.length,seeds,jobs,started_at:new Date().toISOString(),policy:{reference_hero:'hero_1',boss_cross_hero:heroes.map(x=>x.id),bands:[.8,1,1.2],level_selection:'nearest permanent bare-hero CombatPowerService score; report actual ratios',target_wave:20,mortal:true,native_elements:true,gear:false,affinity:false,ordinary_offered_cards:true,movement:'kite',fixed_fps:60,speed:8,timeout_game_seconds:1800,write:false}},null,2));
const results=[];let next=0;
function saveSummary(final=false){
 const groups=[];
 for(const row of levels)for(const band of [.8,1,1.2]){
  const r=results.filter(x=>x.stage===row.stage_id&&x.mode===row.level_id&&x.band===band&&x.hero==='hero_1');
  groups.push({stage_id:row.stage_id,mode:row.level_id,recommended_power:row.recommended_power,band,cases:r.length,expected:seeds.length,wins:r.filter(x=>x.status==='PASS').length,deaths:r.filter(x=>['hero_died','player_died'].includes(x.reason)).length,timeouts:r.filter(x=>x.reason==='timeout').length,errors:r.filter(x=>!x.valid).length,actual_power:r[0]?.base_combat_power,actual_power_ratio:r[0]?r[0].base_combat_power/row.recommended_power:null,mean_seconds:r.length?r.reduce((n,x)=>n+Number(x.elapsed_game_seconds||0),0)/r.length:null});
 }
 const report={status:final?(results.length===cases.length&&results.every(x=>x.valid)&&sourceHash===sourceDigest()?'COMPLETE':'INVALID'):'RUNNING',fingerprint,source_unchanged:final?sourceHash===sourceDigest():null,total:cases.length,completed:results.length,manifest,seeds,groups,boss_hero_results:results.filter(x=>x.role==='boss_cross_hero'),results};
 const tmp=path.join(out,'report.json.tmp');fs.writeFileSync(tmp,JSON.stringify(report,null,2));fs.renameSync(tmp,path.join(out,'report.json'));
}
async function worker(workerId){while(next<cases.length){
 const c=cases[next++],id=[c.stage,c.mode,c.hero,String(c.band).replace('.','p'),c.seed].join('_');
 const file=path.join(out,'cases',id+'.json'),record=path.join(out,'cases',id+'.record.json'),logfile=path.join(out,'cases',id+'.log');
 if(fs.existsSync(record)){const old=JSON.parse(fs.readFileSync(record));if(old.fingerprint===fingerprint&&old.valid){results.push(old);continue;}}
 if(fs.existsSync(file))fs.unlinkSync(file);
 const started=Date.now();
 const measured=await new Promise(resolve=>{
  let log='',timedOut=false;
  const child=spawn(godot,['--headless','--fixed-fps','60','--user-data-dir='+path.join(os.tmpdir(),'c301-power-'+process.pid+'-'+workerId),'--path',client,'--scene','res://tests/CampaignRecommendationHarness.tscn','--quit-after','200000','--','--data='+fixture,'--stage='+c.stage,'--difficulty='+c.mode,'--hero='+c.hero,'--level='+c.level,'--target-wave=20','--seed='+c.seed,'--mortal=true','--movement=kite','--native-elements=true','--guarantee-skills=false','--require-max-skills=false','--speed=8','--timeout=1800','--output='+file],{windowsHide:true});
  const timer=setTimeout(()=>{timedOut=true;child.kill();},180000);
  child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);
  child.on('error',e=>{clearTimeout(timer);resolve({valid:false,error:e.message});});
  child.on('close',code=>{clearTimeout(timer);fs.writeFileSync(logfile,log);let d={};try{d=JSON.parse(fs.readFileSync(file));}catch{}
   const expectedBosses=[...new Set(stages.find(s=>s.id===c.stage).waves.flatMap(w=>w.entries.filter(e=>e.boss).map(e=>e.species_id)))];
   const bossPresence=d.status!=='PASS'||expectedBosses.every(id=>Number(d.boss_timing?.[id]?.lifetime)>0&&Number(d.boss_timing?.[id]?.killed_at)>=Number(d.boss_timing?.[id]?.spawn_at));
   const valid=bossPresence&&!timedOut&&!/SCRIPT ERROR:|ERROR:/.test(log)&&['PASS','FAIL'].includes(d.status)&&['pass','hero_died','player_died','timeout','skills_not_max'].includes(d.reason)&&d.mortal===true&&d.native_elements===true&&d.guarantee_skills===false&&d.base_combat_power===c.predicted_power&&(d.status!=='PASS'||d.current_wave===20);
   resolve({...d,valid,process_exit:code,wall_ms:Date.now()-started,timed_out:timedOut,runtime_errors:/SCRIPT ERROR:|ERROR:/.test(log)});
  });
 });
 const row={...c,...measured,fingerprint};results.push(row);fs.writeFileSync(record,JSON.stringify(row));
 if(results.length%12===0||!row.valid){console.log(JSON.stringify({completed:results.length,total:cases.length,stage:c.stage,mode:c.mode,hero:c.hero,band:c.band,status:row.status,reason:row.reason,valid:row.valid}));saveSummary();}
}}
(async()=>{console.log(JSON.stringify({status:'START',cases:cases.length,jobs,seeds,fingerprint}));await Promise.all(Array.from({length:jobs},(_,i)=>worker(i)));saveSummary(true);const r=JSON.parse(fs.readFileSync(path.join(out,'report.json')));console.log(JSON.stringify({status:r.status,completed:r.completed,total:r.total,report:path.join(out,'report.json')}));if(r.status!=='COMPLETE')process.exitCode=1;})().catch(e=>{console.error(e);process.exitCode=1;});
