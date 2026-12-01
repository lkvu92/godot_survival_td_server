# C277 — Recovery of pending client commands

Status: operator procedure; deployment acceptance remains open.

## What is persisted

Client ProfileCommandOutbox keeps two bounded snapshots and an initialization
marker in user://pending_profile_commands.*. JSON snapshots contain sequence,
checksum and mappings of command fingerprint hashes to opaque request IDs. They
contain no rewards/balances, raw account IDs, payloads or authentication tokens.
They are retry metadata, not a source of truth for assets.

Before sending a new integrated RPC, the client flushes and reads back the
snapshot. After a definitive receipt, removal must also persist before returning
success. Ambiguous responses retain the same request ID. New helper instances
reload the newest valid sequence only when both initialized slots are intact.
Corruption fails closed instead of treating the queue as empty.

## Than Luan upgrade journal

Than Luan uses separate `user://pending_than_luan.*` slots with the same
bounded, checksummed two-slot pattern. Each pending entry contains a hash of the
owner/server/generation and the original request ID, expected level, expected
revision and charm choice. It does not store credentials or asset balances.
The original intent survives a process restart and scope switch; a retry sends it
before accepting a new intent for that scope. After a matching committed receipt,
the client reads the current profile and persists acknowledgement before reporting
success, so an old receipt does not overwrite later changes from another device.

A failed write or ambiguous response keeps the entry. On a matching rejection
receipt sealed by the C277 server, the client persists acknowledgement and allows
a new intent. The same operation lock serializes that rejection against a late
success; whichever commits first is replayed. Unsealed rejections, including
those from older servers or legacy receipt conflicts, retain the original intent.
If an unsealed result persists, use the authenticated investigation below; there
is no automatic clearance or supported generic reset.
Desktop headless tests exercise file reload, failed write/acknowledgement and
fresh-profile reconciliation. They do not prove power-loss or mobile durability.

## Rename journal

Rename uses `user://pending_player_rename.*`; each entry contains the requested
display name, opaque request ID and a hash of owner/server/generation. These
are local retry data, not authorization or a source of asset balances. Resolve
the original pending rename before starting a different name. A matching sealed
rejection can be acknowledged; unsealed results remain pending. A matching
older generic-outbox entry is adopted by ID when the original name is entered;
hash-only entries for unknown names need authenticated support reconciliation.
Protect these files as player-identifying data and do not delete them to retry.

## When persistence fails

1. Stop new asset commands on that device; preserve both snapshots and the marker
   without editing or deleting them. A failed confirmation can mean the server
   already committed the operation. Never reissue it with a fresh ID blindly.
2. Authenticate the account through the existing support process. Restrict
   inspection to the verified owner and admitted character scope; do not accept
   a player-supplied user_id as authorization.
3. Recover candidate request IDs from intact files or preserved evidence. Use
   parameterized, owner/scope-filtered server queries joining resource_operation
   and profile_command_receipt (ref_id is the request ID for profile commands).
   Consult verified ledger archives for operations outside the hot window.
4. Distinguish committed receipt, confirmed absence and unknown history. A
   missing best-effort match log or Redis cache entry never proves absence.
   Unknown/archive-unavailable cases stay unresolved; no replacement grants.
5. If the original outbox can be restored intact, retry the same command ID and
   obtain the server receipt. Reconcile the current authoritative profile after
   replay because an old receipt describes the original operation, not all later
   activity from other sessions.
6. Only after every unresolved request is accounted for may an operator prepare
   a replacement outbox/clearance as part of an authenticated, audited repair.
   Preserve original files and the repair evidence. Do not instruct the player
   to delete files as a generic troubleshooting step.

No automatic corruption reset, public repair RPC or support UI is implemented
by this procedure. Device storage recovery, power-loss behavior and production
support authorization still require environment acceptance. Ordinary network
retries need no manual repair when both snapshots remain valid.

## Evidence

Godot TestProfileCommandRetry exercises actual snapshot files in a dedicated
test directory: new-object reload retains the ID, persisted ACK does not
resurrect it, failed pre-send persistence sends nothing, failed ACK retains the
durable ID, corrupt/checksum-mismatched/missing initialized slots fail closed,
and full queues do not evict unresolved IDs. This is desktop filesystem/runtime
evidence, not a physical power-loss or mobile-device guarantee.
