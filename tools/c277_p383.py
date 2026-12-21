"""P3.8.3 synchronized Legend starts on two disposable Nakama nodes."""
import argparse, hashlib, json, threading, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from c277_p382 import bench, instrument
from c277_p01_daily import STAGE, provision_virtual_user, setup, _http_post_json, require


def profile(path, bundle):
    instrument(path, bundle)
    for name in ("build/index.js", "modules/build/index.js"):
        file = path / name
        src = file.read_text(encoding="utf8")
        for marker, code in [
            (
                "var out=JSON.parse(original_p37",
                """if (String(JSON.parse(payload).request_id).startsWith("cold_")) _C277_CATALOG_MAP.delete("current");
            var out=JSON.parse(original_p37""",
            ),
            (
                "const rawBundle = parseJsonb(rows[0].bundle);",
                """const beforeParse=Date.now();
            const rawBundle = parseJsonb(rows[0].bundle);
            if(p37State())p37State().decode=Date.now()-beforeParse;""",
            ),
            (
                "finally{if(sql.indexOf('log_economy.start_profile_session')",
                """finally{if(sql===C277_CATALOG_STAMP_SQL)p37Times.loadSQL=Date.now()-t;
            if(sql.indexOf('log_economy.start_profile_session')""",
            ),
        ]:
            if src.count(marker) != 1:
                raise ValueError(marker)
            src = src.replace(marker, code)
        file.write_text(src, encoding="utf8")


def statement(bundle):
    return (
        bundle.read_text(encoding="utf8")
        .split("const C277_CATALOG_STAMP_SQL = `", 1)[1]
        .split("`;", 1)[0]
    )


def compare(db, bundles):
    rows = []
    for bundle in bundles:
        stmt = statement(bundle).replace("$1", "%s")
        stamp, body, *groups = db.execute(stmt, ("",) * stmt.count("%s")).fetchone()
        assert stamp and db.execute(stmt, (stamp,) * stmt.count("%s")).fetchone() == (
            stamp,
            None,
            *([None] * len(groups)),
        )
        decoded = json.loads(body)
        if groups:
            skills, features, *atlas = groups
            if atlas and atlas[0] != "null":
                progression = next(
                    r["value"] for r in decoded["game_config"] if r["key"] == "progression"
                )
                progression["enemy_framework"]["skill_atlas"] = {
                    k: json.loads(v) for k, v in json.loads(atlas[0]).items()
                }
            decoded["game_skills"] = json.loads(skills)
            decoded["game_content_configs"].extend(json.loads(features))
        decoded["game_content_configs"] = sorted(
            (r for r in decoded["game_content_configs"] if r["active"]), key=lambda r: r["id"]
        )
        rows.append((stamp, decoded, len(body.encode()) + sum(len(group.encode()) for group in groups)))
    # Only the version projection is consumed by c277BuildCatalog.
    for _, body, _ in rows:
        # Only the progression row is consumed by c277BuildCatalog.
        body["game_config"] = [row for row in body["game_config"] if row["key"]=="progression"]
        body["enemy_catalog_state"] = [{"version": r["version"]} for r in body["enemy_catalog_state"]]
    assert rows[0][:2] == rows[1][:2]
    return [r[2] for r in rows]


def stats(db):
    return db.execute(
        """select left(regexp_replace(query,'\\s+',' ','g'),110),calls,round(mean_exec_time::numeric,2)::float,
      round(total_exec_time::numeric,2)::float,wal_bytes::bigint,shared_blks_read
      from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database())
      and (not toplevel or query ilike 'SELECT log_economy.start_profile_session%')
      order by total_exec_time desc limit 22"""
    ).fetchall()


def workload(db, cid, node, urls, key, bundles, monitor=None):
    sizes = compare(db, bundles)
    users = [provision_virtual_user(i, urls, key) for i in range(1, 9)]
    for i, user in enumerate(users):
        setup(db, user, 30, f"p383_setup_{i}")

    def rpc(i, name, params):
        u = users[i]
        lat, status, data, err = _http_post_json(
            urls[i % 2] + "/v2/rpc/" + name + "?unwrap",
            {"Authorization": "Bearer " + u["token"]},
            {**u["ctx_base"], **params},
            timeout_s=20,
        )
        require(not err and status == 200 and data.get("success"), (name, status, data.get("code")))
        return lat, data

    def launch(i, tag, barrier):
        u = users[i]
        req = dict(
            stage_id=STAGE,
            level_id="legend",
            hero_id=u["hero_id"],
            request_id=f"{tag}_{i}",
            combat_items_protocol=1,
            stage_plan_version=1,
        )
        if u["enemy_catalog_ver"] != "0":
            req["enemy_catalog_version"] = u["enemy_catalog_ver"]
        barrier.wait(timeout=10)
        start = time.perf_counter()
        _, result = rpc(i, "start_stage", req)
        return (
            req,
            result["run_id"],
            dict(result["p37"], wall=round(1000 * (time.perf_counter() - start), 2)),
        )

    def finish(i, req, run):
        _, dup = rpc(i, "start_stage", req)
        assert dup["run_id"] == run
        rpc(i, "abandon_run", {"run_id": run})

    records = []
    if monitor:
        monitor()
    with ThreadPoolExecutor(8) as pool:
        for mode in ("cold", "warm"):
            for trial in range(3):
                tag = f"{mode}_{trial}"
                db.execute("select pg_stat_statements_reset()")
                barrier = threading.Barrier(8)
                jobs = [pool.submit(launch, i, tag, barrier) for i in range(8)]
                peak = lock = observed = 0
                waits = {}
                while not all(j.done() for j in jobs):
                    active, waiting, events = db.execute(
                        """select count(*),count(*) filter(where wait_event_type='Lock'),array_agg(wait_event) filter(where wait_event_type='Lock')
                    from pg_stat_activity where usename='ttl_game_runtime' and state='active'
                    and query ilike '%log_economy.start_profile_session%'"""
                    ).fetchone()
                    for event in events or []:
                        waits[event] = waits.get(event, 0) + 1
                    peak = max(peak, active)
                    lock += waiting
                    observed += active
                    time.sleep(0.01)
                results = [job.result() for job in jobs]
                records.append(
                    dict(
                        tag=tag,
                        peak_commits=peak,
                        lock_samples=lock,
                        waits=waits,
                        active_samples=observed,
                        sql=stats(db),
                        times=[r[2] for r in results],
                    )
                )
                finishes = [pool.submit(finish, i, req, run) for i, (req, run, _) in enumerate(results)]
                for f in finishes:
                    f.result()
                print(tag, peak, lock, flush=True)
    if monitor:
        monitor()
    assert (
        db.execute("select count(*) from log_economy.match_session where status='expired'").fetchone()[0]
        == 48
    )
    return dict(sizes=sizes, rounds=records)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for name in ("before", "after", "output"):
        p.add_argument(name, type=Path)
    p.add_argument(
        "--reuse-ab",
        action="store_true",
        help="Same runtime in both clones with migration 369 disabled/enabled",
    )
    args = p.parse_args()
    if args.reuse_ab and args.before.read_bytes() != args.after.read_bytes():
        p.error("reuse comparison requires identical bundles")
    if args.output.exists():
        p.error("choose a new output path")
    bundles = (args.before, args.after)
    seed = bench.catalog()
    sources = iter(zip(bundles, ("off", "on")))

    def paired(db, cid):
        db.execute("create extension if not exists pg_stat_statements")
        bundle, mode = next(sources)
        if args.reuse_ab:
            from c277_p33 import MIGRATION

            db.execute(MIGRATION.read_text(encoding="utf8"))
            db.execute(f"alter database nakama set c277.reuse_snapshot_catalog='{mode}'")
            db.execute(
                """create table public.p383_modes (mode text);
            create function public.p383_capture() returns trigger language plpgsql as $$
            begin
             insert into public.p383_modes values(current_setting('c277.reuse_snapshot_catalog',true));
             return new;
            end $$;
            create trigger p383_capture after insert on log_economy.match_session
            for each row execute function public.p383_capture()"""
            )
        r = bench.probe(
            db, cid, seed, lambda *a: workload(*a, bundles), True, lambda path: profile(path, bundle)
        )
        if args.reuse_ab:
            modes = db.execute("select mode,count(*) from public.p383_modes group by mode").fetchall()
            assert modes == [(mode, 48)], modes
            r["verified_modes"] = modes
        r["bundle_sha256"] = hashlib.sha256(bundle.read_bytes()).hexdigest()
        return r

    bench.main(
        paired,
        args.output,
        "8 simultaneous Legend starts, replay and abandon, two nodes",
        (
            "postgres",
            "-c",
            "shared_preload_libraries=pg_stat_statements",
            "-c",
            "pg_stat_statements.track=all",
            "-c",
            "wal_compression=lz4",
        ),
        labels=("before", "after"),
    )
