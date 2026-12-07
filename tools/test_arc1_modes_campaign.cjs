'use strict';
// Full authored-wave execution from the authenticated C288 snapshot. No DB writes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const workspace=path.resolve(__dirname,'../..'),server=path.join(workspace,'server'),client=path.join(workspace,'client');
const args=process.argv.slice(2),get=(key,value)=>args.find(x=>x.startsWith('--'+key+'='))?.slice(key.length+3)??value;
const godot=get('godot',process.env.GODOT_BIN);assert(godot&&fs.existsSync(godot),'Godot executable required');
const snapshotPath=path.resolve(workspace,get('snapshot','tmp/c288-authenticated/authenticated-config.json'));
const snapshot=JSON.parse(fs.readFileSync(snapshotPath,'utf8').replace(/^\uFEFF/,''));
const baseline=get('baseline','false')==='true';
if(baseline){
    // Explicit test-only counterfactual: remove only C288 equipped references.
    const authoring=JSON.parse(fs.readFileSync(path.join(server,'data/c288_arc1_mode_skills.json'),'utf8'));
    const ids=new Set(Object.keys(authoring.skills));
    const remove=value=>Array.isArray(value)?value.filter(row=>!row||typeof row!=='object'||!ids.has(row.id)&&!ids.has(row.skill_id)).map(remove):
        value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,row])=>[key,remove(row)])):value;
    snapshot.stages=snapshot.stages.map(stage=>stage.arc_id==='arc_flame_frontier'?remove(stage):stage);
    snapshot.progression.enemy_framework.loadout_templates=remove(snapshot.progression.enemy_framework.loadout_templates);
    const assertRemoved=value=>{if(Array.isArray(value))value.forEach(assertRemoved);else if(value&&typeof value==='object'){
        assert(!ids.has(value.id)&&!ids.has(value.skill_id),'C288 reference remains in baseline fixture');Object.values(value).forEach(assertRemoved);
    }};
    snapshot.stages.filter(stage=>stage.arc_id==='arc_flame_frontier').forEach(assertRemoved);
    assertRemoved(snapshot.progression.enemy_framework.loadout_templates);
}
const mortal=get('mortal','false')==='true',hero=get('hero',mortal?'hero_1':'hero_5'),level=get('level',mortal?'stage':'60');
const movement=get('movement',mortal?'kite':'stationary'),seeds=get('seeds','239').split(',').map(Number);
assert(seeds.length>0&&seeds.every(n=>Number.isInteger(n)&&n>=0&&n<=4294967295));
assert(level==='stage'||Number.isInteger(Number(level))&&Number(level)>0);
const release=String(snapshot.progression.enemy_framework.catalog_version);
assert.equal(release,String(get('expected-release',release)),'Unexpected authenticated snapshot release');
const destination=path.resolve(workspace,get('out',mortal?'tmp/c288-campaign-mortal':'tmp/c288-campaign-technical'));
fs.mkdirSync(destination,{recursive:true});
const fixture=path.join(destination,'fixture');fs.mkdirSync(fixture,{recursive:true});
for(const file of fs.readdirSync(path.join(server,'data')).filter(name=>name.endsWith('.json')))fs.copyFileSync(path.join(server,'data',file),path.join(fixture,file));
for(const key of ['heroes','enemies','skills','effects','enemy_skills','boss_skills','arcs','stages','stage_levels','cards','items','progression']){
    assert(snapshot[key],key);fs.writeFileSync(path.join(fixture,key+'.json'),JSON.stringify(snapshot[key]));
}
const stages=snapshot.stages.filter(stage=>stage.arc_id==='arc_flame_frontier');assert.equal(stages.length,10);
const cases=stages.flatMap(stage=>['normal','epic','legend'].flatMap(mode=>seeds.map(seed=>({stage:stage.id,mode,seed,waves:stage.waves.length,level:level==='stage'?Number(stage.level):Number(level)}))));
assert(cases.every(test=>Number.isInteger(test.level)&&test.level>0),'Invalid stage-authored hero level');
const files=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):e.name.endsWith('.gd')?[path.join(dir,e.name)]:[]);
const tracked=[...files(path.join(client,'src')),path.join(client,'tests/campaign_recommendation_harness.gd')].sort();
const fingerprint=()=>{const hash=crypto.createHash('sha256');for(const file of tracked)hash.update(path.relative(client,file)).update(fs.readFileSync(file));return hash.digest('hex');};
const sourceFingerprint=fingerprint(),results=[];let next=0;
const policy={hero,level,mortal,movement,seeds,enemy_catalog_version:release,snapshot:snapshotPath,baseline_without_c288:baseline,
    scope:mortal?'mortal AI audit; victories and deaths recorded separately, no balance certification':'invulnerable full-wave technical execution; not win-rate/balance evidence',
    guaranteed_skills:false,require_max_skills:false,source:'authenticated get_game_config; explicit test-only harness fixtures'};
const save=status=>fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify({status,source_fingerprint:sourceFingerprint,policy,results},null,2)+'\n');
save('RUNNING');
async function worker(){while(next<cases.length){
    const test=cases[next++],id=test.stage+'_'+test.mode+'_'+test.seed,output=path.join(destination,id+'.json');
    fs.rmSync(output,{force:true});
    const result=await new Promise(resolve=>{
        let log='',timedOut=false;
        const child=spawn(godot,['--headless','--fixed-fps','60','--path',client,'--scene','res://tests/CampaignRecommendationHarness.tscn',
            '--log-file',path.join(destination,id+'.engine.log'),'--quit-after','200000','--','--data='+fixture,'--stage='+test.stage,
            '--difficulty='+test.mode,'--hero='+hero,'--level='+test.level,'--target-wave='+test.waves,'--seed='+test.seed,
            '--mortal='+mortal,'--movement='+movement,'--require-max-skills=false','--guarantee-skills=false','--native-elements=true',
            '--speed=12','--timeout=1800','--output='+output],{windowsHide:true});
        const timer=setTimeout(()=>{timedOut=true;child.kill();},180000);
        child.stdout.on('data',data=>log+=data);child.stderr.on('data',data=>log+=data);
        child.on('error',error=>{clearTimeout(timer);resolve({execution_pass:false,error:error.message});});
        child.on('close',code=>{
            clearTimeout(timer);fs.writeFileSync(path.join(destination,id+'.log'),log);
            let data={};try{data=JSON.parse(fs.readFileSync(output,'utf8'));}catch{}
            const won=code===0&&data.status==='PASS';
            const died=mortal&&code===2&&data.status==='FAIL'&&data.reason==='hero_died';
            const clean=!timedOut&&log.includes('C218_RECOMMENDATION_RESULT=')&&!/SCRIPT ERROR:|ERROR:|instances leaked/.test(log)&&data.arc_mode_missing_warning===0;
            resolve({...data,exit:code,timed_out:timedOut,cleared:won,execution_pass:clean&&(won||died)});
        });
    });
    results.push({...result,requested:test});save('RUNNING');
    console.log(`${results.length}/${cases.length} ${id} ${result.execution_pass?(result.cleared?'CLEAR':'DEATH'):'ERROR'} W${result.current_wave||0}`);
}}
(async()=>{
    await Promise.all(Array.from({length:3},worker));
    const unchanged=sourceFingerprint===fingerprint(),ok=unchanged&&results.every(row=>row.execution_pass);
    const status=ok?(mortal?'COMPLETED_MORTAL_AUDIT':'PASS'):'FAIL';save(status);
    const summary={status,source_unchanged:unchanged,cases:cases.length,clears:results.filter(row=>row.cleared).length,deaths:results.filter(row=>row.reason==='hero_died').length,report:path.join(destination,'report.json')};
    fs.writeFileSync(path.join(destination,'summary.json'),JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify(summary));if(!ok)process.exitCode=1;
})().catch(error=>{console.error(error.message);save('FAIL');process.exitCode=1;});
