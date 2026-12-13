# C277 user evidence export and cold archive repair — dev, 2026-12-13

## Implemented

- A terminal match can be pruned only when its `match_id` belongs to the current
  verified cold file. The worker merges verified prior rows with late terminal
  matches and uses content addressed object keys.
- `278_log_evidence_export.sql` adds cold membership, precise inclusive/exclusive
  UTC export bounds and `json|md` presentation choice.
- The user export ZIP contains source JSON/CSV plus per-category Vietnamese
  Markdown in `md` mode. Each file is covered by the SHA-256 manifest.
- Added operation, command receipt and combat pouch export categories. An expired
  receipt reconstructed from a durable operation is explicitly labelled as such.
- The admin UI selects categories, UTC minute bounds and format.

## Dev verification

- Applied migration on `ttl-data-dev-postgres-1`; rerun succeeded.
- Granted the restricted exporter and game runtime roles their new entry points.
- Ran cold worker twice: 7 then 3 exported files. On 2026-12-12 UTC the match
  catalog and membership both contain 36 rows; no terminal match for user
  `9d72254d-52bb-4490-a959-5167da491729` is absent from membership.
- Backfilled 2026-11-26 membership (2 matches) from the verified existing file.
- Both Nakama nodes restarted and `/healthcheck` returned HTTP 200.
- Read-only export rendering for the account on 2026-12-12 produced 19 source
  match rows and 19 numbered Markdown event sentences.
- Isolated cold retention and regulatory export tests passed. Web lint and
  typecheck, Nakama build, and Python compilation passed.

## Historical gap and limits

Four missing objects for 2026-11-24 and 2026-11-25 were associated with the
dev account `lkvu92` and its retained match operations and asset ledger. The
objects were not present in S3, PostgreSQL no longer had the match/wave rows,
and the available 2026-12-10 SQL dump had no rows for either day in those tables.
The four stale catalog entries were snapshotted privately and moved to
`cold_archive_unavailable`; no account or ledger data was deleted. Active S3
verification now reports PASS for 34 objects with zero missing, plus four
explicitly known unavailable objects. An export spanning affected dates and
match/wave evidence fails `COLD_EVIDENCE_UNAVAILABLE` rather than silently
omitting the events. No substitute event was fabricated. Recovery requires an
older independently verified backup or the original S3 objects.

There is no authoritative login-event source in C277. Markdown does not infer
login from account creation, match start, or profile load. This work improves
gameplay and asset evidence; a full G2 compliance claim still requires a wider
legal and retention review.

The web UI change is in the workspace and has passed lint/typecheck; it has not
been published to the hosted web client. Existing exports above the 4 MiB inline
download threshold still require operator retrieval from the verified S3 key.
