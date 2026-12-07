'use strict';
// C289 test-only catalog. Production receives only authenticated server snapshots.
const fs=require('node:fs'),path=require('node:path');
const {build}=require('../tools/arc2_mode_skills.cjs');
const root=path.resolve(__dirname,'..');
const read=name=>JSON.parse(fs.readFileSync(path.join(root,'data',name+'.json'),'utf8'));
const bundle=build(),progression=read('progression');
Object.assign(progression.enemy_framework.skill_atlas,bundle.skills);
Object.assign(progression.enemy_framework.loadout_templates,bundle.migration.loadout_templates);
const destination=path.resolve(root,'../tmp/c289-fixture.json');
fs.mkdirSync(path.dirname(destination),{recursive:true});
fs.writeFileSync(destination,JSON.stringify({progression,stages:bundle.migration.stages,
 baseline_stages:read('c239_arc2_migration').stages,enemies:read('enemies')},null,2)+'\n');
console.log('C289 test-only fixture: '+destination);
