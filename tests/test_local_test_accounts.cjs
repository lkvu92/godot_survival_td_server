// C303 read-only acceptance of the reviewed local operator plan, not a grant test RPC.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve(__dirname,'../../tmp/test-accounts-extension');
const p=JSON.parse(fs.readFileSync(path.join(dir,'grant-plan.json'),'utf8'));
const config=JSON.parse(fs.readFileSync(path.join(dir,'config-plan.json'),'utf8'));
assert.equal(p.summary.length,11);assert.equal(p.writes.length,20);assert.equal(p.stackables.length,100);assert.equal(p.talismans.length,30);
const unrelated=structuredClone(config.next);unrelated.persistent_leveling=config.before.persistent_leveling;assert.deepEqual(unrelated,config.before);
assert.equal(config.next.persistent_leveling.max_user_level,99);assert.equal(config.next.persistent_leveling.user_exp_required[98],0);
const instanceIds=new Set();
for(const row of p.summary){const before=p.backup.find(x=>x.user.email===row.email),write=p.writes.find(x=>x.user_id===before.user.id&&x.collection==='player_profiles');assert(write);assert.equal(write.value.level,row.level);
 assert(write.key==='s0000:g1:main');assert(row.clear_modes===row.clear_stages*3);
 for(const mode of ['normal','epic','legend'])assert(write.value.completed_stage_levels.some(x=>x.level_id===mode));
 if(row.new_account){assert.deepEqual(write.value.resources,{gold:100000000,gems:1000000});assert.equal(write.value.exp,0);assert.equal(write.value.vip,9);const inventory=p.writes.find(x=>x.user_id===before.user.id&&x.collection==='player_inventory').value.items;
  for(const id of p.stackables)assert.equal(inventory.filter(x=>x.item_id===id).reduce((n,x)=>n+x.quantity,0),1000);
  for(const id of p.talismans){const items=inventory.filter(x=>x.item_id===id&&x.instance_id);assert.equal(items.length,1);assert.equal(items[0].durability,items[0].max_durability);assert(!instanceIds.has(items[0].instance_id));instanceIds.add(items[0].instance_id);}
 }else{const old=before.records.find(x=>x.collection==='player_profiles').value;for(const key of ['level','exp','resources','vip','breakthrough'])assert.deepEqual(write.value[key],old[key]);}
}
assert.equal(instanceIds.size,90);
console.log('PASS C303: eleven-account allowlist, isolated writes, preserved existing resources/EXP, cap99, 100stackables and90unique complete talisman instances');
