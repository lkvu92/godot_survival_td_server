'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {runtime, literal} = require('./enemy_catalog_db.cjs');
const {rebalance} = require('./arc8_spawn_counts.cjs');

const CONTAINER = 'ttl-data-dev-postgres-1';
const ACTOR = 'operator:local-c287-spawn-counts';
const NOTE = 'C287 Arc 8 241 enemies per stage, preserve wave EXP';
const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const i = arg.indexOf('=');
  return i < 0 ? [arg.replace(/^--/, ''), true] : [arg.slice(2, i), arg.slice(i + 1)];
}));
const apply = args.apply === true;
const run = sql => cp.execFileSync('docker', ['exec', '-i', CONTAINER, 'sh', '-c',
  'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
{input: sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024});
const nk = {
  sqlQuery(sql, params = []) {
    const bound = sql.replace(/\$(\d+)/g, (token, index) =>
      Number(index) <= params.length ? literal(params[Number(index) - 1]) : token);
    return JSON.parse(run(`SELECT COALESCE(json_agg(row_to_json(t)),'[]'::json) FROM (${bound}) t;`).trim());
  },
};

const authored = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/c287_ma_uyen_authoring.json'), 'utf8'));
assert.equal(authored.stages.length, 10);
for (const stage of authored.stages) {
  assert.equal(stage.waves.length, 20);
  assert.equal(stage.waves.flatMap(w => w.entries).reduce((n, e) => n + e.count, 0), 241);
}
const ctx = runtime();
const draft = ctx.ecRead(nk);
const previous = ctx.ecProject(draft);
assert.equal(previous.errors.length, 0, previous.errors.join('\n'));
const active = nk.sqlQuery('SELECT snapshot FROM enemy_catalog_releases WHERE version=$1', [draft.active_release]);
assert.equal(active.length, 1);

const next = JSON.parse(JSON.stringify(draft));
const groups = new Map();
for (const row of next.stage_entry) {
  if (!row.active || !/^stage_8_\d\d$/.test(String(row.data.stage_id))) continue;
  const key = `${row.data.stage_id}:${row.data.wave_index}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(row);
}
assert.equal(groups.size, 200);
let oldCount = 0, newCount = 0, oldExp = 0, newExp = 0;
const changes = [];
for (const stage of authored.stages) {
  for (let wi = 0; wi < 20; wi++) {
    const rows = groups.get(`${stage.id}:${wi}`);
    assert(rows && rows.length === stage.waves[wi].entries.length);
    rows.sort((a, b) => a.data.entry_index - b.data.entry_index);
    const result = rebalance(rows.map(row => row.data), wi, stage.is_boss);
    oldCount += result.beforeCount;
    newCount += result.afterCount;
    oldExp += result.beforeExp;
    newExp += result.afterExp;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], data = result.rows[i];
      if (row.data.count === data.count && row.data.exp === data.exp) continue;
      row.data = data;
      changes.push({table: 'enemy_stage_entries', id: row.id, data,
        active: row.active, expected_revision: row.revision, operation: 'save'});
    }
  }
}
assert.equal(newCount, 2410);
assert(Math.abs(newExp - oldExp) <= 20);
const projected = ctx.ecProject(next);
assert.equal(projected.errors.length, 0, projected.errors.join('\n'));
const report = {dry_run: !apply, revision: draft.revision, active_release: draft.active_release,
  changed_entries: changes.length, enemies_before: oldCount, enemies_after: newCount,
  exp_before: oldExp, exp_after: newExp};
if (!apply && !args.rehearse) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}
if (apply || args.rehearse) assert.equal(String(args['expected-revision']), String(draft.revision), 'Expected revision required');
const backupDir = path.join(__dirname, '../temp/enemy-catalog');
if (apply) fs.mkdirSync(backupDir, {recursive: true});
const backup = apply ? path.join(backupDir, `before-c287-spawn-counts-${Date.now()}.json`) : '';
if (apply) fs.writeFileSync(backup, JSON.stringify({draft, active_snapshot: active[0].snapshot}));
const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
CREATE TEMP TABLE before_other_waves ON COMMIT DROP AS
  SELECT stage_id,wave_index,entries,display_name FROM game_stage_waves WHERE stage_id NOT LIKE 'stage_8_%';
CREATE TEMP TABLE before_enemies ON COMMIT DROP AS SELECT id,catalog_projection FROM game_enemies;
CREATE TEMP TABLE before_framework ON COMMIT DROP AS
  SELECT (value->'enemy_framework') - 'catalog_version' AS data FROM game_config WHERE key='progression';
SELECT enemy_catalog_batch(${literal(JSON.stringify(changes))}::jsonb, ${literal(draft.revision)}::bigint, ${literal(ACTOR)});
SELECT enemy_catalog_publish(${literal(JSON.stringify(projected.snapshot))}::jsonb,
  (SELECT revision FROM enemy_catalog_state WHERE id=1), ${literal(ACTOR)}, ${literal(NOTE)});
DO $$ BEGIN
  IF EXISTS (SELECT * FROM before_other_waves EXCEPT
      SELECT stage_id,wave_index,entries,display_name FROM game_stage_waves WHERE stage_id NOT LIKE 'stage_8_%')
    OR EXISTS (SELECT * FROM before_enemies EXCEPT SELECT id,catalog_projection FROM game_enemies)
    OR (SELECT data FROM before_framework) IS DISTINCT FROM
      (SELECT (value->'enemy_framework') - 'catalog_version' FROM game_config WHERE key='progression')
  THEN RAISE EXCEPTION 'C287 publication would change unrelated runtime data'; END IF;
  IF EXISTS (SELECT 1 FROM (
      SELECT s.id,sum((e->>'count')::int) total FROM game_stages s
      JOIN game_stage_waves w ON w.stage_id=s.id
      CROSS JOIN LATERAL jsonb_array_elements(w.entries) e
      WHERE s.arc_id='arc_ma_uyen' GROUP BY s.id
    ) t WHERE total<>241)
  THEN RAISE EXCEPTION 'Arc 8 runtime count readback failed'; END IF;
END $$;
${apply ? 'COMMIT;' : 'ROLLBACK;'} `;
run(sql);
if (!apply) {
  console.log(JSON.stringify({...report, rehearsal: 'PASS'}, null, 2));
  process.exit(0);
}
const readback = nk.sqlQuery(`SELECT s.id, sum((e->>'count')::int) AS enemies
  FROM game_stages s JOIN game_stage_waves w ON w.stage_id=s.id
  CROSS JOIN LATERAL jsonb_array_elements(w.entries) e
  WHERE s.arc_id='arc_ma_uyen' GROUP BY s.id ORDER BY s.id`);
assert.equal(readback.length, 10);
assert(readback.every(row => Number(row.enemies) === 241));
console.log(JSON.stringify({...report, dry_run: false, backup, readback: 'PASS'}, null, 2));
