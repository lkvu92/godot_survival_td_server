# C377 Player action processes 1.1.0

load_player_profile returns pending_processes[] scoped by user, server and generation.
Each entry has id, process_type, area_type, target_id, status, new_value and metadata.
Inventory opens talent_reroll via pending_for_area("inventory"). talisman_action accepts
{action:reroll_talent_batch,request_id}
or {action:resolve_talent,request_id,process_id,decision:confirmed|cancelled}.
Success returns process plus inventory on creation or talent profile fields on confirmation.
One action rolls once and costs exactly one fruit. Reject filters and multi-roll requests.
Creation debits actual usage atomically with the log reference. Close cancels without refund.
Disconnect leaves the committed state intact. Retry online only, reload profile on replay.

## Changelog
| Version | Change |
|---|---|
| 1.1.0 | Restore single-use cleansing and retain pending decisions |
| 1.0.0 | Area recovery and explicit talent decisions |
