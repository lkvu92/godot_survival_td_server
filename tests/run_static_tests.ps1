$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
Push-Location $repoRoot
try {
    & node tests/test_android_build_gate.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Android build gate regression failed' }
    & node --no-warnings tests/test_boss_resistance.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C306 boss resistance regression failed' }
    & node --no-warnings tests/test_late_arc_resilience.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C306 late arc resilience regression failed' }
    & node tests/test_c277_checkpoint_projection.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 checkpoint projection regression failed' }
    & node tests/test_logging_resource_rpc.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 resource command regression failed' }
    & node tests/test_logging_campaign_reward_snapshot.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 campaign reward snapshot regression failed' }
    & node tests/test_logging_campaign_hero_inputs.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 campaign hero inputs regression failed' }
    & node tests/test_logging_campaign_equipment_inputs.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 campaign equipment inputs regression failed' }
    & node tests/test_logging_campaign_combat_rules.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 campaign combat rules regression failed' }
    & node tests/test_logging_campaign_loadout_inputs.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 campaign loadout inputs regression failed' }
    & node tests/test_logging_campaign_wave_inputs.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 campaign wave inputs regression failed' }
    & node tests/test_logging_campaign_roadmap.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 frozen roadmap regression failed' }
    & node tests/test_logging_campaign_grant_inputs.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 frozen grant inputs regression failed' }
    & node tests/test_logging_campaign_grant_snapshot.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 coherent grant snapshot regression failed' }
    & node tests/test_logging_campaign_settlement_growth.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 frozen settlement growth regression failed' }
    & node tests/test_logging_campaign_settlement_prepare.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 actual settlement preparation regression failed' }
    & node tests/test_logging_campaign_enforcement.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 Campaign enforcement regression failed' }
    & node tests/test_logging_campaign_start_prepare.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 actual campaign start preparation regression failed' }
    & node tests/test_c277_p382_start.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 stage wave cache regression failed' }
    & node tests/test_c277_p383_catalog.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 catalog refresh regression failed' }
    & node tests/test_c277_p384_boot.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 node cache regression failed' }
    & node tests/test_logging_campaign_snapshot.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 coherent campaign snapshot regression failed' }
    & node tests/test_logging_combat_progression.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 combat progression regression failed' }
    & node tests/test_logging_combat_sanity_semantics.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 combat sanity semantics regression failed' }
    & node tests/test_logging_match_timing_continuity.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 match timing continuity regression failed' }
    & node tests/test_logging_match_progression_choices.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 match progression choices regression failed' }
    & node tests/test_logging_verdict_policy.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 verdict policy regression failed' }
    & node tests/test_logging_match_progression.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 durable match progression transport regression failed' }
    & node tests/test_logging_resume_rpc.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 guarded resume RPC regression failed' }
    & node tests/test_logging_checkin.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 atomic check-in adapter regression failed' }
    & node tests/test_logging_event.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 atomic event adapter regression failed' }
    & node tests/test_logging_event_progress.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 source event progress regression failed' }
    & node tests/test_logging_element.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 atomic element upgrade regression failed' }
    & node tests/test_logging_talisman.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C277 talisman command regression failed' }
    & python -c "import sys,unittest; suite=unittest.defaultTestLoader.discover('tests',pattern='test_logging_baseline.py'); result=unittest.TextTestRunner(stream=sys.stdout).run(suite); sys.exit(0 if result.wasSuccessful() else 1)"
    if ($LASTEXITCODE -ne 0) { throw 'C277 read-only baseline regression failed' }
    & node --test services/account-identity/test/node-pool.test.js
    if ($LASTEXITCODE -ne 0) { throw 'C274 identity pool configuration regression failed' }
    & node tests/test_admin_performance.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C272 admin performance access regression failed' }
    & node tests/test_combat_item_pouch.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C130 combat item pouch regression failed' }
    & node tests/test_legacy_campaign_ledger_recovery.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C283 legacy campaign ledger recovery regression failed' }
    & node tests/test_catalog_response_metadata.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C252 catalog metadata regression failed' }
    & node --test services/monetization-verifier/test/purchase_recovery.test.js
    if ($LASTEXITCODE -ne 0) { throw 'C271 payment recovery regression failed' }
    & node tests/test_stage_allocation.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C269 stage allocation regression failed' }
    & node tests/test_profile_consent.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C251 profile consent regression failed' }
    & node tests/test_retention_assessment.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C249 retention assessment regression failed' }
    & node tests/test_c239_388.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C239 Arc 1-6 balance regression' }
    & node tests/test_campaign_levelled.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Campaign levelled migration regression failed' }
    & node tests/test_campaign_level_policy.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Campaign level policy regression failed' }
    & node tests/test_arc1_levelled.cjs
    if ($LASTEXITCODE -ne 0) { throw "Arc 1 levelled migration regression failed" }
    & node tests/test_creep_boss_skill_atlas.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C239 creep/boss atlas migration failed' }
    & node tests/test_shared_combat_damage.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C240 shared combat damage regression failed' }
    & node tests/test_enemy_framework.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C239 enemy framework regression failed' }
    & node tests/test_arc1_mode_skills.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C288 Arc 1 mode authoring/admission regression failed' }
    & node tests/test_arc1_mode_plan.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C288 target-derived publication plan regression failed' }
    & node tests/test_difficulty_loadout_sources.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C239 explicit difficulty loadout source regression failed' }
    & node tests/test_combat_speed_engine.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C268 canonical SPD regression failed' }
    & node tests/test_hero_role_balance.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C366 hero role balance regression failed' }
    & node tests/test_hero_growth_balance.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C238 hero growth regression failed' }
    & node tests/test_gift_codes.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Gift code atomic redemption regressions failed' }
    & node --test services/account-identity/test/security.test.js services/account-identity/test/mail-template.test.js services/account-identity/test/deletion.test.js services/account-identity/test/link-status.test.js services/account-identity/test/archive-operations.test.js
    if ($LASTEXITCODE -ne 0) { throw 'C232 account identity security regression failed' }
    & node tests/test_mid_tier_talisman_config.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Mid-tier talisman config regression failed' }
    & node tests/test_low_tier_talisman_balance.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Low-tier talisman balance regression failed' }
    & node tests/test_campaign_spawn_formation.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Ordered campaign spawn formation regression failed' }
    Get-ChildItem data -Filter '*.json' -Recurse | ForEach-Object {
        Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json | Out-Null
    }
    & node --check nakama/data/build/index.js
    if ($LASTEXITCODE -ne 0) { throw 'Runtime syntax failed' }
    & node tests/test_arc7_catalog.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Arc 7 catalog regression failed' }
    & node tests/test_arc7_backend.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Arc 7 backend regression failed' }
    & node tests/test_arc6_backend.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Arc 6 backend integration failed' }
    & node tests/test_breakthrough_preview.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Immediate breakthrough preview regression failed' }
    & node tests/test_hero4_revision13.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Hero4 balance revision 1.3 regression failed' }
    & node tests/test_vip_benefits.cjs
    if ($LASTEXITCODE -ne 0) { throw 'VIP benefits and milestone mail regression failed' }
    & node tests/test_arc6_catalog.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Arc 6 catalog regression failed' }
    & node tests/test_tactical_support.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Tactical support regression failed' }
    & node tests/test_status_icon_metadata.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Status icon metadata regression failed' }
    & node tests/test_arc_mode_unlocks.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Arc difficulty unlock regression failed' }
    & node tests/test_feature_unlocks.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Feature unlock regression failed' }
    & node tests/test_ruins_schedule.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Ruins schedule regression failed' }
    & node tests/test_ruins_ads.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Ruins ads regression failed' }
    & node tests/test_than_luan.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Than Luan regression failed' }
    & node tests/test_server_admission.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Server admission regression failed' }
    & node tests/test_character_repository.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Character repository regression failed' }
    & node tests/test_force_update.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Mandatory app update regression failed' }
    & node tests/test_store_platforms.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Store platform boundary regression failed' }
    & node tests/test_mailbox_runtime.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Mailbox regression failed' }
    & node tests/test_stage_start_plan.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Campaign start preparation regression failed' }
    & node tests/test_run_lifecycle.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Run lifecycle regression failed' }
    & node tests/test_stage_sweep.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Stage sweep acceptance failed' }
    node tests/test_tower_sweep.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Tower sweep acceptance failed' }
    & node tests/test_operator_publish.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Operator publication regression failed' }
    & node tests/test_sweep_config.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Stage sweep config publication failed' }
    & node tests/test_layered_talisman_config.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Layered talisman config regression failed' }
    & node tests/test_weekly_leaderboard_config.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Weekly leaderboard config regression failed' }
    & node tests/test_combat_power_weekly_refresh.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Combat power weekly refresh regression failed' }
    & node tests/test_stage_reward_ads.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Stage reward/System ad config regression failed' }
    & node tests/test_arc_visual_scale.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Arc visual scale regression failed' }
    & node tests/test_daily_pack_entitlements.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Daily pack entitlement regression failed' }
    & node tests/test_currency_pricing.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Currency pricing regression failed' }
    & node tests/test_daily_pack_rewards.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Legacy pack reward regression failed' }
    & node tests/test_new_profile_inventory.cjs
    if ($LASTEXITCODE -ne 0) { throw 'New profile inventory regression failed' }
    & node tests/test_hero_exp_test.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Hero EXP test failed' }
    & node tests/test_admin_skill_test.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Admin skill test regression failed' }
    & node tests/test_account_password.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Account password regression failed' }
    & node tests/test_single_login.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Single login regression failed' }
    & node tests/test_player_names.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Player names regression failed' }
    & node tests/test_consumable_store.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Consumable store regression failed' }
    & node tests/test_consumable_use.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Consumable use regression failed' }
    & node --check services/monetization-verifier/src/server.js
    if ($LASTEXITCODE -ne 0) { throw 'Verifier syntax failed' }
    # unittest defaults to stderr; Windows PowerShell treats successful progress
    # output as a native error under Stop. Keep the report on stdout.
    & python -B -c "import sys,unittest; result=unittest.TextTestRunner(stream=sys.stdout).run(unittest.defaultTestLoader.discover('tests',pattern='test_*.py')); sys.exit(not result.wasSuccessful())"
    if ($LASTEXITCODE -ne 0) { throw 'Seed CLI regressions failed' }
    if ($env:SEED_TEST_PSQL -and $env:SEED_TEST_PORT) {
        & node tests/test_seed_once.cjs
        if ($LASTEXITCODE -ne 0) { throw 'One-time seed PostgreSQL regressions failed' }
        & node tests/test_sweep_migration.cjs
        if ($LASTEXITCODE -ne 0) { throw 'Sweep startup migration PostgreSQL regression failed' }
        & node tests/test_sweep_worker_sql.cjs
        if ($LASTEXITCODE -ne 0) { throw 'Sweep worker PostgreSQL regression failed' }
        & node tests/test_server_registry_sql.cjs
        if ($LASTEXITCODE -ne 0) { throw 'Server registry PostgreSQL regressions failed' }
        & node tests/test_weekly_leaderboard.cjs
        if ($LASTEXITCODE -ne 0) { throw 'Weekly leaderboard PostgreSQL regressions failed' }
        & node tests/test_seed_integrity.cjs
        if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL regressions failed' }
    }
    & node tests/test_s1_migration_cli.cjs
    if ($LASTEXITCODE -ne 0) { throw 'S1 migration CLI safety regressions failed' }
    Write-Output 'PASS server static checks and seed CLI regressions'
    & node tests/test_first_clear_exp.cjs
    if ($LASTEXITCODE -ne 0) { throw 'First-clear EXP regression failed' }
    & node tests/test_c362_arc_exp.cjs
    if ($LASTEXITCODE -ne 0) { throw 'C362 Arc EXP progression regression failed' }
    & node tests/test_campaign_wave_exp.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Campaign wave EXP regression failed' }
    & node tests/test_campaign_wave_pressure.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Campaign wave pressure regression failed' }
    & node tests/test_campaign_pressure_engine.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Campaign pressure engine regression failed' }
    & node tests/test_campaign_opening_relief.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Campaign opening-relief regression failed' }
} finally {
    Pop-Location
}

node (Join-Path $PSScriptRoot 'test_tower_element_cycle.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Tower element cycle regression failed' }
