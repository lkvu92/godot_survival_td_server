"""Backlog draining must stay bounded and use the guarded SQL function."""
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from logging_local_ops import _prune_match_backlog


class FakeConnection:
    def __init__(self, counts):
        self.counts = iter(counts)
        self.calls = []

    def execute(self, sql, params):
        self.calls.append((sql, params))
        return self

    def fetchone(self):
        return {'result': {'status': 'PASS', 'deleted_sessions': next(self.counts)}}


class PruneBacklogTests(unittest.TestCase):
    def test_drains_full_batches_and_stops_on_short_batch(self):
        conn = FakeConnection([2000, 2000, 7])
        result = _prune_match_backlog(conn, 14, max_batches=10)
        self.assertEqual(result, {'status': 'PASS', 'deleted_sessions': 4007,
                                  'batches': 3, 'backlog_possible': False})
        self.assertTrue(all('prune_terminal_match_sessions' in sql and '2000' in sql
                            and params == (14,) for sql, params in conn.calls))

    def test_reports_possible_backlog_at_batch_cap(self):
        conn = FakeConnection([2000, 2000])
        result = _prune_match_backlog(conn, 14, max_batches=2)
        self.assertTrue(result['backlog_possible'])
        self.assertEqual(result['deleted_sessions'], 4000)
        self.assertEqual(len(conn.calls), 2)


if __name__ == '__main__':
    unittest.main()
