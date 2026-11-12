const assert=require('node:assert/strict');
const {missingDrafts}=require('../tools/gift_codes.cjs');
const now=Date.now();
const source=[{expected_revision:5,definition:{code:'FIXTURE_NEW',enabled:true,expires_at_ms:now+86400000,used_count:20,revision:5,rewards:[{type:'resource',id:'gold',amount:1}]}},
    {definition:{code:'FIXTURE_EXISTING',enabled:true,expires_at_ms:now+86400000,rewards:[{type:'resource',id:'gold',amount:999}]}}];
const before=structuredClone(source);
const result=missingDrafts(source,[{key:'FIXTURE_EXISTING',value:{used_count:42}}],now);
assert.equal(result.length,1);
assert.equal(result[0].definition.code,'FIXTURE_NEW');
assert.equal(result[0].expected_revision,0);
assert.equal(result[0].definition.enabled,false);
assert.equal(result[0].definition.used_count,undefined);
assert.equal(result[0].definition.revision,undefined);
assert.deepEqual(result[0].definition.rewards,source[0].definition.rewards);
assert.deepEqual(source,before);
assert.equal(missingDrafts(source,[{key:'FIXTURE_NEW'},{key:'FIXTURE_EXISTING'}],now).length,0);
assert.throws(()=>missingDrafts([{definition:{code:'FIXTURE_OLD',expires_at_ms:now-1}}],[],now),/Expired/);
assert.throws(()=>missingDrafts([source[0],source[0]],[],now),/duplicate/);
console.log('PASS private gift import: preserves source codes/rewards, creates disabled missing rows only, never overwrites existing counters, rejects expired/duplicate input');
