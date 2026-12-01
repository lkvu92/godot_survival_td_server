"""Run C277 reader and recovery components with isolated Godot user data."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--godot', type=Path, required=True)
    parser.add_argument('--fixture', type=Path, help='Deprecated; gameplay recovery fixtures are not applied')
    parser.add_argument('--enemies', type=Path, default=ROOT/'data/enemies.json')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    checks = []
    logs = []
    with tempfile.TemporaryDirectory(prefix='c277-review-godot-', dir=ROOT/'tmp') as directory:
        private = Path(directory).resolve()
        env = os.environ.copy()
        for variable in ['APPDATA', 'LOCALAPPDATA', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME']:
            destination = private/variable.lower()
            destination.mkdir()
            env[variable] = str(destination)
        for scene, extra in [('TestC277RecoveryFlow', [str(private)])]:
            argv = [str(args.godot.resolve()), '--verbose', '--headless', '--path', str(ROOT.parent/'client'),
                    '--log-file', str(private/(scene+'.log')), '--scene', 'res://tests/'+scene+'.tscn',
                    '--', *extra]
            result = subprocess.run(argv, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=40)
            output = result.stdout+'\n'+result.stderr
            logs.append(output)
            (ROOT/'tmp/C277_REVIEW_GODOT.log').write_text('\n'.join(logs), encoding='utf-8')
            if result.returncode or 'PASS C277' not in output or re.search(r'SCRIPT ERROR|ERROR:|WARNING:', output):
                raise AssertionError(scene+' failed: '+output[-2000:])
            checks.append({'scene': scene, 'status': 'PASS', 'exit_code': result.returncode})
    assert not private.exists()
    (ROOT/'tmp/C277_REVIEW_GODOT.log').write_text('\n'.join(logs), encoding='utf-8')
    report = {'status': 'PASS', 'scope': 'no gameplay resume; client routes removed and stale overrides rejected',
              'actual_godot_gui_acceptance': False, 'isolated_user_data': True, 'temporary_data_removed': True,
              'gameplay_resume_enabled': False, 'checks': checks,
              'fixture_applied': False}
    args.output.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(report))


if __name__ == '__main__':
    main()
