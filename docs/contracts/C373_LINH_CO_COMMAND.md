# C373 Linh Cơ
Version: 1.2.0

The existing online skill catalog supplies numeric levels[].stats. No RPC changes or offline catalog. S1 commands one target for 4s. S2 applies the strongest web only. S3 repairs skill puppets and unlocks energy at 25/50/75/100. S4 refreshes one general after the current move. Domain actors retain independent lifetimes. SkillManager stores hero_7_state including energy, timers and summon combat state. Older saves start with no command. Actor references never cross the wire.

## Changelog
|Version|Change|
|---|---|
|1.2.0|S3 cooldown 15s, repair 30%, resonance heal 10%. S4 cooldown 16s, push 150px, quake stun 0.8s at all levels. Unlimited attackers within 100px of puppets or 160px of generals, 3s cumulative distraction per creep. Runner ignores summons, hero in reach takes priority. Optional run state summon_focus_seconds defaults to zero.|
|1.0.1|S3 inherits 8% DEF, moves at 152?168 and deals 85% of previous needle damage. S4 inherits 12% DEF and moves at 180?196. S4 damage unchanged.|
|1.0.0|Command, repair, resonance, field and general skill parameters.|

## Web Admin
Use System Config → game_play → linh_co_general. Publish the JSON object via the existing config release. Empty {} uses level stats. Overrides affect both S4 and domain generals at setup. Keys are leash, charge_hits, needle_count, needle_delay, quake_start, quake_range, quake_radius, quake_stun, quake_cooldown, quake_waves, quake_interval, quake_ratio, fists_start, fists_count, fists_radius, fists_interval, fists_flight, fists_cooldown and fists_ratio. Intervals use seconds, distances use pixels, and ratios multiply punch damage. Invalid keys and values are rejected on save and publish.
