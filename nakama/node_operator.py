"""C274 supervised node lifecycle. No dotenv eval, implicit migration or seed."""
import argparse
import copy
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import urllib.request
import uuid
from urllib.parse import urlsplit, unquote

from configure_runtime import ConfigError, make_config, validate_identity, write_private

ROOT = Path(__file__).resolve().parent
LOCK_ID = 27420261111
APP_SERVICES = ["nakama", "account-identity", "monetization-verifier",
                "sweep-worker", "mail-worker", "weekly-leaderboard-worker"]
WORKERS = APP_SERVICES[3:]


class OperatorError(Exception):
    pass


def compose_args(env_file, project_name="ttl-node"):
    return ["docker", "compose", "--project-name", project_name, "--env-file", str(env_file),
            "-f", str(ROOT / "docker-compose.node.yml")]


def run(command):
    # Suppress command output: Compose/container errors can include resolved secrets.
    result = subprocess.run(command, cwd=ROOT, capture_output=True)
    if result.returncode:
        raise OperatorError("Command failed; inspect redacted service logs locally")
    return result.stdout


def validate_read_budget(env, identity):
    mode = env.get("C309_READ_MODE", "off")
    if mode not in ("off", "observe", "enforce") or identity.get("C309_READ_MODE", "off") != mode:
        raise OperatorError("Invalid or inconsistent C309_READ_MODE")
    if mode == "off":
        return
    production = env.get("APP_ENVIRONMENT") == "production"
    scope = identity.get("C309_READ_SCOPE")
    if scope not in ("production", "test", "develop", "sandbox") or (scope == "production") != production:
        raise OperatorError("Invalid C309_READ_SCOPE")

    def count(key, minimum, maximum):
        raw = str(identity.get(key, "0"))
        if not raw.isascii() or not raw.isdecimal() or len(raw)>32 or not minimum <= int(raw) <= maximum:
            raise OperatorError("Invalid " + key)
        return int(raw)

    ceiling = count("C309_READ_PER_10S", 1, 100000)
    count("C309_READ_MAX_USERS", 1, 1000000)
    local = count("C309_READ_LOCAL_PER_10S", 0, ceiling-1)
    try:
        endpoint = urlsplit(identity.get("C309_READ_REDIS_URL") or "")
        valid = (endpoint.scheme in ("redis", "rediss") and endpoint.hostname
                 and endpoint.port != 0 and not endpoint.query and not endpoint.fragment
                 and (not production or (endpoint.username and endpoint.username != "default"
                                         and endpoint.password)))
    except ValueError:
        valid = False
    if not valid:
        raise OperatorError("Invalid C309_READ_REDIS_URL")
    if local:
        print("[WARN] C309_READ_LOCAL_PER_10S reserves credits per process. Switching replicas "
              "or restarting can cause early limits. Check C309 CX before rollout.", file=sys.stderr)


def load_config(base, develop=False):
    doc = json.loads(run(base + ["--profile", "tools", "--profile", "monitoring", "config", "--format", "json"]))
    env = doc["services"]["nakama"]["environment"]
    allowed_envs = ("develop",) if develop else ("production",)
    if env.get("APP_ENVIRONMENT") not in allowed_envs or not env.get("NODE_ID"):
        raise OperatorError("Node requires production and NODE_ID")
    for service in ["account-identity", "monetization-verifier", *WORKERS]:
        if doc["services"][service]["environment"].get("APP_ENVIRONMENT") not in allowed_envs:
            raise OperatorError("Every node application service must run in production")
    if not develop and not validate_identity(doc["services"]):
        raise OperatorError("Production node requires account identity")
    validate_read_budget(env, doc["services"]["account-identity"]["environment"])
    verifier = doc["services"]["monetization-verifier"]["environment"]
    integrity = env.get("C309_INTEGRITY_MODE", "off")
    if verifier.get("C309_INTEGRITY_MODE", "off") != integrity:
        raise OperatorError("Play Integrity mode mismatch")
    if integrity != "off":
        import re
        certs = str(verifier.get("C309_PLAY_CERTIFICATES") or "").split(",")
        if develop or not all(re.fullmatch(r"[a-zA-Z0-9_-]{43}=?", value.strip()) for value in certs):
            raise OperatorError("Missing or invalid Play signing certificate digest")
        if verifier.get("GOOGLE_PLAY_PACKAGE_NAME") != env.get("ANDROID_PACKAGE_NAME"):
            raise OperatorError("Play package mismatch")
    for name in ["NAKAMA_HTTP_KEY", "MONETIZATION_VERIFIER_SECRET"]:
        if env.get(name) != verifier.get(name):
            raise OperatorError("Shared service credentials differ")
    return doc, env


def render(env, runtime_path=None, migration_path=None):
    token = str(env.get("CONFIG_PUBLISH_TOKEN", ""))
    if len(token) != 64 or any(c not in "0123456789abcdef" for c in token):
        raise OperatorError("CONFIG_PUBLISH_TOKEN must be shared 64-char lowercase hex")
    config = make_config(env)
    config["runtime"]["env"].append("CONFIG_PUBLISH_TOKEN=" + token)
    direct = copy.deepcopy(env)
    direct["POSTGRES_PORT"] = env.get("POSTGRES_DIRECT_PORT", "5432")
    migration_target = migration_path or (ROOT / "runtime.migration.secret.yml")
    if str(env.get("DB_SCHEMA_BOOTSTRAP_ENABLED", "true")).lower() == "false":
        try:
            migration = json.loads(Path(migration_target).read_text(encoding="utf-8"))
            address = urlsplit("postgresql://" + migration["database"]["address"][0])
            if (unquote(address.username or "") == env["POSTGRES_USER"]
                or address.hostname != direct.get("POSTGRES_HOST", "postgres")
                or address.port != int(direct["POSTGRES_PORT"])
                or unquote(address.path.lstrip("/")) != env["POSTGRES_DB"]):
                raise ValueError("migration boundary")
        except (OSError,ValueError,KeyError,IndexError,TypeError):
            raise OperatorError("Restricted runtime requires an existing separate migration credential file") from None
    else:
        migration = make_config(direct)
    write_private(config, runtime_path or (ROOT / "runtime.node.secret.yml"))
    if str(env.get("DB_SCHEMA_BOOTSTRAP_ENABLED", "true")).lower() != "false":
        write_private(migration, migration_target)


def readiness_url(doc):
    try:
        ports = doc["services"]["readiness"]["ports"]
        port = next(p["published"] for p in ports if p.get("target") == 8080)
        return f"http://127.0.0.1:{port}/internal-ready"
    except (KeyError, StopIteration, TypeError):
        return "http://127.0.0.1:17350/internal-ready"


def render_document(env, doc):
    outputs = []
    for service, default in [("nakama", "runtime.node.secret.yml"), ("migrate", "runtime.migration.secret.yml")]:
        volumes = doc.get("services", {}).get(service, {}).get("volumes", [])
        source = next((v["source"] for v in volumes if v.get("target") == "/run/secrets/nakama-runtime.yml"), str(ROOT / default))
        target = Path(source)
        if not target.is_absolute():
            target = ROOT / target
        if target.is_symlink() or target.resolve().parent != ROOT.resolve():
            raise OperatorError("Runtime secret output must be a private file directly inside nakama")
        outputs.append(target.resolve())
    if outputs[0] == outputs[1]:
        raise OperatorError("Runtime and migration secret files must differ")
    render(env, runtime_path=outputs[0], migration_path=outputs[1])


def connect_db(env):
    try:
        import psycopg
    except ImportError:
        raise OperatorError("Missing psycopg. Run: python -m pip install -r server/nakama/requirements-node.txt (from repository root)") from None
    # The operator runs on the host, whereas rendered runtime configs run in Docker.
    host = env["POSTGRES_HOST"]
    if env.get("APP_ENVIRONMENT") == "develop" and host == "host.docker.internal":
        host = "127.0.0.1"
    try:
        return psycopg.connect(host=host, port=int(env.get("POSTGRES_DIRECT_PORT", "5432")),
                           dbname=env["POSTGRES_DB"], user=env["POSTGRES_USER"], password=env["POSTGRES_PASSWORD"],
                           autocommit=True, connect_timeout=5,
                           keepalives=1, keepalives_idle=5, keepalives_interval=2, keepalives_count=2,
                           tcp_user_timeout=5000,
                           options="-c statement_timeout=5000 -c idle_session_timeout=0")
    except psycopg.Error as error:
        message = str(error).lower()
        if "password authentication failed" in message:
            reason = "Database password authentication failed; compare node and data_center credentials without sharing them."
        elif "does not exist" in message:
            reason = "Database or role does not exist on the target PostgreSQL."
        elif "could not translate" in message or "getaddrinfo" in message:
            reason = "Database hostname cannot be resolved by the host operator."
        elif "refused" in message:
            reason = "Direct PostgreSQL connection refused; check develop host port 15433 and container health."
        elif "timeout" in message:
            reason = "Direct PostgreSQL connection timed out; check host port and firewall."
        else:
            reason = "Direct PostgreSQL connection failed; inspect database health and private logs."
        raise OperatorError(reason) from None


def acquire(conn, timeout=120):
    deadline = time.monotonic() + timeout
    while True:
        if conn.execute("SELECT pg_try_advisory_lock(%s)", (LOCK_ID,)).fetchone()[0]:
            return
        if time.monotonic() >= deadline:
            raise OperatorError("Boot lock timeout; another node may be starting")
        time.sleep(1)


def check_lock(conn):
    # The dedicated session is never reconnected: losing it aborts startup.
    conn.execute("SELECT 1").fetchone()


def guarded_command(conn, command):
    process = subprocess.Popen(command, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        while process.poll() is None:
            check_lock(conn)
            time.sleep(0.5)
        if process.returncode:
            raise OperatorError("Guarded command failed")
        check_lock(conn)
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def wait_ready(conn, url, timeout=120):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        check_lock(conn)
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                if response.status == 200:
                    return
        except (OSError, ValueError):
            pass
        time.sleep(1)
    raise OperatorError("Readiness timeout")


def maintenance(state, enabled):
    state.mkdir(mode=0o755, exist_ok=True)
    os.chmod(state, 0o755)
    marker = state / "maintenance"
    if enabled:
        marker.touch()
        os.chmod(marker, 0o644)
    else:
        marker.unlink(missing_ok=True)


def check_data_links(base, env):
    """Use disposable Compose jobs. No writer startup or credential arguments."""
    direct = str(env.get("POSTGRES_DIRECT_PORT", "5432"))
    if not direct.isascii() or not direct.isdecimal() or len(direct) > 5 or not 1 <= int(direct) <= 65535:
        raise OperatorError("Invalid POSTGRES_DIRECT_PORT")
    pg = """import psycopg
with psycopg.connect(connect_timeout=4, autocommit=True, tcp_user_timeout=5000) as conn:
    if conn.execute('SELECT 1').fetchone() != (1,):
        raise RuntimeError('Database probe failed')
"""
    redis = """import sys, os
sys.path.insert(0, '/app')
from redis_leader import RedisClient
client = RedisClient(os.environ['REDIS_ADDR'], os.environ['REDIS_PASSWORD'],
                     username=os.environ.get('WORKER_REDIS_USERNAME') or '')
if client.command('PING') != 'PONG':
    raise RuntimeError('Redis probe failed')
"""
    failed = []
    for label, options, service, source in (
        ("PostgreSQL", ["-e", "PGPORT=" + direct], "readiness", pg),
        ("PgBouncer", [], "readiness", pg),
        ("Redis", [], "sweep-worker", redis),
    ):
        cmd = base + ["run", "--rm", "--no-deps", "-T", "--entrypoint", "python",
                      *options, service, "-B", "-c", source]
        try:
            subprocess.run(cmd, check=True, capture_output=True, timeout=45, cwd=ROOT)
        except (OSError, subprocess.SubprocessError):
            failed.append(label)
        else:
            print("[OK] Container probe " + label)
    if failed:
        raise OperatorError("Container probes failed for " + ", ".join(failed)
                            + ". Check images, routing, ACL, port and service credentials.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["render", "preflight", "check-links", "migrate", "start", "workers-start", "stop", "status", "logs", "drain", "resume", "hold", "release-hold"])
    parser.add_argument("--env-file", type=Path, default=ROOT / ".env.node")
    parser.add_argument("--project-name", default="ttl-node")
    parser.add_argument("--state-dir", type=Path, default=None)
    parser.add_argument("--develop", action="store_true")
    parser.add_argument("--maintenance-confirmed", action="store_true", help="operator verified ALL application writers stopped before migration")
    args = parser.parse_args(argv)
    base = compose_args(args.env_file.resolve(), args.project_name) if args.project_name != "ttl-node" else compose_args(args.env_file.resolve())
    state = args.state_dir.resolve() if args.state_dir else (ROOT / ".node-state")
    hold = state / "global-maintenance"
    if args.action == "hold":
        maintenance(state, True)
        hold.touch()
        print("[OK] Global maintenance hold set; stop writers separately")
        return 0
    if args.action == "release-hold":
        if not args.maintenance_confirmed:
            raise OperatorError("release-hold requires --maintenance-confirmed after DB ownership and application verification")
        hold.unlink(missing_ok=True)
        print("[OK] Global hold released; node remains drained until explicit resume")
        return 0
    held_start = args.action == "start" and args.maintenance_confirmed
    if hold.exists() and args.action in ["start", "migrate", "resume", "workers-start"] and not held_start:
        raise OperatorError("Global maintenance hold active; refusing writer startup/resume")
    if args.action == "drain":
        maintenance(state, True)
        print("[OK] Discovery drained; existing connections and jobs must be stopped separately")
        return 0
    if args.action == "stop":
        maintenance(state, True)
        run(base + ["stop", *APP_SERVICES, "readiness"])
        print("[OK] Application services stopped; data untouched")
        return 0
    if args.action in ["status", "logs"]:
        # Explicit operator-requested inspection, never echo resolved config.
        return subprocess.call(base + (["ps"] if args.action == "status" else ["logs", "--tail", "100"]), cwd=ROOT)
    doc, env = load_config(base, args.develop) if args.develop else load_config(base)
    if args.action == "check-links":
        check_data_links(base, env)
        return 0
    if args.action in ["preflight", "start"]:
        run(["node", str(ROOT / "verify_runtime.cjs")])
    if args.action in ["render", "preflight"]:
        render_document(env, doc)
        print("[OK] Node configuration validated and private configs rendered; no containers started")
        return 0
    ready_url = readiness_url(doc)
    print("[STEP] " + args.action + ": connect direct PostgreSQL and acquire boot lock", flush=True)
    conn = connect_db(env)
    try:
        acquire(conn)
        if args.action == "resume":
            wait_ready(conn, ready_url)
            check_lock(conn)
            maintenance(state, False)
        elif args.action == "workers-start":
            if (state / "maintenance").exists():
                raise OperatorError("Resume only after reconciliation before starting schedulers")
            wait_ready(conn, ready_url)
            guarded_command(conn, base + ["up", "-d", "--no-deps", *WORKERS])
        elif args.action == "migrate":
            if not args.maintenance_confirmed:
                raise OperatorError("Migration requires --maintenance-confirmed after stopping writers on BOTH nodes")
            maintenance(state, True)
            render_document(env, doc)
            container_name = "ttl-node-migrate-" + uuid.uuid4().hex
            try:
                guarded_command(conn, base + ["--profile", "tools", "run", "--name", container_name, "migrate"])
            finally:
                # Killing the CLI alone may leave a migration container running.
                run(["docker", "rm", "--force", container_name])
        else:
            maintenance(state, True)
            # Do not modify mounted secrets while an old process is still live.
            run(base + ["stop", *APP_SERVICES])
            render_document(env, doc)
            try:
                guarded_command(conn, base + ["up", "-d", "--no-deps", "--force-recreate", "nakama"])
                port = next(p["published"] for p in doc["services"]["nakama"]["ports"] if p["target"] == 7350)
                wait_ready(conn, "http://127.0.0.1:" + str(port) + "/healthcheck")
                guarded_command(conn, base + ["up", "-d", "--no-deps", "--build", "account-identity", "monetization-verifier", "readiness"])
                wait_ready(conn, ready_url)
                # Remain drained until explicit resume: startup is not traffic approval.
            except BaseException:
                run(base + ["stop", *APP_SERVICES])
                raise
        print("[OK] " + args.action + " complete; start keeps discovery drained until resume")
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    def interrupted(_signum, _frame):
        raise OperatorError("Operator interrupted; discovery stays drained")
    signal.signal(signal.SIGTERM, interrupted)
    try:
        sys.exit(main())
    except OperatorError as error:
        # OperatorError messages are controlled, static diagnostics, never raw subprocess output.
        print("[ERR] " + str(error), file=sys.stderr)
        sys.exit(1)
    except (Exception, KeyboardInterrupt) as error:
        print("[ERR] Node operation failed (" + type(error).__name__ + "); no secrets printed. Check configuration, dependencies and redacted logs.", file=sys.stderr)
        sys.exit(1)
