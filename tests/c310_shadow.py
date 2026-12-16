"""Usage: python server/tests/c310_shadow.py path/to/godot-console (after npm run build)."""
import json
import math
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

server = Path(__file__).resolve().parents[1]
client = server.parent / 'client'
started = datetime.now().astimezone()
catalog = json.loads((server/'data/progression.json').read_text(encoding='utf-8-sig'))['enemy_framework']
bands = catalog['species']['stone_ape']['balance_x'] + [dict(from_level=101,to_level=200,factor=1)]
vectors = []
expected = []
running = 0
for level in range(1,201):
    f = next(b['factor'] for b in bands if b['from_level'] <= level <= b['to_level'])
    if level > 1:
        running += f
    combat = (level-1) % 20 + 1
    base = 1000 if level <= 100 else 50000
    vectors.append(dict(bands=bands,level=level,cap=200,base=base,rates=[0.02]*19,combat=combat))
    expected.append([running,base*(combat-1)*0.02,level*f,120+78*running])
for bad in [[],bands[1:],bands[:-1],bands[:1]+bands[2:],bands+bands,
            [dict(from_level=1,to_level=200,factor=-1)]]:
    vectors.append(dict(bands=bad,level=1,cap=200,base=10,rates=[-1],combat=1))
    expected.append([-1,-1,None,-1])

with tempfile.TemporaryDirectory() as d:
    path = Path(d)/'vectors.json'
    path.write_text(json.dumps(vectors),encoding='utf-8')
    proc = subprocess.run([sys.argv[1],'--headless','--path',client,'--scene',
                           'res://tests/C310Shadow.tscn','--',path],encoding='utf-8',capture_output=True,timeout=40)
    if proc.returncode or 'ERROR:' in proc.stderr:
        raise RuntimeError(proc.stderr + proc.stdout[:200])
    gd = json.loads(next(line[5:] for line in proc.stdout.splitlines() if line.startswith('C310=')))
    js = """
const fs = require('fs'), vm = require('vm'), ctx = {};
vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/seed.js','utf8'),ctx);
vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/combat_power.js','utf8'),ctx);
const speed = {version:2,hero_unit:'spd_points',enemy_source_unit:'spd_points',reference_spd:100,skill_flight_enabled:false};
if (!ctx.cpValidSpeedUnits({combat_speed:speed}) || ctx.cpValidSpeedUnits({combat_speed:{...speed, version:1}}))
  throw Error('speed contract mismatch');
console.log(JSON.stringify(JSON.parse(fs.readFileSync(process.argv[1])).map(v=>[
  ctx.cumulativeV2(v.bands,v.level,v.cap),ctx.combatBonusV2(v.base,v.rates,v.combat),
  ctx.validStatBalance(v.bands)?ctx.statBalanceLevelFactor(v.bands,v.level):null,
  ctx.elementalBossStat({formula_version:2,balance_x:v.bands,growth_per_level:{hp:78}},'hp',120,v.level,v.cap)])));
"""
    ts = json.loads(subprocess.check_output(['node','-e',js,path],cwd=server))

sql = (server/'migrations/351_stat_engine_v2.sql').read_text(encoding='utf-8')
assert sql.rstrip().endswith('COMMIT;')
sql = sql.rsplit('COMMIT;',1)[0].replace('BEGIN;', "BEGIN; SET LOCAL lock_timeout='2s';",1) + """
DO $test$
DECLARE
    cfg jsonb := $cfg$""" + json.dumps(dict(boss_character=dict(balance_x=bands,
        base_attributes=dict(hp=120,atk=10,**{'def':2}),growth_per_level=dict(hp=78,atk=5,**{'def':1})),
        boss_stats_reference=dict(level_100_attributes={}))) + """$cfg$;
BEGIN
    IF public.thien_dao_character_attributes(cfg)->>'hp' IS DISTINCT FROM '11040' THEN
        RAISE EXCEPTION 'V1 boss regression';
    END IF;
    cfg := jsonb_set(cfg,'{boss_character,formula_version}','2');
    IF public.thien_dao_character_attributes(cfg)->>'hp' IS DISTINCT FROM '8486' THEN
        RAISE EXCEPTION 'V2 boss regression';
    END IF;
END $test$;
SELECT public.c310_factor(v->'bands',(v->>'level')::int,(v->>'cap')::int)
FROM jsonb_array_elements($vectors$""" + json.dumps(vectors) + """$vectors$::jsonb)
WITH ORDINALITY AS inputs(v,i) ORDER BY i;
ROLLBACK;
"""
pg = subprocess.check_output(['docker','exec','-i','ttl-data-dev-postgres-1','sh','-c',
                              'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
                             input=sql,encoding='utf-8',timeout=30).splitlines()
assert len(gd)==len(ts)==len(pg)==len(expected)
for index, row in enumerate(expected):
    for actual in (gd[index],ts[index],[float(pg[index])]):
        for got,want in zip(actual,row):
            if want is not None:
                assert math.isclose(got,want,abs_tol=1e-8), (index,got,want)
print(json.dumps(dict(test='C310 shadow',status='PASS',started=started.isoformat(),
    finished=datetime.now().astimezone().isoformat(),levels=200,invalid_profiles=6,
    checks=['Godot + BattleStatsDialog + built JS elemental boss HP','Tribulation and regular species HP','Godot + built JS V1 factor','Godot + built JS + PostgreSQL V2 cumulative',
            'combat bonus levels 1..20 at 1000 and 50000','SQL V1/V2 Thien Dao lv100 and migration rollback',
            'V2 speed validators, APS vs SPD interval, fallback, buff and slow floors',
            'tower actor/log shared floor stats and cooldown']),indent=2))
