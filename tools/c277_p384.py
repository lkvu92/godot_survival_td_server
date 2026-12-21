"""P3.8.4 isolated A/B, pre-registering the immutable roadmap before node startup."""
import argparse, hashlib, json
from pathlib import Path
from c277_p383 import bench, profile, workload, STAGE

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "migrations/370_compact_match_pack.sql"
ROADMAP = ROOT / "deployment/log-worker/p384-prewarm-roadmap.sql"


def trace(path, bundle):
    profile(path, bundle)
    for name in ("build/index.js", "modules/build/index.js"):
        file = path / name
        src = file.read_text(encoding="utf8")
        marker = "const warmStarted = Date.now();"
        if marker in src:
            src = src.replace(marker, marker + '\n  _C277_CATALOG_MAP.set("init_seen",true);')
            src = src.replace(
                "p37Times.server=Date.now()-t;",
                'p37Times.initSeen=_C277_CATALOG_MAP.has("init_seen")?1:0; p37Times.server=Date.now()-t;',
            )
        if "const shared = c277BootCatalog(nk, hint);" in src:
            src = src.replace(
                "const shared = c277BootCatalog(nk, hint);",
                "const shared = c277BootCatalog(nk, hint); if(p37State()) p37State().sharedHit=shared?1:0;",
            )
        file.write_text(src, encoding="utf8")


def check(db, cid, node, urls, key, bundles, candidate, monitor=None):
    init = []
    if candidate:
        network = json.loads(
            bench.docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", node)
        )
        ids = json.loads(bench.docker("network", "inspect", next(iter(network))))[0]["Containers"]
        for peer in ids:
            if not peer.startswith(cid):
                log = bench.docker("logs", peer).decode(errors="replace")
                init.append("C277_INIT_CATALOG_READY" in log and "stage=true" in log)
    result = workload(db, cid, node, urls, key, bundles, monitor)
    result["init"] = init
    result["refs"] = db.execute(
        """select count(*),count(pack_sha256),count(roadmap_sha256),
      count(distinct roadmap_sha256),(select count(*) from log_economy.roadmap_catalog)
      from log_economy.match_session"""
    ).fetchone()
    assert result["refs"] == (48, 48, 48, 1, 1), result["refs"]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ("before", "after", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("choose a new report path")
    bundles = (args.before, args.after)
    seed = bench.catalog()
    variants = iter(enumerate(bundles))

    def paired(db, cid):
        db.execute("create extension if not exists pg_stat_statements")
        candidate, bundle = next(variants)

        def configure(path):
            if candidate:
                for script in (PACK, PACK, ROADMAP, ROADMAP):
                    db.execute(script.read_text(encoding="utf8"))
                assert db.execute("select count(*) from log_economy.roadmap_catalog").fetchone() == (1,)
            trace(path, bundle)

        r = bench.probe(
            db,
            cid,
            seed,
            lambda *a: check(*a, bundles, candidate),
            True,
            configure,
            prewarm_stage=STAGE if candidate else None,
        )
        r["bundle_sha256"] = hashlib.sha256(bundle.read_bytes()).hexdigest()
        return r

    bench.main(
        paired,
        args.output,
        "Two nodes, 8 concurrent starts and retries, catalog split, roadmap prewarm, compact pack trigger",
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
