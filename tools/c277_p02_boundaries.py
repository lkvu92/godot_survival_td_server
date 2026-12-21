"""Exercise the installed trigger, including exact cutoff and non-beneficial inputs."""
import json
import random
import string
from c277_p01_sql import main, REPORT
from c277_p02_consumable import MIGRATION
from c277_p01_inventory import check


def boundaries(db, cid):
    db.execute(MIGRATION.read_text(encoding="utf8"))
    db.execute(MIGRATION.read_text(encoding="utf8"))
    db.execute("insert into log_economy.receipt_compression_source values('use_consumable')")
    rng = random.Random(277)
    overhead = db.execute("""select pg_column_size(jsonb_build_object('text',''::text))""").fetchone()[0]
    cases = [
        ("use_consumable", "a" * (1023 - overhead), False),
        ("use_consumable", "a" * (1024 - overhead), True),
        ("use_consumable", "".join(rng.choices(string.printable[:94], k=1024 - overhead)), False),
        ("checkin_claim", "a" * 4000, False),
        ("tower_start", "a" * 4000, True),
        ("unlisted_source", "a" * 4000, False),
    ]
    results = []
    for i, (source, content, expected) in enumerate(cases):
        payload = json.dumps(dict(text=content))
        raw, encoded = db.execute(
            """select pg_column_size(v),octet_length(public.pgp_sym_encrypt(
            v::text,'c277-receipt-v1','compress-algo=2,compress-level=6,s2k-mode=0'))
            from (select %s::jsonb v) a""",
            (payload,),
        ).fetchone()
        key = "probe_" + str(i)
        db.execute(
            """insert into log_economy.resource_operation
            (operation_id,user_id,scope,source,ref_id,request_hash,op_date,result,command_hash)
            values(%s,'00000000-0000-4000-8000-000000000001','legacy',%s,%s,repeat('a',64),current_date,'{}',repeat('a',64))""",
            (key, source, key),
        )
        packed, equal = db.execute(
            """insert into log_economy.profile_command_receipt(operation_id,command_hash,result)
            values(%s,repeat('a',64),%s) returning packed_result is not null,
            coalesce(result,public.pgp_sym_decrypt(packed_result,'c277-receipt-v1')::jsonb)=%s::jsonb""",
            (key, payload, payload),
        ).fetchone()
        check(packed == expected and equal, (source, raw, encoded, packed, expected))
        results.append(dict(source=source, raw=raw, encoded=encoded, packed=packed, json_equal=equal))
    return results


if __name__ == "__main__":
    main(
        boundaries,
        REPORT.with_name("C277_P02_BOUNDARIES.json"),
        "1023, 1024, entropy, policy and legacy sources",
    )
