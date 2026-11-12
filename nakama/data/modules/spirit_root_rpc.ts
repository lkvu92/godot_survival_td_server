// C273: one current configuration; no draft/release/cache.
interface SpiritRootMaterial { item_id: string; quantity: string; }
interface SpiritRootAttribute { code: string; value: number; }
interface SpiritRootLevel {
    level: number; gold_cost: string; success_rate_bps: number;
    materials: SpiritRootMaterial[]; attributes: SpiritRootAttribute[];
}
interface SpiritRoot {
    id: string; display_name: string; description: string; icon_id: string;
    max_level: number; active: boolean; sort_order: number; levels: SpiritRootLevel[];
}
const SPIRIT_ROOT_IDS = ["metal", "wood", "water", "fire", "earth"];
const SPIRIT_ROOT_SAFE_MAX = "9007199254740991";
function srObject(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function srDecimal(value: unknown, positive: boolean = false): value is string {
    return typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) &&
        (value.length < 16 || (value.length === 16 && value <= SPIRIT_ROOT_SAFE_MAX)) && (!positive || value !== "0");
}
function srValidate(input: unknown): string {
    const root = srObject(input);
    if (SPIRIT_ROOT_IDS.indexOf(String(root.id)) < 0) return "Linh căn không được hỗ trợ";
    if (typeof root.display_name !== "string" || !root.display_name.trim() || root.display_name.length > 100 ||
        typeof root.description !== "string" || root.description.length > 2000 || typeof root.icon_id !== "string" || root.icon_id.length > 200 ||
        typeof root.active !== "boolean" || !Number.isInteger(root.sort_order) || Math.abs(Number(root.sort_order)) > 100000) return "Thông tin linh căn không hợp lệ";
    if (!Number.isInteger(root.max_level) || Number(root.max_level) < 1 || Number(root.max_level) > 100 ||
        !Array.isArray(root.levels) || root.levels.length !== root.max_level) return "Cần đủ các level từ 1 đến max level (tối đa 100)";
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

function createSpiritRootTables(nk: nkruntime.Nakama): void {
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS game_spirit_roots (
      id TEXT PRIMARY KEY CHECK (id IN ('metal','wood','water','fire','earth')),
      display_name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', icon_id TEXT NOT NULL DEFAULT '',
      max_level INT NOT NULL CHECK(max_level BETWEEN 1 AND 100),active BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order INT NOT NULL DEFAULT 0,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`, []);
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS game_spirit_root_levels (
      root_id TEXT NOT NULL REFERENCES game_spirit_roots(id) ON DELETE CASCADE,
      level INT NOT NULL CHECK(level BETWEEN 1 AND 100),
      gold_cost BIGINT NOT NULL CHECK(gold_cost BETWEEN 0 AND 9007199254740991),
      success_rate_bps INT NOT NULL CHECK(success_rate_bps BETWEEN 0 AND 10000),
      materials JSONB NOT NULL,attributes JSONB NOT NULL,PRIMARY KEY(root_id,level))`, []);
    nk.sqlExec(`CREATE TABLE IF NOT EXISTS spirit_root_admin_audit (
      id BIGSERIAL PRIMARY KEY,actor TEXT NOT NULL,root_id TEXT NOT NULL,action TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`, []);
    // One SQL transaction owns locking, item validation, complete replacement and audit.
    nk.sqlExec(`CREATE OR REPLACE FUNCTION spirit_root_save(body JSONB,who TEXT,seed_only BOOLEAN DEFAULT FALSE)
      RETURNS BOOLEAN LANGUAGE plpgsql AS $sr$
      DECLARE old_max INT; row JSONB; mat JSONB;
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
        INSERT INTO game_spirit_roots(id,display_name,description,icon_id,max_level,active,sort_order)
          VALUES(body->>'id',body->>'display_name',body->>'description',body->>'icon_id',(body->>'max_level')::INT,(body->>'active')::BOOLEAN,(body->>'sort_order')::INT)
          ON CONFLICT(id) DO UPDATE SET display_name=EXCLUDED.display_name,description=EXCLUDED.description,
            icon_id=EXCLUDED.icon_id,max_level=EXCLUDED.max_level,active=EXCLUDED.active,sort_order=EXCLUDED.sort_order,updated_at=NOW();
        DELETE FROM game_spirit_root_levels WHERE root_id=body->>'id';
        INSERT INTO game_spirit_root_levels(root_id,level,gold_cost,success_rate_bps,materials,attributes)
          SELECT body->>'id',(r->>'level')::INT,(r->>'gold_cost')::BIGINT,
            (r->>'success_rate_bps')::INT,r->'materials',r->'attributes' FROM jsonb_array_elements(body->'levels') r;
        IF NOT seed_only THEN INSERT INTO spirit_root_admin_audit(actor,root_id,action) VALUES(who,body->>'id','save'); END IF;
        RETURN TRUE;
      END $sr$`, []);
}

function srRead(nk: nkruntime.Nakama, id: string = ""): SpiritRoot[] {
    const rows = nk.sqlQuery(`SELECT r.id,r.display_name,r.description,r.icon_id,r.max_level,r.active,r.sort_order,
      COALESCE(jsonb_agg(jsonb_build_object('level',l.level,'gold_cost',l.gold_cost::TEXT,
        'success_rate_bps',l.success_rate_bps,'materials',l.materials,'attributes',l.attributes) ORDER BY l.level)
        FILTER(WHERE l.level IS NOT NULL),'[]'::jsonb) AS levels
      FROM game_spirit_roots r LEFT JOIN game_spirit_root_levels l ON l.root_id=r.id
      WHERE ($1='' OR r.id=$1) GROUP BY r.id ORDER BY r.sort_order,r.id`, [id]);
    return rows.map((row: Record<string, unknown>) => ({
        id: String(row.id), display_name: String(row.display_name), description: String(row.description), icon_id: String(row.icon_id),
        max_level: Number(row.max_level), active: row.active === true, sort_order: Number(row.sort_order),
        levels: parseJsonb(row.levels) as SpiritRootLevel[]
    }));
}
function srCurrentRoots(nk: nkruntime.Nakama): SpiritRoot[] {
    const roots = srRead(nk);
    if (roots.length !== 5 || roots.some(root => !!srValidate(root))) throw new Error("Cấu hình linh căn chưa đầy đủ hoặc không hợp lệ");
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
        const id = String(srObject(request).id || "");
        if (SPIRIT_ROOT_IDS.indexOf(id) < 0) return JSON.stringify({success:false,code:400,message:"Linh căn không hợp lệ"});
        if (operation === "save") {
            const error = srValidate(request); if (error) return JSON.stringify({success:false,code:422,message:error});
            nk.sqlQuery("SELECT spirit_root_save($1::jsonb,$2,FALSE)",[JSON.stringify(request),ctx.userId]);
        } else if (operation === "delete") {
            // Updating only active prevents an unrelated concurrent save from being overwritten.
            nk.sqlExec(`WITH disabled AS (UPDATE game_spirit_roots SET active=FALSE,updated_at=NOW() WHERE id=$1 RETURNING id)
              INSERT INTO spirit_root_admin_audit(actor,root_id,action) SELECT $2,id,'disable' FROM disabled`,[id,ctx.userId]);
        }
        const root = srRead(nk,id)[0];
        return JSON.stringify(root ? {success:true,data:root} : {success:false,code:404,message:"Không tìm thấy linh căn"});
    } catch (error) {
        const message = String(error instanceof Error ? error.message : error);
        return JSON.stringify({success:false,code:422,message:message.indexOf("Không được giảm")>=0?"Không được giảm max level đã lưu":message.indexOf("Nguyên liệu")>=0?"Nguyên liệu không tồn tại hoặc đã tắt":"Không thể đọc/lưu cấu hình linh căn; kiểm tra cấu hình và catalog nguyên liệu"});
    }
}
function rpcAdminSpiritRootList(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"list");}
function rpcAdminSpiritRootGet(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"get");}
function rpcAdminSpiritRootSave(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"save");}
function rpcAdminSpiritRootDelete(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"delete");}
function rpcAdminSpiritRootMaterials(c:nkruntime.Context,_l:nkruntime.Logger,n:nkruntime.Nakama,p:string):string{return srAdminRpc(c,n,p,"materials");}
const getElementUpgradeState: nkruntime.RpcFunction = (ctx,_logger,nk,payload) => {
    if (!ctx.userId) throw {message:"Unauthenticated",code:16};
    const req = srObject(JSON.parse(payload || "{}"));
    if (req.element === "all") return JSON.stringify({success:true,roots:srCurrentRoots(nk)});
    const root = srCurrentRoots(nk).find(row => row.id === req.element);
    return JSON.stringify(root ? {success:true,root} : {success:false,message:"Linh căn không hợp lệ"});
};
