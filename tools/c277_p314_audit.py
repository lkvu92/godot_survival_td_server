"""P3.14.1 forensic audit: per-relation physical bytes, WAL/FPI, pgBackRest manifest diff & Parquet Zstd."""
from collections import defaultdict
import configparser
import io
import json
from pathlib import Path
import time

import psycopg
from psycopg.rows import dict_row
import pyarrow as pa
import pyarrow.parquet as pq

from c277_p310_cycle import live, inventory, bench, configure, mock_seed
from logging_cold_archive_worker import SCHEMAS, _fetch_rows

ROOT = Path(__file__).resolve().parents[1]
OUT_JSON = ROOT / "docs/reports/C277_P314_AUDIT.json"
OUT_MD = ROOT / "docs/reports/C277_P314_AUDIT.md"

MATCHES_PER_DAY = 40
OPS_PER_DAY = 172
LEDGER_PER_DAY = 280


def init_audit_backrest(cid):
    """Disposable audit-only pgBackRest (cipher=none so backup.manifest is directly inspectable)."""
    live.shell(
        cid,
        """umask 077
mkdir -p /tmp/repo
cat >/tmp/p37.conf <<EOF
[global]
repo1-path=/tmp/repo
repo1-retention-full=2
repo1-retention-history=0
repo1-bundle=y
repo1-block=y
compress-type=zst
start-fast=y
log-level-file=off
log-level-console=warn
lock-path=/tmp/p37lock
archive-timeout=30
[bench]
pg1-path=$PGDATA
pg1-user=nakama
pg1-socket-path=/var/run/postgresql
EOF
back stanza-create
psql -U nakama -v ON_ERROR_STOP=1 -c "alter system set archive_command='pgbackrest --config=/tmp/p37.conf --stanza=bench archive-push %p'"
psql -U nakama -c 'select pg_reload_conf()'
back check""",
    )


def populate_economy_days(db, user_id, scope, start_offset, count_days):
    """Populate realistic multi-table log_economy history strictly on the disposable cluster."""
    if db.info.host != "127.0.0.1":
        raise RuntimeError("refuse non-local audit db")
    if count_days <= 0:
        return
    q = db.execute
    # Ensure UTC weekly partitions exist for all dates in range
    q(
        """SELECT log_economy.ensure_week(((now() AT TIME ZONE 'UTC')::date - d)::date)
           FROM generate_series(%s::int, %s::int) d""",
        (start_offset, start_offset + count_days - 1),
    )
    with db.transaction():
        q("SET LOCAL session_replication_role = replica")
        q(
            """CREATE TEMP TABLE p314_days ON COMMIT DROP AS
               SELECT d AS age_offset,
                      ((now() AT TIME ZONE 'UTC')::date - d)::date AS op_date
               FROM generate_series(%s::int, %s::int) d""",
            (start_offset, start_offset + count_days - 1),
        )
        # 1. Matches, wave observations, checkpoint policies (MATCHES_PER_DAY / day)
        q(
            f"""CREATE TEMP TABLE p314_matches ON COMMIT DROP AS
                SELECT gen_random_uuid() AS id, d.age_offset, d.op_date, n
                FROM p314_days d CROSS JOIN generate_series(1, {MATCHES_PER_DAY}) n"""
        )
        q(
            """INSERT INTO log_economy.match_session
               SELECT (jsonb_populate_record(NULL::log_economy.match_session, to_jsonb(m) ||
                 jsonb_build_object(
                   'match_id', f.id,
                   'request_id', f.id::text,
                   'started_at', f.op_date::timestamptz,
                   'snapshot', jsonb_set(m.snapshot, '{run_id}', to_jsonb(f.id::text)),
                   'expires_at', f.op_date::timestamptz + interval '2 hours',
                   'settled_at', f.op_date::timestamptz + interval '3 minutes'
                 ))).*
               FROM p314_matches f
               CROSS JOIN (SELECT * FROM log_economy.match_session WHERE status='settled' LIMIT 1) m"""
        )
        q(
            """INSERT INTO log_economy.campaign_wave_observation
               SELECT (jsonb_populate_record(NULL::log_economy.campaign_wave_observation, to_jsonb(w) ||
                 jsonb_build_object(
                   'match_id', f.id,
                   'event_id', 'campaign-wave-v1:' || f.id,
                   'observed_at', f.op_date::timestamptz + interval '3 minutes'
                 ))).*
               FROM p314_matches f
               CROSS JOIN (SELECT * FROM log_economy.campaign_wave_observation LIMIT 1) w"""
        )
        if q("SELECT count(*) FROM log_economy.match_checkpoint_policy").fetchone()[0] > 0:
            q(
                """INSERT INTO log_economy.match_checkpoint_policy
                   SELECT (jsonb_populate_record(NULL::log_economy.match_checkpoint_policy, to_jsonb(p) ||
                     jsonb_build_object('match_id', f.id))).*
                   FROM p314_matches f
                   CROSS JOIN (SELECT * FROM log_economy.match_checkpoint_policy LIMIT 1) p"""
            )
        # 2. Operations (OPS_PER_DAY / day)
        q(
            f"""CREATE TEMP TABLE p314_ops ON COMMIT DROP AS
                SELECT 'p314:' || f.age_offset || ':' || f.n || ':' || encode(sha256(convert_to(f.age_offset::text||':'||f.n::text,'UTF8')),'hex') AS op_id,
                       f.age_offset, f.op_date, f.n,
                       encode(sha256(convert_to('req:'||f.age_offset||':'||f.n,'UTF8')),'hex') AS req_hash,
                       encode(sha256(convert_to('cmd:'||f.age_offset||':'||f.n,'UTF8')),'hex') AS cmd_hash
                FROM (
                  SELECT d.age_offset, d.op_date, n
                  FROM p314_days d CROSS JOIN generate_series(1, {OPS_PER_DAY}) n
                ) f"""
        )
        q(
            """INSERT INTO log_economy.resource_operation
                 (operation_id, user_id, scope, source, ref_id, request_hash, op_date, created_at, result, ledger_entry_count, command_hash)
               SELECT o.op_id, %s::uuid, %s,
                      CASE WHEN o.n <= 40 THEN 'match_settle' WHEN o.n <= 80 THEN 'match_start' WHEN o.n <= 120 THEN 'combat_pouch' ELSE 'sweep_transition' END,
                      'ref_' || o.age_offset || '_' || o.n,
                      o.req_hash, o.op_date,
                      o.op_date::timestamptz + (o.n * interval '5 seconds'),
                      jsonb_build_object('ok', true, 'ref', o.n, 'gold', 250 + o.n, 'exp', 1200 + o.n),
                      CASE WHEN o.n <= 140 THEN 2 ELSE 0 END,
                      o.cmd_hash
               FROM p314_ops o""",
            (user_id, scope),
        )
        # 3. Settlement event attribution (MATCHES_PER_DAY / day pinned to match_settle ops)
        q(
            f"""INSERT INTO log_economy.settlement_event_attribution (operation_id, plans, applied)
                SELECT o.op_id,
                       jsonb_build_array(jsonb_build_object(
                         'key', 'evt_weekly_v1_1760000000000', 'event_id', 'evt_weekly', 'version', 1,
                         'occurrence_id', '1760000000000', 'starts_at_ms', 1760000000000, 'ends_at_ms', 1760604800000,
                         'changes', jsonb_build_array(
                           jsonb_build_object('quest_id', 'q_clear_stage', 'amount', 1, 'cap', 20),
                           jsonb_build_object('quest_id', 'q_kill_boss', 'amount', 1, 'cap', 10)
                         )
                       )),
                       jsonb_build_array(jsonb_build_object(
                         'event_id', 'evt_weekly', 'quest_id', 'q_clear_stage', 'before', 5, 'after', 6, 'cap', 20, 'delta', 1
                       ))
                FROM p314_ops o WHERE o.n <= {MATCHES_PER_DAY}"""
        )
        # 4. Ledger rows (LEDGER_PER_DAY / day = 2 entries for first 140 ops)
        q(
            f"""INSERT INTO log_economy.resource_ledger
                  (operation_id, entry_no, op_date, user_id, scope, asset_type, asset_id, delta, balance_after, created_at)
                SELECT o.op_id, e.entry_no, o.op_date, %s::uuid, %s,
                       CASE WHEN e.entry_no = 1 THEN 'currency' ELSE 'material' END,
                       CASE WHEN e.entry_no = 1 THEN 'gold' ELSE 'spirit_stone' END,
                       CASE WHEN e.entry_no = 1 THEN 250 ELSE 15 END,
                       10000 + o.n * 250,
                       o.op_date::timestamptz + (o.n * interval '5 seconds')
                FROM p314_ops o
                CROSS JOIN (VALUES (1), (2)) AS e(entry_no)
                WHERE o.n <= {LEDGER_PER_DAY // 2}""",
            (user_id, scope),
        )
        # 5. Export batches & export members for recent hot window (age_offset <= 67)
        q(
            """CREATE TEMP TABLE p314_batches ON COMMIT DROP AS
               SELECT gen_random_uuid() AS batch_id, d.op_date, d.age_offset
               FROM p314_days d WHERE d.age_offset <= 67"""
        )
        q(
            f"""INSERT INTO log_economy.resource_export_batch
                  (batch_id, op_date, status, row_count, member_sha256, lease_owner, lease_until, fence, object_key, file_sha256, verified_at, marked_at)
                SELECT b.batch_id, b.op_date, 'marked', {LEDGER_PER_DAY},
                       encode(sha256(convert_to(b.batch_id::text,'UTF8')),'hex'),
                       'audit-worker', now() + interval '1 hour', 1,
                       'logs/ledger/' || to_char(b.op_date,'YYYY/MM/DD') || '/' || b.batch_id || '.parquet',
                       encode(sha256(convert_to('file:'||b.batch_id::text,'UTF8')),'hex'),
                       b.op_date::timestamptz + interval '1 day',
                       b.op_date::timestamptz + interval '1 day'
                FROM p314_batches b"""
        )
        q(
            f"""INSERT INTO log_economy.resource_export_member
                  (batch_id, operation_id, entry_no, op_date, user_id, scope, payload_text, payload_sha256)
                SELECT b.batch_id, o.op_id, e.entry_no, o.op_date, %s::uuid, %s, p.txt,
                       encode(sha256(convert_to(p.txt,'UTF8')),'hex')
                FROM p314_batches b
                JOIN p314_ops o ON o.op_date = b.op_date AND o.n <= {LEDGER_PER_DAY // 2}
                CROSS JOIN (VALUES (1), (2)) AS e(entry_no)
                CROSS JOIN LATERAL (
                  SELECT jsonb_build_object(
                    'operation_id', o.op_id, 'entry_no', e.entry_no, 'op_date', o.op_date::text,
                    'user_id', %s::text, 'scope', %s::text, 'source', 'match_settle',
                    'asset_type', CASE WHEN e.entry_no=1 THEN 'currency' ELSE 'material' END,
                    'asset_id', CASE WHEN e.entry_no=1 THEN 'gold' ELSE 'spirit_stone' END,
                    'delta', 250, 'balance_after', 10000 + o.n * 250,
                    'rule_version', 'c277.resource.v1',
                    'request_hash', o.req_hash, 'command_hash', o.cmd_hash
                  )::text AS txt
                ) p""",
            (user_id, scope, str(user_id), scope),
        )
        # 6. Hot 7-day receipts (age_offset <= 7)
        q(
            """INSERT INTO log_economy.profile_command_receipt (operation_id, command_hash, result, created_at)
               SELECT o.op_id, o.cmd_hash,
                      jsonb_build_object(
                        'ok', true, 'op', o.n,
                        'profile', jsonb_build_object('level', 99, 'stamina', 180, 'gold', 50000 + o.n, 'gems', 1200),
                        'rewards', jsonb_build_array(jsonb_build_object('id', 'gold', 'qty', 250), jsonb_build_object('id', 'spirit_stone', 'qty', 15))
                      ),
                      o.op_date::timestamptz + (o.n * interval '5 seconds')
               FROM p314_ops o WHERE o.age_offset <= 7"""
        )
        # 7. Retired operation keys accumulating for aged days (age_offset > 67)
        q(
            f"""INSERT INTO log_economy.retired_operation_key (operation_id, request_hash, command_hash)
                SELECT 'retired:' || d.age_offset || ':' || n || ':' || encode(sha256(convert_to('ret:'||d.age_offset||':'||n,'UTF8')),'hex'),
                       encode(sha256(convert_to('rret:'||d.age_offset||':'||n,'UTF8')),'hex'),
                       CASE WHEN n % 4 <> 0 THEN encode(sha256(convert_to('cret:'||d.age_offset||':'||n,'UTF8')),'hex') END
                FROM p314_days d CROSS JOIN generate_series(1, {OPS_PER_DAY - MATCHES_PER_DAY}) n
                WHERE d.age_offset > 67
                ON CONFLICT DO NOTHING"""
        )


def collect_relation_map(db):
    """Map every relfilenode (table, index, toast, toast index) to its logical schema.relation."""
    rows = db.execute(
        """SELECT c.oid, pg_relation_filenode(c.oid) AS filenode,
                  n.nspname, c.relname, c.relkind,
                  COALESCE(
                    (SELECT p.relname FROM pg_class p WHERE p.reltoastrelid = c.oid),
                    (SELECT p2.relname FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid JOIN pg_class p2 ON p2.reltoastrelid = t.oid WHERE i.indexrelid = c.oid),
                    (SELECT t.relname FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid WHERE i.indexrelid = c.oid),
                    c.relname
                  ) AS owner_table,
                  (SELECT pn.nspname FROM pg_inherits inh JOIN pg_class pc ON pc.oid=inh.inhparent JOIN pg_namespace pn ON pn.oid=pc.relnamespace WHERE inh.inhrelid=c.oid LIMIT 1) AS parent_ns,
                  (SELECT pc.relname FROM pg_inherits inh JOIN pg_class pc ON pc.oid=inh.inhparent WHERE inh.inhrelid=c.oid LIMIT 1) AS parent_rel
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE pg_relation_filenode(c.oid) IS NOT NULL"""
    ).fetchall()
    dboid = db.execute("SELECT oid FROM pg_database WHERE datname = current_database()").fetchone()[0]
    fmap = {}
    for oid, fn, ns, name, kind, owner, pns, prel in rows:
        logical = f"{pns}.{prel}" if prel else f"{ns}.{owner}"
        if logical.startswith("pg_toast."):
            logical = f"toast:{owner}"
        fmap[int(fn)] = dict(
            oid=int(oid),
            filenode=int(fn),
            rel=f"{ns}.{name}",
            kind=kind,
            logical=logical,
            parent=f"{pns}.{prel}" if prel else None,
        )
    return int(dboid), fmap


def collect_physical_sizes(db):
    """Per-logical-table physical breakdown (heap, toast, indexes, total, live/dead/hot tuples)."""
    rows = db.execute(
        """WITH rels AS (
             SELECT c.oid, n.nspname, c.relname,
                    COALESCE(pn.nspname, n.nspname) AS group_ns,
                    COALESCE(pc.relname, c.relname) AS group_rel,
                    pg_relation_size(c.oid) AS main_bytes,
                    COALESCE(pg_total_relation_size(c.reltoastrelid), 0) AS toast_bytes,
                    pg_indexes_size(c.oid) AS index_bytes,
                    pg_total_relation_size(c.oid) AS total_bytes,
                    COALESCE(s.n_live_tup, 0) AS live_tup,
                    COALESCE(s.n_dead_tup, 0) AS dead_tup,
                    COALESCE(s.n_tup_upd, 0) AS tup_upd,
                    COALESCE(s.n_tup_hot_upd, 0) AS tup_hot_upd
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
             LEFT JOIN pg_inherits inh ON inh.inhrelid = c.oid
             LEFT JOIN pg_class pc ON pc.oid = inh.inhparent
             LEFT JOIN pg_namespace pn ON pn.oid = pc.relnamespace
             WHERE c.relkind IN ('r', 'm')
               AND n.nspname IN ('log_economy', 'public')
           )
           SELECT group_ns || '.' || group_rel AS name,
                  count(*) AS partitions,
                  sum(main_bytes)::bigint AS main_bytes,
                  sum(toast_bytes)::bigint AS toast_bytes,
                  sum(index_bytes)::bigint AS index_bytes,
                  sum(total_bytes)::bigint AS total_bytes,
                  sum(live_tup)::bigint AS live_tup,
                  sum(dead_tup)::bigint AS dead_tup,
                  sum(tup_upd)::bigint AS tup_upd,
                  sum(tup_hot_upd)::bigint AS tup_hot_upd
           FROM rels
           GROUP BY 1
           ORDER BY total_bytes DESC"""
    ).fetchall()
    tables = [
        dict(
            name=r[0],
            partitions=int(r[1]),
            main_bytes=int(r[2]),
            toast_bytes=int(r[3]),
            index_bytes=int(r[4]),
            total_bytes=int(r[5]),
            live_tup=int(r[6]),
            dead_tup=int(r[7]),
            tup_upd=int(r[8]),
            tup_hot_upd=int(r[9]),
        )
        for r in rows
        if int(r[5]) > 0
    ]
    idx_rows = db.execute(
        """SELECT s.schemaname || '.' || s.indexrelname AS idx,
                  s.schemaname || '.' || s.relname AS tbl,
                  pg_relation_size(s.indexrelid)::bigint AS bytes,
                  s.idx_scan::bigint, s.idx_tup_read::bigint
           FROM pg_stat_user_indexes s
           WHERE s.schemaname IN ('log_economy', 'public')
           ORDER BY bytes DESC LIMIT 30"""
    ).fetchall()
    indexes = [
        dict(index=r[0], table=r[1], bytes=int(r[2]), scans=int(r[3]), tup_read=int(r[4]))
        for r in idx_rows
    ]
    return tables, indexes


def collect_wal_breakdown(db, start_lsn, end_lsn, fmap):
    """Group WAL record_length, fpi_length & distinct blocks by logical relation and rmgr."""
    rmgr_rows = db.execute(
        """SELECT resource_manager, count(*)::bigint,
                  sum(record_length)::bigint, sum(fpi_length)::bigint
           FROM pg_get_wal_records_info(%s, %s)
           GROUP BY 1 ORDER BY 3 DESC""",
        (start_lsn, end_lsn),
    ).fetchall()
    by_rmgr = [
        dict(rmgr=r[0], records=int(r[1]), record_bytes=int(r[2]), fpi_bytes=int(r[3]))
        for r in rmgr_rows
    ]
    blk_rows = db.execute(
        """SELECT relfilenode,
                  count(*)::bigint AS touches,
                  count(DISTINCT (relforknumber, relblocknumber))::bigint AS unique_blocks,
                  sum(block_fpi_length)::bigint AS fpi_bytes,
                  sum(block_data_length)::bigint AS data_bytes
           FROM pg_get_wal_block_info(%s, %s)
           GROUP BY 1 ORDER BY (sum(block_fpi_length) + sum(block_data_length)) DESC""",
        (start_lsn, end_lsn),
    ).fetchall()
    grouped = defaultdict(lambda: dict(touches=0, unique_blocks=0, fpi_bytes=0, data_bytes=0, kinds=set()))
    for fn, touches, ublk, fpi, data in blk_rows:
        info = fmap.get(int(fn))
        label = info["logical"] if info else f"unknown_filenode:{fn}"
        kind = info["kind"] if info else "?"
        g = grouped[label]
        g["touches"] += int(touches)
        g["unique_blocks"] += int(ublk)
        g["fpi_bytes"] += int(fpi or 0)
        g["data_bytes"] += int(data or 0)
        g["kinds"].add(kind)
    by_relation = sorted(
        [
            dict(
                relation=k,
                touches=v["touches"],
                unique_blocks=v["unique_blocks"],
                fpi_bytes=v["fpi_bytes"],
                data_bytes=v["data_bytes"],
                total_block_bytes=v["fpi_bytes"] + v["data_bytes"],
                kinds=sorted(v["kinds"]),
            )
            for k, v in grouped.items()
        ],
        key=lambda x: x["total_block_bytes"],
        reverse=True,
    )
    return by_rmgr, by_relation


def parse_manifest_delta(cid, label, dboid, fmap):
    """Parse unencrypted disposable backup.manifest to attribute exact incremental repo-size by relation."""
    raw = live.shell(cid, f"cat /tmp/repo/backup/bench/{label}/backup.manifest")
    copied_by_logical = defaultdict(lambda: dict(files=0, raw_bytes=0, repo_bytes=0, block_incr_files=0))
    referenced_bytes = 0
    total_copied_repo = 0
    prefix = f"pg_data/base/{dboid}/"
    in_files = False
    for line in raw.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("[") and s.endswith("]"):
            in_files = (s == "[target:file]")
            continue
        if not in_files or "=" not in s:
            continue
        key, val = s.split("=", 1)
        meta = json.loads(val)
        size = int(meta.get("size", 0))
        repo_size = int(meta.get("repo-size", size))
        # In pgBackRest block-incremental mode, a file can have BOTH "reference" and "block-incr" (partial delta)
        # OR only "reference" (100% unchanged from base backup) OR neither (newly copied file).
        has_ref = "reference" in meta
        is_block_incr = "block-incr" in meta
        if has_ref and not is_block_incr:
            referenced_bytes += size
            continue
        total_copied_repo += repo_size
        if key.startswith(prefix):
            fname = key[len(prefix):]
            base_fn = fname.split(".")[0].split("_")[0]
            if base_fn.isdigit() and int(base_fn) in fmap:
                info = fmap[int(base_fn)]
                tag = info["logical"]
                if info["kind"] == "i":
                    tag += " [index]"
                elif info["kind"] == "t":
                    tag += " [toast]"
            else:
                tag = f"pg_base_other:{fname}"
        else:
            tag = "pg_system:" + key.split("/")[1] if "/" in key else key
        entry = copied_by_logical[tag]
        entry["files"] += 1
        entry["raw_bytes"] += size
        entry["repo_bytes"] += repo_size
        if is_block_incr:
            entry["block_incr_files"] += 1
    ranked = sorted(
        [dict(target=k, **v) for k, v in copied_by_logical.items()],
        key=lambda x: x["repo_bytes"],
        reverse=True,
    )
    return dict(
        referenced_raw_bytes=referenced_bytes,
        copied_repo_bytes=total_copied_repo,
        top_copied=ranked[:25],
    )


def benchmark_parquet_zstd(db):
    """Measure Parquet Zstd levels 1, 3, 6, 9 on real audit tables."""
    day = db.execute(
        "SELECT max(op_date) FROM log_economy.resource_operation WHERE op_date < (now() AT TIME ZONE 'UTC')::date"
    ).fetchone()[0]
    results = {}
    with psycopg.connect(db.info.dsn, password=db.info.password, autocommit=True, row_factory=dict_row) as ddb:
        for dataset in ("match_session", "campaign_wave_observation", "resource_operation"):
            rows = _fetch_rows(ddb, dataset, day)
            if not rows:
                continue
            table = pa.Table.from_pylist(rows, schema=SCHEMAS[dataset])
            raw_json = sum(len(json.dumps(r, default=str).encode("utf-8")) for r in rows)
            levels = {}
            for lvl in (1, 3, 6, 9):
                t0 = time.perf_counter()
                buf = io.BytesIO()
                pq.write_table(table, buf, compression="zstd", compression_level=lvl)
                dt_ms = (time.perf_counter() - t0) * 1000.0
                nbytes = len(buf.getvalue())
                levels[str(lvl)] = dict(bytes=nbytes, ratio=round(nbytes / raw_json, 4), ms=round(dt_ms, 2))
            results[dataset] = dict(rows=len(rows), raw_json_bytes=raw_json, levels=levels)
    # Also benchmark resource_ledger and settlement_event_attribution
    ledger_rows = db.execute(
        """SELECT operation_id, entry_no, op_date::text, user_id::text, scope, asset_type, asset_id, delta, balance_after
           FROM log_economy.resource_ledger WHERE op_date = %s""",
        (day,),
    ).fetchall()
    if ledger_rows:
        lschema = pa.schema([
            ("operation_id", pa.string()), ("entry_no", pa.int32()), ("op_date", pa.string()),
            ("user_id", pa.string()), ("scope", pa.string()), ("asset_type", pa.string()),
            ("asset_id", pa.string()), ("delta", pa.int64()), ("balance_after", pa.int64()),
        ])
        py_rows = [dict(zip(lschema.names, r)) for r in ledger_rows]
        raw_json = sum(len(json.dumps(r).encode("utf-8")) for r in py_rows)
        tbl = pa.Table.from_pylist(py_rows, schema=lschema)
        levels = {}
        for lvl in (1, 3, 6, 9):
            t0 = time.perf_counter()
            buf = io.BytesIO()
            pq.write_table(tbl, buf, compression="zstd", compression_level=lvl)
            dt_ms = (time.perf_counter() - t0) * 1000.0
            nbytes = len(buf.getvalue())
            levels[str(lvl)] = dict(bytes=nbytes, ratio=round(nbytes / raw_json, 4), ms=round(dt_ms, 2))
        results["resource_ledger"] = dict(rows=len(py_rows), raw_json_bytes=raw_json, levels=levels)
    attr_rows = db.execute(
        """SELECT a.operation_id, a.plans::text, a.applied::text
           FROM log_economy.settlement_event_attribution a
           JOIN log_economy.resource_operation o USING (operation_id)
           WHERE o.op_date = %s""",
        (day,),
    ).fetchall()
    if attr_rows:
        aschema = pa.schema([("operation_id", pa.string()), ("plans_json", pa.string()), ("applied_json", pa.string())])
        py_rows = [dict(zip(aschema.names, r)) for r in attr_rows]
        raw_json = sum(len(json.dumps(r).encode("utf-8")) for r in py_rows)
        tbl = pa.Table.from_pylist(py_rows, schema=aschema)
        levels = {}
        for lvl in (1, 3, 6, 9):
            t0 = time.perf_counter()
            buf = io.BytesIO()
            pq.write_table(tbl, buf, compression="zstd", compression_level=lvl)
            dt_ms = (time.perf_counter() - t0) * 1000.0
            nbytes = len(buf.getvalue())
            levels[str(lvl)] = dict(bytes=nbytes, ratio=round(nbytes / raw_json, 4), ms=round(dt_ms, 2))
        results["settlement_event_attribution"] = dict(rows=len(py_rows), raw_json_bytes=raw_json, levels=levels)
    return results


def measure(db, cid, node, url, key):
    q = db.execute
    for attempt in range(4):
        try:
            user = bench.provision_virtual_user(1, [url], key)
            break
        except RuntimeError as exc:
            if "HTTP_503" not in str(exc) or attempt == 3:
                raise
            time.sleep(1)
    bench.setup(db, user, 60, "p314_seed")
    bench.play(db, url, user, "warm314_0_1", [])
    user_id, scope = q(
        "SELECT user_id, scope FROM log_economy.resource_operation LIMIT 1"
    ).fetchone()

    def backup(kind):
        job = live.backup(cid, kind)
        chain = json.loads(live.shell(cid, "back --output=json info"))[0]["backup"]
        files = inventory(cid)
        return dict(
            **job,
            label=chain[-1]["label"],
            chain=len(chain),
            metadata=sum(v[1] for k, v in files.items() if "manifest" in k or ".info" in k or "/backup.history/" in k),
            wal_repo=sum(v[1] for k, v in files.items() if k.startswith("archive/")),
            repo=sum(v[1] for v in files.values()),
        )

    milestones = []
    # Build days from oldest (366) down to newest so hot windows (<=67d, <=7d) are exact at age=365!
    # At each milestone age in (30, 90, 180, 365), populate the exact incremental batch of days.
    populated = 0
    for age in (30, 90, 180, 365):
        add_days = age - populated - 1
        # Reserve offsets 1..4 exclusively for the 4 measured live days; bulk history starts at offset 5.
        populate_economy_days(db, user_id, scope, start_offset=5 + populated, count_days=add_days)
        populated += add_days
        base = backup("full")
        start_lsn = q("SELECT pg_current_wal_insert_lsn()::text").fetchone()[0]
        live_offset = {30: 4, 90: 3, 180: 2, 365: 1}[age]
        populate_economy_days(db, user_id, scope, start_offset=live_offset, count_days=1)
        events = []
        for i in range(6):
            bench.play(db, url, user, f"p314_audit_{age}_{i}", events)
        if sum(k == "settlement_retry" for k, _ in events) != 6:
            raise RuntimeError("missing settlement replay in audit")
        end_lsn = q("SELECT pg_current_wal_insert_lsn()::text").fetchone()[0]
        q("SELECT pg_switch_wal()")
        dboid, fmap = collect_relation_map(db)
        wal_totals = q(
            """SELECT sum(record_length)::bigint, sum(fpi_length)::bigint,
                      count(*) FILTER (WHERE block_ref IS NOT NULL)::bigint
               FROM pg_get_wal_records_info(%s, %s)""",
            (start_lsn, end_lsn),
        ).fetchone()
        by_rmgr, wal_by_rel = collect_wal_breakdown(db, start_lsn, end_lsn, fmap)
        tables, indexes = collect_physical_sizes(db)
        db_bytes = int(q("SELECT pg_database_size(current_database())").fetchone()[0])
        inc = backup("incr")
        full = backup("full")
        manifest_diff = parse_manifest_delta(cid, inc["label"], dboid, fmap)
        m = dict(
            age=age,
            db_bytes=db_bytes,
            base=base,
            incr=inc,
            full=full,
            incr_to_full_ratio=round(inc["bytes"] / full["bytes"], 6),
            full_to_db_ratio=round(full["bytes"] / db_bytes, 6),
            wal_records_bytes=int(wal_totals[0] or 0),
            fpi_bytes=int(wal_totals[1] or 0),
            fpi_ratio=round((wal_totals[1] or 0) / max(1, wal_totals[0] or 1), 4),
            records_with_blocks=int(wal_totals[2] or 0),
            wal_by_rmgr=by_rmgr,
            wal_by_relation=wal_by_rel[:20],
            tables=tables[:20],
            indexes=indexes[:20],
            manifest_incr_diff=manifest_diff,
        )
        milestones.append(m)
        print(
            f"[P3.14.1] age={age} db={db_bytes/1e6:.2f}MB incr={inc['bytes']/1e6:.2f}MB "
            f"full={full['bytes']/1e6:.2f}MB ratio={inc['bytes']/full['bytes']*100:.2f}% "
            f"fpi={m['fpi_ratio']*100:.1f}%",
            flush=True,
        )
    parquet_bench = benchmark_parquet_zstd(db)
    archiver = list(q("SELECT archived_count, failed_count FROM pg_stat_archiver").fetchone())
    return dict(milestones=milestones, parquet_zstd=parquet_bench, archiver=archiver)


def render_markdown(report):
    res = report["A"]["result"]
    ms = res["milestones"]
    last = ms[-1]
    lines = [
        "# P3.14.1 — Báo cáo Kiểm toán Dung lượng Bảng, Index, WAL/FPI và Incremental Backup",
        "",
        "Đo trên cụm Docker PostgreSQL 16.15 + pgBackRest (block + bundle + Zstd + active history) + Nakama hoàn toàn cô lập, **không chạm DB gốc**. Fixture tích lũy đầy đủ bảng kinh tế (`match_session`, `campaign_wave_observation`, `match_checkpoint_policy`, `resource_operation`, `resource_ledger` theo tuần UTC, `resource_export_member`, `settlement_event_attribution`, `profile_command_receipt`, `retired_operation_key`).",
        "",
        "## 1. Tổng hợp 4 mốc tuổi (30 / 90 / 180 / 365 ngày logic)",
        "",
        "| Tuổi DB | DB (MB) | Full (MB) | Full/DB | Incr (MB) | Incr/Full | WAL (MB) | FPI (MB) | FPI % |",
        "|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for m in ms:
        lines.append(
            f"| {m['age']}d | {m['db_bytes']/1e6:.2f} | {m['full']['bytes']/1e6:.2f} | {m['full_to_db_ratio']*100:.2f}% | "
            f"{m['incr']['bytes']/1e6:.2f} | {m['incr_to_full_ratio']*100:.2f}% | "
            f"{m['wal_records_bytes']/1e6:.2f} | {m['fpi_bytes']/1e6:.2f} | {m['fpi_ratio']*100:.1f}% |"
        )
    lines += [
        "",
        "## 2. Top bảng chiếm dung lượng vật lý tại mốc 365 ngày",
        "",
        "| Bảng | Partitions | Main Heap (MB) | TOAST (MB) | Index (MB) | Tổng (MB) | % DB |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for t in last["tables"][:12]:
        pct = t["total_bytes"] / last["db_bytes"] * 100
        lines.append(
            f"| `{t['name']}` | {t['partitions']} | {t['main_bytes']/1e6:.2f} | {t['toast_bytes']/1e6:.2f} | "
            f"{t['index_bytes']/1e6:.2f} | {t['total_bytes']/1e6:.2f} | {pct:.1f}% |"
        )
    lines += [
        "",
        "## 3. Top nguyên nhân sinh WAL & FPI trong cửa sổ 1 ngày (mốc 365 ngày)",
        "",
        "| Quan hệ | Block duy nhất | Lượt chạm | FPI (MB) | Data (MB) | Tổng block bytes (MB) |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for w in last["wal_by_relation"][:12]:
        lines.append(
            f"| `{w['relation']}` | {w['unique_blocks']} | {w['touches']} | "
            f"{w['fpi_bytes']/1e6:.2f} | {w['data_bytes']/1e6:.2f} | {w['total_block_bytes']/1e6:.2f} |"
        )
    lines += [
        "",
        "## 4. Bóc tách trực tiếp `backup.manifest` của bản Incremental mốc 365 ngày",
        "",
        f"- Tổng dữ liệu tái dùng từ base full (reference): **{last['manifest_incr_diff']['referenced_raw_bytes']/1e6:.2f} MB**",
        f"- Tổng dữ liệu phải copy mới vào incremental (repo-size): **{last['manifest_incr_diff']['copied_repo_bytes']/1e6:.2f} MB**",
        "",
        "| Thành phần bị copy mới trong Incremental | Số file | Raw (MB) | Repo compressed (MB) | % Incr |",
        "|---|---:|---:|---:|---:|",
    ]
    tot_copied = max(1, last["manifest_incr_diff"]["copied_repo_bytes"])
    for c in last["manifest_incr_diff"]["top_copied"][:12]:
        lines.append(
            f"| `{c['target']}` | {c['files']} | {c['raw_bytes']/1e6:.2f} | {c['repo_bytes']/1e6:.2f} | {c['repo_bytes']/tot_copied*100:.1f}% |"
        )
    lines += [
        "",
        "## 5. So sánh nén Parquet Zstd (level 1 / 3 / 6 / 9) trên dữ liệu thực",
        "",
        "| Dataset | Số dòng | Raw JSON (KB) | Zstd-1 (KB / %) | Zstd-3 (KB / %) | Zstd-6 (KB / %) | Zstd-9 (KB / %) |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for ds, info in res["parquet_zstd"].items():
        lv = info["levels"]
        lines.append(
            f"| `{ds}` | {info['rows']} | {info['raw_json_bytes']/1024:.1f} | "
            f"{lv['1']['bytes']/1024:.1f} ({lv['1']['ratio']*100:.1f}%) | "
            f"{lv['3']['bytes']/1024:.1f} ({lv['3']['ratio']*100:.1f}%) | "
            f"{lv['6']['bytes']/1024:.1f} ({lv['6']['ratio']*100:.1f}%) | "
            f"{lv['9']['bytes']/1024:.1f} ({lv['9']['ratio']*100:.1f}%) |"
        )
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    bench.EXTENDED = True
    seed = mock_seed()

    def run(db, cid):
        init_audit_backrest(cid)
        return live.probe(
            db,
            cid,
            seed,
            measure,
            instrument=lambda path: configure(db, path, raw=True),
            prewarm_stage=bench.STAGE,
            pooled=True,
        )

    live.main(run, OUT_JSON, "P3.14.1 forensic storage, WAL/FPI and incremental manifest audit", live.ARGS, ("A",))
    report = json.loads(OUT_JSON.read_text(encoding="utf-8"))
    OUT_MD.write_text(render_markdown(report), encoding="utf-8")
    print("Wrote", OUT_JSON, "and", OUT_MD)
