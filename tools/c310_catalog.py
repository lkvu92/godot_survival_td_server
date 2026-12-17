"""Build V2 candidates in memory. Do not publish them to game_config directly."""
from copy import deepcopy
from math import isfinite


def hero_candidate(hero, cap, *, source, combat_max_level=50):
    """Compile the reviewed C238 multiplier inputs to flat deltas, per-stat curves, and combat_rates.

    The caller must explicitly select C238 semantics. The conflicting V1 seed
    interpretation remains in the baseline report for comparison.
    """
    if source != 'C238' or hero.get('formula_version', 1) != 1 or not 2 <= cap <= 10000:
        raise ValueError('Expected reviewed C238 source')
    if not isinstance(combat_max_level, int) or combat_max_level < 2 or combat_max_level > 1000:
        raise ValueError('Invalid combat_max_level')
    result = deepcopy(hero)
    growth, profiles = {}, {}
    combat_rates = {}
    for stat, value in hero['level_up_stats'].items():
        if not isfinite(value) or value < 0:
            raise ValueError(stat)
        if stat in ('hp', 'atk', 'def', 'move_speed', 'attack_speed', 'attack_range'):
            if value < 1:
                raise ValueError('Negative growth needs design review')
            growth[stat] = hero['attributes'][stat] * (value - 1)
            if value > 1:
                profiles[stat] = [dict(from_level=1, to_level=2, factor=1)]
                for level in range(3, cap + 1):
                    coefficient = value ** (level - 2)
                    if not isfinite(coefficient) or coefficient > 1e6:
                        raise ValueError('Curve exceeds limit')
                    profiles[stat].append(dict(from_level=level, to_level=level, factor=coefficient))
            if stat in ('hp', 'atk', 'def'):
                per_level_rate = round((value - 1.0) * 0.25, 8)
                combat_rates[stat] = [per_level_rate] * (combat_max_level - 1)
        else:
            growth[stat] = value
    for stat in ('hp', 'atk', 'def'):
        combat_rates.setdefault(stat, [0.0] * (combat_max_level - 1))
    result.update(
        formula_version=2,
        level_up_stats=growth,
        balance_stats=profiles,
        combat_rates=combat_rates,
        balance_x=[dict(from_level=1, to_level=cap, factor=1)],
    )
    return result


def speed_candidate(progression):
    result = deepcopy(progression)
    contract = result['combat_speed']
    if contract != dict(version=1, hero_unit='spd_points', enemy_source_unit='attacks_per_second',
                        reference_spd=100, skill_flight_enabled=False):
        raise ValueError('Expected a V1 APS catalog')
    framework = result['enemy_framework']
    changed = []

    def convert(stats, path, optional=False):
        if optional and 'attack_speed' not in stats:
            return
        aps = stats['attack_speed']
        if type(aps) not in (float, int) or not isfinite(aps * 100) or aps < 0:
            raise ValueError(path)
        stats['attack_speed'] = aps * 100
        changed.append(path)

    for element, stats in framework.get('boss_element_baselines', {}).items():
        convert(stats, 'boss_element_baselines.' + element)
    for key, species in framework['species'].items():
        convert(species['base_attributes'], key + '.base_attributes')
        convert(species['growth_per_level'], key + '.growth_per_level', True)
        for element, stats in species.get('element_baselines', {}).items():
            convert(stats, key + '.element_baselines.' + element)
    contract.update(version=2, enemy_source_unit='spd_points')
    return result, changed


def extend_balance_x(ranges, cap):
    """Return contiguous 1..cap balance_x bands preserving existing intervals."""
    if not ranges:
        return [dict(from_level=1, to_level=cap, factor=1.0)]
    out = []
    previous = 0
    last_factor = 1.0
    for band in ranges:
        first = int(band['from_level'])
        last = min(int(band['to_level']), cap)
        factor = float(band['factor'])
        if first > previous + 1:
            out.append(dict(from_level=previous + 1, to_level=first - 1, factor=last_factor))
        if last >= first:
            out.append(dict(from_level=first, to_level=last, factor=factor))
            previous = last
            last_factor = factor
    if previous < cap:
        out.append(dict(from_level=previous + 1, to_level=cap, factor=last_factor))
    return out


def round4(val):
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return val
    return round(float(val), 4)


def round4_dict(d):
    if not isinstance(d, dict):
        return d
    return {k: round4(v) for k, v in d.items()}


def build_group_balance(group, cap, stat_keys=('hp', 'atk', 'def')):
    """Build unified V2 per-stat balance_stats and default balance_x=1 for the 5 standard groups."""
    cap = max(1, min(10000, int(cap)))
    default_bands = [dict(from_level=1, to_level=cap, factor=1.0)]
    if group == 'hero':
        hero_default_bands = [
            dict(from_level=frm, to_level=min(cap, frm + 9), factor=1.0)
            for frm in range(1, cap + 1, 10)
        ]
        early_factors = [0.85, 0.9, 0.95, 1.0]
        hero_primary_bands = []
        idx = 0
        for frm in range(1, cap + 1, 10):
            to = min(cap, frm + 9)
            base = early_factors[idx] if idx < len(early_factors) else 1.0 + (idx - len(early_factors) + 1) * 0.15
            hero_primary_bands.append(dict(from_level=frm, to_level=to, factor=round(base + 0.2, 4)))
            idx += 1
        balance_stats = {
            k: (deepcopy(hero_primary_bands) if k in ('hp', 'atk', 'def') else deepcopy(hero_default_bands))
            for k in stat_keys
        }
        return deepcopy(hero_default_bands), balance_stats
    delta_map = {'creep': 0.0, 'boss': 0.1, 'special_boss': 0.2, 'season_boss': 0.3}
    if group not in delta_map:
        raise ValueError(f'Unknown balance group: {group}')
    delta = delta_map[group]
    early_factors = [0.85, 0.9, 0.95, 1.0]
    bands = []
    idx = 0
    for frm in range(1, cap + 1, 10):
        to = min(cap, frm + 9)
        base = early_factors[idx] if idx < len(early_factors) else 1.0 + (idx - len(early_factors) + 1) * 0.15
        bands.append(dict(from_level=frm, to_level=to, factor=round(base + delta, 4)))
        idx += 1
    balance_stats = {}
    for k in stat_keys:
        if k in ('hp', 'atk', 'def'):
            balance_stats[k] = deepcopy(bands)
        else:
            balance_stats[k] = [dict(from_level=1, to_level=cap, factor=1.0)]
    return default_bands, balance_stats


def species_v2_candidate(progression, enemy_kinds=None):
    """Upgrade enemy_framework species to formula_version=2 with per-stat balance_stats and rounded stats."""
    result = deepcopy(progression)
    ef = result['enemy_framework']
    cap = int(ef['max_level'])
    enemy_kinds = enemy_kinds or {}
    upgraded = []
    for key, sp in ef['species'].items():
        already_v2 = sp.get('formula_version') == 2
        if not already_v2 and result.get('combat_speed', {}).get('version') == 2:
            ba = sp.get('base_attributes') or {}
            if isinstance(ba.get('attack_speed'), (int, float)) and 0 < float(ba['attack_speed']) < 10:
                ba['attack_speed'] = round(float(ba['attack_speed']) * 100, 4)
            gp = sp.get('growth_per_level') or {}
            if isinstance(gp.get('attack_speed'), (int, float)) and 0 < float(gp['attack_speed']) < 10:
                gp['attack_speed'] = round(float(gp['attack_speed']) * 100, 4)
        if not already_v2 and sp.get('balance_profile') == 'element_boss':
            baselines = sp.get('element_baselines') or ef.get('boss_element_baselines') or {}
            if baselines:
                growth = sp.setdefault('growth_per_level', {})
                for stat in ('hp', 'atk', 'def'):
                    vals = [float(row[stat]) for row in baselines.values() if isinstance(row, dict) and stat in row]
                    if vals:
                        growth[stat] = round(sum(vals) / len(vals), 4)
        if isinstance(sp.get('base_attributes'), dict):
            sp['base_attributes'] = round4_dict(sp['base_attributes'])
        if isinstance(sp.get('growth_per_level'), dict):
            sp['growth_per_level'] = round4_dict(sp['growth_per_level'])
        kind = enemy_kinds.get(key) or ('boss' if sp.get('role') == 'boss' or sp.get('balance_profile') == 'element_boss' else 'creep')
        group = 'boss' if kind == 'boss' else 'creep'
        bx, bs = build_group_balance(group, cap, ('hp', 'atk', 'def', 'move_speed', 'attack_speed'))
        sp['balance_x'] = bx
        sp['balance_stats'] = bs
        sp['formula_version'] = 2
        upgraded.append(key)
    return result, upgraded
