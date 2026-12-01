const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const context=require('../tools/enemy_catalog_db.cjs').runtime();
vm.runInContext(fs.readFileSync(path.resolve(__dirname,'../nakama/data/modules/build/portal_admin_rpc.js'),'utf8'),context);
const admin={userId:'11111111-1111-4111-8111-111111111111',env:{CONFIG_ADMIN_USER_ID:'11111111-1111-4111-8111-111111111111'}},logger={error(){}};
const uid='22222222-2222-4222-8222-222222222222';
const request=(action,body,nk,identity=admin)=>JSON.parse(context.portalAdminRead(identity,logger,nk,JSON.stringify(body),action));
const updateChar=(body,nk,identity=admin)=>JSON.parse(context.rpcPortalCharacterUpdate(identity,logger,nk,JSON.stringify(body)));

for(const action of ['users_list','user_get','catalog_get','orders_list','order_get','ads_list','reconciliation','character_get','inventory_get','character_logs_list'])assert.equal(request(action,{}, {sqlQuery(){throw Error('SQL must not run before authorization');}},{userId:'other',env:admin.env}).code,403);
assert.equal(updateChar({},{sqlQuery(){throw Error('SQL must not run before authorization');}},{userId:'other',env:admin.env}).code,403);

for(const body of [{sort_by:'username;DROP TABLE users'},{limit:10001},{status:'unknown'},{search:'x'.repeat(161)},{page:-1}])assert.equal(request('users_list',body,{sqlQuery(){throw Error('SQL must not run for invalid filters');}}).code,400);
assert.equal(request('user_get',{id:'not-a-uuid'},{sqlQuery(){throw Error('SQL must not run for invalid UUID');}}).code,400);
for(const action of ['character_get','inventory_get','character_logs_list']) {
  assert.equal(request(action,{user_id:'bad-uuid',server_id:'s001'},{sqlQuery(){throw Error('SQL must not run for invalid UUID');}}).code,400);
  assert.equal(request(action,{user_id:uid,server_id:'BAD-SERVER!'},{sqlQuery(){throw Error('SQL must not run for invalid server ID');}}).code,400);
  assert.equal(request(action,{user_id:uid,server_id:'s001'},{sqlQuery(){return [];}}).code,404);
}
assert.equal(request('inventory_get',{user_id:uid,server_id:'s001',page:0},{sqlQuery(){throw Error('SQL must not run for invalid pagination');}}).code,400);
assert.equal(request('inventory_get',{user_id:uid,server_id:'s001',limit:101},{sqlQuery(){throw Error('SQL must not run for invalid pagination');}}).code,400);
assert.equal(updateChar({user_id:'bad',server_id:'s001',generation:1,reason:'test reason',vip:1},{sqlQuery(){throw Error('SQL must not run');}}).code,400);
assert.equal(updateChar({user_id:uid,server_id:'s001',generation:1,reason:'no',vip:1},{sqlQuery(){throw Error('SQL must not run');}}).code,400);
assert.equal(updateChar({user_id:uid,server_id:'s001',generation:1,reason:'Valid admin reason'},{sqlQuery(){throw Error('SQL must not run');}}).code,400);
assert.equal(updateChar({user_id:uid,server_id:'s001',generation:1,reason:'Valid admin reason',vip:1},{sqlQuery(){return [];}}).code,404);

const calls=[];const nk={sqlQuery(sql,args=[]){calls.push({sql,args});if(sql.includes('total_orders'))return [{total_orders:1,fulfilled_orders:0,pending_orders:0}];if(sql.includes('GROUP BY f.currency'))return [{currency:'USD',total_amount:'9007199254740993.123456789',refunded_amount:'0'}];return [{id:'order-1',user_id:uid,product_id:'p',status:'superseded',platform:'android',target_server_id:'s002',target_generation:2,created_at:'2026-11-06T00:00:00Z',reward_snapshot:[],original_amount:null,currency:null}];}};
const value=request('orders_list',{user_id:uid,server_id:'s002',generation:2,search:"x' OR TRUE --",limit:1},nk);assert.equal(value.success,true);assert.equal(value.data.orders[0].status,'superseded');assert.equal(value.data.orders[0].amount,'');assert.equal(value.data.stats.revenue_by_currency[0].total_amount,'9007199254740993.123456789');assert(calls.every(c=>!c.sql.includes("x' OR TRUE --")));assert(calls.every(c=>c.args.some(a=>String(a).includes("x' OR TRUE --"))));
assert(calls.some(c=>c.sql.includes('o.user_id=$1')&&c.sql.includes('o.target_server_id=$2')&&c.sql.includes('o.target_generation=$3')&&c.args[0]===uid&&c.args[1]==='s002'&&c.args[2]===2));

const policy={schema_version:1,revision:1,lookback_days:30,pending_grace_seconds:60,delivery_grace_seconds:60};assert.equal(context.portalReportSql(policy),require('../tools/payment_reconciliation.cjs').reportSql(policy));assert.throws(()=>context.portalValidatePolicy({...policy,lookback_days:999}));
assert.equal(request('reconciliation',{}, {sqlQuery(){return [];}}).code,503);
assert.equal(request('order_get',{order_id:'missing'}, {sqlQuery(){return [];}}).code,404);

// C270 v1.2.0: server-scoped character get/update, inventory get, logs list, and enriched user get
const storageState={'s002:g1:main':{collection:'player_profiles',key:'s002:g1:main',userId:uid,version:'v1',value:{display_name:'Bạch Vân',level:12,exp:450,vip:2,stamina:30,resources:{gold:5000,gems:120}}},'s002:g1:name':{collection:'player_identity',key:'s002:g1:name',userId:uid,version:'vn1',value:{display_name:'Bạch Vân',name_changes_used:0}}};
const auditInserts=[];
let ledgerActive=true;
const charNk={
  sqlQuery(sql,args=[]){
    if(sql.startsWith('SELECT log_economy.admin_character_update')){
      assert.equal(args[0],admin.userId);assert.equal(args[1],uid);assert.equal(args[2],'s002');assert.equal(args[3],1);
      const row=storageState['s002:g1:main'];assert.equal(args[4],row.version);
      const patch=JSON.parse(args[5]);const next=Object.assign({},row.value,patch);
      storageState['s002:g1:main']=Object.assign({},row,{value:next,version:row.version+'-next'});
      auditInserts.push({atomic:true,args});
      return [{result:{success:true,data:{profile:next,storage_version:row.version+'-next'}}}];
    }

    if(sql.includes('FROM player_characters c')&&sql.includes('WHERE c.account_id=$1::uuid AND c.server_id=$2'))return [{user_id:uid,server_id:'s002',server_name:'Thiên Đạo S2',server_status:'open',generation:1,status:'ready',created_at:'2026-11-01T00:00:00Z',last_entered_at:'2026-11-18T00:00:00Z'}];
    if(sql.includes('player_profiles')&&sql.includes('player_heroes'))return [{collection:'player_profiles',key:'s002:g1:main',value:JSON.stringify(storageState['s002:g1:main'].value),version:'v1',update_time:'2026-11-18T00:00:00.000Z'},{collection:'player_heroes',key:'s002:g1:states',value:JSON.stringify({heroes:[{hero_id:'hero_1',level:5,owned:true}]}),version:'vh1',update_time:'2026-11-18T00:00:00.000Z'}];
    if(sql.includes('FROM game_heroes'))return [{id:'hero_1',display_name:'Băng Tâm Tiên Tử',element:'water'}];
    if(sql.includes('to_regclass'))return [{ok:true}];
    if(sql.includes('information_schema.columns'))return [{1:1}];
    if(sql.includes('FROM log_economy.resource_balance'))return ledgerActive?[{1:1}]:[];
    if(sql.includes("collection='player_inventory'"))return [{value:JSON.stringify({items:[{item_id:'talisman_1',instance_id:'inst-1',quantity:1,level:3,durability:90,is_equipped:true},{item_id:'spirit_stone_small',quantity:25}]}),update_time:'2026-11-18T10:00:00.000Z'}];
    if(sql.includes('FROM game_items'))return [{id:'talisman_1',display_name:'Thanh Phong Kiếm',category:'talisman',rarity:'epic',icon_id:'tal_1',stackable:false,max_stack:1,tags:['talisman'],active:true},{id:'spirit_stone_small',display_name:'Linh Thạch Hạ Phẩm',category:'material',rarity:'common',icon_id:'mat_1',stackable:true,max_stack:999,tags:['material'],active:true}];
    if(sql.includes("collection='player_item_requests'"))return [{key:'s002:g1:req-1',value:JSON.stringify({created_at:1763500000000,fingerprint:'["use_consumable","spirit_stone_small"]',asset_changes:[{type:'item',id:'spirit_stone_small',delta:-1,balance_after:24}]}),created_iso:'2026-11-18T00:00:00.000Z'}];
    if(sql.includes("collection='player_mail_deliveries'"))return [{key:'s002:g1:m_abc',value:JSON.stringify({source_type:'system',source_id:'mail_1',claimed_at_ms:1763501000000,asset_changes:[{type:'resource',id:'gems',delta:100}]}),updated_iso:'2026-11-18T00:16:40.000Z'}];
    if(sql.includes('FROM log_economy.resource_operation'))return [{operation_id:'op-1',source:'spend_resource',ref_id:'r-1',command_hash:'a'.repeat(64),has_hot_receipt:true,created_iso:'2026-11-18T01:00:00.000Z',entries_raw:JSON.stringify([{type:'resource',id:'gold',delta:-100,balance_after:4900}])}];
    if(sql.includes('FROM log_economy.match_session'))return [{match_id:'m-1',request_id:'mr-1',mode:'campaign',rule_version:'v2',status:'settled',verdict:'accepted',event_iso:'2026-11-18T02:00:00.000Z',started_iso:'2026-11-18T01:55:00.000Z'}];
    if(sql.includes('FROM monetization_ad_rewards'))return [{ad_session_id:'ad-1',placement_id:'stamina_dialog_ad',reward_type:'stamina',reward_amount:15,status:'granted',delivery_source:'ad',event_iso:'2026-11-18T03:00:00.000Z'}];
    if(sql.includes("collection='gift_code_redemptions'"))return [{code:'TANTHU',value:JSON.stringify({request_id:'gc-1',server_id:'s002',generation:1,mail_ids:['m1'],redeemed_at_ms:1763502000000}),created_iso:'2026-11-18T00:30:00.000Z'}];
    if(sql.includes('FROM admin_character_audit'))return [{id:'1',actor_id:admin.userId,action:'character_profile_update',before_data:'{"vip":2}',after_data:'{"vip":3}',reason:'Support fix',created_iso:'2026-11-18T04:00:00.000Z'}];
    if(sql.includes('FROM users u'))return [{id:uid,username:'u2',display_name:'U2',avatar_url:'',email:null,lang_tag:'vi',location:'',timezone:'',create_time:'2026-11-01',update_time:'2026-11-18',verify_time:'1970-01-01',disable_time:'1970-01-01',custom_id:null,server_id:'s002',server_name:'Thiên Đạo S2',char_generation:1,deletion_status:null,soft_deleted_at:null,restore_until:null,wallet:'{}'}];
    if(sql.includes("FROM storage")&&sql.includes("collection = 'compliance_activation'"))return [];
    if(sql.includes("FROM player_characters c")&&sql.includes("WHERE c.account_id = $1::uuid"))return [{server_id:'s002',server_name:'Thiên Đạo S2',server_status:'open',generation:1,status:'ready',created_at:'2026-11-01',last_entered_at:'2026-11-18',character_name:'Bạch Vân',level:12,vip:2,inventory_count:2}];
    if(sql.includes('FROM game_servers')&&sql.includes("status <> 'deleted'"))return [{server_id:'s001',display_name:'Thiên Đạo S1',status:'open',generation:1},{server_id:'s002',display_name:'Thiên Đạo S2',status:'open',generation:1}];
    return [];
  },
  sqlExec(sql,args=[]){if(sql.includes('INSERT INTO admin_character_audit'))auditInserts.push({sql,args});},
  storageRead(refs){return refs.map(r=>storageState[r.key]).filter(Boolean);},
  storageWrite(writes){return writes.map(w=>{storageState[w.key]=Object.assign({},w,{version:w.version+'-next'});return{collection:w.collection,key:w.key,userId:w.userId,version:w.version+'-next'};});},
};

const charRes=request('character_get',{user_id:uid,server_id:'s002'},charNk);
assert.equal(charRes.success,true);assert.equal(charRes.data.character.server_id,'s002');assert.equal(charRes.data.profile.level,12);assert.equal(charRes.data.heroes[0].display_name,'Băng Tâm Tiên Tử');assert.equal(charRes.data.has_economy_ledger,true);

// Ledger blocks direct level/exp/stamina edits (409), allows VIP/name edits with audit
assert.equal(updateChar({user_id:uid,server_id:'s002',generation:1,level:99,reason:'Hỗ trợ nâng cấp'},charNk).code,409);
const vipUp=updateChar({user_id:uid,server_id:'s002',generation:1,expected_version:storageState['s002:g1:main'].version,vip:3,display_name:'Bạch Vân Tiên',reason:'Bù quyền lợi VIP'},charNk);
assert.equal(vipUp.success,true);assert.equal(vipUp.data.profile.vip,3);assert.equal(vipUp.data.profile.display_name,'Bạch Vân Tiên');assert.equal(auditInserts.length,1);

ledgerActive=false;
const lvlUp=updateChar({user_id:uid,server_id:'s002',generation:1,expected_version:storageState['s002:g1:main'].version,level:15,reason:'Sửa lỗi rollback cấp độ'},charNk);
assert.equal(lvlUp.success,true);assert.equal(lvlUp.data.profile.level,15);assert.equal(auditInserts.length,2);

const invRes=request('inventory_get',{user_id:uid,server_id:'s002',rarity:'epic'},charNk);
assert.equal(invRes.success,true);assert.equal(invRes.data.storage_key,'s002:g1:items');assert.equal(invRes.data.total_slots,2);assert.equal(invRes.data.total_quantity,26);assert.equal(invRes.data.filtered_count,1);assert.equal(invRes.data.items[0].display_name,'Thanh Phong Kiếm');
assert.deepEqual(invRes.data.pagination,{page:1,limit:20,total_count:1,total_pages:1});

const invPage1=request('inventory_get',{user_id:uid,server_id:'s002',limit:1,page:1},charNk);
assert.equal(invPage1.success,true);assert.equal(invPage1.data.items.length,1);assert.equal(invPage1.data.filtered_count,2);
assert.deepEqual(invPage1.data.pagination,{page:1,limit:1,total_count:2,total_pages:2});

const invPage2=request('inventory_get',{user_id:uid,server_id:'s002',limit:1,page:2},charNk);
assert.equal(invPage2.success,true);assert.equal(invPage2.data.items.length,1);assert.notEqual(invPage2.data.items[0].item_id,invPage1.data.items[0].item_id);
assert.deepEqual(invPage2.data.pagination,{page:2,limit:1,total_count:2,total_pages:2});

const invClamp=request('inventory_get',{user_id:uid,server_id:'s002',limit:1,page:99},charNk);
assert.equal(invClamp.success,true);assert.equal(invClamp.data.items.length,1);assert.equal(invClamp.data.pagination.page,2);

const logsRes=request('character_logs_list',{user_id:uid,server_id:'s002',limit:5,offset:0},charNk);
assert.equal(logsRes.success,true);assert.equal(logsRes.data.scope,'s002:g1');assert.equal(logsRes.data.total_count,7);assert.equal(logsRes.data.logs.length,5);assert.equal(logsRes.data.next_offset,5);
assert(Date.parse(logsRes.data.logs[0].at)>=Date.parse(logsRes.data.logs[1].at));
const ledgerLog=logsRes.data.logs.find(l=>l.source==='economy_ledger');
assert(ledgerLog,'expected economy_ledger log entry');
assert.equal(ledgerLog.metadata.command_hash,'a'.repeat(64));
assert.equal(ledgerLog.metadata.has_hot_receipt,true);

const userGetRes=request('user_get',{id:uid},charNk);
assert.equal(userGetRes.success,true);assert.equal(userGetRes.data.characters[0].character_name,'Bạch Vân');assert.equal(userGetRes.data.characters[0].inventory_count,2);assert.equal(userGetRes.data.servers.length,2);

const userListCalls=[];
const userListNk={sqlQuery(sql,args=[]){
  userListCalls.push({sql,args});
  if(sql.includes('FROM game_servers ORDER BY server_id'))return [{server_id:'s001',display_name:'Thiên Đạo S1'},{server_id:'s002',display_name:'Thiên Đạo S2'}];
  return [{id:uid,username:'u2',display_name:'U2',avatar_url:'',email:null,lang_tag:'vi',location:'',timezone:'',create_time:'2026-11-01',update_time:'2026-11-18',verify_time:'1970-01-01',disable_time:'1970-01-01',custom_id:null,server_id:'s002',server_name:'Thiên Đạo S2',character_count:2,profile_raw:JSON.stringify({level:12,vip:2}),compliance_raw:null,deletion_status:null,soft_deleted_at:null,restore_until:null,restore_request_id:null,restore_request_status:null,total_count:'1'}];
}};
const userListRes=request('users_list',{server_id:'s002',page:1,limit:20},userListNk);
assert.equal(userListRes.success,true);assert.equal(userListRes.data.users[0].character_count,2);assert.equal(userListRes.data.users[0].server_id,'s002');
assert(userListCalls.some(c=>c.sql.includes('EXISTS (SELECT 1 FROM player_characters pc_filter')&&!c.sql.includes('%s001%')));

console.log('PASS C270: admin guards, bounded filters, parameterization, raw ledger states, exact currency, missing data, C244 parity, and v1.2 server-scoped character/inventory/logs RPCs');
