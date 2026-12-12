const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const godot = process.env.GODOT_BIN;
if (!godot) throw Error('Set GODOT_BIN to the Godot console binary for the C308 soak verifier');
const reportPath = path.join(root, 'output/c308-soak-report.json');
try {
  const output = execFileSync(godot, ['--headless', '--path', path.join(root, 'client'),
    '--scene', 'res://tests/TestThienDaoCombat.tscn', '--quit-after', '7200'],
  { encoding: 'utf8', timeout: 120000, env: { ...process.env, C308_REPORT_PATH: reportPath } });
  assert.match(output, /C308_THIEN_DAO_COMBAT_OK/);
  const data = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const bytes = Buffer.byteLength(JSON.stringify(data.report));
  assert.ok(bytes <= 16384, `report bytes ${bytes}`);
  const code = fs.readFileSync(path.join(root, 'server/nakama/data/modules/build/server_context.js'), 'utf8');
  const context = vm.createContext({ parseJsonb: (value) => value });
  vm.runInContext(code, context);
  const verify = vm.runInContext('verifyThienDaoFinishReport', context);
  assert.equal(data.report.schema_version, 4);
  const fight = { fight_id: data.fight_id, snapshot: data.snapshot,
    server_elapsed_ms: data.report.elapsed_ms + 1000 };
  const verdict = verify(fight, data.report);
  assert.equal(verdict.verdict, 'accepted', JSON.stringify(verdict));
  assert.equal(verdict.validatedDamage, data.report.claimed_damage);
  const tooFast = verify({ ...fight, server_elapsed_ms: 1000 }, data.report);
  assert.deepEqual(Array.from(tooFast.reasonCodes), ['ENVELOPE_TIME_EXCEEDED']);
  const inflated = { ...data.report, claimed_damage: data.report.claimed_damage * 100,
    boss_hp_end: data.report.boss_hp_end - data.report.claimed_damage * 99,
    damage_buckets: data.report.damage_buckets.map((bucket) =>
      [bucket[0], bucket[1], bucket[2], bucket[3] * 100]) };
  const inflatedVerdict = verify(fight, inflated);
  assert.notEqual(inflatedVerdict.verdict, 'accepted');
  assert.equal(inflatedVerdict.validatedDamage, 0);
  const invalidTotal = verify(fight, { ...data.report, claimed_damage: data.report.claimed_damage + 1 });
  assert.deepEqual(Array.from(invalidTotal.reasonCodes), ['ENVELOPE_HP_MISMATCH']);
  console.log(`PASS C308 180s compact Godot report -> Nakama envelope: ${bytes} bytes, ${data.report.basic_attacks} basic attacks`);
} finally {
  if (fs.existsSync(reportPath) && process.env.C308_KEEP_REPORT !== '1') fs.unlinkSync(reportPath);
}
