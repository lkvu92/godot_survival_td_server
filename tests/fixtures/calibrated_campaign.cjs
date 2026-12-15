'use strict';
// Replay the reviewed post-generation power pass without writing seed files.
const assert=require('node:assert/strict');
const report=require('../../docs/reports/CAMPAIGN_V2_POWER_REMEASUREMENT.json');
const approved=require('../../docs/reports/CAMPAIGN_V2_POWER_RECOMMENDATIONS.json');
const key=r=>r.stage_id+'|'+r.level_id;
module.exports=function measuredCatalog(generated,arc){
 const catalog=structuredClone(generated);
 assert.equal(report.status,'COMPLETE');
 const measured=new Map(report.rows.map(r=>[key(r),r]));
 const calibrated=new Map(approved.rows.map(r=>[key(r),r]));
 assert.equal(measured.size,240);
 assert.equal(calibrated.size,240);
 const ids=new Set(catalog.arcs.find(r=>r.id===arc).stage_ids);
 const levels=catalog.stage_levels.filter(r=>ids.has(r.stage_id));
 assert.equal(levels.length,30);
 for(const level of levels){
  const m=measured.get(key(level)),power=calibrated.get(key(level)).recommended_power;
  assert.equal(m.status,'PASS');
  assert(Number.isSafeInteger(power)&&power>0);
  level.recommended_power=power;
  level.stage_rules.recommendation={
   model:'godot_framework_v2_full_run_mortal_v1',reference_hero_level:m.measured_hero_level,
   clear_rate_target:0.8,seeds:5,checkpoint_wave:m.target_wave,
   mode_floor_policy:'normal_measured_epic_115pct_legend_125pct_v1'
  };
 }
 return catalog;
};
