"""Read-only C277 source inventory and optional aggregate PostgreSQL baseline."""
import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
WRITE = re.compile(r"\b(?:storageWrite|storageDelete|walletUpdate|multiUpdate)\s*\(|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:(?:public|log_economy)\.)?(?:storage|player_\w+|monetization_\w+|resource_\w+|profile_command_receipt)|\blog_economy\.(?:apply_operation|commit_profile_operation|spend_profile_resource|import_profile_resources|settle_session)\s*\(", re.I)
FUNCTION = re.compile(r"(?:function\s+(\w+(?:\.\w+)?)\s*\(|(?:const|let)\s+(\w+)\s*(?::[^=]+)?=|def\s+(\w+)\s*\()", re.I)
REGISTER_RPC = re.compile(r"\bregisterRpc\s*\(\s*['\"]([^'\"]+)['\"]\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)")
CLEANUP_CALL = re.compile(r"\baccount_identity_cleanup\b")
CLEANUP_DEF = re.compile(r"\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?account_identity_cleanup\b", re.I)
SQL = """BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s';
SELECT json_build_object('server_version',current_setting('server_version'),
 'observed_at',statement_timestamp(),
 'database_name',current_database(),
 'cluster_system_identifier',CASE
   WHEN has_function_privilege('pg_catalog.pg_control_system()','EXECUTE')
   THEN (SELECT system_identifier::text FROM pg_catalog.pg_control_system())
   ELSE NULL END,
 'database_bytes',pg_database_size(current_database()),
 'tables',COALESCE((SELECT json_agg(t) FROM (
 SELECT schemaname AS schema_name,relname AS table_name,n_live_tup AS estimated_rows,n_dead_tup AS estimated_dead_rows,
 pg_table_size(relid) AS table_bytes,pg_indexes_size(relid) AS index_bytes,
 n_tup_ins,n_tup_upd,n_tup_del,last_autovacuum
 FROM pg_stat_user_tables ORDER BY schemaname,relname) t),'[]'::json),
 'stats_reset',(SELECT stats_reset FROM pg_stat_database WHERE datname=current_database()),
 'wal', (SELECT json_build_object('bytes',wal_bytes,'records',wal_records,'stats_reset',stats_reset) FROM pg_stat_wal));
COMMIT;
"""


def inventory(root=ROOT):
    files = []
    candidates = []
    paths = set((root / 'nakama/data/modules').glob('*.ts'))
    paths.discard(root / 'nakama/data/modules/nkruntime.d.ts')
    for pattern in ('*/src/**/*.js', '*/*.sql'):
        paths.update((root / 'services').glob(pattern))
    paths.update((root / 'migrations').glob('*.sql'))
    for directory in ('tools', 'tools/sql', 'nakama'):
        for extension in ('sql', 'cjs', 'js', 'py', 'sh', 'ps1'):
            paths.update((root / directory).glob(f'*.{extension}'))
    for path in sorted(paths):
        raw = path.read_bytes()
        name = path.relative_to(root).as_posix()
        files.append({'path': name, 'sha256': hashlib.sha256(raw).hexdigest()})
        function = None
        for number, line in enumerate(raw.decode('utf-8-sig').splitlines(), 1):
            match = FUNCTION.search(line)
            if match:
                function = next(group for group in match.groups() if group)
            if WRITE.search(line):
                candidates.append({'path': name, 'line': number, 'nearest_declaration': function,
                                   'classification': 'REVIEW_REQUIRED'})
    return {'files': files, 'writer_candidates': candidates,
            'limitations': ['Syntactic candidates, not proof of complete mutation coverage.',
                            'No raw source, player data or environment secrets included.',
                            'SQL dynamic writers, wrappers and operator scripts require manual review.']}


def _extract_ts_functions(text):
    bodies = {}
    for match in re.finditer(r"\bfunction\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*(?::\s*[^\{\n]+)?\{", text):
        name = match.group(1)
        idx = match.end()
        depth = 1
        quote = None
        escaped = False
        while idx < len(text) and depth > 0:
            ch = text[idx]
            if quote:
                if escaped:
                    escaped = False
                elif ch == '\\':
                    escaped = True
                elif ch == quote:
                    quote = None
            else:
                if ch in ("'", '"', '`'):
                    quote = ch
                elif ch == '{':
                    depth += 1
                elif ch == '}':
                    depth -= 1
            idx += 1
        if depth == 0:
            bodies[name] = text[match.end():idx - 1]
    return bodies


def _split_top_level_args(text, open_paren_idx):
    args = []
    cur = []
    depth = 1
    quote = None
    escaped = False
    idx = open_paren_idx + 1
    while idx < len(text) and depth > 0:
        ch = text[idx]
        if quote:
            cur.append(ch)
            if escaped:
                escaped = False
            elif ch == '\\':
                escaped = True
            elif ch == quote:
                quote = None
        else:
            if ch in ("'", '"', '`'):
                quote = ch
                cur.append(ch)
            elif ch in '([{':
                depth += 1
                cur.append(ch)
            elif ch in ')]}':
                depth -= 1
                if depth > 0:
                    cur.append(ch)
            elif ch == ',' and depth == 1:
                args.append(''.join(cur).strip())
                cur = []
            else:
                cur.append(ch)
        idx += 1
    tail = ''.join(cur).strip()
    if tail:
        args.append(tail)
    return args


def _extract_handler_chain(wrapper, functions, gated_targets, symbol_files):
    wrapper_body = functions.get(wrapper, '')
    guards = []
    if 'withRpcDiagnostics' in wrapper_body:
        guards.append('withRpcDiagnostics')
    if 'accountGuardedRpc' in wrapper_body:
        if 'withRpcDiagnostics' not in guards:
            guards.append('withRpcDiagnostics')
        guards.append('accountGuardedRpc')
    if 'economyMatchResumeRequest' in wrapper_body:
        guards.append('resumePayloadGate')
    if 'invokeWithVersionGate' in wrapper_body:
        guards.append('versionGate')
    if 'mailCombatRuntime' in wrapper_body:
        guards.append('mailCombatRuntime')

    inner = None
    vg_match = re.search(r"\binvokeWithVersionGate\s*\(", wrapper_body)
    if vg_match:
        args = _split_top_level_args(wrapper_body, vg_match.end() - 1)
        if len(args) >= 5:
            fifth = args[4]
            m_sym = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(\s*['\"]([^'\"]+)['\"]\s*\))?$", fifth)
            if m_sym:
                inner = m_sym.group(1) if not m_sym.group(2) else f"{m_sym.group(1)}:{m_sym.group(2)}"
            else:
                m_call = re.search(r"\b(giftRedeem|claimWeeklyLeaderboardReward|[a-z][A-Za-z0-9_]+)\s*\(", fifth)
                if m_call:
                    inner = m_call.group(1)
    if not inner:
        m_wrap = re.search(r"(?:accountGuardedRpc|withRpcDiagnostics)\s*\(\s*['\"][^'\"]+['\"]\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)", wrapper_body)
        if m_wrap:
            inner = m_wrap.group(1)
        else:
            m_call = re.search(r"\b(gated[A-Za-z0-9_]+|giftRedeem|weeklyLeaderboardTickRpc|claimWeeklyLeaderboardReward)\b", wrapper_body)
            if m_call:
                inner = m_call.group(1)

    target = inner or wrapper
    target_sym = target.split(':', 1)[0]
    if target_sym.startswith('linkedRpc_') and target_sym in functions:
        nested = _extract_handler_chain(target_sym, functions, gated_targets, symbol_files)
        for guard in nested['guards']:
            if guard not in guards:
                guards.append(guard)
        target = nested['target_handler']
        target_sym = target.split(':', 1)[0]
    if target_sym in gated_targets:
        target = gated_targets[target_sym]
        if 'versionGate' not in guards:
            guards.append('versionGate')
    return {
        'guards': guards,
        'inner_handler': inner,
        'target_handler': target,
        'target_file': symbol_files.get(target.split(':', 1)[0]),
    }


def _scan_cleanup_refs(root):
    definitions = []
    callers = []
    search_roots = (
        root / 'nakama/data/modules',
        root / 'services',
        root / 'migrations',
        root / 'tools',
        root / 'tools/sql',
        root / 'nakama',
    )
    seen = set()
    for base in search_roots:
        if not base.exists():
            continue
        iterable = base.rglob('*') if base.name == 'services' else base.glob('*')
        for path in sorted(iterable):
            if not path.is_file() or path in seen:
                continue
            if any(part in ('node_modules', '.venv', 'build', '__pycache__', 'backups', 'temp') for part in path.parts):
                continue
            if path.suffix not in ('.ts', '.js', '.cjs', '.mjs', '.py', '.sql', '.sh', '.ps1'):
                continue
            seen.add(path)
            rel = path.relative_to(root).as_posix()
            if rel == 'tools/logging_baseline.py':
                continue
            for lineno, line in enumerate(path.read_text(encoding='utf-8-sig', errors='ignore').splitlines(), 1):
                if not CLEANUP_CALL.search(line):
                    continue
                entry = {'path': rel, 'line': lineno}
                if CLEANUP_DEF.search(line):
                    definitions.append(entry)
                else:
                    callers.append(entry)
    return {'definitions': definitions, 'callers': callers}


def rpc_wrapper_inventory(root=ROOT):
    """Read-only RPC wrapper mapping, bundle parity, and legacy cleanup caller check."""
    modules_dir = root / 'nakama/data/modules'
    main_path = modules_dir / 'main.ts'
    if not main_path.exists():
        return {'status': 'MISSING_MAIN_TS', 'rpcs': [], 'bundle_parity': {'bundle_exists': False}}

    ts_files = sorted(p for p in modules_dir.glob('*.ts') if p.name != 'nkruntime.d.ts')
    functions = {}
    function_files = {}
    symbol_files = {}
    gated_targets = {}
    for path in ts_files:
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding='utf-8-sig')
        for sym_m in re.finditer(r"^(?:function|const|let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b", text, re.M):
            symbol_files.setdefault(sym_m.group(1), rel)
        for fname, body in _extract_ts_functions(text).items():
            functions[fname] = body
            function_files[fname] = rel
        for g_m in re.finditer(r"\bconst\s+(gated[A-Za-z0-9_]+)\b[^=]*=\s*[^\n]*?invokeWithVersionGate\s*\([^,]+,[^,]+,[^,]+,[^,]+,\s*([A-Za-z_][A-Za-z0-9_]*)", text):
            gated_targets[g_m.group(1)] = g_m.group(2)

    main_text = main_path.read_text(encoding='utf-8-sig')
    rpcs = []
    for rpc_name, wrapper in REGISTER_RPC.findall(main_text):
        if wrapper.startswith('linkedRpc_'):
            wrapper_kind = 'linkedRpc'
        elif wrapper.startswith('diagnosticRpc_'):
            wrapper_kind = 'diagnosticRpc'
        else:
            wrapper_kind = 'direct'
        chain = _extract_handler_chain(wrapper, functions, gated_targets, symbol_files)
        rpcs.append({
            'rpc': rpc_name,
            'wrapper': wrapper,
            'wrapper_kind': wrapper_kind,
            'wrapper_file': function_files.get(wrapper),
            **chain,
        })

    bundle_path = root / 'nakama/data/build/index.js'
    if bundle_path.exists():
        bundle_names = set(re.findall(r"\bregisterRpc\s*\(\s*['\"]([^'\"]+)['\"]", bundle_path.read_text(encoding='utf-8-sig', errors='ignore')))
        source_names = {item['rpc'] for item in rpcs}
        bundle_parity = {
            'bundle_exists': True,
            'source_rpc_count': len(rpcs),
            'source_unique_count': len(source_names),
            'bundle_unique_count': len(bundle_names),
            'source_only': sorted(source_names - bundle_names),
            'bundle_only': sorted(bundle_names - source_names),
            'matched': source_names == bundle_names,
        }
    else:
        bundle_parity = {'bundle_exists': False, 'source_rpc_count': len(rpcs)}

    return {
        'rpc_count': len(rpcs),
        'rpcs': rpcs,
        'bundle_parity': bundle_parity,
        'legacy_cleanup_audit': _scan_cleanup_refs(root),
    }


def database_snapshot(container, database, user):
    for value in (container, database, user):
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', value):
            raise ValueError('Invalid Docker/database identifier')
    result = subprocess.run(['docker', 'exec', '-i', container, 'psql', '-X', '-q', '-t', '-A',
                             '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', database],
                            input=SQL, text=True, capture_output=True, timeout=30)
    if result.returncode:
        raise RuntimeError('Aggregate baseline query failed; inspect database access locally')
    return json.loads(result.stdout.strip())


def compare_database_snapshots(previous, current):
    identity = ('cluster_system_identifier', 'database_name')
    if any(not previous.get(key) or not current.get(key) for key in identity):
        return {'status': 'UNAVAILABLE', 'reason': 'identity_missing'}
    if any(previous[key] != current[key] for key in identity):
        return {'status': 'UNAVAILABLE', 'reason': 'identity_changed'}
    elapsed = (dt.datetime.fromisoformat(current['observed_at'])
               - dt.datetime.fromisoformat(previous['observed_at'])).total_seconds()
    if elapsed <= 0:
        return {'status': 'UNAVAILABLE', 'reason': 'observations_out_of_order'}
    days = elapsed / 86400
    sizes = {'database_bytes': current['database_bytes'] - previous['database_bytes']}
    for field in ('table_bytes', 'index_bytes'):
        sizes[field] = (sum(row[field] for row in current['tables'])
                        - sum(row[field] for row in previous['tables']))
    old_wal, new_wal = previous['wal'], current['wal']
    if not old_wal['stats_reset'] or old_wal['stats_reset'] != new_wal['stats_reset']:
        wal = {'status': 'UNAVAILABLE', 'reason': 'wal_reset_missing_or_changed'}
    elif any(new_wal[field] < old_wal[field] for field in ('bytes', 'records')):
        wal = {'status': 'UNAVAILABLE', 'reason': 'wal_counter_decreased'}
    else:
        generated = new_wal['bytes'] - old_wal['bytes']
        wal = {'status': 'MEASURED', 'bytes': generated,
               'records': new_wal['records'] - old_wal['records'],
               'mean_bytes_per_elapsed_day': round(generated/days, 2)}
    relations = {'status': 'UNAVAILABLE', 'reason': 'relation_identity_missing'}
    fields = ('table_bytes', 'index_bytes')
    if all(row.get('schema_name') and row.get('table_name')
           for snapshot in (previous,current) for row in snapshot['tables']):
        before, after = (
            {(row['schema_name'],row['table_name']):row for row in snapshot['tables']}
            for snapshot in (previous,current)
        )
        changes = []
        for schema, table in sorted(before.keys() | after.keys()):
            key = (schema,table)
            delta = {field: after.get(key,{}).get(field,0) - before.get(key,{}).get(field,0)
                     for field in fields}
            if any(delta.values()) or (key in before) != (key in after):
                changes.append(dict(schema_name=schema,table_name=table,**delta))
        relations = {'status': 'MEASURED', 'changes': changes}
    return {'status': 'MEASURED', 'from': previous['observed_at'], 'to': current['observed_at'],
            'elapsed_seconds': elapsed, 'net_size_bytes': sizes,
            'mean_net_size_bytes_per_elapsed_day': {key: round(value/days, 2) for key,value in sizes.items()},
            'wal': wal, 'relation_deltas': relations}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--docker-container')
    parser.add_argument('--database', default='nakama')
    parser.add_argument('--db-user', default='postgres')
    parser.add_argument('--compare-to', type=Path, help='Earlier baseline JSON from the same database')
    parser.add_argument('--include-rpc-map', action='store_true', default=True,
                        help='Include read-only RPC/wrapper mapping and bundle parity (enabled by default)')
    parser.add_argument('--skip-rpc-map', action='store_true',
                        help='Omit rpc_inventory from the generated report')
    args = parser.parse_args()
    if args.compare_to and not args.docker_container:
        parser.error('--compare-to requires --docker-container')
    report = {'schema_version': 1, 'collected_at': dt.datetime.now(dt.timezone.utc).isoformat(),
              'source_inventory': inventory(), 'database': None,
              'latency': {'status': 'NOT_MEASURED'}, 'gate': 'G0_PARTIAL'}
    if args.include_rpc_map and not args.skip_rpc_map:
        report['rpc_inventory'] = rpc_wrapper_inventory()
    if args.docker_container:
        report['database'] = database_snapshot(args.docker_container, args.database, args.db_user)
    if args.compare_to:
        previous = json.loads(args.compare_to.read_text(encoding='utf-8'))
        report['database_comparison'] = compare_database_snapshots(previous.get('database') or {}, report['database'])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'output': str(args.output),
                      'candidates': len(report['source_inventory']['writer_candidates']),
                      'rpcs': report.get('rpc_inventory', {}).get('rpc_count', 0),
                      'database_measured': report['database'] is not None}))


if __name__ == '__main__':
    main()
