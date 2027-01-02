// PostgreSQL dollar quoting avoids SQL injection and backslash/encoding ambiguity.
function seedSqlLiteral(value: any): string {
    if (value === null || value === undefined) return "NULL";
    if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
    if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("Non-finite SQL value");
        return String(value);
    }
    const text = String(value);
    if (text.indexOf("\u0000") >= 0) throw new Error("NUL is not supported");
    let tag = "$seed$";
    while (text.indexOf(tag) >= 0) tag = tag.slice(0, -1) + "x$";
    return tag + text + tag;
}

function seedBindSql(sql: string, params: any[]): string {
    return sql.replace(/\$(\d+)/g, (_match, index) => {
        if (Number(index) > params.length) throw new Error("Missing SQL parameter");
        return seedSqlLiteral(params[Number(index) - 1]);
    });
}

function seedPgArray(values: string[]): string {
    return "{" + values.map(value => '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"').join(",") + "}";
}

// C288 server-driven action schema. Never admit arbitrary native executor params.
function validArcModeSkillParams(payload: any): boolean {
    const object = (v: any): boolean => !!v && typeof v === "object" && !Array.isArray(v);
    const finiteTree = (v: any): boolean => typeof v === "number" ? Number.isFinite(v) && v >= 0 :
        Array.isArray(v) ? v.every(finiteTree) : object(v) ? Object.keys(v).every(k => finiteTree(v[k])) : true;
    const p = payload && payload.params;
    const shapes: {[key: string]: string} = {ember:"disk",burst:"disk",dash:"capsule",trail:"capsule",
        charge_shot:"projectile",follow_shot:"projectile",shell_window:"self",outer_ring:"annulus",
        core_check:"disk",phase_meteor:"disk",formation:"sector_union",reverse_formation:"sequence"};
    if (!object(p) || p.schema_version !== 1 || !finiteTree(p)) return false;
    if (["timing","trigger","geometry","damage","limits","target","interrupt","visual","arena_limits"].some(k => !object(p[k]))) return false;
    if (!shapes[p.behaviour] || p.geometry.shape !== shapes[p.behaviour]) return false;
    const positive = (v: any): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;
    const triggers: {[key: string]: string[]} = {ember:["basic_completed",""],burst:["hp_threshold",""],dash:["chase",""],trail:["parent_completed","dash"],
        charge_shot:["target_in_range",""],follow_shot:["parent_released","charge_shot"],shell_window:["parent_completed","equipped_basic"],outer_ring:["parent_completed","equipped_basic"],
        core_check:["replace_boss_cast","fire_meteor"],phase_meteor:["hp_threshold",""],formation:["replace_boss_cast","fire_formation"],reverse_formation:["hp_threshold",""]};
    const expected = triggers[p.behaviour];
    if (p.trigger.event !== expected[0] || (expected[1] && p.trigger.parent !== expected[1])) return false;
    if (p.trigger.event === "basic_completed" && (!positive(p.trigger.count) || !Number.isInteger(p.trigger.count) || p.trigger.count > 20)) return false;
    if (p.trigger.event === "chase" && (!positive(p.trigger.seconds) || !positive(p.trigger.min_range) || !positive(p.trigger.max_range) || p.trigger.max_range <= p.trigger.min_range)) return false;
    if (p.trigger.event === "target_in_range" && !positive(p.trigger.range)) return false;
    if (p.trigger.event === "hp_threshold" && p.trigger.once !== true) return false;
    if (!positive(p.interrupt.control_recovery) || p.interrupt.control_recovery > 5) return false;
    if (["windup","recovery","cooldown","initial_delay"].some(k => typeof p.timing[k] !== "number")) return false;
    if (p.timing.windup <= 0 || p.timing.initial_delay <= 0 || (p.timing.cooldown <= 0 && p.trigger.once !== true)) return false;
    if (p.damage.element !== payload.element || !["fire","neutral"].includes(payload.element) || typeof p.damage.coefficient !== "number") return false;
    if (p.limits.allow_crit !== false || p.limits.inherit_basic_effects !== false || p.target.retarget !== false || !(p.target.max_pending_seconds > 0)) return false;
    const g = p.geometry;
    if (["disk","annulus","projectile","sector_union"].includes(g.shape) && !(g.radius > 0)) return false;
    if (g.shape === "annulus" && !(g.inner_radius >= 0 && g.inner_radius < g.radius)) return false;
    if (g.shape === "capsule" && (!(g.width > 0) || !((g.length || g.max_length) > 0))) return false;
    if (g.shape === "projectile" && (!(g.speed > 0) || !(g.range > 0) || !(g.lifetime > 0))) return false;
    if (p.behaviour === "dash" && !(g.speed > 0)) return false;
    if (g.shape === "sector_union" && (!positive(g.safe_sector_degrees) || g.safe_sector_degrees >= 360)) return false;
    if (p.damage.tick_count !== undefined && (p.damage.tick_count !== 4 || p.damage.tick_interval !== .5 || p.duration !== 2)) return false;
    if (["core_check","phase_meteor"].includes(p.behaviour)) {
        if (!object(p.sequence) || !Array.isArray(p.sequence.sample_at) || !Array.isArray(p.sequence.release_at) || p.sequence.sample_at.length !== 3 || p.sequence.release_at.length !== 3) return false;
        if (p.sequence.release_at.some((t: number,i: number) => t - p.sequence.sample_at[i] < .999)) return false;
        if (p.sequence.release_at.some((t: any,i: number) => typeof t !== "number" || typeof p.sequence.sample_at[i] !== "number" || (i > 0 && (t <= p.sequence.release_at[i-1] || p.sequence.sample_at[i] < p.sequence.sample_at[i-1])))) return false;
    }
    if (p.behaviour === "reverse_formation") {
        if (!object(p.sequence) || !Array.isArray(p.sequence.steps) || p.sequence.steps.length !== 2) return false;
        if (p.sequence.steps.some((s: any) => !object(s) || !["disk","annulus"].includes(s.shape) || !(s.radius > 0) || !(s.warning >= 1))) return false;
    }
    if (p.behaviour === "shell_window" && (!object(p.buff) || !object(p.after_buff))) return false;
    if (p.behaviour === "phase_meteor" && !object(p.buff)) return false;
    if (["shell_window","phase_meteor"].includes(p.behaviour) && !positive(p.buff.duration)) return false;
    if (p.behaviour === "shell_window" && (!positive(p.buff.increase) || !positive(p.after_buff.duration) || !positive(p.after_buff.decrease) || p.after_buff.decrease > .30)) return false;
    if (p.behaviour === "phase_meteor" && (!positive(p.buff.decrease) || p.buff.decrease >= 1)) return false;
    if (p.trigger.event === "hp_threshold" && !(p.trigger.threshold > 0 && p.trigger.threshold < 1)) return false;
    return p.arena_limits.creep_hazard_tokens >= 1 && p.arena_limits.boss_major_sequences === 1 && positive(p.arena_limits.token_retry_min) && positive(p.arena_limits.token_retry_max) && p.arena_limits.token_retry_max >= p.arena_limits.token_retry_min && p.arena_limits.token_retry_max <= 1 && positive(p.arena_limits.evade_speed_min) && positive(p.arena_limits.evade_padding);
}

// C289 Arc 2 is admitted only by its own versioned shape/trigger contract.
// Keep publication closed until the client controller and VFX gates pass.
const ARC2_MODE_RUNTIME_READY = true;
function validArc2ModeSkillParams(payload: any): boolean {
    const object = (v: any): boolean => !!v && typeof v === "object" && !Array.isArray(v);
    const finiteTree = (v: any): boolean => typeof v === "number" ? Number.isFinite(v) :
        Array.isArray(v) ? v.every(finiteTree) : object(v) ? Object.keys(v).every(k => finiteTree(v[k])) : true;
    const number = (v: any, min = 0, max = 1000000): boolean => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
    const p = payload && payload.params;
    if (!object(p) || p.schema_version !== 2 || p.arc_id !== "arc_frozen_realm" || !finiteTree(p)) return false;
    if (["timing","trigger","geometry","damage","target","limits","interrupt","visual","arena_limits"].some(k => !object(p[k]))) return false;
    const shapes: {[key:string]:string} = {frost_strike:"sector",death_burst:"disk",dash:"capsule",mist:"disk",
        charge_shot:"projectile",split_bolt:"projectile_fan",crystal_shell:"self_then_disk",spikes:"projectile_radial",
        core_check:"disk",ice_rings:"sequence",ghost_check:"disk",false_mark:"decoy_pair"};
    const triggers: {[key:string]:string} = {frost_strike:"basic_hit",death_burst:"death_commit",dash:"chase",mist:"parent_completed",
        charge_shot:"target_in_range",split_bolt:"parent_endpoint",crystal_shell:"target_in_range",spikes:"parent_completed",
        core_check:"replace_boss_cast",ice_rings:"hp_threshold",ghost_check:"replace_boss_cast",false_mark:"hp_threshold"};
    const kind = p.behaviour, g = p.geometry;
    if (!shapes[kind] || g.shape !== shapes[kind] || p.trigger.event !== triggers[kind]) return false;
    if (["windup","recovery","cooldown","initial_delay"].some(k => !number(p.timing[k],0,120)) || p.timing.windup <= 0 || p.timing.initial_delay <= 0) return false;
    if (p.timing.cooldown <= 0 && p.trigger.once !== true) return false;
    if (["radius","range","length","width","speed","lifetime","angle_degrees","inner_radius","separation"].some(k => g[k] !== undefined && !number(g[k],0,1000))) return false;
    if (["frost_strike","death_burst","mist","charge_shot","split_bolt","crystal_shell","spikes","core_check","ghost_check","false_mark"].includes(kind) && !number(g.radius,1)) return false;
    if (["dash","charge_shot","split_bolt","spikes"].includes(kind) && (!number(g.speed,1) || !number(g.length === undefined ? g.range : g.length,1))) return false;
    if (kind === "dash" && !number(g.width,1)) return false;
    if (["charge_shot","split_bolt","spikes"].includes(kind) && !number(g.lifetime,.01)) return false;
    if (["split_bolt","spikes"].includes(kind) && (!Array.isArray(g.angles_degrees) || g.angles_degrees.length !== (kind === "split_bolt" ? 3 : 4) || !g.angles_degrees.every((angle: any) => number(angle,-360,360)))) return false;
    if (kind === "ice_rings" && (!Array.isArray(g.steps) || g.steps.length !== 2 || !object(g.steps[0]) || !object(g.steps[1]) || g.steps[0].shape !== "annulus" || g.steps[1].shape !== "disk" || !number(g.steps[0].inner_radius,1) || !number(g.steps[0].radius,1) || g.steps[0].inner_radius >= g.steps[0].radius || !number(g.steps[1].radius,1))) return false;
    if (kind === "false_mark" && !number(g.separation,g.radius*1.5)) return false;
    if (!["water","earth","wood","neutral"].includes(payload.element) || p.damage.element !== payload.element || !number(p.damage.coefficient,0,10) || p.damage.allow_crit !== false || p.damage.inherit_basic_effects !== false) return false;
    if (p.target.retarget !== false || !number(p.target.max_pending_seconds,.01,30) || !number(p.limits.max_instances,1,8) || p.limits.consume_on_cancel !== true) return false;
    if (p.visual.package !== "ice" || p.visual.raw_snapshot !== false || typeof p.visual.binding !== "string" || !p.visual.binding.startsWith("VFX-2-")) return false;
    if (!number(p.arena_limits.creep_hazard_tokens,1,32) || p.arena_limits.boss_major_sequences !== 1) return false;
    if (kind === "frost_strike" && !number(p.trigger.count,1,20)) return false;
    if (["ice_rings","false_mark"].includes(kind) && (p.trigger.once !== true || !number(p.trigger.threshold,.01,.99))) return false;
    if (["core_check","ghost_check"].includes(kind) && !number(g.range,1)) return false;
    const parents: {[key:string]:string} = {mist:"dash",split_bolt:"charge_shot",spikes:"crystal_shell",core_check:"ice_trinity",ghost_check:"ice_linglong"};
    if (parents[kind] && p.trigger.parent !== parents[kind]) return false;
    if (["death_burst","ice_rings","false_mark"].includes(kind) && p.trigger.once !== true) return false;
    if (kind === "dash" && (!number(p.trigger.seconds,.01,30) || !number(p.trigger.min_range,1) || !number(p.trigger.max_range,1) || p.trigger.min_range >= p.trigger.max_range)) return false;
    if (["charge_shot","crystal_shell"].includes(kind) && !number(p.trigger.range,1)) return false;
    if (kind === "mist" && (payload.element !== "neutral" || p.damage.coefficient !== 0 || !number(p.duration,.01,10))) return false;
    if (kind !== "mist" && (payload.element === "neutral" || p.damage.coefficient <= 0)) return false;
    if (["frost_strike","mist","crystal_shell"].includes(kind) && (!object(p.status) || p.status.id !== "slow" || !number(p.status.percent,.01,.9) || !number(p.status.duration,.01,10) || (kind !== "mist" && p.status.requires_hp_damage !== true))) return false;
    if (kind === "crystal_shell" && (!object(p.buff) || !number(p.buff.defense_increase,.01,1) || !number(p.buff.duration,.01,10))) return false;
    if (["charge_shot","ghost_check"].includes(kind) && !number(p.interrupt_damage_fraction,.001,.5)) return false;
    if (kind === "core_check") {
        if (!object(p.sequence) || !Array.isArray(p.sequence.sample_at) || !Array.isArray(p.sequence.release_at) || p.sequence.sample_at.length !== 3 || p.sequence.release_at.length !== 3) return false;
        for (let i=0;i<3;i++) if (!number(p.sequence.sample_at[i],0,10) || !number(p.sequence.release_at[i],.01,10) || p.sequence.release_at[i]-p.sequence.sample_at[i] < 1 || (i>0 && (p.sequence.sample_at[i]<=p.sequence.sample_at[i-1] || p.sequence.release_at[i]<=p.sequence.release_at[i-1]))) return false;
        if (!number(p.sequence.skip_last_on_damage_fraction,.001,.5)) return false;
    }
    if (["ice_rings","false_mark"].includes(kind) && (!object(p.sequence) || !number(p.sequence.transition,.01,10) || !number(p.sequence.step_recovery,.01,10))) return false;
    if (!Array.isArray(p.interrupt.effective_cc) || JSON.stringify(p.interrupt.effective_cc) !== JSON.stringify(["stun","holy_stun","freeze","knockback"]) || p.interrupt.root_cancels !== false || p.interrupt.slow_cancels !== false || !number(p.interrupt.control_recovery,.01,5)) return false;
    if (!number(p.arena_limits.evade_speed_min,1,1000) || !number(p.arena_limits.evade_padding,1,100)) return false;
    return true;
}

// C290 remains closed until the Arc 3 controller, auxiliary nodes and VFX pass.
const ARC3_MODE_RUNTIME_READY = true;
function validArc3ModeSkillParams(payload: any): boolean {
    const object=(v:any):boolean=>!!v&&typeof v==='object'&&!Array.isArray(v);
    const finiteTree=(v:any):boolean=>typeof v==='number'?Number.isFinite(v):Array.isArray(v)?v.every(finiteTree):object(v)?Object.values(v).every(finiteTree):true;
    const number=(v:any,min=0,max=1000000):boolean=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
    const p=payload&&payload.params;
    if(!object(p)||p.schema_version!==3||p.arc_id!=='arc_verdant_realm'||!finiteTree(p))return false;
    if(['timing','trigger','geometry','damage','target','limits','interrupt','visual','arena_limits'].some(k=>!object(p[k])))return false;
    const shapes:{[key:string]:string}={root_shot:'projectile',seed:'disk',spore:'tick_disk',death_burst:'disk',web:'status_disk',dash:'capsule',heal_allies:'ally_radius',self_root_heal:'self_channel',root_nodes:'aux_nodes',root_phase:'lane_sequence',three_heads:'sector_sequence',hydra_heal:'self_channel'};
    const triggers:{[key:string]:string}={root_shot:'stationary_target',seed:'parent_endpoint',spore:'target_in_range',death_burst:'death_commit',web:'basic_completed',dash:'parent_completed',heal_allies:'injured_ally',self_root_heal:'hp_threshold',root_nodes:'replace_boss_cast',root_phase:'hp_threshold',three_heads:'replace_boss_cast',hydra_heal:'hp_threshold'};
    const kind=p.behaviour,g=p.geometry;
    if(!shapes[kind]||g.shape!==shapes[kind]||p.trigger.event!==triggers[kind])return false;
    if(['windup','recovery','cooldown','initial_delay'].some(k=>!number(p.timing[k],0,120))||p.timing.windup<=0||p.timing.initial_delay<=0)return false;
    if(p.timing.cooldown===0&&p.trigger.once!==true)return false;
    if(payload.element!==p.damage.element||!['wood','neutral'].includes(payload.element)||!number(p.damage.coefficient,0,10)||p.damage.allow_crit!==false||p.damage.inherit_basic_effects!==false)return false;
    if((p.damage.coefficient===0)!==(payload.element==='neutral'))return false;
    if(p.target.retarget!==false||!number(p.target.max_pending_seconds,.01,30)||p.limits.consume_on_cancel!==true||!number(p.limits.max_instances,1,8))return false;
    if(p.visual.package!=='wood'||p.visual.raw_snapshot!==false||!/^VFX-3-a3_[a-z_]+-(epic|legend)$/.test(p.visual.binding)||!p.visual.binding.endsWith(payload.id==='arc_mode_epic'?'-epic':'-legend'))return false;
    if(JSON.stringify(p.interrupt.effective_cc)!==JSON.stringify(['stun','holy_stun','freeze','knockback'])||p.interrupt.root_cancels!==false||p.interrupt.slow_cancels!==false)return false;
    if(!number(p.arena_limits.creep_hazard_tokens,1,8)||p.arena_limits.boss_major_sequences!==1||!number(p.arena_limits.max_boss_markers,1,24)||!number(p.arena_limits.evade_speed_min,1,1000)||!number(p.arena_limits.evade_padding,1,100))return false;
    if(['root_shot','seed','spore','death_burst','web','heal_allies'].includes(kind)&&!number(g.radius,1,500))return false;
    if(kind==='root_shot'&&(!number(g.range,1,1000)||!number(g.speed,1,1000)||!number(g.lifetime,.01,10)||!number(p.interrupt.damage_fraction,.001,.5)))return false;
    if(kind==='seed'&&(!number(g.delay,.01,10)||!object(p.sequence)||p.sequence.only_after_parent_endpoint!==true))return false;
    if(kind==='spore'&&(!number(g.duration,.01,10)||g.ticks!==4||!number(g.tick_interval,.01,2)||!object(p.hit_group)||!number(p.hit_group.max_damage_fraction_of_attack,.01,1)))return false;
    if(kind==='web'&&(!object(p.status)||p.status.id!=='slow'||!number(p.status.percent,.01,.9)||!number(p.status.area_duration,.01,10)))return false;
    if(kind==='dash'&&(!number(g.length,1,500)||!number(g.width,1,100)||!number(g.speed,1,1000)))return false;
    if(kind==='heal_allies'&&(!object(p.heal)||!number(p.heal.fraction,.001,.1)||p.heal.max_recipients!==3||p.heal.exclude_caster!==true||p.heal.exclude_auxiliary!==true||!number(p.heal.recipient_cap_fraction,.001,.1)||!number(p.heal.recipient_window,.1,30)))return false;
    if(kind==='self_root_heal'&&(!object(p.heal)||!number(p.heal.fraction_per_tick,.001,.1)||JSON.stringify(p.heal.ticks)!=='[1,2,3]'||!number(p.heal.break_damage_fraction,.001,.5)))return false;
    if(kind==='root_nodes'&&(!object(p.auxiliary)||p.auxiliary.count!==2||!number(p.auxiliary.hp_fraction,.001,.2)||p.auxiliary.reward!==false||p.auxiliary.buffable!==false||p.auxiliary.element!==null||!object(p.hit_group)||!number(g.pool_radius,1,200)||!Array.isArray(g.pool_release_offsets)||g.pool_release_offsets.length!==3))return false;
    if(kind==='root_phase'&&(!Array.isArray(g.y_offsets)||JSON.stringify(g.y_offsets)!=='[-90,90,0]'||!object(p.sequence)||p.sequence.spent_after_admission!==true||p.sequence.death_cancels!==true))return false;
    if(kind==='three_heads'&&(!Array.isArray(g.offsets_degrees)||JSON.stringify(g.offsets_degrees)!=='[-60,60,0]'||!number(g.radius,1,500)||!number(g.angle_degrees,1,180)))return false;
    if(kind==='hydra_heal'&&(!object(p.heal)||!number(p.heal.success_fraction,.001,.1)||!number(p.heal.break_damage_fraction,.001,.5)||!number(p.heal.break_defense_penalty,.001,.5)||!number(p.heal.penalty_duration,.1,10)))return false;
    return true;
}

// C291 stays closed until the Arc 4 client controller, restore and VFX gates pass.
const ARC4_MODE_RUNTIME_READY = true;
function validArc4ModeSkillParams(payload: any): boolean {
    const obj=(v:any):boolean=>!!v&&typeof v==='object'&&!Array.isArray(v);
    const finite=(v:any):boolean=>typeof v==='number'?Number.isFinite(v):Array.isArray(v)?v.every(finite):obj(v)?Object.values(v).every(finite):true;
    const number=(v:any,min=0,max=1000000):boolean=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
    const p=payload&&payload.params;
    if(!obj(p)||p.schema_version!==4||p.arc_id!=='arc_iron_bastion'||!finite(p))return false;
    if(['timing','trigger','geometry','damage','target','limits','interrupt','visual','arena_limits'].some(k=>!obj(p[k])))return false;
    const shapes:{[key:string]:string}={vent:'sector',overpressure:'disk',piercing_shot:'lane',fan_follow:'projectile_fan',dash:'capsule',anchor_burst:'disk',front_guard:'frontal_guard',shield_counter:'sector',cannon:'lane',cannon_phase:'disk_sequence',open_core:'self_vulnerability',mecha_phase:'lane_sector_sequence'};
    const events:{[key:string]:string}={vent:'basic_completed',overpressure:'hp_threshold',piercing_shot:'basic_completed',fan_follow:'parent_release',dash:'target_in_range',anchor_burst:'parent_endpoint',front_guard:'target_in_range',shield_counter:'parent_natural_end',cannon:'replace_boss_cast',cannon_phase:'hp_threshold',open_core:'active_boss_cast_completed',mecha_phase:'hp_threshold'};
    const kind=p.behaviour,g=p.geometry;
    if(!shapes[kind]||g.shape!==shapes[kind]||p.trigger.event!==events[kind])return false;
    if(['windup','recovery','cooldown','initial_delay'].some(k=>!number(p.timing[k],0,120))||p.timing.windup<=0||p.timing.initial_delay<=0)return false;
    if(p.timing.cooldown===0&&p.trigger.once!==true)return false;
    if(payload.element!==p.damage.element||!['metal','neutral'].includes(payload.element)||!number(p.damage.coefficient,0,10)||p.damage.allow_crit!==false||p.damage.inherit_basic_effects!==false)return false;
    if((p.damage.coefficient===0)!==(payload.element==='neutral'))return false;
    if(p.target.retarget!==false||!number(p.target.max_pending_seconds,.01,30)||p.limits.consume_on_cancel!==true||p.limits.max_instances!==1)return false;
    if(p.visual.package!=='metal'||p.visual.raw_snapshot!==false||!/^VFX-4-a4_[a-z_]+-(epic|legend)$/.test(p.visual.binding)||!p.visual.binding.endsWith(payload.id==='arc_mode_epic'?'-epic':'-legend'))return false;
    if(JSON.stringify(p.interrupt.effective_cc)!==JSON.stringify(['stun','holy_stun','freeze','knockback'])||p.interrupt.root_cancels!==false||p.interrupt.slow_cancels!==false)return false;
    if(!number(p.arena_limits.creep_hazard_tokens,1,8)||p.arena_limits.boss_major_sequences!==1||!number(p.arena_limits.max_boss_markers,1,24))return false;
    if(['vent','overpressure','anchor_burst','shield_counter'].includes(kind)&&!number(g.radius,1,500))return false;
    if(['piercing_shot','cannon'].includes(kind)&&(!number(g.length,1,700)||!number(g.width,1,100)))return false;
    if(kind==='fan_follow'&&(g.count!==2||!number(g.radius,1,20)||!number(g.speed,1,1000)||JSON.stringify(g.angles_degrees)!=='[-25,25]'||!obj(p.hit_group)||p.hit_group.max_hits_per_target!==1))return false;
    if(kind==='dash'&&(!number(g.length,1,500)||!number(g.width,1,100)||!number(g.speed,1,1000)))return false;
    if(kind==='front_guard'&&(!obj(p.guard)||g.angle_degrees!==120||g.duration!==3||g.turn_speed_degrees!==60||p.guard.direct_hit_multiplier!==.65||p.guard.missing_direction_no_reduction!==true))return false;
    if(kind==='cannon_phase'&&(!Array.isArray(g.mark_offsets)||JSON.stringify(g.mark_offsets)!=='[0,0.8,1.6]'||JSON.stringify(g.release_offsets)!=='[1.8,2.6,3.4]'||!obj(p.sequence)))return false;
    if(['open_core','mecha_phase'].includes(kind)&&(!obj(p.vulnerability)||p.vulnerability.defense_penalty!==.2||p.vulnerability.duration!==2.5))return false;
    return true;
}

// C292 client runtime is compiled with schema5; publication is a separate local operation.
const ARC5_MODE_RUNTIME_READY = true;
function validArc5ModeSkillParams(payload:any):boolean {
    const obj=(v:any):boolean=>!!v&&typeof v==='object'&&!Array.isArray(v);
    const number=(v:any,min=0,max=1000000):boolean=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
    const finite=(v:any):boolean=>typeof v==='number'?Number.isFinite(v):Array.isArray(v)?v.every(finite):obj(v)?Object.values(v).every(finite):true;
    const p=payload&&payload.params;
    if(!obj(p)||p.schema_version!==5||p.arc_id!=='arc_titan_realm'||!finite(p))return false;
    if(['timing','trigger','geometry','damage','target','limits','interrupt','visual','arena_limits'].some(k=>!obj(p[k])))return false;
    const shapes:{[key:string]:string}={gravity_orb:'projectile',collapse:'disk',quake:'disk',quake_line:'lane_sequence',dash:'capsule',sand_pop:'disk',stone_shell:'self_shell',shell_break:'disk_group',fault_lines:'lane_group',earth_phase:'disk_annulus_sequence',earth_nodes:'node_lanes',dragon_phase:'lane_sequence'};
    const events:{[key:string]:string}={gravity_orb:'basic_completed',collapse:'parent_pool_last_second',quake:'target_in_range',quake_line:'parent_release',dash:'target_in_range',sand_pop:'parent_endpoint',stone_shell:'target_in_range',shell_break:'parent_damage_break',fault_lines:'replace_boss_cast',earth_phase:'hp_threshold',earth_nodes:'replace_boss_cast',dragon_phase:'hp_threshold'};
    const fields:{[key:string]:string[]}={gravity_orb:['radius','speed','range','pool_radius','pool_duration'],collapse:['radius'],quake:['radius','range'],quake_line:['length','width','warning_duration'],dash:['length','width','speed'],sand_pop:['radius'],stone_shell:['duration','hp_fraction'],shell_break:['radius','offset'],fault_lines:['length','width','range'],earth_phase:['radius','inner_radius','outer_radius','step_delay'],earth_nodes:['length','width','node_offset','node_hp_fraction'],dragon_phase:['length','width','warning_duration']};
    const kind=p.behaviour,g=p.geometry;
    if(!shapes[kind]||g.shape!==shapes[kind]||p.trigger.event!==events[kind])return false;
    const epic=['gravity_orb','quake','dash','stone_shell','fault_lines','earth_nodes'].includes(kind);
    if(payload.id!==(epic?'arc_mode_epic':'arc_mode_legend'))return false;
    if(['windup','recovery','cooldown','initial_delay'].some(k=>!number(p.timing[k],0,120))||p.timing.windup<=0||p.timing.initial_delay<=0||p.timing.cooldown===0&&p.trigger.once!==true)return false;
    const element=kind==='stone_shell'?'neutral':'earth';
    if(payload.element!==element||p.damage.element!==element||!number(p.damage.coefficient,0,10)||(p.damage.coefficient===0)!==(element==='neutral')||p.damage.allow_crit!==false||p.damage.inherit_basic_effects!==false)return false;
    if(p.target.lock!=='cast_start'||p.target.retarget!==false||!number(p.target.max_pending_seconds,.01,30)||p.limits.max_instances!==1||p.limits.consume_on_cancel!==true)return false;
    if(p.visual.package!=='earth'||p.visual.raw_snapshot!==false||!/^VFX-5-a5_[a-z_]+-(epic|legend)$/.test(p.visual.binding)||!p.visual.binding.endsWith(epic?'-epic':'-legend'))return false;
    if(JSON.stringify(p.interrupt.effective_cc)!=='["stun","holy_stun","freeze","knockback"]'||p.interrupt.root_cancels!==false||p.interrupt.slow_cancels!==false||!number(p.interrupt.control_recovery,.1,3))return false;
    if(!number(p.arena_limits.creep_hazard_tokens,1,8)||p.arena_limits.boss_major_sequences!==1||!number(p.arena_limits.max_boss_markers,1,24))return false;
    if(fields[kind].some(k=>!number(g[k],.001,1000)))return false;
    if(kind==='gravity_orb'&&(!obj(p.status)||p.status.id!=='slow'||!number(p.status.percent,0,.5)||!number(p.status.duration,.01,5)||!number(p.trigger.count,1,20)||p.trigger.replaces_next_basic!==true))return false;
    if(kind==='stone_shell'&&(g.hp_fraction>.1||g.duration>5||!obj(p.shield)||p.shield.max_same_group!==true||p.shield.expiry_emits_break!==false||p.shield.root_owner!==true))return false;
    if(['fault_lines','shell_break','earth_nodes'].includes(kind)&&(!obj(p.hit_group)||p.hit_group.max_hits_per_target!==1))return false;
    if(kind==='quake'&&(!obj(p.charge_interrupt)||!number(p.charge_interrupt.hp_fraction,.01,.5)||p.charge_interrupt.shield_damage_counts!==false))return false;
    if(kind==='dash'&&(!obj(p.trail)||['width','warning_duration','duration','slow_fraction'].some(k=>!number(p.trail[k],.001,100))||p.trail.slow_fraction>.5||p.trail.warning_duration>p.timing.windup||p.trail.max_instances!==1||p.trail.damage!==0))return false;
    if(kind==='earth_nodes'&&g.node_hp_fraction>.1)return false;
    if(kind==='shell_break'&&(!obj(p.vulnerability)||!number(p.vulnerability.defense_penalty,0,.5)||!number(p.vulnerability.duration,.01,5)))return false;
    if(kind==='earth_phase'&&g.inner_radius>=g.outer_radius)return false;
    if(['earth_phase','dragon_phase'].includes(kind)&&(!obj(p.sequence)||p.sequence.spent_after_admission!==true||p.sequence.death_cancels!==true||!number(p.sequence.step_recovery,.1,3)||!number(p.trigger.threshold,.01,1)||p.trigger.once!==true))return false;
    if(['quake','stone_shell'].includes(kind)&&!number(p.trigger.range,1,1000))return false;
    if(kind==='dash'&&(!number(p.trigger.min_range,0,500)||!number(p.trigger.max_range,1,1000)||p.trigger.min_range>=p.trigger.max_range))return false;
    const parents:{[key:string]:string}={collapse:'gravity_orb',quake_line:'quake',sand_pop:'dash',shell_break:'stone_shell',fault_lines:'earth_stones',earth_nodes:'earth_dragon'};
    if(parents[kind]&&p.trigger.parent!==parents[kind])return false;
    const arrays:{[key:string]:any}={quake_line:{release_offsets:[1,1.7]},shell_break:{angles_degrees:[0,120,240]},fault_lines:{angles_degrees:[-35,35]},earth_nodes:{angles_degrees:[-35,0,35]},dragon_phase:{angles_degrees:[-40,40,0],release_offsets:[0,1,2]}};
    if(arrays[kind]&&Object.keys(arrays[kind]).some(k=>JSON.stringify(g[k])!==JSON.stringify(arrays[kind][k])))return false;
    return true;
}

// C293 schema6 admission. Runtime-ready is distinct from catalog publication.
const ARC6_MODE_RUNTIME_READY = true;
function validArc7ModeSkillParams(payload:any):boolean {
    const obj=(v:any):boolean=>!!v&&typeof v==='object'&&!Array.isArray(v);
    const num=(v:any,min=0,max=1000000):boolean=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
    const finite=(v:any):boolean=>typeof v==='number'?Number.isFinite(v):Array.isArray(v)?v.every(finite):obj(v)?Object.values(v).every(finite):true;
    const p=payload&&payload.params;
    const recipes=["heavy_fist", "outer_ring", "flank_dash", "return_dash", "claw_charge", "claw_marks", "charge_shot", "bone_split", "hunt_roar", "blood_pounce", "poison_pool", "tail_sweep", "armored_dash", "rhino_ring", "tiger_follow", "tiger_phase", "feather_marks", "vermilion_phase"]; const kinds=recipes.concat(["dash"]);
    if(!obj(p)||p.schema_version!==7||p.arc_id!=='arc_van_yeu_co_linh'||!finite(p)||!kinds.includes(p.behaviour))return false;
    if(!['arc_mode_epic','arc_mode_legend'].includes(payload.id)||['timing','trigger','geometry','damage','target','limits','interrupt','visual','arena_limits'].some(k=>!obj(p[k])))return false;
    const kind=p.behaviour,t=p.trigger;
    const events=["native_count","native_completed","parent_endpoint","parent_release","target_in_range","bloodline","hp_threshold"];
    if(['windup','recovery','cooldown','initial_delay'].some(k=>!num(p.timing[k],0,120))||p.timing.windup<=0||kind!=='death_burst'&&p.timing.initial_delay<=0||p.timing.cooldown===0&&t.once!==true)return false;
    if(!events.includes(t.event)||p.target.lock!=='cast_start'||p.target.retarget!==false||!num(p.target.max_pending_seconds,.01,30)||p.limits.max_instances!==1||p.limits.consume_on_cancel!==true)return false;
    if(!['neutral','metal','water','wood','fire','earth'].includes(payload.element)||p.damage.element!==payload.element||!num(p.damage.coefficient,0,10)||(p.damage.coefficient===0)!==(payload.element==='neutral')||p.damage.allow_crit!==false||p.damage.inherit_basic_effects!==false)return false;
    if(JSON.stringify(p.interrupt.effective_cc)!=='["stun","holy_stun","freeze","knockback"]'||p.interrupt.root_cancels!==false||p.interrupt.slow_cancels!==false||!num(p.interrupt.control_recovery,.1,3))return false;
    if(!['ape','leopard','bear','bone','lion','croc','rhino','tiger','vermilion'].includes(p.visual.package)||p.visual.raw_snapshot!==false||typeof p.visual.binding!=='string'||!p.visual.binding.startsWith('VFX-7-')||!p.visual.binding.endsWith(payload.id==='arc_mode_epic'?'-epic':'-legend'))return false;
    if(!num(p.arena_limits.creep_hazard_tokens,1,8)||p.arena_limits.boss_major_sequences!==1||!num(p.arena_limits.max_boss_markers,1,24))return false;
    if(!Array.isArray(p.timeline)||!p.timeline.length||p.timeline.length>8)return false;
    const seen=new Set(),fields:any={disk:['radius'],annulus:['inner_radius','outer_radius'],forward_lane:['length','width'],sector:['radius','angle_degrees'],capsule:['length','width','speed'],projectile:['radius','range','speed'],self:[]};
    for(const e of p.timeline){
        if(!obj(e)||!obj(e.geometry)||typeof e.id!=='string'||!e.id||e.id.length>80||seen.has(e.id)||!['self','target'].includes(e.anchor))return false;seen.add(e.id);
        if(!num(e.warning,0,120)||!num(e.release,0,120)||e.release<e.warning||!num(e.angle_degrees,-360,360)||!num(e.offset_forward,-1000,1000)||!num(e.offset_normal,-1000,1000)||!num(e.step,0,8))return false;
        const g=e.geometry;if(!fields[g.shape]||fields[g.shape].some((k:string)=>!num(g[k],.001,1000)))return false;
        if(g.shape==='annulus'&&g.inner_radius>=g.outer_radius||g.duration!==undefined&&!num(g.duration,0,6))return false;
        if(['sample_target','is_dot','no_damage'].some(k=>g[k]!==undefined&&typeof g[k]!=='boolean'))return false;
    }
    if(!recipes.includes(p.recipe)||p.behaviour!==(['flank_dash','return_dash','blood_pounce','armored_dash','tiger_follow'].includes(p.recipe)?'dash':p.recipe))return false;
    if(t.event==='bloodline'&&!num(t.preactivated_delay,2,2))return false;
    if(p.hit_group!==undefined&&(!obj(p.hit_group)||p.hit_group.max_hits_per_target!==1))return false;
    if(t.event==='native_count'&&(!['C01','C03','C04','C05','C06','C07'].includes(t.parent)||!num(t.count,1,3)||!num(t.max_range,1,500)))return false;
    if(t.event==='target_in_range'&&!num(t.range,1,500)||t.event==='hp_threshold'&&!num(t.threshold,.01,1))return false;
    if(['native_completed','parent_endpoint','parent_release'].includes(t.event)&&typeof t.parent!=='string')return false;
    if(p.recipe.endsWith('_phase')&&(!obj(p.sequence)||!num(p.sequence.step_recovery,.1,3)))return false;
    if(kind==='dash'&&['length','width','speed'].some(k=>!num(p.geometry[k],1,500)))return false;
    if(p.timeline.some((e:any)=>e.geometry.coefficient!==undefined&&!num(e.geometry.coefficient,0,2)))return false;
    if(p.recipe==='hunt_roar'&&(!obj(p.buff)||p.buff.move_multiplier!==1.15||p.buff.attack_multiplier!==1.1||p.buff.exhaustion_multiplier!==.85))return false;
    if(p.recipe==='armored_dash'&&(!obj(p.guard)||p.guard.direct_hit_multiplier!==.8||p.guard.miss_duration!==1.5||p.guard.miss_defense_penalty!==.2))return false;
    if(p.recipe==='flank_dash'&&(!obj(p.sidestep)||p.sidestep.distance!==80||p.sidestep.duration!==.4))return false;
    if(['claw_charge','charge_shot'].includes(p.recipe)&&(!obj(p.charge_interrupt)||p.charge_interrupt.hp_fraction!==.08))return false;
    return true;
}

function validArc6ModeSkillParams(payload:any):boolean {
    const obj=(v:any):boolean=>!!v&&typeof v==='object'&&!Array.isArray(v);
    const num=(v:any,min=0,max=1000000):boolean=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
    const finite=(v:any):boolean=>typeof v==='number'?Number.isFinite(v):Array.isArray(v)?v.every(finite):obj(v)?Object.values(v).every(finite):true;
    const p=payload&&payload.params;
    const kinds=['charged_stack','shield_pulse','dash','afterimage','charge_shot','impact_ring','lance','lance_sides','vent','outer_ring','root_shot','seed','follow_shot','quake','quake_line','spore','death_burst','heal_allies','ally_link','front_guard','shield_counter','piercing_shot','fan_follow','stone_shell','shell_break','ember','heavy_guard','double_heavy','wraith_check','wraith_phase'];
    if(!obj(p)||p.schema_version!==6||p.arc_id!=='arc_ngu_to_quy_khu'||!finite(p)||!kinds.includes(p.behaviour))return false;
    if(!['arc_mode_epic','arc_mode_legend'].includes(payload.id)||['timing','trigger','geometry','damage','target','limits','interrupt','visual','arena_limits'].some(k=>!obj(p[k])))return false;
    const kind=p.behaviour,t=p.trigger;
    const events=['basic_hit','basic_completed','shield_damage_break','armed_parent','target_in_range','parent_endpoint','parent_release','stationary_target','shield_activated','death_commit','injured_ally','hp_threshold','parent_natural_end','parent_damage_break','replace_armed_parent','replace_boss_cast'];
    if(['windup','recovery','cooldown','initial_delay'].some(k=>!num(p.timing[k],0,120))||p.timing.windup<=0||kind!=='death_burst'&&p.timing.initial_delay<=0||p.timing.cooldown===0&&t.once!==true)return false;
    if(!events.includes(t.event)||p.target.lock!=='cast_start'||p.target.retarget!==false||!num(p.target.max_pending_seconds,.01,30)||p.limits.max_instances!==1||p.limits.consume_on_cancel!==true)return false;
    if(!['neutral','metal','water','wood','fire','earth'].includes(payload.element)||p.damage.element!==payload.element||!num(p.damage.coefficient,0,10)||(p.damage.coefficient===0)!==(payload.element==='neutral')||p.damage.allow_crit!==false||p.damage.inherit_basic_effects!==false)return false;
    if(JSON.stringify(p.interrupt.effective_cc)!=='["stun","holy_stun","freeze","knockback"]'||p.interrupt.root_cancels!==false||p.interrupt.slow_cancels!==false||!num(p.interrupt.control_recovery,.1,3))return false;
    if(!['ice','fire','wood','metal','earth','wraith'].includes(p.visual.package)||p.visual.raw_snapshot!==false||p.visual.quy_khu!==true||typeof p.visual.binding!=='string'||!p.visual.binding.startsWith('VFX-6-')||!p.visual.binding.endsWith(payload.id==='arc_mode_epic'?'-epic':'-legend'))return false;
    if(!num(p.arena_limits.creep_hazard_tokens,1,8)||p.arena_limits.boss_major_sequences!==1||!num(p.arena_limits.max_boss_markers,1,24))return false;
    if(!Array.isArray(p.timeline)||!p.timeline.length||p.timeline.length>8)return false;
    const seen=new Set(),fields:any={disk:['radius'],annulus:['inner_radius','outer_radius'],forward_lane:['length','width'],sector:['radius','angle_degrees'],capsule:['length','width','speed'],projectile:['radius','range','speed'],self:[]};
    for(const e of p.timeline){
        if(!obj(e)||!obj(e.geometry)||typeof e.id!=='string'||!e.id||e.id.length>80||seen.has(e.id)||!['self','target'].includes(e.anchor))return false;seen.add(e.id);
        if(!num(e.warning,0,120)||!num(e.release,0,120)||e.release<e.warning||!num(e.angle_degrees,-360,360)||!num(e.offset_forward,-1000,1000)||!num(e.offset_normal,-1000,1000)||!num(e.step,0,8))return false;
        const g=e.geometry;if(!fields[g.shape]||fields[g.shape].some((k:string)=>!num(g[k],.001,1000)))return false;
        if(g.shape==='annulus'&&g.inner_radius>=g.outer_radius||g.duration!==undefined&&!num(g.duration,0,6))return false;
        if(['sample_target','is_dot','no_damage'].some(k=>g[k]!==undefined&&typeof g[k]!=='boolean'))return false;
    }
    if(['wraith_check','wraith_phase'].includes(kind)&&(payload.element!=='earth'||!['mid','final'].includes(p.encounter)))return false;
    if(kind==='dash'&&(!num(p.geometry.length,1,500)||!num(p.geometry.speed,1,1000)))return false;
    const controls:any={front_guard:'guard',heavy_guard:'buff',stone_shell:'shield',shell_break:'vulnerability',heal_allies:'heal',ally_link:'link',wraith_phase:'sequence'};
    if(controls[kind]&&!obj(p[controls[kind]]))return false;
    const numericControls:any={front_guard:{guard:['direct_hit_multiplier','slow_fraction'],geometry:['angle_degrees','turn_speed_degrees','duration']},heavy_guard:{buff:['defense_increase','duration']},shell_break:{vulnerability:['defense_penalty','duration']},heal_allies:{heal:['fraction','max_recipients','radius','recipient_window','recipient_cap_fraction']},ally_link:{link:['duration','range','break_range','check_interval','normal_multiplier']},wraith_phase:{sequence:['step_recovery'],status:['percent','duration']},vent:{status:['percent','duration']}};
    if(numericControls[kind]&&Object.keys(numericControls[kind]).some(k=>!obj(p[k])||numericControls[kind][k].some((field:string)=>!num(p[k][field],.001,1000))))return false;
    if(p.hit_group!==undefined&&(!obj(p.hit_group)||p.hit_group.max_hits_per_target!==1))return false;
    if(kind==='heal_allies'&&(p.heal.fraction>.02||p.heal.recipient_cap_fraction>.02||p.heal.max_recipients>3))return false;
    if(kind==='ally_link'&&(p.link.normal_multiplier>1||p.link.break_range<p.link.range||p.link.check_interval>.2))return false;
    if(kind==='front_guard'&&(p.guard.direct_hit_multiplier>1||p.guard.slow_fraction>1))return false;
    if(kind==='wraith_phase'&&(p.sequence.spent_after_admission!==true||p.sequence.death_cancels!==true))return false;

    if(kind==='stone_shell'&&(!num(p.geometry.hp_fraction,.001,.1)||!num(p.geometry.duration,.01,5)))return false;
    if(['charge_shot','root_shot','quake'].includes(kind)&&(!obj(p.charge_interrupt)||!num(p.charge_interrupt.hp_fraction,.01,.5)||p.charge_interrupt.shield_damage_counts!==false))return false;
    if(kind==='wraith_check'&&!num(p.skip_last_hp_fraction,.01,.5))return false;
    if(t.event==='basic_hit'&&(!num(t.count,1,20)||!num(t.reset_seconds,.01,30)))return false;
    if(['armed_parent','replace_armed_parent','replace_boss_cast','parent_endpoint','parent_release','parent_natural_end','parent_damage_break'].includes(t.event)&&(typeof t.parent!=='string'||!kinds.concat(['wraith_volley']).includes(t.parent)))return false;
    if(t.event==='armed_parent'&&!['parent_release','parent_endpoint'].includes(t.parent_event))return false;
    if(['basic_hit','basic_completed'].includes(t.event)&&t.count!==undefined&&!num(t.count,1,20))return false;
    if(['armed_parent','replace_armed_parent','hp_threshold'].includes(t.event)&&!num(t.threshold,.01,1))return false;
    if(['target_in_range','stationary_target','shield_activated'].includes(t.event)&&!num(t.range,1,1000))return false;
    if(t.event==='stationary_target'&&!num(t.seconds,.01,10))return false;
    if(t.event==='injured_ally'&&(!num(t.radius,1,500)||!num(t.min_missing_fraction,.001,1)))return false;
    return true;
}

// C239 native executor admission mirrors client validation; no runtime fallback.
// C306 survival payload, mirrored by LateArcResilience.valid.
function validLateArcResilience(p:any):boolean {
    if(!p||p.version!==1||!["block","veil","blink","ward","last_stand","carapace"].includes(p.mode))return false;
    const bounds:{[key:string]:number[]}={charges:[0,3],hp_threshold:[0,1],duration:[0,5],cooldown:[0,60],shield_fraction:[0,.5],blink_distance:[0,240],recharge_quiet:[0,30],break_attack_multiplier:[1,2],break_attack_seconds:[0,10]};
    if(Object.keys(bounds).some(k=>typeof p[k]!=="number"||!Number.isFinite(p[k])||p[k]<bounds[k][0]||p[k]>bounds[k][1])||!Number.isInteger(p.charges))return false;
    if(["block","ward"].includes(p.mode)&&p.cooldown<=0)return false;
    if(["blink","veil","last_stand"].includes(p.mode)&&(p.charges<1||p.duration<=0||p.hp_threshold<=0))return false;
    if(["ward","carapace"].includes(p.mode)&&p.shield_fraction<=0)return false;
    return !(p.mode==="carapace"&&p.recharge_quiet>0&&p.cooldown<=0);
}

function validNativeSkillPayload(skill:any, payload:any):boolean {
    if(skill.id==="boss_elemental_resistance") {
        const bonus=payload&&payload.params&&payload.params.element_resist_bonus_pct;
        return skill.executor==="enemy_trait"&&skill.element==="neutral"&&payload&&payload.id===skill.id&&payload.element==="neutral"&&typeof bonus==="number"&&Number.isFinite(bonus)&&bonus>=0&&bonus<=75;
    }
    const survival=payload&&payload.params&&payload.params.resilience;
    if(survival!==undefined&&(skill.executor!=="enemy_trait"||skill.element!=="neutral"||!validLateArcResilience(survival)))return false;
    if (String(skill.id || "").startsWith("thien_ma_")) return validThienMaPayload(skill,payload);
    const policy=payload&&(payload.cast_policy||payload.params&&payload.params.cast_policy);
    if(policy&&(policy.version!==1||policy.warning_seconds<2||policy.warning_seconds>120||!Number.isFinite(policy.warning_seconds)||!Number.isFinite(policy.interrupt_recovery)||policy.interrupt_recovery<=0||policy.lock_at!=='cast_start'||policy.cancel_consumes_cooldown!==true||typeof policy.silence_interrupts!=='boolean'))return false;

    if(policy && skill.executor==='enemy_cast') {
        if(['active_warning_time','hp_interrupt_fraction','projectile_hit_radius','projectile_lifetime'].some(key=>typeof policy[key]!=='number'||!Number.isFinite(policy[key])) ||
            policy.active_warning_time!==0||policy.hp_interrupt_fraction<0||policy.hp_interrupt_fraction>1||policy.projectile_hit_radius<=0||policy.projectile_lifetime<=0||policy.projectile_lifetime>120||
            (policy.active_duration!==undefined && (typeof policy.active_duration!=='number'||!Number.isFinite(policy.active_duration)||policy.active_duration<=0||policy.active_duration>120)))return false;
    }
    if (payload && ["arc_mode_epic","arc_mode_legend"].includes(payload.id)) {
        return skill.executor === "enemy_trait" && payload.element === skill.element &&
            (payload.params && payload.params.schema_version === 7 ? validArc7ModeSkillParams(payload) :
            (payload.params && payload.params.schema_version === 6 ? ARC6_MODE_RUNTIME_READY && validArc6ModeSkillParams(payload) :
                payload.params && payload.params.schema_version === 5 ? ARC5_MODE_RUNTIME_READY && validArc5ModeSkillParams(payload) :
                payload.params && payload.params.schema_version === 4 ? ARC4_MODE_RUNTIME_READY && validArc4ModeSkillParams(payload) :
                payload.params && payload.params.schema_version === 3 ? ARC3_MODE_RUNTIME_READY && validArc3ModeSkillParams(payload) :
                payload.params && payload.params.schema_version === 2 ? ARC2_MODE_RUNTIME_READY && validArc2ModeSkillParams(payload) : validArcModeSkillParams(payload)));
    }
    const castTypes=["wood_swamp", "basic_attack", "beast_melee", "beast_dash", "beast_bolt", "tiger_claw", "tiger_pounce", "tiger_roar", "tiger_bloodline", "vermilion_volley", "vermilion_sweep", "vermilion_rain", "vermilion_domain", "ice_claw", "ice_pillar", "ice_bolt", "ice_trinity", "ice_linglong", "fire_claw", "fire_ball", "fire_stomp", "fire_meteor", "fire_formation", "wood_bolt", "wood_vine", "wood_soul", "metal_slash", "metal_bolt", "metal_punch", "metal_shatter", "metal_fist", "earth_punch", "earth_orb", "earth_stones", "earth_dragon", "wraith_volley", "wraith_binding", "wraith_calamity", "wraith_ultimate", "slam_aoe", "control_resistance_over_time"], traitIds=["haste", "damage_shield", "defense_aura", "max_hp_buff", "pierce_guard", "debuff_resistance", "defense_buff", "damage_reflect", "invincible", "beast_bloodline", "regeneration", "ma_uyen_combat_trait", "ma_uyen_stealth", "ma_uyen_suppression", "ma_uyen_phase", "ma_uyen_rebirth"];
    const validNumbers=(value:any):boolean=>{
        if(typeof value==="number")return Number.isFinite(value);
        if(Array.isArray(value))return value.every(validNumbers);
        if(value&&typeof value==="object")return Object.keys(value).every(key=>validNumbers(value[key])&&(!["radius","range","cooldown","warning_time","damage_multiplier"].includes(key)||typeof value[key]!=="number"||value[key]>=0));
        return true;
    };
    return !!payload&&typeof payload==="object"&&!Array.isArray(payload)&&!!(payload.id||payload.type)&&payload.element===skill.element&&validNumbers(payload)&&(skill.executor==="enemy_cast"?castTypes.indexOf(payload.type)>=0:skill.executor==="enemy_trait"&&traitIds.indexOf(payload.id)>=0&&!!payload.params&&typeof payload.params==="object"&&!Array.isArray(payload.params));
}

function validThienMaPayload(skill: any, payload: any): boolean {
    const p=payload&&payload.params, passives=["WK-3","WK-4","AS-4","MG-4","GT-3","GT-4","DR-4","EM-4"];
    const recipes=["WK-B","WK-1","WK-2","WK-3","WK-4","AS-B","AS-1","AS-2","AS-3","AS-4","MG-B","MG-1","MG-2","MG-3","MG-4","GT-B","GT-1","GT-2","GT-3","GT-4","DR-B","DR-1","DR-2","DR-3","DR-4","EM-B","EM-1","EM-2","EM-3","EM-4"];
    if(!p||p.schema_version!==9||!recipes.includes(p.recipe)||payload.id!==skill.id||payload.element!==skill.element||p.passive!==passives.includes(p.recipe)||(skill.executor==="enemy_trait")!==p.passive||!Number.isInteger(p.tier)||p.tier<1||p.tier>6) return false;
    const finiteTree=(v:any):boolean=>typeof v==="number"?Number.isFinite(v):Array.isArray(v)?v.every(finiteTree):v&&typeof v==="object"?Object.keys(v).every(k=>finiteTree(v[k])):true;
    if(!finiteTree(p)||skill.id!=="thien_ma_"+p.recipe.toLowerCase().replace("-","_")||p.grand!==(p.tier>=4)||p.support!==["MG-3","GT-2"].includes(p.recipe))return false;
    const bounded=(k:string,min:number,max:number):boolean=>typeof p[k]==="number"&&p[k]>=min&&p[k]<=max;
    if(!bounded("cooldown",p.passive?0:.1,120)||!bounded("warning_seconds",p.recipe.endsWith("-B")?0:2,2)||!bounded("stagger_window",0,10)||!bounded("heal_every",1,20)||!Number.isInteger(p.heal_every)||!bounded("heal_icd",.1,60)||!bounded("heal_cap_fraction",0,.25)||!bounded("heal_fraction",0,p.heal_cap_fraction)||!bounded("shield_fraction",0,.5)||!bounded("defense_multiplier",1,3)||!bounded("control_multiplier",0,1)||!bounded("buff_multiplier",1,2)||!bounded("phase_atk_multiplier",1,3)||!bounded("phase_cooldown_multiplier",.2,1))return false;
    if(p.recipe==="EM-4" && (p.resilience===undefined || Object.keys(p).some(k=>k.startsWith("expire_")))) {
        if (!Array.isArray(p.phase_thresholds) || p.phase_thresholds.length!==2) return false;
        if(p.resilience!==undefined || !bounded("duration",.1,4.5) || !bounded("shield_fraction",.0001,.5)
            || !bounded("break_vulnerability_bonus",0,2) || !bounded("break_vulnerability_seconds",.1,60)
            || !bounded("break_stagger_seconds",0,10) || !bounded("break_hp_fraction",0,.25) || !bounded("break_hp_floor",0,1)
            || !bounded("expire_heal_fraction",0,.25) || !bounded("expire_nova_radius",65,550)
            || !bounded("expire_nova_atk_multiplier",.01,10) || !bounded("expire_pushback_px",1,500)
            || !bounded("expire_next_skill_bonus",0,2) || !bounded("expire_next_skill_seconds",.1,60)) return false;
    }
    if(!Array.isArray(p.phase_thresholds)||p.phase_thresholds.length<1||p.phase_thresholds.length>2||p.phase_thresholds.some((n:any,i:number)=>typeof n!=="number"||n<=0||n>=1||i>0&&n>=p.phase_thresholds[i-1]))return false;
    if(!p.arena_limits||!Number.isInteger(p.arena_limits.creep_tokens)||p.arena_limits.creep_tokens<1||p.arena_limits.creep_tokens>12||p.arena_limits.boss_sequences!==1)return false;
    for(const key of ["range","duration","finish_seconds"])if(typeof p[key]!=="number"||!Number.isFinite(p[key])||p[key]<=0)return false;
    if(!Array.isArray(p.events)||p.events.length>32||!p.passive&&payload.type!=="thien_ma")return false;
    const ids=new Set<string>();
    for(const e of p.events){
        if(!e||ids.has(e.id)||!/^e\d+$/.test(e.id)||!Number.isFinite(e.coefficient)||e.coefficient<0)return false;
        ids.add(e.id);
        if(!validLockedEnemyCast({id:skill.id,kind:"area",cast_events:[e]}))return false;
        if(e.pull_px!==undefined&&(typeof e.pull_px!=="number"||!Number.isFinite(e.pull_px)||e.pull_px<-240||e.pull_px>240))return false;
        if(e.status!==undefined&&(!["slow","root","stun"].includes(e.status)||typeof e.status_seconds!=="number"||e.status_seconds<=0||e.status_seconds>3))return false;
        if(/^(DR|EM)-[123]$/.test(p.recipe)&&e.release_at-(e.warning_at||0)<2)return false;
    }
    return true;
}

function validLockedEnemyCast(skill: any): boolean {
    const events = skill.cast_events;
    if (skill.kind !== "area" || !Array.isArray(events) || events.length < 1 || events.length > 32) return false;
    const boss = /^arc8_ma_(quan|vuong)_/.test(skill.id);
    const ids = new Set<string>();
    const finite = (value: any): boolean => typeof value === "number" && Number.isFinite(value);
    for (const event of events) {
        if (!event || !/^[a-z0-9_-]{1,64}$/.test(event.id || "") || typeof event.id !== "string" || ids.has(event.id)) return false;
        ids.add(event.id);
        if (!["lane", "sector", "disk", "annulus"].includes(event.shape)) return false;
        const warning = event.warning_at ?? 0, release = event.release_at ?? 0;
        const hit = event.hit_at ?? release, end = event.hit_end ?? hit;
        const inner = event.inner_radius ?? 0;
        if (![warning, release, hit, end, event.radius, inner, event.forward_offset ?? 0, event.lateral_offset ?? 0].every(finite)) return false;
        if (warning < 0 || release < warning || hit < release || end < hit || event.radius <= 0 || inner < 0 || inner >= event.radius) return false;
        if (boss && (release - warning < 0.999999 || release - warning > 2.000001)) return false;
        if (event.shape === "lane" && (!finite(event.length) || event.length <= 0)) return false;
        if (event.shape === "sector" && (!finite(event.half_angle_deg) || event.half_angle_deg <= 0 || event.half_angle_deg >= 180)) return false;
    }
    return true;
}

// C239: validate the opt-in catalog before accepting authoritative progression seed.
interface StatBalanceBand { from_level: number; to_level: number; factor: number; }
function validStatBalance(ranges: unknown): ranges is StatBalanceBand[] {
    if (!Array.isArray(ranges)) return false;
    let previousEnd = 0;
    for (const band of ranges) {
        if (!band || typeof band !== "object" || Object.keys(band).length !== 3 ||
            !Number.isSafeInteger(band.from_level) || !Number.isSafeInteger(band.to_level) ||
            band.from_level <= previousEnd || band.to_level < band.from_level || band.to_level > 10000 ||
            !Number.isFinite(band.factor) || band.factor < 0 || band.factor > 1e6) return false;
        previousEnd = band.to_level;
    }
    return true;
}
// C310 shadow path. Reject invalid profiles including gaps beyond the requested level.
function cumulativeV2(ranges: StatBalanceBand[], level: number, cap: number): number {
    if (!Number.isSafeInteger(level) || level < 1 || level > cap || !validStatBalance(ranges) || !ranges.length) return -1;
    let previous = 0, total = 0;
    for (const band of ranges) {
        if (band.from_level !== previous + 1) return -1;
        previous = band.to_level;
        total += Math.max(0, Math.min(level, previous) - Math.max(2, band.from_level) + 1) * band.factor;
    }
    return previous === cap ? total : -1;
}

function combatBonusV2(persistent: number, rates: number[], combatLevel: number): number {
    if (!Number.isFinite(persistent) || persistent < 0 || !Array.isArray(rates) ||
        !Number.isSafeInteger(combatLevel) || combatLevel < 1 || combatLevel > rates.length + 1) return -1;
    let total = 0;
    for (let i = 0; i < rates.length; i++) {
        if (!Number.isFinite(rates[i]) || rates[i] < 0) return -1;
        if (i < combatLevel - 1) total += rates[i];
    }
    const bonus = persistent * total;
    return Number.isFinite(bonus) ? bonus : -1;
}

function elementalBossStat(row: any, stat: string, base: number, level: number, cap: number): number {
    if (!['hp','atk','def'].includes(stat)) return base;
    if (row.formula_version === undefined || row.formula_version === 1)
        return base * statBalanceLevelFactor(row.balance_x || [], level);
    const growth = row.growth_per_level?.[stat];
    if (row.formula_version !== 2 || !Number.isFinite(growth) || growth < 0) return -1;
    const perStat = row.balance_stats && typeof row.balance_stats === 'object' ? row.balance_stats[stat] : undefined;
    const factor = cumulativeV2(perStat !== undefined ? perStat : row.balance_x, level, cap);
    return factor < 0 ? -1 : base + growth * factor;
}

function statBalanceLevelFactor(ranges: StatBalanceBand[], level: number): number {
    const band = ranges.find(row => level >= row.from_level && level <= row.to_level);
    return level * (band?.factor ?? 1);
}
function heroAttributesV2(hero: any, level: number, cap: number): Record<string,number> {
    if (hero.formula_version !== 2 || !hero.attributes || !hero.level_up_stats || !hero.balance_stats ||
        cumulativeV2(hero.balance_x,level,cap) < 0) throw Error('INVALID_V2_PROFILE');
    const result = Object.assign({},hero.attributes);
    for (const key of Object.keys(hero.level_up_stats)) {
        const growth = hero.level_up_stats[key];
        const ranges = hero.balance_stats[key] === undefined ? hero.balance_x : hero.balance_stats[key];
        const factor = cumulativeV2(ranges,level,cap);
        if (!Number.isFinite(growth) || growth < 0 || factor < 0) throw Error('INVALID_V2_GROWTH');
        result[key] = (result[key] ?? 0) + growth * factor;
        if (!Number.isFinite(result[key])) throw Error('INVALID_V2_ATTRIBUTE');
    }
    clampHeroGrowth(result);
    return result;
}

function applyHeroStatBalance(result: Record<string, number>, growth: Record<string, number>, ranges: StatBalanceBand[], level: number): void {
    const factor = statBalanceLevelFactor(ranges, level);
    for (const key of Object.keys(growth)) result[key] = Number(result[key] || 0) + growth[key] * factor;
    clampHeroGrowth(result);
}
function clampHeroGrowth(result: Record<string, number>): void {
    const caps: Record<string, [number, number]> = {crit_rate:[0,1],crit_damage:[1,10],regen_percent_per_10s:[0,0.1],luck:[0,70]};
    for (const key of Object.keys(caps)) {
        if (key in result) result[key] = Math.max(caps[key][0], Math.min(caps[key][1], result[key]));
    }
}

const STAT_CAPS_V2: Record<string, [number, number]> = {
    crit_rate:[0,1], crit_damage:[1,10], dodge_rate:[0,0.75], lifesteal:[0,0.5],
    damage_reduction:[0,0.95], cooldown_reduction:[0,0.6], regen_percent_per_10s:[0,0.1],
    luck:[0,70], attack_speed:[5,1000], move_speed:[0,800]
};

function resolveBalanceBandsV2(profile: any, stat: string, cap: number): StatBalanceBand[] {
    if (!profile || typeof profile !== "object" || !Array.isArray(profile.ranges) || !Number.isSafeInteger(cap) || cap < 1 || cap > 10000) return [];
    const out: StatBalanceBand[] = [];
    let previous = 0;
    for (const band of profile.ranges) {
        if (!band || typeof band !== "object" || Array.isArray(band)) return [];
        const first = band.from_level, last = band.to_level, defVal = band.default;
        const overrides = band.stats === undefined ? {} : band.stats;
        if (typeof first !== "number" || typeof last !== "number" || typeof defVal !== "number" || !overrides || typeof overrides !== "object" || Array.isArray(overrides)) return [];
        const factor = overrides[stat] !== undefined ? overrides[stat] : defVal;
        if (typeof factor !== "number" || !Number.isFinite(first) || !Number.isFinite(last) || !Number.isFinite(factor)) return [];
        if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first !== previous + 1 || last < first || last > cap || factor < 0 || factor > 1e6) return [];
        out.push({ from_level: first, to_level: last, factor });
        previous = last;
    }
    return previous === cap ? out : [];
}

function evaluateCharacterV2(
    catalog: any,
    character: any,
    roleId: string,
    level: number,
    cap: number,
    playerGrowthBonus: Record<string, number> = {},
    difficultyId: string = ""
): Record<string, any> | null {
    if (!Number.isSafeInteger(level) || !Number.isSafeInteger(cap) || level < 1 || level > cap || cap < 1 || cap > 10000) return null;
    if (!catalog || typeof catalog !== "object" || !character || typeof character !== "object") return null;
    const { global_base_stats, professions, stat_profiles, growth_profiles, balance_profiles, combat_roles } = catalog;
    if (!global_base_stats || !professions || !stat_profiles || !growth_profiles || !balance_profiles || !combat_roles) return null;
    const profId = String(character.profession_id || "");
    const profession = professions[profId];
    if (!profession) return null;
    if (!Array.isArray(character.allowed_roles) || !character.allowed_roles.includes(roleId) || !combat_roles[roleId]) return null;
    const sp = stat_profiles[String(character.stat_profile_id || profession.stat_profile_id || "")];
    const gp = growth_profiles[String(character.growth_profile_id || profession.growth_profile_id || "")];
    const bp = balance_profiles[String(character.balance_profile_id || profession.balance_profile_id || "")];
    if (!sp || !gp || !bp) return null;
    const roleCfg = combat_roles[roleId];
    let diffMuls: Record<string, number> = {};
    if (difficultyId && roleId !== "hero") {
        const diffCfg = catalog.difficulty_profiles?.[difficultyId];
        if (!diffCfg) return null;
        diffMuls = diffCfg.multipliers || {};
    }
    const spBase = sp.base_bonus || {}, spFlat = sp.flat_bonus || {};
    const chBase = character.base_bonus || {}, chFlat = character.flat_bonus || {}, chGrowth = character.growth_bonus || {};
    const roleGrowthOv = character.role_growth_overrides?.[roleId] || {};
    const customBands = character.balance_stats || {};
    const gpGrowth = gp.growth || {};
    const roleMuls = roleCfg.multipliers || {};
    const attrs: Record<string, number> = {};
    const appliedPg: string[] = [];
    for (const stat of Object.keys(global_base_stats)) {
        const gbase = Number(global_base_stats[stat]);
        if (!Number.isFinite(gbase) || gbase < 0) return null;
        const baseVal = gbase * (1 + Number(spBase[stat] || 0) + Number(chBase[stat] || 0)) + Number(spFlat[stat] || 0) + Number(chFlat[stat] || 0);
        if (!Number.isFinite(baseVal) || baseVal < 0) return null;
        const gtpl = Number(roleGrowthOv[stat] !== undefined ? roleGrowthOv[stat] : (gpGrowth[stat] || 0));
        const pbonus = roleId === "hero" ? Number(playerGrowthBonus[stat] || 0) : 0;
        if (!Number.isFinite(pbonus) || pbonus < -0.99) return null;
        if (pbonus !== 0) appliedPg.push(stat);
        const growthVal = gtpl * (1 + Number(chGrowth[stat] || 0)) * (1 + pbonus);
        if (!Number.isFinite(growthVal) || growthVal < 0) return null;
        const bands = customBands[stat] !== undefined ? customBands[stat] : resolveBalanceBandsV2(bp, stat, cap);
        const factor = cumulativeV2(bands, level, cap);
        if (factor < 0) return null;
        const rmul = Number(roleMuls[stat] !== undefined ? roleMuls[stat] : 1);
        const dmul = roleId !== "hero" ? Number(diffMuls[stat] !== undefined ? diffMuls[stat] : 1) : 1;
        if (!Number.isFinite(rmul) || rmul < 0 || !Number.isFinite(dmul) || dmul < 0) return null;
        let val = (baseVal + growthVal * factor) * rmul * dmul;
        if (!Number.isFinite(val)) return null;
        if (STAT_CAPS_V2[stat]) {
            const [lo, hi] = STAT_CAPS_V2[stat];
            val = Math.max(lo, Math.min(hi, val));
        }
        attrs[stat] = val;
    }
    return {
        formula_version: 2,
        character_id: String(character.id || ""),
        profession_id: profId,
        role_id: roleId,
        difficulty_id: roleId !== "hero" ? difficultyId : "",
        level,
        attributes: attrs,
        applied_player_growth_stats: appliedPg
    };
}

function applyFinalModifiersV2(evalResult: any, modifiers: any[]): Record<string, any> | null {
    if (!evalResult || !evalResult.attributes || !Array.isArray(modifiers)) return null;
    const attrs: Record<string, number> = Object.assign({}, evalResult.attributes);
    const appliedPg: string[] = Array.isArray(evalResult.applied_player_growth_stats) ? evalResult.applied_player_growth_stats : [];
    const rejected: any[] = [];
    for (const mod of modifiers) {
        if (!mod || typeof mod !== "object") return null;
        const source = String(mod.source || "");
        const stat = String(mod.stat || "");
        if ((source === "aptitude" || source === "player_growth") && appliedPg.includes(stat)) {
            rejected.push({ stat, source, reason: "DOUBLE_COUNT_BLOCKED" });
            continue;
        }
        if (!(stat in attrs)) continue;
        const pct = Number(mod.percent || 0), flat = Number(mod.flat || 0);
        if (!Number.isFinite(pct) || !Number.isFinite(flat)) return null;
        let nextVal = attrs[stat] * (1 + pct) + flat;
        if (STAT_CAPS_V2[stat]) {
            const [lo, hi] = STAT_CAPS_V2[stat];
            nextVal = Math.max(lo, Math.min(hi, nextVal));
        }
        attrs[stat] = Math.max(0, nextVal);
    }
    return { attributes: attrs, rejected_modifiers: rejected };
}

const C366_PLAYABLE_DAOS = ["luyen_the", "luyen_khi", "luyen_hon", "luyen_kim", "hon_nguyen"];
const C366_WEIGHT_KEYS = ["atk", "hp", "def", "attack_speed"];

function roundStat4(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 10000) / 10000;
}

function validateWeightsC366(weights: any, professionId: string = ""): { ok: boolean; error?: string; normalized?: Record<string, number> } {
    if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
        return { ok: false, error: "weights must be an object" };
    }
    const norm: Record<string, number> = { atk: 0, hp: 0, def: 0, attack_speed: 0 };
    let sum = 0;
    for (const k of C366_WEIGHT_KEYS) {
        const raw = weights[k] === undefined ? 0 : Number(weights[k]);
        if (!Number.isFinite(raw) || raw < 0 || raw > 120) {
            return { ok: false, error: `Invalid weight for ${k}` };
        }
        if (Math.abs(roundStat4(raw) - raw) > 1e-9) {
            return { ok: false, error: `Weight ${k} exceeds 4 decimal places` };
        }
        norm[k] = roundStat4(raw);
        sum += norm[k];
    }
    const roundedSum = roundStat4(sum);
    if (roundedSum === 100) return { ok: true, normalized: norm };
    if (professionId === "phap_the_song_tu" && roundedSum === 120) return { ok: true, normalized: norm };
    return { ok: false, error: `Weight sum must be 100 (or 120 for phap_the_song_tu), got ${roundedSum}` };
}

function isProfessionAllowedForRoleC366(catalog: any, professionId: string, roleId: string): boolean {
    const prof = catalog?.professions?.[professionId];
    if (!prof || typeof prof !== "object") return false;
    const dao = String(prof.dao || "");
    if (roleId === "creep") return dao === "creep";
    if (roleId === "hero" || roleId === "boss" || roleId === "special_boss" || roleId === "season_boss") {
        return C366_PLAYABLE_DAOS.indexOf(dao) >= 0;
    }
    return false;
}

function stripMatchHpScaleC366(stats: Record<string, number>, matchHpScale: number = 1): Record<string, number> {
    const out = Object.assign({}, stats);
    if (Number.isFinite(matchHpScale) && matchHpScale > 0 && matchHpScale !== 1 && Number.isFinite(out.hp)) {
        out.hp = roundStat4(out.hp / matchHpScale);
    }
    return out;
}

function resolveScalingC366(
    catalog: any,
    params: {
        catalogVersion?: number;
        role: string;
        characterId: string;
        professionId?: string;
        skillId?: string;
        skillLevel?: number;
        effectId?: string;
        level: number;
        characterOverride?: any;
        skillConfig?: any;
        referenceOverride?: Record<string, number>;
        budgetAtkOverride?: number;
        useExperimental120?: boolean;
    }
): Record<string, any> | null {
    if (!catalog || typeof catalog !== "object") return null;
    const scalingCfg = catalog.skill_scaling;
    if (!scalingCfg || typeof scalingCfg !== "object") return null;
    const role = String(params.role || "hero");
    const charId = String(params.characterId || "");
    const ch = catalog.characters?.[charId];
    const profId = String(params.professionId || ch?.profession_id || "");
    if (!profId || !isProfessionAllowedForRoleC366(catalog, profId, role)) return null;
    const prof = catalog.professions[profId];
    const profWeightEntry = scalingCfg.profession_weights?.[profId];
    if (!profWeightEntry || !profWeightEntry.weights) return null;

    const level = Math.max(1, Math.floor(Number(params.level || 1)));
    const skillCfg = params.skillConfig && typeof params.skillConfig === "object" ? params.skillConfig : null;
    const charOv = params.characterOverride && typeof params.characterOverride === "object" ? params.characterOverride : null;

    // Resolve mode: skill-level explicit mode > character override > global default_mode ('atk_only')
    let mode = String(scalingCfg.default_mode || "atk_only");
    if (charOv?.mode === "weighted" || charOv?.mode === "atk_only") mode = charOv.mode;
    if (skillCfg?.mode === "weighted" || skillCfg?.mode === "atk_only") mode = skillCfg.mode;

    // Priority: skill level/effect override > character override (bound to current profession) > profession default
    let overrideSource = "profession";
    let weights = profWeightEntry.weights;
    if (
        profId === "phap_the_song_tu" &&
        (params.useExperimental120 === true || scalingCfg.song_tu_active_preset === "120") &&
        profWeightEntry.experimental_120_weights
    ) {
        weights = profWeightEntry.experimental_120_weights;
        overrideSource = "profession_experimental_120";
    }
    if (charOv?.weights && (!charOv.profession_id || charOv.profession_id === profId)) {
        weights = charOv.weights;
        overrideSource = "character";
    }
    if (skillCfg) {
        const lvlKey = String(params.skillLevel || "");
        const perLevel = skillCfg.per_level_overrides?.[lvlKey];
        const effOv = params.effectId && perLevel?.effects?.[params.effectId];
        if (effOv?.weights && (!effOv.profession_id || effOv.profession_id === profId)) {
            weights = effOv.weights;
            overrideSource = "skill_effect";
        } else if (perLevel?.weights && (!perLevel.profession_id || perLevel.profession_id === profId)) {
            weights = perLevel.weights;
            overrideSource = "skill_level";
        } else if (skillCfg.weights_override && (!skillCfg.profession_id || skillCfg.profession_id === profId)) {
            weights = skillCfg.weights_override;
            overrideSource = "skill";
        }
    }

    const wCheck = validateWeightsC366(weights, profId);
    if (!wCheck.ok || !wCheck.normalized) return null;

    // Build fixed versioned reference R(level) & budget_atk(level) without reading live player build
    let reference: Record<string, number> | null = null;
    let budgetAtk = 0;
    if (params.referenceOverride) {
        reference = {
            atk: Number(params.referenceOverride.atk),
            hp: Number(params.referenceOverride.hp),
            def: Number(params.referenceOverride.def),
            attack_speed: Number(params.referenceOverride.attack_speed),
        };
        budgetAtk = Number(params.budgetAtkOverride || reference.atk);
    } else if (role === "hero" && scalingCfg.hero_reference_curves?.[charId]) {
        const curve = scalingCfg.hero_reference_curves[charId];
        const cap = Number(curve.cap_level || 99);
        const clampedLv = Math.max(1, Math.min(cap, level));
        reference = {};
        for (const k of C366_WEIGHT_KEYS) {
            const bands = curve.balance_stats?.[k] || [{ from_level: 1, to_level: cap, factor: 1 }];
            const fac = cumulativeV2(bands, clampedLv, cap);
            if (fac < 0) return null;
            reference[k] = roundStat4(Number(curve.base[k] || 0) + Number(curve.growth[k] || 0) * fac);
        }
        const bCurve = curve.budget_atk_curve;
        if (bCurve) {
            const bCap = Number(bCurve.cap_level || cap);
            const bFac = cumulativeV2(bCurve.balance_bands || [{ from_level: 1, to_level: bCap, factor: 1 }], Math.min(bCap, clampedLv), bCap);
            if (bFac < 0) return null;
            budgetAtk = roundStat4(Number(bCurve.base || 0) + Number(bCurve.growth || 0) * bFac);
        } else {
            budgetAtk = reference.atk;
        }
    } else if (ch) {
        const evalChar = Object.assign({}, ch, { profession_id: profId });
        const cap = Number(catalog.cap_level || 200);
        const ev = evaluateCharacterV2(catalog, evalChar, role, Math.min(cap, level), cap, {}, "");
        if (!ev) return null;
        reference = {
            atk: roundStat4(Number(ev.attributes.atk || 0)),
            hp: roundStat4(Number(ev.attributes.hp || 0)),
            def: roundStat4(Number(ev.attributes.def || 0)),
            attack_speed: roundStat4(Number(ev.attributes.attack_speed || 100)),
        };
        budgetAtk = Number(params.budgetAtkOverride || reference.atk);
    }

    if (!reference) return null;
    if (mode === "weighted") {
        if (!Number.isFinite(budgetAtk) || budgetAtk <= 0) return null;
        for (const k of C366_WEIGHT_KEYS) {
            if (wCheck.normalized[k] > 0 && (!Number.isFinite(reference[k]) || reference[k] <= 0)) return null;
        }
    }

    return {
        formula_version: 2,
        scaling_version: Number(scalingCfg.version || 1),
        catalog_version: Number(params.catalogVersion || 0),
        role,
        character_id: charId,
        profession_id: profId,
        dao: String(prof.dao || ""),
        mode,
        override_source: overrideSource,
        weights: wCheck.normalized,
        reference,
        budget_atk: roundStat4(budgetAtk),
        level,
    };
}

function computeSkillDamageC366(
    snapshot: Record<string, any>,
    stats: Record<string, number>,
    damagePct: number,
    matchHpScale: number = 1
): { raw: number; parts: Record<string, number> } | null {
    if (!snapshot || typeof snapshot !== "object" || !stats || typeof stats !== "object") return null;
    const pct = Number(damagePct);
    if (!Number.isFinite(pct) || pct < 0) return null;
    const effStats = stripMatchHpScaleC366(stats, matchHpScale);
    if (snapshot.mode === "atk_only") {
        const atk = Number(effStats.atk || 0);
        if (!Number.isFinite(atk) || atk < 0) return null;
        const raw = roundStat4(atk * pct / 100);
        return { raw, parts: { atk: raw, hp: 0, def: 0, attack_speed: 0 } };
    }
    if (snapshot.mode !== "weighted") return null;
    const budgetAtk = Number(snapshot.budget_atk);
    if (!Number.isFinite(budgetAtk) || budgetAtk <= 0) return null;
    const wCheck = validateWeightsC366(snapshot.weights, String(snapshot.profession_id || ""));
    if (!wCheck.ok || !wCheck.normalized) return null;
    const ref = snapshot.reference;
    if (!ref || typeof ref !== "object") return null;
    const base = budgetAtk * pct / 100;
    const parts: Record<string, number> = { atk: 0, hp: 0, def: 0, attack_speed: 0 };
    let total = 0;
    for (const k of C366_WEIGHT_KEYS) {
        const w = wCheck.normalized[k];
        if (w === 0) continue;
        const r = Number(ref[k]);
        const s = Number(effStats[k] || 0);
        if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(s) || s < 0) return null;
        const part = base * (w / 100) * (s / r);
        parts[k] = roundStat4(part);
        total += part;
    }
    return { raw: roundStat4(total), parts };
}

function captureBossV2(catalog: any, characterId: string, level: number, cap: number, aptitude: Record<string, number> = {}): Record<string, any> | null {
    const ch = catalog?.characters?.[characterId];
    if (!ch || !Array.isArray(ch.allowed_roles)) return null;
    const bossCapable = ch.allowed_roles.includes("boss") || ch.allowed_roles.includes("special_boss") || ch.allowed_roles.includes("season_boss");
    if (!bossCapable || !ch.allowed_roles.includes("hero")) return null;
    const profId = String(ch.profession_id || "");
    if (!isProfessionAllowedForRoleC366(catalog, profId, "hero")) return null;
    const evaluated = evaluateCharacterV2(catalog, ch, "hero", level, cap, aptitude, "");
    if (!evaluated) return null;
    const bossOnly: string[] = Array.isArray(ch.exclusive_boss_skills) ? ch.exclusive_boss_skills : [];
    const rawSkills: string[] = Array.isArray(ch.hero_skills) ? ch.hero_skills : [];
    const cleanSkills = rawSkills.filter(s => !bossOnly.includes(s));
    const prof = catalog?.professions?.[profId];
    const scalingSnapshot = resolveScalingC366(catalog, { role: "hero", characterId, professionId: profId, level }) || null;
    return {
        owned_hero_id: characterId,
        source_boss_id: characterId,
        role_id: "hero",
        profession_id: profId,
        dao: String(prof?.dao || ""),
        scaling_version: Number(catalog?.scaling_version || 1),
        c366_version: String(catalog?.c366_version || "0.2.0"),
        skill_scaling: scalingSnapshot,
        level,
        aptitude: Object.assign({}, aptitude),
        skills: cleanSkills,
        stripped_boss_skills: bossOnly.slice(),
        attributes: evaluated.attributes,
        applied_player_growth_stats: evaluated.applied_player_growth_stats
    };
}

function changeProfessionV2(catalog: any, ownedState: any, newProfessionId: string, cap: number, allowSpecial: boolean = false): Record<string, any> | null {
    const prof = catalog?.professions?.[newProfessionId];
    if (!prof || prof.dao === "creep" || !isProfessionAllowedForRoleC366(catalog, newProfessionId, "hero")) return null;
    const cid = String(ownedState?.owned_hero_id || ownedState?.character_id || "");
    const baseChar = catalog?.characters?.[cid];
    if (!baseChar) return null;
    const restricted = prof.special_restricted === true || (newProfessionId === "phap_the_song_tu" && catalog?.skill_scaling?.song_tu_switch_restricted !== false);
    if (restricted && !allowSpecial && baseChar.profession_id !== newProfessionId && ownedState?.profession_id !== newProfessionId) {
        return null;
    }
    const ch = Object.assign({}, baseChar, { profession_id: newProfessionId });
    delete ch.stat_profile_id;
    delete ch.growth_profile_id;
    delete ch.balance_profile_id;
    const level = Number(ownedState.level || 1);
    const aptitude = ownedState.aptitude || {};
    const evaluated = evaluateCharacterV2(catalog, ch, "hero", level, cap, aptitude, "");
    if (!evaluated) return null;
    const scalingSnapshot = resolveScalingC366(catalog, { role: "hero", characterId: cid, professionId: newProfessionId, level }) || null;
    return Object.assign({}, ownedState, {
        profession_id: newProfessionId,
        dao: String(prof.dao || ""),
        scaling_version: Number(catalog?.scaling_version || 1),
        c366_version: String(catalog?.c366_version || "0.2.0"),
        scaling_override: null,
        skill_scaling: scalingSnapshot,
        attributes: evaluated.attributes,
        applied_player_growth_stats: evaluated.applied_player_growth_stats
    });
}

function seasonBossBudgetV2(expectedDamagePerAttempt: number, expectedPlayers: number, attemptsPerPlayer: number, difficultyFactor: number): number {
    if (!Number.isSafeInteger(expectedDamagePerAttempt) || expectedDamagePerAttempt <= 0
        || !Number.isSafeInteger(expectedPlayers) || expectedPlayers <= 0
        || !Number.isSafeInteger(attemptsPerPlayer) || attemptsPerPlayer <= 0
        || !Number.isFinite(difficultyFactor) || difficultyFactor <= 0) return -1;
    const raw = Math.round(expectedDamagePerAttempt * expectedPlayers * attemptsPerPlayer * difficultyFactor);
    return Number.isSafeInteger(raw) && raw >= 1 ? raw : -1;
}
// C382. Keep old releases valid. A movement profile must belong to the
// executor that understands it, never a boss or an unrelated skill.
function validCreepSkillAI(skill:any, params?:any):boolean {
    const ai = params ? params.ai : skill.ai;
    if (ai === undefined) return true;
    if (!ai || typeof ai !== "object" || Array.isArray(ai) || ai.version !== 1 || typeof ai.opening !== "boolean") return false;
    if (params && [3,4,5].includes(params.schema_version)) {
        const kinds:Record<number,string[]> = {
            3:["web","spore","heal_allies","root_shot"],
            4:["dash","vent","front_guard","piercing_shot"],
            5:["dash","gravity_orb","quake","stone_shell"]
        };
        const g=params.geometry || {};
        const limit=params.behaviour==="web" ? 500 : params.trigger?.range ?? g.range ?? g.length ?? g.radius;
        return kinds[params.schema_version].includes(params.behaviour) && ai.opening === true &&
            Number.isFinite(ai.range) && ai.range > (params.trigger?.min_range ?? 0) && ai.range <= limit;
    }
    const actions:Record<string,string> = params?.schema_version === 7 ? {
        heavy_fist:"jump", claw_charge:"step", charge_shot:"pierce", flank_dash:"charge", armored_dash:"charge",
        blood_pounce:"dash", hunt_roar:"attack", poison_pool:"attack", tail_sweep:"attack", outer_ring:"attack",
        claw_marks:"attack", bone_split:"attack", return_dash:"dash", rhino_ring:"attack"
    } : params?.schema_version === 9 ? {
        "GT-1":"jump", "WK-1":"dash", "WK-2":"attack", "AS-1":"attack", "AS-2":"pierce",
        "AS-3":"teleport", "MG-1":"attack", "MG-2":"attack"
    } : !params && skill.kind === "area" ? {
        arc8_ma_tuong_s1:"charge", arc8_ma_linh_ha_s1:"dash", arc8_ma_linh_trung_s1:"step",
        arc8_ma_linh_thuong_s1:"pierce", arc8_ma_thong_linh_s1:"pierce"
    } : {};
    const key = params ? params.recipe : skill.id;
    if (!Object.prototype.hasOwnProperty.call(actions,key) || ai.action !== actions[key]) return false;
    if (params?.schema_version === 9 && (!Array.isArray(params.events) || !params.events.length)) return false;
    if (params?.schema_version === 7 && (ai.action === "step" || ai.action === "jump") &&
        !(ai.duration <= params.timeline?.[0]?.release)) return false;
    for (const field of ["distance","duration","min_range"]) {
        if (!Number.isFinite(ai[field]) || ai[field] < 0 || ai[field] > (field === "duration" ? 3 : 500)) return false;
    }
    if (ai.action === "attack" || ai.action === "pierce") return ai.distance === 0 && ai.duration === 0 && ai.min_range === 0;
    if (!params && (!Array.isArray(skill.cast_events) || !skill.cast_events.length ||
        skill.cast_events.some((event:any)=>!(ai.duration <= event?.release_at)))) return false;
    return ai.distance > 0 && ai.duration > 0 && ai.min_range < (params ? 500 : Math.min(...skill.levels.map((level:any)=>level?.range)));
}

function validateEnemyFrameworkCatalog(value: any): string {
    const object = (v:any):boolean => !!v && typeof v === "object" && !Array.isArray(v);
    const nonnegative = (v:any):boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;
    const elements = ["neutral","metal","water","wood","fire","earth"];
    if (!object(value) || value.version !== 2 || !Number.isInteger(value.max_level) || value.max_level < 1 || value.max_level > 10000) return "Invalid enemy framework version/level";
    if (value.creep_early_level_scale !== undefined) {
        const curve = value.creep_early_level_scale;
        if (!object(curve) || Object.keys(curve).length !== 3
            || !nonnegative(curve.factor) || curve.factor <= 0 || curve.factor > 1
            || !Number.isInteger(curve.full_through_level) || curve.full_through_level < 1
            || !Number.isInteger(curve.restore_at_level) || curve.restore_at_level <= curve.full_through_level
            || curve.restore_at_level > value.max_level) return "Invalid early creep stat curve";
    }
    if (!object(value.species) || !Object.keys(value.species).length || !object(value.skill_atlas) || !Object.keys(value.skill_atlas).length) return "Missing species/skill atlas";
    if (value.boss_element_baselines !== undefined) {
        if (!object(value.boss_element_baselines)) return "Invalid boss element baselines";
        for (const element of elements.filter(e=>e!=="neutral")) {
            const row = value.boss_element_baselines[element];
            if (!object(row) || ["hp","atk","def","attack_speed","move_speed"].some(stat=>!nonnegative(row[stat]) || row[stat] <= 0)) return "Invalid boss element baseline";
        }
    }
    for (const id of Object.keys(value.species)) {
        const row = value.species[id];
        if (row && row.balance_profile !== undefined && (row.balance_profile !== "element_boss" || !object(value.boss_element_baselines))) return "Invalid boss balance profile";
        if (!object(row) || ["element","elements","skills","learnable_skills","balance_reference_level"].some(key=>row[key] !== undefined)) return "Species cannot own elements or skill lists";
        if (typeof row.visual_definition_id !== "string" || !row.visual_definition_id || !object(row.base_attributes) || !object(row.growth_per_level) || !object(row.reward)) return "Invalid species definition";
        if (row.presentation_variants !== undefined && (!Array.isArray(row.presentation_variants) || row.presentation_variants.some((id:any)=>typeof id!=="string" || !id) || new Set(row.presentation_variants).size!==row.presentation_variants.length)) return "Invalid presentation variants";
        for (const stat of ["hp","atk","def","move_speed","attack_speed","attack_range"]) {
            if (!nonnegative(row.base_attributes[stat]) || (stat !== "def" && row.base_attributes[stat] <= 0) || !nonnegative(row.growth_per_level[stat])) return "Invalid species growth";
        }
        if (row.balance_x !== undefined && !validStatBalance(row.balance_x)) return "Invalid species Balance X";
        if (row.balance_stats !== undefined) {
            if (!object(row.balance_stats)) return "Invalid species balance_stats";
            for (const statKey of Object.keys(row.balance_stats)) {
                const bands = row.balance_stats[statKey];
                if (!validStatBalance(bands)) return "Invalid species balance_stats: " + statKey;
                if (row.formula_version === 2 && cumulativeV2(bands, 1, value.max_level) < 0) return "Invalid V2 species balance_stats: " + statKey;
            }
        }
        if (row.formula_version !== undefined && row.formula_version !== 1 &&
            (row.formula_version !== 2 || cumulativeV2(row.balance_x,1,value.max_level) < 0)) return "Invalid V2 species growth";
        for (const stat of Object.keys(row.growth_per_level)) if (!nonnegative(row.growth_per_level[stat]) || !nonnegative(row.base_attributes[stat])) return "Invalid extra growth";
        for (const stat of Object.keys(row.base_attributes)) if (!nonnegative(row.base_attributes[stat])) return "Invalid base attribute";
        for (const key of ["exp","gold"]) if (!Number.isInteger(row.reward[key]) || row.reward[key] < 0) return "Invalid species reward";
    }
    for (const id of Object.keys(value.skill_atlas)) {
        const skill = value.skill_atlas[id], seen:{[key:string]:boolean}={};
        if (!object(skill) || skill.id !== id || elements.indexOf(skill.element) < 0 || ["direct","area","max_hp","native"].indexOf(skill.kind) < 0 || !Array.isArray(skill.levels) || !skill.levels.length) return "Invalid shared skill";
        if (!validCreepSkillAI(skill)) return "Invalid creep skill AI: " + id;
        if (skill.cast_events !== undefined && !validLockedEnemyCast(skill)) return "Invalid locked cast geometry: " + id;
        for (const level of skill.levels) {
            if (!object(level) || !Number.isInteger(level.level) || level.level < 1 || seen[level.level]) return "Invalid skill level";
            seen[level.level] = true;
            if (level.ai !== undefined || (level.payload?.params?.ai !== undefined &&
                (skill.kind !== "native" || !validCreepSkillAI(skill, level.payload.params)))) return "Invalid creep level AI: " + id;
            if (level.cast_events !== undefined) return "Locked cast geometry must be defined on the skill: " + id;
            if (skill.kind === "native") {
                if (!validNativeSkillPayload(skill,level.payload)) return "Invalid native skill payload";
            } else if (skill.kind === "max_hp") { if (!nonnegative(level.hp_multiplier) || level.hp_multiplier < 1) return "Invalid passive"; }
            else {
                for (const key of ["damage_multiplier","cooldown","range"]) if (!nonnegative(level[key]) || level[key] <= 0) return "Invalid skill parameter";
                if (skill.kind === "area" && (!nonnegative(level.radius) || level.radius <= 0)) return "Invalid skill area";
                if (!nonnegative(level.slow_percent === undefined ? 0 : level.slow_percent) || Number(level.slow_percent || 0) >= 1 || !nonnegative(level.slow_duration === undefined ? 0 : level.slow_duration)) return "Invalid skill slow";
            }
        }
    }
    if(value.loadout_templates!==undefined) {
        if(!object(value.loadout_templates)) return "Invalid element loadout templates";
        for(const templateId of Object.keys(value.loadout_templates)) {
            const template=value.loadout_templates[templateId];
            if(!object(template)||!Object.keys(template).length) return "Invalid element loadout template";
            for(const element of Object.keys(template)) {
                const refs=template[element], seen:{[key:string]:boolean}={};
                if(elements.indexOf(element)<0||element==="neutral"||!Array.isArray(refs)) return "Invalid element loadout";
                let attacks=0;
                for(const ref of refs) {
                    if(!object(ref)||!Number.isInteger(ref.level)) return "Invalid loadout reference";
                    const skill=value.skill_atlas[ref.skill_id];
                    if(!skill||!skill.levels.some((row:any)=>row.level===ref.level)||(skill.element!=="neutral"&&skill.element!==element)) return "Incompatible loadout skill";
                    const slot=skill.kind==="native"?String(ref.slot||""):"shared", key=ref.skill_id+":"+slot;
                    if(seen[key]) return "Duplicate loadout skill";seen[key]=true;
                    if(skill.kind==="native") {
                        if(["attack_skill","boss_skills","generic_skills"].indexOf(slot)<0||(slot==="generic_skills")!==(skill.executor==="enemy_trait")) return "Invalid loadout slot";
                        if(slot==="attack_skill"&&++attacks>1) return "Duplicate loadout attack";
                    }
                }
            }
        }
    }
    if(value.native_defaults!==undefined) {
        if(!object(value.native_defaults))return "Invalid native defaults";
        for(const slot of Object.keys(value.native_defaults)) {
            if(["enemy_skills","boss_skills"].indexOf(slot)<0||!object(value.native_defaults[slot]))return "Invalid native default slot";
            for(const id of Object.keys(value.native_defaults[slot])) {
                const ref=value.native_defaults[slot][id], skill=ref&&value.skill_atlas[ref.skill_id];
                if(!skill||skill.kind!=="native"||!Number.isInteger(ref.level)||!skill.levels.some((row:any)=>row.level===ref.level)||(slot==="enemy_skills")!==(skill.executor==="enemy_trait"))return "Invalid native default reference";
            }
        }
    }
    if (value.enemy_skill_bindings !== undefined) {
        if (!object(value.enemy_skill_bindings)) return "Invalid enemy skill bindings";
        for (const id of Object.keys(value.enemy_skill_bindings)) {
            const binding=value.enemy_skill_bindings[id]; if (!object(binding)) return "Invalid enemy binding";
            for (const slot of ["attack_skill","boss_skills","generic_skills"]) {
                const refs=slot==="attack_skill"?(binding[slot]===null?[]:[binding[slot]]):binding[slot];
                if (!Array.isArray(refs)) return "Invalid binding slot";
                for(const ref of refs) {
                    if(!object(ref)||!Number.isInteger(ref.level)) return "Invalid native reference";
                    const skill=value.skill_atlas[ref.skill_id];
                    if(!skill||skill.kind!=="native"||!skill.levels.some((row:any)=>row.level===ref.level)||(slot==="generic_skills")!==(skill.executor==="enemy_trait")) return "Missing native reference/level or wrong slot";
                }
            }
        }
    }
    if (value.boss_interactive_passives !== undefined) {
        const bip = value.boss_interactive_passives;
        if (!object(bip) || bip.version !== 1 || !object(bip.poise) || !object(bip.burst_aegis) || !object(bip.bloodline_phases)) return "Invalid boss_interactive_passives";
        for (const k of ["stacks_to_break","stack_decay_seconds","per_stack_cc_reduction","unstoppable_seconds","cleanse_pulse_radius","cleanse_pushback_px"])
            if (!nonnegative(bip.poise[k]) || bip.poise[k] <= 0) return "Invalid boss poise parameter";
        for (const k of ["damage_window_seconds","hp_fraction_trigger","cooldown_seconds","shield_fraction_normal","shield_fraction_epic","shield_fraction_legend","shield_duration_seconds","break_stagger_seconds","break_vulnerability_bonus","break_vulnerability_seconds","expire_nova_radius","expire_nova_atk_multiplier","expire_pushback_px","expire_next_skill_bonus","expire_next_skill_seconds"])
            if (!nonnegative(bip.burst_aegis[k]) || bip.burst_aegis[k] <= 0) return "Invalid boss burst_aegis parameter";
        if (!Array.isArray(bip.bloodline_phases.thresholds) || bip.bloodline_phases.thresholds.length !== 2 || bip.bloodline_phases.thresholds[0] <= bip.bloodline_phases.thresholds[1] || bip.bloodline_phases.thresholds[1] <= 0 || bip.bloodline_phases.thresholds[0] >= 1) return "Invalid boss bloodline thresholds";
    }
    if (value.combat_cadence !== undefined) {
        const cc = value.combat_cadence;
        if (!object(cc) || cc.version !== 1) return "Invalid combat_cadence";
        for (const k of ["creep_min_interval_seconds", "creep_skill_gcd_seconds", "boss_skill_gcd_seconds"]) {
            if (typeof cc[k] !== "number" || !Number.isFinite(cc[k]) || cc[k] < 0 || cc[k] > 30) return "Invalid combat_cadence parameter: " + k;
        }
    }
    return "";
}

// V2 columns are defined by migrations 355 and 378, not nullable presentation extensions.
function seedWriteColumns(table: string): {[key: string]: string} {
    const fields = seedExtensionColumns()[table] || {};
    if (table === "heroes") return {...fields, formula_version:"INT", balance_stats:"JSONB",
        combat_rates:"JSONB", profession_id:"TEXT", scaling_override:"JSONB"};
    if (table === "skills") return {...fields, scaling_config:"JSONB"};
    return fields;
}

function validateSeedRequest(data: any): string {
    const tables = ["heroes","enemies","items","skills","stages","stage_levels","arcs","cards","effects","talismans","store_catalog","content_configs","config","remote_settings","spirit_roots"];
    if (tables.indexOf(data.table) < 0) return "Unknown table";
    if (data.replace_all !== undefined && typeof data.replace_all !== "boolean") return "replace_all must be boolean";
    if (data.table === "config") {
        if (typeof data.config_key !== "string" || !data.config_key || !data.config_value || typeof data.config_value !== "object" || Array.isArray(data.config_value)) return "Invalid config";
        if (data.config_key === "progression") {
            try { persistentLevelingValue(data.config_value.persistent_leveling); } catch (err: any) { return String(err && err.message ? err.message : err); }
            if (data.config_value.enemy_framework !== undefined) return validateEnemyFrameworkCatalog(data.config_value.enemy_framework);
        }
        return "";
    }
    const ids: {[id:string]: boolean} = {};
    const extensions = seedWriteColumns(data.table);
    for (const row of data.rows) {
        if (!row || typeof row !== "object" || Array.isArray(row)) return "Invalid row";
        const id = data.table === "remote_settings" ? row.module + ":" + row.key : row.id;
        if ((typeof id !== "string" && typeof id !== "number") || !String(id) || ids[String(id)]) return "Missing or duplicate id";
        ids[String(id)] = true;
        if (data.table === "skills" && ["neutral","metal","water","wood","fire","earth","thunder"].indexOf(row.element) < 0) return "Missing or invalid fixed skill element";
        if (data.table === "heroes" && row.formula_version !== undefined) {
            if (row.formula_version !== 2 || !row.balance_stats || !row.attributes ||
                !(row.attributes.attack_speed >= 10) || cumulativeV2(row.balance_x,1,99) < 0 ||
                ["hp","atk","def","move_speed","attack_speed"].some(k =>
                    cumulativeV2(row.balance_stats[k],1,99) < 0)) return "Invalid V2 hero";
        }
        if (data.table === "heroes" && row.balance_x !== undefined && !validStatBalance(row.balance_x)) return "Invalid hero Balance X";
        if (data.table === "skills" && Array.isArray(row.levels)) {
            for (const level of row.levels) {
                if (!level || (level.pierce_policy !== undefined && ["normal","unblockable"].indexOf(level.pierce_policy) < 0)) return "Invalid pierce_policy";
                if (level.shield_note !== undefined && (!level.pierce_policy || !level.shield_note ||
                    ["vi","en","zh"].some(k => typeof level.shield_note[k] !== "string" || !level.shield_note[k].trim()))) return "Invalid shield_note";
                const policies = level.effect_policies === undefined ? {} : level.effect_policies;
                if (!policies || typeof policies !== "object" || Array.isArray(policies)) return "Invalid effect_policies";
                const effects = Array.isArray(level.effects) ? level.effects.slice() : [];
                const cast = level.cast_config || {};
                if (cast.control_policy !== undefined) effects.push(cast.control_policy);
                if (Array.isArray(cast.effect_bindings)) {
                    for (const binding of cast.effect_bindings) effects.push(binding);
                }
                for (const key of Object.keys(policies)) {
                    if (!level.stats || !Object.prototype.hasOwnProperty.call(level.stats,key)) return "Unknown effect policy stat";
                    effects.push(policies[key]);
                }
                for (const effect of effects) {
                    if (!effect || typeof effect !== "object" || Array.isArray(effect)) return "Invalid effect";
                    if (effect.resistance_policy !== undefined && ["normal","unresistable"].indexOf(effect.resistance_policy) < 0) return "Invalid resistance_policy";
                    if (effect.uncleansable !== undefined && typeof effect.uncleansable !== "boolean") return "Invalid uncleansable";
                    if (effect.chance !== undefined && (typeof effect.chance !== "number" || !(effect.chance >= 0 && effect.chance <= 1))) return "Invalid effect chance";
                }
            }
        }
        if (data.table === "skills" && row.id === "hero_basic_attack" && row.element !== "neutral") return "Basic attack must be neutral";
        if (data.table === "store_catalog") {
            if (typeof row.product_id !== "string" || !row.product_id || ids["product:" + row.product_id]) return "Missing or duplicate product_id";
            ids["product:" + row.product_id] = true;
        }
        if (data.table === "talismans" && (!Number.isInteger(row.id) || row.id <= 0)) return "Invalid talisman id";
        if (["heroes","enemies","items","skills","stages","arcs","cards","effects"].indexOf(data.table) >= 0 && (typeof row.display_name !== "string" || !row.display_name)) return "Missing display_name";
        if(data.table==='stages'&&Number((row.stage_rules||{}).enemy_framework_version)===2) {
            for(const wave of row.waves||[])for(const entry of wave.entries||[]) {
                for(const branch of [entry,...Object.keys(entry.difficulty_overrides||{}).map(k=>entry.difficulty_overrides[k])])
                    if(!branch||['modifiers','attributes','hp_mul','atk_mul','def_mul','boss_skill_ids'].some(k=>Object.prototype.hasOwnProperty.call(branch,k)))return 'Legacy stat/skill override in v2 entry';
            }
        }
        if (data.table === "stage_levels" && (!row.stage_id || !row.level_id)) return "Missing stage reference";
        for (const key of Object.keys(extensions)) {
            if (row[key] === undefined) continue;
            const type = extensions[key];
            if (type === "INT" && (!Number.isInteger(row[key]) || row[key] < 0)) return "Invalid integer: " + key;
            if (type === "REAL" && (typeof row[key] !== "number" || !Number.isFinite(row[key]) || row[key] < 0)) return "Invalid number: " + key;
            if (type === "TEXT" && typeof row[key] !== "string") return "Invalid text: " + key;
            if (type === "JSONB" && (!row[key] || typeof row[key] !== "object")) return "Invalid JSON: " + key;
            if (["boss_skill_ids","boss_skill_entry_indexes","spawn_sequence"].indexOf(key) >= 0 && !Array.isArray(row[key])) return "Expected array: " + key;
            if (["fragment_drop","stage_rules","stat_growth","metadata"].indexOf(key) >= 0 && Array.isArray(row[key])) return "Expected object: " + key;
        }
        if (row.waves !== undefined && (!Array.isArray(row.waves) || row.waves.some((wave: any) => !wave || typeof wave !== "object" || (wave.entries !== undefined && !Array.isArray(wave.entries))))) return "Invalid waves";
        if (data.table === "content_configs" && (!row.payload || typeof row.payload !== "object" || (Array.isArray(row.payload) && ["enemy_skills","boss_skills"].indexOf(String(row.id)) < 0))) return "Invalid content config";
        if (data.table === "remote_settings") {
            if (["system","game_play"].indexOf(row.module) < 0 || typeof row.key !== "string" || !row.key || typeof row.value !== "string") return "Invalid setting";
            try { parseRemoteSetting(row.value_type, row.value); } catch (_e) { return "Invalid setting type/value"; }
            if (["ads_enabled","payment_enabled"].indexOf(row.key) >= 0 && (row.module !== "system" || row.value_type !== "bool")) return "Feature flags must be system bools";
        }
    }
    return "";
}

// One request is one transaction; do not use BEGIN/COMMIT across pooled sqlExec calls.
const seedCompileRequest: nkruntime.RpcFunction = (
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string => {
    if (ctx.userId && !isConfigAdmin(ctx)) {
        return JSON.stringify({error: "Forbidden", code: 403});
    }
    let data: any;
    try { data = JSON.parse(payload); } catch (_e) { return JSON.stringify({error: "Invalid JSON"}); }
    if (!data || typeof data !== "object" || Array.isArray(data)) return JSON.stringify({error: "Expected object"});
    if(data.table==='bundle')return seedCompileBundle(ctx,logger,nk,data);
    const managedEnemyVersion=typeof enemyCatalogVersion==='function'?enemyCatalogVersion(nk):'0';
    if(managedEnemyVersion!=='0'&&data.table==='enemies')return JSON.stringify({success:true,table:'enemies',inserted:0,preserved_catalog:true,enemy_catalog_version:managedEnemyVersion});
    if(managedEnemyVersion!=='0'&&data.table==='config'&&data.config_key==='progression'){
        const current=parseJsonb(nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'",[])[0].value);
        data.config_value=Object.assign({},data.config_value,{enemy_framework:current.enemy_framework});
    }
    const statements: string[] = [];
    if(managedEnemyVersion!=='0')statements.push(`PERFORM id FROM enemy_catalog_state WHERE id=1 FOR UPDATE; IF (SELECT active_release::TEXT FROM enemy_catalog_state WHERE id=1) IS DISTINCT FROM ${seedSqlLiteral(managedEnemyVersion)} THEN RAISE EXCEPTION 'C259_CATALOG_CHANGED'; END IF`);
    const checks: string[] = [];
    const write = (sql: string, params: any[]) => {
        statements.push(seedBindSql(sql, params));
        const insert = /INSERT INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(sql);
        if (insert) {
            const columns = insert[2].split(",").map(value => value.trim());
            const values = insert[3].split(",").map(value => value.trim());
            // NOW() and generated columns are not input values.
            // Cast expected values through the real table type (not NUMERIC vs REAL).
            const predicates = columns.map((column, i) => /^\$\d+(::\w+)?$/.test(values[i] || "") ? column + " IS NOT DISTINCT FROM (jsonb_populate_record(NULL::" + insert[1] + ",jsonb_build_object('" + column + "'," + seedBindSql(values[i], params) + ")))." + column : "").filter(Boolean);
            checks.push(`IF NOT EXISTS (SELECT 1 FROM ${insert[1]} WHERE ${predicates.join(" AND ")}) THEN RAISE EXCEPTION 'Seed readback mismatch'; END IF`);
        }
    };
    try {
    // payload format: { "table": "heroes", "rows": [...] }

    const table = data.table as string;
    const rows = data.rows as any[];

    if (!table) {
        return JSON.stringify({ error: "Missing table" });
    }

    // "config" table uses config_value instead of rows
    if (table !== "config" && (!Array.isArray(rows) || rows.length === 0)) {
        return JSON.stringify({ error: "Missing table or rows" });
    }

    const validation = validateSeedRequest(data);
    if (validation) return JSON.stringify({error: validation});
    let inserted = 0;
    const preservedLevelledStages: string[] = [];

    switch (table) {
        case "heroes":
            if (data.replace_all === true) {
                statements.push(`DO $prune$ BEGIN
                  IF to_regclass('storage') IS NOT NULL THEN
                    IF EXISTS(SELECT 1 FROM storage WHERE collection IN ('player_profiles','player_heroes'))
                      AND EXISTS(SELECT 1 FROM game_heroes WHERE NOT(id=ANY(${seedSqlLiteral(seedPgArray(rows.map((r:any)=>r.id)))}::TEXT[])))
                      THEN RAISE EXCEPTION 'SEED_PRUNE_BLOCKED_PLAYER_REFERENCES'; END IF;
                  END IF;
                  IF to_regclass('monetization_purchases') IS NOT NULL THEN
                    IF EXISTS(SELECT 1 FROM monetization_purchases)
                      AND EXISTS(SELECT 1 FROM game_heroes WHERE NOT(id=ANY(${seedSqlLiteral(seedPgArray(rows.map((r:any)=>r.id)))}::TEXT[])))
                      THEN RAISE EXCEPTION 'SEED_PRUNE_BLOCKED_FINANCIAL_HISTORY'; END IF;
                  END IF;
                END $prune$`);
                write("DELETE FROM game_heroes WHERE NOT (id = ANY($1::text[]))", [seedPgArray(rows.map((r: any) => r.id))]);
            }
            for (const row of rows) {
                write(`
                    INSERT INTO game_heroes (id, display_name, role, element, description,
                        auto_basic_attack, visual_scale, price, require, attributes, level_up_stats,
                        starting_skills, skill_pool)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, role=EXCLUDED.role,
                        element=EXCLUDED.element, description=EXCLUDED.description,
                        auto_basic_attack=EXCLUDED.auto_basic_attack, visual_scale=EXCLUDED.visual_scale, price=EXCLUDED.price,
                        require=EXCLUDED.require, attributes=EXCLUDED.attributes,
                        level_up_stats=EXCLUDED.level_up_stats, starting_skills=EXCLUDED.starting_skills,
                        skill_pool=EXCLUDED.skill_pool, updated_at=NOW()
                `, [
                    row.id, row.display_name, row.role || '',
                    row.element || '', row.description || '',
                    row.auto_basic_attack !== false,
                    row.visual_scale ?? 1.0,
                    JSON.stringify(row.price || {}),
                    JSON.stringify(row.require || {}),
                    JSON.stringify(row.attributes || {}),
                    JSON.stringify(row.level_up_stats || {}),
                    JSON.stringify(row.starting_skills || []),
                    JSON.stringify(row.skill_pool || [])
                ]);
                if (row.balance_x !== undefined) {
                    write("UPDATE game_heroes SET balance_x=$2::jsonb WHERE id=$1", [row.id, JSON.stringify(row.balance_x)]);
                }
                inserted++;
            }
            break;

        case "enemies":
            for (const row of rows) {
                write(`
                    INSERT INTO game_enemies (id, display_name, element, attack_type, visual_scale, boss_visual_scale, exp,
                        is_boss, boss_scale, attributes, skills, attack_effects, generic_skills, boss_skills, reward, attack_skill)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, element=EXCLUDED.element,
                        attack_type=EXCLUDED.attack_type, visual_scale=EXCLUDED.visual_scale,
                        boss_visual_scale=EXCLUDED.boss_visual_scale, exp=EXCLUDED.exp,
                        is_boss=EXCLUDED.is_boss, boss_scale=EXCLUDED.boss_scale,
                        attributes=EXCLUDED.attributes, skills=EXCLUDED.skills, attack_effects=EXCLUDED.attack_effects, generic_skills=EXCLUDED.generic_skills,
                        boss_skills=EXCLUDED.boss_skills, reward=EXCLUDED.reward, attack_skill=EXCLUDED.attack_skill,
                        updated_at=NOW()
                `, [
                    row.id, row.display_name, row.element || '',
                    row.attack_type || 'melee', row.visual_scale ?? 0.364,
                    row.boss_visual_scale ?? 0.442, row.exp ?? 0,
                    row.is_boss || false, row.boss_scale ?? 1.0,
                    JSON.stringify(row.attributes || {}),
                    JSON.stringify(row.skills || []),
                    JSON.stringify(row.attack_effects || []),
                    JSON.stringify(row.generic_skills || []),
                    JSON.stringify(row.boss_skills || []),
                    JSON.stringify(row.reward || {}),
                    row.attack_skill ? JSON.stringify(row.attack_skill) : null
                ]);
                inserted++;
            }
            break;

        case "items":
			// Remove superseded mock/rune-backed talisman materials. Upgrade
			// requirements now use the dedicated Thiên Tinh catalog item.
			// Retired catalog IDs may still be referenced by legacy/S1 inventories or orders.
			// Seeding never deletes historical item definitions.
            for (const row of rows) {
                write(`
                    INSERT INTO game_items (id, display_name, description, category, rarity,
                        icon_id, stackable, max_stack, sort_order, expires_after_hours, tags, attributes)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, description=EXCLUDED.description,
                        category=EXCLUDED.category, rarity=EXCLUDED.rarity,
                        icon_id=EXCLUDED.icon_id, stackable=EXCLUDED.stackable,
                        max_stack=EXCLUDED.max_stack, sort_order=EXCLUDED.sort_order,
                        expires_after_hours=EXCLUDED.expires_after_hours,
                        tags=EXCLUDED.tags, attributes=EXCLUDED.attributes, updated_at=NOW()
                `, [
                    row.id, row.display_name, row.description || '',
                    row.category || '', row.rarity || 'common',
                    row.icon_id || '', row.stackable !== false,
                    row.max_stack ?? 999, row.order ?? 0,
                    row.expires_after_hours ?? 0,
                    JSON.stringify(row.tags || []),
                    JSON.stringify(row.attributes || {})
                ]);
                inserted++;
            }
            break;

        case "skills":
            for (const row of rows) {
                write(`
                    INSERT INTO game_skills (id, display_name, category, skill_class,
                        activation, skill_type, element, description, positioning, deployment,
                        vfx_frames, cast_config, description_rows, criteria_unlock, hero_level_unlock, levels)
					VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, category=EXCLUDED.category,
                        skill_class=EXCLUDED.skill_class, activation=EXCLUDED.activation,
                        skill_type=EXCLUDED.skill_type, element=EXCLUDED.element, description=EXCLUDED.description,
                        positioning=EXCLUDED.positioning, deployment=EXCLUDED.deployment,
                        vfx_frames=EXCLUDED.vfx_frames, cast_config=EXCLUDED.cast_config,
						description_rows=EXCLUDED.description_rows, criteria_unlock=EXCLUDED.criteria_unlock, hero_level_unlock=EXCLUDED.hero_level_unlock,
                        levels=EXCLUDED.levels, updated_at=NOW()
                `, [
                    row.id, row.display_name, row.category || 'combat',
                    row.skill_class || '', row.activation || 'auto',
                    row.skill_type || '', row.element || '', row.description || '',
                    JSON.stringify(row.positioning || {}),
                    JSON.stringify(row.deployment || {}),
                    JSON.stringify(row.vfx_frames || []),
                    JSON.stringify(row.cast_config || {}),
                    JSON.stringify(row.description_rows || []),
                    JSON.stringify(row.createria_unlock || row.criteria_unlock || {}),
					Math.max(1, Number(row.hero_level_unlock ?? 1)),
                    JSON.stringify(row.levels || [])
                ]);
                inserted++;
            }
            break;

        case "stages":
            // stages.json has waves embedded — split into game_stages + game_stage_waves
            for (const row of rows) {
                if(managedEnemyVersion!=='0'){
                    const managed=nk.sqlQuery("SELECT id FROM game_stages WHERE id=$1 AND stage_rules->>'enemy_framework_version'='2'",[row.id]);
                    if(managed.length){preservedLevelledStages.push(String(row.id));inserted++;continue;}
                }
                if(Number((row.stage_rules||{}).enemy_framework_version)!==2) {
                    const deployed=nk.sqlQuery("SELECT id FROM game_stages WHERE id=$1 AND stage_rules->>'enemy_framework_version'='2'",[row.id]);
                    if(deployed.length){preservedLevelledStages.push(String(row.id));inserted++;continue;}
                    // Lock and recheck inside the actual transaction, not just planner preflight.
                    statements.push(`PERFORM id FROM game_stages WHERE id=${seedSqlLiteral(row.id)} FOR UPDATE`);
                    statements.push(`IF EXISTS(SELECT 1 FROM game_stages WHERE id=${seedSqlLiteral(row.id)} AND stage_rules->>'enemy_framework_version'='2') THEN RAISE EXCEPTION 'C239_LEGACY_SEED_DOWNGRADE_BLOCKED'; END IF`);
                }
                write(`
                    INSERT INTO game_stages (id, arc_id, level, display_name, description,
                        sort_order, exp_weight, is_boss, background, music, enabled_if, difficulty_levels, loot_table)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        arc_id=EXCLUDED.arc_id, level=EXCLUDED.level,
                        display_name=EXCLUDED.display_name, description=EXCLUDED.description,
						sort_order=EXCLUDED.sort_order, exp_weight=EXCLUDED.exp_weight, is_boss=EXCLUDED.is_boss,
                        background=EXCLUDED.background, music=EXCLUDED.music,
                        enabled_if=EXCLUDED.enabled_if, difficulty_levels=EXCLUDED.difficulty_levels,
                        loot_table=EXCLUDED.loot_table,
                        updated_at=NOW()
                `, [
                    row.id, row.arc_id, row.level ?? 1,
                    row.display_name, row.description || '',
                    row.order ?? row.sort_order ?? 0,
					row.exp_weight ?? 1.0, row.is_boss || false, row.background || '',
                    row.music || '',
                    JSON.stringify(row.enabled_if || {}),
                    JSON.stringify(row.difficulty_levels || []),
                    JSON.stringify(row.loot_table || [])
                ]);

                // Insert waves
                const waves = row.waves || [];
                // A stage may gain or lose waves between data revisions. Clear its
                // relational children first so obsolete wave rows cannot survive a reseed.
                write("DELETE FROM game_stage_waves WHERE stage_id = $1", [row.id]);
                for (let i = 0; i < waves.length; i++) {
                    const wave = waves[i];
                    write(`
                        INSERT INTO game_stage_waves (stage_id, wave_index, wave_id, display_name, entries)
                        VALUES ($1, $2, $3, $4, $5::jsonb)
                        ON CONFLICT (stage_id, wave_index) DO UPDATE SET
                            wave_id=EXCLUDED.wave_id, display_name=EXCLUDED.display_name,
                            entries=EXCLUDED.entries
                    `, [
                        row.id, i, wave.wave_id || wave.id || '',
                        wave.display_name || '',
                        JSON.stringify(wave.entries || [])
                    ]);
                }
                inserted++;
            }
            break;

        case "stage_levels":
            for (const row of rows) {
                write(`
                    INSERT INTO game_stage_levels (id, stage_id, level_id, display_name, description,
                        sort_order, recommended_power, exp_multiplier, stamina_cost, gold_reward, enemy_modifiers, loot_table, boss_loot_table,
                        unlock_condition, stage_rules, ui)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        stage_id=EXCLUDED.stage_id, level_id=EXCLUDED.level_id,
                        display_name=EXCLUDED.display_name, description=EXCLUDED.description,
                        sort_order=EXCLUDED.sort_order, recommended_power=EXCLUDED.recommended_power,
                        exp_multiplier=EXCLUDED.exp_multiplier, stamina_cost=EXCLUDED.stamina_cost, gold_reward=EXCLUDED.gold_reward,
						enemy_modifiers=EXCLUDED.enemy_modifiers, loot_table=EXCLUDED.loot_table, boss_loot_table=EXCLUDED.boss_loot_table, unlock_condition=EXCLUDED.unlock_condition,
                        stage_rules=EXCLUDED.stage_rules, ui=EXCLUDED.ui, updated_at=NOW()
                `, [
                    row.id, row.stage_id, row.level_id, row.display_name || row.level_id,
                    row.description || '', row.order ?? row.sort_order ?? 0,
                    row.recommended_power ?? 0, row.exp_multiplier ?? 1.0, row.stamina_cost ?? 1, row.gold_reward ?? 0,
                    JSON.stringify(row.enemy_modifiers || {}), JSON.stringify(row.loot_table || []), JSON.stringify(row.boss_loot_table || []),
                    JSON.stringify(row.unlock_condition || {}), JSON.stringify(row.stage_rules || {}),
                    JSON.stringify(row.ui || {})
                ]);
                inserted++;
            }
            break;

        case "arcs":
            for (const row of rows) {
                write(`
                    INSERT INTO game_arcs (id, display_name, description, level_min, level_max,
                        element, sort_order, enabled_if, stage_ids)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, description=EXCLUDED.description,
                        level_min=EXCLUDED.level_min, level_max=EXCLUDED.level_max,
                        element=EXCLUDED.element, sort_order=EXCLUDED.sort_order,
                        enabled_if=EXCLUDED.enabled_if, stage_ids=EXCLUDED.stage_ids
                `, [
                    row.id, row.display_name, row.description || '',
                    row.level_min ?? 1, row.level_max ?? 10,
                    row.element || '',
                    row.order ?? row.sort_order ?? 0,
                    JSON.stringify(row.enabled_if || {}),
                    JSON.stringify(row.stage_ids || [])
                ]);
                inserted++;
            }
            break;

        case "cards":
            for (const row of rows) {
                write(`
                    INSERT INTO game_cards (id, display_name, card_type, rarity, icon_id,
                        description, effect_description, effect)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, card_type=EXCLUDED.card_type,
                        rarity=EXCLUDED.rarity, icon_id=EXCLUDED.icon_id,
                        description=EXCLUDED.description, effect_description=EXCLUDED.effect_description,
                        effect=EXCLUDED.effect
                `, [
                    row.id, row.display_name, row.card_type || '',
                    row.rarity || 'common', row.icon_id || '',
                    row.description || '', row.effect_description || '',
                    JSON.stringify(row.effect || {})
                ]);
                inserted++;
            }
            break;

        case "effects":
            for (const row of rows) {
				const metadata: any = { ...row };
				delete metadata.id;
				delete metadata.display_name;
				delete metadata.description;
				delete metadata.default_props;
                write(`
                    INSERT INTO game_effects (id, display_name, description, default_props, metadata)
                    VALUES ($1,$2,$3,$4::jsonb,$5::jsonb)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, description=EXCLUDED.description,
                        default_props=EXCLUDED.default_props, metadata=EXCLUDED.metadata
                `, [
                    row.id, row.display_name, row.description || '',
					JSON.stringify(row.default_props || {}), JSON.stringify(metadata)
                ]);
                inserted++;
            }
            break;

        case "talismans":
            for (const row of rows) {
                const numericId = Number(row.id ?? 0);
                const qualityTier = numericId <= 15 ? "Hạ phẩm" : (numericId <= 25 ? "Trung phẩm" : "Thượng phẩm");
                const elementOrder = ["metal", "wood", "water", "fire", "earth"];
                const normalizedElement = row.element || elementOrder[Math.max(0, numericId - 16) % elementOrder.length];
                if (row.base_stats === undefined) row.base_stats = row.stats || {};
                if (row.skill_description === undefined) row.skill_description = row.skill || "";
                write(`
                    INSERT INTO game_talismans (id, display_name, tier, element, type, level, max_level,
                        is_equipped, description, skill, stats, upgrade_exp, upgrade_max_exp, materials,
                        active, sort_order)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14::jsonb,$15,$16)
                    ON CONFLICT (id) DO UPDATE SET
                        display_name=EXCLUDED.display_name, tier=EXCLUDED.tier, element=EXCLUDED.element,
                        type=EXCLUDED.type, level=EXCLUDED.level, max_level=EXCLUDED.max_level,
                        is_equipped=EXCLUDED.is_equipped, description=EXCLUDED.description,
                        skill=EXCLUDED.skill, stats=EXCLUDED.stats, upgrade_exp=EXCLUDED.upgrade_exp,
                        upgrade_max_exp=EXCLUDED.upgrade_max_exp, materials=EXCLUDED.materials,
                        active=EXCLUDED.active, sort_order=EXCLUDED.sort_order,
                        updated_at=NOW()
                `, [
                    row.id, row.name || row.display_name || '',
                    row.tier || qualityTier, normalizedElement, row.type || 'attack',
                    row.level ?? 1, row.max_level ?? 30,
                    row.is_equipped === true, row.description || '',
                    row.skill || '',
                    JSON.stringify(row.stats || {}),
                    row.upgrade_exp ?? 0,
                    row.upgrade_max_exp ?? 20,
                    JSON.stringify(row.materials || []),
                    row.active !== false,
                    row.sort_order ?? numericId
                ]);
                inserted++;
            }
            break;

        case "store_catalog":
            // Products removed from the seed are retained for PO history but
            // cannot be sold until explicitly present and active again.
            if (data.replace_all === true) write("UPDATE game_store_products SET active = FALSE, updated_at = NOW()", []);
            for (const row of rows) {
                const rewards = Array.isArray(row.rewards) ? row.rewards : [];
                if (!row.product_id || !row.id || rewards.length === 0) {
                    return JSON.stringify({ error: `Invalid store product: ${row.product_id || row.id || "unknown"}` });
                }
                for (const reward of rewards) {
                    if (!reward || ["item","hero","currency","entitlement","stamina"].indexOf(reward.reward_type) < 0 || !reward.reward_id || !Number.isSafeInteger(reward.quantity) || reward.quantity <= 0) {
                        return JSON.stringify({ error: `Invalid reward in product ${row.product_id}` });
                    }
                    if (reward.reward_type === "item" && nk.sqlQuery("SELECT id FROM game_items WHERE id = $1", [reward.reward_id]).length === 0) {
                        return JSON.stringify({ error: `Unknown item ${reward.reward_id} in product ${row.product_id}` });
                    }
                    if (reward.reward_type === "hero" && nk.sqlQuery("SELECT id FROM game_heroes WHERE id = $1", [reward.reward_id]).length === 0) {
                        return JSON.stringify({ error: `Unknown hero ${reward.reward_id} in product ${row.product_id}` });
                    }
                    if(reward.reward_type==='item'||reward.reward_type==='hero') {
                        const refTable=reward.reward_type==='item'?'game_items':'game_heroes';
                        checks.push(`IF NOT EXISTS(SELECT 1 FROM ${refTable} WHERE id=${seedSqlLiteral(reward.reward_id)}) THEN RAISE EXCEPTION 'Store reward reference missing at commit'; END IF`);
                    }
                }
                const normalizedUi = { ...row, fulfillment_type: "consumable" };
                write(`
                    INSERT INTO game_store_products
                        (product_id, pack_id, tab_id, display_name, description, badge,
                         icon_type, icon_key, fallback_price, google_product_type,
                         fulfillment_type, active, unique_purchase, purchase_limit,
                         purchase_limit_period, ui)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb)
                    ON CONFLICT (product_id) DO UPDATE SET
                        pack_id=EXCLUDED.pack_id, tab_id=EXCLUDED.tab_id,
                        display_name=EXCLUDED.display_name, description=EXCLUDED.description,
                        badge=EXCLUDED.badge, icon_type=EXCLUDED.icon_type, icon_key=EXCLUDED.icon_key,
                        fallback_price=EXCLUDED.fallback_price, google_product_type=EXCLUDED.google_product_type,
                        fulfillment_type=EXCLUDED.fulfillment_type, active=EXCLUDED.active,
                        unique_purchase=EXCLUDED.unique_purchase, purchase_limit=EXCLUDED.purchase_limit,
                        purchase_limit_period=EXCLUDED.purchase_limit_period, ui=EXCLUDED.ui,
                        updated_at=NOW()
                `, [
                    row.product_id, row.id, row.tab_id || "", row.name || row.title || row.id,
                    row.desc || row.subtitle || "", row.badge || "", row.icon_type || "pack",
                    row.icon_key || "", row.price || row.display_price || "", "inapp",
                    "consumable", row.active === true,
                    row.unique_purchase === true, Number(row.purchase_limit ?? 0),
                    row.purchase_limit_period || "", JSON.stringify(normalizedUi)
                ]);
                write("DELETE FROM game_store_product_rewards WHERE product_id = $1", [row.product_id]);
                rewards.forEach((reward: any, index: number) => write(`
                    INSERT INTO game_store_product_rewards
                        (product_id, line_no, reward_type, reward_id, quantity, metadata)
                    VALUES ($1,$2,$3,$4,$5,$6::jsonb)
                `, [row.product_id, index + 1, reward.reward_type, reward.reward_id,
                    Number(reward.quantity), JSON.stringify(reward.metadata || {})]));
                inserted++;
            }
            break;

        case "spirit_roots":
            for (const row of rows) {
                const invalid=srValidate(row);
                if(invalid)return JSON.stringify({error:invalid});
                write("PERFORM spirit_root_save($1::jsonb,$2,TRUE)",[JSON.stringify(row),ctx.userId||'initial-seed']);
                checks.push(`IF NOT EXISTS(SELECT 1 FROM game_spirit_roots WHERE id=${seedSqlLiteral(row.id)} AND max_level=${row.max_level}) OR (SELECT count(*) FROM game_spirit_root_levels WHERE root_id=${seedSqlLiteral(row.id)})<>${row.max_level} THEN RAISE EXCEPTION 'Spirit root seed readback mismatch'; END IF`);
                inserted++;
            }
            break;

        case "content_configs":
            for (const row of rows) {
                if (!row.id || !row.payload) return JSON.stringify({ error: "Invalid content config" });
                if (String(row.id) === "events") {
                    const validationError = eventValidateConfig(row.payload);
                    if (validationError) return JSON.stringify({ error: `Invalid events config: ${validationError}` });
                }
                write(`
                    INSERT INTO game_content_configs (id, payload, active, updated_at)
                    VALUES ($1, $2::jsonb, $3, NOW())
                    ON CONFLICT (id) DO UPDATE SET payload=EXCLUDED.payload,
                        active=EXCLUDED.active, updated_at=NOW()
                `, [row.id, JSON.stringify(row.payload), row.active !== false]);
                inserted++;
            }
            break;

        case "remote_settings":
            for (const row of rows) {
                write(`INSERT INTO remote_config_settings (module,key,value_type,value,description,is_active,updated_by)
                    VALUES ($1,$2,$3,$4,$5,$6,$7)
                    ON CONFLICT (module,key) DO UPDATE SET value_type=EXCLUDED.value_type,
                    value=EXCLUDED.value,description=EXCLUDED.description,is_active=EXCLUDED.is_active,
                    updated_by=EXCLUDED.updated_by,updated_at=NOW()`,
                    [row.module,row.key,row.value_type,row.value,row.description ?? "",row.is_active !== false,ctx.userId || "http-key-seed"]);
                inserted++;
            }
            break;

        case "config":
            // progression.json → key="progression"
            write(`
                INSERT INTO game_config (key, value)
                VALUES ($1, $2::jsonb)
                ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=NOW()
            `, [data.config_key || 'progression', JSON.stringify(data.config_value || {})]);
            inserted = 1;
            break;

        case "meridian": {
            const mErr = mrdValidateBundle(data.meridian_bundle || data);
            if (mErr) return JSON.stringify({ error: mErr, code: 422 });
            const mBundle = mrdNormalizeBundle(data.meridian_bundle || data);
            mrdSaveBundleToDb(nk, mBundle, ctx.userId || "http-key-seed");
            return JSON.stringify({ success: true, table: "meridian", inserted: mBundle.nodes.length });
        }

        case "hero_domains": {
            const hdErr = hdValidateBundle(data.hero_domains_bundle || data);
            if (hdErr) return JSON.stringify({ error: hdErr, code: 422 });
            const hdBundle = hdNormalizeBundle(data.hero_domains_bundle || data);
            hdSaveBundleToDb(nk, hdBundle, ctx.userId || "http-key-seed");
            return JSON.stringify({ success: true, table: "hero_domains", inserted: hdBundle.levels.length });
        }

        default:
            return JSON.stringify({ error: `Unknown table: ${table}` });
    }

    const columns = seedWriteColumns(table);
    if (columns && Array.isArray(rows)) for (const row of rows) {
        if(table==='stages'&&preservedLevelledStages.indexOf(String(row.id))>=0)continue;
        const fields = Object.keys(columns).filter(key => key === "metadata" || row[key] !== undefined);
        if (!fields.length) continue;
        const params: any[] = [row.id];
        const assignments = fields.map(key => {
            let value = row[key];
            if (table === "skills" && key === "metadata") {
                value = {...row};
                ["id","display_name","category","skill_class","activation","skill_type","element","description",
                 "positioning","deployment","vfx_frames","cast_config","description_rows","criteria_unlock",
                 "createria_unlock","hero_level_unlock","levels","metadata","scaling_config"].forEach(k => delete value[k]);
            }
            params.push(columns[key] === "JSONB" ? JSON.stringify(value) : value);
            return `${key}=$${params.length}${columns[key] === "JSONB" ? "::jsonb" : ""}`;
        });
        write(`UPDATE game_${table} SET ${assignments.join(",")} WHERE id=$1`, params);
        const predicates = fields.map((key, index) => `${key} IS NOT DISTINCT FROM (jsonb_populate_record(NULL::game_${table},jsonb_build_object('${key}',${seedSqlLiteral(params[index + 1])}${columns[key] === "JSONB" ? "::jsonb" : ""}))).${key}`);
        checks.push(`IF NOT EXISTS (SELECT 1 FROM game_${table} WHERE id=${seedSqlLiteral(row.id)} AND ${predicates.join(" AND ")}) THEN RAISE EXCEPTION 'Seed extension readback mismatch'; END IF`);
    }
    // One PostgreSQL statement runs every mutation atomically, even with pooled connections.
    const body = "BEGIN\nPERFORM pg_advisory_xact_lock(143,2);\n" + statements.concat(checks).concat(["NULL"]).join(";\n") + ";\nEND";
    nk.sqlExec("DO " + seedSqlLiteral(body), []);
    logger.info(`Seeded ${inserted} rows into ${table}`);
    return JSON.stringify({ success: true, table, inserted, ...(preservedLevelledStages.length?{preserved_levelled:preservedLevelledStages.length}: {}) });
    } catch (error) {
        return JSON.stringify({error: "Seed failed; no changes committed", code: 422});
    }
};

function seedCompileBundle(ctx:nkruntime.Context,logger:nkruntime.Logger,nk:nkruntime.Nakama,data:any):string {
    if(!Array.isArray(data.requests)||data.requests.length<1||data.requests.length>100)
        return JSON.stringify({error:'Invalid seed bundle',code:400});
    const compiled:string[]=[];
    const results:any[]=[];
    const staged:{[table:string]:string[]}={};
    const planner:any=Object.create(nk);
    planner.sqlExec=(sql:string,params:any[])=>{compiled.push(params.length?seedBindSql(sql,params):sql);};
    planner.sqlQuery=(sql:string,params:any[])=>{
        for(const table of ['items','heroes']) {
            if(sql==='SELECT id FROM game_'+table+' WHERE id = $1' && staged[table] && staged[table].indexOf(String(params[0]))>=0)
                return [{id:params[0]}];
        }
        return nk.sqlQuery(sql,params);
    };
    for(let i=0;i<data.requests.length;i++) {
        const request=data.requests[i];
        if(!request||request.table==='bundle')return JSON.stringify({error:'Nested or invalid seed bundle',request_index:i});
        const result=JSON.parse(seedCompileRequest(ctx,logger,planner,JSON.stringify(request)));
        if(result.success!==true)return JSON.stringify({error:result.error||'Seed validation failed',request_index:i,table:request.table});
        results.push(result);
        if(request.table==='items'||request.table==='heroes')staged[request.table]=(staged[request.table]||[]).concat(request.rows.map((r:any)=>String(r.id)));
    }
    try {
        // One SQL statement/transaction: no pooled connection BEGIN/COMMIT assumptions.
        nk.sqlExec('DO '+seedSqlLiteral('BEGIN\nPERFORM pg_advisory_xact_lock(143,2);\n'+compiled.map(sql=>'EXECUTE '+seedSqlLiteral(sql)+';').join('\n')+'\nEND'),[]);
        return JSON.stringify({success:true,table:'bundle',atomic:true,results});
    }catch(error){logger.error('seedCompileBundle failed: %s', String(error));return JSON.stringify({error:'Atomic seed bundle rolled back',code:409});}
}

// Operational bootstrap marker, not a gameplay version or content release.
const SEED_AUTHORITY_TABLES = [
    'enemy_catalog','enemy_catalog_releases','enemy_skill_catalog','enemy_stage_entries','enemy_visual_assets','enemy_visual_sets',
    'game_arcs','game_cards','game_config','game_content_configs','game_effects',
    'game_enemies','game_heroes','game_items','game_skills','game_spirit_root_levels',
    'game_spirit_roots','game_stage_levels','game_stage_waves','game_stages',
    'game_store_product_rewards','game_store_products','game_talismans',
    'remote_config_releases','remote_config_settings'
];
// Conservative adoption also protects legacy DBs whose catalogs were removed.
const SEED_EXISTING_DATA_TABLES = SEED_AUTHORITY_TABLES.concat([
    'enemy_catalog_state',
    'monetization_purchase_orders','monetization_purchases','payment_financial_records',
    'player_monetization_entitlements','player_vip_credits','storage','store_receipt_reservations'
]);

function createSeedInitializationTables(nk:nkruntime.Nakama):void {
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS game_seed_initialization (
        id TEXT PRIMARY KEY CHECK(id='initial_data'),
        state TEXT NOT NULL CHECK(state IN ('initialized','adopted_existing')),
        actor TEXT NOT NULL, completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,[]);
    nk.sqlExec(`CREATE OR REPLACE FUNCTION game_seed_apply(commands JSONB, who TEXT)
      RETURNS TEXT LANGUAGE plpgsql AS $bootstrap$
      DECLARE current_state TEXT; target TEXT; populated BOOLEAN; statement TEXT;
      BEGIN
        PERFORM pg_advisory_xact_lock(143,2);
        SELECT state INTO current_state FROM game_seed_initialization WHERE id='initial_data';
        IF FOUND THEN RETURN current_state; END IF;
        -- Block competing admin/catalog writes until emptiness and seed commit agree.
        FOREACH target IN ARRAY ARRAY[${SEED_EXISTING_DATA_TABLES.map(seedSqlLiteral).join(',')}]::TEXT[] LOOP
          IF to_regclass(target) IS NOT NULL THEN
            EXECUTE format('LOCK TABLE %I IN SHARE ROW EXCLUSIVE MODE',target);
          END IF;
        END LOOP;
        FOREACH target IN ARRAY ARRAY[${SEED_EXISTING_DATA_TABLES.map(seedSqlLiteral).join(',')}]::TEXT[] LOOP
          IF to_regclass(target) IS NOT NULL THEN
            IF target='enemy_catalog_state' THEN
              EXECUTE 'SELECT EXISTS(SELECT 1 FROM enemy_catalog_state WHERE revision>0 OR active_release IS NOT NULL OR metadata<>''{}''::jsonb)' INTO populated;
            ELSE
              EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I)',target) INTO populated;
            END IF;
            IF populated THEN
              INSERT INTO game_seed_initialization(id,state,actor) VALUES('initial_data','adopted_existing',who);
              RETURN 'adopted_existing';
            END IF;
          END IF;
        END LOOP;
        IF jsonb_typeof(commands) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_SEED_COMMANDS'; END IF;
        IF jsonb_array_length(commands)=0 THEN RETURN 'pending'; END IF;
        FOR statement IN SELECT jsonb_array_elements_text(commands) LOOP EXECUTE statement; END LOOP;
        INSERT INTO game_seed_initialization(id,state,actor) VALUES('initial_data','initialized',who);
        RETURN 'applied';
      END $bootstrap$`,[]);
    // Adopt legacy DBs without reading a seed file or changing a content row.
    nk.sqlQuery("SELECT game_seed_apply('[]'::jsonb,'startup') AS state",[]);
}

function seedInitialBundleError(data:any):string {
    if(data.table!=='bundle'||!Array.isArray(data.requests)||!data.requests.length||data.requests.length>100)
        return 'Initial seed requires one complete bundle; use admin/API or an explicit migration for changes';
    const tables=['heroes','enemies','items','skills','arcs','stages','stage_levels','cards','effects','talismans','store_catalog','content_configs','remote_settings','spirit_roots'];
    for(const table of tables)if(!data.requests.some((r:any)=>r&&r.table===table&&Array.isArray(r.rows)&&r.rows.length))return 'Incomplete initial bundle: '+table;
    if(!data.requests.some((r:any)=>r&&r.table==='config'&&r.config_key==='progression'&&r.config_value))return 'Incomplete initial bundle: progression';
    for(const id of SPIRIT_ROOT_IDS)if(!data.requests.some((r:any)=>r&&r.table==='spirit_roots'&&r.rows.some((v:any)=>v&&v.id===id)))return 'Incomplete initial spirit root: '+id;
    const configs=['trial_tower','daily_checkin','events','stamina','vip','rewarded_ads','enemy_skills','boss_skills','tribulation','ruins'];
    for(const id of configs)if(!data.requests.some((r:any)=>r&&r.table==='content_configs'&&r.rows.some((v:any)=>v&&v.id===id)))return 'Incomplete initial content config: '+id;
    if(!data.requests.some((r:any)=>r&&r.table==='content_configs'&&r.rows.some((v:any)=>v&&v.id==='thien_dao')))return 'Incomplete initial content config: thien_dao';
    for(const key of ['feature_unlocks','realm_milestones','campaign_wave_pressure'])
        if(!data.requests.some((r:any)=>r&&r.table==='remote_settings'&&r.rows.some((v:any)=>v&&v.module==='system'&&v.key===key)))return 'Incomplete initial setting: '+key;
    return '';
}

const seedGameData:nkruntime.RpcFunction=(ctx,logger,nk,payload):string=>{
    if(ctx.userId&&!isConfigAdmin(ctx))return JSON.stringify({error:'Forbidden',code:403});
    let data:any;
    try{data=JSON.parse(payload);}catch(_){return JSON.stringify({error:'Invalid JSON',code:400});}
    if(!data||typeof data!=='object'||Array.isArray(data))return JSON.stringify({error:'Expected object',code:400});
    try{
        const actor=ctx.userId||'http-key-seed';
        const state=nk.sqlQuery("SELECT game_seed_apply('[]'::jsonb,$1) AS state",[actor])[0].state;
        if(data.table==='status')return JSON.stringify({success:true,table:'status',one_time:true,seed_state:state});
        if(state!=='pending')return JSON.stringify({success:true,table:String(data.table||'bundle'),atomic:true,skipped:true,seed_state:state,inserted:0,results:[]});
        const invalid=seedInitialBundleError(data);
        if(invalid)return JSON.stringify({error:invalid,code:400});
        const commands:string[]=[];
        const planner:any=Object.create(nk);
        planner.sqlExec=(sql:string,params:any[])=>commands.push(params.length?seedBindSql(sql,params):sql);
        seedBootstrapDefaults(planner);
        const result=JSON.parse(seedCompileBundle(ctx,logger,planner,data));
        if(result.success!==true)return JSON.stringify(result);
        const applied=nk.sqlQuery('SELECT game_seed_apply($1::jsonb,$2) AS state',[JSON.stringify(commands),actor])[0].state;
        if(applied!=='applied')return JSON.stringify({success:true,table:'bundle',atomic:true,skipped:true,seed_state:applied,inserted:0,results:[]});
        return JSON.stringify(Object.assign({},result,{skipped:false,seed_state:'initialized'}));
    }catch(error){logger.error('seedGameData failed: %s', String(error));return JSON.stringify({error:'Initial seed failed; no changes committed',code:409});}
};
