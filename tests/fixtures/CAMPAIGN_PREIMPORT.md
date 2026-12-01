# Campaign initial-import rehearsal fixture

`campaign_preimport.json.gz` is test-only input for
`tests/test_campaign_v2_local.py`. It contains a pre-import gameplay/config
snapshot and the presentation asset-source manifest used by the planner. It is
never loaded by gameplay, seed, deployment or runtime fallback code.

Provenance:

- Local pre-migration target captured on 2026-11-12 at 06:08:26 UTC.
- Original target SHA256: `101045d73669f4529daa929550892b2059b788f248320057b4b3bb5a67bacc58`.
- Asset-source input SHA256: `bce5958a41e67258e203ef79bffed72383b1720c58dba04d3cfac349c83fb762`.
- Gzip fixture SHA256: `ee6934f08d76a51c34eb9915fe4f9ea63c85452052034f9c5979be0f3d35130f`.
- Compression uses mtime 0. Content has only `target` and `asset_sources`.
- Target is catalog revision 0, no active enemy release, 73 stage definitions,
  no catalog stage entries; 70 stages are migrated by the actual planner.

No users, storage, player balances, payments or credentials are included. The
rehearsal still needs the configured local schema/functions; the fixture removes
the assumption that its current catalog remains pre-import. Schema writes are
explicitly qualified to the disposable schema and the outer transaction rolls
back. Private replacement sequences are positioned after copied IDs. The test
round-trips the original fixture through the current schema. Before planning,
it aligns only spawn interval and start delay in the disposable copy with the
current authored arc data so the planner can enforce timing preservation
alongside entry count, species mapping and EXP. It asserts the specific
injected projection failure, then verifies successful publication,
protected-data hashes, compatibility stages and removal of the disposable schema.
It also compares the live catalog before/after the rehearsal.
