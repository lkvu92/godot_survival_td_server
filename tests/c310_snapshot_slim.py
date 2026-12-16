"""C310 P6.2: Slim campaign snapshot packing (static hero_inputs.leveling -> snapshot_pack_catalog),
lossless hydration parity, mid-match gear/catalog immutability, byte delta vs P0, and full rollback check."""
import json
import subprocess
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
OUT_REPORT = CLIENT / 'docs/reports/C310_P6_SNAPSHOT.json'

started = datetime.now().astimezone()

def psql(sql: str) -> str:
    return subprocess.check_output(
        ['docker', 'exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
         'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
        input=sql, encoding='utf-8', timeout=60,
    ).strip()

p0 = json.loads((CLIENT / 'docs/reports/C310_P0.json').read_text(encoding='utf-8'))
p0_snap = p0['json_text_bytes']['@snapshot']
p0_lvl = p0['json_text_bytes']['@hero.leveling']
had_c310_col_before = psql("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='log_economy' AND table_name='match_session' AND column_name='formula_version');").splitlines()[-1] == 't'

m351 = (ROOT / 'migrations/351_stat_engine_v2.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')
m352 = (ROOT / 'migrations/352_stat_engine_v2_profiles_roles.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')
m353 = (ROOT / 'migrations/353_stat_engine_v2_history_and_slim_snapshot.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')

sql = f"""
BEGIN;
SET LOCAL lock_timeout = '2s';
{m351}
{m352}
{m353}

-- Repack ALL real campaign v3 snapshots into a shadow clone inside this rolled-back transaction
CREATE TEMP TABLE _c310_repacked(
  orig_id uuid,
  old_bytes int,
  new_bytes int,
  old_leveling_bytes int,
  new_leveling_bytes int,
  lossless boolean,
  new_match_id uuid
) ON COMMIT DROP;

DO $repack$
DECLARE
  r RECORD;
  v_hydrated jsonb;
  v_input jsonb;
  v_inserted_id uuid;
  v_stored jsonb;
  v_rehydrated jsonb;
  v_idx int := 0;
BEGIN
  FOR r IN
    SELECT match_id, user_id, scope, mode, snapshot, rule_version, started_at, expires_at
    FROM log_economy.match_session
    WHERE mode = 'campaign' AND snapshot->'snapshot_version' = '3'::jsonb
    ORDER BY started_at DESC
  LOOP
    v_idx := v_idx + 1;
    v_hydrated := log_economy.hydrate_match_snapshot(r.snapshot);
    -- Reconstruct un-packed input for the v2 packing trigger
    v_input := v_hydrated;
    INSERT INTO log_economy.match_session(
      user_id, scope, request_id, request_hash, mode, snapshot, rule_version, status, started_at, expires_at
    ) VALUES (
      r.user_id, 'c310_slim_repack', 'c310_slim_' || v_idx::text,
      encode(sha256(('c310_slim_' || v_idx::text)::bytea),'hex'),
      'campaign', v_input, r.rule_version, 'expired', r.started_at, r.expires_at
    ) RETURNING match_id, snapshot INTO v_inserted_id, v_stored;

    v_rehydrated := log_economy.hydrate_match_snapshot(v_stored);
    INSERT INTO _c310_repacked VALUES (
      r.match_id,
      octet_length(r.snapshot::text),
      octet_length(v_stored::text),
      coalesce(octet_length((r.snapshot#>'{{hero_inputs,leveling}}')::text), 0),
      coalesce(octet_length((v_stored#>'{{hero_inputs,leveling}}')::text), 0),
      (v_rehydrated = v_hydrated),
      v_inserted_id
    );
  END LOOP;
END $repack$;

-- Verify mid-match catalog & gear change invariance on the latest repacked session
CREATE TEMP TABLE _c310_invariance(before_eq jsonb, after_eq jsonb, before_hero jsonb, after_hero jsonb) ON COMMIT DROP;
DO $inv$
DECLARE
  v_id uuid;
  v_snap1 jsonb;
  v_snap2 jsonb;
BEGIN
  SELECT new_match_id INTO v_id FROM _c310_repacked LIMIT 1;
  SELECT log_economy.hydrate_match_snapshot(snapshot) INTO v_snap1 FROM log_economy.match_session WHERE match_id = v_id;
  -- Simulate catalog publish & player hero/inventory mutation AFTER match start
  UPDATE game_heroes SET attributes = jsonb_set(attributes, '{{hp}}', '999999'::jsonb) WHERE id = 'hero_1';
  UPDATE public.storage SET value = jsonb_set(value, '{{mutated_mid_match}}', 'true'::jsonb)
    WHERE collection = 'player_inventory' AND key = 'items' AND user_id = (SELECT user_id FROM log_economy.match_session WHERE match_id = v_id);
  SELECT log_economy.hydrate_match_snapshot(snapshot) INTO v_snap2 FROM log_economy.match_session WHERE match_id = v_id;
  INSERT INTO _c310_invariance VALUES (
    v_snap1->'equipment_inputs', v_snap2->'equipment_inputs',
    v_snap1#>'{{hero_inputs,definition}}', v_snap2#>'{{hero_inputs,definition}}'
  );
END $inv$;

SELECT jsonb_build_object(
  'repacked_count', (SELECT count(*) FROM _c310_repacked),
  'lossless_count', (SELECT count(*) FROM _c310_repacked WHERE lossless),
  'old_p50', (SELECT percentile_disc(0.5) WITHIN GROUP(ORDER BY old_bytes) FROM _c310_repacked),
  'old_p95', (SELECT percentile_disc(0.95) WITHIN GROUP(ORDER BY old_bytes) FROM _c310_repacked),
  'new_p50', (SELECT percentile_disc(0.5) WITHIN GROUP(ORDER BY new_bytes) FROM _c310_repacked),
  'new_p95', (SELECT percentile_disc(0.95) WITHIN GROUP(ORDER BY new_bytes) FROM _c310_repacked),
  'old_leveling_p50', (SELECT percentile_disc(0.5) WITHIN GROUP(ORDER BY old_leveling_bytes) FROM _c310_repacked),
  'new_leveling_p50', (SELECT percentile_disc(0.5) WITHIN GROUP(ORDER BY new_leveling_bytes) FROM _c310_repacked),
  'gear_invariant', (SELECT before_eq IS NOT DISTINCT FROM after_eq FROM _c310_invariance),
  'catalog_invariant', (SELECT before_hero IS NOT DISTINCT FROM after_hero FROM _c310_invariance)
);
ROLLBACK;
"""

res = json.loads(psql(sql).splitlines()[-1])
assert res['repacked_count'] > 0
assert res['lossless_count'] == res['repacked_count'], res
assert res['new_leveling_p50'] == 0, res
assert res['new_p50'] < res['old_p50'], res
assert res['gear_invariant'] is True and res['catalog_invariant'] is True

# Verify rollback left game_heroes hero_1 HP untouched (not 999999) and no c310_slim_repack rows exist
rb_sql = """
BEGIN READ ONLY;
SELECT jsonb_build_object(
  'hero_1_hp', (SELECT (attributes->>'hp')::numeric FROM game_heroes WHERE id='hero_1'),
  'leftover_repack_rows', (SELECT count(*) FROM log_economy.match_session WHERE scope='c310_slim_repack'),
  'has_c310_col_after_rollback', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='log_economy' AND table_name='match_session' AND column_name='formula_version')
);
ROLLBACK;
"""
rb = json.loads(psql(rb_sql).splitlines()[-1])
assert rb['hero_1_hp'] != 999999 and rb['leftover_repack_rows'] == 0 and rb['has_c310_col_after_rollback'] == had_c310_col_before

p50_saved = res['old_p50'] - res['new_p50']
p50_saved_pct = round(100.0 * p50_saved / max(res['old_p50'], 1), 2)
p95_saved = res['old_p95'] - res['new_p95']
p95_saved_pct = round(100.0 * p95_saved / max(res['old_p95'], 1), 2)

report = {
    'test': 'C310 P6.2 slim snapshot packing, lossless hydration, mid-match invariance & rollback',
    'status': 'PASS',
    'started': started.isoformat(),
    'finished': datetime.now().astimezone().isoformat(),
    'p0_baseline': {'snapshot_p50': p0_snap['p50'], 'snapshot_p95': p0_snap['p95'], 'hero_leveling_p50': p0_lvl['p50']},
    'repack_measurement': res,
    'reduction': {
        'p50_bytes_saved': p50_saved,
        'p50_reduction_pct': p50_saved_pct,
        'p95_bytes_saved': p95_saved,
        'p95_reduction_pct': p95_saved_pct,
        'inline_leveling_eliminated_bytes': res['old_leveling_p50'] - res['new_leveling_p50'],
    },
    'rollback_verification': rb,
}
OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
