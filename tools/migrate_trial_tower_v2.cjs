#!/usr/bin/env node
/**
 * C181 Trial Tower V2 Migration Tool
 *
 * Converts Trial Tower V1 config to V2 schema (schema_version = 2) with:
 * - Direct per-floor hero_id, hero_level, 10 stat_multipliers, cooldown_speed_multiplier
 * - Per-floor than_luan and domain mode/level
 * - Preserved first_rewards and repeat_rewards (line-by-line & totals verified)
 * - Idempotent behavior: never overwrites an existing schema_version === 2 config unless --force-seed
 *
 * Usage:
 *   node server/tools/migrate_trial_tower_v2.cjs --dry-run [--input server/data/trial_tower.json]
 *   node server/tools/migrate_trial_tower_v2.cjs --upgrade-seed
 *   node server/tools/migrate_trial_tower_v2.cjs --db-dry-run [--container ttl-data-dev-postgres-1] [--db nakama]
 *   node server/tools/migrate_trial_tower_v2.cjs --db-apply [--container ttl-data-dev-postgres-1] [--db nakama]
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const DEFAULT_HERO_BY_FLOOR = {
  1: "hero_1", 2: "hero_2", 3: "hero_3", 4: "hero_4", 5: "hero_5",
  6: "hero_1", 7: "hero_2", 8: "hero_3", 9: "hero_4", 10: "hero_5",
  11: "hero_1", 12: "hero_2", 13: "hero_3", 14: "hero_4", 15: "hero_5",
  16: "hero_1", 17: "hero_2", 18: "hero_3", 19: "hero_4", 20: "hero_5",
  21: "hero_10", 22: "hero_9", 23: "hero_7", 24: "hero_8", 25: "hero_6",
  26: "hero_10", 27: "hero_9", 28: "hero_7", 29: "hero_8", 30: "hero_6",
};

const DEFAULT_DOMAIN_LEVEL_BY_FLOOR = {
  21: 15, 22: 17, 23: 18, 24: 19, 25: 21,
  26: 23, 27: 24, 28: 25, 29: 26, 30: 27,
};

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function defaultHeroForFloor(floorNumber) {
  if (DEFAULT_HERO_BY_FLOOR[floorNumber]) return DEFAULT_HERO_BY_FLOOR[floorNumber];
  if (floorNumber <= 20) {
    return ["hero_1", "hero_2", "hero_3", "hero_4", "hero_5"][(floorNumber - 1) % 5];
  }
  return ["hero_10", "hero_9", "hero_7", "hero_8", "hero_6"][(floorNumber - 21) % 5];
}

function summarizeRewards(floors) {
  const totals = {
    first: { exp_lines: 0, gold: 0, gems: 0, items: {} },
    repeat: { exp_lines: 0, gold: 0, gems: 0, items: {} },
  };
  for (const f of floors || []) {
    for (const [group, list] of [
      ["first", f.first_rewards || []],
      ["repeat", f.repeat_rewards || []],
    ]) {
      for (const r of list) {
        if (!r || typeof r !== "object") continue;
        if (r.kind === "exp") totals[group].exp_lines += 1;
        else if (r.kind === "gold") totals[group].gold += Number(r.amount || 0);
        else if (r.kind === "gems") totals[group].gems += Number(r.amount || 0);
        else if (r.kind === "item") {
          const id = String(r.item_id || "");
          totals[group].items[id] = (totals[group].items[id] || 0) + Number(r.amount || 0);
        }
      }
    }
  }
  return totals;
}

function compareRewardsLineByLine(beforeFloors, afterFloors) {
  const diffs = [];
  if ((beforeFloors || []).length !== (afterFloors || []).length) {
    diffs.push(`Floor count mismatch: ${beforeFloors.length} vs ${afterFloors.length}`);
    return { equal: false, diffs };
  }
  for (let i = 0; i < beforeFloors.length; i++) {
    const bf = beforeFloors[i];
    const af = afterFloors[i];
    for (const key of ["first_rewards", "repeat_rewards"]) {
      const bStr = JSON.stringify(bf[key] || []);
      const aStr = JSON.stringify(af[key] || []);
      if (bStr !== aStr) {
        diffs.push(`Floor ${bf.floor} ${key} differs`);
      }
    }
  }
  const beforeTotals = summarizeRewards(beforeFloors);
  const afterTotals = summarizeRewards(afterFloors);
  if (JSON.stringify(beforeTotals) !== JSON.stringify(afterTotals)) {
    diffs.push("Totals summary mismatch");
  }
  return { equal: diffs.length === 0, diffs, beforeTotals, afterTotals };
}

function convertTrialTowerV1ToV2(rawConfig) {
  if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    throw new Error("Invalid trial_tower config object");
  }
  if (Number(rawConfig.schema_version) === 2) {
    return {
      alreadyV2: true,
      config: JSON.parse(JSON.stringify(rawConfig)),
      rewardCheck: compareRewardsLineByLine(rawConfig.floors || [], rawConfig.floors || []),
    };
  }
  const baseStat = Number.isFinite(Number(rawConfig.base_stat_multiplier))
    ? Number(rawConfig.base_stat_multiplier)
    : 0.7;
  const statStep = Number.isFinite(Number(rawConfig.stat_increase_per_floor))
    ? Number(rawConfig.stat_increase_per_floor)
    : 0.1;
  const speedStep = Number.isFinite(Number(rawConfig.speed_increase_per_floor))
    ? Number(rawConfig.speed_increase_per_floor)
    : 0.05;
  const dailyTickets = Number.isInteger(Number(rawConfig.daily_tickets))
    ? Number(rawConfig.daily_tickets)
    : 2;
  const ticketCap = Number.isInteger(Number(rawConfig.ticket_cap))
    ? Number(rawConfig.ticket_cap)
    : 20;

  const srcFloors = Array.isArray(rawConfig.floors) ? rawConfig.floors : [];
  if (srcFloors.length === 0) {
    throw new Error("Source trial_tower config has no floors");
  }

  const v2Floors = srcFloors.map((src, idx) => {
    const floorNum = Number.isInteger(Number(src.floor)) ? Number(src.floor) : idx + 1;
    const statMul = round4(baseStat + (floorNum - 1) * statStep);
    const speedMul = round4(baseStat + (floorNum - 1) * speedStep);
    const thanLuan = floorNum >= 11
      ? { mode: "mirror_player", level: null }
      : { mode: "disabled", level: 0 };
    const domain = floorNum >= 21
      ? { mode: "fixed_level", level: DEFAULT_DOMAIN_LEVEL_BY_FLOOR[floorNum] || Math.min(30, 15 + (floorNum - 21)) }
      : { mode: "disabled", level: 0 };

    return {
      floor: floorNum,
      hero_id: defaultHeroForFloor(floorNum),
      hero_level: { mode: "mirror_player", level: null },
      stat_multipliers: {
        hp: statMul,
        atk: statMul,
        def: statMul,
        move_speed: 1,
        attack_speed: speedMul,
        attack_range: 1,
        crit_rate: 1,
        crit_damage: 1,
        regen_percent_per_10s: 1,
        element_resist_pct: 1,
      },
      cooldown_speed_multiplier: speedMul,
      than_luan: thanLuan,
      domain,
      first_rewards: JSON.parse(JSON.stringify(src.first_rewards || [])),
      repeat_rewards: JSON.parse(JSON.stringify(src.repeat_rewards || [])),
    };
  });

  const combatRules = Object.assign(
    {
      damage_multiplier: 0.5,
      frenzy_after_sec: 90,
      frenzy_atk_per_sec: 0.05,
      frenzy_resist_per_sec: 0.5,
      frenzy_resist_cap: 90,
      frenzy_control_resist_per_sec: 0.02,
    },
    rawConfig.combat_rules || {}
  );

  const v2Config = {
    schema_version: 2,
    settings: {
      enabled: true,
      daily_tickets: dailyTickets,
      ticket_cap: ticketCap,
    },
    arena: JSON.parse(JSON.stringify(rawConfig.arena || { world_size: [1800, 3200], edge_margin: 96, spawn_gap: 720 })),
    preparation: JSON.parse(JSON.stringify(rawConfig.preparation || { combat_level: 20, upgrade_count: 19, countdown_sec: 5, supports: [] })),
    combat_rules: combatRules,
    reward_rules: {
      exp_preset: "current_level_floor_percent",
      exp_factor: 0.005,
      exp_round_step: 5000,
      exp_min_amount: 0,
      exp_fixed_amount: 0,
      exp_level_percent: 0,
    },
    floors: v2Floors,
  };

  const rewardCheck = compareRewardsLineByLine(srcFloors, v2Config.floors);
  if (!rewardCheck.equal) {
    throw new Error("Reward parity check failed: " + rewardCheck.diffs.join("; "));
  }
  return { alreadyV2: false, config: v2Config, rewardCheck };
}

function psqlQuery(container, user, db, sql) {
  return execFileSync(
    "docker",
    ["exec", container, "psql", "-U", user, "-d", db, "-t", "-A", "-c", sql],
    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
  ).trim();
}

function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const opt = (name, fallback) => {
    const idx = args.indexOf(name);
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
  };

  const seedPath = opt("--input", path.resolve(__dirname, "../data/trial_tower.json"));

  if (flag("--dry-run") || flag("--upgrade-seed")) {
    const raw = JSON.parse(fs.readFileSync(seedPath, "utf8"));
    const result = convertTrialTowerV1ToV2(raw);
    console.log(JSON.stringify({
      mode: flag("--upgrade-seed") ? "upgrade-seed" : "dry-run",
      alreadyV2: result.alreadyV2,
      floor_count: result.config.floors.length,
      damage_multiplier: result.config.combat_rules.damage_multiplier,
      reward_parity_ok: result.rewardCheck.equal,
      reward_totals: result.rewardCheck.afterTotals,
      sample_floor_1: result.config.floors[0],
      sample_floor_11: result.config.floors[10],
      sample_floor_23: result.config.floors[22],
      sample_floor_30: result.config.floors[29],
    }, null, 2));

    if (flag("--upgrade-seed")) {
      if (result.alreadyV2) {
        console.log("SKIP: seed file is already schema_version = 2 (idempotent).");
        return;
      }
      fs.writeFileSync(seedPath, JSON.stringify(result.config, null, 2) + "\n", "utf8");
      console.log("APPLIED: upgraded " + seedPath + " to Trial Tower V2.");
    }
    return;
  }

  if (flag("--db-dry-run") || flag("--db-apply")) {
    const container = opt("--container", "ttl-data-dev-postgres-1");
    const user = opt("--user", "postgres");
    const db = opt("--db", "nakama");
    const rawText = psqlQuery(container, user, db, "SELECT payload::text FROM game_content_configs WHERE id = 'trial_tower' AND active = TRUE LIMIT 1;");
    if (!rawText) {
      throw new Error("No active trial_tower row in game_content_configs");
    }
    const raw = JSON.parse(rawText);
    const result = convertTrialTowerV1ToV2(raw);
    console.log(JSON.stringify({
      mode: flag("--db-apply") ? "db-apply" : "db-dry-run",
      container,
      db,
      alreadyV2: result.alreadyV2,
      floor_count: result.config.floors.length,
      reward_parity_ok: result.rewardCheck.equal,
      reward_totals: result.rewardCheck.afterTotals,
    }, null, 2));

    if (flag("--db-apply")) {
      if (result.alreadyV2) {
        console.log("SKIP: DB trial_tower is already schema_version = 2 (admin edits preserved).");
        return;
      }
      const backupDir = path.resolve(__dirname, "../backups");
      fs.mkdirSync(backupDir, { recursive: true });
      const backupFile = path.join(backupDir, `trial_tower_v1_backup_${Date.now()}.json`);
      fs.writeFileSync(backupFile, JSON.stringify(raw, null, 2) + "\n", "utf8");
      console.log("BACKUP saved to " + backupFile);

      const escapedJson = JSON.stringify(result.config).replace(/'/g, "''");
      const updateSql = `UPDATE game_content_configs SET payload = '${escapedJson}'::jsonb, updated_at = NOW() WHERE id = 'trial_tower' AND active = TRUE AND COALESCE((payload->>'schema_version')::int, 1) < 2 RETURNING (payload->>'schema_version')::int AS schema_version;`;
      const updated = psqlQuery(container, user, db, updateSql);
      console.log("DB migration result schema_version:", updated || "SKIPPED (already V2)");
    }
    return;
  }

  console.log("Usage: --dry-run | --upgrade-seed | --db-dry-run | --db-apply");
}

if (require.main === module) {
  main();
}

module.exports = {
  DEFAULT_HERO_BY_FLOOR,
  DEFAULT_DOMAIN_LEVEL_BY_FLOOR,
  convertTrialTowerV1ToV2,
  compareRewardsLineByLine,
  summarizeRewards,
};
