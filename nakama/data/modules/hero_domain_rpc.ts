// C318: Hệ Thống Lĩnh Vực (Hero Domain System) — Authoritative Config, Pity Persistence, Upgrade RPC & Battle Snapshot.

interface HeroDomainConfigRow {
	unlock_user_level: number;
	unlock_hero_level: number;
	max_level: number;
	stone_item_id: string;
	charm_item_id: string;
	charm_multiplier: number;
	pulse_interval_sec: number;
	version: number;
}

interface HeroDomainLevelRow {
	level: number;
	tier: number;
	stone_cost: number;
	gold_cost: number;
	base_rate_pct: number;
	pity_step_pct: number;
	radius_px: number;
	domain_amp_pct: number;
}

interface HeroDomainKitRow {
	hero_id: string;
	domain_id: string;
	display_name: string;
	element: string;
	description: string;
	self_stats: {
		min_lv1: Record<string, number>;
		max_lv30: Record<string, number>;
	};
	tier_effects: Record<string, Record<string, unknown>>;
}

interface HeroDomainBundle {
	schema_version?: number;
	config: HeroDomainConfigRow;
	levels: HeroDomainLevelRow[];
	kits: HeroDomainKitRow[];
}

interface HeroDomainProgressEntry {
	level: number;
	fail_count: number;
	attempts: number;
}

const HD_ALLOWED_SELF_STATS = [
	"hp",
	"atk",
	"def",
	"hp_pct",
	"atk_pct",
	"def_pct",
	"move_speed",
	"move_speed_pct",
	"attack_speed",
	"crit_rate",
	"crit_damage",
	"dodge_rate",
	"cooldown_reduction_pct",
	"regen_percent_per_10s",
	"element_resist_pct",
	"defense_ignore_pct",
	"persistent_damage_reduction",
];

const HD_ALLOWED_ELEMENTS = ["water", "fire", "earth", "wood", "metal"];
const HD_AFFINITY_AMP_DIVISOR = 500;
const HD_AFFINITY_AMP_CAP = 400;

function hdObj(value: unknown): Record<string, unknown> {
	if (typeof parseJsonb === "function") value = parseJsonb(value);
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch (_) {
			return {};
		}
	}
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function hdArr(value: unknown): unknown[] {
	if (typeof parseJsonb === "function") value = parseJsonb(value);
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch (_) {
			return [];
		}
	}
	return Array.isArray(value) ? value : [];
}

function hdNum(value: unknown, fallback: number = 0): number {
	const n = Number(value);
	return value === undefined || value === null || !Number.isFinite(n) ? fallback : n;
}

function hdRound4(value: number): number {
	return Math.round(value * 10000) / 10000;
}

function hdElementAffinity(profile: Record<string, unknown>, element: string): number {
	const key = String(element || "").trim().toLowerCase();
	if (!key) return 0;
	const affinities = hdObj(profile.element_affinities);
	const raw = hdNum(affinities[key], 0);
	return Math.max(0, Math.min(HD_AFFINITY_AMP_CAP, raw));
}

function hdComputeEffectiveDomainAmp(baseAmpPct: number, elementAffinity: number): number {
	const base = Math.max(0, hdNum(baseAmpPct, 0));
	if (base <= 0) return 0;
	const aff = Math.max(0, Math.min(HD_AFFINITY_AMP_CAP, hdNum(elementAffinity, 0)));
	return hdRound4(base * (1 + aff / HD_AFFINITY_AMP_DIVISOR));
}

function hdFail(code: string, message: string, extra?: Record<string, unknown>): string {
	return JSON.stringify(Object.assign({ success: false, code, message }, extra || {}));
}

function hdSqlLiteral(value: string): string {
	return "'" + String(value).replace(/'/g, "''") + "'";
}

function createHeroDomainTables(nk: nkruntime.Nakama): void {
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_hero_domain_config (
			id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
			unlock_user_level INT NOT NULL DEFAULT 70 CHECK (unlock_user_level BETWEEN 1 AND 500),
			unlock_hero_level INT NOT NULL DEFAULT 70 CHECK (unlock_hero_level BETWEEN 1 AND 500),
			max_level INT NOT NULL DEFAULT 30 CHECK (max_level BETWEEN 1 AND 100),
			stone_item_id TEXT NOT NULL DEFAULT 'domain_stone',
			charm_item_id TEXT NOT NULL DEFAULT 'domain_enhance_charm',
			charm_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5 CHECK (charm_multiplier >= 1.0 AND charm_multiplier <= 10.0),
			pulse_interval_sec DOUBLE PRECISION NOT NULL DEFAULT 1.5 CHECK (pulse_interval_sec >= 0.2 AND pulse_interval_sec <= 10.0),
			version INT NOT NULL DEFAULT 1,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_hero_domain_levels (
			level INT PRIMARY KEY CHECK (level BETWEEN 1 AND 100),
			tier INT NOT NULL CHECK (tier BETWEEN 1 AND 3),
			stone_cost INT NOT NULL CHECK (stone_cost >= 0),
			gold_cost BIGINT NOT NULL CHECK (gold_cost >= 0),
			base_rate_pct DOUBLE PRECISION NOT NULL CHECK (base_rate_pct > 0 AND base_rate_pct <= 100),
			pity_step_pct DOUBLE PRECISION NOT NULL CHECK (pity_step_pct >= 0 AND pity_step_pct <= 100),
			radius_px INT NOT NULL CHECK (radius_px >= 50 AND radius_px <= 2000),
			domain_amp_pct DOUBLE PRECISION NOT NULL CHECK (domain_amp_pct >= 0 AND domain_amp_pct <= 1000),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_hero_domain_kits (
			hero_id TEXT PRIMARY KEY,
			domain_id TEXT NOT NULL,
			display_name TEXT NOT NULL,
			element TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			self_stats JSONB NOT NULL DEFAULT '{}'::jsonb,
			tier_effects JSONB NOT NULL DEFAULT '{}'::jsonb,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS player_hero_domains (
			user_id TEXT NOT NULL,
			hero_id TEXT NOT NULL,
			level INT NOT NULL DEFAULT 0 CHECK (level BETWEEN 0 AND 100),
			fail_count INT NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
			attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
			unlocked_at TIMESTAMPTZ,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, hero_id)
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS player_hero_domain_mutations (
			user_id TEXT NOT NULL,
			client_mutation_id TEXT NOT NULL,
			response JSONB NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, client_mutation_id)
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS hero_domain_admin_audit (
			id BIGSERIAL PRIMARY KEY,
			actor TEXT NOT NULL,
			action TEXT NOT NULL,
			revision TEXT NOT NULL DEFAULT '',
			details JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
}

function hdValidateBundle(input: unknown): string {
	const root = hdObj(input);
	const cfg = hdObj(root.config);
	const unlockUser = Number(cfg.unlock_user_level);
	const unlockHero = Number(cfg.unlock_hero_level);
	const maxLevel = Number(cfg.max_level);
	const stoneId = typeof cfg.stone_item_id === "string" ? cfg.stone_item_id.trim() : "";
	const charmId = typeof cfg.charm_item_id === "string" ? cfg.charm_item_id.trim() : "";
	const charmMult = Number(cfg.charm_multiplier);
	const pulseSec = Number(cfg.pulse_interval_sec);

	if (!Number.isInteger(unlockUser) || unlockUser < 1 || unlockUser > 500) {
		return "unlock_user_level phải là số nguyên trong khoảng 1..500";
	}
	if (!Number.isInteger(unlockHero) || unlockHero < 1 || unlockHero > 500) {
		return "unlock_hero_level phải là số nguyên trong khoảng 1..500";
	}
	if (!Number.isInteger(maxLevel) || maxLevel !== 30) {
		return "max_level của Lĩnh Vực phải bằng 30";
	}
	if (!stoneId || !charmId || stoneId === charmId) {
		return "Mã vật phẩm Ý Cảnh Chi Thạch / Ý Cảnh Phù không hợp lệ";
	}
	if (!Number.isFinite(charmMult) || charmMult < 1.0 || charmMult > 10.0) {
		return "charm_multiplier phải nằm trong khoảng 1.0..10.0";
	}
	if (!Number.isFinite(pulseSec) || pulseSec < 0.2 || pulseSec > 10.0) {
		return "pulse_interval_sec phải nằm trong khoảng 0.2..10.0";
	}

	const levels = root.levels;
	if (!Array.isArray(levels) || levels.length !== maxLevel) {
		return "Bảng cấp độ Lĩnh Vực phải có đủ 30 cấp";
	}
	const seenLevels: Record<number, boolean> = {};
	for (let i = 0; i < levels.length; i++) {
		const row = hdObj(levels[i]);
		const lvl = Number(row.level);
		const tier = Number(row.tier);
		const stoneCost = Number(row.stone_cost);
		const goldCost = Number(row.gold_cost);
		const baseRate = Number(row.base_rate_pct);
		const pityStep = Number(row.pity_step_pct);
		const radius = Number(row.radius_px);
		const amp = Number(row.domain_amp_pct);
		if (!Number.isInteger(lvl) || lvl < 1 || lvl > maxLevel || seenLevels[lvl]) {
			return `Cấp độ Lĩnh Vực không hợp lệ hoặc trùng tại vị trí ${i}`;
		}
		seenLevels[lvl] = true;
		const expectedTier = lvl <= 10 ? 1 : lvl <= 20 ? 2 : 3;
		if (tier !== expectedTier) {
			return `Cấp ${lvl} phải thuộc tầng ${expectedTier}`;
		}
		if (!Number.isInteger(stoneCost) || stoneCost < 0 || !Number.isInteger(goldCost) || goldCost < 0) {
			return `Chi phí đá/vàng cấp ${lvl} không hợp lệ`;
		}
		if (!Number.isFinite(baseRate) || baseRate <= 0 || baseRate > 100) {
			return `base_rate_pct cấp ${lvl} phải trong (0, 100]`;
		}
		if (!Number.isFinite(pityStep) || pityStep < 0 || pityStep > 100) {
			return `pity_step_pct cấp ${lvl} phải trong [0, 100]`;
		}
		if (!Number.isInteger(radius) || radius < 50 || radius > 2000) {
			return `radius_px cấp ${lvl} phải trong 50..2000`;
		}
		if (!Number.isFinite(amp) || amp < 0 || amp > 1000) {
			return `domain_amp_pct cấp ${lvl} không hợp lệ`;
		}
	}
	for (let lvl = 1; lvl <= maxLevel; lvl++) {
		if (!seenLevels[lvl]) return `Thiếu cấu hình cấp ${lvl}`;
	}

	const kits = root.kits;
	if (!Array.isArray(kits) || kits.length < 1) {
		return "Danh sách bộ kỹ năng Lĩnh Vực (kits) không hợp lệ";
	}
	const seenHeroes: Record<string, boolean> = {};
	for (const rawKit of kits) {
		const kit = hdObj(rawKit);
		const heroId = typeof kit.hero_id === "string" ? kit.hero_id.trim() : "";
		const domainId = typeof kit.domain_id === "string" ? kit.domain_id.trim() : "";
		const displayName = typeof kit.display_name === "string" ? kit.display_name.trim() : "";
		const element = typeof kit.element === "string" ? kit.element.trim().toLowerCase() : "";
		if (!heroId || seenHeroes[heroId] || !domainId || !displayName || HD_ALLOWED_ELEMENTS.indexOf(element) < 0) {
			return `Cấu hình kit Hero Lĩnh Vực không hợp lệ (${heroId || "?"})`;
		}
		seenHeroes[heroId] = true;
		const selfStats = hdObj(kit.self_stats);
		const minLv1 = hdObj(selfStats.min_lv1);
		const maxLv30 = hdObj(selfStats.max_lv30);
		if (!Object.keys(minLv1).length || !Object.keys(maxLv30).length) {
			return `Kit ${heroId} thiếu self_stats min_lv1/max_lv30`;
		}
		for (const k of Object.keys(minLv1).concat(Object.keys(maxLv30))) {
			if (HD_ALLOWED_SELF_STATS.indexOf(k) < 0) {
				return `Stat '${k}' trong kit ${heroId} không thuộc whitelist`;
			}
			if (!Number.isFinite(Number(minLv1[k] ?? 0)) || !Number.isFinite(Number(maxLv30[k] ?? 0))) {
				return `Giá trị stat '${k}' trong kit ${heroId} không hợp lệ`;
			}
		}
		const tierEffects = hdObj(kit.tier_effects);
		if (!hdObj(tierEffects.tier_1) || !Object.keys(hdObj(tierEffects.tier_1)).length ||
			!Object.keys(hdObj(tierEffects.tier_2)).length ||
			!Object.keys(hdObj(tierEffects.tier_3)).length) {
			return `Kit ${heroId} phải có đủ tier_1, tier_2, tier_3`;
		}
	}
	return "";
}

function hdNormalizeBundle(input: unknown): HeroDomainBundle {
	const root = hdObj(input);
	const cfg = hdObj(root.config);
	const levels: HeroDomainLevelRow[] = hdArr(root.levels)
		.map((raw) => {
			const r = hdObj(raw);
			const lvl = Math.max(1, Math.floor(hdNum(r.level, 1)));
			return {
				level: lvl,
				tier: lvl <= 10 ? 1 : lvl <= 20 ? 2 : 3,
				stone_cost: Math.max(0, Math.floor(hdNum(r.stone_cost, lvl * 4))),
				gold_cost: Math.max(0, Math.floor(hdNum(r.gold_cost, 0))),
				base_rate_pct: hdRound4(hdNum(r.base_rate_pct, 100)),
				pity_step_pct: hdRound4(hdNum(r.pity_step_pct, hdNum(r.base_rate_pct, 100))),
				radius_px: Math.max(50, Math.floor(hdNum(r.radius_px, 320))),
				domain_amp_pct: hdRound4(hdNum(r.domain_amp_pct, lvl * 3)),
			};
		})
		.sort((a, b) => a.level - b.level);

	const kits: HeroDomainKitRow[] = hdArr(root.kits)
		.map((raw) => {
			const k = hdObj(raw);
			const self = hdObj(k.self_stats);
			const minMap: Record<string, number> = {};
			const maxMap: Record<string, number> = {};
			for (const statKey of Object.keys(hdObj(self.min_lv1))) {
				minMap[statKey] = hdRound4(hdNum(hdObj(self.min_lv1)[statKey], 0));
			}
			for (const statKey of Object.keys(hdObj(self.max_lv30))) {
				maxMap[statKey] = hdRound4(hdNum(hdObj(self.max_lv30)[statKey], 0));
			}
			return {
				hero_id: String(k.hero_id || "").trim(),
				domain_id: String(k.domain_id || "").trim(),
				display_name: String(k.display_name || "").trim(),
				element: String(k.element || "").trim().toLowerCase(),
				description: String(k.description || ""),
				self_stats: { min_lv1: minMap, max_lv30: maxMap },
				tier_effects: hdObj(k.tier_effects) as Record<string, Record<string, unknown>>,
			};
		})
		.sort((a, b) => a.hero_id.localeCompare(b.hero_id));

	return {
		schema_version: 1,
		config: {
			unlock_user_level: Math.max(1, Math.floor(hdNum(cfg.unlock_user_level, 70))),
			unlock_hero_level: Math.max(1, Math.floor(hdNum(cfg.unlock_hero_level, 70))),
			max_level: 30,
			stone_item_id: String(cfg.stone_item_id || "domain_stone").trim(),
			charm_item_id: String(cfg.charm_item_id || "domain_enhance_charm").trim(),
			charm_multiplier: hdRound4(Math.max(1.0, hdNum(cfg.charm_multiplier, 1.5))),
			pulse_interval_sec: hdRound4(Math.max(0.2, hdNum(cfg.pulse_interval_sec, 1.5))),
			version: Math.max(1, Math.floor(hdNum(cfg.version, 1))),
		},
		levels,
		kits,
	};
}

function hdReadBundle(nk: nkruntime.Nakama): HeroDomainBundle | null {
	const cat = (nk as unknown as { __c277Catalog?: C277StaticCatalog }).__c277Catalog;
	if (cat && cat.heroDomainBundle !== undefined) {
		return cat.heroDomainBundle as unknown as HeroDomainBundle | null;
	}
	const cacheAndReturn = (b: HeroDomainBundle | null): HeroDomainBundle | null => {
		if (cat) cat.heroDomainBundle = b as unknown as Record<string, unknown>;
		return b;
	};
	try {
		const tblRows = nk.sqlQuery(
			"SELECT to_regclass('game_hero_domain_config') AS cfg, to_regclass('game_hero_domain_levels') AS lvl, to_regclass('game_hero_domain_kits') AS kit",
			[]
		);
		if (tblRows.length && tblRows[0].cfg && tblRows[0].lvl && tblRows[0].kit) {
			const cfgRows = nk.sqlQuery(
				"SELECT unlock_user_level, unlock_hero_level, max_level, stone_item_id, charm_item_id, charm_multiplier, pulse_interval_sec, version FROM game_hero_domain_config WHERE id = 'default'",
				[]
			);
			const lvlRows = nk.sqlQuery(
				"SELECT level, tier, stone_cost, gold_cost::text AS gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct FROM game_hero_domain_levels ORDER BY level ASC",
				[]
			);
			const kitRows = nk.sqlQuery(
				"SELECT hero_id, domain_id, display_name, element, description, self_stats, tier_effects FROM game_hero_domain_kits ORDER BY hero_id ASC",
				[]
			);
			if (cfgRows.length && lvlRows.length && kitRows.length) {
				const c = cfgRows[0];
				const bundle = hdNormalizeBundle({
					schema_version: 1,
					config: {
						unlock_user_level: Number(c.unlock_user_level),
						unlock_hero_level: Number(c.unlock_hero_level),
						max_level: Number(c.max_level),
						stone_item_id: String(c.stone_item_id),
						charm_item_id: String(c.charm_item_id),
						charm_multiplier: Number(c.charm_multiplier),
						pulse_interval_sec: Number(c.pulse_interval_sec),
						version: Number(c.version),
					},
					levels: lvlRows.map((r) => ({
						level: Number(r.level),
						tier: Number(r.tier),
						stone_cost: Number(r.stone_cost),
						gold_cost: Number(r.gold_cost),
						base_rate_pct: Number(r.base_rate_pct),
						pity_step_pct: Number(r.pity_step_pct),
						radius_px: Number(r.radius_px),
						domain_amp_pct: Number(r.domain_amp_pct),
					})),
					kits: kitRows.map((k) => ({
						hero_id: String(k.hero_id),
						domain_id: String(k.domain_id),
						display_name: String(k.display_name),
						element: String(k.element),
						description: String(k.description || ""),
						self_stats: hdObj(k.self_stats),
						tier_effects: hdObj(k.tier_effects),
					})),
				});
				if (!hdValidateBundle(bundle)) return cacheAndReturn(bundle);
			}
		}
	} catch (_) {
		// Fall through to progression fallback
	}
	try {
		const rows = nk.sqlQuery("SELECT value FROM game_config WHERE key = 'progression'", []);
		if (rows.length) {
			const prog = hdObj(rows[0].value);
			if (prog.hero_domains && typeof prog.hero_domains === "object") {
				const b = hdNormalizeBundle(prog.hero_domains);
				if (!hdValidateBundle(b)) return cacheAndReturn(b);
			}
		}
	} catch (_) {
		// Ignore missing progression key
	}
	return cacheAndReturn(null);
}

function hdOverlayProgression(nk: nkruntime.Nakama, progression: Record<string, unknown>): Record<string, unknown> {
	const bundle = hdReadBundle(nk);
	if (bundle && !hdValidateBundle(bundle)) {
		progression.hero_domains = bundle;
	}
	return progression;
}

function hdComputeEffectiveRate(
	baseRatePct: number,
	pityStepPct: number,
	failCount: number,
	useCharm: boolean,
	charmMultiplier: number
): { accumulated_rate_pct: number; effective_rate_pct: number } {
	const base = Math.max(0, hdNum(baseRatePct, 100));
	const step = Math.max(0, hdNum(pityStepPct, base));
	const accumulated = Math.min(100.0, hdRound4(base + Math.max(0, failCount) * step));
	const mult = useCharm ? Math.max(1.0, hdNum(charmMultiplier, 1.5)) : 1.0;
	const effective = Math.min(100.0, hdRound4(accumulated * mult));
	return { accumulated_rate_pct: accumulated, effective_rate_pct: effective };
}

function hdComputeSelfStats(bundle: HeroDomainBundle, heroId: string, level: number): Record<string, number> {
	const lvl = Math.floor(hdNum(level, 0));
	if (lvl <= 0) return {};
	const kit = bundle.kits.find((k) => k.hero_id === heroId);
	if (!kit) return {};
	const maxLvl = Math.max(2, bundle.config.max_level);
	const clamped = Math.max(1, Math.min(maxLvl, lvl));
	const t = (clamped - 1) / (maxLvl - 1);
	const minMap = kit.self_stats.min_lv1 || {};
	const maxMap = kit.self_stats.max_lv30 || {};
	const out: Record<string, number> = {};
	const keys = Array.from(new Set(Object.keys(minMap).concat(Object.keys(maxMap))));
	for (const k of keys) {
		const lo = hdNum(minMap[k], 0);
		const hi = hdNum(maxMap[k], lo);
		const val = hdRound4(lo + (hi - lo) * t);
		if (val !== 0) out[k] = val;
	}
	return out;
}

function hdApplyStatsToAttributes(
	attributes: Record<string, unknown>,
	domainStats: Record<string, unknown>,
	elementCfg?: Record<string, unknown>,
	cpCfg?: Record<string, unknown>
): Record<string, unknown> {
	const result: Record<string, unknown> = Object.assign({}, attributes);
	const stats = hdObj(domainStats);
	if (!Object.keys(stats).length) return result;

	for (const flatKey of ["hp", "atk", "def", "move_speed", "attack_speed"]) {
		const v = hdNum(stats[flatKey], 0);
		if (v !== 0) result[flatKey] = hdNum(result[flatKey], 0) + v;
	}
	const hpPct = Math.max(0, hdNum(stats.hp_pct, 0));
	if (hpPct > 0) result.hp = hdNum(result.hp, 0) * (1 + hpPct * 0.01);
	const atkPct = Math.max(0, hdNum(stats.atk_pct, 0));
	if (atkPct > 0) result.atk = hdNum(result.atk, 0) * (1 + atkPct * 0.01);
	const defPct = Math.max(0, hdNum(stats.def_pct, 0));
	if (defPct > 0) result.def = hdNum(result.def, 0) * (1 + defPct * 0.01);
	const movePct = Math.max(0, hdNum(stats.move_speed_pct, 0));
	if (movePct > 0) result.move_speed = hdNum(result.move_speed, 0) * (1 + movePct * 0.01);

	const critRate = hdNum(stats.crit_rate, 0);
	if (critRate !== 0) result.crit_rate = Math.max(0, Math.min(1.0, hdNum(result.crit_rate, 0) + critRate));
	const critDmg = hdNum(stats.crit_damage, 0);
	if (critDmg !== 0) {
		const cap = hdNum(cpCfg && cpCfg.crit_damage_cap, 10.0);
		result.crit_damage = Math.max(1.0, Math.min(cap, hdNum(result.crit_damage, 1.0) + critDmg));
	}
	const dodge = hdNum(stats.dodge_rate, 0);
	if (dodge !== 0) {
		const dodgeCap = hdNum(cpCfg && cpCfg.dodge_cap, 0.6);
		result.dodge_rate = Math.max(0, Math.min(dodgeCap, hdNum(result.dodge_rate, 0) + dodge));
	}
	const cdr = hdNum(stats.cooldown_reduction_pct, 0);
	if (cdr > 0) {
		const floor = hdNum(cpCfg && cpCfg.cooldown_multiplier_floor, 0.35);
		result.skill_cooldown_mul = Math.max(floor, hdNum(result.skill_cooldown_mul, 1.0) * (1 - cdr * 0.01));
	}
	const regen = hdNum(stats.regen_percent_per_10s, 0);
	if (regen > 0) {
		const regenCap = hdNum(cpCfg && cpCfg.regen_cap, 0.1);
		result.regen_percent_per_10s = Math.max(0, Math.min(regenCap, hdNum(result.regen_percent_per_10s, 0) + regen));
	}
	const elemRes = hdNum(stats.element_resist_pct, 0);
	if (elemRes > 0) {
		const resistCap = hdNum(elementCfg && elementCfg.talisman_resistance_cap_pct, 75.0);
		result.element_resist_pct = Math.max(0, Math.min(resistCap, hdNum(result.element_resist_pct, 0) + elemRes));
	}
	const defIgnore = hdNum(stats.defense_ignore_pct, 0);
	if (defIgnore > 0) {
		result.defense_ignore_pct = Math.max(0, Math.min(0.95, hdNum(result.defense_ignore_pct, 0) + defIgnore));
	}
	const pdr = hdNum(stats.persistent_damage_reduction, 0);
	if (pdr > 0) {
		const existingPdr = hdNum(result.persistent_damage_reduction, 0);
		result.persistent_damage_reduction = Math.max(0, Math.min(0.95, 1.0 - (1.0 - existingPdr) * (1.0 - Math.min(0.95, pdr))));
	}
	return result;
}

function hdReadProfileProgress(profile: Record<string, unknown>): Record<string, HeroDomainProgressEntry> {
	const container = hdObj(profile.hero_domains);
	const rawHeroes = hdObj(container.heroes);
	const out: Record<string, HeroDomainProgressEntry> = {};
	for (const heroId of Object.keys(rawHeroes)) {
		const rec = hdObj(rawHeroes[heroId]);
		out[heroId] = {
			level: Math.max(0, Math.min(30, Math.floor(hdNum(rec.level, 0)))),
			fail_count: Math.max(0, Math.floor(hdNum(rec.fail_count, 0))),
			attempts: Math.max(0, Math.floor(hdNum(rec.attempts, 0))),
		};
	}
	return out;
}

function hdBuildHeroQuote(bundle: HeroDomainBundle, entry: HeroDomainProgressEntry): Record<string, unknown> {
	const currentLevel = entry.level;
	if (currentLevel >= bundle.config.max_level) {
		return {
			maxed: true,
			next_level: null,
			tier: 3,
			stone_cost: 0,
			gold_cost: 0,
			base_rate_pct: 0,
			pity_step_pct: 0,
			accumulated_rate_pct: 0,
			charm_rate_pct: 0,
		};
	}
	const nextLevel = currentLevel + 1;
	const row = bundle.levels.find((l) => l.level === nextLevel) || bundle.levels[nextLevel - 1];
	const rates = hdComputeEffectiveRate(row.base_rate_pct, row.pity_step_pct, entry.fail_count, false, bundle.config.charm_multiplier);
	const charmRates = hdComputeEffectiveRate(row.base_rate_pct, row.pity_step_pct, entry.fail_count, true, bundle.config.charm_multiplier);
	return {
		maxed: false,
		next_level: nextLevel,
		tier: row.tier,
		stone_cost: row.stone_cost,
		gold_cost: row.gold_cost,
		base_rate_pct: row.base_rate_pct,
		pity_step_pct: row.pity_step_pct,
		accumulated_rate_pct: rates.accumulated_rate_pct,
		charm_rate_pct: charmRates.effective_rate_pct,
	};
}

function hdBattleSnapshot(
	nk: nkruntime.Nakama,
	_userId: string,
	profile: Record<string, unknown>,
	heroId: string,
	heroLevel: number
): Record<string, unknown> {
	const bundle = hdReadBundle(nk);
	if (!bundle || hdValidateBundle(bundle)) return {};
	if (hdNum(profile.level, 1) < bundle.config.unlock_user_level) return {};
	if (hdNum(heroLevel, 1) < bundle.config.unlock_hero_level) return {};
	const progress = hdReadProfileProgress(profile);
	const entry = progress[heroId];
	if (!entry || entry.level <= 0) return {};
	const lvlRow = bundle.levels.find((l) => l.level === entry.level);
	const kit = bundle.kits.find((k) => k.hero_id === heroId);
	if (!lvlRow || !kit) return {};
	const affinity = hdElementAffinity(profile, kit.element);
	const t1 = hdObj(hdObj(kit.tier_effects).tier_1);
	const kitPulse = hdNum(t1.pulse_interval_sec, 0);
	const resolvedPulse = kitPulse >= 0.2 && kitPulse <= 10.0 ? kitPulse : bundle.config.pulse_interval_sec;
	return {
		version: bundle.config.version,
		hero_id: heroId,
		domain_id: kit.domain_id,
		display_name: kit.display_name,
		element: kit.element,
		level: entry.level,
		tier: lvlRow.tier,
		radius_px: lvlRow.radius_px,
		domain_amp_pct: lvlRow.domain_amp_pct,
		element_affinity: affinity,
		effective_domain_amp_pct: hdComputeEffectiveDomainAmp(lvlRow.domain_amp_pct, affinity),
		pulse_interval_sec: resolvedPulse,
		self_stats: hdComputeSelfStats(bundle, heroId, entry.level),
		tier_effects: kit.tier_effects,
	};
}

function hdLog(logger: nkruntime.Logger | null | undefined, level: "info" | "warn", payload: Record<string, unknown>): void {
	if (!logger) return;
	const line = JSON.stringify(payload);
	if (level === "warn" && typeof logger.warn === "function") logger.warn(line);
	else if (typeof logger.info === "function") logger.info(line);
}

function hdBuildStateResponse(
	bundle: HeroDomainBundle,
	profile: Record<string, unknown>,
	items: unknown[]
): Record<string, unknown> {
	const progress = hdReadProfileProgress(profile);
	const heroesState: Record<string, unknown> = {};
	for (const kit of bundle.kits) {
		const entry = progress[kit.hero_id] || { level: 0, fail_count: 0, attempts: 0 };
		const lvlRow = entry.level > 0 ? bundle.levels.find((l) => l.level === entry.level) : null;
		const baseAmpPct = lvlRow ? lvlRow.domain_amp_pct : 0;
		const affinity = hdElementAffinity(profile, kit.element);
		heroesState[kit.hero_id] = {
			hero_id: kit.hero_id,
			domain_id: kit.domain_id,
			display_name: kit.display_name,
			element: kit.element,
			level: entry.level,
			tier: lvlRow ? lvlRow.tier : 0,
			radius_px: lvlRow ? lvlRow.radius_px : 0,
			domain_amp_pct: baseAmpPct,
			element_affinity: affinity,
			effective_domain_amp_pct: hdComputeEffectiveDomainAmp(baseAmpPct, affinity),
			fail_count: entry.fail_count,
			attempts: entry.attempts,
			self_stats: hdComputeSelfStats(bundle, kit.hero_id, entry.level),
			next_quote: hdBuildHeroQuote(bundle, entry),
		};
	}
	const stoneCount =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.stone_item_id)
			: 0;
	const charmCount =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.charm_item_id)
			: 0;
	const gold = Math.max(0, Math.floor(hdNum(hdObj(profile.resources).gold, 0)));
	return {
		success: true,
		config_version: bundle.config.version,
		config: bundle.config,
		levels: bundle.levels,
		kits: bundle.kits,
		heroes: heroesState,
		domain_stone_count: stoneCount,
		domain_charm_count: charmCount,
		gold,
	};
}

function rpcGetHeroDomainState(
	ctx: nkruntime.Context,
	logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	_payload: string
): string {
	if (!ctx.userId) return hdFail("AUTH_REQUIRED", "Cần đăng nhập.");
	const bundle = hdReadBundle(nk);
	if (!bundle || hdValidateBundle(bundle)) {
		hdLog(logger, "warn", { event: "hero_domain.config.invalid", rpc: "get_hero_domain_state", user_id: ctx.userId });
		return hdFail("CONFIG_INVALID", "Cấu hình Lĩnh Vực chưa sẵn sàng.");
	}
	const stored = nk.storageRead([
		{ collection: "player_profiles", key: "main", userId: ctx.userId },
		{ collection: "player_inventory", key: "items", userId: ctx.userId },
	]);
	const p = stored.find((r) => r.collection === "player_profiles");
	const inv = stored.find((r) => r.collection === "player_inventory");
	if (!p || !inv) return hdFail("PROFILE_INCOMPLETE", "Chưa tải đủ hồ sơ nhân vật.");
	const profile = hdObj(p.value);
	if (hdNum(profile.level, 1) < bundle.config.unlock_user_level) {
		return hdFail("FEATURE_LOCKED", `Lĩnh Vực mở khóa khi đạt cấp ${bundle.config.unlock_user_level}.`);
	}
	const items = hdArr(hdObj(inv.value).items);
	return JSON.stringify(hdBuildStateResponse(bundle, profile, items));
}

function rpcAttemptHeroDomainUpgrade(
	ctx: nkruntime.Context,
	logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	payload: string
): string {
	if (!ctx.userId) return hdFail("AUTH_REQUIRED", "Cần đăng nhập.");
	let req: Record<string, unknown>;
	try {
		req = hdObj(JSON.parse(payload || "{}"));
	} catch (_) {
		return hdFail("INVALID_REQUEST", "Dữ liệu yêu cầu không hợp lệ.");
	}
	const heroId = typeof req.hero_id === "string" ? req.hero_id.trim() : "";
	const useCharm = req.use_charm === true;
	const mutationId = String(req.client_mutation_id || req.request_id || "").trim();
	if (!heroId || heroId.length > 80 || !mutationId || mutationId.length > 120) {
		return hdFail("INVALID_REQUEST", "Thiếu hero_id hoặc client_mutation_id.");
	}

	const receiptRef = { collection: "player_item_requests", key: "domain:" + mutationId, userId: ctx.userId };
	const context = typeof characterContext === "function" ? characterContext(nk) : null;
	const scopedKey = context ? characterStorageKey(context, receiptRef.key) : receiptRef.key;
	if (!/^[a-zA-Z0-9_:-]{1,120}$/.test(mutationId) || scopedKey.length > 128) {
		return hdFail("INVALID_REQUEST", "Mã yêu cầu Lĩnh Vực không hợp lệ.");
	}
	const replay = (row: nkruntime.StorageObject | undefined): string | null => {
		if (!row) return null;
		const receipt = hdObj(row.value);
		if (receipt.hero_id !== heroId || Boolean(receipt.use_charm) !== useCharm) {
			return hdFail("REQUEST_CONFLICT", "Mã yêu cầu đã được sử dụng cho thao tác khác.");
		}
		return JSON.stringify(Object.assign({}, hdObj(receipt.response), { replayed: true }));
	};
	const prior = replay(nk.storageRead([receiptRef])[0]);
	if (prior) return prior;

	let operation: EconomyProfileCommand | null = null;
	if (
		ctx.env &&
		ctx.env.LOG_ECONOMY_ENABLED === "true" &&
		typeof economyProfileBegin === "function" &&
		typeof economyProfileCommit === "function"
	) {
		try {
			operation = economyProfileBegin(
				ctx,
				nk,
				"attempt_hero_domain_upgrade",
				JSON.stringify({ request_id: mutationId }),
				{ hero_id: heroId, use_charm: useCharm }
			);
			if (operation && operation.prior !== null) {
				return operation.prior;
			}
		} catch (err) {
			hdLog(logger, "warn", {
				event: "hero_domain.economy_begin.failed",
				user_id: ctx.userId,
				hero_id: heroId,
				error: String(err instanceof Error ? err.message : err),
			});
			return hdFail("ECONOMY_UNAVAILABLE", "Hệ thống ghi nhận kinh tế tạm thời gián đoạn.");
		}
	}

	const bundle = hdReadBundle(nk);
	if (!bundle || hdValidateBundle(bundle)) {
		return hdFail("CONFIG_INVALID", "Cấu hình Lĩnh Vực chưa sẵn sàng.");
	}
	const kit = bundle.kits.find((k) => k.hero_id === heroId);
	if (!kit) {
		return hdFail("INVALID_REQUEST", "Tướng này chưa có cấu hình Lĩnh Vực.");
	}

	const stored = nk.storageRead([
		{ collection: "player_profiles", key: "main", userId: ctx.userId },
		{ collection: "player_inventory", key: "items", userId: ctx.userId },
		{ collection: "player_heroes", key: "states", userId: ctx.userId },
	]);
	const p = stored.find((r) => r.collection === "player_profiles");
	const inv = stored.find((r) => r.collection === "player_inventory");
	const heroesRow = stored.find((r) => r.collection === "player_heroes");
	if (!p || !inv || !heroesRow) return hdFail("PROFILE_INCOMPLETE", "Chưa tải đủ hồ sơ nhân vật.");

	const profile = hdObj(p.value);
	if (hdNum(profile.level, 1) < bundle.config.unlock_user_level) {
		return hdFail("FEATURE_LOCKED", `Lĩnh Vực mở khóa ở cấp ${bundle.config.unlock_user_level}.`);
	}

	const heroStates = hdArr(hdObj(heroesRow.value).heroes);
	const heroState = hdObj(heroStates.find((h) => hdObj(h).hero_id === heroId));
	if (heroState.owned !== true) {
		return hdFail("HERO_NOT_OWNED", "Đạo hữu chưa sở hữu Tướng này.");
	}
	const heroLevel = Math.max(1, Math.floor(hdNum(heroState.level, 1)));
	if (heroLevel < bundle.config.unlock_hero_level) {
		return hdFail("HERO_LEVEL_TOO_LOW", `Tướng cần đạt cấp ${bundle.config.unlock_hero_level} để tu luyện Lĩnh Vực.`);
	}

	const progressMap = hdReadProfileProgress(profile);
	const currentEntry: HeroDomainProgressEntry = progressMap[heroId] || { level: 0, fail_count: 0, attempts: 0 };
	if (currentEntry.level >= bundle.config.max_level) {
		return hdFail("MAX_LEVEL_REACHED", "Lĩnh Vực của Tướng này đã đạt cấp tối đa.");
	}

	const targetLevel = currentEntry.level + 1;
	const targetRow = bundle.levels.find((l) => l.level === targetLevel);
	if (!targetRow) {
		return hdFail("CONFIG_INVALID", "Thiếu dữ liệu cấp độ Lĩnh Vực.");
	}

	const invValue = hdObj(inv.value);
	const items = hdArr(invValue.items);
	const stoneCount =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.stone_item_id)
			: 0;
	if (stoneCount < targetRow.stone_cost) {
		return hdFail("INSUFFICIENT_MATERIALS", "Không đủ Ý Cảnh Chi Thạch.");
	}

	const charmCount =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.charm_item_id)
			: 0;
	if (useCharm && charmCount < 1) {
		return hdFail("INSUFFICIENT_CHARM", "Không đủ Ý Cảnh Phù.");
	}

	const resources = hdObj(profile.resources);
	const currentGold = Math.max(0, Math.floor(hdNum(resources.gold, 0)));
	if (currentGold < targetRow.gold_cost) {
		return hdFail("INSUFFICIENT_GOLD", "Không đủ Vàng.");
	}

	if (targetRow.stone_cost > 0) {
		const removedStone =
			typeof talismanRemoveItems === "function"
				? talismanRemoveItems(items, bundle.config.stone_item_id, targetRow.stone_cost)
				: false;
		if (!removedStone) return hdFail("INSUFFICIENT_MATERIALS", "Không đủ Ý Cảnh Chi Thạch.");
	}
	if (useCharm) {
		const removedCharm =
			typeof talismanRemoveItems === "function"
				? talismanRemoveItems(items, bundle.config.charm_item_id, 1)
				: false;
		if (!removedCharm) return hdFail("INSUFFICIENT_CHARM", "Không đủ Ý Cảnh Phù.");
	}
	invValue.items = items;
	resources.gold = currentGold - targetRow.gold_cost;
	profile.resources = resources;

	const rateCalc = hdComputeEffectiveRate(
		targetRow.base_rate_pct,
		targetRow.pity_step_pct,
		currentEntry.fail_count,
		useCharm,
		bundle.config.charm_multiplier
	);
	const rolledSuccess = Math.random() * 100.0 < rateCalc.effective_rate_pct;
	const newLevel = rolledSuccess ? targetLevel : currentEntry.level;
	const newFailCount = rolledSuccess ? 0 : currentEntry.fail_count + 1;
	const newAttempts = currentEntry.attempts + 1;
	const nextEntry: HeroDomainProgressEntry = {
		level: newLevel,
		fail_count: newFailCount,
		attempts: newAttempts,
	};
	progressMap[heroId] = nextEntry;
	profile.hero_domains = {
		version: bundle.config.version,
		heroes: progressMap,
	};

	let combatPower: Record<string, unknown> = hdObj(profile.combat_power);
	if ((rolledSuccess || combatPower.configured !== true) && typeof readCombatPowerCatalog === "function" && typeof readPlayerCombatPower === "function") {
		try {
			const catalog = readCombatPowerCatalog(nk);
			combatPower = readPlayerCombatPower(nk, ctx.userId, profile, catalog);
			profile.combat_power = combatPower;
		} catch (_) {
			// Keep existing combat power if catalog unavailable in isolated test
		}
	}

	const remainingStones =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.stone_item_id)
			: Math.max(0, stoneCount - targetRow.stone_cost);
	const remainingCharms =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.charm_item_id)
			: Math.max(0, charmCount - (useCharm ? 1 : 0));
	const newLevelRow = newLevel > 0 ? bundle.levels.find((l) => l.level === newLevel) : null;
	const responsePayload: Record<string, unknown> = {
		success: true,
		replayed: false,
		hero_id: heroId,
		upgraded: rolledSuccess,
		rolled_rate_pct: rateCalc.effective_rate_pct,
		level: newLevel,
		tier: newLevelRow ? newLevelRow.tier : 0,
		radius_px: newLevelRow ? newLevelRow.radius_px : 0,
		domain_amp_pct: newLevelRow ? newLevelRow.domain_amp_pct : 0,
		fail_count: newFailCount,
		attempts: newAttempts,
		self_stats: hdComputeSelfStats(bundle, heroId, newLevel),
		next_quote: hdBuildHeroQuote(bundle, nextEntry),
		domain_stone_count: remainingStones,
		domain_charm_count: remainingCharms,
		gold: resources.gold,
		combat_power: combatPower,
		client_mutation_id: mutationId,
	};

	let committedResponse: string | null = null;
	try {
		if (operation && typeof economyProfileCommit === "function") {
			committedResponse = economyProfileCommit(ctx, nk, operation, p.version, profile, responsePayload, [
				{
					collection: "player_inventory",
					key: "items",
					expected_version: inv.version,
					value: invValue,
				},
			]);
		} else {
			nk.storageWrite([
				{
					...receiptRef,
					value: { hero_id: heroId, use_charm: useCharm, response: responsePayload },
					version: "*",
					permissionRead: 0,
					permissionWrite: 0,
				},
				{
					collection: "player_inventory",
					key: "items",
					userId: ctx.userId,
					value: invValue,
					version: inv.version,
					permissionRead: 1,
					permissionWrite: 0,
				},
				{
					collection: "player_profiles",
					key: "main",
					userId: ctx.userId,
					value: profile,
					version: p.version,
					permissionRead: 1,
					permissionWrite: 0,
				},
			]);
		}
	} catch (error) {
		const persisted = replay(nk.storageRead([receiptRef])[0]);
		if (persisted) return persisted;
		if (operation && typeof economyProfileError === "function") {
			return economyProfileError(error);
		}
		return hdFail("CONFLICT", "Dữ liệu đã thay đổi. Hãy thử lại.");
	}

	hdLog(logger, "info", {
		event: "hero_domain.upgrade.committed",
		user_id: ctx.userId,
		hero_id: heroId,
		upgraded: rolledSuccess,
		level: newLevel,
		fail_count: newFailCount,
		rolled_rate_pct: rateCalc.effective_rate_pct,
		stone_cost: targetRow.stone_cost,
		gold_cost: targetRow.gold_cost,
		use_charm: useCharm,
		client_mutation_id: mutationId,
	});

	if (rolledSuccess && typeof writePlayerLeaderboardRecords === "function") {
		try {
			writePlayerLeaderboardRecords(nk, ctx.userId, profile, String(profile.display_name || ""), true, 1, combatPower);
		} catch (_) {
			// Best-effort leaderboard update
		}
	}

	return committedResponse || JSON.stringify(responsePayload);
}

function hdSaveBundleToDb(nk: nkruntime.Nakama, bundle: HeroDomainBundle, actor: string): HeroDomainBundle {
	const stmts: string[] = [];
	const nextVersion = bundle.config.version + 1;
	stmts.push(`INSERT INTO game_hero_domain_config (
		id, unlock_user_level, unlock_hero_level, max_level, stone_item_id, charm_item_id, charm_multiplier, pulse_interval_sec, version, updated_at
	) VALUES (
		'default', ${bundle.config.unlock_user_level}, ${bundle.config.unlock_hero_level}, ${bundle.config.max_level},
		${hdSqlLiteral(bundle.config.stone_item_id)}, ${hdSqlLiteral(bundle.config.charm_item_id)},
		${bundle.config.charm_multiplier}, ${bundle.config.pulse_interval_sec}, ${nextVersion}, NOW()
	) ON CONFLICT (id) DO UPDATE SET
		unlock_user_level = EXCLUDED.unlock_user_level,
		unlock_hero_level = EXCLUDED.unlock_hero_level,
		max_level = EXCLUDED.max_level,
		stone_item_id = EXCLUDED.stone_item_id,
		charm_item_id = EXCLUDED.charm_item_id,
		charm_multiplier = EXCLUDED.charm_multiplier,
		pulse_interval_sec = EXCLUDED.pulse_interval_sec,
		version = game_hero_domain_config.version + 1,
		updated_at = NOW()`);

	const lvlNums = bundle.levels.map((l) => l.level).join(",");
	stmts.push(`DELETE FROM game_hero_domain_levels WHERE level NOT IN (${lvlNums})`);
	for (const l of bundle.levels) {
		stmts.push(`INSERT INTO game_hero_domain_levels (
			level, tier, stone_cost, gold_cost, base_rate_pct, pity_step_pct, radius_px, domain_amp_pct, updated_at
		) VALUES (
			${l.level}, ${l.tier}, ${l.stone_cost}, ${l.gold_cost}, ${l.base_rate_pct}, ${l.pity_step_pct}, ${l.radius_px}, ${l.domain_amp_pct}, NOW()
		) ON CONFLICT (level) DO UPDATE SET
			tier = EXCLUDED.tier,
			stone_cost = EXCLUDED.stone_cost,
			gold_cost = EXCLUDED.gold_cost,
			base_rate_pct = EXCLUDED.base_rate_pct,
			pity_step_pct = EXCLUDED.pity_step_pct,
			radius_px = EXCLUDED.radius_px,
			domain_amp_pct = EXCLUDED.domain_amp_pct,
			updated_at = NOW()`);
	}

	const heroIds = bundle.kits.map((k) => hdSqlLiteral(k.hero_id)).join(",");
	stmts.push(`DELETE FROM game_hero_domain_kits WHERE hero_id NOT IN (${heroIds})`);
	for (const k of bundle.kits) {
		stmts.push(`INSERT INTO game_hero_domain_kits (
			hero_id, domain_id, display_name, element, description, self_stats, tier_effects, updated_at
		) VALUES (
			${hdSqlLiteral(k.hero_id)}, ${hdSqlLiteral(k.domain_id)}, ${hdSqlLiteral(k.display_name)},
			${hdSqlLiteral(k.element)}, ${hdSqlLiteral(k.description)},
			${hdSqlLiteral(JSON.stringify(k.self_stats))}::jsonb,
			${hdSqlLiteral(JSON.stringify(k.tier_effects))}::jsonb, NOW()
		) ON CONFLICT (hero_id) DO UPDATE SET
			domain_id = EXCLUDED.domain_id,
			display_name = EXCLUDED.display_name,
			element = EXCLUDED.element,
			description = EXCLUDED.description,
			self_stats = EXCLUDED.self_stats,
			tier_effects = EXCLUDED.tier_effects,
			updated_at = NOW()`);
	}

	stmts.push(`INSERT INTO hero_domain_admin_audit (actor, action, revision, details)
VALUES (${hdSqlLiteral(actor)}, 'save', ${hdSqlLiteral(String(nextVersion))}, ${hdSqlLiteral(JSON.stringify({
		version: nextVersion,
		levels: bundle.levels.length,
		kits: bundle.kits.length,
	}))}::jsonb)`);

	const body = "BEGIN\nPERFORM pg_advisory_xact_lock(318, 1);\n" + stmts.join(";\n") + ";\nEND";
	nk.sqlExec("DO " + hdSqlLiteral(body), []);
	if (typeof c277InvalidateCatalogCache === "function") c277InvalidateCatalogCache();
	return hdReadBundle(nk) || bundle;
}

function rpcAdminHeroDomainGet(
	ctx: nkruntime.Context,
	_logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	_payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	try {
		const bundle = hdReadBundle(nk);
		if (!bundle) {
			return JSON.stringify({
				success: false,
				code: 404,
				message: "Chưa có cấu hình Lĩnh Vực trong DB. Hãy chạy seed hero_domains.",
			});
		}
		return JSON.stringify({ success: true, data: bundle });
	} catch (error) {
		return JSON.stringify({
			success: false,
			code: 500,
			message: String(error instanceof Error ? error.message : error),
		});
	}
}

function rpcAdminHeroDomainSave(
	ctx: nkruntime.Context,
	logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	let raw: unknown;
	try {
		raw = JSON.parse(payload || "{}");
	} catch (_) {
		return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" });
	}
	const rawObj = hdObj(raw);
	const expectedVersion = rawObj.expected_version !== undefined ? Number(rawObj.expected_version) : null;
	if (expectedVersion !== null) {
		const current = hdReadBundle(nk);
		if (current && current.config.version !== expectedVersion) {
			return JSON.stringify({
				success: false,
				code: 409,
				message: `Phiên bản cấu hình đã thay đổi (${current.config.version} != ${expectedVersion}). Hãy tải lại.`,
			});
		}
	}
	const bundleInput = rawObj.bundle !== undefined ? rawObj.bundle : raw;
	const err = hdValidateBundle(bundleInput);
	if (err) {
		hdLog(logger, "warn", { event: "hero_domain.admin.invalid", actor: ctx.userId || "admin", error: err });
		return JSON.stringify({ success: false, code: 422, message: err });
	}
	try {
		const normalized = hdNormalizeBundle(bundleInput);
		const saved = hdSaveBundleToDb(nk, normalized, ctx.userId || "admin");
		hdLog(logger, "info", {
			event: "hero_domain.admin.saved",
			actor: ctx.userId || "admin",
			version: saved.config.version,
		});
		return JSON.stringify({ success: true, data: saved });
	} catch (error) {
		return JSON.stringify({
			success: false,
			code: 500,
			message: String(error instanceof Error ? error.message : error),
		});
	}
}

function rpcAdminHeroDomainAuditList(
	ctx: nkruntime.Context,
	_logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	let limit = 30;
	try {
		const req = hdObj(JSON.parse(payload || "{}"));
		if (Number.isFinite(Number(req.limit))) {
			limit = Math.max(1, Math.min(100, Math.floor(Number(req.limit))));
		}
	} catch (_) {
		// default limit
	}
	try {
		const rows = nk.sqlQuery(
			"SELECT id, actor, action, revision, details, created_at FROM hero_domain_admin_audit ORDER BY id DESC LIMIT $1",
			[limit]
		);
		return JSON.stringify({
			success: true,
			data: rows.map((r) => ({
				id: Number(r.id),
				actor: String(r.actor || ""),
				action: String(r.action || ""),
				revision: String(r.revision || ""),
				details: hdObj(r.details),
				created_at: String(r.created_at || ""),
			})),
		});
	} catch (error) {
		return JSON.stringify({
			success: false,
			code: 500,
			message: String(error instanceof Error ? error.message : error),
		});
	}
}
