'use strict';
// Builds an interactive self-contained HTML preview for all 5 Arc 8 (Ma Uyên) creeps
// and their 10 active skills (a0 + s1), with NO warning snapshots.
// Highlights Ma Linh Hạ s1 horizontal sector sweep and Ma Tướng s1 3-layer combo:
//   L03 hammer-slam -> L04 shared/arc-8-explorer-effect -> L05 shared_shockwave_ring.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WORKSPACE = path.resolve(__dirname, '../..');
const OUT_FILE = path.join(WORKSPACE, 'tmp/arc8_creep_skills_preview.html');

const SHARED_EXPLOSION = '../client/assets/skill_vfx/creep/arc8/shared/arc-8-explorer-effect.png';
const SHARED_SHOCKWAVE = '../client/assets/skill_vfx/skill_phap_bao/shared/shared_shockwave_ring.png';

const SPECIES_DATA = [
    {
        id: 'ma_linh_ha',
        name: 'Ma Linh Hạ',
        role: 'Xung kích nhanh',
        weapon: 'Đoản Ma Đao',
        stats: { hp: 680, atk: 38, def: 22, move_speed: 287.05, attack_range: 70, attack_speed: 110.0 },
        avatar: '../client/assets/creep/arc8/ma_linh_ha_avatar.png',
        idleSheet: '../client/assets/creep/arc8/ma_linh_ha_idle.png',
        attackSheet: '../client/assets/creep/arc8/ma_linh_ha_attack.png',
        a0: {
            id: 'arc8_ma_linh_ha_a0',
            name: 'Ma Đao Trảm',
            shape: 'sector', range: 85, radius: 85, halfAngle: 35, cooldown: 1.6, dmg: 1.0,
            hitAt: 0.0,
            layers: [
                { label: 'a0 sweep', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_ha/a0/layer-01-sweep.png', role: 'release' }
            ],
            note: 'Chém cận chiến nhanh bằng đoản đao trong góc 70° (85px).'
        },
        s1: {
            id: 'arc8_ma_linh_ha_s1',
            name: 'Ảnh Bộ Liệt Trảm',
            shape: 'sector', range: 190, radius: 190, halfAngle: 60, cooldown: 5.5, dmg: 1.2,
            hitAt: 0.55,
            layers: [
                { label: 's1 trail', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_ha/s1/layer-02-trail.png', role: 'release' },
                { label: 's1 sweep (ngang 120°)', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_ha/s1/layer-03-sweep.png', role: 'hit' }
            ],
            note: 'ĐÃ CẬP NHẬT DB (Release 139): đổi từ đường thẳng (lane) sang chém ngang vòng cung sector 120°, tầm 190px, CD 5.5s.'
        }
    },
    {
        id: 'ma_linh_trung',
        name: 'Ma Linh Trung',
        role: 'Đấu sĩ phá giáp',
        weapon: 'Nguyệt Phủ (Rìu bán nguyệt)',
        stats: { hp: 680, atk: 38, def: 22, move_speed: 287.05, attack_range: 92, attack_speed: 105.12 },
        avatar: '../client/assets/creep/arc8/ma_linh_trung_avatar.png',
        idleSheet: '../client/assets/creep/arc8/ma_linh_trung_idle.png',
        attackSheet: '../client/assets/creep/arc8/ma_linh_trung_attack.png',
        a0: {
            id: 'arc8_ma_linh_trung_a0',
            name: 'Nguyệt Phủ Phách',
            shape: 'sector', range: 105, radius: 105, halfAngle: 35, cooldown: 2.05, dmg: 1.0,
            hitAt: 0.0,
            layers: [
                { label: 'a0 force', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_trung/a0/layer-01-force.png', role: 'release' },
                { label: 'a0 impact', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_trung/a0/layer-02-impact.png', role: 'hit' }
            ],
            note: 'Bổ Nguyệt Phủ cận chiến góc 70° (105px).'
        },
        s1: {
            id: 'arc8_ma_linh_trung_s1',
            name: 'Bán Nguyệt Khai Trận',
            shape: 'sector', range: 180, radius: 180, halfAngle: 35, cooldown: 8.0, dmg: 1.24,
            hitAt: 0.85,
            layers: [
                { label: 's1 charge', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_trung/s1/layer-02-charge.png', role: 'windup' },
                { label: 's1 blade (Nguyệt Phủ)', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_trung/s1/layer-03-blade.png', role: 'release' },
                { label: 's1 impact', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_trung/s1/layer-04-impact.png', role: 'hit' }
            ],
            note: 'Giữ nguyên VFX Nguyệt Phủ bán nguyệt rất khớp binh khí; gây phá giáp khi trúng đích.'
        }
    },
    {
        id: 'ma_linh_thuong',
        name: 'Ma Linh Thượng',
        role: 'Đao khí tầm xa',
        weapon: 'Đại Đao Ma Văn',
        stats: { hp: 500, atk: 56, def: 13, move_speed: 197.22, attack_range: 330, attack_speed: 227.06 },
        avatar: '../client/assets/creep/arc8/ma_linh_thuong_avatar.png',
        idleSheet: '../client/assets/creep/arc8/ma_linh_thuong_idle.png',
        attackSheet: '../client/assets/creep/arc8/ma_linh_thuong_attack.png',
        a0: {
            id: 'arc8_ma_linh_thuong_a0',
            name: 'Đại Đao Khí Nhận',
            shape: 'lane', range: 330, radius: 16, cooldown: 2.4, dmg: 1.0,
            hitAt: 0.0,
            layers: [
                { label: 'a0 blade', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_thuong/a0/layer-01-blade.png', role: 'release' },
                { label: 'a0 impact', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_thuong/a0/layer-02-impact.png', role: 'hit' }
            ],
            note: 'Phóng luồng đao khí thẳng tầm xa 330px.'
        },
        s1: {
            id: 'arc8_ma_linh_thuong_s1',
            name: 'Tam Điệp Đoạn Không',
            shape: 'lane3', range: 410, radius: 24, cooldown: 9.0, dmg: 0.48,
            hitAt: 1.0,
            layers: [
                { label: 's1 charge', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_thuong/s1/layer-02-charge.png', role: 'windup' },
                { label: 's1 blade (3 đợt)', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_thuong/s1/layer-03-blade.png', role: 'release' },
                { label: 's1 impact', path: '../client/assets/skill_vfx/creep/arc8/ma_linh_thuong/s1/layer-04-impact.png', role: 'hit' }
            ],
            note: 'Phóng 3 đợt đại đao khí ma hỏa liên tiếp dọc 410px (hit 1.0s / 1.25s / 1.5s).'
        }
    },
    {
        id: 'ma_tuong',
        name: 'Ma Tướng',
        role: 'Tanker chấn địa',
        weapon: 'Trọng Chùy Ma Hỏa',
        stats: { hp: 820, atk: 28, def: 32, move_speed: 234.07, attack_range: 104, attack_speed: 136.84 },
        avatar: '../client/assets/creep/arc8/ma_tuong_avatar.png',
        idleSheet: '../client/assets/creep/arc8/ma_tuong_idle.png',
        attackSheet: '../client/assets/creep/arc8/ma_tuong_attack.png',
        a0: {
            id: 'arc8_ma_tuong_a0',
            name: 'Trọng Chùy Áp Địa',
            shape: 'sector', range: 104, radius: 104, halfAngle: 35, cooldown: 2.9, dmg: 1.0,
            hitAt: 0.0,
            layers: [
                { label: 'a0 force', path: '../client/assets/skill_vfx/creep/arc8/ma_tuong/a0/layer-01-force.png', role: 'release' },
                { label: 'a0 impact', path: '../client/assets/skill_vfx/creep/arc8/ma_tuong/a0/layer-02-impact.png', role: 'hit' }
            ],
            note: 'Đập trọng chùy cận chiến trong phạm vi 104px.'
        },
        s1: {
            id: 'arc8_ma_tuong_s1',
            name: 'Địa Liệt Ma Chấn',
            shape: 'slam_combo', range: 230, radius: 171, cooldown: 11.0, dmg: 0.95,
            hitAt: 1.2,
            layers: [
                { label: 'L03 Hư ảnh Trọng Chùy (MỚI)', path: '../client/assets/skill_vfx/creep/arc8/ma_tuong/s1/layer-03-hammer-slam.png', role: 'release', isNew: true },
                { label: 'L04 arc-8-explorer-effect', path: SHARED_EXPLOSION, role: 'hit', isShared: true },
                { label: 'L05 shared_shockwave_ring', path: SHARED_SHOCKWAVE, role: 'pulse', isShared: true }
            ],
            note: 'COMBO 3 LAYER MỚI: (1) Hư ảnh Trọng Chùy nện xuống (L03) → (2) Effect nổ Arc 8 dùng chung (arc-8-explorer-effect) → (3) Sóng xung kích lan rộng (shared_shockwave_ring).'
        }
    },
    {
        id: 'ma_thong_linh',
        name: 'Ma Thống Lĩnh',
        role: 'Chỉ huy đột kích',
        weapon: 'Trường Thương Ma Văn',
        stats: { hp: 680, atk: 38, def: 22, move_speed: 287.05, attack_range: 210, attack_speed: 105.12 },
        avatar: '../client/assets/creep/arc8/ma_thong_linh_avatar.png',
        idleSheet: '../client/assets/creep/arc8/ma_thong_linh_idle.png',
        attackSheet: '../client/assets/creep/arc8/ma_thong_linh_attack.png',
        a0: {
            id: 'arc8_ma_thong_linh_a0',
            name: 'Xuyên Tâm Thương',
            shape: 'lane', range: 170, radius: 17, cooldown: 2.3, dmg: 1.0,
            hitAt: 0.0,
            layers: [
                { label: 'a0 tip', path: '../client/assets/skill_vfx/creep/arc8/ma_thong_linh/a0/layer-01-tip.png', role: 'release' }
            ],
            note: 'Đâm trường thương thẳng 170px.'
        },
        s1: {
            id: 'arc8_ma_thong_linh_s1',
            name: 'Phá Trận Liên Thương',
            shape: 'lane3_parallel', range: 430, radius: 24, cooldown: 10.0, dmg: 0.67,
            hitAt: 1.0,
            layers: [
                { label: 's1 charge', path: '../client/assets/skill_vfx/creep/arc8/ma_thong_linh/s1/layer-02-charge.png', role: 'windup' },
                { label: 's1 blade (3 mũi song song)', path: '../client/assets/skill_vfx/creep/arc8/ma_thong_linh/s1/layer-03-blade.png', role: 'release' },
                { label: 's1 impact', path: '../client/assets/skill_vfx/creep/arc8/ma_thong_linh/s1/layer-04-impact.png', role: 'hit' }
            ],
            note: 'Phóng 3 mũi trường thương song song (-80/0/+80px) bay xa 430px.'
        }
    }
];

function checkFile(rel) {
    const abs = path.resolve(path.dirname(OUT_FILE), rel);
    assert(fs.existsSync(abs), `Missing asset: ${rel} (resolved: ${abs})`);
}

function validateAssets() {
    let count = 0;
    checkFile(SHARED_EXPLOSION); count++;
    checkFile(SHARED_SHOCKWAVE); count++;
    for (const sp of SPECIES_DATA) {
        checkFile(sp.avatar); checkFile(sp.idleSheet); checkFile(sp.attackSheet); count += 3;
        for (const sk of [sp.a0, sp.s1]) {
            for (const l of sk.layers) {
                checkFile(l.path); count++;
            }
        }
    }
    return count;
}

function generateHtml(data) {
    const payload = JSON.stringify(data).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Arc 8 · Ma Uyên — Preview Kỹ Năng 5 Creep (Không Warning Snapshot)</title>
<style>
  :root {
    --bg: #0c0912;
    --card: #151020;
    --panel: #100c18;
    --border: rgba(184, 77, 255, 0.30);
    --gold: #e6c373;
    --violet: #c57bff;
    --text: #f1edf7;
    --muted: #a69ab8;
    --font: "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: var(--font); color: var(--text);
    background: radial-gradient(circle at 20% 0%, #241438 0%, #0c0912 52%, #07050a 100%);
    line-height: 1.45;
  }
  .topbar {
    position: sticky; top: 0; z-index: 50; backdrop-filter: blur(12px);
    background: rgba(12, 9, 18, 0.92); border-bottom: 1px solid var(--border);
    padding: 12px 20px; display: flex; flex-wrap: wrap; gap: 10px 18px;
    align-items: center; justify-content: space-between;
  }
  .brand h1 { margin: 0; font-size: 18px; color: var(--gold); }
  .brand span { font-size: 12px; color: var(--muted); }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .ctrl-group {
    display: inline-flex; align-items: center; gap: 4px;
    background: #1a1328; border: 1px solid var(--border);
    border-radius: 8px; padding: 3px 6px; font-size: 12px;
  }
  button, select {
    background: #231936; color: var(--text); border: 1px solid rgba(255,255,255,0.12);
    border-radius: 6px; padding: 4px 9px; font-size: 12px; cursor: pointer;
  }
  button:hover, select:hover { border-color: var(--gold); }
  button.active { background: #3b2458; border-color: var(--gold); color: var(--gold); font-weight: 600; }
  main { max-width: 1180px; margin: 0 auto; padding: 18px 16px 48px; display: flex; flex-direction: column; gap: 20px; }
  .card {
    background: linear-gradient(180deg, rgba(27,19,40,0.96), rgba(15,11,22,0.96));
    border: 1px solid var(--border); border-radius: 14px; padding: 16px;
    box-shadow: 0 12px 32px rgba(0,0,0,0.45);
  }
  .card.highlight { border-color: rgba(230,195,115,0.62); }
  .card-head {
    display: grid; grid-template-columns: 76px 76px 1fr; gap: 14px; align-items: center;
    padding-bottom: 12px; margin-bottom: 14px; border-bottom: 1px solid rgba(255,255,255,0.08);
  }
  .avatar {
    width: 76px; height: 76px; border-radius: 10px; background: #09060e;
    border: 1px solid rgba(230,195,115,0.45); overflow: hidden;
    display: flex; align-items: center; justify-content: center;
  }
  .avatar img, .avatar canvas { width: 100%; height: 100%; object-fit: contain; }
  .title-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .title-row h2 { margin: 0; font-size: 19px; color: var(--gold); }
  .badge {
    font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
    background: rgba(197,123,255,0.14); border: 1px solid rgba(197,123,255,0.4); color: #e2bdff;
  }
  .badge.gold { background: rgba(230,195,115,0.12); border-color: rgba(230,195,115,0.42); color: #f6dc9b; }
  .stats { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 8px 14px; font-size: 12px; color: var(--muted); }
  .stats b { color: var(--text); }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }
  .panel {
    background: var(--panel); border: 1px solid rgba(255,255,255,0.09); border-radius: 10px;
    overflow: hidden; display: flex; flex-direction: column;
  }
  .panel.s1 { border-color: rgba(197,123,255,0.4); }
  .panel-head {
    padding: 8px 11px; display: flex; align-items: center; justify-content: space-between;
    background: rgba(255,255,255,0.03); border-bottom: 1px solid rgba(255,255,255,0.06);
  }
  .tier { font-size: 10px; font-weight: 700; letter-spacing: 0.6px; text-transform: uppercase; color: var(--violet); }
  .tier.basic { color: var(--muted); }
  .sname { font-size: 14px; font-weight: 600; }
  .canvas-wrap { position: relative; width: 100%; aspect-ratio: 420 / 260; background: #09060d; border-bottom: 1px solid rgba(255,255,255,0.06); }
  .canvas-wrap canvas { width: 100%; height: 100%; display: block; }
  .phase-pill {
    position: absolute; top: 8px; left: 8px; font-size: 10px; font-weight: 700;
    padding: 2px 8px; border-radius: 999px; background: rgba(10,6,14,0.84);
    border: 1px solid rgba(255,255,255,0.2); pointer-events: none;
  }
  .p-windup { color: #ffd166; border-color: rgba(255,209,102,0.55); }
  .p-release { color: #d896ff; border-color: rgba(216,150,255,0.65); }
  .p-impact { color: #ff85a2; border-color: rgba(255,133,162,0.65); }
  .p-rec { color: #8be9c0; border-color: rgba(139,233,192,0.5); }
  .pbody { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 7px; font-size: 12px; flex: 1; }
  .kv { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 10px; color: var(--muted); font-size: 11.5px; }
  .kv span { color: var(--text); font-weight: 600; }
  .layers { display: flex; flex-wrap: wrap; gap: 5px; }
  .lchip { font-size: 10.5px; padding: 2px 7px; border-radius: 6px; background: rgba(255,255,255,0.06); color: #dfd6ee; }
  .lchip.new { background: rgba(230,195,115,0.18); border: 1px solid rgba(230,195,115,0.5); color: #ffe094; }
  .lchip.shared { background: rgba(110,190,255,0.14); border: 1px solid rgba(110,190,255,0.45); color: #b7dfff; }
  .note { margin-top: auto; padding: 6px 8px; border-radius: 6px; background: rgba(184,77,255,0.08); border-left: 3px solid var(--violet); font-size: 11.5px; }
  details.strip { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 12px 16px; }
  details.strip summary { cursor: pointer; font-weight: 600; color: var(--gold); font-size: 14px; }
  .strip-grid { margin-top: 12px; display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; }
  .strip-item { background: #0a070f; border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 6px; text-align: center; font-size: 11px; color: var(--muted); }
  .strip-item img { width: 100%; height: 120px; object-fit: contain; border-radius: 5px; background: repeating-conic-gradient(#171122 0% 25%, #0e0a15 0% 50%) 50% / 14px 14px; margin-bottom: 4px; }
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <h1>Arc 8 · Ma Uyên — Preview Kỹ Năng 5 Creep (Không Warning Snapshot)</h1>
    <span>Ma Linh Hạ s1 (sector ngang 120°) · Ma Tướng s1 (Combo 3 Layer: Trọng Chùy + arc-8-explorer-effect + shared_shockwave_ring) · Release 139</span>
  </div>
  <div class="controls">
    <div class="ctrl-group">
      <button id="togglePlay">⏸ Tạm dừng</button>
      <button data-spd="0.5" class="spd-btn">0.5x</button>
      <button data-spd="1" class="spd-btn active">1x</button>
      <button data-spd="1.5" class="spd-btn">1.5x</button>
    </div>
    <div class="ctrl-group">
      <select id="speciesFilter">
        <option value="all">Tất cả (5 loài)</option>
      </select>
    </div>
  </div>
</header>
<main id="app"></main>
<script>
const DATA = ${payload};
const state = { playing: true, speed: 1, filter: 'all', globalTime: 0, lastTs: performance.now() };
const imgs = new Map();
function getImg(src) {
  if (!src) return null;
  if (!imgs.has(src)) { const i = new Image(); i.src = src; imgs.set(src, i); }
  return imgs.get(src);
}
function drawGridFrame(ctx, img, idx, cx, cy, dw, dh, alpha = 1, rot = 0, scaleY = 1) {
  if (!img || !img.complete || !img.naturalWidth) return;
  const fw = img.naturalWidth / 3, fh = img.naturalHeight / 3;
  const i = Math.max(0, Math.min(8, idx | 0));
  const col = i % 3, row = Math.floor(i / 3);
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.translate(cx, cy);
  if (rot) ctx.rotate(rot);
  if (scaleY !== 1) ctx.scale(1, scaleY);
  ctx.drawImage(img, col * fw, row * fh, fw, fh, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}
function drawGround(ctx, w, h) {
  const g = ctx.createRadialGradient(w * 0.5, h * 0.56, 20, w * 0.5, h * 0.5, w * 0.72);
  g.addColorStop(0, '#1e142d'); g.addColorStop(1, '#08050d');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(184,77,255,0.08)'; ctx.lineWidth = 1;
  for (let x = 42; x < w; x += 42) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 32; y < h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
}
function drawHero(ctx, x, y, hit) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.beginPath(); ctx.ellipse(0, 13, 13, 5.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = hit ? '#ff7d9e' : '#58cfa8'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(0, 0, 9.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#0c0912'; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('H', 0, 0.5);
  ctx.restore();
}
function setPhase(el, cls, txt) { el.className = 'phase-pill ' + cls; el.textContent = txt; }
const sims = [], miniSims = [];

function renderSim(sim) {
  const { ctx, w, h, sp, sk, t } = sim;
  drawGround(ctx, w, h);
  const windup = sk.hitAt > 0 ? Math.min(sk.hitAt, 1.0) : 0.25;
  const act = sk.shape === 'slam_combo' ? 1.55 : (sk.shape === 'lane3' || sk.shape === 'lane3_parallel' ? 1.25 : 0.65);
  const rec = 0.8;
  const u = t % (windup + act + rec);
  const cx = sk.shape.startsWith('lane') ? 82 : (sk.shape === 'slam_combo' ? 120 : 128);
  const cy = 152;
  const tx = sk.shape.startsWith('lane') ? 320 : (sk.shape === 'slam_combo' ? 255 : 235);
  const ty = cy;
  let hit = false, useAtk = false, frame = Math.floor(state.globalTime * 6) % 9;

  if (u < windup) {
    setPhase(sim.phaseEl, 'p-windup', 'WINDUP ' + (windup - u).toFixed(2) + 's');
    useAtk = true;
    frame = Math.floor((u / windup) * 3);
    const charge = sk.layers.find(l => l.role === 'windup');
    if (charge) drawGridFrame(ctx, getImg(charge.path), Math.floor((u / windup) * 9), cx + 22, cy - 18, 96, 96, 0.9);
  } else if (u < windup + act) {
    const p = (u - windup) / act;
    useAtk = true;
    frame = Math.min(8, 3 + Math.floor(p * 6));
    if (sk.shape === 'slam_combo') {
      // Exact 3-layer Ma Tướng s1 showcase: L03 hammer-slam -> L04 arc-8-explorer-effect -> L05 shared_shockwave_ring
      const hammer = getImg(sk.layers[0].path);
      const boom = getImg(sk.layers[1].path);
      const ring = getImg(sk.layers[2].path);
      if (p < 0.45) setPhase(sim.phaseEl, 'p-release', 'L03: TRỌNG CHÙY NỆN XUỐNG');
      else setPhase(sim.phaseEl, 'p-impact', 'L04 NỔ + L05 SHOCKWAVE');

      // L05 shockwave expanding on impact (starts at p=0.34, second pulse at p=0.58)
      if (p >= 0.34) {
        hit = true;
        const rp1 = Math.min(1, (p - 0.34) / 0.48);
        drawGridFrame(ctx, ring, Math.floor(rp1 * 9), tx, ty + 6, 175 + rp1 * 90, 175 + rp1 * 90, 1 - rp1 * 0.35, 0, 0.44);
      }
      if (p >= 0.56) {
        const rp2 = Math.min(1, (p - 0.56) / 0.44);
        drawGridFrame(ctx, ring, Math.floor(rp2 * 9), tx, ty + 6, 220 + rp2 * 105, 220 + rp2 * 105, 0.9 - rp2 * 0.4, 0.3, 0.44);
      }
      // L04 shared arc-8-explorer-effect erupting on impact
      if (p >= 0.32 && p <= 0.88) {
        const bp = (p - 0.32) / 0.56;
        drawGridFrame(ctx, boom, Math.floor(bp * 9), tx, ty - 48, 175, 175, 1);
      }
      // L03 spectral warhammer slam (z=3 on top)
      if (p <= 0.72) {
        const hp = p / 0.72;
        drawGridFrame(ctx, hammer, Math.floor(hp * 9), tx, ty - 52, 168, 168, 1);
      }
    } else if (sk.shape === 'sector') {
      hit = true;
      setPhase(sim.phaseEl, 'p-impact', sk.id === 'arc8_ma_linh_ha_s1' ? 'CHÉM NGANG 120°' : 'RELEASE');
      const lRel = sk.layers.find(l => l.role === 'release');
      const lHit = sk.layers.find(l => l.role === 'hit');
      if (lRel) drawGridFrame(ctx, getImg(lRel.path), Math.floor(p * 9), cx + 48, cy - 12, sk.id === 'arc8_ma_linh_ha_s1' ? 140 : 165, sk.id === 'arc8_ma_linh_ha_s1' ? 110 : 165, 0.95);
      if (lHit) drawGridFrame(ctx, getImg(lHit.path), Math.floor(p * 9), cx + 68, cy - 10, sk.id === 'arc8_ma_linh_ha_s1' ? 165 : 130, sk.id === 'arc8_ma_linh_ha_s1' ? 115 : 130, 1, sk.id === 'arc8_ma_linh_ha_s1' ? Math.PI * 0.5 : 0);
    } else if (sk.shape === 'lane') {
      setPhase(sim.phaseEl, 'p-release', 'RELEASE');
      const lRel = sk.layers.find(l => l.role === 'release');
      const lHit = sk.layers.find(l => l.role === 'hit');
      const bx = cx + 28 + (tx - cx - 28) * Math.min(1, p * 1.15);
      if (lRel) drawGridFrame(ctx, getImg(lRel.path), Math.floor(p * 9) % 9, bx, cy - 12, 96, 96, 1, -0.35);
      if (p > 0.65 && lHit) { hit = true; drawGridFrame(ctx, getImg(lHit.path), Math.floor(((p - 0.65) / 0.35) * 9), tx, ty - 10, 96, 96, 1); }
    } else if (sk.shape === 'lane3') {
      setPhase(sim.phaseEl, 'p-release', '3 ĐỢT ĐAO KHÍ');
      const lRel = sk.layers.find(l => l.role === 'release');
      const lHit = sk.layers.find(l => l.role === 'hit');
      for (let k = 0; k < 3; k++) {
        const spk = (p - k * 0.22) / 0.55;
        if (spk >= 0 && spk <= 1) {
          const bx = cx + 30 + (tx - cx - 30) * spk;
          drawGridFrame(ctx, getImg(lRel.path), Math.floor(spk * 9), bx, cy - 12, 108, 108, 0.96);
          if (spk > 0.72) { hit = true; drawGridFrame(ctx, getImg(lHit.path), Math.floor(((spk - 0.72) / 0.28) * 9), tx, ty - 10, 88, 88, 0.9); }
        }
      }
    } else if (sk.shape === 'lane3_parallel') {
      setPhase(sim.phaseEl, 'p-release', '3 MŨI LIÊN THƯƠNG');
      const lRel = sk.layers.find(l => l.role === 'release');
      const lHit = sk.layers.find(l => l.role === 'hit');
      [-46, 0, 46].forEach((off, k) => {
        const spk = (p - k * 0.14) / 0.68;
        if (spk >= 0 && spk <= 1) {
          const bx = cx + 30 + (tx - cx - 30) * spk;
          drawGridFrame(ctx, getImg(lRel.path), Math.floor(spk * 9), bx, cy - 12 + off, 96, 96, 0.98, Math.PI * 0.25);
          if (spk > 0.72) { hit = true; drawGridFrame(ctx, getImg(lHit.path), Math.floor(((spk - 0.72) / 0.28) * 9), tx, ty - 10 + off, 80, 80, 0.9); }
        }
      });
    }
  } else {
    setPhase(sim.phaseEl, 'p-rec', 'RECOVERY');
  }

  drawHero(ctx, tx, ty, hit);
  drawGridFrame(ctx, getImg(useAtk ? sp.attackSheet : sp.idleSheet), frame, cx, cy - 18, 92, 92, 1);
}

function buildUI() {
  const app = document.getElementById('app');
  const sel = document.getElementById('speciesFilter');
  DATA.species.forEach(sp => {
    const o = document.createElement('option'); o.value = sp.id; o.textContent = sp.name; sel.appendChild(o);
  });
  DATA.species.forEach(sp => {
    const card = document.createElement('section');
    card.className = 'card' + (sp.id === 'ma_tuong' || sp.id === 'ma_linh_ha' ? ' highlight' : '');
    card.dataset.sp = sp.id;
    card.innerHTML = \`
      <div class="card-head">
        <div class="avatar"><img src="\${sp.avatar}" alt="\${sp.name}" /></div>
        <div class="avatar"><canvas class="mini"></canvas></div>
        <div>
          <div class="title-row">
            <h2>\${sp.name}</h2>
            <span class="badge">\${sp.role}</span>
            <span class="badge gold">\${sp.weapon}</span>
          </div>
          <div class="stats">
            <div>HP: <b>\${sp.stats.hp}</b></div>
            <div>ATK: <b>\${sp.stats.atk}</b></div>
            <div>DEF: <b>\${sp.stats.def}</b></div>
            <div>Move SPD: <b>\${sp.stats.move_speed}</b></div>
            <div>Range: <b>\${sp.stats.attack_range}px</b></div>
            <div>ATK SPD: <b>\${sp.stats.attack_speed}</b></div>
          </div>
        </div>
      </div>
      <div class="grid"></div>
    \`;
    const mini = card.querySelector('.mini'); mini.width = 140; mini.height = 140;
    miniSims.push({ ctx: mini.getContext('2d'), sheet: sp.attackSheet });
    const grid = card.querySelector('.grid');
    [sp.a0, sp.s1].forEach((sk, idx) => {
      const p = document.createElement('article');
      p.className = 'panel' + (idx === 1 ? ' s1' : '');
      p.innerHTML = \`
        <div class="panel-head">
          <div>
            <div class="tier \${idx === 0 ? 'basic' : ''}">\${idx === 0 ? 'Đòn thường · a0' : 'Kỹ năng chủ động · s1'}</div>
            <div class="sname">\${sk.name}</div>
          </div>
          <button class="replay">↻ Replay</button>
        </div>
        <div class="canvas-wrap"><canvas></canvas><span class="phase-pill">IDLE</span></div>
        <div class="pbody">
          <div class="kv">
            <div>Shape: <span>\${sk.shape}</span></div>
            <div>Tầm / R: <span>\${sk.range}px / \${sk.radius}px</span></div>
            <div>Cooldown: <span>\${sk.cooldown}s</span></div>
            <div>DMG: <span>\${sk.dmg}x</span></div>
          </div>
          <div class="layers">\${sk.layers.map(l => \`<span class="lchip \${l.isNew ? 'new' : (l.isShared ? 'shared' : '')}">\${l.label}</span>\`).join('')}</div>
          <div class="note">\${sk.note}</div>
        </div>
      \`;
      const cv = p.querySelector('canvas'); cv.width = 840; cv.height = 520;
      const ctx = cv.getContext('2d'); ctx.scale(2, 2);
      const sim = { ctx, w: 420, h: 260, phaseEl: p.querySelector('.phase-pill'), sp, sk, t: idx * 0.4 };
      sims.push(sim);
      p.querySelector('.replay').addEventListener('click', () => { sim.t = 0; });
      grid.appendChild(p);
    });
    app.appendChild(card);
  });

  const det = document.createElement('details');
  det.className = 'strip';
  det.open = true;
  det.innerHTML = '<summary>VFX Sprite Sheet Strip (Asset mới Trọng Chùy + Shared Arc 8 Explosion &amp; Shockwave)</summary><div class="strip-grid"></div>';
  const sg = det.querySelector('.strip-grid');
  [
    ['MỚI: ma_tuong/s1/layer-03-hammer-slam', '../client/assets/skill_vfx/creep/arc8/ma_tuong/s1/layer-03-hammer-slam.png'],
    ['SHARED: arc-8-explorer-effect', DATA.sharedExplosion],
    ['SHARED: shared_shockwave_ring', DATA.sharedShockwave],
    ['ma_linh_ha/s1/layer-03-sweep', '../client/assets/skill_vfx/creep/arc8/ma_linh_ha/s1/layer-03-sweep.png'],
    ['ma_linh_trung/s1/layer-03-blade', '../client/assets/skill_vfx/creep/arc8/ma_linh_trung/s1/layer-03-blade.png'],
    ['ma_linh_thuong/s1/layer-03-blade', '../client/assets/skill_vfx/creep/arc8/ma_linh_thuong/s1/layer-03-blade.png'],
    ['ma_thong_linh/s1/layer-03-blade', '../client/assets/skill_vfx/creep/arc8/ma_thong_linh/s1/layer-03-blade.png'],
  ].forEach(([lbl, src]) => {
    const d = document.createElement('div'); d.className = 'strip-item';
    d.innerHTML = \`<img src="\${src}" alt="\${lbl}" loading="lazy" /><div>\${lbl}</div>\`;
    sg.appendChild(d);
  });
  app.appendChild(det);
}

document.getElementById('togglePlay').addEventListener('click', e => {
  state.playing = !state.playing; e.currentTarget.textContent = state.playing ? '⏸ Tạm dừng' : '▶ Chạy';
});
document.querySelectorAll('.spd-btn').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.spd-btn').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); state.speed = Number(b.dataset.spd);
}));
document.getElementById('speciesFilter').addEventListener('change', e => {
  state.filter = e.target.value;
  document.querySelectorAll('.card').forEach(c => { c.style.display = state.filter === 'all' || c.dataset.sp === state.filter ? '' : 'none'; });
});

function tick(now) {
  const raw = Math.min(0.05, Math.max(0, (now - state.lastTs) / 1000)); state.lastTs = now;
  const dt = state.playing ? raw * state.speed : 0; state.globalTime += dt;
  for (const m of miniSims) {
    m.ctx.clearRect(0, 0, 140, 140);
    drawGridFrame(m.ctx, getImg(m.sheet), Math.floor(state.globalTime * 7) % 9, 70, 70, 128, 128, 1);
  }
  for (const s of sims) {
    if (state.filter !== 'all' && s.sp.id !== state.filter) continue;
    s.t += dt; renderSim(s);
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
    const assetCount = validateAssets();
    const html = generateHtml({ sharedExplosion: SHARED_EXPLOSION, sharedShockwave: SHARED_SHOCKWAVE, species: SPECIES_DATA });
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, html, 'utf8');
    console.log(JSON.stringify({
        status: 'BUILT',
        output: OUT_FILE,
        species: SPECIES_DATA.length,
        skills_previewed: SPECIES_DATA.length * 2,
        verified_assets: assetCount,
        missing_assets: 0,
        bytes: Buffer.byteLength(html, 'utf8'),
    }, null, 2));
}

main();
