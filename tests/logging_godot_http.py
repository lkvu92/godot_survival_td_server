"""Opt-in actual Godot SDK leg for the disposable C277 Nakama fixture."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


def run_godot_resume_http(root: Path, executable: Path, port: int, token: str,
                          match_id: str, expected: dict, checkin=None, event=None, source_talisman=None) -> dict:
    root = root.resolve()
    workspace = root.parent
    temp_root = (root / 'tmp').resolve()
    if not temp_root.is_relative_to(root):
        raise ValueError('Godot fixture temporary directory must remain inside the server workspace')
    if not executable.is_file() or not 1 <= port <= 65535:
        raise ValueError('Invalid Godot fixture executable/port')
    with tempfile.TemporaryDirectory(prefix='c277_godot_http_', dir=temp_root) as directory:
        private_root = Path(directory).resolve()
        assert private_root.parent == temp_root
        credential = private_root / 'session.json'
        # Only a freshly created task-owned account token; never real player credentials.
        descriptor = os.open(credential, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
            json.dump(dict(version=1, port=port, token=token, match_id=match_id, expected=expected, checkin=checkin, event=event, source_talisman=source_talisman), stream)
        environment = os.environ.copy()
        for variable, child in [('APPDATA', 'appdata'), ('LOCALAPPDATA', 'localappdata'),
                                ('XDG_DATA_HOME', 'xdg_data'), ('XDG_CONFIG_HOME', 'xdg_config')]:
            destination = private_root / child
            destination.mkdir()
            environment[variable] = str(destination)
        argv = [str(executable), '--headless', '--path', str(workspace / 'client'),
                '--log-file', str(private_root / 'engine.log'),
                '--scene', 'res://tests/TestMatchResumeHTTP.tscn', '--',
                '--nakama-env=develop', '--nakama-host=127.0.0.1', '--nakama-port=' + str(port),
                '--nakama-scheme=http', '--nakama-server-key=c277-fixture-key',
                '--nakama-develop-gateway=false', '--c277-http-input=' + str(credential),
                '--c277-private-root=' + str(private_root)]
        result = subprocess.run(argv, cwd=workspace / 'client', env=environment,
                                capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=45)
        output = (result.stdout + '\n' + result.stderr).replace(token, '[REDACTED]')
        output = re.sub(r'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', '[REDACTED]', output)
        if 'retired_mail' in expected:
            if result.returncode or 'PASS C277 actual Godot SDK HTTP: 1 checks' not in output:
                raise AssertionError('Retired mail SDK probe failed: '+output[-1200:])
            return dict(status='PASS')
        log = root / 'tmp/C277_GODOT_HTTP_TEST.log'
        log.write_text(output, encoding='utf-8')
        match = re.search(r'PASS C277 actual Godot SDK HTTP: (\d+) checks', output)
        if result.returncode or not match or re.search(r'(?:SCRIPT ERROR|ERROR:|WARNING:)', output):
            raise AssertionError('Actual Godot SDK HTTP fixture failed (redacted): ' + output[-2400:])
        checks = int(match.group(1))
        scripted_match = re.search(r'PASS C277 scripted event responses: (\d+) checks', output)
        scripted_checks = int(scripted_match.group(1)) if scripted_match else 0
    assert not private_root.exists(), 'Temporary credentials/user data were not removed'
    paths = ['client/src/services/PlayerService.gd', 'client/src/services/MatchSessionClient.gd',
             'client/src/core/NakamaClient.gd', 'client/src/core/ResponsiveNakamaHTTPAdapter.gd',
             'client/src/services/ProfileCommandOutbox.gd',
             'client/src/services/ConfigService.gd', 'client/src/services/ServerService.gd',
             'client/tests/TestMatchResumeHTTP.tscn', 'client/tests/test_match_resume_http.gd',
             'client/addons/com.heroiclabs.nakama/Nakama.gd',
             'client/addons/com.heroiclabs.nakama/api/NakamaSession.gd',
             'client/addons/com.heroiclabs.nakama/api/NakamaAPI.gd',
             'client/addons/com.heroiclabs.nakama/client/NakamaClient.gd',
             'client/addons/com.heroiclabs.nakama/client/NakamaHTTPAdapter.gd',
             'server/tests/logging_godot_http.py', 'server/tests/test_logging_nakama_bridge.py',
             'server/tmp/C277_GODOT_HTTP_TEST.log']
    def contract_version(repository):
        registry = json.loads((workspace / repository / 'docs/contracts/REGISTRY.json').read_text(encoding='utf-8-sig'))
        versions = [entry['version'] for entry in registry['contracts'] if entry['id'] == 'C277_LOG_SANITY_QUERY']
        if len(versions) != 1 or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', versions[0]):
            raise AssertionError('C277 contract version missing or ambiguous')
        return versions[0]
    paths += ['server/docs/contracts/REGISTRY.json', 'client/docs/contracts/REGISTRY.json']
    report = dict(status='PASS', contract_version=contract_version('server'), client_contract_version=contract_version('client'),
                  scope='actual Godot SDK against isolated resume/checkpoint rejection, check-in and event RPCs',
                  checkin_claim_http=checkin is not None,
                  event_claim_http=event is not None,
                  source_talisman_http=source_talisman is not None, source_reply_loss_after_commit=source_talisman is not None,
                  source_element_http=source_talisman is not None,
                  actual_http_phase_checks=checks-scripted_checks, scripted_response_checks=scripted_checks,
                  checks=checks, exit_code=result.returncode, fixture_ready_flags_injected=True,
                  unrelated_background_autoloads_disabled=True,
                  private_user_data_verified=True, temporary_credentials_removed=True,
                  token_persistence_disabled=True, log_relative_path='tmp/C277_GODOT_HTTP_TEST.log',
                  workspace_artifact_sha256={name: hashlib.sha256((workspace / name).read_bytes()).hexdigest()
                                             for name in paths},
                  not_covered=['full config/catalog bootstrap and login UI', 'actor/wave/choice restoration',
                               'actual campaign start/settlement cutover', 'production deployment/load/mobile'])
    (root / 'docs/reports/C277_GODOT_HTTP_TESTS.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    return report
