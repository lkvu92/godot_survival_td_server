'use strict';
const assert = require('node:assert/strict');
const {sandbox} = require('../tools/apply_hero8_local.cjs').buildVmRuntime();
const skills = require('../data/skills.json');
const validate = rows => sandbox.validateSeedRequest({table:'skills',rows});
assert.equal(validate(skills),'');
const get = id => structuredClone(skills.find(s=>s.id===id));
const matrix=['NBB-','NBNB','NBN-','NN-B','NBBN','N---','----','NBBB','NBBB','BBBN'];
for (const [i,row] of matrix.entries()) for (const [slot,code] of [...row].entries()) {
  const skill=get(`hero_${i+1}_skill_${slot+1}`);
  assert.equal(skill.levels.length,5);
  for (const level of skill.levels) {
    assert.equal(level.pierce_policy,({B:'unblockable',N:'normal'})[code],skill.id);
    if(code==='-') continue;
    const note=level.shield_note||level.policy_note;
    assert(level.ui_description_rows.includes(note.vi) && level.description_rows.includes(note.en));
    assert(skill.ui_description.includes(note.vi));
  }
}
const bad = get('hero_1_skill_3');
bad.levels[0].effect_policies.shatter_freeze_duration.chance = 1.01;
assert.match(validate([bad]),/chance/);
const ctx = {userId:'test',env:{CONFIG_ADMIN_USER_ID:'test'}};
const logger = {info(){}};
for(const skill of skills.filter(s=>s.levels[0].policy_note)) {
  for(const tier of skill.levels) {
    let saved;
    const nk = {sqlQuery(sql,args) {
      if(sql.startsWith('SELECT')) return [{...structuredClone(skill),metadata:{ui_description:skill.ui_description}}];
      assert(sql.startsWith('UPDATE game_skills'));
      saved=JSON.parse(args[1]);
      return [{id:skill.id}];
    }};
    const payload = {id:skill.id,level:tier.level,expected_note:tier.policy_note.vi,pierce_policy:'normal',effect_policies:{}};
    for(const key of Object.keys(tier.effect_policies||{})) {
      payload.effect_policies[key]={resistance_policy:'normal',chance:0.25,uncleansable:true};
    }
    const rpc=(context,req)=>JSON.parse(sandbox.rpcAdminSkillPolicySave(context,logger,nk,JSON.stringify(req)));
    assert(!rpc({},payload).success);
    assert(!rpc(ctx,{...payload,expected_note:'stale'}).success);
    const result=rpc(ctx,payload);
    assert(result.success);
    const edited=saved.find(l=>l.level===tier.level);
    assert(edited.ui_description_rows.includes(result.note));
    if(tier.pierce_policy) assert.equal(edited.pierce_policy,tier.shield_note?tier.pierce_policy:'normal');
    if(tier.effect_policies) assert.deepEqual(edited.effect_policies,payload.effect_policies);
    for(const other of saved) if(other.level!==tier.level) assert.deepEqual(other,skill.levels.find(l=>l.level===other.level));
  }
}
console.log('PASS C378 seed and admin policy drafts');
