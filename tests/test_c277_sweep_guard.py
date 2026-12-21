"""Regression for the CRLF metadata definition on a throwaway cluster."""
from pathlib import Path
import subprocess
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]


class SweepGuard(unittest.TestCase):
    def test_guard(self):
        cid = subprocess.check_output(
            [
                "docker",
                "run",
                "--rm",
                "-d",
                "--network",
                "none",
                "-e",
                "POSTGRES_HOST_AUTH_METHOD=trust",
                "ttl-postgres-backrest:16.15-1",
            ],
            text=True,
        ).strip()
        try:
            for _ in range(60):
                if not subprocess.call(
                    [
                        "docker",
                        "exec",
                        cid,
                        "pg_isready",
                        "-h",
                        "127.0.0.1",
                        "-U",
                        "postgres",
                    ],
                    stdout=subprocess.DEVNULL,
                ):
                    break
                time.sleep(0.5)

            def sql(data):
                subprocess.run(
                    [
                        "docker",
                        "exec",
                        "-i",
                        cid,
                        "psql",
                        "-qX",
                        "-v",
                        "ON_ERROR_STOP=1",
                        "-U",
                        "postgres",
                    ],
                    input=data,
                    check=True,
                )

            sql((ROOT / "tests/fixtures/c277_sweep_guard_init.sql").read_bytes())
            source = (ROOT / "migrations/277_profile_commands.sql").read_text(
                "utf8"
            ).split("END $$;", 1)[0] + "END $$; COMMIT;"
            sql(source.replace("\n", "\r\n").encode())
            patch = (
                ROOT / "migrations/372_sweep_daily_progress_guard.sql"
            ).read_bytes()
            sql(patch)
            sql(patch)
            sql((ROOT / "tests/fixtures/c277_sweep_guard_check.sql").read_bytes())
        finally:
            subprocess.run(["docker", "rm", "-f", cid], check=True)


if __name__ == "__main__":
    unittest.main()
