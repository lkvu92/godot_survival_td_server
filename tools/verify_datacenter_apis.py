#!/usr/bin/env python3
"""Full isolated Data Center (Postgres 16 + PgBouncer + Redis 7) + Nakama 3.24.2 API functional verification.

Spins up a brand-new Data Center stack completely isolated from local dev, applies
`db_lifecycle.py migrate` (0000..latest) and `db_lifecycle.py seed --with-test-users`,
starts Nakama connected through PgBouncer (transaction mode) as least-privilege `ttl_game_runtime`
with `DB_SCHEMA_BOOTSTRAP_ENABLED=false`, and exercises ~75 real Admin + Player RPCs across
every game subsystem, checking responses AND Nakama/PostgreSQL logs for zero runtime errors.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
REPORTS_DIR = ROOT / "docs" / "reports"


def run_cmd(cmd: list[str], input_bytes: bytes | None = None, check: bool = True) -> subprocess.CompletedProcess[bytes]:
    proc = subprocess.run(cmd, input=input_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check and proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        out = proc.stdout.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"Command failed ({proc.returncode}): {' '.join(cmd)}\nSTDERR: {err}\nSTDOUT: {out[-1000:]}")
    return proc


def psql_exec(container: str, db: str, sql: str, user: str = "nakama", tuples_only: bool = False) -> str:
    cmd = ["docker", "exec", "-i", container, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", db]
    if tuples_only:
        cmd.extend(["-A", "-t", "-q"])
    else:
        cmd.append("-q")
    return run_cmd(cmd, input_bytes=sql.encode("utf-8")).stdout.decode("utf-8", errors="replace")


def http_json(url: str, method: str = "GET", body: Any = None, headers: dict[str, str] | None = None, timeout: int = 60) -> tuple[int, Any]:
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


def wait_for_pg(container: str, db: str, timeout: int = 60) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if run_cmd(["docker", "exec", container, "pg_isready", "-U", "nakama", "-d", "postgres"], check=False).returncode == 0:
            time.sleep(2)
            break
        time.sleep(1)
    ok_streak = 0
    while time.time() < deadline:
        p = run_cmd(
            ["docker", "exec", container, "psql", "-X", "-U", "nakama", "-d", db, "-Atq", "-c", "SELECT 1;"],
            check=False,
        )
        if p.returncode == 0 and p.stdout.decode(errors="replace").strip() == "1":
            ok_streak += 1
            if ok_streak >= 2:
                return
        else:
            ok_streak = 0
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
    raise RuntimeError(f"Timed out waiting for HTTP {url}")


class ApiRunner:
    def __init__(self, base_url: str, http_key: str) -> None:
        self.base_url = base_url
        self.http_key = http_key
        self.results: list[dict[str, Any]] = []
        self.failures: list[dict[str, Any]] = []

    def call(
        self,
        group: str,
        name: str,
        rpc_id: str,
        payload: dict[str, Any] | None,
        headers: dict[str, str] | None = None,
        use_http_key: bool = False,
        validator: Any = None,
        allow_rng_attempt: bool = False,
    ) -> Any:
        url = f"{self.base_url}/v2/rpc/{rpc_id}"
        if use_http_key:
            url += f"?http_key={self.http_key}&unwrap"
            body = payload if payload is not None else {}
        else:
            body = json.dumps(payload if payload is not None else {})
        t0 = time.time()
        code, raw = http_json(url, method="POST", body=body, headers=headers or {})
        ms = round((time.time() - t0) * 1000, 1)
        if not use_http_key and isinstance(raw, dict) and isinstance(raw.get("payload"), str):
            try:
                parsed = json.loads(raw["payload"])
            except Exception:
                parsed = raw
        else:
            parsed = raw

        ok = True
        reason = ""
        if code != 200:
            ok = False
            reason = f"HTTP {code}: {str(parsed)[:300]}"
        elif isinstance(parsed, dict):
            rng_ok = allow_rng_attempt and parsed.get("attempted") is True
            if (parsed.get("success") is False and not rng_ok) or parsed.get("status") == "error" or (isinstance(parsed.get("code"), int) and parsed.get("code", 0) >= 400):
                ok = False
                reason = f"API error payload: {str(parsed)[:300]}"
        if ok and validator is not None:
            try:
                v_err = validator(parsed)
                if v_err:
                    ok = False
                    reason = str(v_err)
            except Exception as exc:
                ok = False
                reason = f"Validator exception: {exc}"

        entry = {
            "group": group,
            "name": name,
            "rpc": rpc_id,
            "http": code,
            "ms": ms,
            "ok": ok,
            "reason": reason,
        }
        self.results.append(entry)
        tag = "PASS" if ok else "FAIL"
        print(f"  [{tag}] {group:18s} | {name:38s} | {ms:6.1f}ms" + (f" | {reason}" if not ok else ""))
        if not ok:
            entry["response_preview"] = str(parsed)[:600]
            self.failures.append(entry)
        return parsed


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--pg-image", default="postgres:16-alpine")
    ap.add_argument("--pgbouncer-image", default="edoburu/pgbouncer:v1.26.0-p0")
    ap.add_argument("--redis-image", default="redis:7.4.12-alpine3.22")
    ap.add_argument("--nakama-image", default="heroiclabs/nakama:3.24.2")
    ap.add_argument("--nakama-port", type=int, default=17460)
    ap.add_argument("--keep", action="store_true", help="Keep containers running for inspection")
    args = ap.parse_args()

    net = "ttl-func-dc-net"
    pg_c = "ttl-func-dc-pg"
    pgb_c = "ttl-func-dc-pgbouncer"
    rds_c = "ttl-func-dc-redis"
    nk_c = "ttl-func-dc-nakama"
    db_name = "nakama_func"
    pg_pw = "func_pg_" + secrets.token_hex(6)
    rt_pw = "func_rt_" + secrets.token_hex(6)
    server_key = "func-server-key-2026"
    http_key = "func-http-key-2026"
    admin_pw = "FuncAdmin!2026"
    server_id = "s0001"

    def cleanup() -> None:
        if args.keep:
            print(f"\nKeeping stack running: {pg_c}, {pgb_c}, {rds_c}, {nk_c} on {net} (Nakama: http://127.0.0.1:{args.nakama_port})")
            return
        for c in (nk_c, pgb_c, rds_c, pg_c):
            run_cmd(["docker", "rm", "-f", c], check=False)
        run_cmd(["docker", "network", "rm", net], check=False)

    for c in (nk_c, pgb_c, rds_c, pg_c):
        run_cmd(["docker", "rm", "-f", c], check=False)
    run_cmd(["docker", "network", "rm", net], check=False)

    report: dict[str, Any] = {
        "started_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "stack": {
            "postgres": args.pg_image,
            "pgbouncer": f"{args.pgbouncer_image} (transaction mode)",
            "redis": args.redis_image,
            "nakama": f"{args.nakama_image} (ttl_game_runtime, DB_SCHEMA_BOOTSTRAP_ENABLED=false)",
        },
        "ok": False,
    }

    try:
        print("=== [1/4] Starting isolated Data Center (Postgres 16 + Redis 7) ===")
        run_cmd(["docker", "network", "create", net])
        run_cmd([
            "docker", "run", "-d", "--name", pg_c, "--network", net,
            "-e", f"POSTGRES_DB={db_name}",
            "-e", "POSTGRES_USER=nakama",
            "-e", f"POSTGRES_PASSWORD={pg_pw}",
            "-e", "POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256",
            args.pg_image,
            "postgres", "-c", "password_encryption=scram-sha-256", "-c", "log_min_error_statement=error",
        ])
        run_cmd(["docker", "run", "-d", "--name", rds_c, "--network", net, args.redis_image])
        wait_for_pg(pg_c, db_name)

        print("=== [2/4] Running db_lifecycle migrate + seed --with-test-users ===")
        run_cmd([
            sys.executable, str(ROOT / "tools" / "db_lifecycle.py"),
            "migrate", "--container", pg_c, "--db", db_name,
            "--pg-password", pg_pw, "--runtime-password", rt_pw,
        ])
        run_cmd([
            sys.executable, str(ROOT / "tools" / "db_lifecycle.py"),
            "seed", "--container", pg_c, "--db", db_name, "--with-test-users",
        ])
        for sql_check in (ROOT / "tools" / "check_content_release.sql", ROOT / "db" / "checks" / "c383_creep_ai.sql"):
            if sql_check.exists():
                psql_exec(pg_c, db_name, sql_check.read_text(encoding="utf-8"))
                print(f"SQL CHECK OK: {sql_check.relative_to(ROOT)}")
        # Set temporary password for admin in isolated DB for JWT login
        psql_exec(pg_c, db_name, f"UPDATE public.users SET password = crypt('{admin_pw}', gen_salt('bf'))::bytea WHERE email = 'lkvu92@gmail.com';")
        admin_uid = psql_exec(pg_c, db_name, "SELECT id FROM public.users WHERE email = 'lkvu92@gmail.com';", tuples_only=True).strip()
        app_ver = psql_exec(
            pg_c, db_name,
            "SELECT COALESCE(NULLIF(latest_app_version,''), NULLIF(min_app_version,''), '1.0.78') FROM public.remote_config_releases ORDER BY config_version DESC LIMIT 1;",
            tuples_only=True,
        ).strip() or "1.0.78"

        print("=== [3/4] Starting PgBouncer (transaction mode) + Nakama SV (ttl_game_runtime) ===")
        run_cmd([
            "docker", "run", "-d", "--name", pgb_c, "--network", net,
            "-e", f"DB_HOST={pg_c}",
            "-e", "DB_PORT=5432",
            "-e", f"DB_NAME={db_name}",
            "-e", "DB_USER=ttl_game_runtime",
            "-e", f"DB_PASSWORD={rt_pw}",
            "-e", "AUTH_TYPE=scram-sha-256",
            "-e", "POOL_MODE=transaction",
            "-e", "DEFAULT_POOL_SIZE=20",
            "-e", "RESERVE_POOL_SIZE=5",
            "-e", "MAX_CLIENT_CONN=300",
            "-e", "MAX_DB_CONNECTIONS=30",
            "-e", "MAX_PREPARED_STATEMENTS=100",
            args.pgbouncer_image,
        ])
        time.sleep(2)

        nakama_data_dir = str((ROOT / "nakama" / "data").resolve())
        db_addr = f"ttl_game_runtime:{rt_pw}@{pgb_c}:5432/{db_name}?sslmode=disable"
        run_cmd([
            "docker", "run", "-d", "--name", nk_c, "--network", net,
            "-p", f"127.0.0.1:{args.nakama_port}:7350",
            "-v", f"{nakama_data_dir}:/nakama/data:ro",
            "-e", "MULTI_SERVER_ENABLED=true",
            "-e", "DB_SCHEMA_BOOTSTRAP_ENABLED=false",
            "-e", f"CONFIG_ADMIN_USER_ID={admin_uid}",
            "-e", "APP_ENVIRONMENT=develop",
            "-e", "LOG_ECONOMY_ENABLED=true",
            "-e", "LOG_CAMPAIGN_DURABLE_ENABLED=true",
            "-e", "LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED=true",
            "-e", "LOG_COMBAT_POUCH_LEDGER_ENABLED=true",
            "-e", "LOG_EVENT_PROGRESS_ENABLED=true",
            "-e", "LOG_MATCH_SESSIONS_ENABLED=true",
            "-e", "LOG_SCOPE_ADMISSION_ENABLED=true",
            args.nakama_image,
            "--database.address", db_addr,
            "--socket.server_key", server_key,
            "--socket.max_request_size_bytes", "33554432",
            "--socket.write_timeout_ms", "120000",
            "--runtime.http_key", http_key,
            "--runtime.path", "/nakama/data",
            "--runtime.js_entrypoint", "build/index.js",
            "--runtime.env", "MULTI_SERVER_ENABLED=true",
            "--runtime.env", "DB_SCHEMA_BOOTSTRAP_ENABLED=false",
            "--runtime.env", f"CONFIG_ADMIN_USER_ID={admin_uid}",
            "--runtime.env", "APP_ENVIRONMENT=develop",
            "--runtime.env", "LOG_ECONOMY_ENABLED=true",
            "--runtime.env", "LOG_CAMPAIGN_DURABLE_ENABLED=true",
            "--runtime.env", "LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED=true",
            "--runtime.env", "LOG_COMBAT_POUCH_LEDGER_ENABLED=true",
            "--runtime.env", "LOG_EVENT_PROGRESS_ENABLED=true",
            "--runtime.env", "LOG_MATCH_SESSIONS_ENABLED=true",
            "--runtime.env", "LOG_SCOPE_ADMISSION_ENABLED=true",
            "--logger.level", "INFO",
            "--session.token_expiry_sec", "7200",
        ])
        base_url = f"http://127.0.0.1:{args.nakama_port}"
        wait_for_http(f"{base_url}/healthcheck", timeout=60)
        pg_log_since = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        print(f"Nakama healthy at {base_url} (connected via PgBouncer {pgb_c}:5432 -> {pg_c}:5432)")

        print("\n=== [4/4] Running Comprehensive Functional API Test Suite ===")
        api = ApiRunner(base_url, http_key)
        basic = base64.b64encode(f"{server_key}:".encode()).decode()

        def auth(email: str, password: str) -> dict[str, str]:
            st, body = http_json(
                f"{base_url}/v2/account/authenticate/email?create=false",
                method="POST",
                body={"email": email, "password": password},
                headers={"Authorization": f"Basic {basic}"},
            )
            if st != 200 or "token" not in body:
                raise RuntimeError(f"Auth failed for {email} ({st}): {body}")
            return {"Authorization": f"Bearer {body['token']}"}

        admin_hdr = auth("lkvu92@gmail.com", admin_pw)
        tester_hdr = auth("tester@lkvustudio.com", "lkvustudio@test")
        lv1_hdr = auth("test.lv1@lkvustudio.com", "TTL-FfpOW-w5JxKdn9iF!")
        lv50_hdr = auth("test.lv50@lkvustudio.com", "TTL-FfpOW-w5JxKdn9iF!")
        lv99_hdr = auth("test.lv99@lkvustudio.com", "TTL-FfpOW-w5JxKdn9iF!")
        sc = {"server_id": server_id, "generation": 1, "app_version": app_ver}

        # --- GROUP 1: Public i18n & Lore ---
        api.call("1_Public", "get_lang_manifest", "get_lang_manifest", {"locale": "vi"}, use_http_key=True,
                 validator=lambda r: None if (r.get("locales") and "vi" in r["locales"]) else f"missing locales: {r}")
        api.call("1_Public", "get_lang_bundle(vi/skill)", "get_lang_bundle", {"locale": "vi", "modules": ["skill"]}, use_http_key=True,
                 validator=lambda r: None if (r.get("bundles") and "skill" in r["bundles"]) else f"empty bundle: {list(r.keys())}")
        api.call("1_Public", "get_lore_catalog", "get_lore_catalog", {}, use_http_key=True,
                 validator=lambda r: None if len(r.get("entries") or r.get("items") or r.get("lore") or []) >= 10 else f"few lore entries: {list(r.keys())}")

        # --- GROUP 2: Admin Server Lifecycle ---
        api.call("2_AdminServer", "admin_whoami", "admin_whoami", {}, admin_hdr)
        api.call("2_AdminServer", "admin_server_list(empty)", "admin_server_list", {}, admin_hdr)
        opens_at = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
        crt = api.call("2_AdminServer", "admin_server_create(s0001)", "admin_server_create", {
            "request_id": f"func-create-{int(time.time())}",
            "server_id": server_id,
            "display_name": "Khai Thiên Nhất Giới (FuncTest)",
            "config_version": 1,
            "opens_at": opens_at,
            "allow_new_characters": True,
            "reason": "Full DataCenter functional API test",
        }, admin_hdr, validator=lambda r: None if ((r.get("bootstrap") or {}).get("gift_codes_provisioned") == 0) else f"expected 0 gift codes on create: {r.get('bootstrap')}")
        rev = int(((crt or {}).get("server") or {}).get("revision") or 1)
        api.call("2_AdminServer", "admin_server_inspect", "admin_server_inspect", {"server_id": server_id}, admin_hdr)
        api.call("2_AdminServer", "admin_server_enable(s0001)", "admin_server_enable", {
            "server_id": server_id,
            "expected_revision": rev,
            "reason": "Open server for functional API test",
        }, admin_hdr, validator=lambda r: None if ((r.get("bootstrap") or {}).get("gift_codes_provisioned") == 2) else f"expected 2 gift codes on enable: {r.get('bootstrap')}")
        api.call("2_AdminServer", "admin_config_get", "admin_config_get", {}, admin_hdr)
        api.call("2_AdminServer", "admin_content_release_status", "admin_content_release_status", {}, admin_hdr,
                 validator=lambda r: None if str((r.get("data") or r).get("active_release_id") or "").startswith("rel_1_1_") else f"unexpected release: {r}")
        api.call("2_AdminServer", "admin_log_health_summary", "admin_log_health_summary", {}, admin_hdr)

        # --- GROUP 3: Admin Web Dashboard Catalog & Ops ---
        api.call("3_AdminCatalog", "admin_portal_catalog_get", "admin_portal_catalog_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_portal_users_list", "admin_portal_users_list", {"limit": 20}, admin_hdr)
        api.call("3_AdminCatalog", "admin_enemy_catalog_status", "admin_enemy_catalog_status", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_enemy_catalog_list", "admin_enemy_catalog_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_enemy_skill_list", "admin_enemy_skill_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_enemy_visual_set_list", "admin_enemy_visual_set_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_campaign_overview", "admin_campaign_overview", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_spirit_root_list", "admin_spirit_root_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_talisman_list", "admin_talisman_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_than_luan_get", "admin_than_luan_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_meridian_get", "admin_meridian_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_hero_domain_get", "admin_hero_domain_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_item_list", "admin_item_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_pack_list", "admin_pack_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_event_campaign_list", "admin_event_campaign_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_leaderboard_reward_list", "admin_leaderboard_reward_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_lang_manifest", "admin_lang_manifest", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_lore_list", "admin_lore_list", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_ruins_get", "admin_ruins_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_tribulation_get", "admin_tribulation_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_thien_dao_inspect", "admin_thien_dao_inspect", {"server_id": server_id, "generation": 1}, admin_hdr)
        api.call("3_AdminCatalog", "admin_thien_dao_character_get", "admin_thien_dao_character_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_get_trial_tower", "admin_get_trial_tower", {}, admin_hdr,
                 validator=lambda r: None if ((r.get("data") or r).get("draft") and (r.get("data") or r).get("config")) else f"missing config/draft: {list((r.get('data') or r).keys())}")
        api.call("3_AdminCatalog", "admin_trial_tower_history", "admin_trial_tower_history", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_stat_engine_v2_get", "admin_stat_engine_v2_get", {}, admin_hdr)
        api.call("3_AdminCatalog", "admin_gift_codes(list)", "admin_gift_codes", {"action": "list"}, admin_hdr)
        api.call("3_AdminCatalog", "admin_order_list", "admin_order_list", {"limit": 20}, admin_hdr)
        api.call("3_AdminCatalog", "admin_recovery_jobs_list", "admin_recovery_jobs_list", {"limit": 20}, admin_hdr)
        api.call("3_AdminCatalog", "admin_regulatory_export_list", "admin_regulatory_export_list", {"limit": 20}, admin_hdr)
        api.call("3_AdminCatalog", "admin_refund_list", "admin_refund_list", {"limit": 20}, admin_hdr)
        api.call("3_AdminCatalog", "admin_refund_policy(get)", "admin_refund_policy", {"action": "get"}, admin_hdr,
                 validator=lambda r: None if ((r.get("data") or r).get("active_policy") or (r.get("data") or r).get("versions")) else f"missing refund policy: {r}")

        # --- GROUP 4: Player Entry, Config, Profile, Session & Compliance ---
        api.call("4_PlayerCore", "list_servers", "list_servers", {}, tester_hdr,
                 validator=lambda r: None if any(s.get("server_id") == server_id for s in (r.get("servers") or [])) else f"s0001 not listed: {r}")
        api.call("4_PlayerCore", "create_character(tester)", "create_character", sc, tester_hdr)
        api.call("4_PlayerCore", "list_my_characters(tester)", "list_my_characters", {}, tester_hdr)
        api.call("4_PlayerCore", "enter_server(tester)", "enter_server", sc, tester_hdr)
        api.call("4_PlayerCore", "enter_server(test.lv1)", "enter_server", sc, lv1_hdr)
        api.call("4_PlayerCore", "enter_server(test.lv50)", "enter_server", sc, lv50_hdr)
        api.call("4_PlayerCore", "enter_server(test.lv99)", "enter_server", sc, lv99_hdr)
        api.call("4_PlayerCore", "session_status(lv99)", "session_status", sc, lv99_hdr)
        api.call("4_PlayerCore", "get_config_bootstrap(android,lv99)", "get_config_bootstrap", {**sc, "platform": "android"}, lv99_hdr,
                 validator=lambda r: None if (r.get("data") or r).get("config_version") == 1 else f"cfg ver != 1: {r}")
        api.call("4_PlayerCore", "get_config_bootstrap(ios,lv99)", "get_config_bootstrap", {**sc, "platform": "ios"}, lv99_hdr,
                 validator=lambda r: None if (r.get("data") or r).get("config_version") == 1 else f"ios cfg ver != 1: {r}")
        api.call("4_PlayerCore", "get_game_config(all,lv99)", "get_game_config", {**sc, "platform": "android", "table": "all"}, lv99_hdr,
                 validator=lambda r: None if r.get("progression") and r.get("heroes") and r.get("skills") else f"missing config sections: {list(r.keys())}")
        prof99 = api.call("4_PlayerCore", "load_player_profile(full,lv99)", "load_player_profile", sc, lv99_hdr)
        api.call("4_PlayerCore", "load_player_profile(compact,lv99)", "load_player_profile", {**sc, "compact_profile": True, "compact_inventory": True}, lv99_hdr)
        lv99_uid = psql_exec(pg_c, db_name, "SELECT id FROM public.users WHERE email = 'test.lv99@lkvustudio.com';", tuples_only=True).strip()
        api.call("4_PlayerCore", "get_player_avatars(lv99)", "get_player_avatars", {**sc, "user_ids": [lv99_uid]}, lv99_hdr)
        api.call("4_PlayerCore", "account_password_status(lv99)", "account_password_status", {}, lv99_hdr)
        api.call("4_PlayerCore", "google_link_status(lv99)", "google_link_status", {}, lv99_hdr)
        api.call("4_PlayerCore", "get_compliance_profile(lv99)", "get_compliance_profile", {}, lv99_hdr)
        api.call("4_PlayerCore", "compliance_access(status,lv99)", "compliance_access", {"action": "status"}, lv99_hdr,
                 validator=lambda r: None if r.get("allowed") is True else f"combat not allowed for lv99: {r}")
        api.call("4_PlayerCore", "health_heartbeat(lv99)", "health_heartbeat", {**sc, "active": True}, lv99_hdr)
        api.call("4_PlayerCore", "account_history(lv99)", "account_history", {**sc, "limit": 20}, lv99_hdr)

        # --- GROUP 5: Cultivation / Upgrade Systems (Read + Real Mutations on test.lv99) ---
        api.call("5_Cultivation", "get_element_upgrade_state(fire)", "get_element_upgrade_state", {**sc, "element": "fire"}, lv99_hdr)
        api.call("5_Cultivation", "upgrade_element(fire)", "upgrade_element", {
            **sc, "element": "fire", "use_charm": False, "request_id": f"func-el-{int(time.time())}",
        }, lv99_hdr)
        mrd_st = api.call("5_Cultivation", "get_meridian_state", "get_meridian_state", sc, lv99_hdr)
        first_node = next((n.get("id") for n in (mrd_st.get("nodes") or []) if n.get("id") == "thien_cong_n1"), None) or next(
            (n.get("id") for n in (mrd_st.get("nodes") or []) if n.get("parent_id") and str(n.get("parent_id")).endswith("_root")), None
        )
        if first_node:
            api.call("5_Cultivation", f"attempt_meridian_unlock({first_node})", "attempt_meridian_unlock", {
                **sc, "node_id": first_node, "client_mutation_id": f"func-mrd-{int(time.time())}",
            }, lv99_hdr)
        tl_st = api.call("5_Cultivation", "get_than_luan_state", "get_than_luan_state", sc, lv99_hdr)
        tl_cur = (tl_st or {}).get("state") or {}
        api.call("5_Cultivation", "upgrade_than_luan", "upgrade_than_luan", {
            **sc,
            "expected_level": int(tl_cur.get("level") or 1),
            "expected_revision": int(tl_cur.get("revision") or 0),
            "use_charm": False,
            "request_id": f"func-tl-{int(time.time())}",
        }, lv99_hdr, allow_rng_attempt=True)
        api.call("5_Cultivation", "get_hero_domain_state", "get_hero_domain_state", sc, lv99_hdr)
        api.call("5_Cultivation", "attempt_hero_domain_upgrade(hero_1)", "attempt_hero_domain_upgrade", {
            **sc, "hero_id": "hero_1", "use_charm": False, "client_mutation_id": f"func-hd-{int(time.time())}",
        }, lv99_hdr)
        api.call("5_Cultivation", "get_talisman_upgrade_state", "get_talisman_upgrade_state", sc, lv99_hdr)
        api.call("5_Cultivation", "talisman_action(upgrade,id=1)", "talisman_action", {
            **sc, "action": "upgrade", "talisman_id": 1, "use_charm": False, "request_id": f"func-tal-{int(time.time())}",
        }, lv99_hdr, allow_rng_attempt=True, validator=lambda r: None if r.get("attempted") is True else f"upgrade not attempted: {r}")
        api.call("5_Cultivation", "talisman_action(equip,id=1)", "talisman_action", {
            **sc, "action": "equip", "talisman_id": 1, "request_id": f"func-taleq-{int(time.time())}",
        }, lv99_hdr)

        # --- GROUP 6: Combat Modes (Campaign, Sweep, Ruins, Trial Tower V2, Tribulation, Thien Dao) ---
        api.call("6_Combat", "get_stage_lowest_clears", "get_stage_lowest_clears", {
            **sc, "stage_id": "stage_flame_frontier",
        }, lv50_hdr)
        st_run = api.call("6_Combat", "start_stage(campaign,lv50)", "start_stage", {
            **sc, "stage_id": "stage_flame_frontier", "level_id": "normal", "hero_id": "hero_1",
            "combat_items_protocol": 1, "stage_plan_version": 1, "enemy_catalog_version": "1",
            "omit_full_inventory": True, "request_id": f"func-stg-{int(time.time()):012d}",
        }, lv50_hdr, validator=lambda r: None if (r.get("run_id") and r.get("match_session_id")) else f"missing run_id/match_session_id: {r}")
        run_id = (st_run or {}).get("run_id") or ""
        match_sid = (st_run or {}).get("match_session_id") or ""
        api.call("6_Combat", "get_stage_plan(active run)", "get_stage_plan", {
            **sc, "run_id": run_id,
        }, lv50_hdr, validator=lambda r: None if r.get("encounter_plan") else f"missing encounter_plan: {list(r.keys())}")
        api.call("6_Combat", "get_release_match_bundle", "get_release_match_bundle", {
            **sc, "match_session_id": match_sid,
        }, lv50_hdr)
        api.call("6_Combat", "abandon_run(lv50)", "abandon_run", {
            **sc, "run_id": run_id, "request_id": f"func-ab-{int(time.time())}",
        }, lv50_hdr)

        api.call("6_Combat", "get_sweep_options(lv99)", "get_sweep_options", sc, lv99_hdr)
        api.call("6_Combat", "get_sweep_status(lv99)", "get_sweep_status", sc, lv99_hdr)
        api.call("6_Combat", "preview_sweep(lv99)", "preview_sweep", {
            **sc, "stage_id": "stage_flame_frontier", "level_id": "normal", "hero_id": "hero_1", "count": 1,
        }, lv99_hdr)

        api.call("6_Combat", "get_ruins_status(lv99)", "get_ruins_status", sc, lv99_hdr)
        api.call("6_Combat", "get_trial_tower_status(lv99)", "get_trial_tower_status", sc, lv99_hdr)
        tt_start = api.call("6_Combat", "start_trial_tower(floor 1,lv99)", "start_trial_tower", {
            **sc, "floor": 1, "hero_id": "hero_1", "request_id": f"func-tt-{int(time.time())}",
        }, lv99_hdr)
        if isinstance(tt_start, dict) and (tt_start.get("run_id") or tt_start.get("match_id")):
            api.call("6_Combat", "finish_trial_tower(lv99)", "finish_trial_tower", {
                **sc, "run_id": tt_start.get("run_id") or tt_start.get("match_id"),
                "victory": True, "duration_sec": 35, "remaining_hp_pct": 0.9,
                "request_id": f"func-ttf-{int(time.time())}",
            }, lv99_hdr)

        api.call("6_Combat", "tribulation_action(status,lv99)", "tribulation_action", {**sc, "action": "status"}, lv99_hdr)
        api.call("6_Combat", "thien_dao_status(lv99)", "thien_dao_status", sc, lv99_hdr,
                 validator=lambda r: None if (r.get("boss") or r.get("instance") or r.get("hp") is not None) else f"missing thien_dao boss: {r}")

        # --- GROUP 7: Economy, Social, Checkin, Events, Giftcode, Mail, Leaderboard, Support ---
        chk_st = api.call("7_SocialEco", "daily_checkin_status(lv1)", "daily_checkin_status", sc, lv1_hdr)
        chk_cid = (chk_st or {}).get("campaign_id") or "server_month_1_v1"
        api.call("7_SocialEco", "daily_checkin_claim(day 1,lv1)", "daily_checkin_claim", {
            **sc, "campaign_id": chk_cid, "day": 1, "request_id": f"func-chk-{int(time.time())}",
        }, lv1_hdr)
        api.call("7_SocialEco", "event_list(lv1)", "event_list", sc, lv1_hdr)
        now_ms = int(time.time() * 1000)
        api.call("7_SocialEco", "gift_code_redeem(TANTHU,lv1)", "gift_code_redeem", {
            **sc, "code": "TANTHU", "request_id": f"func-gc-tanthu-{int(time.time()):010d}",
        }, lv1_hdr)
        api.call("7_SocialEco", "gift_code_redeem(KHAIMOSERVER,lv1)", "gift_code_redeem", {
            **sc, "code": "KHAIMOSERVER", "request_id": f"func-gc-khaimo-{int(time.time()):010d}",
        }, lv1_hdr)
        api.call("7_SocialEco", "admin_gift_codes(upsert,DCFUNCTEST)", "admin_gift_codes", {
            "action": "upsert",
            "expected_revision": 0,
            "reason": "Isolated DC functional gift code test",
            "request_id": f"func-gcu-{int(time.time())}",
            "definition": {
                "code": "DCFUNCTEST",
                "enabled": True,
                "starts_at_ms": now_ms - 60_000,
                "expires_at_ms": now_ms + 30 * 86_400_000,
                "allowed_servers": [],
                "max_uses": 100,
                "rewards": [{"type": "resource", "id": "gold", "amount": 5000}],
                "mail_title": "Quà kiểm thử",
                "mail_body": "Quà kiểm thử hệ thống.",
                "mail_claim_days": 30,
            },
        }, admin_hdr)
        api.call("7_SocialEco", "gift_code_redeem(DCFUNCTEST,lv1)", "gift_code_redeem", {
            **sc, "code": "DCFUNCTEST", "request_id": f"func-gc-test-{int(time.time()):010d}",
        }, lv1_hdr)
        api.call("7_SocialEco", "mail_summary(lv1)", "mail_summary", sc, lv1_hdr)
        api.call("7_SocialEco", "mail_list(lv1)", "mail_list", sc, lv1_hdr)
        api.call("7_SocialEco", "get_monetization_status(lv1)", "get_monetization_status", sc, lv1_hdr)
        api.call("7_SocialEco", "get_refund_status(lv1)", "get_refund_status", sc, lv1_hdr)
        api.call("7_SocialEco", "quote_purchase_order_terms(lv1)", "quote_purchase_order_terms", {
            **sc, "product_id": "remove_ads_permanent",
        }, lv1_hdr)
        dp_st = api.call("7_SocialEco", "get_daily_pack_status(lv1)", "get_daily_pack_status", sc, lv1_hdr)
        dp_packs_raw = ((dp_st or {}).get("data") or {}).get("packs") or []
        dp_packs = list(dp_packs_raw.values()) if isinstance(dp_packs_raw, dict) else (dp_packs_raw if isinstance(dp_packs_raw, list) else [])
        claimable_pack = next((p.get("product_id") for p in dp_packs if isinstance(p, dict) and p.get("can_claim") is True), None)
        if claimable_pack:
            api.call("7_SocialEco", f"claim_daily_pack({claimable_pack},lv1)", "claim_daily_pack", {
                **sc, "product_id": claimable_pack, "request_id": f"func-dp-{int(time.time())}",
            }, lv1_hdr)
        api.call("7_SocialEco", "sync_player_leaderboards(lv99)", "sync_player_leaderboards", sc, lv99_hdr)
        api.call("7_SocialEco", "get_leaderboard_records(combat_power_v2)", "get_leaderboard_records", {
            **sc, "board_id": "combat_power_v2", "limit": 20,
        }, lv99_hdr)
        api.call("7_SocialEco", "get_weekly_leaderboard_rewards(lv99)", "get_weekly_leaderboard_rewards", {
            **sc, "board_id": "combat_power",
        }, lv99_hdr)
        sup_crt = api.call("7_SocialEco", "support_create(lv1)", "support_create", {
            **sc, "category": "bug", "title": "Func test ticket", "body": "Testing support on isolated datacenter",
            "request_id": str(uuid.uuid4()),
        }, lv1_hdr)
        api.call("7_SocialEco", "support_list(lv1)", "support_list", sc, lv1_hdr)
        api.call("7_SocialEco", "admin_support_list", "admin_support_list", {"limit": 20}, admin_hdr,
                 validator=lambda r: None if len(((r.get("data") or r).get("tickets")) or []) >= 1 else f"created ticket missing in admin list: {r}")

        # --- GROUP 8: Inspect Nakama & Postgres logs for hidden SQL/runtime errors ---
        nk_logs = (run_cmd(["docker", "logs", nk_c], check=False).stdout + run_cmd(["docker", "logs", nk_c], check=False).stderr).decode("utf-8", errors="replace")
        pg_logs = (run_cmd(["docker", "logs", "--since", pg_log_since, pg_c], check=False).stdout + run_cmd(["docker", "logs", "--since", pg_log_since, pg_c], check=False).stderr).decode("utf-8", errors="replace")
        nk_err_lines = [l for l in nk_logs.splitlines() if re.search(r'"level":"error"|SQLSTATE|permission denied|does not exist|panic:', l, re.I)]
        pg_all_err = [l for l in pg_logs.splitlines() if re.search(r'ERROR:|FATAL:|PANIC:', l)]
        pg_lb_dup_lines = [l for l in pg_all_err if 'leaderboard_pkey' in l]
        pg_err_lines = [l for l in pg_all_err if 'leaderboard_pkey' not in l]

        passed = sum(1 for r in api.results if r["ok"])
        total = len(api.results)
        report["summary"] = {
            "total_apis": total,
            "passed": passed,
            "failed": len(api.failures),
            "nakama_error_log_lines": len(nk_err_lines),
            "postgres_error_log_lines": len(pg_err_lines),
            "known_nakama_leaderboard_create_duplicates": len(pg_lb_dup_lines),
        }
        report["results"] = api.results
        report["failures"] = api.failures
        report["nakama_error_samples"] = nk_err_lines[:40]
        report["postgres_error_samples"] = pg_err_lines[:40]
        report["ok"] = (len(api.failures) == 0 and len(nk_err_lines) == 0 and len(pg_err_lines) == 0)
        report["finished_at"] = dt.datetime.now(dt.timezone.utc).isoformat()

        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        out_path = REPORTS_DIR / "datacenter_api_functional_report.json"
        out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

        print(f"\n=== SUMMARY: {passed}/{total} APIs PASSED | {len(api.failures)} FAILED | Nakama err logs: {len(nk_err_lines)} | PG err logs: {len(pg_err_lines)} ===")
        if nk_err_lines:
            print("\n--- Nakama Error Log Samples ---")
            for l in nk_err_lines[:15]:
                print(" ", l[:260])
        if pg_err_lines:
            print("\n--- Postgres Error Log Samples ---")
            for l in pg_err_lines[:15]:
                print(" ", l[:260])
        print(f"Report written to {out_path}")
        if not report["ok"]:
            sys.exit(1)
    finally:
        cleanup()


if __name__ == "__main__":
    main()
