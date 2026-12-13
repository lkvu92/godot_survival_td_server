const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const server = path.resolve(__dirname,"..");
const context = vm.createContext({
  readContentConfig: () => ({}),
  cpArray: value => Array.isArray(value) ? value : [],
  serverGrantInventoryItem: (_nk, items, id, amount) => {
    const item = items.find(entry => entry.item_id === id);
    if (item) item.quantity += amount;
    else items.push({item_id:id,quantity:amount});
    return true;
  },
  talismanItemQuantity: (items, id) => items.find(entry => entry.item_id === id)?.quantity || 0,
});
for (const file of ["progression_rpc","monetization_rpc"])
  vm.runInContext(fs.readFileSync(path.join(server,"nakama/data/modules/build",file+".js"),"utf8"),context);
const config = JSON.parse(fs.readFileSync(path.join(server,"data/rewarded_ads.json"),"utf8"));
assert.equal(context.validRewardedAdsConfig(config),true);
assert.equal(context.validRewardedAdsConfig({...config,placements:{ruins_ticket_ad:{type:"ruins_ticket",amount:1,weekly_limit:4}}}),false);
const monday = Date.UTC(2026,11,6,17);
let verifiedMs = monday;
let delivery = "ad";
let conflict = false;
let scope = "sv1";
const claims = new Map(), storage = new Map(), logs = [];
const key = row => scope+":"+row.collection+"/"+row.key;
const inv = {collection:"player_inventory",key:"items"};
for (const serverId of ["sv1","sv2"]) {
  scope=serverId;
  storage.set(key(inv),{...inv,version:"1",value:{items:[]}});
}
scope="sv1";
const runtime = {
  sqlQuery(query, args) {
    if (query.includes("verified_ms")) return [{delivery_source:delivery,verified_ms:verifiedMs}];
    if (query.includes("COUNT(*)")) {
      const [user, day] = args;
      return [{used:[...claims.values()].filter(entry=>entry.user===user&&entry.day===day).length}];
    }
    if (query.startsWith("SELECT 1")) return claims.has(args[0]+":"+args[1])?[{exists:1}]:[];
    if (query.startsWith("INSERT")) {
      const [user, day, session, limit] = args;
      const used = [...claims.values()].filter(entry=>entry.user===user&&entry.day===day).length;
      if (used>=limit) return [];
      claims.set(user+":"+session,{user,day});
      return [{claim_slot:used+1}];
    }
    throw Error("unexpected SQL");
  },
  sqlExec() {},
  storageRead: refs => refs.map(row => storage.get(key(row))).filter(Boolean).map(value=>structuredClone(value)),
  storageWrite(writes) {
    if (conflict) throw Error("version conflict");
    for (const write of writes) assert.equal(storage.get(key(write))?.version || "*",write.version);
    for (const write of writes) storage.set(key(write),{...structuredClone(write),version:"2"});
  },
};
const grant = id => context.grantRuinsAdTicket(runtime,"account",id,{info:entry=>logs.push(JSON.parse(entry))});
const balance = () => context.talismanItemQuantity(storage.get(key(inv)).value.items,"ruins_sweep_ticket");
delivery = "no_ads";
assert.equal(grant("no-ads-1").granted,true);
assert.equal(grant("no-ads-1").granted,true);
assert.equal(claims.size,1);
assert.equal(balance(),1);
verifiedMs += 604800000;
delivery = "ad";
conflict = true;
assert.equal(grant("ad1").status,"verified");
assert.equal(balance(),1);
assert.equal(logs.length,1);
conflict = false;
assert.equal(grant("ad1").granted,true);
assert.equal(grant("ad1").granted,true);
assert.equal(balance(),2);
scope="sv2";
assert.equal(grant("ad2").granted,true);
assert.equal(grant("ad3").granted,true);
assert.equal(grant("ad4").granted,true);
assert.equal(grant("extra").status,"rejected");
assert.equal(balance(),3);
assert.equal(context.ruinsAdClaimsUsed(runtime,"account",monday),1);
assert.equal(context.ruinsAdClaimsUsed(runtime,"account",verifiedMs),4);
assert.deepEqual(logs.map(entry=>entry.ad_session_id),["no-ads-1","ad1","ad2","ad3","ad4"]);
verifiedMs += 604800000;
assert.equal(grant("ad5").granted,true);
assert.equal(context.ruinsAdClaimsUsed(runtime,"account",verifiedMs),1);
assert.equal(balance(),4);
verifiedMs += 604800000;
delivery = "no_ads";
assert.equal(grant("no-ads-2").granted,true);
assert.equal(grant("no-ads-3").granted,true);
assert.equal(grant("no-ads-4").granted,true);
assert.equal(grant("no-ads-5").granted,true);
assert.equal(grant("no-ads-6").status,"rejected");
assert.equal(context.ruinsAdClaimsUsed(runtime,"account",verifiedMs),4);
assert.equal(balance(),8);
console.log("PASS Di tích ads: verified callback, cross-character weekly cap, retry, receipt and log");
