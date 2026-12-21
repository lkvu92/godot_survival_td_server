"""Pre-register approved immutable packs using separate staging and target connections."""
import argparse
import json
import os
import re
import psycopg


def load(db, digests):
    if not digests or len(digests) > 32 or any(not re.fullmatch("[0-9a-f]{64}", x) for x in digests):
        raise ValueError("expected 1..32 approved SHA-256 values")
    rows = db.execute(
        """select pack_sha256,pack::text from log_economy.snapshot_pack_catalog
        where pack_sha256=any(%s::text[]) and pack_sha256=encode(sha256(convert_to(pack::text,'UTF8')),'hex')
        order by pack_sha256""",
        (digests,),
    ).fetchall()
    if len(rows) != len(set(digests)):
        raise ValueError("missing or inconsistent source pack")
    return rows


def publish(db, packs):
    with db.transaction():
        db.execute("set local lock_timeout='2s'; set local statement_timeout='10s'")
        for digest, document in packs:
            actual = db.execute(
                "select log_economy.register_snapshot_pack_catalog(%s::jsonb)", (document,)
            ).fetchone()[0]
            if actual != digest:
                raise ValueError("target digest mismatch")
        if load(db, [k for k, _ in packs]) != packs:
            raise ValueError("target readback mismatch")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("digests", nargs="+")
    p.add_argument("--apply", action="store_true")
    a = p.parse_args()
    with psycopg.connect(os.environ["C277_PACK_SOURCE_DSN"], connect_timeout=5) as source:
        source.read_only = True
        packs = load(source, a.digests)
    if a.apply:
        with psycopg.connect(os.environ["C277_PACK_TARGET_DSN"], connect_timeout=5) as target:
            publish(target, packs)
    print(json.dumps(dict(applied=a.apply, count=len(packs))))
