"""Read-only P1.2 backlog snapshot. No user IDs, keys or payloads in report."""
import json
from c277_p01_sql import DEV, REPORT, docker

SQL = """
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='30s';
WITH settings AS (
 SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date AS today,
 (SELECT count(*) FROM log_economy.resource_retention_hold WHERE released_at IS NULL) holds
), daily AS (
 SELECT m.op_date, count(*) AS members,sum(pg_column_size(m)) AS row_bytes,
 sum(octet_length(m.payload_text)) AS logical_payload_bytes,
 count(distinct m.batch_id) AS batches,
 count(*) FILTER(WHERE b.marked_at IS NULL OR b.verified_at IS NULL OR b.status<>'marked') AS unverified,
 count(*) FILTER(WHERE cs.batch_id IS NULL) AS missing_revision_source
 FROM log_economy.resource_export_member m
 LEFT JOIN log_economy.resource_export_batch b USING(batch_id)
 LEFT JOIN log_economy.resource_archive_day a ON a.op_date=m.op_date
 LEFT JOIN log_economy.resource_compaction_source cs ON cs.revision_id=a.revision_id AND cs.batch_id=m.batch_id
 GROUP BY m.op_date
), guarded AS (
 SELECT d.*,d.op_date<s.today-7 AS old_enough,
 EXISTS(SELECT FROM log_economy.resource_retired_week rw WHERE d.op_date>=rw.week_start
        AND d.op_date<rw.week_start+7) AS retired,
 EXISTS(SELECT FROM log_economy.resource_archive_day ad WHERE ad.op_date=d.op_date) AS archived,
 EXISTS(SELECT FROM log_economy.resource_compaction_quarantine q WHERE q.op_date=d.op_date) AS quarantined,
 s.holds>0 AS held
 FROM daily d CROSS JOIN settings s
), classified AS (
 SELECT *,old_enough AND retired AND archived AND NOT quarantined AND NOT held AS sql_candidate
 FROM guarded
)
SELECT jsonb_build_object('as_of_utc',today,'holds',holds,
 'retired_weeks',(select jsonb_agg(week_start order by week_start) from log_economy.resource_retired_week),
 'quarantine_days',(select count(distinct op_date) from log_economy.resource_compaction_quarantine),
 'member_relation_bytes',pg_total_relation_size('log_economy.resource_export_member'),
 'member_index_bytes',pg_indexes_size('log_economy.resource_export_member'),
 'days',coalesce((select jsonb_agg(to_jsonb(c) order by c.op_date) from classified c),'[]'))
FROM settings;
COMMIT;
"""


if __name__ == "__main__":
    report = json.loads(
        docker(
            "exec",
            "-i",
            DEV,
            "psql",
            "-XqAt",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "nakama",
            data=SQL.encode(),
        )
    )
    days = report["days"]
    report["totals"] = {
        k: sum(d[k] for d in days)
        for k in (
            "members",
            "row_bytes",
            "logical_payload_bytes",
            "batches",
            "unverified",
            "missing_revision_source",
        )
    }
    for k in ("old_enough", "retired", "archived", "quarantined", "held", "sql_candidate"):
        report["totals"][k] = sum(d["members"] for d in days if d[k])
    print(report["as_of_utc"], report["totals"])
    REPORT.with_name("C277_P12_BACKLOG.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf8"
    )
