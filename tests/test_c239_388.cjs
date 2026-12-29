// Run from server with node tests/test_c239_388.cjs.
'use strict';
const assert = require('node:assert/strict');
const {stats,pools} = require('../tools/c239_awakened.cjs');
const {enemy_framework:f,combat_speed:speed} = require('../data/progression.json');
const engine = require('../data/c310_stat_engine_v2_profiles.json');
const stages = require('../data/stages.json');
assert.equal(speed.version,2);
assert.equal(speed.enemy_source_unit,'spd_points');
const totals = [0,3825,4374,3188,3220,3399,2544,2544];
const roles = {}, checked = new Set();
function stat(row,k,lv) {
    const bands=row.balance_stats[k]??row.balance_x;
    let sum=0;
    for(const b of bands) sum+=Math.max(0,Math.min(lv,b.to_level)-Math.max(2,b.from_level)+1)*b.factor;
    return row.base_attributes[k]+row.growth_per_level[k]*sum;
}
function measure(entries,lv) {
    let count=0,hp=0,dps=0;
    for(const e of entries) {
        const row=f.species[e.species_id];
        const value=k=>stat(row,k,lv??e.level);
        count+=e.count;
        hp+=e.count*value('hp')*(1+value('def')/100);
        dps+=e.count*value('atk')*value('attack_speed')/100;
    }
    return [hp/count,dps/count];
}
const arcs=[];
for(let arc=1;arc<=7;arc++) {
    const m=require('../data/c239_arc'+arc+'_migration.json');
    const rows=stages.filter(s=>s.arc_id===m.arc_id).sort((a,b)=>a.order-b.order);
    assert.equal(rows.length,10);
    const groups=rows.map(t=>t.waves.flatMap(w=>w.entries.filter(e=>!e.boss)));
    const all=groups.flat();
    arcs[arc]=all;
    assert.equal(all.reduce((n,e)=>n+e.count,0),totals[arc]);
    if(arc===7) continue;
    for(const t of rows) {
        const authored=m.stages.find(s=>s.id===t.id);
        const expected=t.level; // Migration 390 follows stage level.
        assert.equal(authored.level,expected);
        const ids=new Set();
        for(const [wi,w] of t.waves.entries()) for(const [ei,e] of w.entries.entries()) {
            if(e.boss) continue;
            const other=authored.waves[wi].entries[ei];
            const id=e.species_id,row=f.species[id];
            ids.add(id);
            assert.equal(other.species_id,id);
            assert.equal(other.count,e.count);
            assert.equal(other.exp,e.exp);
            assert.equal(other.interval,e.interval);
            assert.equal(other.start_delay,e.start_delay);
            if(arc===6) {
                assert(id.startsWith('a6_awakened_'));
                assert.deepEqual(e.random_elements.pool,pools[t.order-1].split(' '));
                assert.deepEqual(other,e);
                roles[row.role]=(roles[row.role]??0)+e.count;
            } else assert(!id.startsWith('a6_awakened_'));
            for(const [mode,delta] of [['normal',0],['epic',3],['legend',5]]) {
                for(const entry of [e,other]) {
                    const branch=mode==='normal'?entry:entry.difficulty_overrides[mode];
                    assert.equal(branch.level,expected+delta);
                    const map=f.loadout_templates[branch.loadout_template_id]??branch.skills_by_element;
                    for(const element of entry.random_elements.pool) {
                        const refs=map?map[element]:branch.skills;
                        assert(refs.length);
                        for(const ref of refs) {
                            const skill=f.skill_atlas[ref.skill_id];
                            assert(skill?.levels.some(l=>l.level===ref.level),ref.skill_id);
                            assert(['neutral',element].includes(skill.element),ref.skill_id);
                        }
                    }
                }
            }
            if(checked.has(id)) continue;
            checked.add(id);
            assert.deepEqual(row,m.species[id]);
            assert.equal(engine.characters[id].profession_id,row.profession_id);
            assert.equal(engine.professions[row.profession_id].dao,'creep');
            assert.equal(row.formula_version,2);
            assert(row.base_attributes.attack_speed>=10);
            for(const k of stats) for(const v of [row.base_attributes[k],row.growth_per_level[k]])
                assert(Number.isFinite(v)&&v===Number(v.toFixed(4)),id+' '+k);
            for(const bands of [row.balance_x,...stats.slice(0,5).map(k=>row.balance_stats[k])]) {
                let end=0;
                for(const b of bands) {
                    assert.equal(b.from_level,end+1);
                    assert(b.to_level>=b.from_level && b.factor>=0);
                    end=b.to_level;
                }
                assert.equal(end,f.max_level);
            }
        }
        if(arc===6) assert.equal(ids.size,15);
    }
    if(arc===5) arcs.last5=groups.at(-1);
    if(arc===6) arcs.first6=groups[0];
}
assert.equal(checked.size,35);
assert.deepEqual(roles,{damage:814,ranger:712,tank:382,medium:636});
const stronger=(a,b,lv)=>assert(measure(a,lv).every((x,j)=>x>measure(b,lv)[j]),'Power regression '+lv);
stronger(arcs.first6,arcs.last5);
for(let l=45;l<=50;l++) stronger(arcs[6],arcs[5],l);
for(let l=55;l<=60;l++) stronger(arcs[7],arcs[6],l);
for(let i=2;i<=7;i++) stronger(arcs[i],arcs[i-1],60);
console.log('PASS 388: 35 species, 60 stages, three modes, role counts, V2 curves, common levels and 5-10 to 6-1');
