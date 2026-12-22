"""Preview C277 ledger partition retention against PostgreSQL archive metadata."""
import argparse
from contextlib import contextmanager
from datetime import date, timedelta
import json
import os
import re

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
import psycopg
from psycopg.pq import TransactionStatus
from psycopg.rows import dict_row
from psycopg.sql import Identifier, SQL

from logging_export_worker import ExportError, ObjectStore, identity, ledger_manifest_bytes, read_parquet, sha, verify_table


class RetentionBlocked(ExportError):
    def __init__(self, reasons):
        super().__init__('retention_week_blocked')
        self.reasons = tuple(reasons)


PARTITIONS = """
SELECT n.nspname, c.relname, c.relkind, pg_get_expr(c.relpartbound,c.oid) AS bounds
FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE i.inhparent='log_economy.resource_ledger'::regclass
ORDER BY n.nspname,c.relname
"""
BOUNDS = re.compile(r"FOR VALUES FROM \('(\d{4}-\d{2}-\d{2})'\) TO \('(\d{4}-\d{2}-\d{2})'\)")
ROWS = SQL("""
SELECT count(*) AS rows,
 count(*) FILTER (WHERE l.exported_at IS NULL OR b.status IS DISTINCT FROM 'marked'
    OR b.verified_at IS NULL OR b.marked_at IS NULL
    OR b.object_key IS NULL OR b.file_sha256 IS NULL) AS unverified_rows,
 count(*) FILTER (WHERE (
    m.batch_id IS DISTINCT FROM l.export_batch_id
    OR m.batch_id IS NULL OR m.payload_text IS DISTINCT FROM
       log_economy.ledger_archive_payload(to_jsonb(l))::text
   ) AND NOT (
    m.batch_id IS NULL AND EXISTS (
     SELECT 1 FROM log_economy.resource_member_retired_day rd
     JOIN log_economy.resource_archive_day ad ON ad.op_date=rd.op_date AND ad.revision_id=rd.revision_id
     WHERE rd.op_date=l.op_date
    )
   )) AS invalid_member_rows,
 count(*) FILTER (WHERE NOT EXISTS (
    SELECT 1 FROM log_economy.resource_archive_groups g
    WHERE g.op_date=l.op_date AND l.export_batch_id=ANY(g.source_batches)
 )) AS missing_archive_rows
FROM ONLY {} l
LEFT JOIN log_economy.resource_export_batch b ON b.batch_id=l.export_batch_id AND b.op_date=l.op_date
LEFT JOIN log_economy.resource_export_member m
 ON (m.operation_id,m.entry_no,m.op_date)=(l.operation_id,l.entry_no,l.op_date)
""")
HOLDS = """
SELECT EXISTS(SELECT 1 FROM log_economy.resource_compaction_quarantine
              WHERE op_date >= %s AND op_date < %s) AS quarantined,
       EXISTS(SELECT 1 FROM log_economy.resource_compaction_job
              WHERE op_date >= %s AND op_date < %s AND status='planned') AS pending_compaction,
       EXISTS(SELECT 1 FROM log_economy.resource_retention_hold
              WHERE op_date >= %s AND op_date < %s AND released_at IS NULL) AS retained
"""


def verify_archive(connection, store, prefix, start, end, max_bytes):
    groups = connection.execute("""
        SELECT group_id,source_batches,row_count,objects,op_date FROM log_economy.resource_archive_groups
        WHERE op_date >= %s AND op_date < %s ORDER BY op_date,group_id LIMIT 1001
    """,(start,end)).fetchall()
    if len(groups)>1000 or sum(len(group['objects']) for group in groups)>1000:
        raise ExportError('retention_object_count_limit')
    downloaded, decoded = 0, 0
    seen_batches = set()
    for group in groups:
        batches = group['source_batches']
        if len(batches)!=len(set(batches)) or seen_batches.intersection(batches):
            raise ExportError('retention_archive_duplicate_batch')
        seen_batches.update(batches)
        summary = connection.execute("""
            SELECT count(*) AS rows,
                   coalesce(sum(octet_length(payload_text)),0) AS bytes
            FROM log_economy.resource_export_member
            WHERE batch_id=ANY(%s::uuid[]) AND op_date=%s
        """,(batches,group['op_date'])).fetchone()
        members_retired = (
            summary['rows'] == 0
            and group['group_id'].startswith('compact:')
            and connection.execute("""
                SELECT EXISTS(
                    SELECT 1 FROM log_economy.resource_member_retired_day rd
                    JOIN log_economy.resource_archive_day ad
                      ON ad.op_date=rd.op_date AND ad.revision_id=rd.revision_id
                    WHERE rd.op_date=%s
                ) AS ok
            """, (group['op_date'],)).fetchone()['ok']
        )
        if members_retired:
            # Verify hot resource_ledger rows directly byte-for-byte against the compacted S3 Parquet.
            ledger_rows = connection.execute("""
                SELECT l.op_date, l.operation_id, l.entry_no,
                       log_economy.ledger_archive_payload(to_jsonb(l))::text AS payload_text,
                       encode(sha256(convert_to(log_economy.ledger_archive_payload(to_jsonb(l))::text,'UTF8')),'hex') AS payload_sha256
                FROM log_economy.resource_ledger l
                WHERE l.export_batch_id=ANY(%s::uuid[]) AND l.op_date=%s
            """, (batches, group['op_date'])).fetchall()
            if len(ledger_rows) != group['row_count']:
                raise ExportError('retention_archive_member_count')
            if len(ledger_rows) > 25000 or sum(len(r['payload_text'].encode('utf-8')) for r in ledger_rows) > max_bytes:
                raise ExportError('retention_member_budget')
            expected = {
                identity(member): (member['payload_text'], member['payload_sha256'])
                for member in ledger_rows
            }
        else:
            if summary['rows']!=group['row_count']:
                raise ExportError('retention_archive_member_count')
            if summary['rows']>25000 or summary['bytes']>max_bytes:
                raise ExportError('retention_member_budget')
            expected = {
                identity(member): (member['payload_text'],member['payload_sha256'])
                for member in connection.execute("""
                    SELECT op_date,operation_id,entry_no,payload_text,payload_sha256
                    FROM log_economy.resource_export_member
                    WHERE batch_id=ANY(%s::uuid[]) AND op_date=%s
                """,(batches,group['op_date']))
            }
        for obj in group['objects']:
            key = obj['object_key']
            if not key.startswith(prefix.rstrip('/')+'/'):
                raise ExportError('retention_object_prefix')
            if downloaded>=max_bytes or decoded>=max_bytes:
                raise ExportError('retention_archive_byte_limit')
            data = store.get(key,max_bytes-downloaded)
            downloaded += len(data)
            if sha(data)!=obj['file_sha256']:
                raise ExportError('retention_object_checksum')
            # Compacted objects are bound by the active PostgreSQL revision catalog.
            if group['group_id'].startswith('raw:'):
                expected_manifest = ledger_manifest_bytes(batches[0],group['op_date'],obj['row_count'],
                                                          obj['member_sha256'],key,obj['file_sha256'])
                remaining = max_bytes-downloaded
                if len(expected_manifest)>remaining:
                    raise ExportError('retention_archive_byte_limit')
                try:
                    manifest = store.get(key+'.manifest.json',min(65536,remaining))
                except ClientError as error:
                    code = error.response.get('Error',{}).get('Code')
                    if code in ('NoSuchKey','NotFound','404'):
                        raise ExportError('retention_manifest_missing') from error
                    if code in ('AccessDenied','Forbidden','403'):
                        raise ExportError('retention_manifest_access_denied') from error
                    raise
                downloaded += len(manifest)
                if manifest!=expected_manifest:
                    raise ExportError('retention_manifest_mismatch')
            table = read_parquet(data,obj['row_count'],max_bytes-decoded)
            decoded += table.nbytes
            if decoded>max_bytes:
                raise ExportError('retention_archive_byte_limit')
            members = table.select(['payload_text','payload_sha256','member_tuple_text']).to_pylist()
            verify_table(table,members,obj)
            for row in table.select(['op_date','operation_id','entry_no','payload_text','payload_sha256']).to_pylist():
                if expected.pop(identity(row),None)!=(row['payload_text'],row['payload_sha256']):
                    raise ExportError('retention_archive_member_conflict')
        if expected:
            raise ExportError('retention_archive_members_missing')
    return downloaded


def inspect_partition(connection, partition, cutoff, hold_days, store, prefix, max_bytes, today):
    schema, name = partition['nspname'], partition['relname']
    row = {'partition': f'{schema}.{name}', 'reasons': [],
           'archive_readback_status': 'not_requested' if store is None else 'skipped'}
    reasons = row['reasons']
    bounds = BOUNDS.fullmatch(partition['bounds'] or '')
    if not bounds or partition['relkind'] != 'r':
        reasons.append('unsupported_partition')
    else:
        start, end = map(date.fromisoformat, bounds.groups())
        row.update(start=start.isoformat(), end_exclusive=end.isoformat())
        if start.weekday() != 0 or end != start + timedelta(days=7):
            reasons.append('unsupported_partition')
        elif end > cutoff:
            reasons.append('retention_window')
        else:
            if end > today:
                reasons.append('retention_week_open')
            holds = connection.execute(HOLDS,(start,end)*3).fetchone()
            if any(start <= day < end for day in hold_days):
                reasons.append('operator_hold')
            if holds['quarantined']:
                reasons.append('compaction_quarantine')
            if holds['pending_compaction']:
                reasons.append('pending_compaction')
            if holds['retained']:
                reasons.append('persistent_hold')
            counts = connection.execute(ROWS.format(Identifier(schema,name))).fetchone()
            row.update(counts)
            for count, reason in (
                ('unverified_rows','unverified_or_pending_export'),
                ('invalid_member_rows','missing_or_drifted_membership'),
                ('missing_archive_rows','missing_archive_catalog_coverage'),
            ):
                if counts[count]:
                    reasons.append(reason)
            if store is not None and not reasons:
                row['archive_readback_status'] = 'failed'
                try:
                    row['archive_bytes_verified'] = verify_archive(
                        connection,store,prefix,start,end,max_bytes)
                    row['archive_readback_status'] = 'verified'
                except ExportError as error:
                    reasons.append(str(error))
                except psycopg.Error:
                    raise
                except Exception:
                    reasons.append('retention_archive_read_failed')
    row['status'] = 'blocked' if reasons else 'candidate'
    return row


def preview(connection, cutoff, hold_days=(), *, store=None, prefix=None, max_bytes=64*1024*1024):
    if store is not None and (not prefix or prefix.startswith('/') or '..' in prefix.split('/')
                              or '\\' in prefix or not 1<=max_bytes<=256*1024*1024):
        raise ValueError('Invalid archive verification limits')
    hold_days = tuple(hold_days)
    with connection.transaction():
        connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        connection.execute("SET LOCAL DateStyle TO 'ISO, YMD'")
        connection.execute("SET LOCAL TIME ZONE 'UTC'")
        connection.execute("SET LOCAL statement_timeout='30s'")
        today = connection.execute('SELECT current_date AS today').fetchone()['today']
        partitions = [
            inspect_partition(connection,partition,cutoff,hold_days,store,prefix,max_bytes,today)
            for partition in connection.execute(PARTITIONS).fetchall()
        ]
    return {'status':'preview', 'dataset':'resource_ledger', 'cutoff':cutoff.isoformat(),
            'archive_readback_requested':store is not None, 'partitions':partitions}


@contextmanager
def verify_locked_week(connection, start, cutoff, store, prefix, max_bytes=64*1024*1024):
    """Recheck one week under writer and catalog locks; caller owns any DDL."""
    if connection.info.transaction_status != TransactionStatus.IDLE:
        raise ExportError('retention_requires_idle_connection')
    if type(start) is not date or type(cutoff) is not date or start.weekday()!=0:
        raise ExportError('retention_invalid_week')
    end = start+timedelta(days=7)
    if end>cutoff:
        raise ExportError('retention_invalid_week')
    if store is None or not prefix or prefix.startswith('/') or '..' in prefix.split('/') or '\\' in prefix:
        raise ExportError('retention_archive_required')
    if not 1<=max_bytes<=256*1024*1024:
        raise ExportError('retention_archive_byte_limit')
    name = 'ledger_'+start.strftime('%Y%m%d')
    partition_id = Identifier('log_economy',name)
    with connection.transaction():
        connection.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
        connection.execute("SET LOCAL DateStyle TO 'ISO, YMD'")
        connection.execute("SET LOCAL TIME ZONE 'UTC'")
        connection.execute("SET LOCAL lock_timeout='2s'")
        connection.execute("SET LOCAL statement_timeout='30s'")
        connection.execute("SET LOCAL idle_in_transaction_session_timeout='60s'")
        today = connection.execute('SELECT current_date AS today').fetchone()['today']
        if end>today:
            raise ExportError('retention_invalid_week')
        connection.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended('resource-ledger-week:'||%s,277))",
            (start.isoformat(),))
        for offset in range(7):
            connection.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended('resource-archive-day:'||%s,277))",
                ((start+timedelta(days=offset)).isoformat(),))
        connection.execute('LOCK TABLE ONLY log_economy.resource_ledger IN ACCESS EXCLUSIVE MODE')
        partition = next((p for p in connection.execute(PARTITIONS)
                          if p['nspname']=='log_economy' and p['relname']==name),None)
        if partition is None:
            raise ExportError('retention_partition_missing')
        bounds = BOUNDS.fullmatch(partition['bounds'] or '')
        if not bounds or bounds.groups()!=(start.isoformat(),end.isoformat()):
            raise ExportError('retention_invalid_week')
        connection.execute(SQL('LOCK TABLE ONLY {} IN ACCESS EXCLUSIVE MODE').format(partition_id))
        candidate = inspect_partition(connection,partition,cutoff,(),store,prefix,max_bytes,today)
        if candidate['status']!='candidate':
            raise RetentionBlocked(candidate['reasons'])
        yield partition_id,candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cutoff', type=date.fromisoformat, required=True)
    parser.add_argument('--allow-short-retention-for-test', action='store_true',
                        help='Allow cutoff newer than 60 days ONLY in isolated test fixtures')
    parser.add_argument('--hold-day', type=date.fromisoformat, action='append', default=[])
    parser.add_argument('--bucket')
    parser.add_argument('--prefix')
    parser.add_argument('--max-bytes',type=int,default=64*1024*1024)
    parser.add_argument('--verify-locked-week',type=date.fromisoformat,metavar='MONDAY',
                        help='Verify one week under retirement locks and release them without changing data')
    args = parser.parse_args()
    from datetime import datetime, timezone
    min_cutoff = datetime.now(timezone.utc).date() - timedelta(days=60)
    if args.cutoff > min_cutoff and not args.allow_short_retention_for_test:
        parser.error(f'--cutoff must be <= {min_cutoff.isoformat()} (60-day minimum retention floor)')
    if bool(args.bucket)!=bool(args.prefix):
        parser.error('--bucket and --prefix must be set together')
    if args.verify_locked_week is not None and (not args.bucket or args.hold_day):
        parser.error('--verify-locked-week requires --bucket and --prefix and uses persistent holds')
    try:
        store = None
        if args.bucket:
            client = boto3.client('s3',endpoint_url=os.environ.get('C277_S3_ENDPOINT'),
                                  config=Config(connect_timeout=5,read_timeout=20,
                                                retries={'mode':'standard','max_attempts':3}))
            store = ObjectStore(client,args.bucket)
        with psycopg.connect(autocommit=True, row_factory=dict_row, connect_timeout=5) as connection:
            if args.verify_locked_week is None:
                report = preview(connection,args.cutoff,args.hold_day,store=store,prefix=args.prefix,
                                 max_bytes=args.max_bytes)
            else:
                with verify_locked_week(connection,args.verify_locked_week,args.cutoff,store,args.prefix,
                                        max_bytes=args.max_bytes) as (_,candidate):
                    report = {'status':'verified','partition':candidate}
    except RetentionBlocked as error:
        print(json.dumps({'status':'blocked','code':str(error),'reasons':error.reasons}))
        return 2
    except psycopg.errors.LockNotAvailable:
        print(json.dumps({'status':'failed','code':'retention_lock_unavailable'}))
        return 1
    except ExportError as error:
        code = str(error)
        if code not in {'retention_invalid_week','retention_partition_missing',
                        'retention_archive_required','retention_archive_byte_limit',
                        'retention_requires_idle_connection'}:
            code = 'retention_preview_failed'
        print(json.dumps({'status':'failed','code':code}))
        return 1
    except Exception:
        print(json.dumps({'status':'failed','code':'retention_preview_failed'}))
        return 1
    print(json.dumps(report))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
