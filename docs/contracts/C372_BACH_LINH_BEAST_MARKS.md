# C372 Bạch Linh Nữ
Version: 1.0.0

Online skills catalog, unchanged RPC payloads. No offline config. S3 stats.trigger_marks = 4, timeout 6s. add_hero_8_beast_mark consumes groups of four per enemy, preserves the remainder and queues procs 0.22s apart. At three marks resonance can complete a set once per enemy, up to five additional explosions per chain. Domain counts only direct marks. S1 returns unused branches. S2 finishes with two marks. S4 holds enemies for 2.5s then explodes.

## Changelog
|Version|Change|
|---|---|
|1.0.0|Four-mark resonance and combat timing independent of visuals.|
