/* C310 P3.2 real headless Godot combat matrix (Bare/Low Normal & Mid Legend, all 5 heroes, multi-seed, Boss included). */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { writeFixture } = require('../tools/enemy_framework_catalog.cjs');

const started = new Date();
const root = path.resolve(__dirname, '..');
const workspace = path.resolve(root, '..');
const client = path.join(workspace, 'client');
const args = process.argv.slice(2);
const getArg = (k, d) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const godot = getArg('godot', process.env.GODOT_BIN || 'C:\\Users\\lkvu9\\Downloads\\Godot_v4.6.3-stable_win64.exe\\Godot_v4.6.3-stable_win64_console.exe');
if (!fs.existsSync(godot)) throw new Error('Godot console executable not found: ' + godot);

const outDir = path.resolve(getArg('out', path.join(workspace, 'tmp/c310-p3-matrix')));
const reportPath = path.resolve(getArg('report', path.join(client, 'docs/reports/C310_P3_MATRIX.json')));
const jobs = Math.max(1, Math.min(6, Number(getArg('jobs', '4'))));
const seeds = getArg('seeds', '310,311').split(',').map(Number);
const heroLevel = Number(getArg('level', '60'));
const targetWave = Number(getArg('target-wave', '20'));
const roleDiffProfile = getArg('role-diff-json', '');
fs.mkdirSync(outDir, { recursive: true });

// Load server combat math in isolated VM
const ctx = vm.createContext({});
for (const file of ['seed', 'combat_power', 'server_context', 'meridian_rpc', 'progression_rpc']) {
  vm.runInContext(fs.readFileSync(path.join(root, 'nakama/data/modules/build', file + '.js'), 'utf8'), ctx);
}

// Read-only DB snapshot for exact 4-system Low/Mid tiers
const sql = `
BEGIN READ ONLY;
SELECT jsonb_build_object(
 'p',(SELECT value FROM game_config WHERE key='progression'),
 'heroes',(SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM game_heroes h),
 'nodes',(SELECT jsonb_agg(to_jsonb(n) ORDER BY order_index,id) FROM game_meridian_nodes n),
 'items',(SELECT jsonb_agg(to_jsonb(i)) FROM game_items i WHERE id='talisman_1' AND active),
 'roots',(SELECT jsonb_agg(to_jsonb(r)) FROM game_spirit_root_levels r));
ROLLBACK;`;
const db = JSON.parse(execFileSync('docker', ['exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
  'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'], { input: sql, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }));
const { p, nodes, heroes: dbHeroes, items, roots } = db;
const matrix = { ...p.element_combat, root_levels: {} };
for (const r of roots) {
  const entry = r.attributes.find(a => a.code === 'affinity_amplification_pct');
  (matrix.root_levels[r.root_id] ??= {})[r.level] = entry?.value || 0;
}
const meridianAt = fraction => ctx.mrdComputeStatsFromIds(db, nodes.slice(0, Math.floor(nodes.length * fraction)).map(n => n.id));
const PROFESSION_MAP = {
  hero_1: 'mage_cultivator',
  hero_2: 'ranger_cultivator',
  hero_3: 'sword_cultivator',
  hero_4: 'soul_cultivator',
  hero_5: 'guardian_cultivator'
};

function computeTierHero(hero, level, fraction) {
  const raw = ctx.cpHeroAttributes(hero, level, p);
  if (fraction <= 0) return raw;
  const equipment = ctx.cpEquipped([{
    item_id: 'talisman_1', is_equipped: true,
    level: Math.ceil(items[0].attributes.max_level * fraction), durability: 100
  }], items);
  const geared = ctx.cpApplyEquipment(raw, equipment, p.combat_power, matrix);
  const stats = ctx.mrdApplyStatsToAttributes(geared, meridianAt(fraction), matrix, p.combat_power);
  Object.assign(stats, ctx.thanLuanStats({ level, than_luan: { level: Math.ceil(fraction * p.than_luan.max_level) } }, p.than_luan));
  return stats;
}

const lanes = [
  { id: 'bare_normal', difficulty: 'normal', tier: 'Bare', fraction: 0.0 },
  { id: 'low_normal', difficulty: 'normal', tier: 'Low', fraction: 0.15 },
  { id: 'mid_legend', difficulty: 'legend', tier: 'Mid', fraction: 0.50 }
];

const roleDiffOverride = roleDiffProfile ? JSON.parse(fs.readFileSync(roleDiffProfile, 'utf8')) : null;
const dbHeroById = Object.fromEntries(dbHeroes.map(h => [h.id, h]));

for (const lane of lanes) {
  const laneDir = path.join(outDir, lane.id);
  writeFixture(laneDir, { pilot: true, levelOffset: 0 });
  const seedHeroes = JSON.parse(fs.readFileSync(path.join(laneDir, 'heroes.json'), 'utf8'));
  const patchedHeroes = seedHeroes.map(sh => {
    const dh = dbHeroById[sh.id] || sh;
    const targetStats = computeTierHero(dh, heroLevel, lane.fraction);
    // Freeze pre-computed persistent stats at heroLevel so Godot harness tests the exact Bare/Low/Mid tier
    const zeroGrowth = Object.fromEntries(Object.keys(sh.level_up_stats || {}).map(k => [k, 0]));
    return {
      ...sh,
      attributes: { ...sh.attributes, ...targetStats },
      level_up_stats: zeroGrowth,
      balance_x: [{ from_level: 1, to_level: 200, factor: 1 }]
    };
  });
  fs.writeFileSync(path.join(laneDir, 'heroes.json'), JSON.stringify(patchedHeroes, null, 2));
  if (roleDiffOverride) {
    const progFile = path.join(laneDir, 'progression.json');
    const prog = JSON.parse(fs.readFileSync(progFile, 'utf8'));
    if (roleDiffOverride.combat_roles) prog.combat_roles = roleDiffOverride.combat_roles;
    if (roleDiffOverride.difficulty_profiles) prog.difficulty_profiles = roleDiffOverride.difficulty_profiles;
    if (roleDiffOverride.difficulty_overrides?.[lane.difficulty]) {
      const ov = roleDiffOverride.difficulty_overrides[lane.difficulty];
      for (const sp of Object.values(prog.enemy_framework.species)) {
        const isBoss = sp.role === 'boss';
        const rm = roleDiffOverride.combat_roles?.[isBoss ? 'boss' : 'creep'] || { hp: 1, atk: 1, def: 1 };
        for (const stat of ['hp', 'atk', 'def']) {
          const mul = Number(ov[stat] ?? 1) * Number(rm[stat] ?? 1);
          sp.base_attributes[stat] = Number(sp.base_attributes[stat] || 0) * mul;
          sp.growth_per_level[stat] = Number(sp.growth_per_level[stat] || 0) * mul;
        }
      }
    }
    fs.writeFileSync(progFile, JSON.stringify(prog, null, 2));
  }
}

const heroIds = ['hero_1', 'hero_2', 'hero_3', 'hero_4', 'hero_5'];
const cases = lanes.flatMap(lane => heroIds.flatMap(hero => seeds.map(seed => ({ lane, hero, seed }))));
const results = [];
let cursor = 0;

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return Math.round(sorted[idx] * 1000) / 1000;
}
const round4 = n => Math.round(n * 10000) / 10000;

async function worker() {
  while (cursor < cases.length) {
    const item = cases[cursor++];
    const key = `${item.lane.id}_${item.hero}_${item.seed}`;
    const outFile = path.join(outDir, key + '.json');
    if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
    const params = [
      '--headless', '--fixed-fps', '60', '--path', client,
      '--scene', 'res://tests/CampaignRecommendationHarness.tscn',
      '--quit-after', '200000', '--',
      `--data=${path.join(outDir, item.lane.id)}`,
      '--stage=stage_c239_pilot',
      `--difficulty=${item.lane.difficulty}`,
      `--hero=${item.hero}`,
      `--level=${heroLevel}`,
      `--target-wave=${targetWave}`,
      `--seed=${item.seed}`,
      '--mortal=true',
      '--movement=kite',
      '--require-max-skills=false',
      '--guarantee-skills=false',
      '--native-elements=true',
      '--speed=16',
      '--timeout=1800',
      `--output=${outFile}`
    ];
    const t0 = Date.now();
    const row = await new Promise(resolve => {
      let log = '';
      let timedOut = false;
      const child = spawn(godot, params, { windowsHide: true });
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 180000);
      child.stdout.on('data', b => { log += b; });
      child.stderr.on('data', b => { log += b; });
      child.on('error', err => { clearTimeout(timer); resolve({ status: 'ERROR', reason: err.message }); });
      child.on('close', code => {
        clearTimeout(timer);
        let data = { status: 'ERROR', reason: 'no_result' };
        try { if (fs.existsSync(outFile)) data = JSON.parse(fs.readFileSync(outFile, 'utf8')); }
        catch (err) { data = { status: 'ERROR', reason: err.message }; }
        resolve({ ...data, process_exit: code, wall_ms: Date.now() - t0, timed_out: timedOut, runtime_errors: /SCRIPT ERROR:|ERROR:/.test(log) });
      });
    });
    results.push({
      lane: item.lane.id,
      difficulty: item.lane.difficulty,
      tier: item.lane.tier,
      hero: item.hero,
      profession: PROFESSION_MAP[item.hero],
      seed: item.seed,
      status: row.status,
      reason: row.reason,
      current_wave: Number(row.current_wave || 0),
      elapsed_game_seconds: round4(Number(row.elapsed_game_seconds || 0)),
      incoming_total_damage: round4(Number(row.incoming_total_damage || 0)),
      boss_reached: Boolean(row.boss_timing && Object.keys(row.boss_timing).length > 0) || Number(row.current_wave || 0) >= 10,
      wall_ms: row.wall_ms,
      runtime_errors: Boolean(row.runtime_errors || row.timed_out || row.status === 'ERROR')
    });
  }
}

(async () => {
  await Promise.all(Array.from({ length: jobs }, worker));
  results.sort((a, b) => `${a.lane}:${a.hero}:${a.seed}`.localeCompare(`${b.lane}:${b.hero}:${b.seed}`));
  const laneSummary = {};
  for (const lane of lanes) {
    const rows = results.filter(r => r.lane === lane.id);
    const clears = rows.filter(r => r.status === 'PASS').length;
    const deaths = rows.filter(r => r.reason === 'hero_died').length;
    const errors = rows.filter(r => r.runtime_errors || !['pass', 'hero_died', 'timeout'].includes(r.reason)).length;
    const clearTimes = rows.filter(r => r.status === 'PASS').map(r => r.elapsed_game_seconds);
    const incoming = rows.map(r => r.incoming_total_damage);
    const byProfession = {};
    for (const h of heroIds) {
      const hRows = rows.filter(r => r.hero === h);
      byProfession[PROFESSION_MAP[h]] = {
        hero: h,
        win_rate: round4(hRows.filter(r => r.status === 'PASS').length / Math.max(hRows.length, 1)),
        p50_game_sec: percentile(hRows.map(r => r.elapsed_game_seconds), 0.5),
        p95_game_sec: percentile(hRows.map(r => r.elapsed_game_seconds), 0.95),
        p50_incoming_dmg: percentile(hRows.map(r => r.incoming_total_damage), 0.5),
        mean_wave: round4(hRows.reduce((s, r) => s + r.current_wave, 0) / Math.max(hRows.length, 1))
      };
    }
    const winRate = clears / Math.max(rows.length, 1);
    const p50Time = percentile(clearTimes.length ? clearTimes : rows.map(r => r.elapsed_game_seconds), 0.5);
    // Back-calculate target HP/ATK/DEF multiplier adjustments toward 75-90% clear window (~180s clear target)
    const targetSec = lane.difficulty === 'legend' ? 210 : 180;
    const inferredHpMul = p50Time > 0 ? round4(Math.max(0.5, Math.min(2.5, targetSec / p50Time))) : 1.0;
    const inferredAtkMul = winRate >= 0.95 ? 1.15 : winRate < 0.6 ? 0.85 : 1.0;
    const inferredDefMul = round4(Math.sqrt(inferredHpMul));
    laneSummary[lane.id] = {
      difficulty: lane.difficulty,
      tier: lane.tier,
      cases: rows.length,
      clears,
      deaths,
      errors,
      win_rate: round4(winRate),
      mean_wave: round4(rows.reduce((s, r) => s + r.current_wave, 0) / Math.max(rows.length, 1)),
      p50_clear_sec: p50Time,
      p95_clear_sec: percentile(clearTimes.length ? clearTimes : rows.map(r => r.elapsed_game_seconds), 0.95),
      p50_incoming_dmg: percentile(incoming, 0.5),
      p95_incoming_dmg: percentile(incoming, 0.95),
      inferred_factors: { hp_mul: inferredHpMul, atk_mul: inferredAtkMul, def_mul: inferredDefMul },
      by_profession: byProfession
    };
  }
  const totalErrors = Object.values(laneSummary).reduce((s, x) => s + x.errors, 0);
  const approvedTolerance = {
    v1_to_v2_stat_drift_max_pct: 5.0,
    monotonic_level_growth_required: true,
    cross_runtime_parity_abs_tol: 1e-8,
    def_formula: '100/(100+DEF)',
    normal_target_band: 'Bare+Low win_rate >= 0.60',
    legend_target_band: 'Bare+Mid win_rate >= 0.60'
  };
  const report = {
    test: roleDiffProfile ? 'C310 P5.1 combat matrix re-verification with separated roles & difficulty' : 'C310 P3.2 headless real combat matrix',
    status: totalErrors === 0 && results.length === cases.length ? 'PASS' : 'FAIL',
    started: started.toISOString(),
    finished: new Date().toISOString(),
    config: { stage: 'stage_c239_pilot', target_wave: targetWave, hero_level: heroLevel, seeds, heroes: heroIds, mortal: true, movement: 'kite', native_elements: true, role_diff_override: Boolean(roleDiffOverride) },
    approved_tolerance: approvedTolerance,
    summary: laneSummary,
    results
  };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({ status: report.status, cases: results.length, totalErrors, summary: Object.fromEntries(Object.entries(laneSummary).map(([k, v]) => [k, { clears: v.clears, cases: v.cases, win_rate: v.win_rate, mean_wave: v.mean_wave, p50_clear_sec: v.p50_clear_sec, inferred_factors: v.inferred_factors }])) }, null, 2));
  assert.equal(report.status, 'PASS');
})();
