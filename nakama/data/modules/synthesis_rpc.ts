/**
 * C368: Item Synthesis System (Ghép Vật Phẩm).
 * Authoritative 1-way 3 -> 1 stone/material synthesis with independent server RNG rolls,
 * Gold cost, idempotency, economy ledger audit (NĐ 147), and telemetry logging.
 *
 * Excluded per product decision: talisman_heavenly_crystal (Thiên Tinh).
 */

const SYNTHESIS_CONFIG_KEY = "synthesis";
const SYNTHESIS_REQUEST_COLLECTION = "player_item_requests";
const SYNTHESIS_DEFAULT_MAX_BATCH = 999;

interface SynthesisCategory {
    id: string;
    label_key: string;
}

interface SynthesisRecipe {
    id: string;
    category: string;
    source_item_id: string;
    target_item_id: string;
    tier_step: "low_to_medium" | "medium_to_high";
    input_qty: number;
    output_qty: number;
    success_rate: number;
    gold_cost: number;
    enabled: boolean;
}

interface SynthesisConfig {
    version: number;
    max_batch: number;
    categories: SynthesisCategory[];
    recipes: SynthesisRecipe[];
}

const DEFAULT_SYNTHESIS_CONFIG: SynthesisConfig = {
    version: 1,
    max_batch: SYNTHESIS_DEFAULT_MAX_BATCH,
    categories: [
        { id: "linh_can", label_key: "synthesis_cat_linh_can" },
        { id: "huyen_thiet", label_key: "synthesis_cat_huyen_thiet" },
        { id: "phap_tac", label_key: "synthesis_cat_phap_tac" }
    ],
    recipes: [
        // Linh Căn Thạch (5 hệ): Hạ -> Trung (80%, 2,500 Gold), Trung -> Thượng (70%, 5,000 Gold)
        { id: "synth_stone_earth_low", category: "linh_can", source_item_id: "stone_earth_low", target_item_id: "stone_earth_medium", tier_step: "low_to_medium", input_qty: 3, output_qty: 1, success_rate: 0.8, gold_cost: 2500, enabled: true },
        { id: "synth_stone_earth_medium", category: "linh_can", source_item_id: "stone_earth_medium", target_item_id: "rune_earth_high", tier_step: "medium_to_high", input_qty: 3, output_qty: 1, success_rate: 0.7, gold_cost: 5000, enabled: true },
        { id: "synth_stone_fire_low", category: "linh_can", source_item_id: "stone_fire_low", target_item_id: "stone_fire_medium", tier_step: "low_to_medium", input_qty: 3, output_qty: 1, success_rate: 0.8, gold_cost: 2500, enabled: true },
        { id: "synth_stone_fire_medium", category: "linh_can", source_item_id: "stone_fire_medium", target_item_id: "rune_fire_high", tier_step: "medium_to_high", input_qty: 3, output_qty: 1, success_rate: 0.7, gold_cost: 5000, enabled: true },
        { id: "synth_stone_metal_low", category: "linh_can", source_item_id: "stone_metal_low", target_item_id: "stone_metal_medium", tier_step: "low_to_medium", input_qty: 3, output_qty: 1, success_rate: 0.8, gold_cost: 2500, enabled: true },
        { id: "synth_stone_metal_medium", category: "linh_can", source_item_id: "stone_metal_medium", target_item_id: "rune_metal_high", tier_step: "medium_to_high", input_qty: 3, output_qty: 1, success_rate: 0.7, gold_cost: 5000, enabled: true },
        { id: "synth_stone_water_low", category: "linh_can", source_item_id: "stone_water_low", target_item_id: "stone_water_medium", tier_step: "low_to_medium", input_qty: 3, output_qty: 1, success_rate: 0.8, gold_cost: 2500, enabled: true },
        { id: "synth_stone_water_medium", category: "linh_can", source_item_id: "stone_water_medium", target_item_id: "rune_water_high", tier_step: "medium_to_high", input_qty: 3, output_qty: 1, success_rate: 0.7, gold_cost: 5000, enabled: true },
        { id: "synth_stone_wood_low", category: "linh_can", source_item_id: "stone_wood_low", target_item_id: "stone_wood_medium", tier_step: "low_to_medium", input_qty: 3, output_qty: 1, success_rate: 0.8, gold_cost: 2500, enabled: true },
        { id: "synth_stone_wood_medium", category: "linh_can", source_item_id: "stone_wood_medium", target_item_id: "rune_wood_high", tier_step: "medium_to_high", input_qty: 3, output_qty: 1, success_rate: 0.7, gold_cost: 5000, enabled: true },
        // Huyền Thiết: Hạ -> Trung (80%, 2,500 Gold), Trung -> Thượng (70%, 5,000 Gold)
        { id: "synth_huyen_thiet_ha", category: "huyen_thiet", source_item_id: "huyen_thiet_ha", target_item_id: "huyen_thiet_trung", tier_step: "low_to_medium", input_qty: 3, output_qty: 1, success_rate: 0.8, gold_cost: 2500, enabled: true },
        { id: "synth_huyen_thiet_trung", category: "huyen_thiet", source_item_id: "huyen_thiet_trung", target_item_id: "huyen_thiet_thuong", tier_step: "medium_to_high", input_qty: 3, output_qty: 1, success_rate: 0.7, gold_cost: 5000, enabled: true },
        // Mảnh Vỡ Pháp Tắc: Hạ -> Trung (80%, 2,500 Gold), Trung -> Thượng (70%, 5,000 Gold)
        { id: "synth_law_fragment_low", category: "phap_tac", source_item_id: "law_fragment_low", target_item_id: "law_fragment_medium", tier_step: "low_to_medium", input_qty: 3, output_qty: 1, success_rate: 0.8, gold_cost: 2500, enabled: true },
        { id: "synth_law_fragment_medium", category: "phap_tac", source_item_id: "law_fragment_medium", target_item_id: "law_fragment_high", tier_step: "medium_to_high", input_qty: 3, output_qty: 1, success_rate: 0.7, gold_cost: 5000, enabled: true }
    ]
};

function synthesisCloneDefaultConfig(): SynthesisConfig {
    return JSON.parse(JSON.stringify(DEFAULT_SYNTHESIS_CONFIG)) as SynthesisConfig;
}

function synthesisValidateConfig(raw: any): SynthesisConfig | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rawRecipes = Array.isArray(raw.recipes) ? raw.recipes : null;
    if (!rawRecipes || rawRecipes.length === 0) return null;
    const maxBatch = Math.floor(Number(raw.max_batch || SYNTHESIS_DEFAULT_MAX_BATCH));
    if (!Number.isSafeInteger(maxBatch) || maxBatch < 1 || maxBatch > 9999) return null;
    const categories: SynthesisCategory[] = Array.isArray(raw.categories) && raw.categories.length > 0
        ? raw.categories
            .filter((c: any) => c && typeof c.id === "string" && c.id.trim().length > 0)
            .map((c: any) => ({
                id: String(c.id).trim(),
                label_key: typeof c.label_key === "string" && c.label_key.trim().length > 0
                    ? String(c.label_key).trim()
                    : "synthesis_cat_" + String(c.id).trim()
            }))
        : JSON.parse(JSON.stringify(DEFAULT_SYNTHESIS_CONFIG.categories));
    const seenIds: Record<string, boolean> = {};
    const seenSources: Record<string, boolean> = {};
    const recipes: SynthesisRecipe[] = [];
    for (let i = 0; i < rawRecipes.length; i++) {
        const r = rawRecipes[i];
        if (!r || typeof r !== "object") return null;
        const id = String(r.id || "").trim();
        const category = String(r.category || "").trim();
        const sourceId = String(r.source_item_id || "").trim();
        const targetId = String(r.target_item_id || "").trim();
        const tierStep = r.tier_step === "medium_to_high" ? "medium_to_high" : (r.tier_step === "low_to_medium" ? "low_to_medium" : "");
        const inputQty = Number(r.input_qty);
        const outputQty = Number(r.output_qty);
        const successRate = Number(r.success_rate);
        const goldCost = Number(r.gold_cost || 0);
        if (!id || !category || !sourceId || !targetId || sourceId === targetId || !tierStep) return null;
        if (seenIds[id] || seenSources[sourceId]) return null;
        if (!Number.isSafeInteger(inputQty) || inputQty < 1 || !Number.isSafeInteger(outputQty) || outputQty < 1) return null;
        if (!Number.isFinite(successRate) || successRate <= 0 || successRate > 1) return null;
        if (!Number.isSafeInteger(goldCost) || goldCost < 0) return null;
        seenIds[id] = true;
        seenSources[sourceId] = true;
        recipes.push({
            id,
            category,
            source_item_id: sourceId,
            target_item_id: targetId,
            tier_step: tierStep,
            input_qty: inputQty,
            output_qty: outputQty,
            success_rate: successRate,
            gold_cost: goldCost,
            enabled: r.enabled !== false
        });
    }
    return {
        version: Math.max(1, Math.floor(Number(raw.version || 1))),
        max_batch: maxBatch,
        categories,
        recipes
    };
}

function synthesisReadConfig(nk: nkruntime.Nakama): SynthesisConfig {
    try {
        const rows = nk.sqlQuery("SELECT value FROM game_config WHERE key = $1", [SYNTHESIS_CONFIG_KEY]);
        if (rows && rows.length > 0 && rows[0].value !== undefined && rows[0].value !== null) {
            const parsed = parseJsonb(rows[0].value);
            const validated = synthesisValidateConfig(parsed);
            if (validated) return validated;
        }
    } catch (_error) {
        // Fallback to authoritative compiled defaults if game_config row is not seeded yet.
    }
    return synthesisCloneDefaultConfig();
}

function synthesisOverlayProgression(nk: nkruntime.Nakama, progression: Record<string, any>): Record<string, any> {
    if (!progression || typeof progression !== "object") return progression;
    progression.synthesis = synthesisReadConfig(nk);
    return progression;
}

function synthesisFindRecipe(config: SynthesisConfig, recipeId: string, sourceItemId: string): SynthesisRecipe | null {
    const rid = String(recipeId || "").trim();
    const sid = String(sourceItemId || "").trim();
    for (let i = 0; i < config.recipes.length; i++) {
        const r = config.recipes[i];
        if (!r || r.enabled === false) continue;
        if (rid && r.id === rid) return r;
        if (!rid && sid && r.source_item_id === sid) return r;
    }
    return null;
}

const synthesizeItem: nkruntime.RpcFunction = (ctx, logger, nk, payload): string => {
    const fail = (code: string, message: string, extra?: Record<string, any>) =>
        JSON.stringify(Object.assign({ success: false, code, message }, extra || {}));

    if (!ctx.userId) return fail("UNAUTHENTICATED", "Chưa đăng nhập");

    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return fail("INVALID_JSON", "Dữ liệu yêu cầu không hợp lệ"); }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
        return fail("INVALID_REQUEST", "Dữ liệu yêu cầu không hợp lệ");
    }

    const requestId = String(req.request_id || "").trim();
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(requestId)) {
        return fail("INVALID_REQUEST", "Thiếu hoặc sai mã yêu cầu (request_id)");
    }
    const receiptKey = "synth:" + requestId;

    const config = synthesisReadConfig(nk);
    const countRaw = req.count === undefined ? 1 : req.count;
    if (typeof countRaw !== "number" || !Number.isSafeInteger(countRaw) || countRaw < 1 || countRaw > config.max_batch) {
        return fail("INVALID_COUNT", "Số lượt ghép không hợp lệ", { min: 1, max: config.max_batch });
    }
    const count = countRaw;

    const recipe = synthesisFindRecipe(config, String(req.recipe_id || ""), String(req.source_item_id || ""));
    if (!recipe) {
        return fail("RECIPE_NOT_FOUND", "Công thức ghép không hợp lệ hoặc không tồn tại");
    }

    const fingerprint = JSON.stringify(["synthesize_item", recipe.id, count]);
    const command = {
        recipe_id: recipe.id,
        source_item_id: recipe.source_item_id,
        target_item_id: recipe.target_item_id,
        count
    };

    let operation: EconomyProfileCommand | null = null;
    if (ctx.env && ctx.env.LOG_ECONOMY_ENABLED === "true") {
        try {
            operation = economyProfileBegin(ctx, nk, "synthesize_item", payload, command);
            if (operation && operation.prior !== null) return operation.prior;
        } catch (error) {
            return economyProfileError(error);
        }
    }

    const stored = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId },
        { collection: SYNTHESIS_REQUEST_COLLECTION, key: receiptKey, userId: ctx.userId }
    ]);
    const profileObject = stored.find(row => row.collection === "player_profiles");
    const inventoryObject = stored.find(row => row.collection === "player_inventory");
    const previous = stored.find(row => row.collection === SYNTHESIS_REQUEST_COLLECTION);

    if (!profileObject || !inventoryObject) {
        return fail("PROFILE_INCOMPLETE", "Dữ liệu tài khoản chưa đầy đủ");
    }

    if (previous) {
        const prevVal = talismanJsonObject(previous.value);
        if (prevVal.fingerprint !== fingerprint) {
            return fail("REQUEST_CONFLICT", "Mã yêu cầu bị xung đột");
        }
        if (prevVal.response && typeof prevVal.response === "object") {
            return JSON.stringify(Object.assign({}, prevVal.response, { duplicate: true }));
        }
        return fail("REQUEST_CONFLICT", "Mã yêu cầu đã được xử lý");
    }

    const profile = talismanJsonObject(profileObject.value);
    const inventory = talismanJsonObject(inventoryObject.value);
    const items = Array.isArray(inventory.items) ? inventory.items : [];
    const resources = talismanJsonObject(profile.resources);

    const neededQty = recipe.input_qty * count;
    const ownedQty = talismanItemQuantity(items, recipe.source_item_id);
    if (ownedQty < neededQty) {
        return fail("NOT_ENOUGH_MATERIALS", "Không đủ nguyên liệu để ghép", {
            required: neededQty,
            owned: ownedQty,
            source_item_id: recipe.source_item_id
        });
    }

    const goldCost = Math.max(0, Math.floor(Number(recipe.gold_cost || 0))) * count;
    const currentGold = Math.max(0, Math.floor(Number(resources.gold || 0)));
    if (currentGold < goldCost) {
        return fail("INSUFFICIENT_GOLD", "Không đủ Vàng để ghép", {
            required_gold: goldCost,
            owned_gold: currentGold
        });
    }

    if (!talismanRemoveItems(items, recipe.source_item_id, neededQty)) {
        return fail("NOT_ENOUGH_MATERIALS", "Nguyên liệu thay đổi, vui lòng thử lại", {
            required: neededQty,
            owned: talismanItemQuantity(items, recipe.source_item_id),
            source_item_id: recipe.source_item_id
        });
    }

    let successCount = 0;
    let failCount = 0;
    for (let i = 0; i < count; i++) {
        if (Math.random() < recipe.success_rate) successCount++;
        else failCount++;
    }

    const grantedQty = successCount * recipe.output_qty;
    if (grantedQty > 0) {
        if (!serverGrantInventoryItem(nk, items, recipe.target_item_id, grantedQty)) {
            return fail("GRANT_FAILED", "Không thể cộng vật phẩm đích vào túi đồ");
        }
    }

    resources.gold = currentGold - goldCost;
    profile.resources = resources;
    inventory.items = items;

    const sourceAfter = talismanItemQuantity(items, recipe.source_item_id);
    const targetAfter = talismanItemQuantity(items, recipe.target_item_id);
    const assetChanges: any[] = [
        { type: "item", id: recipe.source_item_id, delta: -neededQty, balance_after: sourceAfter }
    ];
    if (grantedQty > 0) {
        assetChanges.push({ type: "item", id: recipe.target_item_id, delta: grantedQty, balance_after: targetAfter });
    }
    if (goldCost > 0) {
        assetChanges.push({ type: "resource", id: "gold", delta: -goldCost, balance_after: Number(resources.gold) });
    }

    const resultPayload = {
        recipe_id: recipe.id,
        category: recipe.category,
        source_item_id: recipe.source_item_id,
        target_item_id: recipe.target_item_id,
        tier_step: recipe.tier_step,
        attempts: count,
        success_count: successCount,
        fail_count: failCount,
        consumed_qty: neededQty,
        granted_qty: grantedQty,
        gold_spent: goldCost,
        success_rate: recipe.success_rate
    };

    const response = {
        success: true,
        duplicate: false,
        inventory: items,
        profile,
        result: resultPayload,
        receipt_id: requestId
    };

    const now = Date.now();
    let committed: string | null = null;
    try {
        if (operation) {
            committed = economyProfileCommit(
                ctx,
                nk,
                operation,
                profileObject.version,
                profile,
                response,
                [{ collection: "player_inventory", expected_version: inventoryObject.version, value: inventory }]
            );
        } else {
            nk.storageWrite([
                {
                    collection: "player_profiles",
                    key: "main",
                    userId: ctx.userId,
                    value: profile,
                    version: profileObject.version,
                    permissionRead: 1,
                    permissionWrite: 0
                },
                {
                    collection: "player_inventory",
                    key: "items",
                    userId: ctx.userId,
                    value: inventory,
                    version: inventoryObject.version,
                    permissionRead: 1,
                    permissionWrite: 0
                },
                {
                    collection: SYNTHESIS_REQUEST_COLLECTION,
                    key: receiptKey,
                    userId: ctx.userId,
                    value: {
                        fingerprint,
                        created_at: now,
                        asset_changes: assetChanges,
                        response
                    },
                    version: "*",
                    permissionRead: 0,
                    permissionWrite: 0
                }
            ]);
        }
    } catch (error) {
        return operation ? economyProfileError(error) : fail("DATA_CHANGED", "Dữ liệu đã thay đổi, vui lòng thử lại");
    }

    try {
        if (typeof recordTelemetryEvent === "function") {
            recordTelemetryEvent(nk, {
                eventName: "item_synthesis",
                userId: ctx.userId,
                eventKey: requestId,
                props: {
                    recipe_id: recipe.id,
                    category: recipe.category,
                    source_item_id: recipe.source_item_id,
                    target_item_id: recipe.target_item_id,
                    tier_step: recipe.tier_step,
                    attempts: count,
                    success_count: successCount,
                    fail_count: failCount,
                    consumed_qty: neededQty,
                    granted_qty: grantedQty,
                    gold_spent: goldCost,
                    success_rate: recipe.success_rate
                }
            });
        }
    } catch (_telemetryError) {
        // Telemetry must never fail a committed synthesis transaction.
    }

    logger.info(
        "[synthesis] user=%s req=%s recipe=%s attempts=%d ok=%d fail=%d gold=%d",
        ctx.userId,
        requestId,
        recipe.id,
        count,
        successCount,
        failCount,
        goldCost
    );

    return committed || JSON.stringify(response);
};
