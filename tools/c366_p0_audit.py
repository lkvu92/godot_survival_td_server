"""C366 P0 Read-Only Audit Tool.

Extracts read-only DB catalog state, compares against C310 seed profiles,
maps all Hero/Boss/Creep/Mode IDs & professions, scans Godot combat scripts
for direct ATK reads outside SkillValueService, and writes C366_P0_AUDIT.json.
"""
import hashlib
import json
import re
import subprocess
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
CLIENT = REPO / "client"
OUT_JSON = ROOT / "docs" / "reports" / "C366_P0_AUDIT.json"


def psql(sql: str) -> str:
    return subprocess.check_output(
        [
            "docker", "exec", "-i", "ttl-data-dev-postgres-1", "sh", "-c",
            'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama',
        ],
        input=sql,
        encoding="utf-8",
        timeout=60,
    ).strip()


def query_json(sql_expr: str):
    sql = f"BEGIN READ ONLY;\nSELECT ({sql_expr})::text;\nROLLBACK;\n"
    out = psql(sql)
    lines = [ln for ln in out.splitlines() if ln.strip()]
    return json.loads(lines[-1]) if lines else None


def scan_godot_damage_sources():
    patterns = [
        ("get_damage", re.compile(r"\bget_damage\s*\(")),
        ("direct_atk_attr", re.compile(r'(?:\.atk\b|get\("atk"|attributes\["atk"\]|_hero_attribute\([^,]+,\s*"atk")')),
        ("damage_pct_or_mult", re.compile(r"\b(damage_pct|damage_multiplier|dps_pct|dps_percent_atk|burn_dps_pct|poison_dps_pct)\b")),
    ]
    targets = [
        CLIENT / "src" / "managers" / "SkillManager.gd",
        CLIENT / "src" / "services" / "SkillValueService.gd",
        CLIENT / "src" / "services" / "SharedSkillService.gd",
        CLIENT / "src" / "services" / "CombatDamageService.gd",
        CLIENT / "src" / "services" / "CombatFormulaService.gd",
        CLIENT / "src" / "services" / "EnemyFramework.gd",
        CLIENT / "src" / "actors" / "Player.gd",
        CLIENT / "src" / "actors" / "Enemy.gd",
        CLIENT / "src" / "ui" / "AdminSpecialBossActor.gd",
        CLIENT / "src" / "ui" / "AdminOpponentSkills.gd",
        CLIENT / "src" / "ui" / "AdminSkillTest.gd",
        CLIENT / "src" / "combat",
        CLIENT / "src" / "tribulation",
    ]
    files = []
    for t in targets:
        if t.is_file():
            files.append(t)
        elif t.is_dir():
            files.extend(sorted(t.glob("*.gd")))

    hits = []
    for f in files:
        rel = str(f.relative_to(REPO)).replace("\\", "/")
        lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
        file_hits = {"file": rel, "direct_atk_outside_svs": [], "skill_damage_refs": []}
        for idx, line in enumerate(lines, 1):
            s = line.strip()
            if s.startswith("#"):
                continue
            if rel != "client/src/services/SkillValueService.gd" and patterns[1][1].search(line):
                file_hits["direct_atk_outside_svs"].append({"line": idx, "code": s[:140]})
            if patterns[0][1].search(line) or patterns[2][1].search(line):
                file_hits["skill_damage_refs"].append({"line": idx, "code": s[:140]})
        if file_hits["direct_atk_outside_svs"] or file_hits["skill_damage_refs"]:
            hits.append(file_hits)
    return hits


def main():
    tables = query_json(
        "SELECT COALESCE(jsonb_agg(table_name ORDER BY table_name), '[]'::jsonb) "
        "FROM information_schema.tables WHERE table_schema = 'public'"
    )

    table_set = set(tables or [])
    latest_rel_sql = "(SELECT to_jsonb(r) FROM public.remote_config_releases r ORDER BY 1 DESC LIMIT 1)" if "remote_config_releases" in table_set else "NULL"
    hero_skills_sql = "(SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY id), '[]'::jsonb) FROM public.game_skills s)" if "game_skills" in table_set else "'[]'::jsonb"
    enemy_cat_sql = "(SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY id), '[]'::jsonb) FROM public.enemy_catalog e)" if "enemy_catalog" in table_set else "'[]'::jsonb"
    enemy_skills_sql = "(SELECT COALESCE(jsonb_agg(to_jsonb(es) ORDER BY id), '[]'::jsonb) FROM public.enemy_skills es)" if "enemy_skills" in table_set else "'[]'::jsonb"

    db_snap = query_json(f"""
        SELECT jsonb_build_object(
            'game_config_keys', (SELECT COALESCE(jsonb_agg(key ORDER BY key), '[]'::jsonb) FROM public.game_config),
            'content_config_ids', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'active', active, 'updated_at', updated_at) ORDER BY id), '[]'::jsonb) FROM public.game_content_configs),
            'latest_release', {latest_rel_sql},
            'progression', (SELECT value FROM public.game_config WHERE key = 'progression'),
            'heroes', (SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY id), '[]'::jsonb) FROM public.game_heroes h),
            'hero_skills', {hero_skills_sql},
            'enemy_catalog', {enemy_cat_sql},
            'enemy_skills', {enemy_skills_sql},
            'thien_dao', (SELECT payload FROM public.game_content_configs WHERE id = 'thien_dao' LIMIT 1),
            'tribulation', (SELECT payload FROM public.game_content_configs WHERE id = 'tribulation' LIMIT 1),
            'ruins', (SELECT payload FROM public.game_content_configs WHERE id = 'ruins' AND active LIMIT 1),
            'player_v2_roster_count', (SELECT count(*) FROM public.storage WHERE collection = 'player_v2_roster'),
            'player_v2_roster_sample', (
                SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', user_id, 'key', key, 'value', value)), '[]'::jsonb)
                FROM (SELECT user_id, key, value FROM public.storage WHERE collection = 'player_v2_roster' LIMIT 50) t
            )
        )
    """)

    seed_v2 = json.loads((ROOT / "data" / "c310_stat_engine_v2_profiles.json").read_text(encoding="utf-8"))
    prog = db_snap["progression"] or {}
    db_v2 = prog.get("stat_engine_v2") or {}
    db_species = (prog.get("enemy_framework") or {}).get("species") or {}
    db_enemy_cat = {e["id"]: e for e in (db_snap.get("enemy_catalog") or [])}

    # Compare seed characters vs DB stat_engine_v2 characters vs game_heroes / enemy_framework.species
    seed_chars = seed_v2.get("characters") or {}
    db_chars = db_v2.get("characters") or {}

    hero_audit = []
    for h in db_snap.get("heroes") or []:
        hid = h["id"]
        c_seed = seed_chars.get(hid) or {}
        c_db = db_chars.get(hid) or {}
        hero_audit.append({
            "id": hid,
            "name": h.get("name"),
            "element": h.get("element"),
            "formula_version": h.get("formula_version"),
            "seed_profession": c_seed.get("profession_id"),
            "db_v2_profession": c_db.get("profession_id"),
            "allowed_roles": c_db.get("allowed_roles") or c_seed.get("allowed_roles"),
            "attributes": h.get("attributes"),
            "level_up_stats": h.get("level_up_stats"),
            "balance_x": h.get("balance_x"),
            "balance_stats": h.get("balance_stats"),
            "combat_rates_keys": list((h.get("combat_rates") or {}).keys()),
            "skills": h.get("skills"),
        })

    species_audit = []
    all_species_ids = sorted(set(db_species.keys()) | set(db_enemy_cat.keys()) | {k for k, v in seed_chars.items() if "hero" not in (v.get("allowed_roles") or []) or len(v.get("allowed_roles") or []) > 1})
    for sid in all_species_ids:
        if sid in {h["id"] for h in (db_snap.get("heroes") or [])}:
            continue
        sp = db_species.get(sid) or {}
        ec = (db_enemy_cat.get(sid) or {}).get("data") or {}
        sc = seed_chars.get(sid) or {}
        dc = db_chars.get(sid) or {}
        kind = ec.get("kind") or sp.get("kind") or ("boss" if "boss" in (sc.get("allowed_roles") or []) else "creep")
        species_audit.append({
            "id": sid,
            "in_enemy_framework": sid in db_species,
            "in_enemy_catalog": sid in db_enemy_cat,
            "in_seed_v2": sid in seed_chars,
            "in_db_v2": sid in db_chars,
            "kind": kind,
            "formula_version": sp.get("formula_version"),
            "allowed_roles_seed": sc.get("allowed_roles"),
            "allowed_roles_db": dc.get("allowed_roles"),
            "seed_profession": sc.get("profession_id"),
            "db_v2_profession": dc.get("profession_id"),
            "sp_profession": sp.get("profession_id"),
            "base_attributes": sp.get("base_attributes"),
            "growth_per_level": sp.get("growth_per_level"),
            "skills": sp.get("skills") or ec.get("skills"),
            "attack_skill": sp.get("attack_skill") or ec.get("attack_skill"),
        })

    # Mode bosses: tribulation, ruins, thien_dao
    trib = db_snap.get("tribulation") or {}
    trib_forms = []
    for f in (trib.get("forms") or []):
        if isinstance(f, dict):
            trib_forms.append({
                "id": f.get("id") or f.get("form_id") or f.get("name"),
                "name": f.get("name"),
                "formula_version": f.get("formula_version"),
                "profession_id": f.get("profession_id"),
                "base_attributes": f.get("base_attributes"),
                "growth_per_level": f.get("growth_per_level"),
                "skills": f.get("skills") or f.get("kit_id"),
            })

    ruins = db_snap.get("ruins") or {}
    ruins_bosses = []
    for arc in (ruins.get("arcs") or []):
        for stg in (arc.get("stages") or []):
            ruins_bosses.append({
                "arc_id": arc.get("id") or arc.get("arc_id"),
                "stage_id": stg.get("id") or stg.get("stage_id"),
                "boss_id": stg.get("boss_id") or stg.get("boss_species_id") or stg.get("species_id"),
                "boss_name": stg.get("boss_name") or stg.get("name"),
                "formula_version": stg.get("formula_version"),
                "profession_id": stg.get("profession_id"),
                "boss_base": stg.get("boss_base"),
                "boss_growth": stg.get("boss_growth"),
                "boss_skills": stg.get("boss_skills") or stg.get("skills"),
            })

    td = db_snap.get("thien_dao") or {}
    td_boss = {
        "boss_character": td.get("boss_character"),
        "boss_combat": td.get("boss_combat"),
        "boss_stats_reference": td.get("boss_stats_reference"),
        "skills": td.get("boss_skills") or td.get("skills"),
    }

    godot_scan = scan_godot_damage_sources()

    audit_doc = {
        "generated_at": datetime.now().astimezone().isoformat(),
        "contract": "C366",
        "version": "0.2.0",
        "phase": "P0",
        "public_tables": tables,
        "game_config_keys": db_snap.get("game_config_keys"),
        "content_config_ids": db_snap.get("content_config_ids"),
        "latest_release": db_snap.get("latest_release"),
        "persistent_leveling": prog.get("persistent_leveling"),
        "combat_leveling": prog.get("combat_leveling"),
        "combat_speed": prog.get("combat_speed"),
        "db_v2_professions": list((db_v2.get("professions") or {}).keys()),
        "seed_v2_professions": list((seed_v2.get("professions") or {}).keys()),
        "seed_vs_db_v2_hash_equal": (
            hashlib.sha256(json.dumps(seed_v2.get("characters"), sort_keys=True).encode()).hexdigest()
            == hashlib.sha256(json.dumps(db_v2.get("characters"), sort_keys=True).encode()).hexdigest()
        ),
        "heroes": hero_audit,
        "hero_skills_count": len(db_snap.get("hero_skills") or []),
        "hero_skills": db_snap.get("hero_skills") or [],
        "enemy_skills_count": len(db_snap.get("enemy_skills") or []),
        "species_summary": {
            "total": len(species_audit),
            "in_enemy_framework": sum(1 for x in species_audit if x["in_enemy_framework"]),
            "in_enemy_catalog": sum(1 for x in species_audit if x["in_enemy_catalog"]),
            "in_seed_v2": sum(1 for x in species_audit if x["in_seed_v2"]),
            "in_db_v2": sum(1 for x in species_audit if x["in_db_v2"]),
            "missing_from_v2": [x["id"] for x in species_audit if x["in_enemy_framework"] and not x["in_db_v2"]],
            "boss_count": sum(1 for x in species_audit if x["kind"] == "boss" or "boss" in (x["allowed_roles_seed"] or [])),
            "creep_count": sum(1 for x in species_audit if x["kind"] != "boss" and "boss" not in (x["allowed_roles_seed"] or [])),
        },
        "species": species_audit,
        "tribulation_forms": trib_forms,
        "ruins_bosses": ruins_bosses,
        "thien_dao_boss": td_boss,
        "player_v2_roster_count": db_snap.get("player_v2_roster_count"),
        "player_v2_roster_sample": db_snap.get("player_v2_roster_sample"),
        "godot_damage_scan": godot_scan,
    }

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(audit_doc, indent=2, ensure_ascii=False), encoding="utf-8")

    # Concise stdout summary
    print("=== C366 P0 AUDIT SUMMARY ===")
    print(f"Latest release: {audit_doc['latest_release']}")
    print(f"Persistent cap: {(audit_doc['persistent_leveling'] or {}).get('max_hero_level')}, Combat cap: {(audit_doc['combat_leveling'] or {}).get('max_level')}")
    print(f"Seed vs DB stat_engine_v2.characters equal: {audit_doc['seed_vs_db_v2_hash_equal']}")
    print(f"DB V2 professions ({len(audit_doc['db_v2_professions'])}): {audit_doc['db_v2_professions']}")
    print(f"Heroes ({len(hero_audit)}):")
    for h in hero_audit:
        a = h["attributes"] or {}
        g = h["level_up_stats"] or {}
        print(
            f"  {h['id']} ({h['name']}): fv={h['formula_version']} seed_prof={h['seed_profession']} db_prof={h['db_v2_profession']} "
            f"| base(HP={a.get('hp')}, ATK={a.get('atk')}, DEF={a.get('def')}, SPD={a.get('attack_speed')}) "
            f"| growth(HP={g.get('hp')}, ATK={g.get('atk')}, DEF={g.get('def')}, SPD={g.get('attack_speed')})"
        )
    print(f"Species summary: {audit_doc['species_summary']}")
    print(f"Tribulation forms: {len(trib_forms)} -> {[f['id'] for f in trib_forms]}")
    print(f"Ruins bosses: {len(ruins_bosses)} -> {[(r['stage_id'], r['boss_id'], r['boss_name']) for r in ruins_bosses]}")
    print(f"Thien Dao boss: {((td_boss.get('boss_character') or {}).get('id') or 'thien_dao_boss')} fv={((td_boss.get('boss_character') or {}).get('formula_version'))}")
    print(f"Hero skills in game_skills: {audit_doc['hero_skills_count']}, Enemy skills: {audit_doc['enemy_skills_count']}")
    print(f"player_v2_roster entries: {audit_doc['player_v2_roster_count']}")
    print(f"Godot files with direct ATK outside SkillValueService: {sum(1 for x in godot_scan if x['direct_atk_outside_svs'])}")
    for x in godot_scan:
        if x["direct_atk_outside_svs"]:
            print(f"  {x['file']}: {len(x['direct_atk_outside_svs'])} direct ATK refs")
    print(f"Full report written to: {OUT_JSON}")


if __name__ == "__main__":
    main()
