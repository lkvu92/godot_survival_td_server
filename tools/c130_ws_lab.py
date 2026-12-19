"""Start a disposable lab from schema and item definitions only. Run after npm run build."""
import subprocess as sp
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from contextlib import ExitStack

SERVER = Path(__file__).resolve().parents[1]
IMAGE = 'heroiclabs/nakama:3.24.2'


def docker(*args, data=None):
    return sp.check_output(['docker', *args], input=data)


def main():
    with TemporaryDirectory() as folder, ExitStack() as cleanup:
        for name in ['c130lab', 'c130edge']:
            docker('network', 'create', *(['--internal'] if name == 'c130lab' else []), name)
            cleanup.callback(sp.run, ['docker', 'network', 'rm', name])
        pg = docker('run', '-d', '--rm', '--network', 'c130lab', '--name', 'c130pg',
                    '-e', 'POSTGRES_USER=nakama', '-e', 'POSTGRES_PASSWORD=labonly',
                    'ttl-postgres-backrest:16.15-1').decode().strip()
        cleanup.callback(sp.run, ['docker', 'stop', pg])
        time.sleep(4)
        for opts in [['-s'], ['-a', '-t', 'public.migration_info', '-t', 'public.game_items']]:
            snapshot = docker('exec', 'ttl-data-dev-postgres-1', 'pg_dump', '-U', 'nakama',
                              '-O', '-x', *opts, 'nakama')
            docker('exec', '-i', pg, 'psql', '-U', 'nakama', '-v', 'ON_ERROR_STOP=1', data=snapshot)
        src = (SERVER / 'nakama/data/build/index.js').read_text(encoding='utf8')
        init = 'function InitModule(ctx, logger, nk, initializer) {'
        if src.count(init) != 1:
            raise RuntimeError('Unexpected runtime entrypoint')
        (Path(folder) / 'index.js').write_text(src.replace(init, init + """
            initializer.registerRpc("prepare_combat_items", prepareCombatItems);
            initializer.registerRpc("settle_combat_items", settleCombatItems);
            return;
        """), encoding='utf8')
        nk = docker('run', '-d', '--rm', '--name', 'c130nk', '--network', 'c130lab',
                    '--network', 'c130edge', '-p', '127.0.0.1:47358:7350', '-v', folder+':/lab:ro',
                    IMAGE, '--database.address', 'nakama:labonly@c130pg:5432/nakama',
                    '--runtime.path', '/lab', '--runtime.js_entrypoint', 'index.js',
                    '--runtime.env', 'LOG_ECONOMY_ENABLED=true', '--runtime.env',
                    'LOG_COMBAT_POUCH_LEDGER_ENABLED=true', '--runtime.js_min_count', '4',
                    '--runtime.js_max_count', '24', '--socket.max_message_size_bytes', '65536').decode().strip()
        cleanup.callback(sp.run, ['docker', 'stop', nk])
        time.sleep(4)
        if not docker('port', nk, '7350/tcp').strip() == b'127.0.0.1:47358':
            raise RuntimeError('Unexpected lab endpoint')
        input('Run c130_ws_bench.py in a second terminal. Press Enter to stop the lab.')


if __name__ == '__main__':
    main()
