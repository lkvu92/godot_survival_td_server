const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.join(__dirname, "..");
const copy = (x) => JSON.parse(JSON.stringify(x));
const meridianSeed = JSON.parse(fs.readFileSync(path.join(root, "data/meridian.json"), "utf8"));
const progressionSeed = JSON.parse(fs.readFileSync(path.join(root, "data/progression.json"), "utf8"));
const heroesSeed = JSON.parse(fs.readFileSync(path.join(root, "data/heroes.json"), "utf8"));
const skillsSeed = JSON.parse(fs.readFileSync(path.join(root, "data/skills.json"), "utf8"));
const itemsSeed = JSON.parse(fs.readFileSync(path.join(root, "data/items.json"), "utf8"));

// 1. Validate server/data/meridian.json invariants
assert.equal(meridianSeed.config.unlock_level, 5, "Open feature must be account level 5");
assert.equal(meridianSeed.config.material_item_id, "aperture_stone");
assert.equal(meridianSeed.constellations.length, 4, "Must have 4 constellations");
assert.equal(meridianSeed.nodes.length, 148, "Must have 4 roots + 144 unlockable = 148 nodes");
assert.equal(
  meridianSeed.nodes.filter((n) => n.role !== "root").length,
  144,
  "Must have exactly 144 unlockable nodes"
);
for (const c of meridianSeed.constellations) {
  const cNodes = meridianSeed.nodes.filter((n) => n.constellation_id === c.id);
  assert.equal(cNodes.filter((n) => n.role === "root").length, 1);
  assert.equal(cNodes.filter((n) => n.role !== "root").length, 36);
}

// 2. Load compiled Nakama runtime modules in VM
let roll = 0;
let rollCount = 0;
const rng = Object.create(Math);
rng.random = () => {
  rollCount++;
  return roll;
};

const ctx = vm.createContext({ Math: rng, console, Date, JSON, Object, Array, Number, String, Boolean, Error, Math_orig: Math });
for (const mod of ["server_admin", "config_rpc", "seed", "combat_power", "inventory_rpc", "meridian_rpc", "progression_rpc"]) {
  vm.runInContext(
    fs.readFileSync(path.join(root, "nakama/data/modules/build", mod + ".js"), "utf8"),
    ctx
  );
}
const fn = (name) => vm.runInContext(name, ctx);

// Validate Rooted Tree via runtime validator
assert.equal(fn("mrdValidateBundle")(meridianSeed), "", "Seed bundle must pass mrdValidateBundle");

// Reject cycle or disconnected node in validator
const badCycle = copy(meridianSeed);
badCycle.nodes.find((n) => n.id === "thien_cong_n1").parent_id = "thien_cong_n2";
assert.notEqual(fn("mrdValidateBundle")(badCycle), "", "Cycle must be rejected");

// Mock storage + PostgreSQL tables for player_meridian_nodes & player_meridian_mutations
const db = new Map();
const playerMeridianNodes = new Map(); // key: userId/nodeId
const playerMutations = new Map(); // key: userId/mutationId
let serial = 0;

const keyOf = (r) => [r.userId, r.collection, r.key].join("/");
const activeProgression = copy(progressionSeed);
activeProgression.meridian = copy(meridianSeed);

const mockNk = {
  uuidv4: () => "run-" + (++serial),
  storageRead: (refs) => refs.map((r) => db.get(keyOf(r))).filter(Boolean).map(copy),
  storageWrite: (writes) => {
    for (const w of writes) {
      const old = db.get(keyOf(w));
      if (w.version === "*" ? old : !old || old.version !== w.version) {
        if (!(w.version === "*" && !old)) throw Error("CAS");
      }
    }
    return writes.map((w) => {
      const rec = { ...copy(w), version: String(++serial) };
      db.set(keyOf(w), rec);
      return copy(rec);
    });
  },
  sqlQuery: (sql, params = []) => {
    if (sql.includes("to_regclass('game_meridian_config')")) {
      return [{ cfg: "game_meridian_config", nod: "game_meridian_nodes" }];
    }
    if (sql.includes("FROM game_meridian_config")) {
      return [copy(meridianSeed.config)];
    }
    if (sql.includes("FROM game_meridian_constellations")) {
      return copy(meridianSeed.constellations);
    }
    if (sql.includes("FROM game_meridian_nodes")) {
      return copy(meridianSeed.nodes);
    }
    if (sql.includes("FROM player_meridian_nodes WHERE user_id = $1")) {
      const uid = String(params[0]);
      const out = [];
      for (const rec of playerMeridianNodes.values()) {
        if (rec.user_id === uid) out.push(copy(rec));
      }
      return out;
    }
    if (sql.includes("FROM player_meridian_mutations WHERE user_id = $1 AND client_mutation_id = $2")) {
      const rec = playerMutations.get(`${params[0]}/${params[1]}`);
      return rec ? [{ response: copy(rec) }] : [];
    }
    if (sql.includes("FROM game_config WHERE key='progression'") || sql.includes("FROM game_config WHERE key = 'progression'")) {
      return [{ value: copy(activeProgression) }];
    }
    if (sql.includes("FROM game_heroes")) return copy(heroesSeed);
    if (sql.includes("FROM game_skills")) return copy(skillsSeed);
    if (sql.includes("FROM game_items")) return copy(itemsSeed.filter((i) => i.category === "talisman"));
    if (sql.includes("to_regclass('game_than_luan_config')")) return [{ cfg_tbl: null, lvl_tbl: null }];
    if (sql.includes("FROM game_spirit_roots")) return [];
    if (sql.includes("FROM game_spirit_root_level_templates")) return [];
    return [];
  },
  sqlExec: (sql) => {
    const inner = sql.startsWith("DO '") ? sql.slice(4, -1).replace(/''/g, "'") : sql;
    // Parse atomic DO block from rpcAttemptMeridianUnlock
    const nodeMatch = inner.match(/INSERT INTO player_meridian_nodes[\s\S]*?VALUES \('([^']+)', '([^']+)', (TRUE|FALSE), (\d+), (\d+)/);
    if (nodeMatch) {
      const [, uid, nid, unl, fails, atts] = nodeMatch;
      playerMeridianNodes.set(`${uid}/${nid}`, {
        user_id: uid,
        node_id: nid,
        unlocked: unl === "TRUE",
        fail_count: Number(fails),
        attempts: Number(atts),
      });
    }
    const mutMatch = inner.match(/INSERT INTO player_meridian_mutations[\s\S]*?VALUES \('([^']+)', '([^']+)', '([\s\S]*?)'::jsonb\)/);
    if (mutMatch) {
      const [, uid, mid, jsonStr] = mutMatch;
      playerMutations.set(`${uid}/${mid}`, JSON.parse(jsonStr));
    }
  },
};

function seedUser(userId, level, stones) {
  db.set(`${userId}/player_profiles/main`, {
    collection: "player_profiles",
    key: "main",
    userId,
    version: String(++serial),
    value: {
      level,
      resources: { gold: 100000, gems: 0 },
      element_affinities: {},
      elements: {},
    },
  });
  db.set(`${userId}/player_inventory/items`, {
    collection: "player_inventory",
    key: "items",
    userId,
    version: String(++serial),
    value: {
      items: [{ item_id: "aperture_stone", quantity: stones }],
    },
  });
  db.set(`${userId}/player_heroes/states`, {
    collection: "player_heroes",
    key: "states",
    userId,
    version: String(++serial),
    value: {
      heroes: [{ hero_id: heroesSeed[0].id, level: 10, owned: true }],
    },
  });
}

// 3. Level gate test (< 5 blocked, >= 5 allowed)
seedUser("u_low", 4, 500);
const lowState = JSON.parse(fn("rpcGetMeridianState")({ userId: "u_low" }, {}, mockNk, "{}"));
assert.equal(lowState.success, false);
assert.equal(lowState.code, "FEATURE_LOCKED");

seedUser("u1", 5, 500);
const initState = JSON.parse(fn("rpcGetMeridianState")({ userId: "u1" }, {}, mockNk, "{}"));
assert.equal(initState.success, true);
assert.equal(initState.total_count, 144);
assert.equal(initState.unlocked_count, 0);
assert.equal(initState.aperture_stone_count, 500);

// 4. Rooted Tree gating: cannot skip N1 to unlock N2 or B1_L1
const skipMain = JSON.parse(
  fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_n2", client_mutation_id: "m1" }))
);
assert.equal(skipMain.success, false);
assert.equal(skipMain.code, "PARENT_LOCKED");

const skipBranch = JSON.parse(
  fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_b1_l1", client_mutation_id: "m2" }))
);
assert.equal(skipBranch.success, false);
assert.equal(skipBranch.code, "PARENT_LOCKED");

// Unlock N1 (100% rate)
roll = 0.01;
const unlockN1 = JSON.parse(
  fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_n1", client_mutation_id: "m3" }))
);
assert.equal(unlockN1.success, true);
assert.equal(unlockN1.unlocked, true);
assert.equal(unlockN1.unlocked_count, 1);
assert.equal(unlockN1.meridian_bonus.atk, 4);
assert.equal(unlockN1.remaining_stones, 497);

// Idempotency replay on m3 must return same result without deducting again
const replayN1 = JSON.parse(
  fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_n1", client_mutation_id: "m3" }))
);
assert.equal(replayN1.duplicate, true);
assert.equal(replayN1.remaining_stones, 497);
const wrongNode = JSON.parse(fn("rpcAttemptMeridianUnlock")(
  {userId:"u1"}, {}, mockNk, JSON.stringify({node_id:"thien_cong_n2",client_mutation_id:"m3"})));
assert.equal(wrongNode.code, "REQUEST_CONFLICT");
ctx.characterContext = (runtime) => runtime.scope || null;
const scopedHistory = {
  scope: {serverId:"sv1", generation:1},
  sqlQuery: (sql, [, scope]) => {
    assert.match(sql, /read_meridian_character_history/);
    return scope === "sv1:g1" ? [{node_id:"thien_cong_n1",unlocked:true,fail_count:0,attempts:1}] : [];
  },
};
assert.equal(fn("mrdReadPlayerRows")(scopedHistory,"u1",{}).thien_cong_n1.unlocked,true);
for (const scope of [{serverId:"sv2",generation:1},{serverId:"sv1",generation:2}]) {
  scopedHistory.scope = scope;
  assert.equal(Object.keys(fn("mrdReadPlayerRows")(scopedHistory,"u1",{
    meridian:{unlocked_node_ids:["thien_cong_n1"]},
  })).length, 0);
}
delete ctx.characterContext;

// Failure at the atomic write keeps all three parts unchanged.
const beforeFailedWrite = [...db.entries()].map(copy);
const failedRuntime = {...mockNk, storageWrite: () => { throw Error("CAS"); }};
const failedWrite = JSON.parse(fn("rpcAttemptMeridianUnlock")(
  {userId:"u1"}, {}, failedRuntime, JSON.stringify({node_id:"thien_cong_n2",client_mutation_id:"atomic_fail"})));
assert.equal(failedWrite.code, "CONFLICT");
assert.deepEqual([...db.entries()], beforeFailedWrite);

// 5. Can continue main axis N2 -> N3 without completing side branch B1_L1
const unlockN2 = JSON.parse(
  fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_n2", client_mutation_id: "m4" }))
);
assert.equal(unlockN2.unlocked, true);

// 6. Pity accumulation test (0.25 -> 0.50 -> 0.75 -> 1.00 on a 25% node)
// Unlock N3..N8 first with roll = 0.01
for (let k = 3; k <= 8; k++) {
  const res = JSON.parse(
    fn("rpcAttemptMeridianUnlock")(
      { userId: "u1" },
      {},
      mockNk,
      JSON.stringify({ node_id: `thien_cong_n${k}`, client_mutation_id: `unlock_n${k}` })
    )
  );
  assert.equal(res.unlocked, true, `N${k} should unlock`);
}
// Verify N8 had base_success_rate 0.25; let's test pity on B6_L2 (base 0.25, parent B6_L1)
const unlockB6L1 = JSON.parse(
  fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_b6_l1", client_mutation_id: "p0" }))
);
assert.equal(unlockB6L1.unlocked, true);

// Fail 12 times on thien_cong_b6_l2 (base 0.08, pity 0.08 -> 13th try guaranteed 1.00)
roll = 0.99;
for (let step = 1; step <= 12; step++) {
  const failRes = JSON.parse(
    fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_b6_l2", client_mutation_id: `p${step}` }))
  );
  assert.equal(failRes.unlocked, false);
  assert.equal(Math.round(failRes.rolled_rate * 1000) / 1000, Math.min(1, Math.round(step * 0.08 * 1000) / 1000));
  assert.equal(failRes.fail_count, step);
  assert.equal(
    Math.round(failRes.next_effective_rate * 1000) / 1000,
    Math.min(1, Math.round((step + 1) * 0.08 * 1000) / 1000)
  );
}

// 13th try guaranteed success even with roll = 0.99
const pass13 = JSON.parse(fn("rpcAttemptMeridianUnlock")({ userId: "u1" }, {}, mockNk, JSON.stringify({ node_id: "thien_cong_b6_l2", client_mutation_id: "p13" })));
assert.equal(pass13.unlocked, true);
assert.equal(pass13.rolled_rate, 1.0);

// 7. Combat Power check
const pProfile = db.get("u1/player_profiles/main").value;
const cpWithMeridian = fn("calculateCombatPower")(
  pProfile,
  [{ hero_id: heroesSeed[0].id, level: 10, owned: true }],
  [],
  heroesSeed,
  skillsSeed,
  activeProgression,
  itemsSeed
);
const heroRow = cpWithMeridian.heroes[0];
assert(heroRow.breakdown.meridian > 0, "Combat power breakdown.meridian must be > 0 after unlocking ATK nodes");
assert.equal(
  heroRow.score,
  heroRow.breakdown.hero +
    heroRow.breakdown.talent +
    heroRow.breakdown.roots +
    heroRow.breakdown.talisman +
    heroRow.breakdown.meridian +
    heroRow.breakdown.than_luan,
  "Combat power breakdown must sum exactly to hero score"
);

// 8. Battle snapshot & Trial Tower isolation check (Hero gets bonus, Demon base stays separate)
const snap = fn("mrdBattleSnapshot")(mockNk, "u1", pProfile);
assert(snap.stats.atk > 0, "Battle snapshot must carry unlocked ATK");
const demonBase = { hp: 1000, atk: 100, def: 20, attack_speed: 100 };
const heroAttrs = fn("mrdApplyStatsToAttributes")(demonBase, snap.stats, activeProgression.element_combat, activeProgression.combat_power);
assert(heroAttrs.atk > demonBase.atk, "Hero attributes must receive Meridian ATK");
assert.equal(demonBase.atk, 100, "Demon base attributes must remain strictly untouched");

// 9. Structured logs, economyProfileBegin/Commit ledger & admin audit list check
const logs = [];
const mockLogger = {
  info: (msg) => logs.push({ level: "info", body: JSON.parse(msg) }),
  warn: (msg) => logs.push({ level: "warn", body: JSON.parse(msg) }),
};
let ledgerBegins = 0;
let ledgerCommits = 0;
vm.runInContext(
  `function economyProfileBegin(_c,_n,_s,_p,_cmd){ return {scope:'s',requestId:'req_econ',source:'attempt_meridian_unlock',command:_cmd,prior:null}; }
   function economyProfileCommit(_c,_n,_op,_ver,_prof,resp,_extras){ return JSON.stringify(Object.assign({}, resp, {ledger_committed: true})); }`,
  ctx
);
ctx.economyProfileBegin = (...args) => {
  ledgerBegins++;
  return { scope: "s", requestId: "req_econ", source: "attempt_meridian_unlock", command: args[4], prior: null };
};
ctx.economyProfileCommit = (...args) => {
  ledgerCommits++;
  return JSON.stringify(Object.assign({}, args[5], { ledger_committed: true }));
};
roll = 0.01;
const econUnlock = JSON.parse(
  fn("rpcAttemptMeridianUnlock")(
    { userId: "u1", env: { LOG_ECONOMY_ENABLED: "true" } },
    mockLogger,
    mockNk,
    JSON.stringify({ node_id: "thien_cong_b1_l1", client_mutation_id: "econ_m1" })
  )
);
assert.equal(econUnlock.success, true);
assert.equal(econUnlock.ledger_committed, true);
assert.equal(ledgerBegins, 1);
assert.equal(ledgerCommits, 1);
assert(logs.some((l) => l.body.event === "meridian.unlock.committed" && l.body.economy_ledger === true));

// Admin audit list RPC check
const mockAdminNk = Object.assign({}, mockNk, {
  sqlQuery: (sql, params) => {
    if (sql.includes("FROM meridian_admin_audit")) {
      return [{ id: 1, actor: "admin-1", action: "save", details: { version: 2 }, created_at: "2026-12-03T16:30:00Z" }];
    }
    return mockNk.sqlQuery(sql, params);
  },
});
const auditRes = JSON.parse(
  fn("rpcAdminMeridianAuditList")({ userId: "admin-1", env: { CONFIG_ADMIN_USER_ID: "admin-1" } }, mockLogger, mockAdminNk, "{}")
);
assert.equal(auditRes.success, true);
assert.equal(auditRes.data.items.length, 1);
assert.equal(auditRes.data.items[0].action, "save");

console.log("PASS test_meridian: 144 nodes Rooted Tree, pity DB, idempotency, CP parity, Trial Tower isolation, C277 logs & audit verified");
