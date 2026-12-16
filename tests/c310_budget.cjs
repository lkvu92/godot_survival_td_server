// Read-only local calibration. The fixed encounter isolates modifiers from AI/skill choice.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const started = new Date();
const ctx = vm.createContext({});
for (const file of ['seed','combat_power','server_context','meridian_rpc','progression_rpc'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build',file+'.js'),'utf8'),ctx);
const sql = `
BEGIN READ ONLY;
SELECT jsonb_build_object(
 'p',(SELECT value FROM game_config WHERE key='progression'),
 'heroes',(SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM game_heroes h),
 'nodes',(SELECT jsonb_agg(to_jsonb(n) ORDER BY order_index,id) FROM game_meridian_nodes n),
 'items',(SELECT jsonb_agg(to_jsonb(i)) FROM game_items i WHERE id='talisman_1' AND active),
 'roots',(SELECT jsonb_agg(to_jsonb(r)) FROM game_spirit_root_levels r));
ROLLBACK;`;
const db = JSON.parse(execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c',
  'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],{input:sql,maxBuffer:32*1024*1024}));
const {p,nodes,heroes,items,roots} = db;
const matrix = {...p.element_combat,root_levels:{}};
for (const root of roots) {
  const entry = root.attributes.find(a=>a.code==='affinity_amplification_pct');
  (matrix.root_levels[root.root_id] ??= {})[root.level] = entry?.value || 0;
}
const systems = ['meridian','root','law','talisman'];
const unlocked = new Set();
for (const node of nodes) {
  assert(!node.parent_id || unlocked.has(node.parent_id),node.id);
  unlocked.add(node.id);
}
const meridian = fraction => ctx.mrdComputeStatsFromIds(db,nodes.slice(0,Math.floor(nodes.length*fraction)).map(n=>n.id));
const early = meridian(0.15);
assert.equal(early.atk,1548);
const round = n => Math.round(n*10000)/10000;
function damage(atk,defender,element,profile={},raw=atk.atk) {
  const result=ctx.thienDaoDamageCore({raw_damage:raw,attack_element:element,allow_crit:false},
      atk,defender,profile,{},matrix,31,1);
  assert(!result.error && result.damage>0);
  return result.damage;
}
function simulate(hero,level,fraction,active) {
  const enabled = name => active.includes(name);
  const equipment = enabled('talisman') ? ctx.cpEquipped([{item_id:'talisman_1',is_equipped:true,
    level:Math.ceil(items[0].attributes.max_level*fraction),durability:100}],items) : [];
  assert.equal(equipment.length,Number(enabled('talisman')));
  const raw = ctx.cpHeroAttributes(hero,level,p);
  const geared = ctx.cpApplyEquipment(raw,equipment,p.combat_power,matrix);
  const stats = ctx.mrdApplyStatsToAttributes(geared,enabled('meridian')?meridian(fraction):{},matrix,p.combat_power);
  if(enabled('law')) Object.assign(stats,ctx.thanLuanStats({level,than_luan:{level:Math.ceil(fraction*p.than_luan.max_level)}},p.than_luan));
  const element = hero.element;
  const rootLevel=enabled('root')?Math.ceil(fraction*Math.max(...Object.keys(matrix.root_levels[element]).map(Number))):0;
  const profile = {affinities:{[element]:100},levels:{[element]:rootLevel}};
  const target = {hp:100000,atk:1000,def:500};
  const basic = damage(stats,target,'neutral',profile,stats.atk*p.combat_power.basic_damage_multiplier);
  const skill = damage(stats,target,element,profile);
  const dps = basic*stats.attack_speed/100+skill;
  const incoming = damage(target,stats,'neutral');
  return {atk:round(stats.atk),def:round(stats.def),hp:round(stats.hp),dps:round(dps),
    secondsToKill:round(target.hp/dps),secondsToDie:round(stats.hp/incoming)};
}
const rows=[];
for (const hero of heroes) for (const level of [10,30,50,70,99]) {
  const bare=simulate(hero,level,0,[]);
  for (const [tier,fraction] of Object.entries({Low:0.15,Mid:0.5,Max:1})) {
    const all=simulate(hero,level,fraction,systems);
    const contributions={};
    for(const key of systems) {
      const only=simulate(hero,level,fraction,[key]);
      const without=simulate(hero,level,fraction,systems.filter(k=>k!==key));
      contributions[key]={only,without,soloDpsPct:round(100*(only.dps/bare.dps-1)),
        marginalDps:round(all.dps-without.dps),marginalSurvival:round(all.secondsToDie-without.secondsToDie)};
    }
    rows.push({hero:hero.id,level,tier,bare,all,contributions});
  }
}
assert.equal(rows.length,75);
const defense = [0,100,500,1000,2000].map(def=>{
  const hit = damage({atk:10000},{def},'neutral');
  assert(Math.abs(hit-10000*100/(100+def))<1e-8);
  return {def,percentReceived:round(hit/100)};
});
const defenseModels = [10,30,50,70,99].map(level=>{
  const bareDef = ctx.cpHeroAttributes(heroes[0],level,p).def;
  const kLevel = 100 + 4 * (level - 1);
  return {
    level,
    bareDef: round(bareDef),
    baselineK100At500: round(100 * 100 / (100 + 500)),
    baselineK100At1000: round(100 * 100 / (100 + 1000)),
    growthDefHalfPct: round(100 * 100 / (100 + bareDef * 0.5)),
    growthDefQuarterPct: round(100 * 100 / (100 + bareDef * 0.25)),
    kByLevelAt500: round(100 * kLevel / (kLevel + 500)),
    kByLevelAt1000: round(100 * kLevel / (kLevel + 1000)),
    kValue: kLevel
  };
});
const meridianMitigations = [10,30,50,70,99].map(level=>{
  const bare = simulate(heroes[0],level,0,[]);
  const rawLow = simulate(heroes[0],level,0.15,['meridian']);
  const realmCapFrac = Math.min(0.15, Math.max(0.02, level / 99 * 0.25));
  const realmCapped = simulate(heroes[0],level,realmCapFrac,['meridian']);
  const mLow = meridian(0.15);
  const hybridAtk = bare.atk * (1 + Math.min(0.35, (mLow.atk || 0) / 4500)) + (mLow.atk || 0) * 0.1;
  return {
    level,
    bareAtk: bare.atk,
    rawLowAtk: rawLow.atk,
    rawLowSoloDpsPct: round(100 * (rawLow.dps / bare.dps - 1)),
    realmCapFraction: round(realmCapFrac),
    realmCappedAtk: realmCapped.atk,
    realmCappedSoloDpsPct: round(100 * (realmCapped.dps / bare.dps - 1)),
    hybridAtk: round(hybridAtk),
    hybridAtkRatio: round(hybridAtk / bare.atk)
  };
});
assert.equal(defenseModels.length,5);
assert.equal(meridianMitigations.length,5);
console.log(JSON.stringify({started,finished:new Date(),status:'PASS',test:'C310 isolated power budget',
  scope:'Local V1 DB. Prefix order by order_index, parents checked. Account level = hero level. Low/Mid/Max = 15/50/100% per track. One talisman_1, affinity 100. No claims about acquisition time or player distributions.',
  encounter:'100k HP, 500 DEF, one 1000 ATK neutral hit/s. Hero uses basic attacks plus one 100% elemental hit/s. No crit, dodge, healing, control or active talisman. Analytical, not stage simulation.',
  earlyMeridian:early,defense,defenseModels,meridianMitigations,
  defenseDecision:'Keep C240 100/(100+DEF) contract; prefer tuning V2 DEF growth and realm-capping flat Meridian bonuses rather than mutating shared damage constant.',
  rows},null,2));
