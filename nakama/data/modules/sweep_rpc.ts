// C144. Durable sweep state lives in the same profile transaction as grants.
const SWEEP_TICKET = 'campaign_sweep_ticket';
const TOWER_SWEEP_TICKET = 'tower_sweep_ticket';
const TOWER_SWEEP_DEFAULTS:any={version:1,enabled:true,round_duration_ms:90000,max_rounds:100,stamina_cost:2,entry_cost:1,ticket_cost:1,boss_ticket_rates:{normal:0.05,epic:0.075,legend:0.1}};
function towerSweepConfig(nk:nkruntime.Nakama):any {
    const c=getRemoteConfigValue(nk,'system','tower_sweep');
    return towerSweepValidateConfig(c);
}
function towerSweepValidateConfig(c:any):any {
    if(!c||c.version!==1||typeof c.enabled!=='boolean'||!Number.isSafeInteger(c.round_duration_ms)||c.round_duration_ms<1000||!Number.isSafeInteger(c.max_rounds)||c.max_rounds<1||c.max_rounds>100||c.stamina_cost!==2||c.entry_cost!==1||c.ticket_cost!==1
        ||!c.boss_ticket_rates||['normal','epic','legend'].some(k=>!Number.isFinite(c.boss_ticket_rates[k])||c.boss_ticket_rates[k]<0||c.boss_ticket_rates[k]>1))throw Error('TOWER_SWEEP_CONFIG_INVALID');
    return c;
}
function towerRewardEntries(nk:nkruntime.Nakama,rewards:any[],profile:any,floor:number,rewardRules?:any):any[] {
    if(typeof towerResolveRewards==='function')return towerResolveRewards(nk,rewards,profile,floor,rewardRules);
    if(!Array.isArray(rewards))throw Error('TOWER_REWARD_INVALID');
    return rewards.map(r=>{
        if(!r||['exp','gold','gems','item'].indexOf(r.kind)<0)throw Error('TOWER_REWARD_INVALID');
        if(r.kind==='exp'&&(!Number.isInteger(profile.level)||profile.level<1||profile.level>progressionMaxUserLevel(nk)))throw Error('TOWER_PROFILE_LEVEL_INVALID');
        const amount=r.kind==='exp'?Math.ceil(progressionNextUserExp(nk,Number(profile.level||1))*0.005*Number(profile.level||1)*floor/100/5000)*5000:Number(r.amount);
        if(!Number.isSafeInteger(amount)||amount<0||(r.kind==='item'&&!r.item_id))throw Error('TOWER_REWARD_INVALID');
        return Object.assign({},r,{amount,label:r.kind==='exp'?amount+' EXP':r.label});
    });
}
function towerSweepPreview(nk:nkruntime.Nakama,s:any,req:any):any {
    const c=towerSweepConfig(nk),floor=Number(req.floor);
    if(!c.enabled)throw Error('SWEEP_DISABLED');
    const live = typeof towerReadLiveConfig==='function' ? towerReadLiveConfig(nk) : { config: readContentConfig(nk,'trial_tower'), releaseId: '' };
    const tower = live.config;
    if(!tower || !Array.isArray(tower.floors))throw Error('TOWER_CONFIG_INVALID');
    if(tower.settings && tower.settings.enabled===false)throw Error('TOWER_DISABLED');
    const floorCount = tower.floors.length;
    if(!Number.isInteger(floor)||floor<1||floor>floorCount||!s.t||floor>Number(s.tower.highest_cleared))throw Error('FLOOR_NOT_CLEARED');
    if(!(s.heroes.heroes||[]).some((h:any)=>h.hero_id===req.hero_id&&h.owned===true))throw Error('HERO_NOT_OWNED');
    const definition = typeof towerResolveFloor==='function' ? towerResolveFloor(tower, floor) : tower.floors[floor-1];
    if(!definition)throw Error('FLOOR_NOT_FOUND');
    const rewardRules = tower.reward_rules || null;
    const entries=towerRewardEntries(nk,definition.repeat_rewards,s.profile,floor,rewardRules);
    const items=entries.filter(r=>r.kind!=='exp').map(r=>({item_id:r.kind==='item'?r.item_id:undefined,resource_id:r.kind==='item'?undefined:r.kind,quantity:r.amount,drop_rate:1}));
    const expEntries=definition.repeat_rewards.filter((r:any)=>r&&r.kind==='exp');
    const held=sweepActive(s.profile)?s.profile.sweep:null;
    return {sweep_type:'tower',floor,tower_release_id:live.releaseId||'',reward_rules:rewardRules,exp_entries:expEntries,ticket_item_id:TOWER_SWEEP_TICKET,stamina_cost:2,entry_cost:1,items,exp:entries.filter(r=>r.kind==='exp').reduce((n,r)=>n+r.amount,0),modifiers:{exp:progressionGameplayBoostMultiplier(s.profile,'exp'),gold:progressionGameplayBoostMultiplier(s.profile,'gold')},round_duration_ms:c.round_duration_ms,
        max_rounds:Math.max(0,Math.min(c.max_rounds,sweepCount(s.inventory.items||[],TOWER_SWEEP_TICKET)-(held&&held.sweep_type==='tower'?held.reserved_tickets:0),Math.floor((Number(s.profile.stamina||0)-(held?held.reserved_stamina:0))/2),Number(s.tower.tickets||0)-(held?Number(held.reserved_entries||0):0))),arc_id:'tower',config:c};
}
const SWEEP_DEFAULTS: any = {version:1,enabled:true,round_duration_ms:90000,max_rounds:100,ticket_cost:1,stamina_cost:1,
    grades:[{grade:'S',above:0.9,multiplier:1},{grade:'A',above:0.8,multiplier:0.9},{grade:'B',above:0.7,multiplier:0.8},{grade:'C',above:0.6,multiplier:0.7},{grade:'D',above:-1,multiplier:0.6}],ticket_probabilities:[0.25,0.6,0.15]};
function sweepConfig(nk:nkruntime.Nakama):any {
    const c=getRemoteConfigValue(nk,'system','stage_sweep');
    return sweepValidateConfig(c);
}
function sweepValidateConfig(c:any):any {
    if(!c||!Array.isArray(c.grades)||c.grades.length!==5||!Number.isSafeInteger(c.round_duration_ms)||c.round_duration_ms<1000||!Number.isSafeInteger(c.max_rounds)||c.max_rounds<1||c.max_rounds>100||c.ticket_cost!==1||c.stamina_cost!==1)throw new Error('SWEEP_CONFIG_INVALID');
    if(c.version!==1||typeof c.enabled!=='boolean'||c.grades.some((r:any)=>!r||typeof r!=='object')||c.grades.map((r:any)=>r.grade).join(',')!=='S,A,B,C,D'||c.grades.some((r:any,index:number)=>!Number.isFinite(r.above)||!Number.isFinite(r.multiplier)||r.multiplier<=0||r.multiplier>1||(index<4&&(r.above<0||r.above>=1))||(index>0&&(r.above>=c.grades[index-1].above||r.multiplier>c.grades[index-1].multiplier)))||c.grades[4].above>=0||!Array.isArray(c.ticket_probabilities)||c.ticket_probabilities.length!==3||c.ticket_probabilities.some((p:any)=>!Number.isFinite(p)||p<0||p>1)||Math.abs(c.ticket_probabilities.reduce((a:number,b:number)=>a+b,0)-1)>0.000001)throw new Error('SWEEP_CONFIG_INVALID');
    return c;
}
function sweepGrade(nk:nkruntime.Nakama,ratio:number,won:boolean=true):string {
    if(!won)return '';
    if(!Number.isFinite(ratio)||ratio<0||ratio>1)throw new Error('INVALID_OBJECTIVE_HP');
    return sweepConfig(nk).grades.find((r:any)=>ratio>r.above).grade;
}
function evaluateStageGradeCriteria(
    gradesConfig: Array<{ grade: string; above: number }>,
    hpRatio: number,
    reviveUsed: boolean,
    durationMs: number,
    isBossStage: boolean,
    won: boolean
): {
    grade: string;
    criteria: {
        hp: { grade: string; passed: boolean; ratio: number };
        revive: { grade: string; passed: boolean; used: boolean };
        time: { applicable: boolean; grade: string; passed: boolean; duration_ms: number; max_s_ms: number };
    } | null;
} {
    if (!won) return { grade: '', criteria: null };
    if (!Number.isFinite(hpRatio) || hpRatio < 0 || hpRatio > 1) throw new Error('INVALID_OBJECTIVE_HP');
    const ORDER = ['S', 'A', 'B', 'C', 'D'];
    const hpMatch = gradesConfig.find(r => hpRatio > r.above);
    const hpGrade = hpMatch ? hpMatch.grade : 'D';
    const hpPassed = hpGrade === 'S';

    const usedRevive = Boolean(reviveUsed);
    const reviveGrade = usedRevive ? 'A' : 'S';
    const revivePassed = !usedRevive;

    const safeDuration = Math.max(0, Number(durationMs) || 0);
    const timeGrade = !isBossStage
        ? 'S'
        : safeDuration < 180000
            ? 'S'
            : safeDuration < 240000
                ? 'A'
                : safeDuration < 300000
                    ? 'B'
                    : safeDuration < 360000
                        ? 'C'
                        : 'D';
    const timePassed = !isBossStage || timeGrade === 'S';

    let worstIdx = Math.max(ORDER.indexOf(hpGrade), ORDER.indexOf(reviveGrade));
    if (isBossStage) {
        worstIdx = Math.max(worstIdx, ORDER.indexOf(timeGrade));
    }
    if (worstIdx < 0) worstIdx = ORDER.length - 1;
    const finalGrade = ORDER[worstIdx];

    return {
        grade: finalGrade,
        criteria: {
            hp: { grade: hpGrade, passed: hpPassed, ratio: hpRatio },
            revive: { grade: reviveGrade, passed: revivePassed, used: usedRevive },
            time: { applicable: isBossStage, grade: timeGrade, passed: timePassed, duration_ms: safeDuration, max_s_ms: 180000 }
        }
    };
}
function sweepQuantity(nk:nkruntime.Nakama,row:any,grade:string,rules:any=null):number {
    const base=Math.max(0,Math.floor(Number(row.base_quantity===undefined?(row.max_qty===undefined?(row.quantity===undefined?row.min_qty:row.quantity):row.max_qty):row.base_quantity)||0));
    const rule=(rules||sweepConfig(nk)).grades.find((r:any)=>r.grade===grade);
    return base>0&&rule?Math.max(1,Math.floor(base*rule.multiplier)):0;
}
function sweepActive(profile:any):boolean {return !!profile.sweep&&['running','cancelling','blocked'].indexOf(profile.sweep.status)>=0;}
// Fence inventory-only actions on the profile so reservations cannot race a start.
function sweepResourceRuntime(base:nkruntime.Nakama,userId:string):nkruntime.Nakama {
    if(!userId)return base;
    if(typeof featureRuntime === "function")base=featureRuntime(base,userId);
    const runtime:any=Object.create(base);
    const observed:any={};
    const identity=(r:any)=>(r.userId||userId)+'/'+r.collection+'/'+r.key;
    runtime.storageRead=(refs:any[])=>{
        const rows=base.storageRead(refs);
        for(const ref of refs)observed[identity(ref)]='*';
        for(const row of rows)observed[identity(row)]=row.version;
        return rows;
    };
    runtime.storageWrite=(input:any[])=>{
        let writes=input.map((w:any)=>{
            if((w.collection==='player_profiles'||w.collection==='player_inventory')&&w.userId===userId&&!w.version){
                const version=observed[identity(w)];if(!version)throw new Error('RESOURCE_WRITE_REQUIRES_READ');
                return Object.assign({},w,{version});
            }
            return w;
        });
        const profileWrite=writes.find((w:any)=>w.collection==='player_profiles'&&w.key==='main'&&w.userId===userId);
        const inventoryWrite=writes.find((w:any)=>w.collection==='player_inventory'&&w.key==='items'&&w.userId===userId);
        if(profileWrite||inventoryWrite){
            const rows=base.storageRead([{collection:'player_profiles',key:'main',userId}]);
            if(rows.length){
                const old=parseJsonObject(rows[0].value),next=profileWrite?parseJsonObject(profileWrite.value):old;
                if(sweepActive(old)||sweepActive(next)){
                    if(profileWrite&&!profileWrite.version)profileWrite.version=rows[0].version;
                    if(!profileWrite)writes.push({collection:'player_profiles',key:'main',userId,value:old,version:rows[0].version,permissionRead:1,permissionWrite:0});
                    const held=sweepActive(next)?next.sweep:null;
                    if(held&&Number(next.stamina||0)<Number(held.reserved_stamina||0))throw new Error('STAMINA_RESERVED');
                    if(held&&inventoryWrite&&sweepCount(parseJsonObject(inventoryWrite.value).items||[],held.sweep_type==='tower'?TOWER_SWEEP_TICKET:SWEEP_TICKET)<Number(held.reserved_tickets||0))throw new Error('TICKETS_RESERVED');
                }else if(inventoryWrite&&!profileWrite){
                    // Even before the first sweep, serialize a consumption with start.
                    writes.push({collection:'player_profiles',key:'main',userId,value:old,version:rows[0].version,permissionRead:1,permissionWrite:0});
                }
            }
        }
        const acks=base.storageWrite(writes);
        for(const ack of acks)observed[identity(ack)]=ack.version;
        return acks;
    };
    return runtime;
}
function sweepCombatError(profile:any):any {return sweepActive(profile)?{success:false,ok:false,code:'SWEEP_ACTIVE',message:'Đang càn quét. Hãy kết thúc hoặc hủy càn quét để tham chiến.'}:null;}
function sweepSetBest(profile:any,stage:string,mode:string,grade:string):void {
    const normalized=String(grade||'').trim().toUpperCase();
    const order=['D','C','B','A','S','SS','SSS'];
    if(order.indexOf(normalized)<0)return;
    profile.stage_grades=profile.stage_grades&&typeof profile.stage_grades==='object'&&!Array.isArray(profile.stage_grades)?profile.stage_grades:{};
    const key=stage+':'+mode,current=String(profile.stage_grades[key]||'').trim().toUpperCase();
    if(order.indexOf(normalized)>order.indexOf(current))profile.stage_grades[key]=normalized;
}
function sweepReconcileStageGrades(profile:any):boolean {
    if(!profile||typeof profile!=='object')return false;
    const completed=Array.isArray(profile.completed_stage_levels)?profile.completed_stage_levels:[];
    const grades=profile.stage_grades&&typeof profile.stage_grades==='object'&&!Array.isArray(profile.stage_grades)?profile.stage_grades:{};
    const order=['D','C','B','A','S','SS','SSS'];
    let changed=profile.stage_grades!==grades;
    for(const entry of completed){
        if(!entry||typeof entry!=='object')continue;
        const stageId=String(entry.stage_id||'').trim(),levelId=String(entry.level_id||'').trim();
        if(!stageId||!levelId||stageId==='stage_0_1'||stageId==='stage_0_admin_test'||stageId.indexOf('stage_0_')===0)continue;
        const key=stageId+':'+levelId,existing=String(grades[key]||'').trim().toUpperCase();
        if(order.indexOf(existing)<0){grades[key]='S';changed=true;}
        else if(grades[key]!==existing){grades[key]=existing;changed=true;}
    }
    profile.stage_grades=grades;
    return changed;
}
function sweepCount(items:any[],ticket:string=SWEEP_TICKET):number {return items.reduce((n:number,r:any)=>n+(r.item_id===ticket?Math.max(0,Number(r.quantity)||0):0),0);}
function sweepStaminaTime(p:any,nowMs:number):number {
    const session=p.sweep;
    if(!session||['running','cancelling'].indexOf(session.status)<0)return nowMs;
    return Math.min(nowMs,Number(session.next_due_at_ms),session.cancel_at_ms===undefined?nowMs:Number(session.cancel_at_ms));
}
function sweepRefreshStamina(nk:nkruntime.Nakama,p:any,now:number):void {
    const sec=Math.max(Number(p.last_stamina_update||0),Math.floor(sweepStaminaTime(p,now)/1000)),interval=Number(getRemoteConfigValue(nk,'system','stamina_regen_interval_sec')),amount=Number(getRemoteConfigValue(nk,'system','stamina_regen_amount'));
    if(!Number.isFinite(interval)||interval<=0||!Number.isFinite(amount)||amount<0)throw new Error('STAMINA_CONFIG_INVALID');
    const last=Number(p.last_stamina_update||sec),current=staminaClamp(nk,p.stamina),ticks=Math.max(0,Math.floor((sec-last)/interval));
    const max=staminaMax(nk);if(current<max&&ticks>0){p.stamina=Math.min(max,current+ticks*amount);p.last_stamina_update=p.stamina>=max?sec:last+ticks*interval;}else if(current>=max||!p.last_stamina_update)p.last_stamina_update=sec;
}
function sweepRead(nk:nkruntime.Nakama,userId:string,nowMs:number=Date.now()):any {
    const rows=nk.storageRead(['player_profiles','player_inventory','player_heroes','player_stage_runs','player_trial_tower'].map(collection=>({collection,key:collection==='player_profiles'||collection==='player_trial_tower'?'main':collection==='player_inventory'?'items':collection==='player_heroes'?'states':'active',userId})));
    const get=(c:string)=>rows.find(r=>r.collection===c);
    const p=get('player_profiles'),i=get('player_inventory'),h=get('player_heroes'),r=get('player_stage_runs');
    if(!p||!i||!h)throw new Error('PLAYER_INCOMPLETE');
    const profile=parseJsonObject(p.value);sweepReconcileStageGrades(profile);sweepRefreshStamina(nk,profile,nowMs);
    const t=get('player_trial_tower');
    return {p,i,h,r,t,tower:t?parseJsonObject(t.value):{},profile,inventory:parseJsonObject(i.value),heroes:parseJsonObject(h.value)};
}
function sweepWrite(nk:nkruntime.Nakama,userId:string,s:any,full:boolean,ctx?:nkruntime.Context):void {
    const writes:any[]=[{collection:'player_profiles',key:'main',userId,value:s.profile,version:s.p.version,permissionRead:1,permissionWrite:0}];
    if(full)writes.push({collection:'player_inventory',key:'items',userId,value:s.inventory,version:s.i.version,permissionRead:1,permissionWrite:0},{collection:'player_heroes',key:'states',userId,value:s.heroes,version:s.h.version,permissionRead:1,permissionWrite:0});
    if(s.extraWrites)writes.push.apply(writes,s.extraWrites);
    if (s.bountyRounds > 0 && typeof dailyStageBountyWrite === "function") {
        const session = s.profile.sweep;
        const bounty = dailyStageBountyWrite(nk, userId, s.profile, s.bountyTime,
            session.stage_id, session.level_id, s.bountyRounds);
        if (bounty) writes.push(bounty);
    }
    s.bountyRounds = 0;
    if(s.towerDirty&&s.t)writes.push({collection:'player_trial_tower',key:'main',userId,value:s.tower,version:s.t.version,permissionRead:0,permissionWrite:0});
    const staminaSpent=Math.max(0,Math.floor(Number(s.sweepStaminaSpent||0)));
    s.sweepStaminaSpent=0;
    const itemsEarned:Record<string,number>=s.sweepItemsEarned||{};
    s.sweepItemsEarned={};
    const sweepSession=s.profile?.sweep;
    const triggers:EconomyEventTrigger[]=[];
    if(staminaSpent>0&&sweepSession){
        triggers.push({type:'stamina_spent',amount:staminaSpent,context:{stage_id:String(sweepSession.stage_id||''),difficulty_id:String(sweepSession.level_id||'')}});
    }
    for(const itemId of Object.keys(itemsEarned).sort()){
        const qty=Math.max(0,Math.floor(Number(itemsEarned[itemId]||0)));
        if(qty>0)triggers.push({type:'item_earned',amount:qty,context:{item_id:itemId}});
    }
    const eventTriggers=triggers.length?triggers:undefined;
    if(ctx?.env?.LOG_ECONOMY_ENABLED==='true'){
        const session=s.profile.sweep;
        if(!session)throw Error('INVALID_SWEEP_TRANSITION');
        const requestId='sw_'+session.session_id+'_'+session.state_version;
        const command={session_id:session.session_id,state_version:session.state_version,
            completed_rounds:session.completed_rounds,status:session.status,start_request_id:session.request_id};
        const operation=economyProfileBegin(ctx,nk,'sweep_transition',JSON.stringify({request_id:requestId}),command);
        if(!operation)throw Error('ECONOMY_UNAVAILABLE');
        if(eventTriggers&&ctx.env?.LOG_EVENT_PROGRESS_ENABLED==='true')operation.eventProgress=eventTriggers;
        if(operation.prior===null){
            economyProfileCommit(ctx,nk,operation,s.p.version,s.profile,
                {success:true,session_id:session.session_id,state_version:session.state_version},
                writes.slice(1).map(w=>({collection:w.collection,key:w.key,expected_version:w.version,value:w.value})));
            if(eventTriggers&&ctx.env?.LOG_EVENT_PROGRESS_ENABLED!=='true'&&typeof eventRecord==='function'){
                for(const trigger of eventTriggers){
                    const key=trigger.type==='item_earned'?`${requestId}:${String(trigger.context.item_id||'')}`:requestId;
                    eventRecord(nk,userId,trigger.type,trigger.amount,trigger.context,key);
                }
            }
        }
        // A replay must return committed rewards and timestamps, not a speculative RNG plan.
        const committed=sweepRead(nk,userId);
        Object.assign(s,committed);
    }else{
        nk.storageWrite(writes);
        if(eventTriggers&&typeof eventRecord==='function'){
            const refKey=sweepSession?.session_id&&sweepSession?.state_version?`sweep:${sweepSession.session_id}:${sweepSession.state_version}`:`sweep:${Date.now()}`;
            for(const trigger of eventTriggers){
                const key=trigger.type==='item_earned'?`${refKey}:${String(trigger.context.item_id||'')}`:refKey;
                eventRecord(nk,userId,trigger.type,trigger.amount,trigger.context,key);
            }
        }
    }
}
// C221: display levels 51–60 do not change the account/hero level cap.
// The sixth campaign final shares the existing final-boss reward rules.
function campaignFinalBossStage(stage:string,isBoss:boolean):boolean {
    return isBoss===true&&/^stage_[1-7]_10$/.test(stage);
}
function sweepRewardTable(nk:nkruntime.Nakama,stage:string,mode:string,stageRow:any,level:any,grade:string,rules:any=null):any[] {
    const boss=parseJsonb(level.boss_loot_table)||[],normal=parseJsonb(level.loot_table)||[];
    const table=(stageRow.is_boss&&boss.length?boss:normal).filter((r:any)=>r.item_id!==SWEEP_TICKET&&r.item_id!==TOWER_SWEEP_TICKET&&r.resource_id!=='gold');
    const items=table.map((r:any)=>Object.assign({},r,{quantity:r.group==='fragment'?Number(r.base_quantity):sweepQuantity(nk,r,grade,rules)})).filter((r:any)=>r.quantity>0);
    const gold=sweepQuantity(nk,{base_quantity:Number(level.gold_reward||0)},grade,rules);if(gold)items.push({resource_id:'gold',quantity:gold,drop_rate:1});
    return items;
}
// Presentation snapshot shares the actual completion table; never used to grant.
function stageCompletionLoot(nk:nkruntime.Nakama,stage:any,level:any,ticketProbabilities?:number[],rules:any=null):any[] {
    if(stage.arc_id==='arc_0'||stage.id==='stage_0_admin_test')return [];
    const items=sweepRewardTable(nk,stage.id,level.level_id,stage,level,'S',rules);
    const runes=items.filter((line:any)=>line.group==='rune');
    const runeWeight=runes.reduce((sum:number,line:any)=>sum+Math.max(0,Number(line.weight||line.drop_rate||0)),0);
    if(runeWeight>0)for(const line of runes)line.drop_rate=Math.max(0,Number(line.weight||line.drop_rate||0))/runeWeight;
    for(const line of items) {
        if(line.group==='fragment') {
            const total=items.filter((r:any)=>r.group==='fragment').reduce((sum:number,r:any)=>sum+Number(r.weight||0),0);
            line.drop_rate=Number(line.group_drop_rate)*Number(line.weight)/total;
        }
    }
    const probabilities=ticketProbabilities||sweepConfig(nk).ticket_probabilities;
    items.unshift({item_id:SWEEP_TICKET,min_qty:0,max_qty:2,drop_rate:probabilities[1]+probabilities[2],ordinary_combat_only:true,
        quantity_outcomes:probabilities.map((probability:number,quantity:number)=>({quantity,probability}))});
    if(campaignFinalBossStage(String(stage.id),stage.is_boss)){const rate=towerSweepConfig(nk).boss_ticket_rates[level.level_id];if(rate!==undefined)items.push({item_id:TOWER_SWEEP_TICKET,min_qty:1,max_qty:1,drop_rate:rate,ordinary_combat_only:true});}
    return items;
}
function stageTicketQuantity(nk:nkruntime.Nakama,roll:number=Math.random()):number {
    const probabilities=sweepConfig(nk).ticket_probabilities;
    return roll<probabilities[0]?0:(roll<probabilities[0]+probabilities[1]?1:2);
}
function sweepPreviewData(nk:nkruntime.Nakama,s:any,req:any):any {
    if(req.sweep_type==='tower')return towerSweepPreview(nk,s,req);
    const c=sweepConfig(nk),stage=String(req.stage_id||''),mode=String(req.level_id||'');
    if(!c.enabled)throw new Error('SWEEP_DISABLED');
    if(!s.profile.stage_grades||s.profile.stage_grades[stage+':'+mode]!=='S')throw new Error('STAGE_S_REQUIRED');
    const heroes=s.heroes.heroes||[];if(!heroes.some((h:any)=>h.hero_id===req.hero_id&&h.owned===true))throw new Error('HERO_NOT_OWNED');
    const stages=nk.sqlQuery('SELECT exp_weight, is_boss, arc_id FROM game_stages WHERE id = $1',[stage]);
    const levels=nk.sqlQuery('SELECT stamina_cost, exp_multiplier, gold_reward, loot_table, boss_loot_table FROM game_stage_levels WHERE stage_id = $1 AND level_id = $2',[stage,mode]);
    if(!stages.length||!levels.length||stages[0].arc_id==='arc_0'||stage==='stage_0_admin_test'||['normal','epic','legend'].indexOf(mode)<0)throw new Error('INVALID_STAGE');
    if(!progressionArcModeAllowed(nk,s.profile,stage,mode))throw new Error('ARC_MODE_LOCKED');
    const level=levels[0],items=sweepRewardTable(nk,stage,mode,stages[0],level,'S');
    const defaultCost=mode==='legend'?3:(mode==='epic'?2:1);
    const staminaCost=Math.max(1,Number(level.stamina_cost??defaultCost)||defaultCost);
    const exp=Math.max(0,Math.round(progressionMaxStageBaseExp(nk,stage)*Number(stages[0].exp_weight||1)*Number(level.exp_multiplier||1)));
    const held=sweepActive(s.profile)?Number(s.profile.sweep.reserved_tickets||0):0;
    const staminaHeld=sweepActive(s.profile)?Number(s.profile.sweep.reserved_stamina||0):0;
    const maxByStamina=Math.floor(Math.max(0,Number(s.profile.stamina||0)-staminaHeld)/staminaCost);
    return {items,exp,stamina_cost:staminaCost,modifiers:{exp:progressionGameplayBoostMultiplier(s.profile,'exp'),gold:progressionGameplayBoostMultiplier(s.profile,'gold')},round_duration_ms:c.round_duration_ms,max_rounds:Math.max(0,Math.min(c.max_rounds,sweepCount(s.inventory.items||[])-held,maxByStamina)),arc_id:stages[0].arc_id,is_boss:stages[0].is_boss,config:c};
}
function sweepRoll(items:any[]):any[] {
    const out=items.filter(r=>r.group!=='rune'&&r.group!=='fragment'&&Math.random()<Math.max(0,Math.min(1,Number(r.drop_rate||0)))).map(r=>Object.assign({},r));
    const select=(group:any[]):any=>{
        const total=group.reduce((n:number,r:any)=>n+Math.max(0,Number(r.weight||r.drop_rate||0)),0);
        let roll=Math.random()*total;
        if(total>0)for(const row of group){roll-=Math.max(0,Number(row.weight||row.drop_rate||0));if(roll<=0)return row;}
        return null;
    };
    const legacyRunes=items.filter(r=>r.group==='rune');
    if(legacyRunes.length){const selected=select(legacyRunes);if(selected)out.push(Object.assign({},selected));}
    const fragments=items.filter(r=>r.group==='fragment');
    if(fragments.length&&Math.random()<Math.max(0,Math.min(1,Number(fragments[0].group_drop_rate||0)))){
        const outcomes=fragments[0].quantity_outcomes;
        let quantity:number;
        if(Array.isArray(outcomes)&&outcomes.length){
            let roll=Math.random();quantity=Number(outcomes[outcomes.length-1].quantity);
            for(const outcome of outcomes){roll-=Number(outcome.probability);if(roll<0){quantity=Number(outcome.quantity);break;}}
        }else quantity=Math.floor(Math.random()*(Number(fragments[0].quantity)-Number(fragments[0].min_qty||1)+1))+Number(fragments[0].min_qty||1);
        const selected=select(fragments);
        if(selected)out.push(Object.assign({},selected,{quantity}));
    }
    return out;
}
function sweepNotify(nk:nkruntime.Nakama,userId:string,session:any,logger:nkruntime.Logger):void {
    try {
        nk.notificationSend(userId,'Càn quét',{session_id:session.session_id,state_version:session.state_version,status:session.status},144,null,false);
    } catch (_error) {
        if(logger)logger.warn('Sweep notification deferred');
    }
}

function sweepProcess(nk:nkruntime.Nakama,userId:string,logger:nkruntime.Logger,nowMs:number=Date.now(),limit:number=10,atomicState:any=null,ctx?:nkruntime.Context):any {
    let regenCap: number | undefined;
    const s=atomicState||sweepRead(nk,userId,nowMs);
    const maxRounds=atomicState?100:Math.min(10,Math.max(1,limit));
    let roundsMutated=0,statusOnlyMutated=false;
    for(let index=0;index<maxRounds;index++) {
        if(index>0&&!atomicState)sweepRefreshStamina(nk,s.profile,nowMs);
        const session=s.profile.sweep;if(!sweepActive(s.profile)||session.status==='blocked')break;
        const cutoff=atomicState?Infinity:(session.cancel_at_ms===undefined?nowMs:Math.min(nowMs,session.cancel_at_ms));
        if(session.next_due_at_ms>cutoff||session.completed_rounds>=session.total_rounds) {
            if(session.cancel_at_ms!==undefined||session.completed_rounds>=session.total_rounds){
                session.status=session.cancel_at_ms!==undefined?'cancelled':'completed';
                session.reserved_tickets=0;session.reserved_stamina=0;session.reserved_entries=0;
                session.state_version++;delete s.profile.activity;
                sweepRefreshStamina(nk,s.profile,nowMs);
                statusOnlyMutated=true;
            }
            break;
        }
        const towerMode=session.sweep_type==='tower',ticket=towerMode?TOWER_SWEEP_TICKET:SWEEP_TICKET;
        const defaultCampaignCost=session.level_id==='legend'?3:(session.level_id==='epic'?2:1);
        const staminaCost=towerMode?2:Math.max(1,Number(session.config_snapshot?.stamina_cost??defaultCampaignCost)||defaultCampaignCost);
        const items=s.inventory.items||[],held=sweepCount(items,ticket);
        if(held<1||Number(s.profile.stamina||0)<staminaCost||(towerMode&&(!s.t||Number(s.tower.tickets||0)<1)))throw new Error('RESERVATION_CORRUPTED');
        let debit=1;for(let k=items.length-1;k>=0&&debit;k--){if(items[k].item_id!==ticket)continue;const n=Math.min(debit,Number(items[k].quantity));items[k].quantity-=n;debit-=n;if(items[k].quantity<=0)items.splice(k,1);}
        const beforeStamina = Number(s.profile.stamina);
        s.profile.stamina -= staminaCost;
        if(regenCap===undefined)regenCap=staminaMax(nk);
        if(beforeStamina>=regenCap && s.profile.stamina<regenCap){
            const debitTime = Math.min(nowMs, session.next_due_at_ms);
            s.profile.last_stamina_update = Math.floor(debitTime / 1000);
        }
        if(towerMode){s.tower.tickets--;s.towerDirty=true;session.reserved_entries--;}
        const modifiers=session.config_snapshot.modifiers||{exp:1,gold:1};
        const rewards=sweepRoll(session.config_snapshot.items).map((r:any)=>r.resource_id==='gold'?Object.assign({},r,{quantity:Math.floor(r.quantity*modifiers.gold)}):r);
        for(const reward of rewards){
            if(reward.item_id){
                if(!serverGrantInventoryItem(nk,items,reward.item_id,reward.quantity))throw new Error('REWARD_ITEM_INVALID');
                const earnedQty=Math.max(0,Math.floor(Number(reward.quantity||0)));
                if(earnedQty>0){
                    if(!s.sweepItemsEarned)s.sweepItemsEarned={};
                    s.sweepItemsEarned[reward.item_id]=(s.sweepItemsEarned[reward.item_id]||0)+earnedQty;
                }
            }else if(reward.resource_id){
                s.profile.resources=s.profile.resources||{};
                s.profile.resources[reward.resource_id]=Number(s.profile.resources[reward.resource_id]||0)+reward.quantity;
            }
        }
        const heroes=s.heroes.heroes||[],hero=heroes.find((h:any)=>h.hero_id===session.hero_id&&h.owned===true);if(!hero)throw new Error('HERO_NOT_OWNED');
        progressionMigrate(nk,s.profile,heroes);
        const baseExp=towerMode
            ? (Array.isArray(session.config_snapshot?.exp_entries) && session.config_snapshot.exp_entries.length && typeof towerResolveRewards==='function'
                ? towerResolveRewards(nk, session.config_snapshot.exp_entries, s.profile, Number(session.floor), session.config_snapshot.reward_rules).reduce((n:number,r:any)=>n+Number(r.amount||0), 0)
                : Math.ceil(progressionNextUserExp(nk,Number(s.profile.level||1))*0.005*Number(s.profile.level||1)*Number(session.floor)/100/5000)*5000)
            : session.config_snapshot.exp;
        const exp=progressionServerExp(nk,Math.floor(baseExp*modifiers.exp),
          session.server_exp_multiplier_bps===undefined?undefined:Number(session.server_exp_multiplier_bps));
        progressionApplyUser(nk,s.profile,exp);progressionReconcileLevelUnlocks(nk,s.profile);
        let level=Number(hero.level||1),xp=Number(hero.exp||0)+exp,next=progressionNextHeroExp(nk,level);
        while(level<Math.min(progressionMaxHeroLevel(nk),s.profile.level)&&next>0&&xp>=next){xp-=next;level++;next=progressionNextHeroExp(nk,level);}
        hero.level=level;hero.exp=level>=progressionMaxHeroLevel(nk)?0:Math.min(xp,next);hero.next_level_exp=level>=progressionMaxHeroLevel(nk)?0:next;hero.current_attribute=progressionHeroAttributes(nk,session.hero_id,level);
        session.completed_rounds++;session.reserved_tickets--;session.reserved_stamina=Math.max(0,Number(session.reserved_stamina||0)-staminaCost);session.state_version++;
        s.sweepStaminaSpent=(s.sweepStaminaSpent||0)+staminaCost;
        if (!towerMode) {
            s.bountyRounds = (s.bountyRounds || 0) + 1;
            s.bountyTime = nowMs;
        }
        session.receipts.push({round_index:session.completed_rounds,receipt_id:session.session_id+':'+session.completed_rounds,completed_at_ms:atomicState?nowMs:session.next_due_at_ms,loot:rewards,exp});
        session.next_due_at_ms=session.started_at_ms+(session.completed_rounds+1)*session.config_snapshot.round_duration_ms;
        if(session.completed_rounds===session.total_rounds||(session.cancel_at_ms!==undefined&&session.next_due_at_ms>session.cancel_at_ms)){session.status=session.cancel_at_ms!==undefined?'cancelled':'completed';session.reserved_tickets=0;session.reserved_stamina=0;session.reserved_entries=0;delete s.profile.activity;}
        if(!sweepActive(s.profile))sweepRefreshStamina(nk,s.profile,nowMs);
        s.inventory.items=items;
        roundsMutated++;
        if(!sweepActive(s.profile))break;
    }
    if(!atomicState){
        if(roundsMutated>0){
            sweepWrite(nk,userId,s,true,ctx);
            sweepNotify(nk,userId,s.profile.sweep,logger);
        }else if(statusOnlyMutated){
            sweepWrite(nk,userId,s,false,ctx);
        }
    }
    return s.profile.sweep||null;
}
function sweepInstantQuote(session:any,now:number=Date.now()):any {
    const remaining=session&&session.status==='running'?Math.max(0,session.total_rounds-Math.max(session.completed_rounds,Math.floor((now-session.started_at_ms)/session.config_snapshot.round_duration_ms))):0;
    return {unit_cost_gems:5,remaining_rounds:remaining,cost_gems:remaining*5};
}
function sweepResponse(s:any,extra:any={}):string {return JSON.stringify(Object.assign({success:true,instant_finish:sweepInstantQuote(s.profile.sweep),session:s.profile.sweep||null,server_time_ms:Date.now(),profile:s.profile,inventory:s.inventory,heroes:s.heroes.heroes||[]},extra));}
function sweepRpc(handler:any):nkruntime.RpcFunction {return (ctx,logger,nk,payload)=>{try{
    const request=JSON.parse(payload||'{}');
    return handler(ctx,logger,nk,request);
}catch(e){return JSON.stringify({success:false,code:String(e).replace(/^Error: /,''),message:String(e),server_time_ms:Date.now()});}};}
const getSweepOptions=sweepRpc((ctx:any,_logger:any,nk:any)=>{
    const s=sweepRead(nk,ctx.userId),c=sweepConfig(nk),options:any[]=[];
    for(const key of Object.keys(s.profile.stage_grades||{})){if(s.profile.stage_grades[key]!=='S')continue;const split=key.lastIndexOf(':'),stage=key.slice(0,split),mode=key.slice(split+1);const rows=nk.sqlQuery('SELECT id, arc_id, is_boss FROM game_stages WHERE id = $1',[stage]);if(rows.length&&rows[0].arc_id!=='arc_0'&&stage!=='stage_0_admin_test'&&['normal','epic','legend'].indexOf(mode)>=0)options.push({stage_id:stage,level_id:mode,arc_id:rows[0].arc_id,is_boss:rows[0].is_boss});}
    const held=sweepActive(s.profile)?s.profile.sweep.reserved_tickets:0;
    return sweepResponse(s,{options,available_tickets:Math.max(0,sweepCount(s.inventory.items||[])-held),available_stamina:Math.max(0,Number(s.profile.stamina||0)-(sweepActive(s.profile)?s.profile.sweep.reserved_stamina:0)),max_rounds:c.max_rounds});
});
const previewSweep=sweepRpc((ctx:any,logger:any,nk:any,req:any)=>{if(req.sweep_type==='tower'){const status=JSON.parse(trialTowerStatus(ctx,logger,nk,'{}'));if(!status.success)return JSON.stringify(status);}const s=sweepRead(nk,ctx.userId);return sweepResponse(s,{preview:sweepPreviewData(nk,s,req)});});
function sweepRequestIdValid(value: unknown, maximumLength: number): value is string {
    return typeof value === "string" && value.length >= 8 && value.length <= maximumLength && /^[a-zA-Z0-9_-]+$/.test(value);
}

function sweepRequestReceipt(userId: string, key: string) {
    return {collection:"player_item_requests", key, userId};
}

function sweepRequestMatches(receipt: nkruntime.StorageObject, fingerprint: string): boolean {
    return receipt.value.fingerprint === fingerprint;
}

function sweepRequestReceiptWrite(ref: ReturnType<typeof sweepRequestReceipt>, fingerprint: string, result: Record<string, unknown>) {
    return {...ref, value:{...result, fingerprint}, version:"*", permissionRead:0, permissionWrite:0};
}

function sweepCombatInProgress(run: any, profile: any): boolean {
    return (run?.status === "active" && Number(run.expires_at_ms) > Date.now()) || profile.breakthrough?.in_tribulation === true;
}

const startSweep=sweepRpc((ctx:any,_logger:any,nk:any,req:any)=>{
    if(req.sweep_type==='tower'){const status=JSON.parse(trialTowerStatus(ctx,_logger,nk,'{}'));if(!status.success)return JSON.stringify(status);}
    const s=sweepRead(nk,ctx.userId),old=s.profile.sweep;
    if(!sweepRequestIdValid(req.request_id,60))throw new Error('INVALID_REQUEST_ID');
    const fingerprint=JSON.stringify(req.sweep_type==='tower'?['tower',req.floor,req.hero_id,req.rounds]:[req.stage_id,req.level_id,req.hero_id,req.rounds]),requestKey='sweep_'+req.request_id;
    const receipt=sweepRequestReceipt(ctx.userId,requestKey);
    const requestRows=nk.storageRead([receipt]);
    if(requestRows.length){if(!sweepRequestMatches(requestRows[0],fingerprint))throw new Error('REQUEST_CONFLICT');return sweepResponse(s,{duplicate:true,request_session_id:requestRows[0].value.session_id});}
    if(old&&old.request_id===req.request_id)return sweepResponse(s);
    if((s.profile.sweep_request_ids||[]).indexOf(req.request_id)>=0)throw new Error('REQUEST_ALREADY_COMPLETED');
    if(sweepActive(s.profile))throw new Error('SWEEP_ACTIVE');
    const run=s.r?parseJsonObject(s.r.value):{};
    if(sweepCombatInProgress(run,s.profile))throw new Error('COMBAT_ACTIVE');
    const preview=sweepPreviewData(nk,s,req),rounds=Number(req.rounds);
    if(!Number.isSafeInteger(rounds)||rounds<1||rounds>preview.max_rounds)throw new Error('INSUFFICIENT_TICKETS_OR_STAMINA');
    const unitStamina=Math.max(1,Number(preview.stamina_cost||(req.sweep_type==='tower'?2:1)));
    const now=Date.now();s.profile.sweep={session_id:nk.uuidv4(),request_id:req.request_id,stage_id:req.stage_id,level_id:req.level_id,hero_id:req.hero_id,arc_id:preview.arc_id,is_boss:preview.is_boss,total_rounds:rounds,completed_rounds:0,started_at_ms:now,next_due_at_ms:now+preview.round_duration_ms,status:'running',reserved_tickets:rounds,reserved_stamina:rounds*unitStamina,config_snapshot:preview,server_exp_multiplier_bps:typeof progressionServerExpBps==='function'?progressionServerExpBps(nk):10000,state_version:1,receipts:[]};
    if(req.sweep_type==='tower')Object.assign(s.profile.sweep,{sweep_type:'tower',floor:req.floor,stage_id:'stage_trial_tower',level_id:'floor_'+req.floor,reserved_entries:rounds,reserved_stamina:rounds*2});
    s.profile.activity={type:'sweeping',activity_id:s.profile.sweep.session_id};s.profile.sweep_request_ids=(s.profile.sweep_request_ids||[]).concat([req.request_id]).slice(-100);
    s.extraWrites=[sweepRequestReceiptWrite(receipt,fingerprint,{session_id:s.profile.sweep.session_id,created_at:now})];
    sweepWrite(nk,ctx.userId,s,false,ctx);return sweepResponse(s);
});
const getSweepStatus=sweepRpc((ctx:any,logger:any,nk:any)=>{sweepProcess(nk,ctx.userId,logger,Date.now(),10,null,ctx);return sweepResponse(sweepRead(nk,ctx.userId));});
const cancelSweep=sweepRpc((ctx:any,logger:any,nk:any,req:any)=>{
    const s=sweepRead(nk,ctx.userId),session=s.profile.sweep;if(!session||session.session_id!==req.session_id)throw new Error('SESSION_NOT_FOUND');
    // A permanently invalid reward snapshot cannot be settled. Preserve every
    // committed receipt and release only the uncharged, failed remainder.
    if(session.status==='blocked'){
        session.cancel_at_ms=Date.now();session.status='cancelled';session.reserved_tickets=0;session.reserved_stamina=0;session.reserved_entries=0;session.state_version++;delete s.profile.activity;sweepWrite(nk,ctx.userId,s,false,ctx);return sweepResponse(s);
    }
    if(sweepActive(s.profile)&&session.cancel_at_ms===undefined){session.cancel_at_ms=Date.now();session.status='cancelling';session.state_version++;sweepWrite(nk,ctx.userId,s,false,ctx);}
    sweepProcess(nk,ctx.userId,logger,Date.now(),10,null,ctx);return sweepResponse(sweepRead(nk,ctx.userId));
});

function sweepFinishVersionConflict(error:unknown):boolean {
    const message=String(error);
    return /\b(?:FEATURE_PROFILE_CONFLICT|PROFILE_VERSION_CONFLICT)\b/.test(message)
        || /storage write rejected[^\r\n]*version check failed/i.test(message);
}

const finishSweep=sweepRpc((ctx:any,logger:any,nk:any,req:any)=>{
    for(let attempt=0; ;attempt++){
        const now=Date.now(),s=sweepRead(nk,ctx.userId,now),session=s.profile.sweep;
        if(!session||session.session_id!==req.session_id)throw new Error('SESSION_NOT_FOUND');
        if(session.status==='completed')return sweepResponse(s,{duplicate:true});
        if(session.status!=='running'||session.cancel_at_ms!==undefined)throw new Error('SWEEP_NOT_RUNNING');
        const quote=sweepInstantQuote(session,now);
        if(!Number.isSafeInteger(req.max_cost_gems)||req.max_cost_gems<quote.cost_gems)throw new Error('PRICE_CHANGED');
        const gems=Number((s.profile.resources||{}).gems||0);
        if(quote.cost_gems>0&&typeof refundCheckGemSpendAllowed==='function'){
            const sc=characterContext(nk);
            const check=refundCheckGemSpendAllowed(nk,ctx.userId,sc?sc.serverId:'',sc?sc.generation:0);
            if(!check.allowed)throw new Error('REFUND_DEBT_SPEND_LOCKED');
        }
        if(gems<quote.cost_gems)throw new Error('INSUFFICIENT_GEMS');
        s.profile.resources=s.profile.resources||{};
        s.profile.resources.gems=gems-quote.cost_gems;
        sweepProcess(nk,ctx.userId,logger,now,100,s,ctx);
        if(session.status!=='completed')throw new Error('SWEEP_FINISH_FAILED');
        session.instant_finish={cost_gems:quote.cost_gems,paid_rounds:quote.remaining_rounds,finished_at_ms:now};
        try {
            sweepWrite(nk,ctx.userId,s,true,ctx);
        } catch(error) {
            if(attempt===0&&sweepFinishVersionConflict(error))continue;
            throw error;
        }
        if(quote.cost_gems>0&&typeof refundRecordGemSpend==='function'){
            try{
                const sc=characterContext(nk);
                refundRecordGemSpend(nk,{operationId:`sweep_finish:${session.session_id}`,userId:ctx.userId,serverId:sc?sc.serverId:'',generation:sc?sc.generation:0,amount:quote.cost_gems,source:'sweep_instant_finish',actor:'player',priorRealBalance:gems});
            }catch(_rfErr){}
        }
        sweepNotify(nk,ctx.userId,s.profile.sweep,logger);
        return sweepResponse(s);
    }
});
