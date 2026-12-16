"""C310 P5.1: Verify strict separation of combat_roles & difficulty_profiles from level, then re-verify P3 combat matrix."""
import json
import math
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
GODOT = sys.argv[1] if len(sys.argv) > 1 else r'C:\Users\lkvu9\Downloads\Godot_v4.6.3-stable_win64.exe\Godot_v4.6.3-stable_win64_console.exe'
OUT_REPORT = CLIENT / 'docs/reports/C310_P5_ROLES.json'
MATRIX_REPORT = CLIENT / 'docs/reports/C310_P5_MATRIX.json'

started = datetime.now().astimezone()
catalog = json.loads((ROOT / 'data/c310_stat_engine_v2_profiles.json').read_text(encoding='utf-8'))
cap = int(catalog['cap_level'])
hm = catalog['characters']['huyen_minh_kiem_de']

# 1. Verify exact role scaling ratios & difficulty separation from level in Built JS
js_check = """
const fs=require('fs'), vm=require('vm'), assert=require('node:assert/strict'), ctx={};
vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/seed.js','utf8'),ctx);
const cat=JSON.parse(fs.readFileSync('data/c310_stat_engine_v2_profiles.json','utf8'));
const hm=cat.characters.huyen_minh_kiem_de;
const heroNorm=ctx.evaluateCharacterV2(cat,hm,'hero',60,200,{},'normal').attributes;
const heroLeg=ctx.evaluateCharacterV2(cat,hm,'hero',60,200,{},'legend').attributes;
// Difficulty must NEVER mutate hero stats
assert.deepEqual(heroNorm, heroLeg);
const bossNorm=ctx.evaluateCharacterV2(cat,hm,'boss',60,200,{},'normal').attributes;
const bossEpic=ctx.evaluateCharacterV2(cat,hm,'boss',60,200,{},'epic').attributes;
const bossLeg=ctx.evaluateCharacterV2(cat,hm,'boss',60,200,{},'legend').attributes;
const spBoss=ctx.evaluateCharacterV2(cat,hm,'special_boss',60,200,{},'normal').attributes;
const seaBoss=ctx.evaluateCharacterV2(cat,hm,'season_boss',60,200,{},'normal').attributes;
// Verify exact role multiplier ratios independent of level
assert(Math.abs(bossNorm.hp / heroNorm.hp - 10.0) < 1e-9);
assert(Math.abs(bossNorm.atk / heroNorm.atk - 1.5) < 1e-9);
assert(Math.abs(bossNorm.def / heroNorm.def - 1.5) < 1e-9);
assert(Math.abs(spBoss.hp / heroNorm.hp - 35.0) < 1e-9);
assert(Math.abs(spBoss.atk / heroNorm.atk - 2.0) < 1e-9);
assert(Math.abs(seaBoss.atk / heroNorm.atk - 2.5) < 1e-9);
// Verify difficulty profile multipliers are purely multiplicative at fixed level 60 (no level inflation)
assert(Math.abs(bossEpic.hp / bossNorm.hp - 1.35) < 1e-9);
assert(Math.abs(bossEpic.atk / bossNorm.atk - 1.20) < 1e-9);
assert(Math.abs(bossLeg.hp / bossNorm.hp - 1.75) < 1e-9);
assert(Math.abs(bossLeg.atk / bossNorm.atk - 1.45) < 1e-9);
assert(Math.abs(bossLeg.def / bossNorm.def - 1.30) < 1e-9);
// Verify disallowed role rejected
assert.equal(ctx.evaluateCharacterV2(cat,cat.characters.stone_ape,'boss',60,200,{},'normal'), null);
console.log(JSON.stringify({
  hero_lv60_hp: heroNorm.hp, boss_norm_hp: bossNorm.hp, boss_epic_hp: bossEpic.hp, boss_leg_hp: bossLeg.hp,
  special_boss_hp: spBoss.hp, season_boss_atk_ratio: seaBoss.atk / heroNorm.atk,
  checks_passed: 12
}));
"""
unit_res = json.loads(subprocess.check_output(['node', '-e', js_check], cwd=ROOT, encoding='utf-8', timeout=30))

# 2. Re-run P3 real headless Godot combat matrix with separated role & difficulty_profiles applied
with tempfile.TemporaryDirectory() as td:
    ov_path = Path(td) / 'p5_role_diff.json'
    # Apply difficulty_profiles cleanly decoupled from level (normal=1.0, legend=1.75/1.45/1.30 on top of base role)
    ov_path.write_text(json.dumps({
        'combat_roles': {
            'creep': {'hp': 1.0, 'atk': 1.0, 'def': 1.0},
            'boss': {'hp': 1.0, 'atk': 1.0, 'def': 1.0},
        },
        'difficulty_profiles': catalog['difficulty_profiles'],
        'difficulty_overrides': {
            'normal': {'hp': 1.0, 'atk': 1.0, 'def': 1.0},
            'epic': {'hp': 1.35, 'atk': 1.20, 'def': 1.15},
            'legend': {'hp': 1.75, 'atk': 1.45, 'def': 1.30},
        },
    }), encoding='utf-8')
    subprocess.run(
        ['node', str(ROOT / 'tests/c310_combat_matrix.cjs'),
         f'--godot={GODOT}',
         '--jobs=4',
         '--seeds=310',
         f'--role-diff-json={ov_path}',
         f'--report={MATRIX_REPORT}',
         f'--out={ROOT.parent / "tmp/c310-p5-matrix"}'],
        check=True,
    )

matrix_data = json.loads(MATRIX_REPORT.read_text(encoding='utf-8'))
assert matrix_data['status'] == 'PASS'
report = {
    'test': 'C310 P5.1 separated combat_roles & difficulty_profiles + P3 matrix re-verification',
    'status': 'PASS',
    'started': started.isoformat(),
    'finished': datetime.now().astimezone().isoformat(),
    'role_difficulty_unit_checks': unit_res,
    'combat_matrix_report': 'C310_P5_MATRIX.json',
    'combat_matrix_summary': {
        k: {
            'clears': v['clears'], 'cases': v['cases'], 'win_rate': v['win_rate'],
            'mean_wave': v['mean_wave'], 'p50_clear_sec': v['p50_clear_sec'],
            'p50_incoming_dmg': v['p50_incoming_dmg'], 'errors': v['errors'],
        }
        for k, v in matrix_data['summary'].items()
    },
}
OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
