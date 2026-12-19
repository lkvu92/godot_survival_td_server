"""Audit C362 progression against a JSON catalog snapshot. No database writes."""
import argparse, json
from pathlib import Path


def simulate(stages, requirements, daily_stamina=249, target=99):
    level, exp, stamina, battles, day = 1, 0, 30, 0, 0
    milestones = {}
    while level < target:
        day += 1
        # Daily inflow is spent as it arrives. It is not a single grant into the
        # 200-point storage bar, which would incorrectly discard 49 points/day.
        for hour in range(16):
            # 192 natural + 45 ads + 12 weekly/check-in average = 249/day.
            # The player spends stamina as it arrives during 16 active hours.
            if daily_stamina == 249:
                inflow = 12 + (15 if hour in (0, 6, 12) else 0) + (12 if hour == 0 else 0)
            else:
                inflow = daily_stamina // 16 + (1 if hour < daily_stamina % 16 else 0)
            stamina = min(200, stamina + inflow)
            while stamina >= 3 and level < target:
                available = [s for s in stages if s['level'] <= level and s['cost'] == 3]
                if not available: raise ValueError(f'No Legend stage at level {level}')
                stage = max(available, key=lambda s: s['exp'])
                stamina -= 3
                exp += stage['exp']
                battles += 1
                while level < target and exp >= requirements[level-1]:
                    # Breakthrough is assumed successful immediately. Its real time and
                    # cost must be added from observed account data before release.
                    exp -= requirements[level-1]
                    level += 1
                    stamina = max(stamina, 30)
                    if level in (30, 50, 70, 90, 99):
                        milestones[level] = {'day': day, 'battles': battles}
    return milestones


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('catalog', type=Path, nargs='?')
    parser.add_argument('--seed', action='store_true')
    parser.add_argument('--daily-stamina', type=int, default=249)
    args = parser.parse_args()
    if args.seed:
        root = Path(__file__).resolve().parents[1] / 'data'
        normal = json.loads((root / 'stages.json').read_text(encoding='utf8'))
        arc8 = json.loads((root / 'c287_ma_uyen_authoring.json').read_text(encoding='utf8'))['stages']
        arc9_10 = json.loads((root / 'c301_thien_ma_authoring.json').read_text(encoding='utf8'))['stages']
        authored = [s for s in normal + arc8 + arc9_10 if s['arc_id'] != 'arc_0']
        if len(authored) != 100: raise ValueError('Expected 100 authored stages')
        requirements = json.loads((root / 'progression.json').read_text(encoding='utf8'))['persistent_leveling']['user_exp_required']
        stages = []
        for stage in authored:
            base = sum(e['count'] * int(e.get('exp', e.get('modifiers', {}).get('exp', 0)))
                       for wave in stage['waves'] for e in wave['entries'])
            stages.append({'level': stage['level'], 'cost': 3,
                           'exp': round(base * stage['exp_weight'] * 2.25)})
        data = {'stages': stages, 'requirements': requirements}
    else:
        if args.catalog is None: parser.error('Provide catalog or --seed')
        data = json.loads(args.catalog.read_text(encoding='utf8'))
    print(json.dumps(simulate(data['stages'], data['requirements'], args.daily_stamina), ensure_ascii=False))


if __name__ == '__main__': main()
