'use strict';
// Updates arc8_ma_linh_ha_s1 from straight lane to horizontal sweep sector (120°, radius 190, cd 5.5s).
// Default mode is dry-run (BEGIN ... ROLLBACK). Pass --apply to commit and save backup JSON.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { readLocalDraft } = require('./plan_arc1_modes_local.cjs');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const CONTAINER = 'ttl-data-dev-postgres-1';
const WORKSPACE = path.resolve(__dirname, '../..');
const SKILL_ID = 'arc8_ma_linh_ha_s1';
const clone = x => structuredClone(x);
const doc = x => literal(JSON.stringify(x)) + '::jsonb';

function main() {
    const apply = process.argv.includes('--apply');
    const ctx = runtime();
    const before = readLocalDraft();
    const row = before.skill.find(r => r.id === SKILL_ID);
    assert(row && row.active, `Missing active skill ${SKILL_ID}`);

    const updated = clone(row.data);
    assert(Array.isArray(updated.levels) && updated.levels.length > 0, 'Missing levels');
    for (const lvl of updated.levels) {
        lvl.range = 190;
        lvl.radius = 190;
        lvl.cooldown = 5.5;
    }
    updated.cast_events = [
        {
            id: 'arc-1',
            shape: 'sector',
            hit_at: 0.55,
            radius: 190,
            release_at: 0.55,
            warning_at: 0,
            half_angle_deg: 60,
        },
    ];

    const next = clone(before);
    const idx = next.skill.findIndex(r => r.id === SKILL_ID);
    next.skill[idx] = { id: SKILL_ID, data: updated, active: true, revision: row.revision };

    const candidate = ctx.ecProject(next);
    if (candidate.errors.length > 0) {
        console.error('ecProject errors:', candidate.errors.slice(0, 20));
        process.exit(1);
    }

    const changes = [{
        table: 'enemy_skill_catalog',
        id: SKILL_ID,
        data: updated,
        active: true,
        expected_revision: row.revision,
        operation: 'save',
    }];

    const actor = literal(apply ? 'operator:arc8-s1-updates-local' : 'test:arc8-s1-updates-rehearsal');
    const note = literal(apply
        ? 'Arc 8: change arc8_ma_linh_ha_s1 from lane to horizontal sweep sector (120deg, r=190, cd=5.5s)'
        : 'Arc 8 s1 update rollback-only rehearsal');

    const sql = `BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='120s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
DO $guard$ BEGIN
  IF (SELECT revision::text FROM enemy_catalog_state WHERE id=1) <> ${literal(before.revision)}
     OR (SELECT active_release::text FROM enemy_catalog_state WHERE id=1) <> ${literal(before.active_release)}
  THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
END $guard$;
SELECT enemy_catalog_batch(${doc(changes)}, ${literal(before.revision)}::bigint, ${actor});
SELECT enemy_catalog_publish(${doc(candidate.snapshot)}, (SELECT revision FROM enemy_catalog_state WHERE id=1), ${actor}, ${note});
SELECT jsonb_build_object(
  'new_revision', revision::text,
  'new_active_release', active_release::text,
  'skill_cast_events', (SELECT data->'cast_events' FROM enemy_skill_catalog WHERE id=${literal(SKILL_ID)})
)::text FROM enemy_catalog_state WHERE id=1;
${apply ? 'COMMIT;' : 'ROLLBACK;'}`;

    if (apply) {
        const tmpDir = path.join(WORKSPACE, 'tmp');
        fs.mkdirSync(tmpDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path.join(tmpDir, `arc8-ma-linh-ha-s1-backup-${stamp}.json`);
        fs.writeFileSync(backupFile, JSON.stringify({ before_revision: before.revision, before_active_release: before.active_release, row }, null, 2));
        const out = cp.execFileSync('docker', ['exec', '-i', CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            { input: '\\set VERBOSITY terse\n' + sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        console.log(JSON.stringify({ status: 'APPLIED_AND_PUBLISHED', backup_file: backupFile, errors: 0, ...JSON.parse(out.split(/\r?\n/).filter(Boolean).pop()) }, null, 2));
    } else {
        const out = cp.execFileSync('docker', ['exec', '-i', CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            { input: '\\set VERBOSITY terse\n' + sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        console.log(JSON.stringify({ status: 'REHEARSAL_PASS_ROLLED_BACK', errors: 0, ...JSON.parse(out.split(/\r?\n/).filter(Boolean).pop()) }, null, 2));
    }
}

main();
