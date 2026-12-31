"""Offline checks for credential separation and entrypoint inventory drift."""
from pathlib import Path
import re
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from logging_dev_runtime_cutover import replace_env
from local_migration_credentials import migration_environment
import json


class RuntimeCutoverSafetyTests(unittest.TestCase):
    def test_migration_credentials_are_separate_and_target_bound(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            path=root/'migration.json'
            env={'DB_SCHEMA_BOOTSTRAP_ENABLED':'false','POSTGRES_USER':'runtime',
                 'POSTGRES_DB':'nakama','POSTGRES_DIRECT_PORT':'5432',
                 'DATA_CENTER_HOST':'localhost','MIGRATION_SECRET_FILE':'migration.json'}
            path.write_text(json.dumps({'database':{'address':['admin:private@localhost:5432/nakama']}}))
            resolved=migration_environment(env,root/'.env')
            self.assertEqual(resolved['POSTGRES_USER'],'admin')
            self.assertEqual(env['POSTGRES_USER'],'runtime')
            for address in ['runtime:private@localhost:5432/nakama','admin:private@remote:5432/nakama',
                            'admin:private@localhost:6432/nakama','admin:private@localhost:5432/other']:
                path.write_text(json.dumps({'database':{'address':[address]}}))
                with self.subTest(address=address), self.assertRaisesRegex(ValueError,'Separate local migration'):
                    migration_environment(env,root/'.env')

    def test_env_replacement_preserves_other_settings_and_handles_bom(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'.env'
            path.write_text('POSTGRES_USER=old\n# keep\nOTHER=unchanged\n',encoding='utf-8-sig')
            updates={'POSTGRES_USER':'runtime','POSTGRES_PASSWORD':'synthetic','DB_SCHEMA_BOOTSTRAP_ENABLED':'false'}
            replace_env(path,updates)
            once=path.read_bytes()
            replace_env(path,updates)
            self.assertEqual(path.read_bytes(),once)
            self.assertIn('OTHER=unchanged\n',path.read_text())
            self.assertNotIn('old',path.read_text())

    def test_sql_entrypoint_allowlist_tracks_runtime_calls_exactly(self):
        names=set()
        for path in (ROOT/'nakama/data/modules').glob('*.ts'):
            # INSERT INTO schema.table(columns) is a table reference, not a function.
            source=re.sub(r'(?i)INSERT\s+INTO\s+log_economy\.[a-z_]+\s*\(', '(', path.read_text(encoding='utf-8'))
            names.update(re.findall(r'log_economy\.([a-z_]+)\(',source))
        self.assertNotIn('apply_operation_with_rule',names)
        self.assertIn('commit_refund_projection',names)
        grants=(ROOT/'migrations/277_runtime_role.sql').read_text()
        declaration=grants.split('names text[]:=ARRAY[',1)[1].split('];',1)[0]
        self.assertEqual(names,set(re.findall(r"'([a-z_]+)'",declaration)))


if __name__=='__main__':
    unittest.main()
