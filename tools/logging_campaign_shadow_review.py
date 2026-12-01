"""Summarize committed Campaign shadow outcomes for operator review."""

import argparse
from datetime import datetime, timedelta, timezone
import json

import psycopg


def summarize(rows, reason_rows=()):
    cohorts = {}
    for build, rule, observed, enforced, count in rows:
        cohort = cohorts.setdefault((build, rule), {
            "client_build": build, "rule_version": rule, "matches": 0,
            "flagged_but_accepted": 0, "outcomes": [], "flagged_but_accepted_reasons": [],
            "coverage": {"evaluated": 0, "not_observed": 0},
        })
        cohort["matches"] += count
        coverage = cohort["coverage"]
        coverage["not_observed" if observed == "not_observed" else "evaluated"] += count
        if observed == "flagged" and enforced == "accepted":
            cohort["flagged_but_accepted"] += count
        cohort["outcomes"].append({
            "observed_verdict": observed, "enforcement_decision": enforced, "matches": count,
        })
    for cohort in cohorts.values():
        coverage = cohort["coverage"]
        coverage["evaluated_fraction"] = coverage["evaluated"] / cohort["matches"]
        for outcome in cohort["outcomes"]:
            outcome["fraction"] = outcome["matches"] / cohort["matches"]
    for build, rule, reason, count in reason_rows:
        cohort = cohorts[(build, rule)]
        cohort["flagged_but_accepted_reasons"].append({"reason_code":reason,"matches":count,
            "fraction_of_flagged_but_accepted":count / cohort["flagged_but_accepted"]})
    return list(cohorts.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-at", required=True, type=datetime.fromisoformat)
    parser.add_argument("--through-at", required=True, type=datetime.fromisoformat,
                        help="Exclusive end of the observation window")
    parser.add_argument("--with-reasons", action="store_true", help="Break down accepted flagged matches by reason")
    parser.add_argument("--with-settlement-coverage", action="store_true", help="Count all Campaign settlements in the window")
    args = parser.parse_args()
    if args.from_at.utcoffset() is None or args.through_at.utcoffset() is None:
        parser.error("Both boundaries require timezone offsets.")
    first = args.from_at.astimezone(timezone.utc)
    last = args.through_at.astimezone(timezone.utc)
    if not timedelta(0) < last - first <= timedelta(days=31):
        parser.error("Choose a positive window of at most 31 days.")
    try:
        with psycopg.connect(connect_timeout=5, options="-c statement_timeout=10000 "
                             "-c default_transaction_read_only=on") as conn:
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            rows = conn.execute("""
                SELECT * FROM log_economy.campaign_wave_shadow_counts(%s,%s)
                ORDER BY client_build NULLS FIRST,rule_version,observed_verdict,enforcement_decision
                LIMIT 10001
            """, (first, last)).fetchall()
            reason_rows = conn.execute("""
                SELECT * FROM log_economy.campaign_wave_shadow_reason_counts(%s,%s)
                ORDER BY client_build NULLS FIRST,rule_version,reason_code LIMIT 10001
            """, (first, last)).fetchall() if args.with_reasons else []
            settlement = conn.execute("""
                SELECT * FROM log_economy.campaign_wave_shadow_settlement_coverage(%s,%s)
            """, (first,last)).fetchone() if args.with_settlement_coverage else None
    except psycopg.Error:
        parser.exit(1, "Campaign shadow observation failed.\n")
    if len(rows) > 10000 or len(reason_rows) > 10000:
        parser.exit(1, "Too many outcome groups. Select a shorter window.\n")
    report = {"mode": "campaign", "from_at": first.isoformat(),
              "through_at_exclusive": last.isoformat(), "cohorts": summarize(rows,reason_rows)}
    if settlement is not None:
        settled, evaluated, not_observed, missing = settlement
        report["settlement_coverage"] = dict(settled=settled,evaluated=evaluated,not_observed=not_observed,
                                             missing_observation=missing,
                                             evaluated_fraction=evaluated/settled if settled else None)
    print(json.dumps(report))


if __name__ == "__main__":
    main()
