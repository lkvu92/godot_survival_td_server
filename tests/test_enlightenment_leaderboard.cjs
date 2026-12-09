'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const roots = JSON.parse(fs.readFileSync(path.join(root, 'data/spirit_roots.json'), 'utf8'));
const meridian = JSON.parse(fs.readFileSync(path.join(root, 'data/meridian.json'), 'utf8'));
const progression = JSON.parse(fs.readFileSync(path.join(root, 'data/progression.json'), 'utf8'));
const ownedNodes = Object.fromEntries(meridian.nodes.filter((node) => node.role !== 'root').slice(0, 7)
  .map((node) => [node.id, { unlocked: true }]));
const sandbox = vm.createContext({
  srCurrentRoots: () => roots,
  cpObject: (value) => value && typeof value === 'object' ? value : {},
  mrdReadBundle: () => meridian,
  mrdValidateBundle: () => '',
  mrdReadPlayerRows: () => ownedNodes,
  thanLuanConfig: () => progression.than_luan,
});
vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build/leaderboard_rpc.js'), 'utf8'), sandbox);
const score = vm.runInContext('readEnlightenmentScore', sandbox);
const rootLevels = Object.fromEntries(roots.map((root) => [root.id, 4]));
const result = score({}, '00000000-0000-0000-0000-000000000001', { elements: rootLevels, than_luan: { level: 9 } });
assert.deepEqual(JSON.parse(JSON.stringify(result)), { score: 36, spirit_roots: 20, meridian_nodes: 7, than_luan: 9 });
assert.throws(() => score({}, 'u', { elements: { ...rootLevels, metal: 999 }, than_luan: { level: 9 } }), /spirit root/);
assert.throws(() => score({}, 'u', { elements: rootLevels, than_luan: { level: 999 } }), /Than Luan/);
assert.equal(vm.runInContext('VALID_LEADERBOARD_IDS.includes("enlightenment")', sandbox), true);
console.log('PASS enlightenment score: 5 roots, 7 unlocked non-root nodes, Than Luan, invalid progress and board ID');
