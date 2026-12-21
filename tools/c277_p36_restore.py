"""Run isolated PostgreSQL 16 backup and WAL replay. No mounts or network."""
import subprocess
import json

DRILL = r"""
set -eu
cd /tmp
mkdir repo
cat > /tmp/test.conf <<EOF
[global]
repo1-path=/tmp/repo
repo1-retention-full=2
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=$(head -c 32 /dev/urandom | base64)
repo1-bundle=$1
repo1-block=$1
compress-type=zst
start-fast=y
log-level-file=off
log-level-console=warn
lock-path=/tmp/lock
[ttl]
pg1-path=/tmp/db
pg1-socket-path=/tmp
EOF
back() { pgbackrest --config=/tmp/test.conf --stanza=ttl "$@"; }
initdb -D /tmp/db -A trust >/dev/null
cat >> db/postgresql.conf <<EOF
unix_socket_directories='/tmp'
listen_addresses=''
wal_compression=lz4
archive_mode=on
archive_timeout=120
archive_command='pgbackrest --config=/tmp/test.conf --stanza=ttl archive-push %p'
EOF
start() { pg_ctl -D /tmp/db -l /tmp/pglog -w start >/dev/null || { tail /tmp/pglog; exit 1; }; }
sql() { psql -XAtq -h /tmp -v ON_ERROR_STOP=1 -c "$1"; }
start
back stanza-create
sql "create table sample as select i,md5(i::text) note from generate_series(1,1500000) i"
sql "checkpoint" >/dev/null
sleep 2
back --type=full backup
sql "update sample set note='changed' where i<=1000"
sql "checkpoint" >/dev/null
sleep 2
back --type=incr backup
sql "insert into sample values(1500001,'replay')"
sql "select pg_create_restore_point('verified')" >/dev/null
sql "insert into sample values(1500002,'exclude')"
sql 'select pg_switch_wal()' >/dev/null
back check
pg_ctl -D /tmp/db -m fast -w stop >/dev/null
mv db original
back --type=name --target=verified --target-action=promote restore
start
test "$(sql "select count(*),count(*) filter(where note='changed'),count(*) filter(where note='replay'),count(*) filter(where note='exclude') from sample")" = '1500001|1000|1|0'
pg_ctl -D /tmp/db -m fast -w stop >/dev/null
du -sb repo/archive | cut -f1
back --output=json info
"""


def run(mode):
    proc = subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "--network=none",
            "--user",
            "postgres",
            "-i",
            "--entrypoint",
            "sh",
            "ttl-postgres-backrest:16.15-1",
            "-s",
            "--",
            mode,
        ],
        input=DRILL.encode(),
        stdout=subprocess.PIPE,
        timeout=180,
    )
    if proc.returncode:
        raise RuntimeError(proc.stdout.decode()[-1200:])
    backups = json.loads(proc.stdout.decode().splitlines()[-1])[0]["backup"]
    assert [b["type"] for b in backups] == ["full", "incr"]
    return dict(
        wal_repo_bytes=int(proc.stdout.decode().splitlines()[-2]),
        **{b["type"]: b["info"]["repository"]["delta"] for b in backups}
    )


if __name__ == "__main__":
    for mode in ("n", "y"):
        print(mode, run(mode), flush=True)
