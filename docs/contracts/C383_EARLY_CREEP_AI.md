# C383 Campaign Arc 3-5 creep openers

Version 1.0.0 ACTIVE

## Online contract
Use authenticated bootstrap and the published release V4 skill atlas and loadout templates. No new RPC or local fallback. Invalid online data blocks admission. Each of the 12 campaign creep species equips one primary skill in its single-element branch on all three difficulties. Preserve authored passives, existing Legend follow-ups, stats, roles and bosses. C292 supplies the four Earth primaries. Old payloads retain original triggers.

## Skill interface
Native primary payload.params.ai carries {"version":1,"opening":true,"range":180}. Range is in world pixels. ModeTriggers.advance evaluates current target range and cooldown independently of the basic clock. Healing still requires an injured ally. Dash respects its minimum distance. Web and spores lock target position at cast start. The existing timeline owns hit tests, warning and recovery. Active skills use combat_cadence and existing snapshot state.

## Changelog
| Version | Change |
|---|---|
| 1.0.0 | Equip a single primary per creep and prefer it when eligible in Arcs 3-5. |

## Local verification
Generate with node server/tools/apply_c383_local.cjs --fixture. Run Godot TestC383Campaign.tscn with -- res://../tmp/c383fixture.json before using --apply on local development. The local publisher checks revisions, saves a backup, publishes the catalog and verifies the V4 release.

Local catalog 154, config 141. Twelve controller starts, 90 stage admissions, all three mode effects suites and both HTTP config endpoints passed. Gate 8/10. Legacy candidate regeneration requires output/arc1-7-skill-modes/effects.json, absent in this checkout. Manual battle balance remains unmeasured.
