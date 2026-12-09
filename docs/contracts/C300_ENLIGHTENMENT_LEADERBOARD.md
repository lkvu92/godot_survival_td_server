# C300 — Lĩnh Ngộ leaderboard

Version: 1.0.0 | Status: IMPLEMENTING | Updated: 2026-12-07

Canonical client/workspace contract: `client/docs/contracts/C300_ENLIGHTENMENT_LEADERBOARD.md`. The Nakama implementation computes `enlightenment` from server-authoritative active Spirit Root levels, unlocked non-root Meridian nodes and Thần Luân level. Lifetime score uses a new non-reset board. Weekly score is the positive gain from a per-period baseline and excludes zero gain from ranking. Existing `campaign_stage` periods, awards and claims remain intact. No client score input or local gameplay fallback.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-07 | Define server-side Lĩnh Ngộ ranking and weekly gain migration. |
