const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../nakama/data/modules/build/inventory_rpc.js'), 'utf8');
const context = {
  characterContext: () => null,
  parseJsonb: value => value,
};
vm.runInNewContext(source + '\nglobalThis.settle = settleCombatItems;', context);

const rows = [
  {collection:'player_combat_items', version:'pouch-v1', value:{
    run_id:'run-1', mode:'campaign', items:{}, events:[], current:{},
    started_at_ms:Date.now(), closed:false, valid:true, inventory_revives:0,
    ledger_backed:true,
  }},
  {collection:'player_inventory', version:'inventory-v1', value:{items:[{item_id:'example',quantity:2}]}},
  {collection:'player_stage_runs', version:'stage-v1', value:{run_id:'run-1',mode:'campaign',status:'active',expires_at_ms:Date.now()+60000,item_revives:0}},
  {collection:'player_profiles', version:'profile-v1', value:{resources:{gold:1}}},
];
let persistedReceipt;
let legacyReceipt = null;
const nk = {
  storageRead: () => rows,
  sqlQuery: (_sql, args) => {
    persistedReceipt = JSON.parse(args[6]);
    return [{result:legacyReceipt || persistedReceipt}];
  },
};
const ctx = {userId:'owner-1',env:{LOG_COMBAT_POUCH_LEDGER_ENABLED:'true'}};
const report = JSON.stringify({run_id:'run-1',mode:'campaign',close:false,current:{},events:[]});
assert.deepEqual(JSON.parse(context.settle(ctx,null,nk,report)),{success:true,closed:false});
assert.deepEqual(persistedReceipt,{success:true,closed:false});
assert.equal(Object.hasOwn(persistedReceipt,'inventory'),false);
legacyReceipt = {success:true,closed:false,inventory:[{item_id:'example',quantity:2}]};
assert.deepEqual(JSON.parse(context.settle(ctx,null,nk,report)),legacyReceipt);
console.log('PASS compact combat pouch checkpoint response and persisted receipt');
