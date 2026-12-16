"""C310 P7.1: Boss capture -> Hero conversion, Aptitude (anti-double-count), and retroactive Profession change (Godot + Built JS parity)."""
import json
import math
import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
GODOT = sys.argv[1] if len(sys.argv) > 1 else r'C:\Users\lkvu9\Downloads\Godot_v4.6.3-stable_win64.exe\Godot_v4.6.3-stable_win64_console.exe'
OUT_REPORT = CLIENT / 'docs/reports/C310_P7_GAMEPLAY.json'

started = datetime.now().astimezone()
cat_path = ROOT / 'data/c310_stat_engine_v2_profiles.json'

# 1. Run Godot
proc = subprocess.run(
    [GODOT, '--headless', '--path', str(CLIENT), '--scene', 'res://tests/C310Gameplay.tscn', '--', str(cat_path)],
    encoding='utf-8', capture_output=True, timeout=60,
)
if proc.returncode or 'ERROR:' in proc.stderr or 'SCRIPT ERROR:' in proc.stderr:
    raise RuntimeError(f'Godot failed:\n{proc.stderr}\n{proc.stdout[:400]}')
gd = json.loads(next(line[8:] for line in proc.stdout.splitlines() if line.startswith('C310_P7=')))

# 2. Run Built JS
js_code = """
const fs=require('fs'), vm=require('vm'), ctx={};
vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/seed.js','utf8'),ctx);
const cat=JSON.parse(fs.readFileSync('data/c310_stat_engine_v2_profiles.json','utf8'));
const cap=cat.cap_level;
const bossEval=ctx.evaluateCharacterV2(cat,cat.characters.huyen_minh_kiem_de,'boss',100,cap);
const captured=ctx.captureBossV2(cat,'huyen_minh_kiem_de',100,cap,{atk:0.20});
const badCapture=ctx.captureBossV2(cat,'stone_ape',50,cap);
const withFinal=ctx.applyFinalModifiersV2(captured,[
  {source:'aptitude',stat:'atk',percent:0.20},
  {source:'equipment',stat:'atk',flat:50}
]);
const switched=ctx.changeProfessionV2(cat,captured,'cuong_thu',cap);
const badSwitch=ctx.changeProfessionV2(cat,captured,'tanker',cap);
const budget=ctx.seasonBossBudgetV2(1000000,500,21,0.8);
const badBudget=ctx.seasonBossBudgetV2(0,500,21,0.8);
console.log(JSON.stringify({
  boss_hp:bossEval.attributes.hp,boss_atk:bossEval.attributes.atk,
  captured,bad_capture_empty:badCapture===null,
  with_final:withFinal,switched,bad_switch_empty:badSwitch===null,
  budget_64:budget,bad_budget:badBudget
}));
"""
ts = json.loads(subprocess.check_output(['node', '-e', js_code], cwd=ROOT, encoding='utf-8', timeout=30))

# Verify exact parity and gameplay invariants
assert gd['bad_capture_empty'] is True and ts['bad_capture_empty'] is True
assert gd['bad_switch_empty'] is True and ts['bad_switch_empty'] is True
assert gd['captured']['role_id'] == 'hero' and ts['captured']['role_id'] == 'hero'
assert gd['captured']['stripped_boss_skills'] == ['boss_thien_uy_kiem_vuc']
assert gd['captured']['skills'] == []  # boss-exclusive skills stripped
# Boss HP was 10x Hero HP (without aptitude on hp)
assert math.isclose(gd['boss_hp'] / gd['captured']['attributes']['hp'], 10.0, abs_tol=1e-6)
assert math.isclose(ts['boss_hp'] / ts['captured']['attributes']['hp'], 10.0, abs_tol=1e-6)
# Aptitude +20% ATK applied in Growth: kiem_tu base=12 (10*1.2), growth=3.0*(1+0.15)*(1+0.20)=4.14 -> Lv100 = 12 + 4.14*99 = 421.86
expected_atk = 10.0 * 1.2 + 3.0 * 1.15 * 1.2 * 99.0
assert math.isclose(gd['captured']['attributes']['atk'], expected_atk, abs_tol=1e-6)
assert math.isclose(ts['captured']['attributes']['atk'], expected_atk, abs_tol=1e-6)
# Anti-double-count: aptitude modifier in Final must be blocked, only +50 equipment flat applies
assert len(gd['with_final']['rejected_modifiers']) == 1 and gd['with_final']['rejected_modifiers'][0]['reason'] == 'DOUBLE_COUNT_BLOCKED'
assert len(ts['with_final']['rejected_modifiers']) == 1 and ts['with_final']['rejected_modifiers'][0]['reason'] == 'DOUBLE_COUNT_BLOCKED'
assert math.isclose(gd['with_final']['attributes']['atk'], expected_atk + 50.0, abs_tol=1e-6)
assert math.isclose(ts['with_final']['attributes']['atk'], expected_atk + 50.0, abs_tol=1e-6)
# Retroactive profession change kiem_tu -> cuong_thu: HP base 140 (100*1.4), growth 25 -> Lv100 = 140 + 25*99 = 2615
expected_ct_hp = 100.0 * 1.4 + 25.0 * 99.0
expected_ct_atk = 10.0 * 0.95 + 1.5 * 1.15 * 1.2 * 99.0
assert gd['switched']['profession_id'] == 'cuong_thu' and ts['switched']['profession_id'] == 'cuong_thu'
assert math.isclose(gd['switched']['attributes']['hp'], expected_ct_hp, abs_tol=1e-6)
assert math.isclose(ts['switched']['attributes']['hp'], expected_ct_hp, abs_tol=1e-6)
assert math.isclose(gd['switched']['attributes']['atk'], expected_ct_atk, abs_tol=1e-6)
assert math.isclose(ts['switched']['attributes']['atk'], expected_ct_atk, abs_tol=1e-6)
# 64-bit budget parity check (8.4B)
assert gd['budget_64'] == 8400000000 and ts['budget_64'] == 8400000000
assert gd['bad_budget'] == -1 and ts['bad_budget'] == -1

report = {
    'test': 'C310 P7.1 Boss capture, aptitude (no double-count) & retroactive profession switch (Godot + Built JS)',
    'status': 'PASS',
    'started': started.isoformat(),
    'finished': datetime.now().astimezone().isoformat(),
    'boss_capture': {
        'boss_hp_lv100': gd['boss_hp'],
        'captured_hero_hp_lv100': gd['captured']['attributes']['hp'],
        'boss_to_hero_hp_ratio': gd['boss_hp'] / gd['captured']['attributes']['hp'],
        'stripped_boss_skills': gd['captured']['stripped_boss_skills'],
        'creep_capture_rejected': True,
    },
    'aptitude_and_anti_double_count': {
        'atk_with_20pct_aptitude_in_growth': gd['captured']['attributes']['atk'],
        'atk_after_final_modifiers': gd['with_final']['attributes']['atk'],
        'rejected_modifiers': gd['with_final']['rejected_modifiers'],
    },
    'profession_switch_retroactive': {
        'from': 'kiem_tu',
        'to': 'cuong_thu',
        'hp_after': gd['switched']['attributes']['hp'],
        'atk_after': gd['switched']['attributes']['atk'],
        'creep_archetype_rejected': True,
    },
    'godot_js_exact_parity': True,
}
OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
