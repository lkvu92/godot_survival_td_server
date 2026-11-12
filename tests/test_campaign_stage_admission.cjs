// Read-only proof that a prepared rollout is admitted by Stage Designer in all modes.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { runtime } = require('../tools/enemy_catalog_db.cjs');
const folder = path.resolve(process.argv[2]);
const target = JSON.parse(fs.readFileSync(path.join(folder, 'target.json')));
const draft = JSON.parse(fs.readFileSync(path.join(folder, 'plan/draft.json')));
const changes = JSON.parse(fs.readFileSync(path.join(folder, 'plan/changes.json')));
const api = runtime();
const framework = api.campaignFramework(draft);
const nk = { sqlQuery(query, args) {
  if (query.includes('game_stages')) {
    const stage = target.stages.find(s => s.id === args[0]);
    return stage ? [{ ...stage, ...changes.find(c => c.id === stage.id) }] : [];
  }
  if (query.includes('game_arcs')) return target.arcs.filter(a => a.id === args[0]);
  if (query.includes('game_stage_waves')) return target.waves.filter(w => w.stage_id === args[0]);
  throw Error('Unexpected read-only planner query');
} };
assert.equal(changes.length, 70);
let resolved = 0;
for (const stage of changes) {
  const document = api.campaignDocument(nk, draft, stage.id).document;
  assert.deepEqual(Array.from(api.campaignValidate(document, framework)), [], stage.id);
  for (const difficulty of ['normal', 'epic', 'legend']) {
    const plan = api.campaignResolve(document, framework, difficulty, 269, 'read-only-fixture');
    assert.equal(plan.stage_id, stage.id);
    assert(plan.total_count > 0 && plan.total_exp >= 0);
    resolved++;
  }
}
assert.equal(resolved, 210);
console.log('PASS: 70 Stage Designer documents and 210 difficulty encounter plans; no DB writes');
