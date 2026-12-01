# C277 rename ledger integration

Contract: [C277](contracts/C277_LOG_SANITY_QUERY.md). The feature remains behind
`LOG_ECONOMY_ENABLED`; this document does not authorize a live cutover.

`rename_player` binds a durable request ID and trimmed name to the owner and
scope. A first rename updates profile and identity without a card debit. Later
renames consume exactly one `rename_talisman`. The SQL wrapper locks the operation
identity and relevant Storage rows, checks profile/identity agreement and exact
inventory delta, then commits profile, identity, ledger and receipt together.
A same-name request has no card debit. A committed receipt is checked before
current name-policy validation, but account/server/version guards still apply.
Missing or inconsistent identity fails closed and needs reconciliation.

Apply the updated `277_profile_commands.sql` before deploying matching server
runtime. Provision the runtime role with the required permissions, including
EXECUTE on `log_economy.commit_profile_rename(uuid,text,text,jsonb,text,jsonb,
jsonb,jsonb,text,jsonb)` and `log_economy.commit_profile_rejection(uuid,text,text,
text,jsonb,text,jsonb,jsonb,integer,integer)`, SELECT/INSERT/UPDATE on
`log_economy.profile_rejection_rate`, and the existing profile-operation dependencies. The
function has no PUBLIC EXECUTE. Review direct Storage, SQL and schema-owner
privileges for the actual role; an isolated superuser fixture does not prove IAM.
Drain pre-C277 rename writers before a cohort is switched. Legacy writers do not
share the operation lock or create durable command receipts.

The client stores one unresolved rename per hashed owner/server/generation in
`user://pending_player_rename.*`, using bounded two-slot snapshots with
checksums. The original display name and request ID are stored on the device;
the journal contains no credentials or asset balances. A pending intent is
resolved before a newly entered name is sent, including after restart. A
matching successful receipt is followed by a fresh profile read and durable
acknowledgement. A matching server-sealed rejection can also be acknowledged;
ambiguous and unsealed failures retain the intent.

On upgrade from the former generic outbox, entering the same name adopts its
existing request ID and acknowledgement clears both journals. Generic outbox
entries contain hashes only: a different unresolved earlier name cannot be
discovered automatically. Reconcile/drain these entries before rollout. Older
server versions ignore request IDs and do not seal rejections; the guarantee
requires all serving nodes to run the new version and legacy writers to drain.

Each distinct sealed rejection creates an operation and a receipt with zero
ledger entries. PostgreSQL admits at most 20 new sealed rejections per 60 seconds
per owner/scope/source by default. Set `LOG_REJECTION_LIMIT_PER_WINDOW` (1?1000)
and `LOG_REJECTION_WINDOW_SECONDS` (1?86400) consistently on every runtime node;
invalid settings fail closed. The limit applies to both rename and Than Luan
separately. Old receipts replay and successful commands remain available when
the rejection window is full; a limited rejection is unsealed and its client
intent remains pending. One counter row is reused per imported scope and source.
This provisional fixed-window control does not replace ingress abuse protection,
retention policy or target-traffic measurement; window edges permit bursts and
rows still grow with scopes and sustained admitted requests.

The native fixture covers free and paid rename, identity-write rollback,
12 concurrent retries, ledger debit, sealed rejection and character/account isolation. Godot
headless tests cover intent reload, old-outbox adoption, rejection acknowledgement, journal corruption and fresh-profile reconciliation. These
fixtures do not certify device power-loss behavior, operational role grants,
all writer coverage, SLOs or the target-environment cutover.
