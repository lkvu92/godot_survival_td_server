// Offline compiler for the guarded local migration; no DB/network access here.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const box = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/build/index.js'), 'utf8'), box);
if (process.argv.includes('--validate-release')) {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const validators = vm.runInContext('({parseRemoteSetting,validateReleaseSnapshot})', box);
  const snapshot = { system: {}, game_play: {} };
  for (const row of input.settings) {
    if (!snapshot[row.module]) throw Error('Unexpected remote config module');
    snapshot[row.module][row.key] = validators.parseRemoteSetting(row.value_type, row.value);
  }
  const itemIds = new Set(input.item_ids);
  const nk = { sqlQuery(query, params) {
    if (query !== 'SELECT id FROM game_items WHERE id IN (SELECT jsonb_array_elements_text($1::JSONB))') throw Error('Unexpected release-validation query');
    return JSON.parse(params[0]).filter(id => itemIds.has(id)).map(id => ({ id }));
  } };
  const invalid = validators.validateReleaseSnapshot(nk, snapshot);
  process.stdout.write(JSON.stringify({ valid: invalid === null, error: invalid ? JSON.parse(invalid).message : null }));
  process.exit(invalid ? 1 : 0);
}
const api = vm.runInContext('({seedInitialBundleError,seedBootstrapDefaults,seedCompileBundle,seedBindSql,SEED_AUTHORITY_TABLES,SEED_EXISTING_DATA_TABLES})', box);
const bundle = JSON.parse(fs.readFileSync(0, 'utf8'));
const invalid = api.seedInitialBundleError(bundle);
if (invalid) throw Error('Invalid complete bundle: ' + invalid);
const commands = [];
const queryShapes = new Set();
const nk = {
  sqlExec(query, params = []) { commands.push(params.length ? api.seedBindSql(query, params) : query); },
  sqlQuery(query) {
    // The Python transaction independently requires all these sources to be empty.
    if (!/^SELECT\b/i.test(query.trim())) throw Error('Unexpected non-read compiler query');
    queryShapes.add(query);
    return [];
  },
};
const logger = { info() {}, warn() {}, error() {} };
api.seedBootstrapDefaults(nk);
const result = JSON.parse(api.seedCompileBundle({ env: {} }, logger, nk, bundle));
if (result.success !== true) throw Error('Catalog compiler rejected bundle: ' + String(result.table || '') + ' ' + String(result.error || 'unknown'));
process.stdout.write(JSON.stringify({
  commands, results: result.results, authority: api.SEED_AUTHORITY_TABLES,
  existing: api.SEED_EXISTING_DATA_TABLES, query_shapes: [...queryShapes],
}));
