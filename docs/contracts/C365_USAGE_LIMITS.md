# C365 Usage limits

Version 1.0.0 · IN_PROGRESS · 2026-12-20

Server time and existing persisted state are authoritative. No new RPC, cron job or local grant.
Account profile updates wait 48 hours after successful OTP verification. The first activation
has no delay. Read access, privacy withdrawal and login remain available. Return
profile_update_at and server_time in Unix seconds. Reject early with PROFILE_UPDATE_COOLDOWN
before sending SMS and recheck at verification. Keep versioned writes and the consent audit.
A character starts with two Trial Tower tickets. Accrue two per Vietnam day boundary to 20.
Keep stored balances, including explicit test grants above cap. Refresh in the existing CAS.
Charge a win or a completed sweep round once. One free rename per character for life. Each further rename spends one card.
There is no weekly free refill. Preserve existing rename receipts and item spending.
Pack limits, stamina prices and daily count, weekly Ruins usage, OTP anti-spam and
Redis admission keep their existing storage, scopes and reset rules.

## Changelog

- 1.0.0 (2026-12-20) Define account cooldown and character ticket accrual.
