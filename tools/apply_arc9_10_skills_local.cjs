'use strict';
// Updates Arc 9 & 10 (Thiên Ma) creep skills in enemy_skill_catalog:
// - WK-1 Lv.4-6 (grand): add second hit event e1 (disk r=85, 2.72s void burst)
// - Active creep skills (WK-1/2, AS-1/2/3, MG-1/2/3, GT-1/2): initial_delay = 2.5,
//   Lv.4-6 cooldown = round2(Lv.1 cooldown * 0.82)
// - Clean dirty passives (WK-4, MG-4, GT-3):
//   carapace recharge_quiet = 0, break_attack_multiplier = 1, break_attack_seconds = 0,
//   shield_fraction = 0.15 (Lv.1-3) / 0.20 (Lv.4-6);
//   GT-3 defense_multiplier = 1.15 / 1.22, MG-4 defense_multiplier = 1.12 / 1.18.
// Default mode is dry-run (BEGIN ... ROLLBACK). Pass --apply to commit with backup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { readLocalDraft } = require('./plan_arc1_modes_local.cjs');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const CONTAINER = 'ttl-data-dev-postgres-1';
const WORKSPACE = path.resolve(__dirname, '../..');
const TARGET_PREFIXES = ['thien_ma_wk_', 'thien_ma_as_', 'thien_ma_mg_', 'thien_ma_gt_'];
const ACTIVE_SKILLS = new Set([
    'thien_ma_wk_1', 'thien_ma_wk_2',
    'thien_ma_as_1', 'thien_ma_as_2', 'thien_ma_as_3',
    'thien_ma_mg_1', 'thien_ma_mg_2', 'thien_ma_mg_3',
    'thien_ma_gt_1', 'thien_ma_gt_2',
]);
const clone = x => structuredClone(x);
const round2 = x => Math.round(x * 100) / 100;
const doc = x => literal(JSON.stringify(x)) + '::jsonb';

function main() {
    const apply = process.argv.includes('--apply');
    const ctx = runtime();
    const before = readLocalDraft();
    const next = clone(before);
    const changes = [];
    const summary = [];

    for (const row of next.skill) {
        if (!row.active || !TARGET_PREFIXES.some(pf => row.id.startsWith(pf))) continue;
        const orig = clone(row.data);
        const lv1Cd = Number(row.data.levels?.[0]?.payload?.params?.cooldown || 0);
        let modified = false;

        for (const lvl of row.data.levels || []) {
            const p = lvl.payload?.params;
            if (!p) continue;
            const isGrand = Number(p.tier) >= 4;

            if (ACTIVE_SKILLS.has(row.id)) {
                if (p.initial_delay !== 2.5) {
                    p.initial_delay = 2.5;
                    modified = true;
                }
                if (isGrand && lv1Cd > 0) {
                    const nextCd = round2(lv1Cd * 0.82);
                    if (p.cooldown !== nextCd) {
                        p.cooldown = nextCd;
                        modified = true;
                    }
                }
            }

            if (row.id === 'thien_ma_wk_1' && isGrand) {
                if (!p.events.some(e => e.id === 'e1')) {
                    p.events.push({
                        id: 'e1',
                        shape: 'disk',
                        warning_at: 0.45,
                        release_at: 2.45,
                        hit_at: 2.72,
                        hit_end: 2.72,
                        radius: 85,
                        coefficient: 1.15,
                    });
                    p.finish_seconds = Math.max(Number(p.finish_seconds || 0), 2.95);
                    modified = true;
                }
            }

            if (row.id === 'thien_ma_wk_4' || row.id === 'thien_ma_mg_4' || row.id === 'thien_ma_gt_3') {
                if (p.resilience && p.resilience.mode === 'carapace') {
                    p.resilience.recharge_quiet = 0;
                    p.resilience.break_attack_multiplier = 1;
                    p.resilience.break_attack_seconds = 0;
                    p.resilience.shield_fraction = isGrand ? 0.2 : 0.15;
                    modified = true;
                }
            }

            if (row.id === 'thien_ma_gt_3') {
                p.defense_multiplier = isGrand ? 1.22 : 1.15;
                modified = true;
            }
            if (row.id === 'thien_ma_mg_4') {
                p.defense_multiplier = isGrand ? 1.18 : 1.12;
                modified = true;
            }
        }

        if (modified && JSON.stringify(row.data) !== JSON.stringify(orig)) {
            changes.push({
                table: 'enemy_skill_catalog',
                id: row.id,
                data: clone(row.data),
                active: true,
                expected_revision: row.revision,
                operation: 'save',
            });
            summary.push({
                id: row.id,
                lv1_cd: row.data.levels[0]?.payload?.params?.cooldown,
                lv5_cd: row.data.levels[4]?.payload?.params?.cooldown,
                lv5_ev: row.data.levels[4]?.payload?.params?.events?.length,
                lv5_def: row.data.levels[4]?.payload?.params?.defense_multiplier,
                lv5_res: row.data.levels[4]?.payload?.params?.resilience || null,
            });
        }
    }

    assert(changes.length > 0, 'No Arc 9/10 creep skills changed');

    const candidate = ctx.ecProject(next);
    if (candidate.errors.length > 0) {
        console.error('ecProject errors:', candidate.errors.slice(0, 20));
        process.exit(1);
    }

    const actor = literal(apply ? 'operator:arc9-10-creep-upgrade-local' : 'test:arc9-10-creep-upgrade-rehearsal');
    const note = literal(apply
        ? 'Arc 9/10 creep skills: grand Lv4-6 multi-layer WK-1, -18% CD, initial_delay 2.5s, clean dirty passives'
        : 'Arc 9/10 creep skills rollback-only rehearsal');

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
  'changed_skills', ${changes.length}
)::text FROM enemy_catalog_state WHERE id=1;
${apply ? 'COMMIT;' : 'ROLLBACK;'}`;

    if (apply) {
        const tmpDir = path.join(WORKSPACE, 'tmp');
        fs.mkdirSync(tmpDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path.join(tmpDir, `arc9-10-creep-skills-backup-${stamp}.json`);
        fs.writeFileSync(backupFile, JSON.stringify({
            before_revision: before.revision,
            before_active_release: before.active_release,
            skills: before.skill.filter(r => TARGET_PREFIXES.some(pf => r.id.startsWith(pf))),
        }, null, 2));
        const out = cp.execFileSync('docker', ['exec', '-i', CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            { input: '\\set VERBOSITY terse\n' + sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        console.log(JSON.stringify({ status: 'APPLIED_AND_PUBLISHED', backup_file: backupFile, errors: 0, ...JSON.parse(out.split(/\r?\n/).filter(Boolean).pop()), summary }, null, 2));
    } else {
        const out = cp.execFileSync('docker', ['exec', '-i', CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            { input: '\\set VERBOSITY terse\n' + sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
        console.log(JSON.stringify({ status: 'REHEARSAL_PASS_ROLLED_BACK', errors: 0, ...JSON.parse(out.split(/\r?\n/).filter(Boolean).pop()), summary }, null, 2));
    }
}

main();
