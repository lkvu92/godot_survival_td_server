# C105 User, Hero & Run Experience Progression

### Durable Campaign settlement response v2 (2026-12-14)

Clients opt in with integer `settlement_response_version: 2` in the settlement report.
Retry the same report including its version. The saved response contains the run/session
identity, grade, historical loot and stage reward, EXP and the committed inventory version.
The client renders Victory from this receipt and reads the current profile and inventory
from the server. The historical receipt can therefore be replayed after a mail claim.
Reports without the version use the existing full response. Legacy non-durable runs use
their original response format.

Version: 2.3.0 | Status: ACTIVE | Updated: 2026-12-19

## Schema and behavior

Diễn Võ Trường (`stage_0_1`, or stages in `arc_0`) is a skill-testing arena. Its authoritative settlement always returns zero `exp_awarded` and `first_clear_bonus_exp` for both User and Hero on victory, defeat and repeat clears, regardless of positive stage/difficulty multipliers or client base EXP. Temporary in-run EXP remains available for skill testing. RPC schemas, settlement validation and replay protection are unchanged.

User thresholds equal five times Hero thresholds. Existing levels and banked EXP remain intact; thresholds are recalculated by existing progression settlement. Breakthrough gates remain in force.

Campaign stage EXP uses the same base enemy EXP for each difficulty and multiplies it by `game_stages.exp_weight × game_stage_levels.exp_multiplier`. The authored difficulty multipliers are Normal 1, Epic 2.25, and Legend 3.5, against stamina costs of 1, 2, and 3 respectively. The first-clear x2 bonus applies after the difficulty multiplier. Training stages continue to grant zero persistent EXP.

`player_profiles/main.completed_stage_levels` stores `{stage_id, level_id}` pairs. A winning run whose pair is absent receives twice the rounded stage/difficulty EXP, for both User and the selected Hero. Defeat and repeat clears receive ordinary EXP. Previously completed pairs are not eligible retroactively.

## RPC and interfaces

`award_stage_progression` retains its request (`stage_id`, `difficulty_id`, `hero_id`, `base_exp`, `run_id`, `won`, `killed_enemies`). Response adds `first_clear: boolean` and `first_clear_bonus_exp: integer`; `exp_awarded` includes the bonus. The bonus is the ordinary rounded EXP, not a separate inventory reward. Existing profile, hero, loot and resources fields remain.

Completion, EXP, inventory and active run settlement use one version-checked storage transaction. Replayed or concurrent settlements cannot award the bonus twice. Clients display server totals and the included bonus through `stage_result_stats`; no local awards or offline fallback are permitted.

## C144 integration (2026-10-20)

C144 requires numeric objective_hp_ratio on victorious award_stage_progression. Response includes grade/best_grade and stage_grades keyed by stage:mode. Ordinary loot uses current grade; best grade only increases. Sweep uses standard user/hero EXP with no first-clear bonus; see C144_STAGE_SWEEP.md.

## Changelog

| Version | Date | Change |
|---|---|---|
| 2.1.1 | 2026-12-12 | Correct campaign Epic EXP to 2.25× Normal and Legend EXP to 3.5× Normal, giving higher EXP per stamina at harder modes. |
| 2.0.0 | 2026-10-20 | C144 stage grading, sweep and activity/reservation integration. |
| 1.2.1 | 2026-10-18 | Diễn Võ Trường grants no permanent User/Hero EXP; temporary in-run skill progression is unchanged. |
| 1.2.0 | 2026-10-17 | User ratio x5; first winning stage/difficulty clear grants x2 EXP and UI bonus breakdown. |

### Changelog

| Version | Change |
|---|---|
| 2.3.0 | Remove both energy_elixir shop offers. Keep event rewards and inventory use. |

Online only. UserContext.try_buy_stamina calls purchase_stamina with {request_id: string}.
Each UTC+7 day costs [22,30,40,50,75] gems in order. Reject insufficient capacity,
funds or quota before charging. Success returns stamina, stamina_added, gems, gem_cost,
purchases_today, purchases_remaining (integers) and purchase_day (YYYY-MM-DD).
Replay uses the original receipt. Network errors grant nothing locally.
