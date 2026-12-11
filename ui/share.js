/* トレーナーさん ui：共有用の画像（結果カード）と、共有の操作
 * 画像はブラウザの中で作る。保存・コピー・OSの共有・X（旧Twitter）の投稿画面を開く、のどれも
 * ユーザーがボタンを押したときだけ動く（自動では何も送信しない）。 */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const TC = root.TrainerCore;
  const FONT = '"BIZ UDPGothic","Yu Gothic UI","Meiryo","Noto Sans CJK JP",sans-serif';
  const CW = 1200, CH = 675;

  function rr(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  /** 幅に収まるよう文字を折り返す（日本語なので1文字ずつ）。最大 maxLines 行、あふれたら … */
  function wrap(g, text, maxW, maxLines) {
    const lines = []; let cur = '';
    for (const ch of String(text)) {
      if (ch === '\n') { lines.push(cur); cur = ''; continue; }
      if (g.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch; } else cur += ch;
    }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) { lines.length = maxLines; let s = lines[maxLines - 1]; while (s && g.measureText(s + '…').width > maxW) s = s.slice(0, -1); lines[maxLines - 1] = s + '…'; }
    return lines;
  }

  /** 結果カード（1200×675）を作る。
   *  o = { shot: 画面のスクリーンショット（canvas。無くてもよい）, record, stats, badges: 今回のバッジ, comment: ひとこと, bg: 背景色 } */
  function makeCard(o) {
    const c = document.createElement('canvas'); c.width = CW; c.height = CH;
    const g = c.getContext('2d'), r = o.record, st = o.stats;
    const grad = g.createLinearGradient(0, 0, CW, CH);
    grad.addColorStop(0, '#ffe3ec'); grad.addColorStop(0.55, '#f3f0ff'); grad.addColorStop(1, '#d9ecff');
    g.fillStyle = grad; g.fillRect(0, 0, CW, CH);
    // 左：スクリーンショット
    const px = 36, py = 36, pw = 520, ph = CH - 72;
    g.save(); rr(g, px, py, pw, ph, 28); g.clip();
    g.fillStyle = o.bg || '#dfe9f3'; g.fillRect(px, py, pw, ph);
    if (o.shot && o.shot.width) {
      const s = o.shot, k = Math.max(pw / s.width, ph / s.height), dw = s.width * k, dh = s.height * k;
      g.drawImage(s, px + (pw - dw) / 2, py + (ph - dh) / 2, dw, dh);
    }
    g.restore();
    g.lineWidth = 6; g.strokeStyle = '#fff'; rr(g, px, py, pw, ph, 28); g.stroke();
    // 右：文字
    const x0 = 596, w = CW - x0 - 40;
    g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    g.fillStyle = '#ff6f91'; g.font = `800 26px ${FONT}`; g.fillText('トレーナーさん', x0, 76);
    g.fillStyle = '#5b6b7d'; g.font = `700 22px ${FONT}`; g.textAlign = 'right';
    g.fillText(r.date.replace(/-/g, '/'), CW - 40, 76);
    g.textAlign = 'left';
    g.fillStyle = '#1f2a37'; g.font = `800 40px ${FONT}`;
    const tl = wrap(g, r.menu_name, w, 2);
    tl.forEach((t, i) => g.fillText(t, x0, 132 + i * 50));
    let y = 132 + tl.length * 50 - 14;
    g.fillStyle = r.completed ? '#16a34a' : '#5b6b7d'; g.font = `800 24px ${FONT}`;
    g.fillText(r.completed ? '完走！' : '途中までがんばりました', x0, y + 22); y += 46;
    // 数字のタイル
    const tiles = [['時間', TC.record.fmtTime(r.duration_s), ''], ['消費カロリー', String(Math.round(r.kcal)), 'kcal'], ['回数', String(r.total_reps), '回']];
    const tw = (w - 24) / 3;
    tiles.forEach(([label, val, unit], i) => {
      const tx = x0 + i * (tw + 12);
      g.fillStyle = 'rgba(255,255,255,.92)'; rr(g, tx, y, tw, 124, 20); g.fill();
      g.fillStyle = '#5b6b7d'; g.font = `700 19px ${FONT}`; g.textAlign = 'center'; g.fillText(label, tx + tw / 2, y + 34);
      g.fillStyle = '#1f2a37'; g.font = `800 50px ${FONT}`;
      const vw = g.measureText(val).width; g.font = `700 20px ${FONT}`; const uw = unit ? g.measureText(unit).width + 4 : 0;
      g.font = `800 50px ${FONT}`; g.textAlign = 'left'; g.fillText(val, tx + (tw - vw - uw) / 2, y + 96);
      if (unit) { g.fillStyle = '#5b6b7d'; g.font = `700 20px ${FONT}`; g.fillText(unit, tx + (tw - vw - uw) / 2 + vw + 4, y + 96); }
    });
    y += 124 + 34;
    g.textAlign = 'left'; g.fillStyle = '#1f2a37'; g.font = `700 24px ${FONT}`;
    const info = [];
    if (st && st.streak >= 2) info.push(`${st.streak}日連続`);
    if (st) info.push(`通算 ${st.sessions}回目`);
    if (r.fist_bump) info.push('グータッチ成功');
    const jn = r.judge ? r.judge.perfect + r.judge.good + r.judge.ok + r.judge.miss : 0;
    if (jn > 0) info.push(`PERFECT ${r.judge.perfect}`);
    g.fillText(info.join('　・　'), x0, y); y += 20;
    if (o.badges && o.badges.length) {
      g.fillStyle = '#d97706'; g.font = `800 22px ${FONT}`;
      g.fillText('バッジ獲得：' + o.badges.map((b) => b.name).join('、'), x0, y + 26); y += 40;
    }
    if (o.comment) {       // ひとこと（吹き出し）
      g.font = `700 24px ${FONT}`;
      const lines = wrap(g, o.comment, w - 48, 3), bh = lines.length * 34 + 30;
      const by = Math.min(y + 16, CH - 96 - bh);
      g.fillStyle = '#fff'; rr(g, x0, by, w, bh, 18); g.fill();
      g.beginPath(); g.moveTo(x0, by + 30); g.lineTo(x0 - 18, by + 42); g.lineTo(x0, by + 54); g.closePath(); g.fill();
      g.fillStyle = '#1f2a37';
      lines.forEach((t, i) => g.fillText(t, x0 + 24, by + 42 + i * 34));
    }
    g.fillStyle = '#ff6f91'; g.font = `800 24px ${FONT}`; g.textAlign = 'right';
    g.fillText(o.tag || '#トレーナーさん', CW - 40, CH - 44);
    return c;
  }

  const toBlob = (canvas) => new Promise((res) => canvas.toBlob(res, 'image/png'));
  async function download(canvas, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await toBlob(canvas)); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  /** 画像をクリップボードへ（X の投稿画面などに Ctrl+V で貼れる） */
  async function copyImage(canvas) {
    try {
      if (!navigator.clipboard || !root.ClipboardItem) return false;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob(canvas) })]);
      return true;
    } catch { return false; }
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch {}
      ta.remove(); return ok;
    }
  }
  /** OS の共有（対応していれば画像つき）。使えない・取り消したときは false */
  async function nativeShare(canvas, text) {
    try {
      const file = new File([await toBlob(canvas)], 'trainer-san.png', { type: 'image/png' });
      const data = { text, files: [file] };
      if (!navigator.canShare || !navigator.canShare(data)) return false;
      await navigator.share(data);
      return true;
    } catch { return false; }
  }
  const canNativeShare = () => typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
  /** X（旧Twitter）の投稿画面のURL。文章だけが入る（画像は貼り付けで足す） */
  const xIntentUrl = (text) => 'https://x.com/intent/tweet?text=' + encodeURIComponent(text);

  UI.share = { makeCard, download, copyImage, copyText, nativeShare, canNativeShare, xIntentUrl };
})(window);
