/* トレーナーさん ui：リズムレーン（拍と「今しゃがむ・今上がる」を目で追える帯）と、進み具合のバー
 * 計算は core/hud.js。ここは canvas に描くだけ。画面を揺らさず、光と形で拍を見せる。
 * このファイルは file:// でも読めるよう、ふつうのスクリプトにしてある。 */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const TC = root.TrainerCore;
  let cv = null, g = null, W = 0, H = 0, dpr = 1, lastNow = null, ring = 0, ringPeak = false;
  const css = (n, d) => (getComputedStyle(document.documentElement).getPropertyValue(n) || '').trim() || d;
  let PINK = '#ff6f91', BLUE = '#3aa0ff';

  function init(canvas) {
    cv = canvas; g = cv.getContext('2d');
    PINK = css('--accent', PINK); BLUE = css('--accent2', BLUE);
    root.addEventListener('resize', resize); resize();
  }
  function resize() {
    if (!cv) return;
    dpr = Math.min(root.devicePixelRatio || 1, 2);
    W = cv.clientWidth; H = cv.clientHeight;
    cv.width = Math.max(1, Math.round(W * dpr)); cv.height = Math.max(1, Math.round(H * dpr));
  }
  function rr(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function star(x, y, r, rot = 0) {
    g.beginPath();
    for (let i = 0; i < 10; i++) { const a = rot - Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * 0.48 : r; g.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); }
    g.closePath();
  }

  /** 描く。now：音声の時計、ex：S.ex（無ければ null）、leadIn：S.leadIn、dt：経過時間 */
  function draw(now, ex, leadIn, dt) {
    if (!g) return;
    if (cv.clientWidth !== W || cv.clientHeight !== H) resize();
    const { marks, band } = TC.hud.laneItems(now, ex, leadIn);
    // 「今」の線を通った印：輪を光らせる（的はとくに大きく）
    if (lastNow != null && now > lastNow && now - lastNow < 0.5)
      for (const m of marks) if (m.t > lastNow && m.t <= now && m.kind !== 'rep') { ring = 1; ringPeak = m.kind === 'peak' || m.kind === 'count'; }
    lastNow = now;
    ring = Math.max(0, ring - (dt || 0) * 3.2);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const cy = H / 2, pad = 10, lx = (x) => pad + x * (W - pad * 2), nx = lx(TC.hud.LANE.NOW_X);
    // 道
    rr(pad, cy - 13, W - pad * 2, 26, 13); g.fillStyle = 'rgba(31,42,55,.08)'; g.fill();
    // 下ろす・上げるの帯
    for (const b of band) {
      g.fillStyle = b.kind === 'down' ? 'rgba(255,111,145,.28)' : 'rgba(58,160,255,.26)';
      const x0 = lx(b.x0), x1 = lx(b.x1); rr(x0, cy - 9, Math.max(2, x1 - x0), 18, 9); g.fill();
    }
    // 印
    for (const m of marks) {
      const x = lx(m.x), a = m.past ? 0.35 : 1;
      g.globalAlpha = a;
      if (m.kind === 'rep') { g.fillStyle = 'rgba(31,42,55,.35)'; g.fillRect(x - 1, cy - 18, 2, 36); g.font = '700 11px "BIZ UDPGothic",sans-serif'; g.textAlign = 'center'; g.fillStyle = 'rgba(31,42,55,.6)'; g.fillText(String(m.rep), x, cy - 22); }
      else if (m.kind === 'peak') { g.shadowColor = PINK; g.shadowBlur = m.past ? 0 : 10; g.fillStyle = '#fff'; star(x, cy, 13); g.fill(); g.fillStyle = PINK; star(x, cy, 10); g.fill(); g.shadowBlur = 0; }
      else if (m.kind === 'count') {
        g.fillStyle = '#fff'; g.beginPath(); g.arc(x, cy, 13, 0, 6.3); g.fill(); g.lineWidth = 3; g.strokeStyle = BLUE; g.stroke();
        g.fillStyle = BLUE; g.font = '900 15px "BIZ UDPGothic",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(m.label.slice(0, 2), x, cy + 1); g.textBaseline = 'alphabetic';
      } else { g.fillStyle = m.kind === 'down' ? PINK : BLUE; g.beginPath(); g.arc(x, cy, 5, 0, 6.3); g.fill(); }
      g.globalAlpha = 1;
    }
    // 「今」の線と、通ったときの輪
    g.fillStyle = 'rgba(255,255,255,.95)'; rr(nx - 3, cy - 20, 6, 40, 3); g.fill();
    g.strokeStyle = 'rgba(31,42,55,.55)'; g.lineWidth = 1.5; rr(nx - 3, cy - 20, 6, 40, 3); g.stroke();
    if (ring > 0) {
      const r = (ringPeak ? 16 : 11) + (1 - ring) * (ringPeak ? 18 : 10);
      g.strokeStyle = ringPeak ? `rgba(255,111,145,${ring})` : `rgba(58,160,255,${ring * 0.8})`; g.lineWidth = ringPeak ? 4 : 2.5;
      g.beginPath(); g.arc(nx, cy, r, 0, 6.3); g.stroke();
    }
  }
  function reset() { lastNow = null; ring = 0; if (g) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); } }

  UI.hud = { init, draw, reset };
})(window);
