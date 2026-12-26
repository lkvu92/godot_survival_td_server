/* C303. Explicit operator-only loopback develop fixtures, never a gameplay RPC. */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),assert=require('node:assert/strict'),cp=require('node:child_process');
const {literal}=require('./enemy_catalog_db.cjs');
const root=path.resolve(__dirname,'../..'),out=path.join(root,'tmp/test-accounts-extension'),container='ttl-data-dev-postgres-1';fs.mkdirSync(out,{recursive:true});
const levels=[1,10,20,30,40,50,60,70,80,90,99],emails=levels.map(n=>`test.lv${n}@lkvustudio.com`),newLevels=[80,90,99];
const clone=x=>JSON.parse(JSON.stringify(x)),json=x=>literal(JSON.stringify(x))+'::jsonb';
function guard(){const t=JSON.parse(cp.execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];assert(t.State.Running&&t.NetworkSettings.Ports['5432/tcp'].some(p=>p.HostIp==='127.0.0.1'&&p.HostPort==='15433'),'Only loopback develop DB');}
function sql(input){guard();return cp.execFileSync('docker',['exec','-i',container,'sh','-c','psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],{input,encoding:'utf8',maxBuffer:100*1024*1024});}
function query(text,args=[]){text=text.replace(/\$(\d+)\b/g,(_,n)=>{const v=args[Number(n)-1];assert(v!==undefined);return v===null?'NULL':typeof v==='number'?String(v):literal(String(v));});return JSON.parse(sql(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${text}) t;`));}
function runtime(){const ctx=vm.createContext({console:{log(){}},Date,Math,JSON,Array,Number,String,Set,isFinite});vm.runInContext(fs.readFileSync(path.join(root,'server/nakama/data/build/index.js'),'utf8'),ctx);return ctx;}
const call=(ctx,name,...args)=>ctx[name](...args);
function envFile(){return Object.fromEntries(fs.readFileSync(path.join(root,'server/nakama/.env.local'),'utf8').split(/\r?\n/).filter(l=>/^[A-Z_]+=/.test(l)).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1).replace(/^['"]|['"]$/g,'')];}));}
async function request(route,auth,body){const r=await fetch('http://127.0.0.1:7350'+route,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw Error('Local Nakama HTTP '+r.status+' '+String(data.message||data.error||'rejected'));return data;}
async function authenticate(level,create=false){const env=envFile(),password=process.env.TTL_TEST_ACCOUNT_PASSWORD;assert(password,'Set TTL_TEST_ACCOUNT_PASSWORD; never pass a password as command-line argument');const serverKey=env.NAKAMA_SERVER_KEY||env.SERVER_KEY;assert(serverKey,'Local Nakama server key missing');return request('/v2/account/authenticate/email?create='+create+'&username=test_lv'+level,'Basic '+Buffer.from(serverKey+':').toString('base64'),{email:`test.lv${level}@lkvustudio.com`,password});}
async function rpc(token,name,body){const r=await request('/v2/rpc/'+name,'Bearer '+token,JSON.stringify(body));return JSON.parse(r.payload);}
async function provision(){guard();
 // Public email registration requires a real confirmation link. These explicitly
 // requested loopback fixtures are provisioned by the operator, with a labeled
 // fixture verification source; never change or bypass the public auth hook.
 await authenticate(1,false); // Prove supplied shared password matches template.
 for(const level of newLevels){
  const email=`test.lv${level}@lkvustudio.com`;assert(emails.includes(email));
  const existing=query('SELECT id FROM users WHERE email=$1',[email]);
  if(!existing.length){const uid=crypto.randomUUID();sql(`BEGIN;
   INSERT INTO users(id,username,display_name,email,password,metadata,verify_time)
    SELECT ${literal(uid)}::uuid,${literal('test_lv'+level)},${literal('Test Lv'+level)},${literal(email)},password,'{}'::jsonb,NOW() FROM users WHERE email='test.lv1@lkvustudio.com';
   INSERT INTO account_identity_verifications(user_id,email,source) VALUES(${literal(uid)}::uuid,${literal(email)},'operator_local_test_fixture_c303');
   COMMIT;`);}
  const session=await authenticate(level,false);const result=await rpc(session.token,'create_character',{server_id:'s0000',generation:1,app_version:'1.1.0',platform:'android',config_version:0});assert(result.success,JSON.stringify(result));console.log(JSON.stringify({email,character_created:result.created}));
 }
}
function configPlan(){const before=query("SELECT value FROM game_config WHERE key='progression'")[0].value,source=JSON.parse(fs.readFileSync(path.join(root,'server/data/progression.json'),'utf8')),next=clone(before);next.persistent_leveling=source.persistent_leveling;
 const ctx=runtime();call(ctx,'persistentLevelingValue',next.persistent_leveling);assert.equal(next.persistent_leveling.max_user_level,99);assert.equal(next.persistent_leveling.max_hero_level,99);
 const release=query('SELECT * FROM remote_config_releases ORDER BY config_version DESC LIMIT 1')[0],snapshot=clone(release.snapshot);snapshot.system.realm_milestones=JSON.parse(fs.readFileSync(path.join(root,'server/data/realm_milestones.json'),'utf8'));call(ctx,'featureValidateConfig',snapshot.system.feature_unlocks,snapshot.system.realm_milestones);assert.equal(call(ctx,'validateReleaseSnapshot',{sqlQuery:query},snapshot),null);
 const tribulation=JSON.parse(fs.readFileSync(path.join(root,'server/data/tribulation_config.json'),'utf8'));const oldTrib=query("SELECT payload AS value FROM game_content_configs WHERE id='tribulation' AND active");assert.equal(oldTrib.length,1,'Missing live tribulation config');
 const settings=query("SELECT * FROM remote_config_settings WHERE module='system' AND key='realm_milestones'");assert.equal(settings.length,1);
 const plan={before,next,release,snapshot,tribulation,oldTribulation:oldTrib[0].value,settings};fs.writeFileSync(path.join(out,'config-plan.json'),JSON.stringify(plan));
 console.log(JSON.stringify({from_cap:before.persistent_leveling.max_user_level,to_cap:99,from_config:release.config_version,next_config:release.config_version+1,unchanged_framework:JSON.stringify(before.enemy_framework)===JSON.stringify(next.enemy_framework)}));
}
function applyConfig(apply=false){const p=JSON.parse(fs.readFileSync(path.join(out,'config-plan.json'),'utf8'));const check=clone(p.next);check.persistent_leveling=p.before.persistent_leveling;assert.deepEqual(check,p.before);
 const q=`BEGIN; SET LOCAL lock_timeout='8s'; LOCK TABLE game_config,remote_config_releases,remote_config_settings IN SHARE ROW EXCLUSIVE MODE;
 DO $$ BEGIN IF (SELECT value FROM game_config WHERE key='progression') IS DISTINCT FROM ${json(p.before)} OR (SELECT max(config_version) FROM remote_config_releases)<>${p.release.config_version} THEN RAISE EXCEPTION 'C303 stale config'; END IF; END $$;
 UPDATE game_config SET value=${json(p.next)} WHERE key='progression';
 UPDATE game_content_configs SET payload=${json(p.tribulation)},updated_at=NOW() WHERE id='tribulation';
 UPDATE remote_config_settings SET value=${literal(JSON.stringify(p.snapshot.system.realm_milestones))},updated_at=NOW(),updated_by='operator:local-c303' WHERE module='system' AND key='realm_milestones';
 INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by) VALUES(${p.release.config_version+1},${json(p.snapshot)},${literal(p.release.min_app_version)},${literal(p.release.latest_app_version)},${literal(p.release.store_url)},'operator:local-c303');
 ${apply?'COMMIT':'ROLLBACK'};`;
 fs.writeFileSync(path.join(out,apply?'config-apply.sql':'config-rehearsal.sql'),q);sql(q);console.log(JSON.stringify({config_applied:apply,version:p.release.config_version+1,cap:99}));
}
function prepare(){const ctx=runtime(),cache=new Map(),nk={sqlQuery:(text,args=[])=>{const key=JSON.stringify([text,args]);if(!cache.has(key))cache.set(key,query(text,args));return clone(cache.get(key));}};const progression=query("SELECT value FROM game_config WHERE key='progression'")[0].value;assert.equal(progression.persistent_leveling.max_user_level,99,'Publish reviewed local cap99 first');
 const users=query(`SELECT id,email FROM users WHERE email IN (${emails.map(literal).join(',')})`);assert.equal(users.length,11,'Provision all eleven exact accounts first');const templateId=users.find(x=>x.email==='test.lv1@lkvustudio.com').id;
 const template=query('SELECT collection,key,value,version FROM storage WHERE user_id=$1::uuid AND collection IN (\'player_profiles\',\'player_inventory\',\'player_heroes\')',[templateId]);assert.equal(template.length,3);
 const stages=query('SELECT s.*,a.level_min,a.sort_order arc_order FROM game_stages s JOIN game_arcs a ON a.id=s.arc_id WHERE a.sort_order>0 ORDER BY a.sort_order,s.sort_order'),modes=query('SELECT stage_id,level_id FROM game_stage_levels');
 const arcs=query('SELECT id, level_min, sort_order FROM game_arcs ORDER BY sort_order');
 const seed=(text,args,value)=>cache.set(JSON.stringify([text,args]),value);
 seed('SELECT id, level_min, sort_order FROM game_arcs ORDER BY sort_order',[],arcs);
 for(const s of stages){
  seed('SELECT arc_id, sort_order FROM game_stages WHERE id = $1',[s.id],[{arc_id:s.arc_id,sort_order:s.sort_order}]);
  seed('SELECT id FROM game_stages WHERE arc_id = $1 AND sort_order > $2 ORDER BY sort_order LIMIT 1',[s.arc_id,s.sort_order],stages.filter(x=>x.arc_id===s.arc_id&&x.sort_order>s.sort_order).slice(0,1).map(x=>({id:x.id})));
 }
 for(const a of arcs){
  seed('SELECT sort_order FROM game_arcs WHERE id = $1',[a.id],[{sort_order:a.sort_order}]);
  seed('SELECT id FROM game_arcs WHERE sort_order > $1 ORDER BY sort_order LIMIT 1',[a.sort_order],arcs.filter(x=>x.sort_order>a.sort_order).slice(0,1).map(x=>({id:x.id})));
  seed('SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order LIMIT 1',[a.id],stages.filter(x=>x.arc_id===a.id).slice(0,1).map(x=>({id:x.id})));
  seed('SELECT id FROM game_stages WHERE arc_id = $1 ORDER BY sort_order',[a.id],stages.filter(x=>x.arc_id===a.id).map(x=>({id:x.id})));
 }
 const stackables=query('SELECT id FROM game_items WHERE stackable=true ORDER BY id'),talismans=query("SELECT 'talisman_'||id AS id FROM game_talismans WHERE active ORDER BY id");assert.equal(talismans.length,30);
 const writes=[],backup=[],summary=[];
 for(const user of users){const level=Number(user.email.match(/lv(\d+)@/)[1]),fresh=newLevels.includes(level);const records=query('SELECT collection,key,value,version FROM storage WHERE user_id=$1::uuid AND key LIKE \'s0000:g1:%\' AND collection IN (\'player_profiles\',\'player_inventory\',\'player_heroes\',\'player_identity\',\'player_stage_runs\')',[user.id]);backup.push({user,records});const old=records.find(x=>x.collection==='player_profiles');assert(old,'Missing profile');const original=clone(old.value);assert(!original.breakthrough?.in_tribulation,'Busy tribulation '+user.email);assert(!['active','running'].includes(original.sweep?.status),'Busy sweep '+user.email);assert(!records.some(x=>x.collection==='player_stage_runs'&&['active','running'].includes(x.value.status)),'Busy combat '+user.email);
  const profile=fresh?clone(template.find(x=>x.collection==='player_profiles').value):clone(original);if(fresh){profile.level=level;profile.exp=0;profile.next_level_exp=call(ctx,'progressionNextUserExp',nk,level);profile.resources={gold:100000000,gems:1000000};profile.vip=9;profile.vip_exp=128000;profile.display_name='Test Lv'+level;profile.name_changes_used=0;profile.last_stamina_update=Math.floor(Date.now()/1000);delete profile.combat_power;delete profile.sweep;profile._progression_run_ids=[];}
  const actual=Number(profile.level);assert(actual===level,'Existing test account level differs from email');profile.next_level_exp=call(ctx,'progressionNextUserExp',nk,actual);
  const eligible=stages.filter(s=>Math.max(Number(s.level_min||1),Number(s.stage_rules?.required_user_level??s.level))<=actual);
  const completed=new Map((profile.completed_stage_levels||[]).map(x=>[x.stage_id+':'+x.level_id,x]));profile.stage_grades=profile.stage_grades||{};
  const unlocked=new Map((profile.unlocked_stages||[]).map(x=>[typeof x==='string'?x:x.stage_id,typeof x==='string'?{stage_id:x,unlocked_levels:['normal']}:x]));const arcs=new Set(profile.unlocked_arcs||[]);
  for(const stage of eligible){arcs.add(stage.arc_id);const stageModes=modes.filter(x=>x.stage_id===stage.id).map(x=>x.level_id);assert.deepEqual(stageModes.slice().sort(),['epic','legend','normal']);for(const mode of stageModes){completed.set(stage.id+':'+mode,{stage_id:stage.id,level_id:mode});profile.stage_grades[stage.id+':'+mode]='S';}const u=unlocked.get(stage.id)||{stage_id:stage.id,unlocked_levels:[]};u.unlocked_levels=Array.from(new Set([...(u.unlocked_levels||[]),...stageModes]));unlocked.set(stage.id,u);}
  profile.completed_stage_levels=Array.from(completed.values());profile.unlocked_stages=Array.from(unlocked.values());profile.unlocked_arcs=Array.from(arcs);
  call(ctx,'progressionReconcileCampaignUnlocks',nk,profile);call(ctx,'progressionReconcileArcModes',nk,profile);
  if(!fresh){for(const key of ['resources','vip','exp','level','breakthrough'])assert.deepEqual(profile[key],original[key],'Preserve old '+key);}
  writes.push({user_id:user.id,collection:'player_profiles',key:old.key,expected_version:old.version,value:profile});
  if(fresh){
   const ti=template.find(x=>x.collection==='player_inventory').value.items;const items=stackables.map(x=>({item_id:x.id,quantity:1000,acquired_at:new Date().toISOString()}));
   for(const row of talismans){const base=ti.find(x=>x.item_id===row.id&&x.category==='talisman');assert(base,'Missing complete template talisman '+row.id);const item=clone(base);item.instance_id='talisman_'+crypto.randomUUID();item.quantity=1;item.is_equipped=false;item.acquired_at=new Date().toISOString();items.push(item);}
   const allHeroIds=query('SELECT id FROM game_heroes ORDER BY id').map(r=>r.id);
   const tplHeroes=clone(template.find(x=>x.collection==='player_heroes').value.heroes);
   const heroes=allHeroIds.map(hid=>{
    const existing=tplHeroes.find(h=>h.hero_id===hid);
    const h=existing?clone(existing):{hero_id:hid,owned:true,level:1,exp:0,next_level_exp:0,current_attribute:{}};
    h.owned=true;h.level=Math.min(level,progression.persistent_leveling.max_hero_level);h.exp=0;
    h.next_level_exp=call(ctx,'progressionNextHeroExp',nk,h.level);
    h.current_attribute=call(ctx,'progressionHeroAttributes',nk,h.hero_id,h.level);
    assert(Object.keys(h.current_attribute).length,'Missing attributes for '+hid);
    return h;
   });
   for(const [collection,value]of [['player_inventory',{items,_iap_reward_ids:[]}],['player_heroes',{heroes,_iap_reward_ids:[]}],['player_identity',{display_name:profile.display_name,name_changes_used:0}]]){const row=records.find(x=>x.collection===collection);assert(row);writes.push({user_id:user.id,collection,key:row.key,expected_version:row.version,value});}
  }
  summary.push({email:user.email,level:actual,exp:profile.exp,next_level_exp:profile.next_level_exp,new_account:fresh,clear_stages:eligible.length,clear_modes:eligible.length*3});
 }
 fs.writeFileSync(path.join(out,'grant-plan.json'),JSON.stringify({writes,backup,summary,stackables:stackables.map(x=>x.id),talismans:talismans.map(x=>x.id)}));fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary));
}
function applyGrants(apply=false){const p=JSON.parse(fs.readFileSync(path.join(out,'grant-plan.json'),'utf8'));assert.equal(p.writes.length,20);const q=['BEGIN; SET LOCAL lock_timeout=\'8s\';'];for(const w of p.writes){assert(emails.includes(p.backup.find(x=>x.user.id===w.user_id)?.user.email));assert(w.key.startsWith('s0000:g1:'));q.push(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM storage WHERE user_id=${literal(w.user_id)}::uuid AND collection=${literal(w.collection)} AND key=${literal(w.key)} AND version=${literal(w.expected_version)} FOR UPDATE) THEN RAISE EXCEPTION 'C303 stale profile'; END IF; END $$;`);}
 for(const w of p.writes)q.push(`UPDATE storage SET value=${json(w.value)},version=${literal(crypto.randomUUID().replaceAll('-',''))},update_time=NOW() WHERE user_id=${literal(w.user_id)}::uuid AND collection=${literal(w.collection)} AND key=${literal(w.key)};`);
 q.push(apply?'COMMIT;':'ROLLBACK;');fs.writeFileSync(path.join(out,apply?'grant-apply.sql':'grant-rehearsal.sql'),q.join('\n'));sql(q.join('\n'));console.log(JSON.stringify({grants_applied:apply,accounts:11,storage_writes:p.writes.length}));}
function vipFixtures(apply=false){const template=query("SELECT c.environment,c.exp,p.product_id FROM player_vip_credits c JOIN monetization_purchases p ON p.id=c.purchase_id JOIN users u ON u.id::text=c.user_id WHERE u.email='test.lv1@lkvustudio.com' AND p.platform='dev_fixture' AND p.target_server_id='s0000' AND p.target_generation=1");assert.equal(template.length,1);assert.equal(template[0].exp,128000);assert.equal(template[0].environment,'sandbox');const commands=['BEGIN;'];for(const level of newLevels){const user=query('SELECT id FROM users WHERE email=$1',[`test.lv${level}@lkvustudio.com`])[0];assert(user);const id='dev_fixture_vip9_c303_'+user.id;commands.push(`INSERT INTO monetization_purchases(request_id,user_id,platform,product_id,purchase_token_hash,status,verified_at,target_server_id,target_generation) VALUES(${literal(id)},${literal(user.id)},'dev_fixture',${literal(template[0].product_id)},${literal('mock:'+id)},'verified',NOW(),'s0000',1) ON CONFLICT(request_id) DO NOTHING; INSERT INTO player_vip_credits(purchase_id,user_id,environment,exp) SELECT id,user_id,'sandbox',128000 FROM monetization_purchases WHERE request_id=${literal(id)} AND platform='dev_fixture' ON CONFLICT(purchase_id) DO NOTHING;`);}commands.push(apply?'COMMIT;':'ROLLBACK;');sql(commands.join('\n'));console.log(JSON.stringify({local_sandbox_vip_fixtures_applied:apply,accounts:3,real_payment:false}));}
function verify(){const p=JSON.parse(fs.readFileSync(path.join(out,'grant-plan.json'),'utf8'));for(const s of p.summary){const uid=p.backup.find(x=>x.user.email===s.email).user.id;const rows=query('SELECT collection,value FROM storage WHERE user_id=$1::uuid AND key LIKE \'s0000:g1:%\'',[uid]);const profile=rows.find(x=>x.collection==='player_profiles').value;assert.equal(profile.level,s.level);const expected=p.writes.find(x=>x.user_id===uid&&x.collection==='player_profiles').value;for(const c of expected.completed_stage_levels){assert(profile.completed_stage_levels.some(x=>x.stage_id===c.stage_id&&x.level_id===c.level_id));assert.equal(profile.stage_grades[c.stage_id+':'+c.level_id],'S');}
 if(s.new_account){assert.deepEqual(profile.resources,{gold:100000000,gems:1000000});assert.equal(profile.vip,9);assert.equal(profile.exp,0);const items=rows.find(x=>x.collection==='player_inventory').value.items;for(const id of p.stackables)assert.equal(items.filter(x=>x.item_id===id).reduce((n,x)=>n+x.quantity,0),1000);for(const id of p.talismans)assert.equal(items.filter(x=>x.item_id===id&&x.instance_id).length,1);assert.equal(new Set(items.filter(x=>x.instance_id).map(x=>x.instance_id)).size,30);}
 else{const old=p.backup.find(x=>x.user.id===uid).records.find(x=>x.collection==='player_profiles').value;assert.deepEqual(profile.resources,old.resources);}
 }console.log(JSON.stringify({verified:11,stackable_types:p.stackables.length,talisman_types:p.talismans.length,summary:p.summary}));}
async function verifyLogin(){const reports=[];for(const level of newLevels){const session=await authenticate(level,false);const scope={server_id:'s0000',generation:1,app_version:'1.1.0',platform:'android',config_version:0};const entered=await rpc(session.token,'enter_server',scope);assert(entered.success,JSON.stringify(entered));const result=await rpc(session.token,'load_player_profile',scope);assert(result.success!==false,JSON.stringify(result));const p=result.profile||result;assert.equal(Number(p.level),level,'Authenticated level '+level);assert.equal(Number(p.vip),9);assert.equal(Number(p.exp),0);assert.deepEqual(p.resources,{gold:100000000,gems:1000000});const access=await rpc(session.token,'compliance_access',{action:'status'});const report={email:`test.lv${level}@lkvustudio.com`,authenticated:true,level:p.level,exp:p.exp,vip:p.vip,gold:p.resources.gold,gems:p.resources.gems,clears:p.completed_stage_levels?.length,combat_allowed:access.allowed===true,combat_reason:access.reason||access.code||''};reports.push(report);console.log(JSON.stringify(report));}fs.writeFileSync(path.join(out,'authenticated-verification.json'),JSON.stringify(reports,null,2));}
async function main(){switch(process.argv[2]){case 'provision':return provision();case 'config-plan':return configPlan();case 'config-rehearse':return applyConfig(false);case 'config-apply':return applyConfig(true);case 'plan':return prepare();case 'rehearse':return applyGrants(false);case 'apply':return applyGrants(true);case 'vip-rehearse':return vipFixtures(false);case 'vip-apply':return vipFixtures(true);case 'verify':return verify();case 'verify-login':return verifyLogin();default:throw Error('Explicit command required');}}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={query,runtime};
