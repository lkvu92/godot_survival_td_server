"""Apply the verified application SQL sequence to an isolated PostgreSQL database."""
import argparse
import csv
import hashlib
from pathlib import Path
import subprocess

from logging_dev_prepare import MIGRATIONS

ROOT = Path(__file__).resolve().parents[1]
MIGRATION_DIR = ROOT / "migrations"
SEPARATE_ROLE_SQL = {
    "277_runtime_role.sql", "277_compactor_role.sql", "277_export_role.sql",
    "334_thien_dao_runtime_role.sql", "350_tribulation_profile_audit_runtime_grant.sql",
}


def migration_sequence():
    extra_277 = sorted(p.name for p in MIGRATION_DIR.glob("277_*.sql")
                       if p.name not in MIGRATIONS and p.name not in SEPARATE_ROLE_SQL)
    numbered = sorted(p.name for p in MIGRATION_DIR.glob("[23][0-9][0-9]_*.sql")
                      if p.name not in MIGRATIONS and p.name not in SEPARATE_ROLE_SQL and p.name not in extra_277)
    return [*MIGRATIONS, *extra_277, *numbered]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--container", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    if args.container == "ttl-data-dev-postgres-1" or args.database == "nakama":
        parser.error("Refusing the existing dev database. Use an isolated named database.")
    if not args.container.startswith("ttl-prod-"):
        parser.error("Container must be an explicitly named production rebuild test container.")
    args.report.parent.mkdir(parents=True, exist_ok=True)
    sequence = migration_sequence()
    with args.report.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["file", "sha256", "status", "detail"])
        for name in sequence:
            raw = (MIGRATION_DIR / name).read_bytes()
            result = subprocess.run(
                ["docker", "exec", "-i", args.container, "psql", "-Xq", "-v", "ON_ERROR_STOP=1",
                 "-U", "nakama", "-d", args.database],
                input=raw.decode("utf-8"), text=True, encoding="utf-8", errors="replace", capture_output=True)
            status = "OK" if result.returncode == 0 else "FAIL"
            detail = " ".join(result.stderr.splitlines()[-3:])[:500] if result.returncode else ""
            writer.writerow([name, hashlib.sha256(raw).hexdigest(), status, detail])
            handle.flush()
            print(f"{status} {name}")
            if result.returncode:
                raise SystemExit(1)
    print(f"Applied {len(sequence)} application SQL files. Runtime role grants are a separate step.")


if __name__ == "__main__":
    main()
