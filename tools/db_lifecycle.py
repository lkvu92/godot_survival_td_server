#!/usr/bin/env python3
"""Unified PostgreSQL lifecycle CLI for Survival TD (Thong Thien Lo).

Commands:
  extract-baseline  Extract clean v1 baseline SQL migrations from a reference DB.
  new-migration     Scaffold the next numbered SQL migration in server/db/migrations/.
  migrate           Apply roles, Nakama native migrations, and server/db/migrations/*.sql.
  snapshot-init     Export clean init data (version = 1) + users + checksums.json.
  seed              Load init data into a target DB and verify checksums/version = 1.
  diff-schema       Compare full schema between reference DB and target DB.
  diff-data         Compare catalog row counts/hashes, version = 1, and empty excluded tables.
  verify-e2e        Spin up isolated Postgres + Nakama containers, test full flow, clean up.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DB_DIR = ROOT / "db"
MANIFEST_PATH = DB_DIR / "manifest.json"
MIGRATIONS_DIR = DB_DIR / "migrations"
INIT_DATA_DIR = DB_DIR / "init_data"
BOOTSTRAP_DIR = DB_DIR / "server_bootstrap"
REPORTS_DIR = ROOT / "docs" / "reports"


def load_manifest() -> dict[str, Any]:
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def assert_not_protected(container: str, db: str, manifest: dict[str, Any], allow_protected: bool = False) -> None:
    if allow_protected:
        return
    for target in manifest.get("protected_targets", []):
        if container == target["container"] and db == target["db"]:
            raise SystemExit(
                f"REFUSED: '{container}/{db}' is a protected reference database. "
                "Use an isolated target container/database."
            )


def run_cmd(cmd: list[str], input_bytes: bytes | None = None, check: bool = True, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[bytes]:
    merged_env = None
    if env:
        merged_env = dict(os.environ)
        merged_env.update(env)
    proc = subprocess.run(cmd, input=input_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=merged_env)
    if check and proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        out = proc.stdout.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"Command failed ({proc.returncode}): {' '.join(cmd)}\nSTDERR: {err}\nSTDOUT: {out[-1000:]}")
    return proc


def psql_exec(container: str, db: str, sql: str | bytes, user: str = "nakama", tuples_only: bool = False,
              vars_map: dict[str, str] | None = None, check: bool = True) -> str:
    cmd = ["docker", "exec", "-i", container, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", db]
    if tuples_only:
        cmd.extend(["-A", "-t", "-q"])
    else:
        cmd.append("-q")
    if vars_map:
        for k, v in vars_map.items():
            cmd.extend(["-v", f"{k}={v}"])
    payload = sql.encode("utf-8") if isinstance(sql, str) else sql
    proc = run_cmd(cmd, input_bytes=payload, check=check)
    return proc.stdout.decode("utf-8", errors="replace")


def psql_json(container: str, db: str, sql: str, user: str = "nakama") -> Any:
    out = psql_exec(container, db, sql, user=user, tuples_only=True).strip()
    if not out:
        return None
    return json.loads(out)


def split_sql_statements(sql: str) -> list[str]:
    """Split PostgreSQL SQL text into individual statements respecting quotes, comments, and $tag$ blocks."""
    stmts: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(sql)
    in_single = False
    in_double = False
    in_line_comment = False
    in_block_comment = False
    dollar_tag: str | None = None

    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""

        if in_line_comment:
            buf.append(ch)
            if ch == "\n":
                in_line_comment = False
            i += 1
            continue

        if in_block_comment:
            buf.append(ch)
            if ch == "*" and nxt == "/":
                buf.append(nxt)
                i += 2
                in_block_comment = False
                continue
            i += 1
            continue

        if dollar_tag is not None:
            if sql.startswith(dollar_tag, i):
                buf.append(dollar_tag)
                i += len(dollar_tag)
                dollar_tag = None
                continue
            buf.append(ch)
            i += 1
            continue

        if in_single:
            buf.append(ch)
            if ch == "'" and nxt == "'":
                buf.append(nxt)
                i += 2
                continue
            if ch == "'":
                in_single = False
            i += 1
            continue

        if in_double:
            buf.append(ch)
            if ch == '"' and nxt == '"':
                buf.append(nxt)
                i += 2
                continue
            if ch == '"':
                in_double = False
            i += 1
            continue

        if ch == "-" and nxt == "-":
            buf.append("--")
            i += 2
            in_line_comment = True
            continue
        if ch == "/" and nxt == "*":
            buf.append("/*")
            i += 2
            in_block_comment = True
            continue
        if ch == "'":
            in_single = True
            buf.append(ch)
            i += 1
            continue
        if ch == '"':
            in_double = True
            buf.append(ch)
            i += 1
            continue
        if ch == "$":
            m = re.match(r"\$[A-Za-z0-9_]*\$", sql[i:])
            if m:
                dollar_tag = m.group(0)
                buf.append(dollar_tag)
                i += len(dollar_tag)
                continue
        if ch == ";":
            buf.append(";")
            stmt = "".join(buf).strip()
            if stmt:
                stmts.append(stmt)
            buf = []
            i += 1
            continue

        buf.append(ch)
        i += 1

    tail = "".join(buf).strip()
    if tail:
        stmts.append(tail)
    return stmts


def strip_leading_comments(stmt: str) -> str:
    lines = stmt.splitlines()
    out: list[str] = []
    started = False
    for line in lines:
        s = line.strip()
        if not started and (not s or s.startswith("--")):
            continue
        started = True
        out.append(line)
    return "\n".join(out).strip()


def sql_literal(val: str) -> str:
    return "'" + val.replace("'", "''") + "'"


def fetch_partition_children(container: str, db: str) -> set[str]:
    out = psql_exec(
        container, db,
        "SELECT n.nspname || '.' || c.relname FROM pg_class c "
        "JOIN pg_namespace n ON n.oid = c.relnamespace "
        "WHERE c.relispartition = true AND c.relkind IN ('r','p') ORDER BY 1;",
        tuples_only=True,
    )
    return {line.strip() for line in out.splitlines() if line.strip()}


def fetch_partition_indexes(container: str, db: str) -> set[str]:
    out = psql_exec(
        container, db,
        "SELECT n.nspname || '.' || c.relname FROM pg_class c "
        "JOIN pg_namespace n ON n.oid = c.relnamespace "
        "WHERE c.relispartition = true AND c.relkind IN ('i','I') ORDER BY 1;",
        tuples_only=True,
    )
    return {line.strip() for line in out.splitlines() if line.strip()}


def cmd_extract_baseline(args: argparse.Namespace) -> None:
    manifest = load_manifest()
    src_c = args.source_container
    src_db = args.source_db
    MIGRATIONS_DIR.mkdir(parents=True, exist_ok=True)

    native_tables: set[str] = set(manifest["nakama_native_tables"])
    custom_idx: set[str] = set(manifest["custom_objects_on_native_tables"]["indexes"])
    custom_trg: set[str] = set(manifest["custom_objects_on_native_tables"]["triggers"])
    role_names: list[str] = [r["name"] for r in manifest["roles"]]

    part_children = fetch_partition_children(src_c, src_db)
    part_indexes = fetch_partition_indexes(src_c, src_db)
    part_child_bare = {p.split(".", 1)[1] for p in part_children}
    part_idx_bare = {p.split(".", 1)[1] for p in part_indexes}

    # 1. 0000_roles_and_extensions.sql
    ext_lines = [f'CREATE EXTENSION IF NOT EXISTS "{ext}" WITH SCHEMA public;' for ext in manifest["extensions"]]
    role_blocks: list[str] = []
    for role in manifest["roles"]:
        rname = role["name"]
        login_clause = "LOGIN" if role.get("login") else "NOLOGIN"
        role_blocks.append(
            f"""DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{rname}') THEN
    EXECUTE 'CREATE ROLE {rname} {login_clause} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
  END IF;
END $$;"""
        )
    f0000 = "\n".join([
        "-- 0000_roles_and_extensions.sql",
        "-- Baseline v1: Required PostgreSQL extensions and service roles (idempotent).",
        "-- Note: Role passwords are NOT stored here; set them via ALTER ROLE / secret manager or deploy script.",
        "",
        *ext_lines,
        "",
        *role_blocks,
        "",
    ])
    (MIGRATIONS_DIR / "0000_roles_and_extensions.sql").write_text(f0000, encoding="utf-8", newline="\n")
    print(f"Wrote {MIGRATIONS_DIR / '0000_roles_and_extensions.sql'}")

    # 2. 0001_baseline_schema.sql (filtered pg_dump --schema-only)
    raw_dump = run_cmd([
        "docker", "exec", src_c, "pg_dump",
        "--schema-only", "--no-owner", "--no-privileges",
        "--encoding=UTF8", "-U", "nakama", "-d", src_db,
    ]).stdout.decode("utf-8", errors="replace")

    stmts = split_sql_statements(raw_dump)
    kept: list[str] = []
    skipped_count = 0

    for raw_stmt in stmts:
        body = strip_leading_comments(raw_stmt)
        if not body:
            continue
        first_line = " ".join(body.split()[:8])

        # Skip psql meta or session commands that pg_dump emits
        if body.startswith("\\") or body.startswith("SELECT pg_catalog.set_config"):
            continue
        if re.match(r"^SET\s+", body, re.I):
            continue
        # Extensions are handled in 0000
        if re.match(r"^(CREATE|COMMENT ON)\s+EXTENSION\b", body, re.I):
            skipped_count += 1
            continue
        # Skip public schema creation/comment (exists by default)
        if re.match(r"^(CREATE|COMMENT ON)\s+SCHEMA\s+public\b", body, re.I):
            skipped_count += 1
            continue
        # Skip tracking table if present in reference
        if re.search(r"\bschema_migrations_v1\b", body):
            skipped_count += 1
            continue
        # Skip functions managed in 0002 / 0004
        if re.search(r"\b(ensure_runtime_partitions|bootstrap_game_server)\b", body):
            skipped_count += 1
            continue

        # Check partition child tables & indexes
        skip_part = False
        m_tbl = re.match(
            r"^(?:CREATE\s+TABLE|ALTER\s+TABLE(?:\s+ONLY)?)\s+([a-zA-Z0-9_.\"]+)",
            body, re.I,
        )
        if m_tbl:
            tbl_full = m_tbl.group(1).replace('"', "")
            tbl_bare = tbl_full.split(".")[-1]
            if tbl_full in part_children or (tbl_full.startswith("log_economy.") and tbl_bare in part_child_bare):
                skip_part = True
            if re.search(r"\bATTACH\s+PARTITION\b", body, re.I):
                skip_part = True

        if not skip_part:
            m_idx = re.match(r"^CREATE\s+(?:UNIQUE\s+)?INDEX\s+([a-zA-Z0-9_.\"]+)\s+ON\s+([a-zA-Z0-9_.\"]+)", body, re.I)
            if m_idx:
                idx_name = m_idx.group(1).replace('"', "")
                on_tbl = m_idx.group(2).replace('"', "")
                on_bare = on_tbl.split(".")[-1]
                if idx_name in part_idx_bare or on_tbl in part_children or (on_tbl.startswith("log_economy.") and on_bare in part_child_bare):
                    skip_part = True

        if not skip_part:
            m_aidx = re.match(r"^ALTER\s+INDEX\s+([a-zA-Z0-9_.\"]+)\s+ATTACH\s+PARTITION\b", body, re.I)
            if m_aidx:
                skip_part = True

        if skip_part:
            skipped_count += 1
            continue

        # Skip Nakama native table DDL (created by `nakama migrate up`), keeping custom indexes/triggers
        skip_native = False
        if m_tbl:
            tbl_full = m_tbl.group(1).replace('"', "")
            if tbl_full.startswith("public."):
                tbl_bare = tbl_full.split(".", 1)[1]
                if tbl_bare in native_tables:
                    skip_native = True
        if not skip_native:
            m_idx = re.match(r"^CREATE\s+(?:UNIQUE\s+)?INDEX\s+([a-zA-Z0-9_.\"]+)\s+ON\s+([a-zA-Z0-9_.\"]+)", body, re.I)
            if m_idx:
                idx_name = m_idx.group(1).replace('"', "").split(".")[-1]
                on_tbl = m_idx.group(2).replace('"', "")
                if on_tbl.startswith("public.") and on_tbl.split(".", 1)[1] in native_tables and idx_name not in custom_idx:
                    skip_native = True
        if not skip_native:
            m_trg = re.match(r"^CREATE\s+TRIGGER\s+([a-zA-Z0-9_\"]+)\s+.*\s+ON\s+([a-zA-Z0-9_.\"]+)", body, re.I | re.S)
            if m_trg:
                trg_name = m_trg.group(1).replace('"', "")
                on_tbl = m_trg.group(2).replace('"', "")
                if on_tbl.startswith("public.") and on_tbl.split(".", 1)[1] in native_tables and trg_name not in custom_trg:
                    skip_native = True
        if skip_native:
            skipped_count += 1
            continue

        kept.append(body)

    f0001_header = "\n".join([
        "-- 0001_baseline_schema.sql",
        f"-- Baseline v1 extracted from {src_c}/{src_db} on {dt.datetime.now(dt.timezone.utc).isoformat()}",
        "-- Apply AFTER 0000_roles_and_extensions.sql and `nakama migrate up`.",
        "-- Native Nakama tables & time-based partition children are excluded.",
        "-- Custom indexes/triggers on public.storage are preserved.",
        "",
        "SET statement_timeout = 0;",
        "SET lock_timeout = 0;",
        "SET client_encoding = 'UTF8';",
        "SET standard_conforming_strings = on;",
        "SET check_function_bodies = false;",
        "SET xmloption = content;",
        "SET client_min_messages = warning;",
        "SET row_security = off;",
        "",
    ])
    (MIGRATIONS_DIR / "0001_baseline_schema.sql").write_text(f0001_header + "\n\n".join(kept) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {MIGRATIONS_DIR / '0001_baseline_schema.sql'} ({len(kept)} kept, {skipped_count} skipped)")

    # 3. 0002_partitions_bootstrap.sql
    f0002 = """-- 0002_partitions_bootstrap.sql
-- Creates dynamic time-based partitions relative to NOW() (no hardcoded historical dates).

CREATE OR REPLACE FUNCTION log_economy.ensure_runtime_partitions(p_now TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_week_start DATE;
  v_week_end DATE;
  v_month_start DATE;
  v_month_end DATE;
  v_part TEXT;
  v_created TEXT[] := ARRAY[]::TEXT[];
  i INT;
BEGIN
  -- Weekly partitions for log_economy.resource_ledger (current week + next 3 weeks)
  v_week_start := date_trunc('week', p_now AT TIME ZONE 'UTC')::DATE;
  FOR i IN 0..3 LOOP
    v_week_end := v_week_start + 7;
    v_part := 'ledger_' || to_char(v_week_start, 'YYYYMMDD');
    IF to_regclass('log_economy.' || v_part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.resource_ledger FOR VALUES FROM (%L) TO (%L)',
        v_part, v_week_start, v_week_end
      );
      v_created := array_append(v_created, 'log_economy.' || v_part);
    END IF;
    v_week_start := v_week_end;
  END LOOP;

  -- Monthly partitions for log_economy.retired_operation_v4 and log_economy.telemetry_event
  v_month_start := date_trunc('month', p_now AT TIME ZONE 'UTC')::DATE;
  FOR i IN 0..2 LOOP
    v_month_end := (v_month_start + INTERVAL '1 month')::DATE;

    v_part := 'retired_key_' || to_char(v_month_start, 'YYYYMM');
    IF to_regclass('log_economy.' || v_part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.retired_operation_v4 FOR VALUES FROM (%L) TO (%L)',
        v_part, v_month_start, v_month_end
      );
      v_created := array_append(v_created, 'log_economy.' || v_part);
    END IF;

    v_part := 'telemetry_event_' || to_char(v_month_start, 'YYYYMM');
    IF to_regclass('log_economy.' || v_part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS log_economy.%I PARTITION OF log_economy.telemetry_event FOR VALUES FROM (%L) TO (%L)',
        v_part, v_month_start, v_month_end
      );
      v_created := array_append(v_created, 'log_economy.' || v_part);
    END IF;

    v_month_start := v_month_end;
  END LOOP;

  RETURN jsonb_build_object('created', to_jsonb(v_created), 'anchor_utc', p_now);
END;
$$;

SELECT log_economy.ensure_runtime_partitions(NOW());
"""
    (MIGRATIONS_DIR / "0002_partitions_bootstrap.sql").write_text(f0002, encoding="utf-8", newline="\n")
    print(f"Wrote {MIGRATIONS_DIR / '0002_partitions_bootstrap.sql'}")

    # 4. 0003_grants_and_permissions.sql (extracted from live ACLs in reference DB)
    roles_sql_list = ",".join(sql_literal(r) for r in role_names)
    grants_sql = f"""
WITH lines AS (
  -- Schema ACLs
  SELECT 1 AS ord,
         format('GRANT %s ON SCHEMA %I TO %I;', a.privilege_type, n.nspname, r.rolname) AS stmt
  FROM pg_namespace n
  CROSS JOIN LATERAL aclexplode(n.nspacl) a
  JOIN pg_roles r ON r.oid = a.grantee
  WHERE n.nspacl IS NOT NULL
    AND n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND r.rolname IN ({roles_sql_list})

  UNION ALL
  -- Table & View ACLs (exclude time-based partition children; propagate below)
  SELECT 2 AS ord,
         format('GRANT %s ON TABLE %I.%I TO %I;', g.privilege_type, g.table_schema, g.table_name, g.grantee) AS stmt
  FROM information_schema.role_table_grants g
  JOIN pg_namespace n ON n.nspname = g.table_schema
  JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = g.table_name
  WHERE g.table_schema IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND g.grantee IN ({roles_sql_list})
    AND NOT c.relispartition
    AND g.table_name <> 'schema_migrations_v1'

  UNION ALL
  -- Sequence ACLs
  SELECT 3 AS ord,
         format('GRANT %s ON SEQUENCE %I.%I TO %I;', a.privilege_type, n.nspname, c.relname, r.rolname) AS stmt
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(c.relacl) a
  JOIN pg_roles r ON r.oid = a.grantee
  WHERE c.relacl IS NOT NULL
    AND c.relkind = 'S'
    AND n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND r.rolname IN ({roles_sql_list})

  UNION ALL
  -- Function / Procedure ACLs
  SELECT 4 AS ord,
         format('GRANT %s ON FUNCTION %I.%I(%s) TO %I;',
                a.privilege_type, n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), r.rolname) AS stmt
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN LATERAL aclexplode(p.proacl) a
  JOIN pg_roles r ON r.oid = a.grantee
  WHERE p.proacl IS NOT NULL
    AND n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND r.rolname IN ({roles_sql_list})
    -- Migration 0004 creates and grants the bootstrap and admin functions.
    AND p.proname NOT IN ('ensure_runtime_partitions', 'bootstrap_game_server',
                          'admin_create_server_atomic', 'admin_enable_server_atomic')

  UNION ALL
  -- Default ACLs
  SELECT 5 AS ord,
         format('ALTER DEFAULT PRIVILEGES FOR ROLE %I %s GRANT %s ON %s TO %I;',
                owner_r.rolname,
                CASE WHEN d.defaclnamespace = 0 THEN '' ELSE format('IN SCHEMA %I', n.nspname) END,
                a.privilege_type,
                CASE d.defaclobjtype
                  WHEN 'r' THEN 'TABLES'
                  WHEN 'S' THEN 'SEQUENCES'
                  WHEN 'f' THEN 'FUNCTIONS'
                  WHEN 'T' THEN 'TYPES'
                  WHEN 'n' THEN 'SCHEMAS'
                END,
                grantee_r.rolname) AS stmt
  FROM pg_default_acl d
  JOIN pg_roles owner_r ON owner_r.oid = d.defaclrole
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  JOIN pg_roles grantee_r ON grantee_r.oid = a.grantee
  WHERE grantee_r.rolname IN ({roles_sql_list})
    AND d.defaclobjtype IN ('r','S','f','T','n')
)
SELECT stmt FROM lines ORDER BY ord, stmt;
"""
    grant_lines = [line.strip() for line in psql_exec(src_c, src_db, grants_sql, tuples_only=True).splitlines() if line.strip()]
    # Deduplicate while preserving order
    seen: set[str] = set()
    uniq_grants: list[str] = []
    for gl in grant_lines:
        if gl not in seen:
            seen.add(gl)
            uniq_grants.append(gl)

    part_grant_block = """
-- Propagate parent table grants to all currently existing runtime partitions
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT pn.nspname AS parent_schema, pc.relname AS parent_table,
           cn.nspname AS child_schema, cc.relname AS child_table,
           g.grantee, g.privilege_type
    FROM pg_inherits i
    JOIN pg_class pc ON pc.oid = i.inhparent
    JOIN pg_namespace pn ON pn.oid = pc.relnamespace
    JOIN pg_class cc ON cc.oid = i.inhrelid
    JOIN pg_namespace cn ON cn.oid = cc.relnamespace
    JOIN information_schema.role_table_grants g
      ON g.table_schema = pn.nspname AND g.table_name = pc.relname
    WHERE cc.relispartition
      AND g.grantee IN ('ttl_game_runtime','ttl_log_compactor','ttl_log_exporter','ttl_log_query','c277_financial_export_reader','c277_financial_hold_operator')
  LOOP
    EXECUTE format('GRANT %s ON TABLE %I.%I TO %I', r.privilege_type, r.child_schema, r.child_table, r.grantee);
  END LOOP;
END $$;
"""
    # Role memberships if any
    member_sql = f"""
SELECT format('GRANT %I TO %I;', grp.rolname, mem.rolname)
FROM pg_auth_members m
JOIN pg_roles grp ON grp.oid = m.roleid
JOIN pg_roles mem ON mem.oid = m.member
WHERE grp.rolname IN ({roles_sql_list}) OR mem.rolname IN ({roles_sql_list})
ORDER BY 1;
"""
    member_lines = [line.strip() for line in psql_exec(src_c, src_db, member_sql, tuples_only=True).splitlines() if line.strip()]

    # Explicitly grant EXECUTE on ensure_runtime_partitions for runtime/compactor
    f0003 = "\n".join([
        "-- 0003_grants_and_permissions.sql",
        f"-- Baseline v1 role grants extracted from {src_c}/{src_db} on {dt.datetime.now(dt.timezone.utc).isoformat()}",
        "",
        *member_lines,
        *uniq_grants,
        "",
        "GRANT EXECUTE ON FUNCTION log_economy.ensure_runtime_partitions(TIMESTAMPTZ) TO ttl_game_runtime, ttl_log_compactor;",
        part_grant_block,
        "",
    ])
    (MIGRATIONS_DIR / "0003_grants_and_permissions.sql").write_text(f0003, encoding="utf-8", newline="\n")
    print(f"Wrote {MIGRATIONS_DIR / '0003_grants_and_permissions.sql'} ({len(uniq_grants)} grants, {len(member_lines)} memberships)")


def cmd_new_migration(args: argparse.Namespace) -> None:
    slug = re.sub(r"[^a-z0-9_]+", "_", args.slug.strip().lower()).strip("_")
    if not slug:
        raise SystemExit("Slug must contain alphanumeric characters.")
    MIGRATIONS_DIR.mkdir(parents=True, exist_ok=True)
    nums = []
    for p in MIGRATIONS_DIR.glob("*.sql"):
        m = re.match(r"^(\d{4})_", p.name)
        if m:
            nums.append(int(m.group(1)))
    next_num = (max(nums) + 1) if nums else 0
    filename = f"{next_num:04d}_{slug}.sql"
    target = MIGRATIONS_DIR / filename
    template = f"""-- {filename}
-- Created: {dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}
-- Purpose: <describe schema or data migration clearly>
-- Rules:
--   * Never edit an already-applied migration; create a new file instead.
--   * Keep DDL idempotent where feasible and verify via `db_lifecycle.py verify-e2e`.

BEGIN;

-- Write SQL changes below:


COMMIT;
"""
    target.write_text(template, encoding="utf-8")
    print(f"Created {target}")


def dump_table_inserts(container: str, db: str, table: str, where: str | None = None) -> tuple[int, str]:
    """Dump rows from a single table as INSERT statements using pg_dump --data-only --column-inserts."""
    if where is None:
        raw = run_cmd([
            "docker", "exec", container, "pg_dump",
            "--data-only", "--column-inserts", "--no-owner", "--no-privileges",
            "--encoding=UTF8", "-t", table, "-U", "nakama", "-d", db,
        ]).stdout.decode("utf-8", errors="replace")
        stmts = [strip_leading_comments(s) for s in split_sql_statements(raw)]
        inserts = [s for s in stmts if re.match(r"^INSERT\s+INTO\b", s, re.I)]
        # Migration 0007 preloads lore. Restore the reference rows (including
        # translations and timestamps) over those bootstrap values on clean installs.
        bootstrap_keys = {
            "public.lore_entries": ("id",),
            "public.lang_keys": ("module", "key"),
            "public.lang_module_versions": ("locale", "module"),
        }.get(table)
        if bootstrap_keys and inserts:
            columns = inserts[0].split("(", 1)[1].split(")", 1)[0].split(", ")
            assignments = ", ".join(f"{c}=EXCLUDED.{c}" for c in columns if c.strip('"') not in bootstrap_keys)
            clause = f" ON CONFLICT ({', '.join(bootstrap_keys)}) DO UPDATE SET {assignments};"
            inserts = [s.rstrip().removesuffix(";") + clause for s in inserts]
        return len(inserts), "\n".join(inserts)
    # Filtered dump via json/sql generation using actual PostgreSQL column types
    schema_name, table_name = table.split(".", 1)
    col_meta_raw = psql_exec(
        container, db,
        f"SELECT json_agg(json_build_object('name', column_name, 'data_type', data_type, 'udt_name', udt_name) ORDER BY ordinal_position)::text "
        f"FROM information_schema.columns WHERE table_schema = {sql_literal(schema_name)} "
        f"AND table_name = {sql_literal(table_name)};",
        tuples_only=True,
    ).strip()
    col_meta = json.loads(col_meta_raw)
    cols_out = ", ".join(f'"{c["name"]}"' for c in col_meta)
    q = f"SELECT row_to_json(t)::text FROM (SELECT {cols_out} FROM {table} WHERE {where}) t;"
    rows_raw = psql_exec(container, db, q, tuples_only=True).splitlines()
    inserts: list[str] = []
    for line in rows_raw:
        line = line.strip()
        if not line:
            continue
        obj = json.loads(line)
        vals = []
        for cm in col_meta:
            raw_col = cm["name"]
            dt_type = cm["data_type"]
            udt_name = cm["udt_name"]
            v = obj.get(raw_col)
            if v is None:
                vals.append("NULL")
            elif dt_type == "ARRAY" and isinstance(v, list):
                elem_type = udt_name[1:] if udt_name.startswith("_") else "text"
                if not v:
                    vals.append(f"ARRAY[]::{elem_type}[]")
                else:
                    elems = ", ".join(sql_literal(str(x)) for x in v)
                    vals.append(f"ARRAY[{elems}]::{elem_type}[]")
            elif isinstance(v, bool):
                vals.append("TRUE" if v else "FALSE")
            elif dt_type in ("json", "jsonb") or isinstance(v, (dict, list)):
                cast = "::json" if dt_type == "json" else "::jsonb"
                vals.append(sql_literal(json.dumps(v, ensure_ascii=False)) + cast)
            elif isinstance(v, (int, float)):
                vals.append(str(v))
            else:
                vals.append(sql_literal(str(v)))
        inserts.append(f"INSERT INTO {table} ({cols_out}) VALUES ({', '.join(vals)});")
    return len(inserts), "\n".join(inserts)


def cmd_snapshot_init(args: argparse.Namespace) -> None:
    manifest = load_manifest()
    src_c = args.source_container
    src_db = args.source_db
    INIT_DATA_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Inspect active versions in source DB
    active_ec_ver = int(psql_exec(src_c, src_db, "SELECT active_release FROM public.enemy_catalog_state WHERE id = 1;", tuples_only=True).strip())
    active_rc_ver = int(psql_exec(src_c, src_db, "SELECT MAX(config_version) FROM public.remote_config_releases;", tuples_only=True).strip())
    active_rel_id = psql_exec(src_c, src_db, "SELECT release_id FROM log_economy.content_release_active WHERE id = 1;", tuples_only=True).strip()
    active_manifest_sha = psql_exec(
        src_c, src_db,
        f"SELECT manifest_sha256 FROM log_economy.content_release WHERE release_id = {sql_literal(active_rel_id)};",
        tuples_only=True,
    ).strip()
    new_rel_id = f"rel_1_1_{active_manifest_sha[:8]}"
    print(f"Source versions: enemy_catalog={active_ec_ver}, remote_config={active_rc_ver}, content_release={active_rel_id} -> {new_rel_id}")

    row_counts: dict[str, int] = {}
    catalog_chunks: list[str] = [
        "-- 01_game_catalog.sql",
        f"-- Clean Init Data (version = 1) extracted from {src_c}/{src_db} on {dt.datetime.now(dt.timezone.utc).isoformat()}",
        f"-- Normalized versions: remote_config={active_rc_ver}->1, enemy_catalog={active_ec_ver}->1, content_release={active_rel_id}->{new_rel_id}",
        "-- Excludes all logs, audits, payments, receipts, sessions, old servers, and player progress.",
        "",
        "BEGIN;",
        "SET LOCAL client_min_messages = warning;",
        "SET LOCAL standard_conforming_strings = on;",
        "",
    ]

    # Dump game catalog tables in FK-safe order
    for tbl in manifest["game_catalog_tables"]:
        cnt, sql_body = dump_table_inserts(src_c, src_db, tbl)
        if tbl == "public.game_config" and sql_body:
            sql_body = re.sub(r'"catalog_version"\s*:\s*"[0-9]+"', '"catalog_version": "1"', sql_body)
        row_counts[tbl] = cnt
        catalog_chunks.append(f"-- Table: {tbl} ({cnt} rows)")
        if sql_body:
            catalog_chunks.append(sql_body)
        catalog_chunks.append("")
        print(f"  Exported {tbl}: {cnt} rows")

    # Reset-to-v1 tables
    # a) enemy_catalog_releases (only active row -> version = 1)
    ec_json = psql_json(
        src_c, src_db,
        f"SELECT json_build_object('snapshot', snapshot, 'created_by', created_by, 'note', note, 'created_at', created_at)::text "
        f"FROM public.enemy_catalog_releases WHERE version = {active_ec_ver};",
    )
    snap_ec = ec_json["snapshot"]
    if isinstance(snap_ec, dict):
        if "version" in snap_ec:
            snap_ec["version"] = 1
        if "release_version" in snap_ec:
            snap_ec["release_version"] = 1
        if isinstance(snap_ec.get("framework"), dict) and "catalog_version" in snap_ec["framework"]:
            snap_ec["framework"]["catalog_version"] = "1"
    ec_note = "Baseline v1"
    catalog_chunks.extend([
        "-- Table: public.enemy_catalog_releases (1 row, version = 1)",
        "INSERT INTO public.enemy_catalog_releases (version, snapshot, created_by, note, created_at) VALUES ("
        f"1, {sql_literal(json.dumps(snap_ec, ensure_ascii=False))}::jsonb, {sql_literal(ec_json['created_by'])}, "
        f"{sql_literal(ec_note)}, {sql_literal(ec_json['created_at'])}::timestamptz);",
        "SELECT setval('public.enemy_catalog_releases_version_seq', 1, true);",
        "",
    ])
    row_counts["public.enemy_catalog_releases"] = 1

    # b) enemy_catalog_state (revision = 1, active_release = 1)
    ecs_json = psql_json(
        src_c, src_db,
        "SELECT json_build_object('metadata', metadata)::text FROM public.enemy_catalog_state WHERE id = 1;",
    )
    ecs_meta = ecs_json["metadata"]
    if isinstance(ecs_meta, dict):
        if "runtime_version" in ecs_meta:
            ecs_meta["runtime_version"] = "1"
        if isinstance(ecs_meta.get("framework"), dict) and "catalog_version" in ecs_meta["framework"]:
            ecs_meta["framework"]["catalog_version"] = "1"
    catalog_chunks.extend([
        "-- Table: public.enemy_catalog_state (1 row, revision = 1, active_release = 1)",
        "INSERT INTO public.enemy_catalog_state (id, revision, active_release, metadata) VALUES ("
        f"1, 1, 1, {sql_literal(json.dumps(ecs_meta, ensure_ascii=False))}::jsonb);",
        "",
    ])
    row_counts["public.enemy_catalog_state"] = 1

    # c) remote_config_releases (only latest row -> config_version = 1)
    rc_json = psql_json(
        src_c, src_db,
        f"SELECT json_build_object('snapshot', snapshot, 'min_app_version', min_app_version, "
        f"'latest_app_version', latest_app_version, 'store_url', store_url, 'published_at', published_at, "
        f"'published_by', published_by)::text FROM public.remote_config_releases WHERE config_version = {active_rc_ver};",
    )
    rc_snap = rc_json["snapshot"]
    if isinstance(rc_snap, dict) and isinstance(rc_snap.get("system"), dict):
        if "enemy_catalog_version" in rc_snap["system"]:
            rc_snap["system"]["enemy_catalog_version"] = "1"
    catalog_chunks.extend([
        "-- Table: public.remote_config_releases (1 row, config_version = 1)",
        "INSERT INTO public.remote_config_releases (config_version, snapshot, min_app_version, latest_app_version, store_url, published_at, published_by) VALUES ("
        f"1, {sql_literal(json.dumps(rc_snap, ensure_ascii=False))}::jsonb, "
        f"{sql_literal(rc_json['min_app_version'])}, {sql_literal(rc_json['latest_app_version'])}, "
        f"{sql_literal(rc_json['store_url'])}, {sql_literal(rc_json['published_at'])}::timestamptz, "
        f"{sql_literal(rc_json['published_by'])});",
        "",
    ])
    row_counts["public.remote_config_releases"] = 1

    # d) log_economy.content_release (only active row -> rel_1_1_<sha8>, config_version = 1, content_version = '1')
    cr_json = psql_json(
        src_c, src_db,
        f"SELECT row_to_json(t)::text FROM (SELECT * FROM log_economy.content_release WHERE release_id = {sql_literal(active_rel_id)}) t;",
    )
    # d0) log_economy.roadmap_catalog (only the single active roadmap referenced by active content_release)
    rm_cnt, rm_sql = dump_table_inserts(
        src_c, src_db, "log_economy.roadmap_catalog",
        where=f"roadmap_sha256 = {sql_literal(cr_json['roadmap_sha256'])}",
    )
    catalog_chunks.extend([f"-- Table: log_economy.roadmap_catalog ({rm_cnt} row, active only)", rm_sql, ""])
    row_counts["log_economy.roadmap_catalog"] = rm_cnt
    print(f"  Exported log_economy.roadmap_catalog (active only): {rm_cnt} rows")
    catalog_chunks.extend([
        f"-- Table: log_economy.content_release (1 row, release_id = {new_rel_id}, config_version = 1)",
        "INSERT INTO log_economy.content_release (release_id, content_version, config_version, roadmap_sha256, "
        "combat_rules_sha256, combat_leveling_sha256, talisman_rules_sha256, than_luan_sha256, "
        "stamina_rules_json, sweep_rules_json, manifest_sha256, created_at) VALUES ("
        f"{sql_literal(new_rel_id)}, '1', 1, {sql_literal(cr_json['roadmap_sha256'])}, "
        f"{sql_literal(cr_json['combat_rules_sha256'])}, {sql_literal(cr_json['combat_leveling_sha256'])}, "
        f"{sql_literal(cr_json['talisman_rules_sha256'])}, {sql_literal(cr_json['than_luan_sha256'])}, "
        f"{sql_literal(json.dumps(cr_json['stamina_rules_json'], ensure_ascii=False))}::jsonb, "
        f"{sql_literal(json.dumps(cr_json['sweep_rules_json'], ensure_ascii=False))}::jsonb, "
        f"{sql_literal(cr_json['manifest_sha256'])}, {sql_literal(cr_json['created_at'])}::timestamptz);",
        "",
    ])
    row_counts["log_economy.content_release"] = 1

    # e) log_economy.content_release_blob (active release entities + 4 release header rule blobs)
    blob_cnt, blob_sql = dump_table_inserts(
        src_c, src_db, "log_economy.content_release_blob",
        where=(
            f"blob_sha256 IN ("
            f"SELECT DISTINCT blob_sha256 FROM log_economy.content_release_entity WHERE release_id = {sql_literal(active_rel_id)} "
            f"UNION SELECT combat_rules_sha256 FROM log_economy.content_release WHERE release_id = {sql_literal(active_rel_id)} "
            f"UNION SELECT combat_leveling_sha256 FROM log_economy.content_release WHERE release_id = {sql_literal(active_rel_id)} "
            f"UNION SELECT talisman_rules_sha256 FROM log_economy.content_release WHERE release_id = {sql_literal(active_rel_id)} "
            f"UNION SELECT than_luan_sha256 FROM log_economy.content_release WHERE release_id = {sql_literal(active_rel_id)}"
            f")"
        ),
    )
    catalog_chunks.extend([f"-- Table: log_economy.content_release_blob ({blob_cnt} rows)", blob_sql, ""])
    row_counts["log_economy.content_release_blob"] = blob_cnt
    print(f"  Exported log_economy.content_release_blob (active entities + header rules): {blob_cnt} rows")

    # f) log_economy.content_release_entity (rewrite release_id -> new_rel_id)
    ent_cnt, ent_sql = dump_table_inserts(
        src_c, src_db, "log_economy.content_release_entity",
        where=f"release_id = {sql_literal(active_rel_id)}",
    )
    ent_sql = ent_sql.replace(sql_literal(active_rel_id), sql_literal(new_rel_id))
    catalog_chunks.extend([f"-- Table: log_economy.content_release_entity ({ent_cnt} rows)", ent_sql, ""])
    row_counts["log_economy.content_release_entity"] = ent_cnt
    print(f"  Exported log_economy.content_release_entity (active only): {ent_cnt} rows")

    # g) log_economy.content_release_stage (rewrite release_id -> new_rel_id)
    stg_cnt, stg_sql = dump_table_inserts(
        src_c, src_db, "log_economy.content_release_stage",
        where=f"release_id = {sql_literal(active_rel_id)}",
    )
    stg_sql = stg_sql.replace(sql_literal(active_rel_id), sql_literal(new_rel_id))
    catalog_chunks.extend([f"-- Table: log_economy.content_release_stage ({stg_cnt} rows)", stg_sql, ""])
    row_counts["log_economy.content_release_stage"] = stg_cnt
    print(f"  Exported log_economy.content_release_stage (active only): {stg_cnt} rows")

    # h) log_economy.content_release_active
    catalog_chunks.extend([
        f"-- Table: log_economy.content_release_active (1 row -> {new_rel_id})",
        f"INSERT INTO log_economy.content_release_active (id, release_id, updated_at) VALUES (1, {sql_literal(new_rel_id)}, NOW());",
        "",
    ])
    row_counts["log_economy.content_release_active"] = 1

    # h2) public.admin_trial_tower_releases & public.admin_trial_tower_draft (normalized v1 matching new_rel_id)
    tt_cfg = psql_json(
        src_c, src_db,
        "SELECT payload::text FROM public.game_content_configs WHERE id = 'trial_tower' AND active = TRUE LIMIT 1;",
    )
    if tt_cfg is not None:
        tt_cfg_json = sql_literal(json.dumps(tt_cfg, ensure_ascii=False)) + "::jsonb"
        catalog_chunks.extend([
            f"-- Table: public.admin_trial_tower_releases (1 row, release_id = {new_rel_id}, revision = 1)",
            "INSERT INTO public.admin_trial_tower_releases "
            "(release_id, seq, revision, config, diff_summary, reason, published_by, published_at, source_release_id, is_rollback) VALUES ("
            f"{sql_literal(new_rel_id)}, 1, 1, {tt_cfg_json}, '{{\"initial_publish\":true}}'::jsonb, "
            "'Baseline v1 Trial Tower V2', 'system', NOW(), NULL, FALSE) "
            "ON CONFLICT (release_id) DO NOTHING;",
            "SELECT setval('public.admin_trial_tower_releases_seq_seq', 1, true);",
            "",
            f"-- Table: public.admin_trial_tower_draft (1 row, revision = 1, base_release_id = {new_rel_id})",
            "INSERT INTO public.admin_trial_tower_draft "
            "(id, config, revision, base_release_id, updated_by, updated_at) VALUES ("
            f"'default', {tt_cfg_json}, 1, {sql_literal(new_rel_id)}, 'system', NOW()) "
            "ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, revision = EXCLUDED.revision, "
            "base_release_id = EXCLUDED.base_release_id, updated_by = EXCLUDED.updated_by, updated_at = NOW();",
            "",
        ])
        row_counts["public.admin_trial_tower_releases"] = 1
        row_counts["public.admin_trial_tower_draft"] = 1
        print(f"  Exported public.admin_trial_tower_releases & draft (v1 -> {new_rel_id}): 1 row each")
    else:
        row_counts["public.admin_trial_tower_releases"] = 0
        row_counts["public.admin_trial_tower_draft"] = 0

    # i) Default gift code templates (initialized atomically when server activates, 7-day duration from server open)
    gc_cfg = manifest["gift_codes"]
    default_duration_days = int(gc_cfg.get("default_duration_days", 7))
    exclude_conds = " AND ".join(f"key NOT LIKE {sql_literal(p + '%')}" for p in gc_cfg["exclude_prefixes"])
    gc_rows_raw = psql_exec(
        src_c, src_db,
        f"SELECT row_to_json(t)::text FROM (SELECT key, value "
        f"FROM public.storage WHERE collection = {sql_literal(gc_cfg['collection'])} "
        f"AND user_id = {sql_literal(gc_cfg['owner_user_id'])}::uuid AND {exclude_conds} ORDER BY key) t;",
        tuples_only=True,
    ).splitlines()
    gc_inserts: list[str] = []
    gc_keys: list[str] = []
    for line in gc_rows_raw:
        line = line.strip()
        if not line:
            continue
        r = json.loads(line)
        val = r["value"] if isinstance(r.get("value"), dict) else {}
        code = str(val.get("code") or r["key"]).strip().upper()
        enabled_sql = "TRUE" if bool(val.get("enabled", True)) else "FALSE"
        max_uses = val.get("max_uses")
        max_uses_sql = "NULL" if max_uses is None else str(int(max_uses))
        rewards_sql = sql_literal(json.dumps(val.get("rewards") or [], ensure_ascii=False)) + "::jsonb"
        mail_title_sql = sql_literal(str(val.get("mail_title") or ""))
        mail_body_sql = sql_literal(str(val.get("mail_body") or ""))
        mail_claim_days = int(val.get("mail_claim_days") or 30)
        gc_keys.append(code)
        gc_inserts.append(
            "INSERT INTO public.gift_code_seed_templates "
            "(code, enabled, duration_days, max_uses, rewards, mail_title, mail_body, mail_claim_days, scope_mode) VALUES ("
            f"{sql_literal(code)}, {enabled_sql}, {default_duration_days}, {max_uses_sql}, "
            f"{rewards_sql}, {mail_title_sql}, {mail_body_sql}, {mail_claim_days}, 'global') "
            "ON CONFLICT (code) DO UPDATE SET "
            "enabled = EXCLUDED.enabled, duration_days = EXCLUDED.duration_days, max_uses = EXCLUDED.max_uses, "
            "rewards = EXCLUDED.rewards, mail_title = EXCLUDED.mail_title, mail_body = EXCLUDED.mail_body, "
            "mail_claim_days = EXCLUDED.mail_claim_days, scope_mode = EXCLUDED.scope_mode, updated_at = NOW();"
        )
    catalog_chunks.extend([
        f"-- Table: public.gift_code_seed_templates ({len(gc_inserts)} rows: {', '.join(gc_keys)}; duration={default_duration_days}d from server open)",
        *gc_inserts,
        "-- Auto-provision onto already-open server if any (no-op on fresh DB before server activation)",
        "SELECT public.provision_gift_codes_for_server(server_id, COALESCE(opens_at, NOW()))",
        "  FROM public.game_servers",
        " WHERE status = 'open'",
        " ORDER BY opens_at ASC",
        " LIMIT 1;",
        "",
    ])
    row_counts["public.gift_code_seed_templates"] = len(gc_inserts)
    print(f"  Exported public.gift_code_seed_templates: {len(gc_inserts)} ({', '.join(gc_keys)}, duration={default_duration_days}d)")

    # j) Reset sequences for tables that have serial/bigserial ids
    seq_sql = """
SELECT format('SELECT setval(%L, COALESCE((SELECT MAX(%I) FROM %I.%I), 1), (SELECT COUNT(*) > 0 FROM %I.%I));',
              pg_get_serial_sequence(n.nspname || '.' || c.relname, a.attname),
              a.attname, n.nspname, c.relname, n.nspname, c.relname)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid
WHERE a.attnum > 0 AND NOT a.attisdropped
  AND c.relkind = 'r'
  AND n.nspname IN ('public','log_economy')
  AND pg_get_serial_sequence(n.nspname || '.' || c.relname, a.attname) IS NOT NULL
  AND c.relname NOT IN ('enemy_catalog_releases', 'admin_trial_tower_releases')
ORDER BY 1;
"""
    seq_resets = [line.strip() for line in psql_exec(src_c, src_db, seq_sql, tuples_only=True).splitlines() if line.strip()]
    catalog_chunks.extend(["-- Reset sequences", *seq_resets, ""])

    # k) MUST be last so c277_bump_static_catalog_version trigger ends at exactly 1!
    catalog_chunks.extend([
        # Normalize embedded catalog version & i18n module versions cleanly to v1
        "UPDATE public.game_config SET value = jsonb_set(value, '{enemy_framework,catalog_version}', to_jsonb('1'::text), false) WHERE key = 'progression';",
        "UPDATE public.lang_module_versions SET version = 1 WHERE version <> 1;",
        "UPDATE public.lang_published_bundles SET version = 1 WHERE version <> 1;",
        "-- Force static_catalog_version = 1 AFTER all catalog triggers fired",
        "INSERT INTO public.static_catalog_version (id, config_version, updated_at) VALUES (1, 1, NOW()) "
        "ON CONFLICT (id) DO UPDATE SET config_version = 1, updated_at = NOW();",
        "",
        "COMMIT;",
        "",
    ])
    row_counts["public.static_catalog_version"] = 1

    f_cat = INIT_DATA_DIR / "01_game_catalog.sql"
    f_cat.write_text("\n".join(catalog_chunks), encoding="utf-8", newline="\n")
    print(f"Wrote {f_cat} ({f_cat.stat().st_size:,} bytes)")

    # Helper to dump user rows cleanly (preserving bcrypt password bytes as decode(hex,'hex'))
    def export_users_sql(title: str, usernames: list[str], include_console: bool = False) -> tuple[str, int]:
        chunks = [
            f"-- {title}",
            f"-- Extracted from {src_c}/{src_db} on {dt.datetime.now(dt.timezone.utc).isoformat()}",
            "BEGIN;",
            "SET LOCAL client_min_messages = warning;",
            "",
        ]
        if include_console:
            c_rows = psql_exec(
                src_c, src_db,
                "SELECT json_build_object("
                "'id', id, 'username', username, 'email', email, "
                "'password_hex', CASE WHEN password IS NULL THEN NULL ELSE encode(password, 'hex') END, "
                "'role', role, 'metadata', metadata, 'mfa_required', mfa_required)::text "
                "FROM public.console_user WHERE username IN ("
                + ",".join(sql_literal(u) for u in manifest["init_users"]["admin_console_usernames"])
                + ") ORDER BY username;",
                tuples_only=True,
            ).splitlines()
            chunks.append("-- Nakama console admin users")
            for line in c_rows:
                if not line.strip():
                    continue
                cu = json.loads(line)
                pw_expr = f"decode({sql_literal(cu['password_hex'])}, 'hex')" if cu["password_hex"] else "NULL"
                chunks.append(
                    "INSERT INTO public.console_user (id, username, email, password, role, metadata, mfa_required) VALUES ("
                    f"{sql_literal(cu['id'])}::uuid, {sql_literal(cu['username'])}, {sql_literal(cu['email'])}, "
                    f"{pw_expr}, {int(cu['role'])}, {sql_literal(json.dumps(cu['metadata'], ensure_ascii=False))}::jsonb, "
                    f"{'TRUE' if cu['mfa_required'] else 'FALSE'}) "
                    "ON CONFLICT (username) DO NOTHING;"
                )
            chunks.append("")

        u_rows = psql_exec(
            src_c, src_db,
            "SELECT json_build_object("
            "'id', id, 'username', username, 'display_name', display_name, 'avatar_url', avatar_url, "
            "'lang_tag', lang_tag, 'location', location, 'timezone', timezone, "
            "'metadata', metadata, 'wallet', wallet, 'email', email, "
            "'password_hex', CASE WHEN password IS NULL THEN NULL ELSE encode(password, 'hex') END, "
            "'verify_time', verify_time)::text "
            "FROM public.users WHERE username IN ("
            + ",".join(sql_literal(u) for u in usernames)
            + ") ORDER BY username;",
            tuples_only=True,
        ).splitlines()
        count = 0
        chunks.append("-- Game user accounts (clean; no historical server/player/payment data)")
        for line in u_rows:
            if not line.strip():
                continue
            u = json.loads(line)
            pw_expr = f"decode({sql_literal(u['password_hex'])}, 'hex')" if u["password_hex"] else "NULL"
            vt_expr = f"{sql_literal(u['verify_time'])}::timestamptz" if u["verify_time"] else "NOW()"
            chunks.append(
                "INSERT INTO public.users (id, username, display_name, avatar_url, lang_tag, location, timezone, "
                "metadata, wallet, email, password, verify_time) VALUES ("
                f"{sql_literal(u['id'])}::uuid, {sql_literal(u['username'])}, {sql_literal(u['display_name'] or '')}, "
                f"{sql_literal(u['avatar_url'] or '')}, {sql_literal(u['lang_tag'] or 'vi')}, {sql_literal(u['location'] or '')}, "
                f"{sql_literal(u['timezone'] or 'Asia/Ho_Chi_Minh')}, "
                f"{sql_literal(json.dumps(u['metadata'] or {}, ensure_ascii=False))}::jsonb, "
                f"{sql_literal(json.dumps(u['wallet'] or {}, ensure_ascii=False))}::jsonb, "
                f"{sql_literal(u['email']) if u['email'] else 'NULL'}, {pw_expr}, {vt_expr}) "
                "ON CONFLICT (id) DO NOTHING;"
            )
            chunks.append(
                "INSERT INTO public.account_link_state (user_id, status, active_requests, merged_into) VALUES ("
                f"{sql_literal(u['id'])}::uuid, 'active', 0, NULL) ON CONFLICT (user_id) DO NOTHING;"
            )
            count += 1
        chunks.extend(["", "COMMIT;", ""])
        return "\n".join(chunks), count

    # 2. 02_users_admin.sql
    admin_sql, admin_cnt = export_users_sql("02_users_admin.sql", manifest["init_users"]["admin_game_usernames"], include_console=True)
    f_admin = INIT_DATA_DIR / "02_users_admin.sql"
    f_admin.write_text(admin_sql, encoding="utf-8", newline="\n")
    print(f"Wrote {f_admin} ({admin_cnt} game admin user(s))")

    # 3. 03_users_test.sql (tester@lkvustudio.com + 11 test.lv1..99 accounts + clean per-level templates)
    def cumulative_v2(ranges: Any, level: int, cap: int = 99) -> float:
        if level <= 1:
            return 0.0
        if not isinstance(ranges, list) or not ranges:
            return float(level - 1)
        total = 0.0
        for lv in range(2, min(level, cap) + 1):
            factor = 1.0
            for r in ranges:
                if int(r.get("from_level", 1)) <= lv <= int(r.get("to_level", cap)):
                    factor = float(r.get("factor", 1.0))
                    break
            total += factor
        return total

    def compute_hero_attrs_v2(hero_row: dict[str, Any], level: int) -> dict[str, Any]:
        attrs = hero_row.get("attributes") or {}
        growth = hero_row.get("level_up_stats") or {}
        bal_x = hero_row.get("balance_x") or []
        bal_stats = hero_row.get("balance_stats") or {}
        out_attrs: dict[str, Any] = {}
        keys = set(attrs.keys()) | set(growth.keys())
        for k in sorted(keys):
            base = float(attrs.get(k, 0) or 0)
            g = float(growth.get(k, 0) or 0)
            ranges = bal_stats.get(k) if isinstance(bal_stats, dict) and k in bal_stats else bal_x
            val = base + g * cumulative_v2(ranges, level, 99)
            out_attrs[k] = round(val, 4)
        return out_attrs

    def export_test_users_sql() -> tuple[str, int]:
        test_usernames: list[str] = manifest["init_users"]["test_game_usernames"]
        tester_cfg: dict[str, Any] = manifest["init_users"].get("tester_account") or {
            "id": "b7c2f3e8-4a1d-4e92-9f31-8c6a5d2e1b04",
            "username": "lkvu_tester",
            "email": "tester@lkvustudio.com",
            "display_name": "Tester",
        }
        grants_cfg: dict[str, Any] = manifest.get("test_account_grants") or {}
        grant_gold = int(grants_cfg.get("gold", 50000000))
        grant_gems = int(grants_cfg.get("gems", 1000000))
        grant_vip = int(grants_cfg.get("vip", 9))
        grant_vip_exp = int(grants_cfg.get("vip_exp", 128000))
        default_stk_qty = int(grants_cfg.get("default_stackable_quantity", 1000))
        upgrade_mat_qty = int(grants_cfg.get("upgrade_material_quantity", 10000))
        upgrade_mat_cats = set(grants_cfg.get("upgrade_material_categories") or ["material", "rune", "talisman_fragment"])
        upgrade_mat_extra = set(grants_cfg.get("upgrade_material_extra_ids") or [
            "element_enlightenment_charm",
            "than_luan_boost_charm",
            "domain_enhance_charm",
            "talisman_enhance_charm",
        ])
        strip_profile_keys = list(grants_cfg.get("strip_profile_keys") or [
            "activity", "combat_power", "sweep", "owned_iap_products",
            "claimed_daily_rewards", "meridian", "meridian_progress",
            "ruins_grades", "trial_tower",
        ])

        chunks = [
            "-- 03_users_test.sql",
            f"-- Extracted from {src_c}/{src_db} on {dt.datetime.now(dt.timezone.utc).isoformat()}",
            "-- Includes tester@lkvustudio.com (lkvustudio@test) and 11 tiered test accounts",
            "-- (test.lv1..test.lv99@lkvustudio.com / TTL-FfpOW-w5JxKdn9iF!) with clean per-level",
            f"-- templates ({grant_gold:,} gold, {grant_gems:,} gems, VIP {grant_vip}, full heroes at user level,",
            f"-- {upgrade_mat_qty:,} each upgrade stone/material/rune/fragment/charm for Spirit Root / Meridian /",
            f"-- Than Luan / Domain / Talisman, {default_stk_qty:,} other stackables, and 30 complete talismans).",
            "BEGIN;",
            "SET LOCAL client_min_messages = warning;",
            "",
        ]
        count = 0

        # A. Tester account (tester@lkvustudio.com / lkvustudio@test) - fresh Lv.1 player experience
        tester_pw_hex = psql_exec(
            src_c, src_db,
            "SELECT encode(convert_to(crypt('lkvustudio@test', '$2a$10$LkvuTesterInitSalt202u'), 'UTF8'), 'hex');",
            tuples_only=True,
        ).strip()
        chunks.extend([
            "-- Tester account (tester@lkvustudio.com / lkvustudio@test)",
            "INSERT INTO public.users (id, username, display_name, avatar_url, lang_tag, location, timezone, "
            "metadata, wallet, email, password, verify_time) VALUES ("
            f"{sql_literal(tester_cfg['id'])}::uuid, {sql_literal(tester_cfg['username'])}, "
            f"{sql_literal(tester_cfg.get('display_name', 'Tester'))}, '', 'vi', '', 'Asia/Ho_Chi_Minh', "
            f"'{{}}'::jsonb, '{{}}'::jsonb, {sql_literal(tester_cfg['email'])}, "
            f"decode({sql_literal(tester_pw_hex)}, 'hex'), NOW()) "
            "ON CONFLICT (id) DO NOTHING;",
            "INSERT INTO public.account_link_state (user_id, status, active_requests, merged_into) VALUES ("
            f"{sql_literal(tester_cfg['id'])}::uuid, 'active', 0, NULL) ON CONFLICT (user_id) DO NOTHING;",
            "",
        ])
        count += 1

        # B. Load catalog data needed to build clean, authoritative templates
        prog_cfg = psql_json(src_c, src_db, "SELECT value->'persistent_leveling' FROM public.game_config WHERE key = 'progression';") or {}
        user_exp_req: list[int] = prog_cfg.get("user_exp_required") or []
        hero_exp_req: list[int] = prog_cfg.get("hero_exp_required") or []
        max_hero_lvl = int(prog_cfg.get("max_hero_level") or 99)
        tl_unlock_raw = psql_exec(src_c, src_db, "SELECT COALESCE(unlock_level, 30) FROM public.game_than_luan_config LIMIT 1;", tuples_only=True).strip()
        than_luan_unlock_lvl = int(tl_unlock_raw) if tl_unlock_raw.isdigit() else 30

        stackable_rows = psql_json(
            src_c, src_db,
            "SELECT COALESCE(json_agg(json_build_object('id', id, 'category', COALESCE(category, '')) ORDER BY id), '[]'::json) "
            "FROM public.game_items WHERE stackable = true;",
        ) or []
        active_talismans = psql_json(src_c, src_db, "SELECT COALESCE(json_agg('talisman_' || id ORDER BY id), '[]'::json) FROM public.game_talismans WHERE active = true;") or []
        all_heroes = psql_json(
            src_c, src_db,
            "SELECT COALESCE(json_agg(json_build_object('id', id, 'attributes', attributes, 'level_up_stats', level_up_stats, "
            "'balance_x', balance_x, 'balance_stats', balance_stats) ORDER BY id), '[]'::json) FROM public.game_heroes;",
        ) or []

        # Extract 1 complete talisman sample per active talisman type from test_lv99 / test_lv10 in reference DB
        sample_talismans_raw = psql_json(
            src_c, src_db,
            "SELECT COALESCE(json_agg(elem), '[]'::json) FROM ("
            "  SELECT DISTINCT ON (elem->>'item_id') elem "
            "  FROM public.storage s "
            "  JOIN public.users u ON u.id = s.user_id, "
            "       jsonb_array_elements(s.value->'items') AS elem "
            "  WHERE u.username IN ('test_lv99', 'test_lv10', 'test_lv1') "
            "    AND s.collection = 'player_inventory' AND s.key = 's0000:g1:items' "
            "    AND elem->>'category' = 'talisman' "
            "  ORDER BY elem->>'item_id', u.username DESC"
            ") t;",
        ) or []
        talisman_by_id: dict[str, dict[str, Any]] = {}
        for t_item in sample_talismans_raw:
            tid = t_item.get("item_id")
            if tid:
                clean_t = dict(t_item)
                clean_t["quantity"] = 1
                clean_t["is_equipped"] = False
                clean_t["level"] = 1
                clean_t["exp"] = 0
                clean_t["durability"] = clean_t.get("max_durability", 100)
                clean_t["reforge_affixes"] = []
                if isinstance(clean_t.get("base_rolled_stats"), dict):
                    clean_t["current_stats"] = dict(clean_t["base_rolled_stats"])
                talisman_by_id[tid] = clean_t
        missing_tals = [tid for tid in active_talismans if tid not in talisman_by_id]
        if missing_tals:
            raise RuntimeError(f"Missing reference talisman samples in source DB: {missing_tals}")

        # Build clean standard inventory template:
        # 10,000 of every upgrade stone/material/rune/fragment/charm + 1,000 other stackables + 30 complete talismans
        clean_items: list[dict[str, Any]] = []
        upgrade_count = 0
        other_stk_count = 0
        for srow in stackable_rows:
            iid = srow["id"]
            cat = srow.get("category", "")
            is_upgrade_mat = (cat in upgrade_mat_cats) or (iid in upgrade_mat_extra)
            qty = upgrade_mat_qty if is_upgrade_mat else default_stk_qty
            if is_upgrade_mat:
                upgrade_count += 1
            else:
                other_stk_count += 1
            clean_items.append({"item_id": iid, "quantity": qty, "acquired_at": "2026-01-01T00:00:00.000Z"})
        for tid in active_talismans:
            clean_items.append(talisman_by_id[tid])
        clean_inventory_tpl = {"items": clean_items, "_iap_reward_ids": []}
        print(f"  Test inventory template: {upgrade_count} upgrade items @ {upgrade_mat_qty}, {other_stk_count} other stackables @ {default_stk_qty}, {len(active_talismans)} talismans")

        # Compliance profile template from test_lv99
        base_compliance = psql_json(
            src_c, src_db,
            "SELECT s.value FROM public.storage s JOIN public.users u ON u.id = s.user_id "
            "WHERE u.username = 'test_lv99' AND s.collection = 'compliance_activation' AND s.key = 'profile' LIMIT 1;",
        )

        # C. Export 11 test.lv* accounts + clean templates
        u_rows = psql_exec(
            src_c, src_db,
            "SELECT json_build_object("
            "'id', u.id, 'username', u.username, 'display_name', u.display_name, 'avatar_url', u.avatar_url, "
            "'lang_tag', u.lang_tag, 'location', u.location, 'timezone', u.timezone, "
            "'metadata', u.metadata, 'wallet', u.wallet, 'email', u.email, "
            "'password_hex', CASE WHEN u.password IS NULL THEN NULL ELSE encode(u.password, 'hex') END, "
            "'verify_time', u.verify_time, "
            "'profile', p.value)::text "
            "FROM public.users u "
            "LEFT JOIN public.storage p ON p.user_id = u.id AND p.collection = 'player_profiles' AND p.key = 's0000:g1:main' "
            "WHERE u.username IN ("
            + ",".join(sql_literal(u) for u in test_usernames)
            + ") ORDER BY NULLIF(regexp_replace(u.username, '[^0-9]', '', 'g'), '')::int, u.username;",
            tuples_only=True,
        ).splitlines()

        chunks.append("-- 11 tiered test accounts (test.lv1..test.lv99@lkvustudio.com / TTL-FfpOW-w5JxKdn9iF!)")
        for line in u_rows:
            if not line.strip():
                continue
            u = json.loads(line)
            m_lv = re.search(r"(\d+)$", u["username"])
            target_lvl = int(m_lv.group(1)) if m_lv else 1
            disp_name = f"Test Lv{target_lvl}"
            pw_expr = f"decode({sql_literal(u['password_hex'])}, 'hex')" if u["password_hex"] else "NULL"
            vt_expr = f"{sql_literal(u['verify_time'])}::timestamptz" if (u["verify_time"] and not str(u["verify_time"]).startswith("1970-")) else "NOW()"

            chunks.append(
                "INSERT INTO public.users (id, username, display_name, avatar_url, lang_tag, location, timezone, "
                "metadata, wallet, email, password, verify_time) VALUES ("
                f"{sql_literal(u['id'])}::uuid, {sql_literal(u['username'])}, {sql_literal(disp_name)}, "
                f"{sql_literal(u['avatar_url'] or '')}, {sql_literal(u['lang_tag'] or 'vi')}, {sql_literal(u['location'] or '')}, "
                f"{sql_literal(u['timezone'] or 'Asia/Ho_Chi_Minh')}, "
                f"{sql_literal(json.dumps(u['metadata'] or {}, ensure_ascii=False))}::jsonb, "
                f"{sql_literal(json.dumps(u['wallet'] or {}, ensure_ascii=False))}::jsonb, "
                f"{sql_literal(u['email'])}, {pw_expr}, {vt_expr}) "
                "ON CONFLICT (id) DO NOTHING;"
            )
            chunks.append(
                "INSERT INTO public.account_link_state (user_id, status, active_requests, merged_into) VALUES ("
                f"{sql_literal(u['id'])}::uuid, 'active', 0, NULL) ON CONFLICT (user_id) DO NOTHING;"
            )

            # Build normalized clean profile_template (zero stale dev combat/meridian/ruins state)
            prof = dict(u.get("profile") or {})
            prof["level"] = target_lvl
            prof["exp"] = 0
            prof["next_level_exp"] = int(user_exp_req[target_lvl - 1]) if 0 <= target_lvl - 1 < len(user_exp_req) else 0
            prof["resources"] = {"gold": grant_gold, "gems": grant_gems}
            prof["vip"] = grant_vip
            prof["vip_exp"] = grant_vip_exp
            prof["stamina"] = 30
            prof["elements"] = {"fire": 0, "wood": 0, "earth": 0, "metal": 0, "water": 0}
            prof["than_luan"] = {"level": 1 if target_lvl >= than_luan_unlock_lvl else 0, "revision": 0}
            prof["display_name"] = disp_name
            prof["name_changes_used"] = 0
            prof["_progression_run_ids"] = []
            if isinstance(prof.get("element_sources"), dict):
                prof["element_sources"] = dict(prof["element_sources"])
                prof["element_sources"]["growth_levels"] = target_lvl
            for transient_key in strip_profile_keys:
                prof.pop(transient_key, None)

            # Build clean heroes_template (all active game_heroes at target_lvl with Stat Engine V2 attributes)
            h_lvl = min(target_lvl, max_hero_lvl)
            h_next_exp = int(hero_exp_req[h_lvl - 1]) if 0 <= h_lvl - 1 < len(hero_exp_req) else 0
            heroes_list = [
                {
                    "hero_id": hrow["id"],
                    "owned": True,
                    "level": h_lvl,
                    "exp": 0,
                    "next_level_exp": h_next_exp,
                    "current_attribute": compute_hero_attrs_v2(hrow, h_lvl),
                }
                for hrow in all_heroes
            ]
            heroes_tpl = {"heroes": heroes_list, "_iap_reward_ids": []}

            comp_prof = None
            if isinstance(base_compliance, dict):
                comp_prof = dict(base_compliance)
            else:
                comp_prof = {
                    "revision": 1,
                    "birth_date": "1990-01-01",
                    "phone_owner": "self",
                    "tos_version": "v1.0",
                    "verified_at": int(time.time()),
                    "phone_number": "0900000111",
                    "guardian_name": "",
                    "policy_revision": 1,
                    "guardian_consent": False,
                    "is_phone_verified": True,
                    "guardian_birth_date": "",
                    "guardian_consent_at": None,
                }
            comp_prof["full_name"] = f"TEST ACCOUNT LV {target_lvl}"
            comp_prof["is_phone_verified"] = True
            comp_prof["verification_method"] = "sms_otp"
            comp_prof["activation_challenge_id"] = f"seed-test-lv{target_lvl}-compliance"

            comp_expr = f"{sql_literal(json.dumps(comp_prof, ensure_ascii=False))}::jsonb" if comp_prof is not None else "NULL"
            chunks.append(
                "INSERT INTO public.test_account_seed_templates "
                "(user_id, username, email, target_level, profile_template, inventory_template, heroes_template, compliance_profile, vip_credit_exp) VALUES ("
                f"{sql_literal(u['id'])}::uuid, {sql_literal(u['username'])}, {sql_literal(u['email'])}, {target_lvl}, "
                f"{sql_literal(json.dumps(prof, ensure_ascii=False))}::jsonb, "
                f"{sql_literal(json.dumps(clean_inventory_tpl, ensure_ascii=False))}::jsonb, "
                f"{sql_literal(json.dumps(heroes_tpl, ensure_ascii=False))}::jsonb, "
                f"{comp_expr}, {grant_vip_exp}) "
                "ON CONFLICT (user_id) DO UPDATE SET "
                "target_level = EXCLUDED.target_level, "
                "profile_template = EXCLUDED.profile_template, "
                "inventory_template = EXCLUDED.inventory_template, "
                "heroes_template = EXCLUDED.heroes_template, "
                "compliance_profile = EXCLUDED.compliance_profile, "
                "vip_credit_exp = EXCLUDED.vip_credit_exp, "
                "updated_at = NOW();"
            )
            count += 1

        chunks.extend([
            "",
            "-- Auto-provision onto any servers that already exist (no-op on fresh DB before server creation)",
            "SELECT public.provision_test_accounts_for_server(server_id, generation) FROM public.game_servers;",
            "",
            "COMMIT;",
            "",
        ])
        return "\n".join(chunks), count

    test_sql, test_cnt = export_test_users_sql()
    f_test = INIT_DATA_DIR / "03_users_test.sql"
    f_test.write_text(test_sql, encoding="utf-8", newline="\n")
    print(f"Wrote {f_test} ({test_cnt} test user(s) incl. tester + 11 tiered templates)")

    # 4. checksums.json
    checksums = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "source": f"{src_c}/{src_db}",
        "source_versions": {
            "enemy_catalog_releases": active_ec_ver,
            "remote_config_releases": active_rc_ver,
            "content_release_active": active_rel_id,
        },
        "normalized_versions": {
            "enemy_catalog_releases": 1,
            "remote_config_releases": 1,
            "content_release_active": new_rel_id,
            "static_catalog_version": 1,
        },
        "files": {
            "01_game_catalog.sql": sha256_file(f_cat),
            "02_users_admin.sql": sha256_file(f_admin),
            "03_users_test.sql": sha256_file(f_test),
        },
        "row_counts": row_counts,
        "admin_users_count": admin_cnt,
        "test_users_count": test_cnt,
    }
    f_chk = INIT_DATA_DIR / "checksums.json"
    f_chk.write_text(json.dumps(checksums, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {f_chk}")


def get_container_network(container: str) -> str:
    out = run_cmd(["docker", "inspect", container, "--format", "{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}"]).stdout.decode().strip()
    nets = [n for n in out.split() if n]
    if not nets:
        raise RuntimeError(f"Container {container} is not attached to any Docker network")
    return nets[0]


def cmd_migrate(args: argparse.Namespace) -> None:
    manifest = load_manifest()
    assert_not_protected(args.container, args.db, manifest, args.allow_protected)

    # 1. Apply 0000_roles_and_extensions.sql first
    f0000 = MIGRATIONS_DIR / "0000_roles_and_extensions.sql"
    print(f"Applying {f0000.name}...")
    psql_exec(args.container, args.db, f0000.read_bytes())

    # 2. Optionally set role passwords from args/env for login roles
    if args.runtime_password:
        psql_exec(args.container, args.db, f"ALTER ROLE ttl_game_runtime WITH LOGIN PASSWORD {sql_literal(args.runtime_password)};")

    # 3. Run Nakama native migrations if migration_info does not exist
    has_mig = psql_exec(args.container, args.db, "SELECT to_regclass('public.migration_info') IS NOT NULL;", tuples_only=True).strip()
    if has_mig != "t" and not args.skip_nakama_migrate:
        net = get_container_network(args.container)
        pg_pw = args.pg_password or os.environ.get("POSTGRES_PASSWORD", "")
        pg_user = args.pg_user or "nakama"
        pg_host = args.pg_host or args.container
        pg_port = str(args.pg_port or 5432)
        db_addr = f"{pg_user}:{pg_pw}@{pg_host}:{pg_port}/{args.db}?sslmode=disable"
        print(f"Running Nakama native `migrate up` ({args.nakama_image}) on network '{net}'...")
        run_cmd([
            "docker", "run", "--rm", "--network", net,
            args.nakama_image, "migrate", "up",
            "--database.address", db_addr,
        ])
    else:
        print(f"Skipping Nakama native migrate (migration_info_exists={has_mig}, skip={args.skip_nakama_migrate})")

    # 4. Ensure schema_migrations_v1 tracking table
    psql_exec(args.container, args.db, """
CREATE TABLE IF NOT EXISTS public.schema_migrations_v1 (
  filename TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
""")

    # 5. Apply numbered migrations 0001+ in order with checksum enforcement
    migration_files = sorted(p for p in MIGRATIONS_DIR.glob("*.sql") if p.name != "0000_roles_and_extensions.sql")
    applied_raw = psql_exec(args.container, args.db, "SELECT filename || '|' || sha256 FROM public.schema_migrations_v1;", tuples_only=True)
    applied: dict[str, str] = {}
    for line in applied_raw.splitlines():
        if "|" in line:
            k, v = line.strip().split("|", 1)
            applied[k] = v

    for path in migration_files:
        digest = sha256_file(path)
        if path.name in applied:
            if applied[path.name] != digest:
                raise SystemExit(
                    f"CHECKSUM MISMATCH for already-applied migration '{path.name}'! "
                    f"Recorded={applied[path.name]}, Disk={digest}. Never modify applied migrations."
                )
            print(f"SKIP {path.name} (already applied, checksum OK)")
            continue
        print(f"APPLY {path.name} ...")
        psql_exec(args.container, args.db, path.read_bytes())
        psql_exec(
            args.container, args.db,
            f"INSERT INTO public.schema_migrations_v1 (filename, sha256) VALUES ({sql_literal(path.name)}, {sql_literal(digest)});",
        )
        print(f"OK   {path.name} ({digest[:12]})")

    print("Migrations complete.")


def cmd_adopt_baseline(args: argparse.Namespace) -> None:
    """Adopt baseline migrations (0001-0003) on an existing DB and apply 0004+."""
    manifest = load_manifest()
    assert_not_protected(args.container, args.db, manifest, args.allow_protected)

    has_mig = psql_exec(args.container, args.db, "SELECT to_regclass('public.migration_info') IS NOT NULL;", tuples_only=True).strip()
    has_srv = psql_exec(args.container, args.db, "SELECT to_regclass('public.game_servers') IS NOT NULL;", tuples_only=True).strip()
    if has_mig != "t" or has_srv != "t":
        raise SystemExit(
            f"adopt-baseline requires an existing initialized DB (migration_info={has_mig}, game_servers={has_srv}). "
            "Use `migrate` for empty databases."
        )

    psql_exec(args.container, args.db, """
CREATE TABLE IF NOT EXISTS public.schema_migrations_v1 (
  filename TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
""")

    adopted_baseline = {
        "0001_baseline_schema.sql",
        "0002_partitions_bootstrap.sql",
        "0003_grants_and_permissions.sql",
    }
    migration_files = sorted(p for p in MIGRATIONS_DIR.glob("*.sql") if p.name != "0000_roles_and_extensions.sql")
    applied_raw = psql_exec(args.container, args.db, "SELECT filename || '|' || sha256 FROM public.schema_migrations_v1;", tuples_only=True)
    applied: dict[str, str] = {}
    for line in applied_raw.splitlines():
        if "|" in line:
            k, v = line.strip().split("|", 1)
            applied[k] = v

    for path in migration_files:
        digest = sha256_file(path)
        if path.name in applied:
            if applied[path.name] != digest:
                raise SystemExit(
                    f"CHECKSUM MISMATCH for already-applied migration '{path.name}'! "
                    f"Recorded={applied[path.name]}, Disk={digest}. Never modify applied migrations."
                )
            print(f"SKIP {path.name} (already recorded, checksum OK)")
            continue
        if path.name in adopted_baseline:
            psql_exec(
                args.container, args.db,
                f"INSERT INTO public.schema_migrations_v1 (filename, sha256) VALUES ({sql_literal(path.name)}, {sql_literal(digest)});",
            )
            print(f"ADOPT {path.name} ({digest[:12]})")
            continue
        print(f"APPLY {path.name} ...")
        psql_exec(args.container, args.db, path.read_bytes())
        psql_exec(
            args.container, args.db,
            f"INSERT INTO public.schema_migrations_v1 (filename, sha256) VALUES ({sql_literal(path.name)}, {sql_literal(digest)});",
        )
        print(f"OK    {path.name} ({digest[:12]})")

    print("Baseline adoption and incremental migrations complete.")


def cmd_seed(args: argparse.Namespace) -> None:
    manifest = load_manifest()
    assert_not_protected(args.container, args.db, manifest, args.allow_protected)
    checksums = json.loads((INIT_DATA_DIR / "checksums.json").read_text(encoding="utf-8"))

    to_apply = ["01_game_catalog.sql", "02_users_admin.sql"]
    if args.with_test_users:
        to_apply.append("03_users_test.sql")

    for fname in to_apply:
        path = INIT_DATA_DIR / fname
        actual = sha256_file(path)
        expected = checksums["files"].get(fname)
        if expected and actual != expected and not args.ignore_checksum:
            raise SystemExit(f"Init file checksum mismatch for {fname}: expected={expected}, actual={actual}")
        print(f"SEED {fname} ...")
        psql_exec(args.container, args.db, path.read_bytes())
        print(f"OK   {fname}")

    # Verify normalized versions = 1
    checks = psql_json(args.container, args.db, """
SELECT json_build_object(
  'remote_config_max', (SELECT MAX(config_version) FROM public.remote_config_releases),
  'rc_system_enemy_catalog_version', (SELECT snapshot->'system'->>'enemy_catalog_version' FROM public.remote_config_releases ORDER BY config_version DESC LIMIT 1),
  'enemy_catalog_active', (SELECT active_release FROM public.enemy_catalog_state WHERE id = 1),
  'enemy_catalog_rev', (SELECT revision FROM public.enemy_catalog_state WHERE id = 1),
  'ec_snapshot_framework_version', (SELECT snapshot->'framework'->>'catalog_version' FROM public.enemy_catalog_releases ORDER BY version DESC LIMIT 1),
  'framework_version', (SELECT value#>>'{enemy_framework,catalog_version}' FROM public.game_config WHERE key='progression'),
  'runtime_version', (SELECT COALESCE(metadata->>'runtime_version',active_release::text) FROM public.enemy_catalog_state WHERE id=1),
  'release_content_version', (SELECT r.content_version FROM log_economy.content_release_active a JOIN log_economy.content_release r USING(release_id) WHERE a.id=1),
  'roadmap_catalog_count', (SELECT COUNT(*) FROM log_economy.roadmap_catalog),
  'lang_module_max_version', (SELECT COALESCE(MAX(version), 0) FROM public.lang_module_versions),
  'lang_bundle_max_version', (SELECT COALESCE(MAX(version), 0) FROM public.lang_published_bundles),
  'static_catalog_version', (SELECT config_version FROM public.static_catalog_version WHERE id = 1),
  'content_release_active', (SELECT release_id FROM log_economy.content_release_active WHERE id = 1),
  'content_release_header_ready', (
    SELECT COUNT(*) = 1
    FROM log_economy.content_release_active a
    JOIN log_economy.content_release r ON r.release_id = a.release_id
    JOIN log_economy.content_release_blob b_cr ON b_cr.blob_sha256 = r.combat_rules_sha256
    JOIN log_economy.content_release_blob b_cl ON b_cl.blob_sha256 = r.combat_leveling_sha256
    JOIN log_economy.content_release_blob b_tr ON b_tr.blob_sha256 = r.talisman_rules_sha256
    JOIN log_economy.content_release_blob b_tl ON b_tl.blob_sha256 = r.than_luan_sha256
    JOIN log_economy.roadmap_catalog rm ON rm.roadmap_sha256 = r.roadmap_sha256
    WHERE a.id = 1
  ),
  'trial_tower_releases_count', (SELECT COUNT(*) FROM public.admin_trial_tower_releases),
  'trial_tower_release_id', (SELECT release_id FROM public.admin_trial_tower_releases ORDER BY seq DESC LIMIT 1),
  'trial_tower_draft_revision', (SELECT revision FROM public.admin_trial_tower_draft WHERE id = 'default'),
  'trial_tower_draft_base', (SELECT base_release_id FROM public.admin_trial_tower_draft WHERE id = 'default'),
  'gift_code_templates_count', (SELECT COUNT(*) FROM public.gift_code_seed_templates),
  'gift_code_templates_all_7d', (SELECT COALESCE(BOOL_AND(duration_days = 7), FALSE) FROM public.gift_code_seed_templates),
  'gift_codes_storage_before_open', (SELECT COUNT(*) FROM public.storage WHERE collection = 'gift_codes'),
  'open_servers_count', (SELECT COUNT(*) FROM public.game_servers WHERE status = 'open')
)::text;
""")
    print("Seeded versions:", json.dumps(checks))
    expected_rel = checksums["normalized_versions"]["content_release_active"]
    if (
        checks["remote_config_max"] != 1
        or checks["enemy_catalog_active"] != 1
        or checks["enemy_catalog_rev"] != 1
        or checks["static_catalog_version"] != 1
        or checks["roadmap_catalog_count"] != 1
        or checks["lang_module_max_version"] != 1
        or checks["lang_bundle_max_version"] != 1
        or any(str(checks[k]) != "1" for k in (
            "framework_version", "runtime_version", "release_content_version",
            "rc_system_enemy_catalog_version", "ec_snapshot_framework_version",
        ))
        or checks["content_release_active"] != expected_rel
        or checks["content_release_header_ready"] is not True
        or checks["trial_tower_releases_count"] != 1
        or checks["trial_tower_release_id"] != expected_rel
        or checks["trial_tower_draft_revision"] != 1
        or checks["trial_tower_draft_base"] != expected_rel
        or checks["gift_code_templates_count"] < 1
        or checks["gift_code_templates_all_7d"] is not True
        or (checks["open_servers_count"] == 0 and checks["gift_codes_storage_before_open"] != 0)
    ):
        raise SystemExit(f"Version reset verification FAILED: {checks} (expected rel={expected_rel})")
    print("Seed verification PASSED (all versions = 1).")


SCHEMA_QUERY_SQL = r"""
WITH tables AS (
  SELECT t.table_schema || '.' || t.table_name AS key
  FROM information_schema.tables t
  JOIN pg_namespace n ON n.nspname = t.table_schema
  JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = t.table_name
  WHERE t.table_schema IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND t.table_type = 'BASE TABLE'
    AND NOT c.relispartition
),
columns AS (
  SELECT col.table_schema || '.' || col.table_name || '.' || col.column_name AS key,
         json_build_object('data_type', col.data_type, 'udt_name', col.udt_name,
                           'is_nullable', col.is_nullable, 'column_default', col.column_default) AS val
  FROM information_schema.columns col
  JOIN pg_namespace n ON n.nspname = col.table_schema
  JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = col.table_name
  WHERE col.table_schema IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND c.relkind IN ('r','p') AND NOT c.relispartition
),
constraints AS (
  SELECT n.nspname || '.' || c.relname || ':' || con.conname AS key,
         pg_get_constraintdef(con.oid) AS val
  FROM pg_constraint con
  JOIN pg_class c ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND NOT c.relispartition
),
indexes AS (
  SELECT n.nspname || '.' || t.relname || ':' || i.relname AS key,
         pg_get_indexdef(i.oid) AS val
  FROM pg_index ix
  JOIN pg_class t ON t.oid = ix.indrelid
  JOIN pg_class i ON i.oid = ix.indexrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND NOT t.relispartition AND NOT i.relispartition
),
views AS (
  SELECT schemaname || '.' || viewname AS key, md5(definition) AS val
  FROM pg_views
  WHERE schemaname IN ('public','log_economy','log_reconciliation','infra_evidence')
),
functions AS (
  SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS key,
         json_build_object(
           'result', pg_get_function_result(p.oid),
           'body_md5', CASE WHEN p.prokind = 'f' THEN md5(regexp_replace(pg_get_functiondef(p.oid), '\s+', ' ', 'g')) ELSE '' END
         ) AS val
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
),
triggers AS (
  SELECT n.nspname || '.' || t.relname || ':' || tg.tgname AS key,
         pg_get_triggerdef(tg.oid) AS val
  FROM pg_trigger tg
  JOIN pg_class t ON t.oid = tg.tgrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND NOT tg.tgisinternal AND NOT t.relispartition
),
grants AS (
  SELECT 'schema:' || n.nspname || ':' || r.rolname || ':' || a.privilege_type AS key
  FROM pg_namespace n
  CROSS JOIN LATERAL aclexplode(n.nspacl) a
  JOIN pg_roles r ON r.oid = a.grantee
  WHERE n.nspacl IS NOT NULL
    AND n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND r.rolname IN ('ttl_game_runtime','ttl_log_compactor','ttl_log_exporter','ttl_log_query','c277_financial_export_reader','c277_financial_hold_operator')
  UNION
  SELECT 'table:' || g.table_schema || '.' || g.table_name || ':' || g.grantee || ':' || g.privilege_type AS key
  FROM information_schema.role_table_grants g
  JOIN pg_namespace n ON n.nspname = g.table_schema
  JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = g.table_name
  WHERE g.table_schema IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND g.grantee IN ('ttl_game_runtime','ttl_log_compactor','ttl_log_exporter','ttl_log_query','c277_financial_export_reader','c277_financial_hold_operator')
    AND NOT c.relispartition
  UNION
  SELECT 'seq:' || n.nspname || '.' || c.relname || ':' || r.rolname || ':' || a.privilege_type AS key
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(c.relacl) a
  JOIN pg_roles r ON r.oid = a.grantee
  WHERE c.relacl IS NOT NULL
    AND c.relkind = 'S'
    AND n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND r.rolname IN ('ttl_game_runtime','ttl_log_compactor','ttl_log_exporter','ttl_log_query','c277_financial_export_reader','c277_financial_hold_operator')
  UNION
  SELECT 'fn:' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' || r.rolname || ':' || a.privilege_type AS key
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN LATERAL aclexplode(p.proacl) a
  JOIN pg_roles r ON r.oid = a.grantee
  WHERE p.proacl IS NOT NULL
    AND n.nspname IN ('public','log_economy','log_reconciliation','infra_evidence')
    AND r.rolname IN ('ttl_game_runtime','ttl_log_compactor','ttl_log_exporter','ttl_log_query','c277_financial_export_reader','c277_financial_hold_operator')
),
extensions AS (
  SELECT extname AS key, extversion AS val FROM pg_extension
)
SELECT json_build_object(
  'tables', COALESCE((SELECT json_agg(key ORDER BY key) FROM tables), '[]'::json),
  'columns', COALESCE((SELECT json_object_agg(key, val) FROM columns), '{}'::json),
  'constraints', COALESCE((SELECT json_object_agg(key, val) FROM constraints), '{}'::json),
  'indexes', COALESCE((SELECT json_object_agg(key, val) FROM indexes), '{}'::json),
  'views', COALESCE((SELECT json_object_agg(key, val) FROM views), '{}'::json),
  'functions', COALESCE((SELECT json_object_agg(key, val) FROM functions), '{}'::json),
  'triggers', COALESCE((SELECT json_object_agg(key, val) FROM triggers), '{}'::json),
  'grants', COALESCE((SELECT json_agg(key ORDER BY key) FROM grants), '[]'::json),
  'extensions', COALESCE((SELECT json_object_agg(key, val) FROM extensions), '{}'::json)
)::text;
"""


def run_diff_schema(ref_c: str, ref_db: str, tgt_c: str, tgt_db: str, manifest: dict[str, Any]) -> dict[str, Any]:
    ignore_tbls = set(manifest.get("diff_schema_ignore_tables", []))
    ignore_funcs = set(manifest.get("diff_schema_ignore_functions", []))

    ref = psql_json(ref_c, ref_db, SCHEMA_QUERY_SQL)
    tgt = psql_json(tgt_c, tgt_db, SCHEMA_QUERY_SQL)

    def filter_keys(d: Any, kind: str) -> Any:
        if isinstance(d, list):
            if kind == "tables":
                return [x for x in d if x not in ignore_tbls]
            if kind == "grants":
                out_g = []
                for x in d:
                    parts = x.split(":", 2)
                    if len(parts) >= 2:
                        gkind, obj = parts[0], parts[1]
                        if gkind == "table" and obj in ignore_tbls:
                            continue
                        if gkind == "fn" and obj in ignore_funcs:
                            continue
                    out_g.append(x)
                return out_g
            return d
        out = {}
        for k, v in d.items():
            if kind in ("columns", "constraints", "indexes", "triggers"):
                tbl = k.split(":")[0]
                if kind == "columns":
                    tbl = ".".join(k.split(".")[:2])
                if tbl in ignore_tbls:
                    continue
            if kind == "functions" and k in ignore_funcs:
                continue
            out[k] = v
        return out

    report: dict[str, Any] = {"ok": True, "summary": {}, "diffs": {}}
    for kind in ("tables", "columns", "constraints", "indexes", "views", "functions", "triggers", "grants", "extensions"):
        r_obj = filter_keys(ref[kind], kind)
        t_obj = filter_keys(tgt[kind], kind)
        if isinstance(r_obj, list):
            r_set, t_set = set(r_obj), set(t_obj)
            missing = sorted(r_set - t_set)
            extra = sorted(t_set - r_set)
            report["summary"][kind] = {"ref": len(r_set), "target": len(t_set), "missing": len(missing), "extra": len(extra), "changed": 0}
            if kind == "grants":
                # Missing grants in target are always fatal; extra least-privilege read grants added by newer migrations are informational.
                if missing:
                    report["ok"] = False
                    report["diffs"][kind] = {"missing": missing, "extra": extra}
            elif missing or extra:
                report["ok"] = False
                report["diffs"][kind] = {"missing": missing, "extra": extra}
        else:
            r_keys, t_keys = set(r_obj.keys()), set(t_obj.keys())
            missing = sorted(r_keys - t_keys)
            extra = sorted(t_keys - r_keys)
            changed = []
            for k in sorted(r_keys & t_keys):
                if r_obj[k] != t_obj[k]:
                    # Normalize minor whitespace in default/constraint expressions if identical
                    if isinstance(r_obj[k], str) and isinstance(t_obj[k], str):
                        r_ws = re.sub(r"\s+", " ", r_obj[k]).strip()
                        t_ws = re.sub(r"\s+", " ", t_obj[k]).strip()
                        if r_ws == t_ws:
                            continue
                        # PostgreSQL pg_get_constraintdef can differ in associative parens on AND-only CHECK expressions.
                        if (
                            kind == "constraints"
                            and r_ws.startswith("CHECK ")
                            and t_ws.startswith("CHECK ")
                            and " OR " not in r_ws.upper()
                            and " OR " not in t_ws.upper()
                            and re.sub(r"[()\s]+", "", r_ws) == re.sub(r"[()\s]+", "", t_ws)
                        ):
                            continue
                    changed.append({"key": k, "ref": r_obj[k], "target": t_obj[k]})
            report["summary"][kind] = {"ref": len(r_keys), "target": len(t_keys), "missing": len(missing), "extra": len(extra), "changed": len(changed)}
            if missing or extra or changed:
                report["ok"] = False
                report["diffs"][kind] = {"missing": missing[:30], "extra": extra[:30], "changed": changed[:30]}
    return report


def cmd_diff_schema(args: argparse.Namespace) -> None:
    manifest = load_manifest()
    report = run_diff_schema(args.ref_container, args.ref_db, args.target_container, args.target_db, manifest)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    if not report["ok"]:
        raise SystemExit(1)


def run_diff_data(ref_c: str, ref_db: str, tgt_c: str, tgt_db: str, manifest: dict[str, Any]) -> dict[str, Any]:
    report: dict[str, Any] = {"ok": True, "catalog_diffs": [], "excluded_non_empty": [], "version_checks": {}}
    for tbl in manifest["game_catalog_tables"]:
        r_cnt = int(psql_exec(ref_c, ref_db, f"SELECT COUNT(*) FROM {tbl};", tuples_only=True).strip())
        t_cnt = int(psql_exec(tgt_c, tgt_db, f"SELECT COUNT(*) FROM {tbl};", tuples_only=True).strip())
        # Order-independent row hash using md5 over sorted row text
        hash_sql = f"SELECT COALESCE(md5(string_agg(h, '' ORDER BY h)), 'empty') FROM (SELECT md5(t::text) AS h FROM {tbl} t) s;"
        if tbl == "public.game_config":
            # Only the embedded version differs by design. Verify the target version separately below.
            hash_sql = hash_sql.replace("md5(t::text)", """md5((CASE WHEN t.key='progression'
                THEN jsonb_set(to_jsonb(t), '{value,enemy_framework,catalog_version}', to_jsonb('1'::text), false)
                ELSE to_jsonb(t) END)::text)""")
        elif tbl in ("public.lang_module_versions", "public.lang_published_bundles"):
            # i18n module version counters are normalized to 1 on clean init while preserving exact content/payload.
            hash_sql = hash_sql.replace("md5(t::text)", "md5(jsonb_set(to_jsonb(t), '{version}', '1'::jsonb, false)::text)")
        r_hash = psql_exec(ref_c, ref_db, hash_sql, tuples_only=True).strip()
        t_hash = psql_exec(tgt_c, tgt_db, hash_sql, tuples_only=True).strip()
        if r_cnt != t_cnt or r_hash != t_hash:
            report["ok"] = False
            report["catalog_diffs"].append({"table": tbl, "ref_count": r_cnt, "target_count": t_cnt, "ref_hash": r_hash, "target_hash": t_hash})

    # Verify excluded tables are empty in target
    for tbl in manifest["excluded_tables"]:
        t_cnt = int(psql_exec(tgt_c, tgt_db, f"SELECT COUNT(*) FROM {tbl};", tuples_only=True).strip())
        if t_cnt != 0:
            report["ok"] = False
            report["excluded_non_empty"].append({"table": tbl, "target_count": t_cnt})

    # Expected non-TEST_* gift code template count from reference DB
    gc_cfg = manifest["gift_codes"]
    exclude_conds = " AND ".join(f"key NOT LIKE {sql_literal(p + '%')}" for p in gc_cfg["exclude_prefixes"])
    ref_gc_cnt = int(psql_exec(
        ref_c, ref_db,
        f"SELECT COUNT(*) FROM public.storage WHERE collection = {sql_literal(gc_cfg['collection'])} "
        f"AND user_id = {sql_literal(gc_cfg['owner_user_id'])}::uuid AND {exclude_conds};",
        tuples_only=True,
    ).strip())

    # Verify version = 1 in target
    ver = psql_json(tgt_c, tgt_db, """
SELECT json_build_object(
  'remote_config_releases_count', (SELECT COUNT(*) FROM public.remote_config_releases),
  'remote_config_version', (SELECT MAX(config_version) FROM public.remote_config_releases),
  'rc_system_enemy_catalog_version', (SELECT snapshot->'system'->>'enemy_catalog_version' FROM public.remote_config_releases ORDER BY config_version DESC LIMIT 1),
  'enemy_catalog_releases_count', (SELECT COUNT(*) FROM public.enemy_catalog_releases),
  'enemy_catalog_active', (SELECT active_release FROM public.enemy_catalog_state WHERE id = 1),
  'enemy_catalog_revision', (SELECT revision FROM public.enemy_catalog_state WHERE id = 1),
  'ec_snapshot_framework_version', (SELECT snapshot->'framework'->>'catalog_version' FROM public.enemy_catalog_releases ORDER BY version DESC LIMIT 1),
  'roadmap_catalog_count', (SELECT COUNT(*) FROM log_economy.roadmap_catalog),
  'lang_module_max_version', (SELECT COALESCE(MAX(version), 0) FROM public.lang_module_versions),
  'lang_bundle_max_version', (SELECT COALESCE(MAX(version), 0) FROM public.lang_published_bundles),
  'content_release_count', (SELECT COUNT(*) FROM log_economy.content_release),
  'content_release_active', (SELECT release_id FROM log_economy.content_release_active WHERE id = 1),
  'content_release_header_ready', (
    SELECT COUNT(*) = 1
    FROM log_economy.content_release_active a
    JOIN log_economy.content_release r ON r.release_id = a.release_id
    JOIN log_economy.content_release_blob b_cr ON b_cr.blob_sha256 = r.combat_rules_sha256
    JOIN log_economy.content_release_blob b_cl ON b_cl.blob_sha256 = r.combat_leveling_sha256
    JOIN log_economy.content_release_blob b_tr ON b_tr.blob_sha256 = r.talisman_rules_sha256
    JOIN log_economy.content_release_blob b_tl ON b_tl.blob_sha256 = r.than_luan_sha256
    JOIN log_economy.roadmap_catalog rm ON rm.roadmap_sha256 = r.roadmap_sha256
    WHERE a.id = 1
  ),
  'framework_version', (SELECT value#>>'{enemy_framework,catalog_version}' FROM public.game_config WHERE key='progression'),
  'runtime_version', (SELECT COALESCE(metadata->>'runtime_version',active_release::text) FROM public.enemy_catalog_state WHERE id=1),
  'release_content_version', (SELECT r.content_version FROM log_economy.content_release_active a JOIN log_economy.content_release r USING(release_id) WHERE a.id=1),
  'static_catalog_version', (SELECT config_version FROM public.static_catalog_version WHERE id = 1),
  'trial_tower_releases_count', (SELECT COUNT(*) FROM public.admin_trial_tower_releases),
  'trial_tower_release_id', (SELECT release_id FROM public.admin_trial_tower_releases ORDER BY seq DESC LIMIT 1),
  'trial_tower_draft_revision', (SELECT revision FROM public.admin_trial_tower_draft WHERE id = 'default'),
  'trial_tower_draft_base', (SELECT base_release_id FROM public.admin_trial_tower_draft WHERE id = 'default'),
  'gift_code_templates_count', (SELECT COUNT(*) FROM public.gift_code_seed_templates),
  'gift_code_templates_all_7d', (SELECT COALESCE(BOOL_AND(duration_days = 7), FALSE) FROM public.gift_code_seed_templates),
  'gift_codes_count', (SELECT COUNT(*) FROM public.storage WHERE collection = 'gift_codes'),
  'test_gift_codes_count', (SELECT COUNT(*) FROM public.storage WHERE collection = 'gift_codes' AND key LIKE 'TEST_%'),
  'refund_policy_v1_observe', (
    SELECT COUNT(*) = 1 AND BOOL_AND(version = 1 AND status = 'published' AND policy->>'mode' = 'observe')
    FROM public.refund_policy_versions
  ),
  'c271_currency_funding_view_exists', (to_regclass('log_economy.c271_currency_funding') IS NOT NULL)
)::text;
""")
    report["version_checks"] = ver
    if (
        ver["remote_config_releases_count"] != 1
        or ver["remote_config_version"] != 1
        or ver["enemy_catalog_releases_count"] != 1
        or ver["enemy_catalog_active"] != 1
        or ver["enemy_catalog_revision"] != 1
        or ver["roadmap_catalog_count"] != 1
        or ver["lang_module_max_version"] != 1
        or ver["lang_bundle_max_version"] != 1
        or ver["content_release_count"] != 1
        or not str(ver["content_release_active"]).startswith("rel_1_1_")
        or ver["content_release_header_ready"] is not True
        or ver["static_catalog_version"] != 1
        or ver["trial_tower_releases_count"] != 1
        or ver["trial_tower_release_id"] != ver["content_release_active"]
        or ver["trial_tower_draft_revision"] != 1
        or ver["trial_tower_draft_base"] != ver["content_release_active"]
        or any(str(ver[k]) != "1" for k in (
            "framework_version", "runtime_version", "release_content_version",
            "rc_system_enemy_catalog_version", "ec_snapshot_framework_version",
        ))
        or ver["gift_code_templates_count"] != ref_gc_cnt
        or ver["gift_code_templates_all_7d"] is not True
        or ver["gift_codes_count"] != 0
        or ver["test_gift_codes_count"] != 0
        or ver["refund_policy_v1_observe"] is not True
        or ver["c271_currency_funding_view_exists"] is not True
    ):
        report["ok"] = False

    report["catalog_tables_checked"] = len(manifest["game_catalog_tables"])
    report["excluded_tables_checked"] = len(manifest["excluded_tables"])
    return report


def cmd_diff_data(args: argparse.Namespace) -> None:
    manifest = load_manifest()
    report = run_diff_data(args.ref_container, args.ref_db, args.target_container, args.target_db, manifest)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    if not report["ok"]:
        raise SystemExit(1)


def http_json(url: str, method: str = "GET", body: Any = None, headers: dict[str, str] | None = None, timeout: int = 20) -> tuple[int, Any]:
    hdrs = {"Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw}


def wait_for_pg(container: str, db: str, timeout: int = 45) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        proc = run_cmd(["docker", "exec", container, "pg_isready", "-U", "nakama", "-d", db], check=False)
        if proc.returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError(f"Timed out waiting for Postgres in {container}")


def wait_for_http(url: str, timeout: int = 60) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            code, _ = http_json(url, timeout=3)
            if 200 <= code < 500:
                return
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError(f"Timed out waiting for HTTP endpoint {url}")


def cmd_verify_e2e(args: argparse.Namespace) -> None:
    manifest = load_manifest()
    net = "ttl-clean-verify-net"
    pg_c = "ttl-clean-verify-pg"
    nk_c = "ttl-clean-verify-nakama"
    db_name = "nakama_clean"
    pg_pw = "verify_pg_pw_" + secrets.token_hex(6)
    rt_pw = "verify_rt_pw_" + secrets.token_hex(6)
    server_key = "verify-server-key-2026"
    http_key = "verify-http-key-2026"
    admin_pw = "VerifyAdmin!2026"
    test_pw = "VerifyTest!2026"
    nk_port = args.nakama_port
    pg_host_port = args.pg_port
    server_id = "s0001"

    report: dict[str, Any] = {
        "started_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "server_id_tested": server_id,
        "steps": {},
        "ok": False,
    }

    def cleanup() -> None:
        if args.keep_containers:
            print(f"Keeping containers ({pg_c}, {nk_c}) on network {net} as requested.")
            return
        for c in (nk_c, pg_c):
            run_cmd(["docker", "rm", "-f", c], check=False)
        run_cmd(["docker", "network", "rm", net], check=False)

    cleanup()
    try:
        # 1. Create isolated network & Postgres container
        print("[1/7] Starting isolated Postgres container...")
        run_cmd(["docker", "network", "create", net])
        run_cmd([
            "docker", "run", "-d", "--name", pg_c, "--network", net,
            "-p", f"127.0.0.1:{pg_host_port}:5432",
            "-e", f"POSTGRES_DB={db_name}",
            "-e", "POSTGRES_USER=nakama",
            "-e", f"POSTGRES_PASSWORD={pg_pw}",
            args.pg_image,
        ])
        wait_for_pg(pg_c, db_name)
        report["steps"]["postgres_start"] = "OK"

        # 2. Run migrations (and verify idempotency on second pass)
        print("[2/7] Running baseline migrations (0000 -> nakama migrate up -> 0001+)...")
        mig_args = argparse.Namespace(
            container=pg_c, db=db_name, nakama_image=args.nakama_image,
            skip_nakama_migrate=False, pg_user="nakama", pg_password=pg_pw,
            pg_host=pg_c, pg_port=5432, runtime_password=rt_pw, allow_protected=False,
        )
        cmd_migrate(mig_args)
        cmd_migrate(mig_args)
        report["steps"]["migrate"] = "OK (idempotent)"

        # Verify compliance_consent_log insert + least-privilege block + owner immutability trigger
        psql_exec(pg_c, db_name, """
BEGIN;
SET LOCAL ROLE ttl_game_runtime;
INSERT INTO public.compliance_consent_log (
  id, user_id, challenge_id, actor_role, player_full_name, player_birth_date,
  verified_phone, verification_method, verified_at, verified_at_vn, policy_revision
) VALUES (
  gen_random_uuid(), '00000000-0000-0000-0000-000000000000'::uuid, 'e2e_probe_challenge', 'self',
  'E2E PROBE', '1990-01-01', '0900000000', 'mock', NOW(), '2026-12-30 15:00:00+07', 1
);
DO $$
BEGIN
  BEGIN
    DELETE FROM public.compliance_consent_log WHERE challenge_id = 'e2e_probe_challenge';
    RAISE EXCEPTION 'compliance_consent_log delete unexpectedly succeeded for runtime role';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  BEGIN
    DELETE FROM public.compliance_consent_log WHERE challenge_id = 'e2e_probe_challenge';
    RAISE EXCEPTION 'compliance_consent_log delete unexpectedly succeeded for owner';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%immutable%' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK;
""")
        # Verify ensure_runtime_partitions works as ttl_game_runtime and propagates parent grants to new future partitions
        part_probe = psql_json(pg_c, db_name, """
BEGIN;
SET LOCAL ROLE ttl_game_runtime;
DO $$
DECLARE
  v_res JSONB;
  v_ledger TEXT;
  v_telem TEXT;
BEGIN
  v_res := log_economy.ensure_runtime_partitions(NOW() + INTERVAL '60 days');
  SELECT elem INTO v_ledger FROM jsonb_array_elements_text(v_res->'created') elem WHERE elem LIKE 'log_economy.ledger_%' LIMIT 1;
  SELECT elem INTO v_telem FROM jsonb_array_elements_text(v_res->'created') elem WHERE elem LIKE 'log_economy.telemetry_event_%' LIMIT 1;
  IF v_ledger IS NULL OR NOT has_table_privilege('ttl_game_runtime', v_ledger, 'SELECT') THEN
    RAISE EXCEPTION 'Future ledger partition SELECT grant failed: %', v_res;
  END IF;
  IF v_telem IS NULL OR NOT has_table_privilege('ttl_game_runtime', v_telem, 'INSERT') THEN
    RAISE EXCEPTION 'Future telemetry partition INSERT grant failed: %', v_res;
  END IF;
END $$;
ROLLBACK;
SELECT '{"ok":true}'::text;
""")
        report["steps"]["runtime_role_probes"] = {"compliance_consent_log": "OK", "future_partition_grants": (part_probe or {}).get("ok") is True}

        # 3. Diff schema against reference DB
        print("[3/7] Comparing schema against reference DB...")
        schema_rep = run_diff_schema(args.ref_container, args.ref_db, pg_c, db_name, manifest)
        report["steps"]["diff_schema"] = schema_rep
        if not schema_rep["ok"]:
            raise RuntimeError(f"Schema diff FAILED: {json.dumps(schema_rep, ensure_ascii=False)[:1500]}")
        print("Schema diff: 100% MATCH!")

        # 4. Seed init data + test users & diff data
        print("[4/7] Seeding clean init data (version = 1) + admin + test users...")
        seed_args = argparse.Namespace(
            container=pg_c, db=db_name, with_test_users=True,
            ignore_checksum=False, allow_protected=False,
        )
        cmd_seed(seed_args)
        data_rep = run_diff_data(args.ref_container, args.ref_db, pg_c, db_name, manifest)
        report["steps"]["diff_data"] = data_rep
        if not data_rep["ok"]:
            raise RuntimeError(f"Data diff FAILED: {json.dumps(data_rep, ensure_ascii=False)[:1500]}")
        print("Data diff: 100% MATCH, all versions = 1, all excluded tables = 0 rows!")

        # Set known temp password ONLY for admin inside the ephemeral test DB to exercise real JWT auth.
        # Test accounts (tester@lkvustudio.com and test.lv1..99@lkvustudio.com) are verified with their REAL seeded passwords!
        psql_exec(pg_c, db_name, f"""
UPDATE public.users SET password = crypt({sql_literal(admin_pw)}, gen_salt('bf'))::bytea WHERE email = 'lkvu92@gmail.com';
""")

        # 5. Start Nakama test container connecting as LEAST-PRIVILEGE ttl_game_runtime
        print("[5/7] Starting Nakama test container as ttl_game_runtime...")
        nakama_data_dir = str((ROOT / "nakama" / "data").resolve())
        admin_uid = psql_exec(pg_c, db_name, "SELECT id FROM public.users WHERE email = 'lkvu92@gmail.com';", tuples_only=True).strip()
        db_addr = f"ttl_game_runtime:{rt_pw}@{pg_c}:5432/{db_name}?sslmode=disable"
        run_cmd([
            "docker", "run", "-d", "--name", nk_c, "--network", net,
            "-p", f"127.0.0.1:{nk_port}:7350",
            "-v", f"{nakama_data_dir}:/nakama/data:ro",
            "-e", "MULTI_SERVER_ENABLED=true",
            "-e", "DB_SCHEMA_BOOTSTRAP_ENABLED=false",
            "-e", f"CONFIG_ADMIN_USER_ID={admin_uid}",
            "-e", "APP_ENVIRONMENT=develop",
            "-e", "LOG_ECONOMY_ENABLED=true",
            args.nakama_image,
            "--database.address", db_addr,
            "--socket.server_key", server_key,
            "--runtime.http_key", http_key,
            "--runtime.path", "/nakama/data",
            "--runtime.js_entrypoint", "build/index.js",
            "--runtime.env", "MULTI_SERVER_ENABLED=true",
            "--runtime.env", "DB_SCHEMA_BOOTSTRAP_ENABLED=false",
            "--runtime.env", f"CONFIG_ADMIN_USER_ID={admin_uid}",
            "--runtime.env", "APP_ENVIRONMENT=develop",
            "--runtime.env", "LOG_ECONOMY_ENABLED=true",
            "--runtime.env", "LOG_SCOPE_ADMISSION_ENABLED=true",
            "--runtime.env", "LOG_MATCH_SESSIONS_ENABLED=true",
            "--runtime.env", "LOG_EVENT_PROGRESS_ENABLED=true",
            "--logger.level", "INFO",
            "--session.token_expiry_sec", "7200",
        ])
        base_url = f"http://127.0.0.1:{nk_port}"
        wait_for_http(f"{base_url}/healthcheck", timeout=60)
        report["steps"]["nakama_start"] = "OK"

        # 6. Authenticate Admin -> create server -> enable (release) -> verify DB + RPCs
        print(f"[6/7] Testing admin_server_create -> admin_server_enable ({server_id})...")
        import base64
        basic = base64.b64encode(f"{server_key}:".encode()).decode()
        code, auth_admin = http_json(
            f"{base_url}/v2/account/authenticate/email?create=false",
            method="POST",
            body={"email": "lkvu92@gmail.com", "password": admin_pw},
            headers={"Authorization": f"Basic {basic}"},
        )
        if code != 200 or "token" not in auth_admin:
            raise RuntimeError(f"Admin auth failed ({code}): {auth_admin}")
        admin_hdr = {"Authorization": f"Bearer {auth_admin['token']}"}

        opens_at = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
        req_id = f"verify-create-{int(time.time())}"
        c_code, c_res = http_json(
            f"{base_url}/v2/rpc/admin_server_create",
            method="POST",
            body=json.dumps({
                "request_id": req_id,
                "server_id": server_id,
                "display_name": "Khai Thiên Nhất Giới (E2E)",
                "config_version": 1,
                "opens_at": opens_at,
                "allow_new_characters": True,
                "reason": "Clean DB v1 E2E verification",
            }),
            headers=admin_hdr,
        )
        c_payload = json.loads(c_res["payload"]) if isinstance(c_res.get("payload"), str) else c_res
        if c_code != 200 or not c_payload.get("success"):
            raise RuntimeError(f"admin_server_create failed ({c_code}): {c_payload}")

        c_boot = c_payload.get("bootstrap") or {}
        gc_before_enable = int(psql_exec(pg_c, db_name, "SELECT COUNT(*) FROM public.storage WHERE collection = 'gift_codes';", tuples_only=True).strip())
        assert c_boot.get("gift_codes_provisioned") == 0, f"create bootstrap unexpectedly provisioned gift codes: {c_boot}"
        assert gc_before_enable == 0, f"gift_codes storage must be empty before server enable, got {gc_before_enable}"

        rev = int(c_payload["server"]["revision"])
        e_code, e_res = http_json(
            f"{base_url}/v2/rpc/admin_server_enable",
            method="POST",
            body=json.dumps({
                "server_id": server_id,
                "expected_revision": rev,
                "reason": "Release server for E2E verification",
            }),
            headers=admin_hdr,
        )
        e_payload = json.loads(e_res["payload"]) if isinstance(e_res.get("payload"), str) else e_res
        if e_code != 200 or not e_payload.get("success"):
            raise RuntimeError(f"admin_server_enable failed ({e_code}): {e_payload}")

        e_boot = e_payload.get("bootstrap") or {}
        assert c_boot.get("leaderboards_ensured") == 7, f"create bootstrap missing 7 leaderboards: {c_boot}"
        assert c_boot.get("thien_dao_initialized") is True, f"create bootstrap missing thien_dao: {c_boot}"
        assert e_boot.get("leaderboards_ensured") == 7, f"enable bootstrap missing 7 leaderboards: {e_boot}"
        assert e_boot.get("thien_dao_initialized") is True, f"enable bootstrap missing thien_dao: {e_boot}"
        assert e_boot.get("weekly_period_id") is not None, f"enable bootstrap missing weekly_period_id: {e_boot}"
        assert e_boot.get("gift_codes_provisioned") == 2, f"enable bootstrap expected 2 gift codes provisioned: {e_boot}"
        report["steps"]["bootstrap_rpc_payloads"] = {"create": c_boot, "enable": e_boot}

        # Verify Fail-Closed guard: temporarily hide admin_create_server_atomic and ensure create returns 503 with 0 rows written
        psql_exec(pg_c, db_name, "ALTER FUNCTION public.admin_create_server_atomic(text,text,timestamptz,boolean,int,text,jsonb,uuid,text) RENAME TO admin_create_server_atomic_e2e_bak;")
        try:
            fc_code, fc_res = http_json(
                f"{base_url}/v2/rpc/admin_server_create",
                method="POST",
                body=json.dumps({
                    "request_id": f"verify-fc-{int(time.time())}",
                    "server_id": "s0099",
                    "display_name": "Should Fail Closed",
                    "config_version": 1,
                    "opens_at": opens_at,
                    "allow_new_characters": True,
                    "reason": "Fail-closed verification",
                }),
                headers=admin_hdr,
            )
            fc_payload = json.loads(fc_res["payload"]) if isinstance(fc_res.get("payload"), str) else fc_res
            fc_cnt = int(psql_exec(pg_c, db_name, "SELECT COUNT(*) FROM public.game_servers WHERE server_id = 's0099';", tuples_only=True).strip())
            assert fc_payload.get("reason") == "SERVER_BOOTSTRAP_MIGRATION_MISSING", f"Expected SERVER_BOOTSTRAP_MIGRATION_MISSING, got {fc_payload}"
            assert fc_payload.get("code") == 503, f"Expected 503, got {fc_payload}"
            assert fc_cnt == 0, f"Fail-closed violated: s0099 row was created!"
            report["steps"]["fail_closed_check"] = {"http": fc_code, "code": fc_payload.get("code"), "reason": fc_payload.get("reason"), "rows_written": fc_cnt}
            print("Fail-closed check: PASS (503 SERVER_BOOTSTRAP_MIGRATION_MISSING, 0 rows written)")
        finally:
            psql_exec(pg_c, db_name, "ALTER FUNCTION public.admin_create_server_atomic_e2e_bak(text,text,timestamptz,boolean,int,text,jsonb,uuid,text) RENAME TO admin_create_server_atomic;")

        # Inspect DB state after server release
        srv_state = psql_json(pg_c, db_name, f"""
SELECT json_build_object(
  'server', (SELECT json_build_object('status', status, 'generation', generation, 'config_version', config_version, 'opens_at', opens_at)
             FROM public.game_servers WHERE server_id = {sql_literal(server_id)}),
  'leaderboards', (SELECT json_agg(id ORDER BY id) FROM public.leaderboard WHERE id LIKE {sql_literal(server_id + ':g1:%')}),
  'dict_scopes', (SELECT json_agg(scope ORDER BY scope) FROM log_economy.dict_scope WHERE scope = {sql_literal(server_id + ':g1')}),
  'thien_dao_boss', (SELECT json_agg(json_build_object('season_id', season_id, 'boss_id', boss_id, 'status', status, 'hp', hp, 'max_hp', max_hp, 'config_version', config_version))
                     FROM public.thien_dao_boss_instances WHERE server_id = {sql_literal(server_id)} AND generation = 1),
  'weekly_periods', (SELECT json_agg(json_build_object('period_id', period_id, 'status', status, 'starts_at', starts_at, 'closes_at', closes_at, 'in_window', (starts_at <= NOW() AND NOW() < closes_at)))
                     FROM public.server_weekly_periods WHERE server_id = {sql_literal(server_id)} AND generation = 1),
  'gift_codes', (SELECT COALESCE(json_agg(json_build_object(
                   'code', key,
                   'enabled', (value->>'enabled')::boolean,
                   'revision', (value->>'revision')::int,
                   'used_count', (value->>'used_count')::int,
                   'starts_at_ms', (value->>'starts_at_ms')::bigint,
                   'expires_at_ms', (value->>'expires_at_ms')::bigint
                 ) ORDER BY key), '[]'::json)
                 FROM public.storage WHERE collection = 'gift_codes' AND user_id = '00000000-0000-0000-0000-000000000000'::uuid),
  'audit_actions', (SELECT json_agg(action ORDER BY created_at) FROM public.server_operation_audit WHERE server_id = {sql_literal(server_id)})
)::text;
""")
        report["steps"]["server_bootstrap_db"] = srv_state
        print("Server DB state:", json.dumps(srv_state, indent=2))
        assert srv_state["server"]["status"] == "open"
        assert srv_state["server"]["config_version"] == 1
        assert len(srv_state["leaderboards"] or []) == 7
        assert srv_state["dict_scopes"] == [f"{server_id}:g1"]
        assert len(srv_state["thien_dao_boss"] or []) >= 1
        assert srv_state["thien_dao_boss"][0]["hp"] == srv_state["thien_dao_boss"][0]["max_hp"]
        assert len(srv_state["weekly_periods"] or []) >= 1
        assert srv_state["weekly_periods"][0]["in_window"] is True
        gc_rows = srv_state["gift_codes"] or []
        gc_codes = [g["code"] for g in gc_rows]
        assert gc_codes == ["KHAIMOSERVER", "TANTHU"], f"Unexpected provisioned gift codes: {gc_rows}"
        now_ms_check = int(time.time() * 1000)
        for gc in gc_rows:
            assert gc["enabled"] is True, f"Gift code not enabled: {gc}"
            assert gc["used_count"] == 0, f"Gift code used_count != 0: {gc}"
            assert gc["revision"] == 1, f"Gift code revision != 1: {gc}"
            assert gc["expires_at_ms"] - gc["starts_at_ms"] == 7 * 86_400_000, f"Gift code duration != 7d: {gc}"
            assert abs(gc["starts_at_ms"] - now_ms_check) < 120_000, f"Gift code starts_at_ms not anchored at server open: {gc} vs {now_ms_check}"
        assert "create" in srv_state["audit_actions"] and "enable" in srv_state["audit_actions"]

        # 7. Test real logins & provisioned assets for tester + test.lv1 + test.lv99
        print("[7/7] Verifying tester + test.lv1 + test.lv99 logins, assets, config v1, daily checkin & events...")
        grants_cfg = manifest.get("test_account_grants") or {}
        exp_gold = int(grants_cfg.get("gold", 50000000))
        exp_gems = int(grants_cfg.get("gems", 1000000))
        exp_vip = int(grants_cfg.get("vip", 9))
        exp_upgrade_qty = int(grants_cfg.get("upgrade_material_quantity", 10000))
        exp_default_qty = int(grants_cfg.get("default_stackable_quantity", 1000))
        upgrade_cats = set(grants_cfg.get("upgrade_material_categories") or ["material", "rune", "talisman_fragment"])
        upgrade_extra = set(grants_cfg.get("upgrade_material_extra_ids") or [
            "element_enlightenment_charm", "than_luan_boost_charm", "domain_enhance_charm", "talisman_enhance_charm"
        ])
        stackable_meta = psql_json(
            pg_c, db_name,
            "SELECT COALESCE(json_agg(json_build_object('id', id, 'category', COALESCE(category, ''))), '[]'::json) "
            "FROM public.game_items WHERE stackable = true;",
        ) or []
        expected_upgrade_ids = {r["id"] for r in stackable_meta if r["category"] in upgrade_cats or r["id"] in upgrade_extra}
        expected_other_stk_ids = {r["id"] for r in stackable_meta if r["id"] not in expected_upgrade_ids}
        expected_talismans = int(psql_exec(pg_c, db_name, "SELECT COUNT(*) FROM public.game_talismans WHERE active = true;", tuples_only=True).strip())
        expected_heroes_cnt = int(psql_exec(pg_c, db_name, "SELECT COUNT(*) FROM public.game_heroes;", tuples_only=True).strip())
        app_ver = psql_exec(
            pg_c, db_name,
            "SELECT COALESCE(NULLIF(latest_app_version, ''), NULLIF(min_app_version, ''), '1.0.64') "
            "FROM public.remote_config_releases ORDER BY config_version DESC LIMIT 1;",
            tuples_only=True,
        ).strip() or "1.0.64"

        def auth_user(email: str, password: str) -> dict[str, str]:
            st, body = http_json(
                f"{base_url}/v2/account/authenticate/email?create=false",
                method="POST",
                body={"email": email, "password": password},
                headers={"Authorization": f"Basic {basic}"},
            )
            if st != 200 or "token" not in body:
                raise RuntimeError(f"Auth failed for {email} ({st}): {body}")
            return {"Authorization": f"Bearer {body['token']}"}

        def call_rpc_as(hdr: dict[str, str], rpc_id: str, payload: dict[str, Any]) -> tuple[int, Any]:
            rc, rr = http_json(f"{base_url}/v2/rpc/{rpc_id}", method="POST", body=json.dumps(payload), headers=hdr)
            rp = json.loads(rr["payload"]) if isinstance(rr.get("payload"), str) else rr
            return rc, rp

        # 7a. Verify tester@lkvustudio.com / lkvustudio@test
        tester_hdr = auth_user("tester@lkvustudio.com", "lkvustudio@test")
        rc_t_crt, res_t_crt = call_rpc_as(tester_hdr, "create_character", {"server_id": server_id, "generation": 1})
        rc_t_ent, res_t_ent = call_rpc_as(tester_hdr, "enter_server", {"server_id": server_id, "generation": 1})
        if rc_t_crt != 200 or not res_t_crt.get("success") or rc_t_ent != 200 or not res_t_ent.get("success"):
            raise RuntimeError(f"tester@lkvustudio.com character/enter failed: crt={res_t_crt}, ent={res_t_ent}")

        # 7b. Verify test.lv1 & test.lv99 with REAL shared password TTL-FfpOW-w5JxKdn9iF!
        tiered_checks: dict[str, Any] = {}
        lv1_hdr: dict[str, str] = {}
        lv99_hdr: dict[str, str] = {}
        res_prof: dict[str, Any] = {}
        rc_prof = 0
        for check_lv in (1, 99):
            email = f"test.lv{check_lv}@lkvustudio.com"
            hdr = auth_user(email, "TTL-FfpOW-w5JxKdn9iF!")
            if check_lv == 1:
                lv1_hdr = hdr
            if check_lv == 99:
                lv99_hdr = hdr
            rc_e, res_e = call_rpc_as(hdr, "enter_server", {"server_id": server_id, "generation": 1})
            rc_p, res_p = call_rpc_as(hdr, "load_player_profile", {"server_id": server_id, "generation": 1, "app_version": app_ver})
            if rc_e != 200 or not res_e.get("success"):
                raise RuntimeError(f"{email} enter_server failed: {res_e}")
            if rc_p != 200 or not isinstance(res_p.get("profile"), dict):
                raise RuntimeError(f"{email} load_player_profile failed: {res_p}")
            prof_obj = res_p["profile"]
            inv_items = ((res_p.get("inventory") or {}).get("items")) or []
            heroes_arr = ((res_p.get("heroes") or {}).get("heroes")) or []
            tal_items = [it for it in inv_items if it.get("category") == "talisman" and it.get("instance_id")]
            upg_items = [it for it in inv_items if it.get("item_id") in expected_upgrade_ids and int(it.get("quantity") or 0) == exp_upgrade_qty]
            oth_items = [it for it in inv_items if it.get("item_id") in expected_other_stk_ids and int(it.get("quantity") or 0) == exp_default_qty]
            heroes_ok = all(h.get("owned") is True and int(h.get("level") or 0) == check_lv for h in heroes_arr)
            gold_val = int(((prof_obj.get("resources") or {}).get("gold")) or 0)
            gems_val = int(((prof_obj.get("resources") or {}).get("gems")) or 0)
            vip_val = int(prof_obj.get("vip") or 0)
            lvl_val = int(prof_obj.get("level") or 0)
            dirty_present = [k for k in ("activity", "meridian_progress", "ruins_grades") if k in prof_obj]
            tiered_checks[email] = {
                "level": lvl_val,
                "gold": gold_val,
                "gems": gems_val,
                "vip": vip_val,
                "heroes_count": len(heroes_arr),
                "heroes_all_max_for_user": heroes_ok,
                "upgrade_materials_10000_count": len(upg_items),
                "other_stackables_1000_count": len(oth_items),
                "talismans_count": len(tal_items),
                "dirty_keys": dirty_present,
            }
            if lvl_val != check_lv or gold_val != exp_gold or gems_val != exp_gems or vip_val != exp_vip:
                raise RuntimeError(f"{email} stats mismatch: {tiered_checks[email]}")
            if len(heroes_arr) != expected_heroes_cnt or not heroes_ok:
                raise RuntimeError(f"{email} heroes mismatch: {tiered_checks[email]}")
            if len(upg_items) != len(expected_upgrade_ids) or len(oth_items) != len(expected_other_stk_ids) or len(tal_items) != expected_talismans:
                raise RuntimeError(
                    f"{email} inventory mismatch: got upg={len(upg_items)}/{len(expected_upgrade_ids)}, "
                    f"other={len(oth_items)}/{len(expected_other_stk_ids)}, talismans={len(tal_items)}/{expected_talismans}"
                )
            if dirty_present:
                raise RuntimeError(f"{email} contains dirty dev profile keys: {dirty_present}")
            if check_lv == 99:
                rc_prof, res_prof = rc_p, res_p

        rc_crt, res_crt = rc_t_crt, res_t_crt
        rc_ent, res_ent = rc_t_ent, res_t_ent
        rc_cfg, res_cfg = call_rpc_as(lv99_hdr, "get_config_bootstrap", {"server_id": server_id, "generation": 1, "platform": "android", "app_version": app_ver})
        rc_chk, res_chk = call_rpc_as(lv99_hdr, "daily_checkin_status", {"server_id": server_id, "generation": 1, "app_version": app_ver})
        rc_evt, res_evt = call_rpc_as(lv99_hdr, "event_list", {"server_id": server_id, "generation": 1, "app_version": app_ver})
        rc_gc, res_gc = call_rpc_as(lv1_hdr, "gift_code_redeem", {
            "server_id": server_id,
            "generation": 1,
            "app_version": app_ver,
            "code": "TANTHU",
            "request_id": f"e2e-gc-tanthu-{int(time.time()):010d}",
        })

        # Compute today's Vietnam date (UTC+7)
        vn_now = dt.datetime.now(dt.timezone(dt.timedelta(hours=7)))
        vn_today = vn_now.strftime("%Y-%m-%d")
        now_ms = int(time.time() * 1000)

        # Validate checkin start date matches server release day in UTC+7
        chk_start_ms = res_chk.get("started_at_ms")
        chk_end_ms = res_chk.get("ends_at_ms")
        chk_open_day = res_chk.get("today_day")
        chk_campaign_id = res_chk.get("campaign_id")
        chk_start_vn = ""
        chk_start_vn_full = ""
        if chk_start_ms:
            dt_vn = dt.datetime.fromtimestamp(float(chk_start_ms) / 1000.0, tz=dt.timezone(dt.timedelta(hours=7)))
            chk_start_vn = dt_vn.strftime("%Y-%m-%d")
            chk_start_vn_full = dt_vn.isoformat()

        active_events = res_evt.get("active_events") or []
        upcoming_events = res_evt.get("upcoming_events") or []
        events_arr = list(active_events) + list(upcoming_events)
        cfg_version = (res_cfg.get("data") or res_cfg).get("config_version")
        cfg_release_id = (res_cfg.get("data") or res_cfg).get("release_id") or (res_cfg.get("data") or res_cfg).get("active_release_id")

        rpc_summary = {
            "tester_create_character": {"http": rc_crt, "success": res_crt.get("success"), "created": res_crt.get("created")},
            "tester_enter_server": {"http": rc_ent, "success": res_ent.get("success")},
            "tiered_test_accounts": tiered_checks,
            "get_config_bootstrap": {
                "http": rc_cfg,
                "status": res_cfg.get("status"),
                "config_version": cfg_version,
                "release_id": cfg_release_id,
            },
            "load_player_profile": {
                "http": rc_prof,
                "has_profile": isinstance(res_prof.get("profile"), dict),
                "heroes_count": len(((res_prof.get("heroes") or {}).get("heroes")) or []),
                "config_version": res_prof.get("config_version"),
                "daily_rewards_date": (res_prof.get("monetization") or {}).get("daily_rewards_date"),
            },
            "daily_checkin_status": {
                "http": rc_chk,
                "success": res_chk.get("success"),
                "active": res_chk.get("active"),
                "vn_today": vn_today,
                "campaign_id": chk_campaign_id,
                "today_day": chk_open_day,
                "started_at_vn": chk_start_vn_full,
                "duration_days": res_chk.get("duration_days"),
                "ends_at_vn": dt.datetime.fromtimestamp(float(chk_end_ms) / 1000.0, tz=dt.timezone(dt.timedelta(hours=7))).isoformat() if chk_end_ms else "",
            },
            "event_list": {
                "http": rc_evt,
                "success": res_evt.get("success"),
                "active_count": len(active_events),
                "upcoming_count": len(upcoming_events),
                "config_version": res_evt.get("config_version"),
                "active_events": [
                    {
                        "event_id": ev.get("event_id"),
                        "starts_at_ms": ev.get("starts_at_ms"),
                        "ends_at_ms": ev.get("ends_at_ms"),
                        "starts_vn": dt.datetime.fromtimestamp(float(ev["starts_at_ms"]) / 1000.0, tz=dt.timezone(dt.timedelta(hours=7))).strftime("%Y-%m-%d %H:%M") if ev.get("starts_at_ms") else None,
                        "ends_vn": dt.datetime.fromtimestamp(float(ev["ends_at_ms"]) / 1000.0, tz=dt.timezone(dt.timedelta(hours=7))).strftime("%Y-%m-%d %H:%M") if ev.get("ends_at_ms") else None,
                    }
                    for ev in active_events
                ],
                "upcoming_events": [
                    {
                        "event_id": ev.get("event_id"),
                        "starts_vn": dt.datetime.fromtimestamp(float(ev["starts_at_ms"]) / 1000.0, tz=dt.timezone(dt.timedelta(hours=7))).strftime("%Y-%m-%d %H:%M") if ev.get("starts_at_ms") else None,
                    }
                    for ev in upcoming_events
                ],
            },
            "gift_code_redeem_tanthu": {
                "http": rc_gc,
                "success": res_gc.get("success"),
                "mail_ids": res_gc.get("mail_ids"),
                "replayed": res_gc.get("replayed"),
            },
        }
        report["steps"]["player_rpcs"] = rpc_summary
        print("Player RPC summary:", json.dumps(rpc_summary, indent=2, ensure_ascii=False))

        if rc_gc != 200 or not res_gc.get("success") or not (res_gc.get("mail_ids") or []):
            raise RuntimeError(f"gift_code_redeem(TANTHU) failed: {res_gc}")

        if rc_crt != 200 or not res_crt.get("success"):
            raise RuntimeError(f"create_character failed: {res_crt}")
        if rc_ent != 200 or not res_ent.get("success"):
            raise RuntimeError(f"enter_server failed: {res_ent}")
        if rc_cfg != 200 or res_cfg.get("status") != "ok":
            raise RuntimeError(f"get_config_bootstrap failed: {res_cfg}")
        if cfg_version != 1 or not str(cfg_release_id or "").startswith("rel_1_1_"):
            raise RuntimeError(f"get_config_bootstrap version mismatch: version={cfg_version}, release_id={cfg_release_id}")
        if rc_prof != 200 or not isinstance(res_prof.get("profile"), dict):
            raise RuntimeError(f"load_player_profile failed: {res_prof}")
        if rc_chk != 200 or not res_chk.get("success") or not res_chk.get("active"):
            raise RuntimeError(f"daily_checkin_status failed: {res_chk}")
        if chk_campaign_id != "server_month_1_v1" or int(chk_open_day or 0) != 1 or chk_start_vn != vn_today:
            raise RuntimeError(
                f"daily_checkin_status mismatch: campaign_id={chk_campaign_id}, today_day={chk_open_day}, "
                f"start_vn_date={chk_start_vn}, expected vn_today={vn_today}; full={json.dumps(res_chk, ensure_ascii=False)[:600]}"
            )
        if rc_evt != 200 or not res_evt.get("success"):
            raise RuntimeError(f"event_list failed: {res_evt}")
        if len(events_arr) == 0:
            raise RuntimeError(f"event_list returned 0 active/upcoming events: {json.dumps(res_evt, ensure_ascii=False)[:600]}")
        for ev in active_events:
            if ev.get("starts_at_ms") and ev.get("ends_at_ms"):
                if not (float(ev["starts_at_ms"]) <= now_ms < float(ev["ends_at_ms"])):
                    raise RuntimeError(f"Active event window does not contain NOW: {ev}")

        report["ok"] = True
        report["finished_at"] = dt.datetime.now(dt.timezone.utc).isoformat()

        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        out_json = REPORTS_DIR / "db_baseline_v1_e2e_report.json"
        out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"\nALL E2E VERIFICATION CHECKS PASSED! Report saved to {out_json}")
    except Exception as exc:
        report["error"] = str(exc)
        report["finished_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        (REPORTS_DIR / "db_baseline_v1_e2e_report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        # Grab nakama logs if available
        logs = run_cmd(["docker", "logs", "--tail", "80", nk_c], check=False)
        if logs.stdout or logs.stderr:
            print("=== NAKAMA LOG TAIL ===")
            print((logs.stdout + logs.stderr).decode("utf-8", errors="replace"))
        raise
    finally:
        cleanup()


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="command", required=True)

    pe = sub.add_parser("extract-baseline", help="Extract clean v1 baseline SQL migrations from a reference DB.")
    pe.add_argument("--source-container", default="ttl-data-dev-postgres-1")
    pe.add_argument("--source-db", default="nakama")
    pe.set_defaults(func=cmd_extract_baseline)

    pn = sub.add_parser("new-migration", help="Create the next numbered migration SQL file.")
    pn.add_argument("slug", help="Short snake_case description")
    pn.set_defaults(func=cmd_new_migration)

    pm = sub.add_parser("migrate", help="Apply baseline and incremental migrations to a target DB.")
    pm.add_argument("--container", required=True)
    pm.add_argument("--db", required=True)
    pm.add_argument("--nakama-image", default="heroiclabs/nakama:3.24.2")
    pm.add_argument("--skip-nakama-migrate", action="store_true")
    pm.add_argument("--pg-user", default="nakama")
    pm.add_argument("--pg-password", default="")
    pm.add_argument("--pg-host", default="")
    pm.add_argument("--pg-port", type=int, default=5432)
    pm.add_argument("--runtime-password", default="")
    pm.add_argument("--allow-protected", action="store_true")
    pm.set_defaults(func=cmd_migrate)

    pa = sub.add_parser("adopt-baseline", help="Adopt baseline 0001-0003 on an existing DB and apply 0004+.")
    pa.add_argument("--container", required=True)
    pa.add_argument("--db", required=True)
    pa.add_argument("--allow-protected", action="store_true")
    pa.set_defaults(func=cmd_adopt_baseline)

    ps = sub.add_parser("snapshot-init", help="Export clean init data (version = 1) and users from a reference DB.")
    ps.add_argument("--source-container", default="ttl-data-dev-postgres-1")
    ps.add_argument("--source-db", default="nakama")
    ps.set_defaults(func=cmd_snapshot_init)

    psd = sub.add_parser("seed", help="Load init data into a target DB and verify versions = 1.")
    psd.add_argument("--container", required=True)
    psd.add_argument("--db", required=True)
    psd.add_argument("--with-test-users", action="store_true")
    psd.add_argument("--ignore-checksum", action="store_true")
    psd.add_argument("--allow-protected", action="store_true")
    psd.set_defaults(func=cmd_seed)

    pds = sub.add_parser("diff-schema", help="Compare full schema between reference DB and target DB.")
    pds.add_argument("--ref-container", default="ttl-data-dev-postgres-1")
    pds.add_argument("--ref-db", default="nakama")
    pds.add_argument("--target-container", required=True)
    pds.add_argument("--target-db", required=True)
    pds.set_defaults(func=cmd_diff_schema)

    pdd = sub.add_parser("diff-data", help="Compare catalog data, version = 1, and empty excluded tables.")
    pdd.add_argument("--ref-container", default="ttl-data-dev-postgres-1")
    pdd.add_argument("--ref-db", default="nakama")
    pdd.add_argument("--target-container", required=True)
    pdd.add_argument("--target-db", required=True)
    pdd.set_defaults(func=cmd_diff_data)

    pv = sub.add_parser("verify-e2e", help="Run full isolated Docker E2E verification.")
    pv.add_argument("--ref-container", default="ttl-data-dev-postgres-1")
    pv.add_argument("--ref-db", default="nakama")
    pv.add_argument("--pg-image", default="postgres:16-alpine")
    pv.add_argument("--nakama-image", default="heroiclabs/nakama:3.24.2")
    pv.add_argument("--pg-port", type=int, default=15499)
    pv.add_argument("--nakama-port", type=int, default=17450)
    pv.add_argument("--keep-containers", action="store_true")
    pv.set_defaults(func=cmd_verify_e2e)

    return p


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
