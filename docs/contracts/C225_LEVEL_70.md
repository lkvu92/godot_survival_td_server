# C225 Account and persistent hero level 70

Version: 1.1.0 | Status: IN_PROGRESS | Updated: 2026-11-07

## Schema and behavior

Supersedes the level-50 limits in C105/C110 and the reachability note in C210.
`progression.persistent_leveling` has `max_user_level:70`, `max_hero_level:70`.
Persistent heroes remain capped by account level. Existing EXP curves continue
through 69; level 70 has zero EXP and next-level EXP. Existing level-50 accounts
can earn EXP again; no automatic levels or historical EXP refunds.
Breakthrough gates: 9/19/29/39/49/59/69; success enters the next level.
`tribulation_config.boss_profiles` contains seven ordered profiles. New 59/69
profiles continue the final tier's HP ratio (2.2222) and ATK ratio (1.56), rounded:
59 = HP 222222, ATK 1354; 69 = HP 493827, ATK 2112. DEF and wave steps unchanged.
These are initial balance values, not a measured combat-difficulty guarantee.
`system.realm_milestones.milestones` includes 60 and 70 congratulations, granted
once from committed breakthrough history using existing mail ledgers.

## RPC and interfaces

Existing profile, stage settlement and tribulation RPC requests/responses retain
their schemas. Server controls level/EXP, attempts and rewards. Client cap checks
accept 70. In-run temporary hero levels retain their separate level-50 limit.
Missing/invalid authenticated config blocks play and mutations (C121); no local
gameplay fallback. Publish progression, tribulation and system settings together
with the matching runtime/client release.
Leaderboard scores, realm captions and tower hero snapshots accept levels through
70. Tower sweep reward validation accepts the same cap.

## Presentation

Existing AtlasRegistry avatar_frame_1..7 and rank_frame_1..7 use the supplied
profile atlases. Preserve bands: 1–10 Luyện Khí, 11–20 Trúc Cơ, 21–30 Kim Đan,
31–40 Nguyên Anh, 41–50 Hóa Thần, 51–60 Độ Kiếp, 61–70 Bán Tiên. Thus level
60 uses frame 6 and level 70 uses frame 7. All access through AtlasRegistry;
shared UiRealmAvatar/RealmRankBanner and UiSkin remain in use.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-10-27 | Raise persistent caps to 70, add two breakthrough/config/mail tiers and validate existing seven-frame assets. |

## Verification (2026-10-27)

Nakama build/packaging PASS. Server EXP, seven breakthrough previews, level-50
resume/level-70 cap, feature unlock/mail idempotency, stage and tower sweeps PASS.
Godot parser/import, client static runner, C210 rank frames, C211 avatar frames
and targeted C225 seven-profile/60/70 asset validation PASS.
Local config published; DB confirms caps 70/70 and seven tribulation profiles.
No production deployment. New 59/69 boss difficulty has not been playtested.
Gate 4 remains pending: full server static runner stops at existing Arc6 catalog
seed/generator recommendation mismatch (unrelated data). Keep IN_PROGRESS until
the complete runner passes; do not treat targeted checks as full acceptance.

## DB-only leveling (1.1.0)

The existing `game_config` key `progression` remains JSONB. Its
`persistent_leveling` object is authoritative:
`{max_user_level:int,max_hero_level:int,user_exp_required:int[],hero_exp_required:int[]}`.
Caps are integers 1..1000 (technical bound), hero cap <= user cap. Arrays have
exactly cap entries; index L-1 is EXP for L -> L+1, positive safe integer below
cap, exactly zero at cap. No coercion, missing row repair, formula fallback or
runtime level-70 constant. Hero progression still cannot exceed account level;
breakthrough algorithm and in-run temporary hero leveling are unchanged.

One validated DB snapshot per character RPC is kept only in request-local RAM.
Profile load/new hero grants/settlement/sweep/consumables/breakthrough/admin EXP
and leaderboard levels read the DB rules. Missing/invalid config blocks before
debit/grant/storage writes. Profile EXP thresholds are derived from current DB,
not trusted from stale next_level_exp fields. Client bootstrap validates the
same schema and uses the authenticated in-memory snapshot, never local formulas.

Remote gameplay configuration reads have no fallback argument. Missing or invalid
keys fail visibly. Stamina limits, purchase prices/amount and regeneration use
validated published DB settings on server/client, preserving current tuning.

Existing DB conversion is an explicit one-time migration, separate from seed:
read current caps and effective remote hero cumulative EXP; materialize the old
effective curves once, atomically CAS-write only the leveling object and migration
marker. Preserve unrelated JSONB, player state and financial data. Already
populated valid curves are preserved; partial/invalid data or later missing
curves are errors, never overwritten/reconstructed by rerunning migration.
Initial empty-DB seed contains the full arrays under C119's one-time guard.

RPC envelopes remain existing schemas; config failures return CONFIG_INVALID /
CONFIG_UNAVAILABLE and no gameplay mutation. No publish/version workflow is added
for persistent_leveling; API snapshots carry current DB values. No UI/assets change.

Changelog 1.1.0 (2026-11-07): DB-only persistent caps and explicit EXP tables,
strict configuration reads, no implicit gameplay defaults, guarded migration.
