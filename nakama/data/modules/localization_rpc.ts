// C367: Multi-Language Localization System (vi / en / zh)
// Pure ES2017 compatible with Nakama Goja JS runtime (no Node built-ins).

const I18N_LOCALES: string[] = ["vi", "en", "zh"];
const I18N_DEFAULT_LOCALE = "vi";
const I18N_SCHEMA_VERSION = 1;

const I18N_CORE_MODULES: string[] = ["common", "auth", "error", "hud", "setting", "lore"];
const I18N_FEATURE_MODULES: string[] = [
    "hero", "skill", "item", "combat", "stage",
    "boss", "cultivation", "shop", "social", "tutorial"
];
const I18N_ALL_MODULES: string[] = I18N_CORE_MODULES.concat(I18N_FEATURE_MODULES);

const I18N_KEY_RE = /^[a-z0-9][a-z0-9_.-]{0,127}$/;

function i18nIsObj(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

function i18nIsValidLocale(locale: string): boolean {
    return I18N_LOCALES.indexOf(locale) >= 0;
}

function i18nIsValidModule(mod: string): boolean {
    return I18N_ALL_MODULES.indexOf(mod) >= 0;
}

function i18nIsValidKey(key: string): boolean {
    return I18N_KEY_RE.test(key);
}

// Deterministic FNV-1a 64-bit-ish (dual 32-bit) hash for content change detection.
function i18nComputeHash(input: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 ^= ch;
        h1 = (h1 + ((h1 << 1) + (h1 << 4) + (h1 << 7) + (h1 << 8) + (h1 << 24))) >>> 0;
        h2 ^= (ch + i) & 0xffff;
        h2 = (h2 + ((h2 << 1) + (h2 << 4) + (h2 << 7) + (h2 << 8) + (h2 << 24))) >>> 0;
    }
    return ("00000000" + h1.toString(16)).slice(-8) + ("00000000" + h2.toString(16)).slice(-8);
}

function i18nStableJson(map: Record<string, string>): string {
    const keys = Object.keys(map).sort();
    const parts: string[] = [];
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        parts.push(JSON.stringify(k) + ":" + JSON.stringify(map[k]));
    }
    return "{" + parts.join(",") + "}";
}

function i18nExtractPlaceholders(text: string): string[] {
    if (!text) return [];
    const seen: Record<string, boolean> = {};
    const out: string[] = [];
    const re = /\{([a-zA-Z0-9_]+)\}/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
        const name = match[1];
        if (!seen[name]) {
            seen[name] = true;
            out.push(name);
        }
    }
    out.sort();
    return out;
}

function i18nCheckPlaceholderWarnings(vi: string, en: string, zh: string): string[] {
    const warnings: string[] = [];
    const base = i18nExtractPlaceholders(vi);
    const compare = (label: string, text: string) => {
        if (!text || !text.trim()) return;
        const found = i18nExtractPlaceholders(text);
        if (found.join(",") !== base.join(",")) {
            warnings.push(
                `${label} placeholder mismatch: expected [${base.join(", ")}] got [${found.join(", ")}]`
            );
        }
    };
    compare("en", en);
    compare("zh", zh);
    return warnings;
}

function i18nBuildManifest(nk: nkruntime.Nakama): {
    schema_version: number;
    locales: Record<string, Record<string, number>>;
} {
    const locales: Record<string, Record<string, number>> = { vi: {}, en: {}, zh: {} };
    for (let i = 0; i < I18N_LOCALES.length; i++) {
        const loc = I18N_LOCALES[i];
        for (let j = 0; j < I18N_ALL_MODULES.length; j++) {
            locales[loc][I18N_ALL_MODULES[j]] = 0;
        }
    }
    try {
        const rows = nk.sqlQuery(
            `SELECT locale, module, version FROM lang_module_versions ORDER BY locale ASC, module ASC`,
            []
        );
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i] as Record<string, unknown>;
            const loc = String(r.locale || "");
            const mod = String(r.module || "");
            const ver = Number(r.version || 0);
            if (i18nIsValidLocale(loc) && i18nIsValidModule(mod)) {
                locales[loc][mod] = ver;
            }
        }
    } catch (_e) {
        // Table not initialized yet; return zeroed manifest.
    }
    return { schema_version: I18N_SCHEMA_VERSION, locales };
}

function i18nReadModuleBundle(
    nk: nkruntime.Nakama,
    locale: string,
    moduleName: string
): { version: number; payload: Record<string, string> } {
    const rows = nk.sqlQuery(
        `SELECT version, payload FROM lang_published_bundles WHERE locale = $1 AND module = $2 LIMIT 1`,
        [locale, moduleName]
    );
    if (rows.length > 0) {
        const r = rows[0] as Record<string, unknown>;
        const parsed = parseJsonb(r.payload);
        const map: Record<string, string> = {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const obj = parsed as Record<string, unknown>;
            const keys = Object.keys(obj);
            for (let i = 0; i < keys.length; i++) {
                map[keys[i]] = String(obj[keys[i]] ?? "");
            }
        }
        return { version: Number(r.version || 0), payload: map };
    }
    // Fallback: assemble from lang_keys when not published yet.
    const keyRows = nk.sqlQuery(
        `SELECT key, vi, en, zh FROM lang_keys WHERE module = $1 ORDER BY key ASC`,
        [moduleName]
    );
    const map: Record<string, string> = {};
    for (let i = 0; i < keyRows.length; i++) {
        const r = keyRows[i] as Record<string, unknown>;
        const k = String(r.key || "");
        const val = String(r[locale] || "");
        if (val.length > 0) {
            map[k] = val;
        }
    }
    return { version: 0, payload: map };
}

// ── Public HTTP RPCs ──

function rpcGetLangManifest(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string {
    const manifest = i18nBuildManifest(nk);
    return JSON.stringify({
        success: true,
        schema_version: manifest.schema_version,
        default_locale: I18N_DEFAULT_LOCALE,
        supported_locales: I18N_LOCALES,
        core_modules: I18N_CORE_MODULES,
        locales: manifest.locales
    });
}

function rpcGetLangBundle(
    _ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, error_code: "INVALID_JSON", message: "JSON không hợp lệ" }); }

    const locale = String(req.locale || I18N_DEFAULT_LOCALE).trim().toLowerCase();
    if (!i18nIsValidLocale(locale)) {
        return JSON.stringify({ success: false, code: 400, error_code: "INVALID_LOCALE", error_params: { locale }, message: `Ngôn ngữ không hợp lệ: ${locale}` });
    }

    let modules: string[] = [];
    if (Array.isArray(req.modules) && req.modules.length > 0) {
        for (let i = 0; i < req.modules.length; i++) {
            const m = String(req.modules[i] || "").trim().toLowerCase();
            if (!i18nIsValidModule(m)) {
                return JSON.stringify({ success: false, code: 400, error_code: "INVALID_MODULE", error_params: { module: m }, message: `Module không hợp lệ: ${m}` });
            }
            if (modules.indexOf(m) < 0) modules.push(m);
        }
    } else {
        modules = I18N_ALL_MODULES.slice();
    }

    const versions: Record<string, number> = {};
    const bundles: Record<string, Record<string, string>> = {};
    for (let i = 0; i < modules.length; i++) {
        const mod = modules[i];
        const res = i18nReadModuleBundle(nk, locale, mod);
        versions[mod] = res.version;
        bundles[mod] = res.payload;
    }

    return JSON.stringify({
        success: true,
        locale,
        versions,
        bundles
    });
}

// ── Admin RPCs ──

function i18nAssertAdmin(ctx: nkruntime.Context): void {
    if (!isConfigAdmin(ctx)) {
        throw { message: "Forbidden", code: 7 };
    }
}

function rpcAdminLangList(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const moduleFilter = String(req.module || "").trim().toLowerCase();
    const search = String(req.search || "").trim();
    const missingLocale = String(req.missing_locale || "").trim().toLowerCase();
    const limit = Math.min(200, Math.max(1, Number(req.limit) || 50));
    const offset = Math.max(0, Number(req.offset) || 0);

    const where: string[] = [];
    const params: unknown[] = [];

    if (moduleFilter && moduleFilter !== "all") {
        if (!i18nIsValidModule(moduleFilter)) {
            return JSON.stringify({ success: false, code: 400, message: `Module không hợp lệ: ${moduleFilter}` });
        }
        params.push(moduleFilter);
        where.push(`module = $${params.length}`);
    }
    if (search) {
        params.push("%" + search + "%");
        const p = `$${params.length}`;
        where.push(`(key ILIKE ${p} OR vi ILIKE ${p} OR en ILIKE ${p} OR zh ILIKE ${p})`);
    }
    if (missingLocale === "en") {
        where.push(`BTRIM(en) = ''`);
    } else if (missingLocale === "zh") {
        where.push(`BTRIM(zh) = ''`);
    }

    const whereSql = where.length > 0 ? "WHERE " + where.join(" AND ") : "";
    const countRows = nk.sqlQuery(`SELECT COUNT(*)::INT AS total FROM lang_keys ${whereSql}`, params);
    const total = countRows.length > 0 ? Number((countRows[0] as Record<string, unknown>).total || 0) : 0;

    const dataParams = params.concat([limit, offset]);
    const rows = nk.sqlQuery(
        `SELECT module, key, vi, en, zh, note, updated_by, updated_at::TEXT AS updated_at
         FROM lang_keys ${whereSql}
         ORDER BY module ASC, key ASC
         LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
        dataParams
    );

    const items = rows.map((raw: Record<string, unknown>) => {
        const vi = String(raw.vi || "");
        const en = String(raw.en || "");
        const zh = String(raw.zh || "");
        return {
            module: String(raw.module || ""),
            key: String(raw.key || ""),
            vi,
            en,
            zh,
            note: String(raw.note || ""),
            updated_by: String(raw.updated_by || ""),
            updated_at: String(raw.updated_at || ""),
            placeholder_warnings: i18nCheckPlaceholderWarnings(vi, en, zh)
        };
    });

    const statsRows = nk.sqlQuery(
        `SELECT
            COUNT(*)::INT AS total_keys,
            COUNT(*) FILTER (WHERE BTRIM(en) <> '')::INT AS translated_en,
            COUNT(*) FILTER (WHERE BTRIM(zh) <> '')::INT AS translated_zh
         FROM lang_keys`,
        []
    );
    const st = (statsRows[0] || {}) as Record<string, unknown>;

    return JSON.stringify({
        success: true,
        total,
        limit,
        offset,
        items,
        stats: {
            total_keys: Number(st.total_keys || 0),
            translated_en: Number(st.translated_en || 0),
            translated_zh: Number(st.translated_zh || 0)
        }
    });
}

function rpcAdminLangUpsert(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const mod = String(req.module || "").trim().toLowerCase();
    const key = String(req.key || "").trim();
    const vi = String(req.vi ?? "");
    const en = String(req.en ?? "");
    const zh = String(req.zh ?? "");
    const note = String(req.note ?? "").slice(0, 500);

    if (!i18nIsValidModule(mod)) {
        return JSON.stringify({ success: false, code: 422, message: `Module không hợp lệ: ${mod}` });
    }
    if (!i18nIsValidKey(key)) {
        return JSON.stringify({ success: false, code: 422, message: `Key không hợp lệ (dùng snake_case): ${key}` });
    }
    if (!vi.trim()) {
        return JSON.stringify({ success: false, code: 422, message: "Nội dung tiếng Việt (vi) không được để trống" });
    }

    const actor = String(ctx.userId || "admin");
    nk.sqlExec(
        `INSERT INTO lang_keys (module, key, vi, en, zh, note, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (module, key) DO UPDATE SET
            vi = EXCLUDED.vi,
            en = EXCLUDED.en,
            zh = EXCLUDED.zh,
            note = EXCLUDED.note,
            updated_by = EXCLUDED.updated_by,
            updated_at = NOW()`,
        [mod, key, vi, en, zh, note, actor]
    );

    const placeholderWarnings = i18nCheckPlaceholderWarnings(vi, en, zh);
    return JSON.stringify({
        success: true,
        item: {
            module: mod,
            key,
            vi,
            en,
            zh,
            note,
            updated_by: actor,
            updated_at: new Date().toISOString(),
            placeholder_warnings: placeholderWarnings
        },
        placeholder_warnings: placeholderWarnings
    });
}

function rpcAdminLangBulkUpsert(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const rawItems = Array.isArray(req.items) ? req.items : [];
    if (rawItems.length === 0) {
        return JSON.stringify({ success: false, code: 422, message: "Danh sách items rỗng" });
    }
    if (rawItems.length > 1000) {
        return JSON.stringify({ success: false, code: 422, message: "Tối đa 1000 key mỗi lần import" });
    }

    const actor = String(ctx.userId || "admin");
    let upserted = 0;
    const errors: string[] = [];

    for (let i = 0; i < rawItems.length; i++) {
        const it = i18nIsObj(rawItems[i]);
        const mod = String(it.module || "").trim().toLowerCase();
        const key = String(it.key || "").trim();
        const vi = String(it.vi ?? "");
        const en = String(it.en ?? "");
        const zh = String(it.zh ?? "");
        const note = String(it.note ?? "").slice(0, 500);

        if (!i18nIsValidModule(mod)) {
            errors.push(`#${i + 1}: module không hợp lệ (${mod})`);
            continue;
        }
        if (!i18nIsValidKey(key)) {
            errors.push(`#${i + 1}: key không hợp lệ (${key})`);
            continue;
        }
        if (!vi.trim()) {
            errors.push(`#${i + 1}: ${mod}.${key} thiếu nội dung vi`);
            continue;
        }

        nk.sqlExec(
            `INSERT INTO lang_keys (module, key, vi, en, zh, note, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
             ON CONFLICT (module, key) DO UPDATE SET
                vi = EXCLUDED.vi,
                en = EXCLUDED.en,
                zh = EXCLUDED.zh,
                note = EXCLUDED.note,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()`,
            [mod, key, vi, en, zh, note, actor]
        );
        upserted++;
    }

    return JSON.stringify({
        success: true,
        upserted,
        errors
    });
}

function rpcAdminLangDelete(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const mod = String(req.module || "").trim().toLowerCase();
    const key = String(req.key || "").trim();
    if (!i18nIsValidModule(mod) || !i18nIsValidKey(key)) {
        return JSON.stringify({ success: false, code: 422, message: "Module hoặc key không hợp lệ" });
    }

    nk.sqlExec(`DELETE FROM lang_keys WHERE module = $1 AND key = $2`, [mod, key]);
    return JSON.stringify({ success: true, module: mod, key });
}

function rpcAdminLangManifest(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string {
    i18nAssertAdmin(ctx);
    const manifest = i18nBuildManifest(nk);
    const counts = nk.sqlQuery(
        `SELECT
            module,
            COUNT(*)::INT AS total_keys,
            COUNT(*) FILTER (WHERE BTRIM(en) <> '')::INT AS translated_en,
            COUNT(*) FILTER (WHERE BTRIM(zh) <> '')::INT AS translated_zh
         FROM lang_keys
         GROUP BY module`,
        []
    );
    const countMap: Record<string, { total: number; en: number; zh: number }> = {};
    for (let i = 0; i < counts.length; i++) {
        const r = counts[i] as Record<string, unknown>;
        countMap[String(r.module || "")] = {
            total: Number(r.total_keys || 0),
            en: Number(r.translated_en || 0),
            zh: Number(r.translated_zh || 0)
        };
    }

    const versionRows = nk.sqlQuery(
        `SELECT locale, module, version, content_hash, published_at::TEXT AS published_at
         FROM lang_module_versions`,
        []
    );
    const hashMap: Record<string, string> = {};
    const verMap: Record<string, number> = {};
    for (let i = 0; i < versionRows.length; i++) {
        const r = versionRows[i] as Record<string, unknown>;
        const k = `${String(r.locale || "")}:${String(r.module || "")}`;
        hashMap[k] = String(r.content_hash || "");
        verMap[k] = Number(r.version || 0);
    }

    const allRows = nk.sqlQuery(`SELECT module, key, vi, en, zh FROM lang_keys ORDER BY module ASC, key ASC`, []);
    const draftMaps: Record<string, Record<string, Record<string, string>>> = { vi: {}, en: {}, zh: {} };
    for (let i = 0; i < allRows.length; i++) {
        const r = allRows[i] as Record<string, unknown>;
        const mod = String(r.module || "");
        const key = String(r.key || "");
        for (let l = 0; l < I18N_LOCALES.length; l++) {
            const loc = I18N_LOCALES[l];
            const val = String(r[loc] || "");
            if (val.length > 0) {
                if (!draftMaps[loc][mod]) draftMaps[loc][mod] = {};
                draftMaps[loc][mod][key] = val;
            }
        }
    }

    const moduleStatuses = I18N_ALL_MODULES.map(mod => {
        const c = countMap[mod] || { total: 0, en: 0, zh: 0 };
        const dirtyLocales: string[] = [];
        for (let l = 0; l < I18N_LOCALES.length; l++) {
            const loc = I18N_LOCALES[l];
            const jsonStr = i18nStableJson(draftMaps[loc][mod] || {});
            const nextHash = i18nComputeHash(jsonStr);
            const curHash = hashMap[`${loc}:${mod}`] || "";
            if (nextHash !== curHash && (c.total > 0 || curHash.length > 0)) {
                dirtyLocales.push(loc);
            }
        }
        return {
            module: mod,
            is_core: I18N_CORE_MODULES.indexOf(mod) >= 0,
            total_keys: c.total,
            translated_en: c.en,
            translated_zh: c.zh,
            versions: {
                vi: verMap[`vi:${mod}`] || 0,
                en: verMap[`en:${mod}`] || 0,
                zh: verMap[`zh:${mod}`] || 0
            },
            dirty_locales: dirtyLocales
        };
    });

    return JSON.stringify({
        success: true,
        schema_version: manifest.schema_version,
        locales: manifest.locales,
        modules: moduleStatuses
    });
}

function rpcAdminLangPublish(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    i18nAssertAdmin(ctx);
    let req: Record<string, unknown> = {};
    try { req = i18nIsObj(JSON.parse(payload || "{}")); }
    catch (_e) { return JSON.stringify({ success: false, code: 400, message: "JSON không hợp lệ" }); }

    const targetModules = Array.isArray(req.modules) && req.modules.length > 0
        ? req.modules.map(m => String(m || "").trim().toLowerCase()).filter(i18nIsValidModule)
        : I18N_ALL_MODULES.slice();
    const targetLocales = Array.isArray(req.locales) && req.locales.length > 0
        ? req.locales.map(l => String(l || "").trim().toLowerCase()).filter(i18nIsValidLocale)
        : I18N_LOCALES.slice();

    const published: Array<{ locale: string; module: string; version: number }> = [];
    const unchanged: Array<{ locale: string; module: string; version: number }> = [];

    const existingRows = nk.sqlQuery(
        `SELECT locale, module, version, content_hash FROM lang_module_versions`,
        []
    );
    const existingMap: Record<string, { version: number; hash: string }> = {};
    for (let i = 0; i < existingRows.length; i++) {
        const r = existingRows[i] as Record<string, unknown>;
        existingMap[`${String(r.locale || "")}:${String(r.module || "")}`] = {
            version: Number(r.version || 0),
            hash: String(r.content_hash || "")
        };
    }

    for (let i = 0; i < targetModules.length; i++) {
        const mod = targetModules[i];
        const rows = nk.sqlQuery(
            `SELECT key, vi, en, zh FROM lang_keys WHERE module = $1 ORDER BY key ASC`,
            [mod]
        );
        for (let l = 0; l < targetLocales.length; l++) {
            const loc = targetLocales[l];
            const map: Record<string, string> = {};
            for (let k = 0; k < rows.length; k++) {
                const r = rows[k] as Record<string, unknown>;
                const val = String(r[loc] || "");
                if (val.length > 0) map[String(r.key || "")] = val;
            }
            const jsonStr = i18nStableJson(map);
            const nextHash = i18nComputeHash(jsonStr);
            const keyId = `${loc}:${mod}`;
            const prev = existingMap[keyId];
            if (prev && prev.hash === nextHash) {
                unchanged.push({ locale: loc, module: mod, version: prev.version });
                continue;
            }
            const nextVersion = prev ? prev.version + 1 : 1;
            nk.sqlExec(
                `INSERT INTO lang_module_versions (locale, module, version, content_hash, published_at)
                 VALUES ($1, $2, $3, $4, NOW())
                 ON CONFLICT (locale, module) DO UPDATE SET
                    version = EXCLUDED.version,
                    content_hash = EXCLUDED.content_hash,
                    published_at = NOW()`,
                [loc, mod, nextVersion, nextHash]
            );
            nk.sqlExec(
                `INSERT INTO lang_published_bundles (locale, module, version, payload, published_at)
                 VALUES ($1, $2, $3, $4::jsonb, NOW())
                 ON CONFLICT (locale, module) DO UPDATE SET
                    version = EXCLUDED.version,
                    payload = EXCLUDED.payload,
                    published_at = NOW()`,
                [loc, mod, nextVersion, jsonStr]
            );
            published.push({ locale: loc, module: mod, version: nextVersion });
        }
    }

    return JSON.stringify({
        success: true,
        published,
        unchanged,
        manifest: i18nBuildManifest(nk)
    });
}

function rpcAdminLangExportSeed(
    ctx: nkruntime.Context,
    _logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    _payload: string
): string {
    i18nAssertAdmin(ctx);
    const manifest = i18nBuildManifest(nk);
    const bundles: Record<string, Record<string, Record<string, string>>> = { vi: {}, en: {}, zh: {} };
    for (let l = 0; l < I18N_LOCALES.length; l++) {
        const loc = I18N_LOCALES[l];
        for (let m = 0; m < I18N_ALL_MODULES.length; m++) {
            const mod = I18N_ALL_MODULES[m];
            const res = i18nReadModuleBundle(nk, loc, mod);
            bundles[loc][mod] = res.payload;
        }
    }
    return JSON.stringify({
        success: true,
        schema_version: manifest.schema_version,
        manifest,
        bundles
    });
}
