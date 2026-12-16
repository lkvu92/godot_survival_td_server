"""Compare candidate conversion with the historical C238 progression, without publishing."""
import json
import math
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

root = Path(__file__).resolve().parents[1]
client = root.parent/'client'
sys.path.insert(0,str(root/'tools'))
from c310_catalog import hero_candidate

start = datetime.now().astimezone()
seed = json.loads((root/'data/heroes.json').read_text('utf-8-sig'))
data = json.loads((root/'data/progression.json').read_text('utf-8-sig'))
cap = data['persistent_leveling']['max_hero_level']
combat_cap = data['combat_leveling']['max_level']
assert (cap,combat_cap)==(99,50)
heroes = [hero_candidate(h,cap,source='C238') for h in seed]
for hero in heroes:
    hero['combat_rates'] = {key:[0.02]*(combat_cap-1) for key in ('hp','atk','def')}
with tempfile.TemporaryDirectory() as d:
    source, dest = Path(d)/'input.json',Path(d)/'out.json'
    source.write_text(json.dumps(dict(heroes=heroes,progression=data)),encoding='utf-8')
    proc = subprocess.run([sys.argv[1],'--headless','--path',client,'--scene','res://tests/C310Hero.tscn',
                           '--quit-after','300','--',source,dest],capture_output=True,encoding='utf-8',timeout=60)
    if proc.returncode or 'ERROR:' in proc.stderr:
        raise RuntimeError(proc.stderr[:1200])
    actual = json.loads(dest.read_text('utf-8'))
    script = """
const fs=require('fs'),vm=require('vm'),ctx={};
for(const file of ['seed','combat_power'])
  vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/'+file+'.js','utf8'),ctx);
const data=JSON.parse(fs.readFileSync(process.argv[1]));
console.log(JSON.stringify(data.heroes.map(h=>Array.from({length:99},(_,i)=>ctx.cpHeroAttributes(h,i+1,data.progression)))));
"""
    server = json.loads(subprocess.check_output(['node','-e',script,source],cwd=root))
assert len(actual)==len(server)==len(seed)==5
for i,hero in enumerate(seed):
    reference = hero['attributes'].copy()
    for level in range(cap):
        for row in (actual[i][level],server[i][level]):
            for stat in hero['level_up_stats']:
                assert math.isclose(row[stat],reference[stat],rel_tol=1e-9,abs_tol=1e-9),(hero['id'],level,stat,row[stat],reference[stat])
        for key,growth in hero['level_up_stats'].items():
            if key in ('hp','atk','def','attack_speed','move_speed','attack_range'):
                reference[key] *= growth
            else:
                limit = {'crit_rate':1,'crit_damage':10,'regen_percent_per_10s':0.1,'luck':70}[key]
                reference[key] = min(limit,reference.get(key,0)+growth)
print(json.dumps(dict(test='C310 C238 candidate, lobby, JS combat power, Player setup and HP buff reset',
    status='PASS',heroes=5,persistent_levels=cap,combat_levels=combat_cap,actor_levels=[1,30,99],
    assumption='C238 semantics on seed; simulated 2% per combat level, not live',
    started=start.isoformat(),finished=datetime.now().astimezone().isoformat()),indent=2))
