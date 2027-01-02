# C371 Xích Vũ
Version: 1.3.0

S1 range and length_px are 360 before range bonuses. At 70 seals add_hero_9_fire_seal queues five red dragons. Each stores damage from the current S4 level (minimum 1) times s4_damage_ratio (0.5), atk_mult and seal_count before consumption. No burn, knockback or new seals. Old queued jobs use live bonuses if snapshot fields are absent. Existing online skill catalog RPCs unchanged. No offline catalog.

## Changelog
|Version|Change|
|---|---|
|1.3.0|S1 resolves first contact along each punch at full power, later hits use levels[].stats.secondary_damage_ratio (0.5). Domain burn 15% ATK/s for 2s, quake 55–90% every 4s refreshes burn for 2s. No per-pulse seal cap. Existing RPC and snapshot schemas.|
|1.0.1|Each seal dragon deals 50% of one direct S4 dragon hit at all levels.|
|1.0.0|Align S1 reach, inherit S4 direct damage, snapshot bonuses and bind seal to hand.|
