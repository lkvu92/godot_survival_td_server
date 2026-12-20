"""Capture a release from local dev or install it on a newly seeded Docker rehearsal DB."""
import argparse
import gzip
import hashlib
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'data' / 'bootstrap_113'
DEV = 'ttl-data-dev-postgres-1'
COLUMNS = {t: 'id,data,revision,active' for t in (
    'enemy_catalog', 'enemy_skill_catalog', 'enemy_visual_sets', 'enemy_visual_assets', 'enemy_stage_entries')}
COLUMNS.update(
    enemy_catalog_releases='version,snapshot',
    enemy_catalog_state='revision,active_release,metadata',
    game_config='value',
    game_heroes='id,display_name,role,element,description,auto_basic_attack,visual_scale,price,require,attributes,level_up_stats,starting_skills,skill_pool,basic_attack_range,balance_x,formula_version,balance_stats,combat_rates',
)
FILTERS = {
    'enemy_catalog_releases': ' WHERE version=(SELECT active_release FROM enemy_catalog_state WHERE id=1)',
    'enemy_catalog_state': ' WHERE id=1 AND active_release=113',
    'game_config': " WHERE key='progression'",
}


def psql(container, database, sql):
    return subprocess.check_output(['docker', 'exec', '-i', container, 'psql', '-XqAt',
                                    '-v', 'ON_ERROR_STOP=1', '-U', 'nakama', '-d', database], input=sql)


def capture():
    sql = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n'
    for table, cols in COLUMNS.items():
        where = FILTERS.get(table, ' ORDER BY id')
        sql += f"COPY (SELECT {cols} FROM {table}{where}) TO STDOUT;\n\\echo __end__\n"
    chunks = psql(DEV, 'nakama', sql.encode()).split(b'__end__\n')
    if len(chunks) != len(COLUMNS)+1 or not all(chunks[:-1]):
        raise ValueError('Incomplete snapshot or different release')
    ROOT.mkdir(exist_ok=True)
    manifest = {}
    for table, chunk in zip(COLUMNS, chunks):
        manifest[table] = dict(rows=chunk.count(b'\n'), sha256=hashlib.sha256(chunk).hexdigest())
        (ROOT / (table+'.copy.gz')).write_bytes(gzip.compress(chunk, mtime=0))
    (ROOT/'manifest.json').write_text(json.dumps(manifest, indent=2)+'\n', encoding='utf8')


def install(container, database):
    if not container.startswith('ttl-prod-') or not database.isidentifier() or database == 'nakama':
        raise ValueError('Use a dedicated rehearsal DB')
    manifest = json.loads((ROOT/'manifest.json').read_text())
    sql = [b"""BEGIN;
    LOCK TABLE game_servers, enemy_catalog_state, game_heroes, game_config IN EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS(SELECT FROM game_servers) OR EXISTS(SELECT FROM player_characters)
        OR EXISTS(SELECT FROM enemy_catalog_releases)
        OR NOT EXISTS(SELECT FROM enemy_catalog_state WHERE id=1 AND revision=0 AND active_release IS NULL)
        OR NOT EXISTS(SELECT FROM game_seed_initialization WHERE state='initialized')
      THEN RAISE EXCEPTION 'Requires fresh seeded database before server creation'; END IF;
    END $$;
    """]
    for table, cols in COLUMNS.items():
        raw = gzip.decompress((ROOT/(table+'.copy.gz')).read_bytes())
        if hashlib.sha256(raw).hexdigest() != manifest[table]['sha256']:
            raise ValueError(table)
        sql.append(f'CREATE TEMP TABLE tmp_{table} AS SELECT {cols} FROM {table} WITH NO DATA;\nCOPY tmp_{table} FROM STDIN;\n'.encode())
        sql.extend([raw, b'\\.\n'])
        if table not in FILTERS and table != 'game_heroes':
            sql.append(f'INSERT INTO {table} ({cols}) SELECT * FROM tmp_{table};\n'.encode())
    fields = COLUMNS['game_heroes'].split(',', 1)[1]
    sql.append(f'UPDATE game_heroes h SET ({fields})=(SELECT {fields} FROM tmp_game_heroes x WHERE x.id=h.id);\n'.encode())
    sql.append(b"""
    INSERT INTO enemy_catalog_releases(version,snapshot,created_by,note)
      SELECT version,snapshot,'bootstrap','Fresh install' FROM tmp_enemy_catalog_releases;
    UPDATE enemy_catalog_state SET (revision,active_release,metadata)=(SELECT * FROM tmp_enemy_catalog_state) WHERE id=1;
    UPDATE game_config SET value=(SELECT value FROM tmp_game_config) WHERE key='progression';
    SELECT enemy_catalog_apply_projection(snapshot) FROM tmp_enemy_catalog_releases;
    DO $$ BEGIN
      IF NOT EXISTS(SELECT FROM game_config WHERE key='progression' AND value=(SELECT value FROM tmp_game_config)
          AND value#>>'{enemy_framework,catalog_version}'='113'
          AND value#>>'{combat_speed,enemy_source_unit}'='spd_points')
        OR (SELECT count(*) FROM game_heroes WHERE formula_version=2)<>5
        OR (SELECT count(*) FROM enemy_catalog WHERE data->>'formula_version'='2')<>69
        OR (SELECT count(*) FROM game_stage_waves)<>1988
      THEN RAISE EXCEPTION 'Release mismatch'; END IF;
    END $$;
    ALTER SEQUENCE enemy_catalog_releases_version_seq RESTART WITH 114;
    COMMIT;
    """)
    psql(container, database, b''.join(sql))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--capture-dev', action='store_true')
    parser.add_argument('--container')
    parser.add_argument('--database')
    args = parser.parse_args()
    if args.capture_dev:
        capture()
    elif args.container and args.database:
        install(args.container, args.database)
    else:
        parser.error('Supply --container and --database for install')
