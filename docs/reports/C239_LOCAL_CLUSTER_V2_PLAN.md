# C239 v1.7.2 ? fresh local cluster Stage Designer readiness

Diagnosis 2026-11-12: global config v2 has 73 legacy stages. C259 tables/history are empty, revision 0. Stage Designer correctly returns its empty state; missing migration data is the cause.

The existing target-derived rollout planner passes on the fresh DB: 70 stages, 1385 waves, 9766 groups; 50 species, 99 visual sets, 594 assets, 149 skills. Compatibility IDs stage_0_1, stage_0_admin_performance and stage_0_admin_test remain legacy. The existing C2391.7.1 planner verifies/preserves stage identity, count/timing/EXP, target species/skills and unlock/reward fields.

Added develop/loopback-only wrapper: default read-only, explicit --apply. Target/plan/CAS rollback artifacts go under ignored nakama/backups/c239-local-v2. Application atomically imports C259, migrates 70 v2 stages and publishes enemy/global config, while verifying account/profile/identity/seed-marker/registry hashes and exact compatibility-stage preservation. Managed catalogs are refused. No legacy installer or seed guard bypass is used. No live apply was executed by the agent.

Evidence: real disposable PostgreSQL schema PASS for complete migration, 9766 entries, publication, protected hashes, compatibility stages, injected late projection-failure rollback and whole-schema rollback. Offline Stage Designer admission PASS: 70 valid documents, 210 normal/epic/legend encounter plans. Python/Node syntax and whitespace checks PASS. Production/live balance/mobile performance are not claimed.

Operator: python tools/initialize_campaign_v2_local.py --apply from server root. It publishes in the same transaction; no seed/separate publish needed. Refresh Stage Designer after success. Later edits use Admin APIs; migration refuses replay.
