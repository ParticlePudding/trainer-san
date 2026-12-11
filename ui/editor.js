/* トレーナーさん ui：メニュー編集画面
 * 画面の部品だけを受け持つ。メニューの決まりごと（初期値・並べ替え・整形・検証・所要時間）は core/menu.js・core/timeline.js・core/calorie.js。
 * 開くとき（open）に、今のメニューと、モーションの一覧・BGM・ステージの候補、そして「使う」「お手本」などの働きを index.html から受け取る。 */
(function () {
  'use strict';
  const UI = window.TrainerUI = window.TrainerUI || {};
  const TC = window.TrainerCore;
  const KEY = 'trainer-san-menus';        // ブラウザに保存したメニュー { 名前: JSON文字列 }

  let host = null, ctx = null, draft = null, sel = -1, openIdx = new Set(), dirty = false;
  const DRAG_TYPE = 'application/x-trainer-item';      // 種目カードの並べ替え用（ファイルのドロップと区別する）

  /* ---------- 小さな道具 ---------- */
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const k in (attrs || {})) {
      const v = attrs[k];
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }
  const opt = (v, t, cur) => h('option', { value: v, selected: String(v) === String(cur) }, t);
  const fmtMin = (s) => (s < 90 ? `約${Math.round(s)}秒` : `約${Math.round(s / 60)}分`);
  const numOr = (v, d) => (v === '' || v == null || !isFinite(+v) ? d : +v);

  /* ---------- ブラウザに保存したメニュー ---------- */
  function savedAll() { try { const o = JSON.parse(localStorage.getItem(KEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }
  function savedPut(name, text) { const o = savedAll(); o[name] = text; localStorage.setItem(KEY, JSON.stringify(o)); }
  function savedDelete(name) { const o = savedAll(); delete o[name]; localStorage.setItem(KEY, JSON.stringify(o)); }

  /* ---------- 状態 ---------- */
  const catFor = (anim) => (ctx.catalog || []).find((m) => (ctx.motionDir + m.file).toLowerCase() === String(anim || '').toLowerCase());
  const tidy = () => TC.menu.tidy(draft);
  function touch() { dirty = true; refreshSummary(); }

  /** 所要時間・消費カロリー・検証結果を出し直す（入力のたびに呼ぶ。一覧は作り直さないので、入力中の欄はそのまま） */
  function refreshSummary() {
    const m = tidy(), errs = TC.menu.validate(m), box = host.querySelector('.esum'), eb = host.querySelector('.eerr');
    let text = `${m.items.length}種目`;
    if (!errs.length) {
      const durs = m.items.map((it) => TC.timeline.resolveRepDuration(it, m, null).repDur);
      text += `・${fmtMin(TC.timeline.estimateMenuSeconds(m, durs))}・約${Math.round(TC.calorie.estimate(m, durs, ctx.weight || TC.calorie.DEFAULT_WEIGHT))}kcal`;
      m.items.forEach((it, i) => {
        const el = host.querySelector(`[data-rep="${i}"]`);
        if (el) el.textContent = `1回 ${(Math.round(durs[i] * 100) / 100)}秒` + (it.duration_seconds ? `（${TC.timeline.resolveReps(it, durs[i])}回ぶん）` : '');
      });
    }
    box.textContent = text;
    eb.textContent = errs.length ? errs.slice(0, 4).join('\n') + (errs.length > 4 ? `\n…ほか ${errs.length - 4} 件` : '') : '';
    eb.classList.toggle('hidden', !errs.length);
    for (const b of host.querySelectorAll('[data-need-valid]')) b.disabled = errs.length > 0;
    host.querySelector('[data-need-saved]').disabled = !host.querySelector('.esaved').value;
  }

  /* ---------- 入力欄を作る ---------- */
  /** 数値の欄。空にするとその項目を消す（opt.keep で空を許さず既定値に戻す） */
  function numField(obj, key, o = {}) {
    return h('input', { type: 'number', class: 'en', min: o.min ?? 0, max: o.max, step: o.step ?? 1, value: obj[key] ?? '', placeholder: o.placeholder || '', title: o.title || '',
      oninput: (e) => { const v = e.target.value; if (v === '') { if (o.keep != null) obj[key] = o.keep; else delete obj[key]; } else obj[key] = +v; touch(); },
      onchange: () => { if (o.rerender) render(); } });
  }
  function textField(obj, key, o = {}) {
    return h('input', { type: 'text', class: o.cls || 'et', value: obj[key] ?? '', placeholder: o.placeholder || '', maxlength: o.max || 200,
      oninput: (e) => { if (e.target.value === '') delete obj[key]; else obj[key] = e.target.value; touch(); } });
  }
  /** 選択の欄。choices: [[値, 表示], …]。値 '' はその項目を消す。conv で値の型を直す（true / false など） */
  function pick(obj, key, choices, o = {}) {
    const cur = obj[key] == null ? '' : String(obj[key]);
    const s = h('select', { class: 'es', onchange: (e) => { const v = e.target.value; if (v === '') delete obj[key]; else obj[key] = o.conv ? o.conv(v) : v; touch(); if (o.after) o.after(); } },
      choices.map(([v, t]) => opt(v, t, cur)));
    if (![...s.options].some((x) => x.value === cur)) { s.append(opt(cur, `${cur}（そのまま使う）`, cur)); s.value = cur; }
    return s;
  }

  /* ---------- 種目 1 つぶん ---------- */
  function itemCard(it, i) {
    const cat = catFor(it.animation);
    const motions = (ctx.catalog || []).filter((m) => m.kind !== 'gesture');
    const group = (kind, label) => h('optgroup', { label }, motions.filter((m) => (m.kind === 'cardio') === (kind === 'cardio')).map((m) => opt(ctx.motionDir + m.file, m.name, cat ? ctx.motionDir + cat.file : '')));
    const mot = h('select', { class: 'es grow', onchange: (e) => {
      const ne = catFor(e.target.value); if (!ne) return;
      draft.items[i] = TC.menu.swapMotion(draft.items[i], ne, cat, ctx.motionDir, draft);
      dirty = true; render(); preview(i);
    } }, group('strength', '筋トレ'), group('cardio', '有酸素'));
    if (!cat) { mot.prepend(opt(it.animation || '', `${it.animation || '（未設定）'}（一覧に無いモーション）`, it.animation || '')); mot.value = it.animation || ''; }

    const timed = 'duration_seconds' in it && !('reps' in it);
    const amount = h('span', { class: 'eamt' });
    const drawAmount = () => {
      amount.replaceChildren(timed ? numField(it, 'duration_seconds', { min: 5, max: 900, step: 5, keep: 30 }) : numField(it, 'reps', { min: 1, max: 300, keep: 10 }));
    };
    drawAmount();
    const unit = h('select', { class: 'es', onchange: (e) => {
      if (e.target.value === 'sec') { delete it.reps; it.duration_seconds = it.duration_seconds || 30; } else { delete it.duration_seconds; it.reps = it.reps || 10; }
      dirty = true; render();
    } }, opt('reps', '回', timed ? 'sec' : 'reps'), opt('sec', '秒', timed ? 'sec' : 'reps'));

    it.phase_labels = Array.isArray(it.phase_labels) && it.phase_labels.length === 2 ? it.phase_labels : ['', ''];
    const label = (k, ph) => h('input', { type: 'text', class: 'et short', value: it.phase_labels[k] || '', placeholder: ph, maxlength: 12, oninput: (e) => { it.phase_labels[k] = e.target.value; touch(); } });
    const isOpen = openIdx.has(i);
    const detail = h('div', { class: 'edetail' + (isOpen ? '' : ' hidden') },
      h('div', { class: 'erow' }, h('label', {}, '左右 ', pick(it, 'mirror', [['', 'そのまま'], ['true', '左右を入れ替える'], ['alternate', 'セットごとに左右交互']], { conv: (v) => (v === 'true' ? true : v) })),
        h('label', {}, 'カメラ ', pick(it, 'camera', [['', 'おまかせ'], ['front', '正面'], ['diag', '斜め'], ['side', '横'], ['bust', 'バストアップ'], ['close', 'バストアップ（以前の名前）']]))),
      h('div', { class: 'erow' }, h('label', {}, '動きの名前 ', label(0, '下ろす'), ' → ', label(1, '上げる')),
        h('label', {}, '数え方 ', pick(it, 'count_mode', [['', '自動'], ['beats', '拍ごと'], ['reps', '回数'], ['none', '数えない']]))),
      h('div', { class: 'erow' }, h('label', { title: '運動の強さ。消費カロリーの計算に使います' }, '強さ ', numField(it, 'met', { min: 1, max: 20, step: 0.1 }), ' メッツ'),
        h('label', { title: '空欄ならメニュー全体の設定を使います' }, 'この種目だけの 1 拍 ', numField(it, 'beat_seconds', { min: 0.2, max: 4, step: 0.05, placeholder: '全体と同じ' }), ' 秒'),
        h('label', {}, '休憩中の姿勢 ', pick(it, 'rest_pose', [['', '楽な姿勢'], ['start', '開始姿勢のまま']]))),
      h('div', { class: 'erow' }, h('label', { class: 'grow' }, '始める前のひとこと ', textField(it, 'intro_text', { cls: 'et grow', placeholder: '空欄なら、モーションごとの説明を読みます', max: 120 }))),
      h('div', { class: 'erow' }, h('label', { class: 'grow' }, '音声フォルダ ', textField(it, 'voice_dir', { cls: 'et grow', placeholder: '例 voice/squat/（空欄なら共通の音声と読み上げ）' })),
        h('label', {}, 'センサー ', pick(it, 'sensor_signal', [['', '傾き'], ['accel', '上下の動き']])),
        h('label', {}, 'リング ', pick(it, 'ring', [['', '使わない'], ['push', '押しこむ'], ['pull', '引っぱる']]))));

    return h('div', { class: 'ecard' + (i === sel ? ' sel' : ''), 'data-i': i, draggable: 'true',
      ondragstart: (e) => { if (!e.target.classList || !e.target.classList.contains('ecard') || document.activeElement?.matches?.('input,select,textarea')) { e.preventDefault(); return; } e.dataTransfer.setData(DRAG_TYPE, String(i)); e.dataTransfer.effectAllowed = 'move'; },
      ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
      ondragleave: (e) => e.currentTarget.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); const raw = e.dataTransfer.getData(DRAG_TYPE); if (raw === '') return; const from = +raw; if (Number.isInteger(from) && from !== i) move(from, i); } },      // ファイルなど、種目カード以外を落とされても並べ替えない
      h('div', { class: 'erow' },
        h('span', { class: 'eno', title: 'つかんで動かすと並べ替えられます' }, `${i + 1}`),
        h('input', { type: 'text', class: 'et grow ename', value: it.exercise || '', placeholder: '種目名', maxlength: 40, oninput: (e) => { it.exercise = e.target.value; touch(); } }),
        h('button', { class: 'eb', title: '上へ', disabled: i === 0, onclick: () => move(i, i - 1) }, '↑'),
        h('button', { class: 'eb', title: '下へ', disabled: i === draft.items.length - 1, onclick: () => move(i, i + 1) }, '↓'),
        h('button', { class: 'eb', title: 'お手本を見る', onclick: () => preview(i) }, '👁'),
        h('button', { class: 'eb', title: '複製', onclick: () => { draft.items.splice(i + 1, 0, JSON.parse(JSON.stringify(draft.items[i]))); openIdx = new Set(); dirty = true; render(); } }, '⧉'),
        h('button', { class: 'eb del', title: '削除', onclick: () => { draft.items.splice(i, 1); openIdx = new Set(); if (sel === i) { sel = -1; ctx.onStopPreview?.(); } dirty = true; render(); } }, '✕')),
      h('div', { class: 'erow' }, h('label', { class: 'grow' }, 'モーション ', mot)),
      h('div', { class: 'erow' },
        h('label', {}, numField(it, 'sets', { min: 1, max: 30, keep: 1 }), ' セット ×'), h('label', {}, amount, ' ', unit),
        h('label', { title: '前半（下ろす・しゃがむ）の拍数' }, '前半 ', numField(it, 'tempo_down', { min: 0.5, max: 32, step: 0.5, keep: 2 }), ' 拍'),
        h('label', { title: '後半（上げる・立つ）の拍数' }, '後半 ', numField(it, 'tempo_up', { min: 0.5, max: 32, step: 0.5, keep: 2 }), ' 拍'),
        h('span', { class: 'small', 'data-rep': i })),
      h('div', { class: 'erow' },
        h('label', {}, 'セットの間の休憩 ', numField(it, 'rest_seconds', { min: 0, max: 600, step: 5, keep: 0 }), ' 秒'),
        h('button', { class: 'elink', onclick: (e) => { if (openIdx.has(i)) openIdx.delete(i); else openIdx.add(i); detail.classList.toggle('hidden'); e.target.textContent = openIdx.has(i) ? '▾ くわしい設定を閉じる' : '▸ くわしい設定'; } }, isOpen ? '▾ くわしい設定を閉じる' : '▸ くわしい設定')),
      detail);
  }
  function move(from, to) { draft.items = TC.menu.moveItem(draft.items, from, to); openIdx = new Set(); if (sel === from) sel = Math.max(0, Math.min(draft.items.length - 1, to)); else sel = -1; dirty = true; render(); }
  function preview(i) { sel = i; for (const c of host.querySelectorAll('.ecard')) c.classList.toggle('sel', +c.dataset.i === i); ctx.onPreview?.(TC.menu.tidy(draft).items[i], TC.menu.tidy(draft)); }

  /* ---------- 画面全体 ---------- */
  function render() {
    const keepScroll = host.querySelector('.ebody')?.scrollTop || 0;
    const m = draft, bgms = ctx.bgms || [], stages = ctx.stages || [];
    const beatMode = m.beat_seconds || !m.bgm_bpm ? 'sec' : 'bgm';          // bgm_bpm だけ書いたメニュー（BGM なし）も、テンポから拍を決めている。秒に書き換えない
    if (beatMode === 'sec' && !m.beat_seconds) m.beat_seconds = 1;          // 何も書いていないメニューは 1 拍 1 秒（省略時と同じ）
    const bpmGuess = (p) => { const x = /(\d{2,3})(?=\D*\.[a-z0-9]+$)/i.exec(p || ''); return x && +x[1] >= 40 && +x[1] <= 240 ? +x[1] : null; };
    const bgmSel = h('select', { class: 'es grow', onchange: (e) => {
      if (e.target.value) { m.bgm = e.target.value; const g = bpmGuess(m.bgm); if (g) m.bgm_bpm = g; } else { delete m.bgm; delete m.bgm_bpm; if (!m.beat_seconds) m.beat_seconds = 1; }
      dirty = true; render();
    } }, opt('', 'なし', m.bgm || ''), bgms.map((p) => opt(p, p.replace(/^.*\//, ''), m.bgm || '')));
    if (m.bgm && !bgms.includes(m.bgm)) { bgmSel.append(opt(m.bgm, `${m.bgm}（そのまま使う）`, m.bgm)); bgmSel.value = m.bgm; }
    const saved = Object.keys(savedAll()).sort();
    const adder = h('select', { class: 'es grow eadd' }, opt('', '種目を選ぶ…', ''),
      [['strength', '筋トレ'], ['cardio', '有酸素']].map(([k, l]) => h('optgroup', { label: l }, (ctx.catalog || []).filter((x) => x.kind !== 'gesture' && (x.kind === 'cardio') === (k === 'cardio')).map((x) => opt(x.file, x.name, '')))));
    const add = () => {
      const e = (ctx.catalog || []).find((x) => x.file === adder.value); if (!e) return;
      draft.items.push(TC.menu.itemFromMotion(e, ctx.motionDir, draft)); dirty = true; render();
      host.querySelector('.ebody').scrollTop = 1e9; preview(draft.items.length - 1);
    };
    host.replaceChildren(
      h('div', { class: 'ehead' }, h('h2', { text: '✏ メニューを編集' }), h('button', { class: 'x', title: '閉じる', onclick: () => close() }, '×')),
      h('div', { class: 'ebody' },
        h('div', { class: 'erow' }, h('label', { class: 'grow' }, '名前 ', textField(m, 'menu_name', { cls: 'et grow', placeholder: 'メニュー名', max: 60 }))),
        h('div', { class: 'erow' }, h('label', { class: 'grow' }, 'BGM ', bgmSel),
          m.bgm ? h('label', { title: 'BGM のテンポ（1分あたりの拍数）。セットの始まりや光の演出を曲の拍に合わせます' }, 'テンポ ', numField(m, 'bgm_bpm', { min: 40, max: 240, placeholder: '不明', rerender: true }), ' BPM') : null),
        h('div', { class: 'erow' }, h('label', {}, '1 拍の長さ ',
          h('select', { class: 'es', onchange: (e) => { if (e.target.value === 'bgm') delete m.beat_seconds; else m.beat_seconds = m.beat_seconds || 1; dirty = true; render(); } },
            opt('sec', '秒で決める', beatMode), m.bgm && m.bgm_bpm ? opt('bgm', `BGM の 1 拍（${Math.round(60 / m.bgm_bpm * 1000) / 1000}秒）`, beatMode) : null)),
          beatMode === 'sec' ? h('label', {}, numField(m, 'beat_seconds', { min: 0.2, max: 4, step: 0.05, keep: 1 }), ' 秒') : null,
          h('label', {}, '種目の間の休憩 ', numField(m, 'transition_seconds', { min: 0, max: 600, step: 5, keep: 0 }), ' 秒')),
        h('div', { class: 'erow' }, h('label', { class: 'grow' }, 'ステージ ', pick(m, 'stage', [['', '指定しない（準備欄の選択、無ければスタジオ）'], ['none', 'なし（背景色だけ）'], ...stages.map((s) => [s.path, s.name])])),
          h('label', {}, pick(m, 'finale', [['', '最後にグータッチ'], ['none', 'グータッチなし']]))),
        h('h3', {}, '種目 ', h('span', { class: 'small esum' })),
        h('div', { class: 'small' }, '👁 を押すと、その速さでお手本が動きます。番号をつかんで動かすか ↑↓ で並べ替えられます。'),
        h('div', { class: 'elist' }, m.items.length ? m.items.map(itemCard) : h('div', { class: 'small' }, '下の「追加」から種目を入れてください。')),
        h('div', { class: 'erow eaddrow' }, adder, h('button', { class: 'ebtn pri', onclick: add }, '＋ 追加')),
        h('h3', {}, 'ほかのメニュー'),
        h('div', { class: 'erow' }, h('button', { class: 'ebtn', onclick: () => { if (dirty && !confirmLose()) return; draft = TC.menu.blank(); carry(); sel = -1; openIdx = new Set(); dirty = false; ctx.onStopPreview?.(); render(); } }, '新しく作る'),
          h('button', { class: 'ebtn', onclick: () => { if (dirty && !confirmLose()) return; load(ctx.menu); } }, '今のメニューを読み直す')),
        h('div', { class: 'erow' }, h('label', { class: 'grow' }, 'ブラウザに保存したもの ', h('select', { class: 'es grow esaved', onchange: refreshSummary }, opt('', saved.length ? '選ぶ…' : '（まだありません）', ''), saved.map((n) => opt(n, n, '')))),
          h('button', { class: 'ebtn', 'data-need-saved': '1', onclick: () => { const n = host.querySelector('.esaved').value; if (!n || (dirty && !confirmLose())) return; try { load(JSON.parse(savedAll()[n])); note(`「${n}」を開きました。`); } catch (e) { note('開けませんでした: ' + e.message, true); } } }, '開く'),
          h('button', { class: 'ebtn', onclick: () => { const n = host.querySelector('.esaved').value; if (!n || !window.confirm(`ブラウザに保存した「${n}」を消します。よろしいですか？`)) return; savedDelete(n); ctx.onSavedChange?.(); render(); note(`「${n}」を消しました。`); } }, '消す'))),
      h('div', { class: 'efoot' },
        h('pre', { class: 'eerr hidden' }),
        h('div', { class: 'emsg small' }),
        h('div', { class: 'erow' },
          h('button', { class: 'ebtn pri', 'data-need-valid': '1', onclick: use }, '▶ このメニューを使う'),
          h('button', { class: 'ebtn', 'data-need-valid': '1', onclick: saveBrowser, title: 'このブラウザの中に保存します。準備欄のメニュー一覧に「★」付きで出ます' }, 'ブラウザに保存'),
          h('button', { class: 'ebtn', 'data-need-valid': '1', onclick: saveFile, title: 'JSON ファイルとして保存します。assets フォルダに入れると、ほかのメニューと同じように使えます' }, 'ファイルに保存'))));
    host.querySelector('.ebody').scrollTop = keepScroll;
    refreshSummary();
  }
  /** 新しく作るとき、今のメニューから引き継ぐもの（モデル・共通の音声・BGM） */
  function carry() { for (const k of ['model', 'common_voice_dir', 'bgm', 'bgm_bpm', 'voice_script']) if (ctx.menu && ctx.menu[k] != null && draft[k] == null) draft[k] = ctx.menu[k]; if (!draft.bgm && !draft.beat_seconds) draft.beat_seconds = 1; }
  const confirmLose = () => window.confirm('編集中の内容は消えます。よろしいですか？');
  function note(msg, bad = false) { const e = host.querySelector('.emsg'); if (e) { e.textContent = msg; e.style.color = bad ? 'var(--err)' : ''; } }
  function load(menu) {
    draft = JSON.parse(JSON.stringify(menu || TC.menu.blank()));
    if (!Array.isArray(draft.items)) draft.items = [];
    if (!menu) carry();
    // 省略時と同じ意味の書き方は、省略にそろえる（選択欄を増やさないため）
    if (draft.finale === 'fist_bump') delete draft.finale;
    for (const it of draft.items) { if (it && it.rest_pose === 'idle') delete it.rest_pose; if (it && it.sensor_signal === 'tilt') delete it.sensor_signal; }
    sel = -1; openIdx = new Set(); dirty = false; ctx.onStopPreview?.(); render();
  }
  const fileName = () => ((draft.menu_name || 'menu').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'menu') + '.json';
  const text = () => JSON.stringify(tidy(), null, 2) + '\n';

  let busy = false;
  async function use() {
    if (busy) return;
    busy = true; note('読み込み中…');
    try {
      const ok = await ctx.onUse(text(), draft.menu_name);
      if (ok) { dirty = false; close(true); } else note('読み込めませんでした。', true);
    } finally { busy = false; }
  }
  function saveBrowser() {
    const name = (draft.menu_name || '').trim(); if (!name) { note('名前を入れてください。', true); return; }
    if (savedAll()[name] && !window.confirm(`ブラウザに「${name}」がもうあります。上書きしますか？`)) return;
    try { savedPut(name, text()); dirty = false; ctx.onSavedChange?.(); render(); note(`ブラウザに「${name}」を保存しました。準備欄のメニュー一覧から選べます。`); } catch (e) { note('保存できませんでした: ' + e.message, true); }
  }
  async function saveFile() {
    const name = fileName(), body = text();
    if (window.showSaveFilePicker) {
      try {
        const fh = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'メニュー（JSON）', accept: { 'application/json': ['.json'] } }] });
        const w = await fh.createWritable(); await w.write(body); await w.close();
        dirty = false; note(`${fh.name} を保存しました。assets フォルダに入れてあれば、次に開いたときメニュー一覧に出ます。`); return;
      } catch (e) { if (e && e.name === 'AbortError') return; }       // 保存先を選ぶ窓が使えない環境では、下のダウンロードに切り替える
    }
    ctx.download(name, body, 'application/json'); dirty = false;
    note(`${name} をダウンロードしました。assets フォルダに入れると、次に開いたときメニュー一覧に出ます。`);
  }

  /** 開く。o: { host, menu, catalog, motionDir, bgms, stages:[{path,name}], weight, download(name,text,mime), onUse(text,name)→Promise<bool>, onPreview(item,menu), onStopPreview(), onSavedChange(), onClose() } */
  function open(o) {
    ctx = o; host = o.host;
    host.classList.remove('hidden');
    load(o.menu);
  }
  function close(force = false) {
    if (!host || host.classList.contains('hidden')) return true;
    if (!force && dirty && !confirmLose()) return false;
    host.classList.add('hidden'); host.replaceChildren();
    ctx.onStopPreview?.(); ctx.onClose?.();
    return true;
  }
  const isOpen = () => !!host && !host.classList.contains('hidden');

  UI.editor = { KEY, open, close, isOpen, isDirty: () => isOpen() && dirty, savedAll, savedPut, savedDelete };
})();
