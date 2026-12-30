const path=require('path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const config=JSON.parse(read('data/trial_tower.json'));
const heroes=JSON.parse(read('data/heroes.json'));
const skills=JSON.parse(read('data/skills.json'));
const progression=JSON.parse(read('data/progression.json'));
const heroDomains=JSON.parse(read('data/hero_domains.json'));
const c=vm.createContext({console,Date,Math,readContentConfig:()=>config,parseJsonb:value=>typeof value==='string'?JSON.parse(value):value,parseJsonObject:value=>typeof value==='string'?JSON.parse(value):value});
vm.runInContext(read('nakama/data/modules/build/seed.js'),c);
vm.runInContext(read('nakama/data/modules/build/hero_domain_rpc.js'),c);
vm.runInContext(read('nakama/data/modules/build/trial_tower_v2.js'),c);
vm.runInContext(read('nakama/data/modules/build/progression_rpc.js'),c);
Object.assign(c,{towerRewardEntries:(_nk,x)=>x,cpObject:x=>x||{},cpArray:x=>Array.isArray(x)?x:[],PROGRESSION_MAX_LEVEL:99,
 readCombatPowerCatalog:()=>({heroes,items:[],progression:{combat_power:{},element_combat:{}}}),cpEquipped:()=>[],cpApplyEquipment:x=>({...x}),thanLuanStats:()=>({}),thanLuanBattleSnapshot:()=>({}),thanLuanConfig:()=>progression.than_luan,hdReadBundle:()=>heroDomains,sweepCombatError:()=>false,
 talismanCreateStageRun:()=>({run:{run_id:'element-run',stage_id:'stage_trial_tower',status:'active',expires_at_ms:Date.now()+60000},version:'v'})});
for(const hero of heroes)for(let floor=1;floor<=30;floor++){
 let stored;
 const nk={storageRead:refs=>refs.filter(r=>r.collection!=='player_combat_items'&&r.collection!=='player_stage_runs').map(r=>({...r,version:'v',value:r.collection==='player_profiles'?{level:80,than_luan:{level:10},element_affinities:{water:100,fire:50,earth:40,wood:30,metal:20},elements:{water:5}}:r.collection==='player_heroes'?{heroes:[{hero_id:hero.id,owned:true,level:30,current_attribute:{hp:1000,atk:100,def:20,attack_speed:100}}]}:r.collection==='player_trial_tower'?{highest_cleared:30,tickets:20,last_ticket_day:Math.floor((Date.now()+7*3600000)/86400000)}:{}})),storageWrite:rows=>{const r=rows.find(r=>r.collection==='player_stage_runs');if(r)stored=r.value;},sqlQuery:(q,args)=>{
  if(q.includes("key='progression'"))return [{value:progression}];
  if(q.includes('SELECT * FROM game_heroes'))return heroes;
  if(q.includes('FROM game_items')||q.includes('FROM admin_trial_tower_releases')||q.includes('game_hero_domain_config'))return [];
  if(q.includes('FROM game_skills')){const h=heroes.find(h=>h.id===args[0]);assert(h,'Unknown hero in tower fixture');return skills.filter(s=>h.skill_pool.includes(s.id));}
  if(q.includes('FROM game_heroes')){const h=heroes.find(h=>h.id===args[0]);assert(h,'Unknown hero in tower fixture');return [{attributes:h.attributes,level_up_stats:h.level_up_stats,balance_x:h.balance_x,formula_version:h.formula_version,balance_stats:h.balance_stats,combat_rates:h.combat_rates}];}
  throw Error('Unexpected tower element-cycle fixture SQL: '+q);
 }};
 const response=JSON.parse(c.startTrialTower({userId:'u'},{warn(){}},nk,JSON.stringify({floor,hero_id:hero.id,request_id:'cycle_test'})));
 assert(response.success,JSON.stringify(response));
 const run=response.run,floorDef=config.floors[floor-1],opponent=heroes.find(h=>h.id===floorDef.hero_id);
 assert.equal(run.demon_hero_id, opponent.id);
 assert.equal(run.demon_element, opponent.element);
 assert.equal(run.demon_attributes_precomputed, true);
 assert(run.demon_draft_catalog.filter(x=>x.skill_id).every(x=>opponent.skill_pool.includes(x.skill_id)));
 assert(Object.keys(run.demon_skill_levels).every(id=>opponent.skill_pool.includes(id)));
 assert.equal(run.stat_multiplier, floorDef.stat_multipliers.hp);
 // Verify Than Luan & Domain transitions: 1..10 off, 11..20 TL mirror / Domain off, 21..30 TL mirror / Domain fixed
 assert.equal(run.demon_than_luan_level, floor >= 11 ? 10 : 0);
 assert.equal(run.demon_domain_level, floor >= 21 ? floorDef.domain.level : 0);
 // Submit legal hero upgrades and verify AI uses its independent catalog.
 let levels={...run.skill_levels},picks=[];
 for(let i=0;i<19;i++){const choice=run.draft_catalog.find(x=>c.towerDraftLegal(x,levels));picks.push(choice.id);c.towerDraftApply(choice,levels);}
 nk.storageRead=()=>[{value:stored,version:'v'}];
 const prepared=JSON.parse(c.prepareTrialTower({userId:'u'},{},nk,JSON.stringify({run_id:run.run_id,picks})));
 assert(prepared.success,JSON.stringify(prepared));
 assert.equal(prepared.run.demon_picks.length,19);
 assert(prepared.run.demon_picks.every(id=>run.demon_draft_catalog.some(x=>x.id===id)));
}
console.log('PASS tower V2 10x30 matrix: every hero x 30 floors, direct demon_hero_id, V2 precomputed attributes, Than Luan/Domain transitions and AI draft');
