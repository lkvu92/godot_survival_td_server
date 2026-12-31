// C143: explicit admission context. Registry operations never choose a server implicitly.
interface GameServerContext { accountId: string; serverId: string; generation: number; }

function createServerRegistryTables(nk: nkruntime.Nakama): void {
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS game_servers (
        server_id TEXT PRIMARY KEY CHECK(server_id ~ '^[a-z][a-z0-9_]{0,31}$'),
        display_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'disabled'
          CHECK(status IN ('provisioning','scheduled','open','maintenance','disabled','resetting','deleting','deleted','failed')),
        generation INT NOT NULL DEFAULT 1 CHECK(generation>0), revision BIGINT NOT NULL DEFAULT 1,
        opens_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), allow_new_characters BOOL NOT NULL DEFAULT FALSE,
        placement_id TEXT NOT NULL DEFAULT 'primary', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS player_characters (
        account_id UUID NOT NULL REFERENCES users(id), server_id TEXT NOT NULL REFERENCES game_servers(server_id),
        generation INT NOT NULL, status TEXT NOT NULL CHECK(status IN ('initializing','ready','retired')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_entered_at TIMESTAMPTZ,
        PRIMARY KEY(account_id,server_id)
    );
    CREATE TABLE IF NOT EXISTS player_server_preferences (
        account_id UUID PRIMARY KEY REFERENCES users(id), last_server_id TEXT REFERENCES game_servers(server_id)
    );
    ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS config_version BIGINT;
    ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS create_request_id TEXT UNIQUE;
    ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS create_payload JSONB;
    CREATE TABLE IF NOT EXISTS server_operation_audit (
        id BIGSERIAL PRIMARY KEY, server_id TEXT NOT NULL REFERENCES game_servers(server_id),
        actor_id UUID NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL,
        before_revision BIGINT, after_revision BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS active_requests INT NOT NULL DEFAULT 0 CHECK(active_requests>=0);
    ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS drain_until TIMESTAMPTZ NOT NULL DEFAULT '-infinity';`, []);
    nk.sqlExec(`ALTER TABLE game_servers
      ADD COLUMN IF NOT EXISTS exp_multiplier_bps INT NOT NULL DEFAULT 10000 CHECK(exp_multiplier_bps BETWEEN 10000 AND 100000),
      ADD COLUMN IF NOT EXISTS level_cap INT NOT NULL DEFAULT 99 CHECK(level_cap BETWEEN 99 AND 200),
      ADD COLUMN IF NOT EXISTS season_unlocks JSONB NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(season_unlocks)='object')`, []);
    createServerLifecycleTables(nk);
}

function withServerRequest<T>(nk:nkruntime.Nakama,context:GameServerContext,action:()=>T):T {
    const lease=nk.sqlQuery(`SELECT server_id FROM game_servers
        WHERE server_id=$1 AND generation=$2 AND status='open' AND opens_at<=NOW()`,[context.serverId,context.generation]);
    if(!lease.length)throw new Error('SERVER_REQUEST_FENCED');
    return action();
}

function serverFailure(reason: string, code: number, message: string): string {
    return JSON.stringify({success:false,status:'error',code,reason,message});
}

function serverRequest(payload: string): any {
    const req=JSON.parse(payload||'{}');
    if (!req || typeof req!=='object' || Array.isArray(req)) throw new Error('Invalid request');
    return req;
}

// C308: the cap-99 row has next_level_exp=0, so ascension uses an explicit
// authoring threshold. All calculations stay integer based and server owned.
function thienDaoRules(nk:nkruntime.Nakama):any {
    const cached=(nk as any).__c308Rules;
    if(cached)return cached;
    const rules=readContentConfig(nk,'thien_dao');
    const gate=rules.eligibility||{},quota=rules.weekly_attempts||{},bonuses=quota.vip_bonus_by_level;
    const combat=rules.boss_combat||{},enrage=combat.enrage||{},reference=rules.boss_stats_reference||{};
    const benefits=rules.pass_benefits||{};
    const elements=['metal','wood','water','fire','earth'];
    const lawStats=combat.than_luan?.stats||{};
    const lawValid=!combat.than_luan||(
      Number.isSafeInteger(combat.than_luan.level)&&combat.than_luan.level>=1&&combat.than_luan.level<=100
      &&typeof combat.than_luan.aura_id==='string'&&combat.than_luan.aura_id.length>0
      &&['persistent_damage_reduction','dot_damage_reduction','control_duration_reduction'].every(k=>
        typeof lawStats[k]==='number'&&Number.isFinite(lawStats[k])&&lawStats[k]>=0&&lawStats[k]<=0.95)
      &&(lawStats.crit_rate===undefined||(typeof lawStats.crit_rate==='number'&&Number.isFinite(lawStats.crit_rate)&&lawStats.crit_rate>=0&&lawStats.crit_rate<=1.0))
      &&(lawStats.crit_damage===undefined||(typeof lawStats.crit_damage==='number'&&Number.isFinite(lawStats.crit_damage)&&lawStats.crit_damage>=0&&lawStats.crit_damage<=5.0)));
    const skillLevelValid=combat.skill_level===undefined
      ||(Number.isSafeInteger(combat.skill_level)&&combat.skill_level>=1&&combat.skill_level<=5);
    const skillLevelsValid=Array.isArray(combat.skills)&&combat.skills.every((s:any)=>
      s.levels===undefined||(Array.isArray(s.levels)&&s.levels.length===5
        &&s.levels.every((row:any,idx:number)=>row&&row.level===idx+1)));
    if(rules.version!==1||rules.season_id!=='season_1'||rules.boss_id!=='thien_dao_ha_gioi'||rules.boss_level!==100
      ||gate.user_level!==99||!Number.isSafeInteger(gate.ascension_exp_required)||gate.ascension_exp_required<1
      ||gate.ascension_progress_bps!==9999||quota.base!==3||quota.timezone!=='Asia/Ho_Chi_Minh'
      ||!Array.isArray(bonuses)||bonuses.length!==13||bonuses[0]!==0
      ||bonuses.some((v:any,i:number)=>!Number.isSafeInteger(v)||v<0||v>97||(i>0&&v<bonuses[i-1]))
      ||!Number.isSafeInteger(combat.arena_duration_seconds)||combat.arena_duration_seconds<60||combat.arena_duration_seconds>600
      ||!Number.isSafeInteger(combat.shared_max_hp)||combat.shared_max_hp<1||combat.shared_max_hp>Number.MAX_SAFE_INTEGER
      ||!Number.isSafeInteger(combat.regen_hp_per_second)||combat.regen_hp_per_second<0
      ||combat.regen_hp_per_second>combat.shared_max_hp/3600
      ||!Array.isArray(combat.defensive_elements)||combat.defensive_elements.length!==5
      ||combat.defensive_elements.some((v:any,i:number)=>v!==elements[i])
      ||!Array.isArray(combat.skills)||combat.skills.length!==6
      ||combat.skills.some((v:any,i:number)=>!v||v.slot!=='s'+i||!elements.includes(v.element)&&v.element!=='neutral')
      ||!lawValid||!skillLevelValid||!skillLevelsValid
      ||!Number.isSafeInteger(enrage.starts_after_seconds)||enrage.starts_after_seconds<30||enrage.starts_after_seconds>300||!Number.isSafeInteger(enrage.ramp_interval_seconds)
      ||enrage.ramp_interval_seconds<5||enrage.ramp_interval_seconds>60
      ||!Number.isSafeInteger(enrage.resistance_per_step_bps)||enrage.resistance_per_step_bps<0
      ||!Number.isSafeInteger(enrage.max_resistance_bps)||enrage.max_resistance_bps<0
      ||enrage.max_resistance_bps>9000||enrage.resistance_per_step_bps>enrage.max_resistance_bps
      ||!Number.isSafeInteger(benefits.exp_multiplier_bps)||benefits.exp_multiplier_bps<=10000
      ||benefits.exp_multiplier_bps>100000||benefits.level_cap!==200
      ||benefits.heavenly_map!==true||typeof benefits.heavenly_heroes!=='boolean'
      ||!reference.level_100_attributes||!['hp','atk','def'].every(k=>
        Number.isSafeInteger(reference.level_100_attributes[k])&&reference.level_100_attributes[k]>0)
      ||!Number.isFinite(reference.level_100_attributes.crit_rate)
      ||reference.level_100_attributes.crit_rate<0||reference.level_100_attributes.crit_rate>1
      ||!Number.isFinite(reference.level_100_attributes.crit_damage)
      ||reference.level_100_attributes.crit_damage<1||reference.level_100_attributes.crit_damage>10
      ||!Number.isFinite(reference.level_100_attributes.dodge_rate)
      ||reference.level_100_attributes.dodge_rate<0||reference.level_100_attributes.dodge_rate>0.6
      ||reference.level_100_attributes.regen_percent_per_10s!==0
      ||!Number.isFinite(reference.level_100_attributes.move_speed)
      ||reference.level_100_attributes.move_speed<0||reference.level_100_attributes.move_speed>1000)
        throw Error('THIEN_DAO_CONFIG_INVALID');
    (nk as any).__c308Rules=rules;
    return rules;
}

function thienDaoWeek(now:number):{start:number;next:number} {
    const day=86400000,offset=7*3600000;
    const localDay=Math.floor((now+offset)/day);
    const monday=localDay-((localDay+3)%7);
    return {start:monday*day-offset,next:(monday+7)*day-offset};
}

function thienDaoChallengeRewardsValid(value:any):boolean {
    const fragment=['talisman_fragment_26','talisman_fragment_27','talisman_fragment_28',
      'talisman_fragment_29','talisman_fragment_30'];
    const stone=['rune_metal_high','rune_wood_high','rune_water_high','rune_fire_high','rune_earth_high'];
    const exactPool=(actual:any,expected:string[])=>Array.isArray(actual)&&actual.length===expected.length
      &&expected.every(id=>actual.includes(id));
    const loss=value?.loss,win=value?.win;
    return value?.exp_basis==='ascension_exp_required'
      &&exactPool(value.talisman_fragment_pool,fragment)&&exactPool(value.element_stone_pool,stone)
      &&value.heavenly_crystal_item_id==='talisman_heavenly_crystal_high'
      &&value.law_fragment_item_id==='law_fragment_high'
      &&loss?.exp_bps===150&&loss?.talisman_fragment_quantity?.min===1
      &&loss?.talisman_fragment_quantity?.max===5&&loss?.element_stone_quantity===50
      &&loss?.heavenly_crystal_quantity===50&&loss?.law_fragment_quantity===50
      &&win?.exp_bps===10000&&win?.talisman_fragment_quantity?.min===100
      &&win?.talisman_fragment_quantity?.max===100&&win?.element_stone_quantity===200
      &&win?.heavenly_crystal_quantity===200&&win?.law_fragment_quantity===200
      &&(value.domain_stone_item_id===undefined
        ||(value.domain_stone_item_id==='domain_stone'
          &&loss?.domain_stone_quantity===50&&win?.domain_stone_quantity===200));
}

const thienDaoStatus:nkruntime.RpcFunction=(ctx,logger,nk,payload)=>{
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const scope=characterContext(nk);
    if(!scope||req.server_id!==scope.serverId||req.generation!==scope.generation)
        return serverFailure('SERVER_SCOPE_REQUIRED',409,'Select an active server character');
    let rules:any;try{rules=thienDaoRules(nk);}catch(_e){return serverFailure('BOSS_CONFIG_UNAVAILABLE',503,'Boss configuration unavailable');}
    try{if(rules.challenge_rewards)thienDaoRecoverChallengeRewards(ctx,nk,scope.serverId,scope.generation,rules.season_id);}
    catch(error){logger.warn(JSON.stringify({event:'thien_dao.reward_recovery_pending',reason:String(error)}));
      return serverFailure('BOSS_REWARD_PENDING',503,'Challenge reward recovery pending');}
    const profile=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId}])[0];
    if(!profile)return serverFailure('CHARACTER_NOT_READY',409,'Character profile unavailable');
    const level=Number(profile.value.level||1),exp=Number(profile.value.exp||0);
    const target=rules.eligibility.ascension_exp_required;
    const progress=Math.max(0,Math.min(10000,Math.floor(exp*10000/target)));
    const eligible=level>=99&&progress>=9999;
    const vip=readVipProgress(nk,ctx.userId,monetizationMode(ctx));
    if(!vip.configured||!Number.isSafeInteger(vip.level)||vip.level<0||vip.level>12)
        return serverFailure('VIP_CONFIG_UNAVAILABLE',503,'VIP configuration unavailable');
    const week=thienDaoWeek(Date.now());
    try {
        const benefits=nk.sqlQuery(`SELECT exp_multiplier_bps,level_cap,season_unlocks,revision::text AS revision
          FROM game_servers WHERE server_id=$1 AND generation=$2 AND status='open'`,
          [scope.serverId,scope.generation]);
        if(!benefits.length)return serverFailure('SERVER_UNAVAILABLE',409,'Server unavailable');
        const boss=nk.sqlQuery(`SELECT boss_id,status,hp::text AS hp,
          (CASE WHEN status='active' THEN LEAST(max_hp::numeric,
            hp::numeric+regen_hp_per_second::numeric*GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (clock_timestamp()-last_regen_at)))))
            ELSE hp::numeric END)::bigint::text AS effective_hp,
          max_hp::text AS max_hp,
          regen_hp_per_second::text AS regen_hp_per_second,hp_version::text AS hp_version,
          config_version::text AS config_version,last_regen_at,passed_at
          FROM thien_dao_boss_instances WHERE server_id=$1 AND generation=$2 AND season_id=$3`,
          [scope.serverId,scope.generation,rules.season_id]);
        const quota=nk.sqlQuery(`SELECT max_attempts,used_attempts,revision::text AS revision
          FROM thien_dao_weekly_attempts WHERE server_id=$1 AND generation=$2 AND season_id=$3
          AND week_start_ms=$4 AND character_id=$5::uuid`,
          [scope.serverId,scope.generation,rules.season_id,week.start,ctx.userId]);
        const max=Math.max(rules.weekly_attempts.base+rules.weekly_attempts.vip_bonus_by_level[vip.level],
          quota.length?Number(quota[0].max_attempts):0);
        const used=quota.length?Number(quota[0].used_attempts):0;
        return JSON.stringify({success:true,server_id:scope.serverId,generation:scope.generation,
          season_id:rules.season_id,boss:boss.length?boss[0]:null,benefits:benefits[0],
          combat_ready:ctx.env?.THIEN_DAO_COMBAT_READY!=='false',
          eligibility:{level,exp,ascension_exp_required:target,progress_bps:progress,required_bps:9999,eligible},
          attempts:{week_start_ms:week.start,next_reset_ms:week.next,vip_level:vip.level,
            max,used,remaining:Math.max(0,max-used),revision:quota.length?quota[0].revision:null}});
    } catch(_e) {return serverFailure('BOSS_SCHEMA_UNAVAILABLE',503,'Boss schema unavailable');}
};

function thienDaoFrozenBasicDamageMultiplier(build:any):number {
    // Older stored fights were issued under the 75% rule.
    return Number(build?.combat_power_rules?.basic_damage_multiplier ?? 0.75);
}

function thienDaoBuildCombat(nk:nkruntime.Nakama,userId:string,heroId:string):any|null {
    const rows=nk.storageRead([{collection:'player_profiles',key:'main',userId},
        {collection:'player_heroes',key:'states',userId},{collection:'player_inventory',key:'items',userId}]);
    const profile=rows.find((row:any)=>row.collection==='player_profiles')?.value;
    const heroes=rows.find((row:any)=>row.collection==='player_heroes')?.value;
    const inventory=rows.find((row:any)=>row.collection==='player_inventory')?.value;
    const state=cpArray(heroes?.heroes).find((hero:any)=>hero.hero_id===heroId&&hero.owned===true);
    if(!profile||!inventory||!Array.isArray(inventory.items)||!state
      ||!state.current_attribute||typeof state.current_attribute!=='object')throw Error('COMBAT_PROFILE_INCOMPLETE');
    const catalog=readCombatPowerCatalog(nk);
    const hero=catalog.heroes.find((entry:any)=>entry.id===heroId);
    const skillPoolRows=nk.sqlQuery('SELECT skill_pool FROM game_heroes WHERE id=$1',[heroId]);
    const startingSkills=cpArray(hero?.starting_skills),skillPool=cpArray(skillPoolRows[0]?.skill_pool);
    if(!hero||!startingSkills.length||!skillPool.length)
        throw Error('COMBAT_HERO_CATALOG_INCOMPLETE:'+catalog.heroes.length+':'+Boolean(hero)+':'+startingSkills.length+':'+skillPool.length);
    const rawEquipped=inventory.items.filter((item:any)=>item&&item.is_equipped===true&&Number(item.quantity??1)>0);
    const equipped=cpEquipped(inventory.items,catalog.items);
    if(rawEquipped.length!==equipped.length||rawEquipped.length>1)throw Error('COMBAT_EQUIPMENT_INCOMPLETE');
    const elementProfile={affinities:cpObject(profile.element_affinities),levels:cpObject(profile.elements)};
    const heroBase = hero.balance_x !== undefined
        ? progressionHeroAttributes(nk, heroId, Number(state.level) || 1)
        : cpObject(state.current_attribute);
    const base=cpApplyEquipment(heroBase,equipped,
        catalog.progression.combat_power,catalog.progression.element_combat);
    const heroLevel=Math.max(1,typeof progressionMaxHeroLevel==='function'
        ?Math.min(progressionMaxHeroLevel(nk),Number(state.level)||1)
        :Number(state.level)||1);
    const domain=typeof hdBattleSnapshot==='function'?hdBattleSnapshot(nk,userId,profile,heroId,heroLevel):{};
    const meridian=typeof mrdBattleSnapshot==='function'?mrdBattleSnapshot(nk,userId,profile):{};
    const attributesMrd=typeof mrdApplyStatsToAttributes==='function'&&Object.keys(cpObject(meridian.stats)).length
        ?mrdApplyStatsToAttributes(base,cpObject(meridian.stats),
            catalog.progression.element_combat,catalog.progression.combat_power):base;
    const attributesDom=typeof hdApplyStatsToAttributes==='function'&&Object.keys(cpObject(domain.self_stats)).length
        ?hdApplyStatsToAttributes(attributesMrd,cpObject(domain.self_stats),
            catalog.progression.element_combat,catalog.progression.combat_power):attributesMrd;
    const lawConfig=thanLuanConfig(nk);
    const attributes=cpApplyThanLuan(attributesDom,thanLuanStats(profile,lawConfig),catalog.progression.combat_power);
    if(!(Number(attributes.hp)>0)||!(Number(attributes.atk)>0)
      ||Object.values(attributes).some((value:any)=>typeof value==='number'&&!Number.isFinite(value)))throw Error('COMBAT_ATTRIBUTES_INVALID');
    const starting=startingSkills.map((entry:any)=>typeof entry==='string'?entry:entry?.skill_id||entry?.id)
        .find((id:any)=>typeof id==='string'&&skillPool.includes(id));
    if(!starting)throw Error('COMBAT_STARTING_SKILL_MISSING');
    const definition={id:hero.id,element:hero.element,auto_basic_attack:hero.auto_basic_attack,
        attributes:cpObject(hero.attributes),level_up_stats:cpObject(hero.level_up_stats),
        ...(Number(hero.formula_version) === 2 ? {formula_version:2,combat_rates:cpObject(hero.combat_rates),balance_stats:cpObject(hero.balance_stats)} : {}),
        ...(cpArray(hero.balance_x).length ? {balance_x:cpArray(hero.balance_x)} : {}),
        starting_skills:startingSkills,skill_pool:skillPool};
    let prep:any={};
    try{prep=readContentConfig(nk,'trial_tower')?.preparation||{};}catch(_e){prep={};}
    const combatLevel=Number(prep.combat_level)||20;
    const upgradeCount=Number(prep.upgrade_count)||19;
    const countdownSec=Number(prep.countdown_sec)||5;
    const supports=Array.isArray(prep.supports)?prep.supports:[];
    const draftCatalog=typeof towerHeroDraftCatalog==='function'
        ?towerHeroDraftCatalog(nk,heroId,heroLevel,supports,combatLevel):[];
    const weights=typeof cardOfferWeights==='function'
        ?cardOfferWeights(catalog.progression):{skill:70,buff:20,effect:10};
    return {hero_state:state,hero_definition:definition,equipped_items:rawEquipped,
        element_profile:elementProfile,law_state:cpObject(profile.than_luan),
        meridian_progress:cpObject(profile.meridian_progress),
        attributes,skill_levels:{[starting]:1},meridian_snapshot:meridian,domain_snapshot:domain,
        than_luan_snapshot:thanLuanBattleSnapshot(profile,lawConfig),
        hero_level:heroLevel,combat_level:combatLevel,upgrade_count:upgradeCount,
        countdown_sec:countdownSec,draft_catalog:draftCatalog,
        card_category_weights:weights,
        combat_power_rules:cpObject(catalog.progression.combat_power),
        element_combat_rules:cpObject(catalog.progression.element_combat),
        combat_speed_rules:cpObject(catalog.progression.combat_speed)};
}

const thienDaoStart:nkruntime.RpcFunction=(ctx,logger,nk,payload)=>{
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const scope=characterContext(nk);
    if(!scope||req.server_id!==scope.serverId||req.generation!==scope.generation)
        return serverFailure('SERVER_SCOPE_REQUIRED',409,'Select an active server character');
    if(typeof req.hero_id!=='string'||!/^[a-z][a-z0-9_]{0,79}$/.test(req.hero_id)
      ||typeof req.request_id!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(req.request_id))
        return serverFailure('INVALID_REQUEST',400,'Hero and request ID required');
    if(ctx.env?.THIEN_DAO_COMBAT_READY==='false')
        return serverFailure('COMBAT_NOT_READY',503,'Boss combat is not available yet');
    let rules:any;try{rules=thienDaoRules(nk);}catch(_e){return serverFailure('BOSS_CONFIG_UNAVAILABLE',503,'Boss configuration unavailable');}
    if(!thienDaoChallengeRewardsValid(rules.challenge_rewards))
        return serverFailure('BOSS_REWARD_CONFIG_UNAVAILABLE',503,'Challenge rewards unavailable');
    const vip=readVipProgress(nk,ctx.userId,monetizationMode(ctx));
    if(!vip.configured||!Number.isSafeInteger(vip.level)||vip.level<0||vip.level>12)
        return serverFailure('VIP_CONFIG_UNAVAILABLE',503,'VIP configuration unavailable');
    const granted=rules.weekly_attempts.base+rules.weekly_attempts.vip_bonus_by_level[vip.level];
    const pendingPouches=nk.storageRead([{collection:'player_combat_items',key:'active',userId:ctx.userId}]);
    if(pendingPouches.length&&pendingPouches[0].value&&pendingPouches[0].value.closed!==true)
        return JSON.stringify({success:false,code:'POUCH_RECOVERY_REQUIRED',reason:'POUCH_RECOVERY_REQUIRED',error_code:'THIEN_DAO_INVENTORY_RECONCILE',message:'Vui lòng đối soát túi vật phẩm trận trước đó.'});
    try {
        let build:any=null;
        try{build=thienDaoBuildCombat(nk,ctx.userId,req.hero_id);}
        catch(error){logger.warn(JSON.stringify({event:'thien_dao.build_unavailable',reason:String(error)}));build=null;}
        const rows=nk.sqlQuery(`SELECT public.thien_dao_admit_fight_built($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) AS result`,
          [ctx.userId,scope.serverId,scope.generation,rules.season_id,req.hero_id,req.request_id,granted,
            rules.eligibility.ascension_exp_required,build?JSON.stringify(build):null]);
        const result=rows.length?parseJsonb(rows[0].result):null;
        if(!result||typeof result!=='object')throw Error('ADMISSION_RESULT_INVALID');
        if(result.success===true&&result.fight_id&&typeof c401IsV4Enabled==='function'&&c401IsV4Enabled(ctx,nk)){
            try{
                const relId=typeof getActiveContentReleaseId==='function'?getActiveContentReleaseId(nk):'';
                if(relId){
                    nk.sqlQuery('SELECT public.thien_dao_compact_snapshot_v2($1::uuid,$2)',[String(result.fight_id),relId]);
                    result.release_id=relId;
                }
            }catch(compactErr){
                logger.warn(JSON.stringify({event:'thien_dao.compact_v2_skipped',fight_id:result.fight_id,reason:String(compactErr)}));
            }
        }
        return JSON.stringify(result);
    } catch(_e) {return serverFailure('BOSS_ADMISSION_UNAVAILABLE',503,'Boss admission unavailable');}
};

const thienDaoTalismanCast:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const scope=characterContext(nk);
    if(!scope||req.server_id!==scope.serverId||req.generation!==scope.generation)
        return serverFailure('SERVER_SCOPE_REQUIRED',409,'Select an active server character');
    if(typeof req.fight_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.fight_id)
      ||!Number.isSafeInteger(req.cast_seq)||req.cast_seq<1||req.cast_seq>100
      ||typeof req.skill_id!=='string'||!/^[a-zA-Z0-9_]{1,80}$/.test(req.skill_id))
        return serverFailure('INVALID_REQUEST',400,'Invalid talisman cast');
    try{
        const rows=nk.sqlQuery('SELECT public.thien_dao_cast_talisman($1::uuid,$2::uuid,$3,$4,$5,$6) AS result',
            [req.fight_id,ctx.userId,scope.serverId,scope.generation,req.cast_seq,req.skill_id]);
        return JSON.stringify(rows.length?parseJsonb(rows[0].result):{success:false,reason:'CAST_UNAVAILABLE'});
    }catch(_e){return serverFailure('CAST_UNAVAILABLE',503,'Talisman cast unavailable');}
};

// C308 legacy trace diagnostics and the compact Season-1 build envelope.
function thienDaoRngInitial(seed:number,salt=0):number {
    const low=seed%4294967296;
    const high=Math.floor(seed/4294967296);
    return ((low^high^salt)>>>0)||0x6d2b79f5;
}
function thienDaoRngNext(state:number):number {
    state=(state^(state<<13))>>>0;
    state=(state^(state>>>17))>>>0;
    return (state^(state<<5))>>>0;
}
// Independent C240 damage kernel for the C308 replay. The caller must supply
// frozen attributes, profiles and matrix; report-supplied values are never used.
function thienDaoDamageCore(request:any,attacker:any,defender:any,attackProfile:any,
  defenseProfile:any,config:any,defenderMask:number,critRoll=1):{damage:number;critical:boolean;error?:string} {
    const finite=(value:any,fallback=0)=>typeof value==='number'&&Number.isFinite(value)?value:fallback;
    const clamp=(value:number,low:number,high:number)=>Math.max(low,Math.min(high,value));
    const element=String(request?.attack_element??'neutral').trim().toLowerCase()||'neutral';
    const raw=finite(request?.raw_damage);
    if(raw<=0)return {damage:0,critical:false};
    if(!['neutral','metal','water','wood','fire','earth','thunder'].includes(element))
        return {damage:0,critical:false,error:'INVALID_ELEMENT'};
    if(request?.damage_type==='true')return {damage:raw,critical:false};
    const elements=['metal','water','wood','fire','earth'];
    const matrix=config?.matchup_modifier_pct;
    if(elements.includes(element)){
        if(!matrix||typeof matrix!=='object'||elements.some(a=>elements.some(d=>!Number.isFinite(matrix?.[a]?.[d]))))
            return {damage:0,critical:false,error:'INVALID_MATRIX'};
    }
    const outgoing=Math.max(1+finite(request?.outgoing_bonus),0);
    const rawAfter=raw*outgoing;
    if(!Number.isFinite(rawAfter)||rawAfter<=0)return {damage:0,critical:false};
    const rate=clamp(finite(attacker?.crit_rate),0,1);
    const critical=request?.allow_crit!==false&&rate>0&&critRoll<rate;
    const crit=critical?Math.max(finite(attacker?.crit_damage,1),1)+Math.max(finite(request?.crit_damage_bonus),0):1;
    let counter=0;
    if(elements.includes(element)){
        const mask=defenderMask&31;
        let matchup=1;
        if(mask===31)matchup=1;
        else if(mask===0)matchup=1.3;
        else {
            let safest=1.3;
            for(let d=0;d<5;d++)if(mask&(1<<d))
                safest=Math.min(safest,1+matrix[element][elements[d]]*0.01);
            matchup=safest;
        }
        counter=(matchup-1)*100;
    }
    const amplify=(profile:any)=>{
        const level=Math.max(Math.trunc(Number(profile?.levels?.[element]||0)),0);
        if(config?.root_levels){return finite(config.root_levels?.[element]?.[String(level)]);}
        for(const tier of Array.isArray(config?.level_amplification_tiers)?config.level_amplification_tiers:[])
            if(level>=Number(tier.level_min||0)&&level<=Number(tier.level_max??-1))
                return finite(tier.base_pct)+(level-Number(tier.base_level||0))*finite(tier.per_level_pct);
        return 0;
    };
    let elementMultiplier=1;
    if(element!=='neutral'){
        const attackBonus=Math.max(finite(attackProfile?.affinities?.[element]),0)*amplify(attackProfile)*0.01;
        const baseResistance=finite(config?.affinity_resistance_ratio,0.5)
            *Math.max(finite(defenseProfile?.affinities?.[element]),0)*(1+amplify(defenseProfile)*0.01);
        const equipmentResistance=clamp(finite(defender?.element_resist_pct),0,finite(config?.talisman_resistance_cap_pct,75));
        const modifier=Math.max(finite(config?.modifier_floor_pct,-80),attackBonus+counter-baseResistance-equipmentResistance);
        elementMultiplier=Math.max(0,1+modifier*0.01);
    }
    const ignore=clamp(finite(request?.defense_ignore_pct)+Math.max(finite(attacker?.defense_ignore_pct),0),0,1);
    const defense=Math.max(finite(defender?.def),0)*(1-ignore);
    const beforeMinimum=rawAfter*crit*elementMultiplier*500/(500+defense);
    let damage=Math.max(beforeMinimum,1);
    damage*=1-clamp(finite(defender?.persistent_damage_reduction),0,0.95);
    if(request?.is_dot===true)damage*=1-clamp(finite(defender?.dot_damage_reduction),0,0.95);
    if(element!=='neutral')damage*=1-clamp(finite(request?.temporary_element_resistance),0,1);
    return Number.isFinite(damage)?{damage,critical}:{damage:0,critical,error:'DAMAGE_OVERFLOW'};
}
function thienDaoDraftLegal(c:any,levels:any):boolean {
    if(c?.effect&&c.effect.type==='tactical_stat')
        return Number(c.effect.value)>Number(levels['support:'+c.effect.stat]||0);
    return !c?.skill_id||((Number(levels[c.skill_id]||0)<Number(c.max_level||1))
        &&(!c.required_skill||Number(levels[c.required_skill]||0)>0));
}

function thienDaoDraftApply(c:any,levels:any,attrs:any,baseAttrs:any,stateObj:any):void {
    if(c?.skill_id){levels[c.skill_id]=(Number(levels[c.skill_id]||0))+1;return;}
    const eff=c?.effect;
    if(!eff)return;
    if(eff.type==='tactical_stat'){
        levels['support:'+eff.stat]=Number(eff.value);
    }else if(eff.type==='cooldown_reduction'){
        stateObj.cooldownScale=Math.max(0.2,stateObj.cooldownScale*(1-Number(eff.value)/100));
    }else if(eff.type==='stat_percent'&&typeof eff.stat==='string'){
        const pct=Number(eff.value)/100;
        const base=Number(baseAttrs?.[eff.stat]||0);
        attrs[eff.stat]=Number(attrs[eff.stat]||0)+base*pct;
    }
}

function verifyThienDaoEnvelopeReport(fightRow:any,report:any):{verdict:'accepted'|'flagged'|'rejected';validatedDamage:number;reasonCodes:string[]} {
    const reject=(reason:string)=>({verdict:'rejected' as const,validatedDamage:0,reasonCodes:[reason]});
    const flag=(reason:string)=>({verdict:'flagged' as const,validatedDamage:0,reasonCodes:[reason]});
    if(!report||report.schema_version!==4||!['win','loss','timeout','abandon'].includes(report.result)
      ||!Number.isSafeInteger(report.elapsed_ms)||report.elapsed_ms<0
      ||!Number.isSafeInteger(report.claimed_damage)||report.claimed_damage<0)
        return reject('INVALID_ENVELOPE_SCHEMA');
    if(report.result==='abandon')return report.claimed_damage===0?reject('ABANDONED'):reject('INVALID_ENVELOPE_SCHEMA');
    const snapshot=fightRow?.snapshot?parseJsonb(fightRow.snapshot):null;
    const build=snapshot?.arena_build;
    const baseAttrs=build?.attributes;
    const boss=snapshot?.boss_attributes;
    const combat=snapshot?.boss_combat;
    const sharedMax=Number(snapshot?.shared_max_hp);
    const wallElapsed=Number(fightRow?.server_elapsed_ms);
    const duration=Math.min(600000,Number(combat?.arena_duration_seconds||300)*1000);
    if(!baseAttrs||!boss||!combat||!Number.isSafeInteger(sharedMax)||sharedMax<1
      ||!Number.isSafeInteger(wallElapsed)||wallElapsed<0||!Number.isFinite(duration)||duration<1000)
        return reject('ENVELOPE_SNAPSHOT_UNAVAILABLE');
    const attrs:any=Object.assign({},baseAttrs);
    const levels:any=Object.assign({},build.skill_levels||{});
    const draftState={cooldownScale:1.0};
    const v2 = snapshot?.hero_definition?.formula_version === 2;
    if(v2 || (Array.isArray(report.player_picks)&&report.player_picks.length>0)){
        const draftCatalog=Array.isArray(build.draft_catalog)?build.draft_catalog:null;
        const maxPicks=Number(build.upgrade_count)||19;
        if(!draftCatalog||!Array.isArray(report.player_picks)||report.player_picks.length>maxPicks
          ||report.player_picks.some((p:any)=>typeof p!=='string'))
            return reject('INVALID_ENVELOPE_SCHEMA');
        const combatLevel=Math.max(1,Number(build.combat_level)||20);
        if (v2 && (!Number.isSafeInteger(build.combat_level) || build.combat_level < 1))
            return reject('INVALID_ENVELOPE_BUILD');
        const levelUpStats=v2 ? snapshot.hero_definition.combat_rates : snapshot?.hero_definition?.level_up_stats||{};
        if (v2 && (!levelUpStats || Object.keys(levelUpStats).sort().join(',') !== 'atk,def,hp'))
            return reject('INVALID_ENVELOPE_BUILD');
        const ranges = cpArray(snapshot?.hero_definition?.balance_x);
        const factorDelta = !v2 && ranges.length ? statBalanceLevelFactor(ranges, combatLevel) - statBalanceLevelFactor(ranges, 1) : 0;
        const multKeys=['hp','atk','def','move_speed','attack_speed','attack_range'];
        for(const statName of Object.keys(levelUpStats)){
            if (v2) {
                const bonus = combatBonusV2(baseAttrs[statName],levelUpStats[statName],combatLevel);
                if (bonus < 0) return reject('INVALID_ENVELOPE_BUILD');
                attrs[statName] = baseAttrs[statName] + bonus;
                continue;
            }
            const val=Number(levelUpStats[statName]);
            if(!Number.isFinite(val))continue;
            const steps=combatLevel-1;
            if (ranges.length) {
                attrs[statName] = Number(attrs[statName] || 0) + val * factorDelta;
            } else if(multKeys.indexOf(statName)>=0){
                attrs[statName]=Number(attrs[statName]||0)+Number(baseAttrs[statName]||0)*(val-1)*0.25*steps;
            }else{
                attrs[statName]=Number(attrs[statName]||0)+val*steps;
            }
        }
        const scaledBase=Object.assign({},attrs);
        for(const id of report.player_picks){
            const card=draftCatalog.find((entry:any)=>entry&&entry.id===id);
            if(!card||!thienDaoDraftLegal(card,levels))return reject('INVALID_ENVELOPE_BUILD');
            thienDaoDraftApply(card,levels,attrs,scaledBase,draftState);
        }
    }
    if(report.elapsed_ms>duration+15000||report.elapsed_ms>wallElapsed*3+5000)
        return reject('ENVELOPE_TIME_EXCEEDED');
    if(!Number.isSafeInteger(report.boss_hp_end)||report.boss_hp_end<0
      ||!Number.isSafeInteger(report.player_hp_end)||report.player_hp_end<0
      ||report.player_hp_end>Math.ceil(Number(attrs.hp)*3)
      ||report.boss_hp_end!==Math.max(0,Math.round(Number(boss.hp))-report.claimed_damage)
      ||(report.result==='win'&&report.boss_hp_end!==0)
      ||(report.result==='loss'&&report.player_hp_end!==0)
      ||(report.result==='timeout'&&report.elapsed_ms<duration-1000))
        return reject('ENVELOPE_HP_MISMATCH');
    const buckets=report.damage_buckets,casts=report.hero_casts,talismans=report.talisman_casts;
    if(!Array.isArray(buckets)||buckets.length>31||!Array.isArray(casts)||casts.length>64
      ||!Array.isArray(talismans)||talismans.length>150
      ||!Number.isSafeInteger(report.basic_attacks)||report.basic_attacks<0||report.basic_attacks>8192)
        return reject('INVALID_ENVELOPE_SCHEMA');
    let total=0,basicHits=0,otherHits=0,previousBucket=-1;
    for(const row of buckets){
        if(!Array.isArray(row)||row.length!==4||row.some((value:any)=>!Number.isSafeInteger(value))
          ||row[0]<=previousBucket||row[0]<0||row[0]>Math.floor(report.elapsed_ms/10000)
          ||row[1]<0||row[2]<0||row[3]<1||row[1]+row[2]<1
          ||row[1]>100||row[2]>1024)return reject('INVALID_ENVELOPE_BUCKET');
        previousBucket=row[0];basicHits+=row[1];otherHits+=row[2];total+=row[3];
        if(!Number.isSafeInteger(total))return reject('INVALID_ENVELOPE_BUCKET');
    }
    if(total!==report.claimed_damage||basicHits>report.basic_attacks)
        return reject('ENVELOPE_TOTAL_MISMATCH');
    if(total===0&&report.result!=='loss')return reject('ZERO_DAMAGE');
    const attackSpeed=Math.max(1,Number(attrs.attack_speed)||100);
    const maximumBasicAttacks=Math.ceil(report.elapsed_ms*attackSpeed*2/100000)+2;
    if(report.basic_attacks>maximumBasicAttacks)return reject('ENVELOPE_ATTACK_RATE');
    const definitions=Array.isArray(snapshot.hero_skills)?snapshot.hero_skills:[];
    let castCount=0,skillBudget=0,previousSkill='';
    const enrage=combat.enrage||{};
    const s5=(Array.isArray(combat.skills)?combat.skills:[]).find((skill:any)=>skill?.slot==='s5')||{};
    const basePdr=Math.min(0.95,Math.max(0,Number(combat.than_luan?.stats?.persistent_damage_reduction)||0)
      +Math.max(0,Number(s5.base_damage_resistance_bps)||0)/10000);
    const defender={...boss,persistent_damage_reduction:basePdr};
    const attacker={...attrs,crit_rate:1};
    const profile=build.element_profile||{};
    const matrix=snapshot.element_combat_rules||{};
    const basic=thienDaoDamageCore({raw_damage:Number(attrs.atk)*thienDaoFrozenBasicDamageMultiplier(build),attack_element:'neutral',
      outgoing_bonus:1,defense_ignore_pct:0.5,crit_damage_bonus:1},attacker,defender,
      profile,{},matrix,31,0);
    if(basic.error||!Number.isFinite(basic.damage)||basic.damage<=0)return reject('ENVELOPE_SNAPSHOT_UNAVAILABLE');
    for(const row of casts){
        if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'
          ||!/^[a-zA-Z0-9_]{1,80}$/.test(row[0])||row[0]<=previousSkill
          ||!Number.isSafeInteger(row[1])||row[1]<1||row[1]>1000)
            return reject('INVALID_ENVELOPE_CAST');
        previousSkill=row[0];
        const level=Number(levels[row[0]]);
        const definition=definitions.find((entry:any)=>entry?.id===row[0]);
        const levelData=definition?.levels?.[level-1];
        const stats=levelData?.stats||{};
        if(!Number.isSafeInteger(level)||level<1||!definition||!levelData)
            return reject('INVALID_ENVELOPE_CAST');
        const rawCooldown=Number(stats.cooldown??definition.cast_config?.cooldown);
        const cooldown=rawCooldown*draftState.cooldownScale;
        if(!Number.isFinite(rawCooldown)||rawCooldown<=0||!Number.isFinite(cooldown)||cooldown<=0)
            return reject('ENVELOPE_SNAPSHOT_UNAVAILABLE');
        if(row[1]>Math.ceil(report.elapsed_ms/(cooldown*350))+2)
            return reject('ENVELOPE_CAST_RATE');
        const pct=Math.max(0,Number(stats.damage_pct)||0,Number(stats.damage_multiplier||0)*100);
        const raw=Number(attrs.atk)*Math.max(0.75,Math.min(35,pct/100));
        const hitMultiplier=Math.min(32,Math.max(1,Number(stats.projectile_count)||1)
          *Math.max(1,Number(stats.strike_count)||1));
        const hit=thienDaoDamageCore({raw_damage:raw,attack_element:definition.element||'neutral',
          outgoing_bonus:1,defense_ignore_pct:0.5,crit_damage_bonus:1},attacker,defender,
          profile,{},matrix,31,0);
        if(hit.error||!Number.isFinite(hit.damage))return reject('ENVELOPE_SNAPSHOT_UNAVAILABLE');
        castCount+=row[1];skillBudget+=hit.damage*hitMultiplier*row[1];
    }
    const equipped=Array.isArray(snapshot.equipped_items)?snapshot.equipped_items:[];
    const talismanId=snapshot.talisman_skill?.id;
    for(let index=0;index<talismans.length;index++){
        const row=talismans[index];
        if(!Array.isArray(row)||row.length!==2||row[0]!==index+1||row[1]!==talismanId
          ||equipped.length!==1)return reject('INVALID_TALISMAN_CAST_TRACE');
    }
    const domainSnap=build?.domain_snapshot&&Number(build.domain_snapshot.level)>=1?build.domain_snapshot:null;
    const domainPulses=domainSnap?Math.ceil(report.elapsed_ms/(Math.max(0.5,Number(domainSnap.pulse_interval_sec)||1.5)*1000))+2:0;
    const domainHit=domainSnap?thienDaoDamageCore({raw_damage:Number(attrs.atk)*1.25,attack_element:String(domainSnap.element||'neutral'),
      outgoing_bonus:1,defense_ignore_pct:0.5,crit_damage_bonus:1},attacker,defender,profile,{},matrix,31,0):null;
    const domainBudget=domainSnap&&domainHit&&!domainHit.error&&Number.isFinite(domainHit.damage)?domainPulses*domainHit.damage*3:0;
    if(otherHits>Math.max(32,(castCount+talismans.length)*32)+domainPulses*4)
        return reject('ENVELOPE_HIT_RATE');
    const talismanBudget=talismanId?talismans.length*basic.damage*32:0;
    const plausible=Math.ceil((basic.damage*basicHits+skillBudget+talismanBudget+domainBudget)*2);
    const releaseCap=Math.max(1,Math.ceil(sharedMax*0.02));
    const acceptedCap=Math.min(plausible,releaseCap);
    if(total>acceptedCap*2)return reject('ENVELOPE_HARD_LIMIT');
    if(total>acceptedCap)return flag('ENVELOPE_REVIEW_REQUIRED');
    return {verdict:'accepted',validatedDamage:total,reasonCodes:[]};
}
function verifyThienDaoFinishReport(fightRow:any,report:any):{verdict:'accepted'|'flagged'|'rejected';validatedDamage:number;reasonCodes:string[]} {
    if(report?.schema_version===4)return verifyThienDaoEnvelopeReport(fightRow,report);
    if(!report||typeof report!=='object'||Array.isArray(report)||![1,2,3].includes(report.schema_version)
      ||!['win','loss','timeout','abandon'].includes(report.result)
      ||!Number.isSafeInteger(report.claimed_damage)||report.claimed_damage<0
      ||!Number.isSafeInteger(report.elapsed_ms)||report.elapsed_ms<0
      ||(report.player_hp_end!==undefined&&(!Number.isSafeInteger(report.player_hp_end)||report.player_hp_end<0))
      ||(report.boss_hp_end!==undefined&&(!Number.isSafeInteger(report.boss_hp_end)||report.boss_hp_end<0))
      ||!Array.isArray(report.events)||report.events.length>3000) {
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_REPORT_SCHEMA']};
    }
    if(report.schema_version>=2){
        const fightId=String(fightRow?.fight_id||'');
        const seed=parseInt(fightId.replace(/-/g,'').slice(0,13),16);
        if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(fightId)||!Number.isSafeInteger(seed)
          ||!Number.isSafeInteger(report.boss_rng_seed)||report.boss_rng_seed!==seed)
            return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_SEED']};
        if(report.schema_version===3&&report.boss_rng_version!=='xorshift32_v1')
            return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_RNG_STATE']};
    }
    if(report.result==='abandon'){
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['ABANDONED']};
    }
    const snapshot=fightRow?.snapshot?parseJsonb(fightRow.snapshot):null;
    const combat=snapshot?.boss_combat||{};
    const maxDurationMs=(Number(combat.arena_duration_seconds||360)+15)*1000;
    if(report.elapsed_ms>maxDurationMs){
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['ELAPSED_OUT_OF_BOUNDS']};
    }
    const heroPool=Array.isArray(snapshot?.hero_definition?.skill_pool)?snapshot.hero_definition.skill_pool:[];
    const equippedItems=Array.isArray(snapshot?.equipped_items)?snapshot.equipped_items:[];
    const itemDefinitions=Array.isArray(snapshot?.item_definitions)?snapshot.item_definitions:[];
    const frozenTalismanSkills=equippedItems.flatMap((item:any)=>{
        const definition=itemDefinitions.find((entry:any)=>entry?.id===item?.item_id&&entry?.category==='talisman');
        const skillId=definition?.attributes?.skill_id;
        return typeof skillId==='string'&&/^[a-zA-Z0-9_]{1,80}$/.test(skillId)?[skillId]:[];
    });
    const attemptByActor:{[actor:string]:{[index:number]:any}}={hero:{},boss:{}};
    let inputTrace:any[]=[];
    if(report.schema_version>=2){
        const rawTrace=report.input_trace;
        const worldSize=combat.arena?.world_size;
        const maxX=Array.isArray(worldSize)?Number(worldSize[0]):0;
        const maxY=Array.isArray(worldSize)?Number(worldSize[1]):0;
        if(!Array.isArray(rawTrace)||rawTrace.length<1||rawTrace.length>2048
          ||!Number.isFinite(maxX)||maxX<720||!Number.isFinite(maxY)||maxY<1280)
            return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_INPUT_TRACE']};
        const trace=rawTrace.map((raw:any)=>{
            if(!Array.isArray(raw))return raw;
            if(raw[0]===0&&raw.length===4)return {kind:'position',t_ms:raw[1],x:raw[2],y:raw[3]};
            if(raw[0]===1&&raw.length===8)return {kind:'cast',t_ms:raw[1],x:raw[2],y:raw[3],
                action_id:raw[4],cast_index:raw[5],target_x:raw[6],target_y:raw[7]};
            if(raw[0]===2&&raw.length===7)return {kind:'basic',t_ms:raw[1],x:raw[2],y:raw[3],
                basic_index:raw[4],target_x:raw[5],target_y:raw[6]};
            return null;
        });
        inputTrace=trace;
        let previousTime=-1,previousCast=0,previousBasic=0,positions=0;
        for(const input of trace){
            if(!input||typeof input!=='object'||Array.isArray(input)
              ||!['position','cast','basic'].includes(input.kind)
              ||!Number.isSafeInteger(input.t_ms)||input.t_ms<previousTime||input.t_ms>report.elapsed_ms
              ||!Number.isSafeInteger(input.x)||input.x<0||input.x>maxX
              ||!Number.isSafeInteger(input.y)||input.y<0||input.y>maxY)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_INPUT_TRACE']};
            if(input.kind==='position')positions++;
            else if(input.kind==='basic'){
                if(!Number.isSafeInteger(input.basic_index)||input.basic_index!==previousBasic+1
                  ||!Number.isSafeInteger(input.target_x)||input.target_x<0||input.target_x>maxX
                  ||!Number.isSafeInteger(input.target_y)||input.target_y<0||input.target_y>maxY)
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_INPUT_TRACE']};
                previousBasic=input.basic_index;
            }else {
                if(typeof input.action_id!=='string'||!/^[a-zA-Z0-9_]{1,80}$/.test(input.action_id)
                  ||(heroPool.length>0&&!heroPool.includes(input.action_id)
                    &&!frozenTalismanSkills.includes(input.action_id))
                  ||!Number.isSafeInteger(input.cast_index)||input.cast_index!==previousCast+1
                  ||!Number.isSafeInteger(input.target_x)||Math.abs(input.target_x)>maxX*2
                  ||!Number.isSafeInteger(input.target_y)||Math.abs(input.target_y)>maxY*2)
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_INPUT_TRACE']};
                previousCast=input.cast_index;
            }
            previousTime=input.t_ms;
        }
        if(positions<1||trace[0].kind!=='position'||trace[0].t_ms!==0)
            return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_INPUT_TRACE']};
        for(const item of equippedItems){
            const definition=itemDefinitions.find((entry:any)=>entry?.id===item?.item_id&&entry?.category==='talisman');
            const skillId=definition?.attributes?.skill_id;
            if(typeof skillId!=='string'||!skillId)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_TALISMAN_CAST_TRACE']};
            const casts=trace.filter((entry:any)=>entry.kind==='cast'&&entry.action_id===skillId).length;
            const maxUses=Number(item.max_battle_uses??item.max_uses??3);
            if(!Number.isSafeInteger(maxUses)||maxUses<1||maxUses>100||casts>maxUses)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_TALISMAN_CAST_TRACE']};
        }
        const bossTrace=report.boss_cast_trace;
        if(!Array.isArray(bossTrace)||bossTrace.length>256)
            return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_CAST_TRACE']};
        const bossSkills=Array.isArray(combat.skills)?combat.skills:[];
        const skillLevel=Number(combat.skill_level||5);
        const readyBySlot:{[slot:string]:number}={};
        let globalReady=450;
        let rngState=report.schema_version===3?thienDaoRngInitial(report.boss_rng_seed):0;
        let rngDrawCount=0;
        for(const cast of bossTrace){
            const skill=bossSkills.find((entry:any)=>entry&&entry.slot===cast?.slot);
            const levelRow=Array.isArray(skill?.levels)?skill.levels[skillLevel-1]:null;
            const cooldown=Number(levelRow?.cooldown_ms??skill?.cooldown_ms??1500);
            if(!skill||!['s0','s1','s2','s3','s4'].includes(cast.slot)
              ||!Number.isFinite(cooldown)||cooldown<100
              ||!Number.isSafeInteger(cast.t_ms)||cast.t_ms<globalReady||cast.t_ms>report.elapsed_ms
              ||cast.t_ms<(readyBySlot[cast.slot]||0)
              ||!Number.isSafeInteger(cast.x)||cast.x<0||cast.x>maxX
              ||!Number.isSafeInteger(cast.y)||cast.y<0||cast.y>maxY
              ||!Number.isSafeInteger(cast.target_x)||cast.target_x<0||cast.target_x>maxX
              ||!Number.isSafeInteger(cast.target_y)||cast.target_y<0||cast.target_y>maxY
              ||typeof cast.rng_state!=='string'||!/^[-]?[0-9]{1,20}$/.test(cast.rng_state)
              ||(report.schema_version===3&&(!/^[0-9]{1,10}$/.test(cast.rng_state)
                ||Number(cast.rng_state)>0xffffffff
                ||!Number.isSafeInteger(cast.rng_draw_count)
                ||cast.rng_draw_count<rngDrawCount||cast.rng_draw_count>10000)))
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_CAST_TRACE']};
            if(report.schema_version===3){
                while(rngDrawCount<cast.rng_draw_count){
                    rngState=thienDaoRngNext(rngState);
                    rngDrawCount++;
                }
                if(cast.rng_state!==String(rngState))
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_RNG_STATE']};
            }
            readyBySlot[cast.slot]=cast.t_ms+Math.ceil(cooldown)-1;
            globalReady=cast.t_ms+(cast.slot==='s0'?649:1149);
        }
        if(report.schema_version===3){
            const attempts=report.damage_attempt_trace;
            if(!Array.isArray(attempts)||attempts.length>1024)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DAMAGE_ATTEMPT_TRACE']};
            const attemptCounts:{[actor:string]:number}={hero:0,boss:0};
            let previousAttemptTime=-1;
            for(const rawAttempt of attempts){
                const attempt=Array.isArray(rawAttempt)&&rawAttempt.length===14?{
                    t_ms:rawAttempt[0],defender:['hero','boss'][rawAttempt[1]],
                    attacker:['hero','boss','other'][rawAttempt[2]],attempt_index:rawAttempt[3],
                    raw_damage:rawAttempt[4],damage_type:rawAttempt[5],crit_damage_bonus:rawAttempt[6],
                    defense_ignore_pct:rawAttempt[7],attack_element:rawAttempt[8],is_dot:rawAttempt[9],
                    pre_hp:rawAttempt[10],post_hp:rawAttempt[11],
                    outcome:['resolved','dodge','already_dead','admin_invulnerable','revive_invulnerable','golden_body'][rawAttempt[12]],
                    critical:rawAttempt[13]}:rawAttempt;
                if(!attempt||typeof attempt!=='object'||Array.isArray(attempt)
                  ||!['hero','boss'].includes(attempt.defender)
                  ||!['hero','boss','other'].includes(attempt.attacker)
                  ||!Number.isSafeInteger(attempt.t_ms)||attempt.t_ms<previousAttemptTime||attempt.t_ms>report.elapsed_ms
                  ||!Number.isSafeInteger(attempt.attempt_index)||attempt.attempt_index<1||attempt.attempt_index>1024
                  ||attemptByActor[attempt.defender][attempt.attempt_index]
                  ||typeof attempt.raw_damage!=='number'||!Number.isFinite(attempt.raw_damage)
                  ||attempt.raw_damage<0||attempt.raw_damage>1e15
                  ||typeof attempt.damage_type!=='string'||!/^[-a-zA-Z0-9_]{1,80}$/.test(attempt.damage_type)
                  ||typeof attempt.attack_element!=='string'||!/^[a-zA-Z0-9_]{1,40}$/.test(attempt.attack_element)
                  ||typeof attempt.crit_damage_bonus!=='number'||!Number.isFinite(attempt.crit_damage_bonus)
                  ||typeof attempt.defense_ignore_pct!=='number'||!Number.isFinite(attempt.defense_ignore_pct)
                  ||typeof attempt.is_dot!=='boolean'||typeof attempt.critical!=='boolean'
                  ||!Number.isSafeInteger(attempt.pre_hp)||attempt.pre_hp<0
                  ||!Number.isSafeInteger(attempt.post_hp)||attempt.post_hp<0
                  ||!['resolved','dodge','already_dead','admin_invulnerable','revive_invulnerable','golden_body'].includes(attempt.outcome)
                  ||(attempt.outcome!=='resolved'&&(attempt.post_hp!==attempt.pre_hp||attempt.critical)))
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DAMAGE_ATTEMPT_TRACE']};
                attemptByActor[attempt.defender][attempt.attempt_index]=attempt;
                attemptCounts[attempt.defender]++;
                previousAttemptTime=attempt.t_ms;
            }
            for(const actor of ['hero','boss'])for(let index=1;index<=attemptCounts[actor];index++)
                if(!attemptByActor[actor][index])
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DAMAGE_ATTEMPT_TRACE']};
            const basicInputs=inputTrace.filter((entry:any)=>entry.kind==='basic');
            const bossAttempts=Object.values(attemptByActor.boss);
            const usedBasicAttemptIndices:{[index:number]:boolean}={};
            const firstHeroCast=inputTrace.find((entry:any)=>entry.kind==='cast');
            const frozenAtk=Number(snapshot?.arena_build?.attributes?.atk);
            for(const input of basicInputs){
                const attempt=bossAttempts.find((entry:any)=>entry.attacker==='hero'
                    &&entry.damage_type==='basic'&&Math.abs(entry.t_ms-input.t_ms)<=50
                    &&!usedBasicAttemptIndices[entry.attempt_index]);
                if(!attempt)
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BASIC_ATTACK_TRACE']};
                usedBasicAttemptIndices[(attempt as any).attempt_index]=true;
                if(input.basic_index===1&&(!firstHeroCast||firstHeroCast.t_ms>input.t_ms)
                  &&Number.isFinite(frozenAtk)&&frozenAtk>0){
                    const expectedRaw=frozenAtk*thienDaoFrozenBasicDamageMultiplier(snapshot.arena_build);
                    if(Math.abs((attempt as any).raw_damage-expectedRaw)>Math.max(0.01,expectedRaw*0.000001)
                      ||attempt.attack_element!=='neutral'||attempt.crit_damage_bonus!==0
                      ||attempt.defense_ignore_pct!==0||attempt.is_dot!==false)
                        return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BASIC_RAW_DAMAGE']};
                }
            }
            for(const [prefix,salt] of [['hero_dodge',0xc2b2ae35],['boss_dodge',0x27d4eb2f]] as const){
                const count=report[prefix+'_rng_draw_count'];
                const stated=report[prefix+'_rng_state'];
                const trace=report[prefix+'_trace'];
                if(!Number.isSafeInteger(count)||count<0||count>1024
                  ||!Array.isArray(trace)||trace.length!==count
                  ||typeof stated!=='string'||!(/^[0-9]{1,10}$/.test(stated))
                  ||Number(stated)>0xffffffff)
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DODGE_RNG_TRACE']};
                let state=thienDaoRngInitial(report.boss_rng_seed,salt);
                let lastDodgeTime=-1;
                for(let draw=0;draw<count;draw++){
                    const entry=trace[draw];
                    state=thienDaoRngNext(state);
                    if(!entry||typeof entry!=='object'||Array.isArray(entry)
                      ||!Number.isSafeInteger(entry.t_ms)||entry.t_ms<lastDodgeTime||entry.t_ms>report.elapsed_ms
                      ||typeof entry.rate!=='number'||!Number.isFinite(entry.rate)||entry.rate<=0||entry.rate>0.6
                      ||typeof entry.dodged!=='boolean'
                      ||!Number.isSafeInteger(entry.attempt_index)||entry.attempt_index<1
                      ||!attemptByActor[prefix==='hero_dodge'?'hero':'boss'][entry.attempt_index]
                      ||Math.abs(attemptByActor[prefix==='hero_dodge'?'hero':'boss'][entry.attempt_index].t_ms-entry.t_ms)>50
                      ||(attemptByActor[prefix==='hero_dodge'?'hero':'boss'][entry.attempt_index].outcome==='dodge')!==entry.dodged
                      ||entry.rng_draw_count!==draw+1||entry.rng_state!==String(state)
                      ||entry.dodged!==(state/4294967296<entry.rate))
                        return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DODGE_RNG_TRACE']};
                    lastDodgeTime=entry.t_ms;
                }
                if(stated!==String(state))
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DODGE_RNG_TRACE']};
            }
            const hpTrace=report.hero_hp_trace;
            if(!Number.isSafeInteger(report.player_hp_end)
              ||!Array.isArray(hpTrace)||hpTrace.length<1||hpTrace.length>1024)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_HERO_HP_TRACE']};
            let hpTime=-1;
            for(const point of hpTrace){
                if(!point||typeof point!=='object'||Array.isArray(point)
                  ||!Number.isSafeInteger(point.t_ms)||point.t_ms<hpTime||point.t_ms>report.elapsed_ms
                  ||!Number.isSafeInteger(point.hp)||point.hp<0
                  ||!Number.isSafeInteger(point.max_hp)||point.max_hp<1||point.hp>point.max_hp)
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_HERO_HP_TRACE']};
                hpTime=point.t_ms;
            }
            const initialHeroHp=Math.round(Number(snapshot?.arena_build?.attributes?.hp));
            if((Number.isSafeInteger(initialHeroHp)&&initialHeroHp>0
                &&(hpTrace[0].hp!==initialHeroHp||hpTrace[0].max_hp!==initialHeroHp))
              ||hpTrace[0].t_ms!==0||hpTrace[0].hp<1
              ||hpTrace[hpTrace.length-1].hp!==report.player_hp_end
              ||(report.result==='loss'&&report.player_hp_end!==0))
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_HERO_HP_TRACE']};
            const bossHits=report.boss_hit_trace;
            if(!Array.isArray(bossHits)||bossHits.length>1024)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_HIT_TRACE']};
            let hitTime=-1,critCount=0,critState=thienDaoRngInitial(report.boss_rng_seed,0x85ebca6b);
            const usedHeroAttemptIndices:{[index:number]:boolean}={};
            for(const hit of bossHits){
                if(!hit||typeof hit!=='object'||Array.isArray(hit)
                  ||!Number.isSafeInteger(hit.t_ms)||hit.t_ms<hitTime||hit.t_ms>report.elapsed_ms
                  ||typeof hit.damage_kind!=='string'||!/^[-a-zA-Z0-9_]{1,80}$/.test(hit.damage_kind)
                  ||!Number.isSafeInteger(hit.pre_local_hp)||hit.pre_local_hp<0
                  ||!Number.isSafeInteger(hit.post_local_hp)||hit.post_local_hp<0
                  ||typeof hit.critical!=='boolean'
                  ||!Number.isSafeInteger(hit.crit_rng_draw_count)
                  ||hit.crit_rng_draw_count<critCount||hit.crit_rng_draw_count>10000
                  ||typeof hit.crit_rng_state!=='string'||!(/^[0-9]{1,10}$/.test(hit.crit_rng_state))
                  ||Number(hit.crit_rng_state)>0xffffffff)
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_HIT_TRACE']};
                while(critCount<hit.crit_rng_draw_count){
                    critState=thienDaoRngNext(critState);
                    critCount++;
                }
                if(hit.crit_rng_state!==String(critState))
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_CRIT_TRACE']};
                if(hit.post_local_hp!==hit.pre_local_hp
                  &&!hpTrace.some((point:any)=>point.hp===hit.post_local_hp
                    &&Math.abs(point.t_ms-hit.t_ms)<=50))
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BOSS_HIT_TRACE']};
                const matchingAttempt=Object.values(attemptByActor.hero).find((attempt:any)=>
                    attempt.attacker==='boss'&&attempt.outcome==='resolved'
                    &&attempt.pre_hp===hit.pre_local_hp&&attempt.post_hp===hit.post_local_hp
                    &&Math.abs(attempt.t_ms-hit.t_ms)<=50&&!usedHeroAttemptIndices[attempt.attempt_index]);
                if(!matchingAttempt)
                    return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DAMAGE_ATTEMPT_TRACE']};
                usedHeroAttemptIndices[(matchingAttempt as any).attempt_index]=true;
                hitTime=hit.t_ms;
            }
        }
    }
    const buildAttrs=snapshot?.arena_build?.attributes||null;
    const bossAttrs=snapshot?.boss_attributes||null;
    const hasEnvelope=Boolean(snapshot&&buildAttrs&&bossAttrs);
    const enrage=combat.enrage||{};
    const enrageStartMs=Number(enrage.starts_after_seconds??240)*1000;
    const rampMs=Math.max(1000,Number(enrage.ramp_interval_seconds??15)*1000);
    const stepBps=Math.max(0,Number(enrage.resistance_per_step_bps??500));
    const maxEnrageBps=Math.max(0,Number(enrage.max_resistance_bps??5000));
    const s5=(Array.isArray(combat.skills)?combat.skills:[]).find((s:any)=>s&&s.slot==='s5')||{};
    const s5BasePdr=Math.max(0,Number(s5.base_damage_resistance_bps||0))/10000;
    const thanLuanPdr=Math.max(0,Number(combat.than_luan?.stats?.persistent_damage_reduction||0));
    const heroAtk=hasEnvelope?Math.max(1,Number(buildAttrs.atk||1)):0;
    const critMult=hasEnvelope?Math.max(2.0,1.0+Number(buildAttrs.crit_damage||1.5)):2.0;
    const bossDef=hasEnvelope?Math.max(0,Number(bossAttrs.def||0)):0;
    const defMit=500/(500+bossDef*0.25);
    let total=0,lastTime=-1;
    let openingReplayMismatch=false;
    let heroRngState=report.schema_version===3?thienDaoRngInitial(report.boss_rng_seed,0x9e3779b9):0;
    let heroRngDrawCount=0;
    const basicInputs=report.schema_version>=2?inputTrace.filter((entry:any)=>entry.kind==='basic'):[];
    const usedBasicIndices:{[index:string]:boolean}={};
    const usedBossAttemptIndices:{[index:number]:boolean}={};
    let expectedBossHp=hasEnvelope?Math.round(Number(bossAttrs.hp)):null;
    if(expectedBossHp!==null&&(!Number.isSafeInteger(expectedBossHp)||expectedBossHp<=0))
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_REPORT_SCHEMA']};
    let totalCeiling=0;
    const domainId=typeof build?.domain_snapshot?.domain_id==='string'?build.domain_snapshot.domain_id:'';
    for(const event of report.events){
        if(!event||typeof event!=='object'||Array.isArray(event)||event.actor!=='hero'||event.target!=='boss'
          ||!Number.isSafeInteger(event.t_ms)||event.t_ms<lastTime||event.t_ms>report.elapsed_ms
          ||!Number.isSafeInteger(event.damage)||event.damage<=0
          ||!Number.isSafeInteger(event.pre_local_hp)||!Number.isSafeInteger(event.post_local_hp)
          ||event.pre_local_hp<=0||event.post_local_hp<0
          ||event.pre_local_hp-event.post_local_hp!==event.damage
          ||(expectedBossHp!==null&&event.pre_local_hp!==expectedBossHp)
          ||typeof event.action_id!=='string'||!/^[a-zA-Z0-9_]{1,80}$/.test(event.action_id)
          ||(heroPool.length>0&&event.action_id!=='basic'&&event.action_id!==domainId&&!heroPool.includes(event.action_id)
            &&!frozenTalismanSkills.includes(event.action_id))) {
            return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_REPORT_SCHEMA']};
        }
        if(report.schema_version>=2&&event.action_id==='basic'){
            const input=basicInputs[event.basic_index-1];
            if(!Number.isSafeInteger(event.basic_index)||event.basic_index<1
              ||!input||input.basic_index!==event.basic_index
              ||Math.abs(input.t_ms-event.t_ms)>50||usedBasicIndices[event.basic_index])
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_BASIC_ATTACK_TRACE']};
            usedBasicIndices[event.basic_index]=true;
        }
        if(report.schema_version===3){
            const matchingAttempt=Object.values(attemptByActor.boss).find((attempt:any)=>
                attempt.attacker==='hero'&&attempt.outcome==='resolved'
                &&attempt.pre_hp===event.pre_local_hp&&attempt.post_hp===event.post_local_hp
                &&Math.abs(attempt.t_ms-event.t_ms)<=50&&!usedBossAttemptIndices[attempt.attempt_index]);
            if(!matchingAttempt)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_DAMAGE_ATTEMPT_TRACE']};
            usedBossAttemptIndices[(matchingAttempt as any).attempt_index]=true;
            if(typeof event.critical!=='boolean'
              ||!Number.isSafeInteger(event.crit_rng_draw_count)
              ||event.crit_rng_draw_count<=heroRngDrawCount||event.crit_rng_draw_count>10000
              ||typeof event.crit_rng_state!=='string'
              ||!(/^[0-9]{1,10}$/.test(event.crit_rng_state))
              ||Number(event.crit_rng_state)>0xffffffff)
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_HERO_CRIT_TRACE']};
            while(heroRngDrawCount<event.crit_rng_draw_count){
                heroRngState=thienDaoRngNext(heroRngState);
                heroRngDrawCount++;
            }
            if(event.crit_rng_state!==String(heroRngState))
                return {verdict:'rejected',validatedDamage:0,reasonCodes:['INVALID_HERO_CRIT_TRACE']};
            if(hasEnvelope&&event.action_id==='basic'&&event.basic_index===1
              &&event.crit_rng_draw_count===1&&event.t_ms<450
              &&!inputTrace.some((entry:any)=>entry.kind==='cast'&&entry.t_ms<=event.t_ms)){
                const openingPdr=Math.min(0.95,thanLuanPdr+s5BasePdr);
                const opening=thienDaoDamageCore({raw_damage:Number(buildAttrs.atk)*thienDaoFrozenBasicDamageMultiplier(snapshot.arena_build),
                    attack_element:'neutral'},buildAttrs,
                    {...bossAttrs,persistent_damage_reduction:openingPdr},
                    {},{},snapshot?.element_combat_rules||{},31,heroRngState/4294967296);
                if(opening.error||event.critical!==opening.critical
                  ||event.post_local_hp!==Math.round(event.pre_local_hp-opening.damage))
                    openingReplayMismatch=true;
            }
        }
        expectedBossHp=event.post_local_hp;
        if(hasEnvelope){
            const steps=event.t_ms>enrageStartMs?Math.floor((event.t_ms-enrageStartMs)/rampMs):0;
            // New unified 180s boss enrage ramps ATK + CC resist (no PDR); keep PDR only for legacy 90s seasons.
            const enragePdr=enrageStartMs>=180000?0:Math.min(maxEnrageBps,steps*stepBps)/10000;
            const totalPdr=Math.min(0.95,thanLuanPdr+s5BasePdr+enragePdr);
            const singleHitCeiling=Math.ceil(heroAtk*35.0*critMult*2.5*defMit*(1.0-totalPdr))+100;
            if(event.damage>singleHitCeiling){
                return {verdict:'flagged',validatedDamage:0,reasonCodes:['DAMAGE_ENVELOPE_EXCEEDED']};
            }
            totalCeiling+=singleHitCeiling;
        }
        total+=event.damage;
        lastTime=event.t_ms;
        if(!Number.isSafeInteger(total))return {verdict:'rejected',validatedDamage:0,reasonCodes:['CLAIMED_DAMAGE_MISMATCH']};
    }
    if(total!==report.claimed_damage){
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['CLAIMED_DAMAGE_MISMATCH']};
    }
    if(report.boss_hp_end!==undefined&&expectedBossHp!==null&&report.boss_hp_end!==expectedBossHp)
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['BOSS_HP_MISMATCH']};
    if(report.result==='win'&&report.boss_hp_end!==0)
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['BOSS_HP_MISMATCH']};
    if(report.claimed_damage===0){
        return {verdict:'rejected',validatedDamage:0,reasonCodes:['ZERO_DAMAGE']};
    }
    if(hasEnvelope){
        const elapsedSec=Math.max(1,report.elapsed_ms/1000);
        const dpsCeiling=Math.ceil(heroAtk*22.0*critMult*2.5*defMit*(1.0-Math.min(0.95,thanLuanPdr+s5BasePdr))*elapsedSec)+5000;
        if(report.claimed_damage>Math.max(totalCeiling,dpsCeiling)){
            return {verdict:'flagged',validatedDamage:0,reasonCodes:['DAMAGE_ENVELOPE_EXCEEDED']};
        }
    }
    return {verdict:'flagged',validatedDamage:0,
        reasonCodes:[openingReplayMismatch?'OPENING_REPLAY_MISMATCH':'REPLAY_PENDING']};
}

function hydrateThienDaoSnapshot(nk:nkruntime.Nakama,rawSnap:any):any {
    if(!rawSnap||typeof rawSnap!=='object'||Number(rawSnap.snapshot_version)!==2||!rawSnap.release_id)return rawSnap;
    const relId=String(rawSnap.release_id);
    const out:any=Object.assign({},rawSnap);
    try{
        if(!out.rules||!out.boss_combat){
            const tdBlob=c401LoadEntityBlob(nk,relId,'thien_dao_boss','active').payload as any;
            if(!out.rules&&tdBlob)out.rules=tdBlob;
            if(!out.boss_combat&&tdBlob&&tdBlob.boss_combat)out.boss_combat=tdBlob.boss_combat;
        }
        const heroId=String(out.hero_id||'');
        if(heroId&&(!out.hero_definition||!out.hero_skills)){
            const heroBlob=c401LoadEntityBlob(nk,relId,'hero',heroId).payload as any;
            const heroDef=heroBlob?.definition||null;
            if(heroDef&&!out.hero_definition)out.hero_definition=heroDef;
            if(heroDef&&!out.hero_skills){
                const pool=Array.isArray(heroDef.skill_pool)?heroDef.skill_pool.slice():[];
                if(heroDef.auto_basic_attack&&pool.indexOf('hero_basic_attack')<0)pool.push('hero_basic_attack');
                const skillMap=c401LoadEntitiesByKind(nk,relId,'hero_skill',pool);
                out.hero_skills=pool.map((id:string)=>skillMap[id]).filter(Boolean);
            }
        }
        if(out.arena_build&&typeof out.arena_build==='object'&&!Array.isArray(out.arena_build.draft_catalog)&&heroId){
            let supports:any[]=[];
            try{
                const towerBlob=c401LoadEntityBlob(nk,relId,'tower_floor','active').payload as any;
                if(Array.isArray(towerBlob?.preparation?.supports))supports=towerBlob.preparation.supports;
            }catch(_e){}
            const heroLevel=Number(out.arena_build.hero_level||1);
            const combatLevel=Number(out.arena_build.combat_level||20);
            out.arena_build=Object.assign({},out.arena_build,{
                draft_catalog:typeof towerHeroDraftCatalog==='function'?towerHeroDraftCatalog(nk,heroId,heroLevel,supports,combatLevel):[],
            });
        }
        if(!out.item_definitions&&Array.isArray(out.equipped_items)&&out.equipped_items.length){
            const defs:any[]=[];
            for(const eq of out.equipped_items){
                const iid=String(eq?.item_id||'');
                if(!iid)continue;
                try{
                    const eqBlob=c401LoadEntityBlob(nk,relId,'talisman',iid).payload as any;
                    if(eqBlob?.definition)defs.push({id:iid,attributes:eqBlob.definition});
                }catch(_e){}
            }
            out.item_definitions=defs;
        }
    }catch(_hydrateErr){}
    return out;
}

const thienDaoFinish:nkruntime.RpcFunction=(ctx,logger,nk,payload)=>{
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const scope=characterContext(nk);
    if(!scope||req.server_id!==scope.serverId||req.generation!==scope.generation)
        return serverFailure('SERVER_SCOPE_REQUIRED',409,'Select an active server character');
    if(typeof req.fight_id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.fight_id)
      ||req.sequence!==1||typeof req.request_id!=='string'||req.request_id.length<8||req.request_id.length>128)
        return serverFailure('INVALID_REQUEST',400,'Invalid fight receipt');
    const report=req.report;
    if(!report||typeof report!=='object'||Array.isArray(report))
        return serverFailure('INVALID_REPORT',400,'Invalid combat report');
    const reportJson=JSON.stringify(report);
    if(unescape(encodeURIComponent(reportJson)).length>(report.schema_version===4?16384:240000)||reportJson.length===0)
        return serverFailure('INVALID_REPORT',400,'Combat report too large');
    try{
        const fights=nk.sqlQuery(`SELECT fight_id,snapshot,
          GREATEST(0,FLOOR(EXTRACT(EPOCH FROM clock_timestamp()-started_at)*1000))::bigint AS server_elapsed_ms
          FROM log_economy.thien_dao_fight
          WHERE fight_id=$1::uuid AND character_id=$2::uuid AND server_id=$3 AND generation=$4`,
          [req.fight_id,ctx.userId,scope.serverId,scope.generation]);
        if(!fights.length)return serverFailure('FIGHT_NOT_FOUND',404,'Fight unavailable');
        const hydratedSnap=hydrateThienDaoSnapshot(nk,parseJsonb(fights[0].snapshot));
        const fightForCheck=Object.assign({},fights[0],{snapshot:hydratedSnap});
        const check=verifyThienDaoFinishReport(fightForCheck,report);
        if(check.reasonCodes.includes('INVALID_REPORT_SCHEMA')||check.reasonCodes.includes('CLAIMED_DAMAGE_MISMATCH')
          ||check.reasonCodes.includes('BOSS_HP_MISMATCH')||check.reasonCodes.includes('INVALID_BOSS_SEED')
          ||check.reasonCodes.includes('INVALID_INPUT_TRACE')||check.reasonCodes.includes('INVALID_BOSS_CAST_TRACE')
          ||check.reasonCodes.includes('INVALID_BASIC_ATTACK_TRACE')||check.reasonCodes.includes('INVALID_BOSS_RNG_STATE')
          ||check.reasonCodes.includes('INVALID_HERO_CRIT_TRACE')||check.reasonCodes.includes('INVALID_HERO_HP_TRACE')
          ||check.reasonCodes.includes('INVALID_BOSS_HIT_TRACE')||check.reasonCodes.includes('INVALID_BOSS_CRIT_TRACE')
          ||check.reasonCodes.includes('INVALID_DODGE_RNG_TRACE')
          ||check.reasonCodes.includes('INVALID_DAMAGE_ATTEMPT_TRACE')
          ||check.reasonCodes.includes('INVALID_BASIC_RAW_DAMAGE')
          ||check.reasonCodes.includes('INVALID_TALISMAN_CAST_TRACE')
          ||(report.schema_version===4&&check.verdict==='rejected'&&check.reasonCodes[0]!=='ZERO_DAMAGE'
            &&check.reasonCodes[0]!=='ABANDONED'))
            return serverFailure('INVALID_REPORT',400,'Invalid combat report: '+check.reasonCodes[0]);
        const frozenSnapshot=report.schema_version===4?null:hydratedSnap;
        if(report.schema_version!==4&&report.result!=='abandon'&&Array.isArray(frozenSnapshot?.equipped_items)&&frozenSnapshot.equipped_items.length){
            const castRows=nk.sqlQuery(`SELECT cast_seq,skill_id FROM log_economy.thien_dao_talisman_cast
              WHERE fight_id=$1::uuid ORDER BY cast_seq`,[req.fight_id]);
            const talismanIds=(Array.isArray(frozenSnapshot.item_definitions)?frozenSnapshot.item_definitions:[])
                .map((entry:any)=>entry?.attributes?.skill_id).filter((id:any)=>typeof id==='string');
            const reportedCasts=(Array.isArray(report.input_trace)?report.input_trace:[])
                .filter((entry:any)=>Array.isArray(entry)&&entry[0]===1&&talismanIds.includes(entry[4]));
            if(castRows.length!==reportedCasts.length||castRows.some((row:any,index:number)=>
              Number(row.cast_seq)!==index+1||row.skill_id!==reportedCasts[index][4]))
                return serverFailure('INVALID_TALISMAN_CAST_TRACE',400,'Talisman cast ledger differs from report');
        }
        const reason=report.result==='abandon'?'ABANDONED':check.verdict==='flagged'?check.reasonCodes[0]
          :check.verdict==='rejected'?check.reasonCodes[0]:report.schema_version===4?'ENVELOPE_ACCEPTED':'REPLAY_PENDING';
        const verdict=report.result==='abandon'?'rejected':report.schema_version===4?check.verdict:'flagged';
        const rows=nk.sqlQuery(`SELECT public.thien_dao_commit_with_evidence($1::uuid,$2::uuid,$3::jsonb,$4,$5::bigint,ARRAY[$6]::text[]) AS result`,
          [req.fight_id,ctx.userId,reportJson,verdict,verdict==='accepted'?check.validatedDamage:0,reason]);
        if(!rows.length)throw Error('COMMIT_RESULT_MISSING');
        const result=parseJsonb(rows[0].result);
        if(result?.success===true&&result.verdict==='accepted'
          &&(report.result==='win'||report.result==='loss')){
            const frozen=hydratedSnap;
            if(frozen?.rules?.challenge_rewards){
                try{
                    const grant=thienDaoGrantChallengeReward(ctx,nk,req.fight_id,report.result,frozen);
                    result.challenge_reward=grant;
                }catch(error){
                    logger.warn(JSON.stringify({event:'thien_dao.reward_pending',fight_id:req.fight_id,reason:String(error)}));
                    return serverFailure('BOSS_REWARD_PENDING',503,'Fight settled; retry to receive reward');
                }
            }
        }
        return JSON.stringify(result);
    }catch(error){
        if(String(error).indexOf('BOSS_TALISMAN_LEDGER_CONFLICT')>=0)
            return serverFailure('INVALID_TALISMAN_CAST_TRACE',400,'Talisman cast ledger differs from report');
        if(String(error).indexOf('BOSS_REPORT_CONFLICT')>=0)
            return serverFailure('REPORT_CONFLICT',409,'Fight already has a different report');
        logger.warn(JSON.stringify({event:'thien_dao.finish_unavailable',reason:String(error)}));
        return serverFailure('BOSS_FINISH_UNAVAILABLE',503,'Boss receipt unavailable');
    }
};

function thienDaoGrantChallengeReward(ctx:nkruntime.Context,nk:nkruntime.Nakama,
  fightId:string,outcome:'win'|'loss',snapshot:any):any {
    const config=snapshot?.rules?.challenge_rewards,rule=config?.[outcome];
    const basis=Number(snapshot?.rules?.eligibility?.ascension_exp_required);
    const fragments=config?.talisman_fragment_pool,stones=config?.element_stone_pool;
    if(config?.exp_basis!=='ascension_exp_required'||!Number.isSafeInteger(basis)||basis<1
      ||!rule||!Number.isSafeInteger(rule.exp_bps)||rule.exp_bps<1||rule.exp_bps>10000
      ||!Array.isArray(fragments)||fragments.length!==5||!Array.isArray(stones)||stones.length!==5
      ||!Number.isSafeInteger(rule.talisman_fragment_quantity?.min)
      ||!Number.isSafeInteger(rule.talisman_fragment_quantity?.max)
      ||rule.talisman_fragment_quantity.min<1||rule.talisman_fragment_quantity.max<rule.talisman_fragment_quantity.min
      ||rule.talisman_fragment_quantity.max>100||!Number.isSafeInteger(rule.element_stone_quantity)
      ||!Number.isSafeInteger(rule.heavenly_crystal_quantity)||!Number.isSafeInteger(rule.law_fragment_quantity))
        throw Error('BOSS_REWARD_CONFIG_INVALID');
    const hashRows=nk.sqlQuery("SELECT encode(sha256(convert_to($1,'UTF8')),'hex') AS hash",[fightId+':challenge_reward']);
    const hash=String(hashRows[0]?.hash||'');
    if(!/^[0-9a-f]{64}$/.test(hash))throw Error('BOSS_REWARD_RANDOM_UNAVAILABLE');
    const pick=(start:number,length:number)=>parseInt(hash.slice(start,start+12),16)%length;
    const fragmentId=fragments[pick(0,fragments.length)];
    const stoneId=stones[pick(12,stones.length)];
    const quantity=rule.talisman_fragment_quantity.min
      +pick(24,rule.talisman_fragment_quantity.max-rule.talisman_fragment_quantity.min+1);
    const exp=Math.round(basis*rule.exp_bps/10000);
    const items=[{item_id:fragmentId,quantity},{item_id:stoneId,quantity:rule.element_stone_quantity},
      {item_id:config.heavenly_crystal_item_id,quantity:rule.heavenly_crystal_quantity},
      {item_id:config.law_fragment_item_id,quantity:rule.law_fragment_quantity}];
    if(typeof config.domain_stone_item_id==='string'&&config.domain_stone_item_id&&Number.isSafeInteger(rule.domain_stone_quantity)&&rule.domain_stone_quantity>0)
      items.push({item_id:config.domain_stone_item_id,quantity:rule.domain_stone_quantity});
    const command={fight_id:fightId,outcome,exp,items};
    const requestId='tdr_'+fightId.replace(/-/g,'');
    const operation=economyProfileBegin(ctx,nk,'thien_dao_reward',JSON.stringify({request_id:requestId}),command);
    if(!operation)throw Error('BOSS_REWARD_LEDGER_REQUIRED');
    if(operation.prior!==null)return JSON.parse(operation.prior).reward;
    const rows=nk.storageRead([{collection:'player_profiles',key:'main',userId:ctx.userId},
      {collection:'player_inventory',key:'items',userId:ctx.userId}]);
    const profile=rows.find((entry:any)=>entry.collection==='player_profiles');
    const inventory=rows.find((entry:any)=>entry.collection==='player_inventory');
    if(!profile||!inventory||!Array.isArray(inventory.value.items))throw Error('BOSS_REWARD_PROFILE_UNAVAILABLE');
    for(const item of items)if(!serverGrantInventoryItem(nk,inventory.value.items,item.item_id,item.quantity))
      throw Error('BOSS_REWARD_ITEM_INVALID');
    progressionApplyUser(nk,profile.value,exp);
    progressionReconcileLevelUnlocks(nk,profile.value);
    const reward={exp,items,outcome,fight_id:fightId};
    const committed=economyProfileCommit(ctx,nk,operation,profile.version,profile.value,
      {success:true,reward},[{collection:'player_inventory',key:'items',expected_version:inventory.version,value:inventory.value}]);
    const receipt=JSON.parse(committed);
    if(receipt?.success!==true||!receipt.reward)throw Error('BOSS_REWARD_COMMIT_FAILED');
    return receipt.reward;
}

function thienDaoRecoverChallengeRewards(ctx:nkruntime.Context,nk:nkruntime.Nakama,
  serverId:string,generation:number,seasonId:string):void {
    if(ctx.env?.LOG_ECONOMY_ENABLED!=='true')return;
    const scope=serverId+':g'+generation;
    const rows=nk.sqlQuery(`SELECT f.fight_id::text AS fight_id,f.snapshot,
      r.report->>'result' AS outcome
      FROM log_economy.thien_dao_fight f
      JOIN log_economy.thien_dao_damage_receipt r ON r.fight_id=f.fight_id AND r.sequence=1
      WHERE f.character_id=$1::uuid AND f.server_id=$2 AND f.generation=$3 AND f.season_id=$4
        AND f.status='settled' AND r.verdict='accepted'
        AND r.report->>'result' IN ('win','loss')
        AND f.snapshot->'rules' ? 'challenge_rewards'
        AND NOT EXISTS (SELECT 1 FROM log_economy.resource_operation o
          WHERE o.operation_id='profile:'||encode(sha256(convert_to(
            jsonb_build_array($1::uuid,$5::text,'thien_dao_reward','tdr_'||replace(f.fight_id::text,'-',''))::text,
            'UTF8')),'hex'))
      ORDER BY f.settled_at ASC LIMIT 16`,[ctx.userId,serverId,generation,seasonId,scope]);
    for(const row of rows)thienDaoGrantChallengeReward(ctx,nk,row.fight_id,row.outcome,parseJsonb(row.snapshot));
    if(rows.length===16)throw Error('BOSS_REWARD_MORE_PENDING');
}

const THIEN_DAO_STREAM_MODE=123;
const THIEN_DAO_ANNOUNCEMENT_MODE=124;
let c308RulesCache:{rules:any;expiresAt:number}|null=null;
const c308BossCache:Record<string,{boss:any;expiresAt:number}>={};
function c308CompareVersion(a:string,b:string):number {
    const na=String(a||'0').replace(/^0+/,'')||'0';
    const nb=String(b||'0').replace(/^0+/,'')||'0';
    if(na.length!==nb.length)return na.length>nb.length?1:-1;
    return na===nb?0:(na>nb?1:-1);
}
function thienDaoRulesCached(nk:nkruntime.Nakama):any {
    const now=Date.now();
    if(c308RulesCache&&now<c308RulesCache.expiresAt)return c308RulesCache.rules;
    const rules=thienDaoRules(nk);
    c308RulesCache={rules,expiresAt:now+1500};
    return rules;
}
function thienDaoBossSnapshotCached(nk:nkruntime.Nakama,serverId:string,generation:number,seasonId:string):any {
    const now=Date.now(),key=serverId+':'+generation+':'+seasonId;
    const hit=c308BossCache[key];
    if(hit&&now<hit.expiresAt)return hit.boss;
    const rows=nk.sqlQuery(`SELECT boss_id,status,hp::text AS hp,
      (CASE WHEN status='active' THEN LEAST(max_hp::numeric,
        hp::numeric+regen_hp_per_second::numeric*GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (clock_timestamp()-last_regen_at)))))
        ELSE hp::numeric END)::bigint::text AS effective_hp,
      max_hp::text AS max_hp,
      regen_hp_per_second::text AS regen_hp_per_second,hp_version::text AS hp_version,
      config_version::text AS config_version,last_regen_at,passed_at
      FROM thien_dao_boss_instances WHERE server_id=$1 AND generation=$2 AND season_id=$3`,
      [serverId,generation,seasonId]);
    const boss=rows.length?rows[0]:null;
    c308BossCache[key]={boss,expiresAt:now+500};
    return boss;
}
function thienDaoStream(serverId:string,generation:number,seasonId:string):nkruntime.Stream {
    return {mode:THIEN_DAO_STREAM_MODE,label:'c308:'+serverId+':g'+generation+':'+seasonId};
}
function thienDaoAnnouncementStream(serverId:string,generation:number):nkruntime.Stream {
    return {mode:THIEN_DAO_ANNOUNCEMENT_MODE,label:'c308_announce:'+serverId+':g'+generation};
}
const thienDaoAnnouncementSubscribe:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    if(!ctx.sessionId)return serverFailure('SOCKET_REQUIRED',409,'Connect the realtime socket first');
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const scope=characterContext(nk);
    if(!scope||req.server_id!==scope.serverId||req.generation!==scope.generation)
        return serverFailure('SERVER_SCOPE_REQUIRED',409,'Select an active server character');
    try{
        nk.streamUserJoin(ctx.userId,ctx.sessionId,
          thienDaoAnnouncementStream(scope.serverId,scope.generation),true,false,
          String((ctx.vars||{}).login_generation||''));
        return JSON.stringify({success:true,server_id:scope.serverId,generation:scope.generation});
    }catch(_e){return serverFailure('STREAM_UNAVAILABLE',503,'Announcements unavailable');}
};
const thienDaoAnnouncementUnsubscribe:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    if(!ctx.userId||!ctx.sessionId)return serverFailure('SOCKET_REQUIRED',409,'Connect the realtime socket first');
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
      ||!Number.isSafeInteger(req.generation)||req.generation<1)
      return serverFailure('INVALID_REQUEST',400,'Invalid announcement scope');
    try{nk.streamUserLeave(ctx.userId,ctx.sessionId,
      thienDaoAnnouncementStream(req.server_id,req.generation));return JSON.stringify({success:true});}
    catch(_e){return serverFailure('STREAM_UNAVAILABLE',503,'Announcements unavailable');}
};
const thienDaoSubscribe:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    if(!ctx.sessionId)return serverFailure('SOCKET_REQUIRED',409,'Connect the realtime socket first');
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const scope=characterContext(nk);
    if(!scope||req.server_id!==scope.serverId||req.generation!==scope.generation)
        return serverFailure('SERVER_SCOPE_REQUIRED',409,'Select an active server character');
    let rules:any;try{rules=thienDaoRulesCached(nk);}catch(_e){return serverFailure('BOSS_CONFIG_UNAVAILABLE',503,'Boss configuration unavailable');}
    let boss:any;
    try{boss=thienDaoBossSnapshotCached(nk,scope.serverId,scope.generation,rules.season_id);}
    catch(_e){return serverFailure('BOSS_SCHEMA_UNAVAILABLE',503,'Boss schema unavailable');}
    const stream=thienDaoStream(scope.serverId,scope.generation,rules.season_id);
    try {
        const loginGen=String((ctx.vars||{}).login_generation||'');
        nk.streamUserJoin(ctx.userId,ctx.sessionId,stream,true,false,loginGen);
        return JSON.stringify({
            success:true,
            stream,
            snapshot:{
                success:true,
                server_id:scope.serverId,
                generation:scope.generation,
                season_id:rules.season_id,
                boss,
                combat_ready:ctx.env?.THIEN_DAO_COMBAT_READY!=='false'
            }
        });
    } catch(_e) {return serverFailure('STREAM_UNAVAILABLE',503,'Boss updates unavailable');}
};
const thienDaoUnsubscribe:nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    if(!ctx.userId||!ctx.sessionId)return serverFailure('SOCKET_REQUIRED',409,'Connect the realtime socket first');
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    if(typeof req.server_id!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id)
      ||!Number.isSafeInteger(req.generation)||req.generation<1
      ||typeof req.season_id!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(req.season_id))
      return serverFailure('INVALID_REQUEST',400,'Invalid boss stream scope');
    try {
        nk.streamUserLeave(ctx.userId,ctx.sessionId,thienDaoStream(req.server_id,req.generation,req.season_id));
        return JSON.stringify({success:true});
    } catch(_e) {return serverFailure('STREAM_UNAVAILABLE',503,'Boss stream unavailable');}
};

function evictStaleThienDaoStreamSessions(nk:nkruntime.Nakama,logger:nkruntime.Logger,stream:nkruntime.Stream):void {
    if(typeof (nk as any).streamUserList!=='function')return;
    let presences:any[]=[];
    try{presences=(nk as any).streamUserList(stream,true,true)||[];}
    catch(_e){return;}
    if(!Array.isArray(presences)||!presences.length)return;
    const candidates:{userId:string;sessionId:string;status:string}[]=[];
    const seenUsers:{[userId:string]:boolean}={};
    const userIds:string[]=[];
    for(const p of presences){
        const userId=String(p?.userId||'');
        const sessionId=String(p?.sessionId||'');
        const status=String(p?.status||'');
        if(!status||!sessionId||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId))continue;
        candidates.push({userId,sessionId,status});
        if(!seenUsers[userId]){seenUsers[userId]=true;userIds.push(userId);}
    }
    if(!candidates.length)return;
    const genByUser:{[userId:string]:string}={};
    try{
        for(let offset=0;offset<userIds.length;offset+=200){
            const chunk=userIds.slice(offset,offset+200);
            const rows=nk.sqlQuery('SELECT user_id::text AS user_id,generation::text AS generation FROM player_login_sessions WHERE user_id = ANY($1::uuid[])',[chunk]);
            for(const row of rows){
                if(row&&row.user_id)genByUser[String(row.user_id)]=String(row.generation||'');
            }
        }
    }catch(_e){return;}
    for(const candidate of candidates){
        const dbGen=genByUser[candidate.userId];
        if(dbGen&&candidate.status!==dbGen){
            try{nk.streamUserLeave(candidate.userId,candidate.sessionId,stream);}catch(e){logger.warn('C308 stale stream leave failed: %s',String(e));}
            if(typeof (nk as any).sessionDisconnect==='function'){
                try{(nk as any).sessionDisconnect(candidate.sessionId);}catch(e){logger.warn('C308 stale session disconnect failed: %s',String(e));}
            }
        }
    }
}

function thienDaoStreamDispatch(nk:nkruntime.Nakama,logger:nkruntime.Logger,state:any):void {
    const base=`SELECT d.server_id,d.generation,d.season_id,d.has_pending,
      e.hp_version::TEXT AS hp_version,e.event_type,e.payload
      FROM log_economy.thien_dao_stream_delivery d
      JOIN LATERAL (
        SELECT o.hp_version,o.event_type,o.payload
        FROM log_economy.thien_dao_outbox o
        WHERE o.server_id=d.server_id AND o.generation=d.generation AND o.season_id=d.season_id
        ORDER BY o.hp_version DESC,o.created_at DESC
        LIMIT 1
      ) e ON TRUE`;
    const activeRows=nk.sqlQuery(base+` WHERE d.has_pending OR d.last_sent_at >= clock_timestamp()-interval '5 seconds'`,[]);
    let sweepRows:any[]=[];
    let sweepRan=false;
    const now=Date.now();
    if(!state.nextReconcileAt||now>=state.nextReconcileAt){
        sweepRan=true;
        const cursor=state.reconcileCursor;
        sweepRows=nk.sqlQuery(base+` WHERE ($1::text IS NULL OR
          (d.server_id,d.generation,d.season_id)>($1::text,$2::integer,$3::text))
          ORDER BY d.server_id,d.generation,d.season_id LIMIT 100`,
          [cursor?.serverId||null,cursor?.generation||null,cursor?.seasonId||null]);
        state.reconcileCursor=sweepRows.length===100?{
            serverId:sweepRows[99].server_id,generation:Number(sweepRows[99].generation),
            seasonId:sweepRows[99].season_id}:null;
        state.nextReconcileAt=now+3000;
    }
    const seen:{[key:string]:boolean}={};
    const rows:any[]=[];
    for(const row of activeRows.concat(sweepRows)){
        const key=row.server_id+':'+row.generation+':'+row.season_id;
        if(!seen[key]){seen[key]=true;rows.push(row);}
    }
    if(!state.lastSentByScope)state.lastSentByScope={};
    let anyPending=false;
    const shouldEvict=!state.nextEvictAt||now>=state.nextEvictAt;
    if(shouldEvict)state.nextEvictAt=now+3000;
    for(const row of rows){
        const key=row.server_id+':'+row.generation+':'+row.season_id;
        const hasPending=row.has_pending===true||row.has_pending==='t';
        if(hasPending)anyPending=true;
        const versionStr=String(row.hp_version||'0');
        const stream=thienDaoStream(row.server_id,Number(row.generation),row.season_id);
        const hasLocalSubs=typeof (nk as any).streamCount!=='function'||(nk as any).streamCount(stream)>0;
        if(shouldEvict&&hasLocalSubs)evictStaleThienDaoStreamSessions(nk,logger,stream);
        if(!state.bootstrapped&&!hasPending&&!(key in state.lastSentByScope)){
            state.lastSentByScope[key]=versionStr;
            continue;
        }
        const prev=state.lastSentByScope[key]||'0';
        if(c308CompareVersion(versionStr,prev)>0){
            const parsedPayload=parseJsonb(row.payload);
            if(!parsedPayload||typeof parsedPayload!=='object'){
                state.lastSentByScope[key]=versionStr;
                continue;
            }
            const payload=Object.assign({},parsedPayload,{
                server_id:row.server_id,generation:Number(row.generation),season_id:row.season_id,
                hp_version:versionStr,event_type:row.event_type
            });
            try{
                if(hasLocalSubs)nk.streamSend(stream,JSON.stringify(payload),undefined,true);
                state.lastSentByScope[key]=versionStr;
            }catch(e){logger.warn('C308 boss stream send failed: %s',String(e));}
        }
    }
    if(!state.bootstrapped&&sweepRan&&state.reconcileCursor===null)state.bootstrapped=true;
    if(!anyPending)return;
    const token=nk.uuidv4();
    const claimed=nk.sqlQuery('SELECT event FROM log_economy.thien_dao_stream_claim($1::uuid,20) AS event',[token]);
    const ack:any[]=[];
    for(const row of claimed){
        const event=parseJsonb(row.event);
        if(!event||!event.payload)continue;
        ack.push({server_id:event.server_id,generation:event.generation,
            season_id:event.season_id,hp_version:event.hp_version});
    }
    if(ack.length){
        const result=nk.sqlQuery('SELECT log_economy.thien_dao_stream_ack($1::uuid,$2::jsonb) AS count',
            [token,JSON.stringify(ack)]);
        if(Number(result[0]?.count)!==ack.length)
            logger.warn('C308 boss stream ack mismatch: sent=%s acked=%s',ack.length,result[0]?.count);
    }
}

function thienDaoWorkerInit(_ctx:any,_logger:any,_nk:any,_params:any):any {
    return {state:{errors:0,reconcileCursor:null,nextReconcileAt:0,nextEvictAt:0,bootstrapped:false,lastSentByScope:{}},tickRate:2,label:'c308_outbox'};
}
function thienDaoWorkerJoinAttempt(_ctx:any,_logger:any,_nk:any,_dispatcher:any,_tick:any,state:any):any {
    return {state,accept:false,rejectMessage:'Internal worker'};
}
function thienDaoWorkerJoin(_ctx:any,_logger:any,_nk:any,_dispatcher:any,_tick:any,state:any):any {return {state};}
function thienDaoWorkerLeave(_ctx:any,_logger:any,_nk:any,_dispatcher:any,_tick:any,state:any):any {return {state};}
function thienDaoWorkerLoop(_ctx:any,logger:nkruntime.Logger,nk:nkruntime.Nakama,_dispatcher:any,tick:number,state:any):any {
    try{thienDaoStreamDispatch(nk,logger,state);state.errors=0;}
    catch(e){state.errors++;if(state.errors===1||tick%120===0)
        logger.warn('C308 boss stream dispatch unavailable: %s',String(e));}
    try{thienDaoAnnouncementDispatch(nk,logger);}catch(e){if(tick%120===0)
        logger.warn('C308 announcement dispatch unavailable: %s',String(e));}
    return {state};
}

function thienDaoAnnouncementDispatch(nk:nkruntime.Nakama,logger:nkruntime.Logger):void {
    const present=nk.sqlQuery("SELECT to_regclass('log_economy.thien_dao_announcement_outbox')::text AS name",[]);
    if(!present[0]?.name)return;
    const lease=nk.uuidv4();
    const claimed=nk.sqlQuery('SELECT event FROM log_economy.thien_dao_announcement_claim($1::uuid,20) AS event',[lease]);
    for(const row of claimed){
        const event=parseJsonb(row.event);
        if(!event||!event.event_id)continue;
        try{
            const age=Date.now()-Number(event.created_at_ms||0);
            if(age>=0&&age<=300000){
                const nameRows=nk.sqlQuery(`SELECT left(COALESCE(p.value->>'display_name','Đạo hữu'),80) AS display_name
                  FROM player_characters c LEFT JOIN storage p ON p.user_id=c.account_id
                    AND p.collection='player_profiles'
                    AND p.key=c.server_id||':g'||c.generation::text||':main'
                  WHERE c.account_id=$1::uuid AND c.server_id=$2 AND c.generation=$3 AND c.status='ready'`,
                  [event.character_id,event.server_id,event.generation]);
                const displayName=String(nameRows[0]?.display_name||'Đạo hữu').trim().slice(0,80);
                const stream=thienDaoAnnouncementStream(event.server_id,Number(event.generation));
                if(typeof (nk as any).streamCount!=='function'||(nk as any).streamCount(stream)>0){
                    evictStaleThienDaoStreamSessions(nk,logger,stream);
                    nk.streamSend(stream,JSON.stringify({type:event.event_type,event_id:event.event_id,
                      fight_id:event.fight_id,server_id:event.server_id,generation:Number(event.generation),
                      season_id:event.season_id,boss_id:'thien_dao_ha_gioi',display_name:displayName}),undefined,true);
                }
            }
            nk.sqlQuery('SELECT log_economy.thien_dao_announcement_ack($1::uuid,$2::uuid) AS ack',[lease,event.event_id]);
        }catch(error){logger.warn('C308 announcement retry: %s',String(error));}
    }
}
function thienDaoWorkerTerminate(_ctx:any,_logger:any,_nk:any,_dispatcher:any,_tick:any,state:any):any {return {state};}
function thienDaoWorkerSignal(_ctx:any,_logger:any,_nk:any,_dispatcher:any,_tick:any,state:any):any {return {state,data:''};}

function validatedServer(nk: nkruntime.Nakama, req: any): any {
    if (typeof req.server_id!=='string' || !/^[a-z][a-z0-9_]{0,31}$/.test(req.server_id))
        return {error:serverFailure('SERVER_REQUIRED',400,'Vui lòng chọn máy chủ.')};
    if (!Number.isSafeInteger(req.generation) || req.generation<1)
        return {error:JSON.stringify({success:false,code:409,reason:'GENERATION_MISMATCH',error_code:'SERVER_REVALIDATE_REQUIRED',message:'Vui lòng chọn lại máy chủ.'})};
    const rows=nk.sqlQuery(`SELECT server_id, display_name, status, generation, revision, allow_new_characters, opens_at<=NOW() AS has_opened FROM game_servers WHERE server_id=$1`,[req.server_id]);
    if (!rows.length || rows[0].status==='deleted') return {error:JSON.stringify({success:false,code:404,reason:'SERVER_NOT_FOUND',error_code:'SERVER_NOT_FOUND',message:'Máy chủ không tồn tại.'})};
    const server=rows[0];
    if (Number(server.generation)!==req.generation) return {error:JSON.stringify({success:false,code:409,reason:'GENERATION_MISMATCH',error_code:'SERVER_CHANGED',message:'Máy chủ đã thay đổi. Vui lòng chọn lại.'})};
    if (server.status!=='open' || !server.has_opened) return {error:JSON.stringify({success:false,code:409,reason:'SERVER_UNAVAILABLE',error_code:'SERVER_MAINTENANCE',message:'Máy chủ chưa mở hoặc đang bảo trì.'})};
    return server;
}

const listGameServers: nkruntime.RpcFunction=(ctx,_logger,nk)=>{
    if (!ctx.userId) return serverFailure('AUTH_REQUIRED',401,'Authentication required');
    if(!ctx.env || ctx.env.MULTI_SERVER_ENABLED!=='true') return JSON.stringify({success:true,server_mode:'legacy',servers:[],last_server_id:''});
    // The preferences row must survive even when there are no visible servers.
    const rows=nk.sqlQuery(`SELECT visible.*, pref.last_server_id AS preferred_server
      FROM (SELECT CASE WHEN count(*)=0 THEN '' ELSE max(last_server_id) END AS last_server_id
            FROM player_server_preferences WHERE account_id=$1::UUID) pref
      LEFT JOIN (SELECT s.server_id,s.display_name,s.status,s.generation,s.revision,
      EXTRACT(EPOCH FROM s.opens_at)*1000 AS opens_at_ms,EXTRACT(EPOCH FROM s.created_at)*1000 AS created_at_ms,s.allow_new_characters,
      (s.status='open' AND s.opens_at<=NOW()) AS available,
      COALESCE(c.status='ready' AND c.generation=s.generation,FALSE) AS has_character,
      CASE WHEN c.status='ready' AND c.generation=s.generation THEN p.value->>'display_name' END AS character_name,
      CASE WHEN c.status='ready' AND c.generation=s.generation THEN COALESCE((p.value->>'level')::INT,1) END AS character_level
      FROM game_servers s LEFT JOIN player_characters c ON c.server_id=s.server_id AND c.account_id=$1::UUID
      LEFT JOIN storage p ON p.user_id=c.account_id AND p.collection='player_profiles'
        AND p.key=s.server_id||':g'||s.generation||':main'
      WHERE s.status NOT IN ('deleted','provisioning','failed')) visible ON TRUE
      ORDER BY visible.created_at_ms DESC, visible.server_id DESC`,[ctx.userId]);
    const last_server_id=rows.length?rows[0].preferred_server:'';
    const servers=rows.filter(row=>row.server_id!=null).map(row=>{
        const {preferred_server,...server}=row;
        return server;
    });
    return JSON.stringify({success:true,server_mode:'multi',servers,last_server_id});
};

const listMyCharacters: nkruntime.RpcFunction=(ctx,_logger,nk)=>{
    if (!ctx.userId) return serverFailure('AUTH_REQUIRED',401,'Authentication required');
    return JSON.stringify({success:true,characters:nk.sqlQuery(`SELECT c.server_id,c.generation,c.status,c.created_at,c.last_entered_at,s.display_name
      FROM player_characters c JOIN game_servers s ON s.server_id=c.server_id WHERE c.account_id=$1::UUID AND s.status<>'deleted' ORDER BY c.created_at`,[ctx.userId])});
};

const enterGameServer: nkruntime.RpcFunction=(ctx,_logger,nk,payload)=>{
    if (!ctx.userId) return serverFailure('AUTH_REQUIRED',401,'Authentication required');
    let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
    const server=validatedServer(nk,req);if(server.error)return server.error;
    const chars=nk.sqlQuery(`SELECT status,generation FROM player_characters WHERE account_id=$1::UUID AND server_id=$2`,[ctx.userId,req.server_id]);
    if (!chars.length) return serverFailure('CHARACTER_NOT_FOUND',404,'Chưa có nhân vật trên máy chủ này.');
    if(chars[0].status!=='ready'||Number(chars[0].generation)!==req.generation)
        return serverFailure('CHARACTER_NOT_READY',409,'Nhân vật chưa sẵn sàng.');
    if(ctx.env&&ctx.env.MULTI_SERVER_ENABLED==='true')repairMultiLinkBoards(nk,ctx.userId,req.server_id,req.generation);
    nk.sqlExec(`UPDATE player_characters SET last_entered_at=NOW() WHERE account_id=$1::UUID AND server_id=$2 AND generation=$3`,[ctx.userId,req.server_id,req.generation]);
    nk.sqlExec(`INSERT INTO player_server_preferences(account_id,last_server_id) VALUES($1::UUID,$2)
      ON CONFLICT(account_id) DO UPDATE SET last_server_id=EXCLUDED.last_server_id`,[ctx.userId,req.server_id]);
    return JSON.stringify({success:true,server_id:server.server_id,generation:Number(server.generation),display_name:server.display_name,revision:Number(server.revision)});
};

const SERVER_READ_ONLY_RPCS = [
    'get_daily_pack_status', 'get_element_upgrade_state', 'get_talisman_upgrade_state',
    'get_monetization_status', 'get_leaderboard_records', 'get_player_avatars',
    'get_stage_plan', 'get_sweep_options', 'preview_sweep', 'get_than_luan_state',
    'get_meridian_state', 'get_hero_domain_state', 'get_trial_tower_status', 'get_ruins_status', 'thien_dao_status',
    'mail_summary', 'mail_list', 'daily_checkin_status', 'event_list',
    'get_weekly_leaderboard_rewards', 'get_game_config'
];

// No registry seed or legacy migration at startup. An operator must reconcile S1 first.
// This guard is activated explicitly when migration has completed; config always validates context.
function serverAdmissionRpc(id: string, handler: nkruntime.RpcFunction): nkruntime.RpcFunction {
    const accountOnly=['compliance_access','health_heartbeat','session_status','admin_exp_test_access','admin_test_access','account_password_status','setup_account_password','google_link_status',
      'prepare_google_link','confirm_google_link','save_compliance_profile','get_compliance_profile','seed_game_data','publish_config_release','resolve_purchase_order','iap_track_pending_purchase'];
    if (id==='gift_code_admin' || accountOnly.indexOf(id)>=0 || (id.indexOf('admin_server_')===0 || id.indexOf('admin_thien_dao_')===0 || id.indexOf('mail_admin_')===0) || id==='list_servers'||id==='list_my_characters'||id==='enter_server'||id==='thien_dao_unsubscribe'||id==='thien_dao_announcement_unsubscribe') return handler;
    const bootstrapHandler=handler;
    if(typeof economyAdmittedRpc==='function')handler=economyAdmittedRpc(id,handler);
    return (ctx,logger,nk,payload)=>{
        if(id==='admob_ssv_confirm'||id==='google_play_rtdn_confirm')return handler(ctx,logger,nk,payload);
        if (!ctx.userId) return handler(ctx,logger,nk,payload); // verifier authentication stays in account guard
        if (!ctx.env || ctx.env.MULTI_SERVER_ENABLED!=='true') return handler(ctx,logger,nk,payload);
        let req:any;try{req=serverRequest(payload);}catch(_e){return serverFailure('INVALID_REQUEST',400,'Invalid JSON');}
        const server=validatedServer(nk,req);if(server.error)return server.error;
        const context:GameServerContext={accountId:ctx.userId,serverId:req.server_id,generation:req.generation};
        if(id==='create_character') {
            try{return withServerRequest(nk,context,()=>bootstrapHandler(ctx,logger,nk,payload));}
            catch(error){if(String(error).indexOf('SERVER_REQUEST_FENCED')>=0)return serverFailure('SERVER_UNAVAILABLE',409,'Máy chủ đã ngừng nhận thao tác.');throw error;}
        }
        const chars=nk.sqlQuery('SELECT 1 FROM player_characters WHERE account_id=$1::UUID AND server_id=$2 AND generation=$3 AND status=\'ready\'',[ctx.userId,req.server_id,req.generation]);
        if(!chars.length)return serverFailure('CHARACTER_NOT_READY',409,'Nhân vật chưa sẵn sàng.');
        if(id==='confirm_rewarded_ad'||id==='consume_ad_gameplay_reward') {
            const sessions=nk.sqlQuery('SELECT target_server_id,target_generation FROM monetization_ad_rewards WHERE ad_session_id=$1 AND user_id=$2',[String(req.ad_session_id||''),ctx.userId]);
            if(!sessions.length||sessions[0].target_server_id!==context.serverId||Number(sessions[0].target_generation)!==context.generation)
                return serverFailure('AD_TARGET_MISMATCH',409,'Ad session belongs to another character');
        }
        const runtime=characterRuntime(nk,context);
        return handler(ctx,logger,runtime,payload);
    };
}

// C310 P6.1: NĐ 147 historical audit formatter — preserves original result untouched,
// records separate comparison result, and marks missing inputs rather than substituting V2.
function c310HistoricalAuditEntry(row: {
    source: 'match_session' | 'thien_dao_fight';
    record_id: string;
    formula_version?: number | null;
    speed_version?: number | null;
    catalog_version?: string | null;
    original_verdict?: string | null;
    original_result?: unknown;
    snapshot?: any;
}, comparison?: unknown): Record<string, unknown> {
    const fv = row.formula_version === 1 || row.formula_version === 2 ? row.formula_version : null;
    const sv = row.speed_version === 1 || row.speed_version === 2 ? row.speed_version : null;
    const snap = row.snapshot && typeof row.snapshot === 'object' ? row.snapshot : null;
    const hasInputs = Boolean(snap && (snap.hero_inputs || snap.hero_definition));
    const status = fv === null || !hasInputs ? 'missing_inputs' : (fv === 1 ? 'verified_v1' : 'verified_v2');
    return {
        export_schema: 'nd147_c310_v1',
        source: row.source,
        record_id: row.record_id,
        audit_status: status,
        formula_version: fv,
        speed_version: sv,
        catalog_version: row.catalog_version || null,
        original_verdict: row.original_verdict || null,
        original_result: row.original_result === undefined ? null : JSON.parse(JSON.stringify(row.original_result)),
        comparison_result: status === 'missing_inputs'
            ? { recomputable: false, reason: 'MISSING_HISTORICAL_INPUTS' }
            : (comparison !== undefined ? JSON.parse(JSON.stringify(comparison)) : { recomputable: true, evaluated_formula_version: fv, evaluated_speed_version: sv })
    };
}
