// C280: Database-driven Talisman Master & Level Templates Architecture.
interface TalismanMaterial { item_id: string; quantity: string; }
interface TalismanAttribute { code: string; value: number; }
interface TalismanLevelTemplate {
    level: number;
    gold_cost: string;
    success_rate_bps: number;
    materials: TalismanMaterial[];
}
interface TalismanCalculatedLevel extends TalismanLevelTemplate {
    attributes: TalismanAttribute[];
}
interface TalismanRecord {
    id: number;
    item_id: string;
    display_name: string;
    tier: string;
    quality: string;
    type: string;
    element: string;
    description: string;
    skill_id: string;
    skill_name: string;
    skill_description: string;
    max_level: number;
    active: boolean;
    sort_order: number;
    max_battle_uses: number;
    durability_cost_per_cast: number;
    durability_cost_per_battle: number;
    repair_cost_per_point: number;
    severe_repair_item_id: string;
    severe_repair_item_quantity: number;
    base_stats: Record<string, number>;
    stat_growth: Record<string, number>;
    levels?: TalismanCalculatedLevel[];
}

const TALISMAN_SAFE_MAX = "9007199254740991";
const TALISMAN_QUALITIES = ["low", "mid", "high", "ancient", "law"];
const TALISMAN_TYPES = ["attack", "defense", "speed", "spirit", "magic"];
const TALISMAN_ELEMENTS = ["metal", "wood", "water", "fire", "earth", "none"];

function tmObject(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function tmDecimal(value: unknown, positive: boolean = false): value is string {
    return typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) &&
        (value.length < 16 || (value.length === 16 && value <= TALISMAN_SAFE_MAX)) && (!positive || value !== "0");
}

function talismanDbReadTemplates(nk: nkruntime.Nakama): TalismanLevelTemplate[] {
    const rows = nk.sqlQuery(`
      SELECT level, gold_cost::TEXT, success_rate_bps, materials
      FROM game_talisman_level_templates
      ORDER BY level ASC
    `, []);
    return rows.map((r: Record<string, unknown>) => ({
        level: Number(r.level),
        gold_cost: String(r.gold_cost || "0"),
        success_rate_bps: Number(r.success_rate_bps || 0),
        materials: (parseJsonb(r.materials) as TalismanMaterial[]) || []
    }));
}

function talismanBuildDynamicLevels(
    talismanId: number,
    maxLevel: number,
    baseStats: Record<string, number>,
    growthStats: Record<string, number>,
    templates: TalismanLevelTemplate[]
): TalismanCalculatedLevel[] {
    const levels: TalismanCalculatedLevel[] = [];
    const templateMap = new Map<number, TalismanLevelTemplate>();
    for (const t of templates) templateMap.set(t.level, t);

    const statKeys = Array.from(new Set([...Object.keys(baseStats || {}), ...Object.keys(growthStats || {})]));

    for (let lvl = 1; lvl <= maxLevel; lvl++) {
        const tmpl = templateMap.get(lvl) || {
            level: lvl,
            gold_cost: "0",
            success_rate_bps: 10000,
            materials: []
        };

        const attributes: TalismanAttribute[] = [];
        for (const key of statKeys) {
            const base = Number(baseStats[key] || 0);
            const inc = Number(growthStats[key] || 0);
            const total = Number((base + (lvl - 1) * inc).toFixed(6));
            attributes.push({ code: key, value: total });
        }

        // Map placeholder {fragment} to specific talisman fragment
        const resolvedMaterials = (tmpl.materials || []).map(m => ({
            item_id: m.item_id === "{fragment}" ? `talisman_fragment_${talismanId}` : m.item_id,
            quantity: String(m.quantity || "1")
        }));

        levels.push({
            level: lvl,
            gold_cost: String(tmpl.gold_cost || "0"),
            success_rate_bps: Number(tmpl.success_rate_bps || 0),
            materials: resolvedMaterials,
            attributes
        });
    }

    return levels;
}

function talismanValidateMaster(input: unknown): string {
    const tm = tmObject(input);
    const id = Number(tm.id);
    if (!Number.isInteger(id) || id < 1 || id > 1000) return "ID pháp bảo không hợp lệ";
    if (typeof tm.display_name !== "string" || !tm.display_name.trim() || tm.display_name.length > 100) return "Tên pháp bảo không hợp lệ";
    if (typeof tm.item_id !== "string" || !/^[a-z0-9_]{1,100}$/.test(tm.item_id)) return "item_id không hợp lệ";
    if (TALISMAN_QUALITIES.indexOf(String(tm.quality)) < 0) return "Phẩm cấp (quality) không hợp lệ";
    if (TALISMAN_TYPES.indexOf(String(tm.type)) < 0) return "Loại (type) không hợp lệ";
    if (TALISMAN_ELEMENTS.indexOf(String(tm.element)) < 0) return "Hệ ngũ hành (element) không hợp lệ";
    if (typeof tm.active !== "boolean") return "Trạng thái active không hợp lệ";
    if (!Number.isInteger(tm.max_level) || Number(tm.max_level) < 1 || Number(tm.max_level) > 100) {
        return "Max level phải từ 1 đến 100";
    }
    if (Number(tm.max_battle_uses || 0) < 1 || Number(tm.max_battle_uses || 0) > 99) {
        return "Số lần dùng mỗi trận phải từ 1 đến 99";
    }
    if (Number(tm.durability_cost_per_cast || 0) < 0 || Number(tm.durability_cost_per_battle || 0) < 0) {
        return "Độ bền tiêu hao không được âm";
    }
    if (Number(tm.repair_cost_per_point || 0) < 0) {
        return "Chi phí sửa chữa mỗi điểm không được âm";
    }
    return "";
}

function talismanValidateTemplates(input: unknown): string {
    if (!Array.isArray(input) || input.length === 0 || input.length > 100) {
        return "Danh sách cấp độ phải từ 1 đến 100 cấp";
    }
    for (let i = 0; i < input.length; i++) {
        const row = tmObject(input[i]);
        const prefix = `Level ${i + 1}: `;
        if (row.level !== i + 1 || !tmDecimal(row.gold_cost)) return prefix + "Vàng hoặc thứ tự level không hợp lệ";
        if (!Number.isInteger(row.success_rate_bps) || Number(row.success_rate_bps) < 0 || Number(row.success_rate_bps) > 10000) {
            return prefix + "Tỷ lệ phải từ 0 đến 100%";
        }
        if (!Array.isArray(row.materials) || row.materials.length > 20) return prefix + "Tối đa 20 nguyên liệu";
        const seen: string[] = [];
        for (const raw of row.materials) {
            const material = tmObject(raw);
            if (typeof material.item_id !== "string" || !material.item_id || material.item_id.length > 200 ||
                material.item_id === "talisman_enhance_charm" ||
                seen.indexOf(material.item_id) >= 0 || !tmDecimal(material.quantity, true)) {
                return prefix + "Nguyên liệu trùng, không hợp lệ hoặc số lượng phải dương";
            }
            seen.push(material.item_id);
        }
    }
    return "";
}

function talismanDbRead(nk: nkruntime.Nakama, id: number = 0, includeLevels: boolean = false): TalismanRecord[] {
    const rows = nk.sqlQuery(`
      SELECT id, item_id, display_name, tier, quality, type, element,
             description, skill_id, skill_name, skill_description,
             max_level, active, sort_order, max_battle_uses,
             durability_cost_per_cast, durability_cost_per_battle,
             repair_cost_per_point, severe_repair_item_id, severe_repair_item_quantity,
             base_stats, stat_growth
      FROM game_talismans
      WHERE ($1 = 0 OR id = $1)
      ORDER BY sort_order, id
    `, [id]);

    let templates: TalismanLevelTemplate[] = [];
    if (includeLevels && rows.length > 0) {
        templates = talismanDbReadTemplates(nk);
    }

    return rows.map((row: Record<string, unknown>) => {
        const tid = Number(row.id);
        const maxLevel = Number(row.max_level || 30);
        const baseStats = (parseJsonb(row.base_stats) as Record<string, number>) || {};
        const statGrowth = (parseJsonb(row.stat_growth) as Record<string, number>) || {};

        const record: TalismanRecord = {
            id: tid,
            item_id: String(row.item_id || `talisman_${tid}`),
            display_name: String(row.display_name),
            tier: String(row.tier || "Hạ phẩm"),
            quality: String(row.quality || "low"),
            type: String(row.type || "attack"),
            element: String(row.element || "none"),
            description: String(row.description || ""),
            skill_id: String(row.skill_id || ""),
            skill_name: String(row.skill_name || ""),
            skill_description: String(row.skill_description || ""),
            max_level: maxLevel,
            active: row.active === true,
            sort_order: Number(row.sort_order || tid),
            max_battle_uses: Number(row.max_battle_uses || 3),
            durability_cost_per_cast: Number(row.durability_cost_per_cast || 1),
            durability_cost_per_battle: Number(row.durability_cost_per_battle || 3),
            repair_cost_per_point: Number(row.repair_cost_per_point || 50),
            severe_repair_item_id: String(row.severe_repair_item_id || "talisman_heavenly_crystal"),
            severe_repair_item_quantity: Number(row.severe_repair_item_quantity || 2),
            base_stats: baseStats,
            stat_growth: statGrowth
        };

        if (includeLevels) {
            record.levels = talismanBuildDynamicLevels(tid, maxLevel, baseStats, statGrowth, templates);
        }

        return record;
    });
}

function talismanDbGet(nk: nkruntime.Nakama, id: number): TalismanRecord | null {
    const catalog = (nk as any).__c277Catalog;
    if (catalog) {
        if (!catalog.talismanDbById) catalog.talismanDbById = {};
        if (Object.prototype.hasOwnProperty.call(catalog.talismanDbById, id)) {
            return catalog.talismanDbById[id];
        }
    }
    const list = talismanDbRead(nk, id, true);
    const result = list.length > 0 ? list[0] : null;
    if (catalog) {
        if (!catalog.talismanDbById) catalog.talismanDbById = {};
        catalog.talismanDbById[id] = result;
    }
    return result;
}

function talismanAdminRpc(ctx: nkruntime.Context, nk: nkruntime.Nakama, payload: string, operation: string): string {
    if (!isConfigAdmin(ctx)) throw { message: "Forbidden", code: 7 };
    let request: unknown;
    try { request = JSON.parse(payload || "{}"); }
    catch (_) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    try {
        if (operation === "materials") {
            const req = tmObject(request), limit = Math.min(100, Math.max(1, Number(req.limit) || 30));
            const search = String(req.search || "").slice(0, 100), cursor = String(req.cursor || "").slice(0, 200);
            const rows = nk.sqlQuery(`
              SELECT id, display_name FROM game_items
              WHERE active = TRUE AND id <> 'talisman_enhance_charm'
                AND id > $1 AND (id ILIKE $2 OR display_name ILIKE $2)
              ORDER BY id LIMIT $3
            `, [cursor, "%" + search + "%", Math.floor(limit) + 1]);
            return JSON.stringify({
                success: true,
                data: {
                    items: rows.slice(0, limit),
                    next_cursor: rows.length > limit ? String(rows[limit - 1].id) : ""
                }
            });
        }
        if (operation === "list") return JSON.stringify({ success: true, data: talismanDbRead(nk, 0, false) });

        if (operation === "level_template_list") {
            return JSON.stringify({ success: true, data: talismanDbReadTemplates(nk) });
        }

        if (operation === "level_template_save") {
            const req = tmObject(request);
            const levels = req.levels;
            const error = talismanValidateTemplates(levels);
            if (error) return JSON.stringify({ success: false, code: 422, message: error });
            nk.sqlQuery("SELECT talisman_level_template_save_batch($1::jsonb, $2)", [JSON.stringify(levels), ctx.userId || "admin"]);
            return JSON.stringify({ success: true, data: talismanDbReadTemplates(nk) });
        }

        const req = tmObject(request);
        const id = Number(req.id || 0);
        if (!id) return JSON.stringify({ success: false, code: 400, message: "ID pháp bảo không hợp lệ" });

        if (operation === "save") {
            const error = talismanValidateMaster(request);
            if (error) return JSON.stringify({ success: false, code: 422, message: error });
            nk.sqlQuery("SELECT talisman_save_v2($1::jsonb, $2)", [JSON.stringify(request), ctx.userId || "admin"]);
        } else if (operation === "delete") {
            nk.sqlExec(`
              WITH disabled AS (UPDATE game_talismans SET active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING id)
              INSERT INTO talisman_admin_audit (actor, talisman_id, action)
              SELECT $2, id, 'disable' FROM disabled
            `, [id, ctx.userId || "admin"]);
        }
        const record = talismanDbGet(nk, id);
        return JSON.stringify(record ? { success: true, data: record } : { success: false, code: 404, message: "Không tìm thấy pháp bảo" });
    } catch (error) {
        const message = String(error instanceof Error ? error.message : error);
        return JSON.stringify({
            success: false,
            code: 422,
            message: message.indexOf("ID pháp bảo không hợp lệ") >= 0 ? "ID pháp bảo không hợp lệ" :
                     message.indexOf("Nguyên liệu") >= 0 ? "Nguyên liệu không tồn tại hoặc đã tắt" :
                     "Không thể đọc/lưu cấu hình pháp bảo; kiểm tra cấu hình dữ liệu"
        });
    }
}

function rpcAdminTalismanList(c: nkruntime.Context, _l: nkruntime.Logger, n: nkruntime.Nakama, p: string): string {
    return talismanAdminRpc(c, n, p, "list");
}
function rpcAdminTalismanGet(c: nkruntime.Context, _l: nkruntime.Logger, n: nkruntime.Nakama, p: string): string {
    return talismanAdminRpc(c, n, p, "get");
}
function rpcAdminTalismanSave(c: nkruntime.Context, _l: nkruntime.Logger, n: nkruntime.Nakama, p: string): string {
    return talismanAdminRpc(c, n, p, "save");
}
function rpcAdminTalismanDelete(c: nkruntime.Context, _l: nkruntime.Logger, n: nkruntime.Nakama, p: string): string {
    return talismanAdminRpc(c, n, p, "delete");
}
function rpcAdminTalismanMaterials(c: nkruntime.Context, _l: nkruntime.Logger, n: nkruntime.Nakama, p: string): string {
    return talismanAdminRpc(c, n, p, "materials");
}
function rpcAdminTalismanLevelTemplateList(c: nkruntime.Context, _l: nkruntime.Logger, n: nkruntime.Nakama, p: string): string {
    return talismanAdminRpc(c, n, p, "level_template_list");
}
function rpcAdminTalismanLevelTemplateSave(c: nkruntime.Context, _l: nkruntime.Logger, n: nkruntime.Nakama, p: string): string {
    return talismanAdminRpc(c, n, p, "level_template_save");
}

const getTalismanUpgradeState: nkruntime.RpcFunction = (ctx, _logger, nk, payload) => {
    if (!ctx.userId) throw { message: "Unauthenticated", code: 16 };
    const req = tmObject(JSON.parse(payload || "{}"));
    if (req.talisman_id === "all") return JSON.stringify({ success: true, talismans: talismanDbRead(nk, 0, false) });
    const id = Number(req.talisman_id || 0);
    const talisman = talismanDbGet(nk, id);
    return JSON.stringify(talisman ? { success: true, talisman } : { success: false, message: "Pháp bảo không tồn tại" });
};
