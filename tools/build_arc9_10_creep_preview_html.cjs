'use strict';
// Builds an interactive side-by-side HTML comparison preview for Arc 9 (Lv.1 · Tiên Phong)
// vs Arc 10 (Lv.5 · Chinh Giới · grand multi-layer VFX 1.25x), with NO warning snapshots.
// Pulls live skill specs from Postgres and validates every PNG asset path on disk.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const WORKSPACE = path.resolve(__dirname, '../..');
const OUT_FILE = path.join(WORKSPACE, 'tmp/arc9_10_creep_skills_preview.html');
const VFX_ROOT = '../client/assets/skill_vfx/creep/thien_ma/';

const SPECIES = [
    {
        key: 'wk',
        name: 'Phệ Linh Ma Khuyển',
        role: 'Sát thủ linh thú',
        arc9Id: 'arc9_phe_linh_ma_khuyen',
        arc10Id: 'arc10_phe_linh_ma_khuyen',
        arc9Stats: 'SPD 295.7 · RNG 85 · HP 680 · ATK 38',
        arc10Stats: 'SPD 304.5 · RNG 85 · HP 680 · ATK 38',
        skills: [
            { id: 'thien_ma_wk_1', code: 'WK-1', name: 'Hư Nha Đột Kích', vfx: ['layer-10-dash-trail.png', 'layer-09-fang-cleave.png'], burst: ['layer-04-void-burst.png', 'layer-21-ground-shockwave.png'], kind: 'wk1' },
            { id: 'thien_ma_wk_2', code: 'WK-2', name: 'Phệ Linh Hấp Tức', vfx: ['layer-11-intake-stream.png', 'layer-03-contact-flash.png'], burst: ['layer-04-void-burst.png'], kind: 'wk2' },
        ],
        passiveNote: 'WK-4 (carapace) đã làm sạch: bỏ tự hồi giáp vô hạn (recharge_quiet = 0), bỏ buff ATK ngược khi phá giáp (break_attack_multiplier = 1.0), shield_fraction 15% (Arc 9) / 20% (Arc 10).'
    },
    {
        key: 'as',
        name: 'Liệt Không Ma Ảnh',
        role: 'Sát khách xé không gian',
        arc9Id: 'arc9_liet_khong_ma_anh',
        arc10Id: 'arc10_liet_khong_ma_anh',
        arc9Stats: 'SPD 295.7 · RNG 90 · HP 680 · ATK 38',
        arc10Stats: 'SPD 304.5 · RNG 90 · HP 680 · ATK 38',
        skills: [
            { id: 'thien_ma_as_1', code: 'AS-1', name: 'Liệt Không Song Trảm', vfx: ['layer-13-crescent-cut.png'], burst: ['layer-04-void-burst.png'], kind: 'as1' },
            { id: 'thien_ma_as_2', code: 'AS-2', name: 'Ma Ảnh Liên Nhận', vfx: ['layer-14-energy-blade.png'], burst: ['layer-04-void-burst.png'], kind: 'as2' },
            { id: 'thien_ma_as_3', code: 'AS-3', name: 'Liệt Giới Phục Kích', vfx: ['layer-15-rift-open.png', 'layer-16-rift-close.png', 'layer-13-crescent-cut.png'], burst: ['layer-04-void-burst.png'], kind: 'as3' },
        ],
        passiveNote: 'AS-4 (Dư Ảnh Lệch Pha): giảm tỉ lệ né trong dodge_window (0.4–0.6s) xuống 15% (Arc 9) / 20% (Arc 10) thay vì 20% / 30%.'
    },
    {
        key: 'mg',
        name: 'Luyện Giới Ma Sư',
        role: 'Pháp sư phong ấn',
        arc9Id: 'arc9_luyen_gioi_ma_su',
        arc10Id: 'arc10_luyen_gioi_ma_su',
        arc9Stats: 'SPD 197.2 · RNG 280 · HP 500 · ATK 56',
        arc10Stats: 'SPD 203.1 · RNG 280 · HP 500 · ATK 56',
        skills: [
            { id: 'thien_ma_mg_1', code: 'MG-1', name: 'Ma Ấn Tỏa Hồn', vfx: ['layer-17-seal-projectile.png', 'layer-18-root-binding.png'], burst: ['layer-05-self-proc.png'], kind: 'mg1' },
            { id: 'thien_ma_mg_2', code: 'MG-2', name: 'Luyện Giới Pháp Vực', vfx: ['layer-19-field-flow.png'], burst: ['layer-05-self-proc.png'], kind: 'mg2' },
            { id: 'thien_ma_mg_3', code: 'MG-3', name: 'Dẫn Mạch Ma Văn', vfx: ['layer-20-buff-glyph.png'], burst: ['layer-05-self-proc.png'], kind: 'mg3' },
        ],
        passiveNote: 'MG-3 không còn lén tặng khiên đồng đội (chỉ buff sát thương có thời hạn kèm glyph M04). MG-4 (carapace) bỏ hồi giáp vô hạn, hạ defense_multiplier còn 1.12 / 1.18.'
    },
    {
        key: 'gt',
        name: 'Trấn Giới Thi Ma',
        role: 'Tanker trấn địa',
        arc9Id: 'arc9_tran_gioi_thi_ma',
        arc10Id: 'arc10_tran_gioi_thi_ma',
        arc9Stats: 'SPD 241.1 · RNG 90 · HP 820 · ATK 28',
        arc10Stats: 'SPD 248.3 · RNG 90 · HP 820 · ATK 28',
        skills: [
            { id: 'thien_ma_gt_1', code: 'GT-1', name: 'Trấn Giới Chấn Địa', vfx: ['layer-21-ground-shockwave.png'], burst: ['layer-04-void-burst.png'], kind: 'gt1' },
            { id: 'thien_ma_gt_2', code: 'GT-2', name: 'Ma Giáp Trấn Vực', vfx: ['layer-22-shield-open.png', 'layer-23-shield-hold.png'], burst: ['layer-24-shield-end.png'], kind: 'gt2' },
        ],
        passiveNote: 'GT-3 (Ma Cốt Giáp Trụ) chuyển từ buff DEF vĩnh viễn → CHỈ cộng DEF (1.15x / 1.22x) khi khiên chủ động GT-2 đang bật (shield_remaining > 0). Phá khiên là mất buff! Carapace sạch không tự hồi.'
    },
];

function checkFile(rel) {
    const abs = path.resolve(path.dirname(OUT_FILE), rel);
    assert(fs.existsSync(abs), `Missing asset: ${rel} (resolved: ${abs})`);
}

function loadLiveSkills() {
    const sql = `SELECT json_agg(json_build_object(
      'id', id,
      'lv1', data->'levels'->0->'payload'->'params',
      'lv5', data->'levels'->4->'payload'->'params'
    )) FROM enemy_skill_catalog WHERE id ~ '^thien_ma_(wk|as|mg|gt)_[123]$';`;
    const raw = cp.execFileSync('docker', ['exec', '-i', 'ttl-data-dev-postgres-1', 'psql', '-U', 'nakama', '-d', 'nakama', '-XAtq'],
        { input: sql, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).trim();
    const rows = JSON.parse(raw);
    const map = {};
    for (const r of rows) map[r.id] = r;
    return map;
}

function main() {
    const skillMap = loadLiveSkills();
    let assetCount = 0;

    const payloadSpecies = SPECIES.map(sp => {
        const arc9Idle = `../client/assets/creep/arc9/${sp.arc9Id}_idle_3x3.png`;
        const arc9Atk = `../client/assets/creep/arc9/${sp.arc9Id}_attack_3x3.png`;
        const arc10Idle = `../client/assets/creep/arc10/${sp.arc10Id}_idle_3x3.png`;
        const arc10Atk = `../client/assets/creep/arc10/${sp.arc10Id}_attack_3x3.png`;
        for (const p of [arc9Idle, arc9Atk, arc10Idle, arc10Atk]) { checkFile(p); assetCount++; }

        const skills = sp.skills.map(sk => {
            const live = skillMap[sk.id];
            assert(live, `Missing live DB skill ${sk.id}`);
            const vfxPaths = sk.vfx.map(f => { const p = VFX_ROOT + f; checkFile(p); assetCount++; return p; });
            const burstPaths = sk.burst.map(f => { const p = VFX_ROOT + f; checkFile(p); assetCount++; return p; });
            return {
                id: sk.id,
                code: sk.code,
                name: sk.name,
                kind: sk.kind,
                vfx: vfxPaths,
                burst: burstPaths,
                lv1: {
                    cd: live.lv1.cooldown,
                    init: live.lv1.initial_delay,
                    events: live.lv1.events.length,
                    rng: live.lv1.range,
                    coef: live.lv1.coefficient,
                    dur: live.lv1.duration,
                },
                lv5: {
                    cd: live.lv5.cooldown,
                    init: live.lv5.initial_delay,
                    events: live.lv5.events.length,
                    rng: live.lv5.range,
                    coef: live.lv5.coefficient,
                    dur: live.lv5.duration,
                },
            };
        });

        return {
            key: sp.key,
            name: sp.name,
            role: sp.role,
            arc9Stats: sp.arc9Stats,
            arc10Stats: sp.arc10Stats,
            arc9Idle, arc9Atk, arc10Idle, arc10Atk,
            skills,
            passiveNote: sp.passiveNote,
        };
    });

    const json = JSON.stringify({ species: payloadSpecies }).replace(/</g, '\\u003c');
    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Arc 9 vs Arc 10 · Thiên Ma Giá Lâm — So Sánh Đa Tầng &amp; VFX Grand</title>
<style>
  :root {
    --bg: #0b0913;
    --card: #151021;
    --panel: #0f0b19;
    --border: rgba(164, 118, 255, 0.28);
    --arc9: #68b8ff;
    --arc10: #ff8a65;
    --gold: #f0cf7b;
    --text: #f3effa;
    --muted: #a69ab8;
    --font: "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: var(--font); color: var(--text);
    background: radial-gradient(circle at 18% 0%, #241840 0%, #0b0913 54%, #06040a 100%);
    line-height: 1.45;
  }
  .topbar {
    position: sticky; top: 0; z-index: 50; backdrop-filter: blur(12px);
    background: rgba(11, 9, 19, 0.93); border-bottom: 1px solid var(--border);
    padding: 12px 20px; display: flex; flex-wrap: wrap; gap: 10px 18px;
    align-items: center; justify-content: space-between;
  }
  .brand h1 { margin: 0; font-size: 18px; color: var(--gold); }
  .brand span { font-size: 12px; color: var(--muted); }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .ctrl {
    display: inline-flex; align-items: center; gap: 4px;
    background: #1a132a; border: 1px solid var(--border);
    border-radius: 8px; padding: 3px 6px; font-size: 12px;
  }
  button {
    background: #241a3a; color: var(--text); border: 1px solid rgba(255,255,255,0.14);
    border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer;
  }
  button:hover { border-color: var(--gold); }
  button.active { background: #3b265c; border-color: var(--gold); color: var(--gold); font-weight: 600; }
  main { max-width: 1200px; margin: 0 auto; padding: 18px 16px 48px; display: flex; flex-direction: column; gap: 22px; }
  .card {
    background: linear-gradient(180deg, rgba(26,18,40,0.96), rgba(14,10,22,0.96));
    border: 1px solid var(--border); border-radius: 14px; padding: 16px;
    box-shadow: 0 12px 32px rgba(0,0,0,0.45);
  }
  .card-head { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; margin-bottom: 12px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 10px; }
  .title-wrap { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .title-wrap h2 { margin: 0; font-size: 19px; color: var(--gold); }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(164,118,255,0.16); border: 1px solid rgba(164,118,255,0.4); color: #dfd0ff; }
  .skill-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
  .compare-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  @media (max-width: 860px) { .compare-grid { grid-template-columns: 1fr; } }
  .col { background: var(--panel); border: 1px solid rgba(255,255,255,0.09); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
  .col.a9 { border-color: rgba(104,184,255,0.38); }
  .col.a10 { border-color: rgba(255,138,101,0.5); }
  .col-head { padding: 8px 12px; display: flex; justify-content: space-between; align-items: center; background: rgba(255,255,255,0.03); border-bottom: 1px solid rgba(255,255,255,0.06); }
  .col-tag { font-size: 11px; font-weight: 700; letter-spacing: 0.4px; }
  .a9 .col-tag { color: var(--arc9); }
  .a10 .col-tag { color: var(--arc10); }
  .cv-wrap { position: relative; width: 100%; aspect-ratio: 440 / 260; background: #08060e; border-bottom: 1px solid rgba(255,255,255,0.06); }
  .cv-wrap canvas { width: 100%; height: 100%; display: block; }
  .pill { position: absolute; top: 8px; left: 8px; font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(8,6,14,0.85); border: 1px solid rgba(255,255,255,0.2); }
  .pill.a10 { color: #ffd089; border-color: rgba(255,138,101,0.6); }
  .kv { padding: 9px 12px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 10px; font-size: 11.5px; color: var(--muted); }
  .kv b { color: var(--text); }
  .passive-box { margin-top: 12px; padding: 8px 11px; border-radius: 8px; background: rgba(110, 214, 175, 0.08); border-left: 3px solid #59c9a5; font-size: 12px; color: #e4f7ef; }
  .passive-box b { color: #7ef2c8; }
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <h1>Arc 9 vs Arc 10 · Thiên Ma Giá Lâm — Preview So Sánh Đa Tầng</h1>
    <span>Không warning snapshot · Arc 10 Lv.5 (grand: true, VFX 1.25x, bồi nổ đa tầng, -18% CD, WK-1 thêm tầng 2) · Release 141</span>
  </div>
  <div class="controls">
    <div class="ctrl">
      <button id="togglePlay">⏸ Tạm dừng</button>
      <button data-spd="0.5" class="spd">0.5x</button>
      <button data-spd="1" class="spd active">1x</button>
      <button data-spd="1.5" class="spd">1.5x</button>
    </div>
  </div>
</header>
<main id="app"></main>
<script>
const DATA = ${json};
const state = { playing: true, speed: 1, globalTime: 0, lastTs: performance.now() };
const imgs = new Map();
function getImg(src) {
  if (!imgs.has(src)) { const i = new Image(); i.src = src; imgs.set(src, i); }
  return imgs.get(src);
}
function drawGrid(ctx, img, idx, cx, cy, dw, dh, alpha = 1, rot = 0, scaleY = 1) {
  if (!img || !img.complete || !img.naturalWidth) return;
  const fw = img.naturalWidth / 3, fh = img.naturalHeight / 3;
  const i = Math.max(0, Math.min(8, idx | 0));
  ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.translate(cx, cy); if (rot) ctx.rotate(rot); if (scaleY !== 1) ctx.scale(1, scaleY);
  ctx.drawImage(img, (i % 3) * fw, Math.floor(i / 3) * fh, fw, fh, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}
function drawGround(ctx, w, h, isA10) {
  const g = ctx.createRadialGradient(w * 0.5, h * 0.56, 20, w * 0.5, h * 0.5, w * 0.72);
  g.addColorStop(0, isA10 ? '#2b162a' : '#161b2e'); g.addColorStop(1, '#07050c');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = isA10 ? 'rgba(255,138,101,0.08)' : 'rgba(104,184,255,0.08)';
  for (let x = 44; x < w; x += 44) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 32; y < h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
}
function drawHero(ctx, x, y, hit) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.beginPath(); ctx.ellipse(0, 13, 12, 5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = hit ? '#ff8b8b' : '#58cfa8'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(0, 0, 9.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#0b0913'; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('H', 0, 0.5); ctx.restore();
}

const sims = [];

function renderSim(sim) {
  const { ctx, w, h, sp, isA10, pill } = sim;
  const sk = sp.skills[sim.activeIdx];
  const scale = isA10 ? 1.25 : 1.0;
  const meta = isA10 ? sk.lv5 : sk.lv1;
  const count = Math.max(1, meta.events || 1);
  drawGround(ctx, w, h, isA10);

  const windup = 0.45, act = 1.55, rec = 0.7;
  const u = sim.t % (windup + act + rec);
  const cx = sk.kind.startsWith('mg') || sk.kind === 'as2' ? 92 : 112;
  const cy = 152;
  const tx = sk.kind === 'gt2' || sk.kind === 'mg3' ? 190 : 288;
  const ty = cy;
  let ax = cx, hit = false, useAtk = false, frame = Math.floor(state.globalTime * 6) % 9;

  if (u < windup) {
    pill.textContent = 'WINDUP';
    useAtk = true;
    frame = Math.floor((u / windup) * 3);
  } else if (u < windup + act) {
    const p = (u - windup) / act;
    useAtk = true;
    frame = Math.min(8, 3 + Math.floor(p * 6));
    pill.textContent = isA10 ? 'ARC 10 · GRAND ×1.25' : 'ARC 9 · TIÊN PHONG';

    if (sk.kind === 'wk1') {
      ax = cx + (tx - cx) * Math.min(1, p * 1.65);
      drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(p * 9), ax - 24, cy - 12, 110 * scale, 90 * scale, 0.9);
      if (p > 0.42) {
        hit = true;
        const hp = Math.min(1, (p - 0.42) / 0.35);
        drawGrid(ctx, getImg(sk.vfx[1]), Math.floor(hp * 9), tx, ty - 14, 110 * scale, 110 * scale, 1);
      }
      if (isA10 && p > 0.56) {
        const bp = Math.min(1, (p - 0.56) / 0.44);
        drawGrid(ctx, getImg(sk.burst[1]), Math.floor(bp * 9), tx, ty + 6, 175, 175, 0.95 - bp * 0.25, 0, 0.44);
        drawGrid(ctx, getImg(sk.burst[0]), Math.floor(bp * 9), tx, ty - 18, 155, 155, 1);
      }
    } else if (sk.kind === 'wk2') {
      hit = true;
      for (let i = 0; i < count; i++) {
        const spk = (p - i * 0.12) / 0.52;
        if (spk >= 0 && spk <= 1) {
          drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(spk * 9), tx - (tx - cx) * spk, cy - 10 + (i - Math.floor(count / 2)) * 12, 86 * scale, 86 * scale, 0.9);
        }
      }
    } else if (sk.kind === 'as1') {
      hit = true;
      for (let i = 0; i < count; i++) {
        const spk = (p - i * 0.16) / 0.45;
        if (spk >= 0 && spk <= 1) {
          drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(spk * 9), tx - 14 + (i % 2) * 18, ty - 14 + (i - count / 2) * 14, 112 * scale, 112 * scale, 0.95, i * 0.4);
          if (isA10 && i === count - 1) drawGrid(ctx, getImg(sk.burst[0]), Math.floor(spk * 9), tx, ty - 12, 160, 160, 0.95);
        }
      }
    } else if (sk.kind === 'as2') {
      hit = true;
      for (let i = 0; i < count; i++) {
        const spk = (p - i * 0.13) / 0.48;
        if (spk >= 0 && spk <= 1) {
          const bx = cx + 28 + (tx - cx - 28) * spk;
          drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(spk * 9), bx, cy - 10 + (i - (count - 1) / 2) * 16, 86 * scale, 86 * scale, 0.96);
        }
      }
    } else if (sk.kind === 'as3') {
      hit = true;
      drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(p * 9), tx - 16, ty - 18, 120 * scale, 120 * scale, 0.95);
      for (let i = 0; i < count; i++) {
        const spk = (p - i * 0.15) / 0.4;
        if (spk >= 0 && spk <= 1) drawGrid(ctx, getImg(sk.vfx[2]), Math.floor(spk * 9), tx, ty - 12, 108 * scale, 108 * scale, 0.95, i * 0.5);
      }
      if (isA10 && p > 0.62) drawGrid(ctx, getImg(sk.burst[0]), Math.floor(((p - 0.62) / 0.38) * 9), tx, ty - 14, 165, 165, 1);
    } else if (sk.kind === 'mg1') {
      for (let i = 0; i < count; i++) {
        const ox = (i - (count - 1) / 2) * 32;
        const drop = Math.min(1, p * 1.6);
        if (drop < 1) {
          drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(drop * 9), tx + ox * 0.6, 20 + (ty - 20) * drop, 76 * scale, 76 * scale, 0.95);
        } else {
          hit = true;
          const bp = (p - 0.62) / 0.38;
          drawGrid(ctx, getImg(sk.vfx[1]), Math.floor(bp * 9), tx + ox * 0.6, ty - 8, 66 * scale, 66 * scale, 0.95);
          if (isA10) drawGrid(ctx, getImg(sk.burst[0]), Math.floor(bp * 9), tx + ox * 0.6, ty - 8, 92, 92, 0.8);
        }
      }
    } else if (sk.kind === 'mg2') {
      hit = true;
      for (let i = 0; i < Math.min(count, 5); i++) {
        const off = (i - Math.min(count, 5) / 2 + 0.5) * 28;
        drawGrid(ctx, getImg(sk.vfx[0]), Math.floor((p * 9 + i) % 9), tx + off * 0.45, ty + off * 0.14, 108 * scale, 82 * scale, 0.72, 0, 0.46);
      }
      if (isA10) drawGrid(ctx, getImg(sk.burst[0]), Math.floor(p * 9), tx, ty - 12, 130, 130, 0.75);
    } else if (sk.kind === 'mg3') {
      drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(p * 9), cx, cy - 58, 72 * scale, 72 * scale, 0.95);
      drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(p * 9), tx, ty - 58, 72 * scale, 72 * scale, 0.95);
      if (isA10) drawGrid(ctx, getImg(sk.burst[0]), Math.floor(p * 9), tx, ty - 16, 105, 105, 0.6);
    } else if (sk.kind === 'gt1') {
      hit = true;
      for (let i = 0; i < count; i++) {
        const spk = (p - i * 0.22) / 0.5;
        if (spk >= 0 && spk <= 1) {
          const stepScale = isA10 ? (1.0 + 0.22 * i) * 1.25 : 1.0;
          drawGrid(ctx, getImg(sk.vfx[0]), Math.floor(spk * 9), cx + 48 + i * 26, cy + 4, 118 * stepScale, 118 * stepScale, 0.96, 0, 0.45);
          if (isA10 && i === count - 1) drawGrid(ctx, getImg(sk.burst[0]), Math.floor(spk * 9), cx + 48 + i * 26, cy - 16, 165, 165, 0.95);
        }
      }
    } else if (sk.kind === 'gt2') {
      const shImg = getImg(p < 0.35 ? sk.vfx[0] : sk.vfx[1]);
      drawGrid(ctx, shImg, Math.floor(p * 9) % 9, cx, cy - 16, 128 * scale, 128 * scale, 0.92);
    }
  } else {
    pill.textContent = 'RECOVERY';
  }

  if (sk.kind !== 'gt2' && sk.kind !== 'mg3') drawHero(ctx, tx, ty, hit);
  drawGrid(ctx, getImg(isA10 ? (useAtk ? sp.arc10Atk : sp.arc10Idle) : (useAtk ? sp.arc9Atk : sp.arc9Idle)),
    frame, ax, cy - 18, 92, 92, 1);
}

function buildUI() {
  const app = document.getElementById('app');
  DATA.species.forEach(sp => {
    const card = document.createElement('section');
    card.className = 'card';
    card.innerHTML = \`
      <div class="card-head">
        <div class="title-wrap">
          <h2>\${sp.name}</h2>
          <span class="badge">\${sp.role}</span>
        </div>
        <div class="skill-tabs"></div>
      </div>
      <div class="compare-grid">
        <div class="col a9">
          <div class="col-head"><span class="col-tag">ARC 9 · Tiên Phong (Lv.1)</span><small style="color:var(--muted)">\${sp.arc9Stats}</small></div>
          <div class="cv-wrap"><canvas class="c9"></canvas><span class="pill p9">IDLE</span></div>
          <div class="kv kv9"></div>
        </div>
        <div class="col a10">
          <div class="col-head"><span class="col-tag">ARC 10 · Chinh Giới (Lv.5 · Grand ×1.25)</span><small style="color:var(--muted)">\${sp.arc10Stats}</small></div>
          <div class="cv-wrap"><canvas class="c10"></canvas><span class="pill a10 p10">IDLE</span></div>
          <div class="kv kv10"></div>
        </div>
      </div>
      <div class="passive-box"><b>Passive đã làm sạch:</b> \${sp.passiveNote}</div>
    \`;

    const cv9 = card.querySelector('.c9'); cv9.width = 880; cv9.height = 520;
    const ctx9 = cv9.getContext('2d'); ctx9.scale(2, 2);
    const cv10 = card.querySelector('.c10'); cv10.width = 880; cv10.height = 520;
    const ctx10 = cv10.getContext('2d'); ctx10.scale(2, 2);

    const sim9 = { ctx: ctx9, w: 440, h: 260, sp, isA10: false, activeIdx: 0, t: 0, pill: card.querySelector('.p9') };
    const sim10 = { ctx: ctx10, w: 440, h: 260, sp, isA10: true, activeIdx: 0, t: 0, pill: card.querySelector('.p10') };
    sims.push(sim9, sim10);

    const kv9 = card.querySelector('.kv9'), kv10 = card.querySelector('.kv10');
    const updateKv = () => {
      const sk = sp.skills[sim9.activeIdx];
      kv9.innerHTML = \`<div>Skill: <b>\${sk.code} \${sk.name}</b></div><div>Events: <b>\${sk.lv1.events}</b></div><div>Cooldown: <b>\${sk.lv1.cd}s</b></div><div>Init Delay: <b>\${sk.lv1.init}s</b></div>\`;
      kv10.innerHTML = \`<div>Skill: <b>\${sk.code} \${sk.name}</b></div><div>Events: <b>\${sk.lv5.events} (đa tầng)</b></div><div>Cooldown: <b>\${sk.lv5.cd}s (-18%)</b></div><div>Init Delay: <b>\${sk.lv5.init}s</b></div>\`;
    };
    const tabs = card.querySelector('.skill-tabs');
    sp.skills.forEach((sk, i) => {
      const b = document.createElement('button');
      b.textContent = sk.code + ' · ' + sk.name;
      if (i === 0) b.className = 'active';
      b.addEventListener('click', () => {
        tabs.querySelectorAll('button').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        sim9.activeIdx = i; sim10.activeIdx = i;
        sim9.t = 0; sim10.t = 0;
        updateKv();
      });
      tabs.appendChild(b);
    });
    updateKv();
    app.appendChild(card);
  });
}

document.getElementById('togglePlay').addEventListener('click', e => {
  state.playing = !state.playing; e.currentTarget.textContent = state.playing ? '⏸ Tạm dừng' : '▶ Chạy';
});
document.querySelectorAll('.spd').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.spd').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); state.speed = Number(b.dataset.spd);
}));

function tick(now) {
  const raw = Math.min(0.05, Math.max(0, (now - state.lastTs) / 1000)); state.lastTs = now;
  const dt = state.playing ? raw * state.speed : 0; state.globalTime += dt;
  for (const s of sims) { s.t += dt; renderSim(s); }
  requestAnimationFrame(tick);
}
buildUI();
requestAnimationFrame(tick);
</script>
</body>
</html>
`;
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, html, 'utf8');
    console.log(JSON.stringify({
        status: 'BUILT',
        output: OUT_FILE,
        species: payloadSpecies.length,
        skills_compared: payloadSpecies.reduce((a, s) => a + s.skills.length, 0),
        verified_assets: assetCount,
        missing_assets: 0,
        bytes: Buffer.byteLength(html, 'utf8'),
    }, null, 2));
}

main();
