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


def species_v2_candidate(progression):
    """Upgrade enemy_framework species to formula_version=2 with contiguous 1..max_level balance_x.

    For element_boss species transitioning from V1 (where element_baselines acted as per-level
    multipliers), calibrate growth_per_level hp/atk/def to the mean of element_baselines so V2
    cumulative_v2 growth remains smooth without a 4x cliff drop.
    """
    result = deepcopy(progression)
    ef = result['enemy_framework']
    cap = int(ef['max_level'])
    upgraded = []
    for key, sp in ef['species'].items():
        already_v2 = sp.get('formula_version') == 2
        sp['balance_x'] = extend_balance_x(sp.get('balance_x', []), cap)
        if not already_v2 and sp.get('balance_profile') == 'element_boss':
            baselines = sp.get('element_baselines') or ef.get('boss_element_baselines') or {}
            if baselines:
                growth = sp.setdefault('growth_per_level', {})
                for stat in ('hp', 'atk', 'def'):
                    vals = [float(row[stat]) for row in baselines.values() if isinstance(row, dict) and stat in row]
                    if vals:
                        growth[stat] = round(sum(vals) / len(vals), 6)
        sp['formula_version'] = 2
        upgraded.append(key)
    return result, upgraded
