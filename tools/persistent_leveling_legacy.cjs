// Explicit C225 conversion only. Never bundled into the Nakama runtime.
const assert=require('node:assert/strict');
function fromLegacy(progression,remote){
 const previous=progression.persistent_leveling;
 assert(previous&&Number.isSafeInteger(previous.max_user_level)&&Number.isSafeInteger(previous.max_hero_level),'Missing DB caps');
 assert(previous.max_user_level>=1&&previous.max_user_level<=79&&previous.max_hero_level>=1&&previous.max_hero_level<=previous.max_user_level,'Legacy cap outside supported conversion range');
 const cumulative=remote.game_play?.exp_to_level;
 assert(Array.isArray(cumulative)&&cumulative.length>=2&&cumulative.every((value,index)=>Number.isSafeInteger(value)&&value>=0&&(index===0||value>cumulative[index-1])),'Missing/invalid legacy DB EXP table');
 const total=level=>level<=0?0:level===1?5000:5000+Math.floor(750*Math.pow(level,3.2)-750);
 const user=level=>level===1?5000:Math.max(1,total(level)-total(level-1));
 const hero=level=>cumulative.length>level?Math.max(1,Math.floor(cumulative[level]-cumulative[level-1])):Math.max(1,Math.floor(user(level)/5));
 const rules={...previous,user_exp_required:Array.from({length:previous.max_user_level},(_,i)=>i+1===previous.max_user_level?0:user(i+1)),hero_exp_required:Array.from({length:previous.max_hero_level},(_,i)=>i+1===previous.max_hero_level?0:hero(i+1))};
 for(const key of ['hero_base_next_level_exp','growth_multiplier','user_to_hero_exp_ratio','stage_exp_award'])delete rules[key];
 return rules;
}
module.exports={fromLegacy};
