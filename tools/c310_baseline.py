"""Run from any working directory against the local dev database. No player rows leave PostgreSQL."""
import json
import subprocess
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SQL = """
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SELECT jsonb_build_object(
 'heroes',(SELECT jsonb_agg(jsonb_build_object('id',id,'attributes',attributes,
 'level_up_stats',level_up_stats,'balance_x',balance_x) ORDER BY id) FROM game_heroes),
 'enemy',(SELECT value->'enemy_framework' FROM game_config WHERE key='progression'));
WITH sizes AS (
 SELECT s.match_id,field,octet_length(val::text) bytes
 FROM log_economy.match_session s CROSS JOIN LATERAL (
 SELECT key,value FROM jsonb_each(s.snapshot)
 UNION ALL SELECT '@snapshot',s.snapshot
 UNION ALL SELECT '@hero.leveling',s.snapshot#>'{hero_inputs,leveling}'
 UNION ALL SELECT '@report',s.submitted_report
 UNION ALL SELECT '@result',s.result
 ) AS fields(field,val)
 WHERE s.mode='campaign' AND val IS NOT NULL
), stats AS (
 SELECT field,count(*) n,percentile_disc(0.5) WITHIN GROUP(ORDER BY bytes) p50,
 percentile_disc(0.95) WITHIN GROUP(ORDER BY bytes) p95 FROM sizes GROUP BY field
) SELECT jsonb_object_agg(field,jsonb_build_object('n',n,'p50',p50,'p95',p95)) FROM stats;
ROLLBACK;
"""


def summarize(heroes, enemy):
    rows = {}
    for hero in heroes:
        base = hero['attributes']['hp']
        growth = hero['level_up_stats']['hp']
        bands = hero['balance_x']
        hp = base + growth * factor(bands, 30) if bands else base * growth ** 29
        rows[hero['id']] = dict(bands=len(bands), hp30=round(hp, 4))
    ape = enemy['species']['stone_ape']
    hp = {level: round(ape['base_attributes']['hp'] + ape['growth_per_level']['hp']
                       * factor(ape['balance_x'], level), 4)
          for level in (1, 40, 41, 100, 101, 120, 121, 200)}
    assert rows and min(hp.values()) > 0
    return dict(heroes=rows, stone_ape_hp=hp, species=len(enemy['species']))


def factor(bands, level):
    return level * next((b['factor'] for b in bands if b['from_level'] <= level <= b['to_level']), 1)


def main():
    start = datetime.now().astimezone()
    run = subprocess.run(['docker','exec','-i','ttl-data-dev-postgres-1','sh','-c',
                          'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
                         input=SQL, text=True, encoding='utf-8', capture_output=True, check=True)
    db, sizes = map(json.loads, run.stdout.splitlines())
    seed = json.loads((ROOT/'data/heroes.json').read_text('utf-8-sig'))
    enemy = json.loads((ROOT/'data/progression.json').read_text('utf-8-sig'))['enemy_framework']
    baseline = summarize(seed, enemy)
    live = summarize(db['heroes'], db['enemy'])
    assert baseline['heroes']['hero_1']['hp30'] == 665.4
    assert baseline['stone_ape_hp'][101] == 7998
    assert sizes['@snapshot']['n'] and all(s['p95'] >= s['p50'] > 0 for s in sizes.values())
    by_id = {h['id']:h for h in seed}
    differences = {h['id']:[k for k in h if by_id.get(h['id'],{}).get(k) != h[k]] for h in db['heroes']}
    species = db['enemy']['species']
    changed = sorted(k for k in set(species) | set(enemy['species']) if species.get(k) != enemy['species'].get(k))
    print(json.dumps(dict(test='C310 P0 V1 seed vs local DB and campaign JSON bytes',status='PASS',
                          started=start.isoformat(),finished=datetime.now().astimezone().isoformat(),
                          seed=baseline,local=live,hero_differences=differences,missing_local=sorted(set(by_id)-set(differences)),
                          changed_species=changed,json_text_bytes=sizes),indent=2))


if __name__ == '__main__':
    main()
