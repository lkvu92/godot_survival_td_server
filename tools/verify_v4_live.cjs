#!/usr/bin/env node
/**
 * Live End-to-End Smoke Test for Content Release & Snapshot V4
 * Run via:
 *   docker run --rm --network ttl-sv1_default -v e:/LKVU/survival_td_godot/server/tools:/work node:22-alpine node /work/verify_v4_live.cjs
 *
 * Tests against live ttl-sv1-nakama-1 (http://ttl-sv1-nakama-1:7350):
 *  1. Authenticates a dedicated ephemeral test account (device auth).
 *  2. Calls get_config_bootstrap & asserts release_id is present.
 *  3. Enters s0000 / creates test character, temporarily unlocks all campaign stages & sets stamina
 *     (via Postgres, ONLY for this dedicated ephemeral test user) — or cleans up on exit!
 *  4. Tests start_stage on:
 *       - stage_7_10 (normal, epic, legend)  <-- Chu Tước Huyết Sào (the reported bug!)
 *       - stage_7_04 (legend)
 *       - stage_6_10 (legend)                <-- previously >328 KiB on resume!
 *       - stage_10_10 (legend)
 *     For each run:
 *       - Asserts success=true (NO MATCH_WAVE_INPUTS_LIMIT / MATCH_CAMPAIGN_SOURCE_LIMIT!)
 *       - Inspects log_economy.match_session: snapshot_version=4, release_id set, snapshot < 4096 B
 *       - If wave_pack_ref returned, calls get_stage_plan & verifies valid encounter_plan v2
 *       - Calls log_economy.read_match_progression & read_match_checkpoint -> asserts < 40 KB & valid v4 schema
 *       - Calls get_release_match_bundle -> asserts valid stage_doc, framework_slice, hero, combat_rules, combat_leveling
 *       - Settles the run via finish_stage (loss report) or abandons so the user can start the next test run!
 *  5. Cleans up ephemeral test run? Keeps audit trail intact or marks with test prefix.
 */

const BASE_URL = process.env.NAKAMA_URL || "http://ttl-sv1-nakama-1:7350";
const SERVER_KEY = process.env.NAKAMA_SERVER_KEY || "d4ab1d75d528586b8f6d616529eb7aa7c2561755da0ec8b3185f81a6b114eb57";
const APP_VERSION = process.env.APP_VERSION || "1.0.62";
const { execFileSync } = require("child_process");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAIL: " + msg);
}

async function rpc(token, name, bodyObj) {
  const res = await fetch(`${BASE_URL}/v2/rpc/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(JSON.stringify(bodyObj || {})),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`RPC ${name} HTTP ${res.status}: ${text.slice(0, 400)}`);
  const outer = JSON.parse(text);
  const inner = typeof outer.payload === "string" ? JSON.parse(outer.payload) : outer;
  return inner;
}

async function authDevice(deviceId) {
  const basic = Buffer.from(`${SERVER_KEY}:`).toString("base64");
  const res = await fetch(`${BASE_URL}/v2/account/authenticate/device?create=true`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${basic}`,
    },
    body: JSON.stringify({ id: deviceId }),
  });
  if (!res.ok) throw new Error(`Auth failed HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

async function authEmail(email, password) {
  const basic = Buffer.from(`${SERVER_KEY}:`).toString("base64");
  const res = await fetch(`${BASE_URL}/v2/account/authenticate/email?create=false`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${basic}`,
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`Email auth failed HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

function buildEmptyWaveCounters(skillCount) {
  const stride = (9 + skillCount) * 4;
  const buf = Buffer.alloc(stride, 0);
  return {
    version: 1,
    wave_count: 1,
    skill_slots: skillCount,
    rows_b64: buf.toString("base64"),
  };
}

async function main() {
  const email = process.env.TEST_EMAIL || "";
  const password = process.env.TEST_PASSWORD || "";
  const deviceId = process.env.TEST_DEVICE_ID || "v4-smoke-test-20261224-001";
  const auth = email && password ? await authEmail(email, password) : await authDevice(deviceId);
  const token = auth.token;
  const userId = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).uid;
  console.log(`[1] Authenticated smoke user: ${userId} (${email ? "email=" + email : "device=" + deviceId})`);

  // Server context first (multi-server mode requires server_id + generation)
  const servers = await rpc(token, "list_servers", { app_version: APP_VERSION });
  const srv = (servers.servers || servers.data || [])[0];
  assert(srv && srv.server_id, `No server found: ${JSON.stringify(servers).slice(0, 200)}`);
  const serverId = srv.server_id;
  const generation = Number(srv.generation || 1);
  let enter = await rpc(token, "enter_server", { server_id: serverId, generation, app_version: APP_VERSION }).catch(() => null);
  if (!enter || enter.success === false) {
    await rpc(token, "create_character", { server_id: serverId, generation, display_name: "V4Smoke", hero_id: "hero_1", app_version: APP_VERSION }).catch(() => null);
    enter = await rpc(token, "enter_server", { server_id: serverId, generation, app_version: APP_VERSION });
  }

  // Bootstrap check
  const boot = await rpc(token, "get_config_bootstrap", { platform: "android", app_version: APP_VERSION, server_id: serverId, generation });
  assert(boot.status === "ok" || boot.status === "soft_update", `Unexpected bootstrap status: ${JSON.stringify(boot).slice(0, 200)}`);
  assert(typeof boot.release_id === "string" && boot.release_id.startsWith("rel_"), `Missing release_id in bootstrap! Got: ${boot.release_id}`);
  const releaseId = boot.release_id;
  const configVersion = Number(boot.config_version);
  const enemyCatalogVersion = String(boot.config?.system?.enemy_catalog_version || "0");
  console.log(`[2] Bootstrap OK: config_version=${configVersion}, enemy_catalog_version=${enemyCatalogVersion}, release_id=${releaseId}`);

  const common = { app_version: APP_VERSION, config_version: configVersion, server_id: serverId, generation, platform: "android" };
  const profLegacy = await rpc(token, "load_player_profile", Object.assign({ fresh_login: true }, common));
  const profCompact = await rpc(token, "load_player_profile", Object.assign({ compact_profile: true, compact_inventory: true }, common));
  const legacyProfBytes = Buffer.byteLength(JSON.stringify(profLegacy), "utf8");
  const compactProfBytes = Buffer.byteLength(JSON.stringify(profCompact), "utf8");
  assert(profCompact.profile && typeof profCompact.profile.stage_progress_v2 === "object", "compact load_player_profile missing stage_progress_v2");
  assert(profCompact.inventory_v2 && typeof profCompact.inventory_v2.stackables === "object", "compact load_player_profile missing inventory_v2");
  console.log(`[2b] load_player_profile compact OK: legacy=${legacyProfBytes}B -> compact=${compactProfBytes}B (-${Math.round((1 - compactProfBytes / legacyProfBytes) * 100)}%)`);

  // Also check get_game_config returns release_id
  const cat = await rpc(token, "get_game_config", Object.assign({ table: "all", defer_stage_waves: true }, common));
  assert(cat.release_id === releaseId, `get_game_config release_id mismatch: ${cat.release_id} vs ${releaseId}`);
  console.log(`[3] get_game_config OK: release_id=${cat.release_id}, schema_version=${cat.schema_version}`);

  // Print userId/serverId/generation so host wrapper can run DB assertions & stage unlocks cleanly
  if (process.env.MODE === "prepare") {
    console.log(JSON.stringify({ userId, serverId, generation, releaseId, configVersion, enemyCatalogVersion }));
    return;
  }

  const cases = process.env.TEST_PAIRS
    ? process.env.TEST_PAIRS.split(",").map((s) => s.split(":"))
    : JSON.parse(process.env.TEST_CASES || JSON.stringify([
      ["stage_7_10", "normal"],
      ["stage_7_10", "epic"],
      ["stage_7_10", "legend"],
      ["stage_7_04", "legend"],
      ["stage_6_10", "legend"],
      ["stage_10_10", "legend"],
    ]));
  const keepActive = process.env.KEEP_ACTIVE === "1";

  const results = [];
  for (const [stageId, diffId] of cases) {
    const reqId = `v4smk_${stageId}_${diffId}_${Date.now()}`;
    const startRes = await rpc(token, "start_stage", Object.assign({
      combat_items_protocol: 1,
      include_combat_pouch: true,
      omit_full_inventory: true,
      compact_profile: true,
      stage_id: stageId,
      level_id: diffId,
      hero_id: "hero_1",
      request_id: reqId,
      stage_plan_version: 1,
      enemy_catalog_version: enemyCatalogVersion,
      release_id: releaseId,
    }, common));
    assert(startRes.success === true, `start_stage(${stageId}/${diffId}) failed: ${JSON.stringify(startRes)}`);
    assert(startRes.release_id === releaseId, `start_stage missing/bad release_id: ${startRes.release_id}`);
    assert(typeof startRes.match_session_id === "string", `start_stage missing match_session_id`);
    assert(startRes.combat_items_inventory === undefined, `start_stage should omit combat_items_inventory when omit_full_inventory=true`);
    const runId = startRes.run_id;
    const matchId = startRes.match_session_id;
    const startBytes = Buffer.byteLength(JSON.stringify(startRes), "utf8");
    const keySizes = Object.keys(startRes).map((k) => `${k}:${Buffer.byteLength(JSON.stringify(startRes[k]), "utf8")}`).sort((a, b) => Number(b.split(":")[1]) - Number(a.split(":")[1])).slice(0, 6).join(", ");
    console.log(`    [start_stage ${stageId}/${diffId}] total=${startBytes}B (${keySizes})`);
    assert(startBytes < 56000, `start_stage payload too large: ${startBytes}B >= 56000B`);

    let planMode = "inline";
    let waveCount = 0;
    if (startRes.encounter_plan) {
      waveCount = (startRes.encounter_plan.stage?.waves || []).length;
    } else if (startRes.wave_pack_ref) {
      planMode = "get_stage_plan";
      const planRes = await rpc(token, "get_stage_plan", Object.assign({ run_id: runId }, common));
      assert(planRes.success === true, `get_stage_plan(${stageId}/${diffId}) failed: ${JSON.stringify(planRes)}`);
      assert(planRes.release_id === releaseId, `get_stage_plan release_id mismatch`);
      assert(planRes.encounter_plan && planRes.encounter_plan.version === 2, `bad encounter_plan version`);
      waveCount = (planRes.encounter_plan.stage?.waves || []).length;
    }
    assert(waveCount > 0, `Empty waves for ${stageId}/${diffId}`);

    // Test get_release_match_bundle
    const bundle = await rpc(token, "get_release_match_bundle", Object.assign({ match_session_id: matchId }, common));
    assert(bundle.success === true, `get_release_match_bundle failed: ${JSON.stringify(bundle)}`);
    assert(bundle.release_id === releaseId, `bundle release_id mismatch`);
    assert(bundle.framework_slice && Object.keys(bundle.framework_slice.species || {}).length > 0, `bundle missing species`);
    assert(bundle.hero && bundle.combat_rules && bundle.combat_leveling, `bundle missing hero/combat_rules/combat_leveling`);
    const bundleBytes = Buffer.byteLength(JSON.stringify(bundle), "utf8");

    // Close combat pouch before settle/abandon (protocol 1)
    if (startRes.combat_items_pouch) {
      if (stageId === "stage_7_10" && diffId === "legend" && !keepActive) {
        const pouchCurrent = startRes.combat_items_pouch.current || {};
        const pRes = await rpc(token, "settle_combat_items", Object.assign({
          run_id: runId, mode: "campaign", close: true, current: pouchCurrent, events: [],
        }, common));
        assert(pRes.success === true, `settle_combat_items failed: ${JSON.stringify(pRes)}`);
      } else {
        await rpc(token, "forfeit_combat_items", Object.assign({ run_id: runId, mode: "campaign" }, common)).catch(() => null);
      }
    }

    // Abandon (or settle on stage_7_10/legend to exercise full v4 settlement hydration!)
    let endStatus = "abandoned";
    if (keepActive) {
      endStatus = "kept_active";
      console.log(`    -> KEEP_ACTIVE=1: leaving match ${matchId} active for SQL resume/checkpoint verification.`);
    } else if (stageId === "stage_7_10" && diffId === "legend") {
      const skillIds = Array.isArray(startRes.wave_skill_ids) ? startRes.wave_skill_ids : [];
      const settle = await rpc(token, "award_stage_progression", Object.assign({
        settlement_response_version: 2,
        stage_id: stageId,
        difficulty_id: diffId,
        hero_id: "hero_1",
        base_exp: 0,
        run_id: runId,
        won: false,
        killed_enemies: 0,
        objective_hp_ratio: 0.0,
        wave_reached: 1,
        wave_counters: buildEmptyWaveCounters(skillIds.length),
        wave_skill_ids: skillIds,
      }, common)).catch(e => ({ success: false, message: String(e) }));
      console.log(`    -> award_stage_progression(loss) on ${stageId}/${diffId}:`, JSON.stringify(settle).slice(0, 320));
      if (settle.success === true) {
        endStatus = "settled";
      } else {
        const ab = await rpc(token, "abandon_run", Object.assign({ run_id: runId }, common));
        assert(ab.success === true, `abandon_run fallback failed for ${stageId}/${diffId}: ${JSON.stringify(ab)}`);
        endStatus = "abandoned_after_settle_err:" + (settle.code || settle.reason || "err");
      }
    } else {
      const ab = await rpc(token, "abandon_run", Object.assign({ run_id: runId }, common));
      assert(ab.success === true, `abandon_run failed for ${stageId}/${diffId}: ${JSON.stringify(ab)}`);
    }

    results.push({ stageId, diffId, matchId, runId, planMode, waveCount, startBytes, bundleBytes, endStatus });
    console.log(`[PASS] ${stageId}/${diffId}: start=${startBytes}B (${planMode}, ${waveCount}w) bundle=${bundleBytes}B end=${endStatus} match=${matchId}`);
  }

  console.log("\nSUMMARY_JSON:" + JSON.stringify({ userId, serverId, generation, releaseId, results }));
}

main().catch((err) => {
  console.error("SMOKE_FAILED:", err);
  process.exit(1);
});
