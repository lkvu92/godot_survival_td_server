"""Controlled cache miss and transaction crossover on one isolated PostgreSQL clone."""
from c277_p33_rpc import workload, MIGRATION
from c277_p382 import bench, instrument


def run(db, cid, seed):
    db.execute(MIGRATION.read_text(encoding="utf8"))
    samples = {}

    def cold(path):
        from shutil import copyfile

        bundle = path / "original.js"
        copyfile(path / "build/index.js", bundle)
        instrument(path, bundle)
        for name in ("build/index.js", "modules/build/index.js"):
            out = path / name
            src = out.read_text(encoding="utf8")
            marker = "var out=JSON.parse(original_p37"
            assert src.count(marker) == 1
            src = src.replace(
                marker,
                """if (String(JSON.parse(payload).request_id).indexOf('warm_')===0)
                    _C277_CATALOG_MAP.delete('current');
                var out=JSON.parse(original_p37""",
            )
            out.write_text(src, encoding="utf8")

    result = bench.probe(db, cid, seed, lambda *args: workload(*args, measurements=samples), False, cold)
    result["starts"] = samples
    return result


if __name__ == "__main__":
    seed = bench.catalog()
    bench.main(
        lambda db, cid: run(db, cid, seed),
        bench.REPORT.with_name("C277_P382_COMMIT.json"),
        "Six forced catalog misses and 60 Legend starts with transaction-local mode verified by trigger",
        ("postgres", "-c", "autovacuum=off", "-c", "wal_compression=lz4"),
        labels=("A",),
    )
