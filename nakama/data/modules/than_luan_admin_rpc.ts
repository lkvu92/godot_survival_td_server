// C178 v2: Direct DB management for Pháp Tắc (Thần Luân - single wheel) + admin RPCs.
interface ThanLuanMaterialRow {
	item_id: string;
	quantity: string;
}

interface ThanLuanStats {
	persistent_damage_reduction: number;
	dot_damage_reduction: number;
	control_duration_reduction: number;
	crit_rate: number;
	crit_damage: number;
}

interface ThanLuanLevelAdminRow {
	level: number;
	aura_id: string;
	gold_cost: string;
	success_rate: number;
	materials: ThanLuanMaterialRow[];
	stats: ThanLuanStats;
}

interface ThanLuanConfigMaster {
	unlock_level: number;
	max_level: number;
	charm_item_id: string;
	charm_multiplier: number;
}

interface ThanLuanAdminBundle {
	config: ThanLuanConfigMaster;
	levels: ThanLuanLevelAdminRow[];
}

const TL_SAFE_MAX = "9007199254740991";
const TL_AURA_IDS = ["tl_1", "tl_2", "tl_3", "tl_4", "tl_5"];

function tlObject(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function tlDecimal(value: unknown, positive: boolean = false): boolean {
	return (
		typeof value === "string" &&
		/^(0|[1-9][0-9]*)$/.test(value) &&
		(value.length < 16 || (value.length === 16 && value <= TL_SAFE_MAX)) &&
		(!positive || value !== "0")
	);
}

function createThanLuanTables(nk: nkruntime.Nakama): void {
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_than_luan_config (
			id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
			unlock_level INT NOT NULL DEFAULT 30 CHECK (unlock_level BETWEEN 1 AND 500),
			max_level INT NOT NULL DEFAULT 50 CHECK (max_level BETWEEN 1 AND 100),
			charm_item_id TEXT NOT NULL DEFAULT 'than_luan_boost_charm',
			charm_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5 CHECK (charm_multiplier >= 1.0 AND charm_multiplier <= 10.0),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS game_than_luan_levels (
			level INT PRIMARY KEY CHECK (level BETWEEN 1 AND 100),
			aura_id TEXT NOT NULL,
			gold_cost BIGINT NOT NULL CHECK (gold_cost BETWEEN 0 AND 9007199254740991),
			success_rate INT NOT NULL CHECK (success_rate BETWEEN 0 AND 100),
			materials JSONB NOT NULL DEFAULT '[]'::jsonb,
			persistent_damage_reduction DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (persistent_damage_reduction >= 0 AND persistent_damage_reduction <= 0.95),
			dot_damage_reduction DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (dot_damage_reduction >= 0 AND dot_damage_reduction <= 0.95),
			control_duration_reduction DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (control_duration_reduction >= 0 AND control_duration_reduction <= 0.95),
			crit_rate DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (crit_rate >= 0 AND crit_rate <= 1.0),
			crit_damage DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (crit_damage >= 0 AND crit_damage <= 5.0),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
	nk.sqlExec(
		`CREATE TABLE IF NOT EXISTS than_luan_admin_audit (
			id BIGSERIAL PRIMARY KEY,
			actor TEXT NOT NULL,
			action TEXT NOT NULL,
			details JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		[]
	);
}

function tlReadAdminBundle(nk: nkruntime.Nakama): ThanLuanAdminBundle {
	const cfgRows = nk.sqlQuery(
		"SELECT unlock_level, max_level, charm_item_id, charm_multiplier FROM game_than_luan_config WHERE id = 'default'",
		[]
	);
	const lvlRows = nk.sqlQuery(
		`SELECT level, aura_id, gold_cost::text AS gold_cost, success_rate, materials,
			persistent_damage_reduction, dot_damage_reduction, control_duration_reduction,
			crit_rate, crit_damage
		 FROM game_than_luan_levels ORDER BY level ASC`,
		[]
	);

	if (cfgRows.length > 0 && lvlRows.length > 0) {
		const c = cfgRows[0];
		return {
			config: {
				unlock_level: Number(c.unlock_level),
				max_level: Number(c.max_level),
				charm_item_id: String(c.charm_item_id),
				charm_multiplier: Number(c.charm_multiplier),
			},
			levels: lvlRows.map((row) => {
				const rawMats = parseJsonb(row.materials);
				const mats = Array.isArray(rawMats)
					? rawMats.map((m) => ({
							item_id: String(m.item_id || ""),
							quantity: String(m.quantity ?? "0"),
						}))
					: [];
				return {
					level: Number(row.level),
					aura_id: String(row.aura_id),
					gold_cost: String(row.gold_cost),
					success_rate: Number(row.success_rate),
					materials: mats,
					stats: {
						persistent_damage_reduction: Number(row.persistent_damage_reduction),
						dot_damage_reduction: Number(row.dot_damage_reduction),
						control_duration_reduction: Number(row.control_duration_reduction),
						crit_rate: Number(row.crit_rate || 0),
						crit_damage: Number(row.crit_damage || 0),
					},
				};
			}),
		};
	}

	// Read fallback from legacy game_config['progression'].than_luan if DB tables not yet populated
	const legacyRows = nk.sqlQuery("SELECT value FROM game_config WHERE key = 'progression'", []);
	const prog = legacyRows.length > 0 ? tlObject(parseJsonb(legacyRows[0].value)) : {};
	const tl = tlObject(prog.than_luan);
	const legacyLevels = Array.isArray(tl.levels) ? tl.levels : [];

	if (!legacyLevels.length) {
		throw new Error("Chưa có cấu hình Pháp Tắc trong DB. Hãy chạy migrate hoặc khởi tạo dữ liệu.");
	}

	return {
		config: {
			unlock_level: Number(tl.unlock_level || 30),
			max_level: Number(tl.max_level || legacyLevels.length),
			charm_item_id: String(tl.charm_item_id || "than_luan_boost_charm"),
			charm_multiplier: Number(tl.charm_multiplier || 1.5),
		},
		levels: legacyLevels.map((raw) => {
			const row = tlObject(raw);
			const cost = tlObject(row.cost);
			const stats = tlObject(row.stats);
			const matsRaw = Array.isArray(row.materials) ? row.materials : null;
			const mats: ThanLuanMaterialRow[] = matsRaw
				? matsRaw.map((m) => {
						const obj = tlObject(m);
						return { item_id: String(obj.item_id || ""), quantity: String(obj.quantity ?? "1") };
					})
				: String(cost.item_id || "") && Number(cost.quantity || 0) > 0
				? [{ item_id: String(cost.item_id), quantity: String(cost.quantity) }]
				: [];
			return {
				level: Number(row.level),
				aura_id: String(row.aura_id || "tl_1"),
				gold_cost: String(Math.max(0, Math.floor(Number(cost.gold || 0)))),
				success_rate: Number(row.success_rate ?? 100),
				materials: mats,
				stats: {
					persistent_damage_reduction: Number(stats.persistent_damage_reduction || 0),
					dot_damage_reduction: Number(stats.dot_damage_reduction || 0),
					control_duration_reduction: Number(stats.control_duration_reduction || 0),
					crit_rate: Number(stats.crit_rate || 0),
					crit_damage: Number(stats.crit_damage || 0),
				},
			};
		}),
	};
}

function tlValidateAdminPayload(input: unknown): string {
	const root = tlObject(input);
	const cfg = tlObject(root.config);
	const unlock = Number(cfg.unlock_level);
	const maxLevel = Number(cfg.max_level);
	const charmId = typeof cfg.charm_item_id === "string" ? cfg.charm_item_id.trim() : "";
	const charmMult = Number(cfg.charm_multiplier);

	if (!Number.isInteger(unlock) || unlock < 1 || unlock > 500) {
		return "Cấp mở khóa phải là số nguyên từ 1 đến 500";
	}
	if (!Number.isInteger(maxLevel) || maxLevel < 1 || maxLevel > 100) {
		return "Cấp tối đa phải là số nguyên từ 1 đến 100";
	}
	if (!charmId || charmId.length > 200) {
		return "Mã Pháp Tắc Phù không hợp lệ";
	}
	if (!Number.isFinite(charmMult) || charmMult < 1.0 || charmMult > 10.0) {
		return "Hệ số Pháp Tắc Phù phải từ 1.0 đến 10.0";
	}

	const levels = root.levels;
	if (!Array.isArray(levels) || levels.length !== maxLevel) {
		return `Cần đủ ${maxLevel} cấp độ liên tục từ 1 đến ${maxLevel}`;
	}

	for (let i = 0; i < levels.length; i++) {
		const row = tlObject(levels[i]);
		const prefix = `Cấp ${i + 1}: `;
		if (row.level !== i + 1) return prefix + "Thứ tự cấp độ không khớp";
		if (typeof row.aura_id !== "string" || TL_AURA_IDS.indexOf(row.aura_id) < 0) {
			return prefix + "Mã ngoại hình aura_id không hợp lệ (tl_1 .. tl_5)";
		}
		if (!tlDecimal(row.gold_cost)) return prefix + "Vàng không hợp lệ";
		const rate = Number(row.success_rate);
		if (!Number.isInteger(rate) || rate < 0 || rate > 100) {
			return prefix + "Tỷ lệ thành công phải từ 0 đến 100%";
		}
		if (!Array.isArray(row.materials) || row.materials.length > 20) {
			return prefix + "Tối đa 20 nguyên liệu mỗi cấp";
		}
		const seen: string[] = [];
		for (const rawMat of row.materials) {
			const mat = tlObject(rawMat);
			if (
				typeof mat.item_id !== "string" ||
				!mat.item_id.trim() ||
				mat.item_id.length > 200 ||
				mat.item_id === charmId ||
				seen.indexOf(mat.item_id) >= 0 ||
				!tlDecimal(mat.quantity, true)
			) {
				return prefix + "Nguyên liệu trùng, trùng với Pháp Tắc Phù hoặc số lượng không hợp lệ";
			}
			seen.push(mat.item_id);
		}
		const stats = tlObject(row.stats);
		for (const k of [
			"persistent_damage_reduction",
			"dot_damage_reduction",
			"control_duration_reduction",
		]) {
			const val = Number(stats[k]);
			if (!Number.isFinite(val) || val < 0 || val > 0.95) {
				return prefix + `Chỉ số ${k} phải nằm trong khoảng 0 .. 0.95 (tối đa 95%)`;
			}
		}
		const critRate = stats.crit_rate === undefined ? 0 : Number(stats.crit_rate);
		if (!Number.isFinite(critRate) || critRate < 0 || critRate > 1.0) {
			return prefix + "Chỉ số crit_rate phải nằm trong khoảng 0 .. 1.0 (tối đa 100%)";
		}
		const critDmg = stats.crit_damage === undefined ? 0 : Number(stats.crit_damage);
		if (!Number.isFinite(critDmg) || critDmg < 0 || critDmg > 5.0) {
			return prefix + "Chỉ số crit_damage phải nằm trong khoảng 0 .. 5.0 (tối đa 500%)";
		}
	}

	return "";
}

function rpcAdminThanLuanGet(
	ctx: nkruntime.Context,
	_logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	_payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	try {
		return JSON.stringify({ success: true, data: tlReadAdminBundle(nk) });
	} catch (error) {
		return JSON.stringify({
			success: false,
			code: 404,
			message: String(error instanceof Error ? error.message : error),
		});
	}
}

function rpcAdminThanLuanSave(
	ctx: nkruntime.Context,
	_logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	let request: unknown;
	try {
		request = JSON.parse(payload || "{}");
	} catch (_) {
		return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" });
	}
	const err = tlValidateAdminPayload(request);
	if (err) return JSON.stringify({ success: false, code: 422, message: err });
	try {
		nk.sqlQuery("SELECT than_luan_save_v2($1::jsonb, $2)", [
			JSON.stringify(request),
			ctx.userId || "admin",
		]);
		return JSON.stringify({ success: true, data: tlReadAdminBundle(nk) });
	} catch (error) {
		return JSON.stringify({
			success: false,
			code: 422,
			message: String(error instanceof Error ? error.message : error),
		});
	}
}

function rpcAdminThanLuanMaterials(
	ctx: nkruntime.Context,
	_logger: nkruntime.Logger,
	nk: nkruntime.Nakama,
	payload: string
): string {
	if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
	try {
		const req = tlObject(JSON.parse(payload || "{}"));
		const limit = Math.min(100, Math.max(1, Number(req.limit) || 30));
		const search = String(req.search || "").slice(0, 100);
		const cursor = String(req.cursor || "").slice(0, 200);
		const rows = nk.sqlQuery(
			`SELECT id, display_name FROM game_items
			 WHERE active = TRUE AND id > $1 AND (id ILIKE $2 OR display_name ILIKE $2)
			 ORDER BY id LIMIT $3`,
			[cursor, "%" + search + "%", Math.floor(limit) + 1]
		);
		return JSON.stringify({
			success: true,
			data: {
				items: rows.slice(0, limit),
				next_cursor: rows.length > limit ? String(rows[limit - 1].id) : "",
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

