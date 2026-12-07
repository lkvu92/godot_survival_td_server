// Keep each Godot measurement as a lower bound, then make mode advice distinct.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const measured=JSON.parse(fs.readFileSync(path.join(root,'docs/reports/CAMPAIGN_V2_POWER_REMEASUREMENT_CANONICAL.json'),'utf8'));
assert.equal(measured.status,'COMPLETE');assert.equal(measured.rows.length,240);
const rows=[];
for(const group of measured.rows.reduce((m,row)=>(m.set(row.stage_id,[...(m.get(row.stage_id)||[]),row]),m),new Map()).values()){
  const byMode=Object.fromEntries(group.map(row=>[row.level_id,row]));
  assert(['normal','epic','legend'].every(mode=>byMode[mode]?.status==='PASS'));
  const normal=byMode.normal.measured_power;
  const epic=Math.max(byMode.epic.measured_power,Math.ceil(normal*1.15));
  const legend=Math.max(byMode.legend.measured_power,Math.ceil(normal*1.25),Math.ceil(epic*1.08));
  assert(normal<epic&&epic<legend);
  for(const [mode,power] of [['normal',normal],['epic',epic],['legend',legend]])
    rows.push({...byMode[mode],recommended_power:power,calibrated:power!==byMode[mode].measured_power});
}
assert.equal(rows.length,240);
const output={version:1,status:'COMPLETE',source_report:'CAMPAIGN_V2_POWER_REMEASUREMENT_CANONICAL.json',
  policy:{normal:'measured',epic:'max(measured,ceil(normal*1.15))',legend:'max(measured,ceil(normal*1.25),ceil(epic*1.08))'},
  reason:'Measured minimum levels can be equal when all modes clear at the same hero-level floor.',rows};
const file=path.join(root,'docs/reports/CAMPAIGN_V2_POWER_RECOMMENDATIONS.json');
fs.writeFileSync(file,JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify({rows:rows.length,calibrated:rows.filter(row=>row.calibrated).length,file}));
