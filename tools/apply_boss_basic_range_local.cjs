'use strict';

// Guarded, idempotent local DB operator script for C319:
// 1. Add 11 elemental boss basic skills (Arc 1-6) replacing shared_neutral_basic across Normal/Epic/Legend.
// 2. Clamp boss attack_range <= 220 (< 250px Domain Lv.1) and fix ma_quan/ma_vuong basic self-lock range bug.
// 3. Rebalance boss attack_speed (element_baselines & species) and basic cooldowns (>= 2.8s-3.6s; Vermilion 2.2s; Thien Ma 2.9s/3.2s).
// 4. Validate via ecProject() and atomically batch-save + publish to local loopback PostgreSQL.

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const MARKER_KEY = 'c319_boss_basic_range_cadence_v1';
const ACTOR = 'operator:c319-boss-basic-range';
const RELEASE_NOTE = 'C319 boss basic skills, range < 250px domain, and cadence rebalance';
const ELEMENTS = ['metal', 'water', 'wood', 'fire', 'earth'];
const DEFAULT_CONTAINER = 'ttl-data-dev-postgres-1';

function parseArgs(argv) {
  return Object.fromEntries(
    argv.slice(2).map((arg) => {
      const idx = arg.indexOf('=');
      return idx < 0 ? [arg.replace(/^--/, ''), true] : [arg.slice(2, idx), arg.slice(idx + 1)];
    }),
  );
}

function assertLoopbackContainer(container) {
  if (!/^[a-zA-Z0-9_-]+$/.test(container)) {
    throw new Error(`Invalid container name: ${container}`);
  }
  const inspectRaw = cp.execFileSync('docker', ['inspect', container], { encoding: 'utf8' });
  const inspected = JSON.parse(inspectRaw)[0];
  const ports = inspected?.NetworkSettings?.Ports?.['5432/tcp'] || [];
  const isLoopback = ports.some((p) => p.HostIp === '127.0.0.1' && p.HostPort === '15433');
  assert(inspected?.State?.Running && isLoopback, `Refusing non-loopback or stopped PostgreSQL container: ${container}`);
}

function openDockerDb(container, user, dbName) {
  assertLoopbackContainer(container);
  if (!/^[a-zA-Z0-9_-]+$/.test(user) || !/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error('Invalid PostgreSQL user/database');
  }
  const run = (sql) =>
    cp.execFileSync('docker', ['exec', '-i', container, 'psql', '-U', user, '-d', dbName, '-XAtq', '-v', 'ON_ERROR_STOP=1'], {
      input: sql,
      encoding: 'utf8',
      maxBuffer: 160 * 1024 * 1024,
    });
  const bind = (sql, args) => sql.replace(/\$(\d+)/g, (token, i) => (Number(i) <= args.length ? literal(args[Number(i) - 1]) : token));
  return {
    run,
    sqlQuery(sql, args = []) {
      const q = bind(sql, args);
      return JSON.parse(run(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::JSON) FROM (${q}) t;`).trim());
    },
  };
}

function replaceSharedBasicInLoadout(skills, newSkillId) {
  if (!Array.isArray(skills)) return 0;
  let replaced = 0;
  for (const item of skills) {
    if (item && item.slot === 'attack_skill' && item.skill_id === 'shared_neutral_basic') {
      item.skill_id = newSkillId;
      replaced++;
    }
  }
  return replaced;
}

function main() {
  const args = parseArgs(process.argv);
  const container = String(args.container || DEFAULT_CONTAINER);
  const user = String(args.user || 'nakama');
  const database = String(args.database || 'nakama');
  const apply = args.apply === true;
  const expectedRevision = args['expected-revision'] !== undefined ? String(args['expected-revision']) : undefined;

  const authoredPath = path.resolve(__dirname, '../data/c319_boss_basic_skills.json');
  const authored = JSON.parse(fs.readFileSync(authoredPath, 'utf8'));

  const nk = openDockerDb(container, user, database);
  const ctx = runtime();
  const draft = ctx.ecRead(nk);

  if (draft.metadata && draft.metadata[MARKER_KEY]) {
    console.log(JSON.stringify({
      already_applied: true,
      marker: MARKER_KEY,
      revision: draft.revision,
      active_release: draft.active_release,
    }, null, 2));
    return;
  }

  const previous = ctx.ecProject(draft);
  assert.equal(previous.errors.length, 0, `Current draft invalid:\n${previous.errors.join('\n')}`);

  const next = JSON.parse(JSON.stringify(draft));
  const changes = [];

  // 1. Add 11 new elemental boss basic skills into enemy_skill_catalog
  const existingSkillMap = new Map(next.skill.map((r) => [r.id, r]));
  let newSkillsCount = 0;
  for (const skillDef of authored.new_skills) {
    assert(!existingSkillMap.has(skillDef.id), `Skill ${skillDef.id} already exists in enemy_skill_catalog`);
    const cloned = structuredClone(skillDef);
    const row = { id: cloned.id, data: cloned, active: true, revision: '0' };
    next.skill.push(row);
    existingSkillMap.set(cloned.id, row);
    changes.push({
      table: 'enemy_skill_catalog',
      id: cloned.id,
      data: cloned,
      active: true,
      expected_revision: '0',
      operation: 'save',
    });
    newSkillsCount++;
  }

  // 2. Update 3 existing boss basic skills (Vermilion Z01, Thien Ma DR-B & EM-B)
  let updatedSkillsCount = 0;
  for (const [skillId, cfg] of Object.entries(authored.existing_skill_updates)) {
    const row = existingSkillMap.get(skillId);
    assert(row && row.data, `Missing existing skill ${skillId}`);
    for (const lv of row.data.levels || []) {
      const p = lv.payload;
      assert(p, `${skillId}@L${lv.level} missing payload`);
      if (p.params && p.params.schema_version === 9) {
        p.params.range = cfg.range;
        p.params.cooldown = cfg.cooldown;
        if (cfg.event_length !== undefined) {
          for (const ev of p.params.events || []) {
            if (ev.shape === 'lane') {
              ev.length = cfg.event_length;
            }
          }
        }
      } else {
        p.range = cfg.range;
        p.cooldown = cfg.cooldown;
      }
    }
    changes.push({
      table: 'enemy_skill_catalog',
      id: row.id,
      data: row.data,
      active: row.active,
      expected_revision: String(row.revision),
      operation: 'save',
    });
    updatedSkillsCount++;
  }

  // 3. Update boss species in enemy_catalog (attack_range, attack_speed, and element_baselines.attack_speed)
  const baselineSpd = authored.boss_element_baselines_attack_speed;
  const speciesUpdates = authored.boss_species_updates;
  let updatedSpeciesCount = 0;
  const seenSpecies = new Set();
  for (const row of next.catalog) {
    if (!Object.hasOwn(speciesUpdates, row.id)) continue;
    const upd = speciesUpdates[row.id];
    assert(row.data?.base_attributes, `Species ${row.id} missing base_attributes`);
    row.data.base_attributes.attack_range = upd.attack_range;
    row.data.base_attributes.attack_speed = upd.attack_speed;
    if (row.data.balance_profile === 'element_boss') {
      for (const el of ELEMENTS) {
        assert(row.data.element_baselines?.[el], `Species ${row.id} missing element_baselines.${el}`);
        row.data.element_baselines[el].attack_speed = baselineSpd[el];
      }
    }
    changes.push({
      table: 'enemy_catalog',
      id: row.id,
      data: row.data,
      active: row.active,
      expected_revision: String(row.revision),
      operation: 'save',
    });
    seenSpecies.add(row.id);
    updatedSpeciesCount++;
  }
  assert.equal(seenSpecies.size, Object.keys(speciesUpdates).length, 'Not all target boss species found in enemy_catalog');

  // 4. Update metadata.framework.boss_element_baselines and metadata.legacy_enemies
  const fwBaselines = next.metadata?.framework?.boss_element_baselines;
  assert(fwBaselines, 'Missing metadata.framework.boss_element_baselines');
  for (const el of ELEMENTS) {
    assert(fwBaselines[el], `Missing metadata.framework.boss_element_baselines.${el}`);
    fwBaselines[el].attack_speed = baselineSpd[el];
  }

  let updatedLegacyCount = 0;
  const legacyMap = next.metadata?.legacy_enemies || {};
  for (const [legId, rng] of Object.entries(authored.legacy_enemy_range_updates)) {
    assert(legacyMap[legId]?.attributes, `Missing legacy_enemies.${legId}.attributes`);
    legacyMap[legId].attributes.attack_range = rng;
    updatedLegacyCount++;
  }

  // 5. Update 12 Arc 1-6 boss rows in enemy_stage_entries across base, epic, legend
  const entryMap = authored.stage_entry_basic_map;
  let updatedEntriesCount = 0;
  const seenEntries = new Set();
  for (const row of next.stage_entry) {
    if (!Object.hasOwn(entryMap, row.id)) continue;
    const newSkillId = entryMap[row.id];
    let totalReplaced = 0;
    totalReplaced += replaceSharedBasicInLoadout(row.data.skills, newSkillId);
    for (const diff of ['normal', 'epic', 'legend']) {
      const ov = row.data.difficulty_overrides?.[diff];
      if (!ov) continue;
      if (Array.isArray(ov.skills)) {
        totalReplaced += replaceSharedBasicInLoadout(ov.skills, newSkillId);
      }
      if (ov.skills_by_element && typeof ov.skills_by_element === 'object') {
        for (const arr of Object.values(ov.skills_by_element)) {
          totalReplaced += replaceSharedBasicInLoadout(arr, newSkillId);
        }
      }
    }
    assert(totalReplaced >= 3, `Expected >= 3 shared_neutral_basic replacements for ${row.id}, got ${totalReplaced}`);
    changes.push({
      table: 'enemy_stage_entries',
      id: row.id,
      data: row.data,
      active: row.active,
      expected_revision: String(row.revision),
      operation: 'save',
    });
    seenEntries.add(row.id);
    updatedEntriesCount++;
  }
  assert.equal(seenEntries.size, Object.keys(entryMap).length, 'Not all target stage_entries found in enemy_stage_entries');

  next.metadata[MARKER_KEY] = {
    applied_from_revision: draft.revision,
    new_skills: newSkillsCount,
    updated_skills: updatedSkillsCount,
    updated_species: updatedSpeciesCount,
    updated_stage_entries: updatedEntriesCount,
    updated_legacy_enemies: updatedLegacyCount,
    applied_at: new Date().toISOString(),
  };

  const projection = ctx.ecProject(next);
  assert.equal(projection.errors.length, 0, `Projected catalog invalid:\n${projection.errors.join('\n')}`);

  const report = {
    revision_before: draft.revision,
    active_release_before: draft.active_release,
    new_skills: newSkillsCount,
    updated_skills: updatedSkillsCount,
    updated_species: updatedSpeciesCount,
    updated_stage_entries: updatedEntriesCount,
    updated_legacy_enemies: updatedLegacyCount,
    total_batch_changes: changes.length,
    validation_errors: projection.errors.length,
    dry_run: !apply,
  };

  if (!apply) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  assert.equal(expectedRevision, String(draft.revision), `Expected revision ${expectedRevision} != live revision ${draft.revision}`);

  const backupDir = path.resolve(__dirname, '../temp/enemy-catalog');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `before-c319-boss-basic-range-${Date.now()}.json`);
  fs.writeFileSync(backupPath, JSON.stringify({ draft, previous_snapshot: previous.snapshot }, null, 2));

  const sql = `
BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb, ${Number(expectedRevision)}::bigint, ${literal(ACTOR)}) AS batch_res;
UPDATE enemy_catalog_state SET metadata = ${literal(JSON.stringify(next.metadata))}::jsonb WHERE id = 1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projection.snapshot))}::jsonb, (SELECT revision FROM enemy_catalog_state WHERE id = 1), ${literal(ACTOR)}, ${literal(RELEASE_NOTE)}) AS pub_res;
COMMIT;
`;
  nk.run(sql);

  const after = ctx.ecRead(nk);
  const afterProj = ctx.ecProject(after);
  assert.equal(afterProj.errors.length, 0, `Readback projection errors:\n${afterProj.errors.join('\n')}`);
  assert(after.metadata && after.metadata[MARKER_KEY], 'Missing idempotency marker after apply');
  assert.equal(ctx.ecCanonical(afterProj.snapshot), ctx.ecCanonical(projection.snapshot), 'Published snapshot differs from validated projection');

  console.log(JSON.stringify({
    ...report,
    dry_run: false,
    revision_after: after.revision,
    active_release_after: after.active_release,
    backup: backupPath,
    readback: 'PASS',
  }, null, 2));
}

main();
