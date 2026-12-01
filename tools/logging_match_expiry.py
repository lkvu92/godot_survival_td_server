"""Expire one bounded batch of match sessions using PostgreSQL's clock."""
import argparse
import json

import psycopg


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--batch-limit', type=int, default=250)
    args = parser.parse_args()
    if not 1 <= args.batch_limit <= 1000:
        parser.error('--batch-limit must be between 1 and 1000')
    try:
        with psycopg.connect(connect_timeout=5) as connection:
            connection.execute("SET LOCAL statement_timeout = '10s'")
            expired, = connection.execute(
                'SELECT log_economy.expire_session_batch(%s)', (args.batch_limit,)
            ).fetchone()
    except psycopg.Error:
        print(json.dumps({'status': 'failed', 'code': 'match_expiry_failed'}))
        return 1
    print(json.dumps({'status': 'ok', 'expired_sessions': expired,
                      'batch_limit': args.batch_limit}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
