"""C366 P2 Migration & Cutover Tool (Idempotent, Dry-Run, Rollback Rehearsal, Hash-Verified).

Usage:
  python server/tools/c366_migrate.py --dry-run --verify-idempotency
  python server/tools/c366_migrate.py --apply
  python server/tools/c366_migrate.py --rollback <backup_id>

Strictly enforces:
  - 11 playable Dao professions (5 Daos incl. hon_nguyen) for Heroes & Bosses ONLY
  - 8 Creep professions (dao='creep') for Creeps ONLY
  - Full C310 Stat Engine V2 compliance across all 5 catalogs:
      game_heroes, enemy_framework.species (+ enemy_catalog), tribulation, ruins, thien_dao
  - Preserves player_v2_roster (level, aptitude, user-chosen profession) and ALL log_economy.* snapshots
"""
import hashlib
import json
import subprocess
import sys
from copy import deepcopy
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import c310_catalog

MIG_378 = ROOT / "migrations" / "378_c366_profession_skill_scaling.sql"
SEED_V2_PATH = ROOT / "data" / "c310_stat_engine_v2_profiles.json"
P0_REC_PATH = ROOT / "docs" / "reports" / "C366_P0_RECONCILIATION.json"
P1_CAL_PATH = ROOT / "docs" / "reports" / "C366_P1_CALIBRATION_DATA.json"
OUT_REPORT = ROOT / "docs" / "reports" / "C366_P2_MIGRATION_REPORT.json"

APPLY = "--apply" in sys.argv
VERIFY_IDEM = "--verify-idempotency" in sys.argv or not APPLY
ROLLBACK_ID = None
if "--rollback" in sys.argv:
    idx = sys.argv.index("--rollback")
    if idx + 1 < len(sys.argv):
        ROLLBACK_ID = sys.argv[idx + 1]

PLAYABLE_DAOS = {"luyen_the", "luyen_khi", "luyen_hon", "luyen_kim", "hon_nguyen"}
CREEP_DAO = "creep"
ALL_10_STATS = [
    "hp", "atk", "def", "move_speed", "attack_speed",
    "attack_range", "crit_rate", "crit_damage", "regen_percent_per_10s", "element_resist_pct",
]


def round4(v):
    return round(float(v), 4)


def psql(sql: str) -> str:
    return subprocess.check_output(
        [
            "docker", "exec", "-i", "ttl-data-dev-postgres-1", "sh", "-c",
            'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama',
        ],
        input=sql,
        encoding="utf-8",
        timeout=90,
    ).strip()


def sha256_json(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def capture_snapshot() -> dict:
    sql = """
BEGIN READ ONLY;
SELECT jsonb_build_object(
  'progression', (SELECT value FROM public.game_config WHERE key = 'progression'),
  'heroes', (SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY id), '[]'::jsonb) FROM public.game_heroes h),
  'skills', (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY id), '[]'::jsonb) FROM public.game_skills s),
  'thien_dao', (SELECT payload FROM public.game_content_configs WHERE id = 'thien_dao' AND active LIMIT 1),
  'tribulation', (SELECT payload FROM public.game_content_configs WHERE id = 'tribulation' AND active LIMIT 1),
  'ruins', (SELECT payload FROM public.game_content_configs WHERE id = 'ruins' AND active LIMIT 1),
  'enemy_catalog', (SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY id), '[]'::jsonb) FROM public.enemy_catalog e),
  'roster_digest', (
    SELECT md5(COALESCE(jsonb_agg(jsonb_build_object('user_id', user_id, 'key', key, 'value', value) ORDER BY user_id, key), '[]'::jsonb)::text)
    FROM public.storage WHERE collection = 'player_v2_roster'
  ),
  'match_session_count', (SELECT count(*) FROM log_economy.match_session),
  'thien_dao_fight_count', (SELECT count(*) FROM log_economy.thien_dao_fight),
  'latest_config_version', (SELECT COALESCE(max(config_version), 0) FROM public.remote_config_releases)
)::text;
ROLLBACK;
"""
    out = psql(sql)
    return json.loads([l for l in out.splitlines() if l.strip()][-1])


def scale_skill_levels_damage(levels: list, mult: float) -> list:
    """Scale C366 primary & sub skill damage_pct fields cleanly (roundStat4); leave % HP & fixed utility untouched."""
    out = deepcopy(levels)
    damage_pct_keys = {
        "damage_pct", "shatter_damage_pct", "second_damage_pct", "wave_damage_pct",
        "final_damage_pct", "finale_damage_pct", "meteor_damage_pct", "recall_damage_pct",
        "explosion_damage_pct", "rune_damage_pct", "needle_damage_pct", "poison_burst_damage_pct",
        "burn_total_damage_pct", "prime_burn_dps_pct", "scorch_burn_dps_pct", "needle_poison_atk_pct",
    }
    effect_pct_keys = {"dps_pct", "dps_percent_atk", "burn_dps_pct", "poison_dps_pct"}
    for lv in out:
        if not isinstance(lv, dict):
            continue
        st = lv.get("stats")
        if isinstance(st, dict):
            for k in list(st.keys()):
                if k in damage_pct_keys and isinstance(st[k], (int, float)) and float(st[k]) > 0:
                    st[k] = round4(float(st[k]) * mult)
        effs = lv.get("effects")
        if isinstance(effs, list):
            for eff in effs:
                if isinstance(eff, dict):
                    for k in list(eff.keys()):
                        if k in effect_pct_keys and isinstance(eff[k], (int, float)) and float(eff[k]) > 0:
                            eff[k] = round4(float(eff[k]) * mult)
    return out


def build_c366_payloads(pre: dict, p0: dict, p1: dict, seed_v2: dict) -> dict:
    prog = deepcopy(pre["progression"])
    v2 = deepcopy(prog["stat_engine_v2"])
    v2["scaling_version"] = 1
    v2["c366_version"] = "0.2.0"

    # 1. Build 19 professions (11 playable Dao + 8 Creep), preserving all existing IDs
    profs = deepcopy(v2.get("professions") or {})
    stat_profs = deepcopy(v2.get("stat_profiles") or {})
    growth_profs = deepcopy(v2.get("growth_profiles") or {})

    playable_11 = p1["p1_2_playable_professions_11"]
    creep_8 = p1["p1_2_creep_professions_8"]

    # Add 3 new playable professions (duong_sinh, truong_sinh, phap_the_song_tu) + sync all 11
    global_base = v2["global_base_stats"]
    for pid, pcfg in playable_11.items():
        sp_id = f"sp_{pid}"
        gp_id = f"gp_{pid}"
        profs[pid] = {
            "dao": pcfg["dao"],
            "name": pcfg["name"],
            "stat_profile_id": sp_id,
            "growth_profile_id": gp_id,
            "balance_profile_id": "bp_hero_standard",
            "special_restricted": bool(pid == "phap_the_song_tu"),
        }
        assert pcfg["dao"] in PLAYABLE_DAOS
        # Ensure stat_profile & growth_profile exist for all 11 playable professions (10 stats)
        if sp_id not in stat_profs:
            stat_profs[sp_id] = {
                "base_bonus": {
                    "hp": round4(pcfg["ratios"]["hp"] - 1.0),
                    "atk": round4(pcfg["ratios"]["atk"] - 1.0),
                    "def": round4(pcfg["ratios"]["def"] - 1.0),
                    "attack_speed": round4(pcfg["ratios"]["attack_speed"] - 1.0),
                },
                "flat_bonus": {
                    "regen_percent_per_10s": round4(pcfg["base"].get("regen_percent_per_10s", 0.0)),
                },
            }
        if gp_id not in growth_profs:
            growth_profs[gp_id] = {
                "growth": {k: round4(pcfg["growth"].get(k, 0.0)) for k in ALL_10_STATS},
            }

    # Verify all 8 Creep professions stay isolated under dao='creep'
    for cid, ccfg in creep_8.items():
        assert cid in profs and profs[cid]["dao"] == CREEP_DAO, f"Creep profession {cid} integrity violation"

    v2["professions"] = profs
    v2["stat_profiles"] = stat_profs
    v2["growth_profiles"] = growth_profs

    # 2. Build authoritative C366 skill_scaling registry inside stat_engine_v2
    profession_weights = {}
    for pid, pcfg in playable_11.items():
        profession_weights[pid] = {
            "dao": pcfg["dao"],
            "role_group": "playable",
            "weights": deepcopy(pcfg["weights"]),
        }
        if pid == "phap_the_song_tu":
            profession_weights[pid]["experimental_120_weights"] = {"atk": 40, "hp": 40, "def": 40, "attack_speed": 0}
    for cid, ccfg in creep_8.items():
        profession_weights[cid] = {
            "dao": "creep",
            "role_group": "creep",
            "weights": deepcopy(ccfg["weights"]),
        }

    # Versioned reference curves (base + growth + balance_stats + P0 budget_atk base/growth)
    # Allows exact runtime computation of R(level) and budget_atk(level) for any level 1..cap without live build leakage!
    p0_med_1 = p1["p1_1_median_ref_key_levels"]["1"]
    p0_med_99 = p1["p1_1_median_ref_key_levels"]["99"]
    hero_bx = pre["heroes"][0]["balance_x"]
    hero_bs = pre["heroes"][0]["balance_stats"]
    cum99_atk = sum(
        max(0, min(99, int(b["to_level"])) - max(2, int(b["from_level"])) + 1) * float(b["factor"])
        for b in hero_bs["atk"]
    )
    budget_atk_curve = {
        "base": round4(p0_med_1["atk"]),
        "growth": round4((p0_med_99["atk"] - p0_med_1["atk"]) / cum99_atk),
        "balance_bands": deepcopy(hero_bs["atk"]),
        "cap_level": 99,
    }

    # 379 promotes the deployed hero seed over the historical P1 simulation.
    calibrated = {hero["id"]: hero for hero in json.loads(
        (ROOT / "data" / "heroes.json").read_text(encoding="utf-8"))}
    hero_ref_curves = {}
    for hid, hcal in calibrated.items():
        hero_ref_curves[hid] = {
            "profession_id": hcal["profession_id"],
            "dao": profs[hcal["profession_id"]]["dao"],
            "base": {k: round4(hcal["attributes"][k]) for k in ("atk", "hp", "def", "attack_speed")},
            "growth": {k: round4(hcal["level_up_stats"][k]) for k in ("atk", "hp", "def", "attack_speed")},
            "balance_stats": {k: deepcopy(hcal["balance_stats"][k]) for k in ("atk", "hp", "def", "attack_speed")},
            "cap_level": 99,
            "budget_atk_curve": deepcopy(budget_atk_curve),
        }

    v2["skill_scaling"] = {
        "version": 1,
        "c366_version": "0.2.0",
        "default_mode": "atk_only",
        "song_tu_switch_restricted": True,
        "song_tu_active_preset": "100",
        "profession_weights": profession_weights,
        "hero_reference_curves": hero_ref_curves,
    }

    # 3. Update stat_engine_v2.characters for Heroes, Bosses (fixing 6 misclassified!), and Creeps
    chars = deepcopy(v2.get("characters") or {})
    for hrec in p0["heroes"]:
        hid = hrec["id"]
        assert hrec["proposed_profession"] in playable_11
        ch = chars.setdefault(hid, {"id": hid, "allowed_roles": ["hero"]})
        ch["profession_id"] = hrec["proposed_profession"]
        ch["allowed_roles"] = ["hero"]

    for brec in p0["bosses"]:
        bid = brec["id"]
        assert brec["proposed_profession"] in playable_11
        ch = chars.setdefault(bid, {"id": bid})
        ch["profession_id"] = brec["proposed_profession"]
        ch["allowed_roles"] = ["hero", "boss", "special_boss", "season_boss"]

    for crec in p0["creeps"]:
        cid = crec["id"]
        assert crec["proposed_profession"] in creep_8
        ch = chars.setdefault(cid, {"id": cid})
        ch["profession_id"] = crec["proposed_profession"]
        ch["allowed_roles"] = ["creep"]

    v2["characters"] = chars
    prog["stat_engine_v2"] = v2

    # 4. Update enemy_framework.species & enemy_catalog with profession_id (strictly Boss->playable, Creep->creep)
    species_map = prog["enemy_framework"]["species"]
    boss_prof_by_id = {b["id"]: b["proposed_profession"] for b in p0["bosses"]}
    creep_prof_by_id = {c["id"]: c["proposed_profession"] for c in p0["creeps"]}
    for sid, sp in species_map.items():
        if sid in boss_prof_by_id:
            sp["profession_id"] = boss_prof_by_id[sid]
            sp["role"] = "boss"
        elif sid in creep_prof_by_id:
            sp["profession_id"] = creep_prof_by_id[sid]
        sp["formula_version"] = 2
        sp.setdefault("scaling_mode", "atk_only")  # Staged rollout: enemy skills start explicit atk_only until wave staged activation

    # 5. Calibrated 5 game_heroes (preserving combat_rates & balance_x/balance_stats, updating Base/Growth/profession_id)
    heroes_next = []
    for h in pre["heroes"]:
        hid = h["id"]
        item = deepcopy(h)
        hcal = calibrated[hid]
        item["formula_version"] = 2
        item["profession_id"] = hcal["profession_id"]
        item["attributes"] = c310_catalog.round4_dict(hcal["attributes"])
        item["level_up_stats"] = c310_catalog.round4_dict(hcal["level_up_stats"])
        item["scaling_override"] = {}
        heroes_next.append(item)

    # 6. Update game_skills: Hero S1-S4 get mode="weighted" + calibrated damage_pct (idempotent via original_levels guard!)
    skills_next = []
    for s in pre["skills"]:
        sid = s["id"]
        item = deepcopy(s)
        existing_sc = item.get("scaling_config") if isinstance(item.get("scaling_config"), dict) else {}
        if sid.startswith("hero_") and "_skill_" in sid:
            hid = sid.split("_skill_")[0]
            cal = p1["p1_4_hero_damage_calibration"][hid]
            mult = float(cal["damage_pct_multiplier"])
            # Idempotency guard: if already calibrated to same mult in scaling_config, do NOT double-multiply levels!
            already_cal = existing_sc.get("c366_calibrated_mult")
            data_obj = deepcopy(item.get("data")) if isinstance(item.get("data"), dict) else None
            levels_src = item.get("levels")
            if already_cal != mult:
                if isinstance(levels_src, list) and levels_src:
                    item["levels"] = scale_skill_levels_damage(levels_src, mult)
                if data_obj is not None and isinstance(data_obj.get("levels"), list):
                    data_obj["levels"] = scale_skill_levels_damage(data_obj["levels"], mult)
                    item["data"] = data_obj
            item["scaling_config"] = {
                "mode": "weighted",
                "scaling_version": 1,
                "c366_version": "0.2.0",
                "profession_id": cal["profession_id"],
                "c366_calibrated_mult": mult,
            }
        else:
            item["scaling_config"] = {
                "mode": "atk_only",
                "scaling_version": 1,
                "c366_version": "0.2.0",
            }
        skills_next.append(item)

    # 7. Restore/Ensure full C310 V2 + C366 profession_id on thien_dao, tribulation, ruins
    td = deepcopy(pre["thien_dao"])
    td_bx, td_bs = c310_catalog.build_group_balance("season_boss", 100, ("hp", "atk", "def", "move_speed", "attack_speed"))
    bc = td["boss_character"]
    td_defaults = {
        "move_speed": 370.44, "attack_speed": 326.79, "attack_range": 380.0,
        "crit_rate": 0.05, "crit_damage": 1.5, "regen_percent_per_10s": 0.0, "element_resist_pct": 0.0,
    }
    base_a = c310_catalog.round4_dict(bc.get("base_attributes") or {})
    grow_a = c310_catalog.round4_dict(bc.get("growth_per_level") or {})
    for k, dv in td_defaults.items():
        base_a.setdefault(k, dv)
        grow_a.setdefault(k, 0.0)
    # Restore C310 HP Lv.100 = 500,000,000 exact (base=4347500, growth=3150000, cumV2(100)=157.35 -> 500,000,000)
    base_a["hp"] = 4347500.0
    grow_a["hp"] = 3150000.0
    bc["base_attributes"] = base_a
    bc["growth_per_level"] = grow_a
    bc["balance_x"] = td_bx
    bc["balance_stats"] = td_bs
    bc["formula_version"] = 2
    bc["profession_id"] = "phap_tu"
    bc["scaling_mode"] = "atk_only"  # Season Boss activates at season boundary per P5
    bc["match_hp_scale_stripped"] = True
    if isinstance(td.get("boss_combat"), dict):
        td["boss_combat"]["shared_max_hp"] = 500000000
    if isinstance(td.get("boss_stats_reference"), dict) and isinstance(td["boss_stats_reference"].get("level_100_attributes"), dict):
        td["boss_stats_reference"]["level_100_attributes"]["hp"] = 500000000

    trib = deepcopy(pre["tribulation"])
    trib_prof = {b["id"]: b["proposed_profession"] for b in p0["mode_bosses"] if b["catalog"] == "tribulation"}
    for f in trib.get("forms") or []:
        if isinstance(f, dict):
            fid = f.get("id") or f.get("form_id")
            f["formula_version"] = 2
            f["profession_id"] = trib_prof.get(fid, "phap_tu")
            f.setdefault("scaling_mode", "atk_only")

    ruins = deepcopy(pre["ruins"])
    for arc in ruins.get("arcs") or []:
        for stg in arc.get("stages") or []:
            if isinstance(stg, dict):
                stg["formula_version"] = 2
                stg["profession_id"] = "tran_phap_su"
                stg.setdefault("scaling_mode", "atk_only")

    return {
        "progression": prog,
        "heroes": heroes_next,
        "skills": skills_next,
        "thien_dao": td,
        "tribulation": trib,
        "ruins": ruins,
        "seed_v2_next": {
            "version": 2,
            "contract": "C310",
            "c366_version": "0.2.0",
            "scaling_version": 1,
            "cap_level": v2["cap_level"],
            "global_base_stats": v2["global_base_stats"],
            "professions": v2["professions"],
            "stat_profiles": v2["stat_profiles"],
            "growth_profiles": v2["growth_profiles"],
            "balance_profiles": v2["balance_profiles"],
            "combat_roles": v2["combat_roles"],
            "difficulty_profiles": v2["difficulty_profiles"],
            "skill_scaling": v2["skill_scaling"],
            "characters": v2["characters"],
        },
    }


def build_apply_sql(mig378_body: str, payloads: dict, backup_id: str, pre_hash: str, pre: dict, p0: dict, commit: bool) -> str:
    hero_sqls = []
    for h in payloads["heroes"]:
        hid = h["id"]
        hero_sqls.append(f"""
UPDATE public.game_heroes
SET formula_version = 2,
    profession_id = '{h['profession_id']}',
    scaling_override = $sov_{hid}${json.dumps(h['scaling_override'], ensure_ascii=False)}$sov_{hid}$::jsonb,
    attributes = $attr_{hid}${json.dumps(h['attributes'], ensure_ascii=False)}$attr_{hid}$::jsonb,
    level_up_stats = $lus_{hid}${json.dumps(h['level_up_stats'], ensure_ascii=False)}$lus_{hid}$::jsonb,
    updated_at = NOW()
WHERE id = '{hid}';
""")

    skill_sqls = []
    for s in payloads["skills"]:
        sid = s["id"]
        tag = sid.replace("-", "_")
        set_parts = [f"scaling_config = $sc_{tag}${json.dumps(s['scaling_config'], ensure_ascii=False)}$sc_{tag}$::jsonb"]
        if "levels" in s and s["levels"] is not None:
            set_parts.append(f"levels = $lv_{tag}${json.dumps(s['levels'], ensure_ascii=False)}$lv_{tag}$::jsonb")
        if "data" in s and s["data"] is not None:
            set_parts.append(f"data = $dt_{tag}${json.dumps(s['data'], ensure_ascii=False)}$dt_{tag}$::jsonb")
        skill_sqls.append(f"UPDATE public.game_skills SET {', '.join(set_parts)} WHERE id = '{sid}';")

    species_json = json.dumps(payloads["progression"]["enemy_framework"]["species"], ensure_ascii=False)
    enemy_cat_sync = f"""
WITH sp AS (
  SELECT key AS id, value AS sp_data
  FROM jsonb_each($sp366${species_json}$sp366$::jsonb)
)
UPDATE public.enemy_catalog ec
SET data = ec.data
  || jsonb_build_object(
       'formula_version', 2,
       'profession_id', sp.sp_data->>'profession_id',
       'scaling_mode', COALESCE(sp.sp_data->>'scaling_mode', 'atk_only')
     )
FROM sp
WHERE ec.id = sp.id;
"""

    backup_insert = f"""
INSERT INTO public.c366_migration_backups(backup_id, contract_version, catalog_version, pre_hash, mapping_ledger, pre_snapshot)
VALUES (
  '{backup_id}',
  '0.2.0',
  {int(pre.get('latest_config_version') or 0)},
  '{pre_hash}',
  $ml366${json.dumps({'counts': p0['counts'], 'anomalies': p0['anomalies'], 'policy': p0['policy']}, ensure_ascii=False)}$ml366$::jsonb,
  $ps366${json.dumps({'heroes': pre['heroes'], 'thien_dao': pre['thien_dao'], 'tribulation': pre['tribulation'], 'ruins': pre['ruins']}, ensure_ascii=False)}$ps366$::jsonb
)
ON CONFLICT (backup_id) DO NOTHING;
"""

    readback = """
SELECT jsonb_build_object(
  'professions_count', (SELECT count(*) FROM jsonb_object_keys((SELECT value->'stat_engine_v2'->'professions' FROM public.game_config WHERE key='progression'))),
  'playable_professions', (SELECT count(*) FROM jsonb_each((SELECT value->'stat_engine_v2'->'professions' FROM public.game_config WHERE key='progression')) t(k,v) WHERE v->>'dao' <> 'creep'),
  'creep_professions', (SELECT count(*) FROM jsonb_each((SELECT value->'stat_engine_v2'->'professions' FROM public.game_config WHERE key='progression')) t(k,v) WHERE v->>'dao' = 'creep'),
  'heroes_v2_with_prof', (SELECT count(*) FROM public.game_heroes WHERE formula_version = 2 AND profession_id IS NOT NULL),
  'hero_skills_weighted', (SELECT count(*) FROM public.game_skills WHERE scaling_config->>'mode' = 'weighted'),
  'other_skills_atk_only', (SELECT count(*) FROM public.game_skills WHERE scaling_config->>'mode' = 'atk_only'),
  'thien_dao_fv', (SELECT (payload->'boss_character'->>'formula_version')::int FROM public.game_content_configs WHERE id='thien_dao' AND active LIMIT 1),
  'thien_dao_prof', (SELECT payload->'boss_character'->>'profession_id' FROM public.game_content_configs WHERE id='thien_dao' AND active LIMIT 1),
  'tribulation_profs', (SELECT jsonb_agg(f->>'profession_id') FROM jsonb_array_elements((SELECT payload->'forms' FROM public.game_content_configs WHERE id='tribulation' AND active LIMIT 1)) f),
  'ruins_prof', (SELECT payload->'arcs'->0->'stages'->0->>'profession_id' FROM public.game_content_configs WHERE id='ruins' AND active LIMIT 1),
  'boss_in_creep_dao_violations', (
    SELECT count(*) FROM jsonb_each((SELECT value->'stat_engine_v2'->'characters' FROM public.game_config WHERE key='progression')) c(id, val)
    JOIN jsonb_each((SELECT value->'stat_engine_v2'->'professions' FROM public.game_config WHERE key='progression')) p(pid, pval)
      ON pid = val->>'profession_id'
    WHERE (val->'allowed_roles' ? 'boss' OR val->'allowed_roles' ? 'hero') AND pval->>'dao' = 'creep'
  ),
  'creep_in_playable_dao_violations', (
    SELECT count(*) FROM jsonb_each((SELECT value->'stat_engine_v2'->'characters' FROM public.game_config WHERE key='progression')) c(id, val)
    JOIN jsonb_each((SELECT value->'stat_engine_v2'->'professions' FROM public.game_config WHERE key='progression')) p(pid, pval)
      ON pid = val->>'profession_id'
    WHERE val->'allowed_roles' = '["creep"]'::jsonb AND pval->>'dao' <> 'creep'
  ),
  'roster_digest', (
    SELECT md5(COALESCE(jsonb_agg(jsonb_build_object('user_id', user_id, 'key', key, 'value', value) ORDER BY user_id, key), '[]'::jsonb)::text)
    FROM public.storage WHERE collection = 'player_v2_roster'
  ),
  'match_session_count', (SELECT count(*) FROM log_economy.match_session),
  'thien_dao_fight_count', (SELECT count(*) FROM log_economy.thien_dao_fight),
  'state_hash', md5(
    (SELECT value->'stat_engine_v2'::text FROM public.game_config WHERE key='progression')::text
    || (SELECT jsonb_agg(jsonb_build_object('id', id, 'prof', profession_id, 'attr', attributes, 'lus', level_up_stats) ORDER BY id)::text FROM public.game_heroes)
    || (SELECT jsonb_agg(jsonb_build_object('id', id, 'sc', scaling_config) ORDER BY id)::text FROM public.game_skills)
  ),
  'validate_weights_100_ok', public.c366_validate_weights('{"atk":30,"hp":70,"def":0,"attack_speed":0}'::jsonb, 'truong_sinh'),
  'validate_weights_120_songtu_ok', public.c366_validate_weights('{"atk":40,"hp":40,"def":40,"attack_speed":0}'::jsonb, 'phap_the_song_tu'),
  'validate_weights_120_other_reject', public.c366_validate_weights('{"atk":40,"hp":40,"def":40,"attack_speed":0}'::jsonb, 'truong_sinh')
)::text;
"""

    ending = "COMMIT;" if commit else "ROLLBACK;"
    return f"""
BEGIN;
SET LOCAL lock_timeout = '5s';
{mig378_body}
{backup_insert}
UPDATE public.game_config SET value = $prog366${json.dumps(payloads['progression'], ensure_ascii=False)}$prog366$::jsonb WHERE key = 'progression';
{''.join(hero_sqls)}
{''.join(skill_sqls)}
UPDATE public.game_content_configs SET payload = $td366${json.dumps(payloads['thien_dao'], ensure_ascii=False)}$td366$::jsonb, updated_at = NOW() WHERE id = 'thien_dao' AND active;
UPDATE public.game_content_configs SET payload = $tr366${json.dumps(payloads['tribulation'], ensure_ascii=False)}$tr366$::jsonb, updated_at = NOW() WHERE id = 'tribulation' AND active;
UPDATE public.game_content_configs SET payload = $ru366${json.dumps(payloads['ruins'], ensure_ascii=False)}$ru366$::jsonb, updated_at = NOW() WHERE id = 'ruins' AND active;
{enemy_cat_sync}
{readback}
{ending}
"""


def main():
    started = datetime.now().astimezone()
    p0 = json.loads(P0_REC_PATH.read_text(encoding="utf-8"))
    p1 = json.loads(P1_CAL_PATH.read_text(encoding="utf-8"))
    seed_v2 = json.loads(SEED_V2_PATH.read_text(encoding="utf-8"))
    mig378_body = MIG_378.read_text(encoding="utf-8").replace("BEGIN;", "").replace("COMMIT;", "")

    if ROLLBACK_ID:
        # Rollback from saved JSON backup file in server/tmp/
        bfile = ROOT / "tmp" / f"{ROLLBACK_ID}.json"
        if not bfile.exists():
            raise FileNotFoundError(f"Backup file not found: {bfile}")
        bak = json.loads(bfile.read_text(encoding="utf-8"))
        hero_r = "\n".join(
            f"UPDATE public.game_heroes SET attributes = $a${json.dumps(h['attributes'])}$a$::jsonb, "
            f"level_up_stats = $l${json.dumps(h['level_up_stats'])}$l$::jsonb, updated_at = NOW() WHERE id = '{h['id']}';"
            for h in bak["heroes"]
        )
        skill_r = "\n".join(
            f"UPDATE public.game_skills SET levels = $lv${json.dumps(s['levels'])}$lv$::jsonb, "
            f"data = $dt${json.dumps(s['data'])}$dt$::jsonb, scaling_config = '{{}}'::jsonb WHERE id = '{s['id']}';"
            if s.get("levels") is not None and s.get("data") is not None else
            f"UPDATE public.game_skills SET scaling_config = '{{}}'::jsonb WHERE id = '{s['id']}';"
            for s in bak["skills"]
        )
        rb_sql = f"""
BEGIN;
UPDATE public.game_config SET value = $p${json.dumps(bak['progression'], ensure_ascii=False)}$p$::jsonb WHERE key = 'progression';
{hero_r}
{skill_r}
UPDATE public.game_content_configs SET payload = $td${json.dumps(bak['thien_dao'], ensure_ascii=False)}$td$::jsonb WHERE id = 'thien_dao' AND active;
UPDATE public.game_content_configs SET payload = $tr${json.dumps(bak['tribulation'], ensure_ascii=False)}$tr$::jsonb WHERE id = 'tribulation' AND active;
UPDATE public.game_content_configs SET payload = $ru${json.dumps(bak['ruins'], ensure_ascii=False)}$ru$::jsonb WHERE id = 'ruins' AND active;
COMMIT;
"""
        psql(rb_sql)
        print(f"Rollback from {bfile} COMPLETED (player_v2_roster & log_economy untouched).")
        return

    pre = capture_snapshot()
    pre_hash = sha256_json(pre)
    backup_id = f"c366_backup_{started.strftime('%Y%m%d_%H%M%S')}"
    payloads = build_c366_payloads(pre, p0, p1, seed_v2)

    # 1) Always run dry-run rehearsal first (ROLLBACK)
    dry_sql = build_apply_sql(mig378_body, payloads, backup_id + "_dry1", pre_hash, pre, p0, commit=False)
    dry1 = json.loads([l for l in psql(dry_sql).splitlines() if l.strip()][-1])

    # Verify assertions on dry1
    assert dry1["professions_count"] == 19, dry1
    assert dry1["playable_professions"] == 11, dry1
    assert dry1["creep_professions"] == 8, dry1
    assert dry1["heroes_v2_with_prof"] == 5, dry1
    assert dry1["hero_skills_weighted"] == 20, dry1
    assert dry1["thien_dao_fv"] == 2 and dry1["thien_dao_prof"] == "phap_tu", dry1
    assert dry1["boss_in_creep_dao_violations"] == 0, dry1
    assert dry1["creep_in_playable_dao_violations"] == 0, dry1
    assert dry1["roster_digest"] == pre["roster_digest"], "player_v2_roster MUST NOT be mutated!"
    assert dry1["match_session_count"] == pre["match_session_count"], "match_session MUST NOT be mutated!"
    assert dry1["thien_dao_fight_count"] == pre["thien_dao_fight_count"], "thien_dao_fight MUST NOT be mutated!"
    assert dry1["validate_weights_100_ok"] is True
    assert dry1["validate_weights_120_songtu_ok"] is True
    assert dry1["validate_weights_120_other_reject"] is False

    # Verify clean rollback left DB hash 100% identical to pre_hash
    post_rb = capture_snapshot()
    rollback_clean = (sha256_json(post_rb) == pre_hash)
    assert rollback_clean, "Dry-run ROLLBACK did not restore exact pre_hash!"

    # 2) Idempotency rehearsal: apply payloads TWICE in one rolled-back txn & verify identical state_hash
    dry2 = None
    idempotent_ok = False
    if VERIFY_IDEM:
        # Simulate second run by building payloads from post-run state
        sim_post_pre = deepcopy(pre)
        sim_post_pre["progression"] = payloads["progression"]
        sim_post_pre["heroes"] = payloads["heroes"]
        sim_post_pre["skills"] = payloads["skills"]
        sim_post_pre["thien_dao"] = payloads["thien_dao"]
        sim_post_pre["tribulation"] = payloads["tribulation"]
        sim_post_pre["ruins"] = payloads["ruins"]
        payloads_run2 = build_c366_payloads(sim_post_pre, p0, p1, seed_v2)
        dry_sql_2 = build_apply_sql(mig378_body, payloads_run2, backup_id + "_dry2", pre_hash, sim_post_pre, p0, commit=False)
        dry2 = json.loads([l for l in psql(dry_sql_2).splitlines() if l.strip()][-1])
        idempotent_ok = (dry1["state_hash"] == dry2["state_hash"])
        assert idempotent_ok, f"Idempotency failed: run1={dry1['state_hash']} vs run2={dry2['state_hash']}"

    applied_result = None
    backup_file = None
    if APPLY:
        backup_dir = ROOT / "tmp"
        backup_dir.mkdir(parents=True, exist_ok=True)
        backup_file = backup_dir / f"{backup_id}.json"
        backup_file.write_text(json.dumps(pre, indent=2, ensure_ascii=False), encoding="utf-8")

        apply_sql = build_apply_sql(mig378_body, payloads, backup_id, pre_hash, pre, p0, commit=True)
        applied_result = json.loads([l for l in psql(apply_sql).splitlines() if l.strip()][-1])
        assert applied_result["state_hash"] == dry1["state_hash"]

        # Sync seed JSON file with C366 V2 profiles so fresh installs match DB 100%
        SEED_V2_PATH.write_text(json.dumps(payloads["seed_v2_next"], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    report = {
        "generated_at": started.isoformat(),
        "mode": "APPLY" if APPLY else "DRY_RUN",
        "backup_id": backup_id,
        "backup_file": str(backup_file) if backup_file else None,
        "pre_hash": pre_hash,
        "dry_run_1": dry1,
        "dry_run_2_idempotency": dry2,
        "idempotent_hash_match": idempotent_ok,
        "rollback_rehearsal_clean": rollback_clean,
        "applied_readback": applied_result,
    }
    OUT_REPORT.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"=== C366 P2 MIGRATION ({report['mode']}) PASS ===")
    print("Dry-run 1:", json.dumps(dry1, indent=2))
    print(f"Idempotency 2x match: {idempotent_ok} | Rollback rehearsal clean: {rollback_clean}")
    if APPLY:
        print(f"Applied & backed up to: {backup_file}")
        print(f"Synced seed: {SEED_V2_PATH}")


if __name__ == "__main__":
    main()
