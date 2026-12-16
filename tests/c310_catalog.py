"""Cross-check APS conversion on the seed and local read-only PostgreSQL snapshot."""
import json
import math
from pathlib import Path
import subprocess
import sys
from datetime import datetime

root = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'tools'))
from c310_catalog import speed_candidate


def verify(data):
    result, paths = speed_candidate(data)
    assert len(paths)==len(set(paths))
    try:
        speed_candidate(result)
    except ValueError:
        pass
    else:
        raise AssertionError('double conversion')
    old = data['enemy_framework']
    new = result['enemy_framework']
    assert data['combat_speed']['version']==1 and result['combat_speed']['version']==2
    for name, species in old['species'].items():
        after = new['species'][name]
        for level in range(1,old['max_level']+1):
            def speed(row):
                return row['base_attributes']['attack_speed'] + (level-1)*row['growth_per_level'].get('attack_speed',0)
            assert math.isclose(speed(species)*100,speed(after))
        for element,stats in species.get('element_baselines',{}).items():
            assert after['element_baselines'][element]['attack_speed']==stats['attack_speed']*100
    for element,stats in old.get('boss_element_baselines',{}).items():
        assert new['boss_element_baselines'][element]['attack_speed']==stats['attack_speed']*100
    return dict(converted=len(paths),species=len(old['species']),levels=old['max_level'])


start = datetime.now().astimezone()
local = json.loads(subprocess.check_output(['docker','exec','-i','ttl-data-dev-postgres-1','sh','-c',
    'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
    input="BEGIN READ ONLY; SELECT value FROM game_config WHERE key='progression'; ROLLBACK;",encoding='utf-8'))
seed = json.loads((root/'data/progression.json').read_text('utf-8-sig'))
print(json.dumps(dict(test='SPD catalog dry run with double conversion rejection',seed=verify(seed),
    local=verify(local),status='PASS',started=start.isoformat(),finished=datetime.now().astimezone().isoformat()),indent=2))
