'use strict';
// C315: Guarded local loopback CAS update for Thiên Ma PK Boss skills,
// "Ma Thể Kháng Pháp" UTF-8 repair, Arc7 Bạch Hổ bloodline fix, and boss_interactive_passives.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { context } = require('./plan_thien_ma_local.cjs');
const { literal } = require('./enemy_catalog_db.cjs');

const authored = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/c301_thien_ma_authoring.json'), 'utf8'));
const resistance = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/c306_boss_resistance.json'), 'utf8'));
const interactive = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../data/c315_boss_interactive_passives.json'), 'utf8'));

const container = 'ttl-data-dev-postgres-1';
const out = path.resolve(__dirname, '../../tmp/c315-local-sync');
fs.mkdirSync(out, { recursive: true });

const target = JSON.parse(cp.execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0];
assert(target.State.Running && target.NetworkSettings.Ports['5432/tcp'].some(p => p.HostIp === '127.0.0.1' && p.HostPort === '15433'), 'Only loopback develop DB is permitted');

const run = sql => cp.execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], { input: sql, encoding: 'utf8', maxBuffer: 180 * 1024 * 1024 });
const nk = {
  sqlQuery(sql, args = []) {
    return JSON.parse(run("SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (" + sql.replace(/\$(\d+)/g, (_, i) => literal(args[Number(i) - 1])) + ") t;").trim());
  }
};

const ctx = context();
const before = ctx.ecRead(nk);
const next = JSON.parse(JSON.stringify(before));
const changes = [];

// 1. Update boss_elemental_resistance ("Ma Thể Kháng Pháp") + DR-B/1..4 + EM-B/1..4
const targetSkills = {
  boss_elemental_resistance: resistance.skill,
  ...Object.fromEntries(Object.entries(authored.skills).filter(([id]) => id.startsWith('thien_ma_dr_') || id.startsWith('thien_ma_em_')))
};

for (const [id, data] of Object.entries(targetSkills)) {
  const row = next.skill.find(r => r.id === id);
  assert(row, 'Missing live skill row: ' + id);
  if (ctx.ecCanonical(row.data) !== ctx.ecCanonical(data)) {
    row.data = structuredClone(data);
    changes.push({ table: 'enemy_skill_catalog', id, data: row.data, active: true, expected_revision: String(row.revision), operation: 'save' });
  }
}

// 2. Update Ma Long & Ma Hoàng species attack_range if changed (340 -> 360 / 380)
for (const id of ['arc9_thien_khong_ma_long', 'arc10_thien_khong_ma_long', 'arc9_phe_gioi_ma_hoang', 'arc10_phe_gioi_ma_hoang']) {
  const row = next.catalog.find(r => r.id === id);
  assert(row, 'Missing live species row: ' + id);
  const src = structuredClone(authored.species[id]);
  delete src.role;
  const candidate = { ...src, visual_set_id: id, kind: 'boss' };
  if (ctx.ecCanonical(row.data) !== ctx.ecCanonical(candidate)) {
    row.data = candidate;
    changes.push({ table: 'enemy_catalog', id, data: row.data, active: true, expected_revision: String(row.revision), operation: 'save' });
  }
}

// 3. Ensure Arc7 Bạch Hổ beast_bloodline has manual_activation: false in shared skill atlas
for (const row of next.skill) {
  if (!row.active || !String(row.id).startsWith('native_beast_bloodline_')) continue;
  let touched = false;
  for (const lv of (row.data.levels || [])) {
    if (lv.payload && lv.payload.params && lv.payload.params.manual_activation === true) {
      lv.payload.params.manual_activation = false;
      touched = true;
    }
  }
  if (touched) {
    changes.push({ table: 'enemy_skill_catalog', id: row.id, data: row.data, active: true, expected_revision: String(row.revision), operation: 'save' });
  }
}

// 4. Add boss_interactive_passives into metadata.framework so every ecProject/publish preserves it
next.metadata.framework = next.metadata.framework || {};
next.metadata.framework.boss_interactive_passives = structuredClone(interactive);
next.metadata.c315_thien_ma_pk = { from_revision: before.revision, applied_at: new Date().toISOString() };

const projected = ctx.ecProject(next);
assert.equal(projected.errors.length, 0, Array.from(projected.errors).slice(0, 15).join('\n'));

const progression = nk.sqlQuery("SELECT value FROM game_config WHERE key='progression'")[0].value;
const stages = nk.sqlQuery("SELECT * FROM game_stages WHERE arc_id IN (SELECT id FROM game_arcs WHERE sort_order IN (8,9,10)) ORDER BY arc_id,sort_order");
const fixture = {
  progression: { ...progression, enemy_framework: projected.snapshot.framework },
  enemies: projected.snapshot.enemies,
  stages: stages.map(s => ({ ...s, order: s.sort_order, waves: projected.snapshot.waves.filter(w => w.stage_id === s.id).sort((a, b) => a.wave_index - b.wave_index) }))
};
fs.writeFileSync(path.join(out, 'fixture.json'), JSON.stringify(fixture));
fs.writeFileSync(path.join(out, 'fixture-thien-ma.json'), JSON.stringify({ ...fixture, stages: fixture.stages.filter(s => /^stage_(9|10)_/.test(s.id)) }));

const report = { revision: before.revision, release: before.active_release, changes: changes.length, changed_ids: changes.map(c => c.id) };
if (!process.argv.includes('--apply')) {
  console.log(JSON.stringify({ dry_run: true, ...report }, null, 2));
  process.exit(0);
}

const backup = path.join(out, 'before-' + Date.now() + '.json');
fs.writeFileSync(backup, JSON.stringify({ draft: before }));

const batchSql = changes.length
  ? `SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb,${Number(before.revision)},'operator:c315-pk-boss');`
  : '';
run(`BEGIN; SET LOCAL lock_timeout='10s'; SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $$ BEGIN IF (SELECT revision FROM enemy_catalog_state WHERE id=1)<>${Number(before.revision)} OR (SELECT active_release FROM enemy_catalog_state WHERE id=1)<>${Number(before.active_release)} THEN RAISE EXCEPTION 'C315 stale catalog target'; END IF; END $$;
${batchSql}
UPDATE enemy_catalog_state SET metadata=${literal(JSON.stringify(next.metadata))}::jsonb WHERE id=1;
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,(SELECT revision FROM enemy_catalog_state WHERE id=1),'operator:c315-pk-boss','C315 Boss passives + Thien Ma PK redesign');
UPDATE static_catalog_version SET config_version = config_version + 1, updated_at = NOW() WHERE id = 1;
COMMIT;`);

const after = ctx.ecRead(nk);
const readback = ctx.ecProject(after);
assert.equal(readback.errors.length, 0);
assert.equal(ctx.ecCanonical(readback.snapshot), ctx.ecCanonical(projected.snapshot), 'Readback mismatch');
console.log(JSON.stringify({ applied: true, ...report, revision_after: after.revision, release_after: after.active_release, readback: 'PASS' }));
