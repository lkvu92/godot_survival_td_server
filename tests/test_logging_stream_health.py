import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('worker_health',ROOT/'tools/logging_stream_health.py')
health=importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)
NOW=2000000


def row(**changes):
    return dict(dict(run_id=str(uuid.uuid4()),observed_at_ms=NOW,elapsed_ms=10,
        cycle=1,status='ok',processing_status='idle',cycle_duration_ms=10,
        known_missing_sample_count=0),**changes)


def evaluate(records,**changes):
    options=dict(now_ms=NOW,max_age_ms=60000,max_cycle_ms=1000,busy_cycles=3,future_skew_ms=1000)
    options.update(changes)
    return health.evaluate(records,**options)


class WorkerHealthTests(unittest.TestCase):
    def test_fresh_processing_is_healthy(self):
        self.assertEqual(evaluate([row()])['status'],'healthy')

    def test_missing_and_stale_are_alerts(self):
        self.assertEqual(evaluate([])['reasons'],['NO_PROCESSING_STATUS'])
        self.assertIn('STALE_PROCESSING_STATUS',evaluate([row(observed_at_ms=NOW-60001)])['reasons'])

    def test_latest_failure_and_new_success(self):
        failed=row(status='failed',error_type='RedisError')
        self.assertIn('LATEST_RUN_FAILED',evaluate([failed])['reasons'])
        self.assertEqual(evaluate([failed,row()])['status'],'healthy')

    def test_attention_gap_and_recovery_status(self):
        for changes in [dict(status='attention'),dict(known_missing_sample_count=1),dict(processing_status='needs_recovery')]:
            self.assertIn('RECOVERY_ATTENTION',evaluate([row(**changes)])['reasons'])

    def test_slow_cycle_uses_explicit_threshold(self):
        self.assertIn('SLOW_CYCLE',evaluate([row(cycle_duration_ms=1001)])['reasons'])
        self.assertEqual(evaluate([row(cycle_duration_ms=1000)])['status'],'healthy')

    def test_busy_across_runs_and_duplicate_safety(self):
        busy=[row(processing_status='busy') for _ in range(3)]
        self.assertIn('SUSTAINED_BUSY',evaluate(busy)['reasons'])
        result=evaluate([busy[0]]*5)
        self.assertEqual(result['busy_streak'],1)
        self.assertNotIn('SUSTAINED_BUSY',result['reasons'])
        self.assertEqual(evaluate(busy+[row()])['busy_streak'],0)

    def test_conflicting_duplicate_fails_closed(self):
        value=row()
        with self.assertRaises(ValueError): evaluate([value,dict(value,processing_status='busy')])

    def test_future_clock_threshold(self):
        self.assertIn('CLOCK_FUTURE',evaluate([row(observed_at_ms=NOW+1001)])['reasons'])
        self.assertEqual(evaluate([row(observed_at_ms=NOW+1000)])['status'],'healthy')

    def test_cleanup_cannot_mask_stale_or_missing_processing(self):
        cleanup=row(mode='cleanup')
        self.assertEqual(evaluate([cleanup])['reasons'],['NO_PROCESSING_STATUS'])
        result=evaluate([row(observed_at_ms=NOW-60001),cleanup])
        self.assertIn('STALE_PROCESSING_STATUS',result['reasons'])

    def test_invalid_record_types_and_limits(self):
        for changes in [dict(cycle=True),dict(cycle_duration_ms=-1),dict(run_id='secret-invalid'),
                        dict(known_missing_sample_count=501),dict(status='unknown')]:
            with self.assertRaises((ValueError,TypeError)): evaluate([row(**changes)])
        for changes in [dict(max_age_ms=0),dict(busy_cycles=True),dict(future_skew_ms=-1)]:
            with self.assertRaises(ValueError): evaluate([row()],**changes)

    def test_reader_bounds_bytes_lines_records_and_malformed_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'capture.jsonl'
            for setting,limit,body in [('MAX_BYTES',3,b'1234'),('MAX_LINE',3,b'1234\n'),
                                       ('MAX_RECORDS',1,b'{}\n{}\n')]:
                path.write_bytes(body)
                with patch.object(health,setting,limit),self.assertRaises(ValueError): health.read_records(path)
            path.write_text('{invalid-private-secret}',encoding='utf-8')
            with self.assertRaises(ValueError): health.read_records(path)

    def test_cli_exit_codes_and_redaction(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'capture.jsonl'
            command=[sys.executable,str(ROOT/'tools/logging_stream_health.py'),'--input',str(path),
                '--max-age-seconds','60','--max-cycle-ms','1000','--busy-cycles','3','--future-skew-seconds','1']
            for body,expected in [(json.dumps(row(observed_at_ms=time.time_ns()//1000000)),0),
                                  ('',2),('{invalid-private-secret}',1)]:
                path.write_text(body,encoding='utf-8')
                result=subprocess.run(command,capture_output=True,text=True,timeout=10)
                self.assertEqual(result.returncode,expected,result.stdout+result.stderr)
                self.assertNotIn('invalid-private-secret',result.stdout+result.stderr)
                json.loads(result.stdout)


if __name__=='__main__': unittest.main()
