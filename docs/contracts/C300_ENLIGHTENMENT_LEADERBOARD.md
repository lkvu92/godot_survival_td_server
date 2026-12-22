# C300 — Lĩnh Ngộ leaderboard

Version: 1.1.0 | Status: ACTIVE | Updated: 2026-12-22

Canonical client/workspace contract: `client/docs/contracts/C300_ENLIGHTENMENT_LEADERBOARD.md`. The Nakama implementation computes `enlightenment` from server-authoritative active Spirit Root levels, unlocked non-root Meridian nodes, Pháp Tắc (Thần Luân) level, and total Hero Domain (Lĩnh Vực) levels across owned/configured kits. Lifetime score uses a new non-reset board. Weekly score is the positive gain from a per-period baseline and excludes zero gain from ranking. Existing `campaign_stage` periods, awards and claims remain intact. No client score input or local gameplay fallback.

## Changelog

| Version | Date | Change |
|---|---|---|
| 1.1.0 | 2026-12-22 | Include Hero Domain (Lĩnh Vực) total levels (`hero_domains`) in permanent & weekly Lĩnh Ngộ score and `enlightenment_detail` metadata. |
| 1.0.0 | 2026-12-07 | Define server-side Lĩnh Ngộ ranking and weekly gain migration. |
