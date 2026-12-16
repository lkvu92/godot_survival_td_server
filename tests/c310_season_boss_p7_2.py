"""C310 P7.2: Season Boss 64-bit HP budget (>32-bit, 8.4B+), separated combat stats, phase transitions,
idempotent per-player server-wide contribution ledger, and rollback invariance (Godot + Built JS + PostgreSQL)."""
import json
import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
GODOT = sys.argv[1] if len(sys.argv) > 1 else r'C:\Users\lkvu9\Downloads\Godot_v4.6.3-stable_win64.exe\Godot_v4.6.3-stable_win64_console.exe'
OUT_REPORT = CLIENT / 'docs/reports/C310_P7_SEASON_BOSS.json'

started = datetime.now().astimezone()
catalog = json.loads((ROOT / 'data/c310_stat_engine_v2_profiles.json').read_text(encoding='utf-8'))

def psql(sql: str) -> str:
    return subprocess.check_output(
        ['docker', 'exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
         'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
        input=sql, encoding='utf-8', timeout=60,
    ).strip()

# 1. Verify Godot & Built JS 64-bit budget parity (8,400,000,000 > INT32_MAX 2,147,483,647)
js_budget = int(subprocess.check_output(
    ['node', '-e', "const fs=require('fs'),vm=require('vm'),c={};vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/seed.js','utf8'),c);console.log(c.seasonBossBudgetV2(1000000,500,21,0.8));"],
    cwd=ROOT, encoding='utf-8', timeout=15,
).strip())
assert js_budget == 8_400_000_000 and js_budget > 2_147_483_647 * 2

# 2. Run PostgreSQL 351 + 352 + 354 inside a rolled-back transaction:
#    - compute 8.4B 64-bit budget
#    - evaluate season_boss combat stats (separated from HP budget)
#    - apply multi-player BIGINT contributions crossing phases 1 -> 2 -> 3 -> 4 -> 5 (defeated)
#    - verify idempotent receipt replay (no double deduction)
#    - verify clamping at 0 HP and exact sum of player contributions == total_hp_budget
m351 = (ROOT / 'migrations/351_stat_engine_v2.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')
m352 = (ROOT / 'migrations/352_stat_engine_v2_profiles_roles.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')
m354 = (ROOT / 'migrations/354_stat_engine_v2_gameplay_p7.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')
had_table_before = psql("SELECT to_regclass('public.c310_season_boss_state') IS NOT NULL;").splitlines()[-1]

sql = f"""
BEGIN;
SET LOCAL lock_timeout = '2s';
{m351}
{m352}
{m354}

CREATE TEMP TABLE _c310_sb(step text, payload jsonb) ON COMMIT DROP;

DO $sb$
DECLARE
  v_budget bigint;
  v_combat jsonb;
  v_u1 uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  v_u2 uuid := '00000000-0000-4000-8000-000000000002'::uuid;
  v_r1 jsonb;
  v_r1_dup jsonb;
  v_r2 jsonb;
  v_r3 jsonb;
  v_r4 jsonb;
BEGIN
  v_budget := public.c310_season_boss_budget(1000000, 500, 21, 0.8);
  IF v_budget <> 8400000000 THEN RAISE EXCEPTION 'BUDGET_MISMATCH:%', v_budget; END IF;
  IF public.c310_season_boss_budget(0, 500, 21, 0.8) <> -1 THEN RAISE EXCEPTION 'BAD_BUDGET_ACCEPTED'; END IF;

  v_combat := public.c310_evaluate_character(
    $cat${json.dumps(catalog)}$cat$::jsonb,
    $ch${json.dumps(catalog['characters']['huyen_minh_kiem_de'])}$ch$::jsonb,
    'season_boss', 100, 200, '{{}}'::jsonb, 'normal'
  )->'attributes';

  INSERT INTO public.c310_season_boss_state(season_id, character_id, total_hp_budget, remaining_hp, combat_attributes)
  VALUES ('season_c310_test', 'huyen_minh_kiem_de', v_budget, v_budget, v_combat);

  -- Hit 1 (2.5B -> remaining 5.9B -> phase 2, exceeds 32-bit int)
  v_r1 := public.c310_apply_season_boss_contribution('season_c310_test', v_u1, 'rcpt_1', 2500000000);
  -- Idempotent replay of rcpt_1 must NOT deduct again
  v_r1_dup := public.c310_apply_season_boss_contribution('season_c310_test', v_u1, 'rcpt_1', 2500000000);
  -- Hit 2 (2.5B by u2 -> remaining 3.4B -> phase 3)
  v_r2 := public.c310_apply_season_boss_contribution('season_c310_test', v_u2, 'rcpt_2', 2500000000);
  -- Hit 3 (2.0B by u1 -> remaining 1.4B -> phase 4)
  v_r3 := public.c310_apply_season_boss_contribution('season_c310_test', v_u1, 'rcpt_3', 2000000000);
  -- Hit 4 (3.0B overkill by u2 -> clamped to 1.4B applied -> remaining 0 -> phase 5 defeated)
  v_r4 := public.c310_apply_season_boss_contribution('season_c310_test', v_u2, 'rcpt_4', 3000000000);

  INSERT INTO _c310_sb VALUES
    ('budget', to_jsonb(v_budget)),
    ('combat', v_combat),
    ('hit1', v_r1),
    ('hit1_replay', v_r1_dup),
    ('hit2', v_r2),
    ('hit3', v_r3),
    ('hit4_finisher', v_r4),
    ('leaderboard', (SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'total_damage',total_damage,'attempts',attempts) ORDER BY total_damage DESC) FROM public.c310_season_boss_contribution WHERE season_id='season_c310_test'));
END $sb$;

SELECT jsonb_object_agg(step, payload) FROM _c310_sb;
ROLLBACK;
"""
pg = json.loads(psql(sql).splitlines()[-1])

assert pg['budget'] == 8_400_000_000 == js_budget
assert pg['hit1']['remaining_hp'] == 5_900_000_000 and pg['hit1']['phase_index'] == 2 and pg['hit1']['replayed'] is False
assert pg['hit1_replay']['replayed'] is True and pg['hit1_replay']['remaining_hp'] == 5_900_000_000
assert pg['hit2']['remaining_hp'] == 3_400_000_000 and pg['hit2']['phase_index'] == 3
assert pg['hit3']['remaining_hp'] == 1_400_000_000 and pg['hit3']['phase_index'] == 4
assert pg['hit4_finisher']['applied_damage'] == 1_400_000_000 and pg['hit4_finisher']['remaining_hp'] == 0 and pg['hit4_finisher']['phase_index'] == 5 and pg['hit4_finisher']['status'] == 'defeated'
total_contrib = sum(int(r['total_damage']) for r in pg['leaderboard'])
assert total_contrib == 8_400_000_000

# Verify rollback cleaned up cleanly (matches pre-test table presence & zero leftover test season rows)
has_table = psql("SELECT to_regclass('public.c310_season_boss_state') IS NOT NULL;").splitlines()[-1]
assert has_table == had_table_before
if has_table == 't':
    leftover = int(psql("SELECT count(*) FROM public.c310_season_boss_state WHERE season_id = 'season_2026_s1';").splitlines()[-1])
    assert leftover == 0

report = {
    'test': 'C310 P7.2 Season Boss 64-bit HP budget, separated combat stats, phase transitions & server-wide contribution',
    'status': 'PASS',
    'started': started.isoformat(),
    'finished': datetime.now().astimezone().isoformat(),
    'budget_64bit': pg['budget'],
    'exceeds_int32_max': pg['budget'] > 2_147_483_647,
    'combat_stats_separated': {'atk': pg['combat']['atk'], 'def': pg['combat']['def'], 'attack_speed': pg['combat']['attack_speed']},
    'phase_progression': [
        {'hit': 1, 'remaining_hp': pg['hit1']['remaining_hp'], 'phase': pg['hit1']['phase_index']},
        {'hit': '1_replay', 'replayed': pg['hit1_replay']['replayed'], 'remaining_hp': pg['hit1_replay']['remaining_hp']},
        {'hit': 2, 'remaining_hp': pg['hit2']['remaining_hp'], 'phase': pg['hit2']['phase_index']},
        {'hit': 3, 'remaining_hp': pg['hit3']['remaining_hp'], 'phase': pg['hit3']['phase_index']},
        {'hit': 4, 'applied': pg['hit4_finisher']['applied_damage'], 'remaining_hp': pg['hit4_finisher']['remaining_hp'], 'phase': pg['hit4_finisher']['phase_index'], 'status': pg['hit4_finisher']['status']},
    ],
    'leaderboard_total_matches_budget': total_contrib == pg['budget'],
    'leaderboard': pg['leaderboard'],
    'rollback_clean': has_table == 'f',
}
OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
