'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const out=path.resolve(process.argv[2]||path.join(__dirname,'../../output/campaign-power/arc9-10'));
const report=JSON.parse(fs.readFileSync(path.join(out,'report.json'),'utf8')),run=JSON.parse(fs.readFileSync(path.join(out,'run.json'),'utf8'));
assert.equal(report.status,'COMPLETE');assert.equal(report.completed,report.total);
fs.writeFileSync(path.join(out,'run.json'),JSON.stringify({...run,status:'COMPLETE',completed_at:new Date().toISOString()},null,2));
const rowKey=r=>r.stage_id+'|'+r.mode;
const stageRows=[];
for(const at of report.groups.filter(x=>x.band===1)){
 const groups=report.groups.filter(x=>rowKey(x)===rowKey(at));
 const row={stage:at.stage_id,mode:at.mode,current_recommended_power:at.recommended_power};
 for(const band of [.8,1,1.2]){const g=groups.find(x=>x.band===band);assert(g&&g.cases===g.expected&&g.errors===0);row['band_'+band]={actual_power:g.actual_power,actual_ratio:g.actual_power_ratio,wins:g.wins,cases:g.cases,deaths:g.deaths,timeouts:g.timeouts,mean_seconds:g.mean_seconds};}
 row.supported_reference_sample=at.wins/at.cases>=.8;
 stageRows.push(row);
}
const bossRows=[];
for(const s of stageRows.filter(x=>/_(05|10)$/.test(x.stage)))for(const hero of run.policy.boss_cross_hero){
 const r=report.results.filter(x=>x.stage===s.stage&&x.mode===s.mode&&x.hero===hero&&x.band===1);
 assert.equal(r.length,run.seeds.length);
 const lifetimes=r.flatMap(x=>Object.values(x.boss_timing||{}).map(b=>Number(b.lifetime)).filter(Number.isFinite));
 bossRows.push({stage:s.stage,mode:s.mode,hero,wins:r.filter(x=>x.status==='PASS').length,cases:r.length,actual_power:r[0].base_combat_power,actual_ratio:r[0].base_combat_power/r[0].recommended_power,deaths:r.filter(x=>['hero_died','player_died'].includes(x.reason)).length,timeouts:r.filter(x=>x.reason==='timeout').length,mean_hp_ratio:r.reduce((sum,x)=>sum+x.hp/x.max_hp,0)/r.length,mean_seconds:r.reduce((sum,x)=>sum+x.elapsed_game_seconds,0)/r.length,mean_boss_lifetime:lifetimes.length?lifetimes.reduce((a,b)=>a+b,0)/lifetimes.length:null});
}
const summary={status:'COMPLETE',fixture:report.manifest,source_unchanged:report.source_unchanged,seeds:run.seeds,policy:run.policy,cases:report.completed,valid_cases:report.results.filter(x=>x.valid).length,reference_stage_modes:stageRows.length,supported_stage_modes:stageRows.filter(x=>x.supported_reference_sample).length,bands:[.8,1,1.2].map(band=>{const r=report.results.filter(x=>x.hero==='hero_1'&&x.band===band);return{band,cases:r.length,wins:r.filter(x=>x.status==='PASS').length,deaths:r.filter(x=>['hero_died','player_died'].includes(x.reason)).length,timeouts:r.filter(x=>x.reason==='timeout').length};}),boss_cross_hero:bossRows,stage_modes:stageRows};
fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');
const csv=['stage,mode,current_recommended_power,power_80,wins_80,cases_80,power_100,wins_100,cases_100,power_120,wins_120,cases_120,supported_reference_sample',...stageRows.map(s=>[s.stage,s.mode,s.current_recommended_power,...[.8,1,1.2].flatMap(b=>[s['band_'+b].actual_power,s['band_'+b].wins,s['band_'+b].cases]),s.supported_reference_sample].join(','))].join('\n');
fs.writeFileSync(path.join(out,'stage-modes.csv'),csv+'\n');
const bossBad=bossRows.filter(x=>x.wins/x.cases<.8);
let md='# Arc 9–10: kiểm tra lực chiến đề cử\n\nNgày 2026-12-07. Đo read-only từ local DB, catalog revision '+report.manifest.revision+', active release '+report.manifest.active_release+'. Fixture khớp 400 wave đã publish; digest `'+report.manifest.digest+'`. Không sửa đề cử, balance hay dữ liệu người chơi.\n\n';
md+='## Phương pháp\n\n60 stage–mode, đủ 20 wave. Hero1 làm mẫu xuyên suốt ở ba dải 80%/100%/120% đề cử, mỗi dải ba seed218/219/220. Kiểm thêm bốn hero còn lại ở stage5/10 của hai arc cho cả ba mode, ngang đề cử. Tổng '+report.completed+' trận. Chọn level hero có điểm CombatPowerService gần mục tiêu nhất; CSV ghi lực chiến và tỷ lệ thực, không giả định nội suy chỉ số. Không gear, affinity, kinh mạch; thẻ theo offer thường, không bảo đảm/max ép skill; nhân vật chết thật, bot kite không đọc trước hazard. Full fixture và result từng trận được giữ để tái chạy.\n\n';
md+='## Kết quả\n\n| Dải mục tiêu | Thắng | Tổng | Chết | Timeout |\n|---|---:|---:|---:|---:|\n'+summary.bands.map(x=>'| '+Math.round(x.band*100)+'% | '+x.wins+' | '+x.cases+' | '+x.deaths+' | '+x.timeouts+' |').join('\n')+'\n\n';
md+='Ở ngang đề cử: **'+summary.supported_stage_modes+'/60 stage–mode** đạt ngưỡng mẫu ít nhất80% (với ba seed, cần3/3 thắng). '+bossBad.length+' tổ hợp boss–mode–hero không đạt ngưỡng.\n\n';
if(bossBad.length)md+='| Stage | Mode | Hero | Thắng | Tổng | Power thực | Tỷ lệ đề cử |\n|---|---|---|---:|---:|---:|---:|\n'+bossBad.map(x=>`| ${x.stage} | ${x.mode} | ${x.hero} | ${x.wins} | ${x.cases} | ${x.actual_power} | ${(x.actual_ratio*100).toFixed(1)}% |`).join('\n')+'\n\n';
md+='## Giới hạn\n\nĐây là mẫu ba seed và một chính sách bot, không bảo đảm tỷ lệ thắng80% ngoài mẫu hay cho mọi build. Các dải là level nguyên nên không đúng tuyệt đối80/100/120%; dùng actual_ratio trong summary. Đánh giá năm hero chỉ bao phủ bốn stage boss, không phải mọi stage của mọi hero. Headless tăng tốc không chứng nhận FPS/mobile hay chất lượng VFX. Các stage chưa có boss có thể clear dễ hơn đáng kể; không tự hạ hoặc tăng đề cử từ kết quả này.\n\nSource combat '+(report.source_unchanged?'không đổi':'ĐÃ ĐỔI')+' trong lượt đo. Runtime hợp lệ '+summary.valid_cases+'/'+summary.cases+'. Dữ liệu: [summary](summary.json), [60 stage–mode CSV](stage-modes.csv), [toàn bộ kết quả](report.json).\n';
md+='\n## Các stage–mode không đạt ở ngang đề cử (hero tham chiếu)\n\n| Stage | Mode | Đề cử | Power thực | Thắng | Tổng |\n|---|---|---:|---:|---:|---:|\n'+stageRows.filter(s=>!s.supported_reference_sample).map(s=>`| ${s.stage} | ${s.mode} | ${s.current_recommended_power} | ${s['band_1'].actual_power} | ${s['band_1'].wins} | ${s['band_1'].cases} |`).join('\n')+'\n';
md+='\nLưu ý account power trong C118 là MAX các hero sở hữu; bài đo cô lập power của hero thực đánh, không cộng điểm từ hero khác. Timeout là không hoàn tất trong ngân sách1800 giây game, không khẳng định không thể thắng nếu chơi lâu hơn.\n\nLỗi kỹ thuật phát hiện và sửa: WaveManager nhận optional legacy boss_skill_ids=null; đã chuẩn hóa null→[] để boss spawn đúng. Lượt đầu arc9-10 bị vô hiệu và giữ bằng chứng. Lượt verified chạy lại toàn bộ; mỗi PASS ở stage boss phải có boss_timing xác nhận spawn/killed và lifetime>0.\n';
fs.writeFileSync(path.join(out,'REPORT.md'),md);
console.log(JSON.stringify({status:'COMPLETE',cases:summary.cases,supported:summary.supported_stage_modes,bands:summary.bands,boss_hero_failures:bossBad.length}));
