"""Audit PostgreSQL authority to remove or rewrite C277 replay records."""
import argparse
import json


def audit(conn, roles):
    conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
    rows = conn.execute(
        """
        WITH requested(role_name) AS (SELECT unnest(%s::text[])),
        targets(relation_name) AS (VALUES
            ('log_economy.resource_operation'),
            ('log_economy.profile_command_receipt')
        )
        SELECT requested.role_name, targets.relation_name,
               r.oid IS NOT NULL AS role_present,
               c.oid IS NOT NULL AS relation_present,
               owner.rolname AS relation_owner,
               coalesce(r.rolsuper,false) AS superuser,
               coalesce(pg_has_role(r.oid,c.relowner,'MEMBER'),false) AS owner_membership,
               coalesce(pg_has_role(r.oid,n.nspowner,'MEMBER'),false) AS schema_owner_membership,
               coalesce(has_table_privilege(r.oid,c.oid,'DELETE'),false) AS can_delete,
               coalesce(has_table_privilege(r.oid,c.oid,'TRUNCATE'),false) AS can_truncate,
               coalesce(has_any_column_privilege(r.oid,c.oid,'UPDATE'),false) AS can_update,
               EXISTS (
                   SELECT 1 FROM pg_roles member
                   WHERE member.oid<>r.oid AND pg_has_role(r.oid,member.oid,'MEMBER')
                     AND (member.rolsuper OR has_table_privilege(member.oid,c.oid,'DELETE')
                          OR has_table_privilege(member.oid,c.oid,'TRUNCATE')
                          OR has_any_column_privilege(member.oid,c.oid,'UPDATE'))
               ) AS privileged_membership
        FROM requested CROSS JOIN targets
        LEFT JOIN pg_roles r ON r.rolname=requested.role_name
        LEFT JOIN pg_class c ON c.oid=to_regclass(targets.relation_name)
        LEFT JOIN pg_namespace n ON n.oid=c.relnamespace
        LEFT JOIN pg_roles owner ON owner.oid=c.relowner
        ORDER BY requested.role_name, targets.relation_name
        """,
        (sorted(set(roles)),),
    )
    names = [column.name for column in rows.description]
    checks = [dict(zip(names, row)) for row in rows.fetchall()]
    ready = bool(checks) and all(
        row["role_present"] and row["relation_present"]
        and not any(row[field] for field in (
            "superuser", "owner_membership", "schema_owner_membership",
            "can_delete", "can_truncate", "can_update", "privileged_membership",
        ))
        for row in checks
    )
    return {"status": "PASS" if ready else "BLOCKED", "checks": checks}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--role", action="append", required=True, help="Operational role to audit, repeatable")
    args = parser.parse_args()
    import psycopg

    with psycopg.connect("", connect_timeout=10, application_name="c277_replay_role_audit") as conn:
        report = audit(conn, args.role)
    print(json.dumps(report, indent=2))
    return 0 if report["status"] == "PASS" else 2


if __name__ == "__main__":
    raise SystemExit(main())
