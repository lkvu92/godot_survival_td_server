'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=file=>JSON.parse(fs.readFileSync(path.join(__dirname,'../data',file),'utf8'));
const roots=read('spirit_roots.json');
const progression=read('progression.json');
const costs=Array.from({length:10},(_,i)=>i*4);
assert.equal(roots.length,5);
for(const root of roots){
 assert.equal(root.levels.length,30,root.id);
 for(const row of root.levels){
  const tier=Math.floor((row.level-1)/10);
  if(row.level===1){assert.deepEqual(row.materials,[],`${root.id}:1 free stones`);continue;}
  const material=row.materials[0];
  assert.equal(row.materials.length,1,`${root.id}:${row.level}`);
  assert.equal(Number(material.quantity),4*(row.level-1),`${root.id}:${row.level}`);
  assert.equal(material.item_id,tier===2?`rune_${root.id}_high`:`stone_${root.id}_${tier===0?'low':'medium'}`);
 }
}
for(const tier of progression.element_upgrade.tiers)assert.deepEqual(tier.stone_quantities,Array.from({length:10},(_,i)=>4*(tier.target_level_min+i-1)));
for(const row of progression.than_luan.levels){
 assert.equal(Number(row.cost.quantity),4*(row.level-1),`Pháp Tắc ${row.level}`);
 assert.equal(row.cost.item_id,row.level===1?'':row.level<=10?'law_fragment_low':row.level<=20?'law_fragment_medium':'law_fragment_high');
}
console.log('PASS shared material costs: five spirit roots and 50 Pháp Tắc levels');
