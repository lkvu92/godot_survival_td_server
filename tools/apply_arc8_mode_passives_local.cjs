'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {runtime, literal} = require('./enemy_catalog_db.cjs');
const {build} = require('./ma_uyen_catalog.cjs');
const apply = process.argv.includes('--apply');
const rehearse = process.argv.includes('--rehearse');
const expected = process.argv.find(x => x.startsWith('--expected-revision='))?.split('=')[1];
const run = sql => cp.execFileSync('docker', ['exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
  'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
  {input: sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024});
const nk = {sqlQuery(sql, params = []) {
  const bound = sql.replace(/\$(\d+)/g, (token, index) => Number(index) <= params.length ? literal(params[Number(index)-1]) : token);
  return JSON.parse(run(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${bound}) t;`).trim());
}};
const ctx = runtime();
const draft = ctx.ecRead(nk);
const baseline = ctx.ecProject(draft);
assert.equal(baseline.errors.length, 0, `Baseline: ${baseline.errors.join('; ')}`);
const bundle = build();
const next = structuredClone(draft);
const changes = [];
for (const [id, data] of Object.entries(bundle.draft.skill)) {
  if (!/_ep$|_lp$/.test(id)) continue;
  for (const level of data.levels) assert(ctx.validNativeSkillPayload(data, level.payload), `Invalid skill ${id}@${level.level}`);
  assert(!next.skill.some(row => row.id === id), `Already exists: ${id}`);
  next.skill.push({id, data, active: true, revision: 0});
  changes.push({table: 'enemy_skill_catalog', id, data, active: true, expected_revision: 0, operation: 'save'});
}
assert.equal(changes.length, 14);
let entries = 0;
for (const row of next.stage_entry) {
  if (!row.active || !/^stage_8_\d\d$/.test(row.data.stage_id)) continue;
  const authored = bundle.draft.stage_entry[row.id];
  assert(authored, `Missing authored entry ${row.id}`);
  assert.equal(row.data.enemy_id, authored.enemy_id);
  assert.equal(row.data.count, authored.count);
  assert.deepEqual(row.data.skills, authored.skills);
  for (const mode of ['epic', 'legend']) {
    const old = row.data.difficulty_overrides[mode];
    const now = authored.difficulty_overrides[mode];
    assert.deepEqual(old.skills, now.skills.filter(ref => !/_ep$|_lp$/.test(ref.skill_id)));
    old.skills = now.skills;
  }
  changes.push({table: 'enemy_stage_entries', id: row.id, data: row.data,
    active: row.active, expected_revision: row.revision, operation: 'save'});
  entries++;
}
assert.equal(entries, Object.keys(bundle.draft.stage_entry).length);
const projected = ctx.ecProject(next);
assert.equal(projected.errors.length, 0, projected.errors.join('\n'));
const report = {dry_run: !apply, revision: draft.revision, release: draft.active_release,
  new_skills: 14, changed_entries: entries};
if (!apply && !rehearse) { console.log(JSON.stringify(report)); process.exit(0); }
assert.equal(String(expected), String(draft.revision), 'Expected revision required');
const backupDir = path.join(__dirname, '../temp/enemy-catalog');
if (apply) fs.mkdirSync(backupDir, {recursive: true});
const backup = apply ? path.join(backupDir, `before-c287-mode-passives-${Date.now()}.json`) : '';
if (apply) fs.writeFileSync(backup, JSON.stringify(draft));
const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
CREATE TEMP TABLE before_other_waves ON COMMIT DROP AS
  SELECT stage_id,wave_index,entries,display_name FROM game_stage_waves WHERE stage_id NOT LIKE 'stage_8_%';
CREATE TEMP TABLE before_enemies ON COMMIT DROP AS SELECT id,catalog_projection FROM game_enemies;
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb, ${literal(draft.revision)}::bigint, 'operator:local-c287-mode-passives');
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,
  (SELECT revision FROM enemy_catalog_state WHERE id=1), 'operator:local-c287-mode-passives',
  'C287 Arc 8 Epic and Legend passive tiers');
DO $$ BEGIN
 IF EXISTS (SELECT * FROM before_other_waves EXCEPT SELECT stage_id,wave_index,entries,display_name FROM game_stage_waves WHERE stage_id NOT LIKE 'stage_8_%')
 OR EXISTS (SELECT * FROM before_enemies EXCEPT SELECT id,catalog_projection FROM game_enemies)
 THEN RAISE EXCEPTION 'Publication changed unrelated runtime data'; END IF;
END $$;
${apply ? 'COMMIT;' : 'ROLLBACK;'}`;
run(sql);
console.log(JSON.stringify({...report, rehearsal: 'PASS', backup}));
