"""Discard committed RPC replies on loopback and exercise real headless Godot processes."""
import argparse, base64, json, os, socket, subprocess, tempfile, threading, time
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from c277_p394_cpu import live, bench, configure


class Ready(Exception):
    pass


def check(ok, msg):
    if not ok:
        raise RuntimeError(msg)


def case(db, urls, key, action, index, home):
    u = bench.provision_virtual_user(50 + index, urls, key)
    bench.setup(db, u, 60, "p394_" + action)
    uid = u["user_id"]

    def snapshot():
        ledger, checksum, stamina = db.execute(
            """select count(*),md5(string_agg(l::text,',' order by l::text)),
          (select (value->>'stamina')::int from storage where user_id=%s and collection='player_profiles')
          from log_economy.resource_ledger l where user_id=%s""",
            (uid, uid),
        ).fetchone()
        states = [
            r[0]
            for r in db.execute(
                "select status from log_economy.match_session where user_id=%s order by status",
                (uid,),
            )
        ]
        return dict(ledger=ledger, checksum=checksum, stamina=stamina, states=states)

    def send(name, data, token):
        return bench._http_post_json(
            urls[0] + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + token, "Content-Type": "application/json"},
            data,
            timeout_s=10,
        )

    def rpc(name, data):
        lat, status, b, err = send(name, {**u["ctx_base"], **data}, u["token"])
        check(isinstance(b, dict) and b.get("success"), (name, status, str(b)[:100]))
        return lat, b

    report = {}
    target = "award_stage_progression" if action == "award" else "start_stage"
    if action == "award":

        def capture(name, data):
            if name == target:
                report.update(data)
                raise Ready()
            return rpc(name, data)

        try:
            bench.match(capture, u, "p394_prepare", snapshot)
        except Ready:
            pass
    committed = []
    calls = []
    blocked = []
    online = False

    class Relay(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if not self.path.startswith("/v2/rpc/"):
                return self.send_error(404)
            name = self.path.split("?")[0].split("/")[-1]
            raw = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            data = json.loads(raw) if isinstance(raw, str) else raw
            if calls and not online and time.monotonic() - calls[0][0] < args.seconds:
                blocked.append(name)
                return self.connection.shutdown(socket.SHUT_RDWR)
            _, status, b, _ = send(name, data, self.headers["Authorization"].split()[1])
            if not isinstance(b, dict) or not b.get("success"):
                print(
                    name,
                    status,
                    b.get("code") if isinstance(b, dict) else "invalid",
                    flush=True,
                )
            if name == target and isinstance(b, dict) and b.get("success"):
                calls.append(
                    (time.monotonic(), data.get("request_id"), b.get("run_id"))
                )
                if len(calls) == 1:
                    committed.append(snapshot())
                    return self.connection.shutdown(socket.SHUT_RDWR)
            body = json.dumps({"payload": json.dumps(b)}).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def launch(mode):
        cfg = dict(
            port=proxy.server_port,
            token=u["token"],
            server_id=u["server_id"],
            generation=u["generation"],
            config_version=u["ctx_base"]["config_version"],
            stage=bench.STAGE,
            hero=u["hero_id"],
            version=u["enemy_catalog_ver"],
            action=mode,
            seconds=args.seconds,
            report=report,
        )
        p = subprocess.run(
            [
                args.godot,
                "--headless",
                "--max-fps",
                "60",
                "--path",
                str(Path(__file__).resolve().parents[2] / "client"),
                "--script",
                "res://tests/test_c277_p394_restart.gd",
            ],
            env=dict(
                os.environ,
                APPDATA=home,
                LOCALAPPDATA=home,
                C277_TEST_INSTANCE=json.dumps(cfg),
            ),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=args.seconds + 45,
        )
        lines = [
            s[:180]
            for s in p.stdout.decode(errors="replace").splitlines()
            if "P394_" in s or "SCRIPT ERROR" in s
        ]
        print(mode, p.returncode, lines, flush=True)
        check(
            not any("SCRIPT ERROR" in line for line in lines)
            and p.returncode == 0
            and any(
                "P394_" + dict(login="LOGIN_OK", outage="REPLAY_OK").get(mode, "LOST")
                in s
                for s in lines
            ),
            mode,
        )

    before = snapshot()
    with ThreadingHTTPServer(("127.0.0.1", 0), Relay) as proxy:
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            launch(action)
            check(calls, "missing committed response")
            lost = committed[0]
            if action != "outage":
                online = True
                custom = db.execute(
                    "select custom_id from users where id=%s", (uid,)
                ).fetchone()[0]
                _, _, auth, _ = bench._http_post_json(
                    urls[1] + "/v2/account/authenticate/custom?create=false",
                    {
                        "Content-Type": "application/json",
                        "Authorization": "Basic "
                        + base64.b64encode((key + ":").encode()).decode(),
                    },
                    {"id": custom},
                )
                u["token"] = auth["token"]
                rpc(
                    "enter_server",
                    dict(server_id=u["server_id"], generation=u["generation"]),
                )
                launch("login")
        finally:
            proxy.shutdown()
    after = snapshot()
    print(before, lost, after, flush=True)
    if action == "outage":
        check(
            lost == after
            and before["stamina"] - after["stamina"] == 3
            and calls[-1][0] - calls[0][0] >= args.seconds,
            "debit",
        )
        check(
            len(calls) == 2
            and all(calls[0][1:])
            and calls[0][1:] == calls[1][1:]
            and len(after["states"]) == 1,
            "replay",
        )
    else:
        if action == "start":
            check(
                after == dict(lost, states=["expired"])
                and lost["states"] == ["started"],
                "expiry",
            )
        if action == "award":
            rpc(target, report)
            check(lost == after == snapshot(), "award changed")
        bench.match(rpc, u, "p394_next_" + action, snapshot)
    return dict(
        before=before,
        after_command=lost,
        after=after,
        blocked=len(blocked),
        calls=len(calls),
        replay_seconds=round(calls[-1][0] - calls[0][0], 2),
        next_match=action != "outage",
    )


def workload(db, cid, node, urls, key):
    results = {}
    for i, mode in enumerate(("start", "award", "outage")):
        with tempfile.TemporaryDirectory() as home:
            results[mode] = case(db, urls, key, mode, i, home)
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--godot", required=True)
    parser.add_argument("--seconds", type=int, default=90)
    parser.add_argument(
        "--output", type=Path, default=live.REPORT.with_name("C277_P394_RECOVERY.json")
    )
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    seed = live.catalog()
    live.main(
        lambda db, cid: live.probe(
            db,
            cid,
            seed,
            workload,
            True,
            lambda path: configure(db, path),
            prewarm_stage=bench.STAGE,
        ),
        args.output,
        "P394 Godot HTTP reply loss and restart",
        labels=("A",),
    )
