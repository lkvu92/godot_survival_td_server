"""Explicit access to the private migration identity for local DDL rehearsals."""
import json
from pathlib import Path
from urllib.parse import unquote, urlsplit


def migration_environment(env, env_path):
    if env.get('DB_SCHEMA_BOOTSTRAP_ENABLED','true')!='false':
        return dict(env)
    root=Path(env_path).resolve().parent
    path=(root/env.get('MIGRATION_SECRET_FILE','runtime.migration.secret.yml')).resolve()
    if path.parent!=root:
        raise ValueError('Migration config must stay beside the node env')
    try:
        config=json.loads(path.read_text(encoding='utf-8'))
        address=urlsplit('postgresql://'+config['database']['address'][0])
        if (address.hostname!=env['DATA_CENTER_HOST']
            or address.port!=int(env.get('POSTGRES_DIRECT_PORT','5432'))
            or unquote(address.path.lstrip('/'))!=env['POSTGRES_DB']
            or not address.username or not address.password
            or unquote(address.username)==env['POSTGRES_USER']):
            raise ValueError()
        return {**env,'POSTGRES_USER':unquote(address.username),'POSTGRES_PASSWORD':unquote(address.password)}
    except (OSError,ValueError,KeyError,IndexError,TypeError):
        raise ValueError('Separate local migration credentials are required') from None
