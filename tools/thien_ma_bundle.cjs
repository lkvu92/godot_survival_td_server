const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
function build(){
 const a=JSON.parse(fs.readFileSync(path.join(root,'data/c301_thien_ma_authoring.json'),'utf8'));
 const atlas=JSON.parse(fs.readFileSync(path.resolve(root,'../client/data/atlas_registry.json'),'utf8'));
 const draft={catalog:{},visual_set:{},visual_asset:{},skill:a.skills,stage_entry:{}},asset_sources={};
 for(const [id,row]of Object.entries(a.species)){
  const {role,...species}=row,boss=role==='boss';
  const sheets=atlas.spritesheet_sources[id];assert(sheets,id);
  draft.catalog[id]={...species,visual_set_id:id,kind:boss?'boss':'creep'};
  draft.visual_set[id]={display_name:row.display_name,attack_type:role==='ranger'||boss?'ranged':'melee',visual_scale:boss?(id.startsWith('arc10_')?.38:.34):(id.startsWith('arc10_')?.28:.24),is_boss:boss};
  asset_sources[id]={portrait:atlas.enemy_presentations[id].portrait,sheets};
  for(const slot of ['avatar','idle','run','attack','hit','die'])draft.visual_asset[id+'_'+slot]={visual_set_id:id,slot,source_id:id};
 }
 const stages=a.stages.map(stage=>({...stage,waves:stage.waves.map(wave=>{
  wave.entries.forEach((entry,index)=>{
   const {species_id,...values}=entry;
   draft.stage_entry[`${stage.id}_${wave.wave_id}_${index}`]={...values,stage_id:stage.id,wave_index:wave.wave_index-1,entry_index:index,enemy_id:species_id};
  });
  return {...wave,entries:[]};
 })}));
 return {arcs:a.arcs,stages,stage_levels:a.stage_levels,asset_sources,draft};
}
module.exports={build};
