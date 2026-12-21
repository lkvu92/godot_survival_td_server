"""P3.8.5 isolated A/B, pre-registering the snapshot packs before node startup."""
import argparse, hashlib
from pathlib import Path
from c277_p383 import bench, STAGE

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "migrations/370_compact_match_pack.sql"
ROADMAP = ROOT / "deployment/log-worker/p384-prewarm-roadmap.sql"


from c277_p384 import trace as previous_trace, check
from c277_pack_prewarm import load, publish


def trace(path, bundle):
    previous_trace(path, bundle)
    for name in ("build/index.js", "modules/build/index.js"):
        file = path / name
        s = file.read_text(encoding="utf8")
        marker = "if (economyCampaignJsonbSize(snapshot2)" if "if (economyCampaignJsonbSize(snapshot2)" in s else "if (c277SnapshotSize(snapshot2,"
        if "const snapshotBytes =" in s:
            marker = "const snapshotBytes ="
        if marker in s:
            pos = s.index(marker)
            end = s.index(";", pos) + 1
            s = s[:pos] + "const sizeStart=Date.now();" + s[pos:end] + "if(p37State())p37State().snapshotSizeMs=Date.now()-sizeStart;" + s[end:]
        start = s.index("function economyCampaignSnapshot(")
        end = s.index("return snapshot2;", start)
        section = s[start:end]
        for marker, code in [
            ("const cachedCat = nk.__c277Catalog;", "const measureStart=Date.now();"),
            ("if (!sw) {", "const stat=p37State()||{};stat.waveHit=sw?1:0;stat.sameCatalog=cachedCat===_C277_CATALOG_MAP.get('current')?1:0;stat.catalogAccess=Date.now()-measureStart;"),
            ("const selectedEq =", "const waveEnd=Date.now();stat.waveMs=waveEnd-measureStart;"),
            ("if (!hs) {", "stat.heroHit=hs?1:0;"),
            ("const profVal =", "const heroEnd=Date.now();stat.heroMs=heroEnd-waveEnd;"),
            ("const lawInputs =", "const lawStart=Date.now();stat.playerMs=lawStart-heroEnd;"),
            ("const waveInputs2 =", "stat.lawMs=Date.now()-lawStart;"),
        ]:
            if section.count(marker) != 1:
                raise ValueError(marker)
            section = section.replace(marker, code + marker)
        s = s[:start] + section + s[end:]
        for marker, replacement in [
            (
                "return nativeNk.storageRead(rows);",
                "var begin=Date.now(); try{return nativeNk.storageRead(rows);}finally{p37Times.storageMs+=Date.now()-begin;}",
            ),
            ("readCalls:0,sqlCalls:0", "storageMs:0,sqlMs:0,readCalls:0,sqlCalls:0"),
            (
                "finally{if(sql===C277_CATALOG_STAMP_SQL)",
                "finally{p37Times.sqlMs+=Date.now()-t;if(sql===C277_CATALOG_STAMP_SQL)",
            ),
        ]:
            assert s.count(marker) == 1, marker
            s = s.replace(marker, replacement)
        file.write_text(s, encoding="utf8")


def measure(db, cid, node, urls, key, bundles):
    import json, re, subprocess, time
    from c277_p01_sql import cpu_us
    network = json.loads(bench.docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", node))
    ids = json.loads(bench.docker("network", "inspect", next(iter(network))))[0]["Containers"]
    peers = sorted(i for i in ids if not i.startswith(cid))
    assert len(peers) == 2
    samples = []

    def monitor():
        gc = []
        for peer in peers:
            logs = subprocess.check_output(["docker", "logs", peer], stderr=subprocess.STDOUT)
            events = re.findall(rb"(?m)^gc (\d+) @[^:]+: ([0-9.]+)\+[0-9.]+\+([0-9.]+) ms clock", logs)
            if not events:
                raise RuntimeError("missing Go GC trace")
            gc.append((int(events[-1][0]), sum(float(a)+float(b) for _, a, b in events)))
        samples.append((time.monotonic(),[cpu_us(i) for i in [cid]+peers],gc))

    result = check(db, cid, node, urls, key, bundles, False, monitor)
    a,b = samples
    result["resources"] = dict(seconds=b[0]-a[0],
        cpu_seconds_pg_nk_nk=[(y-x)/1e6 for x,y in zip(a[1],b[1])],
        gc_cycles=[y[0]-x[0] for x,y in zip(a[2],b[2])],
        gc_pause_ms=[y[1]-x[1] for x,y in zip(a[2],b[2])])
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ("before", "after", "output"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--cards", action="store_true")
    parser.add_argument("--runtime-only", action="store_true")
    parser.add_argument("--resources", action="store_true")
    parser.add_argument("--p392", action="store_true", help="Compare command migration and runtime with equal preload")
    parser.add_argument("--p393",action="store_true",help="P392/393 comparison under 2 CPU quota per node")
    args = parser.parse_args()
    if args.p393:
        args.p392 = args.resources = True
    if args.p392 and (args.cards or args.runtime_only):
        parser.error("--p392 uses the same card and roadmap preparation on both sides")
    if args.cards and args.runtime_only:
        parser.error("runtime comparison requires identical DB preparation")
    if args.output.exists():
        parser.error("choose a new report path")
    bundles = (args.before, args.after)
    seed = bench.catalog()
    packs = []
    variants = iter(enumerate(bundles))

    def paired(db, cid):
        db.execute("create extension if not exists pg_stat_statements")
        candidate, bundle = next(variants)

        def configure(path):
            for script in (PACK, ROADMAP):
                db.execute(script.read_text(encoding="utf8"))
            assert db.execute("select count(*) from log_economy.roadmap_catalog").fetchone() == (1,)
            if args.p392:
                db.execute((ROOT / "deployment/log-worker/p385-prewarm-cards.sql").read_text(encoding="utf8"))
                if candidate or args.p393:
                    db.execute((ROOT / "migrations/371_start_command_returning.sql").read_text(encoding="utf8"))
            elif candidate and not args.runtime_only:
                publish(db, packs)
                publish(db, packs)
                if args.cards:
                    sql = (ROOT / "deployment/log-worker/p385-prewarm-cards.sql").read_text(
                        encoding="utf8"
                    )
                    db.execute(sql)
                    db.execute(sql)
                    assert db.execute(
                        "select count(*) from log_economy.checkpoint_card_catalog"
                    ).fetchone() == (1,)
            trace(path, bundle)

        r = bench.probe(
            db,
            cid,
            seed,
            lambda *a: measure(*a, bundles) if args.resources else check(*a, bundles, True),
            True,
            configure,
            prewarm_stage=STAGE, gc_trace=args.resources,cpu_limit=2 if args.p393 else None,
        )
        keys = [
            row[0]
            for row in db.execute(
                "select distinct pack_sha256 from log_economy.match_session order by 1"
            )
        ]
        if not candidate:
            packs.extend(load(db, keys))
        assert keys == [k for k, _ in packs]
        r["cards_warmed"] = bool(args.p392 or (candidate and args.cards))
        r["card_refs"] = db.execute(
            """select count(*),count(distinct cards_sha256),
            (select count(*) from log_economy.checkpoint_card_catalog)
            from log_economy.match_checkpoint_policy"""
        ).fetchone()
        r["pack_keys"] = keys
        r["bundle_sha256"] = hashlib.sha256(bundle.read_bytes()).hexdigest()
        return r

    bench.main(
        paired,
        args.output,
        "P393: 2 cores per Nakama, identical migration 371" if args.p393 else "P392: paired start transaction, same cards and roadmap" if args.p392 else "P391: runtime and resource comparison" if args.resources else "P39: identical DB preparation, snapshot timing" if args.runtime_only else "P385: synchronized Legend requests, pack pre-registration and skill decode",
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
