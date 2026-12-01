"""Safety admission for the explicitly local additive preparation tool."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
import logging_dev_prepare as prepare


class DevPreparationSafetyTests(unittest.TestCase):
    def test_remote_daemon_cannot_use_matching_dev_container_names(self):
        for endpoint in ('ssh://remote', 'tcp://remote:2376'):
            with self.subTest(endpoint=endpoint), patch.dict(prepare.os.environ, {'DOCKER_HOST': endpoint}):
                with self.assertRaisesRegex(RuntimeError, '^C277_LOCAL_DOCKER_REQUIRED$'):
                    prepare.local_docker()

    def test_enabled_or_unknown_runtime_flag_blocks_preparation(self):
        for flag in prepare.FLAGS:
            for value in ('true', 'TRUE', '1', 'unknown'):
                with self.subTest(flag=flag,value=value), patch.object(prepare, 'docker', return_value=json.dumps([
                    {'State': {'Status': 'running'}, 'Config': {'Env': [flag+'='+value]}}
                ])):
                    with self.assertRaisesRegex(RuntimeError, '^C277_DEV_FLAG_NOT_DISABLED$'):
                        prepare.disabled_flags()

    def test_down_node_is_not_treated_as_disabled(self):
        with patch.object(prepare, 'docker', return_value=json.dumps([
            {'State': {'Status': 'exited'}, 'Config': {'Env': []}}
        ])):
            with self.assertRaisesRegex(RuntimeError, '^C277_DEV_NODE_NOT_RUNNING$'):
                prepare.disabled_flags()

    def test_changed_transaction_boundaries_fail_before_execution(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root/'migrations').mkdir()
            migration = root/'migrations'/'fixture.sql'
            for source in ('BEGIN;\nSELECT 1;\nCOMMIT;\nCOMMIT;\n', 'SELECT 1;\nCOMMIT;\n'):
                migration.write_text(source, encoding='utf-8')
                with patch.object(prepare, 'ROOT', root), patch.object(prepare, 'MIGRATIONS', ('fixture.sql',)):
                    with self.assertRaisesRegex(RuntimeError, '^C277_MIGRATION_BOUNDARY_CHANGED$'):
                        prepare.sources()


if __name__ == '__main__':
    unittest.main()
