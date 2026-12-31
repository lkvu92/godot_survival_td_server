// Authoring and migration 388. Only the species from the pre-388 catalog are scaled.
'use strict';
const assert = require('node:assert/strict');
const stats = ['hp','atk','def','attack_speed','move_speed','attack_range','crit_rate',
    'crit_damage','regen_percent_per_10s','element_resist_pct'];
const curve = [null,[1,1,1,1,1],[1.08,1.035,1,1,1],[1.15,1.08,1,1,1.03],
    [1.14,1.08,1,1,1.05],[1.01,1.01,1,1,1.05]];
const pools = ['fire earth','water metal','wood water','metal fire','earth wood',
    'fire wood earth','water metal fire','earth fire water metal',
    'metal water wood fire earth','metal water wood fire earth'];
const awakened = id => id.replace(/^a[1-6]_/, 'a6_awakened_');
const round = n => Math.round(n*10000)/10000;

function scale(source, arc, id) {
    const row = structuredClone(source);
    assert.equal(row.formula_version,2);
    let factors = curve[arc];
    if (arc === 6) {
        factors = row.role === 'tank' ? [1.16,1.128,1.08,1.08,1.10] : [1.8,1.128,1.28,1.08,1.15];
        if (['a2_snow_skeleton','a4_steam_automaton'].includes(id)) {
            row.role = 'medium';
            row.profession_id = 'balanced';
        }
    }
    for (const block of [row.base_attributes,row.growth_per_level]) {
        stats.forEach((k,i) => block[k] = round((block[k] ?? 0)*(factors[i] ?? 1)));
    }
    assert(row.base_attributes.attack_speed >= 10);
    return row;
}

function profile(engine,id,row,source) {
    const ch = structuredClone(engine.characters[source]);
    ch.id = id;
    ch.profession_id = row.profession_id;
    const profession = engine.professions[ch.profession_id];
    assert.equal(profession.dao,'creep');
    const sp = engine.stat_profiles[profession.stat_profile_id];
    for (const k of stats) {
        if (!(k in engine.global_base_stats)) continue;
        const mul = engine.combat_roles.creep.multipliers[k] ?? 1;
        ch.flat_bonus[k] = round(row.base_attributes[k]/mul -
            engine.global_base_stats[k]*(1+(sp.base_bonus[k] ?? 0)) - (sp.flat_bonus[k] ?? 0));
        ch.role_growth_overrides.creep[k] = round(row.growth_per_level[k]/mul);
    }
    return ch;
}

function level(arc,order) {
    if (arc === 1) return order;
    return (arc-1)*10 + order-1 + Number(order === 10 && arc <= 5);
}

function setLevel(entry,lv) {
    entry.level = lv;
    entry.difficulty_overrides.epic.level = lv+3;
    entry.difficulty_overrides.legend.level = lv+5;
}

// Cumulative rounding keeps the same role mix in short stages 5 and 10.
// Move whole loadouts together with their presentation. Preserve slot EXP and timing.
function compose(stages,species) {
    const targets = {damage:814,ranger:712,tank:382,medium:636};
    let seen = 0;
    for (const stage of stages.slice().sort((a,b)=>a.order-b.order)) {
        const entries = stage.waves.flatMap(w=>w.entries.filter(e=>!e.boss));
        const next = seen + entries.length;
        const groups = {};
        const slots = [];
        let left = entries.length;
        for (const [role,total] of Object.entries(targets)) {
            const goal = role === 'medium' ? left :
                Math.round(total*next/2544) - Math.round(total*seen/2544);
            left -= goal;
            const rows = entries.filter(e=>species[e.species_id].role === role);
            const donors = [...new Map(rows.map(e=>[e.species_id,structuredClone(e)])).values()];
            assert(donors.length);
            groups[role] = {donors,missing:goal-rows.length};
            const surplus = rows.length-goal;
            for(let j=0;j<surplus;j++) slots.push(rows[Math.floor((j+0.5)*rows.length/surplus)]);
        }
        for (const {donors,missing} of Object.values(groups)) {
            for(let j=0;j<missing;j++) {
                const slot = slots.shift(), donor = donors[j%donors.length];
                for(const key of ['species_id','presentation_id','spawn_role','formation_lead_seconds','skills','loadout_template_id','difficulty_overrides']) {
                    if (key in donor) slot[key] = structuredClone(donor[key]);
                    else delete slot[key];
                }
            }
        }
        assert.equal(slots.length,0);
        for(const e of entries) {
            assert.equal(e.count,1);
            e.random_elements.pool = pools[stage.order-1].split(' ');
        }
        seen = next;
    }
    assert.equal(seen,2544);
}
module.exports = {stats,awakened,scale,profile,level,setLevel,compose,pools};
