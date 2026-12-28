"""Render private Nakama configuration from Compose-resolved .env values."""
import secrets
import json
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import re
from urllib.parse import urlsplit, quote

ROOT = Path(__file__).resolve().parent


class ConfigError(Exception):
    pass


def validate_identity(services):
    """Validate enabled identity configuration without returning or logging secrets."""
    runtime_env = services["nakama"]["environment"]
    if str(runtime_env.get("ACCOUNT_IDENTITY_ENABLED", "false")).lower() != "true":
        return False
    env = services.get("account-identity", {}).get("environment", {})
    for key in ["ACCOUNT_IDENTITY_SECRET", "ACCOUNT_IDENTITY_OUTBOX_KEY"]:
        if not re.fullmatch(r"[a-fA-F0-9]{64}", str(env.get(key, ""))):
            raise ConfigError("Missing or invalid identity variable: " + key)
    if env["ACCOUNT_IDENTITY_SECRET"] != runtime_env.get("ACCOUNT_IDENTITY_SECRET"):
        raise ConfigError("Identity service/runtime secret mismatch")
    if env["ACCOUNT_IDENTITY_SECRET"] == env["ACCOUNT_IDENTITY_OUTBOX_KEY"]:
        raise ConfigError("Identity bridge and outbox keys must differ")
    for key in ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "GOOGLE_WEB_CLIENT_IDS"]:
        value = str(env.get(key, ""))
        if not value.strip() or "\r" in value or "\n" in value:
            raise ConfigError("Missing or invalid identity variable: " + key)
    if str(env.get("SMTP_PORT", "587")) not in ["465", "587"]:
        raise ConfigError("SMTP_PORT must be 465 or 587 with TLS")
    for key in ["SMTP_USER", "SMTP_FROM"]:
        if not re.fullmatch(r"[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+", str(env.get(key, ""))):
            raise ConfigError("Invalid identity variable: " + key)
    public = urlsplit(str(env.get("ACCOUNT_IDENTITY_PUBLIC_URL", "")))
    if not public.hostname or public.username or public.password or public.query or public.fragment or public.path not in ["", "/"]:
        raise ConfigError("Invalid ACCOUNT_IDENTITY_PUBLIC_URL")
    if public.scheme != "https" and not (env.get("APP_ENVIRONMENT") == "develop" and public.scheme == "http"):
        raise ConfigError("ACCOUNT_IDENTITY_PUBLIC_URL requires HTTPS outside develop")
    if env.get("WEB_CLIENT_URL"):
        web = urlsplit(str(env["WEB_CLIENT_URL"]))
        if not web.hostname or web.username or web.password or web.query or web.fragment or not all(part.replace("-", "").replace("_", "").isascii() and part.replace("-", "").replace("_", "").isalnum() for part in web.path.strip("/").split("/") if part) or "//" in web.path or any(c in str(env["WEB_CLIENT_URL"]) for c in "\r\n"):
            raise ConfigError("Invalid WEB_CLIENT_URL")
        if web.scheme != "https" and not (env.get("APP_ENVIRONMENT") == "develop" and web.scheme == "http"):
            raise ConfigError("WEB_CLIENT_URL requires HTTPS outside develop")
    return True


def make_config(env):
    def required(name):
        value = str(env.get(name) or "")
        if not value.strip() or "\n" in value or "\r" in value:
            raise ConfigError("Missing or invalid required variable: " + name)
        return value

    runtime_names = ["APP_ENVIRONMENT", "ANDROID_PACKAGE_NAME", "CONFIG_ADMIN_USER_ID",
                     "MONETIZATION_VERIFIER_SECRET", "ADMOB_REWARDED_UNIT_ID_DEVELOP",
                     "ADMOB_REWARDED_UNIT_ID_PRODUCTION"]
    runtime_env = [name + "=" + required(name) for name in runtime_names]
    bootstrap = str(env.get("DB_SCHEMA_BOOTSTRAP_ENABLED", "true")).lower()
    if bootstrap not in ("true", "false"):
        raise ConfigError("Invalid schema bootstrap configuration")
    runtime_env.append("DB_SCHEMA_BOOTSTRAP_ENABLED=" + bootstrap)
    metrics = str(env.get("RPC_INGRESS_METRICS", "false")).lower()
    if metrics not in ("true", "false"):
        raise ConfigError("Invalid RPC_INGRESS_METRICS")
    runtime_env.append("RPC_INGRESS_METRICS=" + metrics)
    preflight = str(env.get("C309_SETTLEMENT_PREFLIGHT", "false")).lower()
    if preflight not in ("true", "false"):
        raise ConfigError("Invalid C309_SETTLEMENT_PREFLIGHT")
    runtime_env.append("C309_SETTLEMENT_PREFLIGHT=" + preflight)
    window_key = env.get("C309_WINDOW_KEY") or ""
    if window_key:
        if (metrics != "true" or not env.get("NODE_ID") or env.get("APP_ENVIRONMENT") not in ("develop","test")
                or not re.fullmatch(r"[0-9a-f]{64}",window_key)
                or any(str(v).lower()==window_key for k,v in env.items() if k!="C309_WINDOW_KEY")):
            raise ConfigError("Invalid C309_WINDOW_KEY or incompatible measurement environment")
        runtime_env.extend(["C309_WINDOW_KEY="+window_key,"C309_WINDOW_NODE="+env["NODE_ID"]])
    read_mode = str(env.get("C309_READ_MODE", "off"))
    if read_mode not in ("off", "observe", "enforce") or (
        read_mode != "off" and str(env.get("ACCOUNT_IDENTITY_ENABLED", "")).lower() != "true"
    ):
        raise ConfigError("Invalid C309_READ_MODE or missing Identity")
    runtime_env.append("C309_READ_MODE=" + read_mode)
    integrity = str(env.get("C309_INTEGRITY_MODE", "off"))
    if integrity not in ("off", "observe", "enforce") or (
        integrity != "off" and env.get("APP_ENVIRONMENT") != "production"
    ):
        raise ConfigError("Invalid C309_INTEGRITY_MODE or non-production environment")
    runtime_env.append("C309_INTEGRITY_MODE=" + integrity)
    prewarm = env.get("C277_PREWARM_STAGE_ID") or ""
    if prewarm:
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", prewarm):
            raise ConfigError("Invalid C277_PREWARM_STAGE_ID")
        runtime_env.append("C277_PREWARM_STAGE_ID=" + prewarm)
    c277_names = ["LOG_ECONOMY_ENABLED", "LOG_EVENT_PROGRESS_ENABLED", "LOG_MATCH_SESSIONS_ENABLED",
                  "LOG_COMBAT_POUCH_LEDGER_ENABLED", "LOG_CAMPAIGN_DURABLE_ENABLED",
                  "LOG_CAMPAIGN_WAVE_SHADOW_ENABLED", "LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED", "LOG_SCOPE_ADMISSION_ENABLED"]
    c277 = {name: str(env.get(name, "false")).lower() for name in c277_names}
    if any(value not in ("true", "false") for value in c277.values()):
        raise ConfigError("Invalid C277 boolean configuration")
    if c277["LOG_CAMPAIGN_DURABLE_ENABLED"] == "true" and any(c277[name] != "true" for name in
        ["LOG_ECONOMY_ENABLED", "LOG_EVENT_PROGRESS_ENABLED", "LOG_MATCH_SESSIONS_ENABLED", "LOG_COMBAT_POUCH_LEDGER_ENABLED"]):
        raise ConfigError("Durable Campaign requires ledger, progress, session and pouch adapters")
    if c277["LOG_CAMPAIGN_SANITY_ENFORCE_ENABLED"] == "true" and c277["LOG_CAMPAIGN_DURABLE_ENABLED"] != "true":
        raise ConfigError("Campaign enforcement requires durable Campaign")
    if c277["LOG_SCOPE_ADMISSION_ENABLED"] == "true" and c277["LOG_ECONOMY_ENABLED"] != "true":
        raise ConfigError("Scope admission requires economy")
    runtime_env.extend(name + "=" + value for name,value in c277.items())
    runtime_env.append("CONFIG_DRAFT_LIVE_ENABLED=" + ("true" if env.get("APP_ENVIRONMENT") == "develop" and str(env.get("CONFIG_DRAFT_LIVE_ENABLED", "false")).lower() == "true" else "false"))
    runtime_env.append("COMPLIANCE_ALLOW_MOCK=" + ("true" if env.get("APP_ENVIRONMENT") == "develop" else "false"))
    for name in ["SPEEDSMS_ACCESS_TOKEN", "SPEEDSMS_SMS_TYPE", "SPEEDSMS_SENDER", "SPEEDSMS_OTP_HMAC_KEY", "SPEEDSMS_CONTENT"]:
        value = str(env.get(name) or "")
        if "\n" in value or "\r" in value:
            raise ConfigError("Invalid SpeedSMS variable: " + name)
        runtime_env.append(name + "=" + value)
    runtime_env.append("GOOGLE_PLAY_TESTER_EMAILS=" + str(env.get("GOOGLE_PLAY_TESTER_EMAILS") or "").strip())
    if str(env.get("MULTI_SERVER_ENABLED") or "").lower() == "true":
        runtime_env.append("MULTI_SERVER_ENABLED=true")
    runtime_env.append("ACCOUNT_IDENTITY_ENABLED=" + str(env.get("ACCOUNT_IDENTITY_ENABLED") or "false").lower())
    if str(env.get("ACCOUNT_IDENTITY_ENABLED") or "").lower() == "true":
        runtime_env.append("ACCOUNT_IDENTITY_SECRET=" + required("ACCOUNT_IDENTITY_SECRET"))
    runtime_env.append("PLAY_PURCHASE_VERIFIER_URL=http://monetization-verifier:8080/google-play/verify")
    db_host = str(env.get("POSTGRES_HOST") or "postgres").strip()
    db_port = str(env.get("POSTGRES_PORT") or "5432").strip()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", db_host) or not db_port.isdigit() or not 1 <= int(db_port) <= 65535:
        raise ConfigError("Invalid database host or port")
    config = {
        "database": {"address": [quote(required("POSTGRES_USER"), safe="") + ":" + quote(required("POSTGRES_PASSWORD"), safe="")
                                  + "@" + db_host + ":" + db_port + "/" + quote(required("POSTGRES_DB"), safe="")]},
        "socket": {"server_key": required("NAKAMA_SERVER_KEY")},
        "console": {"username": required("NAKAMA_CONSOLE_USERNAME"),
                    "password": required("NAKAMA_CONSOLE_PASSWORD"),
                    "signing_key": required("NAKAMA_CONSOLE_SIGNING_KEY"),
                    "mfa": {"storage_encryption_key": required("NAKAMA_CONSOLE_MFA_KEY")}},
        "session": {"encryption_key": required("NAKAMA_SESSION_ENCRYPTION_KEY"),
                    "refresh_encryption_key": required("NAKAMA_SESSION_REFRESH_ENCRYPTION_KEY")},
        "runtime": {"http_key": required("NAKAMA_HTTP_KEY"), "env": runtime_env},
    }
    if env.get("NODE_ID"):
        node = str(env["NODE_ID"])
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,16}", node):
            raise ConfigError("Invalid NODE_ID")
        config["name"] = node
        single_socket = env.get("NAKAMA_RT_SINGLE_SOCKET", "false")
        if single_socket not in ("true", "false"):
            raise ConfigError("Invalid NAKAMA_RT_SINGLE_SOCKET")
        config["session"]["single_socket"] = single_socket == "true"
        def budget(name, default, minimum, maximum):
            value = str(env.get(name) or default)
            if not re.fullmatch(r"[0-9]{1,9}", value) or not minimum <= int(value) <= maximum:
                raise ConfigError("Invalid node budget: " + name)
            return int(value)
        opened = budget("NAKAMA_DB_MAX_OPEN", 20, 1, 150)
        idle = budget("NAKAMA_DB_MAX_IDLE", 5, 0, opened)
        config["database"].update({"max_open_conns": opened, "max_idle_conns": idle})
        # A fixed pool bounds per-VM catalog duplication during reconnect bursts.
        # Leave both keys absent when the operator wants Nakama defaults.
        if env.get("NAKAMA_JS_COUNT"):
            count = budget("NAKAMA_JS_COUNT", 0, 1, 32)
            config["runtime"].update(js_min_count=count, js_max_count=count)
        for name, field, ceiling in (
            ("NAKAMA_RT_MAX_BYTES", "max_message_size_bytes", 8388608),
            ("NAKAMA_RT_QUEUE", "outgoing_queue_size", 65535),
        ):
            if env.get(name) not in (None, ""):
                config["socket"][field] = budget(name, "", 1, ceiling)
    return config


def write_private(config, target):
    descriptor, temporary = tempfile.mkstemp(prefix=".runtime-secret-", dir=target.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as output:
            json.dump(config, output, indent=2)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, target)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main(seed=False, compose_file="docker-compose.yml", env_file=None, output="runtime.secret.yml", seed_args=None):
    try:
        if seed_args and not seed:
            raise ConfigError("Seed arguments require --seed")
        command = ["docker", "compose", "-f", compose_file]
        if env_file:
            command.extend(["--env-file", env_file])
        # Include profiled definitions while inspecting, without starting containers.
        command.extend(["--profile", "identity", "config", "--format", "json"])
        result = subprocess.run(command,
                                cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=False)
        if result.returncode:
            raise ConfigError("Cannot resolve Compose configuration; verify required .env variable names.")
        services = json.loads(result.stdout)["services"]
        validate_identity(services)
        env = services["nakama"]["environment"]
        verifier = services["monetization-verifier"]["environment"]
        for name in ["NAKAMA_HTTP_KEY", "MONETIZATION_VERIFIER_SECRET"]:
            if env.get(name) != verifier.get(name):
                raise ConfigError("Service configuration mismatch: " + name)
        token_path = ROOT / (Path(output).name + ".publish-token")
        publish_token = str(env.get("CONFIG_PUBLISH_TOKEN") or "").strip()
        if env.get("NODE_ID") and not publish_token:
            raise ConfigError("Node deployment requires shared CONFIG_PUBLISH_TOKEN")
        if not publish_token:
            try:
                descriptor = os.open(token_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(descriptor, "w", encoding="utf-8") as token_file:
                    token_file.write(secrets.token_hex(32))
            except FileExistsError:
                pass
            publish_token = token_path.read_text(encoding="utf-8").strip()
            os.chmod(token_path, 0o600)
        if len(publish_token) != 64 or any(c not in "0123456789abcdef" for c in publish_token):
            raise ConfigError("Invalid private publish credential file")
        config = make_config(env)
        config["runtime"]["env"].append("CONFIG_PUBLISH_TOKEN=" + publish_token)
        write_private(config, ROOT / output)
        if seed:
            process_env = os.environ.copy()
            process_env["NAKAMA_CONFIG_PUBLISH_TOKEN"] = publish_token
            process_env["NAKAMA_HTTP_KEY"] = env["NAKAMA_HTTP_KEY"]
            process_env["NAKAMA_SERVER_KEY"] = env["NAKAMA_SERVER_KEY"]
            # The VPS credential is never sent to a shell-provided remote URL.
            process_env.pop("NAKAMA_SEED_URL", None)
            ports = services["nakama"].get("ports", [])
            for port in ports:
                if int(port.get("target", 0)) == 7350:
                    local_url = "http://127.0.0.1:" + str(port["published"])
                    process_env["NAKAMA_URL"] = local_url
                    break
            else:
                raise ConfigError("Nakama HTTP port mapping is required for local operator calls")
            return subprocess.run([sys.executable, str(ROOT / "seed_all.py"), *(seed_args or [])],
                                  cwd=ROOT, env=process_env, check=False).returncode
    except ConfigError as error:
        print("[ERR] " + str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError):
        print("[ERR] Cannot generate private runtime configuration.", file=sys.stderr)
        return 1
    print("[OK] Private runtime configuration generated; secret values omitted.")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", action="store_true")
    parser.add_argument("--compose-file", default="docker-compose.yml")
    parser.add_argument("--env-file")
    parser.add_argument("--output", default="runtime.secret.yml")
    parser.add_argument("seed_args", nargs=argparse.REMAINDER, help="Seed options following --")
    args = parser.parse_args()
    seed_args = args.seed_args[1:] if args.seed_args[:1] == ["--"] else args.seed_args
    if seed_args and not args.seed:
        parser.error("Seed arguments require --seed")
    sys.exit(main(seed=args.seed, compose_file=args.compose_file,
                  env_file=args.env_file, output=args.output, seed_args=seed_args))
