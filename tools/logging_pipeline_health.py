"""Read-only C277 pipeline observations and explicit operator threshold alerts."""
import argparse
from datetime import date
import json
import os

import psycopg
from psycopg.rows import dict_row


class HealthError(Exception):
    pass


class HealthDatabase:
    def __init__(self,dsn):
        self.connection=psycopg.connect(dsn,autocommit=True,row_factory=dict_row,connect_timeout=5,
                                        options='-c statement_timeout=10000')

    def close(self):
        self.connection.close()

ARCHIVER_METRICS = {'cluster_wal_archived_segments','cluster_wal_archive_failures',
                    'cluster_wal_last_archive_epoch','cluster_wal_last_archive_failure_epoch',
                    'cluster_wal_archive_failure_pending','cluster_wal_archiver_inactive'}
PIPELINE_METRICS = {'unexported_rows','oldest_unexported_seconds','unfinished_export_batches',
           'expired_export_leases','oldest_unfinished_export_seconds','planned_compaction_jobs',
           'expired_compaction_leases','obsolete_base_compaction_jobs','planned_archive_queries',
           'expired_query_leases','uncovered_raw_batches','oldest_uncovered_raw_seconds',
           'log_schema_physical_bytes','log_schema_index_bytes','database_physical_bytes',
           'resource_operation_rows','cluster_wal_bytes','cluster_wal_records',
           'match_session_metrics_available','match_session_rows','match_session_open_rows',
           'match_session_settled_rows','match_session_expired_rows','match_session_overdue_rows',
           'match_session_expiry_split_available','match_session_expired_with_abandon_marker_rows',
           'match_session_expired_without_abandon_marker_rows',
           'profile_command_receipt_metrics_available','profile_command_receipt_rows',
           'profile_command_receipt_physical_bytes','profile_command_receipt_oldest_seconds',
           'cluster_wal_full_page_images','cluster_wal_stats_reset_epoch','invalid_marked_batches'}
METRICS = PIPELINE_METRICS | ARCHIVER_METRICS


def observe(database,first_day,last_day,maximums=None):
    maximums={} if maximums is None else maximums
    if (type(first_day) is not date or type(last_day) is not date
            or not 0<=(last_day-first_day).days<=365
            or set(maximums)-METRICS
            or any(type(value) is not int or value<0 for value in maximums.values())):
        raise HealthError('health_invalid_options')
    with database.connection.transaction():
        database.connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        metrics=database.connection.execute('SELECT log_economy.resource_pipeline_health(%s,%s) AS metrics',
                                            (first_day,last_day)).fetchone()['metrics']
        archiver=database.connection.execute("""
            SELECT archived_count AS cluster_wal_archived_segments,
                   failed_count AS cluster_wal_archive_failures,
                   COALESCE(floor(extract(epoch FROM last_archived_time))::bigint,0) AS cluster_wal_last_archive_epoch,
                   COALESCE(floor(extract(epoch FROM last_failed_time))::bigint,0) AS cluster_wal_last_archive_failure_epoch,
                   (last_failed_time IS NOT NULL AND
                    (last_archived_time IS NULL OR last_failed_time > last_archived_time))::int
                       AS cluster_wal_archive_failure_pending,
                   (current_setting('archive_mode')='off' OR
                    (pg_is_in_recovery() AND current_setting('archive_mode')<>'always'))::int
                       AS cluster_wal_archiver_inactive
            FROM pg_catalog.pg_stat_archiver
        """).fetchone()
    if set(metrics)!=PIPELINE_METRICS or set(archiver)!=ARCHIVER_METRICS:
        raise HealthError('health_metric_schema')
    metrics.update(archiver)
    if any(type(value) is not int or value<0 for value in metrics.values()):
        raise HealthError('health_metric_schema')
    alerts=[]
    for key,value in sorted(maximums.items()):
        if key in ('match_session_expired_with_abandon_marker_rows',
                   'match_session_expired_without_abandon_marker_rows') and not metrics['match_session_expiry_split_available']:
            alerts.append(dict(metric=key,reason='unavailable'))
        elif key.startswith('match_session_') and key not in ('match_session_metrics_available', 'match_session_expiry_split_available') and not metrics['match_session_metrics_available']:
            alerts.append(dict(metric=key,reason='unavailable'))
        elif key.startswith('profile_command_receipt_') and key!='profile_command_receipt_metrics_available' and not metrics['profile_command_receipt_metrics_available']:
            alerts.append(dict(metric=key,reason='unavailable'))
        elif metrics[key]>value:
            alerts.append(dict(metric=key,observed=metrics[key],maximum=value))
    return dict(schema_version=1,status='alert' if alerts else 'observed',
                from_day=str(first_day),through_day=str(last_day),metrics=metrics,alerts=alerts)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--from-day',required=True,type=date.fromisoformat)
    parser.add_argument('--through-day',required=True,type=date.fromisoformat)
    parser.add_argument('--max',action='append',default=[],metavar='METRIC=INTEGER')
    args=parser.parse_args()
    database=None
    try:
        maximums={}
        for rule in args.max:
            key,separator,value=rule.partition('=')
            if not separator or key not in METRICS or key in maximums or not value.isascii() or not value.isdecimal():
                raise HealthError('health_invalid_threshold')
            maximums[key]=int(value)
        if not 0<=(args.through_day-args.from_day).days<=365:
            raise HealthError('health_invalid_options')
        database=HealthDatabase(os.environ['C277_HEALTH_DSN'])
        result=observe(database,args.from_day,args.through_day,maximums)
        print(json.dumps(result))
        return 2 if result['alerts'] else 0
    except Exception as error:
        print(json.dumps(dict(status='failed',code=str(error) if isinstance(error,HealthError) else 'health_failed',
                              error_type=type(error).__name__)))
        return 1
    finally:
        if database is not None: database.close()


if __name__=='__main__':
    raise SystemExit(main())
