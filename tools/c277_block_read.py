"""Read amplification and rejection of corrupted or misdirected blocks on a disposable DB."""
import math, statistics, time
import psycopg
from c277_p01_sql import cpu_us


def measure(db, cid, table, pk, data, native=False):
    q = db.execute
    if native:
        q(
            """create or replace function pg_temp.checked_text(raw text,digest bytea,expected text)
        returns jsonb language plpgsql as $$
        declare item jsonb;
        begin
          if raw is null or sha256(convert_to(raw,'UTF8')) is distinct from digest then
             raise exception 'C277_BAD_BLOCK';
          end if;
          item:=raw::jsonb;
          if (item->>0) is distinct from expected or item->1 is null then
             raise exception 'C277_BAD_MEMBER';
          end if;
          return item->1;
        end $$"""
        )
        if native == "keyed":
            q(
                """create or replace function pg_temp.checked_keyed(raw text,digest bytea,expected text)
            returns text language plpgsql as $$
            begin
              if raw is null or digest is null or sha256(convert_to(to_jsonb(expected)::text||':'||raw,'UTF8')) is distinct from digest then
                raise exception 'C277_BAD_BLOCK';
              end if;
              return raw;
            end $$"""
            )
        reader = "checked_keyed" if native == "keyed" else "checked_text"
        for val, check, key, reason in [
            ("null", "a.member_hash", f"a.{pk}", "C277_BAD_BLOCK"),
            ("p.body[a.slot+1]", "'x'::bytea", f"a.{pk}", "C277_BAD_BLOCK"),
            ("p.body[0]", "a.member_hash", f"a.{pk}", "C277_BAD_BLOCK"),
            ("p.body[a.slot+1]", "a.member_hash", "'wrong'", "C277_BAD_MEMBER"),
        ]:
            try:
                with db.transaction():
                    q(
                        f"select pg_temp.{reader}({val},{check},{key}::text) from refs a join payload p using(bid) limit 1"
                    )
                raise AssertionError("accepted bad member")
            except psycopg.errors.RaiseException as exc:
                assert exc.diag.message_primary == ("C277_BAD_BLOCK" if native == "keyed" else reason)
        q("analyze refs;analyze payload")
        old = f"select ({data})::text from {table} r where r.{pk}=%s"
        new = f"select pg_temp.{reader}(p.body[a.slot+1],a.member_hash,a.{pk}::text)::text from refs a left join payload p using(bid) where a.{pk}=%s"
    else:
        q(
            """create or replace function pg_temp.checked_member(cipher bytea,digest bytea,slot int,expected text)
        returns jsonb language plpgsql as $$
        declare raw text; item jsonb;
        begin
          raw:=public.pgp_sym_decrypt(cipher,'c277-block-v1');
          if raw is null or sha256(convert_to(raw,'UTF8')) is distinct from digest then
             raise exception 'C277_BAD_BLOCK';
          end if;
          item:=raw::jsonb->slot;
          if slot<0 or (item->>0) is distinct from expected or (item->1) is null then
             raise exception 'C277_BAD_MEMBER';
          end if;
          return item->1;
        end $$"""
        )
        q("analyze refs;analyze payload")
        for bad, reason in [
            ("null::bytea,p.digest,a.slot", "C277_BAD_BLOCK"),
            ("p.body,'x'::bytea,a.slot", "C277_BAD_BLOCK"),
            ("p.body,p.digest,32767", "C277_BAD_MEMBER"),
            ("p.body,p.digest,-1", "C277_BAD_MEMBER"),
        ]:
            try:
                with db.transaction():
                    q(
                        f"select pg_temp.checked_member({bad},a.{pk}::text) from refs a join payload p using(bid) limit 1"
                    )
                raise AssertionError("accepted bad row")
            except psycopg.errors.RaiseException as exc:
                assert exc.diag.message_primary == reason
        old = f"select ({data})::text from {table} r where r.{pk}=%s"
        new = f"""select pg_temp.checked_member(p.body,p.digest,a.slot,a.{pk}::text)::text
          from refs a left join payload p using(bid) where a.{pk}=%s"""
    ids = q("select id from src order by id").fetchall()
    for key in ids:
        assert q(old, key).fetchone() == q(new, key).fetchone()
    result = []
    for trial in range(3):
        pair = {}
        for name, statement in [("inline", old), ("batch", new)][:: 1 if trial % 2 == 0 else -1]:
            timings = []
            cpu = cpu_us(cid)
            for i in range(240):
                start = time.perf_counter()
                assert q(statement, ids[i % len(ids)]).fetchone()[0]
                timings.append((time.perf_counter() - start) * 1000)
            gross = cpu_us(cid) - cpu
            idle = cpu_us(cid)
            time.sleep(sum(timings) / 1000)
            background = cpu_us(cid) - idle
            pair[name] = dict(
                n=len(timings),
                cpu_us=gross,
                idle_cpu_us=background,
                net_cpu_us=gross - background,
                p50=statistics.median(timings),
                p95=sorted(timings)[math.ceil(0.95 * len(timings)) - 1],
                p99=sorted(timings)[math.ceil(0.99 * len(timings)) - 1],
            )
        result.append(pair)
    return dict(verified=len(ids), faults=4, trials=result)
