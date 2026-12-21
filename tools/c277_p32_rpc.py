"""Two real Nakama nodes. A trigger observes INSERT before any later UPDATE can fill the hash."""
from c277_p01_rpc import main, probe, REPORT, catalog
from c277_p02_race import race
from c277_p32 import ROOT


def verify(db, cid, seed):
    q = db.execute
    q((ROOT / "migrations/368_profile_operation_insert_hash.sql").read_text())
    assert q("select current_setting('c277.insert_command_hash',true)").fetchone()[0] is None
    q(
        """alter database nakama set c277.insert_command_hash='on';
    create function public.p32_assert_hash() returns trigger language plpgsql as $$
    begin
      if new.source='use_consumable' and new.command_hash is null then
         raise exception 'HASH_MISSING_ON_INSERT';
      end if;
      return new;
    end $$;
    create trigger p32_check before insert on log_economy.resource_operation
    for each row execute function public.p32_assert_hash()"""
    )
    result = probe(db, cid, seed, race, two_nodes=True)
    q("alter database nakama reset c277.insert_command_hash")
    return result


if __name__ == "__main__":
    seed = catalog()
    main(
        lambda db, cid: verify(db, cid, seed),
        REPORT.with_name("C277_P32_RPC.json"),
        "Before-insert check, concurrent spend, historical replay, conflicts, export, hold and prune",
    )
