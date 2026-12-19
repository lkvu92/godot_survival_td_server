'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('../tools/enemy_catalog_db.cjs');

const ROOT = path.resolve(__dirname, '../..');
const AUTHORED_PATH = path.join(ROOT, 'server/data/c319_boss_basic_skills.json');
const ENEMY_GD_PATH = path.join(ROOT, 'client/src/actors/Enemy.gd');
const THIEN_MA_GD_PATH = path.join(ROOT, 'client/src/combat/ThienMaCombat.gd');

function validateStaticContract() {
  const authored = JSON.parse(fs.readFileSync(AUTHORED_PATH, 'utf8'));
  assert.equal(authored.new_skills.length, 11, 'Expected 11 new Arc 1-6 boss basic skills');
  const maxStop = authored.max_boss_stop_range_px;
  const maxSkillRange = authored.max_boss_basic_skill_range_px;
  assert.equal(maxStop, 220);
  assert.equal(maxSkillRange, 225);

  for (const sk of authored.new_skills) {
    assert.equal(sk.kind, 'native', `${sk.id} must be native`);
    assert.equal(sk.executor, 'enemy_cast', `${sk.id} must use enemy_cast`);
    assert.equal(sk.levels.length, 5, `${sk.id} must have 5 levels`);
    for (let i = 0; i < 5; i++) {
      const lv = sk.levels[i];
      assert.equal(lv.level, i + 1);
      const p = lv.payload;
      assert.equal(p.id, sk.id);
      assert.equal(p.element, sk.element);
      assert.equal(p.basic, true);
      assert(p.range > 0 && p.range <= maxStop, `${sk.id}@L${lv.level} range ${p.range} out of bounds`);
      assert(p.cooldown >= 2.8, `${sk.id}@L${lv.level} cooldown ${p.cooldown} too fast`);
      if (p.type === 'fire_stomp') {
        const stopRange = authored.boss_species_updates.a1_magma_golem.attack_range;
        assert(p.radius >= stopRange, `fire_stomp radius ${p.radius} must cover stop_range ${stopRange}`);
      }
    }
  }

  for (const [sid, upd] of Object.entries(authored.boss_species_updates)) {
    assert(upd.attack_range > 0 && upd.attack_range <= maxStop, `${sid} attack_range ${upd.attack_range} > ${maxStop}`);
    assert(upd.attack_speed > 0 && upd.attack_speed <= 45, `${sid} attack_speed ${upd.attack_speed} too fast`);
  }

  const enemyGd = fs.readFileSync(ENEMY_GD_PATH, 'utf8');
  assert(enemyGd.includes('const CREEP_FIRE_BASIC_TYPES'), 'Enemy.gd missing CREEP_FIRE_BASIC_TYPES');
  assert(enemyGd.includes('const RANGED_BOLT_BASIC_TYPES'), 'Enemy.gd missing RANGED_BOLT_BASIC_TYPES');
  const fireIdx = enemyGd.indexOf('elif attack_skill_type in CREEP_FIRE_BASIC_TYPES:');
  const boltIdx = enemyGd.indexOf('elif attack_skill_type in RANGED_BOLT_BASIC_TYPES:');
  const legacyIdx = enemyGd.indexOf('elif uses_elemental_boss_basic():');
  assert(fireIdx > 0 && boltIdx > fireIdx && legacyIdx > boltIdx, 'Enemy.gd basic branch ordering invalid');
  assert(enemyGd.includes('if is_boss and skill_cd > 0.0:'), 'Enemy.gd missing boss basic cooldown floor');
  assert(enemyGd.includes('status_effects.has("attack_slow")'), 'Enemy.gd missing attack_slow support');

  const tmGd = fs.readFileSync(THIEN_MA_GD_PATH, 'utf8');
  assert(tmGd.includes("actor.basic_attack_rate()"), 'ThienMaCombat.gd missing attack_slow support');

  return authored;
}

function openReadOnlyLiveDb(container = 'ttl-data-dev-postgres-1') {
  const run = (sql) =>
    cp.execFileSync('docker', ['exec', '-i', container, 'psql', '-U', 'nakama', '-d', 'nakama', '-XAtq', '-v', 'ON_ERROR_STOP=1'], {
      input: sql,
      encoding: 'utf8',
      maxBuffer: 160 * 1024 * 1024,
    });
  const bind = (sql, args) => sql.replace(/\$(\d+)/g, (token, i) => (Number(i) <= args.length ? literal(args[Number(i) - 1]) : token));
  return {
    sqlQuery(sql, args = []) {
      const q = bind(sql, args);
      return JSON.parse(run(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::JSON) FROM (${q}) t;`).trim());
    },
  };
}

function resolveSkill(atlas, id, level) {
  const def = atlas[id];
  if (!def) return null;
  const row = (def.levels || []).find((r) => Number(r.level) === Number(level));
  if (!row) return null;
  const out = { ...def, ...row };
  delete out.levels;
  return out;
}

function getEffectiveSkills(entry, ovr, ef) {
  const merged = { ...entry, ...(ovr || {}) };
  let skills = merged.skills;
  if ((!Array.isArray(skills) || !skills.length) && merged.skills_by_element) {
    const firstEl = (merged.elements || [])[0] || Object.keys(merged.skills_by_element)[0];
    skills = merged.skills_by_element[firstEl];
  }
  if ((!Array.isArray(skills) || !skills.length) && merged.loadout_template_id) {
    const tpl = ef.loadout_templates?.[merged.loadout_template_id];
    if (tpl) {
      const firstEl = (merged.elements || [])[0] || Object.keys(tpl)[0];
      skills = tpl[firstEl];
    }
  }
  return Array.isArray(skills) ? skills : [];
}

function validateLiveDb(authored) {
  const nk = openReadOnlyLiveDb();
  const ctx = runtime();
  const draft = ctx.ecRead(nk);
  const proj = ctx.ecProject(draft);
  assert.equal(proj.errors.length, 0, `Live catalog projection errors:\n${proj.errors.join('\n')}`);
  assert(draft.metadata?.c319_boss_basic_range_cadence_v1, 'Missing C319 metadata marker in enemy_catalog_state');

  const snap = structuredClone(proj.snapshot);
  const fixture = process.argv.find(arg => arg.startsWith('--fixture='));
  const ef = snap.framework;
  const speciesMap = ef.species || {};
  const atlas = ef.skill_atlas || {};

  // Check all boss species in catalog
  const bossSpecies = draft.catalog.filter((r) => r.data && r.data.kind === 'boss');
  assert(bossSpecies.length >= 19, `Expected >= 19 boss species, found ${bossSpecies.length}`);
  for (const row of bossSpecies) {
    assert.equal(row.data.formula_version, 2, `${row.id} must remain formula_version 2`);
    assert(row.data.balance_stats, `${row.id} missing balance_stats`);
    const rng = Number(row.data.base_attributes?.attack_range);
    assert(rng > 0 && rng <= authored.max_boss_stop_range_px, `${row.id} attack_range ${rng} > ${authored.max_boss_stop_range_px}`);
  }

  // Check dummy_boss
  const dummyRng = Number(draft.metadata?.legacy_enemies?.dummy_boss?.attributes?.attack_range);
  assert(dummyRng > 0 && dummyRng <= authored.max_boss_stop_range_px, `dummy_boss range ${dummyRng} > ${authored.max_boss_stop_range_px}`);

  // Check all 20 boss stage entries across normal, epic, legend
  const bossEntries = draft.stage_entry.filter((r) => r.active && r.data?.boss);
  assert.equal(bossEntries.length, 20, `Expected 20 active campaign boss entries, got ${bossEntries.length}`);

  const summary = [];
  for (const row of bossEntries) {
    const entry = row.data;
    const spId = entry.enemy_id;
    const sp = speciesMap[spId];
    assert(sp, `Missing species ${spId} in projected framework`);
    const baseRange = Number(sp.base_attributes.attack_range);

    let effSpd = Number(sp.base_attributes.attack_speed);
    if (sp.balance_profile === 'element_boss') {
      const baselines = sp.element_baselines || ef.boss_element_baselines || {};
      effSpd = Math.max(...(entry.elements || []).map((el) => Number(baselines[el]?.attack_speed || 0)));
    }
    const baseInterval = 100.0 / effSpd;

    for (const diff of ['normal', 'epic', 'legend']) {
      const ovr = entry.difficulty_overrides?.[diff];
      const skills = getEffectiveSkills(entry, ovr, ef);
      assert(skills.length > 0, `${row.id}/${diff} has empty skills`);
      assert(!skills.some((s) => s.skill_id === 'shared_neutral_basic'), `${row.id}/${diff} still uses shared_neutral_basic`);

      // Find basic skill (either attack_skill slot, _a0 shared, or basic: true)
      const atkSpec = skills.find((s) => s.slot === 'attack_skill') || skills.find((s) => s.skill_id.endsWith('_a0'));
      assert(atkSpec, `${row.id}/${diff} missing basic skill`);
      const resolved = resolveSkill(atlas, atkSpec.skill_id, atkSpec.level);
      assert(resolved, `${row.id}/${diff} unresolved basic skill ${atkSpec.skill_id}@L${atkSpec.level}`);

      const payload = resolved.payload || {};
      const params = payload.params || {};
      const basicType = payload.type || params.recipe || resolved.kind;
      const skillRange = Number(payload.range ?? params.range ?? resolved.range ?? baseRange);
      const skillCd = Number(payload.cooldown ?? params.cooldown ?? resolved.cooldown ?? 0);

      let effectiveStopRange = baseRange;
      if (['wood_bolt', 'wood_vine', 'earth_orb'].includes(basicType)) {
        effectiveStopRange = Math.max(baseRange, skillRange);
      }

      assert(
        effectiveStopRange <= authored.max_boss_stop_range_px,
        `${row.id}/${diff} (${spId}): effectiveStopRange ${effectiveStopRange} > ${authored.max_boss_stop_range_px}`,
      );
      assert(
        skillRange <= authored.max_boss_basic_skill_range_px,
        `${row.id}/${diff} (${spId}): skillRange ${skillRange} > ${authored.max_boss_basic_skill_range_px}`,
      );
      assert(
        effectiveStopRange <= skillRange,
        `${row.id}/${diff} (${spId}): stopRange ${effectiveStopRange} > basic skill range ${skillRange}`,
      );

      // Compute effective interval
      let effectiveInterval = atkSpec.skill_id.endsWith("_a0") ? skillCd : Math.max(baseInterval, skillCd);
      if (params.schema_version === 9) {
        // Thien Ma: check phase 2 cooldown reduction if DR-4 exists
        const dr4Spec = skills.find((s) => s.skill_id === 'thien_ma_dr_4');
        const dr4Mul = dr4Spec ? Number(resolveSkill(atlas, 'thien_ma_dr_4', dr4Spec.level)?.payload?.params?.phase_cooldown_multiplier || 1.0) : 1.0;
        effectiveInterval = skillCd * dr4Mul;
        for (const ev of params.events || []) {
          if (ev.shape === 'lane') {
            assert(ev.length <= authored.max_boss_basic_skill_range_px, `${row.id}/${diff} lane length ${ev.length} > ${authored.max_boss_basic_skill_range_px}`);
          }
        }
      }
      assert(
        effectiveInterval >= authored.min_boss_basic_interval_sec,
        `${row.id}/${diff} (${spId}): interval ${effectiveInterval.toFixed(3)}s < ${authored.min_boss_basic_interval_sec}s`,
      );

      if (diff === 'normal') {
        summary.push({
          entry: row.id,
          species: spId,
          basic_skill: `${atkSpec.skill_id}@L${atkSpec.level}`,
          stop_range: effectiveStopRange,
          skill_range: skillRange,
          interval_sec: Number(effectiveInterval.toFixed(2)),
        });
      }
    }
  }

  // Verify game_config progression.enemy_framework synced to published release
  const cfgRow = nk.sqlQuery("SELECT value->'combat_speed' AS speed, value->'enemy_framework'->>'catalog_version' AS ver FROM game_config WHERE key='progression'")[0];
  assert.equal(String(cfgRow.ver), String(draft.active_release), 'game_config progression enemy_framework catalog_version mismatch');

  const published = nk.sqlQuery("SELECT value->'enemy_framework' AS framework FROM game_config WHERE key='progression'")[0].framework;
  for (const id of Object.keys(authored.boss_species_updates)) {
    assert.deepEqual(published.species[id], ef.species[id], 'Unpublished species ' + id);
  }
  for (const skill of authored.new_skills) {
    assert.deepEqual(published.skill_atlas[skill.id], atlas[skill.id], 'Unpublished skill ' + skill.id);
    assert.deepEqual(atlas[skill.id].levels, skill.levels, 'Unexpected skill levels ' + skill.id);
  }
  assert.equal(cfgRow.speed.version, 2);
  assert.equal(cfgRow.speed.enemy_source_unit, 'spd_points');
  if (fixture) fs.writeFileSync(fixture.slice(10), JSON.stringify({...snap, framework: published, combat_speed: cfgRow.speed}));
  return { release: draft.active_release, revision: draft.revision, boss_count: summary.length, summary };
}

function main() {
  const authored = validateStaticContract();
  if (process.argv.includes('--live')) {
    const liveResult = validateLiveDb(authored);
    console.log(JSON.stringify({ status: 'PASS', mode: 'static+live', ...liveResult }, null, 2));
  } else {
    console.log(JSON.stringify({ status: 'PASS', mode: 'static', new_skills: authored.new_skills.length }, null, 2));
  }
}

main();
