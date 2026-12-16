"""C310 P2.7 + Live Cutover: Atomic coordinated V2 cutover (history provenance -> migrations 351..355 ->
V2 speed + V2 species + V2 heroes + V2 thien_dao + V2 tribulation + enemy_catalog sync ->
full readback verification -> clean rollback in rehearsal mode, or COMMIT with --apply)."""
import hashlib
import json
import subprocess
import sys
from copy import deepcopy
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
sys.path.insert(0, str(ROOT / 'tools'))
import c310_catalog

OUT_REPORT = CLIENT / 'docs/reports/C310_P2_CUTOVER.json'
APPLY = '--apply' in sys.argv

started = datetime.now().astimezone()


def psql(sql: str) -> str:
    return subprocess.check_output(
        ['docker', 'exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
         'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
        input=sql, encoding='utf-8', timeout=60,
    ).strip()


# 1. Capture pre-cutover backup digest (read-only)
snap_sql = """
BEGIN READ ONLY;
SELECT jsonb_build_object(
  'progression', (SELECT value FROM game_config WHERE key='progression'),
  'heroes', (SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM game_heroes h),
  'thien_dao', (SELECT payload FROM game_content_configs WHERE id='thien_dao'),
  'tribulation', (SELECT payload FROM game_content_configs WHERE id='tribulation'),
  'match_count', (SELECT count(*) FROM log_economy.match_session),
  'v1_match_count', (
    CASE WHEN EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='log_economy' AND table_name='match_session' AND column_name='formula_version')
         THEN (SELECT count(*) FROM log_economy.match_session WHERE COALESCE(formula_version, 1) = 1)
         ELSE (SELECT count(*) FROM log_economy.match_session) END
  ),
  'td_count', (SELECT count(*) FROM log_economy.thien_dao_fight),
  'has_enemy_catalog', (to_regclass('public.enemy_catalog') IS NOT NULL)
);
ROLLBACK;
"""
pre = json.loads(psql(snap_sql).splitlines()[-1])
pre_hash = hashlib.sha256(json.dumps(pre, sort_keys=True).encode('utf-8')).hexdigest()

if APPLY:
    backup_dir = ROOT / 'tmp'
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup_path = backup_dir / f"c310_pre_cutover_backup_{started.strftime('%Y%m%d_%H%M%S')}.json"
    backup_path.write_text(json.dumps(pre, indent=2, ensure_ascii=False), encoding='utf-8')
else:
    backup_path = None

# 2. Build V2 speed catalog (idempotent if already version=2, still verifies double-conversion guard)
already_speed_v2 = pre['progression'].get('combat_speed', {}).get('version') == 2
if already_speed_v2:
    prog_v2 = deepcopy(pre['progression'])
    speed_changed = []
else:
    prog_v2, speed_changed = c310_catalog.speed_candidate(pre['progression'])
assert prog_v2['combat_speed']['version'] == 2 and prog_v2['combat_speed']['enemy_source_unit'] == 'spd_points'

double_blocked = False
try:
    c310_catalog.speed_candidate(prog_v2)
except ValueError:
    double_blocked = True
assert double_blocked, 'Double speed conversion must be rejected'

# 3. Attach authoritative stat_engine_v2 profiles & upgrade all 69 enemy_framework species to V2
profiles_v2 = json.loads((ROOT / 'data/c310_stat_engine_v2_profiles.json').read_text(encoding='utf-8'))
prog_v2['stat_engine_v2'] = {
    'version': 2,
    'cap_level': profiles_v2['cap_level'],
    'global_base_stats': profiles_v2['global_base_stats'],
    'professions': profiles_v2['professions'],
    'stat_profiles': profiles_v2['stat_profiles'],
    'growth_profiles': profiles_v2['growth_profiles'],
    'balance_profiles': profiles_v2['balance_profiles'],
    'combat_roles': profiles_v2['combat_roles'],
    'difficulty_profiles': profiles_v2['difficulty_profiles'],
    'characters': profiles_v2['characters'],
}
prog_v2, species_upgraded = c310_catalog.species_v2_candidate(prog_v2)

# 4. Compile all 5 game_heroes to V2 (idempotent if already formula_version=2)
persistent_cap = int(prog_v2['persistent_leveling']['max_hero_level'])
combat_cap = int(prog_v2['combat_leveling']['max_level'])
heroes_v2 = []
for h in pre['heroes']:
    if h.get('formula_version') == 2 and h.get('balance_stats') and h.get('combat_rates'):
        heroes_v2.append(deepcopy(h))
    else:
        heroes_v2.append(c310_catalog.hero_candidate(h, persistent_cap, source='C238', combat_max_level=combat_cap))
assert len(heroes_v2) == 5 and all(h['formula_version'] == 2 for h in heroes_v2)
assert all(
    len(h['combat_rates'].get(k, [])) == combat_cap - 1
    for h in heroes_v2 for k in ('hp', 'atk', 'def')
)

# 5. Prepare thien_dao & tribulation V2 payloads
thien_dao_v2 = deepcopy(pre['thien_dao'])
if isinstance(thien_dao_v2, dict) and isinstance(thien_dao_v2.get('boss_character'), dict):
    bc = thien_dao_v2['boss_character']
    bc['balance_x'] = c310_catalog.extend_balance_x(bc.get('balance_x', []), 100)
    bc['formula_version'] = 2

tribulation_v2 = deepcopy(pre['tribulation'])
if isinstance(tribulation_v2, dict) and isinstance(tribulation_v2.get('forms'), list):
    for f in tribulation_v2['forms']:
        if isinstance(f, dict):
            f['balance_x'] = c310_catalog.extend_balance_x(f.get('balance_x', []), 110)
            f['formula_version'] = 2

# 6. Execute coordinated cutover in ONE atomic SQL transaction
def load_mig(name: str) -> str:
    return (ROOT / 'migrations' / name).read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')

m351 = load_mig('351_stat_engine_v2.sql')
m352 = load_mig('352_stat_engine_v2_profiles_roles.sql')
m353 = load_mig('353_stat_engine_v2_history_and_slim_snapshot.sql')
m354 = load_mig('354_stat_engine_v2_gameplay_p7.sql')
m355 = load_mig('355_stat_engine_v2_heroes_columns.sql')

hero_updates = []
for h in heroes_v2:
    hero_updates.append(f"""
UPDATE public.game_heroes
SET formula_version = 2,
    level_up_stats = $lus_{h['id']}${json.dumps(h['level_up_stats'])}$lus_{h['id']}$::jsonb,
    balance_x = $bx_{h['id']}${json.dumps(h['balance_x'])}$bx_{h['id']}$::jsonb,
    balance_stats = $bs_{h['id']}${json.dumps(h['balance_stats'])}$bs_{h['id']}$::jsonb,
    combat_rates = $cr_{h['id']}${json.dumps(h['combat_rates'])}$cr_{h['id']}$::jsonb,
    updated_at = NOW()
WHERE id = '{h['id']}';
""")

enemy_catalog_sync_sql = ""
if pre.get('has_enemy_catalog'):
    species_map_json = json.dumps(prog_v2['enemy_framework']['species'])
    enemy_catalog_sync_sql = f"""
-- Sync admin enemy_catalog draft rows with V2 species formula_version/balance_x/SPD/growth
WITH sp AS (
  SELECT key AS id, value AS sp_data
  FROM jsonb_each($spmap${species_map_json}$spmap$::jsonb)
)
UPDATE public.enemy_catalog ec
SET data = ec.data
  || jsonb_build_object(
       'formula_version', 2,
       'balance_x', sp.sp_data->'balance_x',
       'base_attributes', sp.sp_data->'base_attributes',
       'growth_per_level', sp.sp_data->'growth_per_level'
     )
  || CASE WHEN sp.sp_data ? 'element_baselines'
          THEN jsonb_build_object('element_baselines', sp.sp_data->'element_baselines')
          ELSE '{{}}'::jsonb END
FROM sp
WHERE ec.id = sp.id;
"""

ending = 'COMMIT;' if APPLY else 'ROLLBACK;'
cutover_sql = f"""
BEGIN;
SET LOCAL lock_timeout = '5s';
{m351}
{m352}
{m353}
{m354}
{m355}

-- Step A: Stamp historical versions BEFORE mutating catalog to V2 (STAT_ENGINE_V2 §6 & §9.5)
CREATE TEMP TABLE _c310_cut_bf(res jsonb) ON COMMIT DROP;
INSERT INTO _c310_cut_bf VALUES (log_economy.c310_backfill_historical_versions());

-- Step B: Atomic catalog switch (progression V2 speed + species + stat_engine_v2 profiles)
UPDATE game_config SET value = $prog${json.dumps(prog_v2)}$prog$::jsonb WHERE key = 'progression';

-- Step C: Upgrade all 5 game_heroes rows to V2
{''.join(hero_updates)}

-- Step D: Upgrade thien_dao & tribulation to V2
UPDATE game_content_configs SET payload = $td${json.dumps(thien_dao_v2)}$td$::jsonb, updated_at = NOW() WHERE id = 'thien_dao';
UPDATE game_content_configs SET payload = $trib${json.dumps(tribulation_v2)}$trib$::jsonb, updated_at = NOW() WHERE id = 'tribulation';

-- Step E: Keep admin enemy_catalog table aligned with live V2 species
{enemy_catalog_sync_sql}

-- Step F: Readback verification inside transaction
SELECT jsonb_build_object(
  'backfill', (SELECT res FROM _c310_cut_bf),
  'speed_version_after', (SELECT (value->'combat_speed'->>'version')::int FROM game_config WHERE key='progression'),
  'enemy_speed_unit_after', (SELECT value->'combat_speed'->>'enemy_source_unit' FROM game_config WHERE key='progression'),
  'has_stat_engine_v2', (SELECT value ? 'stat_engine_v2' FROM game_config WHERE key='progression'),
  'heroes_v2_count', (SELECT count(*) FROM game_heroes WHERE formula_version = 2 AND balance_stats <> '{{}}'::jsonb AND combat_rates <> '{{}}'::jsonb),
  'species_v2_count', (
    SELECT count(*) FROM game_config gc, jsonb_each(gc.value->'enemy_framework'->'species') AS t(k, v)
    WHERE gc.key='progression' AND (v->>'formula_version')::int = 2
  ),
  'thien_dao_v2', (SELECT (payload->'boss_character'->>'formula_version')::int FROM game_content_configs WHERE id='thien_dao'),
  'tribulation_v2_count', (
    SELECT count(*) FROM game_content_configs, jsonb_array_elements(payload->'forms') f
    WHERE id='tribulation' AND (f->>'formula_version')::int = 2
  ),
  'has_354_season_boss_table', (to_regclass('public.c310_season_boss_state') IS NOT NULL),
  'stone_ape_v2_spd', (SELECT (value#>'{{enemy_framework,species,stone_ape,base_attributes}}'->>'attack_speed')::numeric FROM game_config WHERE key='progression'),
  'v2_eval_huyen_minh_boss_hp', (
    SELECT (public.c310_evaluate_character(
      value->'stat_engine_v2',
      $hm${json.dumps(profiles_v2['characters']['huyen_minh_kiem_de'])}$hm$::jsonb,
      'boss', 100, 200, '{{}}'::jsonb, 'normal'
    )->'attributes'->>'hp')::numeric
    FROM game_config WHERE key='progression'
  ),
  'historical_v1_preserved', (
    SELECT count(*) FROM log_economy.match_session WHERE formula_version = 1
  )
);
{ending}
"""
readback = json.loads(psql(cutover_sql).splitlines()[-1])

assert readback['speed_version_after'] == 2
assert readback['enemy_speed_unit_after'] == 'spd_points'
assert readback['has_stat_engine_v2'] is True
assert readback['heroes_v2_count'] == 5
assert readback['species_v2_count'] == len(species_upgraded)
assert readback['thien_dao_v2'] == 2
assert readback['tribulation_v2_count'] == 4
assert readback['has_354_season_boss_table'] is True
assert readback['stone_ape_v2_spd'] > 10
assert readback['v2_eval_huyen_minh_boss_hp'] > 0
assert readback['historical_v1_preserved'] == pre['v1_match_count']

# 7. Verify post-rollback DB is bit-for-bit identical to pre-cutover backup (in rehearsal mode)
post = json.loads(psql(snap_sql).splitlines()[-1])
post_hash = hashlib.sha256(json.dumps(post, sort_keys=True).encode('utf-8')).hexdigest()
if not APPLY:
    assert pre_hash == post_hash, 'Rollback failed to restore identical DB state'

report = {
    'test': 'C310 P2.7 atomic coordinated V2 cutover (full live V2 + rollback rehearsal)',
    'mode': 'apply' if APPLY else 'transactional_rehearsal_with_rollback',
    'status': 'PASS',
    'started': started.isoformat(),
    'finished': datetime.now().astimezone().isoformat(),
    'already_speed_v2_before_run': already_speed_v2,
    'speed_fields_converted': len(speed_changed),
    'double_conversion_rejected': double_blocked,
    'heroes_compiled_v2': len(heroes_v2),
    'species_upgraded_v2': len(species_upgraded),
    'backup_file': str(backup_path) if backup_path else None,
    'in_tx_readback': readback,
    'backup_sha256_before': pre_hash,
    'backup_sha256_after': post_hash,
    'rollback_exact_match': (pre_hash == post_hash) if not APPLY else None,
}
OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
