# C281 acceptance ? evolving tribulation spirits

Date: 2026-11-25. Technical status: PASS. Gate score: 9/10.

## Delivered
Four existing spirit asset sets (20 sheets, nine 512px frames each) registered and warmed through AtlasRegistry. Boss form changes at ??o 1/4/6/8. Server-authored loadouts resolve all five levels of four skills; first cast prioritizes the highest equipped skill. Announcements include skill level, HP label includes spirit name. Animation holds cover all nine frames. Lethal hits immediately stop and dispose active hazards; settlement also clears hazards.

Thi?n Ph?t: 1/1/2/2/3 sequential strikes and slowing residue. L?i V?c: up to two bounded zones, one damage application per tick even in overlap, slow, one sustained-exposure stun and warned final pulse. L?i V?ng: 3/3/4/4/5 deterministic hits and final-hit slow/burn/healing reduction/root tiers. Cu?ng L?i: 1/1/2/2/3 sequential dragons with fresh position snapshots/full warnings, deterministic aftershock/rift tiers. All damage remains explicit thunder through existing C240 APIs.

## Verification
- Godot 4.6.3: 472 evolution checks PASS, covering waves 1..12, malformed configurations, all 180 animation frames, boss opening/anti-repeat, nine-frame death duration, nine-wave encounter limit and lethal-hit hazard cleanup.
- All 20 skill levels PASS: warnings cause no initial hits/status, exact strike/net/dragon counts, deterministic status tiers, field overlap damage and landing-point dodging.
- Shared regression runner: 6/6 PASS (shared damage, tribulation balance regression, both evolution suites, damage source lifetime, status source lifetime); no script errors or cleanup warnings.
- Client static suite, C110/C111 checks and backend npm run build/postbuild PASS.
- First-frame contact sheet inspected for all four forms; sheets are transparent and distinct.

## Local deployment
Explicit state-checked migration tools/install_tribulation_evolution_local.cjs applied to ttl-data-dev PostgreSQL shared local development DB. Final config_version=13; --verify returns ALREADY_APPLIED. Backup/CAS/readback and unchanged-other-config/release-settings checks passed. Final backup: workspace tmp/c281-local/1795619200445. Live stat profiles, rewards, attempt rules, player records and production were not changed. Existing clients must refresh their authenticated configuration snapshot.

## Limits
Maximum encounter remains nine ??o: skill 4 reaches Lv.3 at ??o 9. The ??o 10+ loadout equips all skills at Lv.5 for a future encounter-count expansion, and all five levels are directly tested now. Balance calibration and mobile performance require playtesting; technical test success does not establish clear rates. Skill VFX reuse existing violet-lightning effects; this task uses the supplied new character assets without generating new skill art. Historical C111 base-coefficient tests remain compatibility checks; the new suites verify resolved levels.
