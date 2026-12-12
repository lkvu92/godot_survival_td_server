const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const base = JSON.parse(fs.readFileSync(path.join(root, 'data/progression.json'), 'utf8')).persistent_leveling;
const config = JSON.parse(fs.readFileSync(path.join(root, 'data/thien_dao.json'), 'utf8'));
let scope = { serverId: 's001', generation: 1 };
const context = vm.createContext({
  characterContext: () => scope,
  thienDaoRules: () => config,
});
vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build/progression_rpc.js'), 'utf8'), context);
const overlay = vm.runInContext('thienDaoLevelingOverlay', context);
const nk = (cap) => ({ sqlQuery: () => [{ level_cap: cap }] });

const before = overlay(nk(99), base);
assert.equal(before.max_user_level, 99);
assert.equal(before.user_exp_required[98], 0);
const after = overlay(nk(200), base);
assert.equal(after.max_user_level, 200);
assert.equal(after.max_hero_level, 200);
assert.equal(after.user_exp_required.length, 200);
assert.equal(after.hero_exp_required.length, 200);
assert.deepEqual(Array.from(after.user_exp_required.slice(0, 98)), base.user_exp_required.slice(0, 98));
assert.equal(after.user_exp_required[98], 58247971);
assert.equal(after.hero_exp_required[98], 11649644);
assert.equal(after.user_exp_required[199], 0);
assert.equal(after.hero_exp_required[199], 0);
scope = null;
assert.equal(overlay(nk(200), base).max_user_level, 99);
console.log('PASS C308 leveling: server cap 99/200, existing curve unchanged, no unscoped unlock');
