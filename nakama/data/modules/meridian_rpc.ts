// C286: Khai Khiếu (Chu Thiên Tinh Đồ) — Rooted Tree, Pity DB persistence & Snapshot Authority.
interface MeridianConfigMaster {
	unlock_level: number;
	material_item_id: string;
	version: number;
}

interface MeridianConstellationRow {
	id: string;
	order: number;
	display_name: string;
	primary_stat: string;
	description: string;
	icon_key: string;
	label_key: string;
	enabled: boolean;
}

interface MeridianNodeRow {
	id: string;
	constellation_id: string;
	parent_id: string | null;
	display_name: string;
	role: "root" | "main" | "branch" | "terminal";
	tier: number;
	cost_tier: number;
	stone_cost: number;
	gold_cost: number;
	base_success_rate: number;
	pity_step: number;
	stats: Record<string, number>;
	pos_x: number;
	pos_y: number;
	order_index: number;
}

interface MeridianBundle {
	schema_version?: number;
	config: MeridianConfigMaster;
	constellations: MeridianConstellationRow[];
	nodes: MeridianNodeRow[];
}

interface MeridianPlayerNodeState {
	unlocked: boolean;
	fail_count: number;
	attempts: number;
	effective_rate: number;
}

const MRD_ALLOWED_ROLES = ["root", "main", "branch", "terminal"];
const MRD_ALLOWED_STATS = [
	"atk",
	"def",
	"hp",
	"spd",
	"attack_speed",
	"move_speed",
	"crit_rate",
	"crit_damage",
	"dodge_rate",
	"cooldown_reduction_pct",
	"regen_percent_per_10s",
	"element_resist_pct",
];

function mrdObj(value: unknown): Record<string, unknown> {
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

function mrdArr(value: unknown): unknown[] {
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

function mrdNum(value: unknown, fallback: number = 0): number {
	const n = Number(value);
	return value === undefined || value === null || !Number.isFinite(n) ? fallback : n;
}

function mrdFail(code: string, message: string, extra?: Record<string, unknown>): string {
	return JSON.stringify(Object.assign({ success: false, code, message }, extra || {}));
}

function mrdSqlLiteral(value: string): string {
	return "'" + String(value).replace(/'/g, "''") + "'";
}

function createMeridianTables(nk: nkruntime.Nakama): void {
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_meridian_config (
			id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
			unlock_level INT NOT NULL DEFAULT 5 CHECK (unlock_level BETWEEN 1 AND 500),
			material_item_id TEXT NOT NULL DEFAULT 'aperture_stone',
			version INT NOT NULL DEFAULT 1,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_meridian_constellations (
			id TEXT PRIMARY KEY,
			display_name TEXT NOT NULL,
			primary_stat TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			icon_key TEXT NOT NULL DEFAULT '',
			label_key TEXT NOT NULL DEFAULT '',
			sort_order INT NOT NULL DEFAULT 1,
			enabled BOOLEAN NOT NULL DEFAULT TRUE,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_meridian_nodes (
			id TEXT PRIMARY KEY,
			constellation_id TEXT NOT NULL,
			parent_id TEXT,
			display_name TEXT NOT NULL,
			role TEXT NOT NULL CHECK (role IN ('root', 'main', 'branch', 'terminal')),
			tier INT NOT NULL DEFAULT 0,
			cost_tier INT NOT NULL DEFAULT 0,
			stone_cost INT NOT NULL DEFAULT 0 CHECK (stone_cost >= 0),
			gold_cost BIGINT NOT NULL DEFAULT 0 CHECK (gold_cost >= 0),
			base_success_rate DOUBLE PRECISION NOT NULL DEFAULT 1.0 CHECK (base_success_rate > 0 AND base_success_rate <= 1.0),
			pity_step DOUBLE PRECISION NOT NULL DEFAULT 0.0 CHECK (pity_step >= 0 AND pity_step <= 1.0),
			stats JSONB NOT NULL DEFAULT '{}'::jsonb,
			pos_x DOUBLE PRECISION NOT NULL DEFAULT 0.5,
			pos_y DOUBLE PRECISION NOT NULL DEFAULT 0.5,
			order_index INT NOT NULL DEFAULT 0,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS player_meridian_nodes (
			user_id TEXT NOT NULL,
			node_id TEXT NOT NULL,
			unlocked BOOLEAN NOT NULL DEFAULT FALSE,
			fail_count INT NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
			attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
			unlocked_at TIMESTAMPTZ,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, node_id)
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS player_meridian_mutations (
			user_id TEXT NOT NULL,
			client_mutation_id TEXT NOT NULL,
			response JSONB NOT NULL,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, client_mutation_id)
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS meridian_admin_audit (
			id BIGSERIAL PRIMARY KEY,
			actor TEXT NOT NULL,
			action TEXT NOT NULL,
			details JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
}

function mrdValidateBundle(input: unknown): string {
	const root = mrdObj(input);
	const cfg = mrdObj(root.config);
	const unlock = Number(cfg.unlock_level);
	const materialId = typeof cfg.material_item_id === "string" ? cfg.material_item_id.trim() : "";
	if (!Number.isInteger(unlock) || unlock < 1 || unlock > 500) {
		return "Cấp mở khóa Khai Khiếu phải là số nguyên từ 1 đến 500";
	}
	if (!materialId || materialId.length > 160) {
		return "Mã nguyên liệu Đá Khai Khiếu không hợp lệ";
	}
	const constellations = root.constellations;
	const nodes = root.nodes;
	if (!Array.isArray(constellations) || constellations.length !== 4) {
		return "Cần đúng 4 Đạo tu luyện (chòm sao)";
	}
	if (!Array.isArray(nodes) || !nodes.length) {
		return "Danh sách linh khiếu trống";
	}

	const constellationIds: Record<string, boolean> = {};
	for (const rawC of constellations) {
		const c = mrdObj(rawC);
		const cid = typeof c.id === "string" ? c.id.trim() : "";
		if (!cid || constellationIds[cid]) return "Trùng hoặc thiếu ID chòm sao";
		constellationIds[cid] = true;
		if (typeof c.display_name !== "string" || !c.display_name.trim()) {
			return `Thiếu tên hiển thị cho chòm sao ${cid}`;
		}
		if (typeof c.primary_stat !== "string" || MRD_ALLOWED_STATS.indexOf(c.primary_stat) < 0) {
			return `Chỉ số chủ đạo không hợp lệ ở chòm sao ${cid}`;
		}
	}

	const nodesById: Record<string, Record<string, unknown>> = {};
	const byConstellation: Record<string, Record<string, unknown>[]> = {};
	for (const cid of Object.keys(constellationIds)) byConstellation[cid] = [];

	for (let i = 0; i < nodes.length; i++) {
		const n = mrdObj(nodes[i]);
		const nid = typeof n.id === "string" ? n.id.trim() : "";
		const cid = typeof n.constellation_id === "string" ? n.constellation_id.trim() : "";
		if (!nid || nid.length > 160 || nodesById[nid]) {
			return `ID node không hợp lệ hoặc bị trùng tại dòng ${i + 1}`;
		}
		if (!constellationIds[cid]) {
			return `Node ${nid} thuộc chòm sao không tồn tại (${cid})`;
		}
		const role = String(n.role || "");
		if (MRD_ALLOWED_ROLES.indexOf(role) < 0) {
			return `Vai trò node không hợp lệ tại ${nid}`;
		}
		const stoneCost = Number(n.stone_cost);
		const goldCost = Number(n.gold_cost ?? 0);
		if (!Number.isInteger(stoneCost) || stoneCost < 0 || stoneCost > 1000000) {
			return `Chi phí Đá Khai Khiếu không hợp lệ tại ${nid}`;
		}
		if (!Number.isFinite(goldCost) || goldCost < 0 || goldCost > 9007199254740991) {
			return `Chi phí Vàng không hợp lệ tại ${nid}`;
		}
		const rate = Number(n.base_success_rate);
		const pity = Number(n.pity_step ?? 0);
		if (!Number.isFinite(rate) || rate <= 0 || rate > 1.0) {
			return `Tỷ lệ thành công gốc phải trong (0, 1] tại ${nid}`;
		}
		if (!Number.isFinite(pity) || pity < 0 || pity > 1.0) {
			return `Bước cộng dồn pity phải trong [0, 1] tại ${nid}`;
		}
		const px = Number(n.pos_x);
		const py = Number(n.pos_y);
		if (!Number.isFinite(px) || px < 0 || px > 1 || !Number.isFinite(py) || py < 0 || py > 1) {
			return `Tọa độ (pos_x, pos_y) phải trong [0, 1] tại ${nid}`;
		}
		const stats = mrdObj(n.stats);
		for (const sk of Object.keys(stats)) {
			if (MRD_ALLOWED_STATS.indexOf(sk) < 0) {
				return `Chỉ số '${sk}' không được hỗ trợ tại ${nid}`;
			}
			const sv = Number(stats[sk]);
			if (!Number.isFinite(sv) || sv < 0) {
				return `Giá trị '${sk}' không hợp lệ tại ${nid}`;
			}
		}
		nodesById[nid] = n;
		byConstellation[cid].push(n);
	}

	// Verify Rooted Tree structure for every constellation
	for (const cid of Object.keys(constellationIds)) {
		const cNodes = byConstellation[cid];
		const roots = cNodes.filter((n) => n.role === "root");
		if (roots.length !== 1) {
			return `Chòm sao ${cid} phải có đúng 1 node Tâm khiếu (root)`;
		}
		const unlockables = cNodes.filter((n) => n.role !== "root");
		if (unlockables.length !== 36) {
			return `Chòm sao ${cid} phải có đúng 36 linh khiếu khai mở (hiện có ${unlockables.length})`;
		}
		const rootNode = roots[0];
		if (rootNode.parent_id !== null && rootNode.parent_id !== undefined && rootNode.parent_id !== "") {
			return `Node gốc ${String(rootNode.id)} không được có parent_id`;
		}
		const childrenMap: Record<string, string[]> = {};
		for (const n of cNodes) {
			const nid = String(n.id);
			childrenMap[nid] = [];
		}
		for (const n of unlockables) {
			const nid = String(n.id);
			const pid = typeof n.parent_id === "string" ? n.parent_id.trim() : "";
			const parent = nodesById[pid];
			if (!pid || !parent || String(parent.constellation_id) !== cid) {
				return `Node ${nid} có parent_id không hợp lệ trong chòm ${cid}`;
			}
			childrenMap[pid].push(nid);
		}
		// BFS reachability + cycle guard
		const visited: Record<string, boolean> = {};
		const queue: string[] = [String(rootNode.id)];
		visited[String(rootNode.id)] = true;
		while (queue.length > 0) {
			const cur = queue.shift() as string;
			for (const childId of childrenMap[cur] || []) {
				if (visited[childId]) {
					return `Phát hiện chu trình tại node ${childId}`;
				}
				visited[childId] = true;
				queue.push(childId);
			}
		}
		if (Object.keys(visited).length !== cNodes.length) {
			return `Chòm sao ${cid} có node bị cô lập không nối tới Tâm khiếu`;
		}
	}

	return "";
}

function mrdNormalizeBundle(raw: unknown): MeridianBundle {
	const root = mrdObj(raw);
	const cfg = mrdObj(root.config);
	const constellations = mrdArr(root.constellations)
		.map((c) => {
			const o = mrdObj(c);
			return {
				id: String(o.id || ""),
				order: Math.max(1, Math.floor(mrdNum(o.order ?? o.sort_order, 1))),
				display_name: String(o.display_name || ""),
				primary_stat: String(o.primary_stat || "atk"),
				description: String(o.description || ""),
				icon_key: String(o.icon_key || ""),
				label_key: String(o.label_key || ""),
				enabled: o.enabled !== false,
			};
		})
		.sort((a, b) => a.order - b.order);

	const nodes: MeridianNodeRow[] = mrdArr(root.nodes)
		.map((n, idx) => {
			const o = mrdObj(n);
			const rawStats = mrdObj(o.stats);
			const stats: Record<string, number> = {};
			for (const sk of Object.keys(rawStats)) {
				const sv = Number(rawStats[sk]);
				if (Number.isFinite(sv) && sv > 0) stats[sk] = sv;
			}
			const pid = o.parent_id === null || o.parent_id === undefined || o.parent_id === "" ? null : String(o.parent_id);
			return {
				id: String(o.id || ""),
				constellation_id: String(o.constellation_id || ""),
				parent_id: pid,
				display_name: String(o.display_name || ""),
				role: String(o.role || "branch") as MeridianNodeRow["role"],
				tier: Math.max(0, Math.floor(mrdNum(o.tier, 0))),
				cost_tier: Math.max(0, Math.floor(mrdNum(o.cost_tier, 0))),
				stone_cost: Math.max(0, Math.floor(mrdNum(o.stone_cost, 0))),
				gold_cost: Math.max(0, Math.floor(mrdNum(o.gold_cost, 0))),
				base_success_rate: mrdNum(o.base_success_rate, 1.0),
				pity_step: mrdNum(o.pity_step, 0.0),
				stats,
				pos_x: mrdNum(o.pos_x, 0.5),
				pos_y: mrdNum(o.pos_y, 0.5),
				order_index: Math.floor(mrdNum(o.order_index, idx + 1)),
			};
		})
		.sort((a, b) => a.order_index - b.order_index);

	return {
		schema_version: 1,
		config: {
			unlock_level: Math.max(1, Math.floor(mrdNum(cfg.unlock_level, 5))),
			material_item_id: String(cfg.material_item_id || "aperture_stone"),
			version: Math.max(1, Math.floor(mrdNum(cfg.version, 1))),
		},
		constellations,
		nodes,
	};
}

function mrdReadBundle(nk: nkruntime.Nakama): MeridianBundle | null {
	const catalog = (nk as any).__c277Catalog;
	if (catalog && catalog.meridianBundle !== undefined) {
		return catalog.meridianBundle;
	}
	const cacheAndReturn = (bundle: MeridianBundle | null): MeridianBundle | null => {
		if (catalog) catalog.meridianBundle = bundle;
		return bundle;
	};
	try {
		const tbl = nk.sqlQuery(
			"SELECT to_regclass('game_meridian_config') AS cfg, to_regclass('game_meridian_nodes') AS nod",
			[]
		);
		if (tbl.length && tbl[0].cfg && tbl[0].nod) {
			const cfgRows = nk.sqlQuery(
				"SELECT unlock_level, material_item_id, version FROM game_meridian_config WHERE id = 'default'",
				[]
			);
			const conRows = nk.sqlQuery(
				"SELECT id, display_name, primary_stat, description, icon_key, label_key, sort_order AS order, enabled FROM game_meridian_constellations ORDER BY sort_order ASC",
				[]
			);
			const nodeRows = nk.sqlQuery(
				`SELECT id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost,
					gold_cost::text AS gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index
				 FROM game_meridian_nodes ORDER BY order_index ASC, id ASC`,
				[]
			);
			if (cfgRows.length > 0 && conRows.length > 0 && nodeRows.length > 0) {
				return cacheAndReturn(mrdNormalizeBundle({
					config: cfgRows[0],
					constellations: conRows,
					nodes: nodeRows,
				}));
			}
		}
	} catch (_) {
		// Fall back to progression config if relational tables are not populated yet.
	}

	try {
		const rows = nk.sqlQuery("SELECT value FROM game_config WHERE key = 'progression'", []);
		if (rows.length > 0) {
			const prog = mrdObj(rows[0].value);
			if (prog.meridian && typeof prog.meridian === "object") {
				return cacheAndReturn(mrdNormalizeBundle(prog.meridian));
			}
		}
	} catch (_) {
		// Ignore missing progression key
	}
	return cacheAndReturn(null);
}

function mrdOverlayProgression(nk: nkruntime.Nakama, progression: Record<string, unknown>): Record<string, unknown> {
	const bundle = mrdReadBundle(nk);
	if (bundle && !mrdValidateBundle(bundle)) {
		progression.meridian = bundle;
	}
	return progression;
}

function mrdComputeEffectiveRate(baseRate: number, pityStep: number, failCount: number): number {
	const raw = mrdNum(baseRate, 1.0) + Math.max(0, failCount) * mrdNum(pityStep, 0.0);
	return Math.max(0.0, Math.min(1.0, Math.round(raw * 10000) / 10000));
}

function mrdComputeStatsFromIds(bundle: MeridianBundle, unlockedNodeIds: string[]): Record<string, number> {
	const unlockedSet: Record<string, boolean> = {};
	for (const id of unlockedNodeIds) unlockedSet[String(id)] = true;
	const totals: Record<string, number> = {};
	for (const node of bundle.nodes) {
		if (node.role === "root" || !unlockedSet[node.id]) continue;
		for (const sk of Object.keys(node.stats || {})) {
			const val = mrdNum(node.stats[sk], 0);
			if (val > 0) totals[sk] = (totals[sk] || 0) + val;
		}
	}
	return totals;
}

function mrdApplyStatsToAttributes(
	attributes: Record<string, unknown>,
	meridianStats: Record<string, unknown>,
	elementCfg?: Record<string, unknown>,
	cpCfg?: Record<string, unknown>
): Record<string, unknown> {
	const result: Record<string, unknown> = Object.assign({}, attributes);
	const stats = mrdObj(meridianStats);
	for (const flatKey of ["hp", "atk", "def", "move_speed"]) {
		const v = mrdNum(stats[flatKey], 0);
		if (v !== 0) result[flatKey] = mrdNum(result[flatKey], 0) + v;
	}
	const spd = mrdNum(stats.spd, 0) + mrdNum(stats.attack_speed, 0);
	if (spd !== 0) {
		result.attack_speed = mrdNum(result.attack_speed, 0) + spd;
	}
	const critRate = mrdNum(stats.crit_rate, 0);
	if (critRate !== 0) {
		result.crit_rate = Math.max(0, Math.min(1.0, mrdNum(result.crit_rate, 0) + critRate));
	}
	const critDmg = mrdNum(stats.crit_damage, 0);
	if (critDmg !== 0) {
		const cap = mrdNum(cpCfg && cpCfg.crit_damage_cap, 10.0);
		result.crit_damage = Math.max(1.0, Math.min(cap, mrdNum(result.crit_damage, 1.0) + critDmg));
	}
	const dodge = mrdNum(stats.dodge_rate, 0);
	if (dodge !== 0) {
		const dodgeCap = mrdNum(cpCfg && cpCfg.dodge_cap, 0.6);
		result.dodge_rate = Math.max(0, Math.min(dodgeCap, mrdNum(result.dodge_rate, 0) + dodge));
	}
	const cdr = mrdNum(stats.cooldown_reduction_pct, 0);
	if (cdr > 0) {
		const floor = mrdNum(cpCfg && cpCfg.cooldown_multiplier_floor, 0.35);
		result.skill_cooldown_mul = Math.max(floor, mrdNum(result.skill_cooldown_mul, 1.0) * (1 - cdr * 0.01));
	}
	const regen = mrdNum(stats.regen_percent_per_10s, 0);
	if (regen > 0) {
		const regenCap = mrdNum(cpCfg && cpCfg.regen_cap, 0.1);
		result.regen_percent_per_10s = Math.max(0, Math.min(regenCap, mrdNum(result.regen_percent_per_10s, 0) + regen));
	}
	const elemRes = mrdNum(stats.element_resist_pct, 0);
	if (elemRes > 0) {
		const resistCap = mrdNum(elementCfg && elementCfg.talisman_resistance_cap_pct, 75.0);
		result.element_resist_pct = Math.max(0, Math.min(resistCap, mrdNum(result.element_resist_pct, 0) + elemRes));
	}
	return result;
}

function mrdReadPlayerRows(
	nk: nkruntime.Nakama,
	userId: string,
	profile: Record<string, unknown>
): Record<string, { unlocked: boolean; fail_count: number; attempts: number }> {
	const persisted = mrdObj(profile.meridian_progress);
	if (profile.meridian_progress !== undefined)
		return persisted as Record<string, { unlocked: boolean; fail_count: number; attempts: number }>;
	// Older rows were keyed by account only. Never inherit them on a scoped character.
	const context = typeof characterContext === "function" ? characterContext(nk) : null;
	const out: Record<string, { unlocked: boolean; fail_count: number; attempts: number }> = Object.create(null);
	const rows = context
		? nk.sqlQuery("SELECT * FROM log_economy.read_meridian_character_history($1::uuid,$2)",
			[userId, context.serverId + ":g" + context.generation])
		: nk.sqlQuery("SELECT node_id, unlocked, fail_count, attempts FROM player_meridian_nodes WHERE user_id = $1", [userId]);
	for (const row of rows) {
		out[String(row.node_id)] = {
			unlocked: row.unlocked === true,
			fail_count: Math.max(0, Math.floor(mrdNum(row.fail_count, 0))),
			attempts: Math.max(0, Math.floor(mrdNum(row.attempts, 0))),
		};
	}
	return out;
}

function mrdBuildPlayerState(
	nk: nkruntime.Nakama,
	userId: string,
	bundle: MeridianBundle,
	profile: Record<string, unknown>
): {
	nodes_state: Record<string, MeridianPlayerNodeState>;
	unlocked_node_ids: string[];
	unlocked_count: number;
	total_count: number;
	meridian_bonus: Record<string, number>;
} {
	const rows = mrdReadPlayerRows(nk, userId, profile);
	profile.meridian_progress = rows;
	const nodes_state: Record<string, MeridianPlayerNodeState> = {};
	const unlocked_node_ids: string[] = [];
	const unlockableTotal = bundle.nodes.filter((n) => n.role !== "root").length;

	for (const node of bundle.nodes) {
		if (node.role === "root") {
			nodes_state[node.id] = {
				unlocked: true,
				fail_count: 0,
				attempts: 0,
				effective_rate: 1.0,
			};
			continue;
		}
		const rec = rows[node.id];
		const unlocked = rec ? rec.unlocked : false;
		const failCount = rec ? rec.fail_count : 0;
		const attempts = rec ? rec.attempts : 0;
		if (unlocked) unlocked_node_ids.push(node.id);
		nodes_state[node.id] = {
			unlocked,
			fail_count: failCount,
			attempts,
			effective_rate: unlocked ? 1.0 : mrdComputeEffectiveRate(node.base_success_rate, node.pity_step, failCount),
		};
	}

	const unlocked_count = unlocked_node_ids.length;
	const meridian_bonus = mrdComputeStatsFromIds(bundle, unlocked_node_ids);
	// Keep profile.meridian summary aligned for pure CombatPower calculations.
	profile.meridian = {
		version: bundle.config.version,
		unlocked_count,
		total_count: unlockableTotal,
		unlocked_node_ids,
	};
	return { nodes_state, unlocked_node_ids, unlocked_count, total_count: unlockableTotal, meridian_bonus };
}

function mrdBattleSnapshot(
	nk: nkruntime.Nakama,
	userId: string,
	profile: Record<string, unknown>
): Record<string, unknown> {
	const bundle = mrdReadBundle(nk);
	if (!bundle) return {};
	if (mrdNum(profile.level, 1) < bundle.config.unlock_level) return {};
	const rows = mrdReadPlayerRows(nk, userId, profile);
	const unlockedIds = Object.keys(rows).filter((id) => rows[id].unlocked);
	const effectiveIds = unlockedIds;
	const stats = mrdComputeStatsFromIds(bundle, effectiveIds);
	return {
		version: bundle.config.version,
		unlocked_count: effectiveIds.length,
		total_count: bundle.nodes.filter((n) => n.role !== "root").length,
		stats,
	};
}

function mrdLog(logger: nkruntime.Logger | null | undefined, level: "info" | "warn", payload: Record<string, unknown>): void {
	if (!logger) return;
	const line = JSON.stringify(payload);
	if (level === "warn" && typeof logger.warn === "function") logger.warn(line);
	else if (typeof logger.info === "function") logger.info(line);
}

function rpcGetMeridianState(
	ctx: nkruntime.Context,
	logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	_payload: string
): string {
	if (!ctx.userId) return mrdFail("AUTH_REQUIRED", "Cần đăng nhập.");
	const bundle = mrdReadBundle(nk);
	if (!bundle || mrdValidateBundle(bundle)) {
		mrdLog(logger, "warn", { event: "meridian.config.invalid", rpc: "get_meridian_state", user_id: ctx.userId });
		return mrdFail("CONFIG_INVALID", "Cấu hình Khai Khiếu chưa sẵn sàng.");
	}
	const stored = nk.storageRead([
		{ collection: "player_profiles", key: "main", userId: ctx.userId },
		{ collection: "player_inventory", key: "items", userId: ctx.userId },
	]);
	const p = stored.find((r) => r.collection === "player_profiles");
	const inv = stored.find((r) => r.collection === "player_inventory");
	if (!p || !inv) return mrdFail("PROFILE_INCOMPLETE", "Chưa tải đủ hồ sơ nhân vật.");

	const profile = mrdObj(p.value);
	if (mrdNum(profile.level, 1) < bundle.config.unlock_level) {
		return mrdFail("FEATURE_LOCKED", `Khai Khiếu mở khóa ở cấp ${bundle.config.unlock_level}.`);
	}
	const needsProgressImport = profile.meridian_progress === undefined;
	const prevSig = JSON.stringify(profile.meridian || {});
	const state = mrdBuildPlayerState(nk, ctx.userId, bundle, profile);
	if (needsProgressImport || JSON.stringify(profile.meridian) !== prevSig) {
		try {
			nk.storageWrite([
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
		} catch (_) {
			// Ignore CAS race on read-only reconcile
		}
	}

	const items = mrdArr(mrdObj(inv.value).items);
	const stoneCount =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.material_item_id)
			: 0;
	const gold = Math.max(0, Math.floor(mrdNum(mrdObj(profile.resources).gold, 0)));

	return JSON.stringify({
		success: true,
		config: bundle.config,
		constellations: bundle.constellations,
		nodes: bundle.nodes,
		nodes_state: state.nodes_state,
		unlocked_node_ids: state.unlocked_node_ids,
		unlocked_count: state.unlocked_count,
		total_count: state.total_count,
		meridian_bonus: state.meridian_bonus,
		aperture_stone_count: stoneCount,
		gold,
	});
}

function rpcAttemptMeridianUnlock(
	ctx: nkruntime.Context,
	logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	payload: string
): string {
	if (!ctx.userId) return mrdFail("AUTH_REQUIRED", "Cần đăng nhập.");
	let req: Record<string, unknown>;
	try {
		req = mrdObj(JSON.parse(payload || "{}"));
	} catch (_) {
		return mrdFail("INVALID_REQUEST", "Dữ liệu yêu cầu không hợp lệ.");
	}
	const nodeId = typeof req.node_id === "string" ? req.node_id.trim() : "";
	const mutationId = String(req.client_mutation_id || req.request_id || "").trim();
	if (!nodeId || nodeId.length > 160 || !mutationId || mutationId.length > 160) {
		return mrdFail("INVALID_REQUEST", "Thiếu node_id hoặc client_mutation_id.");
	}

	const receiptRef = { collection: "player_item_requests", key: "meridian:" + mutationId, userId: ctx.userId };
	// Hashless Storage keys have a 128-character limit, including the character scope.
	const context = typeof characterContext === "function" ? characterContext(nk) : null;
	const scopedKey = context ? characterStorageKey(context, receiptRef.key) : receiptRef.key;
	if (!/^[a-zA-Z0-9_:-]{1,120}$/.test(mutationId) || scopedKey.length > 128)
		return mrdFail("INVALID_REQUEST", "Mã yêu cầu Khai Khiếu không hợp lệ.");
	const replay = (row: nkruntime.StorageObject | undefined): string | null => {
		if (!row) return null;
		const receipt = mrdObj(row.value);
		if (receipt.node_id !== nodeId)
			return mrdFail("REQUEST_CONFLICT", "Mã yêu cầu đã dùng cho linh khiếu khác.");
		return JSON.stringify(Object.assign({}, mrdObj(receipt.response), { duplicate: true }));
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
				"attempt_meridian_unlock",
				JSON.stringify({ request_id: mutationId }),
				{ node_id: nodeId }
			);
			if (operation && operation.prior !== null) {
				return operation.prior;
			}
		} catch (err) {
			mrdLog(logger, "warn", {
				event: "meridian.economy_begin.failed",
				user_id: ctx.userId,
				node_id: nodeId,
				error: String(err instanceof Error ? err.message : err),
			});
			return mrdFail("ECONOMY_UNAVAILABLE", "Hệ thống ghi nhận kinh tế tạm thời gián đoạn.");
		}
	}

	const bundle = mrdReadBundle(nk);
	if (!bundle || mrdValidateBundle(bundle)) {
		mrdLog(logger, "warn", { event: "meridian.config.invalid", rpc: "attempt_meridian_unlock", user_id: ctx.userId });
		return mrdFail("CONFIG_INVALID", "Cấu hình Khai Khiếu chưa sẵn sàng.");
	}

	const node = bundle.nodes.find((n) => n.id === nodeId);
	if (!node || node.role === "root") {
		return mrdFail("NODE_NOT_FOUND", "Không tìm thấy linh khiếu hợp lệ.");
	}

	const stored = nk.storageRead([
		{ collection: "player_profiles", key: "main", userId: ctx.userId },
		{ collection: "player_inventory", key: "items", userId: ctx.userId },
	]);
	const p = stored.find((r) => r.collection === "player_profiles");
	const inv = stored.find((r) => r.collection === "player_inventory");
	if (!p || !inv) return mrdFail("PROFILE_INCOMPLETE", "Chưa tải đủ hồ sơ nhân vật.");

	const profile = mrdObj(p.value);
	if (mrdNum(profile.level, 1) < bundle.config.unlock_level) {
		return mrdFail("FEATURE_LOCKED", `Khai Khiếu mở khóa ở cấp ${bundle.config.unlock_level}.`);
	}

	const state = mrdBuildPlayerState(nk, ctx.userId, bundle, profile);
	const currentNodeState = state.nodes_state[node.id];
	if (!currentNodeState) return mrdFail("NODE_NOT_FOUND", "Không tìm thấy trạng thái linh khiếu.");
	if (currentNodeState.unlocked) return mrdFail("ALREADY_UNLOCKED", "Linh khiếu này đã thông mạch.");

	if (node.parent_id) {
		const parentState = state.nodes_state[node.parent_id];
		if (!parentState || !parentState.unlocked) {
			return mrdFail("PARENT_LOCKED", "Cần khai thông linh khiếu tiền đề trước.");
		}
	}

	const invValue = mrdObj(inv.value);
	const items = mrdArr(invValue.items);
	const stoneCount =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.material_item_id)
			: 0;
	if (stoneCount < node.stone_cost) {
		return mrdFail("INSUFFICIENT_MATERIALS", "Không đủ Đá Khai Khiếu.");
	}

	const resources = mrdObj(profile.resources);
	const currentGold = Math.max(0, Math.floor(mrdNum(resources.gold, 0)));
	if (currentGold < node.gold_cost) {
		return mrdFail("INSUFFICIENT_GOLD", "Không đủ Vàng.");
	}

	if (node.stone_cost > 0) {
		const removed =
			typeof talismanRemoveItems === "function"
				? talismanRemoveItems(items, bundle.config.material_item_id, node.stone_cost)
				: false;
		if (!removed) return mrdFail("INSUFFICIENT_MATERIALS", "Không đủ Đá Khai Khiếu.");
	}
	invValue.items = items;
	resources.gold = currentGold - node.gold_cost;
	profile.resources = resources;

	const rolledRate = mrdComputeEffectiveRate(node.base_success_rate, node.pity_step, currentNodeState.fail_count);
	const unlockedNow = Math.random() < rolledRate;
	const newFailCount = unlockedNow ? currentNodeState.fail_count : currentNodeState.fail_count + 1;
	const newAttempts = currentNodeState.attempts + 1;
	const nextEffectiveRate = unlockedNow
		? 1.0
		: mrdComputeEffectiveRate(node.base_success_rate, node.pity_step, newFailCount);

	const newUnlockedIds = unlockedNow
		? state.unlocked_node_ids.concat([node.id])
		: state.unlocked_node_ids.slice();
	const meridianBonus = mrdComputeStatsFromIds(bundle, newUnlockedIds);
	profile.meridian_progress = Object.assign({}, mrdReadPlayerRows(nk, ctx.userId, profile), {
		[node.id]: { unlocked: unlockedNow, fail_count: newFailCount, attempts: newAttempts },
	});
	profile.meridian = {
		version: bundle.config.version,
		unlocked_count: newUnlockedIds.length,
		total_count: state.total_count,
		unlocked_node_ids: newUnlockedIds,
	};

	let combatPower: Record<string, unknown> = mrdObj(profile.combat_power);
	if ((unlockedNow || combatPower.configured !== true) && typeof readCombatPowerCatalog === "function" && typeof readPlayerCombatPower === "function") {
		try {
			const catalog = readCombatPowerCatalog(nk);
			combatPower = readPlayerCombatPower(nk, ctx.userId, profile, catalog);
			profile.combat_power = combatPower;
		} catch (_) {
			// Keep existing combat power if catalog helper unavailable in test context
		}
	}

	const remainingStones =
		typeof talismanItemQuantity === "function"
			? talismanItemQuantity(items, bundle.config.material_item_id)
			: Math.max(0, stoneCount - node.stone_cost);

	const responsePayload = {
		success: true,
		attempted: true,
		unlocked: unlockedNow,
		node_id: node.id,
		constellation_id: node.constellation_id,
		rolled_rate: rolledRate,
		fail_count: newFailCount,
		attempts: newAttempts,
		next_effective_rate: nextEffectiveRate,
		meridian_bonus: meridianBonus,
		unlocked_node_ids: newUnlockedIds,
		unlocked_count: newUnlockedIds.length,
		total_count: state.total_count,
		remaining_stones: remainingStones,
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
					expected_version: inv.version,
					value: invValue,
				},
			]);
		} else {
			nk.storageWrite([
				{
					...receiptRef,
					value: { node_id: nodeId, response: responsePayload },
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
		return mrdFail("CONFLICT", "Dữ liệu đã thay đổi. Hãy thử lại.");
	}

	mrdLog(logger, "info", {
		event: "meridian.unlock.committed",
		user_id: ctx.userId,
		node_id: node.id,
		constellation_id: node.constellation_id,
		unlocked: unlockedNow,
		rolled_rate: rolledRate,
		fail_count: newFailCount,
		stone_cost: node.stone_cost,
		gold_cost: node.gold_cost,
		client_mutation_id: mutationId,
		character_scope: operation?.scope || (context ? context.serverId + ":g" + context.generation : "legacy"),
		economy_ledger: Boolean(operation),
	});

	if (unlockedNow && typeof writePlayerLeaderboardRecords === "function") {
		try {
			writePlayerLeaderboardRecords(nk, ctx.userId, profile, String(profile.display_name || ""), true, 1, combatPower);
		} catch (_) {
			// Best-effort leaderboard update
		}
	}

	return committedResponse || JSON.stringify(responsePayload);
}

function mrdSaveBundleToDb(nk: nkruntime.Nakama, bundle: MeridianBundle, actor: string): MeridianBundle {
	const stmts: string[] = [];
	stmts.push(`INSERT INTO game_meridian_config (id, unlock_level, material_item_id, version, updated_at)
VALUES ('default', ${bundle.config.unlock_level}, ${mrdSqlLiteral(bundle.config.material_item_id)}, ${bundle.config.version + 1}, NOW())
ON CONFLICT (id) DO UPDATE SET
	unlock_level = EXCLUDED.unlock_level,
	material_item_id = EXCLUDED.material_item_id,
	version = game_meridian_config.version + 1,
	updated_at = NOW()`);

	const cIds = bundle.constellations.map((c) => mrdSqlLiteral(c.id)).join(",");
	stmts.push(`DELETE FROM game_meridian_constellations WHERE id NOT IN (${cIds})`);
	for (const c of bundle.constellations) {
		stmts.push(`INSERT INTO game_meridian_constellations (id, display_name, primary_stat, description, icon_key, label_key, sort_order, enabled, updated_at)
VALUES (${mrdSqlLiteral(c.id)}, ${mrdSqlLiteral(c.display_name)}, ${mrdSqlLiteral(c.primary_stat)}, ${mrdSqlLiteral(c.description)}, ${mrdSqlLiteral(c.icon_key)}, ${mrdSqlLiteral(c.label_key)}, ${c.order}, ${c.enabled ? "TRUE" : "FALSE"}, NOW())
ON CONFLICT (id) DO UPDATE SET
	display_name = EXCLUDED.display_name,
	primary_stat = EXCLUDED.primary_stat,
	description = EXCLUDED.description,
	icon_key = EXCLUDED.icon_key,
	label_key = EXCLUDED.label_key,
	sort_order = EXCLUDED.sort_order,
	enabled = EXCLUDED.enabled,
	updated_at = NOW()`);
	}

	const nIds = bundle.nodes.map((n) => mrdSqlLiteral(n.id)).join(",");
	stmts.push(`DELETE FROM game_meridian_nodes WHERE id NOT IN (${nIds})`);
	for (const n of bundle.nodes) {
		const parentSql = n.parent_id ? mrdSqlLiteral(n.parent_id) : "NULL";
		stmts.push(`INSERT INTO game_meridian_nodes (id, constellation_id, parent_id, display_name, role, tier, cost_tier, stone_cost, gold_cost, base_success_rate, pity_step, stats, pos_x, pos_y, order_index, updated_at)
VALUES (${mrdSqlLiteral(n.id)}, ${mrdSqlLiteral(n.constellation_id)}, ${parentSql}, ${mrdSqlLiteral(n.display_name)}, ${mrdSqlLiteral(n.role)}, ${n.tier}, ${n.cost_tier}, ${n.stone_cost}, ${n.gold_cost}, ${n.base_success_rate}, ${n.pity_step}, ${mrdSqlLiteral(JSON.stringify(n.stats))}::jsonb, ${n.pos_x}, ${n.pos_y}, ${n.order_index}, NOW())
ON CONFLICT (id) DO UPDATE SET
	constellation_id = EXCLUDED.constellation_id,
	parent_id = EXCLUDED.parent_id,
	display_name = EXCLUDED.display_name,
	role = EXCLUDED.role,
	tier = EXCLUDED.tier,
	cost_tier = EXCLUDED.cost_tier,
	stone_cost = EXCLUDED.stone_cost,
	gold_cost = EXCLUDED.gold_cost,
	base_success_rate = EXCLUDED.base_success_rate,
	pity_step = EXCLUDED.pity_step,
	stats = EXCLUDED.stats,
	pos_x = EXCLUDED.pos_x,
	pos_y = EXCLUDED.pos_y,
	order_index = EXCLUDED.order_index,
	updated_at = NOW()`);
	}

	stmts.push(`INSERT INTO meridian_admin_audit (actor, action, details)
VALUES (${mrdSqlLiteral(actor)}, 'save', ${mrdSqlLiteral(JSON.stringify({
		version: bundle.config.version + 1,
		unlock_level: bundle.config.unlock_level,
		material_item_id: bundle.config.material_item_id,
		constellations: bundle.constellations.length,
		nodes: bundle.nodes.length,
	}))}::jsonb)`);

	const body = "BEGIN\nPERFORM pg_advisory_xact_lock(286, 1);\n" + stmts.join(";\n") + ";\nEND";
	nk.sqlExec("DO " + mrdSqlLiteral(body), []);
	return mrdReadBundle(nk) || bundle;
}

function rpcAdminMeridianGet(
	ctx: nkruntime.Context,
	_logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	_payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	try {
		const bundle = mrdReadBundle(nk);
		if (!bundle) {
			return JSON.stringify({
				success: false,
				code: 404,
				message: "Chưa có cấu hình Khai Khiếu trong DB. Hãy chạy migration/seed.",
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

function rpcAdminMeridianSave(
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
	const err = mrdValidateBundle(raw);
	if (err) {
		mrdLog(logger, "warn", { event: "meridian.admin.invalid", actor: ctx.userId || "admin", error: err });
		return JSON.stringify({ success: false, code: 422, message: err });
	}
	try {
		const normalized = mrdNormalizeBundle(raw);
		const saved = mrdSaveBundleToDb(nk, normalized, ctx.userId || "admin");
		mrdLog(logger, "info", {
			event: "meridian.admin.saved",
			actor: ctx.userId || "admin",
			version: saved.config.version,
			constellations: saved.constellations.length,
			nodes: saved.nodes.length,
		});
		return JSON.stringify({ success: true, data: saved });
	} catch (error) {
		return JSON.stringify({
			success: false,
			code: 422,
			message: String(error instanceof Error ? error.message : error),
		});
	}
}

function rpcAdminMeridianAuditList(
	ctx: nkruntime.Context,
	_logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	try {
		const req = mrdObj(JSON.parse(payload || "{}"));
		const limit = Math.min(200, Math.max(1, Math.floor(mrdNum(req.limit, 50))));
		const rows = nk.sqlQuery(
			`SELECT id, actor, action, details, created_at::text AS created_at
			 FROM meridian_admin_audit
			 ORDER BY id DESC
			 LIMIT $1`,
			[limit]
		);
		return JSON.stringify({
			success: true,
			data: {
				items: rows.map((r) => ({
					id: Number(r.id),
					actor: String(r.actor || ""),
					action: String(r.action || ""),
					details: mrdObj(r.details),
					created_at: String(r.created_at || ""),
				})),
			},
		});
	} catch (error) {
		return JSON.stringify({
			success: false,
			code: 500,
			message: String(error instanceof Error ? error.message : error),
		});
	}
}
