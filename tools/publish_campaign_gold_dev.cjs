"use strict";

const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const mode = process.argv[2];
assert(["--check", "--apply", "--verify"].includes(mode));
const container = "ttl-data-dev-postgres-1";
const [target] = JSON.parse(execFileSync("docker", ["inspect", container], {encoding:"utf8"}));
assert(target.State.Running && target.Config.Labels["com.docker.compose.project"] === "ttl-data-dev");
assert(target.NetworkSettings.Ports["5432/tcp"].some(port => port.HostIp === "127.0.0.1" && port.HostPort === "15433"));
const sql = input => execFileSync("docker", ["exec", "-i", container, "psql", "-XAtq", "-U", "nakama", "-d", "nakama",
    "-v", "ON_ERROR_STOP=1"], {input, encoding:"utf8", maxBuffer:4*1024*1024}).trim();
const literal = text => "'" + String(text).replaceAll("'", "''") + "'";
const read = name => JSON.parse(fs.readFileSync(path.join(__dirname, "../data", name + ".json"), "utf8"));
const levels = new Map(read("stage_levels").map(row => [row.stage_id + "|" + row.level_id, row.gold_reward]));
const arcs = new Map(read("arcs").map(arc => [arc.order, arc]));
const rowsQuery = `SELECT a.sort_order AS arc_order, s.sort_order AS stage_order, a.id AS arc_id,
    s.id AS stage_id, l.level_id, l.gold_reward
    FROM game_arcs a JOIN game_stages s ON s.arc_id=a.id JOIN game_stage_levels l ON l.stage_id=s.id
    WHERE a.sort_order BETWEEN 1 AND 10`;
const readState = () => JSON.parse(sql(`SELECT jsonb_build_object(
    'release',(SELECT max(config_version) FROM remote_config_releases),
    'rows',(SELECT jsonb_agg(to_jsonb(r) ORDER BY arc_order,stage_order,level_id) FROM (${rowsQuery}) r))`));
const state = readState();
assert(Number.isSafeInteger(state.release) && state.release > 0);
assert.equal(state.rows.length, 300);
const groups = new Map();
for (const row of state.rows) {
    const source = row.arc_order <= 7 ? arcs.get(row.arc_order) : arcs.get(7);
    const sourceStage = source.stage_ids[row.stage_order - 1];
    const expectedStage = row.arc_order <= 7 ? sourceStage : `stage_${row.arc_order}_${String(row.stage_order).padStart(2, "0")}`;
    assert.equal(row.stage_id, expectedStage);
    if (row.arc_order <= 7) assert.equal(row.arc_id, source.id);
    const key = row.arc_order + "|" + row.stage_order;
    const group = groups.get(key) || [];
    const gold = levels.get(sourceStage + "|" + row.level_id);
    const normal = levels.get(sourceStage + "|normal");
    const multiplier = {normal:1, epic:2.25, legend:3.5}[row.level_id];
    assert(Number.isSafeInteger(gold) && gold > 0 && gold === Math.round(normal * multiplier));
    group.push({...row, gold});
    groups.set(key, group);
}
assert.equal(groups.size, 100);
for (const group of groups.values()) {
    assert.deepEqual(group.map(row => row.level_id), ["epic", "legend", "normal"]);
    const normal = group[2];
    assert(normal.gold_reward * 2 === normal.gold || group.every(row => row.gold_reward === row.gold),
        "Unexpected Develop gold baseline for " + normal.stage_id);
}
const changes = [...groups.values()].flat().filter(row => row.gold_reward !== row.gold);
if (mode === "--verify") assert.equal(changes.length, 0);
if (mode !== "--apply" || changes.length === 0) {
    console.log(JSON.stringify({mode, stages:groups.size, rows:state.rows.length, changed:changes.length, release:state.release}));
    process.exit(0);
}

const backup = path.resolve(__dirname, "../../tmp", "campaign-gold-before-" + Date.now() + ".json");
fs.mkdirSync(path.dirname(backup), {recursive:true});
fs.writeFileSync(backup, JSON.stringify(state, null, 2) + "\n", {flag:"wx"});
const payload = [...groups.values()].flat();
sql(`BEGIN;
SET LOCAL lock_timeout='8s';
LOCK TABLE game_arcs,game_stages IN SHARE MODE;
LOCK TABLE game_stage_levels,remote_config_releases IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE gold_plan ON COMMIT DROP AS SELECT * FROM jsonb_to_recordset(${literal(JSON.stringify(payload))}::jsonb)
    AS r(arc_order int,stage_order int,arc_id text,stage_id text,level_id text,gold_reward int,gold int);
DO $guard$ BEGIN
    IF (SELECT max(config_version) FROM remote_config_releases) <> ${state.release}
        OR EXISTS((${rowsQuery}) EXCEPT SELECT arc_order,stage_order,arc_id,stage_id,level_id,gold_reward FROM gold_plan)
        OR (SELECT count(*) FROM (${rowsQuery}) r) <> 300 THEN
        RAISE EXCEPTION 'CAMPAIGN_GOLD_BASELINE_CHANGED';
    END IF;
END $guard$;
UPDATE game_stage_levels l SET gold_reward=p.gold,updated_at=NOW()
FROM gold_plan p WHERE l.stage_id=p.stage_id AND l.level_id=p.level_id AND l.gold_reward IS DISTINCT FROM p.gold;
DO $verify$ BEGIN
    IF EXISTS((${rowsQuery}) EXCEPT SELECT arc_order,stage_order,arc_id,stage_id,level_id,gold FROM gold_plan) THEN
        RAISE EXCEPTION 'CAMPAIGN_GOLD_READBACK_MISMATCH';
    END IF;
END $verify$;
INSERT INTO remote_config_releases(config_version,snapshot,min_app_version,latest_app_version,store_url,published_by)
SELECT config_version+1,snapshot,min_app_version,latest_app_version,store_url,'develop:campaign-gold-c144-v1.6.3'
FROM remote_config_releases WHERE config_version=${state.release};
COMMIT;`);
const after = readState();
assert.equal(after.release, state.release + 1);
for (const [index, row] of payload.entries()) {
    const {gold, ...before} = row;
    assert.deepEqual(after.rows[index], {...before, gold_reward:gold});
}
console.log(JSON.stringify({mode, stages:groups.size, rows:state.rows.length, changed:changes.length, release:after.release, backup}));
