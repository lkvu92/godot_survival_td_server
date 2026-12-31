const fs=require('fs'),vm=require('vm'),assert=require('assert'),cp=require('child_process'),path=require('path');
const ctx=vm.createContext({Date,JSON,Math,Number,String,Array,isFinite});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/main.js'),'utf8'),ctx);
ctx.getActiveRemoteConfig=()=>({version:1,config:{system:{account_history:{schema_version:1,revision:1,page_size:10,max_page_size:30,allowed_statuses:['pending','fulfilled'],display_utc_offset_seconds:25200}}}});
const setup=`BEGIN;
CREATE TEMP TABLE game_store_products(product_id TEXT,display_name TEXT);
CREATE TEMP TABLE payment_delivery_jobs(purchase_order_id TEXT,expected_order_id TEXT,expected_user_id TEXT,status TEXT,payment_state TEXT,review_case_id TEXT,updated_at TIMESTAMPTZ);
CREATE TEMP TABLE monetization_purchase_orders(id TEXT,user_id TEXT,product_id TEXT,platform TEXT,status TEXT,created_at TIMESTAMPTZ,target_server_id TEXT,target_generation INT,is_test_purchase BOOLEAN DEFAULT false,vip_environment TEXT,validated_at TIMESTAMPTZ,checkout_closed_at TIMESTAMPTZ,updated_at TIMESTAMPTZ);
CREATE TEMP TABLE monetization_purchases(id INT,user_id TEXT,request_id TEXT,purchase_order_id TEXT,product_id TEXT,platform TEXT,status TEXT,created_at TIMESTAMPTZ,target_server_id TEXT,target_generation INT);
CREATE TEMP TABLE payment_financial_records(purchase_order_id TEXT,original_amount NUMERIC,currency TEXT,source TEXT,last_synced_at TIMESTAMPTZ);
CREATE TEMP TABLE payment_financial_snapshots(purchase_order_id TEXT,refunded_amount NUMERIC,provider_event_at TIMESTAMPTZ,synced_at TIMESTAMPTZ);
INSERT INTO payment_delivery_jobs VALUES
 ('fixture-06','','owner','review','PURCHASED','case-6',NOW()),
 ('fixture-05','','owner','retry','PURCHASED','',NOW()),
 ('fixture-04','','owner','retry','PENDING','',NOW()),
 (NULL,'fixture-03','victim','review','PURCHASED','secret',NOW());
INSERT INTO monetization_purchase_orders SELECT 'fixture-'||lpad(i::TEXT,2,'0'),'owner','pack','android',CASE WHEN i<=6 THEN 'pending' ELSE 'fulfilled' END,'2026-11-04T00:00:00Z'::TIMESTAMPTZ,'s001',1 FROM generate_series(1,13) i;
INSERT INTO monetization_purchase_orders VALUES('secret','victim','pack','android','pending',NOW(),'s001',1);`;
let countQueries=0;
const nk={storageRead:()=>[],sqlQuery(sql,args){
 if(!sql.includes('WITH history'))return[{seconds:0}];
 countQueries++;
 const literal=v=>typeof v==='number'?String(v):"'"+String(v).replaceAll("'","''")+"'";
 const query=sql.replace(/\$(\d+)/g,(_,i)=>literal(args[Number(i)-1]));
 const result=cp.execFileSync('docker',['exec','-i',process.env.TEST_PG_CONTAINER||'survival_td_local-postgres-1','psql','-U','postgres','-d','nakama','-XAtq','-v','ON_ERROR_STOP=1'],{input:setup+"SELECT COALESCE(json_agg(t),'[]'::json) FROM ("+query+") t; ROLLBACK;",encoding:'utf8'});
 return JSON.parse(result.trim());
}};
const call=(req,userId='owner')=>JSON.parse(ctx.accountHistory({userId},{},nk,JSON.stringify(req)));
const first=call({page:1,limit:5,user_id:'victim'});
assert.equal(first.total_count,13);assert.equal(first.total_pages,3);assert.equal(first.transactions.length,5);
assert.equal(call({page:1}).limit,5,'numbered default is five even when legacy policy default is ten');
const last=call({page:3,limit:5});assert.equal(last.page,3);assert.equal(last.transactions.length,3);assert.equal(last.next_cursor,'');
const middle=call({page:2,limit:5});assert.equal(middle.transactions.length,5);assert.equal(middle.total_pages,3);
assert.equal(new Set([...first.transactions,...middle.transactions,...last.transactions].map(r=>r.reference)).size,13,'arbitrary pages cover every row once despite identical timestamps');
assert.equal(call({page:999,limit:5}).page,3);
const filtered=call({page:1,limit:5,status:'pending'});assert.equal(filtered.total_count,6);assert.equal(filtered.total_pages,2);
assert.deepEqual(filtered.transactions.slice(0,4).map(r=>r.recovery_state),['review','recovering','pending','']);
assert.equal(filtered.transactions[0].review_case_id,'case-6');
assert(!JSON.stringify(filtered).includes('secret'));
const empty=call({page:10,limit:5},'empty');assert.equal(empty.total_count,0);assert.equal(empty.total_pages,1);assert.equal(empty.page,1);assert.deepEqual(empty.transactions,[]);
const before=countQueries;
for(const req of [{page:0},{page:1.5},{page:1,cursor:'bad'},{page:'2'}])assert.equal(call(req).reason,'INVALID_PAGE');
assert.equal(countQueries,before,'invalid requests never reach history SQL');
console.log('PASS numbered history + PostgreSQL: 13 rows as 5/5/3, direct last-page jump, exact totals, stable tie ordering, filter counts, isolation, empty/clamped pages, invalid-page rejection; temporary tables rolled back');
