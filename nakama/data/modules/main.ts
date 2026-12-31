// Survival TD — Nakama Server Modules

function compliancePolicy(nk: nkruntime.Nakama, ctx:nkruntime.Context): any {
    const active = getActiveRemoteConfig(nk);
    const p = active.config && active.config.system && active.config.system.compliance_policy;
    const validated=compliancePolicyValue(p), env=ctx.env||{};
    if(env.APP_ENVIRONMENT==='develop') return Object.assign({},validated,{provider:'mock'});
    if(env.APP_ENVIRONMENT==='production') return Object.assign({},validated,{provider:'speedsms'});
    throw Error('COMPLIANCE_ENVIRONMENT_INVALID');
}
function compliancePolicyValue(p:any):any {
    if(p)for(const spec of [['lease_seconds',10,60],['otp_ttl_seconds',30,900],['otp_max_attempts',1,10],['otp_resend_seconds',10,86400],['otp_rate_window_seconds',60,86400],['otp_rate_account_max',1,1000],['otp_rate_phone_max',1,1000],['otp_rate_ip_max',1,10000],['guardian_phone_max_accounts',1,100]] as any[])
        if(!Number.isSafeInteger(p[spec[0]])||p[spec[0]]<spec[1]||p[spec[0]]>spec[2])throw Error('COMPLIANCE_POLICY_INVALID');
    if(p && p.min_age!==undefined && (!Number.isSafeInteger(p.min_age)||p.min_age<0||p.min_age>100))throw Error('COMPLIANCE_POLICY_INVALID');
    if(p && p.tos_version!==undefined && (typeof p.tos_version!=='string'||!p.tos_version.trim()||p.tos_version.length>32))throw Error('COMPLIANCE_POLICY_INVALID');
    if(p && p.allow_birth_date_change!==undefined && typeof p.allow_birth_date_change!=='boolean')throw Error('COMPLIANCE_POLICY_INVALID');
    if(p && p.warning_seconds!==undefined && (!Array.isArray(p.warning_seconds) || p.warning_seconds.length>10 || p.warning_seconds.some((v:any)=>!Number.isSafeInteger(v)||v<1||v>86400)))throw Error('COMPLIANCE_POLICY_INVALID');
    if(!p || !Number.isInteger(p.revision) || p.revision<1 || ['mock','zalo_oa','speedsms'].indexOf(p.provider)<0 || typeof p.game_id!=='string' || p.game_id.length>100)throw Error('COMPLIANCE_POLICY_INVALID');
    if (!p || p.schema_version !== 1 || typeof p.game_id !== 'string' || !p.game_id || !Number.isInteger(p.guardian_below_age) || p.guardian_below_age<1 || p.guardian_below_age>100 || !Array.isArray(p.age_bands) || !p.age_bands.length || !(p.lease_seconds>=10 && p.lease_seconds<=60) || !(p.otp_ttl_seconds>=30 && p.otp_ttl_seconds<=900) || !(p.otp_max_attempts>=1 && p.otp_max_attempts<=10) || !(p.otp_resend_seconds>=10)) throw Error('COMPLIANCE_POLICY_INVALID');
    for (const band of p.age_bands) if (!(band.below_age>0 && band.per_game_seconds>0 && band.total_seconds>=band.per_game_seconds)) throw Error('COMPLIANCE_POLICY_INVALID');
    return p;
}
function complianceAge(dob: string, now: number): number {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return -1;
    const born = new Date(dob+'T00:00:00Z');
    if (!isFinite(born.getTime()) || born.toISOString().slice(0,10)!==dob) return -1;
    const today = new Date((now+25200)*1000).toISOString().slice(0,10);
    const age = Number(today.slice(0,4))-Number(dob.slice(0,4))-(today.slice(5)<dob.slice(5)?1:0);
    return dob>today || age>120 ? -1 : age;
}
function complianceVnTimestamp(epochSec: number): string {
    return new Date((epochSec+25200)*1000).toISOString().slice(0,19)+'+07:00';
}
function complianceNormalizePhone(raw: any): string {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\s.-]/g,'').replace(/^\+84/,'0');
}
function speedSmsAsciiName(name: string): string {
    const clean = String(name || '')
        .replace(/[đĐ]/g, (m) => (m === 'đ' ? 'd' : 'D'))
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9 ]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 30);
    return clean || 'Nguoi choi';
}
function complianceFailure(reason: string, message: string): any { return {success:false,allowed:false,reason:reason,message:message}; }
function speedSmsReady(env:any):boolean {
    const type=String(env.SPEEDSMS_SMS_TYPE||'4'),sender=String(env.SPEEDSMS_SENDER||'');
    const guardianTpl=env.SPEEDSMS_GUARDIAN_CONTENT;
    if(guardianTpl!==undefined && String(guardianTpl).indexOf('{pin_code}')<0)return false;
    return !!env.SPEEDSMS_ACCESS_TOKEN && !/[\r\n:]/.test(env.SPEEDSMS_ACCESS_TOKEN) && /^[a-fA-F0-9]{64,}$/.test(String(env.SPEEDSMS_OTP_HMAC_KEY||'')) && ['2','3','4','5','6'].indexOf(type)>=0 && (!['3','5'].includes(type)||!!sender.trim()) && String(env.SPEEDSMS_CONTENT||'Ma xac thuc cua dao huu la {pin_code}. Khong chia se ma nay.').indexOf('{pin_code}')>=0;
}
function speedSmsPin(nk:nkruntime.Nakama):string {
    for(let i=0;i<16;i++) {
      const raw=nk.uuidv4();
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw))throw Error('invalid randomness');
      const n=parseInt(raw.slice(0,8),16);
      if(n<4294000000)return String(n%1000000).padStart(6,'0');
    }
    throw Error('randomness unavailable');
}
function speedSmsDigest(nk:nkruntime.Nakama,env:any,id:string,pin:string):string {
    return nk.base64Encode(nk.hmacSha256Hash(id+':'+pin,env.SPEEDSMS_OTP_HMAC_KEY));
}
function otpTiming(now:number,value:any):any {
    return {server_time:now,expires_at:Number(value&&value.expires||0),resend_at:Number(value&&value.resend_at||0)};
}
function otpRateKey(nk:nkruntime.Nakama,ctx:nkruntime.Context,scope:string,value:string):string {
    const secret=String((ctx.env||{}).SPEEDSMS_OTP_HMAC_KEY||'development-only-otp-rate-key');
    return scope+':'+nk.base64Encode(nk.hmacSha256Hash(scope+':'+value,secret)).replace(/[+/=]/g,'_');
}
function compliancePhoneLocks(nk:nkruntime.Nakama,ctx:nkruntime.Context,oldPhone:string,newPhone:string):any[] {
    const owner='00000000-0000-0000-0000-000000000000';
    const numbers=[oldPhone,newPhone].filter((v,i,a)=>!!v&&a.indexOf(v)===i);
    const refs=numbers.map(phone=>({collection:'compliance_phone_locks',key:otpRateKey(nk,ctx,'phone_ownership',phone),userId:owner})).sort((a,b)=>a.key.localeCompare(b.key));
    const rows=nk.storageRead(refs),byKey:any={};for(const row of rows)byKey[row.key]=row;
    return refs.map(ref=>Object.assign({},ref,{value:{nonce:nk.uuidv4()},version:byKey[ref.key]?byKey[ref.key].version:'*',permissionRead:0,permissionWrite:0}));
}
function otpAccountRetry(ctx:nkruntime.Context,nk:nkruntime.Nakama,p:any,now:number):number {
    const row=nk.storageRead([{collection:'otp_rate_limit',key:otpRateKey(nk,ctx,'account',ctx.userId),userId:'00000000-0000-0000-0000-000000000000'}])[0];
    if(!row)return 0;
    const v=row.value,start=Number(v.start||0),end=start+p.otp_rate_window_seconds;
    return Math.max(Number(v.resend_at||0),now>=start&&now<end&&Number(v.count||0)>=p.otp_rate_account_max?end:0);
}
function otpRateReserve(ctx:nkruntime.Context,nk:nkruntime.Nakama,p:any,phone:string,now:number):any {
    const env=ctx.env||{},key=String(env.SPEEDSMS_OTP_HMAC_KEY||'');
    if((p.provider==='speedsms'&&!/^[a-fA-F0-9]{64,}$/.test(key))||!ctx.clientIp)return {error:true};
    const owner='00000000-0000-0000-0000-000000000000';
    const scopes=[['account',ctx.userId,p.otp_rate_account_max],['phone',phone,p.otp_rate_phone_max],['ip',ctx.clientIp,p.otp_rate_ip_max]] as any[];
    const refs=scopes.map(s=>({collection:'otp_rate_limit',key:otpRateKey(nk,ctx,String(s[0]),String(s[1])),userId:owner}));
    for(let attempt=0;attempt<4;attempt++) {
      const existing=nk.storageRead(refs), byKey:any={};for(const obj of existing)byKey[obj.key]=obj;
      const writes:any[]=[];let retry=0;
      for(let i=0;i<refs.length;i++) {
        const old=byKey[refs[i].key],v=old?old.value:{},start=Number(v.start||0),same=now>=start&&now<start+p.otp_rate_window_seconds,count=same?Number(v.count||0):0;
        if(count>=scopes[i][2])retry=Math.max(retry,start+p.otp_rate_window_seconds);
        if(i===0&&Number(v.resend_at||0)>now)retry=Math.max(retry,Number(v.resend_at));
        writes.push(Object.assign({},refs[i],{value:{start:same?start:now,count:count+1,resend_at:i===0?now+p.otp_resend_seconds:0},version:old?old.version:'*',permissionRead:0,permissionWrite:0}));
      }
      if(retry>now)return {retry_at:retry};
      try{nk.storageWrite(writes);return {ok:true};}catch(_e){}
    }
    return {error:true};
}
function compliancePublicProfile(value:any):any {
    if(!value)return {};
    const phone=String(value.phone_number||'');
    return {full_name:String(value.full_name||''),birth_date:String(value.birth_date||''),phone_number:phone,phone_mask:phone.length>4?'*'.repeat(phone.length-4)+phone.slice(-4):'',guardian_name:String(value.guardian_name||''),guardian_birth_date:String(value.guardian_birth_date||''),phone_owner:String(value.phone_owner||'self'),revision:Number(value.revision||0),verification_method:String(value.verification_method||''),is_phone_verified:value.is_phone_verified===true,verified_at:Number(value.verified_at||0)};
}
function complianceStatus(ctx: nkruntime.Context,nk: nkruntime.Nakama,p: any,playing: boolean): any {
    const now=Date.now()/1000;
    const minAge=Number.isSafeInteger(p.min_age)?p.min_age:12;
    const profile=nk.storageRead([{collection:'compliance_activation',key:'profile',userId:ctx.userId}])[0];
    const v=profile ? profile.value : {};
    if(v.verification_method==='mock' && (p.provider!=='mock'||String((ctx.env||{}).COMPLIANCE_ALLOW_MOCK)!=='true')) return Object.assign(complianceFailure('PHONE_VERIFICATION_REQUIRED','Hồ sơ thử nghiệm chưa xác thực số điện thoại thật. Đạo hữu hãy xác thực lại.'),{policy:p,is_phone_verified:false});
    const age=complianceAge(String(v.birth_date||''),now);
    if(age>=0 && age<minAge) return Object.assign(complianceFailure('AGE_RESTRICTED','Trò chơi chỉ dành cho người chơi từ đủ 12 tuổi trở lên. Hệ thống tự động từ chối đăng ký đối với người chơi dưới 12 tuổi.'),{policy:p,is_phone_verified:Boolean(v.is_phone_verified)});
    if (!v.is_phone_verified || age<0 || (age<p.guardian_below_age && (!v.guardian_name || v.phone_owner!=='guardian'))) return Object.assign(complianceFailure('PHONE_VERIFICATION_REQUIRED',String(p.notice||'Đạo hữu hãy xác thực hồ sơ và số điện thoại trước khi tham gia chiến đấu.')),{policy:p,is_phone_verified:false});
    // Serialize every game/account budget update inside one PostgreSQL statement.
    const day=new Date((now+25200)*1000).toISOString().slice(0,10);
    const midnight=Math.floor((now+25200)/86400)*86400-25200;
    const bands=p.age_bands.filter((b:any)=>age<Number(b.below_age));
    let gameLimit=86400,totalLimit=86400;
    for(const band of bands) {gameLimit=Math.min(gameLimit,Number(band.per_game_seconds));totalLimit=Math.min(totalLimit,Number(band.total_seconds));}
    const row=nk.sqlQuery(`SELECT * FROM compliance_budget($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9)`,[ctx.userId,p.game_id,day,now,midnight,p.lease_seconds,gameLimit,totalLimit,playing])[0];
    const used=Number(row.used),total=Number(row.total),remaining=Number(row.remaining);
    const allowed=remaining>0;
    return {success:true,allowed:allowed,is_phone_verified:true,verification_method:v.verification_method,age:age,policy:p,server_time:now,day:day,seconds:used,total_seconds:total,remaining_seconds:Math.max(0,remaining),lease_until:Number(row.until_at),reason:allowed?'':'PLAYTIME_LIMIT',error_code:allowed?'':'COMPLIANCE_PLAYTIME_LIMIT',message:allowed?'':'Đạo hữu đã hết thời gian chơi hôm nay. Xin nghỉ ngơi và trở lại vào ngày mai.'};
}
function linkedRpc_compliance_access(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('compliance_access',complianceAccess)(ctx,logger,nk,payload);
}
function privacyPolicyValue(p:any):any {
    if(!p||p.schema_version!==1||!Number.isSafeInteger(p.revision)||p.revision<1||!p.notice||typeof p.notice.text!=='string'||p.notice.text.length<20||p.notice.text.length>10000||!p.notice.id||!Number.isSafeInteger(p.notice.revision)||!Array.isArray(p.purposes)||p.purposes.length>8)throw Error('PRIVACY_POLICY_INVALID');
    const ids:any={};for(const x of p.purposes){if(!/^[a-z][a-z0-9_]{1,48}$/.test(x.id)||ids[x.id]||typeof x.label!=='string'||!x.label||!Number.isSafeInteger(x.revision)||x.revision<1||typeof x.enabled!=='boolean'||x.processing_enabled!==false)throw Error('PRIVACY_POLICY_INVALID');ids[x.id]=true;}return p;
}
function privacyView(ctx:nkruntime.Context,nk:nkruntime.Nakama):any {
    const p=getActiveRemoteConfig(nk).config.system.privacy_consent;
    if(!p)return null;
    privacyPolicyValue(p);
    const hash=nk.sqlQuery("SELECT encode(sha256(convert_to($1,'UTF8')),'hex') AS hash",[JSON.stringify(p)])[0].hash;
    const old=nk.storageRead([{collection:'privacy_consent',key:'state',userId:ctx.userId}])[0];
    return {policy:p,notice_hash:String(hash),state:old?old.value:{revision:0,choices:{}},state_version:old?old.version:'*'};
}
function privacyCapture(ctx:nkruntime.Context,nk:nkruntime.Nakama,req:any):any {
    const view=privacyView(ctx,nk);if(!req.privacy)return null;
    if(!view||req.kyc_confirmation!==true||req.privacy.notice_hash!==view.notice_hash||req.privacy.expected_revision!==view.state.revision)throw Error('PRIVACY_CHANGED');
    const choices=req.privacy.choices;
    if(!choices||typeof choices!=='object'||Array.isArray(choices))throw Error('PRIVACY_INVALID');
    const normalized:any={};for(const purpose of view.policy.purposes){const v=choices[purpose.id];if(v!==true&&v!==false)throw Error('PRIVACY_INVALID');if(v&&!purpose.enabled)throw Error('PRIVACY_INVALID');normalized[purpose.id]=v;}
    if(Object.keys(choices).length!==view.policy.purposes.length)throw Error('PRIVACY_INVALID');
    return {notice_hash:view.notice_hash,policy:view.policy,choices:normalized,base_revision:view.state.revision,base_version:view.state_version};
}
function privacyWrites(ctx:nkruntime.Context,nk:nkruntime.Nakama,snapshot:any,id:string,method:string,actor:string):any[] {
    if(!snapshot)return [];
    const view=privacyView(ctx,nk);if(!view||view.notice_hash!==snapshot.notice_hash||view.state_version!==snapshot.base_version)throw Error('PRIVACY_CHANGED');
    const state={revision:Number(snapshot.base_revision)+1,choices:snapshot.choices,notice_hash:snapshot.notice_hash,at:Date.now()/1000,verification_method:method,actor_role:actor};
    const event=Object.assign({},state,{event_id:id,notice:snapshot.policy.notice,policy_snapshot:snapshot.policy,purpose_versions:snapshot.policy.purposes.map((x:any)=>({id:x.id,revision:x.revision})),action:method==='session_withdrawal'?'withdraw':'kyc_confirmation'});
    return [{collection:'privacy_consent',key:'state',userId:ctx.userId,value:state,version:snapshot.base_version,permissionRead:0,permissionWrite:0},{collection:'privacy_consent',key:'event:'+id,userId:ctx.userId,value:event,version:'*',permissionRead:0,permissionWrite:0}];
}
function privacyWithdraw(ctx:nkruntime.Context,nk:nkruntime.Nakama,req:any):any {
    try{
      const view=privacyView(ctx,nk);if(!view||req.expected_revision!==view.state.revision)throw Error('PRIVACY_CHANGED');
      const choices:any={};
      if(req.choices!==undefined&&(!req.choices||typeof req.choices!=='object'||Array.isArray(req.choices)||Object.keys(req.choices).length!==view.policy.purposes.length))throw Error('PRIVACY_INVALID');
      for(const purpose of view.policy.purposes){
        const next=req.choices===undefined?false:req.choices[purpose.id];
        if(typeof next!=='boolean'||(next&&view.state.choices[purpose.id]!==true))throw Error('PRIVACY_INVALID');
        choices[purpose.id]=next;
      }
      const snapshot={notice_hash:view.notice_hash,policy:view.policy,choices:choices,base_revision:view.state.revision,base_version:view.state_version};
      nk.storageWrite(privacyWrites(ctx,nk,snapshot,nk.uuidv4(),'session_withdrawal','account_holder'));
      return {success:true,privacy:privacyView(ctx,nk),message:'Đạo hữu đã lưu lựa chọn sử dụng dữ liệu.'};
    }catch(_e){return complianceFailure('PRIVACY_CHANGED','Lựa chọn đã thay đổi hoặc chưa sẵn sàng. Đạo hữu hãy tải lại hồ sơ.');}
}
function complianceVerifiedForAccount(ctx:nkruntime.Context,value:any):boolean {
    const env=ctx.env||{};
    return !!value && value.is_phone_verified===true && (value.verification_method!=='mock' ||
        (env.APP_ENVIRONMENT==='develop' && String(env.COMPLIANCE_ALLOW_MOCK)==='true'));
}

function profileUpdateAt(ctx:nkruntime.Context,row:any,now:number):number {
    if(!row || !complianceVerifiedForAccount(ctx,row.value))return 0;
    const verified=Number(row.value.verified_at);
    const until=verified+48*3600;
    return Number.isFinite(verified)&&verified>0&&until>now?until:0;
}

function profileCooldownResponse(now:number,until:number):string {
    return JSON.stringify({success:false,reason:'PROFILE_UPDATE_COOLDOWN',error_code:'PROFILE_UPDATE_COOLDOWN',server_time:now,
        profile_update_at:until,retry_at:until,message:'Có thể cập nhật hồ sơ sau 48 giờ kể từ lần xác thực gần nhất.'});
}

function compliancePromptDue(ctx:nkruntime.Context,nk:nkruntime.Nakama):boolean {
    const refs=['profile','reminder'].map(key=>({collection:'compliance_activation',key,userId:ctx.userId}));
    for(const row of nk.storageRead(refs)){
        if(row.key==='profile' && complianceVerifiedForAccount(ctx,row.value)) return false;
        if(row.key==='reminder' && Number(row.value.remind_at)>Date.now()/1000) return false;
    }
    return true;
}

function complianceAccess(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    if(!ctx.userId)return JSON.stringify(complianceFailure('AUTH_REQUIRED','Đạo hữu hãy đăng nhập lại.'));
    let req:any,p:any;
    try {req=JSON.parse(payload||'{}');if(!req||typeof req!=='object'||Array.isArray(req))throw Error();p=compliancePolicy(nk,ctx);} catch(_e){return JSON.stringify(Object.assign(complianceFailure('POLICY_UNAVAILABLE','Thiết lập xác thực chưa sẵn sàng. Đạo hữu hãy thử lại sau.'),{error_code:'AUTH_CONFIG_NOT_READY'}));}
    const action=String(req.action||'status');
    if(action==='defer_profile'){
      const remind_at=Math.floor(Date.now()/1000)+86400;
      nk.storageWrite([{collection:'compliance_activation',key:'reminder',userId:ctx.userId,value:{remind_at},permissionRead:0,permissionWrite:0}]);
      return JSON.stringify({success:true,remind_at});
    }
    if(action==='privacy_withdraw')return JSON.stringify(privacyWithdraw(ctx,nk,req));
    if(action==='profile'){
      const saved=nk.storageRead([{collection:'compliance_activation',key:'profile',userId:ctx.userId}])[0];
      const pending=nk.storageRead([{collection:'compliance_activation',key:'challenge',userId:ctx.userId}])[0];
      const now=Date.now()/1000;
      let privacy:any=null;try{privacy=privacyView(ctx,nk);}catch(_e){}
      const publicProfile=compliancePublicProfile(saved?saved.value:null);if(privacy)publicProfile.consent=privacy.state;
      return JSON.stringify(Object.assign({success:true,profile:publicProfile,privacy:privacy,policy:p,profile_update_at:profileUpdateAt(ctx,saved,now),retry_at:otpAccountRetry(ctx,nk,p,now)},otpTiming(now,pending?pending.value:null)));
    }
    if(action==='status'||action==='heartbeat')return JSON.stringify(complianceStatus(ctx,nk,p,action==='heartbeat'&&req.playing===true));
    const env=ctx.env||{};
    if(!((p.provider==='mock'&&String(env.COMPLIANCE_ALLOW_MOCK)==='true')||(p.provider==='speedsms'&&speedSmsReady(env))))return JSON.stringify(complianceFailure('PROVIDER_UNAVAILABLE','Xác thực số điện thoại chưa sẵn sàng. Đạo hữu hãy thử lại sau.'));
    const now=Date.now()/1000;
    const stored=nk.storageRead([{collection:'compliance_activation',key:'challenge',userId:ctx.userId}])[0];
    if(action==='request') {
      if(stored&&Number(stored.value.resend_at)>now)return JSON.stringify(Object.assign(complianceFailure('OTP_COOLDOWN','Đạo hữu hãy chờ trước khi yêu cầu mã mới.'),otpTiming(now,stored.value),{retry_at:Number(stored.value.resend_at)}));
      const current=nk.storageRead([{collection:'compliance_activation',key:'profile',userId:ctx.userId}])[0];
      const until=profileUpdateAt(ctx,current,now);
      if(until)return profileCooldownResponse(now,until);
      if(current&&String(current.value.birth_date)!==String(req.birth_date)&&p.allow_birth_date_change!==true)return JSON.stringify(complianceFailure('DOB_REVIEW_REQUIRED','Đạo hữu hãy liên hệ hỗ trợ để điều chỉnh ngày sinh đã xác thực.'));
      const minAge=Number.isSafeInteger(p.min_age)?p.min_age:12;
      const age=complianceAge(String(req.birth_date||''),now),guardian=age>=minAge&&age<p.guardian_below_age;
      if(age>=0&&age<minAge)return JSON.stringify(complianceFailure('AGE_RESTRICTED','Trò chơi chỉ dành cho người chơi từ đủ 12 tuổi trở lên. Hệ thống tự động từ chối đăng ký đối với người chơi dưới 12 tuổi.'));
      const phone=complianceNormalizePhone(String(guardian?req.guardian_phone:req.phone_number));
      if(age<0||String(req.full_name||'').trim().length<2||String(req.full_name).length>100||!/^0[35789]\d{8}$/.test(phone)||(guardian&&(String(req.guardian_name||'').trim().length<2||String(req.guardian_name).length>100||req.guardian_consent!==true)))return JSON.stringify(complianceFailure('PROFILE_INVALID','Đạo hữu hãy nhập đúng họ tên, ngày sinh, số di động Việt Nam và thông tin người giám hộ nếu cần.'));
      let guardianBirthDate='';
      if(guardian) {
        guardianBirthDate=String(req.guardian_birth_date||'').trim();
        const guardianAge=complianceAge(guardianBirthDate,now);
        if(guardianAge<0)return JSON.stringify(complianceFailure('PROFILE_INVALID','Đạo hữu hãy nhập đúng ngày tháng năm sinh của người giám hộ.'));
        if(guardianAge<18||guardianAge<=age)return JSON.stringify(complianceFailure('GUARDIAN_UNDERAGE','Người giám hộ phải từ đủ 18 tuổi trở lên và lớn tuổi hơn người chơi theo quy định pháp luật.'));
        const playerPhone=complianceNormalizePhone(req.phone_number);
        const existingSelfPhone=(current&&current.value&&current.value.phone_owner==='self')?complianceNormalizePhone(current.value.phone_number):'';
        if((playerPhone&&playerPhone===phone)||(existingSelfPhone&&existingSelfPhone===phone))return JSON.stringify(complianceFailure('GUARDIAN_PHONE_SAME_AS_PLAYER','Số điện thoại người giám hộ không được trùng với số điện thoại của người chơi.'));
      }
      const deviceId=typeof req.device_id==='string'?req.device_id.trim().slice(0,128):'';
      const tosVersion=typeof p.tos_version==='string'&&p.tos_version.trim()?p.tos_version.trim().slice(0,32):'v1.0';
      let privacy:any=null;try{privacy=privacyCapture(ctx,nk,req);}catch(_e){return JSON.stringify(complianceFailure('PRIVACY_CHANGED','Đạo hữu hãy xem lại lựa chọn dữ liệu và xác nhận thông tin cá nhân. Chỉ người đủ tuổi theo chính sách mới được bật mục tùy chọn.'));}
      const limit=otpRateReserve(ctx,nk,p,phone,now);
      if(limit.retry_at)return JSON.stringify({success:false,allowed:false,reason:'OTP_COOLDOWN',error_code:'AUTH_CODE_COOLDOWN',message:'Đạo hữu đã yêu cầu mã gần đây. Hãy chờ trước khi thử lại.',server_time:now,retry_at:limit.retry_at,resend_at:limit.retry_at});
      if(!limit.ok)return JSON.stringify(complianceFailure('OTP_RATE_UNAVAILABLE','Chưa thể kiểm tra giới hạn gửi mã. Đạo hữu hãy thử lại sau.'));
      const value:any={full_name:String(req.full_name).trim(),birth_date:String(req.birth_date),phone_number:phone,guardian_name:guardian?String(req.guardian_name).trim():'',guardian_birth_date:guardianBirthDate,phone_owner:guardian?'guardian':'self',guardian_consent:guardian&&req.guardian_consent===true,guardian_consent_at:guardian?now:null,device_id:deviceId,tos_version:tosVersion,challenge_id:nk.uuidv4(),base_profile_version:current?current.version:'*',base_profile_revision:current?Number(current.value.revision||0):0,expires:now+p.otp_ttl_seconds,resend_at:now+p.otp_resend_seconds,attempts:0,policy_revision:p.revision,provider:p.provider};
      if(privacy)value.privacy=privacy;
      try{nk.storageWrite([{collection:'compliance_activation',key:'challenge',userId:ctx.userId,value:value,version:stored?stored.version:'*',permissionRead:0,permissionWrite:0}]);}
      catch(_e){return JSON.stringify(complianceFailure('OTP_REQUEST_BUSY','Đạo hữu vừa yêu cầu một mã khác. Hãy dùng mã mới nhất hoặc thử lại sau.'));}
      if(p.provider==='speedsms') {
        try {
          const pin=speedSmsPin(nk);
          const ttlMinutes=String(Math.max(1,Math.round(p.otp_ttl_seconds/60)));
          const content=guardian
            ? String(env.SPEEDSMS_GUARDIAN_CONTENT||'Ma xac thuc dong y giam ho tai khoan tro choi Thong Thien Lo cho nguoi choi {player_name} la: {pin_code}. Hieu luc {ttl_minutes} phut.')
                .split('{player_name}').join(speedSmsAsciiName(value.full_name))
                .split('{pin_code}').join(pin)
                .split('{ttl_minutes}').join(ttlMinutes)
            : String(env.SPEEDSMS_CONTENT||'Ma xac thuc cua dao huu la {pin_code}. Khong chia se ma nay.').split('{pin_code}').join(pin);
          const smsType=Number(env.SPEEDSMS_SMS_TYPE||'4'),sender=String(env.SPEEDSMS_SENDER||'');
          const smsBody:any={to:[phone],sms_type:smsType,content:content};
          if(smsType!==4||sender.trim())smsBody.sender=sender;
          const response=nk.httpRequest('https://api.speedsms.vn/index.php/sms/send','POST',{'Content-Type':'application/json','Authorization':'Basic '+nk.base64Encode(env.SPEEDSMS_ACCESS_TOKEN+':x')},JSON.stringify(smsBody),10000);
          const body=JSON.parse(response.body);
          if(response.code!==200||body.status!=='success'||String(body.code)!=='00'||!body.data||!(Number(body.data.totalSMS)>0)||!Array.isArray(body.data.invalidPhone)||body.data.invalidPhone.length!==0)throw Error('provider rejected');
          const pending=nk.storageRead([{collection:'compliance_activation',key:'challenge',userId:ctx.userId}])[0];
          if(!pending||pending.value.challenge_id!==value.challenge_id||Date.now()/1000>=value.expires)throw Error('challenge changed');
          value.otp_digest=speedSmsDigest(nk,env,value.challenge_id,pin);
          nk.storageWrite([{collection:'compliance_activation',key:'challenge',userId:ctx.userId,value:value,version:pending.version,permissionRead:0,permissionWrite:0}]);
        } catch(_e) {return JSON.stringify(Object.assign(complianceFailure('PROVIDER_UNAVAILABLE','Chưa thể gửi mã xác thực. Đạo hữu hãy chờ rồi thử lại.'),otpTiming(Date.now()/1000,value)));}
        return JSON.stringify(Object.assign({success:true,mock:false,message:'Mã xác thực đã được yêu cầu gửi. Đạo hữu hãy kiểm tra tin nhắn.',phone_owner:value.phone_owner},otpTiming(Date.now()/1000,value)));
      }
      return JSON.stringify(Object.assign({success:true,mock:true,message:'Chế độ thử nghiệm: nhập mã 12345. Chưa gửi SMS thật.',phone_owner:value.phone_owner},otpTiming(Date.now()/1000,value)));
    }
    if(action==='verify') {
      if(!stored||!stored.value.challenge_id||!stored.value.base_profile_version||stored.value.expires<=now||stored.value.attempts>=p.otp_max_attempts||stored.value.policy_revision!==p.revision||String(stored.value.provider||'mock')!==p.provider||(p.provider==='speedsms'&&!stored.value.otp_digest))return JSON.stringify(complianceFailure('OTP_EXPIRED','Mã đã hết hiệu lực. Đạo hữu hãy yêu cầu mã mới.'));
      const value=stored.value;value.attempts+=1;
      try{nk.storageWrite([{collection:'compliance_activation',key:'challenge',userId:ctx.userId,value:value,version:stored.version,permissionRead:0,permissionWrite:0}]);}
      catch(_e){return JSON.stringify(complianceFailure('OTP_BUSY','Mã đang được kiểm tra. Đạo hữu hãy chờ giây lát.'));}
      if(p.provider==='mock'?String(req.otp)!=='12345':speedSmsDigest(nk,env,value.challenge_id,String(req.otp||''))!==value.otp_digest)return JSON.stringify(complianceFailure('OTP_INVALID','Mã xác thực chưa đúng. Đạo hữu hãy kiểm tra lại.'));
      let locks:any[];
      try {
        const old=nk.storageRead([{collection:'compliance_activation',key:'profile',userId:ctx.userId}])[0];
        if((old?old.version:'*')!==value.base_profile_version)throw Error('profile changed');
        const until=profileUpdateAt(ctx,old,now);
        if(until)return profileCooldownResponse(now,until);
        locks=compliancePhoneLocks(nk,ctx,String(old&&old.value.phone_number||''),String(value.phone_number));
        const counts=nk.sqlQuery(`SELECT COUNT(*) FILTER (WHERE COALESCE(value->>'phone_owner','self')='self') AS personal_count, COUNT(*) FILTER (WHERE value->>'phone_owner'='guardian') AS guardian_count FROM storage WHERE collection='compliance_activation' AND key='profile' AND user_id<>$1::uuid AND value->>'phone_number'=$2 AND value->>'is_phone_verified'='true' AND ($3::boolean OR COALESCE(value->>'verification_method','')<>'mock')`,[ctx.userId,value.phone_number,p.provider==='mock'])[0];
        if(!counts||!Number.isSafeInteger(Number(counts.personal_count))||!Number.isSafeInteger(Number(counts.guardian_count)))throw Error('phone check unavailable');
        if(value.phone_owner==='self'&&Number(counts.personal_count)>0)return JSON.stringify(complianceFailure('PHONE_ALREADY_USED','Số điện thoại này đã được dùng cho một tài khoản khác. Đạo hữu hãy chọn số khác hoặc liên hệ hỗ trợ.'));
        if(value.phone_owner==='guardian'&&Number(counts.guardian_count)>=p.guardian_phone_max_accounts)return JSON.stringify(complianceFailure('GUARDIAN_PHONE_LIMIT','Số điện thoại người giám hộ đã đạt giới hạn hồ sơ. Đạo hữu hãy dùng số khác hoặc liên hệ hỗ trợ.'));
      }catch(_e){return JSON.stringify(complianceFailure('PROFILE_CHANGED','Không thể kiểm tra hồ sơ hiện tại. Đạo hữu hãy tải lại và yêu cầu mã mới.'));}
      const tosVersion=String(value.tos_version||p.tos_version||'v1.0');
      const verifiedAtVn=complianceVnTimestamp(now);
      const profile={full_name:value.full_name,birth_date:value.birth_date,phone_number:value.phone_number,guardian_name:value.guardian_name,guardian_birth_date:String(value.guardian_birth_date||''),phone_owner:value.phone_owner,guardian_consent:value.guardian_consent,guardian_consent_at:value.guardian_consent_at,tos_version:tosVersion,policy_revision:p.revision,activation_challenge_id:value.challenge_id,revision:Number(value.base_profile_revision)+1,is_phone_verified:true,verification_method:p.provider,verified_at:now};
      let consentWrites:any[]=[];try{consentWrites=privacyWrites(ctx,nk,value.privacy,value.challenge_id,p.provider,value.phone_owner==='guardian'?'guardian':'account_holder');}catch(_e){return JSON.stringify(complianceFailure('PRIVACY_CHANGED','Lựa chọn dữ liệu đã thay đổi. Đạo hữu hãy xem lại hồ sơ và yêu cầu mã mới.'));}
      const audit={schema_version:2,action:'verified_profile_update',revision:profile.revision,at:now,verified_at_vn:verifiedAtVn,method:p.provider,phone_owner:profile.phone_owner,guardian_consent:profile.guardian_consent,device_id:String(value.device_id||''),tos_version:tosVersion,policy_revision:p.revision};
      try{nk.storageWrite([
        {collection:'compliance_activation',key:'profile',userId:ctx.userId,value:profile,version:value.base_profile_version,permissionRead:0,permissionWrite:0},
        {collection:'compliance_activation',key:'audit:'+value.challenge_id,userId:ctx.userId,value:audit,version:'*',permissionRead:0,permissionWrite:0},
        ...locks, ...consentWrites
      ]);}catch(_e){return JSON.stringify(complianceFailure('PROFILE_CHANGED','Hồ sơ đã thay đổi. Đạo hữu hãy tải lại và yêu cầu mã mới.'));}
      if(typeof nk.sqlExec==='function'){
        try{
          nk.sqlExec(`INSERT INTO compliance_consent_log(id,user_id,challenge_id,actor_role,player_full_name,player_birth_date,guardian_name,guardian_birth_date,verified_phone,verification_method,verified_at,verified_at_vn,client_ip,device_id,tos_version,policy_revision,privacy_notice_hash)
            VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,$10,to_timestamp($11),$12,$13,$14,$15,$16,$17) ON CONFLICT(challenge_id) DO NOTHING`,[
            nk.uuidv4(),ctx.userId,String(value.challenge_id),profile.phone_owner==='guardian'?'guardian':'account_holder',
            profile.full_name,profile.birth_date,profile.guardian_name,profile.guardian_birth_date,
            profile.phone_number,p.provider,now,verifiedAtVn,String(ctx.clientIp||''),String(value.device_id||''),
            tosVersion,Number(p.revision),String(value.privacy&&value.privacy.notice_hash?value.privacy.notice_hash:'')
          ]);
        }catch(_e){/* Immutable consent log best-effort on mock/schema-pending nodes without breaking committed profile */}
      }
      if(profile.phone_owner==='guardian'&&p.provider==='speedsms'){
        try{
          const smsType=Number(env.SPEEDSMS_SMS_TYPE||'4'),sender=String(env.SPEEDSMS_SENDER||'');
          const confirmText=String(env.SPEEDSMS_GUARDIAN_CONFIRMED_CONTENT||'Tai khoan Thong Thien Lo cua {player_name} da duoc xac nhan giam ho. Neu khong phai ban dong y, hay yeu cau khoa tai khoan tai lkvustudio.com/account/guardian-revoke hoac admin@lkvustudio.com.')
            .split('{player_name}').join(speedSmsAsciiName(profile.full_name));
          const smsBody:any={to:[profile.phone_number],sms_type:smsType,content:confirmText};
          if(smsType!==4||sender.trim())smsBody.sender=sender;
          nk.httpRequest('https://api.speedsms.vn/index.php/sms/send','POST',{'Content-Type':'application/json','Authorization':'Basic '+nk.base64Encode(env.SPEEDSMS_ACCESS_TOKEN+':x')},JSON.stringify(smsBody),10000);
        }catch(_e){/* Post-verify guardian notification SMS is best-effort */}
      }
      try{nk.storageDelete([{collection:'compliance_activation',key:'challenge',userId:ctx.userId}]);}catch(_e){/* Profile+audit already committed; CAS prevents replay until cleanup/expiry. */}
      const publicProfile=compliancePublicProfile(profile);let privacy:any=null;try{privacy=privacyView(ctx,nk);}catch(_e){}if(privacy)publicProfile.consent=privacy.state;
      return JSON.stringify(Object.assign(complianceStatus(ctx,nk,p,false),{profile:publicProfile,privacy:privacy}));
    }
    return JSON.stringify(complianceFailure('INVALID_ACTION','Thao tác chưa hợp lệ.'));
}
function complianceCombatGate(id:string,ctx:nkruntime.Context,nk:nkruntime.Nakama):string|null {
    const combat=['thien_dao_start','start_stage','start_trial_tower','prepare_trial_tower','start_ruins','pick_ruins_card','sweep_ruins','tribulation_action','start_sweep','award_stage_progression','finish_trial_tower'];
    if(combat.indexOf(id)<0||!ctx.userId)return null;
    try {const result=complianceStatus(ctx,nk,compliancePolicy(nk,ctx),true);return result.allowed?null:JSON.stringify(result);}
    catch(_e){return JSON.stringify(complianceFailure('POLICY_UNAVAILABLE','Thiết lập quyền chơi chưa sẵn sàng. Đạo hữu hãy thử lại sau.'));}
}

function linkedRpc_health_heartbeat(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc('health_heartbeat', healthHeartbeat)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_hero_balance_x_save(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return withRpcDiagnostics("admin_hero_balance_x_save", rpcAdminHeroBalanceSave)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_skill_policy_save(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return withRpcDiagnostics("admin_skill_policy_save", rpcAdminSkillPolicySave)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_hero_update(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return withRpcDiagnostics("admin_hero_update", rpcAdminHeroUpdate)(ctx,logger,nk,payload);
}

function linkedRpc_admin_asset_trace(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('admin_asset_trace',adminAssetTrace)(ctx,logger,nk,payload);
}

function accountHistoryPolicy(p:any):any {
    const statuses=['pending','validated','fulfilled','failed','cancelled','expired','voided','granted','verified','consumed'];
    if(!p||p.schema_version!==1||!Number.isSafeInteger(p.revision)||p.revision<1||!Number.isSafeInteger(p.page_size)||!Number.isSafeInteger(p.max_page_size)||p.page_size<1||p.max_page_size<p.page_size||p.max_page_size>50||!Array.isArray(p.allowed_statuses)||p.allowed_statuses.some((s:any)=>statuses.indexOf(s)<0)||!Number.isSafeInteger(p.display_utc_offset_seconds)||Math.abs(p.display_utc_offset_seconds)>50400)throw Error('HISTORY_POLICY_INVALID');
    return p;
}
function accountHistoryCte():string {
    return `WITH history AS (
      SELECT 'order:'||o.id AS reference,o.product_id,o.platform,
      CASE WHEN EXISTS(SELECT 1 FROM monetization_purchases p WHERE p.user_id=o.user_id AND COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)=o.id AND p.status='voided') THEN 'voided' WHEN o.status='canceled' THEN 'cancelled' ELSE o.status END AS status,
      o.created_at,
      CASE WHEN o.status='pending' THEN NULL ELSE COALESCE(o.validated_at,o.checkout_closed_at,o.updated_at) END AS processed_at,
      o.target_server_id,o.target_generation,o.id AS financial_order_ref,(o.is_test_purchase OR o.vip_environment='sandbox') AS is_test_purchase FROM monetization_purchase_orders o WHERE o.user_id=$1
      UNION ALL
      SELECT 'legacy:'||p.id::text,p.product_id,p.platform,p.status,p.created_at,p.created_at AS processed_at,p.target_server_id,p.target_generation,NULL::text,false
      FROM monetization_purchases p WHERE p.user_id=$1 AND NOT EXISTS(SELECT 1 FROM monetization_purchase_orders o WHERE o.user_id=p.user_id AND o.id=COALESCE(NULLIF(p.purchase_order_id,''),p.request_id)))`;
}
function accountHistoryQuery():string {
    return accountHistoryCte()+`
      SELECT reference,product_id,COALESCE((SELECT display_name FROM game_store_products s WHERE s.product_id=history.product_id),product_id) AS product_name,platform,status,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(processed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS processed_at,target_server_id,target_generation,
      CASE WHEN job.job_status='review' THEN 'review'
           WHEN job.payment_state='PENDING' THEN 'pending'
           WHEN job.job_status IN ('queued','retry','processing','delivered') THEN 'recovering'
           ELSE '' END AS recovery_state,
      CASE WHEN job.job_status='review' THEN job.review_case_id ELSE '' END AS review_case_id,
      history.is_test_purchase,f.original_amount::text AS paid_amount,f.currency,f.source AS price_source,to_char(f.last_synced_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS financial_synced_at,snap.refunded_amount::text AS refunded_amount
      FROM history LEFT JOIN payment_financial_records f ON f.purchase_order_id=history.financial_order_ref
      LEFT JOIN LATERAL (
        SELECT j.status AS job_status,j.payment_state,j.review_case_id
        FROM payment_delivery_jobs j
        WHERE history.status='pending' AND (j.purchase_order_id=history.financial_order_ref
          OR (j.purchase_order_id IS NULL AND j.expected_order_id=history.financial_order_ref))
          AND (j.expected_user_id='' OR j.expected_user_id=$1::text)
        ORDER BY j.updated_at DESC LIMIT 1
      ) job ON TRUE
      LEFT JOIN LATERAL (SELECT refunded_amount FROM payment_financial_snapshots WHERE purchase_order_id=f.purchase_order_id ORDER BY provider_event_at DESC,synced_at DESC LIMIT 1) snap ON TRUE
      WHERE ($2='' OR status=$2) AND ($3='' OR (created_at,reference)<(NULLIF($3,'')::timestamptz,$4))
      ORDER BY created_at DESC,reference DESC LIMIT $5`;
}
function linkedRpc_account_history(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('account_history',accountHistory)(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function accountHistory(ctx:nkruntime.Context,_logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    if(!ctx.userId)return JSON.stringify({success:false,reason:'AUTH_REQUIRED',message:'Đạo hữu hãy đăng nhập để tra cứu.'});
    let req:any,policy:any,active:any;
    try{req=JSON.parse(payload||'{}');active=getActiveRemoteConfig(nk);policy=accountHistoryPolicy(active.config.system.account_history);}
    catch(_e){return JSON.stringify({success:false,reason:'HISTORY_UNAVAILABLE',message:'Sổ giao dịch chưa sẵn sàng. Đạo hữu hãy thử lại sau.'});}
    const status=String(req.status||'');
    if(status && policy.allowed_statuses.indexOf(status)<0)return JSON.stringify({success:false,reason:'INVALID_FILTER',message:'Bộ lọc giao dịch chưa hợp lệ.'});
    if(req.limit!==undefined && (!Number.isSafeInteger(req.limit)||req.limit<1))return JSON.stringify({success:false,reason:'INVALID_PAGE',message:'Số dòng tra cứu chưa hợp lệ.'});
    const numbered=req.page!==undefined;
    if(numbered&&(!Number.isSafeInteger(req.page)||req.page<1||req.cursor))return JSON.stringify({success:false,reason:'INVALID_PAGE',message:'Trang tra cứu chưa hợp lệ.'});
    const limit=Math.min(req.limit||(numbered?5:policy.page_size),policy.max_page_size);
    let cursor:any={created_at:'',reference:''};
    if(req.cursor){try{if(typeof req.cursor!=='string'||req.cursor.length>1000)throw Error();cursor=JSON.parse(req.cursor);if(typeof cursor.reference!=='string'||cursor.reference.length>300||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,6}Z$/.test(cursor.created_at)||!isFinite(Date.parse(cursor.created_at)))throw Error();}catch(_e){return JSON.stringify({success:false,reason:'INVALID_CURSOR',message:'Trang tra cứu đã thay đổi. Đạo hữu hãy tải lại.'});}}
    let page=1,totalCount=0,totalPages=1;
    if(numbered){
        const counts=nk.sqlQuery(accountHistoryCte()+" SELECT COUNT(*)::BIGINT AS total_count FROM history WHERE ($2='' OR status=$2)",[ctx.userId,status]);
        totalCount=Number(counts[0].total_count);
        totalPages=Math.max(1,Math.ceil(totalCount/limit));
        page=Math.min(req.page,totalPages);
    }
    const rows=nk.sqlQuery(accountHistoryQuery()+(numbered?' OFFSET $6':''),numbered?[ctx.userId,status,'','',limit+1,(page-1)*limit]:[ctx.userId,status,cursor.created_at,cursor.reference,limit+1]);
    const hasMore=rows.length>limit,transactions=rows.slice(0,limit).map((r:any)=>({reference:r.reference,product_id:r.product_id,product_name:r.product_name,platform:r.platform,status:r.status,recovery_state:r.recovery_state||'',review_case_id:r.review_case_id||'',created_at:r.created_at,processed_at:r.processed_at||null,target_server_id:r.target_server_id,target_generation:Number(r.target_generation),is_test_purchase:r.is_test_purchase===true,paid_amount:r.paid_amount==null?null:String(r.paid_amount),currency:r.currency||null,price_recorded:r.paid_amount!=null,price_source:r.price_source||null,refunded_amount:r.refunded_amount==null?null:String(r.refunded_amount),financial_synced_at:r.financial_synced_at||null}));
    const last=transactions[transactions.length-1];
    const stored=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},{collection:'player_inventory',key:'items',userId:ctx.userId}]);
    const profile=stored.find((r:any)=>r.collection==='player_profiles'),inventory=stored.find((r:any)=>r.collection==='player_inventory');
    const resources:any={};for(const key of ['gold','gems'])resources[key]=Math.max(0,Number(profile&&profile.value.resources&&profile.value.resources[key]||0));
    const now=Date.now()/1000,day=new Date((now+25200)*1000).toISOString().slice(0,10);
    const activity=nk.sqlQuery('SELECT seconds FROM player_health_activity WHERE user_id=$1::uuid AND day=$2',[ctx.userId,day]);
    const combat=nk.sqlQuery('SELECT COALESCE(SUM(seconds+GREATEST(0,LEAST($3,lease_until)-last_at)),0) AS seconds FROM compliance_playtime WHERE user_id=$1::uuid AND day=$2',[ctx.userId,day,now]);
    return JSON.stringify({success:true,config_version:active.version,server_time:now,policy:policy,summary:{resources:resources,inventory_entry_count:inventory&&Array.isArray(inventory.value.items)?inventory.value.items.length:0,activity_seconds:activity.length?Number(activity[0].seconds):0,combat_seconds:combat.length?Number(combat[0].seconds):0},transactions:transactions,next_cursor:hasMore?JSON.stringify({created_at:last.created_at,reference:last.reference}):'',...(numbered?{page,limit,total_count:totalCount,total_pages:totalPages}:{})});
}

function healthHeartbeat(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (!ctx.userId) return JSON.stringify({success:false});
    const request = JSON.parse(payload || '{}');
    if (typeof request.active !== 'boolean') return JSON.stringify({success:false});
    const now = Date.now() / 1000;
    const day = new Date((now + 25200) * 1000).toISOString().slice(0,10);
    const midnight = Math.floor((now + 25200) / 86400) * 86400 - 25200;
    // Atomic account-wide update; repeated/concurrent requests cannot double credit.
    const credit = `CASE WHEN player_health_activity.active AND $4::boolean AND $3::double precision-player_health_activity.last_at BETWEEN 0 AND 90 THEN LEAST(45,$3::double precision-player_health_activity.last_at) ELSE 0 END`;
    const daily = `CASE WHEN player_health_activity.day=$2 THEN player_health_activity.seconds + (${credit}) ELSE LEAST((${credit}),$3::double precision-$5::double precision) END`;
    const rows = nk.sqlQuery(`INSERT INTO player_health_activity(user_id,day,last_at,active) VALUES($1::uuid,$2,$3,$4)
      ON CONFLICT(user_id) DO UPDATE SET day=$2, seconds=${daily},
      continuous_seconds=CASE WHEN (${credit})>0 THEN player_health_activity.continuous_seconds+(${credit}) ELSE 0 END,
      milestone=CASE WHEN player_health_activity.day=$2 THEN player_health_activity.milestone ELSE 0 END,
      last_at=GREATEST(player_health_activity.last_at,$3), active=$4
      RETURNING day,seconds,continuous_seconds,milestone`, [ctx.userId,day,now,request.active,midnight]);
    const row = rows[0];
    const milestone = Math.floor(Number(row.seconds) / 1800);
    const result = {success:true,day:row.day,seconds:Number(row.seconds),continuous_seconds:Number(row.continuous_seconds),milestone:milestone};
    if (milestone > Number(row.milestone)) {
      const claimed = nk.sqlQuery(`UPDATE player_health_activity SET milestone=$3 WHERE user_id=$1::uuid AND day=$2 AND milestone<$3 RETURNING user_id`, [ctx.userId,day,milestone]);
      if (claimed.length) {
        try { nk.notificationSend(ctx.userId, 'Health reminder', result, 148, undefined, false); }
        catch (error) { logger.warn('Health reminder push failed; heartbeat snapshot recovers'); }
      }
    }
    return JSON.stringify(result);
}
// Phase 2: Config Tables + Seed + Config RPC
// Build: npx esbuild data/modules/main.ts --bundle --platform=node --target=es5 --outfile=data/build/index.js

function diagnosticRpc_admin_player_data_export(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_player_data_export', adminPlayerDataExport)(ctx, logger, nk, payload);
}

function diagnosticRpc_operator_gift_codes(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('operator_gift_codes', operatorGiftCodes)(ctx, logger, nk, payload);
}

function diagnosticRpc_mail_tick(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('mail_tick', rpcMailTick)(ctx, logger, nk, payload);
}

function diagnosticRpc_sweep_tick(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('sweep_tick', rpcSweepTick)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_whoami(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_whoami', rpcAdminWhoami)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_config_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_config_get', rpcAdminConfigGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_config_update(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_config_update', rpcAdminConfigUpdate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_config_toggle(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_config_toggle', rpcAdminConfigToggle)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_config_validate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_config_validate', rpcAdminConfigValidate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_config_rollback(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_config_rollback', rpcAdminConfigRollback)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_list", rpc_admin_enemy_catalog_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_get", rpc_admin_enemy_catalog_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_save", rpc_admin_enemy_catalog_save)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_enemy_catalog_batch(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_batch", rpc_admin_enemy_catalog_batch)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_delete", rpc_admin_enemy_catalog_delete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_set_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_set_list", rpc_admin_enemy_visual_set_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_set_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_set_get", rpc_admin_enemy_visual_set_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_set_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_set_save", rpc_admin_enemy_visual_set_save)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_set_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_set_delete", rpc_admin_enemy_visual_set_delete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_asset_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_asset_list", rpc_admin_enemy_visual_asset_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_asset_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_asset_get", rpc_admin_enemy_visual_asset_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_asset_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_asset_save", rpc_admin_enemy_visual_asset_save)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_visual_asset_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_visual_asset_delete", rpc_admin_enemy_visual_asset_delete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_skill_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_skill_list", rpc_admin_enemy_skill_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_skill_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_skill_get", rpc_admin_enemy_skill_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_skill_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_skill_save", rpc_admin_enemy_skill_save)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_skill_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_skill_delete", rpc_admin_enemy_skill_delete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_campaign_overview(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_campaign_overview", rpc_admin_campaign_overview)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_campaign_stage_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_campaign_stage_get", rpc_admin_campaign_stage_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_campaign_stage_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_campaign_stage_save", rpc_admin_campaign_stage_save)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_campaign_stage_resolve(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_campaign_stage_resolve", rpc_admin_campaign_stage_resolve)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_stage_entry_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_stage_entry_list", rpc_admin_enemy_stage_entry_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_stage_entry_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_stage_entry_get", rpc_admin_enemy_stage_entry_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_stage_entry_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_stage_entry_save", rpc_admin_enemy_stage_entry_save)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_stage_entry_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_stage_entry_delete", rpc_admin_enemy_stage_entry_delete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_status", rpc_admin_enemy_catalog_status)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_normalize(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_normalize", rpc_admin_enemy_catalog_normalize)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_preview(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_preview", rpc_admin_enemy_catalog_preview)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_validate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_validate", rpc_admin_enemy_catalog_validate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_migrate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_migrate", rpc_admin_enemy_catalog_migrate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_publish(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_publish", rpc_admin_enemy_catalog_publish)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_catalog_rollback(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_catalog_rollback", rpc_admin_enemy_catalog_rollback)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_release_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_release_list", rpc_admin_enemy_release_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_release_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_release_get", rpc_admin_enemy_release_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_audit_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_audit_list", rpc_admin_enemy_audit_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_enemy_audit_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_enemy_audit_get", rpc_admin_enemy_audit_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_portal_user_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_portal_user_get", rpcPortalUserGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_portal_presence(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_portal_presence", rpcPortalPresence)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_portal_users_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_portal_users_list", rpcPortalUsersList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_portal_character_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_portal_character_get", rpcPortalCharacterGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_portal_character_update(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_portal_character_update", rpcPortalCharacterUpdate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_inventory_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_inventory_get", rpcPortalInventoryGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_character_logs_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_character_logs_list", rpcPortalCharacterLogsList)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_user_logs_query(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_user_logs_query", rpcPortalUserLogsQuery)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_regulatory_export_create(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_regulatory_export_create", rpcPortalRegulatoryExportCreate)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_regulatory_export_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_regulatory_export_list", rpcPortalRegulatoryExportList)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_regulatory_export_download(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_regulatory_export_download", rpcPortalRegulatoryExportDownload)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_log_health_summary(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_log_health_summary", rpcPortalLogHealthSummary)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_portal_catalog_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_portal_catalog_get", rpcPortalCatalogGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_order_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_order_list", rpcPortalOrderList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_order_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_order_get", rpcPortalOrderGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_order_recovery_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_order_recovery_get", rpcAdminOrderRecovery)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_order_fulfill(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_order_fulfill", rpcAdminOrderFulfill)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_recovery_jobs_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_recovery_jobs_list", rpcAdminRecoveryJobsList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_recovery_job_reverify(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_recovery_job_reverify", rpcAdminRecoveryJobReverify)(ctx, logger, nk, payload);
}

function diagnosticRpc_google_play_delivery(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("google_play_delivery", googlePlayDelivery)(ctx, logger, nk, payload);
}

function diagnosticRpc_google_play_refund_sync(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("google_play_refund_sync", rpcGooglePlayRefundSync)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_refund_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_refund_list", rpcAdminRefundList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_refund_detail(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_refund_detail", rpcAdminRefundDetail)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_refund_decide(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_refund_decide", rpcAdminRefundDecide)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_refund_policy(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_refund_policy", rpcAdminRefundPolicy)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_ad_reward_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_ad_reward_list", rpcPortalAdList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_reconciliation_report(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_reconciliation_report", rpcPortalReconciliation)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_accounting_settlement(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_accounting_settlement", rpcPortalAccountingSettlement)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_spirit_root_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_spirit_root_list', rpcAdminSpiritRootList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_spirit_root_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_spirit_root_get', rpcAdminSpiritRootGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_spirit_root_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_spirit_root_save', rpcAdminSpiritRootSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_spirit_root_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_spirit_root_delete', rpcAdminSpiritRootDelete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_spirit_root_material_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_spirit_root_material_list', rpcAdminSpiritRootMaterials)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_spirit_root_level_template_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_spirit_root_level_template_list', rpcAdminSpiritRootLevelTemplateList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_spirit_root_level_template_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_spirit_root_level_template_save', rpcAdminSpiritRootLevelTemplateSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_talisman_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_talisman_list', rpcAdminTalismanList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_talisman_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_talisman_get', rpcAdminTalismanGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_talisman_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_talisman_save', rpcAdminTalismanSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_talisman_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_talisman_delete', rpcAdminTalismanDelete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_talisman_material_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_talisman_material_list', rpcAdminTalismanMaterials)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_talisman_level_template_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_talisman_level_template_list', rpcAdminTalismanLevelTemplateList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_talisman_level_template_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_talisman_level_template_save', rpcAdminTalismanLevelTemplateSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_than_luan_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_than_luan_get', rpcAdminThanLuanGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_than_luan_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_than_luan_save', rpcAdminThanLuanSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_than_luan_material_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_than_luan_material_list', rpcAdminThanLuanMaterials)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_meridian_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_meridian_get', rpcAdminMeridianGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_meridian_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_meridian_save', rpcAdminMeridianSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_meridian_audit_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_meridian_audit_list', rpcAdminMeridianAuditList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_hero_domain_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_hero_domain_get', rpcAdminHeroDomainGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_hero_domain_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_hero_domain_save', rpcAdminHeroDomainSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_hero_domain_audit_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_hero_domain_audit_list', rpcAdminHeroDomainAuditList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_item_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_item_list', rpcAdminItemList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_item_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_item_get', rpcAdminItemGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_item_update(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_item_update', rpcAdminItemUpdate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_item_toggle(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_item_toggle', rpcAdminItemToggle)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_item_group_update(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_item_group_update', rpcAdminItemGroupUpdate)(ctx, logger, nk, payload);
}

function diagnosticRpc_item_batch_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('item_batch_get', rpcItemBatchGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_tribulation_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_tribulation_get", rpcAdminTribulationGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_tribulation_publish(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_tribulation_publish", rpcAdminTribulationPublish)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_pack_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_pack_list', rpcAdminPackList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_pack_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_pack_get', rpcAdminPackGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_pack_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_pack_save', rpcAdminPackSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_pack_toggle(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_pack_toggle', rpcAdminPackToggle)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_pack_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_pack_delete', rpcAdminPackDelete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_list', rpcAdminServerList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_inspect(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_inspect', rpcAdminServerInspect)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_thien_dao_inspect(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_thien_dao_inspect', adminThienDaoInspect)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_thien_dao_character_get(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return withRpcDiagnostics('admin_thien_dao_character_get',adminThienDaoCharacterGet)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_thien_dao_character_save(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return withRpcDiagnostics('admin_thien_dao_character_save',adminThienDaoCharacterSave)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_thien_dao_reports(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_thien_dao_reports', adminThienDaoReports)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_thien_dao_reject_report(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return withRpcDiagnostics('admin_thien_dao_reject_report',adminThienDaoRejectReport)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_thien_dao_provision(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_thien_dao_provision', adminThienDaoProvision)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_thien_dao_transition(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_thien_dao_transition', adminThienDaoTransition)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_thien_dao_set_exp_benefit(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return withRpcDiagnostics('admin_thien_dao_set_exp_benefit',adminThienDaoSetExpBenefit)(ctx,logger,nk,payload);
}

function diagnosticRpc_admin_server_create(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_create', rpcAdminServerCreate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_disable(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_disable', rpcAdminServerDisable)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_enable(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_enable', rpcAdminServerEnable)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_update(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_update', rpcAdminServerUpdate)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_expire_pending(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_expire_pending', rpcAdminServerExpirePending)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_plan(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_plan', rpcAdminServerPlan)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_execute(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_execute', rpcAdminServerExecute)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_job(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_job', rpcAdminServerJob)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_job_step(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_job_step', rpcAdminServerJobStep)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_financial_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_financial_list', rpcAdminServerFinancialList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_server_financial_retry(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('admin_server_financial_retry', rpcAdminServerFinancialRetry)(ctx, logger, nk, payload);
}

function diagnosticRpc_account_identity_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('account_identity_status', accountIdentityStatus)(ctx, logger, nk, payload);
}

function diagnosticRpc_account_identity_bridge(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics('account_identity_bridge', accountIdentityBridge)(ctx, logger, nk, payload);
}

function diagnosticRpc_operator_config_release(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("operator_config_release", operatorConfigRelease)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_leaderboard_reward_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_leaderboard_reward_list", rpcAdminLeaderboardRewardList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_leaderboard_reward_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_leaderboard_reward_get", rpcAdminLeaderboardRewardGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_leaderboard_reward_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_leaderboard_reward_save", rpcAdminLeaderboardRewardSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_leaderboard_reward_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_leaderboard_reward_delete", rpcAdminLeaderboardRewardDelete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_leaderboard_reward_clone(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_leaderboard_reward_clone", rpcAdminLeaderboardRewardClone)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_event_campaign_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_event_campaign_list", rpcAdminEventCampaignList)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_event_campaign_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_event_campaign_get", rpcAdminEventCampaignGet)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_event_campaign_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_event_campaign_save", rpcAdminEventCampaignSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_event_campaign_toggle(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_event_campaign_toggle", rpcAdminEventCampaignToggle)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_event_campaign_delete(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_event_campaign_delete", rpcAdminEventCampaignDelete)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_event_daily_ad_save(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_event_daily_ad_save", rpcAdminEventDailyAdSave)(ctx, logger, nk, payload);
}

function diagnosticRpc_weekly_leaderboard_tick(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("weekly_leaderboard_tick", linkedRpc_weekly_leaderboard_tick)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_create(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("support_create", rpc_support_create)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("support_list", rpc_support_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("support_get", rpc_support_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_read(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("support_read", rpc_support_read)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_reply(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("support_reply", rpc_support_reply)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_close(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("support_close", rpc_support_close)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_reopen(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("support_reopen", rpc_support_reopen)(ctx, logger, nk, payload);
}

function diagnosticRpc_support_rollback(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("support_rollback", c379Handler(false))(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_support_rollback(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_support_rollback", c379Handler(true))(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_support_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_support_list", rpc_admin_support_list)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_support_get(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_support_get", rpc_admin_support_get)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_support_reply(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_support_reply", rpc_admin_support_reply)(ctx, logger, nk, payload);
}

function diagnosticRpc_admin_support_update(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_support_update", rpc_admin_support_update)(ctx, logger, nk, payload);
}

function diagnosticRpc_google_play_financial_sync(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("google_play_financial_sync", googlePlayFinancialSync)(ctx, logger, nk, payload);
}

function linkedRpc_rename_player(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("rename_player", renamePlayer)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_admin_test_access(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("admin_test_access", adminTestAccess)(ctx, logger, nk, payload);
}
function linkedRpc_account_password_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("account_password_status", accountPasswordStatus)(ctx, logger, nk, payload);
}
function linkedRpc_setup_account_password(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("setup_account_password", setupAccountPassword)(ctx, logger, nk, payload);
}
function linkedRpc_google_link_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("google_link_status", googleLinkStatus)(ctx, logger, nk, payload);
}
function linkedRpc_prepare_google_link(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("prepare_google_link", prepareGoogleLink)(ctx, logger, nk, payload);
}
function linkedRpc_confirm_google_link(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("confirm_google_link", confirmGoogleLink)(ctx, logger, nk, payload);
}
function linkedRpc_seed_game_data(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("seed_game_data", seedGameData)(ctx, logger, nk, payload);
}
function linkedRpc_get_game_config(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_game_config", gatedGetGameConfig)(ctx, logger, c277WithStaticCatalog(nk, logger, false, true), payload);
}
function linkedRpc_get_config_bootstrap(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_config_bootstrap", getConfigBootstrap)(ctx, logger, nk, payload);
}
function linkedRpc_publish_config_release(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("publish_config_release", publishConfigRelease)(ctx, logger, nk, payload);
}
function linkedRpc_save_player_profile(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("save_player_profile", gatedSavePlayerProfile)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_load_player_profile(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("load_player_profile", gatedLoadPlayerProfile)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_abandon_run(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("abandon_run", gatedAbandonRun)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_set_player_avatar(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("set_player_avatar", setPlayerAvatar)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_get_player_avatars(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_player_avatars", getPlayerAvatars, c277WithStaticCatalog)(ctx, logger, nk, payload);
}
function linkedRpc_save_compliance_profile(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("save_compliance_profile", saveComplianceProfile)(ctx, logger, nk, payload);
}
function linkedRpc_get_compliance_profile(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_compliance_profile", getComplianceProfile)(ctx, logger, nk, payload);
}
function linkedRpc_update_inventory(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("update_inventory", gatedUpdateInventory)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_talisman_action(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("talisman_action", gatedTalismanAction)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_store_purchase(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("store_purchase", gatedStorePurchase)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_prepare_combat_items(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc("prepare_combat_items",prepareCombatItems)(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_settle_combat_items(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc("settle_combat_items",settleCombatItems)(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_forfeit_combat_items(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc("forfeit_combat_items",forfeitCombatItems)(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_use_consumable(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("use_consumable", gatedUseConsumable)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_synthesize_item(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("synthesize_item", gatedSynthesizeItem)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_talisman_cast(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("talisman_cast", gatedTalismanCast)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_spend_resource(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("spend_resource", gatedSpendResource)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_purchase_stamina(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("purchase_stamina", gatedPurchaseStamina)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_purchase_hero(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("purchase_hero", gatedPurchaseHero)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_daily_checkin_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("daily_checkin_status", gatedDailyCheckinStatus)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_daily_checkin_claim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("daily_checkin_claim", gatedDailyCheckinClaim)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_event_list(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("event_list", gatedEventList)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_event_claim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("event_claim", gatedEventClaim)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_start_stage(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("start_stage", gatedStartStage)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_get_stage_lowest_clears(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_stage_lowest_clears", rpcGetStageLowestClears)(ctx, logger, nk, payload);
}
function linkedRpc_resume_match_session(_ctx:nkruntime.Context,_logger:nkruntime.Logger,_nk:nkruntime.Nakama,_payload:string):string {
 return JSON.stringify({success:false,code:'MATCH_RESUME_DISABLED'});
}
function linkedRpc_save_match_checkpoint(_ctx:nkruntime.Context,_logger:nkruntime.Logger,_nk:nkruntime.Nakama,_payload:string):string {
 return JSON.stringify({success:false,code:'MATCH_RESUME_DISABLED'});
}
function linkedRpc_get_stage_plan(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_stage_plan", getStagePlan)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_get_release_match_bundle(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_release_match_bundle", rpc_get_release_match_bundle)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_admin_publish_content_release(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_publish_content_release", rpc_admin_publish_content_release)(ctx, logger, nk, payload);
}
function linkedRpc_admin_content_release_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return withRpcDiagnostics("admin_content_release_status", rpc_admin_content_release_status)(ctx, logger, nk, payload);
}
function linkedRpc_get_element_upgrade_state(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_element_upgrade_state", getElementUpgradeState)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_get_talisman_upgrade_state(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_talisman_upgrade_state", getTalismanUpgradeState)(ctx, logger, c277WithStaticCatalog(nk), payload);
}

function linkedRpc_upgrade_element(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("upgrade_element", gatedUpgradeElement)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_award_stage_progression(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    if (ctx.env?.C309_SETTLEMENT_PREFLIGHT === "true")
        return accountGuardedRpc("award_stage_progression", (c,l,n,p)=>gatedAwardStageProgression(c,l,mailCombatRuntime(n,c.userId),p), true)(ctx, logger, nk, payload);
    return accountGuardedRpc("award_stage_progression", (c,l,n,p)=>gatedAwardStageProgression(c,l,mailCombatRuntime(n,c.userId),p))(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_tribulation_action(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("tribulation_action", (c,l,n,p)=>gatedTribulationAction(c,l,mailCombatRuntime(n,c.userId),p))(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_get_than_luan_state(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('get_than_luan_state',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,getThanLuanState))(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_upgrade_than_luan(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('upgrade_than_luan',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,upgradeThanLuan))(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_get_meridian_state(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('get_meridian_state',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,rpcGetMeridianState))(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_attempt_meridian_unlock(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('attempt_meridian_unlock',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,rpcAttemptMeridianUnlock))(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_get_hero_domain_state(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('get_hero_domain_state',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,rpcGetHeroDomainState))(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_attempt_hero_domain_upgrade(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('attempt_hero_domain_upgrade',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,rpcAttemptHeroDomainUpgrade))(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_get_trial_tower_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_trial_tower_status", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,trialTowerStatus))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_get_ruins_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_ruins_status", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,ruinsStatus))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_thien_dao_status(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_status',(c,l,n,p)=>invokeWithVersionGate(c,l,n,p,thienDaoStatus))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_thien_dao_start(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_start',(c,l,n,p)=>invokeWithVersionGate(c,l,n,p,thienDaoStart))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_thien_dao_finish(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_finish',(c,l,n,p)=>invokeWithVersionGate(c,l,n,p,thienDaoFinish))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_thien_dao_talisman_cast(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_talisman_cast',(c,l,n,p)=>invokeWithVersionGate(c,l,n,p,thienDaoTalismanCast))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_thien_dao_subscribe(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_subscribe',(c,l,n,p)=>invokeWithVersionGate(c,l,n,p,thienDaoSubscribe))(ctx,logger,nk,payload);
}
function linkedRpc_thien_dao_unsubscribe(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_unsubscribe',thienDaoUnsubscribe)(ctx,logger,nk,payload);
}
function linkedRpc_thien_dao_announcement_subscribe(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_announcement_subscribe',thienDaoAnnouncementSubscribe)(ctx,logger,nk,payload);
}
function linkedRpc_thien_dao_announcement_unsubscribe(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc('thien_dao_announcement_unsubscribe',thienDaoAnnouncementUnsubscribe)(ctx,logger,nk,payload);
}
function linkedRpc_start_ruins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("start_ruins", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,startRuins))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_get_ruins_run(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_ruins_run", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,getRuinsRun))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_checkpoint_ruins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("checkpoint_ruins", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,checkpointRuins))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_pick_ruins_card(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("pick_ruins_card", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,pickRuinsCard))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_finish_ruins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("finish_ruins", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,finishRuins))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_sweep_ruins(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("sweep_ruins", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,sweepRuins))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_start_trial_tower(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('start_trial_tower',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,startTrialTower))(c,l,c277WithStaticCatalog(n),p);
}
function linkedRpc_finish_trial_tower(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('finish_trial_tower',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,finishTrialTower))(c,l,c277WithStaticCatalog(n,l),p);
}
function linkedRpc_prepare_trial_tower(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {
    return accountGuardedRpc('prepare_trial_tower',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,prepareTrialTower))(c,l,c277WithStaticCatalog(n),p);
}
function linkedRpc_get_monetization_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_monetization_status", gatedGetMonetizationStatus)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_get_daily_pack_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_daily_pack_status", gatedGetDailyPackStatus)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_claim_daily_pack(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("claim_daily_pack", gatedClaimDailyPack)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_create_purchase_order(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("create_purchase_order", gatedCreatePurchaseOrder)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function linkedRpc_sync_play_purchase(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("sync_play_purchase", gatedSyncPlayPurchase)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_iap_google_claim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("iap_google_claim", gatedIapGoogleClaim)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_prepare_rewarded_ad(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("prepare_rewarded_ad", gatedPrepareRewardedAd)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_confirm_rewarded_ad(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("confirm_rewarded_ad", gatedConfirmRewardedAd)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_consume_ad_gameplay_reward(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("consume_ad_gameplay_reward", gatedConsumeAdGameplayReward)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_admob_ssv_confirm(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("admob_ssv_confirm", admobSsvConfirm)(ctx, logger, nk, payload);
}
function linkedRpc_google_play_rtdn_confirm(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("google_play_rtdn_confirm", googlePlayRtdnConfirm)(ctx, logger, nk, payload);
}
function linkedRpc_weekly_leaderboard_tick(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return weeklyLeaderboardTickRpc(ctx,logger,nk,payload);
}
function linkedRpc_get_weekly_leaderboard_rewards(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_weekly_leaderboard_rewards", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,getWeeklyLeaderboardRewards))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_claim_weekly_leaderboard_reward(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("claim_weekly_leaderboard_reward", (c,l,n,p) => invokeWithVersionGate(c,l,n,p,(cc,ll,nn,pp)=>{
        const result=claimWeeklyLeaderboardReward(cc,ll,nn,pp);
        if(JSON.parse(result).success)mailSyncWeeklyClaim(nn,cc.userId,pp);
        return result;
    }))(ctx,logger,c277WithStaticCatalog(nk,logger),payload);
}
function linkedRpc_sync_player_leaderboards(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("sync_player_leaderboards", gatedSyncPlayerLeaderboards)(ctx, logger, c277WithStaticCatalog(nk, logger), payload);
}
function linkedRpc_get_leaderboard_records(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("get_leaderboard_records", gatedGetLeaderboardRecords, c277WithStaticCatalog)(ctx, logger, nk, payload);
}
function linkedRpc_sync_all_leaderboards(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("sync_all_leaderboards", rpcSyncAllLeaderboards)(ctx, logger, nk, payload);
}

function linkedRpc_session_status(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
    return accountGuardedRpc("session_status", sessionStatus)(ctx, logger, nk, payload);
}

function linkedRpc_list_servers(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('list_servers',listGameServers)(c,l,n,p);}
function linkedRpc_list_my_characters(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('list_my_characters',listMyCharacters)(c,l,n,p);}
function linkedRpc_enter_server(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('enter_server',enterGameServer)(c,l,n,p);}
function linkedRpc_create_character(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('create_character',createServerCharacter)(c,l,c277WithStaticCatalog(n),p);}
function linkedRpc_iap_claim(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('iap_claim',(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,iapClaim))(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_resolve_purchase_order(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('resolve_purchase_order',resolvePurchaseOrder)(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_iap_track_pending_purchase(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('iap_track_pending_purchase',iapTrackPendingPurchase)(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_get_refund_status(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('get_refund_status',rpcGetRefundStatus)(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_submit_refund_appeal(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('submit_refund_appeal',rpcSubmitRefundAppeal)(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_quote_purchase_order_terms(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc('quote_purchase_order_terms',rpcQuotePurchaseOrderTerms)(c,l,c277WithStaticCatalog(n,l),p);}

function InitModule(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    initializer: nkruntime.Initializer
): void {
    const schemaBootstrap = ctx.env?.DB_SCHEMA_BOOTSTRAP_ENABLED !== 'false';
    if (schemaBootstrap) createSupportTables(nk);
    if (schemaBootstrap) {
        try { ensureStageLowestClearTable(nk); } catch (_e) {}
    }
    initializer.registerRpc('support_create', diagnosticRpc_support_create);
    initializer.registerRpc('support_list', diagnosticRpc_support_list);
    initializer.registerRpc('support_get', diagnosticRpc_support_get);
    initializer.registerRpc('support_read', diagnosticRpc_support_read);
    initializer.registerRpc('support_reply', diagnosticRpc_support_reply);
    initializer.registerRpc('support_close', diagnosticRpc_support_close);
    initializer.registerRpc('support_reopen', diagnosticRpc_support_reopen);
    initializer.registerRpc('admin_support_rollback', diagnosticRpc_admin_support_rollback);
    initializer.registerRpc('support_rollback', diagnosticRpc_support_rollback);
    initializer.registerRpc('admin_support_list', diagnosticRpc_admin_support_list);
    initializer.registerRpc('admin_support_get', diagnosticRpc_admin_support_get);
    initializer.registerRpc('admin_support_reply', diagnosticRpc_admin_support_reply);
    initializer.registerRpc('admin_support_update', diagnosticRpc_admin_support_update);
    initializer.registerRpc('health_heartbeat', linkedRpc_health_heartbeat);
    initializer.registerRpc('admin_asset_trace',linkedRpc_admin_asset_trace);
    initializer.registerRpc('admin_player_data_export',diagnosticRpc_admin_player_data_export);
    initializer.registerRpc('compliance_access', linkedRpc_compliance_access);
    initializer.registerRpc('account_history', linkedRpc_account_history);
    initializer.registerRpc('google_play_financial_sync', diagnosticRpc_google_play_financial_sync);
    if (schemaBootstrap) nk.sqlExec(`CREATE TABLE IF NOT EXISTS compliance_playtime (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id TEXT NOT NULL, day TEXT NOT NULL,
      seconds DOUBLE PRECISION NOT NULL DEFAULT 0,last_at DOUBLE PRECISION NOT NULL, lease_until DOUBLE PRECISION NOT NULL DEFAULT 0,
      PRIMARY KEY(user_id,game_id,day))`, []);
    if (schemaBootstrap) nk.sqlExec(`CREATE OR REPLACE FUNCTION compliance_budget(uid UUID,gid TEXT,service_day TEXT,t DOUBLE PRECISION,midnight DOUBLE PRECISION,lease DOUBLE PRECISION,game_limit DOUBLE PRECISION,total_limit DOUBLE PRECISION,playing BOOLEAN)
      RETURNS TABLE(used DOUBLE PRECISION,total DOUBLE PRECISION,remaining DOUBLE PRECISION,until_at DOUBLE PRECISION) LANGUAGE plpgsql AS $budget$
      DECLARE reserved DOUBLE PRECISION;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext(uid::text));
        INSERT INTO compliance_playtime(user_id,game_id,day,seconds,last_at,lease_until)
          SELECT user_id,game_id,service_day,
                 SUM(GREATEST(0,LEAST(lease_until,t)-GREATEST(last_at,midnight))),
                 GREATEST(t,midnight),
                 MAX(CASE WHEN lease_until>t THEN lease_until ELSE 0 END)
          FROM compliance_playtime
          WHERE user_id=uid AND day<service_day AND lease_until>midnight AND t>=midnight
          GROUP BY user_id,game_id
          ON CONFLICT(user_id,game_id,day) DO UPDATE
          SET seconds=compliance_playtime.seconds+EXCLUDED.seconds,
              last_at=GREATEST(compliance_playtime.last_at,EXCLUDED.last_at),
              lease_until=GREATEST(compliance_playtime.lease_until,EXCLUDED.lease_until);
        UPDATE compliance_playtime SET seconds=seconds+GREATEST(0,LEAST(lease_until,CASE WHEN day=service_day THEN t ELSE midnight END)-last_at),last_at=GREATEST(last_at,LEAST(t,CASE WHEN day=service_day THEN t ELSE midnight END)),lease_until=CASE WHEN day=service_day THEN lease_until ELSE 0 END WHERE user_id=uid AND (day=service_day OR lease_until>0);
        INSERT INTO compliance_playtime(user_id,game_id,day,last_at) VALUES(uid,gid,service_day,t) ON CONFLICT DO NOTHING;
        SELECT seconds INTO used FROM compliance_playtime WHERE user_id=uid AND game_id=gid AND day=service_day;
        SELECT COALESCE(SUM(seconds),0),COALESCE(SUM(CASE WHEN game_id<>gid THEN GREATEST(0,lease_until-t) ELSE 0 END),0) INTO total,reserved FROM compliance_playtime WHERE user_id=uid AND day=service_day;
        remaining:=GREATEST(0,LEAST(game_limit-used,total_limit-total-reserved));
        until_at:=CASE WHEN NOT playing OR remaining<=0 THEN 0 WHEN t+remaining<midnight+86400 THEN LEAST(t+lease,t+remaining) ELSE LEAST(t+lease,midnight+86400+LEAST(game_limit,total_limit)) END;
        UPDATE compliance_playtime SET lease_until=until_at WHERE user_id=uid AND game_id=gid AND day=service_day;
        RETURN NEXT;
      END $budget$`, []);
    if (schemaBootstrap) nk.sqlExec(`CREATE TABLE IF NOT EXISTS compliance_consent_log (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge_id TEXT NOT NULL UNIQUE,
      actor_role TEXT NOT NULL,
      player_full_name TEXT NOT NULL,
      player_birth_date TEXT NOT NULL,
      guardian_name TEXT NOT NULL DEFAULT '',
      guardian_birth_date TEXT NOT NULL DEFAULT '',
      verified_phone TEXT NOT NULL,
      verification_method TEXT NOT NULL,
      verified_at TIMESTAMPTZ NOT NULL,
      verified_at_vn TEXT NOT NULL,
      client_ip TEXT NOT NULL DEFAULT '',
      device_id TEXT NOT NULL DEFAULT '',
      tos_version TEXT NOT NULL DEFAULT 'v1.0',
      policy_revision INT NOT NULL,
      privacy_notice_hash TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_compliance_consent_log_user ON compliance_consent_log(user_id, created_at DESC);
    CREATE OR REPLACE FUNCTION compliance_consent_log_immutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'compliance_consent_log is immutable';
    END $$;
    DROP TRIGGER IF EXISTS trg_compliance_consent_log_immutable ON compliance_consent_log;
    CREATE TRIGGER trg_compliance_consent_log_immutable BEFORE UPDATE OR DELETE ON compliance_consent_log
    FOR EACH ROW EXECUTE FUNCTION compliance_consent_log_immutable();`, []);
    if (schemaBootstrap) nk.sqlExec(`CREATE TABLE IF NOT EXISTS player_health_activity (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
      continuous_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
      last_at DOUBLE PRECISION NOT NULL, active BOOLEAN NOT NULL,
      milestone INTEGER NOT NULL DEFAULT 0)`, []);
    // Phase 2: Create tables on startup
    if (schemaBootstrap) createServerRegistryTables(nk);
    initializer.registerRpc('gift_code_redeem',linkedRpc_gift_code_redeem);
    initializer.registerRpc('gift_code_admin',linkedRpc_gift_code_admin);
    initializer.registerRpc('admin_gift_codes',linkedRpc_gift_code_admin);
    initializer.registerRpc('operator_gift_codes',diagnosticRpc_operator_gift_codes);
    if (schemaBootstrap) createMailboxTables(nk);
    initializer.registerRpc('mail_summary',linkedRpc_mail_summary);
    initializer.registerRpc('mail_list',linkedRpc_mail_list);
    initializer.registerRpc('mail_open',linkedRpc_mail_open);
    initializer.registerRpc('mail_claim',linkedRpc_mail_claim);
    initializer.registerRpc('mail_claim_all',linkedRpc_mail_claim_all);
    initializer.registerRpc('mail_delete',linkedRpc_mail_delete);
    initializer.registerRpc('mail_delete_read',linkedRpc_mail_delete_read);
    initializer.registerRpc('mail_admin_send',linkedRpc_mail_admin_send);
    initializer.registerRpc('mail_admin_campaign',linkedRpc_mail_admin_campaign);
    initializer.registerRpc('mail_tick',diagnosticRpc_mail_tick);
    if (schemaBootstrap) sweepCreateWorkerIndex(nk);
    initializer.registerRpc('get_sweep_options',linkedRpc_get_sweep_options);
    initializer.registerRpc('preview_sweep',linkedRpc_preview_sweep);
    initializer.registerRpc('start_sweep',linkedRpc_start_sweep);
    initializer.registerRpc('get_sweep_status',linkedRpc_get_sweep_status);
    initializer.registerRpc('cancel_sweep',linkedRpc_cancel_sweep);
    initializer.registerRpc('finish_sweep',linkedRpc_finish_sweep);
    initializer.registerRpc('sweep_tick',diagnosticRpc_sweep_tick);
    initializer.registerRpc('admin_whoami',diagnosticRpc_admin_whoami);
    initializer.registerRpc('admin_config_get', diagnosticRpc_admin_config_get);
    initializer.registerRpc('admin_config_update', diagnosticRpc_admin_config_update);
    initializer.registerRpc('admin_config_toggle', diagnosticRpc_admin_config_toggle);
    initializer.registerRpc('admin_config_validate', diagnosticRpc_admin_config_validate);
    initializer.registerRpc('admin_config_rollback', diagnosticRpc_admin_config_rollback);
    initializer.registerRpc("admin_enemy_catalog_list", diagnosticRpc_admin_enemy_catalog_list);
    initializer.registerRpc("admin_enemy_catalog_get", diagnosticRpc_admin_enemy_catalog_get);
    initializer.registerRpc("admin_enemy_catalog_save", diagnosticRpc_admin_enemy_catalog_save);
    initializer.registerRpc("admin_enemy_catalog_batch", diagnosticRpc_admin_enemy_catalog_batch);
    initializer.registerRpc("admin_enemy_catalog_delete", diagnosticRpc_admin_enemy_catalog_delete);
    initializer.registerRpc("admin_enemy_visual_set_list", diagnosticRpc_admin_enemy_visual_set_list);
    initializer.registerRpc("admin_enemy_visual_set_get", diagnosticRpc_admin_enemy_visual_set_get);
    initializer.registerRpc("admin_enemy_visual_set_save", diagnosticRpc_admin_enemy_visual_set_save);
    initializer.registerRpc("admin_enemy_visual_set_delete", diagnosticRpc_admin_enemy_visual_set_delete);
    initializer.registerRpc("admin_enemy_visual_asset_list", diagnosticRpc_admin_enemy_visual_asset_list);
    initializer.registerRpc("admin_enemy_visual_asset_get", diagnosticRpc_admin_enemy_visual_asset_get);
    initializer.registerRpc("admin_enemy_visual_asset_save", diagnosticRpc_admin_enemy_visual_asset_save);
    initializer.registerRpc("admin_enemy_visual_asset_delete", diagnosticRpc_admin_enemy_visual_asset_delete);
    initializer.registerRpc("admin_enemy_skill_list", diagnosticRpc_admin_enemy_skill_list);
    initializer.registerRpc("admin_enemy_skill_get", diagnosticRpc_admin_enemy_skill_get);
    initializer.registerRpc("admin_enemy_skill_save", diagnosticRpc_admin_enemy_skill_save);
    initializer.registerRpc("admin_enemy_skill_delete", diagnosticRpc_admin_enemy_skill_delete);
    initializer.registerRpc("admin_campaign_overview", diagnosticRpc_admin_campaign_overview);
    initializer.registerRpc("admin_campaign_stage_get", diagnosticRpc_admin_campaign_stage_get);
    initializer.registerRpc("admin_campaign_stage_save", diagnosticRpc_admin_campaign_stage_save);
    initializer.registerRpc("admin_campaign_stage_resolve", diagnosticRpc_admin_campaign_stage_resolve);
    initializer.registerRpc("get_stage_plan", linkedRpc_get_stage_plan);
    initializer.registerRpc("admin_enemy_stage_entry_list", diagnosticRpc_admin_enemy_stage_entry_list);
    initializer.registerRpc("admin_enemy_stage_entry_get", diagnosticRpc_admin_enemy_stage_entry_get);
    initializer.registerRpc("admin_enemy_stage_entry_save", diagnosticRpc_admin_enemy_stage_entry_save);
    initializer.registerRpc("admin_enemy_stage_entry_delete", diagnosticRpc_admin_enemy_stage_entry_delete);
    initializer.registerRpc("admin_enemy_catalog_status", diagnosticRpc_admin_enemy_catalog_status);
    initializer.registerRpc("admin_enemy_catalog_normalize", diagnosticRpc_admin_enemy_catalog_normalize);
    initializer.registerRpc("admin_enemy_catalog_preview", diagnosticRpc_admin_enemy_catalog_preview);
    initializer.registerRpc("admin_enemy_catalog_validate", diagnosticRpc_admin_enemy_catalog_validate);
    initializer.registerRpc("admin_enemy_catalog_migrate", diagnosticRpc_admin_enemy_catalog_migrate);
    initializer.registerRpc("admin_enemy_catalog_publish", diagnosticRpc_admin_enemy_catalog_publish);
    initializer.registerRpc("admin_enemy_catalog_rollback", diagnosticRpc_admin_enemy_catalog_rollback);
    initializer.registerRpc("admin_enemy_release_list", diagnosticRpc_admin_enemy_release_list);
    initializer.registerRpc("admin_enemy_release_get", diagnosticRpc_admin_enemy_release_get);
    initializer.registerRpc("admin_enemy_audit_list", diagnosticRpc_admin_enemy_audit_list);
    initializer.registerRpc("admin_enemy_audit_get", diagnosticRpc_admin_enemy_audit_get);
    initializer.registerRpc("admin_portal_user_get", diagnosticRpc_admin_portal_user_get);
    initializer.registerRpc("admin_portal_presence", diagnosticRpc_admin_portal_presence);
    initializer.registerRpc("admin_portal_users_list", diagnosticRpc_admin_portal_users_list);
    initializer.registerRpc("admin_portal_character_get", diagnosticRpc_admin_portal_character_get);
    initializer.registerRpc("admin_portal_character_update", diagnosticRpc_admin_portal_character_update);
    initializer.registerRpc("admin_inventory_get", diagnosticRpc_admin_inventory_get);
    initializer.registerRpc("admin_character_logs_list", diagnosticRpc_admin_character_logs_list);
    initializer.registerRpc("admin_user_logs_query", diagnosticRpc_admin_user_logs_query);
    initializer.registerRpc("admin_regulatory_export_create", diagnosticRpc_admin_regulatory_export_create);
    initializer.registerRpc("admin_regulatory_export_list", diagnosticRpc_admin_regulatory_export_list);
    initializer.registerRpc("admin_regulatory_export_download", diagnosticRpc_admin_regulatory_export_download);
    initializer.registerRpc("admin_log_health_summary", diagnosticRpc_admin_log_health_summary);
    initializer.registerRpc("admin_portal_catalog_get", diagnosticRpc_admin_portal_catalog_get);
    initializer.registerRpc("admin_hero_balance_x_save", diagnosticRpc_admin_hero_balance_x_save);
    initializer.registerRpc("admin_skill_policy_save", diagnosticRpc_admin_skill_policy_save);
    initializer.registerRpc("admin_hero_update", diagnosticRpc_admin_hero_update);
    initializer.registerRpc("admin_order_list", diagnosticRpc_admin_order_list);
    initializer.registerRpc("admin_order_get", diagnosticRpc_admin_order_get);
    initializer.registerRpc("admin_order_recovery_get", diagnosticRpc_admin_order_recovery_get);
    initializer.registerRpc("admin_order_fulfill", diagnosticRpc_admin_order_fulfill);
    initializer.registerRpc("admin_recovery_jobs_list", diagnosticRpc_admin_recovery_jobs_list);
    initializer.registerRpc("admin_recovery_job_reverify", diagnosticRpc_admin_recovery_job_reverify);
    initializer.registerRpc("google_play_delivery", diagnosticRpc_google_play_delivery);
    initializer.registerRpc("admin_ad_reward_list", diagnosticRpc_admin_ad_reward_list);
    initializer.registerRpc("admin_reconciliation_report", diagnosticRpc_admin_reconciliation_report);
    initializer.registerRpc("admin_accounting_settlement", diagnosticRpc_admin_accounting_settlement);
    initializer.registerRpc('admin_spirit_root_list', diagnosticRpc_admin_spirit_root_list);
    initializer.registerRpc('admin_spirit_root_get', diagnosticRpc_admin_spirit_root_get);
    initializer.registerRpc('admin_spirit_root_save', diagnosticRpc_admin_spirit_root_save);
    initializer.registerRpc('admin_spirit_root_delete', diagnosticRpc_admin_spirit_root_delete);
    initializer.registerRpc('admin_spirit_root_material_list', diagnosticRpc_admin_spirit_root_material_list);
    initializer.registerRpc('admin_spirit_root_level_template_list', diagnosticRpc_admin_spirit_root_level_template_list);
    initializer.registerRpc('admin_spirit_root_level_template_save', diagnosticRpc_admin_spirit_root_level_template_save);
    initializer.registerRpc('get_element_upgrade_state', linkedRpc_get_element_upgrade_state);
    initializer.registerRpc('admin_talisman_list', diagnosticRpc_admin_talisman_list);
    initializer.registerRpc('admin_talisman_get', diagnosticRpc_admin_talisman_get);
    initializer.registerRpc('admin_talisman_save', diagnosticRpc_admin_talisman_save);
    initializer.registerRpc('admin_talisman_delete', diagnosticRpc_admin_talisman_delete);
    initializer.registerRpc('admin_talisman_material_list', diagnosticRpc_admin_talisman_material_list);
    initializer.registerRpc('admin_talisman_level_template_list', diagnosticRpc_admin_talisman_level_template_list);
    initializer.registerRpc('admin_talisman_level_template_save', diagnosticRpc_admin_talisman_level_template_save);
    initializer.registerRpc('get_talisman_upgrade_state', linkedRpc_get_talisman_upgrade_state);
    initializer.registerRpc('admin_than_luan_get', diagnosticRpc_admin_than_luan_get);
    initializer.registerRpc('admin_than_luan_save', diagnosticRpc_admin_than_luan_save);
    initializer.registerRpc('admin_than_luan_material_list', diagnosticRpc_admin_than_luan_material_list);
    initializer.registerRpc('admin_meridian_get', diagnosticRpc_admin_meridian_get);
    initializer.registerRpc('admin_meridian_save', diagnosticRpc_admin_meridian_save);
    initializer.registerRpc('admin_meridian_audit_list', diagnosticRpc_admin_meridian_audit_list);
    initializer.registerRpc('admin_hero_domain_get', diagnosticRpc_admin_hero_domain_get);
    initializer.registerRpc('admin_hero_domain_save', diagnosticRpc_admin_hero_domain_save);
    initializer.registerRpc('admin_hero_domain_audit_list', diagnosticRpc_admin_hero_domain_audit_list);
    initializer.registerRpc('admin_item_list', diagnosticRpc_admin_item_list);
    initializer.registerRpc('admin_item_get', diagnosticRpc_admin_item_get);
    initializer.registerRpc('admin_item_update', diagnosticRpc_admin_item_update);
    initializer.registerRpc('admin_item_toggle', diagnosticRpc_admin_item_toggle);
    initializer.registerRpc('admin_item_group_update', diagnosticRpc_admin_item_group_update);
    initializer.registerRpc('item_batch_get', diagnosticRpc_item_batch_get);
    initializer.registerRpc('admin_pack_list', diagnosticRpc_admin_pack_list);
    initializer.registerRpc('admin_pack_get', diagnosticRpc_admin_pack_get);
    initializer.registerRpc('admin_pack_save', diagnosticRpc_admin_pack_save);
    initializer.registerRpc('admin_pack_toggle', diagnosticRpc_admin_pack_toggle);
    initializer.registerRpc('admin_pack_delete', diagnosticRpc_admin_pack_delete);
    initializer.registerRpc('admin_server_list',diagnosticRpc_admin_server_list);
    initializer.registerRpc('admin_server_inspect',diagnosticRpc_admin_server_inspect);
    initializer.registerRpc('admin_thien_dao_inspect',diagnosticRpc_admin_thien_dao_inspect);
    initializer.registerRpc('admin_thien_dao_character_get',diagnosticRpc_admin_thien_dao_character_get);
    initializer.registerRpc('admin_thien_dao_character_save',diagnosticRpc_admin_thien_dao_character_save);
    initializer.registerRpc('admin_thien_dao_reports',diagnosticRpc_admin_thien_dao_reports);
    initializer.registerRpc('admin_thien_dao_reject_report',diagnosticRpc_admin_thien_dao_reject_report);
    initializer.registerRpc('admin_thien_dao_provision',diagnosticRpc_admin_thien_dao_provision);
    initializer.registerRpc('admin_thien_dao_transition',diagnosticRpc_admin_thien_dao_transition);
    initializer.registerRpc('admin_thien_dao_set_exp_benefit',diagnosticRpc_admin_thien_dao_set_exp_benefit);
    initializer.registerRpc('admin_server_create',diagnosticRpc_admin_server_create);
    initializer.registerRpc('admin_server_disable',diagnosticRpc_admin_server_disable);
    initializer.registerRpc('admin_server_enable',diagnosticRpc_admin_server_enable);
    initializer.registerRpc('admin_server_update',diagnosticRpc_admin_server_update);
    initializer.registerRpc('admin_server_expire_pending',diagnosticRpc_admin_server_expire_pending);
    initializer.registerRpc('admin_server_plan',diagnosticRpc_admin_server_plan);
    initializer.registerRpc('admin_server_execute',diagnosticRpc_admin_server_execute);
    initializer.registerRpc('admin_server_job',diagnosticRpc_admin_server_job);
    initializer.registerRpc('admin_server_job_step',diagnosticRpc_admin_server_job_step);
    initializer.registerRpc('admin_server_financial_list',diagnosticRpc_admin_server_financial_list);
    initializer.registerRpc('admin_server_financial_retry',diagnosticRpc_admin_server_financial_retry);
    initializer.registerRpc("list_servers", linkedRpc_list_servers);
    initializer.registerRpc("list_my_characters", linkedRpc_list_my_characters);
    initializer.registerRpc("enter_server", linkedRpc_enter_server);
    initializer.registerRpc("create_character", linkedRpc_create_character);
    if (schemaBootstrap) createGameConfigTables(nk, logger);
    if (schemaBootstrap) createPortalAdminTables(nk);
    if (schemaBootstrap) createSpiritRootTables(nk);
    if (schemaBootstrap) createThanLuanTables(nk);
    if (schemaBootstrap) createMeridianTables(nk);
    if (schemaBootstrap) createHeroDomainTables(nk);
    if (schemaBootstrap) createEnemyCatalogTables(nk);
    // C119: content migrations are explicit operator actions, never startup repair.
    if (schemaBootstrap) createMonetizationTables(nk, logger);
    if (schemaBootstrap) createSeedInitializationTables(nk);
    initializer.registerRpc("iap_claim", linkedRpc_iap_claim);
    initializer.registerRpc("resolve_purchase_order", linkedRpc_resolve_purchase_order);
    initializer.registerRpc("iap_track_pending_purchase", linkedRpc_iap_track_pending_purchase);
    if (schemaBootstrap) createAccountLinkTables(nk);
    if (schemaBootstrap) createSingleLoginTable(nk);
    if (schemaBootstrap) createAccountIdentityTables(nk);
    initializer.registerRpc('account_identity_status',diagnosticRpc_account_identity_status);
    initializer.registerRpc('account_identity_bridge',diagnosticRpc_account_identity_bridge);
    (initializer as any).registerBeforeLinkEmail(identityBlockMutation);
    (initializer as any).registerBeforeUnlinkEmail(identityBlockMutation);
    (initializer as any).registerBeforeLinkGoogle(identityBlockMutation);
    (initializer as any).registerBeforeUnlinkGoogle(identityBlockMutation);
    (initializer as any).registerBeforeDeleteAccount(identityBlockMutation);
    (initializer as any).registerBeforeUpdateAccount(identityBeforeUpdate);
    // Native API access must not bypass game RPC gates with an old signed session.
    (initializer as any).registerBeforeReadStorageObjects(identityGuardNative);
    (initializer as any).registerBeforeListStorageObjects(identityGuardNative);
    (initializer as any).registerBeforeWriteStorageObjects(guardNativeStorageMutation);
    (initializer as any).registerBeforeDeleteStorageObjects(guardNativeStorageMutation);
    (initializer as any).registerBeforeGetAccount(identityGuardNative);
    (initializer as any).registerBeforeLinkCustom(identityGuardNative);
    (initializer as any).registerBeforeUnlinkCustom(identityGuardNative);
    (initializer as any).registerBeforeLinkDevice(identityGuardNative);
    (initializer as any).registerBeforeUnlinkDevice(identityGuardNative);
    (initializer as any).registerBeforeLinkApple(identityGuardNative);
    (initializer as any).registerBeforeUnlinkApple(identityGuardNative);
    (initializer as any).registerBeforeLinkFacebook(identityGuardNative);
    (initializer as any).registerBeforeUnlinkFacebook(identityGuardNative);
    (initializer as any).registerBeforeLinkFacebookInstantGame(identityGuardNative);
    (initializer as any).registerBeforeUnlinkFacebookInstantGame(identityGuardNative);
    (initializer as any).registerBeforeLinkGameCenter(identityGuardNative);
    (initializer as any).registerBeforeUnlinkGameCenter(identityGuardNative);
    (initializer as any).registerBeforeLinkSteam(identityGuardNative);
    (initializer as any).registerBeforeUnlinkSteam(identityGuardNative);
    initializer.registerBeforeAuthenticateEmail(beforeSingleLoginEmail);
    initializer.registerAfterAuthenticateEmail(afterSingleLogin);
    initializer.registerBeforeAuthenticateGoogle(identityBeforeGoogle);
    initializer.registerAfterAuthenticateGoogle(identityAfterGoogle);
    if (identityEnabled(ctx)) {
        nk.sqlQuery('SELECT email FROM account_identity_signup_reservations LIMIT 0', []);
        logger.info('C232_GOOGLE_SIGNUP_GUARD_ACTIVE');
    }
    initializer.registerBeforeAuthenticateDevice(beforeDeviceRate);
    initializer.registerAfterAuthenticateDevice(afterSingleLogin);
    initializer.registerBeforeAuthenticateCustom(identityBeforeCustom);
    initializer.registerAfterAuthenticateCustom(afterSingleLogin);
    initializer.registerRpc("session_status", linkedRpc_session_status);
    initializer.registerRpc("admin_test_access", linkedRpc_admin_test_access);
    initializer.registerRpc("admin_exp_test_access", linkedRpc_admin_exp_test_access);
    initializer.registerRpc("admin_exp_test", linkedRpc_admin_exp_test);
    initializer.registerRpc("rename_player", linkedRpc_rename_player);
    initializer.registerRpc("account_password_status", linkedRpc_account_password_status);
    initializer.registerRpc("setup_account_password", linkedRpc_setup_account_password);
    initializer.registerRpc("google_link_status", linkedRpc_google_link_status);
    initializer.registerRpc("prepare_google_link", linkedRpc_prepare_google_link);
    initializer.registerRpc("confirm_google_link", linkedRpc_confirm_google_link);
    vipRuntimeMode = monetizationMode(ctx);

    // Phase 2: Seed RPC (call once from console/curl)
    initializer.registerRpc("seed_game_data", linkedRpc_seed_game_data);

    // Phase 2: Config query RPC
    initializer.registerRpc("get_game_config", linkedRpc_get_game_config);
    initializer.registerRpc("get_config_bootstrap", linkedRpc_get_config_bootstrap);
    initializer.registerRpc("publish_config_release", linkedRpc_publish_config_release);
    initializer.registerRpc("operator_config_release", diagnosticRpc_operator_config_release);

    // Phase 4: Player RPCs
    initializer.registerRpc("save_player_profile", linkedRpc_save_player_profile);
    initializer.registerRpc("load_player_profile", linkedRpc_load_player_profile);
    initializer.registerRpc("abandon_run", linkedRpc_abandon_run);
    initializer.registerRpc("set_player_avatar", linkedRpc_set_player_avatar);
    initializer.registerRpc("get_player_avatars", linkedRpc_get_player_avatars);
    initializer.registerRpc("save_compliance_profile", linkedRpc_save_compliance_profile);
    initializer.registerRpc("get_compliance_profile", linkedRpc_get_compliance_profile);
    initializer.registerRpc("update_inventory", linkedRpc_update_inventory);
    initializer.registerRpc("talisman_action", linkedRpc_talisman_action);
    initializer.registerRpc("store_purchase", linkedRpc_store_purchase);
    logger.info("Store purchase protocol v2 loaded: store_purchase requires explicit gold/gems");
    initializer.registerRpc("use_consumable", linkedRpc_use_consumable);
    initializer.registerRpc("synthesize_item", linkedRpc_synthesize_item);
    initializer.registerRpc("prepare_combat_items", linkedRpc_prepare_combat_items);
    initializer.registerRpc("settle_combat_items", linkedRpc_settle_combat_items);
    initializer.registerRpc("forfeit_combat_items", linkedRpc_forfeit_combat_items);
    initializer.registerRpc("talisman_cast", linkedRpc_talisman_cast);
    initializer.registerRpc("spend_resource", linkedRpc_spend_resource);
    initializer.registerRpc("purchase_stamina", linkedRpc_purchase_stamina);
    initializer.registerRpc("purchase_hero", linkedRpc_purchase_hero);
    initializer.registerRpc("daily_checkin_status", linkedRpc_daily_checkin_status);
    initializer.registerRpc("daily_checkin_claim", linkedRpc_daily_checkin_claim);
    initializer.registerRpc("event_list", linkedRpc_event_list);
    initializer.registerRpc("event_claim", linkedRpc_event_claim);
    initializer.registerRpc("start_stage", linkedRpc_start_stage);
    initializer.registerRpc("get_stage_lowest_clears", linkedRpc_get_stage_lowest_clears);
    initializer.registerRpc("resume_match_session", linkedRpc_resume_match_session);
    initializer.registerRpc("save_match_checkpoint", linkedRpc_save_match_checkpoint);
    initializer.registerRpc("get_release_match_bundle", linkedRpc_get_release_match_bundle);
    initializer.registerRpc("admin_publish_content_release", linkedRpc_admin_publish_content_release);
    initializer.registerRpc("admin_content_release_status", linkedRpc_admin_content_release_status);
    initializer.registerRpc("upgrade_element", linkedRpc_upgrade_element);
    initializer.registerRpc("complete_feature_tour", linkedRpc_complete_feature_tour);
    initializer.registerRpc("award_stage_progression", linkedRpc_award_stage_progression);
    initializer.registerRpc("tribulation_action", linkedRpc_tribulation_action);
    initializer.registerRpc("get_than_luan_state", linkedRpc_get_than_luan_state);
    initializer.registerRpc("upgrade_than_luan", linkedRpc_upgrade_than_luan);
    initializer.registerRpc("get_meridian_state", linkedRpc_get_meridian_state);
    initializer.registerRpc("attempt_meridian_unlock", linkedRpc_attempt_meridian_unlock);
    initializer.registerRpc("get_hero_domain_state", linkedRpc_get_hero_domain_state);
    initializer.registerRpc("attempt_hero_domain_upgrade", linkedRpc_attempt_hero_domain_upgrade);
    initializer.registerRpc("get_trial_tower_status", linkedRpc_get_trial_tower_status);
    initializer.registerRpc("get_ruins_status", linkedRpc_get_ruins_status);
    initializer.registerRpc("thien_dao_status", linkedRpc_thien_dao_status);
    initializer.registerRpc("thien_dao_start", linkedRpc_thien_dao_start);
    initializer.registerRpc("thien_dao_finish", linkedRpc_thien_dao_finish);
    initializer.registerRpc("thien_dao_talisman_cast", linkedRpc_thien_dao_talisman_cast);
    initializer.registerRpc("thien_dao_subscribe", linkedRpc_thien_dao_subscribe);
    initializer.registerRpc("thien_dao_unsubscribe", linkedRpc_thien_dao_unsubscribe);
    initializer.registerRpc("thien_dao_announcement_subscribe", linkedRpc_thien_dao_announcement_subscribe);
    initializer.registerRpc("thien_dao_announcement_unsubscribe", linkedRpc_thien_dao_announcement_unsubscribe);
    // C310 Stat Engine V2 P7 Gameplay RPCs
    initializer.registerRpc("v2_capture_boss", linkedRpc_v2_capture_boss);
    initializer.registerRpc("v2_change_profession", linkedRpc_v2_change_profession);
    initializer.registerRpc("v2_set_aptitude", linkedRpc_v2_set_aptitude);
    initializer.registerRpc("v2_season_boss_status", linkedRpc_v2_season_boss_status);
    initializer.registerRpc("v2_season_boss_contribute", linkedRpc_v2_season_boss_contribute);
    initializer.registerRpc("admin_stat_engine_v2_get", diagnosticRpc_admin_stat_engine_v2_get);
    initializer.registerRpc("admin_stat_engine_v2_save", diagnosticRpc_admin_stat_engine_v2_save);
    initializer.registerRpc("admin_season_boss_list", diagnosticRpc_admin_season_boss_list);
    initializer.registerRpc("admin_season_boss_init", diagnosticRpc_admin_season_boss_init);
    initializer.registerRpc("admin_history_audit_list", diagnosticRpc_admin_history_audit_list);
    initializer.registerMatch('thien_dao_stream_worker',{
        matchInit:thienDaoWorkerInit,matchJoinAttempt:thienDaoWorkerJoinAttempt,
        matchJoin:thienDaoWorkerJoin,matchLeave:thienDaoWorkerLeave,matchLoop:thienDaoWorkerLoop,
        matchTerminate:thienDaoWorkerTerminate,matchSignal:thienDaoWorkerSignal
    });
    if(ctx.env?.THIEN_DAO_REALTIME_ENABLED==='true'){
        try{nk.matchCreate('thien_dao_stream_worker',{});}
        catch(e){logger.warn('C308 boss stream worker startup failed: %s',String(e));}
    }
    initializer.registerRpc("admin_ruins_get", diagnosticRpc_admin_ruins_get);
    initializer.registerRpc("admin_tribulation_get", diagnosticRpc_admin_tribulation_get);
    initializer.registerRpc("admin_tribulation_publish", diagnosticRpc_admin_tribulation_publish);
    initializer.registerRpc("admin_ruins_publish", diagnosticRpc_admin_ruins_publish);
    initializer.registerRpc("start_ruins", linkedRpc_start_ruins);
    initializer.registerRpc("get_ruins_run", linkedRpc_get_ruins_run);
    initializer.registerRpc("checkpoint_ruins", linkedRpc_checkpoint_ruins);
    initializer.registerRpc("pick_ruins_card", linkedRpc_pick_ruins_card);
    initializer.registerRpc("finish_ruins", linkedRpc_finish_ruins);
    initializer.registerRpc("sweep_ruins", linkedRpc_sweep_ruins);
    initializer.registerRpc("start_trial_tower", linkedRpc_start_trial_tower);
    initializer.registerRpc("prepare_trial_tower", linkedRpc_prepare_trial_tower);
    initializer.registerRpc("finish_trial_tower", linkedRpc_finish_trial_tower);
    initializer.registerRpc("admin_get_trial_tower", diagnosticRpc_admin_get_trial_tower);
    initializer.registerRpc("admin_save_trial_tower", diagnosticRpc_admin_save_trial_tower);
    initializer.registerRpc("admin_validate_trial_tower", diagnosticRpc_admin_validate_trial_tower);
    initializer.registerRpc("admin_preview_trial_tower", diagnosticRpc_admin_preview_trial_tower);
    initializer.registerRpc("admin_publish_trial_tower", diagnosticRpc_admin_publish_trial_tower);
    initializer.registerRpc("admin_trial_tower_history", diagnosticRpc_admin_trial_tower_history);
    initializer.registerRpc("admin_rollback_trial_tower", diagnosticRpc_admin_rollback_trial_tower);
    initializer.registerRpc("get_monetization_status", linkedRpc_get_monetization_status);
    initializer.registerRpc("get_daily_pack_status", linkedRpc_get_daily_pack_status);
    initializer.registerRpc("claim_daily_pack", linkedRpc_claim_daily_pack);
    initializer.registerRpc("create_purchase_order", linkedRpc_create_purchase_order);
    initializer.registerRpc("sync_play_purchase", linkedRpc_sync_play_purchase);
    initializer.registerRpc("iap_google_claim", linkedRpc_iap_google_claim);
    initializer.registerRpc("prepare_rewarded_ad", linkedRpc_prepare_rewarded_ad);
    initializer.registerRpc("confirm_rewarded_ad", linkedRpc_confirm_rewarded_ad);
    initializer.registerRpc("consume_ad_gameplay_reward", linkedRpc_consume_ad_gameplay_reward);
    // These two callbacks are called by the verifier service, not game clients.
    initializer.registerRpc("admob_ssv_confirm", linkedRpc_admob_ssv_confirm);
    initializer.registerRpc("google_play_rtdn_confirm", linkedRpc_google_play_rtdn_confirm);
    initializer.registerRpc("google_play_refund_sync", diagnosticRpc_google_play_refund_sync);
    initializer.registerRpc("admin_refund_list", diagnosticRpc_admin_refund_list);
    initializer.registerRpc("admin_refund_detail", diagnosticRpc_admin_refund_detail);
    initializer.registerRpc("admin_refund_decide", diagnosticRpc_admin_refund_decide);
    initializer.registerRpc("admin_refund_policy", diagnosticRpc_admin_refund_policy);
    initializer.registerRpc("get_refund_status", linkedRpc_get_refund_status);
    initializer.registerRpc("submit_refund_appeal", linkedRpc_submit_refund_appeal);
    initializer.registerRpc("quote_purchase_order_terms", linkedRpc_quote_purchase_order_terms);

    // Phase 5: Leaderboards
    if (schemaBootstrap) createLeaderboardRewardTables(nk, logger);
    if (schemaBootstrap) createWeeklyLeaderboardTables(nk);
    if (schemaBootstrap) createServerWeeklyTables(nk);
    if (schemaBootstrap) createMultiAccountLinkFunctions(nk);
    if(!ctx.env || ctx.env.MULTI_SERVER_ENABLED!=='true') {
        tickWeeklyLeaderboards(nk);
        createLeaderboards(nk, logger);
    }
    initializer.registerRpc("admin_leaderboard_reward_list", diagnosticRpc_admin_leaderboard_reward_list);
    initializer.registerRpc("admin_leaderboard_reward_get", diagnosticRpc_admin_leaderboard_reward_get);
    initializer.registerRpc("admin_leaderboard_reward_save", diagnosticRpc_admin_leaderboard_reward_save);
    initializer.registerRpc("admin_leaderboard_reward_delete", diagnosticRpc_admin_leaderboard_reward_delete);
    initializer.registerRpc("admin_leaderboard_reward_clone", diagnosticRpc_admin_leaderboard_reward_clone);
    initializer.registerRpc("admin_event_campaign_list", diagnosticRpc_admin_event_campaign_list);
    initializer.registerRpc("admin_event_campaign_get", diagnosticRpc_admin_event_campaign_get);
    initializer.registerRpc("admin_event_campaign_save", diagnosticRpc_admin_event_campaign_save);
    initializer.registerRpc("admin_event_campaign_toggle", diagnosticRpc_admin_event_campaign_toggle);
    initializer.registerRpc("admin_event_campaign_delete", diagnosticRpc_admin_event_campaign_delete);
    initializer.registerRpc("admin_event_daily_ad_save", diagnosticRpc_admin_event_daily_ad_save);
    initializer.registerRpc("get_weekly_leaderboard_rewards", linkedRpc_get_weekly_leaderboard_rewards);
    initializer.registerRpc("claim_weekly_leaderboard_reward", linkedRpc_claim_weekly_leaderboard_reward);
    initializer.registerRpc("weekly_leaderboard_tick", diagnosticRpc_weekly_leaderboard_tick);
    initializer.registerRpc("sync_player_leaderboards", linkedRpc_sync_player_leaderboards);
    initializer.registerRpc("get_leaderboard_records", linkedRpc_get_leaderboard_records);
    // C367: Multi-Language Localization RPCs (public HTTP reads + admin management)
    initializer.registerRpc("get_lang_manifest", publicRpc_get_lang_manifest);
    initializer.registerRpc("get_lang_bundle", publicRpc_get_lang_bundle);
    initializer.registerRpc("admin_lang_list", diagnosticRpc_admin_lang_list);
    initializer.registerRpc("admin_lang_upsert", diagnosticRpc_admin_lang_upsert);
    initializer.registerRpc("admin_lang_bulk_upsert", diagnosticRpc_admin_lang_bulk_upsert);
    initializer.registerRpc("admin_lang_delete", diagnosticRpc_admin_lang_delete);
    initializer.registerRpc("admin_lang_manifest", diagnosticRpc_admin_lang_manifest);
    initializer.registerRpc("admin_lang_publish", diagnosticRpc_admin_lang_publish);
    initializer.registerRpc("admin_lang_export_seed", diagnosticRpc_admin_lang_export_seed);
    // Lore System RPCs (public HTTP catalog + admin management)
    initializer.registerRpc("get_lore_catalog", publicRpc_get_lore_catalog);
    initializer.registerRpc("admin_lore_list", diagnosticRpc_admin_lore_list);
    initializer.registerRpc("admin_lore_upsert", diagnosticRpc_admin_lore_upsert);
    initializer.registerRpc("admin_lore_delete", diagnosticRpc_admin_lore_delete);

    initializer.registerRpc("sync_all_leaderboards", linkedRpc_sync_all_leaderboards);

    const warmStarted = Date.now();
    try {
        const catalog = typeof c277EnsureCatalog === 'function' ? c277EnsureCatalog(nk, true, 2000, true) : null;
        if (catalog) {
            const stage = ctx.env?.C277_PREWARM_STAGE_ID;
            if (stage) {
                if (!Object.prototype.hasOwnProperty.call(catalog.stagesById, stage)) throw Error('UNKNOWN_PREWARM_STAGE');
                if (!c277StageWaves(catalog, nk, stage).length) throw Error('EMPTY_PREWARM_STAGE');
                const waves = catalog.stageWavesByStageId[stage];
                nk.localcachePut?.(C277_BOOT_KEY + catalog.stamp + ':waves:' + stage, JSON.stringify(waves), 180);
            }
            logger.info('C277_INIT_CATALOG_READY ms=' + (Date.now()-warmStarted) + ' stage=' + Boolean(stage));
        } else logger.warn('C277_INIT_CATALOG_UNAVAILABLE');
    } catch (_warmErr) { logger.warn('C277_INIT_CATALOG_FAILED ms=' + (Date.now()-warmStarted)); }

    logger.info("Survival TD — Server modules initialized.");
}

function linkedRpc_get_sweep_options(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("get_sweep_options",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,getSweepOptions))(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_v2_capture_boss(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("v2_capture_boss",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,v2CaptureBoss))(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_v2_change_profession(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("v2_change_profession",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,v2ChangeProfession))(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_v2_set_aptitude(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("v2_set_aptitude",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,v2SetAptitude))(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_v2_season_boss_status(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("v2_season_boss_status",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,v2SeasonBossStatus))(c,l,c277WithStaticCatalog(n,l),p);}
function linkedRpc_v2_season_boss_contribute(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("v2_season_boss_contribute",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,v2SeasonBossContribute))(c,l,c277WithStaticCatalog(n,l),p);}
function diagnosticRpc_admin_stat_engine_v2_get(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return withRpcDiagnostics("admin_stat_engine_v2_get",rpcAdminStatEngineV2Get)(c,l,n,p);}
function diagnosticRpc_admin_stat_engine_v2_save(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return withRpcDiagnostics("admin_stat_engine_v2_save",rpcAdminStatEngineV2Save)(c,l,n,p);}
function diagnosticRpc_admin_season_boss_list(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return withRpcDiagnostics("admin_season_boss_list",rpcAdminSeasonBossList)(c,l,n,p);}
function diagnosticRpc_admin_season_boss_init(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return withRpcDiagnostics("admin_season_boss_init",rpcAdminSeasonBossInit)(c,l,n,p);}
function diagnosticRpc_admin_history_audit_list(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return withRpcDiagnostics("admin_history_audit_list",rpcAdminHistoryAuditList)(c,l,n,p);}

function linkedRpc_preview_sweep(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("preview_sweep",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,previewSweep))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_start_sweep(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("start_sweep",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,startSweep))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_get_sweep_status(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("get_sweep_status",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,getSweepStatus))(c,l,c277WithStaticCatalog(n),p);}

function linkedRpc_cancel_sweep(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("cancel_sweep",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,cancelSweep))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_summary(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("mail_summary",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,mailPlayerHandler("summary")))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_list(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("mail_list",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,mailPlayerHandler("list")))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_open(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("mail_open",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,mailPlayerHandler("open")))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_claim(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("mail_claim",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,mailPlayerHandler("claim")))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_claim_all(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("mail_claim_all",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,mailPlayerHandler("claim_all")))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_delete(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("mail_delete",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,mailPlayerHandler("delete")))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_delete_read(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("mail_delete_read",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,mailPlayerHandler("delete_read")))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_mail_admin_send(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("mail_admin_send",rpcMailAdminSend)(c,l,n,p);}

function linkedRpc_mail_admin_campaign(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("mail_admin_campaign",rpcMailAdminCampaign)(c,l,n,p);}

function linkedRpc_finish_sweep(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return accountGuardedRpc("finish_sweep",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,mailCombatRuntime(nn,cc.userId),pp,finishSweep))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_complete_feature_tour(c:nkruntime.Context,l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string {return accountGuardedRpc("complete_feature_tour",(cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,nn,pp,completeFeatureTour))(c,l,c277WithStaticCatalog(n,l),p);}

function linkedRpc_admin_exp_test_access(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc("admin_exp_test_access",adminExpTestAccess)(ctx,logger,nk,payload);
}
function linkedRpc_admin_exp_test(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,payload:string):string {
    return accountGuardedRpc("admin_exp_test",(c,l,n,p)=>invokeWithVersionGate(c,l,n,p,adminExpTest))(ctx,logger,nk,payload);
}

function diagnosticRpc_admin_ruins_get(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_ruins_get", rpcAdminRuinsGet)(ctx,logger,nk,payload);
}

function diagnosticRpc_admin_ruins_publish(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_ruins_publish", rpcAdminRuinsPublish)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_get_trial_tower(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_get_trial_tower", rpcAdminGetTrialTower)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_save_trial_tower(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_save_trial_tower", rpcAdminSaveTrialTower)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_validate_trial_tower(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_validate_trial_tower", rpcAdminValidateTrialTower)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_preview_trial_tower(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_preview_trial_tower", rpcAdminPreviewTrialTower)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_publish_trial_tower(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_publish_trial_tower", rpcAdminPublishTrialTower)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_trial_tower_history(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_trial_tower_history", rpcAdminTrialTowerHistory)(ctx,logger,nk,payload);
}
function diagnosticRpc_admin_rollback_trial_tower(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_rollback_trial_tower", rpcAdminRollbackTrialTower)(ctx,logger,nk,payload);
}

// C367: Named wrappers for Localization RPCs (required by verify_runtime.cjs).
function publicRpc_get_lang_manifest(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("get_lang_manifest", rpcGetLangManifest)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function publicRpc_get_lang_bundle(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("get_lang_bundle", rpcGetLangBundle)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function diagnosticRpc_admin_lang_list(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lang_list", rpcAdminLangList)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lang_upsert(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lang_upsert", rpcAdminLangUpsert)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lang_bulk_upsert(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lang_bulk_upsert", rpcAdminLangBulkUpsert)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lang_delete(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lang_delete", rpcAdminLangDelete)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lang_manifest(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lang_manifest", rpcAdminLangManifest)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lang_publish(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lang_publish", rpcAdminLangPublish)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lang_export_seed(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lang_export_seed", rpcAdminLangExportSeed)(ctx, logger, nk, payload);
}
// Named wrappers for Lore System RPCs (required by verify_runtime.cjs).
function publicRpc_get_lore_catalog(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("get_lore_catalog", rpcGetLoreCatalog)(ctx, logger, c277WithStaticCatalog(nk), payload);
}
function diagnosticRpc_admin_lore_list(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lore_list", rpcAdminLoreList)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lore_upsert(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lore_upsert", rpcAdminLoreUpsert)(ctx, logger, nk, payload);
}
function diagnosticRpc_admin_lore_delete(ctx:nkruntime.Context, logger:nkruntime.Logger, nk:nkruntime.Nakama, payload:string):string {
    return withRpcDiagnostics("admin_lore_delete", rpcAdminLoreDelete)(ctx, logger, nk, payload);
}
