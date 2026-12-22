/**
 * C366 P5 Live Online Smoke Test (Nakama sv1 + PostgreSQL + Godot 4.6.3 DataRegistry validation).
 * Reads NAKAMA_SERVER_KEY from env or local .env (no secrets hardcoded).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const REPO = path.resolve(ROOT, "..");
const BASE_URL = process.env.NAKAMA_URL || "http://127.0.0.1:7350";
const GODOT_EXE =
  process.env.GODOT_EXE ||
  "C:\\Users\\lkvu9\\Downloads\\Godot_v4.6.3-stable_win64.exe\\Godot_v4.6.3-stable_win64_console.exe";

function resolveServerKey() {
  if (process.env.NAKAMA_SERVER_KEY) return process.env.NAKAMA_SERVER_KEY;
  for (const rel of [".env", "server/.env", "server/deployment/local/.env", "infra/.env"]) {
    const p = path.join(REPO, rel);
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    const m = text.match(/^(?:NAKAMA_SERVER_KEY|SOCKET_SERVER_KEY)=(.+)$/m);
    if (m && m[1].trim()) return m[1].trim().replace(/^['"]|['"]$/g, "");
  }
  // Fallback: inspect running nakama container env
  const envOut = execFileSync("docker", ["exec", "ttl-sv1-nakama-1", "sh", "-c", "env"], { encoding: "utf8" });
  const m = envOut.match(/^(?:NAKAMA_SOCKET_SERVER_KEY|NAKAMA_SERVER_KEY)=(.+)$/m);
  if (m) return m[1].trim();
  const yml = execFileSync("docker", ["inspect", "ttl-sv1-nakama-1", "--format", "{{json .Config.Cmd}}"], { encoding: "utf8" });
  const km = yml.match(/socket\.server_key=([^",\]]+)/);
  if (km) return km[1];
  throw new Error("Could not resolve Nakama server key");
}

async function rpc(token, name, bodyObj) {
  const res = await fetch(`${BASE_URL}/v2/rpc/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(JSON.stringify(bodyObj || {})),
  });
  const text = await res.text();
  let outer;
  try {
    outer = JSON.parse(text);
  } catch {
    throw new Error(`RPC ${name} HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  if (!res.ok) {
    throw new Error(`RPC ${name} failed HTTP ${res.status}: ${JSON.stringify(outer)}`);
  }
  return typeof outer.payload === "string" ? JSON.parse(outer.payload) : outer;
}

async function main() {
  const serverKey = resolveServerKey();
  const authBasic = Buffer.from(`${serverKey}:`).toString("base64");

  // 1. Authenticate disposable device user
  const deviceId = "c366_p5_smoke_device_001";
  const authRes = await fetch(`${BASE_URL}/v2/account/authenticate/device?create=true`, {
    method: "POST",
    headers: { Authorization: `Basic ${authBasic}`, "Content-Type": "application/json" },
    body: JSON.stringify({ id: deviceId }),
  });
  const authJson = await authRes.json();
  if (!authRes.ok || !authJson.token) {
    throw new Error("Device auth failed: " + JSON.stringify(authJson));
  }
  const token = authJson.token;
  console.log("[1/5] Authenticated disposable smoke user via Nakama sv1");

  // 1b. Enter server (C143 multi-server requirement)
  const listRes = await rpc(token, "list_servers", { app_version: "1.0.57" });
  const servers = listRes?.servers || listRes?.data?.servers || [];
  const firstSrv = servers[0] || { server_id: "s0000", generation: 1 };
  const serverId = firstSrv.server_id || firstSrv.id || "s0000";
  const serverGen = Number(firstSrv.generation || 1);
  const enterRes = await rpc(token, "enter_server", { server_id: serverId, generation: serverGen, app_version: "1.0.57" });
  let charId = enterRes?.character_id || enterRes?.active_character?.character_id || enterRes?.characters?.[0]?.character_id || "";
  if (!charId) {
    const createRes = await rpc(token, "create_character", { server_id: serverId, generation: serverGen, display_name: "C366SmokeTest", hero_id: "hero_1", app_version: "1.0.57" }).catch(() => null);
    charId = createRes?.character_id || createRes?.character?.character_id || "";
  }
  const commonCtx = { server_id: serverId, generation: serverGen, ...(charId ? { character_id: charId } : {}), app_version: "1.0.57", client_version: "1.0.57" };
  await rpc(token, "load_player_profile", commonCtx).catch(() => null);

  // 2. Fetch full live bootstrap catalog over HTTP (with app_version, server_id & generation)
  const rawCatalog = await rpc(token, "get_game_config", Object.assign({ table: "all" }, commonCtx));
  const catalog = rawCatalog?.data && Array.isArray(rawCatalog.data.heroes) ? rawCatalog.data : rawCatalog;
  if (!Array.isArray(catalog.heroes) || catalog.heroes.length !== 5) {
    throw new Error("Expected 5 heroes in live bootstrap, got: " + JSON.stringify(rawCatalog).slice(0, 400));
  }
  const heroProfs = Object.fromEntries(catalog.heroes.map((h) => [h.id, h.profession_id]));
  const expectedHeroProfs = {
    hero_1: "truong_sinh",
    hero_2: "kiem_tu",
    hero_3: "cuong_thu",
    hero_4: "hon_su",
    hero_5: "phap_the_song_tu",
  };
  for (const [hid, expected] of Object.entries(expectedHeroProfs)) {
    if (heroProfs[hid] !== expected) {
      throw new Error(`Hero ${hid} profession mismatch: got ${heroProfs[hid]}, expected ${expected}`);
    }
  }
  const v2 = catalog.progression?.stat_engine_v2;
  if (!v2 || Object.keys(v2.professions || {}).length !== 19) {
    throw new Error("Expected 19 professions in live progression.stat_engine_v2");
  }
  const weightedHeroSkills = (catalog.skills || []).filter(
    (s) => s.id?.startsWith("hero_") && s.id?.includes("_skill_") && s.scaling_config?.mode === "weighted"
  );
  if (weightedHeroSkills.length !== 20) {
    throw new Error(`Expected 20 weighted hero skills, got ${weightedHeroSkills.length}`);
  }
  const basicSkill = (catalog.skills || []).find((s) => s.id === "hero_basic_attack");
  if (basicSkill?.scaling_config?.mode !== "atk_only") {
    throw new Error("Expected hero_basic_attack scaling_config.mode === 'atk_only'");
  }
  console.log("[2/5] Live HTTP bootstrap verified: 5 Heroes V2, 20 weighted skills, 19 professions, skill_scaling present");

  // 3. Validate live Nakama bootstrap directly inside Godot 4.6.3 DataRegistry
  const tmpFile = path.join(os.tmpdir(), `c366_live_config_${Date.now()}.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(catalog), "utf8");
  try {
    const godotOut = execFileSync(
      GODOT_EXE,
      ["--headless", "--path", path.join(REPO, "client"), "res://tests/C310ValidateLiveConfig.tscn"],
      {
        encoding: "utf8",
        timeout: 60000,
        env: Object.assign({}, process.env, { C310_LIVE_CONFIG_PATH: tmpFile }),
      }
    );
    if (godotOut.includes("FAIL:")) {
      throw new Error("Godot DataRegistry validation failed:\n" + godotOut);
    }
    console.log("[3/5] Godot 4.6.3 DataRegistry.validate_remote_data(live_bootstrap) PASS");
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }

  // 4. Test live V2 gameplay RPCs: v2_capture_boss & v2_change_profession (valid + Creep reject + Song Tu restrict)
  const capRes = await rpc(token, "v2_capture_boss", {
    server_id: serverId,
    generation: serverGen,
    app_version: "1.0.57",
    character_id: "huyen_minh_kiem_de",
    level: 50,
    player_growth_bonus: { atk: 0.2 },
  });
  if (!capRes.success || capRes.captured_hero?.role !== "hero" || capRes.captured_hero?.skill_scaling?.role !== "hero") {
    throw new Error("v2_capture_boss failed or missing hero skill_scaling: " + JSON.stringify(capRes));
  }

  const swOk = await rpc(token, "v2_change_profession", {
    server_id: serverId,
    generation: serverGen,
    app_version: "1.0.57",
    character_id: "huyen_minh_kiem_de",
    new_profession_id: "truong_sinh",
    level: 50,
  });
  if (!swOk.success || swOk.profession_id !== "truong_sinh" || swOk.dao !== "luyen_khi" || swOk.skill_scaling?.weights?.hp !== 70) {
    throw new Error("v2_change_profession -> truong_sinh failed: " + JSON.stringify(swOk));
  }

  const swCreep = await rpc(token, "v2_change_profession", {
    server_id: serverId,
    generation: serverGen,
    app_version: "1.0.57",
    character_id: "huyen_minh_kiem_de",
    new_profession_id: "tanker",
    level: 50,
  });
  if (swCreep.success !== false || swCreep.reason !== "INVALID_PROFESSION") {
    throw new Error("Expected Creep profession rejection, got: " + JSON.stringify(swCreep));
  }

  const swSongTu = await rpc(token, "v2_change_profession", {
    server_id: serverId,
    generation: serverGen,
    app_version: "1.0.57",
    character_id: "huyen_minh_kiem_de",
    new_profession_id: "phap_the_song_tu",
    level: 50,
  });
  if (swSongTu.success !== false || swSongTu.reason !== "PROFESSION_SWITCH_FAILED") {
    throw new Error("Expected restricted Song Tu switch rejection, got: " + JSON.stringify(swSongTu));
  }
  console.log("[4/5] Live V2 RPCs PASS (captureBoss -> hero R, switch -> truong_sinh, Creep REJECT, Song Tu REJECT)");

  // 5. Verify C366 client offline/bad-config guard in Godot DataRegistry
  const badCatalog = JSON.parse(JSON.stringify(catalog));
  badCatalog.heroes[0].profession_id = "tanker"; // Illegal Creep profession on Hero!
  const tmpBad = path.join(os.tmpdir(), `c366_bad_config_${Date.now()}.json`);
  fs.writeFileSync(tmpBad, JSON.stringify(badCatalog), "utf8");
  let badRejected = false;
  try {
    execFileSync(
      GODOT_EXE,
      ["--headless", "--path", path.join(REPO, "client"), "res://tests/C310ValidateLiveConfig.tscn"],
      {
        encoding: "utf8",
        timeout: 60000,
        env: Object.assign({}, process.env, { C310_LIVE_CONFIG_PATH: tmpBad }),
      }
    );
  } catch (err) {
    const combined = String(err.stdout || "") + String(err.stderr || "");
    if (combined.includes("has invalid or Creep profession")) {
      badRejected = true;
    }
  } finally {
    if (fs.existsSync(tmpBad)) fs.unlinkSync(tmpBad);
  }
  if (!badRejected) {
    throw new Error("Expected Godot DataRegistry to reject Hero with Creep profession!");
  }
  console.log("[5/5] Negative online config gate PASS (Godot DataRegistry rejected Hero with Creep profession)");

  console.log("\n=== PASS C366 P5 LIVE SMOKE TEST (Nakama + PostgreSQL + Godot 4.6.3) ===");
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
