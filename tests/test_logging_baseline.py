import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

PATH = Path(__file__).resolve().parents[1] / 'tools/logging_baseline.py'
spec = importlib.util.spec_from_file_location('logging_baseline', PATH)
baseline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(baseline)


class BaselineTests(unittest.TestCase):
    def test_inventory_never_embeds_source_payloads(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            modules = root / 'nakama/data/modules'
            modules.mkdir(parents=True)
            (modules / 'example.ts').write_text(
                'function reward() {\nnk.storageWrite([{secret:"DO_NOT_EXPORT"}]);\n}\n',
                encoding='utf-8')
            report = baseline.inventory(root)
            self.assertEqual(len(report['writer_candidates']), 1)
            self.assertEqual(report['writer_candidates'][0]['nearest_declaration'], 'reward')
            self.assertNotIn('DO_NOT_EXPORT', str(report))
            self.assertEqual(len(report['files'][0]['sha256']), 64)

    def test_invalid_identifier_cannot_spawn(self):
        with patch.object(baseline.subprocess, 'run') as run:
            for value in ('--privileged', 'db;SELECT', 'a\nb', ''):
                with self.assertRaises(ValueError):
                    baseline.database_snapshot(value, 'postgres', 'postgres')
            run.assert_not_called()

    def test_schema_qualified_sql_and_operator_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'migrations').mkdir()
            (root / 'tools').mkdir()
            (root / 'migrations/asset.sql').write_text('UPDATE public.storage SET value = body;', encoding='utf-8')
            (root / 'tools/repair.py').write_text('def repair():\n    sql("SELECT log_economy.commit_profile_operation(args)")\n', encoding='utf-8')
            report = baseline.inventory(root)
            self.assertEqual({entry['path'] for entry in report['writer_candidates']},
                             {'migrations/asset.sql', 'tools/repair.py'})
            self.assertEqual(report['writer_candidates'][1]['nearest_declaration'], 'repair')

    def test_operator_and_worker_sources_are_included(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sources = {
                'tools/sql/repair.sql': 'DELETE FROM public.storage WHERE false;',
                'tools/grant.js': 'nk.storageWrite([]);',
                'nakama/tick.py': 'sql("UPDATE player_characters SET status = status")',
                'services/identity/src/jobs/archive.js': 'sql("UPDATE storage SET read = 0");',
            }
            for name, content in sources.items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content, encoding='utf-8')
            self.assertEqual(
                {entry['path'] for entry in baseline.inventory(root)['writer_candidates']},
                set(sources),
            )

    def test_database_failure_redacts_stderr(self):
        result = baseline.subprocess.CompletedProcess([], 1, '', 'PASSWORD=PRIVATE')
        with patch.object(baseline.subprocess, 'run', return_value=result):
            with self.assertRaises(RuntimeError) as error:
                baseline.database_snapshot('isolated', 'postgres', 'postgres')
            self.assertNotIn('PRIVATE', str(error.exception))

    def test_sql_is_aggregate_readonly(self):
        self.assertIn('REPEATABLE READ READ ONLY', baseline.SQL)
        self.assertIn('statement_timeout', baseline.SQL)
        self.assertNotIn('FROM users', baseline.SQL)
        self.assertNotIn('FROM storage', baseline.SQL)

    def test_compare_database_snapshots(self):
        previous = dict(cluster_system_identifier='cluster', database_name='db',
                        observed_at='2026-11-19T00:00:00+00:00', database_bytes=100,
                        tables=[dict(table_bytes=80, index_bytes=20)],
                        wal=dict(stats_reset='epoch', bytes=100, records=5))
        current = dict(previous, observed_at='2026-11-20T00:00:00+00:00',
                       database_bytes=110, tables=[dict(table_bytes=70, index_bytes=40)],
                       wal=dict(stats_reset='epoch', bytes=150, records=9))
        compare = baseline.compare_database_snapshots
        report = compare(previous, current)
        self.assertEqual(report['net_size_bytes'], dict(database_bytes=10, table_bytes=-10, index_bytes=20))
        self.assertEqual(report['wal']['mean_bytes_per_elapsed_day'], 50)
        self.assertEqual(report['relation_deltas']['reason'], 'relation_identity_missing')
        self.assertEqual(compare({}, current)['reason'], 'identity_missing')
        self.assertEqual(compare(previous, dict(current, cluster_system_identifier='other'))['reason'], 'identity_changed')
        self.assertEqual(compare(current, previous)['reason'], 'observations_out_of_order')
        self.assertEqual(compare(previous, dict(current, wal=dict(current['wal'], stats_reset='other')))['wal']['reason'], 'wal_reset_missing_or_changed')
        self.assertEqual(compare(previous, dict(current, wal=dict(current['wal'], records=4)))['wal']['reason'], 'wal_counter_decreased')

    def test_relation_deltas_keep_schema_and_track_added_removed_tables(self):
        previous = dict(cluster_system_identifier='cluster', database_name='db',
                        observed_at='2026-11-19T00:00:00+00:00', database_bytes=70,
                        wal=dict(stats_reset='epoch', bytes=100, records=5),
                        tables=[dict(schema_name='public',table_name='entries',table_bytes=20,index_bytes=10),
                                dict(schema_name='archive',table_name='entries',table_bytes=30,index_bytes=10)])
        current = dict(previous, observed_at='2026-11-20T00:00:00+00:00', database_bytes=80,
                       tables=[dict(schema_name='public',table_name='entries',table_bytes=40,index_bytes=10),
                               dict(schema_name='archive',table_name='new_entries',table_bytes=20,index_bytes=10)])
        comparison = baseline.compare_database_snapshots(previous,current)
        self.assertEqual(comparison['relation_deltas'], dict(status='MEASURED',changes=[
            dict(schema_name='archive',table_name='entries',table_bytes=-30,index_bytes=-10),
            dict(schema_name='archive',table_name='new_entries',table_bytes=20,index_bytes=10),
            dict(schema_name='public',table_name='entries',table_bytes=20,index_bytes=0),
        ]))

    def test_rpc_wrapper_inventory_maps_wrappers_bundle_and_cleanup_callers(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            modules = root / 'nakama/data/modules'
            build = root / 'nakama/data/build'
            identity = root / 'services/account-identity'
            tools = root / 'tools'
            for d in (modules, build, identity, tools):
                d.mkdir(parents=True)
            (modules / 'config_rpc.ts').write_text(
                'const gatedSpend = (c, l, n, p) => invokeWithVersionGate(c, l, n, p, spendGold);\n'
                'function spendGold() { const secret = "DO_NOT_LEAK_RPC_SECRET"; }\n',
                encoding='utf-8')
            (modules / 'sweep_rpc.ts').write_text(
                'function finishSweep() {}\n'
                'function mailCombatRuntime(n, u) { return n; }\n',
                encoding='utf-8')
            (modules / 'main.ts').write_text(
                'function linkedRpc_spend_gold(c, l, n, p): string {\n'
                '  return accountGuardedRpc("spend_gold", gatedSpend)(c, l, n, p);\n'
                '}\n'
                'function linkedRpc_finish_sweep(c, l, n, p): string {\n'
                '  return accountGuardedRpc("finish_sweep", (cc,ll,nn,pp)=>invokeWithVersionGate(cc,ll,mailCombatRuntime(nn,cc.userId),pp,finishSweep))(c, l, n, p);\n'
                '}\n'
                'function diagnosticRpc_admin_ping(c, l, n, p): string {\n'
                '  return withRpcDiagnostics("admin_ping", rpcAdminPing)(c, l, n, p);\n'
                '}\n'
                'function InitModule(ctx, logger, nk, initializer) {\n'
                '  initializer.registerRpc("spend_gold", linkedRpc_spend_gold);\n'
                '  initializer.registerRpc("finish_sweep", linkedRpc_finish_sweep);\n'
                '  initializer.registerRpc("admin_ping", diagnosticRpc_admin_ping);\n'
                '}\n',
                encoding='utf-8')
            (build / 'index.js').write_text(
                'initializer.registerRpc("spend_gold", linkedRpc_spend_gold);\n'
                'initializer.registerRpc("finish_sweep", linkedRpc_finish_sweep);\n'
                'initializer.registerRpc("admin_ping", diagnosticRpc_admin_ping);\n',
                encoding='utf-8')
            (identity / 'schema.sql').write_text(
                'CREATE OR REPLACE FUNCTION account_identity_cleanup(uid UUID) RETURNS VOID AS $$ BEGIN END; $$;',
                encoding='utf-8')
            (tools / 'danger.sql').write_text('SELECT account_identity_cleanup(gen_random_uuid());', encoding='utf-8')

            report = baseline.rpc_wrapper_inventory(root)
            self.assertEqual(report['rpc_count'], 3)
            self.assertTrue(report['bundle_parity']['matched'])
            by_rpc = {item['rpc']: item for item in report['rpcs']}
            self.assertEqual(by_rpc['spend_gold']['wrapper_kind'], 'linkedRpc')
            self.assertEqual(by_rpc['spend_gold']['target_handler'], 'spendGold')
            self.assertEqual(by_rpc['spend_gold']['target_file'], 'nakama/data/modules/config_rpc.ts')
            self.assertIn('versionGate', by_rpc['spend_gold']['guards'])
            self.assertIn('accountGuardedRpc', by_rpc['spend_gold']['guards'])
            self.assertEqual(by_rpc['finish_sweep']['target_handler'], 'finishSweep')
            self.assertEqual(by_rpc['finish_sweep']['target_file'], 'nakama/data/modules/sweep_rpc.ts')
            self.assertIn('mailCombatRuntime', by_rpc['finish_sweep']['guards'])
            self.assertEqual(by_rpc['admin_ping']['wrapper_kind'], 'diagnosticRpc')
            self.assertEqual(by_rpc['admin_ping']['guards'], ['withRpcDiagnostics'])
            self.assertEqual(len(report['legacy_cleanup_audit']['definitions']), 1)
            self.assertEqual(len(report['legacy_cleanup_audit']['callers']), 1)
            self.assertEqual(report['legacy_cleanup_audit']['callers'][0]['path'], 'tools/danger.sql')
            self.assertNotIn('DO_NOT_LEAK_RPC_SECRET', str(report))


if __name__ == '__main__':
    unittest.main()
