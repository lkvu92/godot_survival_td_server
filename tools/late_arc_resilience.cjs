'use strict';
// C306: explicit species/skill mapping, never discover targets by name matching.
const arc8=['ma_linh_ha','ma_linh_trung','ma_linh_thuong','ma_thong_linh','ma_tuong','ma_quan','ma_vuong'];
const thien=['phe_linh_ma_khuyen','liet_khong_ma_anh','luyen_gioi_ma_su','tran_gioi_thi_ma','thien_khong_ma_long','phe_gioi_ma_hoang'];
const recipes=['wk_4','as_4','mg_4','gt_3','dr_4','em_4'];
const modes8=['block','veil','blink','ward','last_stand','ward','ward'];
function behavior(arc,index){
 const grand=arc===10,mode=arc===8?modes8[index]:index===1?'blink':index>=4?'ward':'carapace';
 const isBoss9_10=arc>=9&&index>=4;
 const p={version:1,mode,charges:mode==='blink'?(grand?2:1):['veil','last_stand'].includes(mode)?1:0,hp_threshold:mode==='veil'?.35:mode==='blink'?.3:mode==='last_stand'?.05:0,duration:mode==='veil'?1.2:mode==='blink'?.6:mode==='last_stand'?1.2:isBoss9_10?3.6:3,cooldown:mode==='block'?9:mode==='ward'?(isBoss9_10?15:14):mode==='carapace'&&grand?16:mode==='blink'?14:0,shield_fraction:mode==='ward'?(isBoss9_10?(grand?.22:.18):.16):mode==='carapace'?(grand?.28:.20):0,blink_distance:mode==='blink'?150:isBoss9_10&&index===4?165:0,recharge_quiet:grand&&mode==='carapace'?7:0,break_attack_multiplier:isBoss9_10?(index===5?1.30:1.25):(grand&&['blink','carapace'].includes(mode)?1.3:1),break_attack_seconds:isBoss9_10?4.5:(grand&&['blink','carapace'].includes(mode)?3:0)};
 return p;
}
function targets(){return [8,9,10].flatMap(arc=>(arc===8?arc8:thien).map((slug,index)=>({arc,index,id:arc===8?slug:`arc${arc}_${slug}`,skill:arc===8?`arc8_${slug}_${index>=5?'s3':'p1'}`:`thien_ma_${recipes[index]}`,behavior:behavior(arc,index)})));}
function scale(species,arc){
 const out=structuredClone(species),g=out.growth_per_level,b=out.base_attributes;
 for(const [key,factor] of [['hp',1.3+(arc-8)*.1],['def',1.2+(arc-8)*.1]])g[key]=Number((g[key]*factor).toFixed(6));
 b.element_resist_pct=b.element_resist_pct||2;
 g.element_resist_pct=Number(((g.element_resist_pct||.08)*(1.2+(arc-8)*.1)).toFixed(6));
 return out;
}
module.exports={targets,behavior,scale};
