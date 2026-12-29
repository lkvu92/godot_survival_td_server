# C376 Creep passives 1.1.0
Stage entry passive_ids is zero or one ID in enemy_framework.creep_passives. Difficulty override inherits when absent, [] disables. Boss forbidden. Catalog maps IDs to positive numeric parameters in seconds, pixels and HP fractions. Existing HTTP stage admin and stage plan RPCs carry the entry. Resolve once at compile_entry, persist motion and timer state with the enemy. Server release only, reject unknown IDs and invalid values. No offline fallback. Line projectiles stop after contact while radial damage remains unchanged.
## Changelog
|Version|Change|
|---|---|
|1.0.1|Verify active V4 header and stage after local catalog publish. Retry publication without replaying growth.|
|1.0.0|Arc 9 dash, shield, blink and sidestep. Growth V2 recalibration at 70/80 for Arc 9/10.|
|1.1.0|Equip Arc 7-10 creeps. Sidestep once per basic volley. Three-cell shields use green, dark violet and ice palettes.|
