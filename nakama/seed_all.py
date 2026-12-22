"""Initialize an empty DB once. Existing DBs are preserved, never synchronized."""
import argparse
import base64
import getpass
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
DEFAULT_TIMEOUT = 180
INITIAL_SETTING_FILES = ("feature_unlocks", "realm_milestones", "campaign_wave_pressure", "privacy_consent")
INITIAL_SETTING_DESCRIPTIONS = {
    "feature_unlocks": "Cấu hình điều kiện mở khóa 15 tính năng (cấp độ yêu cầu, trạng thái phát hành, tour hướng dẫn và nội dung thư thông báo mở khóa)",
    "realm_milestones": "Nội dung thư chúc mừng và chỉ dẫn thiên đạo tự động gửi qua Hộp thư khi người chơi đạt các mốc đột phá cảnh giới (Lv.10–70)",
    "campaign_wave_pressure": "Quy tắc tăng áp lực quái thường theo wave cho ải chiến dịch legacy (arc order >= 1, non-v2): chu kỳ tăng HP, DEF và hồi chiêu quái",
    "privacy_consent": "Thông báo quyền riêng tư và danh sách mục đích xử lý dữ liệu tùy chọn (purposes) để người chơi xác nhận khi KYC hoặc rút lại trong hồ sơ",
}
_pending_requests = None


class SeedError(Exception):
    pass


def rpc_url(name):
    override = os.environ.get("NAKAMA_SEED_URL")
    if override:
        parsed = urllib.parse.urlsplit(override)
        return urllib.parse.urlunsplit(parsed._replace(path="/v2/rpc/" + name))
    base = os.environ.get("NAKAMA_URL")
    if not base:
        base = "http://{}:{}".format(os.environ.get("NAKAMA_HOST", "localhost"), os.environ.get("NAKAMA_PORT", "7350"))
    key = os.environ.get("NAKAMA_HTTP_KEY", "local-monetization-http-key-2026")
    return base.rstrip("/") + "/v2/rpc/" + name + "?" + urllib.parse.urlencode({"http_key": key})


def invoke_rpc(name, payload, bearer=None):
    url = rpc_url(name)
    headers = {"Content-Type": "application/json"}
    if bearer:
        parsed = urllib.parse.urlsplit(url)
        url = urllib.parse.urlunsplit(parsed._replace(query=""))
        headers["Authorization"] = "Bearer " + bearer
    encoded = json.dumps(json.dumps(payload)).encode("utf-8")
    if len(encoded) > 32 * 1024 * 1024:
        raise SeedError("Seed bundle exceeds configured 32 MiB request limit; no request sent")
    request = urllib.request.Request(url, data=encoded, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=float(os.environ.get("NAKAMA_SEED_TIMEOUT", str(DEFAULT_TIMEOUT)))) as response:
            wire = json.loads(response.read().decode("utf-8"))
        result = json.loads(wire["payload"])
    except urllib.error.HTTPError as error:
        raise SeedError(f"{name}: HTTP {error.code}; no partial-seed fallback") from error
    except (urllib.error.URLError, ValueError, KeyError, TypeError, OSError) as error:
        # URLs and exception text may expose credentials.
        detail = "; commit status unknown; check Nakama socket.write_timeout_ms and DB readback before retry" if name == "seed_game_data" else ""
        raise SeedError(f"{name}: transport/response failure ({type(error).__name__}){detail}") from error
    if not isinstance(result, dict) or result.get("error") or result.get("success") is False or result.get("status") in ("error", "force_update"):
        code = result.get("code", "unknown") if isinstance(result, dict) else "invalid-response"
        message = str(result.get("message") or result.get("error") or result.get("success") is False or result.get("status") or "Rejected") if isinstance(result, dict) else "Invalid response"
        for secret in (bearer, os.environ.get("NAKAMA_CONFIG_PUBLISH_TOKEN"), os.environ.get("NAKAMA_HTTP_KEY")):
            if secret:
                message = message.replace(secret, "[redacted]")
        message = " ".join(message.split())[:300]
        raise SeedError(f"{name}: {code}: {message}")
    return result


def admin_login(email, password):
    base = os.environ.get("NAKAMA_URL") or "http://{}:{}".format(os.environ.get("NAKAMA_HOST", "localhost"), os.environ.get("NAKAMA_PORT", "7350"))
    server_key = os.environ.get("NAKAMA_SERVER_KEY")
    if not server_key:
        raise SeedError("Email login requires NAKAMA_SERVER_KEY")
    url = base.rstrip("/") + "/v2/account/authenticate/email?create=false"
    basic = base64.b64encode((server_key + ":").encode("utf-8")).decode("ascii")
    request = urllib.request.Request(url, data=json.dumps({"email": email, "password": password}).encode("utf-8"),
                                     headers={"Content-Type": "application/json", "Authorization": "Basic " + basic})
    try:
        with urllib.request.urlopen(request, timeout=float(os.environ.get("NAKAMA_SEED_TIMEOUT", str(DEFAULT_TIMEOUT)))) as response:
            session = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        raise SeedError(f"Admin login: HTTP {error.code}") from error
    except (urllib.error.URLError, ValueError, TypeError, OSError) as error:
        raise SeedError(f"Admin login failed ({type(error).__name__})") from error
    token = session.get("token") if isinstance(session, dict) else None
    if not isinstance(token, str) or not token:
        raise SeedError("Admin login returned no session token")
    return token


def invoke_seed(table, payload):
    if _pending_requests is not None:
        _pending_requests.append({"table": table, **payload})
        return
    result = invoke_rpc("seed_game_data", {"table": table, **payload})
    print(verify_seed_readback({"table": table, **payload}, result))


def initialization_status():
    result = invoke_rpc("seed_game_data", {"table": "status"})
    if (not isinstance(result, dict) or result.get("success") is not True
            or result.get("table") != "status" or result.get("one_time") is not True
            or result.get("seed_state") not in ("pending", "initialized", "adopted_existing")):
        raise SeedError("Runtime does not support one-time initialization; no seed submitted")
    return result["seed_state"]


def verify_seed_skip(result):
    if (result.get("success") is not True or result.get("table") != "bundle"
            or result.get("atomic") is not True or result.get("skipped") is not True
            or result.get("seed_state") not in ("initialized", "adopted_existing")
            or type(result.get("inserted")) is not int or result["inserted"] != 0
            or result.get("results") != []):
        raise SeedError("Invalid one-time seed skip response")
    print(f"[SKIP] {result['seed_state']}: existing DB preserved; 0 seed rows written")


def verify_seed_readback(request, result, atomic=False):
    table = request["table"]
    expected = len(request["rows"]) if "rows" in request else 1
    failure = "Bundle readback mismatch: " + table if atomic else table + ": invalid success/readback count"
    if not isinstance(result, dict) or result.get("success") is not True or result.get("table") != table or type(result.get("inserted")) is not int:
        raise SeedError(failure)
    preserved = result.get("preserved_catalog", False)
    if preserved is not True and preserved is not False:
        raise SeedError(failure)
    if preserved:
        if table != "enemies" or result["inserted"] != 0:
            raise SeedError(failure)
        version = result.get("enemy_catalog_version")
        if version is not None and (not isinstance(version, str) or re.fullmatch(r"[1-9][0-9]{0,18}", version) is None):
            raise SeedError(failure)
        label = f" v{version}" if version is not None else ""
        return f"[OK] enemies: published C259 catalog{label} preserved; 0 seed rows written"
    if result["inserted"] != expected:
        raise SeedError(failure)
    return f"[OK] {table}: {expected} rows verified" + (" atomically" if atomic else "")


def read_json(filename):
    try:
        with (DATA_DIR / filename).open(encoding="utf-8-sig") as source:
            return json.load(source)
    except (OSError, ValueError) as error:
        raise SeedError(f"Cannot read required data: {filename}") from error


def seed_file(table, filename, replace_all=False, batch_size=0):
    rows = read_json(filename)
    if not isinstance(rows, list) or not rows:
        raise SeedError(f"{filename}: expected a nonempty array")
    if replace_all or batch_size <= 0:
        invoke_seed(table, {"rows": rows, "replace_all": replace_all})
    else:
        for offset in range(0, len(rows), batch_size):
            invoke_seed(table, {"rows": rows[offset:offset + batch_size]})


def seed_commerce(replace_all=False):
    packs = read_json("packs.json")
    rows = [{**product, "tab_id": tab} for tab, products in packs["packs_by_tab"].items() for product in products]
    first = read_json("first_topup.json")
    rows.append({**first, "id": "first_topup_pack", "name": first.get("title", "First Top-up"),
                 "desc": first.get("subtitle", ""), "tab_id": "first_topup", "icon_type": "pack",
                 "icon_key": "first_purchase_pack", "price": first.get("display_price", ""),
                 "presentation_rewards": first.get("rewards", []), "rewards": first.get("grant_lines", [])})
    invoke_seed("store_catalog", {"rows": rows, "replace_all": replace_all})
    seed_content_configs()


def seed_content_configs():
    configs = [("trial_tower", "trial_tower.json"), ("daily_checkin", "daily_checkin.json"), ("events", "events.json"),
               ("stamina", "stamina_config.json"), ("vip", "vip_config.json"), ("rewarded_ads", "rewarded_ads.json"),
               ("enemy_skills", "enemy_skills.json"), ("boss_skills", "boss_skills.json"), ("tribulation", "tribulation_config.json"),
               ("ruins", "ruins.json"), ("thien_dao", "thien_dao.json")]
    invoke_seed("content_configs", {"rows": [{"id": key, "payload": read_json(filename), "active": True} for key, filename in configs]})


def main(argv=None):
    global _pending_requests
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--replace-all", action="store_true", help="Removed: existing DBs cannot be replaced by seed")
    parser.add_argument("--settings", type=Path, help="Remote settings JSON array for initial empty-DB seed only")
    parser.add_argument("--content-only", action="store_true", help="Removed: use admin/API or an explicit migration")
    parser.add_argument("--settings-only", action="store_true", help="Removed: use admin/API or an explicit migration")
    parser.add_argument("--check-active", action="store_true", help="Check active release compatibility without seeding")
    parser.add_argument("--publish", action="store_true", help="Publish with VPS credential (or legacy admin session) after successful seed")
    parser.add_argument("--u", "--user", dest="admin_email", help="Admin email for publish; prompts for password")
    parser.add_argument("--app-version", default="1.0.0")
    parser.add_argument("--store-url", default="")
    args = parser.parse_args(argv)
    try:
        if args.content_only or args.settings_only or args.replace_all:
            raise SeedError("Partial/replacement seed is disabled; use admin/API or an explicit migration")
        operator_token = os.environ.get("NAKAMA_CONFIG_PUBLISH_TOKEN")
        if args.check_active:
            if not operator_token:
                raise SeedError("Active check requires the VPS publisher credential")
            checked = invoke_rpc("operator_config_release", {"publish_token": operator_token, "check_active": True})
            print(f"[OK] Active config version {checked.get('config_version')} is compatible")
            return 0
        admin = os.environ.get("NAKAMA_CONFIG_ADMIN_TOKEN")
        if args.admin_email and not args.publish:
            raise SeedError("--u requires --publish")
        if args.publish and not operator_token and not admin and not args.admin_email:
            raise SeedError("--publish requires NAKAMA_CONFIG_ADMIN_TOKEN or --u EMAIL")
        if args.publish and not operator_token and not admin and args.admin_email:
            if not sys.stdin.isatty():
                raise SeedError("Admin password prompt requires a terminal")
            admin = admin_login(args.admin_email, getpass.getpass("Admin password: "))
        state = initialization_status()
        if state != "pending":
            print(f"[SKIP] {state}: existing DB preserved; no seed files read, 0 seed rows written")
        else:
            settings = None
            if args.settings:
                settings = json.loads(args.settings.read_text(encoding="utf-8-sig"))
                if not isinstance(settings, list) or not settings:
                    raise SeedError("Settings must be a nonempty JSON array")
            # No write request is sent until every initial source has loaded successfully.
            _pending_requests = []
            for table in ("heroes", "enemies", "items", "skills", "arcs", "cards", "effects", "talismans"):
                seed_file(table, table + ".json", args.replace_all and table == "heroes")
            seed_file("spirit_roots", "spirit_roots.json")
            seed_file("stages", "stages.json", batch_size=5)
            seed_file("stage_levels", "stage_levels.json", batch_size=30)
            progression = read_json("progression.json")
            progression["stat_engine_v2"] = read_json("c310_stat_engine_v2_profiles.json")
            invoke_seed("config", {"config_key": "progression", "config_value": progression})
            seed_commerce(args.replace_all)
            invoke_seed("remote_settings", {"rows": [
                {"module": "system", "key": key, "value_type": "json",
                 "value": json.dumps(read_json(key + ".json"), ensure_ascii=False),
                 "description": INITIAL_SETTING_DESCRIPTIONS.get(key, "Initial server seed input"), "is_active": True}
                for key in INITIAL_SETTING_FILES
            ]})
            if settings is not None:
                invoke_seed("remote_settings", {"rows": settings})
            requests = _pending_requests
            _pending_requests = None
            if requests:
                result = invoke_rpc("seed_game_data", {"table": "bundle", "requests": requests})
                if result.get("success") is not True or result.get("atomic") is not True or result.get("table") != "bundle":
                    raise SeedError("Runtime does not confirm atomic seed bundle; no legacy partial-seed fallback")
                if result.get("skipped") is True:
                    verify_seed_skip(result)
                else:
                    if result.get("skipped") is not False or result.get("seed_state") != "initialized":
                        raise SeedError("Runtime did not confirm one-time initialization")
                    results = result.get("results", [])
                    if len(results) != len(requests):
                        raise SeedError("Bundle readback result count mismatch")
                    for request, readback in zip(requests, results):
                        print(verify_seed_readback(request, readback, atomic=True))
                    print("[OK] Initial catalog committed atomically; initialization recorded.")
        if args.publish:
            if operator_token:
                result = invoke_rpc("operator_config_release", {"publish_token": operator_token, "store_url": args.store_url})
                invoke_rpc("operator_config_release", {"publish_token": operator_token, "check_active": True})
            else:
                result = invoke_rpc("publish_config_release", {"app_version": args.app_version, "store_url": args.store_url}, admin)
            if result.get("status") != "ok" or not isinstance(result.get("config_version"), int):
                raise SeedError("Publication failed")
            print(f"[OK] Published config version {result['config_version']}")
        print("Initialization check complete. DB is authoritative; player/server/financial data untouched. "
              + ("Publication verified." if args.publish else "Publication is separate."))
        return 0
    except (SeedError, OSError, ValueError, KeyError, TypeError) as error:
        print(f"[ERR] {error}", file=sys.stderr)
        return 1
    finally:
        _pending_requests = None


if __name__ == "__main__":
    sys.exit(main())
