/* トレーナーさん ui：画面の演出（紙ふぶき・星・判定の文字・フラッシュ）
 * 3D とは別の 2D キャンバスに描く。位置は画面に対する割合（0〜1）で指定する。 */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const COLORS = ['#ff6f91', '#ffc75f', '#3aa0ff', '#7bd389', '#c493ff', '#ffffff'];
  let cv = null, g = null, W = 0, H = 0, dpr = 1, dirty = false, flashV = 0;
  const parts = [], pops = [];

  function resize() {
    if (!cv) return;
    dpr = Math.min(root.devicePixelRatio || 1, 2);
    W = cv.clientWidth; H = cv.clientHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  function init(canvas) { cv = canvas; g = cv.getContext('2d'); resize(); root.addEventListener('resize', resize); }

  /** 星と火花が (x, y) から飛び散る（グータッチ・PERFECT） */
  let reduced = false;          // 動きを減らす設定：光と粒を控えめに
  function setReduced(v) { reduced = !!v; }
  function burst(x, y, n = 36, power = 1) {
    if (reduced) { n = Math.ceil(n / 4); power *= 0.5; }
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = (220 + Math.random() * 520) * power;
      parts.push({ x: x * W, y: y * H, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120 * power, g: 700, drag: 2.2,
        rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 12, size: 8 + Math.random() * 16, color: COLORS[i % COLORS.length],
        life: 0.7 + Math.random() * 0.6, age: 0, shape: i % 3 === 0 ? 'dot' : 'star' });
    }
  }
  /** 紙ふぶきが上から降る（完走） */
  function confetti(n = 150) {
    if (reduced) n = Math.ceil(n / 5);
    for (let i = 0; i < n; i++) {
      parts.push({ x: Math.random() * W, y: -20 - Math.random() * H * 0.5, vx: (Math.random() - 0.5) * 120, vy: 140 + Math.random() * 220, g: 60, drag: 0.2,
        rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 10, size: 8 + Math.random() * 10, color: COLORS[i % (COLORS.length - 1)],
        life: 3.5 + Math.random() * 2.5, age: 0, shape: 'rect', sway: Math.random() * 6.28 });
    }
  }
  /** 文字がぽんと出て、上に消える（PERFECT! / 5 COMBO など） */
  function popup(text, opt = {}) {
    // band：置いてよい横の範囲（0〜1。画面の部品を避けるため、呼ぶ側が決める）。文字が収まるよう、幅を測って縮め・寄せる
    const band = opt.band || [0, 1], bx0 = Math.max(0, band[0]) * W + 8, bx1 = Math.min(1, band[1]) * W - 8;
    let size = Math.min(opt.size || 54, W * 0.09);
    const font = (sz) => `900 ${sz}px "BIZ UDPGothic","Yu Gothic UI","Meiryo",sans-serif`;
    if (g) { g.font = font(size); const w = g.measureText(text).width * 1.15 + 16; if (w > bx1 - bx0 && w > 0) size = Math.max(20, size * (bx1 - bx0) / w); g.font = font(size); }
    const half = g ? (g.measureText(text).width * 1.15 + 16) / 2 : 0;
    const x = Math.min(Math.max((opt.x ?? 0.5) * W, bx0 + half), Math.max(bx0 + half, bx1 - half));
    // 同じ所にまだ出ている文字があれば、その下へずらす（重ねない）
    let y = (opt.y ?? 0.3) * H;
    for (let guard = 0; guard < 4; guard++) {
      const hit = pops.find((q) => q.age < q.life * 0.8 && Math.abs(q.y - y) < (q.size + size) * 0.55 && Math.abs(q.x - x) < q.half + half);
      if (!hit) break;
      y = hit.y + (hit.size + size) * 0.6;
    }
    pops.push({ text, x, y: Math.min(y, H - size), half, color: opt.color || '#ff6f91', size, life: opt.life || 0.9, age: 0, glow: !!opt.glow });
    if (pops.length > 6) pops.shift();
  }
  function flash(strength = 0.6) { flashV = Math.max(flashV, reduced ? strength * 0.3 : strength); }
  function clear() { parts.length = 0; pops.length = 0; flashV = 0; }

  function star(r) {
    g.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * 0.45 : r; g.lineTo(Math.cos(a) * q, Math.sin(a) * q); }
    g.closePath(); g.fill();
  }

  function update(dt) {
    if (!g) return;
    const active = parts.length || pops.length || flashV > 0;
    if (!active && !dirty) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    dirty = !!active;
    if (flashV > 0) { g.fillStyle = `rgba(255,255,255,${flashV})`; g.fillRect(0, 0, W, H); flashV = Math.max(0, flashV - dt * 2.2); }
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.age += dt;
      if (p.age > p.life || p.y > H + 40) { parts.splice(i, 1); continue; }
      p.vx -= p.vx * p.drag * dt; p.vy += (p.g - p.vy * p.drag) * dt;
      p.x += (p.vx + (p.sway != null ? Math.sin(p.age * 3 + p.sway) * 60 : 0)) * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      const a = Math.min(1, (p.life - p.age) / 0.35);
      g.save(); g.globalAlpha = a; g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.color;
      if (p.shape === 'star') star(p.size * 0.6);
      else if (p.shape === 'dot') { g.beginPath(); g.arc(0, 0, p.size * 0.28, 0, 6.3); g.fill(); }
      else g.fillRect(-p.size / 2, -p.size * 0.3 * Math.cos(p.age * 6 + p.rot), p.size, p.size * 0.6 * Math.cos(p.age * 6 + p.rot));
      g.restore();
    }
    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i];
      p.age += dt;
      if (p.age > p.life) { pops.splice(i, 1); continue; }
      const k = p.age / p.life, s = k < 0.15 ? 0.6 + k / 0.15 * 0.55 : 1.15 - Math.min(1, (k - 0.15) / 0.15) * 0.15;
      g.save(); g.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1; g.translate(p.x, p.y - k * 40); g.scale(s, s);
      g.font = `900 ${p.size}px "BIZ UDPGothic","Yu Gothic UI","Meiryo",sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      // 光：画面は揺らさず、文字のまわりの光と、出たときの拡大で気持ちよく見せる
      if (p.glow) { g.shadowColor = p.color; g.shadowBlur = 22 * (1 - k); }
      g.lineWidth = 8; g.lineJoin = 'round'; g.strokeStyle = '#fff'; g.strokeText(p.text, 0, 0);
      g.shadowBlur = 0;
      g.fillStyle = p.color; g.fillText(p.text, 0, 0);
      g.restore();
    }
  }

  UI.fx = { init, setReduced, burst, confetti, popup, flash, clear, update, count: () => parts.length + pops.length };
})(window);
