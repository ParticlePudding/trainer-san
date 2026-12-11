/* トレーナーさん ui：運動の記録の保存（localStorage）と、記録パネルの表示
 * 記録の形式・集計は core/record.js。ここは保存場所と画面だけを受け持つ。
 * 記録はこのPCのブラウザの中にだけ保存され、どこにも送信されない。 */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const TC = root.TrainerCore;
  const KEY = 'trainer-san-records';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let cache = null, viewMonth = null, clearedBefore = '';
  /** 記録が変わったとき（足した・取りこんだ・全部消した）に呼ぶ（データフォルダへの書き出しなど） */
  const listeners = [];
  const changed = () => { for (const f of listeners) try { f(); } catch {} };
  function all() {
    if (!cache) {
      try {
        const d = JSON.parse(localStorage.getItem(KEY) || 'null');
        cache = d && Array.isArray(d.records) ? d.records.map(TC.record.normalize).filter(Boolean) : [];
        clearedBefore = d && typeof d.cleared_before === 'string' ? d.cleared_before : '';
      } catch { cache = []; }
    }
    return cache;
  }
  /** 保存してある書類そのもの（データフォルダとまとめるため。cleared_before：全部消した時刻） */
  function doc() { const records = fresh(); return clearedBefore ? { records, cleared_before: clearedBefore } : { records }; }
  /** まとめた結果で置きかえる（データフォルダから読んだとき）。書き出しの合図は出さない（呼んだ側が書く） */
  function replaceDoc(d) { cache = (d.records || []).map(TC.record.normalize).filter(Boolean); clearedBefore = d.cleared_before || ''; return save(); }
  /** 保存してあるものを読み直す。ほかのタブ（古いタブが開いたまま、はよくある）が書いた分を、手元の写しで上書きして消さないため、
   *  書く前には必ず読み直す。ほかのタブが書いたら、手元の写しは捨てる */
  function fresh() { cache = null; return all(); }
  try { root.addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) cache = null; }); } catch {}
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify({ version: 1, records: all(), ...(clearedBefore ? { cleared_before: clearedBefore } : {}) })); return true; } catch { return false; }
  }
  const today = () => TC.record.localDate(new Date());
  function stats() { return TC.record.stats(all(), today()); }
  /** 記録を1件追加して保存。集計と、今回新しく取れたバッジを返す */
  function add(rec) {
    const before = TC.record.stats(fresh(), rec.date);
    if (!cache.some((r) => r.id === rec.id)) cache.push(rec);
    const ok = save(); changed();
    const after = TC.record.stats(cache, rec.date);
    return { ok, stats: after, newBadges: TC.record.newBadges(before, after) };
  }
  function importText(text) {
    let d;
    try { d = JSON.parse(String(text).replace(/^﻿/, '')); } catch (e) { return { ok: false, message: 'JSON として読めませんでした: ' + e.message }; }
    const list = Array.isArray(d) ? d : d && Array.isArray(d.records) ? d.records : null;
    if (!list) return { ok: false, message: '記録のファイルではないようです（records の配列がありません）' };
    const r = TC.record.merge(fresh(), list);
    cache = r.records; save(); changed();
    return { ok: true, added: r.added, skipped: list.length - r.added };
  }
  /** 全部消す。消した時刻も残す（データフォルダや別の PC に残っている、それより前の記録が戻ってこないように） */
  function clearAll() { cache = []; clearedBefore = TC.record.localISO(new Date()); save(); changed(); }
  function download(name, text, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: mime }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const stamp = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}`; };
  function exportJSON() { download(`trainer_records_${stamp()}.json`, JSON.stringify({ version: 1, exported_at: TC.record.localISO(new Date()), records: all() }, null, 1), 'application/json'); }
  function exportCSV() { download(`trainer_records_${stamp()}.csv`, TC.record.toCSV(all()), 'text/csv'); }

  function calendarHtml(ym) {
    const [y, m] = ym.split('-').map(Number);
    const first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate();
    const byDay = {};
    for (const r of all()) if (r.date.startsWith(ym)) (byDay[+r.date.slice(8)] ||= []).push(r);
    const td = today();
    let h = '<table class="cal"><tr>' + ['日', '月', '火', '水', '木', '金', '土'].map((w) => `<th>${w}</th>`).join('') + '</tr><tr>';
    for (let i = 0; i < first.getDay(); i++) h += '<td></td>';
    for (let d = 1; d <= days; d++) {
      const rs = byDay[d], ds = `${ym}-${String(d).padStart(2, '0')}`;
      const tip = rs ? rs.map((r) => `${r.menu_name}（${TC.record.fmtTime(r.duration_s)}・${Math.round(r.kcal)}kcal）`).join('\n') : '';
      h += `<td class="${rs ? 'done' : ''}${ds === td ? ' today' : ''}" title="${esc(tip)}"><span>${d}</span>${rs ? `<i>${rs.length > 1 ? rs.length : ''}</i>` : ''}</td>`;
      if ((first.getDay() + d) % 7 === 0 && d < days) h += '</tr><tr>';
    }
    return h + '</tr></table>';
  }

  /** 記録パネルを el の中に描く。opt.onCopyAI(text)：AI用の文章をコピーしたいとき呼ばれる */
  function render(el, opt = {}) {
    const recs = all(), st = stats();
    viewMonth ||= today().slice(0, 7);
    const tile = (label, val, unit = '') => `<div class="rtile"><div class="l">${label}</div><div class="v">${val}<small>${unit}</small></div></div>`;
    const hours = st.totalSeconds / 3600;
    const badges = TC.record.badges(st).map((b) =>
      `<div class="badge${b.earned ? ' on' : ''}" title="${esc(b.desc)}"><div class="i">${b.icon}</div><div class="n">${esc(b.name)}</div><div class="d">${esc(b.desc)}</div></div>`).join('');
    const rows = recs.slice(-60).reverse().map((r) => {
      const j = r.judge && (r.judge.perfect + r.judge.good + r.judge.ok + r.judge.miss) > 0 ? `<span class="jd">P${Number(r.judge.perfect) || 0} G${Number(r.judge.good) || 0}</span>` : '';
      return `<tr><td>${esc(r.started_at.slice(5, 16).replace('T', ' ').replace('-', '/'))}</td><td class="mn">${esc(r.menu_name)}${r.fist_bump ? ' 👊' : ''}</td>` +
        `<td>${TC.record.fmtTime(r.duration_s)}</td><td>${Math.round(Number(r.kcal) || 0)}<small>kcal</small></td><td>${Math.round(Number(r.total_reps) || 0)}<small>回</small></td><td>${r.completed ? '<b class="ok">完走</b>' : '途中まで'} ${j}</td></tr>`;
    }).join('');
    el.innerHTML =
      `<div class="rtiles">${tile('連続', st.streak, '日')}${tile('この7日', st.weekDays, '日')}${tile('通算', st.sessions, '回')}` +
      `${tile('消費カロリー', Math.round(st.totalKcal).toLocaleString(), 'kcal')}${tile('合計時間', hours >= 1 ? hours.toFixed(1) : Math.round(st.totalSeconds / 60), hours >= 1 ? '時間' : '分')}${tile('最長連続', st.bestStreak, '日')}</div>` +
      `<div class="rcols"><div><div class="calhead"><button data-a="prev">‹</button><b>${viewMonth.replace('-', '年')}月</b><button data-a="next">›</button></div>${calendarHtml(viewMonth)}</div>` +
      `<div><h4>バッジ</h4><div class="badges">${badges}</div></div></div>` +
      `<h4>これまでの記録${recs.length > 60 ? '（新しい60件）' : ''}</h4>` +
      (recs.length ? `<div class="rlist"><table>${rows}</table></div>` : '<p class="small">まだ記録がありません。メニューを最後まで（または途中まで）やると、ここに残ります。</p>') +
      `<div class="rbtns"><button data-a="json">JSONで保存</button><button data-a="csv">CSVで保存</button><label class="filebtn">記録を読み込む<input type="file" accept=".json,application/json" data-a="import"></label>` +
      `<button data-a="ai">AI用にコピー</button><button data-a="clear" class="danger">すべて消す</button></div>` +
      `<p class="small" id="recMsg">記録はこのPCのブラウザの中だけに保存されます。ブラウザの閲覧データを消すと一緒に消えるので、ときどき「JSONで保存」で控えを取ってください。</p>`;
    const msg = (t) => { const m = el.querySelector('#recMsg'); if (m) m.textContent = t; };
    el.onclick = (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      if (a === 'prev' || a === 'next') {
        const [y, m] = viewMonth.split('-').map(Number), d = new Date(y, m - 1 + (a === 'next' ? 1 : -1), 1);
        viewMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; render(el, opt);
      } else if (a === 'json') exportJSON();
      else if (a === 'csv') exportCSV();
      else if (a === 'ai') {
        const last = recs.slice(-14).map((r) => TC.record.summaryForAI(r, null));
        const text = 'わたしの最近の筋トレの記録です。続けるためのアドバイスと、次にやるとよいメニューを提案してください。\n\n' +
          JSON.stringify({ today: today(), streak_days: st.streak, days_in_last_7: st.weekDays, total_sessions: st.sessions, recent: last }, null, 1);
        if (opt.onCopyAI) opt.onCopyAI(text, msg);
      } else if (a === 'clear') {
        if (el.dataset.confirm === '1') { clearAll(); el.dataset.confirm = ''; render(el, opt); }
        else { el.dataset.confirm = '1'; e.target.textContent = 'もう一度押すと全部消えます'; setTimeout(() => { el.dataset.confirm = ''; }, 4000); }
      }
    };
    el.onchange = async (e) => {
      if (e.target.dataset.a !== 'import' || !e.target.files[0]) return;
      const r = importText(await e.target.files[0].text());
      render(el, opt);
      msg(r.ok ? `読み込みました：${r.added}件を追加${r.skipped ? `（${r.skipped}件は重複などで読み飛ばし）` : ''}` : `読み込めませんでした：${r.message}`);
    };
  }

  UI.records = { KEY, all, add, stats, importText, clearAll, exportJSON, exportCSV, render, download, doc, replaceDoc, onChange: (f) => listeners.push(f) };
})(window);
