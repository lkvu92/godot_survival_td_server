const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.join(__dirname,'..');
const heroes=JSON.parse(fs.readFileSync(path.join(root,'data/heroes.json'),'utf8'));
const progression=JSON.parse(fs.readFileSync(path.join(root,'data/progression.json'),'utf8'));
const ctx=vm.createContext({parseJsonb:x=>x,parseJsonObject:x=>typeof x==='string'?JSON.parse(x):x});
for(const file of ['seed','progression_rpc','player_rpc'])vm.runInContext(fs.readFileSync(path.join(root,'nakama/data/modules/build',file+'.js'),'utf8'),ctx);
const calc=vm.runInContext('progressionHeroAttributes',ctx),canonical=vm.runInContext('canonicalHeroStates',ctx);
const configured={sqlQuery(sql,args){return JSON.parse(JSON.stringify(sql.includes("FROM game_config")?[{value:{persistent_leveling:progression.persistent_leveling}}]:sql.includes('WHERE id')?heroes.filter(h=>h.id===args[0]):heroes));}};
const near=(a,b)=>assert(Math.abs(a-b)<Math.max(1,Math.abs(b))*1e-9,`${a} != ${b}`);
assert.equal(heroes.length,10);
for(const hero of heroes){
 assert(hero.balance_x.length>0);
 for(const level of [1,20,30,31,40,50,51,60,70,80,99]){
  const a=calc(configured,hero.id,level);
  const band=hero.balance_x.find(b=>b.from_level<=level&&level<=b.to_level);
  const caps={crit_rate:[0,1],crit_damage:[1,10],regen_percent_per_10s:[0,.1],luck:[0,70]};
  for(const [key,growth] of Object.entries(hero.level_up_stats)){
   const expected=(hero.attributes[key]||0)+(level-1)*growth*band.factor;
   const [min,max]=caps[key]||[-Infinity,Infinity];
   near(a[key],Math.max(min,Math.min(max,expected)));
  }
  const input={heroes:[{hero_id:hero.id,owned:true,level,exp:123,current_attribute:{hp:-1}}]};
  const loaded=canonical(configured,input).find(row=>row.hero_id===hero.id);
  near(loaded.current_attribute.hp,a.hp);
  near(loaded.current_attribute.attack_speed,a.attack_speed);
  assert.equal(loaded.exp,123);
  assert.equal(loaded.level,level);
 }
}
console.log('PASS C238 V2 configured hero growth and profile refresh: ten heroes at levels 1,20,30,31,40,50,51,60,70,80,99');
const sharedHero=JSON.parse(JSON.stringify(heroes[4]));
const sharedNk={sqlQuery(sql){return sql.includes('FROM game_config')?[{value:progression}]:[sharedHero];}};
const originalBase=JSON.stringify(sharedHero.attributes);
const first=calc(sharedNk,'hero_5',70);
const second=calc(sharedNk,'hero_5',70);
near(first.atk,second.atk);
assert.equal(JSON.stringify(sharedHero.attributes),originalBase,'growth mutated the shared catalog row');
// Frozen endpoints protect H1?5 against another conversion and lock the new role targets.
const targets=[
 [64750.26,1948.71,249.67],[28564.64,4186.92,289.57],[30159.70,1758.46,750.32],
 [30493.12,1948.71,320.58],[38569.48,2703.79,444.89],[35434,2942,389.91],
 [36170.75,1987.72,631.47],[36907.5,2428.28,419.98],[42064.75,3088.35,555.79],[30286.75,3455.72,300.20]
];
for(const [i,target] of targets.entries()){
 const id='hero_'+(i+1), a=calc(configured,id,99);
 for(const [j,k] of ['hp','atk','def'].entries())assert(Math.abs(a[k]-target[j])<.011,id+' '+k);
}
// Legacy replay without V2 bands still uses multiplicative core stats.
const legacy={sqlQuery(sql){return sql.includes('FROM game_config')?[{value:progression}]:[{
 attributes:{hp:100,atk:10,crit_rate:.05},level_up_stats:{hp:1.06,atk:1.075,crit_rate:.004}
}];}};
for(const level of [1,30,50,70]){
 const a=calc(legacy,'hero_1',level);
 near(a.hp,100*1.06**(level-1));near(a.atk,10*1.075**(level-1));near(a.crit_rate,.05+.004*(level-1));
}
console.log('PASS C238 v1.3 endpoints and historical growth');
