// C273 + v2 Shared Level Template: unlimited elements, master data + shared progression templates, backward compatible.
interface SpiritRootMaterial { item_id: string; quantity: string; }
interface SpiritRootAttribute { code: string; value: number; }
interface SpiritRootLevel {
    level: number; gold_cost: string; success_rate_bps: number;
    materials: SpiritRootMaterial[]; attributes: SpiritRootAttribute[];
}
interface SpiritRootLevelTemplate {
    level: number; gold_cost: string; success_rate_bps: number;
    base_amplification_pct: number; materials: SpiritRootMaterial[];
}
interface SpiritRoot {
    id: string; display_name: string; description: string; icon_id: string;
    max_level: number; active: boolean; sort_order: number;
    material_prefix?: string; amplification_multiplier?: number; use_template?: boolean;
    levels: SpiritRootLevel[];
}
const SPIRIT_ROOT_IDS = ["metal", "wood", "water", "fire", "earth"];
const SPIRIT_ROOT_SAFE_MAX = "9007199254740991";

function srObject(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function srValidId(value: unknown): value is string {
    return typeof value === "string" && /^[a-z0-9_]{2,50}$/.test(value) && value !== "all";
}
function srDecimal(value: unknown, positive: boolean = false): value is string {
    return typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) &&
        (value.length < 16 || (value.length === 16 && value <= SPIRIT_ROOT_SAFE_MAX)) && (!positive || value !== "0");
}

function srValidateMaster(input: unknown): string {
    const root = srObject(input);
    if (!srValidId(root.id)) return "ID linh căn không hợp lệ (chỉ gồm a-z, 0-9, _, dài 2-50 ký tự)";
    if (typeof root.display_name !== "string" || !root.display_name.trim() || root.display_name.length > 100 ||
        typeof root.description !== "string" || root.description.length > 2000 || typeof root.icon_id !== "string" || root.icon_id.length > 200 ||
        typeof root.active !== "boolean" || !Number.isInteger(root.sort_order) || Math.abs(Number(root.sort_order)) > 100000) {
        return "Thông tin linh căn không hợp lệ";
    }
    if (!Number.isInteger(root.max_level) || Number(root.max_level) < 1 || Number(root.max_level) > 100) {
        return "Max level phải từ 1 đến 100";
    }
    if (root.material_prefix !== undefined && (typeof root.material_prefix !== "string" || (root.material_prefix !== "" && !/^[a-z0-9_]{1,50}$/.test(root.material_prefix)))) {
        return "Tiền tố nguyên liệu không hợp lệ";
    }
    if (root.amplification_multiplier !== undefined) {
        const mult = Number(root.amplification_multiplier);
        if (!Number.isFinite(mult) || mult < 0 || mult > 100) return "Hệ số khuếch đại không hợp lệ (0 - 100)";
    }
    return "";
}

function srValidate(input: unknown): string {
    const masterErr = srValidateMaster(input);
    if (masterErr) return masterErr;
    const root = srObject(input);
    if (!Array.isArray(root.levels) || root.levels.length !== Number(root.max_level)) {
        return "Cần đủ các level từ 1 đến max level (tối đa 100)";
    }
    for (let i = 0; i < root.levels.length; i++) {
        const row = srObject(root.levels[i]), prefix = `Level ${i + 1}: `;
        if (row.level !== i + 1 || !srDecimal(row.gold_cost)) return prefix + "Vàng hoặc thứ tự level không hợp lệ";
        if (!Number.isInteger(row.success_rate_bps) || Number(row.success_rate_bps) < 0 || Number(row.success_rate_bps) > 10000) return prefix + "Tỷ lệ phải từ 0 đến 100%";
        if (!Array.isArray(row.materials) || row.materials.length > 20) return prefix + "Tối đa 20 nguyên liệu";
        const seen: string[] = [];
        for (const raw of row.materials) {
            const material = srObject(raw);
            if (typeof material.item_id !== "string" || !material.item_id || material.item_id.length > 200 || material.item_id === "element_enlightenment_charm" ||
                seen.indexOf(material.item_id) >= 0 || !srDecimal(material.quantity, true)) return prefix + "Nguyên liệu trùng, không hợp lệ hoặc số lượng phải dương";
            seen.push(material.item_id);
        }
        if (!Array.isArray(row.attributes) || row.attributes.length !== 1) return prefix + "Cần một thuộc tính khuếch đại Thiên Phú";
        const attribute = srObject(row.attributes[0]);
        if (attribute.code !== "affinity_amplification_pct" || typeof attribute.value !== "number" || !Number.isFinite(attribute.value) || attribute.value < 0 || attribute.value > 100000) return prefix + "Khuếch đại không hợp lệ";
    }
    return "";
}

function srValidateTemplates(input: unknown): string {
    if (!Array.isArray(input) || input.length < 1 || input.length > 100) {
        return "Danh sách cấp độ chung phải từ 1 đến 100 cấp";
    }
    for (let i = 0; i < input.length; i++) {
        const row = srObject(input[i]), prefix = `Level ${i + 1}: `;
        if (row.level !== i + 1 || !srDecimal(row.gold_cost)) return prefix + "Vàng hoặc thứ tự level không hợp lệ";
        if (!Number.isInteger(row.success_rate_bps) || Number(row.success_rate_bps) < 0 || Number(row.success_rate_bps) > 10000) return prefix + "Tỷ lệ phải từ 0 đến 100%";
        const amp = Number(row.base_amplification_pct);
        if (!Number.isFinite(amp) || amp < 0 || amp > 100000) return prefix + "Khuếch đại gốc không hợp lệ";
        if (!Array.isArray(row.materials) || row.materials.length > 20) return prefix + "Tối đa 20 nguyên liệu";
        const seen: string[] = [];
        for (const raw of row.materials) {
            const material = srObject(raw);
            if (typeof material.item_id !== "string" || !material.item_id || material.item_id.length > 200 || material.item_id === "element_enlightenment_charm" ||
                seen.indexOf(material.item_id) >= 0 || !srDecimal(material.quantity, true)) {
                return prefix + "Nguyên liệu trùng, không hợp lệ hoặc số lượng phải dương";
            }
            seen.push(material.item_id);
        }
    }
    return "";
}

function createSpiritRootTables(nk: nkruntime.Nakama): void {
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS game_spirit_roots (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', icon_id TEXT NOT NULL DEFAULT '',
      max_level INT NOT NULL CHECK(max_level BETWEEN 1 AND 100),active BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order INT NOT NULL DEFAULT 0,
      material_prefix TEXT NOT NULL DEFAULT '',
      amplification_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0,
      use_template BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`, []);
    nk.sqlExec(`ALTER TABLE game_spirit_roots DROP CONSTRAINT IF EXISTS game_spirit_roots_id_check`, []);
    nk.sqlExec(`ALTER TABLE game_spirit_roots ADD COLUMN IF NOT EXISTS material_prefix TEXT NOT NULL DEFAULT ''`, []);
    nk.sqlExec(`ALTER TABLE game_spirit_roots ADD COLUMN IF NOT EXISTS amplification_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0`, []);
    nk.sqlExec(`ALTER TABLE game_spirit_roots ADD COLUMN IF NOT EXISTS use_template BOOLEAN NOT NULL DEFAULT FALSE`, []);

    nk.sqlExec(`CREATE TABLE IF NOT EXISTS game_spirit_root_levels (
      root_id TEXT NOT NULL REFERENCES game_spirit_roots(id) ON DELETE CASCADE,
      level INT NOT NULL CHECK(level BETWEEN 1 AND 100),
      gold_cost BIGINT NOT NULL CHECK(gold_cost BETWEEN 0 AND 9007199254740991),
      success_rate_bps INT NOT NULL CHECK(success_rate_bps BETWEEN 0 AND 10000),
      materials JSONB NOT NULL,attributes JSONB NOT NULL,PRIMARY KEY(root_id,level))`, []);

    nk.sqlExec(`CREATE TABLE IF NOT EXISTS game_spirit_root_level_templates (
      level INT PRIMARY KEY CHECK(level BETWEEN 1 AND 100),
      gold_cost BIGINT NOT NULL CHECK(gold_cost BETWEEN 0 AND 9007199254740991),
      success_rate_bps INT NOT NULL CHECK(success_rate_bps BETWEEN 0 AND 10000),
      base_amplification_pct DOUBLE PRECISION NOT NULL CHECK(base_amplification_pct >= 0 AND base_amplification_pct <= 100000),
      materials JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`, []);

    nk.sqlExec(`CREATE TABLE IF NOT EXISTS spirit_root_admin_audit (
      id BIGSERIAL PRIMARY KEY,actor TEXT NOT NULL,root_id TEXT NOT NULL,action TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`, []);

    // Legacy full-root save (preserves seed.ts & per-root custom override support)
    nk.sqlExec(`CREATE OR REPLACE FUNCTION spirit_root_save(body JSONB,who TEXT,seed_only BOOLEAN DEFAULT FALSE)
      RETURNS BOOLEAN LANGUAGE plpgsql AS $sr$
      DECLARE old_max INT; row JSONB; mat JSONB; r_prefix TEXT;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('spirit_root:' || (body->>'id')));
        SELECT max_level INTO old_max FROM game_spirit_roots WHERE id=body->>'id' FOR UPDATE;
        IF seed_only AND old_max IS NOT NULL THEN RETURN FALSE; END IF;
        IF old_max IS NOT NULL AND (body->>'max_level')::INT < old_max THEN
          RAISE EXCEPTION 'Không được giảm max level đã lưu'; END IF;
        FOR row IN SELECT value FROM jsonb_array_elements(body->'levels') LOOP
          FOR mat IN SELECT value FROM jsonb_array_elements(row->'materials') LOOP
            IF NOT EXISTS(SELECT 1 FROM game_items WHERE id=mat->>'item_id' AND active=TRUE) THEN
              RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %',mat->>'item_id'; END IF;
          END LOOP;
        END LOOP;
        r_prefix := COALESCE(NULLIF(TRIM(body->>'material_prefix'), ''), body->>'id');
        INSERT INTO game_spirit_roots(id,display_name,description,icon_id,max_level,active,sort_order,material_prefix,amplification_multiplier,use_template)
          VALUES(body->>'id',body->>'display_name',body->>'description',body->>'icon_id',(body->>'max_level')::INT,(body->>'active')::BOOLEAN,(body->>'sort_order')::INT,
                 r_prefix, COALESCE((body->>'amplification_multiplier')::DOUBLE PRECISION, 1.0), FALSE)
          ON CONFLICT(id) DO UPDATE SET display_name=EXCLUDED.display_name,description=EXCLUDED.description,
            icon_id=EXCLUDED.icon_id,max_level=EXCLUDED.max_level,active=EXCLUDED.active,sort_order=EXCLUDED.sort_order,
            material_prefix=EXCLUDED.material_prefix,amplification_multiplier=EXCLUDED.amplification_multiplier,use_template=FALSE,updated_at=NOW();
        DELETE FROM game_spirit_root_levels WHERE root_id=body->>'id';
        INSERT INTO game_spirit_root_levels(root_id,level,gold_cost,success_rate_bps,materials,attributes)
          SELECT body->>'id',(r->>'level')::INT,(r->>'gold_cost')::BIGINT,
            (r->>'success_rate_bps')::INT,r->'materials',r->'attributes' FROM jsonb_array_elements(body->'levels') r;
        IF NOT seed_only THEN INSERT INTO spirit_root_admin_audit(actor,root_id,action) VALUES(who,body->>'id','save'); END IF;
        RETURN TRUE;
      END $sr$`, []);

    // v2 Master Data save (uses shared level templates)
    nk.sqlExec(`CREATE OR REPLACE FUNCTION spirit_root_save_v2(body JSONB, who TEXT)
      RETURNS BOOLEAN LANGUAGE plpgsql AS $sr$
      DECLARE r_id TEXT; r_prefix TEXT; old_max INT; new_max INT; tmpl RECORD; mat JSONB; resolved_id TEXT;
      BEGIN
        r_id := body->>'id';
        IF r_id IS NULL OR r_id !~ '^[a-z0-9_]{2,50}$' OR r_id = 'all' THEN
          RAISE EXCEPTION 'ID linh căn không hợp lệ';
        END IF;
        r_prefix := COALESCE(NULLIF(TRIM(body->>'material_prefix'), ''), r_id);
        new_max := COALESCE((body->>'max_level')::INT, 30);
        PERFORM pg_advisory_xact_lock(hashtext('spirit_root:' || r_id));
        SELECT max_level INTO old_max FROM game_spirit_roots WHERE id = r_id FOR UPDATE;
        IF old_max IS NOT NULL AND new_max < old_max THEN
          RAISE EXCEPTION 'Không được giảm max level đã lưu';
        END IF;
        IF (SELECT COUNT(*) FROM game_spirit_root_level_templates WHERE level BETWEEN 1 AND new_max) < new_max THEN
          RAISE EXCEPTION 'Lộ trình cấp độ chung chưa cấu hình đủ đến cấp %', new_max;
        END IF;
        IF COALESCE((body->>'active')::BOOLEAN, TRUE) THEN
          FOR tmpl IN SELECT level, materials FROM game_spirit_root_level_templates WHERE level BETWEEN 1 AND new_max LOOP
            FOR mat IN SELECT value FROM jsonb_array_elements(tmpl.materials) LOOP
              resolved_id := REPLACE(mat->>'item_id', '{element}', r_prefix);
              IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = resolved_id AND active = TRUE) THEN
                RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', resolved_id;
              END IF;
            END LOOP;
          END LOOP;
        END IF;
        INSERT INTO game_spirit_roots(id,display_name,description,icon_id,max_level,active,sort_order,material_prefix,amplification_multiplier,use_template,updated_at)
          VALUES(r_id,body->>'display_name',COALESCE(body->>'description',''),COALESCE(NULLIF(TRIM(body->>'icon_id'),''),r_id),
                 new_max,COALESCE((body->>'active')::BOOLEAN,TRUE),COALESCE((body->>'sort_order')::INT,0),
                 r_prefix,COALESCE((body->>'amplification_multiplier')::DOUBLE PRECISION,1.0),TRUE,NOW())
          ON CONFLICT(id) DO UPDATE SET
            display_name=EXCLUDED.display_name,description=EXCLUDED.description,icon_id=EXCLUDED.icon_id,
            max_level=EXCLUDED.max_level,active=EXCLUDED.active,sort_order=EXCLUDED.sort_order,
            material_prefix=EXCLUDED.material_prefix,amplification_multiplier=EXCLUDED.amplification_multiplier,
            use_template=TRUE,updated_at=NOW();
        INSERT INTO spirit_root_admin_audit(actor,root_id,action) VALUES(COALESCE(who,'system'),r_id,'save_master_v2');
        RETURN TRUE;
      END $sr$`, []);

    // v2 Shared Level Templates batch save
    nk.sqlExec(`CREATE OR REPLACE FUNCTION spirit_root_level_template_save_batch(levels JSONB, who TEXT)
      RETURNS BOOLEAN LANGUAGE plpgsql AS $sr$
      DECLARE row JSONB; mat JSONB; lvl INT; new_cap INT; highest_root_max INT; root_rec RECORD; resolved_id TEXT;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('spirit_root_level_templates'));
        new_cap := COALESCE(jsonb_array_length(levels), 0);
        IF new_cap < 1 OR new_cap > 100 THEN RAISE EXCEPTION 'Lộ trình cấp độ phải từ 1 đến 100 cấp'; END IF;
        SELECT COALESCE(MAX(max_level), 0) INTO highest_root_max FROM game_spirit_roots WHERE use_template = TRUE;
        IF new_cap < highest_root_max THEN
          RAISE EXCEPTION 'Không được giảm dưới max level (%) đang áp dụng cho các linh căn', highest_root_max;
        END IF;
        FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
          FOR mat IN SELECT value FROM jsonb_array_elements(row->'materials') LOOP
            IF POSITION('{element}' IN (mat->>'item_id')) > 0 THEN
              FOR root_rec IN SELECT id, COALESCE(NULLIF(TRIM(material_prefix),''),id) AS prefix FROM game_spirit_roots WHERE active = TRUE AND use_template = TRUE LOOP
                resolved_id := REPLACE(mat->>'item_id', '{element}', root_rec.prefix);
                IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = resolved_id AND active = TRUE) THEN
                  RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', resolved_id;
                END IF;
              END LOOP;
            ELSE
              IF NOT EXISTS (SELECT 1 FROM game_items WHERE id = mat->>'item_id' AND active = TRUE) THEN
                RAISE EXCEPTION 'Nguyên liệu không tồn tại hoặc đã tắt: %', mat->>'item_id';
              END IF;
            END IF;
          END LOOP;
        END LOOP;
        DELETE FROM game_spirit_root_level_templates;
        FOR row IN SELECT value FROM jsonb_array_elements(levels) LOOP
          lvl := (row->>'level')::INT;
          INSERT INTO game_spirit_root_level_templates(level,gold_cost,success_rate_bps,base_amplification_pct,materials,updated_at)
            VALUES(lvl,(row->>'gold_cost')::BIGINT,(row->>'success_rate_bps')::INT,(row->>'base_amplification_pct')::DOUBLE PRECISION,COALESCE(row->'materials','[]'::jsonb),NOW());
        END LOOP;
        INSERT INTO spirit_root_admin_audit(actor,root_id,action) VALUES(COALESCE(who,'system'),'_templates_','save_level_templates');
        RETURN TRUE;
      END $sr$`, []);
}

function srReadTemplates(nk: nkruntime.Nakama): SpiritRootLevelTemplate[] {
    const rows = nk.sqlQuery(`
      SELECT level, gold_cost::TEXT, success_rate_bps, base_amplification_pct, materials
      FROM game_spirit_root_level_templates
      ORDER BY level ASC
    `, []);
    return rows.map((row: Record<string, unknown>) => ({
        level: Number(row.level),
        gold_cost: String(row.gold_cost || "0"),
        success_rate_bps: Number(row.success_rate_bps || 0),
        base_amplification_pct: Number(row.base_amplification_pct || 0),
        materials: (parseJsonb(row.materials) as SpiritRootMaterial[]) || []
    }));
}

function srBuildDynamicLevels(
    prefix: string,
    maxLevel: number,
    multiplier: number,
    templates: SpiritRootLevelTemplate[]
): SpiritRootLevel[] {
    const byLevel = new Map<number, SpiritRootLevelTemplate>();
    for (const tmpl of templates) byLevel.set(tmpl.level, tmpl);
    const levels: SpiritRootLevel[] = [];
    for (let lvl = 1; lvl <= maxLevel; lvl++) {
        const tmpl = byLevel.get(lvl);
        if (!tmpl) break;
        const amp = Number((tmpl.base_amplification_pct * multiplier).toFixed(2));
        levels.push({
            level: lvl,
            gold_cost: String(tmpl.gold_cost),
            success_rate_bps: Number(tmpl.success_rate_bps),
            materials: (tmpl.materials || []).map((m) => ({
                item_id: String(m.item_id).replace(/\{element\}/g, prefix),
                quantity: String(m.quantity)
            })),
            attributes: [{ code: "affinity_amplification_pct", value: amp }]
        });
    }
    return levels;
}

function srRead(nk: nkruntime.Nakama, id: string = ""): SpiritRoot[] {
    const rows = nk.sqlQuery(`SELECT r.id,r.display_name,r.description,r.icon_id,r.max_level,r.active,r.sort_order,
      r.material_prefix,r.amplification_multiplier,r.use_template,
      COALESCE(jsonb_agg(jsonb_build_object('level',l.level,'gold_cost',l.gold_cost::TEXT,
        'success_rate_bps',l.success_rate_bps,'materials',l.materials,'attributes',l.attributes) ORDER BY l.level)
        FILTER(WHERE l.level IS NOT NULL),'[]'::jsonb) AS levels
      FROM game_spirit_roots r LEFT JOIN game_spirit_root_levels l ON l.root_id=r.id
      WHERE ($1='' OR r.id=$1) GROUP BY r.id ORDER BY r.sort_order,r.id`, [id]);

    const needsTemplates = rows.some((row: Record<string, unknown>) => row.use_template === true);
    const templates = needsTemplates ? srReadTemplates(nk) : [];

    return rows.map((row: Record<string, unknown>) => {
        const rootId = String(row.id);
        const maxLevel = Number(row.max_level);
        const prefix = String(row.material_prefix || "") || rootId;
        const multiplier = row.amplification_multiplier !== undefined && row.amplification_multiplier !== null
            ? Number(row.amplification_multiplier) : 1.0;
        const useTemplate = row.use_template === true;

        return {
            id: rootId,
            display_name: String(row.display_name),
            description: String(row.description),
            icon_id: String(row.icon_id),
            max_level: maxLevel,
            active: row.active === true,
            sort_order: Number(row.sort_order),
            material_prefix: prefix,
            amplification_multiplier: multiplier,
            use_template: useTemplate,
            levels: useTemplate
                ? srBuildDynamicLevels(prefix, maxLevel, multiplier, templates)
                : (parseJsonb(row.levels) as SpiritRootLevel[])
        };
    });
}

function srCurrentRoots(nk: nkruntime.Nakama): SpiritRoot[] {
    const catalog = (nk as any).__c277Catalog;
    if (catalog && Array.isArray(catalog.validatedSpiritRoots)) {
        return catalog.validatedSpiritRoots;
    }
    const roots = srRead(nk);
    const hasAllBase = SPIRIT_ROOT_IDS.every((base) => roots.some((root) => root.id === base));
    if (!hasAllBase || roots.some(root => !!srValidate(root))) {
        throw new Error("Cấu hình linh căn chưa đầy đủ hoặc không hợp lệ");
    }
    if (catalog) {
        catalog.validatedSpiritRoots = roots;
    }
    return roots;
}

function srOverlayProgression(nk: nkruntime.Nakama, progression: Record<string, unknown>): Record<string, unknown> {
    persistentLevelingValue(progression.persistent_leveling);
    const roots = srCurrentRoots(nk), rootLevels: Record<string, Record<string, number>> = {};
    for (const root of roots) {
        rootLevels[root.id] = {"0": 0};
        for (const level of root.levels) rootLevels[root.id][String(level.level)] = level.attributes[0].value;
    }
    progression.spirit_roots = roots;
    progression.element_upgrade = Object.assign({}, srObject(progression.element_upgrade), {max_level: Math.max(...roots.map(r => r.max_level))});
    progression.element_combat = Object.assign({}, srObject(progression.element_combat), {root_levels: rootLevels});
    return progression;
}

function srAdminRpc(ctx: nkruntime.Context,nk: nkruntime.Nakama,payload: string,operation: string): string {
    if (!isConfigAdmin(ctx)) throw {message:"Forbidden",code:7};
    let request: unknown;
    try { request = JSON.parse(payload || "{}"); } catch (_) { return JSON.stringify({success:false,code:400,message:"JSON không hợp lệ"}); }
    try {
        if (operation === "materials") {
            const req = srObject(request), limit = Math.min(100, Math.max(1, Number(req.limit) || 30));
            const search = String(req.search || "").slice(0,100), cursor = String(req.cursor || "").slice(0,200);
            const rows = nk.sqlQuery(`SELECT id,display_name FROM game_items WHERE active=TRUE AND id<>'element_enlightenment_charm'
              AND id>$1 AND (id ILIKE $2 OR display_name ILIKE $2) ORDER BY id LIMIT $3`, [cursor,"%"+search+"%",Math.floor(limit)+1]);
            return JSON.stringify({success:true,data:{items:rows.slice(0,limit),next_cursor:rows.length>limit?String(rows[limit-1].id):""}});
        }
        if (operation === "list") return JSON.stringify({success:true,data:srRead(nk)});
        if (operation === "level_template_list") return JSON.stringify({success:true,data:srReadTemplates(nk)});
        if (operation === "level_template_save") {
            const levels = srObject(request).levels;
            const error = srValidateTemplates(levels);
            if (error) return JSON.stringify({success:false,code:422,message:error});
            nk.sqlQuery("SELECT spirit_root_level_template_save_batch($1::jsonb,$2)",[JSON.stringify(levels),ctx.userId || "admin"]);
            return JSON.stringify({success:true,data:srReadTemplates(nk)});
        }
        const reqObj = srObject(request);
        const id = String(reqObj.id || "");
        if (!srValidId(id)) return JSON.stringify({success:false,code:400,message:"Linh căn không hợp lệ"});
        if (operation === "save") {
            if (Array.isArray(reqObj.levels) && reqObj.use_template !== true) {
                const error = srValidate(request); if (error) return JSON.stringify({success:false,code:422,message:error});
                nk.sqlQuery("SELECT spirit_root_save($1::jsonb,$2,FALSE)",[JSON.stringify(request),ctx.userId]);
            } else {
                const error = srValidateMaster(request); if (error) return JSON.stringify({success:false,code:422,message:error});
                nk.sqlQuery("SELECT spirit_root_save_v2($1::jsonb,$2)",[JSON.stringify(request),ctx.userId || "admin"]);
            }
        } else if (operation === "delete") {
            nk.sqlExec(`WITH disabled AS (UPDATE game_spirit_roots SET active=FALSE,updated_at=NOW() WHERE id=$1 RETURNING id)
              INSERT INTO spirit_root_admin_audit(actor,root_id,action) SELECT $2,id,'disable' FROM disabled`,[id,ctx.userId]);
        }
        const root = srRead(nk,id)[0];
        return JSON.stringify(root ? {success:true,data:root} : {success:false,code:404,message:"Không tìm thấy linh căn"});
    } catch (error) {
        const message = String(error instanceof Error ? error.message : error);
        return JSON.stringify({success:false,code:422,message:message.indexOf("Không được giảm")>=0?message:message.indexOf("Nguyên liệu")>=0?message:message.indexOf("Lộ trình")>=0?message:"Không thể đọc/lưu cấu hình linh căn; kiểm tra cấu hình và catalog nguyên liệu"});
    }
}
function rpcAdminSpiritRootList(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"list");}
function rpcAdminSpiritRootGet(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"get");}
function rpcAdminSpiritRootSave(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"save");}
function rpcAdminSpiritRootDelete(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"delete");}
function rpcAdminSpiritRootMaterials(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"materials");}
function rpcAdminSpiritRootLevelTemplateList(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"level_template_list");}
function rpcAdminSpiritRootLevelTemplateSave(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"level_template_save");}
const getElementUpgradeState: nkruntime.RpcFunction = (ctx,_logger,nk,payload) => {
    if (!ctx.userId) throw {message:"Unauthenticated",code:16};
    const req = srObject(JSON.parse(payload || "{}"));
    if (req.element === "all") return JSON.stringify({success:true,roots:srCurrentRoots(nk)});
    const root = srCurrentRoots(nk).find(row => row.id === req.element);
    return JSON.stringify(root ? {success:true,root} : {success:false,message:"Linh căn không hợp lệ"});
};
