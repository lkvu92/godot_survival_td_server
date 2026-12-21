"""Run 731 synthetic cohorts on a disposable PostgreSQL instance."""
import json
import subprocess
from c277_p22_age import cold, measure, psycopg, dict_row, ROOT


def main():
    cid, dsn = cold.start_temp_pg()
    try:
        with psycopg.connect(dsn, autocommit=True, row_factory=dict_row) as c:
            evidence = measure(c, 730)
            (ROOT / "docs/reports/C277_P310_AGE.json").write_text(
                json.dumps(evidence, indent=2)
            )
    finally:
        subprocess.run(["docker", "rm", "-f", cid], check=True)


if __name__ == "__main__":
    main()
