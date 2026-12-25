#!/usr/bin/env python3
"""
Phase 1 Data Hygiene Script:
1. Removes 56 redundant pure-stat/innate enemy_trait skills (Group A: 25 + Group B: 25 + damage_reflect: 6).
2. Applies deduplicated Stat Engine V2 compensation (base_attributes & growth_per_level, rounded to 4 decimals)
   to every species that previously carried any removed passive (preserving formula_version=2, balance_stats,
   balance_x, and attack_speed in spd_points).
3. Strips removed skill IDs from:
   - enemy_skill_catalog (DELETE)
   - enemy_catalog_state.metadata->'framework' (native_defaults, enemy_skill_bindings, loadout_templates)
   - enemy_stage_entries (data.skills, data.skills_by_element, data.difficulty_overrides.*)
   - game_stage_waves (entries[*].skills, skills_by_element, difficulty_overrides.*)
   - game_config.progression.enemy_framework (skill_atlas, native_defaults, enemy_skill_bindings, loadout_templates)
4. Normalizes all 10 Arc 7 stages (stage_7_01..stage_7_10) from inline skills_by_element to shared
   loadout_template_id entries in both game_stage_waves and enemy_stage_entries.
5. Bumps enemy_catalog_releases (v+1), enemy_catalog_state (active_release, revision),
   game_config.progression.enemy_framework.catalog_version, and remote_config_releases (config_version+1).

Usage:
  python server/tools/phase1_cleanup_passives_and_arc7.py --dry-run
  python server/tools/phase1_cleanup_passives_and_arc7.py --apply --report server/tools/phase1_report.json
"""
import argparse
import copy
import hashlib
import json
import os
import subprocess
import sys

PG_CONTAINER = os.environ.get("PG_CONTAINER", "ttl-data-dev-postgres-1")
PG_USER = os.environ.get("PG_USER", "nakama")
PG_DB = os.environ.get("PG_DB", "nakama")

REMOVE_TRAITS = {
    # Group A (25)
    "max_hp_buff",
    "defense_buff",
    "regeneration",
    "boss_elemental_resistance",
    # Group B (25)
    "debuff_resistance",
    "beast_bloodline",
    "haste",
    "pierce_guard",
    # Extra confirmed (6)
    "damage_reflect",
}

DIFFS = ("normal", "epic", "legend")


def round4(x):
    return round(float(x), 4)


def psql_json(sql):
    proc = subprocess.run(
        ["docker", "exec", "-i", PG_CONTAINER, "psql", "-U", PG_USER, "-d", PG_DB, "-v", "ON_ERROR_STOP=1", "-At"],
        input=sql.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    out = proc.stdout.decode("utf-8").strip()
    return json.loads(out) if out else None


def psql_exec_file(sql_bytes):
    proc = subprocess.run(
        ["docker", "exec", "-i", PG_CONTAINER, "psql", "-U", PG_USER, "-d", PG_DB, "-v", "ON_ERROR_STOP=1"],
        input=sql_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr.decode("utf-8", errors="replace"))
        sys.exit(proc.returncode)
    return proc.stdout.decode("utf-8", errors="replace")


def sql_json_lit(obj):
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    tag = "j"
    while f"${tag}$" in raw:
        tag += "x"
    return f"${tag}${raw}${tag}$::jsonb"


def sql_text_lit(s):
    return "'" + str(s).replace("'", "''") + "'"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--report", default="")
    args = parser.parse_args()
    if not args.apply and not args.dry_run:
        args.dry_run = True

    # 1. Load current DB state
    fw = psql_json("SELECT (value->'enemy_framework')::text FROM game_config WHERE key='progression';")
    meta = psql_json("SELECT metadata::text FROM enemy_catalog_state WHERE id=1;")
    state_hdr = psql_json("SELECT json_build_object('revision', revision, 'active_release', active_release)::text FROM enemy_catalog_state WHERE id=1;")
    cat_rows = psql_json("SELECT COALESCE(json_agg(json_build_object('id', id, 'data', data, 'active', active) ORDER BY id), '[]'::json)::text FROM enemy_catalog;")
    skill_rows = psql_json("SELECT COALESCE(json_agg(json_build_object('id', id, 'data', data, 'active', active) ORDER BY id), '[]'::json)::text FROM enemy_skill_catalog;")
    waves_rows = psql_json("SELECT COALESCE(json_agg(json_build_object('stage_id', stage_id, 'wave_index', wave_index, 'entries', entries) ORDER BY stage_id, wave_index), '[]'::json)::text FROM game_stage_waves;")
    ese_rows = psql_json("SELECT COALESCE(json_agg(json_build_object('id', id, 'data', data, 'active', active) ORDER BY id), '[]'::json)::text FROM enemy_stage_entries;")

    atlas = fw.get("skill_atlas", {})
    cat_by_id = {r["id"]: r for r in cat_rows}
    meta_fw = copy.deepcopy(meta.get("framework") or {})
    meta_tpls = meta_fw.get("loadout_templates") or {}
    fw_tpls = fw.get("loadout_templates") or {}
    merged_tpls = copy.deepcopy(fw_tpls)
    for k, v in meta_tpls.items():
        merged_tpls.setdefault(k, copy.deepcopy(v))

    # 2. Identify exact 56 skills to remove
    removed_skills = {}
    for sid, s in sorted(atlas.items()):
        if s.get("executor") != "enemy_trait":
            continue
        lvls = s.get("levels") or []
        p0 = (lvls[0].get("payload") or {}) if lvls else {}
        params = p0.get("params") or {}
        if "behaviour" in params:
            continue
        pid = p0.get("id")
        if pid in REMOVE_TRAITS:
            removed_skills[sid] = {
                "id": sid,
                "trait_id": pid,
                "display_name": s.get("display_name", ""),
                "levels": lvls,
            }

    if len(removed_skills) != 56:
        raise RuntimeError(f"Expected 56 removed skills, found {len(removed_skills)}")

    print(f"Identified {len(removed_skills)} skills to remove:")
    by_trait = {}
    for sid, info in removed_skills.items():
        by_trait.setdefault(info["trait_id"], []).append(sid)
    for tid, lst in sorted(by_trait.items()):
        print(f"  {tid:28s}: {len(lst)}")

    # 3. Collect max level of each removed skill used per species (via bindings, waves, templates)
    # species_id -> trait_id -> (skill_id, max_level, params)
    species_traits = {}

    def record_ref(sp_id, ref):
        if not isinstance(ref, dict):
            return
        sid = ref.get("skill_id")
        if sid not in removed_skills:
            return
        if not sp_id or sp_id not in cat_by_id:
            return
        info = removed_skills[sid]
        tid = info["trait_id"]
        lvl_num = int(ref.get("level") or 1)
        lvls = info["levels"]
        chosen = lvls[0] if lvls else {}
        for lrow in lvls:
            if int(lrow.get("level") or 0) == lvl_num:
                chosen = lrow
                break
        params = ((chosen.get("payload") or {}).get("params") or {})
        cur = species_traits.setdefault(sp_id, {}).get(tid)
        if cur is None or lvl_num > cur[1]:
            species_traits[sp_id][tid] = (sid, lvl_num, params)

    def scan_ref_list(sp_id, refs):
        if isinstance(refs, list):
            for r in refs:
                record_ref(sp_id, r)

    def scan_entry_for_traits(entry, sp_key):
        sp_id = entry.get(sp_key)
        # Resolve visual_definition_id alias? No, only exact species_id in enemy_catalog
        if entry.get("loadout_template_id"):
            tpl = merged_tpls.get(entry["loadout_template_id"]) or {}
            for refs in tpl.values():
                scan_ref_list(sp_id, refs)
        if isinstance(entry.get("skills_by_element"), dict):
            for refs in entry["skills_by_element"].values():
                scan_ref_list(sp_id, refs)
        if isinstance(entry.get("skills"), list):
            scan_ref_list(sp_id, entry["skills"])
        for d in DIFFS:
            ov = (entry.get("difficulty_overrides") or {}).get(d)
            if not isinstance(ov, dict):
                continue
            if ov.get("loadout_template_id"):
                tpl = merged_tpls.get(ov["loadout_template_id"]) or {}
                for refs in tpl.values():
                    scan_ref_list(sp_id, refs)
            if isinstance(ov.get("skills_by_element"), dict):
                for refs in ov["skills_by_element"].values():
                    scan_ref_list(sp_id, refs)
            if isinstance(ov.get("skills"), list):
                scan_ref_list(sp_id, ov["skills"])

    # Scan enemy_skill_bindings (keyed by species_id or visual_definition_id)
    vis_to_species = {}
    for sp_id, r in cat_by_id.items():
        vd = (r["data"] or {}).get("visual_set_id")
        if vd:
            vis_to_species.setdefault(vd, []).append(sp_id)

    for bkey, bval in (fw.get("enemy_skill_bindings") or {}).items():
        targets = [bkey] if bkey in cat_by_id else vis_to_species.get(bkey, [])
        for sp_id in targets:
            for slot in ("generic_skills", "boss_skills"):
                scan_ref_list(sp_id, (bval or {}).get(slot))
            if isinstance((bval or {}).get("attack_skill"), dict):
                record_ref(sp_id, bval["attack_skill"])

    for wr in waves_rows:
        for e in (wr.get("entries") or []):
            scan_entry_for_traits(e, "species_id")

    print(f"\nSpecies affected by removed traits: {len(species_traits)}")

    # 4. Compute Stat Engine V2 compensation per species
    updated_species = {}
    comp_log = []
    for sp_id in sorted(species_traits.keys()):
        traits = species_traits[sp_id]
        data = copy.deepcopy(cat_by_id[sp_id]["data"])
        base = data.setdefault("base_attributes", {})
        growth = data.setdefault("growth_per_level", {})

        hp_mul = 1.0
        atk_mul = 1.0
        def_mul = 1.0
        def_flat = 0.0
        spd_mul = 1.0
        regen_add_10s = 0.0
        elem_res_add = 0.0

        applied = []
        for tid, (sid, lvl_num, p) in sorted(traits.items()):
            if tid == "max_hp_buff":
                m = float(p.get("max_hp_multiplier") or 1.0)
                if m > 1.0:
                    hp_mul *= min(m, 1.35)
                    applied.append(f"{tid}(lvl={lvl_num},hp*={m})")
            elif tid == "defense_buff":
                m = float(p.get("def_multiplier") or 1.0)
                f = float(p.get("def_flat") or 0.0)
                if m > 1.0:
                    def_mul *= min(m, 1.5)
                if f > 0.0:
                    def_flat += f
                applied.append(f"{tid}(lvl={lvl_num},def*={m},+{f})")
            elif tid == "regeneration":
                per_sec = float(p.get("percent_max_hp_per_sec") or 0.0)
                # regen_percent_per_10s in Enemy.gd is a ratio clamped to [0.0, 0.1]
                if per_sec > 0.0:
                    regen_add_10s += per_sec * 10.0
                    applied.append(f"{tid}(lvl={lvl_num},regen10s+={round4(per_sec * 10.0)})")
            elif tid == "boss_elemental_resistance":
                bonus = float(p.get("element_resist_bonus_pct") or 0.0)
                if bonus > 0.0:
                    elem_res_add += bonus
                    applied.append(f"{tid}(lvl={lvl_num},elem_res+={bonus})")
            elif tid == "beast_bloodline":
                am = float(p.get("atk_multiplier") or 1.0)
                sm = float(p.get("move_speed_multiplier") or 1.0)
                thr = float(p.get("hp_below_pct") or 0.3)
                thr = max(0.0, min(thr, 1.0))
                if am > 1.0:
                    atk_mul *= 1.0 + (am - 1.0) * thr
                if sm > 1.0:
                    spd_mul *= 1.0 + (sm - 1.0) * thr
                applied.append(f"{tid}(lvl={lvl_num},atk*={round4(1+(am-1)*thr)},mspd*={round4(1+(sm-1)*thr)})")
            elif tid == "haste":
                sm = float(p.get("move_speed_multiplier") or 1.0)
                thr = float(p.get("hp_below_pct") or 0.5)
                thr = max(0.0, min(thr, 1.0))
                if sm > 1.0:
                    spd_mul *= 1.0 + (sm - 1.0) * thr
                applied.append(f"{tid}(lvl={lvl_num},mspd*={round4(1+(sm-1)*thr)})")
            elif tid == "pierce_guard":
                def_mul *= 1.08
                hp_mul *= 1.05
                applied.append(f"{tid}(lvl={lvl_num},hp*=1.05,def*=1.08)")
            elif tid == "damage_reflect":
                hp_mul *= 1.05
                def_mul *= 1.05
                applied.append(f"{tid}(lvl={lvl_num},hp*=1.05,def*=1.05)")
            elif tid == "debuff_resistance":
                applied.append(f"{tid}(lvl={lvl_num},removed_no_stat_mul)")

        before_snap = {
            "hp": base.get("hp"), "g_hp": growth.get("hp"),
            "atk": base.get("atk"), "g_atk": growth.get("atk"),
            "def": base.get("def"), "g_def": growth.get("def"),
            "move_speed": base.get("move_speed"),
            "regen_10s": base.get("regen_percent_per_10s", 0),
            "elem_res": base.get("element_resist_pct", 0),
        }

        if hp_mul != 1.0:
            base["hp"] = round4(float(base.get("hp") or 0) * hp_mul)
            if "hp" in growth:
                growth["hp"] = round4(float(growth.get("hp") or 0) * hp_mul)
        if atk_mul != 1.0:
            base["atk"] = round4(float(base.get("atk") or 0) * atk_mul)
            if "atk" in growth:
                growth["atk"] = round4(float(growth.get("atk") or 0) * atk_mul)
        if def_mul != 1.0 or def_flat != 0.0:
            base["def"] = round4(float(base.get("def") or 0) * def_mul + def_flat)
            if "def" in growth:
                growth["def"] = round4(float(growth.get("def") or 0) * def_mul)
        if spd_mul != 1.0:
            base["move_speed"] = round4(float(base.get("move_speed") or 0) * spd_mul)
        if regen_add_10s > 0.0:
            cur_r = float(base.get("regen_percent_per_10s") or 0.0)
            base["regen_percent_per_10s"] = round4(min(0.1, cur_r + regen_add_10s))
        if elem_res_add > 0.0:
            cur_er = float(base.get("element_resist_pct") or 0.0)
            base["element_resist_pct"] = round4(min(75.0, cur_er + elem_res_add))

        after_snap = {
            "hp": base.get("hp"), "g_hp": growth.get("hp"),
            "atk": base.get("atk"), "g_atk": growth.get("atk"),
            "def": base.get("def"), "g_def": growth.get("def"),
            "move_speed": base.get("move_speed"),
            "regen_10s": base.get("regen_percent_per_10s", 0),
            "elem_res": base.get("element_resist_pct", 0),
        }

        if after_snap != before_snap:
            updated_species[sp_id] = data
        comp_log.append({"species_id": sp_id, "applied": applied, "before": before_snap, "after": after_snap})

    print(f"Species with stat changes: {len(updated_species)}")
    for item in comp_log[:10]:
        print(f"  {item['species_id']}: {', '.join(item['applied'])}")
    if len(comp_log) > 10:
        print(f"  ... +{len(comp_log)-10} more")

    # 5. Strip removed skills from skill_atlas, native_defaults, enemy_skill_bindings, loadout_templates
    new_fw = copy.deepcopy(fw)
    new_atlas = new_fw.get("skill_atlas") or {}
    for sid in removed_skills:
        new_atlas.pop(sid, None)

    def strip_refs(refs):
        if not isinstance(refs, list):
            return refs, 0
        kept = [r for r in refs if not (isinstance(r, dict) and r.get("skill_id") in removed_skills)]
        return kept, len(refs) - len(kept)

    ndef_removed = []
    for slot in ("enemy_skills", "boss_skills"):
        nd_slot = (new_fw.get("native_defaults") or {}).get(slot)
        if isinstance(nd_slot, dict):
            for k in list(nd_slot.keys()):
                if (nd_slot[k] or {}).get("skill_id") in removed_skills:
                    ndef_removed.append(f"{slot}.{k}")
                    del nd_slot[k]

    esb_stripped = 0
    for bkey, bval in (new_fw.get("enemy_skill_bindings") or {}).items():
        if not isinstance(bval, dict):
            continue
        for slot in ("generic_skills", "boss_skills"):
            if isinstance(bval.get(slot), list):
                bval[slot], n = strip_refs(bval[slot])
                esb_stripped += n
        if isinstance(bval.get("attack_skill"), dict) and bval["attack_skill"].get("skill_id") in removed_skills:
            bval["attack_skill"] = None
            esb_stripped += 1

    tpl_stripped = 0
    new_tpls = new_fw.get("loadout_templates") or {}
    for tid, tval in new_tpls.items():
        if not isinstance(tval, dict):
            continue
        for el in list(tval.keys()):
            tval[el], n = strip_refs(tval[el])
            tpl_stripped += n

    # Sync species data into new_fw.species (runtime species format keeps visual_definition_id)
    for sp_id, new_data in updated_species.items():
        if sp_id in (new_fw.get("species") or {}):
            sp_rt = new_fw["species"][sp_id]
            sp_rt["base_attributes"] = copy.deepcopy(new_data["base_attributes"])
            sp_rt["growth_per_level"] = copy.deepcopy(new_data["growth_per_level"])

    # 6. Strip removed skills from game_stage_waves AND normalize Arc 7 inline skills_by_element -> loadout_template_id
    arc7_tpl_by_sig = {}
    arc7_tpl_created = {}

    def get_or_create_arc7_tpl(sp_id, sbe):
        sig = json.dumps(sbe, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        if sig in arc7_tpl_by_sig:
            return arc7_tpl_by_sig[sig]
        digest = hashlib.sha256(sig.encode("utf-8")).hexdigest()[:8]
        short_sp = sp_id.replace("a7_arc7_", "")[:28]
        tid = f"arc7_tpl_{short_sp}_{digest}"
        while tid in new_tpls and json.dumps(new_tpls[tid], sort_keys=True, separators=(",", ":"), ensure_ascii=False) != sig:
            tid = f"arc7_tpl_{short_sp}_{digest}_{len(arc7_tpl_created)}"
        new_tpls[tid] = copy.deepcopy(sbe)
        arc7_tpl_by_sig[sig] = tid
        arc7_tpl_created[tid] = sbe
        return tid

    def clean_and_template_entry(entry, stage_id, sp_key):
        changed = False
        removed_cnt = 0
        sp_id = str(entry.get(sp_key) or "unknown")
        is_arc7 = stage_id.startswith("stage_7_")

        if isinstance(entry.get("skills"), list):
            new_s, n = strip_refs(entry["skills"])
            if n:
                entry["skills"] = new_s
                removed_cnt += n
                changed = True
        if isinstance(entry.get("skills_by_element"), dict):
            sbe = entry["skills_by_element"]
            for el in list(sbe.keys()):
                sbe[el], n = strip_refs(sbe[el])
                if n:
                    removed_cnt += n
                    changed = True
            if is_arc7:
                tid = get_or_create_arc7_tpl(sp_id, sbe)
                del entry["skills_by_element"]
                entry["loadout_template_id"] = tid
                changed = True

        ovs = entry.get("difficulty_overrides")
        if isinstance(ovs, dict):
            for d in DIFFS:
                ov = ovs.get(d)
                if not isinstance(ov, dict):
                    continue
                if isinstance(ov.get("skills"), list):
                    new_s, n = strip_refs(ov["skills"])
                    if n:
                        ov["skills"] = new_s
                        removed_cnt += n
                        changed = True
                if isinstance(ov.get("skills_by_element"), dict):
                    sbe = ov["skills_by_element"]
                    for el in list(sbe.keys()):
                        sbe[el], n = strip_refs(sbe[el])
                        if n:
                            removed_cnt += n
                            changed = True
                    if is_arc7:
                        tid = get_or_create_arc7_tpl(sp_id, sbe)
                        del ov["skills_by_element"]
                        ov["loadout_template_id"] = tid
                        changed = True
        return changed, removed_cnt

    updated_waves = []
    wave_refs_removed = 0
    for wr in waves_rows:
        entries = copy.deepcopy(wr.get("entries") or [])
        w_changed = False
        for e in entries:
            ch, n = clean_and_template_entry(e, wr["stage_id"], "species_id")
            if ch:
                w_changed = True
            wave_refs_removed += n
        if w_changed:
            updated_waves.append({"stage_id": wr["stage_id"], "wave_index": wr["wave_index"], "entries": entries})

    updated_ese = []
    ese_refs_removed = 0
    for er in ese_rows:
        data = copy.deepcopy(er.get("data") or {})
        stage_id = str(data.get("stage_id") or "")
        ch, n = clean_and_template_entry(data, stage_id, "enemy_id")
        ese_refs_removed += n
        if ch:
            updated_ese.append({"id": er["id"], "data": data})

    print(f"\nnative_defaults removed: {ndef_removed}")
    print(f"enemy_skill_bindings refs stripped: {esb_stripped}")
    print(f"loadout_templates refs stripped: {tpl_stripped}")
    print(f"game_stage_waves updated: {len(updated_waves)} (refs stripped: {wave_refs_removed})")
    print(f"enemy_stage_entries updated: {len(updated_ese)} (refs stripped: {ese_refs_removed})")
    print(f"Arc 7 shared templates created: {len(arc7_tpl_created)}")
    print(f"Remaining skill_atlas size: {len(new_atlas)} (was {len(atlas)})")
    print(f"New enemy_framework bytes: {len(json.dumps(new_fw, separators=(',',':'), ensure_ascii=False).encode('utf-8'))} (was {len(json.dumps(fw, separators=(',',':'), ensure_ascii=False).encode('utf-8'))})")

    # Estimate Arc 7 stage_7_10 size after cleanup
    s710_bytes = 0
    s710_tpls = set()
    s710_map = {(w["stage_id"], w["wave_index"]): w["entries"] for w in updated_waves}
    for wr in waves_rows:
        if wr["stage_id"] == "stage_7_10":
            ents = s710_map.get(("stage_7_10", wr["wave_index"]), wr["entries"])
            s710_bytes += len(json.dumps(ents, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
            for e in ents:
                if e.get("loadout_template_id"):
                    s710_tpls.add(e["loadout_template_id"])
                for d in DIFFS:
                    ov = (e.get("difficulty_overrides") or {}).get(d) or {}
                    if ov.get("loadout_template_id"):
                        s710_tpls.add(ov["loadout_template_id"])
    print(f"stage_7_10 entries bytes after cleanup: {s710_bytes} B (was 1,690,600 B), distinct templates: {len(s710_tpls)}")

    report = {
        "removed_skill_count": len(removed_skills),
        "removed_skills": sorted(
            [{"id": k, "trait_id": v["trait_id"], "display_name": v["display_name"]} for k, v in removed_skills.items()],
            key=lambda x: (x["trait_id"], x["id"]),
        ),
        "native_defaults_removed": ndef_removed,
        "species_compensated": comp_log,
        "arc7_templates_created": sorted(arc7_tpl_created.keys()),
        "stats": {
            "atlas_before": len(atlas),
            "atlas_after": len(new_atlas),
            "fw_bytes_before": len(json.dumps(fw, separators=(",", ":"), ensure_ascii=False).encode("utf-8")),
            "fw_bytes_after": len(json.dumps(new_fw, separators=(",", ":"), ensure_ascii=False).encode("utf-8")),
            "waves_updated": len(updated_waves),
            "ese_updated": len(updated_ese),
            "wave_refs_removed": wave_refs_removed,
            "ese_refs_removed": ese_refs_removed,
            "esb_refs_removed": esb_stripped,
            "tpl_refs_removed": tpl_stripped,
            "stage_7_10_bytes_after": s710_bytes,
            "stage_7_10_templates": len(s710_tpls),
        },
    }
    if args.report:
        with open(args.report, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        print(f"Wrote report to {args.report}")

    if not args.apply:
        print("\n[DRY-RUN] No database changes made.")
        return

    # 7. Build atomic SQL transaction applying both Draft + Runtime + Release bump
    # Sync metadata.framework
    new_meta_fw = copy.deepcopy(meta_fw)
    new_meta_fw["native_defaults"] = copy.deepcopy(new_fw["native_defaults"])
    new_meta_fw["enemy_skill_bindings"] = copy.deepcopy(new_fw["enemy_skill_bindings"])
    new_meta_fw["loadout_templates"] = copy.deepcopy(new_fw["loadout_templates"])
    new_meta_fw.pop("species", None)
    new_meta_fw.pop("skill_atlas", None)
    new_meta = copy.deepcopy(meta)
    new_meta["framework"] = new_meta_fw
    new_meta.pop("runtime_version", None)
    new_meta["phase1_passive_cleanup_20261224"] = {
        "removed_skills": len(removed_skills),
        "species_compensated": len(updated_species),
        "arc7_templates_created": len(arc7_tpl_created),
    }

    old_rel = int(state_hdr["active_release"])
    old_rev = int(state_hdr["revision"])

    sql_lines = ["BEGIN;"]
    # Delete 56 removed skills from enemy_skill_catalog
    del_ids = ",".join(sql_text_lit(sid) for sid in sorted(removed_skills.keys()))
    sql_lines.append(f"DELETE FROM enemy_skill_catalog WHERE id IN ({del_ids});")

    # Update enemy_catalog for compensated species
    for sp_id, new_data in sorted(updated_species.items()):
        sql_lines.append(
            f"UPDATE enemy_catalog SET data={sql_json_lit(new_data)}, revision=revision+1, updated_at=NOW() WHERE id={sql_text_lit(sp_id)};"
        )

    # Update game_stage_waves
    for wr in updated_waves:
        sql_lines.append(
            f"UPDATE game_stage_waves SET entries={sql_json_lit(wr['entries'])} WHERE stage_id={sql_text_lit(wr['stage_id'])} AND wave_index={int(wr['wave_index'])};"
        )

    # Update enemy_stage_entries
    for er in updated_ese:
        sql_lines.append(
            f"UPDATE enemy_stage_entries SET data={sql_json_lit(er['data'])}, revision=revision+1, updated_at=NOW() WHERE id={sql_text_lit(er['id'])};"
        )

    # Update enemy_catalog_state.metadata
    sql_lines.append(
        f"UPDATE enemy_catalog_state SET metadata={sql_json_lit(new_meta)} WHERE id=1;"
    )

    # Bump enemy_catalog_releases & remote_config_releases & game_config.progression.enemy_framework
    sql_lines.append(f"""
DO $$
DECLARE
  v_ver BIGINT;
  v_cfg_ver BIGINT;
  v_fw JSONB := {sql_json_lit(new_fw)};
  v_snap JSONB;
BEGIN
  SELECT revision INTO v_ver FROM enemy_catalog_state WHERE id=1 FOR UPDATE;
  IF v_ver <> {old_rev} THEN RAISE EXCEPTION 'EC_CONFLICT'; END IF;
  v_ver := nextval(pg_get_serial_sequence('enemy_catalog_releases','version'));
  v_fw := jsonb_set(v_fw, '{{catalog_version}}', to_jsonb(v_ver::TEXT), TRUE);
  v_snap := jsonb_build_object(
    'framework', v_fw,
    'waves', (SELECT COALESCE(jsonb_agg(jsonb_build_object('stage_id', stage_id, 'wave_index', wave_index, 'entries', entries) ORDER BY stage_id, wave_index), '[]'::jsonb) FROM game_stage_waves)
  );
  INSERT INTO enemy_catalog_releases(version, snapshot, created_by, note)
  VALUES(v_ver, v_snap, 'phase1_cleanup_script', 'Phase 1: remove 56 redundant passives with Stat Engine V2 compensation + Arc 7 loadout templates');
  UPDATE game_config SET value=jsonb_set(value, '{{enemy_framework}}', v_fw, TRUE), updated_at=NOW() WHERE key='progression';
  LOCK TABLE remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
  SELECT COALESCE(MAX(config_version), 0) + 1 INTO v_cfg_ver FROM remote_config_releases;
  INSERT INTO remote_config_releases(config_version, snapshot, min_app_version, latest_app_version, store_url, published_by)
  SELECT v_cfg_ver, jsonb_set(snapshot, '{{system,enemy_catalog_version}}', to_jsonb(v_ver::TEXT), TRUE), min_app_version, latest_app_version, store_url, 'phase1_cleanup_script'
  FROM remote_config_releases ORDER BY config_version DESC LIMIT 1;
  UPDATE enemy_catalog_state SET revision=revision+1, active_release=v_ver WHERE id=1;
  INSERT INTO enemy_catalog_audit(actor, operation, entity, entity_id, after_data, draft_revision)
  VALUES('phase1_cleanup_script', 'publish', 'release', v_ver::TEXT,
    jsonb_build_object('version', v_ver::TEXT, 'config_version', v_cfg_ver, 'removed_skills', 56, 'arc7_templates', {len(arc7_tpl_created)}),
    {old_rev + 1});
END $$;
""")
    sql_lines.append("COMMIT;")
    sql_bytes = "\n".join(sql_lines).encode("utf-8")
    print(f"\nApplying atomic SQL transaction ({len(sql_bytes):,} bytes)...")
    out = psql_exec_file(sql_bytes)
    print(out)

    new_st = psql_json("SELECT json_build_object('revision', revision, 'active_release', active_release, 'fw_ver', (SELECT value->'enemy_framework'->>'catalog_version' FROM game_config WHERE key='progression'), 'max_cfg', (SELECT MAX(config_version) FROM remote_config_releases), 'skill_cnt', (SELECT count(*) FROM enemy_skill_catalog))::text FROM enemy_catalog_state WHERE id=1;")
    print(f"[APPLIED] New state: {new_st}")


if __name__ == "__main__":
    main()
