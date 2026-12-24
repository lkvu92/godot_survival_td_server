'use strict';
// Seed & attach tuned Arc 7 (Vạn Yêu Cổ Lĩnh) creep mode skills (66 skills, 7 species)
// across stage_7_01..stage_7_10 (Normal: epic, Epic: epic, Legend: epic + legend).
// Default mode is dry-run (BEGIN ... ROLLBACK rehearsal). Pass --apply to commit.
// Pass --update-seed with --apply (or standalone) to sync server/data/c294_arc7_mode_skills.json.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const { readLocalDraft } = require('./plan_arc1_modes_local.cjs');
const { runtime, literal } = require('./enemy_catalog_db.cjs');

const CONTAINER = 'ttl-data-dev-postgres-1';
const WORKSPACE = path.resolve(__dirname, '../..');
const SEED_FILE = path.resolve(__dirname, '../data/c294_arc7_mode_skills.json');
const ARC_ID = 'arc_van_yeu_co_linh';
const TARGET_STAGES = Array.from({ length: 10 }, (_, i) => `stage_7_${String(i + 1).padStart(2, '0')}`);
const STAGE_SET = new Set(TARGET_STAGES);

const CREEP_SPECIES = [
    'a7_arc7_pha_son_cu_vien',
    'a7_arc7_huyen_lan_long_bao',
    'a7_arc7_loi_trao_hung_bi',
    'a7_arc7_man_cot_toan_nghe',
    'a7_arc7_huyet_man_cuong_su',
    'a7_arc7_doc_tich_man_ngac',
    'a7_arc7_co_giap_long_te',
];
const CREEP_SET = new Set(CREEP_SPECIES);
const BOSS_SPECIES = new Set(['a7_arc7_bach_ho_yeu_vuong', 'a7_arc7_chu_tuoc_nu_vuong']);
const ELEMENTS = ['metal', 'water', 'wood', 'fire', 'earth'];

// Tuned trigger ranges, counts, initial delays, and cooldowns per recipe.
const TUNING = {
    heavy_fist:   { trigger: { count: 2, max_range: 240 }, timing: { initial_delay: 2.5, cooldown: 7.5 } },
    outer_ring:   { trigger: {}, timing: { initial_delay: 2.0, cooldown: 7.5 } },
    flank_dash:   { trigger: { count: 1, min_range: 80, max_range: 380 }, timing: { initial_delay: 2.0, cooldown: 6.5 } },
    return_dash:  { trigger: {}, timing: { initial_delay: 2.0, cooldown: 6.5 } },
    claw_charge:  { trigger: { count: 2, max_range: 450 }, timing: { initial_delay: 2.5, cooldown: 8.0 } },
    claw_marks:   { trigger: {}, timing: { initial_delay: 2.0, cooldown: 8.0 } },
    charge_shot:  { trigger: { count: 2, max_range: 450 }, timing: { initial_delay: 2.5, cooldown: 7.5 } },
    bone_split:   { trigger: {}, timing: { initial_delay: 2.0, cooldown: 7.5 } },
    hunt_roar:    { trigger: { range: 420 }, timing: { initial_delay: 2.0, cooldown: 9.0 } },
    blood_pounce: { trigger: {}, timing: { initial_delay: 2.0 } },
    poison_pool:  { trigger: { count: 2, max_range: 450 }, timing: { initial_delay: 2.5, cooldown: 8.0 } },
    tail_sweep:   { trigger: { range: 150 }, timing: { initial_delay: 3.0, cooldown: 8.0 } },
    armored_dash: { trigger: { count: 1, min_range: 80, max_range: 380 }, timing: { initial_delay: 2.0, cooldown: 7.0 } },
    rhino_ring:   { trigger: {}, timing: { initial_delay: 2.0, cooldown: 7.0 } },
};

const clone = x => structuredClone(x);
const canonical = value => JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
        : item
);
const doc = x => literal(JSON.stringify(x)) + '::jsonb';
const ref = skill_id => ({ skill_id, level: 1, slot: 'generic_skills' });

function isBossSkillId(id) {
    for (const boss of BOSS_SPECIES) if (id.includes(boss)) return true;
    return false;
}

function loadAndTuneSeed() {
    const rawSeed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8').replace(/^\uFEFF/, ''));
    assert(rawSeed && rawSeed.skills && typeof rawSeed.skills === 'object', 'Invalid seed file');

    const tunedCreepSkills = {};
    const updatedSeed = clone(rawSeed);
    const pairBySpecies = Object.fromEntries(CREEP_SPECIES.map(sp => [sp, { epic: {}, legend: {} }]));

    for (const [id, skill] of Object.entries(rawSeed.skills)) {
        if (!id.startsWith('AM7_a7_arc7_') || isBossSkillId(id)) continue;
        const copy = clone(skill);
        const payload = copy.levels?.[0]?.payload;
        assert(payload && payload.params, `Missing payload.params on ${id}`);
        const recipe = payload.params.recipe;
        const tune = TUNING[recipe];
        assert(tune, `Unexpected creep recipe "${recipe}" on ${id}`);

        // Apply tuned trigger & timing fields
        Object.assign(payload.params.trigger, tune.trigger);
        Object.assign(payload.params.timing, tune.timing);

        // Enforce C295 cast_policy invariants
        assert(payload.params.timing.windup >= (recipe === 'flank_dash' ? 2.4 : 2.0), `Windup too low on ${id}`);
        assert(payload.params.cast_policy && payload.params.cast_policy.version === 1, `Missing cast_policy on ${id}`);
        assert.equal(payload.params.cast_policy.warning_seconds, 2, `warning_seconds must be 2 on ${id}`);
        if (recipe === 'hunt_roar') {
            assert.equal(payload.element, 'neutral', `hunt_roar must stay neutral on ${id}`);
            assert.equal(payload.params.damage.coefficient, 0, `hunt_roar damage coeff must be 0 on ${id}`);
        }

        tunedCreepSkills[id] = copy;
        updatedSeed.skills[id] = clone(copy);

        // Map species -> mode -> element -> skill_id
        const matchedSpecies = CREEP_SPECIES.find(sp => id.startsWith(`AM7_${sp}_`));
        assert(matchedSpecies, `Could not map species for ${id}`);
        const mode = payload.id === 'arc_mode_epic' ? 'epic' : payload.id === 'arc_mode_legend' ? 'legend' : null;
        assert(mode, `Invalid mode ${payload.id} on ${id}`);
        pairBySpecies[matchedSpecies][mode][payload.element] = id;
    }

    assert.equal(Object.keys(tunedCreepSkills).length, 66, `Expected exactly 66 creep skills, got ${Object.keys(tunedCreepSkills).length}`);

    // Ensure complete element coverage for all 7 species
    for (const sp of CREEP_SPECIES) {
        for (const el of ELEMENTS) {
            const epicMap = pairBySpecies[sp].epic;
            const legendMap = pairBySpecies[sp].legend;
            assert(epicMap[el] || epicMap.neutral, `Missing epic skill for ${sp} (${el})`);
            assert(legendMap[el] || legendMap.neutral, `Missing legend skill for ${sp} (${el})`);
        }
    }

    return { tunedCreepSkills, updatedSeed, pairBySpecies };
}

function resolveSkillId(modeMap, element) {
    return modeMap[element] || modeMap.neutral;
}

function attachToNode(node, pool, templates, additionsByElement, label) {
    const current = node.loadout_template_id
        ? templates[node.loadout_template_id]
        : node.skills_by_element
            ? node.skills_by_element
            : (Array.isArray(node.skills) && pool.length === 1 ? { [pool[0]]: node.skills } : null);
    assert(current && typeof current === 'object' && !Array.isArray(current), `Cannot resolve loadout for ${label}`);

    const next = clone(current);
    for (const el of pool) {
        assert(Array.isArray(next[el]), `Missing element branch "${el}" on ${label}`);
        const cleaned = next[el].filter(item => !String(item.skill_id || '').startsWith('AM7_a7_arc7_'));
        next[el] = [...cleaned, ...additionsByElement(el)];
    }

    delete node.loadout_template_id;
    delete node.skills;
    node.skills_by_element = next;
}

function buildPlan(before, ctx, tunedCreepSkills, pairBySpecies) {
    const baseline = ctx.ecProject(before);
    assert.equal(baseline.errors.length, 0, 'Baseline catalog must compile:\n' + baseline.errors.slice(0, 10).join('\n'));
    const templates = baseline.snapshot.framework.loadout_templates;

    // Validate all 66 skills directly against seed.ts validNativeSkillPayload if exported
    if (typeof ctx.validNativeSkillPayload === 'function') {
        for (const [id, skill] of Object.entries(tunedCreepSkills)) {
            const ok = ctx.validNativeSkillPayload(skill, skill.levels[0].payload);
            assert(ok, `validNativeSkillPayload rejected ${id}`);
        }
    }

    const next = clone(before);
    const changes = [];
    let skillsUpserted = 0;

    for (const [id, data] of Object.entries(tunedCreepSkills)) {
        const idx = next.skill.findIndex(r => r.id === id);
        if (idx < 0) {
            next.skill.push({ id, data: clone(data), active: true, revision: '0' });
            changes.push({ table: 'enemy_skill_catalog', id, data: clone(data), active: true, expected_revision: '0', operation: 'save' });
            skillsUpserted++;
        } else {
            const existing = next.skill[idx];
            if (!existing.active || canonical(existing.data) !== canonical(data)) {
                next.skill[idx] = { id, data: clone(data), active: true, revision: existing.revision };
                changes.push({ table: 'enemy_skill_catalog', id, data: clone(data), active: true, expected_revision: existing.revision, operation: 'save' });
                skillsUpserted++;
            }
        }
    }

    let entriesUpdated = 0;
    let bossEntriesSkipped = 0;
    const perSpeciesCount = Object.fromEntries(CREEP_SPECIES.map(sp => [sp, 0]));

    for (const row of next.stage_entry) {
        if (!row.active || !STAGE_SET.has(row.data.stage_id)) continue;
        if (BOSS_SPECIES.has(row.data.enemy_id)) {
            bossEntriesSkipped++;
            continue;
        }
        assert(CREEP_SET.has(row.data.enemy_id), `Unknown Arc 7 enemy_id "${row.data.enemy_id}" in ${row.id}`);

        const beforeEntry = before.stage_entry.find(r => r.id === row.id).data;
        const entry = row.data;
        const pool = entry.elements || entry.random_elements?.pool;
        assert(Array.isArray(pool) && pool.length > 0, `No element pool on ${row.id}`);

        const pair = pairBySpecies[entry.enemy_id];
        const epicAdds = el => [ref(resolveSkillId(pair.epic, el))];
        const legendAdds = el => [ref(resolveSkillId(pair.epic, el)), ref(resolveSkillId(pair.legend, el))];

        // Normal: attach epic skill
        attachToNode(entry, pool, templates, epicAdds, `${row.id}/normal`);
        // Epic: attach epic skill
        assert(entry.difficulty_overrides?.epic, `Missing epic override on ${row.id}`);
        attachToNode(entry.difficulty_overrides.epic, pool, templates, epicAdds, `${row.id}/epic`);
        // Legend: attach epic + legend skills
        assert(entry.difficulty_overrides?.legend, `Missing legend override on ${row.id}`);
        attachToNode(entry.difficulty_overrides.legend, pool, templates, legendAdds, `${row.id}/legend`);

        // Assert protected fields unchanged
        const stripLoadout = obj => ({ ...obj, skills: null, skills_by_element: null, loadout_template_id: null, difficulty_overrides: null });
        assert.deepEqual(stripLoadout(entry), stripLoadout(beforeEntry), `Protected top-level field changed on ${row.id}`);
        for (const mode of ['epic', 'legend']) {
            const stripMode = obj => ({ ...obj, skills: null, skills_by_element: null, loadout_template_id: null });
            assert.deepEqual(stripMode(entry.difficulty_overrides[mode]), stripMode(beforeEntry.difficulty_overrides[mode]), `Protected ${mode} field changed on ${row.id}`);
        }

        perSpeciesCount[entry.enemy_id]++;
        if (canonical(entry) !== canonical(beforeEntry)) {
            changes.push({ table: 'enemy_stage_entries', id: row.id, data: clone(entry), active: row.active, expected_revision: row.revision, operation: 'save' });
            entriesUpdated++;
        }
    }

    // Verify full projection compiles cleanly with zero errors
    const candidate = ctx.ecProject(next);
    if (candidate.errors.length > 0) {
        console.error('ecProject validation errors:', candidate.errors.slice(0, 20));
        process.exit(1);
    }

    const changeSha256 = crypto.createHash('sha256').update(canonical(changes)).digest('hex');
    return {
        before,
        baseline: baseline.snapshot,
        snapshot: candidate.snapshot,
        changes,
        summary: {
            arc_id: ARC_ID,
            stages: TARGET_STAGES.length,
            before_revision: before.revision,
            before_active_release: before.active_release,
            skills_upserted: skillsUpserted,
            entries_updated: entriesUpdated,
            boss_entries_skipped: bossEntriesSkipped,
            total_changes: changes.length,
            per_species_entries: perSpeciesCount,
            change_sha256: changeSha256,
            errors: candidate.errors.length,
        },
    };
}

function buildSql(plan, commit) {
    const stageIds = doc(TARGET_STAGES);
    const actor = literal(commit ? 'operator:arc7-creep-skills-local' : 'test:arc7-creep-skills-rehearsal');
    const note = literal(commit
        ? 'Arc 7 (Van Yeu Co Linh): seed & attach 66 tuned creep mode skills (Normal/Epic/Legend)'
        : 'Arc 7 creep mode skills rollback-only rehearsal');
    const expectedWaves = doc(plan.snapshot.waves
        .filter(w => STAGE_SET.has(w.stage_id))
        .map(w => ({ stage_id: w.stage_id, wave_index: w.wave_index, entries: w.entries })));

    return `BEGIN;
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='120s';
SELECT revision FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
CREATE TEMP TABLE a7_enemies ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_enemies t;
CREATE TEMP TABLE a7_stages ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_stages t;
CREATE TEMP TABLE a7_waves ON COMMIT DROP AS SELECT to_jsonb(t)-'updated_at' AS row FROM game_stage_waves t;
CREATE TEMP TABLE a7_progression ON COMMIT DROP AS SELECT value FROM game_config WHERE key='progression';
DO $guard$ BEGIN
  IF (SELECT revision::text FROM enemy_catalog_state WHERE id=1) <> ${literal(plan.before.revision)}
     OR (SELECT active_release::text FROM enemy_catalog_state WHERE id=1) <> ${literal(plan.before.active_release)}
  THEN RAISE EXCEPTION 'EC_CONFLICT: target revision or release changed'; END IF;
END $guard$;
SELECT enemy_catalog_batch(${doc(plan.changes)}, ${literal(plan.before.revision)}::bigint, ${actor});
SELECT enemy_catalog_publish(${doc(plan.snapshot)}, (SELECT revision FROM enemy_catalog_state WHERE id=1), ${actor}, ${note});
DO $verify$ BEGIN
  IF EXISTS(
    (SELECT row FROM a7_enemies EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_enemies t)
    UNION ALL
    (SELECT to_jsonb(t)-'updated_at' FROM game_enemies t EXCEPT SELECT row FROM a7_enemies)
  ) THEN RAISE EXCEPTION 'Unexpected change to game_enemies'; END IF;
  IF EXISTS(
    (SELECT row FROM a7_stages EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_stages t)
    UNION ALL
    (SELECT to_jsonb(t)-'updated_at' FROM game_stages t EXCEPT SELECT row FROM a7_stages)
  ) THEN RAISE EXCEPTION 'Unexpected change to game_stages'; END IF;
  IF EXISTS(
    (SELECT row FROM a7_waves WHERE NOT ${stageIds} ? (row->>'stage_id')
     EXCEPT SELECT to_jsonb(t)-'updated_at' FROM game_stage_waves t WHERE NOT ${stageIds} ? t.stage_id)
    UNION ALL
    (SELECT to_jsonb(t)-'updated_at' FROM game_stage_waves t WHERE NOT ${stageIds} ? t.stage_id
     EXCEPT SELECT row FROM a7_waves WHERE NOT ${stageIds} ? (row->>'stage_id'))
  ) THEN RAISE EXCEPTION 'Unexpected change to unrelated waves'; END IF;
  IF EXISTS(
    SELECT 1 FROM jsonb_to_recordset(${expectedWaves}) AS e(stage_id text, wave_index int, entries jsonb)
    LEFT JOIN game_stage_waves w USING(stage_id, wave_index)
    WHERE w.entries IS DISTINCT FROM e.entries
  ) THEN RAISE EXCEPTION 'Published game_stage_waves readback mismatch'; END IF;
  IF (SELECT value-'enemy_framework' FROM game_config WHERE key='progression')
     IS DISTINCT FROM (SELECT value-'enemy_framework' FROM a7_progression)
  THEN RAISE EXCEPTION 'Unexpected change to other progression config'; END IF;
  IF (SELECT (value->'enemy_framework')-'catalog_version' FROM game_config WHERE key='progression')
     IS DISTINCT FROM (${doc(plan.snapshot.framework)}-'catalog_version')
  THEN RAISE EXCEPTION 'Published enemy_framework readback mismatch'; END IF;
END $verify$;
SELECT jsonb_build_object(
  'new_revision', revision::text,
  'new_active_release', active_release::text,
  'arc7_active_skills', (SELECT count(*) FROM enemy_skill_catalog WHERE id LIKE 'AM7_a7_arc7_%' AND active = true)
)::text FROM enemy_catalog_state WHERE id=1;
${commit ? 'COMMIT;' : 'ROLLBACK;'}`;
}

function executeSql(sql) {
    return cp.execFileSync(
        'docker',
        ['exec', '-i', CONTAINER, 'sh', '-c', 'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
        { input: '\\set VERBOSITY terse\n' + sql, encoding: 'utf8', maxBuffer: 120 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim();
}

function main() {
    const args = new Set(process.argv.slice(2));
    for (const a of args) {
        if (!['--apply', '--update-seed'].includes(a)) throw new Error(`Unknown argument: ${a}`);
    }
    const commit = args.has('--apply');
    const updateSeed = args.has('--update-seed');

    const { tunedCreepSkills, updatedSeed, pairBySpecies } = loadAndTuneSeed();
    const ctx = runtime();
    const before = readLocalDraft();
    const plan = buildPlan(before, ctx, tunedCreepSkills, pairBySpecies);

    if (plan.changes.length === 0) {
        if (updateSeed) {
            fs.writeFileSync(SEED_FILE, JSON.stringify(updatedSeed, null, 2) + '\n');
        }
        console.log(JSON.stringify({ status: 'NOOP_ALREADY_APPLIED', seed_updated: updateSeed, ...plan.summary }, null, 2));
        return;
    }

    if (commit) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const tmpDir = path.join(WORKSPACE, 'tmp');
        fs.mkdirSync(tmpDir, { recursive: true });
        const backupFile = path.join(tmpDir, `arc7-creep-skills-backup-${stamp}.json`);
        fs.writeFileSync(backupFile, JSON.stringify({
            created_at: new Date().toISOString(),
            before_revision: before.revision,
            before_active_release: before.active_release,
            skills: before.skill.filter(r => r.id.startsWith('AM7_a7_arc7_')),
            stage_entries: before.stage_entry.filter(r => STAGE_SET.has(r.data.stage_id)),
        }));

        const sql = buildSql(plan, true);
        const out = executeSql(sql);
        const resultLine = out.split(/\r?\n/).filter(Boolean).pop();
        const dbResult = JSON.parse(resultLine);

        if (updateSeed) {
            fs.writeFileSync(SEED_FILE, JSON.stringify(updatedSeed, null, 2) + '\n');
        }

        console.log(JSON.stringify({
            status: 'APPLIED_AND_PUBLISHED',
            backup_file: backupFile,
            seed_updated: updateSeed,
            ...plan.summary,
            ...dbResult,
        }, null, 2));
    } else {
        const sql = buildSql(plan, false);
        const out = executeSql(sql);
        const resultLine = out.split(/\r?\n/).filter(Boolean).pop();
        const dbResult = JSON.parse(resultLine);

        if (updateSeed) {
            fs.writeFileSync(SEED_FILE, JSON.stringify(updatedSeed, null, 2) + '\n');
        }

        console.log(JSON.stringify({
            status: 'REHEARSAL_PASS_ROLLED_BACK',
            seed_updated: updateSeed,
            ...plan.summary,
            ...dbResult,
        }, null, 2));
    }
}

main();
