/**
 * C366 P3 & P5 Cross-Runtime Parity Test (Nakama TS Bundle vs Godot 4.6.3 Headless).
 * Runs identical boundary vectors across Nakama compiled index.js and Godot GDScript,
 * asserting exact 4-decimal parity on every single vector.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const REPO = path.resolve(ROOT, "..");
const BUNDLE = path.join(ROOT, "nakama", "data", "modules", "build", "index.js");
const CATALOG_PATH = path.join(ROOT, "data", "c310_stat_engine_v2_profiles.json");
const GODOT_EXE = process.env.GODOT_EXE || "C:\\Users\\lkvu9\\Downloads\\Godot_v4.6.3-stable_win64.exe\\Godot_v4.6.3-stable_win64_console.exe";

const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
const cap = Number(catalog.cap_level || 200);

// Load Nakama compiled runtime inside sandbox
const sandbox = {
  console,
  Math,
  Date,
  JSON,
  Number,
  String,
  Boolean,
  Array,
  Object,
  RegExp,
  Error,
  Map,
  Set,
  parseInt,
  parseFloat,
  isNaN,
  isFinite,
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(BUNDLE, "utf8"), sandbox);

function runNakamaVectors() {
  const results = {};
  let playableOk = 0;
  let creepOk = 0;
  let crossRoleBlocked = true;
  for (const [pid, p] of Object.entries(catalog.professions)) {
    if (p.dao === "creep") {
      if (sandbox.isProfessionAllowedForRoleC366(catalog, pid, "creep")) creepOk++;
      if (sandbox.isProfessionAllowedForRoleC366(catalog, pid, "hero") || sandbox.isProfessionAllowedForRoleC366(catalog, pid, "boss")) {
        crossRoleBlocked = false;
      }
    } else {
      if (sandbox.isProfessionAllowedForRoleC366(catalog, pid, "hero") && sandbox.isProfessionAllowedForRoleC366(catalog, pid, "boss")) {
        playableOk++;
      }
      if (sandbox.isProfessionAllowedForRoleC366(catalog, pid, "creep")) {
        crossRoleBlocked = false;
      }
    }
  }
  results.playable_ok = playableOk;
  results.creep_ok = creepOk;
  results.cross_role_blocked = crossRoleBlocked;

  const refVec = { atk: 1000, hp: 10000, def: 500, attack_speed: 100 };
  const tsSnap = { mode: "weighted", profession_id: "truong_sinh", weights: { atk: 30, hp: 70, def: 0, attack_speed: 0 }, reference: refVec, budget_atk: 1000 };
  const st120Snap = { mode: "weighted", profession_id: "phap_the_song_tu", weights: { atk: 40, hp: 40, def: 40, attack_speed: 0 }, reference: refVec, budget_atk: 1000 };
  const st100Snap = { mode: "weighted", profession_id: "phap_the_song_tu", weights: { atk: 33.3334, hp: 33.3333, def: 33.3333, attack_speed: 0 }, reference: refVec, budget_atk: 1000 };

  results.ts_at_ref = sandbox.computeSkillDamageC366(tsSnap, refVec, 150).raw;
  results.ts_hp_plus_10pct = sandbox.computeSkillDamageC366(tsSnap, { atk: 1000, hp: 11000, def: 500, attack_speed: 100 }, 150).raw;
  results.songtu_100_at_ref = sandbox.computeSkillDamageC366(st100Snap, refVec, 150).raw;
  results.songtu_120_at_ref = sandbox.computeSkillDamageC366(st120Snap, refVec, 150).raw;

  const dsSnap = { mode: "weighted", profession_id: "duong_sinh", weights: { atk: 10, hp: 70, def: 20, attack_speed: 0 }, reference: refVec, budget_atk: 1000 };
  const defBuffed = { atk: 1000, hp: 10000, def: 600, attack_speed: 100 };
  results.ts_def_buff_unchanged = sandbox.computeSkillDamageC366(tsSnap, defBuffed, 150).raw;
  results.ds_def_buff_changed = sandbox.computeSkillDamageC366(dsSnap, defBuffed, 150).raw;

  const ctSnap = { mode: "weighted", profession_id: "cuong_thu", weights: { atk: 20, hp: 10, def: 70, attack_speed: 0 }, reference: refVec, budget_atk: 1000 };
  const hsSnap = { mode: "weighted", profession_id: "hon_su", weights: { atk: 30, hp: 0, def: 0, attack_speed: 70 }, reference: refVec, budget_atk: 1000 };
  results.ct_def_debuff_20pct = sandbox.computeSkillDamageC366(ctSnap, { atk: 1000, hp: 10000, def: 400, attack_speed: 100 }, 150).raw;
  results.hs_spd_debuff_20pct = sandbox.computeSkillDamageC366(hsSnap, { atk: 1000, hp: 10000, def: 500, attack_speed: 80 }, 150).raw;

  results.boss_250m = sandbox.computeSkillDamageC366(tsSnap, { atk: 1000, hp: 250000000, def: 500, attack_speed: 100 }, 150, 25000).raw;
  results.boss_500m = sandbox.computeSkillDamageC366(tsSnap, { atk: 1000, hp: 500000000, def: 500, attack_speed: 100 }, 150, 50000).raw;
  results.atk_only_raw = sandbox.computeSkillDamageC366({ mode: "atk_only" }, { atk: 1234.5678, hp: 99999 }, 137.5).raw;

  results.hero_vectors = {};
  for (const hid of ["hero_1", "hero_2", "hero_3", "hero_4", "hero_5", "hero_6", "hero_7", "hero_8", "hero_9", "hero_10"]) {
    results.hero_vectors[hid] = {};
    for (const lv of [1, 60, 99]) {
      const rsnap = sandbox.resolveScalingC366(catalog, {
        role: "hero",
        characterId: hid,
        level: lv,
        skillConfig: { mode: "weighted" },
      });
      const dmg = sandbox.computeSkillDamageC366(rsnap, rsnap.reference, 150);
      results.hero_vectors[hid][String(lv)] = {
        profession_id: rsnap.profession_id,
        budget_atk: rsnap.budget_atk,
        raw_at_ref_150: dmg.raw,
      };
    }
  }

  const captured = sandbox.captureBossV2(catalog, "huyen_minh_kiem_de", 50, cap, { atk: 0.2 });
  const switchOk = sandbox.changeProfessionV2(catalog, captured, "cuong_thu", cap);
  const switchSongTuBlocked = sandbox.changeProfessionV2(catalog, captured, "phap_the_song_tu", cap, false);
  const switchCreepBlocked = sandbox.changeProfessionV2(catalog, captured, "tanker", cap, true);
  results.capture_role = captured.role_id;
  results.capture_scaling_role = captured.skill_scaling?.role || "";
  results.switch_ok_prof = switchOk.profession_id;
  results.switch_songtu_blocked = switchSongTuBlocked === null;
  results.switch_creep_blocked = switchCreepBlocked === null;

  const catMut = JSON.parse(JSON.stringify(catalog));
  catMut.characters.a1_magma_hound.profession_id = "warrior";
  const snapA = sandbox.resolveScalingC366(catMut, { role: "creep", characterId: "a1_magma_hound", level: 30, skillConfig: { mode: "weighted" } });
  const snapBBefore = sandbox.resolveScalingC366(catalog, { role: "creep", characterId: "a2_frost_wolf", level: 30, skillConfig: { mode: "weighted" } });
  const snapBAfter = sandbox.resolveScalingC366(catMut, { role: "creep", characterId: "a2_frost_wolf", level: 30, skillConfig: { mode: "weighted" } });
  results.creep_a_prof = snapA.profession_id;
  results.creep_b_isolated = snapBBefore.profession_id === snapBAfter.profession_id && JSON.stringify(snapBBefore.weights) === JSON.stringify(snapBAfter.weights);

  return results;
}

function runGodotVectors() {
  const out = execFileSync(
    GODOT_EXE,
    ["--headless", "--path", path.join(REPO, "client"), "res://tests/C366ScalingParity.tscn", "--", CATALOG_PATH],
    { encoding: "utf8", timeout: 60000 }
  );
  const line = out.split(/\r?\n/).find((l) => l.startsWith("C366_GODOT_PARITY="));
  if (!line) {
    throw new Error("Godot parity marker not found in output:\n" + out);
  }
  return JSON.parse(line.slice("C366_GODOT_PARITY=".length));
}

function assertEq(label, a, b) {
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > 1e-4) {
      throw new Error(`MISMATCH [${label}]: Nakama=${a} vs Godot=${b}`);
    }
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`MISMATCH [${label}]: Nakama=${JSON.stringify(a)} vs Godot=${JSON.stringify(b)}`);
  }
}

const nk = runNakamaVectors();
const gd = runGodotVectors();

// Verify contract assertions
assertEq("playable_ok == 11", nk.playable_ok, 11);
assertEq("creep_ok == 8", nk.creep_ok, 8);
assertEq("cross_role_blocked", nk.cross_role_blocked, true);
assertEq("ts_at_ref == 1500", nk.ts_at_ref, 1500);
assertEq("ts_hp_plus_10pct == 1605", nk.ts_hp_plus_10pct, 1605);
assertEq("songtu_100 == 1500", nk.songtu_100_at_ref, 1500);
assertEq("songtu_120 == 1800", nk.songtu_120_at_ref, 1800);
assertEq("ts_def_buff_unchanged == 1500", nk.ts_def_buff_unchanged, 1500);
assertEq("ds_def_buff_changed == 1560", nk.ds_def_buff_changed, 1560);
assertEq("ct_def_debuff_20pct == 1290", nk.ct_def_debuff_20pct, 1290);
assertEq("hs_spd_debuff_20pct == 1290", nk.hs_spd_debuff_20pct, 1290);
assertEq("boss_250m == boss_500m", nk.boss_250m, nk.boss_500m);
assertEq("atk_only_raw == 1697.5307", nk.atk_only_raw, 1697.5307);
assertEq("capture_role == hero", nk.capture_role, "hero");
assertEq("capture_scaling_role == hero", nk.capture_scaling_role, "hero");
assertEq("switch_ok_prof == cuong_thu", nk.switch_ok_prof, "cuong_thu");
assertEq("switch_songtu_blocked", nk.switch_songtu_blocked, true);
assertEq("switch_creep_blocked", nk.switch_creep_blocked, true);
assertEq("creep_a_prof == warrior", nk.creep_a_prof, "warrior");
assertEq("creep_b_isolated", nk.creep_b_isolated, true);
assertEq("godot scripts_loaded", gd.scripts_loaded, true);

// Cross-runtime Nakama vs Godot parity on EVERY scalar & Hero vector
for (const key of [
  "playable_ok", "creep_ok", "cross_role_blocked",
  "ts_at_ref", "ts_hp_plus_10pct", "songtu_100_at_ref", "songtu_120_at_ref",
  "ts_def_buff_unchanged", "ds_def_buff_changed",
  "ct_def_debuff_20pct", "hs_spd_debuff_20pct",
  "boss_250m", "boss_500m", "atk_only_raw",
  "capture_role", "capture_scaling_role", "switch_ok_prof",
  "switch_songtu_blocked", "switch_creep_blocked",
  "creep_a_prof", "creep_b_isolated",
]) {
  assertEq(`parity.${key}`, nk[key], gd[key]);
}

for (const hid of ["hero_1", "hero_2", "hero_3", "hero_4", "hero_5", "hero_6", "hero_7", "hero_8", "hero_9", "hero_10"]) {
  for (const lv of ["1", "60", "99"]) {
    assertEq(`parity.${hid}.Lv${lv}.prof`, nk.hero_vectors[hid][lv].profession_id, gd.hero_vectors[hid][lv].profession_id);
    assertEq(`parity.${hid}.Lv${lv}.budget_atk`, nk.hero_vectors[hid][lv].budget_atk, gd.hero_vectors[hid][lv].budget_atk);
    assertEq(`parity.${hid}.Lv${lv}.raw150`, nk.hero_vectors[hid][lv].raw_at_ref_150, gd.hero_vectors[hid][lv].raw_at_ref_150);
  }
}

console.log("PASS C366 CROSS-RUNTIME PARITY (Nakama TS == Godot 4.6.3 GDScript): ALL VECTORS MATCH (10 heroes)");
console.log("Hero UI descriptions (Godot SkillValueService):", Object.fromEntries(
  Object.entries(gd.hero_vectors).map(([h, v]) => [h, v["60"].desc])
));
