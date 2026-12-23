// C118: pure permanent-loadout projection. No storage writes or RNG.
function cpObject(value: any): any {
    if (typeof parseJsonb === "function") value = parseJsonb(value);
    if (typeof value === "string") { try { value = JSON.parse(value); } catch (_) { return {}; } }
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function cpArray(value: any): any[] {
    if (typeof parseJsonb === "function") value = parseJsonb(value);
    if (typeof value === "string") { try { value = JSON.parse(value); } catch (_) { return []; } }
    return Array.isArray(value) ? value : [];
}
function cpNumber(value: any, fallback: number = 0): number {
    const number = Number(value); return value === undefined || value === null || !isFinite(number) ? fallback : number;
}
function cpClamp(value: number, low: number, high: number): number { return Math.max(low, Math.min(high, value)); }
function cpRound(value: number): number { return Math.floor(value + 0.5); }
// Canonical unit engine: the same conversion used by client CombatSpeedService.
function cpBasicAttackRate(spd: number): number {
    return Number.isFinite(spd) && spd > 0 ? spd / 100 : 0;
}
function cpValidSpeedUnits(progression: any): boolean {
    const c = cpObject(progression.combat_speed);
    const source = c.version === 2 ? "spd_points" : "attacks_per_second";
    return (c.version === 1 || c.version === 2) && c.hero_unit === "spd_points" && c.enemy_source_unit === source && c.reference_spd === 100 && c.skill_flight_enabled === false;
}
function cpHeroAttributes(hero: any, level: number, progression: any): any {
    const result = Object.assign({}, cpObject(hero.attributes));
    const growth = cpObject(hero.level_up_stats);
    const cap = cpNumber(cpObject(progression.persistent_leveling).max_hero_level, 1);
    if (Number(hero.formula_version) === 2) return heroAttributesV2({
        formula_version: 2,
        attributes: result,
        level_up_stats: growth,
        balance_x: cpArray(hero.balance_x),
        balance_stats: cpObject(hero.balance_stats),
    }, cpClamp(Math.floor(level),1,cap), cap);
    const ranges = cpArray(hero.balance_x);
    if (ranges.length) {
        applyHeroStatBalance(result, growth, ranges, cpClamp(Math.floor(level), 1, cap));
        return result;
    }
    const multiplicative = ["hp", "atk", "def", "move_speed", "attack_speed", "attack_range"];
    for (let i = 1; i < cpClamp(Math.floor(level), 1, cap); i++) {
        for (const key of Object.keys(growth)) result[key] = multiplicative.indexOf(key) >= 0
            ? cpNumber(result[key]) * cpNumber(growth[key]) : cpNumber(result[key]) + cpNumber(growth[key]);
    }
    return result;
}
function cpAmplification(level: number, progression: any, element: string = ""): number {
    const maps = cpObject(cpObject(progression.element_combat).root_levels);
    if (Object.keys(maps).length) return cpNumber(cpObject(maps[element])[String(Math.max(0,Math.floor(level)))]);
    level = cpClamp(Math.floor(level), 0, cpNumber(cpObject(progression.element_upgrade).max_level));
    for (const tier of cpArray(cpObject(progression.element_combat).level_amplification_tiers)) {
        if (level >= tier.level_min && level <= tier.level_max) return cpNumber(tier.base_pct) + (level-cpNumber(tier.base_level))*cpNumber(tier.per_level_pct);
    }
    return 0;
}
function cpDurability(item: any, cfg: any): number {
    const durability = cpClamp(cpNumber(item.durability, 100), 0, 100);
    for (const tier of cpArray(cfg.durability_tiers)) if (durability <= tier.max) return cpNumber(tier.factor);
    return 1;
}
function cpEquipped(inventory: any[], items: any[]): any[] {
    const result: any[] = [], seen: any = {};
    for (const item of inventory) {
        if (!item || item.is_equipped !== true || cpNumber(item.quantity, 1) <= 0) continue;
        const definition = items.find(def => def.id === item.item_id && def.category === "talisman");
        if (!definition) continue;
        const key = String(item.instance_id || item.item_id);
        if (seen[key]) continue;
        seen[key] = true;
        const attrs = cpObject(definition.attributes), stats: any = {};
        const source = cpObject(item.current_stats);
        if (Object.keys(source).length) Object.assign(stats, source);
        else {
            const rolled = cpObject(item.base_rolled_stats), base = Object.keys(rolled).length ? rolled : cpObject(attrs.base_stats);
            Object.assign(stats, base);
            const growth = cpObject(attrs.stat_growth);
            const level = cpClamp(Math.floor(cpNumber(item.level, 1)), 1, cpNumber(attrs.max_level, 30));
            for (const stat of Object.keys(growth)) stats[stat] = cpNumber(stats[stat]) + (level-1)*cpNumber(growth[stat]);
        }
        result.push(Object.assign({}, attrs, item, {stats, skill_id: String(attrs.skill_id || ""), element: String(attrs.element || "")}));
    }
    return result;
}
function cpApplyEquipment(attributes: any, equipped: any[], cfg: any, elementCfg: any): any {
    const result = Object.assign({}, attributes);
    for (const item of equipped) {
        const factor = cpDurability(item, cfg), s = item.stats;
        for (const stat of ["hp", "atk", "def", "spirit"]) result[stat] = cpNumber(result[stat]) + cpNumber(s[stat])*factor;
        const hpPct = Math.max(0, cpNumber(s.hp_pct));
        if (hpPct > 0) result.hp = cpNumber(result.hp) * (1 + hpPct * factor * 0.01);
        const atkPct = Math.max(0, cpNumber(s.atk_pct));
        if (atkPct > 0) result.atk = cpNumber(result.atk) * (1 + atkPct * factor * 0.01);
        const defPct = Math.max(0, cpNumber(s.def_pct));
        if (defPct > 0) result.def = cpNumber(result.def) * (1 + defPct * factor * 0.01);
        const critRateBonus = Math.max(0, cpNumber(s.crit_rate));
        if (critRateBonus > 0) result.crit_rate = cpClamp(cpNumber(result.crit_rate) + critRateBonus * factor, 0, 1);
        const critDmgBonus = Math.max(0, cpNumber(s.crit_damage));
        if (critDmgBonus > 0) result.crit_damage = cpClamp(cpNumber(result.crit_damage, 1.5) + critDmgBonus * factor, 1, cpNumber(cfg.crit_damage_cap, 10));
        result.attack_speed = (cpNumber(result.attack_speed) + (cpNumber(s.attack_speed)+cpNumber(s.spd))*factor)*(1+cpNumber(s.speed_pct)*factor*0.01);
        result.skill_cooldown_mul = Math.max(cpNumber(cfg.cooldown_multiplier_floor), cpNumber(result.skill_cooldown_mul,1)*(1-Math.max(0,cpNumber(s.cooldown_reduction_pct))*factor*0.01));
        result.dodge_rate = cpClamp(cpNumber(result.dodge_rate)+Math.max(0,cpNumber(s.dodge_rate))*factor,0,cpNumber(cfg.dodge_cap));
        result.element_resist_pct = cpClamp(cpNumber(result.element_resist_pct)+Math.max(0,cpNumber(s.element_resist_pct))*factor,0,cpNumber(elementCfg.talisman_resistance_cap_pct));
        result.attack_range = cpNumber(result.attack_range)*(1+Math.max(0,cpNumber(s.skill_range_bonus_pct))*factor*0.01);
        result.luck = cpClamp(cpNumber(result.luck) + Math.max(0, cpNumber(s.luck)) * factor, 0, 70);
    }
    return result;
}
function cpTalismanSkillTier(level: number): number {
    return Math.max(1, Math.min(5, 1 + Math.floor((Math.max(1, Math.floor(level || 1)) - 1) / 5)));
}
function cpSkillData(id: string, level: number, skills: any[]): any {
    const skill = skills.find(s => s.id === id);
    if (!skill) return {};
    const levels = cpArray(skill.levels); if (!levels.length) return {};
    const effectiveLevel = id.startsWith("skill_talisman_") ? cpTalismanSkillTier(level) : Math.floor(level);
    const entry = levels[cpClamp(effectiveLevel-1,0,levels.length-1)];
    return Object.assign({},cpObject(entry.stats),cpObject(skill.cast_config),cpObject(entry.cast_config),{passive:skill.skill_class==="passive"});
}
function cpSkillCasts(stats: any, cooldownMul: number, cfg: any, item: any = null): number {
    const horizon = cpNumber(cfg.horizon_seconds);
    if (item && cpNumber(item.durability,100)<=0) return 0;
    if (stats.passive) return horizon/Math.max(cpNumber(cfg.minimum_cooldown),cpNumber(stats.contact_cooldown),cpNumber(stats.revolution_duration,1)/Math.max(1,cpNumber(stats.orb_count,1)));
    let casts = horizon/Math.max(cpNumber(cfg.minimum_cooldown),cpNumber(stats.cooldown,1)*cooldownMul);
    if (item) {
        casts = Math.min(casts,Math.max(0,cpNumber(item.max_battle_uses)));
        const cost = cpNumber(item.durability_cost_per_cast);
        if (cost>0) casts = Math.min(casts,Math.ceil(cpNumber(item.durability,100)/cost));
    }
    return casts;
}
function cpSkillDps(id: string, level: number, atk: number, crit: number, cooldownMul: number, skills: any[], cfg: any, item: any = null, attrs: any = null): number {
    const stats = cpSkillData(id,level,skills); if (!Object.keys(stats).length) return 0;
    const spiritAmp = (id.startsWith("skill_talisman_") && attrs) ? (1 + Math.min(Math.max(0, cpNumber(attrs.spirit)) * 0.0015, 0.45)) : 1;
    if (Array.isArray(stats.damage_scaling) && stats.damage_scaling.length > 0 && attrs) {
        let scaledBase = 0;
        for (const entry of stats.damage_scaling) {
            if (!entry || typeof entry !== "object") continue;
            const sk = String(entry.stat || "atk").toLowerCase();
            const pct = Math.max(0, cpNumber(entry.pct));
            const val = Math.max(0, cpNumber(sk === "max_hp" ? attrs.hp : attrs[sk]));
            scaledBase += val * pct * 0.01;
        }
        return scaledBase * spiritAmp * crit * cpSkillCasts(stats, cooldownMul, cfg, item) / cpNumber(cfg.horizon_seconds);
    }
    const override = cpObject(cpObject(cfg.skill_overrides)[id]);
    let damage = 0;
    for (const key of Object.keys(cpObject(cfg.skill_hit_weights))) damage += Math.max(0,cpNumber(stats[key]))*cpNumber(cfg.skill_hit_weights[key]);
    if (stats.center_damage_pct!==undefined) damage=cpNumber(stats.center_damage_pct)*cpNumber(override.center_hit_weight,0.5)+cpNumber(stats.damage_per_slash_pct)*(1-cpNumber(override.center_hit_weight,0.5));
    if (stats.damage_min_pct!==undefined) damage=(cpNumber(stats.damage_min_pct)+cpNumber(stats.damage_max_pct))*0.5;
    if (Array.isArray(stats.damage_pct_by_shot)) damage=stats.damage_pct_by_shot.reduce((sum:number,v:any)=>sum+cpNumber(v),0);
    damage *= Math.max(1,cpNumber(stats.strike_count,1));
    damage *= cpNumber(override.damage_multiplier,1);
    const projectiles = override.projectile_base!==undefined ? cpNumber(override.projectile_base)+Math.floor((Math.max(1,level)-1)/Math.max(1,cpNumber(override.projectile_level_interval))) : Math.max(1,cpNumber(stats.projectile_count,1));
    damage *= 1+(projectiles-1)*cpNumber(override.projectile_factor,1);
    return atk*crit*damage*spiritAmp*0.01*cpSkillCasts(stats,cooldownMul,cfg,item)/cpNumber(cfg.horizon_seconds);
}
function cpApplyMeridian(attributes: any, meridianStats: any, cfg: any, elementCfg: any): any {
    const stats = cpObject(meridianStats);
    if (!Object.keys(stats).length) return attributes;
    const result = Object.assign({}, attributes);
    for (const flatKey of ["hp", "atk", "def", "move_speed"]) {
        const v = cpNumber(stats[flatKey], 0);
        if (v !== 0) result[flatKey] = cpNumber(result[flatKey], 0) + v;
    }
    const spd = cpNumber(stats.spd, 0) + cpNumber(stats.attack_speed, 0);
    if (spd !== 0) result.attack_speed = cpNumber(result.attack_speed, 0) + spd;
    const critRate = cpNumber(stats.crit_rate, 0);
    if (critRate !== 0) result.crit_rate = cpClamp(cpNumber(result.crit_rate, 0) + critRate, 0, 1);
    const critDmg = cpNumber(stats.crit_damage, 0);
    if (critDmg !== 0) result.crit_damage = cpClamp(cpNumber(result.crit_damage, 1) + critDmg, 1, cpNumber(cfg.crit_damage_cap, 10));
    const dodge = cpNumber(stats.dodge_rate, 0);
    if (dodge !== 0) result.dodge_rate = cpClamp(cpNumber(result.dodge_rate, 0) + dodge, 0, cpNumber(cfg.dodge_cap, 0.6));
    const cdr = cpNumber(stats.cooldown_reduction_pct, 0);
    if (cdr > 0) result.skill_cooldown_mul = Math.max(cpNumber(cfg.cooldown_multiplier_floor, 0.35), cpNumber(result.skill_cooldown_mul, 1) * (1 - cdr * 0.01));
    const regen = cpNumber(stats.regen_percent_per_10s, 0);
    if (regen > 0) result.regen_percent_per_10s = cpClamp(cpNumber(result.regen_percent_per_10s, 0) + regen, 0, cpNumber(cfg.regen_cap, 0.1));
    const elemRes = cpNumber(stats.element_resist_pct, 0);
    if (elemRes > 0) result.element_resist_pct = cpClamp(cpNumber(result.element_resist_pct, 0) + elemRes, 0, cpNumber(elementCfg.talisman_resistance_cap_pct, 75));
    return result;
}
function cpMeridianStats(profile: any, progression: any): any {
    const mCfg = cpObject(progression.meridian);
    const unlockLevel = cpNumber(cpObject(mCfg.config).unlock_level, 5);
    if (Number(profile.level || 1) < unlockLevel) return {};
    const progress = cpObject(profile.meridian_progress);
    const unlockedIds = Object.keys(progress).filter(id => cpObject(progress[id]).unlocked === true);
    if (!unlockedIds.length) return {};
    const unlockedSet: any = {};
    for (const id of unlockedIds) unlockedSet[id] = true;
    const totals: any = {};
    for (const node of cpArray(mCfg.nodes)) {
        if (!node || node.role === "root" || !unlockedSet[String(node.id || "")]) continue;
        const ns = cpObject(node.stats);
        for (const key of Object.keys(ns)) {
            const val = cpNumber(ns[key], 0);
            if (val > 0) totals[key] = (totals[key] || 0) + val;
        }
    }
    return totals;
}
function cpDomainStats(profile: any, progression: any, heroId: string, heroLevel: number): any {
    const hdCfg = cpObject(progression.hero_domains);
    const cfg = cpObject(hdCfg.config);
    const unlockUser = cpNumber(cfg.unlock_user_level, 70);
    const unlockHero = cpNumber(cfg.unlock_hero_level, 70);
    if (Number(profile.level || 1) < unlockUser || heroLevel < unlockHero) return {};
    const entry = cpObject(cpObject(cpObject(profile.hero_domains).heroes)[heroId]);
    const level = Math.floor(cpNumber(entry.level, 0));
    if (level <= 0) return {};
    const kit = cpArray(hdCfg.kits).find((k: any) => k && k.hero_id === heroId);
    if (!kit) return {};
    const maxLvl = Math.max(2, cpNumber(cfg.max_level, 30));
    const clamped = Math.max(1, Math.min(maxLvl, level));
    const t = (clamped - 1) / (maxLvl - 1);
    const selfStats = cpObject(kit.self_stats);
    const minMap = cpObject(selfStats.min_lv1);
    const maxMap = cpObject(selfStats.max_lv30);
    const out: any = {};
    for (const k of Array.from(new Set(Object.keys(minMap).concat(Object.keys(maxMap))))) {
        const lo = cpNumber(minMap[k], 0), hi = cpNumber(maxMap[k], lo);
        const val = Math.round((lo + (hi - lo) * t) * 10000) / 10000;
        if (val !== 0) out[k] = val;
    }
    return out;
}
function cpApplyDomain(attributes: any, domainStats: any, cfg: any, elementCfg: any): any {
    const stats = cpObject(domainStats);
    if (!Object.keys(stats).length) return attributes;
    if (typeof hdApplyStatsToAttributes === "function") return hdApplyStatsToAttributes(attributes, stats, elementCfg, cfg);
    return attributes;
}
function cpApplyThanLuan(attributes: any, lawStats: any, cfg: any): any {
    const stats = cpObject(lawStats);
    if (!Object.keys(stats).length) return attributes;
    const result = Object.assign({}, attributes);
    const pdr = cpClamp(cpNumber(stats.persistent_damage_reduction, 0), 0, 0.95);
    if (pdr > 0) {
        const existingPdr = cpClamp(cpNumber(result.persistent_damage_reduction, 0), 0, 0.95);
        result.persistent_damage_reduction = cpClamp(1 - (1 - existingPdr) * (1 - pdr), 0, 0.95);
    }
    if (stats.dot_damage_reduction !== undefined) {
        result.dot_damage_reduction = cpClamp(cpNumber(stats.dot_damage_reduction, 0), 0, 0.95);
    }
    if (stats.control_duration_reduction !== undefined) {
        result.control_duration_reduction = cpClamp(cpNumber(stats.control_duration_reduction, 0), 0, 0.95);
    }
    const critRate = cpNumber(stats.crit_rate, 0);
    if (critRate > 0) {
        result.crit_rate = cpClamp(cpNumber(result.crit_rate, 0) + critRate, 0, 1);
    }
    const critDmg = cpNumber(stats.crit_damage, 0);
    if (critDmg > 0) {
        result.crit_damage = cpClamp(cpNumber(result.crit_damage, 1) + critDmg, 1, cpNumber(cfg && cfg.crit_damage_cap, 10));
    }
    return result;
}
function cpEvaluate(hero: any, level: number, affinities: any, roots: any, equipped: any[], skills: any[], progression: any, meridianStats: any = null, domainStats: any = null, lawStats: any = null): any {
    const cfg = progression.combat_power, ec = progression.element_combat;
    const baseAttrs = cpApplyMeridian(cpApplyEquipment(cpHeroAttributes(hero,level,progression),equipped,cfg,ec),meridianStats,cfg,ec);
    const domainAttrs = cpApplyDomain(baseAttrs, domainStats, cfg, ec);
    const a = cpApplyThanLuan(domainAttrs, lawStats, cfg);
    const crit = 1+cpClamp(cpNumber(a.crit_rate),0,1)*(cpClamp(cpNumber(a.crit_damage,1),1,cpNumber(cfg.crit_damage_cap))-1);
    const element = String(hero.element || ""), amp = cpAmplification(cpNumber(roots[element]),progression,element);
    const attackMultiplier = 1+Math.max(0,cpNumber(affinities[element]))*amp*0.0001;
    const atk = Math.max(0,cpNumber(a.atk));
    const basicRate = cpBasicAttackRate(cpNumber(a.attack_speed));
    let dps = hero.auto_basic_attack === false ? 0 : atk*cpNumber(cfg.basic_damage_multiplier)*crit*basicRate;
    for (const id of cpArray(hero.starting_skills)) dps += cpSkillDps(String(id),1,atk,crit,cpNumber(a.skill_cooldown_mul,1),skills,cfg);
    dps *= attackMultiplier;
    if (equipped.length) {
        const item = equipped[0];
        // Current runtime casts talisman damage using the hero combat element.
        dps += cpSkillDps(item.skill_id,cpNumber(item.level,1),atk,crit,cpNumber(a.skill_cooldown_mul,1),skills,cfg,item,a)*attackMultiplier;
    }
    let incoming = 0;
    const elements = cpArray(ec.supported_elements);
    for (const incomingElement of elements) {
        const resist = cpNumber(ec.affinity_resistance_ratio)*Math.max(0,cpNumber(affinities[incomingElement]))*(1+cpAmplification(cpNumber(roots[incomingElement]),progression,incomingElement)*0.01);
        const counter = cpNumber(cpObject(cpObject(ec.matchup_modifier_pct)[incomingElement])[element]);
        incoming += 1+Math.max(cpNumber(ec.modifier_floor_pct),counter-resist-cpNumber(a.element_resist_pct))*0.01;
    }
    incoming /= Math.max(1,elements.length);
    let defenseValue = Math.max(0,cpNumber(a.def)), healing = 0;
    if (equipped.length) {
        const item=equipped[0], stats=cpSkillData(item.skill_id,cpNumber(item.level,1),skills);
        const casts=cpSkillCasts(stats,cpNumber(a.skill_cooldown_mul,1),cfg,item);
        const uptime=Math.min(1,casts*cpNumber(stats.duration)/cpNumber(cfg.horizon_seconds));
        healing=casts*(atk*cpNumber(stats.heal_atk_pct)*0.01 + cpNumber(a.hp)*(cpNumber(stats.heal_max_hp_pct)*0.01 + cpNumber(stats.shield_max_hp_pct)*0.01 + cpNumber(stats.shield_max_hp_ratio)));
        for (const effect of cpArray(stats.effects)) {
            defenseValue+=(cpNumber(a.def)*cpNumber(effect.defense_percent)+cpNumber(effect.defense_flat))*uptime;
            healing+=cpNumber(a.hp)*cpNumber(effect.hp_percent_per_sec)*cpNumber(stats.duration)*casts;
        }
    }
    // Mirror the Godot CombatFormulaService. Permanent talisman DEF must rate
    // survival using the exact same diminishing-return curve as live combat.
    const defense = 500/(500+defenseValue);
    const regen = cpClamp(cpNumber(a.regen_percent_per_10s),0,cpNumber(cfg.regen_cap));
    const hp = Math.max(0,cpNumber(a.hp))*(1+regen*cpNumber(cfg.horizon_seconds)/10)+healing;
    const ehp = hp/(Math.max(cpNumber(cfg.min_defense_multiplier),incoming)*defense*(1-cpClamp(cpNumber(a.dodge_rate),0,cpNumber(cfg.dodge_cap))));
    const offense = dps*cpNumber(cfg.offense_weight), survival = ehp*cpNumber(cfg.survival_weight);
    const utility = Math.max(0,cpNumber(a.move_speed))*cpNumber(cfg.movement_weight)+Math.max(0,cpNumber(a.attack_range))*cpNumber(cfg.range_weight);
    return {score:cpRound(offense+survival+utility),offense,survival,utility};
}
function calculateCombatPower(profile: any, states: any[], inventory: any[], heroes: any[], skills: any[], progression: any, items: any[], scoreOnly=false): any {
    const cfg = cpObject(progression.combat_power);
    const result: any = {version:cpNumber(cfg.version),configured:false,score:0,hero_id:"",heroes:[]};
    if (!cpValidSpeedUnits(progression) || cfg.version!==2 || !(cfg.horizon_seconds>0) || !(cfg.offense_weight>0) || !(cfg.survival_weight>0)
        || !(cfg.min_defense_multiplier>0 && cfg.min_defense_multiplier<=1) || !(cfg.minimum_cooldown>0)
        || !(cfg.dodge_cap>=0 && cfg.dodge_cap<1) || !cpArray(cpObject(progression.element_combat).supported_elements).length) return result;
    result.configured = true;
    const equipped = cpEquipped(inventory,items), affinities = cpObject(profile.element_affinities), roots = cpObject(profile.elements);
    const meridianStats = cpMeridianStats(profile, progression);
    for (const hero of heroes) {
        const state = states.find(s => s && s.hero_id === hero.id);
        // Explicit false overrides free-hero fallback. Missing legacy states may use free starter heroes.
        const price = cpObject(hero.price), owned = state ? state.owned === true : cpNumber(price.gold) <= 0 && cpNumber(price.gems) <= 0;
        if (!owned) continue;
        const level = cpNumber(state && state.level,1);
        const domainStats = cpDomainStats(profile, progression, String(hero.id || ""), level);
        const hasDomain = Object.keys(domainStats).length > 0;
        const domainEval = cpEvaluate(hero,level,affinities,roots,equipped,skills,progression,meridianStats,hasDomain ? domainStats : null);
        const preLawScore = domainEval.score;
        const tlUnlock=cpNumber(cpObject(progression.than_luan).unlock_level,30);
        const auraLevel=Number(profile.level||1)>=tlUnlock?cpNumber(cpObject(profile.than_luan).level):0;
        const auraRow=cpArray(cpObject(progression.than_luan).levels).find(r=>r.level===auraLevel);
        const lawStats = cpObject(auraRow && auraRow.stats);
        const hasLaw = Object.keys(lawStats).length > 0;
        const finalEval = hasLaw ? cpEvaluate(hero,level,affinities,roots,equipped,skills,progression,meridianStats,hasDomain ? domainStats : null, lawStats) : domainEval;
        const reduction=cpClamp(cpNumber(lawStats.persistent_damage_reduction),0,.95);
        finalEval.survival/=1-reduction;
        finalEval.score=cpRound(finalEval.offense+finalEval.survival+finalEval.utility);
        finalEval.hero_id = hero.id;
        if (!scoreOnly) {
            const base = cpEvaluate(hero,level,{}, {},[],skills,progression);
            const innate = cpEvaluate(hero,level,affinities,{},[],skills,progression);
            const root = cpEvaluate(hero,level,affinities,roots,[],skills,progression);
            const equippedEval = cpEvaluate(hero,level,affinities,roots,equipped,skills,progression);
            const equippedScore=equippedEval.score;
            const fullScore = hasDomain ? cpEvaluate(hero,level,affinities,roots,equipped,skills,progression,meridianStats).score : preLawScore;
            const meridianDelta = fullScore - equippedScore;
            const domainDelta = preLawScore - fullScore;
            finalEval.breakdown = {hero:base.score,talent:innate.score-base.score,roots:root.score-innate.score,talisman:equippedScore-root.score,meridian:meridianDelta,domain:domainDelta,than_luan:finalEval.score-preLawScore};
            result.heroes.push(finalEval);
        }
        if (!result.hero_id || finalEval.score>result.score) {result.score=finalEval.score;result.hero_id=hero.id;}
    }
    return result;
}
function readCombatPowerCatalog(nk: nkruntime.Nakama): any {
    const cached = (nk as any).__c277Catalog?.combatPowerCatalog;
    if (cached) return cached;
    const config = nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'",[]);
    const prog = srOverlayProgression(nk,config.length?cpObject(config[0].value):{});
    const progWithMrd = typeof mrdOverlayProgression === "function" ? mrdOverlayProgression(nk, prog) : prog;
    return {progression:typeof hdOverlayProgression === "function" ? hdOverlayProgression(nk, progWithMrd) : progWithMrd,
        heroes:nk.sqlQuery("SELECT id, element, auto_basic_attack, price, attributes, level_up_stats, balance_x, formula_version, balance_stats, combat_rates, starting_skills FROM game_heroes ORDER BY id",[]),
        skills:nk.sqlQuery("SELECT id, levels, cast_config, skill_class FROM game_skills ORDER BY id",[]),
        items:nk.sqlQuery("SELECT id, category, attributes FROM game_items WHERE category='talisman' ORDER BY id",[])};
}
function readPlayerCombatPower(nk: nkruntime.Nakama, userId: string, profile: any, catalog: any, scoreOnly=false): any {
    const stored = nk.storageRead([{collection:"player_heroes",key:"states",userId},{collection:"player_inventory",key:"items",userId}]);
    const hero = stored.find(s=>s.collection==="player_heroes"), inventory=stored.find(s=>s.collection==="player_inventory");
    return calculatePreparedCombatPower(nk,userId,profile,catalog,hero&&hero.value,inventory&&inventory.value,scoreOnly);
}
function calculatePreparedCombatPower(nk: nkruntime.Nakama,userId:string,profile:any,catalog:any,
    heroValue:any,inventoryValue:any,scoreOnly=false):any {
    const resolvedProfile = profile.meridian_progress === undefined && typeof mrdReadPlayerRows === "function"
        ? {...profile, meridian_progress:mrdReadPlayerRows(nk,userId,profile)} : profile;
    const result = calculateCombatPower(resolvedProfile,cpArray(heroValue&&heroValue.heroes),cpArray(inventoryValue&&inventoryValue.items),catalog.heroes,catalog.skills,catalog.progression,catalog.items,scoreOnly);
    if (!result.configured) throw Error("C118 combat power config missing; deploy progression.combat_power before syncing");
    return result;
}
