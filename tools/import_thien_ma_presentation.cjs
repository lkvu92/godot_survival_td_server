/* Copy selected art and register presentation metadata only. No gameplay fallback. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const workspace=path.resolve(__dirname,'../..'),client=path.join(workspace,'client');
const production=path.join(workspace,'output/skill-vfx/thien-ma-arc9-10/production-v1');
const source=JSON.parse(fs.readFileSync(path.join(production,'manifest.json'),'utf8'));
const file=path.join(client,'data/atlas_registry.json'),atlas=JSON.parse(fs.readFileSync(file,'utf8'));
const {actors}=require('./thien_ma_catalog.cjs');
for(const arc of [9,10])for(const [,slug]of actors){
 const id=`arc${arc}_${slug}`,folder=path.join(client,`assets/creep/arc${arc}`);fs.mkdirSync(folder,{recursive:true});
 const sheets={};
 for(const action of ['idle','run','attack','hit','die']){
  const name=`${id}_${action}_3x3.png`,original=path.join(workspace,'output/character-assets/thien-ma-arc9-10',`arc${arc}`,id,name);
  assert(fs.existsSync(original),original);fs.copyFileSync(original,path.join(folder,name));
  sheets[action]={path:`res://assets/creep/arc${arc}/${name}`,columns:3,rows:3,frame_count:9,frame_width:512,frame_height:512,normalize_grid:true};
 }
 atlas.spritesheet_sources[id]=sheets;
 atlas.enemy_presentations[id]={source:id,portrait:sheets.idle.path,portrait_frame:0};
}
const target=path.join(client,'assets/skill_vfx/creep/thien_ma');fs.mkdirSync(target,{recursive:true});
const layers={};
for(const a of source.layers){const name=path.basename(a.file);assert(fs.existsSync(path.join(production,a.file)));fs.copyFileSync(path.join(production,a.file),path.join(target,name));layers[a.id]={id:a.id,path:'res://assets/skill_vfx/creep/thien_ma/'+name,grid:a.grid,frame_px:[400,400],frame_count:a.kind==='static'?1:9,pivot_px:a.pivot_px,frame_ms:a.frame_ms,mode:a.mode,z_order:a.z_order,blend:'alpha'};
 if(a.content_bounds_px)layers[a.id].content_bounds_px=a.content_bounds_px;
 if(a.kind==='static'){
  const check=JSON.parse(fs.readFileSync(path.join(production,'library',a.id+'-check.json'),'utf8')),b=check.cells[0].alpha16_bbox,pad=8;
  const x=Math.max(0,b[0]-pad),y=Math.max(0,b[1]-pad),right=Math.min(400,b[2]+pad),bottom=Math.min(400,b[3]+pad);
  layers[a.id].warning_region_px=[x,y,right-x,bottom-y];
 }
}
const bossS2=path.join(workspace,'output/skill-vfx/thien-ma-arc9-10/boss-s2-v2');
if(fs.existsSync(path.join(bossS2,'manifest.json'))){
 for(const a of JSON.parse(fs.readFileSync(path.join(bossS2,'manifest.json'),'utf8')).layers){
  const {file,...layout}=a;const folder=path.join(target,'boss-s2-v2');fs.mkdirSync(folder,{recursive:true});
  fs.copyFileSync(path.join(bossS2,file),path.join(folder,path.basename(file)));layers[a.id]=layout;
 }
}
fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify({version:1,contract:'C301',layers},null,2)+'\n');
fs.writeFileSync(file,JSON.stringify(atlas,null,2)+'\n');
console.log(JSON.stringify({actors:12,sheets:60,shared_vfx:Object.keys(layers).length,portrait:'idle frame0; no duplicate avatar files'}));
