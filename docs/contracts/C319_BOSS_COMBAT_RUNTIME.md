# C319.1 Boss Combat Runtime & Domain Compatibility
Version 1.1.0 | ACTIVE

Campaign V2 bosses use attack_speed in SPD points. Basic casts use fixed skill elements. Plain basic hits stay neutral per C240. Stop distance <=220 px and basic reach <=225 px inside the 250 px domain. Apply attack_slow once to native attack timers, shared _a0 and Thien Ma -B only. Keep phase scaling independent.

Enemy.basic_attack_rate() returns a dimensionless multiplier. Shared and -B timers consume scaled seconds. No RPC changes. Use the authenticated snapshot only. Missing data blocks gameplay. Headless tests may consume an explicit local projection.

## Changelog
| Version | Date | Change |
|---|---|---|
| 1.1.0 | 2026-12-19 | Unify basic rates and verify live boss loadouts and domain timing. |
| 1.0.0 | 2026-12-18 | C319 boss range and native skills. |
