'use strict';
// Builds an interactive self-contained HTML preview for all 7 Arc 7 (Vạn Yêu Cổ Lĩnh)
// creep species and their 21 skills (7 basic C01-C07 + 7 epic + 7 legend).
// Output: tmp/arc7_creep_skills_preview.html (uses relative paths ../client/assets/...)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WORKSPACE = path.resolve(__dirname, '../..');
const SEED_FILE = path.join(WORKSPACE, 'server/data/c294_arc7_mode_skills.json');
const OUT_FILE = path.join(WORKSPACE, 'tmp/arc7_creep_skills_preview.html');

const CLAW_MARK = '../client/assets/skill_vfx/creep/arc7/modes/n12-claw-mark.png';

const SPECIES_META = [
    {
        id: 'a7_arc7_pha_son_cu_vien',
        name: 'Phá Sơn Cự Viên',
        role: 'Medium · Cận chiến nặng',
        weapon: 'Song quyền chai đá',
        stats: { hp: 680, atk: 38, def: 22, move_speed: 278.69, attack_range: 70, attack_speed: 102.06 },
        ref: '../client/assets/creep/arc7/pha_son_cu_vien/pha_son_cu_vien_reference.png',
        attackSheet: '../client/assets/creep/arc7/pha_son_cu_vien/pha_son_cu_vien_attack_3x3.png',
        idleSheet: '../client/assets/creep/arc7/pha_son_cu_vien/pha_son_cu_vien_idle_3x3.png',
        vfxA: '../client/assets/skill_vfx/creep/arc7/pha_son_cu_vien/c01/layer-a-compressed-fist-wave.png',
        vfxB: '../client/assets/skill_vfx/creep/arc7/pha_son_cu_vien/c01/layer-b-stone-impact.png',
        basic: {
            id: 'C01', name: 'Phá Nham Quyền', type: 'beast_melee',
            radius: 90, warning_time: 0.35, recovery: 0.3, damage_multiplier: 1.35,
            desc: 'Đấm cận chiến nén kình khí, hất đá văng trước mặt.',
            counter: 'Giữ khoảng cách ngoài 90px hoặc đẩy lùi trước khi vào tầm.'
        },
        epicSkillKey: 'AM7_a7_arc7_pha_son_cu_vien_epic_fire',
        legendSkillKey: 'AM7_a7_arc7_pha_son_cu_vien_legend_fire',
        epicCounter: 'Gồng 2.0s (không snapshot); né xa vùng đấm 75px hoặc khống chế để cắt chiêu.',
        legendCounter: 'Ngay sau pha Trọng Quyền sẽ nổ vành khuyên rỗng 90–150px; áp sát trong lõi <90px hoặc lùi >150px để né.'
    },
    {
        id: 'a7_arc7_huyen_lan_long_bao',
        name: 'Huyền Lân Long Báo',
        role: 'Damage · Sát thủ',
        weapon: 'Vảy rồng xanh & vuốt sắc',
        stats: { hp: 550, atk: 50, def: 15, move_speed: 231.18, attack_range: 195, attack_speed: 124.28 },
        ref: '../client/assets/creep/arc7/huyen_lan_long_bao/huyen_lan_long_bao_reference.png',
        attackSheet: '../client/assets/creep/arc7/huyen_lan_long_bao/huyen_lan_long_bao_attack_3x3.png',
        idleSheet: '../client/assets/creep/arc7/huyen_lan_long_bao/huyen_lan_long_bao_idle_3x3.png',
        vfxA: '../client/assets/skill_vfx/creep/arc7/huyen_lan_long_bao/c06/layer-a-jade-pounce-flow.png',
        vfxB: '../client/assets/skill_vfx/creep/arc7/huyen_lan_long_bao/c06/layer-b-jade-claw-contact.png',
        basic: {
            id: 'C06', name: 'Huyền Ảnh Tập', type: 'beast_dash',
            radius: 65, dash_distance: 200, dash_duration: 0.32, warning_time: 0.65, recovery: 0.3, damage_multiplier: 1.35,
            desc: 'Lao vồ nhanh 200px với vệt khí ngọc lục bảo.',
            counter: 'Di chuyển vuông góc với hướng vồ trong pha chuẩn bị 0.65s.'
        },
        epicSkillKey: 'AM7_a7_arc7_huyen_lan_long_bao_epic_fire',
        legendSkillKey: 'AM7_a7_arc7_huyen_lan_long_bao_legend_fire',
        epicCounter: 'Lách ngang 80px (sidestep 0.4s) né đạn thẳng rồi mới lao 210px; đổi hướng ngắm hoặc CC cắt pha gồng 2.4s.',
        legendCounter: 'Từ điểm cuối của Rình Vồ, báo bật lướt ngược lại về phía Hero (200px); không đứng yên trên đường cũ.'
    },
    {
        id: 'a7_arc7_loi_trao_hung_bi',
        name: 'Lôi Trảo Hùng Bi',
        role: 'Medium · Đấu sĩ lôi',
        weapon: 'Vân lôi điện & móng dài',
        stats: { hp: 680, atk: 38, def: 22, move_speed: 258.05, attack_range: 80, attack_speed: 94.50 },
        ref: '../client/assets/creep/arc7/loi_trao_hung_bi/loi_trao_hung_bi_reference.png',
        attackSheet: '../client/assets/creep/arc7/loi_trao_hung_bi/loi_trao_hung_bi_attack_3x3.png',
        idleSheet: '../client/assets/creep/arc7/loi_trao_hung_bi/loi_trao_hung_bi_idle_3x3.png',
        vfxA: '../client/assets/skill_vfx/creep/arc7/loi_trao_hung_bi/c05/layer-a-thunder-claw-sweep.png',
        vfxB: '../client/assets/skill_vfx/creep/arc7/loi_trao_hung_bi/c05/layer-b-electric-impact.png',
        mark: CLAW_MARK,
        basic: {
            id: 'C05', name: 'Lôi Liệt Trảo', type: 'beast_melee',
            radius: 100, warning_time: 0.35, recovery: 0.3, damage_multiplier: 1.35,
            desc: 'Vung móng tích điện xanh càn quét hình quạt 100px.',
            counter: 'Rời khỏi tầm cận chiến 100px hoặc chặn bằng đóng băng/đẩy lùi.'
        },
        epicSkillKey: 'AM7_a7_arc7_loi_trao_hung_bi_epic_fire',
        legendSkillKey: 'AM7_a7_arc7_loi_trao_hung_bi_legend_fire',
        epicCounter: 'Dồn >= 8% Max HP trong 2.0s tụ lực (charge_interrupt) hoặc CC để ngắt đòn quạt 115°.',
        legendCounter: '3 vệt lôi ngân phóng thẳng song song phía trước (n12-claw-mark); né ngang lệch trục 30px.'
    },
    {
        id: 'a7_arc7_man_cot_toan_nghe',
        name: 'Man Cốt Toan Nghê',
        role: 'Ranger · Pháo cốt',
        weapon: 'Giáp xương nứt & sừng cong',
        stats: { hp: 500, atk: 56, def: 13, move_speed: 191.48, attack_range: 350, attack_speed: 220.45 },
        ref: '../client/assets/creep/arc7/man_cot_toan_nghe/man_cot_toan_nghe_reference.png',
        attackSheet: '../client/assets/creep/arc7/man_cot_toan_nghe/man_cot_toan_nghe_attack_3x3.png',
        idleSheet: '../client/assets/creep/arc7/man_cot_toan_nghe/man_cot_toan_nghe_idle_3x3.png',
        vfxA: '../client/assets/skill_vfx/creep/arc7/man_cot_toan_nghe/c07/layer-a-bone-qi-projectile.png',
        vfxB: '../client/assets/skill_vfx/creep/arc7/man_cot_toan_nghe/c07/layer-b-bone-qi-impact.png',
        basic: {
            id: 'C07', name: 'Cốt Khí Phá', type: 'beast_bolt',
            radius: 65, hit_radius: 28, projectile_speed: 320, warning_time: 0.35, recovery: 0.3, damage_multiplier: 1.35,
            desc: 'Phóng luồng cốt khí thẳng tầm xa 350px.',
            counter: 'Lướt ngang né đường đạn tốc độ 320px/s.'
        },
        epicSkillKey: 'AM7_a7_arc7_man_cot_toan_nghe_epic_fire',
        legendSkillKey: 'AM7_a7_arc7_man_cot_toan_nghe_legend_fire',
        epicCounter: 'Dồn >= 8% Max HP trong 2.0s tụ cốt lực để ngắt; đạn tụ lực bay 420px rồi mới tách mảnh.',
        legendCounter: 'Mảnh xương vỡ ra 3 tia góc -25° / 0° / +25° (dài 200px); di chuyển ngang thay vì lùi thẳng.'
    },
    {
        id: 'a7_arc7_huyet_man_cuong_su',
        name: 'Huyết Man Cuồng Sư',
        role: 'Damage · Cuồng chiến',
        weapon: 'Bờm đỏ máu & huyết văn',
        stats: { hp: 550, atk: 50, def: 15, move_speed: 249.67, attack_range: 65, attack_speed: 134.22 },
        ref: '../client/assets/creep/arc7/huyet_man_cuong_su/huyet_man_cuong_su_reference.png',
        attackSheet: '../client/assets/creep/arc7/huyet_man_cuong_su/huyet_man_cuong_su_attack_3x3.png',
        idleSheet: '../client/assets/creep/arc7/huyet_man_cuong_su/huyet_man_cuong_su_idle_3x3.png',
        vfxA: '../client/assets/skill_vfx/creep/arc7/huyet_man_cuong_su/c02/layer-a-blood-fang-bite.png',
        vfxB: null,
        basic: {
            id: 'C02', name: 'Huyết Nha Phệ', type: 'beast_melee',
            radius: 90, warning_time: 0.35, recovery: 0.3, damage_multiplier: 1.35,
            desc: 'Cắn xé cận chiến với vết nanh huyết sắc trước mặt.',
            counter: 'Duy trì làm chậm/đẩy lùi không cho sư tử áp sát 65–90px.'
        },
        epicSkillKey: 'AM7_a7_arc7_huyet_man_cuong_su_epic',
        legendSkillKey: 'AM7_a7_arc7_huyet_man_cuong_su_legend_fire',
        epicCounter: 'Tăng +15% tốc chạy & +10% tốc đánh trong 2.0s; sau đó hụt hơi -15% tốc đánh 1.0s — phản công lúc này.',
        legendCounter: 'Kích hoạt 1 lần khi huyết mạch bạo phát (<30% HP); giữ CC hoặc kỹ năng né sẵn sàng cho cú vồ 220px.'
    },
    {
        id: 'a7_arc7_doc_tich_man_ngac',
        name: 'Độc Tích Man Ngạc',
        role: 'Ranger · Khống chế vùng',
        weapon: 'Túi độc tím & đuôi gai',
        stats: { hp: 500, atk: 56, def: 13, move_speed: 177.29, attack_range: 330, attack_speed: 204.12 },
        ref: '../client/assets/creep/arc7/doc_tich_man_ngac/doc_tich_man_ngac_reference.png',
        attackSheet: '../client/assets/creep/arc7/doc_tich_man_ngac/doc_tich_man_ngac_attack_3x3.png',
        idleSheet: '../client/assets/creep/arc7/doc_tich_man_ngac/doc_tich_man_ngac_idle_3x3.png',
        vfxA: '../client/assets/skill_vfx/creep/arc7/doc_tich_man_ngac/c04/layer-a-venom-projectile.png',
        vfxB: '../client/assets/skill_vfx/creep/arc7/doc_tich_man_ngac/c04/layer-b-venom-splash.png',
        basic: {
            id: 'C04', name: 'Chướng Độc Thóa', type: 'beast_bolt',
            radius: 65, hit_radius: 28, projectile_speed: 260, warning_time: 0.35, recovery: 0.3, damage_multiplier: 1.35,
            desc: 'Phun cầu độc từ túi cổ tầm xa, gây độc DoT 3 giây.',
            counter: 'Tránh đứng tuyến thẳng với tốc độ đạn 260px/s.'
        },
        epicSkillKey: 'AM7_a7_arc7_doc_tich_man_ngac_epic_fire',
        legendSkillKey: 'AM7_a7_arc7_doc_tich_man_ngac_legend_fire',
        epicCounter: 'Vũng chướng độc 4 tick tồn tại kể cả khi quái chết; rời khỏi vũng độc 65px ngay khi cầu độc rơi.',
        legendCounter: 'Khi áp sát <150px quái quật đuôi quạt rộng 140°; vòng qua mặt trước hoặc giữ tầm >150px.'
    },
    {
        id: 'a7_arc7_co_giap_long_te',
        name: 'Cổ Giáp Long Tê',
        role: 'Tank · Tiên phong',
        weapon: 'Giáp vảy đá & độc giác',
        stats: { hp: 820, atk: 28, def: 32, move_speed: 227.26, attack_range: 170, attack_speed: 132.85 },
        ref: '../client/assets/creep/arc7/co_giap_long_te/co_giap_long_te_reference.png',
        attackSheet: '../client/assets/creep/arc7/co_giap_long_te/co_giap_long_te_attack_3x3.png',
        idleSheet: '../client/assets/creep/arc7/co_giap_long_te/co_giap_long_te_idle_3x3.png',
        vfxA: '../client/assets/skill_vfx/creep/arc7/co_giap_long_te/c03/layer-a-horn-rush-flow.png',
        vfxB: '../client/assets/skill_vfx/creep/arc7/co_giap_long_te/c03/layer-b-horn-impact.png',
        basic: {
            id: 'C03', name: 'Thiết Giác Xung', type: 'beast_dash',
            radius: 65, dash_distance: 160, dash_duration: 0.5, warning_time: 0.65, recovery: 0.3, damage_multiplier: 1.35,
            desc: 'Cúi đầu giơ sừng húc thẳng 160px phá vỡ trận hình.',
            counter: 'Né sang một bên trong lúc cúi đầu chuẩn bị 0.65s.'
        },
        epicSkillKey: 'AM7_a7_arc7_co_giap_long_te_epic_fire',
        legendSkillKey: 'AM7_a7_arc7_co_giap_long_te_legend_fire',
        epicCounter: 'Lúc gồng giảm 20% DMG mặt trước (120°); né để húc hụt sẽ làm hở giáp -20% DEF trong 1.5s!',
        legendCounter: 'Cuối đường húc dậm chân tạo vành chấn động 65–135px; lùi hẳn ra ngoài hoặc đứng sát trong tâm <65px.'
    }
];

function checkFile(relFromTmp) {
    const abs = path.resolve(path.dirname(OUT_FILE), relFromTmp);
    assert(fs.existsSync(abs), `Missing asset file: ${relFromTmp} (resolved: ${abs})`);
}

function buildData() {
    const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8').replace(/^\uFEFF/, ''));
    checkFile(CLAW_MARK);

    const speciesData = SPECIES_META.map(meta => {
        checkFile(meta.ref);
        checkFile(meta.attackSheet);
        checkFile(meta.idleSheet);
        checkFile(meta.vfxA);
        if (meta.vfxB) checkFile(meta.vfxB);
        if (meta.mark) checkFile(meta.mark);

        const epicRaw = seed.skills[meta.epicSkillKey];
        const legendRaw = seed.skills[meta.legendSkillKey];
        assert(epicRaw, `Missing skill ${meta.epicSkillKey}`);
        assert(legendRaw, `Missing skill ${meta.legendSkillKey}`);

        const packSkill = (raw, counterText, tier) => {
            const payload = raw.levels[0].payload;
            const p = payload.params;
            return {
                tier,
                id: raw.id,
                name: raw.display_name,
                element: payload.element,
                recipe: p.recipe,
                behaviour: p.behaviour,
                trigger: p.trigger,
                timing: p.timing,
                damage: p.damage,
                geometry: p.geometry,
                timeline: p.timeline,
                cast_policy: p.cast_policy,
                buff: p.buff || null,
                guard: p.guard || null,
                sidestep: p.sidestep || null,
                charge_interrupt: p.charge_interrupt || null,
                hit_group: p.hit_group || null,
                counter: counterText,
            };
        };

        return {
            ...meta,
            epic: packSkill(epicRaw, meta.epicCounter, 'epic'),
            legend: packSkill(legendRaw, meta.legendCounter, 'legend'),
        };
    });

    return { clawMark: CLAW_MARK, species: speciesData };
}

function generateHtml(data) {
    const jsonPayload = JSON.stringify(data).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Arc 7 · Vạn Yêu Cổ Lĩnh — Preview Kỹ Năng 7 Creep</title>
<style>
  :root {
    --bg: #0c1210;
    --bg-card: #131c18;
    --bg-panel: #0f1613;
    --border: rgba(212, 175, 95, 0.28);
    --border-strong: rgba(212, 175, 95, 0.58);
    --gold: #e6c373;
    --jade: #59c9a5;
    --crimson: #e06d6d;
    --violet: #b085f5;
    --text: #eef2ec;
    --muted: #9eb0a5;
    --font: "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: var(--font);
    background: radial-gradient(circle at 20% 0%, #192922 0%, #0c1210 52%, #080c0a 100%);
    color: var(--text);
    line-height: 1.45;
  }
  .topbar {
    position: sticky;
    top: 0;
    z-index: 50;
    backdrop-filter: blur(12px);
    background: rgba(10, 16, 13, 0.92);
    border-bottom: 1px solid var(--border);
    padding: 12px 20px;
    display: flex;
    flex-wrap: wrap;
    gap: 12px 18px;
    align-items: center;
    justify-content: space-between;
  }
  .brand {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .brand h1 {
    margin: 0;
    font-size: 18px;
    color: var(--gold);
    letter-spacing: 0.4px;
  }
  .brand span {
    font-size: 12px;
    color: var(--muted);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .ctrl-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: #141f1a;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 3px 6px;
    font-size: 12px;
  }
  .ctrl-label {
    color: var(--muted);
    margin: 0 4px 0 2px;
  }
  button, select {
    background: #1a2822;
    color: var(--text);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 6px;
    padding: 4px 9px;
    font-size: 12px;
    cursor: pointer;
    transition: background .15s, border-color .15s;
  }
  button:hover, select:hover { border-color: var(--gold); }
  button.active {
    background: linear-gradient(135deg, #2b4a3e, #1e352d);
    border-color: var(--gold);
    color: var(--gold);
    font-weight: 600;
  }
  main {
    max-width: 1280px;
    margin: 0 auto;
    padding: 18px 16px 48px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .species-card {
    background: linear-gradient(180deg, rgba(22,33,28,0.96), rgba(14,21,18,0.96));
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 16px;
    box-shadow: 0 12px 32px rgba(0,0,0,0.4);
  }
  .species-header {
    display: grid;
    grid-template-columns: 76px 76px 1fr;
    gap: 14px;
    align-items: center;
    padding-bottom: 12px;
    margin-bottom: 14px;
    border-bottom: 1px solid rgba(212, 175, 95, 0.16);
  }
  .avatar-box {
    width: 76px;
    height: 76px;
    border-radius: 10px;
    background: #0b110f;
    border: 1px solid var(--border-strong);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .avatar-box img, .avatar-box canvas {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .species-title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
  }
  .species-title h2 {
    margin: 0;
    font-size: 19px;
    color: var(--gold);
  }
  .badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.16);
    background: rgba(255,255,255,0.06);
    color: var(--text);
  }
  .badge-role { color: var(--jade); border-color: rgba(89,201,165,0.4); background: rgba(89,201,165,0.1); }
  .badge-weapon { color: #f4d998; border-color: rgba(230,195,115,0.35); background: rgba(230,195,115,0.08); }
  .stats-row {
    margin-top: 6px;
    display: flex;
    flex-wrap: wrap;
    gap: 8px 14px;
    font-size: 12px;
    color: var(--muted);
  }
  .stats-row b { color: var(--text); font-weight: 600; }
  .skills-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
  }
  @media (max-width: 1080px) {
    .skills-grid { grid-template-columns: 1fr; }
    .species-header { grid-template-columns: 64px 64px 1fr; }
    .avatar-box { width: 64px; height: 64px; }
  }
  .skill-panel {
    background: var(--bg-panel);
    border: 1px solid rgba(255,255,255,0.09);
    border-radius: 10px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .skill-panel.tier-epic { border-color: rgba(89,201,165,0.32); }
  .skill-panel.tier-legend { border-color: rgba(230,195,115,0.38); }
  .skill-head {
    padding: 8px 11px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: rgba(255,255,255,0.03);
    border-bottom: 1px solid rgba(255,255,255,0.06);
  }
  .skill-head .title-wrap {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .tier-tag {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.6px;
    text-transform: uppercase;
  }
  .tier-basic .tier-tag { color: #a7b8ae; }
  .tier-epic .tier-tag { color: var(--jade); }
  .tier-legend .tier-tag { color: var(--gold); }
  .skill-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .canvas-wrap {
    position: relative;
    width: 100%;
    aspect-ratio: 320 / 220;
    background: #0a100e;
    border-bottom: 1px solid rgba(255,255,255,0.06);
  }
  .canvas-wrap canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  .phase-pill {
    position: absolute;
    top: 7px;
    left: 8px;
    font-size: 10px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 999px;
    letter-spacing: 0.5px;
    pointer-events: none;
    background: rgba(10,16,13,0.8);
    border: 1px solid rgba(255,255,255,0.2);
  }
  .phase-warning { color: #ffd166; border-color: rgba(255,209,102,0.55); }
  .phase-release { color: #ff6b6b; border-color: rgba(255,107,107,0.6); }
  .phase-recovery { color: #7ae582; border-color: rgba(122,229,130,0.5); }
  .phase-idle { color: #9eb0a5; }
  .skill-body {
    padding: 9px 11px 11px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 12px;
    flex: 1;
  }
  .kv-table {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px 10px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .kv-table div span { color: var(--text); font-weight: 600; }
  .counter-box {
    margin-top: auto;
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(230,195,115,0.07);
    border-left: 3px solid var(--gold);
    font-size: 11.5px;
    color: #e4e8de;
  }
  .counter-box b { color: var(--gold); }
  details.asset-strip {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px 16px;
  }
  details.asset-strip summary {
    cursor: pointer;
    font-weight: 600;
    color: var(--gold);
    font-size: 14px;
    outline: none;
  }
  .strip-grid {
    margin-top: 12px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 10px;
  }
  .strip-item {
    background: #0b110f;
    border: 1px solid rgba(255,255,255,0.1);
    border-radius: 8px;
    padding: 6px;
    text-align: center;
    font-size: 11px;
    color: var(--muted);
  }
  .strip-item img {
    width: 100%;
    height: 110px;
    object-fit: contain;
    background: repeating-conic-gradient(#121a17 0% 25%, #0c1210 0% 50%) 50% / 14px 14px;
    border-radius: 5px;
    margin-bottom: 4px;
  }
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <h1>Arc 7 · Vạn Yêu Cổ Lĩnh — Preview 21 Kỹ Năng (7 Creep)</h1>
    <span>7 Đòn thường (C01–C07) · 7 Epic (Normal &amp; Epic) · 7 Legend (Combo nhánh 2) · Release 137 · Không warning snapshot</span>
  </div>
  <div class="controls">
    <div class="ctrl-group">
      <button id="togglePlay">⏸ Tạm dừng</button>
      <span class="ctrl-label">Tốc độ:</span>
      <button data-spd="0.5" class="spd-btn">0.5x</button>
      <button data-spd="1" class="spd-btn active">1x</button>
      <button data-spd="1.5" class="spd-btn">1.5x</button>
    </div>
    <div class="ctrl-group">
      <span class="ctrl-label">Loài:</span>
      <select id="speciesFilter">
        <option value="all">Tất cả (7 loài)</option>
      </select>
    </div>
  </div>
</header>

<main id="app"></main>

<script>
const DATA = ${jsonPayload};

const state = {
  playing: true,
  speed: 1,
  filter: 'all',
  lastTs: performance.now(),
  globalTime: 0,
};

const imgCache = new Map();
function getImg(src) {
  if (!src) return null;
  if (!imgCache.has(src)) {
    const img = new Image();
    img.src = src;
    imgCache.set(src, img);
  }
  return imgCache.get(src);
}

function drawGridFrame(ctx, img, frameIdx, cx, cy, drawW, drawH, alpha = 1, rot = 0, flipX = false) {
  if (!img || !img.complete || img.naturalWidth === 0) return;
  const cols = 3, rows = 3;
  const fw = img.naturalWidth / cols;
  const fh = img.naturalHeight / rows;
  const idx = Math.max(0, Math.min(8, frameIdx | 0));
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.translate(cx, cy);
  if (rot) ctx.rotate(rot);
  if (flipX) ctx.scale(-1, 1);
  ctx.drawImage(img, col * fw, row * fh, fw, fh, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function drawSingleSprite(ctx, img, cx, cy, drawW, drawH, alpha = 1, rot = 0) {
  if (!img || !img.complete || img.naturalWidth === 0) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.translate(cx, cy);
  if (rot) ctx.rotate(rot);
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function drawAnnulus25D(ctx, cx, cy, innerR, outerR, fillAlpha = 0.36) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, 0.40);
  ctx.beginPath();
  ctx.arc(0, 0, outerR, 0, Math.PI * 2);
  ctx.arc(0, 0, innerR, 0, Math.PI * 2, true);
  ctx.fillStyle = \`rgba(230, 170, 92, \${fillAlpha})\`;
  ctx.fill();
  ctx.restore();
}

function drawHeroDummy(ctx, x, y, pulse = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(0, 12, 13, 5.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = pulse > 0 ? '#ff8b8b' : '#5bd1b0';
  ctx.strokeStyle = '#e8fff6';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#0c1210';
  ctx.font = 'bold 9px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('H', 0, 0.5);
  ctx.restore();
}

function drawGround(ctx, w, h) {
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.52, 20, w * 0.5, h * 0.5, w * 0.7);
  grad.addColorStop(0, '#18241e');
  grad.addColorStop(1, '#090e0c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(212,175,95,0.06)';
  ctx.lineWidth = 1;
  for (let gx = 32; gx < w; gx += 32) {
    ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
  }
  for (let gy = 28; gy < h; gy += 28) {
    ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
  }
}

function formatTrigger(t) {
  if (!t) return 'Đòn thường';
  if (t.event === 'native_count') return \`Sau \${t.count}× \${t.parent} (\${t.min_range ? t.min_range + '–' : ''}\${t.max_range}px)\`;
  if (t.event === 'target_in_range') return \`Mục tiêu ≤ \${t.range}px\`;
  if (t.event === 'parent_release') return \`Khi \${t.parent} tung chiêu\`;
  if (t.event === 'parent_endpoint') return \`Cuối đường \${t.parent}\`;
  if (t.event === 'bloodline') return \`Huyết mạch (<30% HP, 1 lần)\`;
  return t.event;
}

function formatRange(sp, skill) {
  if (!skill) return \`\${sp.stats.attack_range}px\`;
  if (skill.trigger.max_range) return \`\${skill.trigger.min_range ? skill.trigger.min_range + '–' : '≤'}\${skill.trigger.max_range}px\`;
  if (skill.trigger.range) return \`≤\${skill.trigger.range}px\`;
  if (skill.geometry?.length) return \`Lao \${skill.geometry.length}px\`;
  return 'Theo chiêu cha';
}

const sims = [];
const avatarSims = [];

function createSim(canvas, phaseEl, sp, mode, skill) {
  const sim = {
    canvas,
    ctx: canvas.getContext('2d'),
    phaseEl,
    sp,
    mode,
    skill,
    t: Math.random() * 1.2,
    w: 320,
    h: 220,
  };
  canvas.width = sim.w * 2;
  canvas.height = sim.h * 2;
  sim.ctx.scale(2, 2);
  sims.push(sim);
  return sim;
}

function setPhase(el, cls, text) {
  el.className = 'phase-pill ' + cls;
  el.textContent = text;
}

function renderBasic(sim) {
  const { ctx, w, h, sp, t } = sim;
  const b = sp.basic;
  const warn = b.warning_time || 0.35;
  const act = b.type === 'beast_dash' ? (b.dash_duration || 0.45) : (b.type === 'beast_bolt' ? 0.85 : 0.45);
  const rec = 0.7;
  const cycle = warn + act + rec;
  const u = t % cycle;
  drawGround(ctx, w, h);

  const scale = b.type === 'beast_bolt' ? 0.56 : 0.65;
  const startX = b.type === 'beast_melee' ? 115 : 70;
  const baseY = 122;
  const targetX = b.type === 'beast_bolt' ? 255 : (b.type === 'beast_dash' ? startX + b.dash_distance * scale : 185);
  const targetY = baseY;

  let casterX = startX, casterY = baseY;
  let atkFrame = 0;
  let hitPulse = 0;

  if (u < warn) {
    setPhase(sim.phaseEl, 'phase-warning', \`WINDUP \${(warn - u).toFixed(2)}s\`);
    atkFrame = Math.floor((u / warn) * 3);
  } else if (u < warn + act) {
    const p = (u - warn) / act;
    setPhase(sim.phaseEl, 'phase-release', 'RELEASE');
    atkFrame = Math.min(8, 3 + Math.floor(p * 6));
    const vfxA = getImg(sp.vfxA);
    const vfxB = getImg(sp.vfxB);
    if (b.type === 'beast_dash') {
      casterX = startX + b.dash_distance * scale * p;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), casterX, baseY - 6, 86, 86, 0.95);
      if (p > 0.75) { hitPulse = 1; drawGridFrame(ctx, vfxB, Math.floor(((p - 0.75) / 0.25) * 9), targetX, targetY - 6, 82, 82, 0.95); }
    } else if (b.type === 'beast_bolt') {
      const bx = startX + 18 + (targetX - startX - 18) * p;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9) % 9, bx, baseY - 8, 56, 56, 1);
      if (p > 0.75) { hitPulse = 1; drawGridFrame(ctx, vfxB, Math.floor(((p - 0.75) / 0.25) * 9), targetX, targetY - 8, 86, 86, 1); }
    } else {
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), startX + 46, baseY - 8, b.radius * 1.15, b.radius * 1.15, 1);
      if (p > 0.3 && vfxB) { hitPulse = 1; drawGridFrame(ctx, vfxB, Math.floor(((p - 0.3) / 0.7) * 9), targetX - 6, targetY - 8, 76, 76, 0.95); }
    }
  } else {
    setPhase(sim.phaseEl, 'phase-recovery', 'RECOVERY');
    atkFrame = 0;
  }

  drawHeroDummy(ctx, targetX, targetY, hitPulse);
  drawGridFrame(ctx, getImg(u < warn + act ? sp.attackSheet : sp.idleSheet),
    u < warn + act ? atkFrame : Math.floor(state.globalTime * 6) % 9,
    casterX, casterY - 14, 72, 72, 1);
}

function renderModeSkill(sim) {
  const { ctx, w, h, sp, skill, t } = sim;
  const r = skill.recipe;
  const vfxA = getImg(sp.vfxA);
  const vfxB = getImg(sp.vfxB);
  const markImg = getImg(DATA.clawMark);
  const warnDur = Math.max(skill.timing.windup || 2.0, 2.0);
  const actDur = r === 'poison_pool' ? 2.6 : (r === 'hunt_roar' ? 2.8 : (r === 'bone_split' ? 1.5 : 1.0));
  const recDur = 1.0;
  const cycle = warnDur + actDur + recDur;
  const u = t % cycle;
  drawGround(ctx, w, h);

  const cx = r === 'tail_sweep' ? 175 : (r === 'heavy_fist' || r === 'outer_ring' ? 110 : 72);
  const cy = 122;
  const tx = r === 'tail_sweep' ? 105 : (r === 'heavy_fist' || r === 'outer_ring' ? 205 : 242);
  const ty = cy;

  let actorX = cx, actorY = cy;
  let frame = Math.floor(state.globalTime * 6) % 9;
  let useAtk = false;
  let hitPulse = 0;

  if (u < warnDur) {
    setPhase(sim.phaseEl, 'phase-warning', \`WINDUP \${(warnDur - u).toFixed(1)}s\`);
    useAtk = true;
    frame = Math.floor((u / warnDur) * 3);

    if (r === 'flank_dash') {
      const sideOff = Math.sin(Math.min(1, u / 0.4) * Math.PI * 0.5) * 38;
      actorY = cy - sideOff;
    } else if (r === 'claw_charge') {
      ctx.fillStyle = '#ffd166'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Tụ lực (≥8% HP để ngắt)', cx + 52, cy - 58);
    } else if (r === 'charge_shot') {
      ctx.fillStyle = '#ffd166'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Tụ cốt (≥8% HP để ngắt)', cx + 52, cy - 58);
    } else if (r === 'hunt_roar') {
      ctx.fillStyle = '#ff9b85'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Hú săn mồi (+15% SPD, +10% ASPD)', cx + 80, cy - 60);
    } else if (r === 'armored_dash') {
      ctx.fillStyle = '#ffd166'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Giáp trước -20% DMG (120°)', cx + 68, cy - 58);
    }
  } else if (u < warnDur + actDur) {
    const p = (u - warnDur) / actDur;
    useAtk = true;
    frame = Math.min(8, 3 + Math.floor(p * 6));
    if (r === 'hunt_roar' && p > 0.65) {
      setPhase(sim.phaseEl, 'phase-recovery', 'EXHAUST -15% ASPD');
    } else {
      setPhase(sim.phaseEl, 'phase-release', 'RELEASE');
    }

    if (r === 'heavy_fist') {
      hitPulse = 1;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), tx, ty - 8, 118, 118, 1);
      drawGridFrame(ctx, vfxB, Math.floor(p * 9), tx, ty - 8, 108, 108, 0.9);
    } else if (r === 'outer_ring' || r === 'rhino_ring') {
      hitPulse = 1;
      const rx = r === 'rhino_ring' ? tx - 35 : tx;
      drawAnnulus25D(ctx, rx, ty, r === 'rhino_ring' ? 34 : 44, r === 'rhino_ring' ? 70 : 78, 0.36);
      drawGridFrame(ctx, vfxB || vfxA, Math.floor(p * 9), rx, ty - 10, 146, 100, 0.95);
    } else if (r === 'flank_dash') {
      const sy = cy - 38;
      actorX = cx + (tx - cx) * Math.min(1, p * 1.4);
      actorY = sy + (ty - sy) * Math.min(1, p * 1.4);
      hitPulse = p > 0.45 ? 1 : 0;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), actorX, actorY - 6, 92, 92, 1);
      if (p > 0.55) drawGridFrame(ctx, vfxB, Math.floor(((p - 0.55) / 0.45) * 9), tx, ty - 6, 86, 86, 0.95);
    } else if (r === 'return_dash' || r === 'blood_pounce') {
      actorX = cx + (tx - cx) * Math.min(1, p * 1.35);
      hitPulse = p > 0.45 ? 1 : 0;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), actorX, actorY - 6, 96, 96, 1);
      if (p > 0.55 && vfxB) drawGridFrame(ctx, vfxB, Math.floor(((p - 0.55) / 0.45) * 9), tx, ty - 6, 88, 88, 0.95);
    } else if (r === 'armored_dash') {
      actorX = cx + (tx - cx) * Math.min(1, p * 1.35);
      hitPulse = p > 0.45 ? 1 : 0;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), actorX, actorY - 8, 96, 96, 1);
      if (p > 0.55 && vfxB) drawGridFrame(ctx, vfxB, Math.floor(((p - 0.55) / 0.45) * 9), tx, ty - 8, 92, 92, 0.95);
    } else if (r === 'claw_charge') {
      hitPulse = 1;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), cx + 62, cy - 8, 128, 128, 1);
      drawGridFrame(ctx, vfxB, Math.floor(p * 9), cx + 82, cy - 6, 92, 92, 0.9);
    } else if (r === 'claw_marks') {
      hitPulse = 1;
      for (let i = -1; i <= 1; i++) {
        drawSingleSprite(ctx, markImg, cx + 88, cy + i * 24 - 4, 92, 34, 1 - p * 0.45);
        drawGridFrame(ctx, vfxB, Math.floor(p * 9), cx + 102, cy + i * 24 - 6, 54, 54, 0.85);
      }
    } else if (r === 'charge_shot') {
      const bx = cx + 22 + (tx - cx - 22) * p;
      hitPulse = p > 0.72 ? 1 : 0;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9) % 9, bx, cy - 8, 72, 72, 1);
      if (p > 0.72) drawGridFrame(ctx, vfxB, Math.floor(((p - 0.72) / 0.28) * 9), tx, ty - 8, 96, 96, 1);
    } else if (r === 'bone_split') {
      const ox = 165;
      hitPulse = p > 0.5 ? 1 : 0;
      [-25, 0, 25].forEach(deg => {
        const rad = deg * Math.PI / 180;
        const bx = ox + Math.cos(rad) * 105 * p;
        const by = cy - 6 + Math.sin(rad) * 105 * p;
        drawGridFrame(ctx, vfxA, Math.floor(p * 9) % 9, bx, by, 48, 48, 1);
      });
      drawGridFrame(ctx, vfxB, Math.floor(p * 9), ox, cy - 6, 70, 70, 0.85);
    } else if (r === 'hunt_roar') {
      drawGridFrame(ctx, vfxA, Math.floor(p * 9) % 9, cx + 6, cy - 10, 108, 108, 0.85);
      ctx.fillStyle = p <= 0.65 ? '#59c9a5' : '#e06d6d';
      ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(p <= 0.65 ? 'CUỒNG SĂN: +15% SPD / +10% ASPD' : 'HỤT HƠI: -15% ASPD (cửa sổ phản công)', 160, 42);
    } else if (r === 'poison_pool') {
      if (p < 0.38) {
        const bp = p / 0.38;
        drawGridFrame(ctx, vfxA, Math.floor(bp * 9) % 9, cx + 20 + (tx - cx - 20) * bp, cy - 8, 60, 60, 1);
      } else {
        hitPulse = 1;
        const pp = (p - 0.38) / 0.62;
        ctx.save();
        ctx.translate(tx, ty); ctx.scale(1, 0.40);
        ctx.fillStyle = 'rgba(138, 72, 200, 0.42)';
        ctx.beginPath(); ctx.arc(0, 0, 48, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        drawGridFrame(ctx, vfxB, Math.floor(pp * 12) % 9, tx, ty - 8, 92, 92, 0.95);
        ctx.fillStyle = '#d3a8ff'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('Chướng Độc (4 tick DoT · còn sau khi chết)', tx - 30, ty - 48);
      }
    } else if (r === 'tail_sweep') {
      hitPulse = 1;
      drawGridFrame(ctx, vfxA, Math.floor(p * 9), cx - 44, cy - 8, 126, 126, 1, Math.PI);
      drawGridFrame(ctx, vfxB, Math.floor(p * 9), tx, ty - 6, 86, 86, 0.9);
    }
  } else {
    setPhase(sim.phaseEl, 'phase-recovery', r === 'armored_dash' ? 'MISS -20% DEF (1.5s)' : 'RECOVERY');
    if (r === 'armored_dash') {
      ctx.fillStyle = '#e06d6d'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('Húc hụt → Hở giáp -20% DEF (1.5s)', cx + 70, cy - 54);
    }
  }

  drawHeroDummy(ctx, tx, ty, hitPulse);
  drawGridFrame(ctx, getImg(useAtk ? sp.attackSheet : sp.idleSheet),
    frame, actorX, actorY - 14, 72, 72, 1, 0, r === 'tail_sweep');
}

function buildUI() {
  const app = document.getElementById('app');
  const filterSel = document.getElementById('speciesFilter');
  DATA.species.forEach(sp => {
    const opt = document.createElement('option');
    opt.value = sp.id;
    opt.textContent = sp.name;
    filterSel.appendChild(opt);
  });

  DATA.species.forEach(sp => {
    const card = document.createElement('section');
    card.className = 'species-card';
    card.dataset.species = sp.id;

    card.innerHTML = \`
      <div class="species-header">
        <div class="avatar-box"><img src="\${sp.ref}" alt="\${sp.name}" /></div>
        <div class="avatar-box"><canvas class="mini-atk"></canvas></div>
        <div>
          <div class="species-title">
            <h2>\${sp.name}</h2>
            <span class="badge badge-role">\${sp.role}</span>
            <span class="badge badge-weapon">\${sp.weapon}</span>
          </div>
          <div class="stats-row">
            <div>HP: <b>\${sp.stats.hp}</b></div>
            <div>ATK: <b>\${sp.stats.atk}</b></div>
            <div>DEF: <b>\${sp.stats.def}</b></div>
            <div>Move SPD: <b>\${sp.stats.move_speed}</b></div>
            <div>Range: <b>\${sp.stats.attack_range}px</b></div>
            <div>ATK SPD: <b>\${sp.stats.attack_speed}</b></div>
          </div>
        </div>
      </div>
      <div class="skills-grid"></div>
    \`;

    const mini = card.querySelector('canvas.mini-atk');
    mini.width = 140; mini.height = 140;
    avatarSims.push({ ctx: mini.getContext('2d'), sheet: sp.attackSheet });

    const grid = card.querySelector('.skills-grid');

    // 1. Basic panel
    grid.appendChild(buildSkillPanel(sp, 'basic', null, sp.basic.name + ' (' + sp.basic.id + ')', [
      ['Trigger', 'Đòn thường'],
      ['Tầm', sp.stats.attack_range + 'px'],
      ['Warning', sp.basic.warning_time + 's'],
      ['Hệ số DMG', sp.basic.damage_multiplier + 'x'],
    ], sp.basic.counter));

    // 2. Epic panel
    grid.appendChild(buildSkillPanel(sp, 'epic', sp.epic, sp.epic.name + ' (' + sp.epic.recipe + ')', [
      ['Trigger', formatTrigger(sp.epic.trigger)],
      ['Tầm', formatRange(sp, sp.epic)],
      ['Windup / CD', sp.epic.timing.windup + 's / ' + sp.epic.timing.cooldown + 's'],
      ['Init / DMG', sp.epic.timing.initial_delay + 's / ' + sp.epic.damage.coefficient + 'x'],
    ], sp.epic.counter));

    // 3. Legend panel
    grid.appendChild(buildSkillPanel(sp, 'legend', sp.legend, sp.legend.name + ' (' + sp.legend.recipe + ')', [
      ['Trigger', formatTrigger(sp.legend.trigger)],
      ['Tầm', formatRange(sp, sp.legend)],
      ['Windup / CD', sp.legend.timing.windup + 's / ' + sp.legend.timing.cooldown + 's'],
      ['Init / DMG', sp.legend.timing.initial_delay + 's / ' + sp.legend.damage.coefficient + 'x'],
    ], sp.legend.counter));

    app.appendChild(card);
  });

  // VFX Sprite Sheet Strip
  const details = document.createElement('details');
  details.className = 'asset-strip';
  details.innerHTML = '<summary>VFX Sprite Sheet Strip (bấm để xem ảnh gốc layer-a, layer-b &amp; n12-claw-mark)</summary><div class="strip-grid"></div>';
  const strip = details.querySelector('.strip-grid');
  const addStrip = (label, src) => {
    const item = document.createElement('div');
    item.className = 'strip-item';
    item.innerHTML = \`<img src="\${src}" alt="\${label}" loading="lazy" /><div>\${label}</div>\`;
    strip.appendChild(item);
  };
  addStrip('n12-claw-mark (400×400)', DATA.clawMark);
  DATA.species.forEach(sp => {
    addStrip(sp.basic.id + ' layer-a', sp.vfxA);
    if (sp.vfxB) addStrip(sp.basic.id + ' layer-b', sp.vfxB);
  });
  app.appendChild(details);
}

function buildSkillPanel(sp, tier, skill, title, rows, counter) {
  const panel = document.createElement('article');
  panel.className = 'skill-panel tier-' + tier;
  const tagText = tier === 'basic' ? 'Đòn thường' : (tier === 'epic' ? 'Normal & Epic · arc_mode_epic' : 'Legend · arc_mode_legend');
  panel.innerHTML = \`
    <div class="skill-head">
      <div class="title-wrap">
        <span class="tier-tag">\${tagText}</span>
        <div class="skill-name">\${title}</div>
      </div>
      <button class="replay-btn" title="Phát lại từ đầu">↻ Replay</button>
    </div>
    <div class="canvas-wrap">
      <canvas></canvas>
      <span class="phase-pill phase-idle">IDLE</span>
    </div>
    <div class="skill-body">
      <div class="kv-table">
        \${rows.map(([k, v]) => \`<div>\${k}: <span>\${v}</span></div>\`).join('')}
      </div>
      <div class="counter-box"><b>Counter-play:</b> \${counter}</div>
    </div>
  \`;
  const sim = createSim(panel.querySelector('canvas'), panel.querySelector('.phase-pill'), sp, tier, skill);
  panel.querySelector('.replay-btn').addEventListener('click', () => { sim.t = 0; });
  return panel;
}

// Wire topbar controls
document.getElementById('togglePlay').addEventListener('click', (e) => {
  state.playing = !state.playing;
  e.currentTarget.textContent = state.playing ? '⏸ Tạm dừng' : '▶ Chạy';
});

document.querySelectorAll('.spd-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.spd-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.speed = Number(btn.dataset.spd);
  });
});

document.getElementById('speciesFilter').addEventListener('change', (e) => {
  state.filter = e.target.value;
  document.querySelectorAll('.species-card').forEach(card => {
    card.style.display = (state.filter === 'all' || card.dataset.species === state.filter) ? '' : 'none';
  });
});

function tick(now) {
  const rawDt = Math.min(0.05, Math.max(0, (now - state.lastTs) / 1000));
  state.lastTs = now;
  const dt = state.playing ? rawDt * state.speed : 0;
  state.globalTime += dt;

  for (const a of avatarSims) {
    a.ctx.clearRect(0, 0, 140, 140);
    drawGridFrame(a.ctx, getImg(a.sheet), Math.floor(state.globalTime * 7) % 9, 70, 70, 128, 128, 1);
  }
  for (const sim of sims) {
    if (state.filter !== 'all' && sim.sp.id !== state.filter) continue;
    sim.t += dt;
    if (sim.mode === 'basic') renderBasic(sim);
    else renderModeSkill(sim);
  }
  requestAnimationFrame(tick);
}

buildUI();
requestAnimationFrame(tick);
</script>
</body>
</html>
`;
}

function main() {
    const data = buildData();
    const html = generateHtml(data);
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, html, 'utf8');
    console.log(JSON.stringify({
        status: 'BUILT',
        output: OUT_FILE,
        species: data.species.length,
        skills_previewed: data.species.length * 3,
        missing_assets: 0,
        bytes: Buffer.byteLength(html, 'utf8'),
    }, null, 2));
}

main();
