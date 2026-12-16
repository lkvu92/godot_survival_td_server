"""C310 P4.1 3-way parity (Godot + Built JS + PostgreSQL), V1->V2 drift, monotonicity & rejection checks."""
import json
import math
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT.parent / 'client'
GODOT = sys.argv[1] if len(sys.argv) > 1 else r'C:\Users\lkvu9\Downloads\Godot_v4.6.3-stable_win64.exe\Godot_v4.6.3-stable_win64_console.exe'
OUT_REPORT = CLIENT / 'docs/reports/C310_PROFILES.json'

started = datetime.now().astimezone()
catalog = json.loads((ROOT / 'data/c310_stat_engine_v2_profiles.json').read_text(encoding='utf-8'))
cap = int(catalog['cap_level'])
chars = catalog['characters']

cases = []
# 1. All 5 heroes at key levels
for hid in ('hero_1', 'hero_2', 'hero_3', 'hero_4', 'hero_5'):
    for lvl in (1, 2, 10, 30, 50, 70, 99, 100, 101, 200):
        cases.append(dict(tag=f'hero:{hid}:{lvl}', character=chars[hid], role_id='hero', level=lvl, difficulty_id=''))

# 2. All 69 species (seed + local) at boundary levels
species_ids = [k for k in sorted(chars.keys()) if not k.startswith('hero_') and k != 'huyen_minh_kiem_de']
for sid in species_ids:
    role = 'boss' if 'boss' in chars[sid]['allowed_roles'] else 'creep'
    for lvl in (1, 40, 41, 100, 101, 200):
        cases.append(dict(tag=f'species:{sid}:{lvl}', character=chars[sid], role_id=role, level=lvl, difficulty_id='normal'))

# 3. Reference multi-role character huyen_minh_kiem_de across roles & difficulties + player aptitude
hm = chars['huyen_minh_kiem_de']
for role in ('hero', 'boss', 'special_boss', 'season_boss'):
    for diff in (('',) if role == 'hero' else ('normal', 'epic', 'legend')):
        cases.append(dict(tag=f'multi:{role}:{diff}', character=hm, role_id=role, level=100, difficulty_id=diff))
cases.append(dict(tag='aptitude:kiem_tu', character=hm, role_id='hero', level=100,
                  player_growth_bonus={'atk': 0.20, 'hp': 0.30}, difficulty_id=''))

# 4. Negative / invalid rejection cases
invalid_start = len(cases)
cases.append(dict(tag='bad:unknown_prof', character={**hm, 'profession_id': 'no_such_prof'}, role_id='hero', level=10, difficulty_id=''))
cases.append(dict(tag='bad:disallowed_role', character=chars['stone_ape'], role_id='hero', level=10, difficulty_id=''))
cases.append(dict(tag='bad:unknown_diff', character=chars['stone_ape'], role_id='creep', level=10, difficulty_id='nightmare'))
cases.append(dict(tag='bad:level_over_cap', character=hm, role_id='hero', level=201, difficulty_id=''))
cases.append(dict(tag='bad:neg_aptitude', character=hm, role_id='hero', level=10, player_growth_bonus={'atk': -1.0}, difficulty_id=''))
cases.append(dict(tag='bad:gap_bands', character={**hm, 'balance_stats': {'hp': [{'from_level': 1, 'to_level': 50, 'factor': 1}]}}, role_id='hero', level=10, difficulty_id=''))

with tempfile.TemporaryDirectory() as td:
    vec_path = Path(td) / 'profiles_vectors.json'
    vec_path.write_text(json.dumps(dict(catalog=catalog, cap=cap, cases=cases)), encoding='utf-8')

    # Run Godot
    proc = subprocess.run(
        [GODOT, '--headless', '--path', str(CLIENT), '--scene', 'res://tests/C310Profiles.tscn', '--', str(vec_path)],
        encoding='utf-8', capture_output=True, timeout=60,
    )
    if proc.returncode or 'ERROR:' in proc.stderr or 'SCRIPT ERROR:' in proc.stderr:
        raise RuntimeError(f'Godot failed:\n{proc.stderr}\n{proc.stdout[:400]}')
    gd = json.loads(next(line[14:] for line in proc.stdout.splitlines() if line.startswith('C310_PROFILES=')))

    # Run Built JS (Nakama seed.js)
    js_code = """
const fs=require('fs'), vm=require('vm'), ctx={};
vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/seed.js','utf8'),ctx);
const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
const out=p.cases.map(c=>{
  const r=ctx.evaluateCharacterV2(p.catalog,c.character,c.role_id,c.level,p.cap,c.player_growth_bonus||{},c.difficulty_id||'');
  return r?r.attributes:null;
});
console.log(JSON.stringify(out));
"""
    ts = json.loads(subprocess.check_output(['node', '-e', js_code, str(vec_path)], cwd=ROOT, encoding='utf-8', timeout=30))

    # Run PostgreSQL (351 + 352 in a rolled-back transaction — zero live DB mutation!)
    m351 = (ROOT / 'migrations/351_stat_engine_v2.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')
    m352 = (ROOT / 'migrations/352_stat_engine_v2_profiles_roles.sql').read_text(encoding='utf-8').replace('BEGIN;', '').replace('COMMIT;', '')
    sql = (
        "BEGIN; SET LOCAL lock_timeout='2s';\n" + m351 + "\n" + m352 + "\n"
        "WITH payload AS (SELECT $json$" + json.dumps(dict(catalog=catalog, cap=cap, cases=cases)) + "$json$::jsonb AS j) "
        "SELECT coalesce(jsonb_agg(public.c310_evaluate_character("
        "  payload.j->'catalog', c->'character', c->>'role_id', (c->>'level')::int, (payload.j->>'cap')::int,"
        "  coalesce(c->'player_growth_bonus','{}'::jsonb), coalesce(c->>'difficulty_id','')) -> 'attributes' ORDER BY idx), '[]'::jsonb) "
        "FROM payload, jsonb_array_elements(payload.j->'cases') WITH ORDINALITY AS t(c, idx);\n"
        "ROLLBACK;\n"
    )
    pg_raw = subprocess.check_output(
        ['docker', 'exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
         'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
        input=sql, encoding='utf-8', timeout=60,
    ).strip().splitlines()[-1]
    pg = json.loads(pg_raw)

assert len(gd) == len(ts) == len(pg) == len(cases), (len(gd), len(ts), len(pg), len(cases))

# Verify 3-way parity & rejections
max_parity_diff = 0.0
for idx, c in enumerate(cases):
    if idx >= invalid_start:
        assert gd[idx] is None and ts[idx] is None and pg[idx] is None, (c['tag'], gd[idx], ts[idx], pg[idx])
        continue
    assert isinstance(gd[idx], dict) and isinstance(ts[idx], dict) and isinstance(pg[idx], dict), c['tag']
    for stat in catalog['global_base_stats']:
        g, t, p = float(gd[idx][stat]), float(ts[idx][stat]), float(pg[idx][stat])
        d1, d2 = abs(g - t), abs(g - p)
        max_parity_diff = max(max_parity_diff, d1, d2)
        assert math.isclose(g, t, rel_tol=1e-7, abs_tol=1e-5), (c['tag'], stat, g, t)
        assert math.isclose(g, p, rel_tol=1e-7, abs_tol=1e-5), (c['tag'], stat, g, p)

# Verify V1 vs V2 drift on all 5 Heroes against live DB V1 cpHeroAttributes & monotonicity
drift_js = """
const fs=require('fs'), vm=require('vm'), {execFileSync}=require('child_process'), ctx={};
for(const f of ['seed','combat_power']) vm.runInNewContext(fs.readFileSync('nakama/data/modules/build/'+f+'.js','utf8'),ctx);
const sql="BEGIN READ ONLY; SELECT jsonb_build_object('p',(SELECT value FROM game_config WHERE key='progression'),'heroes',(SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM game_heroes h)); ROLLBACK;";
const db=JSON.parse(execFileSync('docker',['exec','-i','ttl-data-dev-postgres-1','sh','-c','psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],{input:sql,maxBuffer:16*1024*1024,encoding:'utf8'}));
const cat=JSON.parse(fs.readFileSync('data/c310_stat_engine_v2_profiles.json','utf8'));
let maxPct=0; const rows=[];
for(const h of db.heroes){
  for(const lvl of [1,10,30,50,70,99]){
    const v1=ctx.cpHeroAttributes(h,lvl,db.p);
    const v2=ctx.evaluateCharacterV2(cat,cat.characters[h.id],'hero',lvl,200).attributes;
    for(const stat of ['hp','atk','def','attack_speed','move_speed']){
      const pct=Math.abs(v2[stat]-v1[stat])/Math.max(Math.abs(v1[stat]),1e-9)*100;
      if(pct>maxPct) maxPct=pct;
      rows.push({hero:h.id,level:lvl,stat,v1:Math.round(v1[stat]*10000)/10000,v2:Math.round(v2[stat]*10000)/10000,drift_pct:Math.round(pct*10000)/10000});
    }
  }
}
console.log(JSON.stringify({maxPct:Math.round(maxPct*1000000)/1000000,checks:rows.length,sample:rows.slice(0,10)}));
"""
drift = json.loads(subprocess.check_output(['node', '-e', drift_js], cwd=ROOT, encoding='utf-8', timeout=30))
assert drift['maxPct'] <= 5.0, drift

# Check monotonic HP/ATK/DEF across all hero & species evaluations
by_entity = {}
for idx, c in enumerate(cases[:invalid_start]):
    if c['tag'].startswith(('hero:', 'species:')):
        prefix = ':'.join(c['tag'].split(':')[:2])
        by_entity.setdefault(prefix, []).append((c['level'], gd[idx]))
monotonic_entities = 0
for prefix, seq in by_entity.items():
    seq.sort(key=lambda x: x[0])
    for i in range(1, len(seq)):
        for stat in ('hp', 'atk', 'def'):
            assert seq[i][1][stat] >= seq[i - 1][1][stat] - 1e-9, (prefix, stat, seq[i - 1][0], seq[i][0])
    monotonic_entities += 1

report = {
    'test': 'C310 P4.1 Global Base, Professions, Profiles & 3-way parity',
    'status': 'PASS',
    'started': started.isoformat(),
    'finished': datetime.now().astimezone().isoformat(),
    'catalog_summary': {
        'professions': len(catalog['professions']),
        'stat_profiles': len(catalog['stat_profiles']),
        'growth_profiles': len(catalog['growth_profiles']),
        'balance_profiles': len(catalog['balance_profiles']),
        'combat_roles': len(catalog['combat_roles']),
        'difficulty_profiles': len(catalog['difficulty_profiles']),
        'mapped_characters': len(chars),
        'mapped_species': len(species_ids),
    },
    'vectors_tested': len(cases),
    'valid_vectors': invalid_start,
    'invalid_rejected': len(cases) - invalid_start,
    'max_3way_parity_diff': max_parity_diff,
    'v1_vs_v2_hero_drift': drift,
    'monotonic_entities_verified': monotonic_entities,
}
OUT_REPORT.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps({k: v for k, v in report.items() if k != 'v1_vs_v2_hero_drift'} | {'max_hero_drift_pct': drift['maxPct'], 'hero_drift_checks': drift['checks']}, indent=2))
