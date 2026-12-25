// Authoritative server-side telemetry recorder for Soft Launch & C239 balancing.
// Note: Built via esbuild --bundle=false and concatenated into build/index.js (no ES import/export).

interface TelemetryEventInput {
    eventName: string;
    userId: string;
    serverId?: string;
    releaseId?: string;
    source?: "server" | "client_ftue";
    eventKey?: string;
    props?: Record<string, any>;
}

const TELEMETRY_PII_PATTERN = /(email|phone|token|password|passwd|secret|address|real_name|full_name|cccd|cmnd|receipt|ip_addr|remote_ip|authorization|cookie)/i;
const TELEMETRY_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let _telemetryEnsuredMonth = "";

function telemetryCurrentMonthUtc(nowMs?: number): string {
    const d = new Date(nowMs === undefined ? Date.now() : nowMs);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    return y + "-" + (m < 10 ? "0" + m : String(m)) + "-01";
}

function telemetrySanitizeProps(props: Record<string, any> | undefined): Record<string, any> {
    const clean: Record<string, any> = {};
    if (!props || typeof props !== "object" || Array.isArray(props)) return clean;
    const keys = Object.keys(props);
    let count = 0;
    for (let i = 0; i < keys.length && count < 24; i++) {
        const rawKey = String(keys[i] || "").trim().slice(0, 64);
        if (!rawKey || TELEMETRY_PII_PATTERN.test(rawKey)) continue;
        const val = props[keys[i]];
        if (val === undefined || val === null) continue;
        if (typeof val === "boolean") {
            clean[rawKey] = val;
            count++;
        } else if (typeof val === "number") {
            if (Number.isFinite(val)) {
                clean[rawKey] = Math.round(val * 10000) / 10000;
                count++;
            }
        } else if (typeof val === "string") {
            clean[rawKey] = val.slice(0, 160);
            count++;
        }
    }
    return clean;
}

function telemetryResolveServerId(nk: nkruntime.Nakama, explicit?: string): string {
    if (explicit && typeof explicit === "string") return explicit.slice(0, 64);
    const ctx = (nk as any)?.__characterContext;
    if (ctx && typeof ctx.serverId === "string") return ctx.serverId.slice(0, 64);
    return "";
}

function telemetryResolveReleaseId(nk: nkruntime.Nakama, explicit?: string): string {
    if (explicit && typeof explicit === "string") return explicit.slice(0, 128);
    try {
        if (typeof getActiveContentReleaseId === "function") {
            const rel = getActiveContentReleaseId(nk);
            if (rel) return String(rel).slice(0, 128);
        }
    } catch (_e) {}
    return "";
}

function recordTelemetryEvent(
    nk: nkruntime.Nakama,
    logger: nkruntime.Logger | null | undefined,
    input: TelemetryEventInput
): void {
    try {
        if (!nk || !input) return;
        const eventName = String(input.eventName || "").trim().slice(0, 64);
        const userId = String(input.userId || "").trim();
        if (!eventName || !TELEMETRY_UUID_PATTERN.test(userId)) return;
        const month = telemetryCurrentMonthUtc();
        if (_telemetryEnsuredMonth !== month) {
            try {
                nk.sqlExec("SELECT log_economy.ensure_telemetry_month($1::date)", [month]);
                _telemetryEnsuredMonth = month;
            } catch (_partErr) {
                // Partition may already exist or function may be running under restricted role.
            }
        }
        const serverId = telemetryResolveServerId(nk, input.serverId);
        const releaseId = telemetryResolveReleaseId(nk, input.releaseId);
        const source = input.source === "client_ftue" ? "client_ftue" : "server";
        const rawKey = input.eventKey !== undefined && input.eventKey !== null ? String(input.eventKey).trim().slice(0, 200) : "";
        const eventKey = rawKey.length > 0 ? rawKey : null;
        const propsJson = JSON.stringify(telemetrySanitizeProps(input.props));
        if (eventKey) {
            nk.sqlExec(
                `INSERT INTO log_economy.telemetry_event
                  (event_month, event_name, user_id, server_id, release_id, source, event_key, props)
                 VALUES ($1::date, $2, $3::uuid, $4, $5, $6, $7, $8::jsonb)
                 ON CONFLICT (event_month, event_key) WHERE event_key IS NOT NULL DO NOTHING`,
                [month, eventName, userId, serverId, releaseId, source, eventKey, propsJson]
            );
        } else {
            nk.sqlExec(
                `INSERT INTO log_economy.telemetry_event
                  (event_month, event_name, user_id, server_id, release_id, source, props)
                 VALUES ($1::date, $2, $3::uuid, $4, $5, $6, $7::jsonb)`,
                [month, eventName, userId, serverId, releaseId, source, propsJson]
            );
        }
    } catch (error) {
        if (logger && typeof logger.warn === "function") {
            try {
                logger.warn("telemetry_record_failed event=%s err=%s", String(input && input.eventName || ""), String(error).slice(0, 120));
            } catch (_logErr) {}
        }
    }
}

function recordStageEndTelemetry(
    nk: nkruntime.Nakama,
    logger: nkruntime.Logger | null | undefined,
    userId: string,
    info: {
        won: boolean;
        matchId?: string;
        runId?: string;
        arcId?: string;
        stageId?: string;
        difficultyId?: string;
        heroId?: string;
        durationSec?: number;
        failWave?: number;
        combatPower?: number;
        recommendedPower?: number;
        grade?: string;
        failReason?: string;
        oldLevel?: number;
        newLevel?: number;
        serverId?: string;
    }
): void {
    const keyBase = String(info.matchId || info.runId || "");
    const eventName = info.won ? "stage_clear" : "stage_fail";
    recordTelemetryEvent(nk, logger, {
        eventName,
        userId,
        serverId: info.serverId,
        eventKey: keyBase ? "stage_end:" + keyBase : undefined,
        props: {
            arc_id: String(info.arcId || ""),
            stage_id: String(info.stageId || ""),
            difficulty: String(info.difficultyId || ""),
            hero_id: String(info.heroId || ""),
            duration_sec: Number.isFinite(Number(info.durationSec)) ? Math.max(0, Number(info.durationSec)) : 0,
            fail_wave: info.won ? 0 : Math.max(0, Math.floor(Number(info.failWave || 0))),
            combat_power: Math.max(0, Math.round(Number(info.combatPower || 0))),
            recommended_power: Math.max(0, Math.round(Number(info.recommendedPower || 0))),
            grade: String(info.grade || ""),
            fail_reason: info.won ? "" : String(info.failReason || "defeat"),
        },
    });
    const oldLv = Math.max(1, Math.floor(Number(info.oldLevel || 1)));
    const newLv = Math.max(1, Math.floor(Number(info.newLevel || 1)));
    if (newLv > oldLv) {
        recordTelemetryEvent(nk, logger, {
            eventName: "level_up",
            userId,
            serverId: info.serverId,
            eventKey: keyBase ? "level_up:" + keyBase + ":" + newLv : undefined,
            props: {
                old_level: oldLv,
                new_level: newLv,
                hero_id: String(info.heroId || ""),
                stage_id: String(info.stageId || ""),
            },
        });
        if (oldLv < 5 && newLv >= 5) {
            const sid = telemetryResolveServerId(nk, info.serverId);
            recordTelemetryEvent(nk, logger, {
                eventName: "reach_level_5",
                userId,
                serverId: sid,
                eventKey: "reach_level_5:" + userId + ":" + sid,
                props: {
                    hero_id: String(info.heroId || ""),
                    stage_id: String(info.stageId || ""),
                    level: newLv,
                },
            });
        }
    }
}
