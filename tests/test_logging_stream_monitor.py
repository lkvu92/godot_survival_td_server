from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import logging_stream_monitor as monitor


class WorkerMonitorTests(unittest.TestCase):
    def test_real_child_capture(self):
        result=monitor.collect_command([sys.executable,'-c',"print('sample')"],timeout_seconds=5)
        self.assertEqual(result,b'sample\n' if sys.platform!='win32' else b'sample\r\n')

    def test_real_child_failure_is_redacted(self):
        with self.assertRaisesRegex(ValueError,'^collection_failed$'):
            monitor.collect_command([sys.executable,'-c',"import sys; print('private-secret',file=sys.stderr); sys.exit(3)"],timeout_seconds=5)

    def test_real_child_timeout_terminates(self):
        started=time.monotonic()
        with self.assertRaisesRegex(ValueError,'^collection_timeout$'):
            monitor.collect_command([sys.executable,'-c','import time; time.sleep(30)'],timeout_seconds=.1)
        self.assertLess(time.monotonic()-started,10)

    def test_real_child_output_limit(self):
        with self.assertRaisesRegex(ValueError,'^collection_output$'):
            monitor.collect_command([sys.executable,'-c',"import sys; sys.stdout.write('x'*100000)"],timeout_seconds=5,max_bytes=100)

    def test_journal_selection_no_shell_and_bounded_arguments(self):
        with patch.object(monitor,'collect_command',return_value=b'') as collect:
            monitor.collect_journal('ttl-log-worker.service','ttl-log-worker',1800,10)
            command=collect.call_args.args[0]
            self.assertIn('--unit=ttl-log-worker.service',command)
            self.assertIn('SYSLOG_IDENTIFIER=ttl-log-worker',command)
            self.assertIn('--since=-1800s',command)
            self.assertIn('--lines=10000',command)
        with patch.object(monitor.subprocess,'Popen') as spawn:
            for unit,identifier,window in [('bad;command.service','worker',10),('worker.service','bad=selector',10),('worker.service','worker',0)]:
                with self.assertRaises(ValueError): monitor.collect_journal(unit,identifier,window,10)
            spawn.assert_not_called()

    def invoke(self,data,extra=None,error=None,append=()):
        arguments=['--unit','worker.service','--identifier','worker','--window-seconds','1800',
            '--timeout-seconds','10','--max-age-seconds','60','--max-cycle-ms','1000',
            '--busy-cycles','3','--future-skew-seconds','1']
        if extra:
            index=arguments.index(extra[0]); arguments[index+1]=extra[1]
        output=io.StringIO()
        with patch.object(monitor,'collect_journal',return_value=data,side_effect=error) as collect,redirect_stdout(output):
            code=monitor.main(arguments+list(append))
        return code,json.loads(output.getvalue()),collect.call_count,output.getvalue()

    def test_healthy_alert_and_invalid_capture(self):
        record=dict(run_id=str(uuid.uuid4()),observed_at_ms=time.time_ns()//1000000,
                    status='ok',cycle=1,cycle_duration_ms=10,processing_status='idle',known_missing_sample_count=0)
        self.assertEqual(self.invoke(json.dumps(record).encode())[0],0)
        code,result,_,_=self.invoke(b'')
        self.assertEqual(code,2)
        self.assertEqual(result['reasons'],['NO_PROCESSING_STATUS'])
        code,result,_,output=self.invoke(b'private-secret')
        self.assertEqual(code,1)
        self.assertEqual(result['stage'],'evaluation')
        self.assertNotIn('private-secret',output)

    def test_collection_error_and_invalid_threshold_never_appear_healthy(self):
        code,result,_,output=self.invoke(b'',error=RuntimeError('private-secret'))
        self.assertEqual(code,1)
        self.assertEqual(result['stage'],'collection')
        self.assertNotIn('private-secret',output)
        code,result,calls,_=self.invoke(b'',extra=('--max-age-seconds','0'))
        self.assertEqual(code,1)
        self.assertEqual(result['stage'],'configuration')
        self.assertEqual(calls,0)

    def test_spool_disk_preserves_journal_status_and_redacts_path(self):
        record=dict(run_id=str(uuid.uuid4()),observed_at_ms=time.time_ns()//1000000,
                    status='ok',cycle=1,cycle_duration_ms=10,processing_status='idle',known_missing_sample_count=0)
        data=json.dumps(record).encode()
        with TemporaryDirectory() as directory:
            path=Path(directory)
            measured=monitor.observe_spool_disk(path,100)
            self.assertGreater(measured['total_bytes'],0)
            self.assertLessEqual(measured['free_bytes'],measured['total_bytes'])
            args=['--spool-path',str(path),'--min-spool-free-bytes','100']
            with patch.object(monitor.shutil,'disk_usage',return_value=(1000,900,100)):
                code,result,_,_=self.invoke(data,append=args)
                self.assertEqual(code,0)
                self.assertEqual(result['spool_disk']['free_bytes'],100)
            with patch.object(monitor.shutil,'disk_usage',return_value=(1000,901,99)):
                code,result,_,_=self.invoke(data,append=args)
                self.assertEqual(code,2)
                self.assertEqual(result['reasons'],['SPOOL_DISK_LOW'])
            args[1]=str(path/'private-marker')
            code,result,_,output=self.invoke(data,append=args)
            self.assertEqual(code,2)
            self.assertEqual(result['reasons'],['SPOOL_DISK_UNAVAILABLE'])
            self.assertEqual(result['processing_records'],1)
            self.assertNotIn('private-marker',output)
            code,_,calls,_=self.invoke(data,append=args[:2])
            self.assertEqual((code,calls),(1,0))

    def test_timer_monitor_publishes_health_and_replaces_failed_observation(self):
        with TemporaryDirectory() as directory:
            path=Path(directory)/'ttl_c277_worker.prom'
            args=['--textfile-dir',directory]
            code,_,_,_=self.invoke(b'',append=args)
            self.assertEqual(code,2)
            self.assertIn('ttl_c277_worker_probe_attention 1',path.read_text())
            self.assertIn('ttl_c277_worker_upload_failures 0',path.read_text())
            code,_,_,_=self.invoke(b'',append=args,error=RuntimeError('private'))
            self.assertEqual(code,1)
            metrics=path.read_text()
            self.assertIn('ttl_c277_worker_probe_available 0',metrics)
            self.assertNotIn('upload_failures',metrics)
            self.assertNotIn('private',metrics)
            code,result,_,_=self.invoke(b'',append=['--textfile-dir',str(Path(directory)/'missing')])
            self.assertEqual(code,1)
            self.assertTrue(result['textfile_publication_failed'])
            self.assertEqual(result['reasons'],['NO_PROCESSING_STATUS'])


if __name__=='__main__': unittest.main()
