"""A uses the unchanged baseline. Apply migration 366 only to the disposable B cluster."""
from pathlib import Path
from c277_p01_inventory import probe, run_inventory, check

MIGRATION = Path(__file__).resolve().parents[1] / "migrations/366_receipt_compression_source.sql"


def experiment():
    labels = iter("AB")

    def run(db, cid):
        label = next(labels)
        trigger = db.execute(
            """select pg_get_triggerdef(oid),tgenabled from pg_trigger
            where tgrelid='log_economy.profile_command_receipt'::regclass and tgname='pack_receipt_insert'"""
        ).fetchone()
        check(trigger and trigger[1] == "O" and "BEFORE INSERT" in trigger[0], trigger)
        if label == "B":
            db.execute(MIGRATION.read_text(encoding="utf8"))
            check(
                db.execute("select count(*) from log_economy.receipt_compression_source").fetchone()[0]
                == 0,
                "unsafe defaults",
            )
            db.execute("insert into log_economy.receipt_compression_source values('use_consumable')")
        result = probe(db, cid)
        result["trigger"] = trigger
        result["receipt_counts"] = db.execute(
            """select count(*),count(result),count(packed_result),
            count(*) filter(where num_nonnulls(result,packed_result)<>1) from log_economy.profile_command_receipt"""
        ).fetchone()
        total, plain, packed, invalid = result["receipt_counts"]
        check(total == 600 and plain + packed == 600 and invalid == 0, result["receipt_counts"])
        check(packed > 0 if label == "B" else packed == 0, "unexpected codec")
        if label == "B":
            db.execute(
                "delete from log_economy.receipt_compression_source where source='use_consumable'"
            )
            result["readable_after_disable"] = db.execute(
                """select count(*) from log_economy.resource_operation o
                where source='use_consumable' and log_economy.profile_command_result(user_id,scope,source,ref_id,
                    '{"item_id":"bag"}') is not null"""
            ).fetchone()[0]
            check(result["readable_after_disable"] == 600, result["readable_after_disable"])
        return result

    run_inventory(run, "C277_P02_CONSUMABLE.json")


if __name__ == "__main__":
    experiment()
