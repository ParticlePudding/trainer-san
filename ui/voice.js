/* トレーナーさん ui：音声ファイルが無いセリフの読み上げ
 *  ・ブラウザの読み上げ（Web Speech API）。既定では PC に入っている音声（localService）だけを使い、文章を外部に送らない
 *  ・VOICEVOX 互換エンジン（VOICEVOX / AivisSpeech など。自分のPCで動く HTTP サーバー）。合成した音声は通常の音声ファイルと同じ扱いで再生できる
 *  ・Irodori-TTS-Server（OpenAI 互換の音声合成サーバー。自分のPCで動かす）。合成に時間がかかるので、作った音声はこのブラウザに保存して使い回す */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const synth = root.speechSynthesis || null;
  let cached = [];
  const ANDROID = /Android/i.test(root.navigator ? root.navigator.userAgent : '');
  const live = new Set();   // 話している読み上げ（Android の Chrome は、参照が無いと途中で捨てて終了の通知が来ないことがある）
  let lastInfo = '';        // 直前の読み上げの結果（「試す」で表示する）

  function refresh() { cached = synth ? synth.getVoices() : []; return cached; }
  if (synth) { refresh(); synth.addEventListener?.('voiceschanged', refresh); }

  /** 日本語の音声の一覧。localOnly なら PC 内の音声だけ（オンラインの音声は文章が外部に送られるため除く） */
  function voices(localOnly = true) {
    return (cached.length ? cached : refresh()).filter((v) => /^ja(-|_|$)/i.test(v.lang) && (!localOnly || v.localService));
  }
  let cur = null;          // いま声を出している読み上げ { t0, until, got }（口パク用）
  let briefOn = false;     // いまの読み上げが「打ち切ってよい短い言葉」（カウントなど）か
  let starts = 0, ends = 0; // 開始・終了の通知が来た回数（開始の通知が来ない音声への備え）
  const lagMs = new Map();  // 音声ごとの「話し始めてから声が出るまで」の実測（ミリ秒、直近5回分）
  const nowMs = () => (root.performance ? root.performance.now() : Date.now());
  const moraeOf = (s) => (root.TrainerCore && root.TrainerCore.lines && root.TrainerCore.lines.morae ? root.TrainerCore.lines.morae(s) : String(s).length);

  /** 読み上げる。終わったら（止められても）解決する Promise を返す。
   *  opt.interrupt = true … 前の読み上げを打ち切ってから話す（拍ごとのカウントなど、時刻どおりに出したい短い言葉）。
   *  読み上げは1つずつ順番に処理され、声のあとに 0.7 秒ほどの無音が付く。打ち切らずに 1 秒おきに話させると、
   *  前の言葉の無音が終わるのを待つ分だけ少しずつ遅れていく（Windows 11 で実測。打ち切れば遅れない） */
  function speak(text, opt = {}) {
    return new Promise((res) => {
      let done = false, tm = 0; let fin;
      const st = { t0: 0, until: 0, got: false };
      const tCall = nowMs();
      fin = (ok) => { if (!done) { done = true; clearTimeout(tm); if (cur === st) cur = null; if (ok) ends++; res(ok); } };
      try {
        if (!synth || !text) { fin(false); return; }
        const localOnly = opt.localOnly !== false;
        const list = voices(localOnly);
        const v = opt.noVoice ? null : list.find((x) => x.voiceURI === opt.voiceURI) || list[0];
        // 日本語の音声が一覧に無い端末（Android の Chrome は一覧を返さないことがある）：利用者が許したときだけ、端末の標準の読み上げに任せる
        if (!v && (localOnly || opt.noDefault)) { lastInfo = '日本語の音声がありません'; fin(false); return; }
        const u = new SpeechSynthesisUtterance(text);
        if (v) { u.voice = v; u.lang = String(v.lang).replace('_', '-'); } else u.lang = 'ja-JP';
        u.rate = opt.rate || 1; u.pitch = opt.pitch || 1; u.volume = Math.max(0, Math.min(1, opt.volume ?? 1));
        tm = setTimeout(() => fin(false), 20000);      // 終了の通知が来ない環境への備え
        u.onstart = () => { starts++; st.t0 = nowMs(); cur = st; };
        // 単語の境界の通知（Windows の音声は単語ごとに来る）。その単語を話している間だけ口を動かす
        u.onboundary = (e) => {
          if (e.name !== 'word') return;
          const w = String(text).substr(e.charIndex, e.charLength || 2);
          if (!st.got && fresh) {                    // 最初の単語：声が出るまでにかかった時間を覚える（待たされなかった読み上げだけ）
            const lag = nowMs() - tCall, list = lagMs.get(v.voiceURI) || [];
            if (lag > 20 && lag < 600) { list.push(lag); if (list.length > 5) list.shift(); lagMs.set(v.voiceURI, list); }
          }
          st.got = true; st.until = nowMs() + Math.max(180, 140 * moraeOf(w) / u.rate + 80);
        };
        live.add(u);
        const fin0 = fin;
        fin = (ok) => { live.delete(u); fin0(ok); };
        u.onend = () => { lastInfo = '話しました'; fin(true); };
        u.onerror = (e) => {
          const why = (e && e.error) || 'error';
          lastInfo = `エラー（${why}）`;
          // 選んだ音声が使えないとき：1 回だけ、音声を指定せずに（日本語の標準の声で）言い直す
          if (v && !localOnly && !opt.retried && /voice|language|synthesis/.test(why)) { live.delete(u); speak(text, { ...opt, noVoice: true, retried: true }).then(res); done = true; clearTimeout(tm); return; }
          fin(false);
        };
        // 短い言葉（カウント）の余韻は、次に話すものが何であっても打ち切る
        let cut = false;
        if ((opt.interrupt || briefOn) && (synth.speaking || synth.pending)) { synth.cancel(); cut = true; }
        const fresh = !!opt.interrupt || !(synth.speaking || synth.pending);     // 前の読み上げを待たずに話し始められるか
        briefOn = !!opt.interrupt;
        if (synth.paused) synth.resume();          // 止まったままの端末がある（Android）
        // Android の Chrome は、cancel() の直後に話させると、その言葉まで消えることがある。少し待ってから話す
        if (cut && ANDROID) setTimeout(() => { if (!done) synth.speak(u); }, 60); else synth.speak(u);
      } catch { fin(false); }                          // 読み上げの失敗で運動の進行を止めない
    });
  }
  /** 読み上げの状態（「試す」で表示する） */
  function diag() {
    const all = cached.length ? cached : refresh(), ja = all.filter((v) => /^ja(-|_|$)/i.test(v.lang));
    return { supported: !!synth, all: all.length, ja: ja.length, jaLocal: ja.filter((v) => v.localService).length, last: lastInfo };
  }
  function cancel() { cur = null; briefOn = false; try { synth && synth.cancel(); } catch {} }
  const speaking = () => !!(synth && synth.speaking);
  /** 口を動かすか（読み上げの声が出ている間だけ true）。文の間（ま）や、声のあとの無音では false。
   *  境界の通知が来ない音声では、読み上げ中ずっと true */
  function mouth() {
    if (!synth || !synth.speaking) return false;
    if (!cur) return starts === 0 && ends > 0;         // 開始の通知が一度も来ない音声：読み上げ中ずっと動かす
    const t = nowMs();
    return cur.got ? t < cur.until : t - cur.t0 > 100;
  }

  /* ---------- VOICEVOX 互換エンジン ---------- */
  const trim = (b) => String(b || '').trim().replace(/\/+$/, '');
  async function vvFetch(url, init, timeoutMs = 15000) {
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(url, { ...init, signal: ac.signal });
      if (!r.ok) throw new Error(`エンジンがエラーを返しました（${r.status}）`);
      return r;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('エンジンから応答がありません（時間切れ）');
      if (e instanceof TypeError) throw new Error('エンジンにつながりません。起動しているか、エンジンの設定で CORS（allow origin）が許可されているか確認してください');
      throw e;
    } finally { clearTimeout(tm); }
  }
  /** 話者の一覧：[{ id, label }] */
  async function vvSpeakers(base) {
    const list = await (await vvFetch(`${trim(base)}/speakers`)).json();
    const out = [];
    for (const sp of list) for (const st of sp.styles || []) out.push({ id: st.id, label: `${sp.name}（${st.name}）` });
    return out;
  }
  /** 文章 → WAV（ArrayBuffer）。speed は話す速さ（1.0 が標準） */
  async function vvSynth(base, speaker, text, speed = 1) {
    const b = trim(base), q = `speaker=${encodeURIComponent(speaker)}`;
    const query = await (await vvFetch(`${b}/audio_query?text=${encodeURIComponent(text)}&${q}`, { method: 'POST' })).json();
    query.speedScale = speed; query.prePhonemeLength = 0.02; query.postPhonemeLength = 0.05;
    const r = await vvFetch(`${b}/synthesis?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query) }, 30000);
    return r.arrayBuffer();
  }

  /** 話し始めてから声が出るまでの秒数（その音声での実測。まだ測れていなければ null）。カウントを拍に合わせるのに使う。
   *  直近5回のうち小さいほうから2番目（3回未満なら最小）を使う。音声を切り替えた直後などは一時的に長くかかるので、平均ではなく短いほうの値をとる */
  function lag(voiceURI) {
    const list = voices(), v = list.find((x) => x.voiceURI === voiceURI) || list[0];
    const ms = v ? lagMs.get(v.voiceURI) : null;
    if (!ms || !ms.length) return null;
    const sorted = [...ms].sort((a, b) => a - b);
    return sorted[sorted.length >= 3 ? 1 : 0] / 1000;
  }

  /* ---------- Irodori-TTS-Server（OpenAI 互換の /v1/audio/speech） ----------
   * 送る内容の組み立てと返事の読み取りは core/speech.js。ここは通信だけ。 */
  const SP = () => root.TrainerCore.speech;
  /** サーバーに問い合わせる。失敗は、利用者に見せる文章の Error（status・serverMessage 付き）にする */
  async function irFetch(cfg, path, init = {}, timeoutMs = 15000, signal = null, read = null) {
    const ac = new AbortController(), tm = setTimeout(() => ac.abort('timeout'), timeoutMs);
    const onAbort = () => ac.abort('cancel');
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    try {
      const headers = { ...(init.headers || {}) };
      if (cfg.key) headers.Authorization = `Bearer ${cfg.key}`;
      const r = await fetch(SP().trimUrl(cfg.url) + path, { ...init, headers, signal: ac.signal, cache: 'no-store' });
      if (!r.ok) {
        let msg = '';
        try { msg = SP().errorMessage(await r.json()); } catch {}
        const e = new Error(SP().errorText(r.status, msg)); e.status = r.status; e.serverMessage = msg;
        throw e;
      }
      return read ? await read(r) : r;          // read を渡すと、本文を読み終えるまで時間切れと中止が効く
    } catch (e) {
      if (e.name === 'AbortError' || ac.signal.aborted) {
        const c = new Error(signal && signal.aborted ? '中止しました' : 'サーバーから応答がありません（時間切れ）'); c.cancelled = !!(signal && signal.aborted); c.timeout = !c.cancelled;
        throw c;
      }
      if (e instanceof TypeError) throw new Error(root.location && root.location.protocol === 'file:'
        ? 'サーバーにつながりません。index.html を直接開いているときは、サーバーの .env に IRODORI_CORS_ORIGINS=["null"] と IRODORI_API_KEY が要ります（README の 6 章）。start_server.bat から開くと、その設定は要りません'
        : 'サーバーにつながりません。起動しているか、サーバーの .env に IRODORI_CORS_ORIGINS（このページからの接続の許可）を書いてあるか確かめてください');
      throw e;
    } finally { clearTimeout(tm); if (signal) signal.removeEventListener('abort', onAbort); }
  }
  /** つないで、状態・モデルの名前・声の一覧・サーバーの世代を調べる。戻り値 { health, model, voices, gen } */
  async function irConnect(cfg) {
    const S = SP();
    let health = { ok: false, loaded: false, loading: false, checkpoint: '' };
    try { health = S.health(await (await irFetch(cfg, '/health')).json()); } catch (e) { if (!e.status) throw e; }      // /health が無いだけなら先へ進む
    const model = S.modelId(await (await irFetch(cfg, '/v1/models')).json());
    const voices = S.voices(await (await irFetch(cfg, '/v1/audio/voices')).json());
    // 世代：わざと使えない形式で送って、返ってきた断り方で見分ける（音声は作られない）
    let gen = null;
    try {
      await irFetch({ ...cfg, model }, '/v1/audio/speech', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(S.probeBody({ ...cfg, model, voice: (voices.find((v) => !v.noRef) || voices[0]).id })) });
    } catch (e) { if (e.status) gen = S.generationFromProbe(e.status, e.serverMessage); }
    return { health, model, voices, gen };
  }
  /** 文章 → 音声（ArrayBuffer・WAV）。戻り値 { data, gen }（gen は、送り直しで分かったサーバーの世代。変わらなければ cfg のまま）。
   *  最初の 1 回は、サーバーがモデルを読み込むので数十秒〜数分かかることがある（timeoutMs の既定は 6 分） */
  async function irSynth(cfg, text, speed = 1, { signal = null, timeoutMs = 360000 } = {}) {
    const S = SP();
    const send = (c) => irFetch(c, '/v1/audio/speech', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(S.speechBody(c, text, speed)) }, timeoutMs, signal, (r) => r.arrayBuffer());
    try { return { data: await send(cfg), gen: cfg.gen || null }; }
    catch (e) {
      if (cfg.gen === 'legacy' && S.shouldRetryAsV5(e.status, e.serverMessage)) {       // 古い世代と思って送ったら v5 だった
        const c = { ...cfg, gen: 'v5' };
        return { data: await send(c), gen: 'v5' };
      }
      throw e;
    }
  }

  /* ---------- 作った音声の保存（このブラウザの中。IndexedDB） ----------
   * 合成に時間がかかるエンジン用。同じ声・同じ文章なら、次からは作り直さない。使えない環境では、保存しないだけ（null を返す） */
  const DB_NAME = 'trainer-san-tts', STORE = 'clips', MAX_CLIPS = 800;
  let dbP = null;
  let totals = null;          // { count, bytes }。最初に 1 回だけ全部を数え、あとは保存・削除のたびに足し引きする（数え直すと、音声の中身を全部読むことになる）
  function db() {
    if (dbP) return dbP;
    dbP = new Promise((res) => {
      try {
        const rq = root.indexedDB.open(DB_NAME, 1);
        rq.onupgradeneeded = () => { const st = rq.result.createObjectStore(STORE, { keyPath: 'key' }); st.createIndex('t', 't'); };
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => res(null); rq.onblocked = () => res(null);
      } catch { res(null); }
    });
    return dbP;
  }
  const done = (rq) => new Promise((res) => { rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); });
  async function clipGet(key) {
    const d = await db(); if (!d) return null;
    try { const v = await done(d.transaction(STORE).objectStore(STORE).get(key)); return v && v.data ? v.data : null; } catch { return null; }
  }
  async function clipPut(key, data, note = '') {
    const d = await db(); if (!d) return false;
    try {
      const st = d.transaction(STORE, 'readwrite').objectStore(STORE);
      const had = await done(st.getKey(key));
      await done(st.put({ key, data, t: Date.now(), bytes: data.byteLength, note: String(note).slice(0, 60) }));
      if (totals) { if (had === undefined || had === null) { totals.count++; totals.bytes += data.byteLength; } else totals = null; }      // 同じ鍵の入れ替えは、大きさの差が分からないので数え直す
      const n = await done(st.count());
      if (n > MAX_CLIPS) {          // 古いものから消す
        let over = n - MAX_CLIPS;
        await new Promise((res) => { const c = st.index('t').openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur || over-- <= 0) return res(); cur.delete(); cur.continue(); }; c.onerror = () => res(); });
        totals = null;
      }
      return true;
    } catch { return false; }
  }
  /** 1 本だけ消す（保存してあったものが、音声として読めなかったとき） */
  async function clipDelete(key) {
    const d = await db(); if (!d) return false;
    try { await done(d.transaction(STORE, 'readwrite').objectStore(STORE).delete(key)); totals = null; return true; } catch { return false; }
  }
  /** prefix を渡すと、鍵がそれで始まるもの（つくよみちゃんの声 'piper|' など）だけを数える。'!piper|' はそれ以外 */
  async function clipStats(prefix = '') {
    const d = await db(); if (!d) return null;
    if (prefix) {
      const neg = prefix[0] === '!', pre = neg ? prefix.slice(1) : prefix;
      try {
        let count = 0, bytes = 0;
        await new Promise((res) => { const c = d.transaction(STORE).objectStore(STORE).openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur) return res(); if (String(cur.key).startsWith(pre) !== neg) { count++; bytes += cur.value.bytes || 0; } cur.continue(); }; c.onerror = () => res(); });
        return { count, bytes };
      } catch { return null; }
    }
    if (totals) return { ...totals };
    try {
      let count = 0, bytes = 0;
      await new Promise((res) => { const c = d.transaction(STORE).objectStore(STORE).openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur) return res(); count++; bytes += cur.value.bytes || 0; cur.continue(); }; c.onerror = () => res(); });
      totals = { count, bytes };
      return { count, bytes };
    } catch { return null; }
  }
  async function clipClear(prefix = '') {
    const d = await db(); if (!d) return false;
    if (prefix) {
      const neg = prefix[0] === '!', pre = neg ? prefix.slice(1) : prefix;
      try {
        await new Promise((res) => { const c = d.transaction(STORE, 'readwrite').objectStore(STORE).openCursor(); c.onsuccess = () => { const cur = c.result; if (!cur) return res(); if (String(cur.key).startsWith(pre) !== neg) cur.delete(); cur.continue(); }; c.onerror = () => res(); });
        totals = null; return true;
      } catch { return false; }
    }
    try { await done(d.transaction(STORE, 'readwrite').objectStore(STORE).clear()); totals = { count: 0, bytes: 0 }; return true; } catch { return false; }
  }
  /** 前後の無音を除いた写しを作る（範囲の決め方は core/speech.js）。ほとんど変わらなければ元のまま返す */
  function trimSilence(ctx, buf) {
    const chs = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    const r = SP().trimRange(chs, buf.sampleRate), len = r.end - r.start;
    if (len <= 0 || (r.start === 0 && r.end === buf.length)) return buf;
    const out = ctx.createBuffer(buf.numberOfChannels, len, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(chs[c].subarray(r.start, r.end), c);
    return out;
  }


  /* ---------- ブラウザの中で声を作る（piper-plus。つくよみちゃんの声） ----------
   *  部品（onnxruntime-web・piper-plus・読みの辞書）と声のモデルは、このアプリと同じ場所（vendor/・tts/）から読む。
   *  ほかの場所とは通信しない。初回は合わせて 100MB ほど読みこむ（ブラウザが覚えておくので、2 回めからは速い） */
  const PIPER = {
    ort: 'vendor/ort/ort.wasm.bundle.min.mjs', ortDir: 'vendor/ort/',
    lib: 'vendor/piper-plus/src/index.js', g2p: 'vendor/piper-plus/dist/rust-wasm/piper_plus_wasm.js',
    model: 'tts/tsukuyomi/tsukuyomi-chan-6lang-fp16.onnx',
    credit: 'Piper Plus:つくよみちゃん', terms: 'https://huggingface.co/ayousanz/piper-plus-tsukuyomi-chan',
  };
  let piperP = null;
  const abs = (u) => new URL(u, root.location.href).href;
  /* 部品とモデルは、利用者が「声のモデルを読みこむ」を押したときだけダウンロードし、端末に保存する（Cache Storage）。
   * 保存したものは sw.js（サービスワーカー）が返すので、次からはネットに出ない */
  const VOICE_CACHE = 'trainer-san-voice-v1', VOICE_PREFIX = 'trainer-san-voice-', MANIFEST = 'vendor/voice-files.json';
  const canStore = () => root.location.protocol !== 'file:' && !!root.caches && !!root.isSecureContext;
  /** サービスワーカーを登録する（http(s) のときだけ） */
  function registerWorker() {
    if (!canStore() || !root.navigator.serviceWorker) return Promise.resolve(null);
    return root.navigator.serviceWorker.register('sw.js').catch(() => null);
  }
  /** 端末に保存してあるか */
  async function piperReady() {
    if (!canStore()) return false;
    try {
      const c = await caches.open(VOICE_CACHE);
      for (const u of [PIPER.model, PIPER.g2p.replace(/\.js$/, '_bg.wasm'), PIPER.ortDir + 'ort-wasm-simd-threaded.wasm']) if (!(await c.match(abs(u)))) return false;
      return true;
    } catch { return false; }
  }
  /** ダウンロードして保存する。onProgress(読んだバイト, 全体のバイト)。signal で中止できる */
  async function piperDownload(onProgress, signal) {
    if (!canStore()) throw new Error('この開き方では保存できません（https か http://localhost で開いてください）');
    const man = await (await fetch(abs(MANIFEST), { cache: 'no-store', signal })).json();
    const total = man.files.reduce((a, f) => a + f.bytes, 0);
    const c = await caches.open(VOICE_CACHE);
    let got = 0;
    for (const f of man.files) {
      const url = abs(f.path);
      const r = await fetch(url, { cache: 'no-store', signal });
      if (!r.ok) throw new Error(`${f.path} を読みこめませんでした（${r.status}）`);
      const reader = r.body.getReader(), parts = [];
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; try { onProgress && onProgress(got, total); } catch {} }
      const type = r.headers.get('Content-Type') || (/\.m?js$/.test(f.path) ? 'text/javascript' : /\.wasm$/.test(f.path) ? 'application/wasm' : /\.json$/.test(f.path) ? 'application/json' : 'application/octet-stream');
      await c.put(url, new Response(new Blob(parts, { type }), { headers: { 'Content-Type': type } }));
    }
    await registerWorker();
    return total;
  }
  /** 保存したものを消す */
  async function piperRemove() {
    piperP = null;
    if (!root.caches) return;
    for (const k of await caches.keys()) if (k.startsWith(VOICE_PREFIX)) await caches.delete(k);
  }
  /** 読みこむ（1 回だけ）。端末に保存していなければ、ダウンロードはしないで失敗する。onProgress(文章) */
  function piperLoad(onProgress) {
    if (!piperP) piperP = (async () => {
      if (root.location.protocol === 'file:') throw new Error('ファイルを直接開いたときは使えません（http://localhost などで開いてください）');
      if (!(await piperReady())) throw Object.assign(new Error('つくよみちゃんの声のモデルを、まだ読みこんでいません（⚙ 準備 → 声・字幕）'), { notReady: true });
      // 保存したものをサービスワーカーが返すように、このページを受け持つまで少し待つ
      const sw = root.navigator.serviceWorker;
      if (sw && !sw.controller) { await registerWorker(); await Promise.race([new Promise((r) => sw.addEventListener('controllerchange', r, { once: true })), new Promise((r) => setTimeout(r, 3000))]); }
      const say = (m) => { try { onProgress && onProgress(m); } catch {} };
      say('部品を読みこんでいます');
      const ort = await import(abs(PIPER.ort));
      ort.env.wasm.wasmPaths = abs(PIPER.ortDir);
      ort.env.wasm.numThreads = root.crossOriginIsolated ? Math.min(4, root.navigator.hardwareConcurrency || 1) : 1;
      const { PiperPlus } = await import(abs(PIPER.lib));
      const tts = await PiperPlus.initialize({
        model: abs(PIPER.model), ort, wasmG2pUrl: abs(PIPER.g2p), showModelNotice: false,
        onProgress: (e) => say(`${e && e.message ? e.message : ''} ${e && e.progress != null ? Math.round(e.progress * 100) + '%' : ''}`.trim()),
      });
      say('');
      return tts;
    })().catch((e) => { piperP = null; throw e; });
    return piperP;
  }
  /** 文章を声にする。{ samples: Float32Array, sampleRate } */
  async function piperSynth(text, { speed = 1, onProgress } = {}) {
    const tts = await piperLoad(onProgress);
    const r = await tts.synthesize(String(text), { language: 'ja', lengthScale: 1 / Math.max(0.5, Math.min(2, speed)) });
    return { samples: r.samples, sampleRate: r.sampleRate || 22050 };
  }
  /** モデルのファイルがこのサイトにあるか（大きさを調べるだけで、ダウンロードはしない） */
  async function piperAvailable() {
    if (root.location.protocol === 'file:') return false;
    try { const r = await fetch(abs(MANIFEST), { cache: 'no-store' }); if (!r.ok) return false; const m = await r.json(); return m.files.reduce((a, f) => a + f.bytes, 0); } catch { return false; }
  }
  /** Float32 の音声を WAV（16bit・1ch）のバイト列に */
  function toWav(samples, rate) {
    const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
    return buf;
  }

  UI.tts = { supported: !!synth, voices, diag, piperLoad, piperSynth, piperAvailable, piperReady, piperDownload, piperRemove, registerWorker, toWav, PIPER, speak, cancel, speaking, mouth, lag, vvSpeakers, vvSynth,
    irConnect, irSynth, clipGet, clipPut, clipDelete, clipStats, clipClear, trimSilence };
})(window);
