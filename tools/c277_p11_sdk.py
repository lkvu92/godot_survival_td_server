"""Exercise actual Godot Nakama RPC retries after dropping committed responses."""
import json
import os
import subprocess
import tempfile
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from c277_p01_daily import setup, require, STAGE
from c277_p01_sql import main, REPORT
from c277_p01_rpc import probe, catalog
from c277_p02_race import export_ledger
from c277_p11_pouch import SCHEMA
from logging_virtual_user_sim import provision_virtual_user, _http_post_json

ROOT = Path(__file__).resolve().parents[1]
GODOT = Path(
    os.environ.get(
        "GODOT_BIN",
        str(
            Path.home() / "Downloads/Godot_v4.6.3-stable_win64.exe/Godot_v4.6.3-stable_win64_console.exe"
        ),
    )
)


def sdk(user, urls, key, run):
    committed = []

    class Drop(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            req = urllib.request.Request(
                urls[0] + self.path,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": self.headers["Authorization"],
                },
            )
            with urllib.request.urlopen(req, timeout=5) as response:
                result = json.load(response)
                if isinstance(result.get("payload"), str):
                    result = json.loads(result["payload"])
                committed.append(result)
            self.close_connection = True

    proxy = ThreadingHTTPServer(("127.0.0.1", 0), Drop)
    thread = threading.Thread(target=proxy.serve_forever, daemon=True)
    thread.start()
    try:
        steps = []
        for rpc in ("prepare_combat_items", "settle_combat_items"):
            payload = dict(**user["ctx_base"], mode="campaign", run_id=run)
            if rpc == "settle_combat_items":
                payload.update(
                    close=True,
                    current={"attack_talisman": 3},
                    events=[dict(seq=1, item_id="attack_talisman", t_ms=1)],
                )
            steps.extend(
                [
                    dict(rpc=rpc, payload=payload, port=proxy.server_port, drop=True),
                    dict(rpc=rpc, payload=payload, port=int(urls[1].split(":")[-1])),
                ]
            )
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "session.json"
            path.write_text(json.dumps(dict(steps=steps, key=key, token=user["token"])))
            env = dict(os.environ, APPDATA=work, LOCALAPPDATA=work)
            r = subprocess.run(
                [
                    str(GODOT),
                    "--headless",
                    "--path",
                    str(ROOT.parent / "client"),
                    "--log-file",
                    str(Path(work) / "godot.log"),
                    "--script",
                    str(ROOT / "tests/c277_p11_sdk.gd"),
                    "--",
                    str(path),
                ],
                env=env,
                capture_output=True,
                timeout=50,
            )
            if r.returncode or not Path(str(path) + ".out").exists():
                raise RuntimeError(r.stderr.decode(errors="replace")[:450].replace(user["token"], "***"))
            results = json.loads(Path(str(path) + ".out").read_text())
        require(
            len(committed) == 2 and results[0] == results[2] == {"lost": True}, ("drop", len(committed))
        )
        for actual, again in zip(committed, results[1::2]):
            require(
                actual.get("success") and again.get("success"), (str(actual)[:120], str(again)[:120])
            )
            require(actual["inventory"] == again["inventory"], "inventory replay")
        require(results[-1].get("duplicate"), "not duplicate")
        return committed
    finally:
        proxy.shutdown()
        proxy.server_close()
        thread.join()


def workload(db, cid, node, urls, key):
    db.execute(SCHEMA.read_text())
    user = provision_virtual_user(1, urls, key)
    uid = user["user_id"]
    items = [dict(item_id="attack_talisman", quantity=4)]
    items.extend(dict(item_id="stone_wood_medium", quantity=i) for i in range(1, 151))
    setup(db, user, 10, "p11", extra_items=items)

    def call(name, **req):
        _, status, result, error = _http_post_json(
            urls[0] + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {**user["ctx_base"], **req},
        )
        require(not error and result.get("success"), (name, status, str(result)[:140]))
        return result

    start = call(
        "start_stage",
        stage_id=STAGE,
        level_id="legend",
        hero_id=user["hero_id"],
        enemy_catalog_version=user["enemy_catalog_ver"],
        combat_items_protocol=1,
        stage_plan_version=1,
        request_id="p11",
    )
    run = start["run_id"]
    committed = sdk(user, urls, key, run)
    call("abandon_run", run_id=run)
    replay = call(
        "settle_combat_items",
        mode="campaign",
        run_id=run,
        close=True,
        current={"attack_talisman": 3},
        events=[dict(seq=1, item_id="attack_talisman", t_ms=1)],
    )
    require(replay.get("duplicate"), "replay after abandon")
    rows = db.execute(
        """select d.operation_id,d.result,r.pouch_key from log_economy.profile_receipt_decoded d
        join log_economy.profile_command_receipt r using(operation_id) join log_economy.resource_operation o
        using(operation_id) where o.source='combat_pouch' order by d.created_at"""
    ).fetchall()
    require(len(rows) == 2 and rows[0][2] and rows[0][2] == rows[1][2], ("pair", len(rows)))
    require([row[1] for row in rows] == committed, "receipt mismatch")
    deltas = db.execute(
        """select l.delta from log_economy.resource_ledger l
        join log_economy.resource_operation o using(operation_id)
        where o.source='combat_pouch' and l.asset_id='attack_talisman' order by l.created_at"""
    ).fetchall()
    require(deltas == [(-1,)], deltas)
    quantities = [
        sum(item["quantity"] for item in response["inventory"] if item["item_id"] == "attack_talisman")
        for response in committed
    ]
    require(quantities == [4, 3], quantities)
    require(
        db.execute(
            "select balance from log_economy.resource_balance where asset_id='attack_talisman'"
        ).fetchone()[0]
        == 3,
        "balance",
    )
    db.execute("alter table log_economy.profile_command_receipt disable trigger pouch_writer")
    for i, row in enumerate(rows):
        db.execute(
            "update log_economy.profile_command_receipt set created_at=now()-interval '9 days' where operation_id=%s",
            (row[0],),
        )
        result = db.execute(
            "select log_economy.prune_profile_command_receipts(now()-interval '7 days',10)"
        ).fetchone()[0]
        require(result["deleted_count"] == 1, result)
        if not i:
            require(
                db.execute(
                    "select result from log_economy.profile_receipt_decoded where operation_id=%s",
                    (rows[1][0],),
                ).fetchone()[0]
                == committed[1],
                "lost close",
            )
            batch, _ = export_ledger(db)
    require(db.execute("select count(*) from log_economy.pouch_base").fetchone()[0] == 0, "leak")
    return dict(
        nodes=2,
        dropped=2,
        inventory=quantities,
        refunded=0,
        ledger=deltas,
        exported=batch["rows"],
        pruned=2,
        bases=0,
    )


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, workload, two_nodes=True),
        REPORT.with_name("C277_P11_SDK.json"),
        "Godot SDK, dropped replies, retry on other node, abandon, replay, prune and export",
    )
