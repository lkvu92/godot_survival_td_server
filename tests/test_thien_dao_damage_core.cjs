const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const godot = process.env.GODOT_BIN;
if (!godot) throw Error('Set GODOT_BIN to the Godot console binary for cross-runtime C308 vectors');
const output = execFileSync(godot, ['--headless', '--path', path.join(root, 'client'),
  '--scene', 'res://tests/C308DamageCoreVectors.tscn', '--quit-after', '3600'],
  { encoding: 'utf8', timeout: 60000 });
const line = output.split(/\r?\n/).find((entry) => entry.startsWith('C308_DAMAGE_VECTORS='));
assert.ok(line, output);
const vectors = JSON.parse(line.slice('C308_DAMAGE_VECTORS='.length));
const code = fs.readFileSync(path.join(root, 'server/nakama/data/modules/build/server_context.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(code, context);
const resolve = vm.runInContext('thienDaoDamageCore', context);
const progression = JSON.parse(fs.readFileSync(path.join(root, 'server/data/progression.json'), 'utf8'));
for (const [index, entry] of vectors.entries()) {
  const actual = resolve(entry.request, entry.attacker, entry.defender, entry.attack_profile,
    entry.defense_profile, progression.element_combat, entry.mask, entry.roll);
  assert.ok(Math.abs(actual.damage - entry.expected_damage) < 1e-5,
    `damage vector ${index}: ${actual.damage} vs ${entry.expected_damage}`);
  assert.equal(actual.critical, entry.expected_critical, `critical vector ${index}`);
  assert.equal(Boolean(actual.error), entry.expected_error, `error vector ${index}`);
}
console.log(`PASS C308 independent damage core: ${vectors.length} live Godot vectors`);
