"use strict";

const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "../..");
const dataDir = path.join(rootDir, "server", "data");
const buildDir = path.join(rootDir, "server", "nakama", "data", "modules", "build");

function readJson(filePath) {
	return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

// ---------------------------------------------------------------------------
// 1. Verify authored JSON seed files
// ---------------------------------------------------------------------------
const heroDomainsJson = readJson(path.join(dataDir, "hero_domains.json"));
const itemsJson = readJson(path.join(dataDir, "items.json"));
const progressionJson = readJson(path.join(dataDir, "progression.json"));
const featureUnlocksJson = readJson(path.join(dataDir, "feature_unlocks.json"));
const thienDaoJson = readJson(path.join(dataDir, "thien_dao.json"));
const c301Json = readJson(path.join(dataDir, "c301_thien_ma_authoring.json"));

assert.equal(heroDomainsJson.schema_version, 1);
assert.equal(heroDomainsJson.config.unlock_user_level, 70);
assert.equal(heroDomainsJson.config.unlock_hero_level, 70);
assert.equal(heroDomainsJson.config.max_level, 30);
assert.equal(heroDomainsJson.config.stone_item_id, "domain_stone");
assert.equal(heroDomainsJson.config.charm_item_id, "domain_enhance_charm");
assert.equal(heroDomainsJson.config.charm_multiplier, 1.5);
assert.equal(heroDomainsJson.config.pulse_interval_sec, 1.5);
assert.equal(heroDomainsJson.levels.length, 30);

const expectedBaseRates = [100, 90, 80, 70, 60, 50, 37.5, 25, 15, 7.5];
let prevRadius = 0;
let prevStone = 0;
let prevGold = 0;
let prevAmp = 0;
let prevRadiusStep = 0;
let prevStoneStep = 0;
let prevGoldStep = 0;
let prevAmpStep = 0;
for (let i = 0; i < 30; i++) {
	const row = heroDomainsJson.levels[i];
	const lvl = i + 1;
	assert.equal(row.level, lvl);
	assert.equal(row.tier, Math.floor((lvl - 1) / 10) + 1);
	assert.ok(row.stone_cost > prevStone, `level ${lvl} stone_cost monotonic`);
	assert.ok(row.gold_cost > prevGold, `level ${lvl} gold_cost monotonic`);
	assert.ok(row.radius_px > prevRadius, `level ${lvl} radius_px monotonic`);
	assert.ok(row.domain_amp_pct > prevAmp, `level ${lvl} domain_amp_pct monotonic`);
	if (i > 0) {
		const stoneStep = row.stone_cost - prevStone;
		const goldStep = row.gold_cost - prevGold;
		const radiusStep = row.radius_px - prevRadius;
		const ampStep = row.domain_amp_pct - prevAmp;
		assert.ok(stoneStep >= prevStoneStep, `level ${lvl} stone step non-decreasing (${stoneStep} >= ${prevStoneStep})`);
		assert.ok(goldStep >= prevGoldStep, `level ${lvl} gold step non-decreasing (${goldStep} >= ${prevGoldStep})`);
		assert.ok(radiusStep >= prevRadiusStep, `level ${lvl} radius step non-decreasing (${radiusStep} >= ${prevRadiusStep})`);
		assert.ok(ampStep >= prevAmpStep, `level ${lvl} amp step non-decreasing (${ampStep} >= ${prevAmpStep})`);
		prevStoneStep = stoneStep;
		prevGoldStep = goldStep;
		prevRadiusStep = radiusStep;
		prevAmpStep = ampStep;
	}
	const expRate = expectedBaseRates[Math.floor((lvl - 1) / 3)];
	assert.equal(row.base_rate_pct, expRate, `level ${lvl} base_rate_pct`);
	assert.equal(row.pity_step_pct, expRate, `level ${lvl} pity_step_pct`);
	prevStone = row.stone_cost;
	prevGold = row.gold_cost;
	prevRadius = row.radius_px;
	prevAmp = row.domain_amp_pct;
}
assert.equal(heroDomainsJson.levels[0].radius_px, 250);
assert.equal(heroDomainsJson.levels[29].radius_px, 450);
assert.equal(heroDomainsJson.levels[0].domain_amp_pct, 2);
assert.equal(heroDomainsJson.levels[29].domain_amp_pct, 100);
assert.ok(prevRadiusStep > 2 && prevStoneStep > 1 && prevGoldStep > 3000 && prevAmpStep > 1, "intervals strictly accelerate across 30 levels");

assert.equal(heroDomainsJson.kits.length, 5);
const hero2Kit = heroDomainsJson.kits.find((k) => k.hero_id === "hero_2");
assert.ok(hero2Kit, "hero_2 kit exists");
assert.equal(hero2Kit.element, "fire");
assert.equal(hero2Kit.tier_effects.tier_1.max_marks, 3);
assert.equal(hero2Kit.tier_effects.tier_1.exit_reset_delay, 2.0);
assert.equal(hero2Kit.tier_effects.tier_1.exit_burn_cap_pct, 120.0);
assert.equal(hero2Kit.tier_effects.tier_2.def_shred_min, 0.12);
assert.equal(hero2Kit.tier_effects.tier_2.def_shred_max, 0.20);
assert.equal(hero2Kit.tier_effects.tier_3.lifesteal_pct_lv21, 0.01);
assert.equal(hero2Kit.tier_effects.tier_3.lifesteal_pct_per_level, 0.005);

// Items & Shop & Feature Unlock & Drops
const itemsArr = Array.isArray(itemsJson) ? itemsJson : (itemsJson.items || []);
const itemMap = new Map(itemsArr.map((it) => [it.id, it]));
assert.ok(itemMap.has("domain_stone"), "domain_stone exists in items.json");
assert.ok(itemMap.has("domain_enhance_charm"), "domain_enhance_charm exists in items.json");
assert.equal(itemMap.get("domain_enhance_charm").attributes.success_rate_multiplier, 1.5);

const storeMaterials = progressionJson.talisman_system?.store?.materials || [];
const storeGold = storeMaterials.find((m) => m.item_id === "domain_enhance_charm" && m.currency === "gold");
const storeGems = storeMaterials.find((m) => m.item_id === "domain_enhance_charm" && m.currency === "gems");
assert.ok(storeGold && storeGems, "domain_enhance_charm sold in huyen thien cac for gold & gems");
assert.equal(storeGold.price, 75000);
assert.equal(storeGems.price, 300);

const domainUnlock = featureUnlocksJson.features?.domain;
assert.ok(domainUnlock, "domain unlock configured");
assert.equal(domainUnlock.required_user_level, 70);

assert.equal(thienDaoJson.challenge_rewards.domain_stone_item_id, "domain_stone");
assert.equal(thienDaoJson.challenge_rewards.loss.domain_stone_quantity, 50);
assert.equal(thienDaoJson.challenge_rewards.win.domain_stone_quantity, 200);
const s5Skill = (thienDaoJson.boss_combat?.skills || []).find((s) => s.id === "thien_luat_linh_vuc");
assert.ok(s5Skill, "thien_luat_linh_vuc skill exists");
assert.equal(s5Skill.domain_amp_pct, 60);

const arc910Stages = (c301Json.stage_levels || []).filter((r) => /^stage_(9|10)_/.test(r.stage_id));
assert.equal(arc910Stages.length, 60, "60 arc 9-10 stage_levels");
for (const sl of arc910Stages) {
	assert.ok(
		Array.isArray(sl.loot_table) && sl.loot_table.some((entry) => entry.item_id === "domain_stone"),
		`missing domain_stone in ${sl.stage_id}:${sl.level_id} loot_table`
	);
}

// ---------------------------------------------------------------------------
// 2. Load compiled runtime modules in VM
// ---------------------------------------------------------------------------
let randomValue = 0.0;
const fakeMath = Object.create(Math);
fakeMath.random = () => randomValue;

let leaderboardWrites = 0;

function createInMemoryStorage() {
	const storage = new Map();
	const keyOf = (userId, collection, key) => `${userId}:${collection}:${key}`;
	return {
		_map: storage,
		read(refs) {
			const out = [];
			for (const ref of refs) {
				const k = keyOf(ref.userId, ref.collection, ref.key);
				if (storage.has(k)) {
					const rec = storage.get(k);
					out.push({
						collection: ref.collection,
						key: ref.key,
						userId: ref.userId,
						version: String(rec.version),
						value: JSON.parse(JSON.stringify(rec.value)),
					});
				}
			}
			return out;
		},
		write(writes) {
			for (const w of writes) {
				const k = keyOf(w.userId, w.collection, w.key);
				const prev = storage.get(k);
				if (w.version && w.version !== "*" && (!prev || String(prev.version) !== String(w.version))) {
					throw new Error("VERSION_CONFLICT");
				}
				const nextVer = prev ? prev.version + 1 : 1;
				storage.set(k, { version: nextVer, value: JSON.parse(JSON.stringify(w.value)) });
			}
		},
	};
}

const mem = createInMemoryStorage();
const dbTables = {
	hasDomainTables: true,
	config: heroDomainsJson.config,
	levels: heroDomainsJson.levels,
	kits: heroDomainsJson.kits,
};

const fakeNk = {
	__c277NoCache: true,
	storageRead: (refs) => mem.read(refs),
	storageWrite: (writes) => mem.write(writes),
	sqlExec: () => {},
	sqlQuery: (sql, params) => {
		const q = String(sql).replace(/\s+/g, " ").trim();
		if (q.includes("to_regclass('game_hero_domain_config')")) {
			return [{ cfg: "game_hero_domain_config", lvl: "game_hero_domain_levels", kit: "game_hero_domain_kits" }];
		}
		if (q.includes("FROM game_hero_domain_config")) {
			return [dbTables.config];
		}
		if (q.includes("FROM game_hero_domain_levels")) {
			return dbTables.levels;
		}
		if (q.includes("FROM game_hero_domain_kits")) {
			return dbTables.kits;
		}
		if (q.includes("FROM game_items")) {
			return itemsArr.map((i) => ({
				id: i.id,
				category: i.category,
				stackable: i.stackable !== false,
				max_stack: i.max_stack || 999999,
				attributes: i.attributes || {},
			}));
		}
		if (q.includes("FROM game_heroes")) {
			return [
				{
					id: "hero_2",
					element: "fire",
					auto_basic_attack: true,
					basic_attack_range: 360,
					attributes: { hp: 2000, atk: 200, def: 40, move_speed: 190, attack_speed: 110, attack_range: 360, crit_rate: 0.1, crit_damage: 1.5 },
					level_up_stats: { hp: 100, atk: 12, def: 3 },
					balance_x: [{ from_level: 1, to_level: 99, multiplier: 1 }],
					formula_version: 2,
					balance_stats: { hp: [{ from_level: 1, to_level: 99, multiplier: 1 }] },
					combat_rates: { hp: [0.05], atk: [0.05], def: [0.05] },
					starting_skills: ["hero_2_skill_1"],
					skill_pool: ["hero_2_skill_1"],
				},
			];
		}
		if (q.includes("FROM game_config WHERE key = 'progression'")) {
			return [{ value: progressionJson }];
		}
		if (q.includes("FROM game_config")) {
			return [{ key: "progression", value: progressionJson }];
		}
		if (q.includes("FROM game_spirit_roots")) {
			return [];
		}
		if (q.includes("FROM game_spirit_root_level_templates")) {
			return [];
		}
		if (q.includes("to_regclass('game_than_luan_config')")) {
			return [{ cfg_tbl: null, lvl_tbl: null }];
		}
		return [];
	},
};

const logs = [];
const fakeLogger = {
	info: (msg) => logs.push({ level: "info", msg }),
	warn: (msg) => logs.push({ level: "warn", msg }),
};

const context = vm.createContext({
	Math: fakeMath,
	Date,
	JSON,
	Array,
	Object,
	Number,
	String,
	Boolean,
	RegExp,
	Error,
	Set,
	Map,
	parseJsonb: (v) => v,
	parseJsonObject: (v) => (v && typeof v === "object" ? v : {}),
	talismanItemQuantity: (items, itemId) =>
		(items || []).reduce((sum, it) => (it && it.item_id === itemId ? sum + Number(it.quantity || 0) : sum), 0),
	talismanRemoveItems: (items, itemId, qty) => {
		let left = qty;
		for (let i = items.length - 1; i >= 0 && left > 0; i--) {
			const it = items[i];
			if (!it || it.item_id !== itemId) continue;
			const take = Math.min(left, Number(it.quantity || 0));
			it.quantity -= take;
			left -= take;
			if (it.quantity <= 0) items.splice(i, 1);
		}
		return left === 0;
	},
	c277InvalidateCatalogCache: () => {},
	writePlayerLeaderboardRecords: () => {
		leaderboardWrites += 1;
	},
	progressionMaxHeroLevel: () => 99,
});

for (const name of ["seed", "combat_power", "hero_domain_rpc", "server_context"]) {
	vm.runInContext(fs.readFileSync(path.join(buildDir, `${name}.js`), "utf8"), context);
}
// Override writePlayerLeaderboardRecords after leaderboard modules if any
context.writePlayerLeaderboardRecords = () => {
	leaderboardWrites += 1;
};

// ---------------------------------------------------------------------------
// 3. Unit tests on pity math, self_stats & validation
// ---------------------------------------------------------------------------
const normBundle = context.hdNormalizeBundle(heroDomainsJson);
assert.equal(context.hdValidateBundle(normBundle), "");

// Check pity step progression at Lv.30 (base = 7.5, step = 7.5)
for (let fails = 0; fails <= 13; fails++) {
	const rNoCharm = context.hdComputeEffectiveRate(7.5, 7.5, fails, false, 1.5);
	const expectedAccum = Math.min(100, Math.round(7.5 * (fails + 1) * 10000) / 10000);
	assert.equal(rNoCharm.accumulated_rate_pct, expectedAccum);
	assert.equal(rNoCharm.effective_rate_pct, expectedAccum);

	const rCharm = context.hdComputeEffectiveRate(7.5, 7.5, fails, true, 1.5);
	assert.equal(rCharm.effective_rate_pct, Math.min(100, Math.round(expectedAccum * 1.5 * 10000) / 10000));
}

// Check self_stats interpolation for hero_2
assert.equal(JSON.stringify(context.hdComputeSelfStats(normBundle, "hero_2", 0)), "{}");
const s1 = context.hdComputeSelfStats(normBundle, "hero_2", 1);
assert.equal(s1.atk_pct, 6);
assert.equal(s1.crit_rate, 0.03);
const s30 = context.hdComputeSelfStats(normBundle, "hero_2", 30);
assert.equal(s30.atk_pct, 28);
assert.equal(s30.crit_rate, 0.12);

// ---------------------------------------------------------------------------
// 4. RPC integration tests: Level Gate, Upgrade, Pity, Idempotency, Leaderboard Guard
// ---------------------------------------------------------------------------
const userId = "11111111-1111-4111-8111-111111111111";
const ctx = { userId, env: {} };

function setPlayerState({ userLevel = 70, heroLevel = 70, gold = 5000000, stones = 500, charms = 10, domainEntry = null }) {
	const profile = {
		level: userLevel,
		display_name: "TestCultivator",
		resources: { gold, gem: 1000 },
		element_affinities: {},
		elements: {},
		hero_domains: domainEntry ? { version: 1, heroes: { hero_2: domainEntry } } : { version: 1, heroes: {} },
	};
	const heroes = {
		heroes: [
			{ hero_id: "hero_2", owned: true, level: heroLevel, current_attribute: { hp: 5000, atk: 500, def: 100 } },
			{ hero_id: "hero_1", owned: true, level: 50, current_attribute: { hp: 2000, atk: 200, def: 40 } },
		],
	};
	const items = [];
	if (stones > 0) items.push({ item_id: "domain_stone", quantity: stones });
	if (charms > 0) items.push({ item_id: "domain_enhance_charm", quantity: charms });
	mem.write([
		{ userId, collection: "player_profiles", key: "main", value: profile, version: "*" },
		{ userId, collection: "player_heroes", key: "states", value: heroes, version: "*" },
		{ userId, collection: "player_inventory", key: "items", value: { items }, version: "*" },
	]);
}

// 4a. Feature locked below Lv.70
setPlayerState({ userLevel: 69, heroLevel: 69 });
const lockedState = JSON.parse(context.rpcGetHeroDomainState(ctx, fakeLogger, fakeNk, "{}"));
assert.equal(lockedState.success, false);
assert.equal(lockedState.code, "FEATURE_LOCKED");

// 4b. Unlocked at Lv.70
setPlayerState({ userLevel: 70, heroLevel: 70, gold: 500000, stones: 200, charms: 5 });
const openState = JSON.parse(context.rpcGetHeroDomainState(ctx, fakeLogger, fakeNk, "{}"));
assert.equal(openState.success, true);
assert.equal(openState.domain_stone_count, 200);
assert.equal(openState.domain_charm_count, 5);
assert.equal(openState.heroes.hero_2.level, 0);
assert.equal(openState.heroes.hero_2.next_quote.stone_cost, 4);
assert.equal(openState.heroes.hero_2.next_quote.base_rate_pct, 100);

// 4c. Hero below Lv.70 rejected on upgrade
const lowHeroRes = JSON.parse(
	context.rpcAttemptHeroDomainUpgrade(
		ctx,
		fakeLogger,
		fakeNk,
		JSON.stringify({ hero_id: "hero_1", use_charm: false, client_mutation_id: "m_low_hero" })
	)
);
assert.equal(lowHeroRes.success, false);
assert.equal(lowHeroRes.code, "HERO_LEVEL_TOO_LOW");

// 4d. Upgrade Lv.0 -> Lv.1 succeeds (base 100%)
leaderboardWrites = 0;
randomValue = 0.05;
const up1 = JSON.parse(
	context.rpcAttemptHeroDomainUpgrade(
		ctx,
		fakeLogger,
		fakeNk,
		JSON.stringify({ hero_id: "hero_2", use_charm: false, client_mutation_id: "mut_lv1" })
	)
);
assert.equal(up1.success, true);
assert.equal(up1.replayed, false);
assert.equal(up1.upgraded, true);
assert.equal(up1.level, 1);
assert.equal(up1.tier, 1);
assert.equal(up1.radius_px, 250);
assert.equal(up1.domain_amp_pct, 2);
assert.equal(up1.domain_stone_count, 196);
assert.equal(up1.gold, 480000);
assert.equal(leaderboardWrites, 1, "leaderboard written once on success");

// 4e. Idempotency replay & conflict
const up1Replay = JSON.parse(
	context.rpcAttemptHeroDomainUpgrade(
		ctx,
		fakeLogger,
		fakeNk,
		JSON.stringify({ hero_id: "hero_2", use_charm: false, client_mutation_id: "mut_lv1" })
	)
);
assert.equal(up1Replay.success, true);
assert.equal(up1Replay.replayed, true);
assert.equal(up1Replay.level, 1);
assert.equal(up1Replay.domain_stone_count, 196);
assert.equal(leaderboardWrites, 1, "replay must not write leaderboard");

const up1Conflict = JSON.parse(
	context.rpcAttemptHeroDomainUpgrade(
		ctx,
		fakeLogger,
		fakeNk,
		JSON.stringify({ hero_id: "hero_2", use_charm: true, client_mutation_id: "mut_lv1" })
	)
);
assert.equal(up1Conflict.success, false);
assert.equal(up1Conflict.code, "REQUEST_CONFLICT");

// 4f. Fail at Lv.29 -> 30 with charm: pity doubles from 7.5% to 15% (charm = 22.5%), leaderboard NOT written
setPlayerState({
	userLevel: 85,
	heroLevel: 85,
	gold: 2000000,
	stones: 400,
	charms: 3,
	domainEntry: { level: 29, fail_count: 0, attempts: 40 },
});
leaderboardWrites = 0;
randomValue = 0.99; // 99 >= 11.25% -> fail
const fail30 = JSON.parse(
	context.rpcAttemptHeroDomainUpgrade(
		ctx,
		fakeLogger,
		fakeNk,
		JSON.stringify({ hero_id: "hero_2", use_charm: true, client_mutation_id: "mut_lv30_fail" })
	)
);
assert.equal(fail30.success, true);
assert.equal(fail30.upgraded, false);
assert.equal(fail30.rolled_rate_pct, 11.25);
assert.equal(fail30.level, 29);
assert.equal(fail30.fail_count, 1);
assert.equal(fail30.domain_stone_count, 223); // 400 - 177
assert.equal(fail30.domain_charm_count, 2); // charm consumed on fail
assert.equal(fail30.next_quote.accumulated_rate_pct, 15);
assert.equal(fail30.next_quote.charm_rate_pct, 22.5);
assert.equal(leaderboardWrites, 0, "leaderboard MUST NOT write when upgrade fails");

// Retry Lv.30 and succeed
randomValue = 0.1; // 10 < 15 -> pass
const pass30 = JSON.parse(
	context.rpcAttemptHeroDomainUpgrade(
		ctx,
		fakeLogger,
		fakeNk,
		JSON.stringify({ hero_id: "hero_2", use_charm: false, client_mutation_id: "mut_lv30_pass" })
	)
);
assert.equal(pass30.success, true);
assert.equal(pass30.upgraded, true);
assert.equal(pass30.level, 30);
assert.equal(pass30.fail_count, 0);
assert.equal(pass30.next_quote.maxed, true);
assert.equal(leaderboardWrites, 1);

// ---------------------------------------------------------------------------
// 5. Battle Snapshot, Combat Power & Thiên Đạo Verifier
// ---------------------------------------------------------------------------
const savedProf = mem.read([{ userId, collection: "player_profiles", key: "main" }])[0].value;
assert.equal(JSON.stringify(context.hdBattleSnapshot(fakeNk, userId, savedProf, "hero_2", 69)), "{}");
const snap = context.hdBattleSnapshot(fakeNk, userId, savedProf, "hero_2", 85);
assert.equal(snap.level, 30);
assert.equal(snap.tier, 3);
assert.equal(snap.radius_px, 450);
assert.equal(snap.domain_amp_pct, 100);
assert.equal(snap.element, "fire");

// Effective Domain Amp (Affinity Resonance divisor = 500, cap = 400)
assert.equal(context.hdComputeEffectiveDomainAmp(100, 0), 100);
assert.equal(context.hdComputeEffectiveDomainAmp(100, 100), 120);
assert.equal(context.hdComputeEffectiveDomainAmp(48, 150), 62.4);
assert.equal(context.hdComputeEffectiveDomainAmp(100, 400), 180);
assert.equal(context.hdComputeEffectiveDomainAmp(100, 600), 180);
assert.equal(context.hdComputeEffectiveDomainAmp(0, 200), 0);
const profWithAffinity = { ...savedProf, element_affinities: { fire: 150 } };
const snapAff = context.hdBattleSnapshot(fakeNk, userId, profWithAffinity, "hero_2", 85);
assert.equal(snapAff.domain_amp_pct, 100);
assert.equal(snapAff.element_affinity, 150);
assert.equal(snapAff.effective_domain_amp_pct, 130);

// Combat Power breakdown includes domain
const cp = context.calculateCombatPower(
	savedProf,
	[{ hero_id: "hero_2", owned: true, level: 85 }],
	[],
	[
		{
			id: "hero_2",
			element: "fire",
			auto_basic_attack: true,
			attributes: {
				hp: 2000,
				atk: 200,
				def: 40,
				move_speed: 190,
				attack_speed: 110,
				attack_range: 360,
				crit_rate: 0.1,
				crit_damage: 1.5,
			},
			level_up_stats: { hp: 100, atk: 12, def: 3 },
			balance_x: [{ from_level: 1, to_level: 99, multiplier: 1 }],
			starting_skills: ["hero_2_skill_1"],
		},
	],
	[],
	{ ...progressionJson, hero_domains: normBundle },
	[]
);
assert.equal(cp.configured, true);
assert.ok(cp.heroes.length === 1 && cp.heroes[0].breakdown.domain > 0, `expected domain CP > 0, got ${JSON.stringify(cp)}`);

// Thiên Đạo reward validation & envelope verifier with active domain
assert.equal(context.thienDaoChallengeRewardsValid(thienDaoJson.challenge_rewards), true);

const tdRates = Object.fromEntries(["hp", "atk", "def"].map((k) => [k, Array(49).fill(0.02)]));
const tdFight = {
	server_elapsed_ms: 10000,
	snapshot: {
		hero_definition: { formula_version: 2, combat_rates: tdRates, element: "fire" },
		arena_build: {
			attributes: { hp: 5000, atk: 500, def: 50, attack_speed: 120, crit_damage: 1.5 },
			combat_level: 20,
			draft_catalog: [],
			domain_snapshot: snap,
		},
		boss_attributes: { hp: 5000000, def: 20 },
		shared_max_hp: 50000000,
		boss_combat: { arena_duration_seconds: 10 },
	},
};
const tdReport = {
	schema_version: 4,
	result: "timeout",
	elapsed_ms: 10000,
	claimed_damage: 12000,
	boss_hp_end: 5000000 - 12000,
	player_hp_end: 5000,
	player_picks: [],
	damage_buckets: [[0, 5, 18, 12000]],
	hero_casts: [],
	talisman_casts: [],
	basic_attacks: 5,
};
const tdVerify = context.verifyThienDaoEnvelopeReport(tdFight, tdReport);
assert.equal(tdVerify.verdict, "accepted", JSON.stringify(tdVerify));

console.log(
	JSON.stringify(
		{
			test: "C318 Hero Domain Server Unit & Integration Suite",
			checks: "seed+pity+rpc+idempotency+leaderboard_guard+combat_power+thien_dao",
			domain_cp_sample: cp.heroes[0].breakdown.domain,
			status: "PASS",
		},
		null,
		2
	)
);
