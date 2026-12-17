// Generic, server-authoritative event campaigns and quest progress.

const EVENT_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;
const EVENT_UPCOMING_WINDOW_MS = 24 * 60 * 60 * 1000;

function eventObject(value: any): any {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function eventParseJsonb(val: any): any {
    if (typeof parseJsonb === "function") return parseJsonb(val);
    if (val === null || val === undefined) return null;
    if (typeof val === "string") {
        try { return JSON.parse(val); } catch (_e) { return val; }
    }
    return val;
}

function eventLoadRelationalCampaigns(nk: nkruntime.Nakama, includeInactive: boolean): any[] | null {
    try {
        const reg = nk.sqlQuery("SELECT to_regclass('game_event_campaigns')::TEXT AS reg", []);
        if (!reg.length || !reg[0].reg) return null;
        migrateLegacyEventCampaigns(nk);
        const whereSql = includeInactive ? "" : "WHERE active = TRUE";
        const campaignRows = nk.sqlQuery(
            `SELECT event_id, server_id, version, active, sort_order, title, subtitle, banner_title,
                    description, route_id, required_level, required_vip, timezone,
                    to_char(starts_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') AS starts_at_iso,
                    to_char(ends_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') AS ends_at_iso,
                    recurrence_interval, revision::TEXT AS revision, created_by, updated_by,
                    to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
                    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso
             FROM game_event_campaigns
             ${whereSql}
             ORDER BY sort_order ASC, starts_at DESC, event_id ASC`,
            []
        );
        const questRows = nk.sqlQuery(
            `SELECT event_id, quest_id, sort_order, name, quest_type, target, icon_type, icon_key,
                    filters, normal_rewards, vip_required_level, vip_rewards
             FROM game_event_quests
             ORDER BY event_id ASC, sort_order ASC, id ASC`,
            []
        );
        const questsByEvent: { [eventId: string]: any[] } = {};
        for (let i = 0; i < questRows.length; i++) {
            const q = questRows[i];
            const eid = String(q.event_id);
            if (!questsByEvent[eid]) questsByEvent[eid] = [];
            const filters = eventObject(eventParseJsonb(q.filters));
            const normal = Array.isArray(eventParseJsonb(q.normal_rewards)) ? eventParseJsonb(q.normal_rewards) : [];
            const vipGrants = Array.isArray(eventParseJsonb(q.vip_rewards)) ? eventParseJsonb(q.vip_rewards) : [];
            const questObj: any = {
                quest_id: String(q.quest_id),
                sort_order: Number(q.sort_order || 0),
                name: String(q.name || q.quest_id),
                type: String(q.quest_type),
                target: Math.max(1, Number(q.target || 1)),
                icon_type: String(q.icon_type || "pack"),
                icon_key: String(q.icon_key || "gem_pouch"),
                rewards: {
                    normal,
                    vip: {
                        required_vip: Math.max(0, Number(q.vip_required_level ?? 1)),
                        grants: vipGrants,
                    },
                },
            };
            if (Object.keys(filters).length > 0) {
                questObj.filters = filters;
            }
            questsByEvent[eid].push(questObj);
        }

        return campaignRows.map((row: any) => {
            const eid = String(row.event_id);
            return {
                event_id: eid,
                server_id: String(row.server_id || "__global__"),
                version: Math.max(1, Number(row.version || 1)),
                active: Boolean(row.active),
                sort_order: Number(row.sort_order || 0),
                title: String(row.title || "SỰ KIỆN"),
                subtitle: String(row.subtitle || ""),
                banner_title: String(row.banner_title || row.title || ""),
                description: String(row.description || ""),
                route_id: String(row.route_id || ""),
                starts_at: String(row.starts_at_iso),
                ends_at: String(row.ends_at_iso),
                recurrence: { interval: String(row.recurrence_interval || "none") },
                requirements: {
                    level: Math.max(1, Number(row.required_level || 1)),
                    vip: Math.max(0, Number(row.required_vip || 0)),
                },
                quests: questsByEvent[eid] || [],
                revision: String(row.revision || "1"),
                created_by: String(row.created_by || "system"),
                updated_by: String(row.updated_by || "system"),
                created_at: String(row.created_at_iso || ""),
                updated_at: String(row.updated_at_iso || ""),
            };
        });
    } catch (_e) {
        return null;
    }
}

function eventConfig(nk: nkruntime.Nakama): any {
    const relational = eventLoadRelationalCampaigns(nk, true);
    if (relational !== null) {
        if (relational.length > 0) {
            return {
                schema_version: 2,
                timezone: "Asia/Ho_Chi_Minh",
                upcoming_window_hours: 24,
                events: relational,
            };
        }
        const migrated = nk.sqlQuery(
            "SELECT 1 FROM admin_event_campaign_audit WHERE action = 'legacy_migration' LIMIT 1",
            []
        );
        if (migrated.length > 0) {
            return {
                schema_version: 2,
                timezone: "Asia/Ho_Chi_Minh",
                upcoming_window_hours: 24,
                events: [],
            };
        }
    }
    return eventObject(readContentConfig(nk, "events"));
}

const RUINS_WEEKLY_BOUNTY = {
    event_id: "weekly_ruins_clear", version: 1, route_id: "ruins",
    title: "Thăm dò Di tích", description: "Đạo hữu hãy thắng hoặc càn quét Di tích hai lần khi phụ bản mở.",
    starts_at: "2026-01-05T00:00:00+07:00", ends_at: "2026-01-12T00:00:00+07:00",
    recurrence: { interval: "week" },
    quests: [{ quest_id: "ruins_clear_twice", name: "Hoàn thành Di tích 2 lần", type: "ruins_clear", target: 2,
        rewards: { normal: [{ type: "item", id: "aperture_stone", amount: 1 }] } }],
};

const DAILY_STAGE_BOUNTY = {
    event_id: "daily_assigned_stage", version: 1, route_id: "assigned_stage",
    title: "Đánh ải chỉ định", description: "Thắng hoặc càn quét ải được giao 3 lần để nhận 5 vé càn quét trận.",
    starts_at: "2026-01-05T00:00:00+07:00", ends_at: "2026-01-06T00:00:00+07:00",
    recurrence: { interval: "day" },
    quests: [{ quest_id: "assigned_stage_three", name: "Hoàn thành ải chỉ định 3 lần",
        type: "specific_stage_clear", target: 3, fixed_reward: true,
        rewards: { normal: [{ type: "item", id: "campaign_sweep_ticket", amount: 5 }] } }],
};

const DAILY_STAGE_ASSIGNMENT_PREFIX = "assigned_stage:";
const DAILY_STAGE_MODES: Record<string, string> = {normal: "Thường", epic: "Tinh Anh", legend: "Huyền Thoại"};

function dailyStageAssignment(nk: nkruntime.Nakama, userId: string, profile: any, occurrence: any, persist = true): string {
    const readAssignment = (stored: any): string => {
        const marker = stored.state.processed_receipts.find((id: string) => id.startsWith(DAILY_STAGE_ASSIGNMENT_PREFIX));
        return marker ? marker.slice(DAILY_STAGE_ASSIGNMENT_PREFIX.length) : "";
    };
    const stored = eventReadState(nk, userId, DAILY_STAGE_BOUNTY, occurrence);
    const existing = readAssignment(stored);
    if (existing) return existing;
    const pairs = new Set<string>();
    for (const entry of Array.isArray(profile.completed_stage_levels) ? profile.completed_stage_levels : []) {
        const stage = String(entry?.stage_id || "");
        const mode = String(entry?.level_id || "");
        if (/^[a-zA-Z0-9_-]{1,128}$/.test(stage) && !stage.startsWith("stage_0_")
            && Object.prototype.hasOwnProperty.call(DAILY_STAGE_MODES, mode)) pairs.add(stage + ":" + mode);
    }
    if (!pairs.size) return "";
    const stages = [...new Set([...pairs].map(pair => pair.split(":")[0]))];
    const available = new Set(nk.sqlQuery(
        "SELECT l.stage_id, l.level_id FROM game_stage_levels l JOIN game_stages s ON s.id=l.stage_id WHERE l.stage_id=ANY($1::text[]) AND s.arc_id<>'arc_0'",
        [stages]).map(row => String(row.stage_id) + ":" + String(row.level_id)));
    const eligible = [...pairs].filter(pair => available.has(pair));
    if (!eligible.length) return "";
    const chosen = eligible[Math.floor(Math.random() * eligible.length)];
    if (!persist) return chosen;
    stored.state.processed_receipts.push(DAILY_STAGE_ASSIGNMENT_PREFIX + chosen);
    try {
        nk.storageWrite([{collection: "player_event_progress", key: stored.key, userId, value: stored.state,
            permissionRead: 1, permissionWrite: 0, version: stored.object ? stored.object.version : "*"}]);
        return chosen;
    } catch (error) {
        const winner = readAssignment(eventReadState(nk, userId, DAILY_STAGE_BOUNTY, occurrence));
        if (winner) return winner;
        throw error;
    }
}

function dailyStageBountyPlan(nk: nkruntime.Nakama, userId: string, profile: any, now: number,
    stage: string, mode: string, amount: number): any | null {
    if (!amount || !stage || !Object.prototype.hasOwnProperty.call(DAILY_STAGE_MODES, mode)) return null;
    const occurrence = eventOccurrence(DAILY_STAGE_BOUNTY, now);
    if (occurrence?.phase !== "active" || dailyStageAssignment(nk, userId, profile, occurrence) !== stage + ":" + mode) return null;
    return dailyStageProgressPlan(occurrence, amount);
}

function dailyStageProgressPlan(occurrence: any, amount: number) {
    const quest = DAILY_STAGE_BOUNTY.quests[0];
    return {event_id: DAILY_STAGE_BOUNTY.event_id, version: DAILY_STAGE_BOUNTY.version,
        occurrence_id: occurrence.occurrence_id, key: eventStorageKey(DAILY_STAGE_BOUNTY.event_id, DAILY_STAGE_BOUNTY.version, occurrence.occurrence_id),
        starts_at_ms: occurrence.starts_at_ms, ends_at_ms: occurrence.ends_at_ms,
        changes: amount > 0 ? [{quest_id: quest.quest_id, mode: "add", amount, cap: quest.target}] : []};
}

function dailyStageBountyWrite(nk: nkruntime.Nakama, userId: string, profile: any, now: number,
    stage: string, mode: string, amount: number): nkruntime.StorageWriteRequest | null {
    const plan = dailyStageBountyPlan(nk, userId, profile, now, stage, mode, amount);
    if (!plan) return null;
    const stored = eventReadState(nk, userId, DAILY_STAGE_BOUNTY, plan);
    const change = plan.changes[0];
    const previous = Number(stored.state.progress[change.quest_id] || 0);
    if (previous >= change.cap) return null;
    stored.state.progress[change.quest_id] = Math.min(change.cap, previous + amount);
    return {collection: "player_event_progress", key: stored.key, userId, value: stored.state,
        permissionRead: 1, permissionWrite: 0, version: stored.object ? stored.object.version : "*"};
}

function ruinsWeeklyBountyWrite(nk: nkruntime.Nakama, userId: string, now: number, amount: number): nkruntime.StorageWriteRequest | null {
    const occurrence = eventOccurrence(RUINS_WEEKLY_BOUNTY, now);
    if (occurrence?.phase !== "active") return null;
    const stored = eventReadState(nk, userId, RUINS_WEEKLY_BOUNTY, occurrence);
    const quest = RUINS_WEEKLY_BOUNTY.quests[0];
    const previous = Number(stored.state.progress[quest.quest_id] || 0);
    if (previous >= quest.target) return null;
    stored.state.progress[quest.quest_id] = Math.min(quest.target, previous + amount);
    return { collection: "player_event_progress", key: stored.key, userId, value: stored.state,
        permissionRead: 1, permissionWrite: 0, version: stored.object ? stored.object.version : "*" };
}

function eventDefinitions(nk: nkruntime.Nakama): any[] {
    const raw = eventConfig(nk);
    const configured = (Array.isArray(raw.events) ? raw.events : []).filter((entry: any) => entry && entry.active !== false
        && String(entry.event_id || "").length > 0 && entry.event_id !== RUINS_WEEKLY_BOUNTY.event_id
        && entry.event_id !== DAILY_STAGE_BOUNTY.event_id && Array.isArray(entry.quests));
    return [...configured, RUINS_WEEKLY_BOUNTY, DAILY_STAGE_BOUNTY];
}

function eventValidateConfig(config: any): string {
    const events = config && Array.isArray(config.events) ? config.events : [];
    if (events.length === 0) return "events must contain at least one campaign";
    const identities: string[] = [];
    const supported = ["stage_clear", "enemy_kill", "specific_stage_clear", "element_upgrade",
        "talisman_enhance", "profile_complete", "user_level_reached", "stamina_spent", "item_earned"];
    for (const campaign of events) {
        const id = String(campaign && campaign.event_id || "");
        const version = Math.max(0, Math.floor(Number(campaign && campaign.version || 0)));
        if (!id || version < 1) return "event_id and positive version are required";
        const identity = `${id}:v${version}`;
        if (identities.indexOf(identity) >= 0) return `duplicate event identity ${identity}`;
        identities.push(identity);
        const start = eventParseTime(campaign.starts_at);
        const end = eventParseTime(campaign.ends_at);
        if (start <= 0 || end <= start) return `${identity} has an invalid time window`;
        const interval = String(eventObject(campaign.recurrence).interval || "none");
        if (["none", "week", "month", "year"].indexOf(interval) < 0) return `${identity} has an invalid recurrence interval`;
        const duration = end - start;
        if ((interval === "week" && duration >= 7 * 86400000)
            || (interval === "month" && duration >= 28 * 86400000)
            || (interval === "year" && duration >= 365 * 86400000)) {
            return `${identity} duration overlaps its recurrence interval`;
        }
        if (!Array.isArray(campaign.quests) || campaign.quests.length === 0) return `${identity} has no quests`;
        const questIds: string[] = [];
        for (const quest of campaign.quests) {
            const questId = String(quest && quest.quest_id || "");
            if (!questId || questIds.indexOf(questId) >= 0) return `${identity} has an invalid or duplicate quest_id`;
            questIds.push(questId);
            if (supported.indexOf(String(quest.type || "")) < 0 || Number(quest.target || 0) <= 0) return `${identity}/${questId} is invalid`;
            const tracks = eventRewardTracks(quest);
            if (tracks.normal.length === 0) return `${identity}/${questId} requires a normal reward track`;
        }
    }
    return "";
}

function eventParseTime(value: any): number {
    const parsed = Date.parse(String(value || ""));
    return isNaN(parsed) ? 0 : parsed;
}

function eventLocalParts(ms: number): any {
    const date = new Date(ms + EVENT_TIMEZONE_OFFSET_MS);
    return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate(),
        hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds() };
}

function eventLocalEpoch(year: number, month: number, day: number, hour: number, minute: number, second: number): number {
    const shifted = Date.UTC(year, month, day, hour, minute, second);
    const check = new Date(shifted);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month || check.getUTCDate() !== day) return 0;
    return shifted - EVENT_TIMEZONE_OFFSET_MS;
}

function eventMonthlyOccurrence(anchor: any, monthIndex: number): number {
    const year = Math.floor(monthIndex / 12);
    const month = ((monthIndex % 12) + 12) % 12;
    return eventLocalEpoch(year, month, anchor.day, anchor.hour, anchor.minute, anchor.second);
}

function eventYearlyOccurrence(anchor: any, year: number): number {
    return eventLocalEpoch(year, anchor.month, anchor.day, anchor.hour, anchor.minute, anchor.second);
}

function eventOccurrence(campaign: any, now: number): any | null {
    const anchorStart = eventParseTime(campaign.starts_at);
    const anchorEnd = eventParseTime(campaign.ends_at);
    const duration = anchorEnd - anchorStart;
    if (anchorStart <= 0 || duration <= 0) return null;
    const interval = String(eventObject(campaign.recurrence).interval || "none").toLowerCase();
    let currentStart = anchorStart;
    let nextStart = anchorStart;
    if (interval === "day" || interval === "week") {
        const step = (interval === "day" ? 1 : 7) * 86400000;
        const index = Math.max(0, Math.floor((now - anchorStart) / step));
        currentStart = anchorStart + index * step;
        nextStart = now < anchorStart ? anchorStart : currentStart + step;
    } else if (interval === "month") {
        const anchor = eventLocalParts(anchorStart);
        const current = eventLocalParts(now);
        let monthIndex = current.year * 12 + current.month;
        currentStart = eventMonthlyOccurrence(anchor, monthIndex);
        while ((currentStart <= 0 || currentStart > now) && monthIndex >= anchor.year * 12 + anchor.month) {
            monthIndex--;
            currentStart = eventMonthlyOccurrence(anchor, monthIndex);
        }
        let nextIndex = Math.max(monthIndex + 1, anchor.year * 12 + anchor.month);
        nextStart = eventMonthlyOccurrence(anchor, nextIndex);
        while (nextStart <= 0 || nextStart <= now) { nextIndex++; nextStart = eventMonthlyOccurrence(anchor, nextIndex); }
    } else if (interval === "year") {
        const anchor = eventLocalParts(anchorStart);
        let year = eventLocalParts(now).year;
        currentStart = eventYearlyOccurrence(anchor, year);
        while ((currentStart <= 0 || currentStart > now) && year >= anchor.year) {
            year--;
            currentStart = eventYearlyOccurrence(anchor, year);
        }
        let nextYear = Math.max(year + 1, anchor.year);
        nextStart = eventYearlyOccurrence(anchor, nextYear);
        while (nextStart <= 0 || nextStart <= now) { nextYear++; nextStart = eventYearlyOccurrence(anchor, nextYear); }
    } else {
        currentStart = anchorStart;
        nextStart = anchorStart;
    }
    if (currentStart >= anchorStart && now >= currentStart && now < currentStart + duration) {
        return { occurrence_id: String(currentStart), starts_at_ms: currentStart,
            ends_at_ms: currentStart + duration, phase: "active" };
    }
    if (nextStart > now && nextStart - now <= EVENT_UPCOMING_WINDOW_MS) {
        return { occurrence_id: String(nextStart), starts_at_ms: nextStart,
            ends_at_ms: nextStart + duration, phase: "upcoming" };
    }
    return null;
}

function eventStorageKey(eventId: string, version: number, occurrenceId: string): string {
    return (`${eventId}_v${version}_${occurrenceId}`).replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 120);
}

function eventEmptyState(campaign: any, occurrence: any): any {
    return { event_id: String(campaign.event_id), version: Math.max(1, Number(campaign.version || 1)),
        occurrence_id: occurrence.occurrence_id, progress: {}, claimed: {}, processed_receipts: [] };
}

function eventReadState(nk: nkruntime.Nakama, userId: string, campaign: any, occurrence: any): any {
    const key = eventStorageKey(String(campaign.event_id), Math.max(1, Number(campaign.version || 1)), occurrence.occurrence_id);
    const found = nk.storageRead([{ collection: "player_event_progress", key, userId }]);
    const object = found.length > 0 ? found[0] : null;
    const raw = object ? JSON.parse(JSON.stringify(eventObject(object.value))) : eventEmptyState(campaign, occurrence);
    return { key, object, state: {
        event_id: String(campaign.event_id), version: Math.max(1, Number(campaign.version || 1)),
        occurrence_id: occurrence.occurrence_id,
        progress: Object.assign(Object.create(null), eventObject(raw.progress)),
        claimed: Object.assign(Object.create(null), eventObject(raw.claimed)),
        processed_receipts: Array.isArray(raw.processed_receipts) ? raw.processed_receipts.map((id: any) => String(id)).slice(-200) : []
    }};
}

function eventRequirements(campaign: any, profile: any): any {
    const requirements = eventObject(campaign.requirements);
    const levelRequired = Math.max(1, Math.floor(Number(requirements.level || 1)));
    const vipRequired = Math.max(0, Math.floor(Number(requirements.vip || 0)));
    const level = Math.max(1, Math.floor(Number(profile.level || 1)));
    const vip = Math.max(0, Math.floor(Number(profile.vip || 0)));
    const missing: any = {};
    if (level < levelRequired) missing.level = { required: levelRequired, current: level };
    if (vip < vipRequired) missing.vip = { required: vipRequired, current: vip };
    return { eligible: Object.keys(missing).length === 0, required_level: levelRequired,
        required_vip: vipRequired, missing_requirements: missing };
}

function eventProfileComplete(compliance: any): boolean {
    return compliance.is_verified === true && String(compliance.full_name || "").length >= 2
        && String(compliance.birth_date || "").length > 0 && String(compliance.id_number || "").length > 0
        && String(compliance.phone_number || "").length >= 8 && String(compliance.email || "").indexOf("@") > 0;
}

function eventQuestProgress(quest: any, state: any, profile: any, compliance: any): number {
    const id = String(quest.quest_id || "");
    const type = String(quest.type || "");
    let value = Math.max(0, Number(eventObject(state.progress)[id] || 0));
    if (type === "user_level_reached") value = Math.max(value, Number(profile.level || 1));
    if (type === "profile_complete") value = Math.max(value, eventProfileComplete(compliance) ? 1 : 0);
    return value;
}

function eventRewardTracks(quest: any): any {
    const rewards = eventObject(quest.rewards);
    const normal = Array.isArray(rewards.normal) ? rewards.normal : [];
    const vipRaw = rewards.vip;
    const vip = Array.isArray(vipRaw) ? { required_vip: 1, grants: vipRaw }
        : { required_vip: Math.max(0, Number(eventObject(vipRaw).required_vip || 1)),
            grants: Array.isArray(eventObject(vipRaw).grants) ? eventObject(vipRaw).grants : [] };
    return { normal, vip };
}

function eventView(nk:nkruntime.Nakama,campaign: any, occurrence: any, state: any, profile: any, compliance: any): any {
    const requirements = eventRequirements(campaign, profile);
    const claimed = eventObject(state.claimed);
    let itemMap: { [itemId: string]: any } | null = null;
    const quests = campaign.quests.map((quest: any) => {
        const id = String(quest.quest_id || "");
        const target = Math.max(1, Number(quest.target || 1));
        const progress = eventQuestProgress(quest, state, profile, compliance);
        const tracks = eventRewardTracks(quest);
        if (quest.fixed_reward !== true) {
            tracks.normal=vipScaleRewardGrants(nk,tracks.normal,Number(profile.vip||0));
            tracks.vip.grants=vipScaleRewardGrants(nk,tracks.vip.grants,Number(profile.vip||0));
        }
        if (tracks.normal.concat(tracks.vip.grants).some((grant: any) => grant.type === "item" || grant.type === "random_item")) {
            if (itemMap === null) itemMap = eventLoadItemCatalogMap(nk);
            tracks.normal = eventEnrichGrants(tracks.normal, itemMap);
            tracks.vip.grants = eventEnrichGrants(tracks.vip.grants, itemMap);
        }
        const questClaims = eventObject(claimed[id]);
        const alreadyClaimed = questClaims.normal === true || questClaims.vip === true;
        const rewardTrack = tracks.vip.grants.length > 0 && Number(profile.vip || 0) >= Number(tracks.vip.required_vip || 1) ? "vip" : "normal";
        return { quest_id: id, name: String(quest.name || id), type: String(quest.type || ""),
            target, progress: Math.min(progress, target), completed: progress >= target,
            icon_type: String(quest.icon_type || "pack"), icon_key: String(quest.icon_key || "gem_pouch"),
            filters: eventObject(quest.filters), rewards: tracks,
            reward_track: rewardTrack, claimed: { normal: alreadyClaimed, vip: alreadyClaimed } };
    });
    let status = occurrence.phase === "upcoming" ? "upcoming" : (requirements.eligible ? "processing" : "ineligible");
    if (status === "processing" && quests.length > 0 && quests.every((quest: any) => quest.completed)) status = "completed";
    return { event_id: String(campaign.event_id), version: Math.max(1, Number(campaign.version || 1)),
        occurrence_id: occurrence.occurrence_id, title: String(campaign.title || "SỰ KIỆN"),
        subtitle: String(campaign.subtitle || ""), description: String(campaign.description || ""),
        banner_title: String(campaign.banner_title || campaign.title || ""), route_id: String(campaign.route_id || ""),
        starts_at_ms: occurrence.starts_at_ms, ends_at_ms: occurrence.ends_at_ms, status,
        requirements: { level: requirements.required_level, vip: requirements.required_vip },
        missing_requirements: requirements.missing_requirements, quests,
        assigned_stage_id: "", assigned_difficulty_id: "" };
}

function eventQuestMatches(quest: any, triggerType: string, context: any): boolean {
    if (String(quest.type || "") !== triggerType) return false;
    const filters = eventObject(quest.filters);
    if (triggerType === "specific_stage_clear") {
        const stages: any[] = Array.isArray(filters.stage_ids) ? filters.stage_ids : [];
        return stages.length === 0 || stages.indexOf(String(context.stage_id || "")) >= 0;
    }
    if (triggerType === "element_upgrade") {
        const elements: any[] = Array.isArray(filters.elements) ? filters.elements : [];
        return elements.length === 0 || elements.indexOf(String(context.element || "")) >= 0;
    }
    if (triggerType === "talisman_enhance") {
        const talismans: any[] = Array.isArray(filters.talisman_ids) ? filters.talisman_ids : [];
        return talismans.length === 0 || talismans.map((id: any) => String(id)).indexOf(String(context.talisman_id || "")) >= 0;
    }
    if (triggerType === "item_earned") {
        const itemId = String(context.item_id || "");
        const ids: any[] = Array.isArray(filters.item_ids) ? filters.item_ids : [];
        const prefixes: any[] = Array.isArray(filters.item_prefixes) ? filters.item_prefixes : [];
        return (ids.length === 0 && prefixes.length === 0) || ids.indexOf(itemId) >= 0
            || prefixes.some((prefix: any) => itemId.indexOf(String(prefix)) === 0);
    }
    return true;
}

// Trusted source-operation planning only; never populate triggers from RPC data.
function eventPrepareProgressPlans(ctx:nkruntime.Context,nk:nkruntime.Nakama,profile:unknown,triggers:EconomyEventTrigger[]):unknown[] {
    if(!Array.isArray(triggers)||triggers.length>256)throw Error('EVENT_PROGRESS_LIMIT');
    for(const trigger of triggers){
        if(!trigger||typeof trigger.type!=='string'||!/^[a-z_]{1,64}$/.test(trigger.type)
            ||!Number.isSafeInteger(trigger.amount)||trigger.amount<0
            ||!trigger.context||typeof trigger.context!=='object'||Array.isArray(trigger.context))throw Error('EVENT_PROGRESS_INVALID');
    }
    if(!triggers.length)return [];
    const config=eventConfig(nk);
    if(!Array.isArray(config.events)||(config.events.length&&eventValidateConfig(config)))throw Error('EVENT_PROGRESS_INVALID');
    const eligible=Object.assign({},eventObject(profile),{vip:readVipProgress(nk,ctx.userId,monetizationMode(ctx)).level});
    const now=Date.now(),plans:any[]=[];
    const dailyTriggers = triggers.filter(trigger => trigger.type === "specific_stage_clear" && trigger.amount > 0
        && typeof trigger.context.stage_id === "string" && trigger.context.stage_id.length > 0
        && Object.prototype.hasOwnProperty.call(DAILY_STAGE_MODES, String(trigger.context.difficulty_id)));
    const dailyOccurrence = dailyTriggers.length ? eventOccurrence(DAILY_STAGE_BOUNTY, now) : null;
    if (dailyOccurrence?.phase === "active") {
        const assignment = dailyStageAssignment(nk, ctx.userId, eligible, dailyOccurrence, false);
        if (assignment) {
            const amount = dailyTriggers.reduce((total, trigger) =>
                total + (trigger.context.stage_id + ":" + trigger.context.difficulty_id === assignment ? trigger.amount : 0), 0);
            if (!Number.isSafeInteger(amount)) throw Error("EVENT_PROGRESS_LIMIT");
            plans.push({...dailyStageProgressPlan(dailyOccurrence, amount), daily_assignment: assignment});
        }
    }
    for(const campaign of config.events){
        if(campaign.active===false)continue;
        const occurrence=eventOccurrence(campaign,now);
        if(!occurrence||occurrence.phase!=='active'||!eventRequirements(campaign,eligible).eligible)continue;
        const changes:Record<string,any>=Object.create(null);
        for(const quest of campaign.quests){
            for(const trigger of triggers){
                if(!eventQuestMatches(quest,trigger.type,trigger.context))continue;
                const id=quest.quest_id,cap=quest.target;
                if(typeof id!=='string'||!/^[A-Za-z0-9_.-]{1,96}$/.test(id)||!Number.isSafeInteger(cap)||cap<1)
                    throw Error('EVENT_PROGRESS_INVALID');
                const mode=quest.type==='user_level_reached'?'max':'add';
                if(!changes[id])changes[id]={quest_id:id,mode,amount:trigger.amount,cap};
                else changes[id].amount=mode==='max'?Math.max(changes[id].amount,trigger.amount):changes[id].amount+trigger.amount;
                if(!Number.isSafeInteger(changes[id].amount))throw Error('EVENT_PROGRESS_LIMIT');
            }
        }
        const quests=Object.keys(changes).sort();
        if(!quests.length)continue;
        const id=campaign.event_id,version=campaign.version;
        if(typeof id!=='string'||!/^[A-Za-z0-9_.-]{1,64}$/.test(id)||!Number.isSafeInteger(version)||version<1)
            throw Error('EVENT_PROGRESS_INVALID');
        if(quests.length>256)throw Error('EVENT_PROGRESS_LIMIT');
        plans.push({event_id:id,version,occurrence_id:occurrence.occurrence_id,
            key:id+'_v'+String(version)+'_'+occurrence.occurrence_id,
            starts_at_ms:occurrence.starts_at_ms,ends_at_ms:occurrence.ends_at_ms,changes:quests.map(q=>changes[q])});
    }
    plans.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
    // Plans contain only validated ASCII identities, numbers and fixed keys.
    if(plans.length>64||JSON.stringify(plans).length>1048576)throw Error('EVENT_PROGRESS_LIMIT');
    return plans;
}

// Legacy internal API. Reward-eligibility producers must migrate to source commit.
function eventRecord(nk: nkruntime.Nakama, userId: string, triggerType: string, amount: number,
    context: any, idempotencyKey: string): void {
    if (!userId || amount <= 0 || !idempotencyKey) return;
    try {
        const now = Date.now();
        const profileObjects = nk.storageRead([{ collection: "player_profiles", key: "main", userId }]);
        if (profileObjects.length === 0) return;
        const profile = eventObject(profileObjects[0].value);
        profile.vip = readVipProgress(nk, userId, vipRuntimeMode).level;
        for (const campaign of eventDefinitions(nk)) {
            if (campaign === DAILY_STAGE_BOUNTY) continue;
            const occurrence = eventOccurrence(campaign, now);
            if (!occurrence || occurrence.phase !== "active" || !eventRequirements(campaign, profile).eligible) continue;
            const matching = campaign.quests.filter((quest: any) => eventQuestMatches(quest, triggerType, context));
            if (matching.length === 0) continue;
            const stored = eventReadState(nk, userId, campaign, occurrence);
            const receipt = `${triggerType}:${idempotencyKey}`.slice(0, 180);
            if (stored.state.processed_receipts.indexOf(receipt) >= 0) continue;
            for (const quest of matching) {
                const questId = String(quest.quest_id || "");
                const previous = Math.max(0, Number(stored.state.progress[questId] || 0));
                stored.state.progress[questId] = triggerType === "user_level_reached"
                    ? Math.max(previous, amount) : previous + amount;
            }
            stored.state.processed_receipts.push(receipt);
            stored.state.processed_receipts = stored.state.processed_receipts.slice(-200);
            nk.storageWrite([{ collection: "player_event_progress", key: stored.key, userId, value: stored.state,
                permissionRead: 1, permissionWrite: 0, version: stored.object ? stored.object.version : "*" }]);
        }
    } catch (_error) {
        // Event telemetry must never invalidate the authoritative gameplay RPC.
    }
}

function eventGrantItem(nk: nkruntime.Nakama, items: any[], itemId: string, amount: number): boolean {
    if (/^talisman_[1-9][0-9]*$/.test(itemId) && talismanGrantError(items,itemId,amount)) return false;
    if (!itemId || amount <= 0 || nk.sqlQuery("SELECT id FROM game_items WHERE id = $1", [itemId]).length === 0) return false;
    const existing = items.find((entry: any) => entry && String(entry.item_id || "") === itemId && entry.unique !== true);
    if (existing) existing.quantity = Math.max(0, Number(existing.quantity || 0)) + amount;
    else items.push({ item_id: itemId, quantity: amount, acquired_at: new Date().toISOString() });
    return true;
}

function eventApplyGrants(nk: nkruntime.Nakama, profile: any, items: any[], grants: any[]): any[] | null {
    const issued: any[] = [];
    for (const raw of grants) {
        const grant = eventObject(raw);
        const type = String(grant.type || "");
        const amount = Math.max(0, Math.floor(Number(grant.amount || 0)));
        if (amount <= 0) return null;
        if (type === "resource") {
            const id = String(grant.id || "");
            if (id !== "gold" && id !== "gems") return null;
            profile.resources = eventObject(profile.resources);
            profile.resources[id] = Math.max(0, Number(profile.resources[id] || 0)) + amount;
            issued.push({ type, id, amount });
        } else if (type === "stamina") {
            profile.stamina = staminaClamp(nk, Number(profile.stamina || 0) + amount);
            issued.push({ type, amount });
        } else if (type === "item" || type === "random_item") {
            let id = String(grant.id || "");
            if (type === "random_item") {
                const pool = Array.isArray(grant.pool) ? grant.pool : [];
                if (pool.length === 0) return null;
                id = String(pool[Math.floor(Math.random() * pool.length)] || "");
            }
            const reward = {type:"item",id:id,amount};
            const grants = /^talisman_[1-9][0-9]*$/.test(id) ? talismanRewardPlan(nk,items,[reward]) : [reward];
            if (!grants) return null;
            for (const line of grants) {
                if (!eventGrantItem(nk, items, line.id, line.amount)) return null;
                issued.push(line);
            }
        } else return null;
    }
    return issued;
}

const eventList: nkruntime.RpcFunction = (ctx, _logger, nk, _payload): string => {
    const now = Date.now();
    const base = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_compliance_profiles", key: "profile", userId: ctx.userId }
    ]);
    const profileObject = base.find((entry: any) => entry.collection === "player_profiles");
    if (!profileObject) return JSON.stringify({ success: false, message: "Hồ sơ người chơi chưa khả dụng" });
    const profile = eventObject(profileObject.value);
    profile.vip = readVipProgress(nk, ctx.userId, monetizationMode(ctx)).level;
    const complianceObject = base.find((entry: any) => entry.collection === "player_compliance_profiles");
    const compliance = complianceObject ? eventObject(complianceObject.value) : {};
    const activeEvents: any[] = [];
    const upcomingEvents: any[] = [];
    for (const campaign of eventDefinitions(nk)) {
        const occurrence = eventOccurrence(campaign, now);
        if (!occurrence) continue;
        const stored = eventReadState(nk, ctx.userId, campaign, occurrence);
        const view = eventView(nk,campaign, occurrence, stored.state, profile, compliance);
        if (campaign === DAILY_STAGE_BOUNTY && occurrence.phase === "active") {
            const assignment = dailyStageAssignment(nk, ctx.userId, profile, occurrence);
            if (assignment) {
                const [stage, mode] = assignment.split(":");
                const row = nk.sqlQuery("SELECT display_name FROM game_stages WHERE id=$1", [stage])[0];
                view.assigned_stage_id = stage;
                view.assigned_difficulty_id = mode;
                view.quests[0].name = `${row?.display_name || stage} · ${DAILY_STAGE_MODES[mode]} (3 lượt)`;
            } else {
                view.quests[0].name = "Hãy vượt một ải Chiến Dịch để nhận ải chỉ định";
            }
        }
        if (occurrence.phase === "upcoming") upcomingEvents.push(view); else activeEvents.push(view);
    }
    const newestFirst = (a: any, b: any) => Number(b.starts_at_ms) - Number(a.starts_at_ms);
    activeEvents.sort(newestFirst); upcomingEvents.sort(newestFirst);
    return JSON.stringify({ success: true, server_time_ms: now, active_events: activeEvents, upcoming_events: upcomingEvents });
};

function economyEventBegin(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string):EconomyProfileCommand|null {
    if(!ctx.env||ctx.env.LOG_ECONOMY_ENABLED!=='true')return null;
    if(typeof payload!=='string'||payload.length>8192)throw Error('INVALID_PROFILE_COMMAND');
    let raw:unknown;
    try{raw=JSON.parse(payload||'{}');}catch(_error){throw Error('INVALID_PROFILE_COMMAND');}
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('INVALID_PROFILE_COMMAND');
    const req=raw as Record<string,unknown>;
    if(typeof req.event_id!=='string'||!/^[A-Za-z0-9_.-]{1,64}$/.test(req.event_id)
        ||typeof req.quest_id!=='string'||!/^[A-Za-z0-9_.-]{1,96}$/.test(req.quest_id)
        ||typeof req.version!=='number'||!Number.isSafeInteger(req.version)||req.version<1
        ||typeof req.occurrence_id!=='string'||!/^[1-9][0-9]{0,15}$/.test(req.occurrence_id)
        ||!Number.isSafeInteger(Number(req.occurrence_id))
        ||(req.track!=='normal'&&req.track!=='vip'))throw Error('INVALID_PROFILE_COMMAND');
    return economyProfileBegin(ctx,nk,'event_claim',payload,{event_id:req.event_id,version:req.version,
        occurrence_id:req.occurrence_id,quest_id:req.quest_id,track:req.track});
}

const eventClaim:nkruntime.RpcFunction=(ctx,_logger,nk,payload):string=>{
    const enabled=!!ctx.env&&ctx.env.LOG_ECONOMY_ENABLED==='true';
    let operation:EconomyProfileCommand|null=null;
    try{
        if(enabled){
            operation=economyEventBegin(ctx,nk,payload);
            if(!operation)throw Error('ECONOMY_UNAVAILABLE');
            if(operation.prior!==null)return operation.prior;
        }
        const result=eventClaimPlan(ctx,nk,payload,operation);
        if(operation&&JSON.parse(result).success!==true){
            const replay=economyProfileBegin(ctx,nk,operation.source,JSON.stringify({request_id:operation.requestId}),operation.command);
            if(replay&&replay.prior!==null)return replay.prior;
        }
        return result;
    }catch(error){
        if(!enabled)throw error;
        if(operation){
            try{
                const replay=economyProfileBegin(ctx,nk,operation.source,JSON.stringify({request_id:operation.requestId}),operation.command);
                if(replay&&replay.prior!==null)return replay.prior;
            }catch(replayError){return economyProfileError(replayError);}
        }
        return economyProfileError(error);
    }
};

function eventClaimPlan(ctx:nkruntime.Context,nk:nkruntime.Nakama,payload:string,operation:EconomyProfileCommand|null):string {
    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_error) { return JSON.stringify({ success: false, message: "Dữ liệu yêu cầu không hợp lệ" }); }
    const eventId = String(req.event_id || "");
    const occurrenceId = String(req.occurrence_id || "");
    const questId = String(req.quest_id || "");
    const requestedTrack = String(req.track || "normal");
    if (requestedTrack !== "normal" && requestedTrack !== "vip") return JSON.stringify({ success: false, message: "Nhánh phần thưởng không hợp lệ" });
    const campaign = eventDefinitions(nk).find((entry: any) => String(entry.event_id) === eventId
        && (req.version===undefined||Number(entry.version||1)===req.version));
    const occurrence = campaign ? eventOccurrence(campaign, Date.now()) : null;
    if (!campaign || !occurrence || occurrence.phase !== "active" || occurrence.occurrence_id !== occurrenceId) {
        return JSON.stringify({ success: false, message: "Sự kiện hiện không hoạt động" });
    }
    if(operation)operation.eventWindow={starts_at_ms:occurrence.starts_at_ms,ends_at_ms:occurrence.ends_at_ms};
    const objects = nk.storageRead([
        { collection: "player_profiles", key: "main", userId: ctx.userId },
        { collection: "player_inventory", key: "items", userId: ctx.userId },
        { collection: "player_compliance_profiles", key: "profile", userId: ctx.userId }
    ]);
    const profileObject = objects.find((entry: any) => entry.collection === "player_profiles");
    const inventoryObject = objects.find((entry: any) => entry.collection === "player_inventory");
    const complianceObject = objects.find((entry: any) => entry.collection === "player_compliance_profiles");
    if (!profileObject || !inventoryObject) return JSON.stringify({ success: false, message: "Dữ liệu người chơi chưa đầy đủ" });
    const profile = eventObject(profileObject.value);
    profile.vip = readVipProgress(nk, ctx.userId, monetizationMode(ctx)).level;
    const inventory = eventObject(inventoryObject.value);
    const items: any[] = Array.isArray(inventory.items) ? inventory.items : [];
    const compliance = complianceObject ? eventObject(complianceObject.value) : {};
    const requirements = eventRequirements(campaign, profile);
    if (!requirements.eligible) return JSON.stringify({ success: false, message: "Chưa đủ điều kiện tham gia sự kiện" });
    const quest = campaign.quests.find((entry: any) => String(entry.quest_id || "") === questId);
    if (!quest) return JSON.stringify({ success: false, message: "Không tìm thấy nhiệm vụ sự kiện" });
    const stored = eventReadState(nk, ctx.userId, campaign, occurrence);
    if(operation){
        const exactKey=eventId+'_v'+String(req.version)+'_'+occurrenceId;
        const prefix=operation.scope==='legacy'?'':operation.scope+':';
        if(stored.key!==exactKey||(prefix+exactKey).length>128)throw Error('INVALID_EVENT_BUNDLE');
        // Claim planning must not normalize away legacy progress/receipts/claims.
        if(stored.object){
            const raw=stored.object.value;
            if(!raw||typeof raw!=='object'||Array.isArray(raw)
                ||raw.event_id!==eventId||raw.version!==req.version||raw.occurrence_id!==occurrenceId
                ||!raw.progress||typeof raw.progress!=='object'||Array.isArray(raw.progress)
                ||!raw.claimed||typeof raw.claimed!=='object'||Array.isArray(raw.claimed)
                ||!Array.isArray(raw.processed_receipts))throw Error('EVENT_STATE_CONFLICT');
            stored.state=JSON.parse(JSON.stringify(raw));
        }
    }
    stored.state.claimed = Object.assign(Object.create(null), eventObject(stored.state.claimed));
    const progress = eventQuestProgress(quest, stored.state, profile, compliance);
    if (progress < Math.max(1, Number(quest.target || 1))) return JSON.stringify({ success: false, message: "Nhiệm vụ chưa hoàn thành" });
    const questClaims = Object.assign({}, eventObject(Object.prototype.hasOwnProperty.call(stored.state.claimed,questId)
        ? stored.state.claimed[questId] : null));
    if (questClaims.normal === true || questClaims.vip === true) return JSON.stringify({ success: false, message: "Phần thưởng đã được nhận" });
    const tracks = eventRewardTracks(quest);
    const vipEligible = tracks.vip.grants.length > 0 && Number(profile.vip || 0) >= Number(tracks.vip.required_vip || 1);
    // The ledger requires an explicit VIP command to settle on the VIP track.
    if (operation && requestedTrack === "vip" && !vipEligible) {
        return JSON.stringify({ success: false, code: "VIP_REQUIRED", message: "Chưa đủ điều kiện nhận thưởng VIP" });
    }
    const track = vipEligible ? "vip" : "normal";
    const grants = track === "normal" ? tracks.normal : tracks.vip.grants;
    if (!Array.isArray(grants) || grants.length === 0) return JSON.stringify({ success: false, message: "Nhánh phần thưởng chưa khả dụng" });
    const issued = eventApplyGrants(nk, profile, items,
        quest.fixed_reward === true ? grants : vipScaleRewardGrants(nk,grants,Number(profile.vip||0)));
    if (!issued) return JSON.stringify({ success: false, message: "Cấu hình phần thưởng sự kiện không hợp lệ" });
    questClaims[track] = true;
    Object.defineProperty(stored.state.claimed,questId,{value:questClaims,writable:true,enumerable:true,configurable:true});
    inventory.items = items;
    const response={success:true,event_id:eventId,event_version:Number(campaign.version||1),occurrence_id:occurrenceId,quest_id:questId,
        track,grants:issued,profile,inventory:items,event:eventView(nk,campaign,occurrence,stored.state,profile,compliance)};
    if(operation)return economyProfileCommit(ctx,nk,operation,profileObject.version,profile,response,[
        {collection:'player_inventory',expected_version:inventoryObject.version,value:inventory},
        {collection:'player_event_progress',key:stored.key,expected_version:stored.object?stored.object.version:'*',value:stored.state}]);
    const writes = nk.storageWrite([
        { collection: "player_profiles", key: "main", userId: ctx.userId, value: profile,
            permissionRead: 1, permissionWrite: 0, version: profileObject.version },
        { collection: "player_inventory", key: "items", userId: ctx.userId, value: inventory,
            permissionRead: 1, permissionWrite: 0, version: inventoryObject.version },
        { collection: "player_event_progress", key: stored.key, userId: ctx.userId, value: stored.state,
            permissionRead: 1, permissionWrite: 0, version: stored.object ? stored.object.version : "*" }
    ]);
    if (writes.length !== 3) return JSON.stringify({ success: false, message: "Không thể lưu phần thưởng sự kiện" });
    return JSON.stringify(response);
}

// ── C280: Relational DB Schema, Migration, Projection & Admin RPCs ──

const EVENT_SUPPORTED_QUEST_TYPES = [
    "stage_clear",
    "enemy_kill",
    "specific_stage_clear",
    "element_upgrade",
    "talisman_enhance",
    "profile_complete",
    "user_level_reached",
    "stamina_spent",
    "item_earned",
];

const EVENT_SUPPORTED_RECURRENCES = ["none", "week", "month", "year"];
const EVENT_SUPPORTED_ROUTES = ["", "arc_select", "element_upgrade", "talisman", "inventory", "profile_update"];
const EVENT_SUPPORTED_ICON_TYPES = ["ui", "pack", "extra"];
const EVENT_SUPPORTED_ELEMENTS = ["metal", "water", "wood", "fire", "earth"];

function createEventCampaignTables(nk: nkruntime.Nakama, logger?: nkruntime.Logger): void {
    const statements = [
        `CREATE TABLE IF NOT EXISTS game_event_campaigns (
            event_id            TEXT PRIMARY KEY CHECK (event_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
            server_id           TEXT NOT NULL DEFAULT '__global__',
            version             INT NOT NULL DEFAULT 1 CHECK (version >= 1),
            active              BOOLEAN NOT NULL DEFAULT TRUE,
            sort_order          INT NOT NULL DEFAULT 0,
            title               TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
            subtitle            TEXT NOT NULL DEFAULT '',
            banner_title        TEXT NOT NULL DEFAULT '',
            description         TEXT NOT NULL DEFAULT '',
            route_id            TEXT NOT NULL DEFAULT '',
            required_level      INT NOT NULL DEFAULT 1 CHECK (required_level >= 1),
            required_vip        INT NOT NULL DEFAULT 0 CHECK (required_vip >= 0),
            timezone            TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
            starts_at           TIMESTAMPTZ NOT NULL,
            ends_at             TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
            recurrence_interval TEXT NOT NULL DEFAULT 'none' CHECK (recurrence_interval IN ('none', 'week', 'month', 'year')),
            revision            BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
            created_by          TEXT NOT NULL DEFAULT 'system',
            updated_by          TEXT NOT NULL DEFAULT 'system',
            created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS game_event_campaigns_active_sort_idx
            ON game_event_campaigns (active, sort_order ASC, starts_at DESC, event_id ASC)`,
        `CREATE TABLE IF NOT EXISTS game_event_quests (
            id                  BIGSERIAL PRIMARY KEY,
            event_id            TEXT NOT NULL REFERENCES game_event_campaigns(event_id) ON DELETE CASCADE,
            quest_id            TEXT NOT NULL CHECK (quest_id ~ '^[A-Za-z0-9_.-]{1,96}$'),
            sort_order          INT NOT NULL DEFAULT 0,
            name                TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
            quest_type          TEXT NOT NULL CHECK (quest_type IN (
                'stage_clear', 'enemy_kill', 'specific_stage_clear', 'element_upgrade',
                'talisman_enhance', 'profile_complete', 'user_level_reached', 'stamina_spent', 'item_earned'
            )),
            target              INT NOT NULL CHECK (target >= 1),
            icon_type           TEXT NOT NULL DEFAULT 'pack' CHECK (icon_type IN ('ui', 'pack', 'extra')),
            icon_key            TEXT NOT NULL DEFAULT 'gem_pouch',
            filters             JSONB NOT NULL DEFAULT '{}'::jsonb,
            normal_rewards      JSONB NOT NULL DEFAULT '[]'::jsonb,
            vip_required_level  INT NOT NULL DEFAULT 1 CHECK (vip_required_level >= 0),
            vip_rewards         JSONB NOT NULL DEFAULT '[]'::jsonb,
            UNIQUE (event_id, quest_id)
        )`,
        `CREATE INDEX IF NOT EXISTS game_event_quests_event_sort_idx
            ON game_event_quests (event_id, sort_order ASC, id ASC)`,
        `CREATE TABLE IF NOT EXISTS admin_event_campaign_audit (
            id                  BIGSERIAL PRIMARY KEY,
            event_id            TEXT NOT NULL,
            actor               TEXT NOT NULL,
            action              TEXT NOT NULL,
            reason              TEXT NOT NULL DEFAULT '',
            details             JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS admin_event_campaign_audit_lookup_idx
            ON admin_event_campaign_audit (event_id, created_at DESC)`,
    ];
    for (let i = 0; i < statements.length; i++) {
        nk.sqlExec(statements[i], []);
    }
    migrateLegacyEventCampaigns(nk, logger);
}

function migrateLegacyEventCampaigns(nk: nkruntime.Nakama, logger?: nkruntime.Logger): void {
    try {
        const done = nk.sqlQuery(
            "SELECT 1 FROM admin_event_campaign_audit WHERE action = 'legacy_migration' LIMIT 1",
            []
        );
        if (done.length > 0) return;

        const existingCount = nk.sqlQuery("SELECT COUNT(*)::INT AS c FROM game_event_campaigns", []);
        if (existingCount.length > 0 && Number(existingCount[0].c || 0) > 0) {
            nk.sqlExec(
                `INSERT INTO admin_event_campaign_audit (event_id, actor, action, reason, details)
                 VALUES ('__all__', 'system', 'legacy_migration', 'Table already populated', $1::jsonb)`,
                [JSON.stringify({ skipped: true, reason: "table_already_populated" })]
            );
            return;
        }

        const rawRows = nk.sqlQuery("SELECT payload FROM game_content_configs WHERE id = 'events' LIMIT 1", []);
        if (!rawRows.length || !rawRows[0].payload) return;

        const rawConfig = eventObject(eventParseJsonb(rawRows[0].payload));
        const rawEvents = Array.isArray(rawConfig.events) ? rawConfig.events : [];
        if (!rawEvents.length) return;

        const migratedIds: string[] = [];
        for (let idx = 0; idx < rawEvents.length; idx++) {
            const c = eventObject(rawEvents[idx]);
            const eventId = String(c.event_id || "").trim();
            if (!eventId || !/^[A-Za-z0-9_.-]{1,64}$/.test(eventId)) continue;
            const version = Math.max(1, Math.floor(Number(c.version || 1)));
            const active = c.active !== false;
            const title = String(c.title || eventId).trim().slice(0, 160);
            const subtitle = String(c.subtitle || "").trim();
            const bannerTitle = String(c.banner_title || title).trim();
            const description = String(c.description || "").trim();
            const routeId = String(c.route_id || "").trim();
            const reqObj = eventObject(c.requirements);
            const requiredLevel = Math.max(1, Math.floor(Number(reqObj.level || 1)));
            const requiredVip = Math.max(0, Math.floor(Number(reqObj.vip || 0)));
            const startsAtMs = eventParseTime(c.starts_at);
            const endsAtMs = eventParseTime(c.ends_at);
            if (startsAtMs <= 0 || endsAtMs <= startsAtMs) continue;
            const startsAtIso = new Date(startsAtMs).toISOString();
            const endsAtIso = new Date(endsAtMs).toISOString();
            const recInterval = String(eventObject(c.recurrence).interval || "none").toLowerCase();
            const validInterval = EVENT_SUPPORTED_RECURRENCES.indexOf(recInterval) >= 0 ? recInterval : "none";

            nk.sqlExec(
                `INSERT INTO game_event_campaigns
                    (event_id, server_id, version, active, sort_order, title, subtitle, banner_title,
                     description, route_id, required_level, required_vip, timezone, starts_at, ends_at,
                     recurrence_interval, revision, created_by, updated_by)
                 VALUES ($1, '__global__', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Asia/Ho_Chi_Minh',
                         $12::TIMESTAMPTZ, $13::TIMESTAMPTZ, $14, 1, 'migration', 'migration')
                 ON CONFLICT (event_id) DO NOTHING`,
                [
                    eventId,
                    version,
                    active,
                    idx + 1,
                    title,
                    subtitle,
                    bannerTitle,
                    description,
                    routeId,
                    requiredLevel,
                    requiredVip,
                    startsAtIso,
                    endsAtIso,
                    validInterval,
                ]
            );

            const quests = Array.isArray(c.quests) ? c.quests : [];
            for (let qIdx = 0; qIdx < quests.length; qIdx++) {
                const q = eventObject(quests[qIdx]);
                const questId = String(q.quest_id || "").trim();
                const questType = String(q.type || "").trim();
                if (!questId || !/^[A-Za-z0-9_.-]{1,96}$/.test(questId)) continue;
                if (EVENT_SUPPORTED_QUEST_TYPES.indexOf(questType) < 0) continue;
                const name = String(q.name || questId).trim().slice(0, 200);
                const target = Math.max(1, Math.floor(Number(q.target || 1)));
                const iconTypeRaw = String(q.icon_type || "pack").trim();
                const iconType = EVENT_SUPPORTED_ICON_TYPES.indexOf(iconTypeRaw) >= 0 ? iconTypeRaw : "pack";
                const iconKey = String(q.icon_key || "gem_pouch").trim() || "gem_pouch";
                const filters = eventObject(q.filters);
                const tracks = eventRewardTracks(q);

                nk.sqlExec(
                    `INSERT INTO game_event_quests
                        (event_id, quest_id, sort_order, name, quest_type, target, icon_type, icon_key,
                         filters, normal_rewards, vip_required_level, vip_rewards)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::JSONB, $10::JSONB, $11, $12::JSONB)
                     ON CONFLICT (event_id, quest_id) DO NOTHING`,
                    [
                        eventId,
                        questId,
                        qIdx + 1,
                        name,
                        questType,
                        target,
                        iconType,
                        iconKey,
                        JSON.stringify(filters),
                        JSON.stringify(tracks.normal),
                        Math.max(0, Math.floor(Number(tracks.vip.required_vip ?? 1))),
                        JSON.stringify(tracks.vip.grants),
                    ]
                );
            }
            migratedIds.push(eventId);
        }

        nk.sqlExec(
            `INSERT INTO admin_event_campaign_audit (event_id, actor, action, reason, details)
             VALUES ('__all__', 'system', 'legacy_migration', 'Auto-migrated from game_content_configs.events', $1::jsonb)`,
            [JSON.stringify({ migrated_events: migratedIds })]
        );
        if (logger && logger.info) {
            logger.info("Migrated legacy game_content_configs.events to game_event_campaigns: " + migratedIds.join(", "));
        }
    } catch (_e) {
        // Ignore if game_content_configs is not yet initialized
    }
}

function syncEventCampaignsProjection(nk: nkruntime.Nakama): void {
    const relational = eventLoadRelationalCampaigns(nk, true);
    if (relational === null) return;
    const payload = {
        schema_version: 2,
        timezone: "Asia/Ho_Chi_Minh",
        upcoming_window_hours: 24,
        events: relational.map((c: any) => ({
            event_id: c.event_id,
            version: c.version,
            active: c.active,
            title: c.title,
            subtitle: c.subtitle,
            banner_title: c.banner_title,
            description: c.description,
            route_id: c.route_id,
            starts_at: c.starts_at,
            ends_at: c.ends_at,
            recurrence: c.recurrence,
            requirements: c.requirements,
            quests: (c.quests || []).map((q: any) => {
                const out: any = {
                    quest_id: q.quest_id,
                    name: q.name,
                    type: q.type,
                    target: q.target,
                    icon_type: q.icon_type,
                    icon_key: q.icon_key,
                    rewards: q.rewards,
                };
                if (q.filters && Object.keys(q.filters).length > 0) {
                    out.filters = q.filters;
                }
                return out;
            }),
        })),
    };
    nk.sqlExec(
        `INSERT INTO game_content_configs (id, payload, active, updated_at)
         VALUES ('events', $1::JSONB, TRUE, NOW())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, active = TRUE, updated_at = NOW()`,
        [JSON.stringify(payload)]
    );
}

function eventAdminError(code: number, message: string): string {
    return JSON.stringify({ success: false, code, message });
}

function eventRequireAdmin(ctx: nkruntime.Context): void {
    if (!ctx || !ctx.userId) throw { message: "Authentication required", code: 16 };
    if (typeof isConfigAdmin === "function" ? !isConfigAdmin(ctx) : false) {
        throw { message: "Forbidden", code: 7 };
    }
}

function eventParseRevision(val: any): string | null {
    if (typeof val === "number" && Number.isSafeInteger(val) && val >= 1) return String(val);
    if (typeof val === "string" && /^[1-9][0-9]{0,17}$/.test(val.trim())) return val.trim();
    return null;
}

function eventComputeFutureOccurrences(campaign: any, now: number, limit: number): any[] {
    const anchorStart = eventParseTime(campaign.starts_at);
    const anchorEnd = eventParseTime(campaign.ends_at);
    const duration = anchorEnd - anchorStart;
    if (anchorStart <= 0 || duration <= 0) return [];
    const interval = String(eventObject(campaign.recurrence).interval || "none").toLowerCase();

    const results: any[] = [];
    let probe = now;

    for (let k = 0; k < limit; k++) {
        let currentStart = anchorStart;
        let nextStart = anchorStart;
        if (interval === "week") {
            const step = 7 * 86400000;
            const index = Math.max(0, Math.floor((probe - anchorStart) / step));
            currentStart = anchorStart + index * step;
            nextStart = probe < anchorStart ? anchorStart : currentStart + step;
        } else if (interval === "month") {
            const anchor = eventLocalParts(anchorStart);
            const current = eventLocalParts(probe);
            let monthIndex = current.year * 12 + current.month;
            currentStart = eventMonthlyOccurrence(anchor, monthIndex);
            while ((currentStart <= 0 || currentStart > probe) && monthIndex >= anchor.year * 12 + anchor.month) {
                monthIndex--;
                currentStart = eventMonthlyOccurrence(anchor, monthIndex);
            }
            let nextIndex = Math.max(monthIndex + 1, anchor.year * 12 + anchor.month);
            nextStart = eventMonthlyOccurrence(anchor, nextIndex);
            while (nextStart <= 0 || nextStart <= probe) {
                nextIndex++;
                nextStart = eventMonthlyOccurrence(anchor, nextIndex);
            }
        } else if (interval === "year") {
            const anchor = eventLocalParts(anchorStart);
            let year = eventLocalParts(probe).year;
            currentStart = eventYearlyOccurrence(anchor, year);
            while ((currentStart <= 0 || currentStart > probe) && year >= anchor.year) {
                year--;
                currentStart = eventYearlyOccurrence(anchor, year);
            }
            let nextYear = Math.max(year + 1, anchor.year);
            nextStart = eventYearlyOccurrence(anchor, nextYear);
            while (nextStart <= 0 || nextStart <= probe) {
                nextYear++;
                nextStart = eventYearlyOccurrence(anchor, nextYear);
            }
        } else {
            currentStart = anchorStart;
            nextStart = anchorStart;
        }

        let chosenStart = 0;
        if (currentStart >= anchorStart && probe >= currentStart && probe < currentStart + duration) {
            chosenStart = currentStart;
        } else if (nextStart > probe) {
            chosenStart = nextStart;
        }

        if (chosenStart <= 0) break;
        const chosenEnd = chosenStart + duration;
        let phase = "scheduled";
        if (now >= chosenStart && now < chosenEnd) {
            phase = "active";
        } else if (chosenStart > now && chosenStart - now <= EVENT_UPCOMING_WINDOW_MS) {
            phase = "upcoming";
        }
        results.push({
            occurrence_id: String(chosenStart),
            starts_at_ms: String(chosenStart),
            ends_at_ms: String(chosenEnd),
            phase,
        });

        if (interval === "none") break;
        probe = chosenEnd + 1000;
    }

    return results;
}

function eventBuildAdminSummary(
    campaign: any,
    now: number,
    itemMap?: { [itemId: string]: any }
): any {
    const anchorStart = eventParseTime(campaign.starts_at);
    const anchorEnd = eventParseTime(campaign.ends_at);
    const duration = Math.max(0, anchorEnd - anchorStart);
    const interval = String(eventObject(campaign.recurrence).interval || "none").toLowerCase();
    const upcomingWindows = eventComputeFutureOccurrences(campaign, now, 2);

    let computedPhase = "expired";
    let currentOccurrenceId: string | null = null;
    let windowStartsAtMs: string | null = null;
    let windowEndsAtMs: string | null = null;
    let nextOccurrenceStartsAtMs: string | null = null;

    if (campaign.active === false) {
        computedPhase = "disabled";
        if (upcomingWindows.length > 0) {
            currentOccurrenceId = upcomingWindows[0].occurrence_id;
            windowStartsAtMs = upcomingWindows[0].starts_at_ms;
            windowEndsAtMs = upcomingWindows[0].ends_at_ms;
            nextOccurrenceStartsAtMs = upcomingWindows[0].starts_at_ms;
        }
    } else if (upcomingWindows.length > 0) {
        const first = upcomingWindows[0];
        computedPhase = first.phase;
        currentOccurrenceId = first.occurrence_id;
        windowStartsAtMs = first.starts_at_ms;
        windowEndsAtMs = first.ends_at_ms;
        if (first.phase === "active") {
            nextOccurrenceStartsAtMs = upcomingWindows.length > 1 ? upcomingWindows[1].starts_at_ms : null;
        } else {
            nextOccurrenceStartsAtMs = first.starts_at_ms;
        }
    }

    const reqObj = eventObject(campaign.requirements);
    const rawQuests = Array.isArray(campaign.quests) ? campaign.quests : [];
    const safeItemMap = itemMap || {};
    const quests = rawQuests.map((q: any, idx: number) => {
        const filters = eventObject(q.filters);
        const tracks = eventRewardTracks(q);
        return {
            quest_id: String(q.quest_id),
            sort_order: Number(q.sort_order || idx + 1),
            name: String(q.name || q.quest_id),
            type: String(q.type),
            target: Math.max(1, Number(q.target || 1)),
            icon_type: String(q.icon_type || "pack"),
            icon_key: String(q.icon_key || "gem_pouch"),
            filters: {
                stage_ids: Array.isArray(filters.stage_ids) ? filters.stage_ids.map((s: any) => String(s)) : [],
                elements: Array.isArray(filters.elements) ? filters.elements.map((s: any) => String(s)) : [],
                talisman_ids: Array.isArray(filters.talisman_ids)
                    ? filters.talisman_ids.map((n: any) => Number(n)).filter((n: number) => Number.isFinite(n))
                    : [],
                item_ids: Array.isArray(filters.item_ids) ? filters.item_ids.map((s: any) => String(s)) : [],
                item_prefixes: Array.isArray(filters.item_prefixes) ? filters.item_prefixes.map((s: any) => String(s)) : [],
            },
            normal_rewards: eventEnrichGrants(tracks.normal, safeItemMap),
            vip_required_level: Math.max(0, Number(tracks.vip.required_vip ?? 1)),
            vip_rewards: eventEnrichGrants(tracks.vip.grants, safeItemMap),
        };
    });

    return {
        event_id: String(campaign.event_id),
        server_id: String(campaign.server_id || "__global__"),
        version: Math.max(1, Number(campaign.version || 1)),
        active: Boolean(campaign.active),
        sort_order: Number(campaign.sort_order || 0),
        title: String(campaign.title || ""),
        subtitle: String(campaign.subtitle || ""),
        banner_title: String(campaign.banner_title || ""),
        description: String(campaign.description || ""),
        route_id: String(campaign.route_id || ""),
        required_level: Math.max(1, Number(reqObj.level || 1)),
        required_vip: Math.max(0, Number(reqObj.vip || 0)),
        timezone: "Asia/Ho_Chi_Minh",
        starts_at: String(campaign.starts_at),
        ends_at: String(campaign.ends_at),
        starts_at_ms: String(anchorStart),
        ends_at_ms: String(anchorEnd),
        duration_ms: String(duration),
        recurrence_interval: interval,
        quests_count: quests.length,
        quests,
        computed_phase: computedPhase,
        current_occurrence_id: currentOccurrenceId,
        window_starts_at_ms: windowStartsAtMs,
        window_ends_at_ms: windowEndsAtMs,
        next_occurrence_starts_at_ms: nextOccurrenceStartsAtMs,
        revision: String(campaign.revision || "1"),
        created_by: String(campaign.created_by || "system"),
        updated_by: String(campaign.updated_by || "system"),
        created_at: String(campaign.created_at || ""),
        updated_at: String(campaign.updated_at || ""),
    };
}

function eventReadDailyAdMissionConfig(nk: nkruntime.Nakama): any {
    let activeVersion = 0;
    let rawAds: any = null;
    try {
        const rows = nk.sqlQuery("SELECT value FROM remote_config_settings WHERE module = 'system' AND key = 'rewarded_ads' LIMIT 1", []);
        if (rows.length > 0 && rows[0].value) {
            rawAds = JSON.parse(String(rows[0].value));
        }
    } catch (_e) { }

    try {
        const active = getActiveRemoteConfig(nk);
        activeVersion = Number(active.version || 0);
        if (!rawAds && active.config && active.config.system && active.config.system.rewarded_ads) {
            rawAds = active.config.system.rewarded_ads;
        }
    } catch (_e) { }

    const adsObj = eventObject(rawAds);
    const placements = eventObject(adsObj.placements);
    const placement = eventObject(placements.daily_mission_talisman_fragment_ad);
    const mission = eventObject(adsObj.daily_mission);

    const enabled = placement.enabled !== false;
    const amount = Math.max(1, Number(placement.amount || 1));
    const dailyLimit = Math.max(1, Number(placement.daily_limit || 3));
    const completionCount = Math.max(1, Math.min(dailyLimit, Number(mission.completion_count || 3)));
    const fqRaw = String(mission.fragment_quality || "low").toLowerCase();
    const fragmentQuality = ["low", "medium", "high"].indexOf(fqRaw) >= 0 ? fqRaw : "low";

    return {
        placement_id: "daily_mission_talisman_fragment_ad",
        enabled,
        amount,
        daily_limit: dailyLimit,
        completion_count: completionCount,
        fragment_quality: fragmentQuality,
        active_config_version: activeVersion,
    };
}

function eventLoadItemCatalogMap(nk: nkruntime.Nakama): { [itemId: string]: any } {
    const map: { [itemId: string]: any } = {};
    try {
        const rows = nk.sqlQuery(
            "SELECT id, display_name, rarity, category, icon_id FROM game_items",
            []
        );
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            map[String(r.id)] = {
                id: String(r.id),
                display_name: String(r.display_name || r.id),
                rarity: String(r.rarity || "common"),
                category: String(r.category || ""),
                icon_id: String(r.icon_id || ""),
            };
        }
    } catch (_e) { }
    return map;
}

function eventEnrichGrants(grants: any[], itemMap: { [itemId: string]: any }): any[] {
    if (!Array.isArray(grants)) return [];
    return grants.map((raw: any) => {
        const g = eventObject(raw);
        const type = String(g.type || "");
        const amount = Math.max(1, Math.floor(Number(g.amount || 1)));
        if (type === "resource") {
            const id = String(g.id || "gold");
            return {
                type: "resource",
                id,
                amount,
                item_display_name: id === "gems" ? "Đá Quý" : "Vàng",
                item_rarity: id === "gems" ? "epic" : "rare",
            };
        }
        if (type === "stamina") {
            return {
                type: "stamina",
                amount,
                item_display_name: "Thể Lực",
                item_rarity: "uncommon",
            };
        }
        if (type === "item") {
            const id = String(g.id || "");
            const meta = itemMap[id];
            return {
                type: "item",
                id,
                amount,
                item_display_name: meta ? meta.display_name : id,
                item_rarity: meta ? meta.rarity : "common",
                item_category: meta ? meta.category : "",
                item_icon_id: meta ? meta.icon_id : "",
            };
        }
        if (type === "random_item") {
            const pool = Array.isArray(g.pool) ? g.pool.map((p: any) => String(p)) : [];
            const poolItems = pool.map((pid: string) => {
                const meta = itemMap[pid];
                return {
                    id: pid,
                    display_name: meta ? meta.display_name : pid,
                    rarity: meta ? meta.rarity : "common",
                };
            });
            return {
                type: "random_item",
                pool,
                amount,
                pool_items: poolItems,
            };
        }
        return { type, amount };
    });
}

function eventBuildAdminDetail(nk: nkruntime.Nakama, campaign: any, now: number): any {
    const itemMap = eventLoadItemCatalogMap(nk);
    const summary = eventBuildAdminSummary(campaign, now, itemMap);
    const upcomingOccurrences = eventComputeFutureOccurrences(campaign, now, 5);
    const auditRows = nk.sqlQuery(
        `SELECT id::TEXT AS id, event_id, actor, action, reason, details,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
         FROM admin_event_campaign_audit
         WHERE event_id IN ($1, '__all__')
         ORDER BY created_at DESC, id DESC
         LIMIT 15`,
        [String(campaign.event_id)]
    );
    const audits = auditRows.map((a: any) => ({
        id: String(a.id),
        event_id: String(a.event_id),
        actor: String(a.actor),
        action: String(a.action),
        reason: String(a.reason || ""),
        details: eventObject(eventParseJsonb(a.details)),
        created_at: String(a.created_at),
    }));

    return {
        ...summary,
        upcoming_occurrences: upcomingOccurrences,
        audits,
    };
}

function eventNormalizeAndValidateGrants(
    nk: nkruntime.Nakama,
    rawGrants: any,
    label: string,
    allowEmpty: boolean
): { grants?: any[]; error?: string } {
    if (!Array.isArray(rawGrants)) {
        return allowEmpty ? { grants: [] } : { error: `${label}: danh sách phần thưởng phải là mảng.` };
    }
    if (!allowEmpty && rawGrants.length === 0) {
        return { error: `${label}: bắt buộc có ít nhất 1 phần thưởng.` };
    }
    if (rawGrants.length > 16) {
        return { error: `${label}: tối đa 16 phần thưởng cho mỗi nhánh.` };
    }

    const normalized: any[] = [];
    const referencedItemIds: string[] = [];
    const seenItems: { [id: string]: boolean } = {};

    for (let i = 0; i < rawGrants.length; i++) {
        const g = eventObject(rawGrants[i]);
        const type = String(g.type || "").trim();
        const amount = Number(g.amount);
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000000) {
            return { error: `${label} (dòng #${i + 1}): số lượng phải là số nguyên dương từ 1 đến 100,000,000.` };
        }
        if (type === "resource") {
            const resId = String(g.id || "").trim();
            if (resId !== "gold" && resId !== "gems") {
                return { error: `${label} (dòng #${i + 1}): tài nguyên chỉ hỗ trợ 'gold' hoặc 'gems'.` };
            }
            normalized.push({ type: "resource", id: resId, amount });
        } else if (type === "stamina") {
            if (amount > 2000) {
                return { error: `${label} (dòng #${i + 1}): số lượng Thể Lực tối đa 2,000.` };
            }
            normalized.push({ type: "stamina", amount });
        } else if (type === "item") {
            const itemId = String(g.id || "").trim();
            if (!/^[A-Za-z0-9_.-]{1,100}$/.test(itemId)) {
                return { error: `${label} (dòng #${i + 1}): mã vật phẩm không hợp lệ.` };
            }
            if (!seenItems[itemId]) {
                seenItems[itemId] = true;
                referencedItemIds.push(itemId);
            }
            normalized.push({ type: "item", id: itemId, amount });
        } else if (type === "random_item") {
            if (!Array.isArray(g.pool) || g.pool.length < 1 || g.pool.length > 128) {
                return { error: `${label} (dòng #${i + 1}): bể vật phẩm ngẫu nhiên (pool) phải có từ 1 đến 128 vật phẩm.` };
            }
            const pool: string[] = [];
            const poolSeen: { [id: string]: boolean } = {};
            for (let k = 0; k < g.pool.length; k++) {
                const pid = String(g.pool[k] || "").trim();
                if (!/^[A-Za-z0-9_.-]{1,100}$/.test(pid)) {
                    return { error: `${label} (dòng #${i + 1}): mã vật phẩm trong bể ngẫu nhiên không hợp lệ.` };
                }
                if (!poolSeen[pid]) {
                    poolSeen[pid] = true;
                    pool.push(pid);
                }
                if (!seenItems[pid]) {
                    seenItems[pid] = true;
                    referencedItemIds.push(pid);
                }
            }
            normalized.push({ type: "random_item", pool, amount });
        } else {
            return { error: `${label} (dòng #${i + 1}): loại phần thưởng '${type}' không được hỗ trợ.` };
        }
    }

    if (referencedItemIds.length > 0) {
        const found = nk.sqlQuery(
            "SELECT id FROM game_items WHERE id IN (SELECT jsonb_array_elements_text($1::JSONB))",
            [JSON.stringify(referencedItemIds)]
        );
        const foundMap: { [id: string]: boolean } = {};
        for (let i = 0; i < found.length; i++) foundMap[String(found[i].id)] = true;
        const missing = referencedItemIds.filter((id) => !foundMap[id]);
        if (missing.length > 0) {
            return { error: `${label}: vật phẩm không tồn tại trong kho dữ liệu: ${missing.join(", ")}` };
        }
    }

    return { grants: normalized };
}

function rpcAdminEventCampaignList(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    eventRequireAdmin(ctx);
    createEventCampaignTables(nk, logger);

    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return eventAdminError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
        return eventAdminError(400, "Payload phải là JSON object.");
    }

    const filterPhase = typeof req.phase === "string" ? req.phase.trim().toLowerCase() : "all";
    const filterRecurrence = typeof req.recurrence === "string" ? req.recurrence.trim().toLowerCase() : "all";
    const search = typeof req.search === "string" ? req.search.trim().toLowerCase() : "";

    const nowRows = nk.sqlQuery("SELECT (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::BIGINT::TEXT AS server_time_ms", []);
    const serverTimeMsStr = nowRows.length ? String(nowRows[0].server_time_ms) : String(Date.now());
    const nowMs = Number(serverTimeMsStr) || Date.now();

    const allCampaigns = eventLoadRelationalCampaigns(nk, true) || [];
    const itemMap = eventLoadItemCatalogMap(nk);
    const allSummaries = allCampaigns.map((c: any) => eventBuildAdminSummary(c, nowMs, itemMap));

    const stats = {
        total: allSummaries.length,
        active_now: 0,
        upcoming_24h: 0,
        scheduled_future: 0,
        expired: 0,
        disabled: 0,
        total_quests: 0,
    };

    for (let i = 0; i < allSummaries.length; i++) {
        const s = allSummaries[i];
        stats.total_quests += Number(s.quests_count || 0);
        if (s.computed_phase === "active") stats.active_now++;
        else if (s.computed_phase === "upcoming") stats.upcoming_24h++;
        else if (s.computed_phase === "scheduled") stats.scheduled_future++;
        else if (s.computed_phase === "disabled") stats.disabled++;
        else stats.expired++;
    }

    const filtered = allSummaries.filter((s: any) => {
        if (filterPhase && filterPhase !== "all" && s.computed_phase !== filterPhase) return false;
        if (filterRecurrence && filterRecurrence !== "all" && s.recurrence_interval !== filterRecurrence) return false;
        if (search) {
            const questNames = Array.isArray(s.quests)
                ? s.quests.map((q: any) => `${q.quest_id} ${q.name}`).join(" ")
                : "";
            const hay = `${s.event_id} ${s.title} ${s.subtitle} ${s.banner_title} ${s.description} ${questNames}`.toLowerCase();
            if (hay.indexOf(search) < 0) return false;
        }
        return true;
    });

    const stageRows = nk.sqlQuery(
        "SELECT id, display_name, arc_id, level FROM game_stages ORDER BY sort_order ASC, level ASC, id ASC",
        []
    );
    const talismanRows = nk.sqlQuery(
        "SELECT id, display_name, element, tier FROM game_talismans ORDER BY id ASC",
        []
    );

    return JSON.stringify({
        success: true,
        data: {
            server_time_ms: serverTimeMsStr,
            timezone: "Asia/Ho_Chi_Minh",
            stats,
            campaigns: filtered,
            daily_ad_mission: eventReadDailyAdMissionConfig(nk),
            reference_options: {
                stages: stageRows.map((r: any) => ({
                    id: String(r.id),
                    display_name: String(r.display_name || r.id),
                    arc_id: String(r.arc_id || ""),
                    level: Number(r.level || 1),
                })),
                talismans: talismanRows.map((r: any) => ({
                    id: Number(r.id),
                    display_name: String(r.display_name || `Pháp Bảo #${r.id}`),
                    element: String(r.element || "metal"),
                    tier: String(r.tier || ""),
                })),
            },
        },
    });
}

function rpcAdminEventCampaignGet(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    eventRequireAdmin(ctx);
    createEventCampaignTables(nk, logger);

    let req: any = {};
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return eventAdminError(400, "JSON không hợp lệ."); }
    const eventId = typeof req.event_id === "string" ? req.event_id.trim() : "";
    if (!eventId || !/^[A-Za-z0-9_.-]{1,64}$/.test(eventId)) {
        return eventAdminError(400, "Mã sự kiện (event_id) không hợp lệ.");
    }

    const nowRows = nk.sqlQuery("SELECT (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::BIGINT::TEXT AS server_time_ms", []);
    const serverTimeMsStr = nowRows.length ? String(nowRows[0].server_time_ms) : String(Date.now());
    const nowMs = Number(serverTimeMsStr) || Date.now();

    const allCampaigns = eventLoadRelationalCampaigns(nk, true) || [];
    const found = allCampaigns.find((c: any) => String(c.event_id) === eventId);
    if (!found) {
        return eventAdminError(404, `Không tìm thấy chiến dịch sự kiện '${eventId}'.`);
    }

    return JSON.stringify({
        success: true,
        data: {
            server_time_ms: serverTimeMsStr,
            item: eventBuildAdminDetail(nk, found, nowMs),
        },
    });
}

function rpcAdminEventCampaignSave(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    eventRequireAdmin(ctx);
    createEventCampaignTables(nk, logger);

    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return eventAdminError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
        return eventAdminError(400, "Payload phải là JSON object.");
    }

    const c = eventObject(req.campaign || req);
    const eventId = typeof c.event_id === "string" ? c.event_id.trim() : "";
    if (!eventId || !/^[A-Za-z0-9_.-]{1,64}$/.test(eventId)) {
        return eventAdminError(422, "Mã sự kiện (event_id) chỉ cho phép chữ cái, số, dấu gạch dưới, dấu chấm, gạch ngang (1-64 ký tự).");
    }

    const isCreate = req.is_create === true;
    const existingRows = nk.sqlQuery(
        "SELECT event_id, version, revision::TEXT AS revision FROM game_event_campaigns WHERE event_id = $1",
        [eventId]
    );

    if (isCreate && existingRows.length > 0) {
        return eventAdminError(409, `Mã sự kiện '${eventId}' đã tồn tại. Vui lòng chọn mã khác hoặc mở chỉnh sửa.`);
    }
    if (!isCreate && existingRows.length === 0) {
        return eventAdminError(404, `Không tìm thấy sự kiện '${eventId}' để cập nhật.`);
    }

    let expectedRevision: string | null = null;
    if (!isCreate) {
        expectedRevision = eventParseRevision(req.expected_revision);
        if (!expectedRevision) {
            return eventAdminError(400, "Thiếu expected_revision hợp lệ khi cập nhật chiến dịch.");
        }
        if (String(existingRows[0].revision) !== expectedRevision) {
            return eventAdminError(409, "Chiến dịch vừa được cập nhật bởi phiên khác. Vui lòng tải lại trước khi lưu.");
        }
    }

    const title = typeof c.title === "string" ? c.title.trim() : "";
    if (!title || title.length > 160) {
        return eventAdminError(422, "Tiêu đề sự kiện (title) phải dài từ 1 đến 160 ký tự.");
    }
    const subtitle = typeof c.subtitle === "string" ? c.subtitle.trim().slice(0, 240) : "";
    const bannerTitle = typeof c.banner_title === "string" && c.banner_title.trim()
        ? c.banner_title.trim().slice(0, 160)
        : title;
    const description = typeof c.description === "string" ? c.description.trim().slice(0, 1000) : "";
    const routeId = typeof c.route_id === "string" ? c.route_id.trim() : "";
    if (EVENT_SUPPORTED_ROUTES.indexOf(routeId) < 0) {
        return eventAdminError(422, `Đích điều hướng (route_id = '${routeId}') không hợp lệ.`);
    }

    const active = c.active !== false;
    const sortOrder = Number.isSafeInteger(Number(c.sort_order)) ? Number(c.sort_order) : 0;
    const requiredLevel = Number(c.required_level ?? 1);
    const requiredVip = Number(c.required_vip ?? 0);
    if (!Number.isSafeInteger(requiredLevel) || requiredLevel < 1 || requiredLevel > 200) {
        return eventAdminError(422, "Cấp độ yêu cầu (required_level) phải từ 1 đến 200.");
    }
    if (!Number.isSafeInteger(requiredVip) || requiredVip < 0 || requiredVip > 20) {
        return eventAdminError(422, "Cấp VIP yêu cầu (required_vip) phải từ 0 đến 20.");
    }

    const startsAtMs = eventParseTime(c.starts_at);
    const endsAtMs = eventParseTime(c.ends_at);
    if (startsAtMs <= 0 || endsAtMs <= startsAtMs) {
        return eventAdminError(422, "Thời gian bắt đầu và kết thúc không hợp lệ (ends_at phải lớn hơn starts_at).");
    }
    const durationMs = endsAtMs - startsAtMs;
    const recurrenceInterval = typeof c.recurrence_interval === "string"
        ? c.recurrence_interval.trim().toLowerCase()
        : String(eventObject(c.recurrence).interval || "none").toLowerCase();
    if (EVENT_SUPPORTED_RECURRENCES.indexOf(recurrenceInterval) < 0) {
        return eventAdminError(422, "Chu kỳ lặp (recurrence_interval) chỉ hỗ trợ: none, week, month, year.");
    }
    if ((recurrenceInterval === "week" && durationMs >= 7 * 86400000)
        || (recurrenceInterval === "month" && durationMs >= 28 * 86400000)
        || (recurrenceInterval === "year" && durationMs >= 365 * 86400000)) {
        return eventAdminError(422, "Độ dài một kỳ sự kiện không được vượt quá hoặc chồng lấn chu kỳ lặp (Tuần < 7 ngày, Tháng < 28 ngày, Năm < 365 ngày).");
    }

    let version = Math.max(1, Math.floor(Number(c.version || 1)));
    if (!isCreate) {
        const oldVersion = Math.max(1, Number(existingRows[0].version || 1));
        if (req.bump_version === true) {
            version = oldVersion + 1;
        } else {
            version = Math.max(oldVersion, version);
        }
    }

    // Kiểm tra giới hạn độ dài khóa C277: ${event_id}_v${version}_${occurrence_id} <= 120
    const sampleKey = `${eventId}_v${version}_${startsAtMs}`;
    if (sampleKey.length > 120) {
        return eventAdminError(422, "Khóa lưu trữ tiến độ sự kiện (C277) vượt quá 120 ký tự. Vui lòng rút ngắn event_id.");
    }

    const rawQuests = Array.isArray(c.quests) ? c.quests : [];
    if (rawQuests.length < 1 || rawQuests.length > 50) {
        return eventAdminError(422, "Mỗi chiến dịch Huyền Thưởng phải có từ 1 đến 50 nhiệm vụ.");
    }

    const normalizedQuests: any[] = [];
    const seenQuestIds: { [id: string]: boolean } = {};
    const allStageRefs: string[] = [];
    const allTalismanRefs: number[] = [];
    const allItemRefs: string[] = [];

    for (let i = 0; i < rawQuests.length; i++) {
        const q = eventObject(rawQuests[i]);
        const questId = typeof q.quest_id === "string" ? q.quest_id.trim() : "";
        if (!questId || !/^[A-Za-z0-9_.-]{1,96}$/.test(questId)) {
            return eventAdminError(422, `Nhiệm vụ #${i + 1}: mã nhiệm vụ (quest_id) không hợp lệ (1-96 ký tự ASCII).`);
        }
        if (seenQuestIds[questId]) {
            return eventAdminError(422, `Nhiệm vụ #${i + 1}: mã nhiệm vụ '${questId}' bị trùng lặp trong cùng sự kiện.`);
        }
        seenQuestIds[questId] = true;

        const name = typeof q.name === "string" ? q.name.trim() : "";
        if (!name || name.length > 200) {
            return eventAdminError(422, `Nhiệm vụ '${questId}': tên hiển thị phải từ 1 đến 200 ký tự.`);
        }

        const questType = typeof q.type === "string" ? q.type.trim() : String(q.quest_type || "").trim();
        if (EVENT_SUPPORTED_QUEST_TYPES.indexOf(questType) < 0) {
            return eventAdminError(422, `Nhiệm vụ '${questId}': loại nhiệm vụ '${questType}' không hợp lệ.`);
        }

        const target = Number(q.target);
        if (!Number.isSafeInteger(target) || target < 1 || target > 100000000) {
            return eventAdminError(422, `Nhiệm vụ '${questId}': mục tiêu (target) phải từ 1 đến 100,000,000.`);
        }

        const iconTypeRaw = typeof q.icon_type === "string" ? q.icon_type.trim() : "pack";
        const iconType = EVENT_SUPPORTED_ICON_TYPES.indexOf(iconTypeRaw) >= 0 ? iconTypeRaw : "pack";
        const iconKey = typeof q.icon_key === "string" && q.icon_key.trim() ? q.icon_key.trim().slice(0, 80) : "gem_pouch";

        const rawFilters = eventObject(q.filters);
        const cleanFilters: any = {};

        if (questType === "specific_stage_clear") {
            const stageIds = Array.isArray(rawFilters.stage_ids)
                ? rawFilters.stage_ids.map((s: any) => String(s || "").trim()).filter((s: string) => s.length > 0)
                : [];
            if (stageIds.length > 0) {
                cleanFilters.stage_ids = Array.from(new Set(stageIds));
                for (const sid of cleanFilters.stage_ids) {
                    if (allStageRefs.indexOf(sid) < 0) allStageRefs.push(sid);
                }
            }
        } else if (questType === "element_upgrade") {
            const elements = Array.isArray(rawFilters.elements)
                ? rawFilters.elements.map((e: any) => String(e || "").trim().toLowerCase()).filter((e: string) => e.length > 0)
                : [];
            for (const el of elements) {
                if (EVENT_SUPPORTED_ELEMENTS.indexOf(el) < 0) {
                    return eventAdminError(422, `Nhiệm vụ '${questId}': hệ ngũ hành '${el}' không hợp lệ.`);
                }
            }
            if (elements.length > 0) cleanFilters.elements = Array.from(new Set(elements));
        } else if (questType === "talisman_enhance") {
            const talismanIds = Array.isArray(rawFilters.talisman_ids)
                ? rawFilters.talisman_ids.map((n: any) => Number(n)).filter((n: number) => Number.isSafeInteger(n) && n > 0)
                : [];
            if (talismanIds.length > 0) {
                cleanFilters.talisman_ids = Array.from(new Set(talismanIds));
                for (const tid of cleanFilters.talisman_ids) {
                    if (allTalismanRefs.indexOf(tid) < 0) allTalismanRefs.push(tid);
                }
            }
        } else if (questType === "item_earned") {
            const itemIds = Array.isArray(rawFilters.item_ids)
                ? rawFilters.item_ids.map((s: any) => String(s || "").trim()).filter((s: string) => s.length > 0)
                : [];
            const itemPrefixes = Array.isArray(rawFilters.item_prefixes)
                ? rawFilters.item_prefixes.map((s: any) => String(s || "").trim()).filter((s: string) => s.length > 0)
                : [];
            if (itemIds.length > 0) {
                cleanFilters.item_ids = Array.from(new Set(itemIds));
                for (const iid of cleanFilters.item_ids) {
                    if (allItemRefs.indexOf(iid) < 0) allItemRefs.push(iid);
                }
            }
            if (itemPrefixes.length > 0) {
                cleanFilters.item_prefixes = Array.from(new Set(itemPrefixes));
            }
        }

        const rawNormal = q.normal_rewards !== undefined ? q.normal_rewards : eventObject(q.rewards).normal;
        const normalCheck = eventNormalizeAndValidateGrants(nk, rawNormal, `Nhiệm vụ '${questId}' (Thưởng Thường)`, false);
        if (!normalCheck.grants) return eventAdminError(422, normalCheck.error || "Thưởng Thường không hợp lệ.");

        const rawVip = q.vip_rewards !== undefined ? q.vip_rewards : eventObject(eventObject(q.rewards).vip).grants;
        const vipCheck = eventNormalizeAndValidateGrants(nk, rawVip || [], `Nhiệm vụ '${questId}' (Thưởng VIP)`, true);
        if (!vipCheck.grants) return eventAdminError(422, vipCheck.error || "Thưởng VIP không hợp lệ.");

        const vipRequiredLevel = Number(q.vip_required_level ?? eventObject(eventObject(q.rewards).vip).required_vip ?? 1);
        if (!Number.isSafeInteger(vipRequiredLevel) || vipRequiredLevel < 0 || vipRequiredLevel > 20) {
            return eventAdminError(422, `Nhiệm vụ '${questId}': cấp VIP yêu cầu cho nhánh thưởng VIP phải từ 0 đến 20.`);
        }

        normalizedQuests.push({
            quest_id: questId,
            sort_order: i + 1,
            name,
            quest_type: questType,
            target,
            icon_type: iconType,
            icon_key: iconKey,
            filters: cleanFilters,
            normal_rewards: normalCheck.grants,
            vip_required_level: vipRequiredLevel,
            vip_rewards: vipCheck.grants,
        });
    }

    if (allStageRefs.length > 0) {
        const foundStages = nk.sqlQuery(
            "SELECT id FROM game_stages WHERE id IN (SELECT jsonb_array_elements_text($1::JSONB))",
            [JSON.stringify(allStageRefs)]
        );
        if (foundStages.length !== allStageRefs.length) {
            return eventAdminError(422, "Một hoặc nhiều mã ải (stage_ids) trong bộ lọc nhiệm vụ không tồn tại trong game_stages.");
        }
    }
    if (allTalismanRefs.length > 0) {
        const foundTalismans = nk.sqlQuery(
            "SELECT id FROM game_talismans WHERE id = ANY($1::INT[])",
            ["{" + allTalismanRefs.join(",") + "}"]
        );
        if (foundTalismans.length !== allTalismanRefs.length) {
            return eventAdminError(422, "Một hoặc nhiều mã Pháp Bảo (talisman_ids) trong bộ lọc nhiệm vụ không tồn tại trong game_talismans.");
        }
    }
    if (allItemRefs.length > 0) {
        const foundItems = nk.sqlQuery(
            "SELECT id FROM game_items WHERE id IN (SELECT jsonb_array_elements_text($1::JSONB))",
            [JSON.stringify(allItemRefs)]
        );
        if (foundItems.length !== allItemRefs.length) {
            return eventAdminError(422, "Một hoặc nhiều mã vật phẩm (item_ids) trong bộ lọc nhiệm vụ không tồn tại trong game_items.");
        }
    }

    const startsAtIso = new Date(startsAtMs).toISOString();
    const endsAtIso = new Date(endsAtMs).toISOString();
    const actor = String(ctx.userId || "admin");
    const reason = typeof req.reason === "string" ? req.reason.trim().slice(0, 300) : "";

    if (isCreate) {
        nk.sqlExec(
            `INSERT INTO game_event_campaigns
                (event_id, server_id, version, active, sort_order, title, subtitle, banner_title,
                 description, route_id, required_level, required_vip, timezone, starts_at, ends_at,
                 recurrence_interval, revision, created_by, updated_by)
             VALUES ($1, '__global__', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Asia/Ho_Chi_Minh',
                     $12::TIMESTAMPTZ, $13::TIMESTAMPTZ, $14, 1, $15, $15)`,
            [
                eventId,
                version,
                active,
                sortOrder,
                title,
                subtitle,
                bannerTitle,
                description,
                routeId,
                requiredLevel,
                requiredVip,
                startsAtIso,
                endsAtIso,
                recurrenceInterval,
                actor,
            ]
        );
    } else {
        const updated = nk.sqlQuery(
            `UPDATE game_event_campaigns
             SET version = $3,
                 active = $4,
                 sort_order = $5,
                 title = $6,
                 subtitle = $7,
                 banner_title = $8,
                 description = $9,
                 route_id = $10,
                 required_level = $11,
                 required_vip = $12,
                 starts_at = $13::TIMESTAMPTZ,
                 ends_at = $14::TIMESTAMPTZ,
                 recurrence_interval = $15,
                 revision = revision + 1,
                 updated_at = NOW(),
                 updated_by = $16
             WHERE event_id = $1 AND revision = $2::BIGINT
             RETURNING event_id, revision::TEXT AS revision`,
            [
                eventId,
                expectedRevision,
                version,
                active,
                sortOrder,
                title,
                subtitle,
                bannerTitle,
                description,
                routeId,
                requiredLevel,
                requiredVip,
                startsAtIso,
                endsAtIso,
                recurrenceInterval,
                actor,
            ]
        );
        if (!updated.length) {
            return eventAdminError(409, "Chiến dịch vừa thay đổi. Vui lòng tải lại trước khi lưu.");
        }
    }

    nk.sqlExec("DELETE FROM game_event_quests WHERE event_id = $1", [eventId]);
    for (let i = 0; i < normalizedQuests.length; i++) {
        const q = normalizedQuests[i];
        nk.sqlExec(
            `INSERT INTO game_event_quests
                (event_id, quest_id, sort_order, name, quest_type, target, icon_type, icon_key,
                 filters, normal_rewards, vip_required_level, vip_rewards)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::JSONB, $10::JSONB, $11, $12::JSONB)`,
            [
                eventId,
                q.quest_id,
                q.sort_order,
                q.name,
                q.quest_type,
                q.target,
                q.icon_type,
                q.icon_key,
                JSON.stringify(q.filters),
                JSON.stringify(q.normal_rewards),
                q.vip_required_level,
                JSON.stringify(q.vip_rewards),
            ]
        );
    }

    syncEventCampaignsProjection(nk);

    nk.sqlExec(
        `INSERT INTO admin_event_campaign_audit (event_id, actor, action, reason, details)
         VALUES ($1, $2, $3, $4, $5::JSONB)`,
        [
            eventId,
            actor,
            isCreate ? "create" : (req.bump_version === true ? "bump_version" : "update"),
            reason,
            JSON.stringify({
                title,
                version,
                active,
                starts_at: startsAtIso,
                ends_at: endsAtIso,
                recurrence_interval: recurrenceInterval,
                quests_count: normalizedQuests.length,
                bumped_version: req.bump_version === true,
            }),
        ]
    );

    return rpcAdminEventCampaignGet(ctx, logger, nk, JSON.stringify({ event_id: eventId }));
}

function rpcAdminEventCampaignToggle(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    eventRequireAdmin(ctx);
    createEventCampaignTables(nk, logger);

    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return eventAdminError(400, "JSON không hợp lệ."); }
    const eventId = typeof req.event_id === "string" ? req.event_id.trim() : "";
    const expectedRevision = eventParseRevision(req.expected_revision);
    if (!eventId || !expectedRevision || typeof req.active !== "boolean") {
        return eventAdminError(400, "Thiếu event_id, expected_revision hoặc cờ active (boolean).");
    }

    const actor = String(ctx.userId || "admin");
    const reason = typeof req.reason === "string" ? req.reason.trim().slice(0, 300) : "";

    const updated = nk.sqlQuery(
        `UPDATE game_event_campaigns
         SET active = $3,
             revision = revision + 1,
             updated_at = NOW(),
             updated_by = $4
         WHERE event_id = $1 AND revision = $2::BIGINT
         RETURNING event_id, title, active, revision::TEXT AS revision`,
        [eventId, expectedRevision, req.active, actor]
    );
    if (!updated.length) {
        const exists = nk.sqlQuery("SELECT 1 FROM game_event_campaigns WHERE event_id = $1", [eventId]);
        if (!exists.length) return eventAdminError(404, `Không tìm thấy sự kiện '${eventId}'.`);
        return eventAdminError(409, "Phiên bản dữ liệu đã thay đổi. Vui lòng tải lại trước khi bật/tắt.");
    }

    syncEventCampaignsProjection(nk);

    nk.sqlExec(
        `INSERT INTO admin_event_campaign_audit (event_id, actor, action, reason, details)
         VALUES ($1, $2, 'toggle', $3, $4::JSONB)`,
        [
            eventId,
            actor,
            reason,
            JSON.stringify({ active: req.active, new_revision: String(updated[0].revision) }),
        ]
    );

    return rpcAdminEventCampaignGet(ctx, logger, nk, JSON.stringify({ event_id: eventId }));
}

function rpcAdminEventCampaignDelete(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    eventRequireAdmin(ctx);
    createEventCampaignTables(nk, logger);

    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return eventAdminError(400, "JSON không hợp lệ."); }
    const eventId = typeof req.event_id === "string" ? req.event_id.trim() : "";
    const expectedRevision = eventParseRevision(req.expected_revision);
    if (!eventId || !expectedRevision) {
        return eventAdminError(400, "Thiếu event_id hoặc expected_revision khi xóa sự kiện.");
    }

    const totalRows = nk.sqlQuery("SELECT COUNT(*)::INT AS c FROM game_event_campaigns", []);
    if (totalRows.length > 0 && Number(totalRows[0].c || 0) <= 1) {
        return eventAdminError(422, "Hệ thống yêu cầu giữ lại ít nhất 1 chiến dịch trong Huyền Thưởng Bảng (bạn có thể Tắt hiển thị sự kiện thay vì xóa).");
    }

    const deleted = nk.sqlQuery(
        `DELETE FROM game_event_campaigns
         WHERE event_id = $1 AND revision = $2::BIGINT
         RETURNING event_id, title, version`,
        [eventId, expectedRevision]
    );
    if (!deleted.length) {
        const exists = nk.sqlQuery("SELECT 1 FROM game_event_campaigns WHERE event_id = $1", [eventId]);
        if (!exists.length) return eventAdminError(404, `Không tìm thấy sự kiện '${eventId}'.`);
        return eventAdminError(409, "Dữ liệu sự kiện vừa thay đổi. Vui lòng tải lại trước khi xóa.");
    }

    syncEventCampaignsProjection(nk);

    const actor = String(ctx.userId || "admin");
    const reason = typeof req.reason === "string" ? req.reason.trim().slice(0, 300) : "";
    nk.sqlExec(
        `INSERT INTO admin_event_campaign_audit (event_id, actor, action, reason, details)
         VALUES ($1, $2, 'delete', $3, $4::JSONB)`,
        [
            eventId,
            actor,
            reason,
            JSON.stringify({
                title: String(deleted[0].title),
                version: Number(deleted[0].version),
                deleted_revision: expectedRevision,
            }),
        ]
    );

    return JSON.stringify({
        success: true,
        data: { deleted_event_id: eventId },
    });
}

function rpcAdminEventDailyAdSave(
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
    nk: nkruntime.Nakama,
    payload: string
): string {
    eventRequireAdmin(ctx);
    createEventCampaignTables(nk, logger);

    let req: any;
    try { req = JSON.parse(payload || "{}"); } catch (_e) { return eventAdminError(400, "JSON không hợp lệ."); }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
        return eventAdminError(400, "Payload phải là JSON object.");
    }

    const enabled = req.enabled !== false;
    const amount = Number(req.amount);
    const dailyLimit = Number(req.daily_limit);
    const completionCount = Number(req.completion_count);
    const fragmentQuality = typeof req.fragment_quality === "string" ? req.fragment_quality.trim().toLowerCase() : "";

    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 50) {
        return eventAdminError(422, "Số lượng mảnh Pháp Bảo thưởng (amount) phải từ 1 đến 50.");
    }
    if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 20) {
        return eventAdminError(422, "Giới hạn lượt xem mỗi ngày (daily_limit) phải từ 1 đến 20.");
    }
    if (!Number.isSafeInteger(completionCount) || completionCount < 1 || completionCount > dailyLimit) {
        return eventAdminError(422, "Số lượt hoàn thành nhiệm vụ (completion_count) phải từ 1 và không vượt quá daily_limit.");
    }
    if (["low", "medium", "high"].indexOf(fragmentQuality) < 0) {
        return eventAdminError(422, "Phẩm chất mảnh Pháp Bảo (fragment_quality) chỉ hỗ trợ: low (Hạ phẩm), medium (Trung phẩm), high (Thượng phẩm).");
    }

    const fragCheck = nk.sqlQuery(
        "SELECT COUNT(*)::INT AS c FROM game_items WHERE category = 'talisman_fragment' AND attributes->>'quality' = $1",
        [fragmentQuality]
    );
    if (!fragCheck.length || Number(fragCheck[0].c || 0) < 1) {
        return eventAdminError(422, `Trong kho vật phẩm chưa có mảnh Pháp Bảo nào thuộc phẩm chất '${fragmentQuality}'.`);
    }

    let currentAds: any = null;
    try {
        const rows = nk.sqlQuery("SELECT value FROM remote_config_settings WHERE module = 'system' AND key = 'rewarded_ads' LIMIT 1", []);
        if (rows.length > 0 && rows[0].value) {
            currentAds = JSON.parse(String(rows[0].value));
        }
    } catch (_e) { }
    if (!currentAds || typeof currentAds !== "object") {
        const active = getActiveRemoteConfig(nk);
        currentAds = (active.config && active.config.system && active.config.system.rewarded_ads) || {
            schema_version: 2,
            placements: {
                stamina_dialog_ad: { type: "stamina", amount: 15, daily_limit: 3 },
                daily_mission_talisman_fragment_ad: { type: "daily_fragment", amount: 1, daily_limit: 3 },
                card_reroll_ad: { type: "card_reroll", amount: 1, run_limit: 3 },
                combat_revive_ad: { type: "combat_revive", amount: 1, run_limit: 1 },
                stage_reward_x2_ad: { type: "stage_reward_x2", amount: 2, daily_limit: 5 },
                talisman_enhance_charm_ad: { type: "item", amount: 1, item_id: "talisman_enhance_charm", daily_limit: 1 },
                element_enlightenment_charm_ad: { type: "item", amount: 1, item_id: "element_enlightenment_charm", daily_limit: 1 },
            },
            daily_mission: { completion_count: 3, fragment_quality: "low" },
        };
    }

    currentAds.schema_version = 2;
    currentAds.placements = eventObject(currentAds.placements);
    currentAds.placements.daily_mission_talisman_fragment_ad = {
        ...eventObject(currentAds.placements.daily_mission_talisman_fragment_ad),
        type: "daily_fragment",
        enabled,
        amount,
        daily_limit: dailyLimit,
    };
    currentAds.daily_mission = {
        ...eventObject(currentAds.daily_mission),
        completion_count: completionCount,
        fragment_quality: fragmentQuality,
    };

    if (typeof validRewardedAdsConfig === "function" && !validRewardedAdsConfig(currentAds)) {
        return eventAdminError(422, "Cấu hình system.rewarded_ads sau khi cập nhật không hợp lệ.");
    }

    const actor = String(ctx.userId || "admin");
    nk.sqlExec(
        `INSERT INTO remote_config_settings (module, key, value_type, value, description, is_active, updated_at, updated_by)
         VALUES ('system', 'rewarded_ads', 'json', $1, 'Cấu hình quảng cáo nhận thưởng & nhiệm vụ ngày', TRUE, NOW(), $2)
         ON CONFLICT (module, key) DO UPDATE SET
            value_type = 'json',
            value = EXCLUDED.value,
            is_active = TRUE,
            updated_at = NOW(),
            updated_by = EXCLUDED.updated_by`,
        [JSON.stringify(currentAds), actor]
    );

    if (req.publish_now !== false && typeof publishValidatedConfig === "function") {
        const pubRes = JSON.parse(publishValidatedConfig(actor, nk, "{}"));
        if (pubRes.status !== "ok") {
            return eventAdminError(422, pubRes.message || "Không thể phát hành bản cấu hình mới cho nhiệm vụ quảng cáo.");
        }
    }

    const reason = typeof req.reason === "string" ? req.reason.trim().slice(0, 300) : "";
    nk.sqlExec(
        `INSERT INTO admin_event_campaign_audit (event_id, actor, action, reason, details)
         VALUES ('daily_mission_talisman_fragment_ad', $1, 'daily_ad_save', $2, $3::JSONB)`,
        [
            actor,
            reason,
            JSON.stringify({ enabled, amount, daily_limit: dailyLimit, completion_count: completionCount, fragment_quality: fragmentQuality }),
        ]
    );

    const nowRows = nk.sqlQuery("SELECT (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000))::BIGINT::TEXT AS server_time_ms", []);
    const serverTimeMsStr = nowRows.length ? String(nowRows[0].server_time_ms) : String(Date.now());

    return JSON.stringify({
        success: true,
        data: {
            server_time_ms: serverTimeMsStr,
            daily_ad_mission: eventReadDailyAdMissionConfig(nk),
        },
    });
}

