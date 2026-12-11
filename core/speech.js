/* トレーナーさん core：音声合成サーバー（OpenAI 互換の /v1/audio/speech。Irodori-TTS-Server）へ送る内容の組み立てと、返事の読み取り
 * エンジン非依存（DOM・Web Audio・通信を使わない）。Unity へは C# でそのまま書き直せる。
 *
 * Irodori-TTS-Server（https://github.com/Aratako/Irodori-TTS-Server）の決まり：
 *   GET  {接続先}/health            … 状態（認証なし）。runtime.loaded / runtime.loading、model.hf_checkpoint
 *   GET  {接続先}/v1/models         … 使えるモデルの名前（既定 irodori-tts）
 *   GET  {接続先}/v1/audio/voices   … 声の一覧（voices フォルダに置いた参照音声。「none」は参照音声なし）
 *   POST {接続先}/v1/audio/speech   … { model, input, voice, response_format, speed, irodori: { … } } → 音声そのもの
 *   失敗は { error: { message, type } }
 * サーバーの世代で、話し方の指定のしかたが違う：
 *   v5（2026-12 以降）… irodori.voice_caption（どんな声か。参照音声なしのときだけ）と irodori.style_caption（どんな話し方か）。irodori.caption は断られる（400）
 *   それより前       … irodori.caption（声と話し方をまとめて書く）。知らない項目は無視される */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  const DEFAULT_URL = 'http://127.0.0.1:8088';
  const DEFAULT_MODEL = 'irodori-tts';
  const NO_REF = ['none', 'no_ref', 'no-ref', 'null', 'text-only'];        // 参照音声なしを表す声の名前
  const str = (v) => (v == null ? '' : String(v)).trim();
  const trimUrl = (b) => str(b).replace(/\/+$/, '').replace(/\/v1$/i, '');  // 末尾の / と /v1 は付けても付けなくてもよい
  const isNoRef = (voice) => NO_REF.includes(str(voice).toLowerCase());

  /** 設定を整える。cfg: { url, key, model, voice, voiceCaption, style, tag, seed, gen }
   *  gen：サーバーの世代 'v5' | 'legacy' | null（まだ分からない。v5 として送る） */
  function config(cfg) {
    cfg = cfg || {};
    const seed = Math.round(Number(cfg.seed));
    return {
      url: trimUrl(cfg.url) || DEFAULT_URL, key: str(cfg.key), model: str(cfg.model) || DEFAULT_MODEL, voice: str(cfg.voice),
      voiceCaption: str(cfg.voiceCaption), style: str(cfg.style), tag: str(cfg.tag),
      seed: Number.isFinite(seed) && seed >= 0 ? seed : 1, gen: cfg.gen === 'legacy' ? 'legacy' : cfg.gen === 'v5' ? 'v5' : null,
    };
  }
  /** 読ませる文章：先頭にタグ（[cheerful] など。v5 用）を付ける */
  function inputText(cfg, text) {
    const t = str(text), tag = str(cfg.tag);
    return tag && t ? tag + t : t;
  }
  /** /v1/audio/speech に送る内容。speed は話す速さ（1 が標準。0.25〜4）。
   *  ・声の説明（voice_caption）は、参照音声なし（none）のときだけ送る（v5 は、参照音声と一緒には使えない）
   *  ・seed を決めておくと、同じ文章は毎回同じ声の出方になる
   *  ・世代が legacy のときは、声の説明と話し方をつなげて caption で送る（v5 用の項目も付けておく。古いサーバーは無視する） */
  function speechBody(cfg, text, speed) {
    cfg = config(cfg);
    const noRef = isNoRef(cfg.voice), opt = { seed: cfg.seed };
    const voiceCaption = noRef ? cfg.voiceCaption : '';
    if (voiceCaption) opt.voice_caption = voiceCaption;
    if (cfg.style) opt.style_caption = cfg.style;
    if (cfg.gen === 'legacy') { const c = [voiceCaption, cfg.style].filter(Boolean).join(' '); if (c) opt.caption = c; }
    const body = { model: cfg.model, input: inputText(cfg, text), response_format: 'wav', irodori: opt };
    if (cfg.voice) body.voice = cfg.voice;
    const sp = Number(speed);
    if (Number.isFinite(sp) && sp > 0 && Math.abs(sp - 1) > 1e-6) body.speed = Math.min(4, Math.max(0.25, sp));
    return body;
  }
  /** 世代を調べるための問い合わせ：わざと使えない形式（response_format）を付けて送る。音声は作られず、すぐに 400 が返る。
   *  v5 は caption を先に調べるので「caption is not supported」、それより前は「response_format」の誤りが返る */
  function probeBody(cfg) {
    cfg = config(cfg);
    return { model: cfg.model, input: 'テスト', voice: cfg.voice || 'none', response_format: 'trainer-probe', irodori: { caption: 'test' } };
  }
  const captionRejected = (message) => /caption/i.test(str(message)) && /not supported|v5|voice_caption|style_caption/i.test(str(message));
  /** probeBody への返事から世代を決める。分からなければ null */
  function generationFromProbe(status, message) {
    if (status === 400 || status === 422) {
      if (captionRejected(message)) return 'v5';
      if (/response_format|format/i.test(str(message))) return 'legacy';
    }
    return null;
  }
  /** 合成の失敗が「caption は使えない」だったか（世代を legacy と思って送ったら v5 だった。v5 として送り直す） */
  const shouldRetryAsV5 = (status, message) => (status === 400 || status === 422) && captionRejected(message);

  /** 失敗の返事（{ error: { message } } や { detail }）から、文章を取り出す */
  function errorMessage(json) {
    if (!json || typeof json !== 'object') return '';
    if (json.error && typeof json.error === 'object') return str(json.error.message);
    if (typeof json.error === 'string') return json.error;
    if (typeof json.detail === 'string') return json.detail;
    return '';
  }
  /** 利用者に見せる失敗の説明 */
  function errorText(status, message) {
    const m = str(message), tail = m ? `（${m.slice(0, 200)}）` : '';
    if (status === 401 || status === 403) return 'APIキーが合っていません。サーバーの IRODORI_API_KEY と同じものを入れてください';
    if (status === 404) return 'この接続先には音声合成の窓口（/v1/audio/speech）がありません。URL を確かめてください';
    if (status === 503) return `サーバーがまだ準備中か、混んでいます。少し待ってからもう一度試してください${tail}`;
    if (/No voice was provided|IRODORI_DEFAULT_VOICE/i.test(m)) return '声が選ばれていません。「接続して声を取得」を押して、声を選んでください';
    if (/Unsupported model/i.test(m)) return `モデルの名前が合っていません${tail}`;
    if (status === 400 || status === 422) return `サーバーに断られました${tail}`;
    return `サーバーがエラーを返しました（${status}）${tail}`;
  }

  /** 声の一覧の返事 → [{ id, label, noRef }]。参照音声なし（none）が無ければ足す */
  function voices(json) {
    const out = [], seen = new Set();
    const list = json && Array.isArray(json.data) ? json.data : Array.isArray(json) ? json : json && Array.isArray(json.voices) ? json.voices : [];
    for (const v of list) {
      const id = str(typeof v === 'string' ? v : v && (v.id != null ? v.id : v.voice_id != null ? v.voice_id : v.name));
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const noRef = isNoRef(id) || !!(v && v.no_ref);
      out.push({ id, noRef, label: noRef ? `${id}（参照音声なし。声の説明から作る）` : id });
    }
    out.sort((a, b) => (a.noRef === b.noRef ? a.id.localeCompare(b.id) : a.noRef ? 1 : -1));       // 参照音声のある声を先に
    if (!out.some((v) => v.noRef)) out.push({ id: 'none', noRef: true, label: 'none（参照音声なし。声の説明から作る）' });
    return out;
  }
  /** モデルの一覧の返事 → 最初のモデルの名前（無ければ既定） */
  function modelId(json) {
    const d = json && Array.isArray(json.data) ? json.data : [];
    return (d[0] && str(d[0].id)) || DEFAULT_MODEL;
  }
  /** /health の返事 → { ok, loaded, loading, checkpoint } */
  function health(json) {
    const m = (json && json.model) || {}, r = (json && json.runtime) || {};
    return { ok: !!json && json.status === 'ok', loaded: !!r.loaded, loading: !!r.loading, checkpoint: str(m.hf_checkpoint || r.checkpoint) };
  }

  /** 作った音声を使い回すための鍵：接続先・モデル・声・説明・話し方・タグ・seed・速さ・文章が同じなら、同じ音声 */
  function cacheKey(cfg, text, speed) {
    cfg = config(cfg);
    const sp = Number.isFinite(Number(speed)) && Number(speed) > 0 ? Math.round(Number(speed) * 100) / 100 : 1;
    return JSON.stringify([cfg.url, cfg.model, cfg.voice, isNoRef(cfg.voice) ? cfg.voiceCaption : '', cfg.style, cfg.tag, cfg.seed, sp, str(text)]);
  }

  /** 音声の前後の無音を除く範囲を求める。channels：チャンネルごとの波形（Float32Array の並び）、rate：サンプリング周波数。
   *  戻り値 { start, end }（サンプルの番号。end は含まない）。全部が無音なら { start: 0, end: 全長 }
   *
   *  合成した声は、頭に 0.1〜0.35 秒・うしろにも同じくらいの無音が付く（本物の Irodori-TTS で測った値）。
   *  そのままだと、拍に合わせたカウントが遅れて聞こえる。
   *
   *  声とみなす大きさ：いちばん大きい音の 0.4% を超えるところ。前に 0.012 秒・後ろに 0.08 秒の余白を残す。
   *  ・低くしてあるのは、日本語の語尾の無声音（「ろく」の「く」、「です」の「す」）や語頭の弱い子音（「はち」の「は」）が、
   *    いちばん大きい音の 1% にも届かないことがあるため（3% で切ると「ろく」が「ろ」になる）
   *  ・ただし、無音のはずの部分に雑音が乗っている音声（雑音ごと写した声など）では、低いままだと何も切れない。
   *    そこで、雑音の大きさの 4 倍までは引き上げる。引き上げるのは 3% まで。前と後ろは別々に決める
   *  ・雑音の大きさ：端から 0.1 秒の中を 0.005 秒ずつに区切り、いちばん静かな区切りの大きさ。
   *    （端の無音が 0.01 秒しか無い音声でも、声を雑音と取り違えないように、端そのものではなく「いちばん静かなところ」を見る） */
  const TRIM = { low: 0.004, high: 0.03, noise: 4, edge: 0.1, frame: 0.005, quiet: 0.004, pre: 0.012, post: 0.08 };
  function trimRange(channels, rate) {
    const n = channels && channels.length ? channels[0].length : 0;
    const loudest = (from, to) => { let v = 0; for (const ch of channels || []) for (let i = Math.max(0, from); i < to && i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > v) v = a; } return v; };
    const peak = loudest(0, n);
    if (!(peak > TRIM.quiet)) return { start: 0, end: n };          // 全体が無音
    const w = Math.max(1, Math.round(TRIM.frame * rate)), k = Math.max(1, Math.min(Math.round(TRIM.edge / TRIM.frame), Math.floor(n / w)));
    const quietest = (at) => { let v = Infinity; for (let i = 0; i < k; i++) v = Math.min(v, loudest(at(i), at(i) + w)); return v; };      // 端から k 区切りの中で、いちばん静かな区切り
    const level = (noise) => Math.min(peak * TRIM.high, Math.max(peak * TRIM.low, noise * TRIM.noise));
    const thHead = level(quietest((i) => i * w)), thTail = level(quietest((i) => n - (i + 1) * w));
    let first = n, last = -1;
    for (const ch of channels) {
      for (let i = 0; i < first && i < ch.length; i++) if (Math.abs(ch[i]) > thHead) { first = i; break; }
      for (let i = ch.length - 1; i > last; i--) if (Math.abs(ch[i]) > thTail) { last = i; break; }
    }
    if (last < first) return { start: 0, end: n };
    return { start: Math.max(0, first - Math.round(TRIM.pre * rate)), end: Math.min(n, last + 1 + Math.round(TRIM.post * rate)) };
  }

  TC.speech = { DEFAULT_URL, DEFAULT_MODEL, NO_REF, isNoRef, trimUrl, config, inputText, speechBody, probeBody, generationFromProbe, shouldRetryAsV5,
    errorMessage, errorText, voices, modelId, health, cacheKey, trimRange, TRIM };
})(typeof window !== 'undefined' ? window : globalThis);
