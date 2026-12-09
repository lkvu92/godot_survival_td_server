const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { build } = require('./ma_uyen_catalog.cjs');
const { stripTypeScriptTypes } = require('node:module');

function project(before, bundle, context) {
    const next = structuredClone(before);
    // C306 is shared across chapter bundles; never overwrite an existing definition.
    const sharedId='boss_elemental_resistance',shared=bundle.draft.skill[sharedId];
    const existing=before.skill.find(row=>row.id===sharedId);
    if(shared&&existing){
        assert(existing.active&&context.ecCanonical(existing.data)===context.ecCanonical(shared),'Shared boss resistance differs; explicit migration required');
        delete bundle.draft.skill[sharedId];
    }

    for (const [entity, rows] of Object.entries(bundle.draft)) {
        const ids = new Set(next[entity].map(row => row.id));
        for (const [id, data] of Object.entries(rows)) {
            assert(!ids.has(id), 'Existing catalog record: ' + id);
            next[entity].push({ id, data, active: true, revision: '0' });
        }
    }
    for (const [id, source] of Object.entries(bundle.asset_sources)) {
        assert(!Object.hasOwn(next.metadata.asset_sources, id), 'Existing asset source: ' + id);
        next.metadata.asset_sources[id] = source;
    }
    for (const stage of bundle.stages) {
        assert(!next.metadata.stages.some(old => old.id === stage.id), 'Existing stage: ' + stage.id);
        next.metadata.stages.push({ id: stage.id, arc_id: stage.arc_id, stage_rules: stage.stage_rules });
        for (const wave of stage.waves) {
            next.metadata.waves.push({
                stage_id: stage.id, wave_index: wave.wave_index - 1, wave_id: wave.wave_id,
                display_name: wave.display_name, entries: [],
            });
        }
    }
    const projected = context.ecProject(next);
    assert.equal(projected.errors.length, 0, projected.errors.slice(0, 20).join('\n'));
    const maUyenWaves = projected.snapshot.waves.filter(wave => wave.stage_id.startsWith('stage_8_'));
    assert.equal(maUyenWaves.length, 200);
    assert.equal(maUyenWaves.reduce((n, wave) => n + wave.entries.length, 0), Object.keys(bundle.draft.stage_entry).length);
    return { next, projected };
}

function main() {
    const local = {
        sqlQuery(query) {
            const rows = `SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (${query}) t;`;
            return JSON.parse(execFileSync('docker', ['exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
                'psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            { input: rows, encoding: 'utf8', maxBuffer: 80 * 1024 * 1024 }));
        },
    };
    const context = vm.createContext({ JSON, Math, Number, String, Array, Set, Date, isFinite });
    // Validate using the workspace backend source, including the new trait adapter.
    const modules = path.resolve(__dirname, '../nakama/data/modules');
    for (const name of ['server_admin', 'config_tables', 'seed', 'config_rpc', 'enemy_catalog_rpc']) {
        const source = fs.readFileSync(path.join(modules, name + '.ts'), 'utf8');
        vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' }), context, { filename: name + '.ts' });
    }
    const before = context.ecRead(local);
    const bundle = build();
    assert.equal(local.sqlQuery("SELECT count(*)::int AS n FROM game_arcs WHERE id='arc_ma_uyen'")[0].n, 0);
    const { next, projected } = project(before, bundle, context);
    const out = path.resolve(__dirname, '../../tmp/c287-local-plan');
    fs.mkdirSync(out, { recursive: true });
    const report = { revision: before.revision, active_release: before.active_release, stages: bundle.stages.length,
        waves: 200, skills: Object.keys(bundle.draft.skill).length, stage_levels: bundle.stage_levels.length };
    fs.writeFileSync(path.join(out, 'plan.json'), JSON.stringify({ report, bundle, before, metadata: next.metadata, snapshot: projected.snapshot }));
    console.log(JSON.stringify(report));
}

if (require.main === module) main();
module.exports = { project };
