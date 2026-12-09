const fs=require('node:fs'),path=require('node:path');
const a=require('../data/c301_thien_ma_authoring.json');
const rows=['# Thiên Ma — stage, chỉ số và phân bổ skill','',
'Nguồn: `server/data/c301_thien_ma_authoring.json`, Contract C301. Đây là cấu hình authoring và kế hoạch cân bằng; recommended_power hiện là ước lượng có `requires_balance_reaudit`, chưa phải ngưỡng được đo bằng mortal benchmark.',
'','## Cấp và mode','',
'Arc9: số màn hiển thị71–80, IDstage_9_01..10, cấp Normal71–80. Arc10: số màn81–90, IDstage_10_01..10, cấp Normal81–90. Epic cộng3 cấp quái, Legend cộng5. Không chồng HP/ATK/DEF multiplier legacy.',
'','|Arc|Mode|Cấp quái|Tier skill|','|---|---|---|---|',
'|9|Normal|71–80|1|','|9|Epic|74–83|2|','|9|Legend|76–85|3|','|10|Normal|81–90|4|','|10|Epic|84–93|5|','|10|Legend|86–95|6|',
'','Mỗi quái trang bị đúng một basic và bốn skill chính. Basic vô hệ; skill chủ động dùng hệ cố định của định nghĩa. Entry mang hệ tương thích; cứ một trong bốn vị trí theo lịch có thêm một hệ thứ hai khác hệ chính. Không tự kích hoạt các skill khác trong atlas.',
'','## Chỉ số loài','',
'Công thức `Stat(L)=base+(L−1)×growth`; không lấy stat từ hero. Arc10 có ID/presentation/base/growth riêng, không phải nâng hình của loài Arc9. Đối chiếu Arc8 giúp tránh đảo ngược bậc khó; mọi giá trị dưới đây vẫn cần mortal benchmark trước khi kết luận cân bằng.',
'','|Loài|Vai trò|HP base/growth|ATK base/growth|DEF base/growth|SPD di chuyển|','|---|---|---|---|---|---|'];
for(const [id,s]of Object.entries(a.species))rows.push(`|${id}|${s.role}|${s.base_attributes.hp}/${s.growth_per_level.hp}|${s.base_attributes.atk}/${s.growth_per_level.atk}|${s.base_attributes.def}/${s.growth_per_level.def}|${s.base_attributes.move_speed}|`);
rows.push('','## 20 màn / 60 mode','',
'Mỗi màn20wave. Wave mở6 quái; tăng dần tới16. Màn5/10 kết thúc bằng MaLong/MaHoàng và6 hộ vệ. Boss nhận75% ngân sách EXP của wave cuối, hộ vệ nhận phần còn lại; tổng EXP mỗi wave giữ đúng hàm combat_leveling chung.',
'','|Màn|Tên|Normal / Epic / Legend|Thành phần|Tổng quái|','|---|---|---|---|---|');
for(const s of a.stages){const boss=s.is_boss?(s.order===5?' + bossMaLong':' + bossMaHoàng'):'';rows.push(`|${s.campaign_stage_number}|${s.display_name}|${s.level}/${s.level+3}/${s.level+5}|MaKhuyển,MaẢnh${s.order>=4?',MaSư':''}${s.order>=6?',ThiMa':''}${boss}|${s.waves.reduce((n,w)=>n+w.entries.reduce((m,e)=>m+e.count,0),0)}|`);}
rows.push('','## 30 skill dùng chung','',
'MaLong/MaHoàng có ba chủ động gây damage và một nội tại bản thân. MaSư có hỗ trợ đồng đội; ThiMa có hộ giáp. Snapshot boss giữ đủ2s, khóa tất cả làn/điểm từ đầu. Có giới hạn đồng thời6 token hazard creep và một chuỗi boss để tránh dồn cảnh báo không đọc được.',
'','|Skill|Tên|Vai trò|Hệ|Arc9 → Arc10|Cooldown Normal (s)|','|---|---|---|---|---|---|');
for(const [id,s]of Object.entries(a.skills)){const p=s.levels[0].payload.params,q=s.levels[3].payload.params;const detail=p.passive?'Nội tại theo điều kiện':p.support?`Hỗ trợ${p.ally_count??0}→${q.ally_count??0}đồng đội`:`${p.events.length}→${q.events.length}event, hệ số/event${Number(p.coefficient.toFixed(2))}`;rows.push(`|${id}|${s.display_name}|${p.passive?'self passive':p.support?'support':p.recipe.endsWith('-B')?'basic':'offense'}|${s.element}|${detail}|${p.cooldown}|`);}
rows.push('','## Nối càn quét và tiến trình','',
'Màn đầuArc9 cần clearstage_8_10 Normal; Arc10 cần clearstage_9_10 Normal. Trong chương mở tuần tự Normal; Epic cần Normal của cùng màn, Legend cần Epic. Mỗi màn có đủ ba economy hàng server.',
'','Dùng nguyên RPC càn quét server: stage chỉ vào danh sách khi có hạngS hợp lệ, mode/hero/vé/thể lực và khóa combat vẫn được kiểm tra. Cả hai arc dùng panorama ThiênMa qua AtlasRegistry. Không có reward hay điều kiện mở khóa fallback ở client.',
'','## Vòng đời và asset','',
'60 sheet body được đăng ký theo12ID, portrait lấy frame idle có sẵn. 36PNG VFX dùng chung:33sheet3×3 frame400px +3snapshot tĩnh. BackgroundArc9 và panorama nằm ởhai thư mục người dùng yêu cầu; Arc10 dùng chung chiến trường.',
'','Hủy trước release không sinh hit/nổ. Channel bị ngắt dừng các tick và vụ nổ cuối; projectile đã phóng vẫn hoàn tất. Đạn chưa phóng của mưa tinh thạch bị hủy. State phase/heal/dodge/field/shield và vật thể mồ côi được restore từ descriptor server, không nạp stat/skill cũ từ save. Hộ giáp hết hạn/vỡ hủy đúng layer; pooling và kết thúc trận dọn controller.','');
const output=path.resolve(__dirname,'../../output/skill-vfx/thien-ma-arc9-10/STAGE_PLAN.md');
fs.writeFileSync(output,rows.join('\n'));console.log(output);
