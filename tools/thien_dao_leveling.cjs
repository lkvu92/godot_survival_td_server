const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'data/progression.json');
const targetPath = path.join(root, 'data/thien_dao.json');
const sourceBytes = fs.readFileSync(sourcePath);
const source = JSON.parse(sourceBytes.toString('utf8')).persistent_leveling;
const config = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
assert.equal(source.max_user_level, 99);
assert.equal(source.max_hero_level, 99);

function extension(kind) {
  const values = source[`${kind}_exp_required`];
  assert.equal(values.length, 99);
  assert.equal(values[98], 0);
  const second = values[97] - 2 * values[96] + values[95];
  for (let i = 87; i <= 97; i++)
    assert.equal(values[i] - 2 * values[i - 1] + values[i - 2], second,
      `${kind} curve must have a stable late-game second difference`);
  const result = [];
  let previous = values[97];
  let difference = values[97] - values[96];
  for (let level = 99; level < 200; level++) {
    difference += second;
    previous += difference;
    assert.ok(Number.isSafeInteger(previous) && previous > 0);
    result.push(previous);
  }
  result.push(0); // Level 200 is the terminal row.
  assert.equal(values.slice(0, 98).concat(result).length, 200);
  return { second_difference: second, exp_required_99_to_200: result };
}

const reference = {
  version: 1,
  source: 'server/data/progression.json',
  source_sha256: crypto.createHash('sha256').update(sourceBytes).digest('hex'),
  from_level: 99,
  max_level: 200,
  user: extension('user'),
  hero: extension('hero'),
};
if (process.argv.includes('--write')) {
  config.post_pass_leveling = reference;
  fs.writeFileSync(targetPath, JSON.stringify(config, null, 2) + '\n');
  console.log('Wrote frozen C308 level 99-200 reference');
} else {
  assert.deepEqual(config.post_pass_leveling, reference);
  console.log('PASS C308 level curve: unchanged 1-98, quadratic 99-199, terminal 200');
}
