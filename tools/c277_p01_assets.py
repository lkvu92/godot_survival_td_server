"""C277 baseline for mail, upgrades and consumables in a disposable Nakama environment."""
import argparse
import hashlib
import json
import time

from c277_p01_daily import footprint, require, setup
from c277_p01_rpc import catalog, probe, measured_rpc
from c277_p01_sql import main, REPORT
from logging_virtual_user_sim import provision_virtual_user, _http_post_json


def workload(db, cid, node, url, key):
    user = provision_virtual_user(1, [url], key)
    setup(db, user, 10, "probe_assets")
    uid = user["user_id"]
    base = user["ctx_base"]
    prefix = base["server_id"] + ":g" + str(base["generation"]) + ":"
    measured = measured_rpc(db, cid, node, url, user)

    def rpc(name, params):
        if measure and sample:
            metrics, body = measured(name, params)
            windows.append(metrics)
            return metrics["ms"], body
        ms, status, body, err = _http_post_json(
            url + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"},
            {**base, **params},
            timeout_s=5,
        )
        require(
            not err
            and isinstance(body, dict)
            and (body.get("attempted") if name == "upgrade_element" else body.get("success")),
            (name, status, err, str(body)[:160]),
        )
        return ms, body

    def state():
        return db.execute(
            """select (select count(*) from log_economy.resource_operation),
            (select count(*) from log_economy.resource_ledger),
            (select sum(pg_column_size(r)) from log_economy.profile_command_receipt r),
            (select md5(string_agg(value::text,',' order by collection,key)) from storage where user_id=%s
              and collection in ('player_profiles','player_inventory','player_mail')),
            (select count(*) from storage where user_id=%s and collection='player_mail' and value->>'claimed_at_ms' is not null)""",
            (uid, uid),
        ).fetchone()

    def seed(trial):
        ids = []
        mats = db.execute(
            """select distinct item->>'item_id' from game_spirit_root_levels
            cross join lateral jsonb_array_elements(materials) item where root_id='wood' and level<=16 order by 1"""
        ).fetchall()
        for index in range(6):
            source = f"probe_{trial}_{index}"
            ident = "m_" + hashlib.sha256(source.encode()).hexdigest()[:48]
            items = [
                dict(type="resource", id="gold", amount=1000000),
                dict(type="item", id="gold_talisman", amount=5),
            ]
            if not index:
                items.extend(dict(type="item", id=k, amount=500) for k, in mats)
            mail = dict(
                id=ident,
                category="system",
                source_type="system",
                source_id=source,
                title="Fixture",
                sender_name="Probe",
                body="P0.1",
                attachments=items,
                created_at_ms=int(time.time() * 1000),
                expires_at_ms=None,
                purge_at_ms=None,
                read_at_ms=None,
                claimed_at_ms=None,
                deleted_at_ms=None,
                version=1,
                weekly=None,
            )
            for collection, value in [
                ("player_mail", mail),
                ("player_mail_deliveries", dict(source_id=source)),
            ]:
                db.execute(
                    "insert into storage values(%s,%s,%s,%s,'v1',0,0,now(),now())",
                    (collection, prefix + ident, uid, json.dumps(value)),
                )
            ids.append(ident)
        return ids

    results = []
    for trial in range(3):
        ids = seed(trial)
        db.execute("checkpoint")
        opening = footprint(db)
        measures = []
        sampled = set()
        for name, args in (
            [("mail_claim", dict(id=ids[0])), ("mail_claim_all", {})]
            + [
                (
                    "use_consumable",
                    dict(request_id=f"bag_{trial}_{i}", item_id="gold_talisman", quantity=1),
                )
                for i in range(20)
            ]
            + [
                ("upgrade_element", dict(request_id=f"root_{trial}_{i}", element="wood"))
                for i in range(5)
            ]
        ):
            sample = name not in sampled
            sampled.add(name)
            windows = []
            before = state()
            elapsed, body = rpc(name, args)
            pages = [args]
            if name == "mail_claim_all":
                while body.get("has_more"):
                    page = dict(cursor=body["next_cursor"])
                    require(page not in pages and len(pages) < 10, "mail cursor loop")
                    pages.append(page)
                    duration, body = rpc(name, page)
                    elapsed += duration
            paid = state()
            retry, again = rpc(name, args)
            for page in pages[1:]:
                duration, _ = rpc(name, page)
                retry += duration
            require(state() == paid, (name, "duplicate mutation"))
            expected = 5 if name == "mail_claim_all" else 1
            require(paid[0] - before[0] == expected and paid[1] > before[1], (name, before, paid))
            if name.startswith("mail"):
                require(paid[4] - before[4] == expected, (name, paid[4]))
            else:
                require(
                    body == again,
                    (name, "different JSON", sorted(k for k in body if body[k] != again.get(k))),
                )
            measures.append(
                dict(
                    rpc=name,
                    windows=windows,
                    pages=len(pages),
                    ms=elapsed,
                    replay_ms=retry,
                    operations=expected,
                    ledger=paid[1] - before[1],
                    receipt_bytes=(paid[2] or 0) - (before[2] or 0),
                )
            )
        closing = footprint(db)
        sizes = {
            name: [a - b for a, b in zip(vals, opening.get(name, [0] * 4))]
            for name, vals in closing.items()
        }
        results.append(dict(measures=measures, sizes=sizes))
        print("trial", trial, "PASS", flush=True)
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--measure", action="store_true")
    measure = parser.parse_args().measure
    seed = catalog()
    main(
        lambda db, cid: probe(db, cid, seed, workload),
        REPORT.with_name("C277_P01_ASSETS_WAL_FLUSH.json" if measure else "C277_P01_ASSETS.json"),
        "Single and bulk mail, 20 consumables, 5 element upgrades with retry per trial",
        (
            "postgres",
            "-c",
            "wal_compression=lz4",
            "-c",
            "checkpoint_timeout=900",
            "-c",
            "autovacuum=off",
        ),
    )
