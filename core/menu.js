/* トレーナーさん core：メニューJSONの解析と検証
 * エンジン非依存（DOM・three.js・Web Audio を使わない）。Unity へは C# でそのまま書き直せる。
 * 形式の正式な定義は schema/menu.schema.json。ここの検証はそれと同じ規則を日本語のメッセージ付きで行う。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** 省略時の既定値（仕様書 docs/SPEC.md と同じ） */
  const DEFAULTS = {
    menu: {
      beat_seconds: 1.0, transition_seconds: 10, finale: 'fist_bump', bgm_volume: 1, se_dir: 'se', voice_script: 'voice/script.json',
      gestures: { idle: 'motions/idle.vrma', wave: 'motions/wave.vrma', fist_bump: 'motions/fist_bump.vrma', cheer: 'motions/cheer.vrma' },
    },
    item: {
      voice_dir: '', rest_seconds: 30, anim_down_ratio: 0.5, anim_offset: 0, met: 3.8,
      phase_labels: ['下ろす', '上げる'], sensor_signal: 'tilt', ring: null, rest_pose: 'idle', camera: null,
    },
  };
  const ENUMS = {
    rest_pose: ['start', 'idle'],
    camera: ['front', 'diag', 'close', 'side', 'bust'],
    ring: ['push', 'pull'],
    sensor_signal: ['tilt', 'accel'],
    count_mode: ['beats', 'reps', 'none'],
    finale: ['fist_bump', 'none'],
    gestures: ['idle', 'wave', 'fist_bump', 'cheer'],
  };

  /** 内容の検証。問題の一覧（日本語の文字列配列）を返す。空なら正常 */
  function validate(m) {
    const e = [];
    const isNum = (v) => typeof v === 'number' && isFinite(v);
    const isPosInt = (v) => Number.isInteger(v) && v > 0;
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return ['最上位は { } のオブジェクトにしてください'];
    if (typeof m.menu_name !== 'string' || !m.menu_name) e.push('menu_name（文字列）が必要です');
    if (!Array.isArray(m.items) || m.items.length === 0) { e.push('items（1つ以上の配列）が必要です'); return e; }
    for (const k of ['beat_seconds', 'transition_seconds']) if (k in m && !(isNum(m[k]) && m[k] >= 0)) e.push(`${k} は0以上の数値にしてください`);
    for (const k of ['model', 'common_voice_dir', 'idle_animation', 'bgm', 'voice_script', 'se_dir', 'description', 'stage'])
      if (k in m && typeof m[k] !== 'string') e.push(`${k} は文字列にしてください`);
    if ('bgm_bpm' in m && !(isNum(m.bgm_bpm) && m.bgm_bpm >= 40 && m.bgm_bpm <= 240)) e.push('bgm_bpm は40〜240の数値にしてください（BGMのテンポ）');
    if ('bgm_offset' in m && !(isNum(m.bgm_offset) && m.bgm_offset >= 0)) e.push('bgm_offset は0以上の数値（最初の拍までの秒数）にしてください');
    if ('bgm_volume' in m && !(isNum(m.bgm_volume) && m.bgm_volume >= 0 && m.bgm_volume <= 2)) e.push('bgm_volume は0〜2の数値にしてください');
    if ('finale' in m && !ENUMS.finale.includes(m.finale)) e.push('finale は "fist_bump"（最後にグータッチ）か "none" にしてください');
    if ('gestures' in m) {
      const g = m.gestures;
      if (typeof g !== 'object' || g === null || Array.isArray(g)) e.push('gestures は { "fist_bump": "motions/…vrma" } のようなオブジェクトにしてください');
      else for (const k in g) {
        if (!ENUMS.gestures.includes(k)) e.push(`gestures.${k}: 使える名前は ${ENUMS.gestures.join(' / ')} です`);
        else if (typeof g[k] !== 'string') e.push(`gestures.${k} は文字列（.vrmaのパス）にしてください`);
      }
    }
    m.items.forEach((it, i) => {
      const p = `items[${i}]` + (it && it.exercise ? `（${it.exercise}）` : '');
      if (typeof it !== 'object' || it === null) { e.push(`${p}: オブジェクトにしてください`); return; }
      if (typeof it.exercise !== 'string' || !it.exercise) e.push(`${p}: exercise（種目名）が必要です`);
      if (typeof it.animation !== 'string' || !it.animation) e.push(`${p}: animation（.vrmaのパス）が必要です`);
      for (const k of ['voice_dir', 'intro_text']) if (k in it && typeof it[k] !== 'string') e.push(`${p}: ${k} は文字列にしてください`);
      if (!isPosInt(it.sets)) e.push(`${p}: sets は1以上の整数にしてください（現在: ${JSON.stringify(it.sets)}）`);
      const hasReps = 'reps' in it, hasDur = 'duration_seconds' in it;
      if (hasReps && hasDur) e.push(`${p}: reps（回数）と duration_seconds（秒数）はどちらか片方だけにしてください`);
      else if (hasDur) { if (!(isNum(it.duration_seconds) && it.duration_seconds > 0)) e.push(`${p}: duration_seconds は0より大きい数値にしてください`); }
      else if (!isPosInt(it.reps)) e.push(`${p}: reps は1以上の整数にしてください（現在: ${JSON.stringify(it.reps)}）。時間で指定するなら duration_seconds を使います`);
      for (const k of ['tempo_down', 'tempo_up']) if (!(isNum(it[k]) && it[k] > 0)) e.push(`${p}: ${k} は0より大きい数値にしてください（現在: ${JSON.stringify(it[k])}）`);
      if ('rest_seconds' in it && !(isNum(it.rest_seconds) && it.rest_seconds >= 0)) e.push(`${p}: rest_seconds は0以上の数値にしてください`);
      if ('beat_seconds' in it && !(isNum(it.beat_seconds) && it.beat_seconds > 0)) e.push(`${p}: beat_seconds は0より大きい数値にしてください`);
      if ('met' in it && !(isNum(it.met) && it.met >= 1 && it.met <= 20)) e.push(`${p}: met（運動の強さ）は1〜20の数値にしてください`);
      if ('anim_down_ratio' in it && !(isNum(it.anim_down_ratio) && it.anim_down_ratio > 0 && it.anim_down_ratio < 1)) e.push(`${p}: anim_down_ratio は0〜1の間（両端を除く）にしてください`);
      if ('anim_offset' in it && !(isNum(it.anim_offset) && it.anim_offset >= 0 && it.anim_offset < 1)) e.push(`${p}: anim_offset は0以上1未満にしてください`);
      if ('rest_pose' in it && !ENUMS.rest_pose.includes(it.rest_pose)) e.push(`${p}: rest_pose は "start"（開始姿勢のまま休む）か "idle" にしてください`);
      if ('camera' in it && !ENUMS.camera.includes(it.camera)) e.push(`${p}: camera は "front" "diag" "side" "bust"（"close" も可）のどれかにしてください`);
      if ('ring' in it && !ENUMS.ring.includes(it.ring)) e.push(`${p}: ring は "push"（押しこみ）か "pull"（引っぱり）にしてください`);
      if ('sensor_signal' in it && !ENUMS.sensor_signal.includes(it.sensor_signal)) e.push(`${p}: sensor_signal は "tilt" か "accel" にしてください`);
      if ('mirror' in it && ![true, false, 'alternate'].includes(it.mirror)) e.push(`${p}: mirror は true（左右反転） false "alternate"（セットごとに左右交互）のどれかにしてください`);
      if ('count_mode' in it && !ENUMS.count_mode.includes(it.count_mode)) e.push(`${p}: count_mode は "beats"（拍ごと） "reps"（回数ごと） "none" のどれかにしてください`);
      if ('phase_labels' in it && !(Array.isArray(it.phase_labels) && it.phase_labels.length === 2 && it.phase_labels.every((s) => typeof s === 'string')))
        e.push(`${p}: phase_labels は ["下ろす","上げる"] のような2要素の文字列配列にしてください`);
    });
    return e;
  }

  /** JSON文字列を解析・検証する。
   *  成功：{ ok: true, menu }
   *  文法エラー：{ ok: false, kind: 'syntax', message, line, col, snippet: [{ n, text, here }] }
   *  内容エラー：{ ok: false, kind: 'content', errors: [...] } */
  /** JSON の書き間違いの場所（何文字目か。0 始まり）を探す。正しい JSON なら -1。途中で終わっていれば、文章の長さ。
   *  JSON.parse のエラー文は、実行環境や間違いの種類によって場所が入らない（先頭のコメント・'文字'・True・NaN・.5・全角の数字など）ので、自分で数える */
  const NUM = /-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/y;
  function jsonErrorAt(t) {
    t = String(t);
    const n = t.length;
    let i = 0;
    const ws = () => { while (i < n && (t[i] === ' ' || t[i] === '\t' || t[i] === '\n' || t[i] === '\r')) i++; };
    const fail = (at) => { throw { at: Math.min(at, n) }; };
    const str = () => {
      i++;                                               // 開きの "
      for (;;) {
        if (i >= n) fail(n);
        const c = t[i];
        if (c === '"') { i++; return; }
        if (c === '\\') {
          const e = t[i + 1];
          if (e === 'u') { if (!/^[0-9a-fA-F]{4}$/.test(t.slice(i + 2, i + 6))) fail(i); i += 6; }
          else if (e && '"\\/bfnrt'.includes(e)) i += 2;
          else fail(i);
        } else if (c < ' ') fail(i);                      // 改行などは、文字列の中にそのまま書けない（" の閉じ忘れは、ここで見つかる）
        else i++;
      }
    };
    const lit = (w) => { if (t.startsWith(w, i)) i += w.length; else fail(i); };
    const val = () => {
      ws(); if (i >= n) fail(n);
      const c = t[i];
      if (c === '{') {
        i++; ws();
        if (t[i] === '}') { i++; return; }
        for (;;) {
          ws(); if (t[i] !== '"') fail(i);
          str(); ws(); if (t[i] !== ':') fail(i);
          i++; val(); ws();
          if (t[i] === ',') { i++; continue; }
          if (t[i] === '}') { i++; return; }
          fail(i);
        }
      }
      if (c === '[') {
        i++; ws();
        if (t[i] === ']') { i++; return; }
        for (;;) { val(); ws(); if (t[i] === ',') { i++; continue; } if (t[i] === ']') { i++; return; } fail(i); }
      }
      if (c === '"') return str();
      if (c === '-' || (c >= '0' && c <= '9')) { NUM.lastIndex = i; const m = NUM.exec(t); if (!m) fail(i); i += m[0].length; return; }
      if (c === 't') return lit('true');
      if (c === 'f') return lit('false');
      if (c === 'n') return lit('null');
      fail(i);
    };
    try { val(); ws(); if (i < n) fail(i); return -1; }
    catch (e) { if (e && typeof e.at === 'number') return e.at; throw e; }
  }
  /** 書き間違いの場所（jsonErrorAt の結果）から、よくある原因をひとこと（当てはまるものが無ければ ''） */
  function jsonHint(t, at) {
    t = String(t);
    if (at < 0) return '';
    if (!t.trim()) return '中身が空です';
    if (at >= t.length) return '途中で終わっています（閉じる } や ] か、" が足りません）';
    const c = t[at], prev = (/(\S)\s*$/.exec(t.slice(0, at)) || [])[1] || '';
    if ((c === '}' || c === ']') && prev === ',') return '最後の項目のあとに「,」は書けません（その「,」を消してください）';
    if (c === "'") return "文字は \" で囲みます（' は使えません）";
    if (c === '/' || c === '#') return 'JSON にはコメントを書けません（その行を消してください）';
    if (c === '\n' || c === '\r') return '" の閉じ忘れのようです（文字の終わりにも " が要ります）';
    if (/[^\x00-\x7f]/.test(c)) return '全角の文字が混ざっています（数字・記号・空白は半角で書きます。文字は " で囲みます）';
    if (c === '.' || c === '+') return '数は 0.5 のように書きます（.5 や +1 とは書けません）';
    if (/^(True|False|None|NaN|Infinity|undefined|TRUE|FALSE|NULL)/.test(t.slice(at, at + 9))) return 'true・false・null は小文字で書きます（NaN・Infinity・undefined は使えません）';
    if (c === '"' || c === '{' || c === '[' || /[\w-]/.test(c)) {
      if (prev === '"' && /[A-Za-z_]/.test(c)) return '" の閉じ忘れか、前の項目との間の「,」が足りないようです';
      if (prev === '"' || prev === '}' || prev === ']' || /[\w.]/.test(prev)) return '前の項目との間に「,」（名前と値の間なら「:」）が要ります';
      if (/[A-Za-z_]/.test(c) && (prev === '{' || prev === ',')) return '項目の名前は " で囲みます';
    }
    return '';
  }
  function parse(text) {
    text = String(text).replace(/^﻿/, '');
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (err) {
      let line = null, col = null, hint = '';
      // 場所：まず自分で数える。数えられなければ（入れ子が深すぎるなど）、エラー文に入っている場所を使う
      let at = -1;
      try { at = jsonErrorAt(text); } catch { at = -1; }
      const m1 = /line (\d+) column (\d+)/.exec(err.message);
      const m2 = /position (\d+)/.exec(err.message);
      if (at < 0 && m2) at = Math.min(+m2[1], text.length);
      if (at >= 0) {
        const before = text.slice(0, at).split('\n');
        line = before.length; col = before[before.length - 1].length + 1;
        hint = jsonHint(text, at);
      } else if (m1) { line = +m1[1]; col = +m1[2]; }
      let snippet = [];
      if (line) {
        const lines = text.split('\n');
        const from = Math.max(0, line - 3), to = Math.min(lines.length, line + 2);
        snippet = lines.slice(from, to).map((t, i) => ({ n: from + i + 1, text: t, here: from + i + 1 === line }));
      }
      return { ok: false, kind: 'syntax', message: err.message, line, col, snippet, hint };
    }
    const errors = validate(obj);
    if (errors.length) return { ok: false, kind: 'content', errors };
    return { ok: true, menu: obj };
  }

  /** 種目に既定値を補った写しを返す（元のオブジェクトは変えない） */
  function withDefaults(item) {
    return { ...DEFAULTS.item, ...item };
  }

  /** 身ぶり（待機・手を振る・グータッチ・ばんざい）のモーションのパス。メニューの指定 → 既定の順 */
  function gesturePaths(menu) {
    const g = { ...DEFAULTS.menu.gestures, ...((menu && menu.gestures) || {}) };
    if (menu && menu.idle_animation) g.idle = menu.idle_animation;
    return g;
  }

  /* ---------- メニュー編集用（画面の作りには依存しない） ---------- */
  const clone = (v) => JSON.parse(JSON.stringify(v));
  /** モーションの一覧（motions/catalog.json）の 1 件から、種目の初期値を作る。有酸素は時間で、筋トレは回数で指定する */
  const MOTION_KEYS = ['met', 'phase_labels', 'mirror', 'ring', 'sensor_signal', 'camera', 'rest_pose', 'anim_offset', 'anim_down_ratio', 'beat_seconds', 'count_mode'];
  function itemFromMotion(entry, dir, menu) {
    const cardio = entry.kind === 'cardio';
    const it = { exercise: entry.name || entry.file, animation: (dir == null ? 'motions/' : dir) + entry.file, sets: cardio ? 1 : 2 };
    if (cardio) it.duration_seconds = 30; else it.reps = 10;
    it.tempo_down = entry.tempo_down || 2; it.tempo_up = entry.tempo_up || 2;
    it.rest_seconds = cardio ? 15 : 30;
    for (const k of MOTION_KEYS) if (entry[k] != null) it[k] = clone(entry[k]);
    // 有酸素の 1 拍は、BGM があればその 1 拍に合わせる（メニュー全体がもう BGM の拍で動いているなら、種目には書かない）
    if (cardio && menu && menu.bgm_bpm) {
      if (menu.beat_seconds) it.beat_seconds = Math.round(60 / menu.bgm_bpm * 10000) / 10000; else delete it.beat_seconds;
    }
    return it;
  }
  /** 種目のモーションを差し替える：モーションに付いて回る項目（強さ・ラベル・左右・カメラなど）は新しいモーションのものにし、
   *  回数・セット・テンポ・休憩は今のまま。種目名は、前のモーションの名前のままだったときだけ新しい名前にする */
  function swapMotion(item, entry, prevEntry, dir, menu) {
    const fresh = itemFromMotion(entry, dir, menu), out = clone(item);
    for (const k of MOTION_KEYS) delete out[k];
    for (const k of MOTION_KEYS) if (fresh[k] != null) out[k] = fresh[k];
    out.animation = fresh.animation;
    if (!out.exercise || (prevEntry && out.exercise === prevEntry.name)) out.exercise = fresh.exercise;
    return out;
  }
  /** 並べ替え：from 番目を to 番目へ動かした新しい配列を返す */
  function moveItem(items, from, to) {
    const a = items.slice();
    if (from < 0 || from >= a.length) return a;
    to = Math.max(0, Math.min(a.length - 1, to));
    a.splice(to, 0, a.splice(from, 1)[0]);
    return a;
  }
  /** 保存用に整えた写しを返す：空の項目（''・null）を落とし、回数と秒数はどちらか片方だけにする。知らない項目はそのまま残す */
  function tidy(menu) {
    const m = clone(menu);
    const drop = (o) => { for (const k of Object.keys(o)) if (o[k] === '' || o[k] === null || o[k] === undefined) delete o[k]; };
    drop(m);
    if (m.gestures && typeof m.gestures === 'object') { drop(m.gestures); if (!Object.keys(m.gestures).length) delete m.gestures; }
    m.items = (Array.isArray(m.items) ? m.items : []).map((it) => {
      drop(it);
      if (it.mirror === false) delete it.mirror;
      if ('duration_seconds' in it && 'reps' in it) delete it[it.duration_seconds > 0 && !(it.reps > 0) ? 'reps' : 'duration_seconds'];
      if (Array.isArray(it.phase_labels) && it.phase_labels.every((x) => !x)) delete it.phase_labels;
      return it;
    });
    return m;
  }
  /** 新しく作るときのひな形 */
  function blank(name) {
    return { menu_name: name || '新しいメニュー', common_voice_dir: 'voice/common/', transition_seconds: 15, items: [] };
  }

  TC.menu = { DEFAULTS, ENUMS, validate, parse, jsonErrorAt, jsonHint, withDefaults, gesturePaths, itemFromMotion, swapMotion, moveItem, tidy, blank };
})(typeof window !== 'undefined' ? window : globalThis);
