"""Paired block backups on a disposable cluster. All sizes in bytes."""
import json
import time
from c277_p310_cycle import live, inventory, transfer, bench, configure, mock_seed, OUT

OUT = OUT.with_name("C277_P313_PAIRS.json")


def measure(db, cid, node, url, key, s3):
    q = db.execute
    for attempt in range(4):
        try:
            user = bench.provision_virtual_user(1, [url], key)
            break
        except RuntimeError as exc:
            if "HTTP_503" not in str(exc) or attempt == 3:
                raise
            time.sleep(1)
    bench.setup(db, user, 60, "p313_seed")
    bench.play(db, url, user, "warm_0_1", [])
    rows, previous, sessions = [], 0, 1
    check = live.CHECK + """,
        (select md5(string_agg(to_jsonb(b)::text,',' order by to_jsonb(b)::text)) from log_economy.resource_balance b),
        (select md5(string_agg(to_jsonb(o)::text,',' order by operation_id)) from log_economy.resource_operation o),
        (select md5(string_agg(to_jsonb(m)::text,',' order by match_id)) from log_economy.match_session m),
        (select md5(string_agg(to_jsonb(w)::text,',' order by match_id)) from log_economy.campaign_wave_observation w)"""
    state = check.replace("(select count(*) from p37_marker)", "1")

    def backup(kind):
        job = live.backup(cid, kind)
        chain = json.loads(live.shell(cid, "back --output=json info"))[0]["backup"]
        files = inventory(cid)
        return dict(**job, label=chain[-1]["label"], chain=len(chain),
                    metadata=sum(v[1] for k,v in files.items() if "manifest" in k or ".info" in k or "/backup.history/" in k),
                    wal_repo=sum(v[1] for k,v in files.items() if k.startswith("archive/")),
                    repo=sum(v[1] for v in files.values())), files

    for age in (30,90,180,365):
        live.fixtures(db, age-previous-1, end_offset=367-age, expected_sessions=sessions)
        sessions += (age-previous-1)*100
        base, old = backup("full")
        start = q("select pg_current_wal_insert_lsn()::text").fetchone()[0]
        live.fixtures(db, 1, end_offset=366-age, expected_sessions=sessions)
        events = []
        for i in range(6):
            bench.play(db,url,user,f"age_{age}_{i}",events)
        sessions += 106
        if sum(k=="settlement_retry" for k,_ in events)!=6:
            raise RuntimeError("missing replay")
        end = q("select pg_current_wal_insert_lsn()::text").fetchone()[0]
        q("select pg_switch_wal()")
        wal = q("""select sum(record_length)::bigint,sum(fpi_length)::bigint,
            count(*) filter(where block_ref is not null)
            from pg_get_wal_records_info(%s,%s)""",(start,end)).fetchone()
        blocks = q("""select count(distinct (reltablespace,reldatabase,relfilenode,relforknumber,relblocknumber))
            from pg_get_wal_block_info(%s,%s)""",(start,end)).fetchone()[0] if q(
            "select to_regproc('pg_get_wal_block_info') is not null").fetchone()[0] else None
        before = q(state).fetchone()
        size = q("select pg_database_size(current_database())").fetchone()[0]
        inc, mid = backup("incr")
        full, new = backup("full")
        if before != q(state).fetchone() or before[0]!=sessions:
            raise RuntimeError("paired state changed")
        def replaced(a,b):
            return sum(v[1] for k,v in a.items() if b.get(k)!=v)
        row = dict(age=age,db=size,sessions=sessions,base=base,incr=inc,full=full,
                   ratio=inc["bytes"]/full["bytes"],wal_records_bytes=wal[0],fpi_bytes=wal[1],
                   records_with_blocks=wal[2],unique_blocks=blocks,
                   replaced_on_incr=replaced(old,mid),replaced_on_full=replaced(mid,new),
                   incr_repo_growth_ex_wal=inc["repo"]-base["repo"]-inc["wal_repo"]+base["wal_repo"])
        rows.append(row)
        print(age, size, inc["bytes"],full["bytes"],blocks,flush=True)
        OUT.with_suffix(".pending.json").write_text(json.dumps(rows,indent=2))
        previous = age

    original = live.BACK
    dr = {}
    def mirror(container):
        dr["download_bytes"] = transfer(container,s3)
        live.BACK = original.replace("/tmp/p37.conf","/tmp/dr.conf")
    try:
        dr.update(live.recover(db,cid,mirror,inc["label"],check))
    finally:
        live.BACK = original
    archiver = q("select archived_count,failed_count from pg_stat_archiver").fetchone()
    if not archiver[0] or archiver[1]:
        raise RuntimeError("archive errors")
    return dict(rows=rows,dr=dr,restore_label=inc["label"],archiver=archiver)


if __name__=="__main__":
    if OUT.exists():
        raise FileExistsError(OUT)
    bench.EXTENDED=True
    seed=mock_seed()
    with live.store() as (s3,sid):
        def run(db,cid):
            live.init(cid,True)
            live.shell(cid,"sed -i '/^repo1-block=y/a repo1-retention-history=0' /tmp/p37.conf")
            return live.probe(db,cid,seed,lambda *a:measure(*a,s3),
                instrument=lambda path:configure(db,path,raw=True),prewarm_stage=bench.STAGE,pooled=True)
        live.main(run,OUT,"P3.13 paired block backup and incremental PITR",live.ARGS,("A",))
    OUT.with_suffix(".pending.json").unlink()
