// Lore System RPCs (4-layer architecture: DB -> Nakama -> Godot -> Web Admin).
// Pure ES2017 compatible with Nakama Goja JS runtime (no Node built-ins).
// Note: `format` stores ONLY UI display parameters (text_color, tag_color, outline_color,
// font_size, tag_font_size, font_weight). All localized text lives in `lang_keys` (module='lore').

const LORE_ID_RE = /^lore_[a-z0-9_]{1,60}$/;
const LORE_HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

const LORE_TYPES: string[] = [
    "general", "login", "campaign",
    "arc_1", "arc_2", "arc_3", "arc_4", "arc_5",
    "arc_6", "arc_7", "arc_8", "arc_9", "arc_10",
    "tribulation", "tower", "ruins", "thien_dao"
];

const LORE_FONT_WEIGHTS: string[] = ["regular", "medium", "bold"];

const LORE_FORMAT_ALLOWED_KEYS: string[] = [
    "text_color", "tag_color", "outline_color",
    "font_size", "tag_font_size", "font_weight"
];

function loreValidateId(id: string): boolean {
    return LORE_ID_RE.test(id);
}

function loreValidateType(type: string): boolean {
    return LORE_TYPES.indexOf(type) >= 0;
}

function loreValidateFormat(raw: unknown): { ok: boolean; value: Record<string, unknown>; error?: string } {
    if (raw === undefined || raw === null) {
        return { ok: true, value: {} };
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, value: {}, error: "LORE_FORMAT_INVALID: format phải là JSON object" };
    }
    const obj = raw as Record<string, unknown>;
    const keys = Object.keys(obj);
    const out: Record<string, unknown> = {};

    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (LORE_FORMAT_ALLOWED_KEYS.indexOf(k) < 0) {
            return {
                ok: false,
                value: {},
                error: `LORE_FORMAT_INVALID: field không hợp lệ '${k}' (chỉ hỗ trợ màu chữ, màu nhãn, màu viền, cỡ chữ, độ đậm)`
            };
        }
        const v = obj[k];
        if (v === undefined || v === null || v === "") {
            continue;
        }
        if (k === "text_color" || k === "tag_color" || k === "outline_color") {
            const color = String(v).trim();
            if (!LORE_HEX_COLOR_RE.test(color)) {
                return { ok: false, value: {}, error: `LORE_FORMAT_INVALID: '${k}' phải có dạng #RRGGBB` };
            }
            out[k] = color.toUpperCase();
        } else if (k === "font_size") {
            const num = Number(v);
            if (!isFinite(num) || Math.floor(num) !== num || num < 14 || num > 32) {
                return { ok: false, value: {}, error: "LORE_FORMAT_INVALID: 'font_size' phải là số nguyên từ 14 đến 32" };
            }
            out[k] = num;
        } else if (k === "tag_font_size") {
            const num = Number(v);
            if (!isFinite(num) || Math.floor(num) !== num || num < 12 || num > 28) {
                return { ok: false, value: {}, error: "LORE_FORMAT_INVALID: 'tag_font_size' phải là số nguyên từ 12 đến 28" };
            }
            out[k] = num;
        } else if (k === "font_weight") {
            const w = String(v).trim().toLowerCase();
            if (LORE_FONT_WEIGHTS.indexOf(w) < 0) {
                return { ok: false, value: {}, error: "LORE_FORMAT_INVALID: 'font_weight' chỉ nhận regular, medium hoặc bold" };
            }
            out[k] = w;
        }
    }

    return { ok: true, value: out };
}

function loreParseFormatJson(raw: unknown): Record<string, unknown> {
    if (typeof raw === "string") {
        try {
            const parsed = JSON.parse(raw);
            return i18nIsObj(parsed);
        } catch (_e) {
            return {};
        }
    }
    return i18nIsObj(raw);
}

function rpcGetLoreCatalog(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string {
    const rows = nk.sqlQuery(
        `SELECT id, type, format, weight
         FROM lore_entries
         WHERE enabled = true
         ORDER BY sort_order ASC, id ASC`,
        []
    );
    const entries: Array<Record<string, unknown>> = [];
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i] as Record<string, unknown>;
        entries.push({
            id: String(r.id || ""),
            type: String(r.type || "general"),
            format: loreParseFormatJson(r.format),
            weight: Number(r.weight || 1)
        });
    }
    const version = i18nComputeHash(JSON.stringify(entries));
    return JSON.stringify({
        success: true,
        version,
        entries
    });
}

function rpcAdminLoreList(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const typeFilter = String(req.type || "all").trim().toLowerCase();
    const enabledFilter = req.enabled;
    const search = String(req.search || "").trim().toLowerCase();

    const where: string[] = [];
    const params: unknown[] = [];
    let pIdx = 1;

    if (typeFilter && typeFilter !== "all") {
        if (!loreValidateType(typeFilter)) {
            return JSON.stringify({ success: false, code: 422, message: `Type không hợp lệ: ${typeFilter}` });
        }
        where.push(`l.type = $${pIdx++}`);
        params.push(typeFilter);
    }

    if (enabledFilter === true || enabledFilter === false) {
        where.push(`l.enabled = $${pIdx++}`);
        params.push(enabledFilter);
    }

    if (search.length > 0) {
        where.push(`(
            LOWER(l.id) LIKE $${pIdx}
            OR LOWER(COALESCE(kc.vi, '')) LIKE $${pIdx}
            OR LOWER(COALESCE(kc.en, '')) LIKE $${pIdx}
            OR LOWER(COALESCE(kc.zh, '')) LIKE $${pIdx}
            OR LOWER(COALESCE(kt.vi, '')) LIKE $${pIdx}
            OR LOWER(COALESCE(kt.en, '')) LIKE $${pIdx}
            OR LOWER(COALESCE(kt.zh, '')) LIKE $${pIdx}
        )`);
        params.push(`%${search}%`);
        pIdx++;
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = nk.sqlQuery(
        `SELECT
            l.id,
            l.type,
            l.format,
            l.weight,
            l.enabled,
            l.sort_order,
            l.updated_at::TEXT AS updated_at,
            COALESCE(kc.vi, '') AS content_vi,
            COALESCE(kc.en, '') AS content_en,
            COALESCE(kc.zh, '') AS content_zh,
            COALESCE(kt.vi, '') AS tag_vi,
            COALESCE(kt.en, '') AS tag_en,
            COALESCE(kt.zh, '') AS tag_zh
         FROM lore_entries l
         LEFT JOIN lang_keys kc ON kc.module = 'lore' AND kc.key = l.id || '_content'
         LEFT JOIN lang_keys kt ON kt.module = 'lore' AND kt.key = l.id || '_tag'
         ${whereSql}
         ORDER BY l.sort_order ASC, l.id ASC`,
        params
    );

    const items: Array<Record<string, unknown>> = [];
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i] as Record<string, unknown>;
        items.push({
            id: String(r.id || ""),
            type: String(r.type || "general"),
            format: loreParseFormatJson(r.format),
            weight: Number(r.weight || 1),
            enabled: Boolean(r.enabled),
            sort_order: Number(r.sort_order || 0),
            updated_at: String(r.updated_at || ""),
            texts: {
                content: {
                    vi: String(r.content_vi || ""),
                    en: String(r.content_en || ""),
                    zh: String(r.content_zh || "")
                },
                tag: {
                    vi: String(r.tag_vi || ""),
                    en: String(r.tag_en || ""),
                    zh: String(r.tag_zh || "")
                }
            }
        });
    }

    return JSON.stringify({
        success: true,
        total: items.length,
        items
    });
}

function rpcAdminLoreUpsert(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const entry = i18nIsObj(req.entry);
    const texts = i18nIsObj(req.texts);
    const content = i18nIsObj(texts.content);
    const tag = i18nIsObj(texts.tag);

    const id = String(entry.id || "").trim().toLowerCase();
    const type = String(entry.type || "general").trim().toLowerCase();
    const weight = entry.weight === undefined ? 1 : Number(entry.weight);
    const enabled = entry.enabled === undefined ? true : Boolean(entry.enabled);
    const sortOrder = entry.sort_order === undefined ? 0 : Number(entry.sort_order);

    if (!loreValidateId(id)) {
        return JSON.stringify({ success: false, code: 422, message: `ID không hợp lệ (dùng lore_snake_case): ${id}` });
    }
    if (!loreValidateType(type)) {
        return JSON.stringify({ success: false, code: 422, message: `Type không hợp lệ: ${type}` });
    }
    if (!isFinite(weight) || Math.floor(weight) !== weight || weight < 1 || weight > 100) {
        return JSON.stringify({ success: false, code: 422, message: "Weight phải là số nguyên từ 1 đến 100" });
    }
    if (!isFinite(sortOrder) || Math.floor(sortOrder) !== sortOrder) {
        return JSON.stringify({ success: false, code: 422, message: "sort_order phải là số nguyên" });
    }

    const fmtCheck = loreValidateFormat(entry.format);
    if (!fmtCheck.ok) {
        return JSON.stringify({ success: false, code: 422, message: fmtCheck.error || "LORE_FORMAT_INVALID" });
    }

    const contentVi = String(content.vi ?? "").trim();
    const contentEn = String(content.en ?? "").trim();
    const contentZh = String(content.zh ?? "").trim();
    if (!contentVi) {
        return JSON.stringify({ success: false, code: 422, message: "Nội dung tiếng Việt (content.vi) không được để trống" });
    }

    const tagVi = String(tag.vi ?? "").trim();
    const tagEn = String(tag.en ?? "").trim();
    const tagZh = String(tag.zh ?? "").trim();
    if (!tagVi && (tagEn.length > 0 || tagZh.length > 0)) {
        return JSON.stringify({ success: false, code: 422, message: "Khi nhập nhãn cổ tịch (en/zh), vui lòng nhập cả nhãn tiếng Việt (tag.vi)" });
    }

    const actor = String(ctx.userId || "admin");
    const fmtJson = JSON.stringify(fmtCheck.value);

    nk.sqlExec(
        `INSERT INTO lore_entries (id, type, format, weight, enabled, sort_order, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, NOW())
         ON CONFLICT (id) DO UPDATE SET
            type = EXCLUDED.type,
            format = EXCLUDED.format,
            weight = EXCLUDED.weight,
            enabled = EXCLUDED.enabled,
            sort_order = EXCLUDED.sort_order,
            updated_at = NOW()`,
        [id, type, fmtJson, weight, enabled, sortOrder]
    );

    nk.sqlExec(
        `INSERT INTO lang_keys (module, key, vi, en, zh, note, updated_by, updated_at)
         VALUES ('lore', $1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (module, key) DO UPDATE SET
            vi = EXCLUDED.vi,
            en = EXCLUDED.en,
            zh = EXCLUDED.zh,
            note = EXCLUDED.note,
            updated_by = EXCLUDED.updated_by,
            updated_at = NOW()`,
        [`${id}_content`, contentVi, contentEn, contentZh, `Lore content (${type})`, actor]
    );

    if (tagVi.length > 0) {
        nk.sqlExec(
            `INSERT INTO lang_keys (module, key, vi, en, zh, note, updated_by, updated_at)
             VALUES ('lore', $1, $2, $3, $4, $5, $6, NOW())
             ON CONFLICT (module, key) DO UPDATE SET
                vi = EXCLUDED.vi,
                en = EXCLUDED.en,
                zh = EXCLUDED.zh,
                note = EXCLUDED.note,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()`,
            [`${id}_tag`, tagVi, tagEn, tagZh, `Lore tag (${type})`, actor]
        );
    } else if (tagEn.length === 0 && tagZh.length === 0) {
        nk.sqlExec(`DELETE FROM lang_keys WHERE module = 'lore' AND key = $1`, [`${id}_tag`]);
    }

    const warnings = i18nCheckPlaceholderWarnings(contentVi, contentEn, contentZh)
        .concat(tagVi ? i18nCheckPlaceholderWarnings(tagVi, tagEn, tagZh) : []);

    return JSON.stringify({
        success: true,
        item: {
            id,
            type,
            format: fmtCheck.value,
            weight,
            enabled,
            sort_order: sortOrder,
            updated_at: new Date().toISOString(),
            texts: {
                content: { vi: contentVi, en: contentEn, zh: contentZh },
                tag: { vi: tagVi, en: tagEn, zh: tagZh }
            }
        },
        placeholder_warnings: warnings
    });
}

function rpcAdminLoreDelete(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const id = String(req.id || "").trim().toLowerCase();
    if (!loreValidateId(id)) {
        return JSON.stringify({ success: false, code: 422, message: `ID không hợp lệ: ${id}` });
    }

    nk.sqlExec(`DELETE FROM lore_entries WHERE id = $1`, [id]);
    nk.sqlExec(
        `DELETE FROM lang_keys WHERE module = 'lore' AND key IN ($1, $2)`,
        [`${id}_content`, `${id}_tag`]
    );

    return JSON.stringify({ success: true, id });
}
