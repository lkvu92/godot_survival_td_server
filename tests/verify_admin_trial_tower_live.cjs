/**
 * Live integration test for C181 Trial Tower V2 Admin RPCs against local Nakama (127.0.0.1:7350).
 * Verifies real HTTP status codes, live Postgres/PgBouncer queries, RBAC, and exact payload contract.
 */
const assert = require("assert");

const BASE_URL = process.env.NAKAMA_URL || "http://127.0.0.1:7350";
const SERVER_KEY =
  process.env.NAKAMA_SERVER_KEY ||
  "d4ab1d75d528586b8f6d616529eb7aa7c2561755da0ec8b3185f81a6b114eb57";
const AUTH_BASIC = Buffer.from(SERVER_KEY + ":").toString("base64");

async function login(email, password) {
  const res = await fetch(`${BASE_URL}/v2/account/authenticate/email?create=false`, {
    method: "POST",
    headers: { Authorization: "Basic " + AUTH_BASIC, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${email}: HTTP ${res.status}`);
  return res.json();
}

async function callRpc(token, rpcId, body = {}) {
  const res = await fetch(`${BASE_URL}/v2/rpc/${rpcId}`, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(JSON.stringify(body)),
  });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  let payload = json;
  if (json && typeof json === "object" && "payload" in json) {
    payload = typeof json.payload === "string" ? JSON.parse(json.payload) : json.payload;
  }
  return { status: res.status, raw: json, payload };
}

async function main() {
  const admin = await login("lkvu92@gmail.com", "anhvancho");
  const user = await login("lkvu923@gmail.com", "anhvancho");

  // 1. admin_get_trial_tower (live Postgres + PgBouncer, twice to catch prepared statement issues!)
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await callRpc(admin.token, "admin_get_trial_tower", {});
    assert.equal(res.status, 200, `Attempt ${attempt}: expected HTTP 200, got ${res.status}: ${JSON.stringify(res.raw)}`);
    assert.equal(res.payload.success, true, `Attempt ${attempt}: expected success=true, got ${JSON.stringify(res.payload)}`);
    const d = res.payload.data;
    assert.ok(d && d.config && d.draft, "Missing config/draft");
    assert.equal(d.config.schema_version, 2, "Live config must be schema_version=2");
    assert.equal(d.draft.schema_version, 2, "Draft must be schema_version=2");
    assert.equal(d.draft.floors.length, 30, "Must have 30 floors");
    assert.ok(Number.isInteger(d.revision) && d.revision >= 1, "Invalid revision");
    assert.ok(typeof d.release_id === "string" && d.release_id.length > 0, "Missing release_id");
    assert.ok(d.catalogs.heroes.length >= 10, `Expected >=10 heroes, got ${d.catalogs.heroes.length}`);
    assert.ok(d.catalogs.items.length > 0, "Expected catalog items");
    assert.ok(d.catalogs.skills.length > 0, "Expected catalog skills");
    assert.ok(d.validation && typeof d.validation.valid === "boolean", "Missing validation");
    if (attempt === 1) {
      console.log(
        `PASS [1/5] admin_get_trial_tower (x2 PgBouncer-safe): rev=${d.revision}, release=${d.release_id}, floors=${d.draft.floors.length}, heroes=${d.catalogs.heroes.length}, items=${d.catalogs.items.length}, skills=${d.catalogs.skills.length}, valid=${d.validation.valid}`
      );
    }
  }

  const getRes = await callRpc(admin.token, "admin_get_trial_tower", {});
  const draft = getRes.payload.data.draft;

  // 2. admin_validate_trial_tower (valid + invalid damage_multiplier)
  const valOk = await callRpc(admin.token, "admin_validate_trial_tower", { config: draft });
  assert.equal(valOk.status, 200);
  assert.equal(valOk.payload.success, true);
  assert.equal(valOk.payload.valid, true, `Draft validation errors: ${JSON.stringify(valOk.payload.errors)}`);

  const badCfg = JSON.parse(JSON.stringify(draft));
  badCfg.combat_rules.damage_multiplier = 0;
  const valBad = await callRpc(admin.token, "admin_validate_trial_tower", { config: badCfg });
  assert.equal(valBad.status, 200);
  assert.equal(valBad.payload.valid, false);
  assert.ok(
    valBad.payload.errors.some((e) => e.path === "combat_rules.damage_multiplier"),
    "Expected damage_multiplier error"
  );
  console.log("PASS [2/5] admin_validate_trial_tower (valid=true & blocks damage_multiplier=0)");

  // 3. admin_preview_trial_tower (Floor 23)
  const prevRes = await callRpc(admin.token, "admin_preview_trial_tower", {
    config: draft,
    floor: 23,
    player_input: {
      user_level: 80,
      hero_id: "hero_7",
      hero_level: 75,
      than_luan_level: 20,
      player_domain_level: 20,
      element_affinities: { earth: 120 },
    },
  });
  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.payload.success, true);
  const p = prevRes.payload.preview;
  assert.equal(p.floor, 23);
  assert.equal(p.demon_hero_id, "hero_7");
  assert.equal(p.demon_element, "earth");
  assert.equal(p.resolved_levels.domain.resolved_level, 18);
  assert.ok(p.attributes_breakdown.final_attributes.hp > 0);
  assert.ok(p.rewards.first_rewards.length > 0 && p.rewards.repeat_rewards.length > 0);
  console.log(
    `PASS [3/5] admin_preview_trial_tower (F23): demon=${p.demon_hero_name} (${p.demon_element}), domain=Lv.${p.resolved_levels.domain.resolved_level}, HP=${p.attributes_breakdown.final_attributes.hp}, hit1000=${p.damage_preview.sample_incoming_1000}`
  );

  // 4. admin_trial_tower_history
  const histRes = await callRpc(admin.token, "admin_trial_tower_history", { limit: 10 });
  assert.equal(histRes.status, 200);
  assert.equal(histRes.payload.success, true);
  assert.ok(Array.isArray(histRes.payload.entries) && histRes.payload.entries.length >= 1);
  console.log(`PASS [4/5] admin_trial_tower_history: ${histRes.payload.entries.length} release(s)`);

  // 5. RBAC: regular user must get HTTP 403
  const forbidden = await callRpc(user.token, "admin_get_trial_tower", {});
  assert.equal(forbidden.status, 403, `Expected 403 for non-admin, got ${forbidden.status}`);
  console.log("PASS [5/5] RBAC non-admin -> HTTP 403 Forbidden");

  // Emit raw JSON payloads for optional Zod schema verification when --dump is passed
  if (process.argv.includes("--dump")) {
    const fs = require("fs");
    fs.writeFileSync(
      process.argv[process.argv.indexOf("--dump") + 1],
      JSON.stringify({ get: getRes.payload, validate: valOk.payload, preview: prevRes.payload, history: histRes.payload }, null, 2)
    );
  }
  console.log("\nALL 5 LIVE TRIAL TOWER V2 ADMIN RPC CHECKS PASSED!");
}

main().catch((err) => {
  console.error("LIVE TEST FAILED:", err);
  process.exit(1);
});
