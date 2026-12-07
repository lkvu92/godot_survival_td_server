'use strict';
// Controlled C289 mortal comparison. It records results; it does not assert balance.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const workspace=path.resolve(__dirname,'../..'),client=path.join(workspace,'client');
const godot=process.argv.find(x=>x.startsWith('--godot='))?.slice(8);
assert(godot&&fs.existsSync(godot),'--godot=<executable> required');
const fixture=path.join(workspace,'tmp/c289-campaign-fixture');
const destination=path.join(workspace,'tmp/c289-mortal-boss');
fs.mkdirSync(destination,{recursive:true});
const cases=['stage_1_05','stage_1_10'].flatMap(stage=>['normal','epic','legend'].flatMap(mode=>[239,240,241].map(seed=>({stage,mode,seed}))));
const results=[];let next=0;
async function worker(){while(next<cases.length){
 const item=cases[next++],id=`${item.stage}_${item.mode}_${item.seed}`,output=path.join(destination,id+'.json');
 const run=await new Promise(resolve=>{
  let log='',timedOut=false;
  const child=spawn(godot,['--headless','--fixed-fps','60','--path',client,'--scene','res://tests/CampaignRecommendationHarness.tscn',
   '--quit-after','200000','--','--data='+fixture,'--stage='+item.stage,'--difficulty='+item.mode,
   '--hero=hero_5','--level=30','--target-wave=20','--seed='+item.seed,'--mortal=true','--movement=kite',
   '--require-max-skills=false','--guarantee-skills=false','--native-elements=true','--speed=12','--timeout=1800','--output='+output],{windowsHide:true});
  const timer=setTimeout(()=>{timedOut=true;child.kill();},180000);
  child.stdout.on('data',bytes=>log+=bytes);child.stderr.on('data',bytes=>log+=bytes);
  child.on('error',error=>{clearTimeout(timer);resolve({error:error.message});});
  child.on('close',code=>{
   clearTimeout(timer);fs.writeFileSync(path.join(destination,id+'.log'),log);
   let report={};try{report=JSON.parse(fs.readFileSync(output,'utf8'));}catch{}
   const valid=!timedOut&&['PASS','FAIL'].includes(report.status)&&report.current_wave>=1&&
    report.arc_mode_missing_warning===0&&!/SCRIPT ERROR:|ERROR:|instances leaked/.test(log);
   resolve({valid,exit:code,timed_out:timedOut,report});
  });
 });
 results.push({...item,...run});
 console.log(`${results.length}/${cases.length} ${id} ${run.valid?run.report.status:'INVALID'}`);
}}
function summary(){
 return ['stage_1_05','stage_1_10'].flatMap(stage=>['normal','epic','legend'].map(mode=>{
  const group=results.filter(row=>row.stage===stage&&row.mode===mode),wins=group.filter(row=>row.report?.status==='PASS').length;
  const bossId=stage==='stage_1_05'?'ice_golem':'ghost_medium';
  const lifetimes=group.map(row=>Number(row.report?.boss_timing?.[bossId]?.lifetime)).filter(Number.isFinite);
  const counts={};for(const row of group)for(const [kind,phases] of Object.entries(row.report?.arc_mode_counts||{}))
   for(const [phase,count] of Object.entries(phases))counts[kind+':'+phase]=(counts[kind+':'+phase]||0)+count;
  return {stage,mode,runs:group.length,wins,win_rate:group.length?wins/group.length:0,
   boss_lifetimes_seconds:lifetimes,arc_mode_events:counts};
 }));
}
(async()=>{
 await Promise.all(Array.from({length:3},worker));
 const valid=results.length===cases.length&&results.every(row=>row.valid);
 const report={status:valid?'VALID':'INVALID',scope:'test-only C239+C289 fixture; Hero5 Lv30, kite policy, three seeds; no authenticated publication or mobile FPS',
  cases:results.map(({stage,mode,seed,valid,exit,timed_out,report})=>({stage,mode,seed,valid,exit,timed_out,
   status:report?.status,reason:report?.reason,wave:report?.current_wave,hp:report?.hp,boss_timing:report?.boss_timing,
   arc_mode_counts:report?.arc_mode_counts,arc_mode_hp_damage:report?.arc_mode_hp_damage,
   peak_alive:report?.peak_alive,peak_process_usec:report?.peak_process_usec})),summary:summary()};
 fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify(report,null,2)+'\n');
 if(!valid)throw Error('Invalid C289 mortal case; inspect '+destination);
 console.log('C289_MORTAL_FIXTURE_VALID cases='+cases.length);
})().catch(error=>{console.error(error);process.exitCode=1;});
