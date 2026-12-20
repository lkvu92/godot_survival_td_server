const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
let clock=Date.now();class Clock extends Date{static now(){return clock;}}
const context={Date:Clock,JSON,Math,Number,String,Array,isFinite};vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/main.js'),'utf8'),context);
const policy={schema_version:1,revision:1,game_id:'fixture',guardian_below_age:16,guardian_phone_max_accounts:3,provider:'mock',otp_ttl_seconds:300,otp_max_attempts:5,otp_resend_seconds:60,otp_rate_window_seconds:3600,otp_rate_account_max:100,otp_rate_phone_max:100,otp_rate_ip_max:100,lease_seconds:45,age_bands:[{below_age:18,per_game_seconds:3600,total_seconds:10800}]};
context.getActiveRemoteConfig=()=>({config:{system:{compliance_policy:policy}}});
const rows=new Map();let sequence=0,lastBatch=[];
const key=r=>r.userId+'/'+r.collection+'/'+r.key;
const nk={uuidv4:()=> 'challenge-'+(++sequence),hmacSha256Hash:(v,k)=>require('crypto').createHmac('sha256',k).update(v).digest(),base64Encode:v=>Buffer.from(v).toString('base64'),storageRead(refs){return refs.map(r=>rows.get(key(r))).filter(Boolean).map(r=>structuredClone(r));},storageWrite(batch){lastBatch=batch;for(const r of batch){const old=rows.get(key(r));if(r.version==='*'&&old)throw Error('CAS');if(r.version&&r.version!=='*'&&r.version!==old?.version)throw Error('CAS');}for(const r of batch)rows.set(key(r),{...structuredClone(r),version:'v'+(++sequence)});},storageDelete(batch){for(const r of batch)rows.delete(key(r));},sqlQuery(q){if(q.includes('personal_count'))return [{personal_count:0,guardian_count:0}];return [{used:1234,total:1234,remaining:2366,until_at:0}];}};
const owner='fixture-owner',ctx={userId:owner,clientIp:'127.0.0.1',env:{APP_ENVIRONMENT:'develop',COMPLIANCE_ALLOW_MOCK:'true'}};
const call=p=>JSON.parse(context.complianceAccess(ctx,{},nk,JSON.stringify(p)));
const profileKey=owner+'/compliance_activation/profile';
const personal={action:'request',full_name:'Fixture player',birth_date:'1990-01-01',phone_number:'0901234567'};
const results=[];function test(name,fn){fn();results.push({name,result:'PASS'});}
test('declared legacy profile does not count as phone activation',()=>{rows.set(owner+'/player_compliance_profiles/profile',{value:{is_verified:true,full_name:'Legacy',phone_number:'0901234567'}});assert.deepEqual(call({action:'profile',user_id:'victim'}).profile,{});assert.equal(call({action:'status'}).is_phone_verified,false);});
test('optional reminder follows the account across servers and expires after 24h',()=>{
  assert(context.compliancePromptDue(ctx,nk));
  const deferred=call({action:'defer_profile',user_id:'another-user'});
  assert(deferred.success);
  assert(!context.compliancePromptDue({...ctx,server_id:'s2'},nk));
  assert(context.compliancePromptDue({...ctx,userId:'another-user'},nk));
  assert(!call({action:'status'}).allowed);
  clock+=86400000;
  assert(context.compliancePromptDue(ctx,nk));
});
test('first verified profile and audit written in one CAS batch',()=>{assert(call(personal).success);const r=call({action:'verify',otp:'12345'});assert.equal(r.profile.revision,1);assert.equal(lastBatch.length,3);assert(lastBatch.every(r=>r.permissionRead===0&&r.permissionWrite===0));assert(lastBatch[1].key.startsWith('audit:'));});
test('verified profile suppresses the prompt on another device',()=>{
  assert(!context.compliancePromptDue({...ctx,deviceId:'new-device'},nk));
  assert(context.compliancePromptDue({...ctx,env:{APP_ENVIRONMENT:'production'}},nk));
});
test('two servers read the same verified account profile for event progress',()=>{
  for(const module of ['character_repository','event_service_rpc']){
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../nakama/data/modules/build/'+module+'.js'),'utf8'),context);
  }
  const ref={collection:'compliance_activation',key:'profile',userId:owner};
  const quest={quest_id:'complete',type:'profile_complete'};
  for(const serverId of ['s1','s2']){
    const runtime=context.characterRuntime(nk,{accountId:owner,serverId,generation:1});
    const profile=runtime.storageRead([ref])[0].value;
    assert.equal(profile.phone_number,personal.phone_number);
    assert.equal(context.eventQuestProgress(quest,{}, {},profile),1);
    assert.equal(context.eventQuestProgress(quest,{progress:{complete:1}}, {},{is_verified:true}),0);
    assert.throws(()=>runtime.storageRead([{...ref,userId:'other'}]));
    assert.throws(()=>runtime.storageWrite([{...ref,value:{}}]));
  }
});
let view;
test('owner lookup returns own phone, ignores user_id and hides challenge metadata',()=>{view=call({action:'profile',user_id:'victim'});assert.equal(view.profile.full_name,personal.full_name);assert.equal(view.profile.phone_mask,'******4567');assert.equal(view.profile.phone_number,personal.phone_number);assert(!JSON.stringify(view).includes('base_profile_version'));const other=JSON.parse(context.complianceAccess({...ctx,userId:'another-user'},{},nk,JSON.stringify({action:'profile',user_id:owner})));assert.deepEqual(other.profile,{});});
test('pending edit/wrong OTP leave existing profile and revision unchanged',()=>{clock+=48*3600000;assert(call({...personal,full_name:'Fixture updated',phone_number:'0912345678'}).success);assert.equal(rows.get(profileKey).value.full_name,personal.full_name);assert.equal(call({action:'verify',otp:'000000'}).reason,'OTP_INVALID');assert.equal(rows.get(profileKey).value.revision,1);});
test('verified edit increments revision and audit without resetting budget',()=>{const r=call({action:'verify',otp:'12345'});assert.equal(r.profile.revision,2);assert.equal(r.profile.phone_mask,'******5678');assert.equal(r.profile.phone_number,'0912345678');assert.equal(r.seconds,1234);assert.equal([...rows.values()].filter(r=>r.key?.startsWith('audit:')).length,2);});
clock+=48*3600000;
test('DOB edit denied by default to prevent self-changing age band',()=>assert.equal(call({...personal,birth_date:'2015-01-01'}).reason,'DOB_REVIEW_REQUIRED'));
test('stale challenge cannot overwrite concurrent profile change',()=>{clock+=48*3600000;assert(call({...personal,full_name:'Stale edit'}).success);rows.get(profileKey).version='concurrently-updated';const r=call({action:'verify',otp:'12345'});assert.equal(r.reason,'PROFILE_CHANGED');assert.equal(rows.get(profileKey).value.full_name,'Fixture updated');assert.equal([...rows.values()].filter(r=>r.key?.startsWith('audit:')).length,2);rows.delete(owner+'/compliance_activation/challenge');});
test('policy-controlled DOB change requires guardian and records consent metadata',()=>{clock+=48*3600000;policy.allow_birth_date_change=true;assert(call({...personal,birth_date:'2012-01-01',guardian_name:'Fixture guardian',guardian_birth_date:'1985-01-01',guardian_phone:'0987654321',guardian_consent:true}).success);const r=call({action:'verify',otp:'12345'});assert.equal(r.profile.phone_owner,'guardian');assert.equal(r.profile.phone_number,'0987654321');assert.equal(rows.get(profileKey).value.guardian_consent,true);assert.equal(r.profile.phone_mask,'******4321');assert.equal(r.seconds,1234);});
test('audit contains no raw name, DOB, phone or OTP',()=>{const audit=[...rows.values()].filter(r=>r.key?.startsWith('audit:')).map(r=>r.value);const text=JSON.stringify(audit);for(const marker of ['Fixture player','1990-01-01','0901234567','12345','0987654321'])assert(!text.includes(marker));});
console.log(JSON.stringify({suite:'B3/C247 profile lifecycle',generated_at:new Date().toISOString(),environment:'unit fixtures with atomic storage/CAS emulator; not real OTP or production storage proof',results,public_profile_example:view.profile,audit_metadata_example:[...rows.values()].find(r=>r.key?.startsWith('audit:')).value},(k,v)=>k==='phone_number'?'[redacted]':v,2));
