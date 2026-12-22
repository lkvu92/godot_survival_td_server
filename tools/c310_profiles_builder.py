"""Build authoritative C310 P4/P5 V2 profile catalog (read-only from seed + local DB)."""
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'data/c310_stat_engine_v2_profiles.json'

GLOBAL_BASE = {
    'hp': 100.0,
    'atk': 10.0,
    'def': 5.0,
    'move_speed': 260.0,
    'attack_speed': 100.0,
    'attack_range': 320.0,
    'crit_rate': 0.05,
    'crit_damage': 1.5,
    'dodge_rate': 0.0,
    'regen_percent_per_10s': 0.0,
    'luck': 0.0,
}

PROFESSIONS = {
    # 4 Dao paths x 2 professions (STAT_ENGINE_V2 §2)
    'cuong_cong': {'dao': 'luyen_the', 'name': 'Cường Công', 'stat_profile_id': 'sp_cuong_cong', 'growth_profile_id': 'gp_cuong_cong', 'balance_profile_id': 'bp_hero_standard'},
    'cuong_thu': {'dao': 'luyen_the', 'name': 'Cường Thủ', 'stat_profile_id': 'sp_cuong_thu', 'growth_profile_id': 'gp_cuong_thu', 'balance_profile_id': 'bp_hero_standard'},
    'kiem_tu': {'dao': 'luyen_khi', 'name': 'Kiếm Tu', 'stat_profile_id': 'sp_kiem_tu', 'growth_profile_id': 'gp_kiem_tu', 'balance_profile_id': 'bp_hero_standard'},
    'phap_tu': {'dao': 'luyen_khi', 'name': 'Pháp Tu', 'stat_profile_id': 'sp_phap_tu', 'growth_profile_id': 'gp_phap_tu', 'balance_profile_id': 'bp_hero_standard'},
    'ngu_thu_su': {'dao': 'luyen_hon', 'name': 'Ngự Thú Sư', 'stat_profile_id': 'sp_ngu_thu_su', 'growth_profile_id': 'gp_ngu_thu_su', 'balance_profile_id': 'bp_hero_standard'},
    'hon_su': {'dao': 'luyen_hon', 'name': 'Hồn Sư', 'stat_profile_id': 'sp_hon_su', 'growth_profile_id': 'gp_hon_su', 'balance_profile_id': 'bp_hero_standard'},
    'khoi_loi_su': {'dao': 'luyen_kim', 'name': 'Khôi Lỗi Sư', 'stat_profile_id': 'sp_khoi_loi_su', 'growth_profile_id': 'gp_khoi_loi_su', 'balance_profile_id': 'bp_hero_standard'},
    'tran_phap_su': {'dao': 'luyen_kim', 'name': 'Trận Pháp Sư', 'stat_profile_id': 'sp_tran_phap_su', 'growth_profile_id': 'gp_tran_phap_su', 'balance_profile_id': 'bp_hero_standard'},
    # 8 Creep combat styles (each selects ONE stat_profile)
    'balanced': {'dao': 'creep', 'name': 'Balanced', 'stat_profile_id': 'sp_creep_balanced', 'growth_profile_id': 'gp_creep_balanced', 'balance_profile_id': 'bp_enemy_standard'},
    'tanker': {'dao': 'creep', 'name': 'Tanker', 'stat_profile_id': 'sp_creep_tanker', 'growth_profile_id': 'gp_creep_tanker', 'balance_profile_id': 'bp_enemy_standard'},
    'warrior': {'dao': 'creep', 'name': 'Warrior', 'stat_profile_id': 'sp_creep_warrior', 'growth_profile_id': 'gp_creep_warrior', 'balance_profile_id': 'bp_enemy_standard'},
    'ranger': {'dao': 'creep', 'name': 'Ranger', 'stat_profile_id': 'sp_creep_ranger', 'growth_profile_id': 'gp_creep_ranger', 'balance_profile_id': 'bp_enemy_standard'},
    'mage': {'dao': 'creep', 'name': 'Mage', 'stat_profile_id': 'sp_creep_mage', 'growth_profile_id': 'gp_creep_mage', 'balance_profile_id': 'bp_enemy_standard'},
    'assassin': {'dao': 'creep', 'name': 'Assassin', 'stat_profile_id': 'sp_creep_assassin', 'growth_profile_id': 'gp_creep_assassin', 'balance_profile_id': 'bp_enemy_standard'},
    'summoner': {'dao': 'creep', 'name': 'Summoner', 'stat_profile_id': 'sp_creep_summoner', 'growth_profile_id': 'gp_creep_summoner', 'balance_profile_id': 'bp_enemy_standard'},
    'support': {'dao': 'creep', 'name': 'Support', 'stat_profile_id': 'sp_creep_support', 'growth_profile_id': 'gp_creep_support', 'balance_profile_id': 'bp_enemy_standard'},
}

STAT_PROFILES = {
    'sp_cuong_cong': {'base_bonus': {'hp': 0.25, 'atk': 0.15, 'def': 0.10}, 'flat_bonus': {}},
    'sp_cuong_thu': {'base_bonus': {'hp': 0.40, 'atk': -0.05, 'def': 0.35}, 'flat_bonus': {}},
    'sp_kiem_tu': {'base_bonus': {'hp': 0.0, 'atk': 0.20, 'def': 0.0, 'attack_speed': 0.10}, 'flat_bonus': {}},
    'sp_phap_tu': {'base_bonus': {'hp': -0.10, 'atk': 0.25, 'def': -0.10, 'attack_range': 0.15}, 'flat_bonus': {}},
    'sp_ngu_thu_su': {'base_bonus': {'hp': 0.10, 'atk': 0.05, 'def': 0.10}, 'flat_bonus': {}},
    'sp_hon_su': {'base_bonus': {'hp': -0.05, 'atk': 0.15, 'def': 0.0, 'move_speed': 0.05}, 'flat_bonus': {}},
    'sp_khoi_loi_su': {'base_bonus': {'hp': 0.20, 'atk': 0.0, 'def': 0.25}, 'flat_bonus': {}},
    'sp_tran_phap_su': {'base_bonus': {'hp': 0.05, 'atk': 0.10, 'def': 0.15, 'attack_range': 0.10}, 'flat_bonus': {}},
    'sp_creep_balanced': {'base_bonus': {}, 'flat_bonus': {}},
    'sp_creep_tanker': {'base_bonus': {'hp': 0.35, 'def': 0.40, 'atk': -0.15}, 'flat_bonus': {}},
    'sp_creep_warrior': {'base_bonus': {'hp': 0.15, 'atk': 0.15, 'def': 0.10}, 'flat_bonus': {}},
    'sp_creep_ranger': {'base_bonus': {'hp': -0.15, 'atk': 0.20, 'attack_range': 0.25}, 'flat_bonus': {}},
    'sp_creep_mage': {'base_bonus': {'hp': -0.20, 'atk': 0.25, 'def': -0.15, 'attack_range': 0.25}, 'flat_bonus': {}},
    'sp_creep_assassin': {'base_bonus': {'hp': -0.20, 'atk': 0.30, 'move_speed': 0.15}, 'flat_bonus': {}},
    'sp_creep_summoner': {'base_bonus': {'hp': -0.10, 'atk': 0.10, 'attack_range': 0.20}, 'flat_bonus': {}},
    'sp_creep_support': {'base_bonus': {'hp': 0.0, 'atk': -0.10, 'def': 0.15, 'attack_range': 0.15}, 'flat_bonus': {}},
}

GROWTH_PROFILES = {
    'gp_cuong_cong': {'growth': {'hp': 18.0, 'atk': 2.8, 'def': 1.8}},
    'gp_cuong_thu': {'growth': {'hp': 25.0, 'atk': 1.5, 'def': 3.0}},
    'gp_kiem_tu': {'growth': {'hp': 10.0, 'atk': 3.0, 'def': 1.0}},
    'gp_phap_tu': {'growth': {'hp': 8.0, 'atk': 4.5, 'def': 0.8}},
    'gp_ngu_thu_su': {'growth': {'hp': 14.0, 'atk': 2.2, 'def': 1.5}},
    'gp_hon_su': {'growth': {'hp': 11.0, 'atk': 3.2, 'def': 1.1}},
    'gp_khoi_loi_su': {'growth': {'hp': 20.0, 'atk': 2.0, 'def': 2.5}},
    'gp_tran_phap_su': {'growth': {'hp': 13.0, 'atk': 2.6, 'def': 1.9}},
    'gp_creep_balanced': {'growth': {'hp': 70.0, 'atk': 4.0, 'def': 1.2}},
    'gp_creep_tanker': {'growth': {'hp': 105.0, 'atk': 3.0, 'def': 2.2}},
    'gp_creep_warrior': {'growth': {'hp': 80.0, 'atk': 5.0, 'def': 1.4}},
    'gp_creep_ranger': {'growth': {'hp': 55.0, 'atk': 5.5, 'def': 0.9}},
    'gp_creep_mage': {'growth': {'hp': 50.0, 'atk': 6.0, 'def': 0.8}},
    'gp_creep_assassin': {'growth': {'hp': 55.0, 'atk': 6.5, 'def': 0.8}},
    'gp_creep_summoner': {'growth': {'hp': 60.0, 'atk': 4.5, 'def': 1.0}},
    'gp_creep_support': {'growth': {'hp': 65.0, 'atk': 3.5, 'def': 1.3}},
}

BALANCE_PROFILES = {
    'bp_hero_standard': {
        'id': 'bp_hero_standard',
        'ranges': [
            {'from_level': 1, 'to_level': 100, 'default': 1.0, 'stats': {}},
            {'from_level': 101, 'to_level': 200, 'default': 1.0, 'stats': {'hp': 1.2, 'atk': 1.5, 'def': 1.1, 'attack_speed': 0.5}},
        ],
    },
    'bp_enemy_standard': {
        'id': 'bp_enemy_standard',
        'ranges': [
            {'from_level': 1, 'to_level': 20, 'default': 0.75, 'stats': {}},
            {'from_level': 21, 'to_level': 40, 'default': 0.85, 'stats': {}},
            {'from_level': 41, 'to_level': 60, 'default': 1.15, 'stats': {}},
            {'from_level': 61, 'to_level': 80, 'default': 1.25, 'stats': {}},
            {'from_level': 81, 'to_level': 100, 'default': 1.40, 'stats': {}},
            {'from_level': 101, 'to_level': 200, 'default': 1.0, 'stats': {}},
        ],
    },
}

COMBAT_ROLES = {
    'hero': {'multipliers': {'hp': 1.0, 'atk': 1.0, 'def': 1.0, 'move_speed': 1.0, 'attack_speed': 1.0}},
    'creep': {'multipliers': {'hp': 0.6, 'atk': 0.7, 'def': 0.5, 'move_speed': 1.0, 'attack_speed': 0.9}},
    'boss': {'multipliers': {'hp': 10.0, 'atk': 1.5, 'def': 1.5, 'move_speed': 0.9, 'attack_speed': 1.0}},
    'special_boss': {'multipliers': {'hp': 35.0, 'atk': 2.0, 'def': 2.0, 'move_speed': 1.0, 'attack_speed': 1.1}},
    'season_boss': {'multipliers': {'hp': 1.0, 'atk': 2.5, 'def': 2.5, 'move_speed': 1.0, 'attack_speed': 1.1}, 'season_hp_budget_separated': True},
}

# Separated from level (P5.1), calibrated from P3.2 combat matrix
DIFFICULTY_PROFILES = {
    'normal': {'multipliers': {'hp': 1.0, 'atk': 1.0, 'def': 1.0}},
    'epic': {'multipliers': {'hp': 1.35, 'atk': 1.20, 'def': 1.15}},
    'legend': {'multipliers': {'hp': 1.75, 'atk': 1.45, 'def': 1.30}},
}

HERO_PROFESSION = {
    'hero_1': 'phap_tu',
    'hero_2': 'kiem_tu',
    'hero_3': 'cuong_cong',
    'hero_4': 'hon_su',
    'hero_5': 'cuong_thu',
}

ROLE_TO_ARCHETYPE = {
    'tank': 'tanker',
    'damage': 'warrior',
    'ranged': 'ranger',
    'mage': 'mage',
    'assassin': 'assassin',
    'summoner': 'summoner',
    'support': 'support',
    'boss': 'cuong_cong',
}


def c238_bands(ratio, cap):
    if ratio <= 1.0:
        return [{'from_level': 1, 'to_level': cap, 'factor': 1.0}]
    bands = [{'from_level': 1, 'to_level': 2, 'factor': 1.0}]
    for lvl in range(3, cap + 1):
        bands.append({'from_level': lvl, 'to_level': lvl, 'factor': round(ratio ** (lvl - 2), 10)})
    return bands


def build():
    sql = (
        "BEGIN READ ONLY;"
        "SELECT jsonb_build_object("
        "'heroes',(SELECT jsonb_agg(jsonb_build_object('id',id,'element',element,'attributes',attributes,'level_up_stats',level_up_stats,'balance_x',balance_x) ORDER BY id) FROM game_heroes),"
        "'species',(SELECT value->'enemy_framework'->'species' FROM game_config WHERE key='progression'));"
        "ROLLBACK;"
    )
    proc = subprocess.run(
        ['docker', 'exec', '-i', 'ttl-data-dev-postgres-1', 'sh', '-c',
         'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d nakama'],
        input=sql, text=True, encoding='utf-8', capture_output=True, check=True,
    )
    db = json.loads(proc.stdout.strip())
    seed_prog = json.loads((ROOT / 'data/progression.json').read_text(encoding='utf-8-sig'))
    seed_species = seed_prog['enemy_framework']['species']

    characters = {}
    # Reference §2 example character
    characters['huyen_minh_kiem_de'] = {
        'id': 'huyen_minh_kiem_de',
        'profession_id': 'kiem_tu',
        'element': 'metal',
        'growth_bonus': {'atk': 0.15},
        'allowed_roles': ['hero', 'boss', 'special_boss', 'season_boss'],
        'exclusive_boss_skills': ['boss_thien_uy_kiem_vuc'],
    }

    # Map all 5 DB heroes with exact C238 parity overrides (cap=99 -> extended cleanly to 200)
    cap = 200
    for h in db['heroes']:
        hid = h['id']
        prof_id = HERO_PROFESSION.get(hid, 'kiem_tu')
        prof = PROFESSIONS[prof_id]
        sp = STAT_PROFILES[prof['stat_profile_id']]
        gp = GROWTH_PROFILES[prof['growth_profile_id']]
        flat_bonus = {}
        growth_bonus = {}
        role_growth_overrides = {'hero': {}}
        balance_stats = {}
        for stat, gval in GLOBAL_BASE.items():
            sp_base_val = gval * (1.0 + sp['base_bonus'].get(stat, 0.0)) + sp['flat_bonus'].get(stat, 0.0)
            target_base = float(h['attributes'].get(stat, sp_base_val))
            delta_flat = round(target_base - sp_base_val, 8)
            if abs(delta_flat) > 1e-9:
                flat_bonus[stat] = delta_flat
            lu = float(h['level_up_stats'].get(stat, 0.0))
            if stat in ('hp', 'atk', 'def', 'move_speed', 'attack_speed', 'attack_range'):
                target_g = round(target_base * max(0.0, lu - 1.0), 8)
                tpl_g = float(gp['growth'].get(stat, 0.0))
                if tpl_g > 0 and target_g > 0:
                    growth_bonus[stat] = round(target_g / tpl_g - 1.0, 8)
                elif target_g > 0:
                    role_growth_overrides['hero'][stat] = target_g
                else:
                    growth_bonus[stat] = -1.0 if tpl_g > 0 else 0.0
                if lu > 1.0:
                    # Keep exponential C238 exact through 99, linear cap factor after 99 to stay <= 1e6
                    bands = c238_bands(lu, 99) + [{'from_level': 100, 'to_level': cap, 'factor': round(lu ** 97, 10)}]
                    balance_stats[stat] = bands
            else:
                if lu > 0:
                    role_growth_overrides['hero'][stat] = lu
                    balance_stats[stat] = [{'from_level': 1, 'to_level': cap, 'factor': 1.0}]
        entry = {
            'id': hid,
            'profession_id': prof_id,
            'element': h['element'],
            'flat_bonus': flat_bonus,
            'growth_bonus': {k: v for k, v in growth_bonus.items() if abs(v) > 1e-9},
            'allowed_roles': ['hero'],
        }
        if role_growth_overrides['hero']:
            entry['role_growth_overrides'] = role_growth_overrides
        if balance_stats:
            entry['balance_stats'] = balance_stats
        characters[hid] = entry

    # Map all union species (seed 50 + local 69)
    all_species = dict(seed_species)
    all_species.update(db['species'])
    for sid in sorted(all_species.keys()):
        sp_row = all_species[sid]
        is_boss = sp_row.get('role') == 'boss'
        role_id = 'boss' if is_boss else 'creep'
        prof_id = ROLE_TO_ARCHETYPE.get(sp_row.get('role', ''), 'balanced')
        prof = PROFESSIONS[prof_id]
        sp_prof = STAT_PROFILES[prof['stat_profile_id']]
        gp_prof = GROWTH_PROFILES[prof['growth_profile_id']]
        rmuls = COMBAT_ROLES[role_id]['multipliers']
        base_attrs = sp_row.get('base_attributes', {})
        growth_attrs = sp_row.get('growth_per_level', {})
        flat_bonus = {}
        role_growth_overrides = {role_id: {}}
        for stat in ('hp', 'atk', 'def', 'move_speed', 'attack_speed', 'attack_range'):
            raw_base = float(base_attrs.get(stat, GLOBAL_BASE[stat]))
            if stat == 'attack_speed' and seed_prog['combat_speed']['version'] != 2:
                raw_base = raw_base * 100.0  # V2 SPD points
            rmul = float(rmuls.get(stat, 1.0))
            unscaled_target = raw_base / rmul if rmul > 0 else raw_base
            sp_base_val = GLOBAL_BASE[stat] * (1.0 + sp_prof['base_bonus'].get(stat, 0.0)) + sp_prof['flat_bonus'].get(stat, 0.0)
            delta_flat = round(unscaled_target - sp_base_val, 8)
            if abs(delta_flat) > 1e-9:
                flat_bonus[stat] = delta_flat
            raw_g = float(growth_attrs.get(stat, 0.0))
            if stat == 'attack_speed' and seed_prog['combat_speed']['version'] != 2:
                raw_g = raw_g * 100.0
            unscaled_g = round(raw_g / rmul if rmul > 0 else raw_g, 8)
            if abs(unscaled_g - float(gp_prof['growth'].get(stat, 0.0))) > 1e-9:
                role_growth_overrides[role_id][stat] = unscaled_g
        entry = {
            'id': sid,
            'profession_id': prof_id,
            'element': sp_row.get('element', 'neutral'),
            'flat_bonus': flat_bonus,
            'allowed_roles': ['hero', 'boss', 'special_boss', 'season_boss'] if is_boss else ['creep'],
            'source_scope': 'both' if (sid in seed_species and sid in db['species']) else ('local_only' if sid in db['species'] else 'seed_only'),
        }
        if role_growth_overrides[role_id]:
            entry['role_growth_overrides'] = role_growth_overrides
        if is_boss:
            entry['exclusive_boss_skills'] = sp_row.get('boss_skills', []) or ['boss_enrage_passive']
        characters[sid] = entry

    doc = {
        'version': 2,
        'contract': 'C310',
        'cap_level': cap,
        'global_base_stats': GLOBAL_BASE,
        'professions': PROFESSIONS,
        'stat_profiles': STAT_PROFILES,
        'growth_profiles': GROWTH_PROFILES,
        'balance_profiles': BALANCE_PROFILES,
        'combat_roles': COMBAT_ROLES,
        'difficulty_profiles': DIFFICULTY_PROFILES,
        'characters': characters,
    }
    OUT.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(json.dumps({
        'status': 'OK',
        'out': str(OUT),
        'professions': len(PROFESSIONS),
        'stat_profiles': len(STAT_PROFILES),
        'growth_profiles': len(GROWTH_PROFILES),
        'balance_profiles': len(BALANCE_PROFILES),
        'combat_roles': len(COMBAT_ROLES),
        'difficulty_profiles': len(DIFFICULTY_PROFILES),
        'characters': len(characters),
        'seed_species': len(seed_species),
        'local_species': len(db['species']),
    }, indent=2))


if __name__ == '__main__':
    build()
