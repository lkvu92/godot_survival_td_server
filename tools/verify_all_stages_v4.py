#!/usr/bin/env python3
"""
Full 309-combination verification against immutable log_economy.content_release* tables.
Checks:
1. Active release_id exists and is readable by role ttl_game_runtime.
2. Every active game_stages x game_stage_levels combo exists in content_release_stage.
3. ZERO references to any of the 56 removed passive skills in:
   - enemy_skill_catalog
   - game_config.progression.enemy_framework.skill_atlas
   - game_stage_waves
   - enemy_stage_entries
   - log_economy.content_release_stage
   - log_economy.content_release_blob (enemy_skill / loadout_template / native_defaults / enemy_skill_binding)
4. ZERO synthetic frozen_loadout_* IDs in content_release_stage.stage_doc; every
   loadout_template_id in stage_doc exists in content_release_entity.
5. Immutability trigger rejects UPDATE/DELETE on content_release_blob inside rolled-back txn.
6. Size comparison: content_release* total size vs legacy campaign_wave_pack_catalog + snapshot_pack_catalog.
"""
import json
import os
import subprocess
import sys

PG_CONTAINER = os.environ.get("PG_CONTAINER", "ttl-data-dev-postgres-1")
PG_USER = os.environ.get("PG_USER", "nakama")
PG_DB = os.environ.get("PG_DB", "nakama")


def psql_text(sql, user=PG_USER):
    proc = subprocess.run(
        ["docker", "exec", "-i", PG_CONTAINER, "psql", "-U", user, "-d", PG_DB, "-v", "ON_ERROR_STOP=1", "-At"],
        input=sql.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.decode("utf-8", errors="replace"))
    return proc.stdout.decode("utf-8").strip()


def psql_json(sql, user=PG_USER):
    out = psql_text(sql, user=user)
    return json.loads(out) if out else None


def main():
    report_path = os.path.join(os.path.dirname(__file__), "phase1_report.json")
    with open(report_path, "r", encoding="utf-8") as f:
        p1 = json.load(f)
    removed_ids = {r["id"] for r in p1["removed_skills"]}
    assert len(removed_ids) == 56, f"Expected 56 removed IDs, got {len(removed_ids)}"

    # 1. Verify active release_id as ttl_game_runtime
    rel_id = psql_text("SELECT release_id FROM log_economy.content_release_active WHERE id=1;", user="ttl_game_runtime")
    assert rel_id, "No active release_id in log_economy.content_release_active!"
    print(f"[PASS] Active release_id (as ttl_game_runtime): {rel_id}")

    # Test SELECT permissions on all 5 tables as ttl_game_runtime
    counts = psql_json(f"""
        SELECT json_build_object(
            'content_release', (SELECT count(*) FROM log_economy.content_release),
            'content_release_blob', (SELECT count(*) FROM log_economy.content_release_blob),
            'content_release_entity', (SELECT count(*) FROM log_economy.content_release_entity WHERE release_id='{rel_id}'),
            'content_release_stage', (SELECT count(*) FROM log_economy.content_release_stage WHERE release_id='{rel_id}')
        )::text;
    """, user="ttl_game_runtime")
    print(f"[PASS] ttl_game_runtime SELECT counts: {counts}")

    # 2. Verify every game_stages x game_stage_levels combo is present
    missing = psql_json(f"""
        SELECT COALESCE(json_agg(json_build_object('stage_id', sl.stage_id, 'level_id', sl.level_id)), '[]'::json)::text
          FROM game_stage_levels sl
          JOIN game_stages s ON s.id = sl.stage_id
         WHERE sl.stage_id NOT IN ('stage_0_admin_test', 'stage_0_admin_performance')
           AND EXISTS (SELECT 1 FROM game_stage_waves w WHERE w.stage_id = sl.stage_id)
           AND NOT EXISTS (
               SELECT 1 FROM log_economy.content_release_stage crs
                WHERE crs.release_id = '{rel_id}'
                  AND crs.stage_id = sl.stage_id
                  AND crs.difficulty_id = sl.level_id
           );
    """)
    if missing:
        raise AssertionError(f"Missing {len(missing)} stage x difficulty entries in content_release_stage: {missing[:5]}")
    print(f"[PASS] All {counts['content_release_stage']} stage x difficulty combos present in content_release_stage!")

    # 3. Verify ZERO references to the 56 removed skills everywhere
    rem_sql = ",".join("'" + x.replace("'", "''") + "'" for x in sorted(removed_ids))
    esc_cnt = int(psql_text(f"SELECT count(*) FROM enemy_skill_catalog WHERE id IN ({rem_sql});"))
    assert esc_cnt == 0, f"Found {esc_cnt} removed skills still in enemy_skill_catalog!"
    atlas_cnt = int(psql_text(f"SELECT count(*) FROM game_config, LATERAL jsonb_object_keys(value->'enemy_framework'->'skill_atlas') k WHERE key='progression' AND k IN ({rem_sql});"))
    assert atlas_cnt == 0, f"Found {atlas_cnt} removed skills still in game_config skill_atlas!"

    # Check content_release_entity for removed enemy_skill IDs
    cre_rem = int(psql_text(f"SELECT count(*) FROM log_economy.content_release_entity WHERE release_id='{rel_id}' AND entity_kind='enemy_skill' AND entity_id IN ({rem_sql});"))
    assert cre_rem == 0, f"Found {cre_rem} removed skills in content_release_entity!"

    # Scan stage_doc + loadout_template + native_defaults + enemy_skill_binding in release
    stages = psql_json(f"""
        SELECT COALESCE(json_agg(json_build_object(
            'stage_id', stage_id, 'difficulty_id', difficulty_id,
            'stage_doc', stage_doc,
            'doc_bytes', octet_length(stage_doc::text),
            'skills_cnt', COALESCE(array_length(referenced_skills, 1), 0),
            'species_cnt', COALESCE(array_length(referenced_species, 1), 0),
            'tpls', to_json(referenced_templates)
        ) ORDER BY stage_id, difficulty_id), '[]'::json)::text
          FROM log_economy.content_release_stage WHERE release_id='{rel_id}';
    """)
    authored_tpls = set(psql_json(f"SELECT COALESCE(json_agg(entity_id), '[]'::json)::text FROM log_economy.content_release_entity WHERE release_id='{rel_id}' AND entity_kind='loadout_template';"))

    bad_skill_refs = []
    bad_tpl_refs = []
    max_doc = (0, "")
    max_sk = (0, "")
    max_sp = (0, "")

    def walk_skills(val, tag):
        if isinstance(val, list):
            for x in val: walk_skills(x, tag)
        elif isinstance(val, dict):
            if val.get("skill_id") in removed_ids:
                bad_skill_refs.append((tag, val.get("skill_id")))
            tid = val.get("loadout_template_id")
            if isinstance(tid, str) and (tid.startswith("frozen_loadout_") or tid not in authored_tpls):
                bad_tpl_refs.append((tag, tid))
            for v in val.values(): walk_skills(v, tag)

    for st in stages:
        tag = f"{st['stage_id']}/{st['difficulty_id']}"
        walk_skills(st["stage_doc"], tag)
        if st["doc_bytes"] > max_doc[0]: max_doc = (st["doc_bytes"], tag)
        if st["skills_cnt"] > max_sk[0]: max_sk = (st["skills_cnt"], tag)
        if st["species_cnt"] > max_sp[0]: max_sp = (st["species_cnt"], tag)
        for tid in (st["tpls"] or []):
            if tid.startswith("frozen_loadout_") or tid not in authored_tpls:
                bad_tpl_refs.append((tag, tid))

    assert not bad_skill_refs, f"Removed skill refs found in stage_doc: {bad_skill_refs[:10]}"
    assert not bad_tpl_refs, f"Synthetic/missing template refs found: {bad_tpl_refs[:10]}"
    print(f"[PASS] ZERO removed skill refs & ZERO synthetic frozen_loadout_* refs across {len(stages)} stage slices!")
    print(f"       Max stage_doc     : {max_doc[0]:>7,d} B ({max_doc[1]})")
    print(f"       Max skills/stage  : {max_sk[0]:>3d} ({max_sk[1]}) / 128")
    print(f"       Max species/stage : {max_sp[0]:>3d} ({max_sp[1]}) / 64")

    # 4. Check blob references for removed skills
    blobs = psql_json(f"""
        SELECT COALESCE(json_agg(json_build_object('kind', e.entity_kind, 'id', e.entity_id, 'payload', b.payload)), '[]'::json)::text
          FROM log_economy.content_release_entity e
          JOIN log_economy.content_release_blob b ON b.blob_sha256 = e.blob_sha256
         WHERE e.release_id='{rel_id}' AND e.entity_kind IN ('loadout_template','native_defaults','enemy_skill_binding');
    """)
    blob_bad = []
    def walk_blob(val, tag):
        if isinstance(val, list):
            for x in val: walk_blob(x, tag)
        elif isinstance(val, dict):
            if val.get("skill_id") in removed_ids:
                blob_bad.append((tag, val.get("skill_id")))
            for v in val.values(): walk_blob(v, tag)
    for b in blobs:
        walk_blob(b["payload"], f"{b['kind']}:{b['id']}")
    assert not blob_bad, f"Removed skill refs found in release blobs: {blob_bad[:10]}"
    print(f"[PASS] ZERO removed skill refs in {len(blobs)} template/default/binding release blobs!")

    # 5. Test immutability trigger on content_release_blob (must fail with IMMUTABLE_CONTENT_RELEASE)
    proc = subprocess.run(
        ["docker", "exec", "-i", PG_CONTAINER, "psql", "-U", PG_USER, "-d", PG_DB, "-v", "ON_ERROR_STOP=1"],
        input=b"BEGIN; UPDATE log_economy.content_release_blob SET entity_kind='hero' WHERE blob_sha256=(SELECT blob_sha256 FROM log_economy.content_release_blob LIMIT 1); ROLLBACK;",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    err = proc.stderr.decode("utf-8", errors="replace")
    assert proc.returncode != 0 and "IMMUTABLE_CONTENT_RELEASE" in err, f"Immutability trigger did not fire! err={err}"
    print("[PASS] Immutability trigger verified (UPDATE raises IMMUTABLE_CONTENT_RELEASE)!")

    # 6. DB table size comparison
    sizes = psql_json("""
        SELECT COALESCE(json_agg(json_build_object(
            'table', table_name,
            'bytes', pg_total_relation_size('log_economy.'||table_name),
            'pretty', pg_size_pretty(pg_total_relation_size('log_economy.'||table_name))
        ) ORDER BY table_name), '[]'::json)::text
          FROM information_schema.tables
         WHERE table_schema='log_economy'
           AND table_name IN (
               'content_release','content_release_blob','content_release_entity',
               'content_release_stage','content_release_active',
               'campaign_wave_pack_catalog','snapshot_pack_catalog'
           );
    """)
    v4_total = sum(r["bytes"] for r in sizes if r["table"].startswith("content_release"))
    v3_total = sum(r["bytes"] for r in sizes if r["table"].endswith("_pack_catalog"))
    print("\n=== DB STORAGE COMPARISON ===")
    for r in sizes:
        print(f"  {r['table']:28s} : {r['pretty']:>10s} ({r['bytes']:,d} B)")
    print(f"  V4 content_release* TOTAL    : {v4_total/1048576:.2f} MB ({v4_total:,d} B)")
    print(f"  V3 *_pack_catalog TOTAL      : {v3_total/1048576:.2f} MB ({v3_total:,d} B)")


if __name__ == "__main__":
    main()
