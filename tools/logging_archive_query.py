"""C277 bounded operator query of verified active archive + planned hot ledger."""
import argparse
from collections import defaultdict
from datetime import date
import json
import os
import time
import uuid

import boto3
from botocore.config import Config
import duckdb
import psycopg
from psycopg.rows import dict_row
import pyarrow as pa
import pyarrow.compute as pc
from logging_export_worker import SCHEMA,ExportError,ObjectStore,identity,member_row,read_parquet,sha,verify_table


class QueryDatabase:
    def __init__(self, dsn):
        self.last_query_id = None
        self.connection = psycopg.connect(dsn,autocommit=True,row_factory=dict_row,connect_timeout=5,
                                          options='-c statement_timeout=10000')

    def begin(self, owner, scope, first_day, last_day, seconds, reconciliation_bytes=None):
        with self.connection.transaction():
            self.connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
            result = self.connection.execute('SELECT log_economy.begin_resource_archive_query(%s,%s,%s,%s,%s) AS result',
                (owner,scope,first_day,last_day,seconds)).fetchone()['result']
            if reconciliation_bytes is not None and result['status']=='planned':
                has_alias = self.connection.execute("SELECT to_regclass('log_economy.owner_alias') IS NOT NULL AS ok").fetchone()['ok']
                aliases = ([str(u) for u in self.connection.execute('SELECT log_economy.resolve_owner_aliases(%s) AS ids', (owner,)).fetchone()['ids']]
                           if has_alias else [str(owner)])
                result['owner_aliases'] = aliases
                span = self.connection.execute('''SELECT min(op_date) AS first_day,max(op_date) AS last_day
                    FROM log_economy.resource_operation WHERE user_id=ANY(%s::uuid[]) AND scope=%s''',(aliases,scope)).fetchone()
                result['full_history'] = span['first_day'] is not None and (
                    first_day <= span['first_day'] <= span['last_day'] <= last_day)
                result['balances'] = self.connection.execute('''SELECT asset_type,asset_id,balance
                    FROM log_economy.resource_balance WHERE user_id=%s AND scope=%s AND balance<>0''',
                    (owner,scope)).fetchall()
                operation_limit = reconciliation_bytes // 512
                operation_rows = self.connection.execute('''SELECT operation_id,op_date,ledger_entry_count
                    FROM log_economy.resource_operation WHERE user_id=ANY(%s::uuid[]) AND scope=%s LIMIT %s''',
                    (aliases,scope,operation_limit+1)).fetchall()
                result['operations'] = operation_rows if len(operation_rows)<=operation_limit else None
        self.last_query_id = result['query_id']
        return result

    def members(self, query_id, max_bytes):
        try:
            return self.connection.execute('SELECT * FROM log_economy.resource_archive_query_members(%s,%s)',(query_id,max_bytes)).fetchall()
        except psycopg.Error as error:
            if error.diag.message_primary == 'QUERY_MEMBER_BUDGET':
                raise ExportError('query_member_budget') from error
            raise

    def finish(self, query_id, succeeded, rows, error=None):
        return self.connection.execute('SELECT log_economy.finish_resource_archive_query(%s,%s,%s,%s) AS ok',
                                       (query_id,succeeded,rows,error)).fetchone()['ok']

    def close(self):
        self.connection.close()


def query_ledger(database, store, prefix, owner, scope, first_day, last_day,
                 result_limit=2000, max_bytes=32*1024*1024, deadline_seconds=300,
                 hook=lambda _plan:None, totals=False, reconcile=False,
                 require_complete=False, include_source=False):
    owner = str(uuid.UUID(str(owner)))
    if not 1<=len(scope)<=160 or not 1<=result_limit<=10000 or not 1<=max_bytes<=256*1024*1024 or not 30<=deadline_seconds<=900:
        raise ExportError('query_limits')
    if not prefix or prefix.startswith('/') or '..' in prefix.split('/') or '\\' in prefix:
        raise ExportError('invalid_object_prefix')
    started = time.monotonic()
    query_id = None
    planned = False
    engine = None
    try:
        totals = totals or reconcile
        response = (database.begin(owner,scope,first_day,last_day,deadline_seconds,reconciliation_bytes=max_bytes) if reconcile
                    else database.begin(owner,scope,first_day,last_day,deadline_seconds))
        query_id = response['query_id']
        if response['status']!='planned':
            raise ExportError(response['code'])
        planned = True
        plan = response['plan']
        if reconcile and not response['full_history']:
            raise ExportError('query_reconciliation_incomplete_history')
        if reconcile and response['operations'] is None:
            raise ExportError('query_reconciliation_operation_budget')
        hook(response)
        def check_time():
            if time.monotonic()-started>=deadline_seconds: raise ExportError('query_deadline')
        check_time()
        aliases = response.get('owner_aliases') or [owner]
        alias_array = pa.array(aliases)
        by_group = defaultdict(list)
        for member in database.members(query_id,max_bytes):
            by_group[member['group_id']].append(member)
        selected = []
        download_bytes,decoded_bytes = 0,0
        all_keys = set()
        retired_owned_rows = 0
        for group in plan['groups']:
            check_time()
            retired_members = (group['selected_rows'] < 0)
            members = by_group[group['group_id']]
            expected = {} if retired_members else {identity(member_row(member)):member for member in members}
            if not retired_members and len(expected)!=group['selected_rows']: raise ExportError('query_member_count')
            seen = set()
            group_keys = set()
            for obj in group['objects']:
                check_time()
                key = obj['object_key']
                if not key.startswith(prefix.rstrip('/')+'/'): raise ExportError('query_object_prefix')
                remaining = max_bytes-download_bytes
                if remaining<=0: raise ExportError('query_download_budget')
                data = store.get(key,remaining)
                download_bytes += len(data)
                if sha(data)!=obj['file_sha256']: raise ExportError('query_object_checksum')
                remaining = max_bytes-decoded_bytes
                if remaining<=0: raise ExportError('query_decode_budget')
                table = read_parquet(data,obj['row_count'],remaining)
                decoded_bytes += table.nbytes
                if decoded_bytes>max_bytes: raise ExportError('query_decode_budget')
                keys = [identity(row) for row in table.select(['op_date','operation_id','entry_no']).to_pylist()]
                if any(key in group_keys or key in all_keys for key in keys):
                    raise ExportError('query_duplicate_or_extra')
                self_members = table.select(['payload_text','payload_sha256','member_tuple_text']).to_pylist()
                verify_table(table,self_members,obj)
                group_keys.update(keys)
                # Full object verified first; only the authorized requested user/scope (plus linked aliases) enters DuckDB.
                owned = table.filter(pc.and_(pc.is_in(table['user_id'],value_set=alias_array),pc.equal(table['scope'],scope)))
                if retired_members:
                    retired_owned_rows += owned.num_rows
                else:
                    for row in owned.select(['op_date','operation_id','entry_no','payload_text','payload_sha256','member_tuple_text']).to_pylist():
                        key = identity(row)
                        if key not in expected or key in seen or any(row[field]!=expected[key][field]
                            for field in ['payload_text','payload_sha256','member_tuple_text']):
                            raise ExportError('query_owned_membership')
                        seen.add(key)
                selected.append(owned)
            if not retired_members and seen!=set(expected): raise ExportError('query_missing_entries')
            all_keys.update(group_keys)
        hot = by_group['hot']
        if len(hot)!=plan['hot_rows']: raise ExportError('query_hot_count')
        hot_rows = [member_row(member) for member in hot]
        if any(identity(row) in all_keys or row['user_id'] not in aliases or row['scope']!=scope for row in hot_rows):
            raise ExportError('query_hot_identity')
        if hot_rows:
            hot_table = pa.Table.from_pylist(hot_rows,schema=SCHEMA)
            decoded_bytes += hot_table.nbytes
            if decoded_bytes>max_bytes: raise ExportError('query_decode_budget')
            selected.append(hot_table)
        check_time()
        table = pa.concat_tables(selected) if selected else pa.Table.from_pylist([],schema=SCHEMA)
        engine = duckdb.connect(config={'enable_external_access':'false','memory_limit':'128MB','threads':'1','max_temp_directory_size':'0B'})
        engine.register('verified_ledger',table)
        alias_placeholders = ','.join('?' for _ in aliases)
        effective_source_rows = plan['source_rows'] + retired_owned_rows
        if totals:
            if table.num_rows != effective_source_rows:
                raise ExportError('query_source_count')
            cursor = engine.execute(f'''SELECT asset_type,asset_id,sum(delta) AS net_delta,count(*) AS entry_count
              FROM verified_ledger WHERE user_id IN ({alias_placeholders}) AND scope=? AND op_date BETWEEN ? AND ?
              GROUP BY asset_type,asset_id ORDER BY asset_type,asset_id LIMIT ?''',
              [*aliases,scope,first_day,last_day,result_limit+1])
        else:
            cursor = engine.execute(f'''SELECT operation_id,entry_no,op_date,asset_type,asset_id,delta,balance_after,created_at,
          json_extract_string(payload_text,'$.rule_version') AS rule_version
          FROM verified_ledger WHERE user_id IN ({alias_placeholders}) AND scope=? AND op_date BETWEEN ? AND ?
          ORDER BY op_date,created_at,operation_id,entry_no LIMIT ?''',
          [*aliases,scope,first_day,last_day,result_limit+1])
        columns = [column[0] for column in cursor.description]
        rows = [dict(zip(columns,row)) for row in cursor.fetchall()]
        truncated = len(rows)>result_limit
        if totals and (truncated or sum(row['entry_count'] for row in rows)!=effective_source_rows):
            raise ExportError('query_totals_incomplete')
        if require_complete and (truncated or (not totals and len(rows)!=effective_source_rows)):
            raise ExportError('query_result_incomplete')
        rows = rows[:result_limit]
        if include_source and not totals:
            hot_keys = {identity(row) for row in hot_rows}
            for row in rows:
                row['source'] = 'postgres_hot' if identity(row) in hot_keys else 'verified_archive'
        if reconcile:
            if not effective_source_rows:
                raise ExportError('query_reconciliation_empty_ledger')
            operations = {(row['operation_id'],row['op_date']): row['ledger_entry_count']
                          for row in response['operations']}
            entries = engine.execute('''SELECT operation_id,op_date,count(*) AS entries,
                count(DISTINCT entry_no),min(entry_no),max(entry_no)
                FROM verified_ledger GROUP BY operation_id,op_date''').fetchall()
            for operation, day, count, unique_count, first_entry, last_entry in entries:
                if (operation,day) not in operations or (unique_count,first_entry,last_entry)!=(count,1,count):
                    raise ExportError('query_reconciliation_operation_membership')
                expected_count = operations.pop((operation,day))
                if expected_count is not None and count != expected_count:
                    raise ExportError('query_reconciliation_operation_entry_count')
            if any(count for count in operations.values()):
                raise ExportError('query_reconciliation_operation_entry_count')
            expected = {(row['asset_type'],row['asset_id']): row['balance'] for row in response['balances']}
            actual = {(row['asset_type'],row['asset_id']): row['net_delta'] for row in rows if row['net_delta']}
            if actual != expected:
                raise ExportError('query_reconciliation_balance_mismatch')
            inconsistent = engine.execute('''SELECT 1 FROM (
                SELECT balance_after,sum(delta) OVER (
                    PARTITION BY asset_type,asset_id ORDER BY ledger_id,op_date,operation_id,entry_no
                    ROWS UNBOUNDED PRECEDING
                ) AS expected_balance FROM verified_ledger
            ) WHERE balance_after<>expected_balance LIMIT 1''').fetchone()
            if inconsistent:
                raise ExportError('query_reconciliation_running_balance_mismatch')
        check_time()
        if not database.finish(query_id,True,len(rows)):
            raise ExportError('query_lease_lost')
        result = {'status':'success','query_id':query_id,('asset_totals' if totals else 'entries'):rows,'truncated':truncated,
                'coverage':{'archive_groups':len(plan['groups']),'objects':plan['object_count'],
                            'hot_rows':plan['hot_rows'],'source_rows':effective_source_rows,
                            'complete_for_planned_range':not truncated and (totals or len(rows)==effective_source_rows),
                            'download_bytes':download_bytes,'decoded_bytes':decoded_bytes,
                            'snapshot':'repeatable-read plan; later commits excluded'}}
        if reconcile:
            unknown_counts = sum(
                row['ledger_entry_count'] is None for row in response['operations'])
            result['operations_without_recorded_entry_count'] = unknown_counts
            result['reconciliation'] = ('balance_matches_entry_counts_incomplete' if unknown_counts
                                        else 'full_history_matches_balance')
        return result
    except Exception as error:
        if planned:
            try:
                code = str(error).upper() if isinstance(error,ExportError) else 'QUERY_FAILED'
                database.finish(query_id,False,0,code)
            except Exception:
                pass  # No partial result is returned even if audit finalization loses the DB.
        raise
    finally:
        if engine is not None: engine.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bucket',required=True)
    parser.add_argument('--prefix',required=True)
    parser.add_argument('--owner',required=True,type=uuid.UUID)
    parser.add_argument('--scope',required=True)
    parser.add_argument('--from-date',required=True,type=date.fromisoformat)
    parser.add_argument('--to-date',required=True,type=date.fromisoformat)
    parser.add_argument('--limit',type=int,default=2000)
    parser.add_argument('--totals',action='store_true',help='Return net deltas by asset across the verified date range.')
    parser.add_argument('--reconcile',action='store_true',
                        help='Check complete scope history against PostgreSQL balances from the same snapshot.')
    parser.add_argument('--require-complete',action='store_true',help='Fail if the result would omit rows.')
    parser.add_argument('--include-source',action='store_true',help='Label each ledger entry as hot or verified archive.')
    parser.add_argument('--max-bytes',type=int,default=32*1024*1024)
    parser.add_argument('--deadline-seconds',type=int,default=300)
    args = parser.parse_args()
    database = None
    try:
        database = QueryDatabase(os.environ['C277_QUERY_DSN'])
        client = boto3.client('s3',endpoint_url=os.environ.get('C277_S3_ENDPOINT'),
                              config=Config(connect_timeout=5,read_timeout=20,retries={'mode':'standard','max_attempts':3}))
        result = query_ledger(database,ObjectStore(client,args.bucket),args.prefix,args.owner,args.scope,
            args.from_date,args.to_date,args.limit,args.max_bytes,args.deadline_seconds,
            totals=args.totals,reconcile=args.reconcile,
            require_complete=args.require_complete,include_source=args.include_source)
        print(json.dumps(result,default=lambda value:value.isoformat()))
        return 2 if result.get('reconciliation') == 'balance_matches_entry_counts_incomplete' else 0
    except Exception as error:
        print(json.dumps({'status':'failed','error_type':type(error).__name__,
                          'query_id':getattr(database,'last_query_id',None),
                          'code':str(error) if isinstance(error,ExportError) else 'query_failed'}))
        return 1
    finally:
        if database is not None: database.close()


if __name__ == '__main__':
    raise SystemExit(main())
