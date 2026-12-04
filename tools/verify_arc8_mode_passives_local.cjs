'use strict';
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const run = sql => cp.execFileSync('docker', ['exec','-i','ttl-data-dev-postgres-1','sh','-c',
  'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
  {input: sql, encoding: 'utf8'}).trim();
const [revision, release, skills, entries, legend] = run(`SELECT
 (SELECT revision FROM enemy_catalog_state WHERE id=1),
 (SELECT max(version) FROM enemy_catalog_releases),
 (SELECT count(*) FROM enemy_skill_catalog WHERE id ~ '^arc8_.*_(ep|lp)$' AND active),
 (SELECT count(*) FROM enemy_stage_entries WHERE data->>'stage_id' LIKE 'stage_8_%' AND active),
 (SELECT count(*) FROM enemy_stage_entries WHERE data->>'stage_id' LIKE 'stage_8_%'
   AND jsonb_array_length(data->'difficulty_overrides'->'legend'->'skills') =
       jsonb_array_length(data->'difficulty_overrides'->'epic'->'skills') + 1);
`).split('|').map(Number);
assert.equal(skills, 14);
assert.equal(entries, 1682);
assert.equal(legend, entries);
console.log(JSON.stringify({revision, release, skills, entries, legend_with_extra_passive: legend}));
