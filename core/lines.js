/* トレーナーさん core：セリフ（字幕・読み上げ・音声ファイル生成の元になる文章）
 * 台本ファイル（voice/script.json）は「音声ファイルのパス（拡張子なし）→ 文章」の対応表。
 * 例: { "voice/common/ready": "いきますよー、せーのっ", "voice/squat/intro": "スクワットです。…" }
 * 値を配列にすると、その中からランダムに選ぶ（cheer など）。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** 台本にも無いときの既定のセリフ */
  const DEFAULT = {
    hello: 'こんにちは！今日も一緒にがんばりましょう。',
    menu_start: 'よろしくお願いします！無理せず、自分のペースでいきましょう。',
    ready: 'いきますよー、せーのっ',
    last: 'ラスト！',
    cheer: ['いい調子です！', 'その調子、がんばって！', 'ナイスです！', 'すごい、ちゃんとできてます！'],
    rest: '少し休みましょう。深呼吸して。',
    finish: 'おつかれさまでした！',
    next: '次の種目にいきましょう。',
    fist_bump: 'おつかれさま！最後にグータッチ！',
    bump_done: 'ナイスファイト！',
    menu_finish: '全部終わりました！今日もよくがんばりましたね。',
    pause: 'ひとやすみですね。',
    resume: '再開しますよ。',
    skip: '次にいきましょう。',
  };

  const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\.\//, '');

  /** セグメント name のセリフの候補（文章の配列）。dirs は探すフォルダ（種目 → 共通の順。メニューJSONからの相対パス）。
   *  台本の "フォルダ/name"（文字列か配列）と "フォルダ/name_1"… を集め、最初に見つかったフォルダのものを返す。
   *  台本に無ければ inline（種目に直接書いた文章）→ 既定のセリフ。何も無ければ空の配列 */
  function variants(script, dirs, name, inline) {
    for (const d of dirs || []) {
      const out = [], base = `${norm(d)}/${name}`;
      const v = script && script[base];
      if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) out.push(...v);
      for (let n = 1; n <= 20; n++) { const w = script && script[`${base}_${n}`]; if (typeof w === 'string') out.push(w); }
      if (out.length) return out;
    }
    if (inline) return [inline];
    const dflt = DEFAULT[name];
    return dflt == null ? [] : Array.isArray(dflt) ? dflt.slice() : [dflt];
  }
  /** 音声ファイル（拡張子なしのパス）に対応する字幕。台本に無ければ null */
  function textFor(script, pathNoExt) {
    const v = script && script[norm(pathNoExt)];
    return typeof v === 'string' ? v : Array.isArray(v) && v.length ? v[0] : null;
  }
  /** 配列ならランダムに1つ */
  function pick(v, rand = Math.random) {
    if (Array.isArray(v)) return v.length ? v[Math.floor(rand() * v.length)] : null;
    return v ?? null;
  }
  const SMALL_KANA = 'ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ';
  const COMMAS = '、，,', STOPS = '。．！？!?';
  /** 文章のモーラ（拍）のおおよその数。かな1文字＝1（小さい「ゃゅょ」などは前の字と合わせて1）、漢字・英数字＝1文字2 として数える */
  function morae(text) {
    let n = 0;
    for (const ch of String(text || '')) {
      if (SMALL_KANA.includes(ch)) continue;
      const c = ch.codePointAt(0);
      if ((c >= 0x3041 && c <= 0x3096) || (c >= 0x30a1 && c <= 0x30fa) || ch === 'ー') n += 1;
      else if ((c >= 0x4e00 && c <= 0x9fff) || /[0-9A-Za-z０-９Ａ-Ｚａ-ｚ]/.test(ch)) n += 2;
    }
    return n;
  }
  /** 読み上げたときの声の長さの見積もり（秒。話し始めてから声が終わるまで。字幕を出す時間・BGM を下げる時間に使う）。
   *  モーラ数と、句読点で入る間（ま）から計算する。係数は Windows の読み上げ（Microsoft Ayumi、速さ 1.1〜1.4）の実測に合わせた値で、
   *  ほかの日本語音声でも ±1割ほどに収まる。読み上げエンジンは声のあとに 0.7 秒ほど無音を足すので、「読み上げ終了」の通知はその分だけ遅い */
  function estimateSeconds(text, rate = 1) {
    const s = String(text || '').trim();
    let commas = 0, stops = 0, prev = '';
    for (const ch of s) {
      const kind = COMMAS.includes(ch) ? 'c' : STOPS.includes(ch) ? 's' : '';
      if (kind === 'c' && prev !== 'c') commas++;
      if (kind === 's' && prev !== 's') stops++;
      prev = kind;
    }
    if (prev === 's') stops--;                       // 文末の句点のあとの間は数えない
    return 0.25 + (0.14 * morae(s) + 0.7 * commas + 1.25 * Math.max(0, stops)) / (rate > 0 ? rate : 1);
  }

  const ONES = ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];
  const BEAT = ['', 'いち', 'に', 'さん', 'し', 'ご', 'ろく', 'なな', 'はち', 'きゅう', 'じゅう'];
  /** 数の読み（1〜99）。拍を数えるときは「し」、回数を数えるときは「よん」 */
  function countWord(n, forBeat) {
    n = Math.round(n);
    if (n < 1 || n > 99) return String(n);
    if (forBeat && n <= 10) return BEAT[n];
    const t = Math.floor(n / 10), o = n % 10;
    return (t === 0 ? '' : (t === 1 ? '' : ONES[t]) + 'じゅう') + ONES[o];
  }

  /** カウントの読み上げ方。beats=拍ごと、reps=回数ごと、none=読み上げない（ビープのみ） */
  function countMode(item, beatSeconds, repDur) {
    if (item.count_mode) return item.count_mode;
    if (beatSeconds >= 0.75) return 'beats';
    if (repDur >= 0.9) return 'reps';
    return 'none';
  }

  /** 台本の検査：{ "パス": "文章" | ["文章", …] } */
  function validateScript(s) {
    if (typeof s !== 'object' || s === null || Array.isArray(s)) return ['台本は { "パス": "文章" } の形にしてください'];
    const e = [];
    for (const k in s) {
      const v = s[k];
      if (k === '$schema') { if (typeof v !== 'string') e.push('$schema: 文字列にしてください'); continue; }
      if (Array.isArray(v) && !v.length) e.push(`${k}: 文章の配列が空です（1 つ以上書いてください）`);        // schema/script.schema.json の minItems: 1 と同じ
      else if (!(typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string')))) e.push(`${k}: 文章（文字列）か文章の配列にしてください`);
    }
    return e;
  }
  /** 台本から、書き間違いのある項目だけを外したものを作る。戻り値 { script, errors }（errors は validateScript と同じ文面）。
   *  1 か所の書き間違いで、台本ぜんぶ（字幕・読み上げ）が使えなくなるのを避ける。台本の形そのものが違えば script は空 */
  function cleanScript(s) {
    const errors = validateScript(s), script = {};
    if (typeof s !== 'object' || s === null || Array.isArray(s)) return { script, errors };
    for (const k in s) {
      const v = s[k];
      if (k === '$schema') continue;
      if (typeof v === 'string' || (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string'))) script[k] = v;
    }
    return { script, errors };
  }

  TC.lines = { DEFAULT, variants, textFor, pick, morae, estimateSeconds, countWord, countMode, validateScript, cleanScript };
})(typeof window !== 'undefined' ? window : globalThis);
