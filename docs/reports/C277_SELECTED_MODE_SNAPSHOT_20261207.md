# C277 selected-mode campaign snapshot acceptance

Date: 2026-12-07. Scope: server runtime wave snapshot and start encounter projection. Existing sessions and receipts are untouched.

## Local measurement

The `stage_10_10` Legend start failure had a 492125-byte serialized snapshot; PostgreSQL JSONB text was 541851 bytes, above the 524288-byte admission limit. Its `wave_inputs` block was 444584 serialized bytes and carried Normal base skills plus 211 Epic and 211 Legend overrides.

With selected-mode effective entries, repeated fixed-element loadout templates and required skill-level rows, the same captured account/hero/reward inputs produced a 153068-byte serialized snapshot and 168466-byte PostgreSQL JSONB estimate. The estimator matched PostgreSQL exactly for the original input (541851 bytes). The local stage data produced 20 waves and 211 entries for every difficulty; wave-input JSONB estimates were 115759 (Normal), 116453 (Epic), and 115912 (Legend) bytes. All three selected client-stage projections matched the effective authored entries, and both the original and optimized complete snapshots passed the frozen snapshot reader.

## Contract and limits

All authored modes are validated before projection. Existing designer and legacy stage formats retain their behavior. The selected document and its dependency-closed framework remain immutable in the content-addressed session pack. Synthetic templates are expanded before the Godot start response and active run are written. No current mutable catalog is consulted to settle or replay a frozen session. This optimization does not change the 512-KiB full input limit or alter historical receipts.

`npm run build` and the C277 campaign wave-input, snapshot, start-preparation, enforcement, settlement-preparation, grant-snapshot, roadmap, reward-snapshot and combat-rule tests passed. Local measurements were read-only. Both local develop Nakama nodes were restarted in sequence and passed health checks after loading this build; live match-start acceptance is still pending.

## Wave pack reference update

The new reference protocol stores selected wave inputs in `campaign_wave_pack_catalog`. Later starts send the hash plus run seed to the SQL start transaction; the transaction hydrates and validates the frozen wave inputs. The start receipt and active run store the wave reference, and Godot fetches the authenticated plan before combat. Catalog publish and rollback prewarm all framework-v2 stage/difficulty packs after release; if warmup fails, the first start registers the missing pack. Warmup and release are separate transactions, so the first registration can still send the static wave pack to SQL once.

The reference migration and runtime role grants were applied to the local develop database. Both Nakama nodes were restarted sequentially and passed health checks. Runtime build, 13 wave-input/reference test groups, 7 start-preparation groups, 16 snapshot groups and client static checks passed. The broader server static runner remains stopped by the existing authored campaign levelled-growth mismatch in `test_campaign_levelled.cjs`; no live user match was started for this report.
