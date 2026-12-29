// Run after building the Nakama runtime.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const modules = path.resolve(__dirname, "../nakama/data/modules/build");
const read = name => fs.readFileSync(path.join(modules, name + ".js"), "utf8");
const context = vm.createContext({});
vm.runInContext(read("server_context") + "\n" + read("portal_admin_rpc"), context);

const sessions = [
  { userId: "a", status: "new" },
  { userId: "a", status: "new" },
  { userId: "b", status: "old" },
  { userId: "logged-out", status: "gone" },
];
let lookups = 0;
const nk = {
  sqlQuery(sql, args) {
    if (sql.includes("FROM game_servers")) {
      return [{ server_id: "s0000", generation: 3 }, { server_id: "s002", generation: 2 }];
    }
    assert.match(sql, /FROM player_login_sessions/);
    assert.ok(args[0].length <= 500);
    lookups++;
    return args[0].filter(id => id !== "logged-out").map(id => ({ id, login: "new" }));
  },
  streamUserList(stream, hidden, visible) {
    assert.equal(stream.mode, 124);
    assert.equal(hidden, true);
    assert.equal(visible, false);
    if (stream.label === "c308_announce:s0000:g3") return sessions;
    assert.equal(stream.label, "c308_announce:s002:g2");
    return sessions.slice(0, 1);
  },
};
const query = () => JSON.parse(JSON.stringify(context.portalPresence(nk)));
assert.deepEqual(query(), { a: ["s0000", "s002"] });
assert.equal(lookups, 1);
sessions.length = 0;
assert.deepEqual(query(), {});
assert.equal(lookups, 1);
for (let i = 0; i < 501; i++) sessions.push({ userId: String(i), status: "new" });
assert.equal(Object.keys(query()).length, 501);
assert.equal(lookups, 3);
assert.throws(() => context.portalPresence({ ...nk, streamUserList() { throw Error("unavailable"); } }));
console.log("PASS portal presence: current server generations, login fencing, deduplication, batching, outage");
