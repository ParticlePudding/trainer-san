/* トレーナーさん ui：Web カメラの映像から姿勢（体の 33 点）を取り出す
 * 映像はこの PC の中だけで処理する（保存・送信はしない）。深さや回数の計算は core/pose.js と core/sensor.js。
 *
 * 姿勢の検出には MediaPipe の Pose Landmarker（@mediapipe/tasks-vision）を使う。
 * ・ライブラリは 0.10.35 に固定している。1.0.0 以降は、利用状況を Google のサーバーへ送る仕組みが入ったため使わない
 *   （0.10.35 が通信するのは、プログラム（wasm）の読み込みだけ。確かめ方は docs/SPEC.md の「カメラ」）。
 * ・モデル（.task ファイル）は、このアプリ側で用意したものを渡す（ライブラリには取りに行かせない）。 */
(function () {
  'use strict';
  const UI = window.TrainerUI = window.TrainerUI || {};
  const LIB = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35';
  /** 体の線（描画用）：肩・腕・胴・脚 */
  const LINES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

  let ctx = null, lib = null, stream = null, landmarker = null, running = false, starting = false, lastVideoTime = -1, gen = 0;
  const NO_FRAME_MS = 10000;
  const stat = { frames: 0, t0: 0, fps: 0, ms: 0, delegate: '' };

  function init(o) { ctx = o; }
  const status = (state, text) => ctx && ctx.onStatus && ctx.onStatus({ state, text, fps: stat.fps, ms: stat.ms, delegate: stat.delegate });

  /** つながっているカメラの一覧 [{ id, label }]（名前は、一度カメラを許可したあとでないと分からない） */
  async function devices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
    const list = await navigator.mediaDevices.enumerateDevices();
    return list.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `カメラ ${i + 1}` }));
  }

  /** 始める。o: { model: Uint8Array（姿勢検出のモデル）, deviceId（省略時は既定のカメラ）, canvas（カメラの代わりに、この canvas の絵を使う。確認用） }
   *  戻り値：始められたら true。準備の途中で止められた（stop）・もう動いている、なら false。始められなければ例外。
   *  準備（カメラの許可・プログラムの読み込み・モデルの用意）には数秒かかることがあり、その間に stop が呼ばれうる。
   *  この回で用意したもの（s・lm）は、止められたと分かった時点でこの回が片付け、止めたあとの表示（'off'）は上書きしない */
  async function start(o) {
    if (running || starting) return false;
    starting = true;
    const my = ++gen, video = ctx.video;
    let s = null, lm = null;
    const stopped = () => my !== gen;
    const drop = () => { try { if (s) for (const t of s.getTracks()) t.stop(); } catch {} try { if (lm) lm.close(); } catch {} return false; };
    try {
      status('starting', 'カメラを準備中…');
      if (o.canvas) s = o.canvas.captureStream(30);
      else {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('このブラウザではカメラを使えません');
        s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: o.deviceId ? { exact: o.deviceId } : undefined, facingMode: o.deviceId ? undefined : 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
      }
      if (stopped()) return drop();
      stream = s; video.srcObject = s; video.muted = true; video.playsInline = true;
      // 映像が 1 コマも届かないと、再生の開始はいつまでも終わらない（ほかのアプリがカメラを使っている・止まっている仮想カメラなど）。10 秒で打ち切る
      let timer = 0;
      try { await Promise.race([video.play(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('カメラから映像が届きません（ほかのアプリがカメラを使っていないか、確かめてください）')), NO_FRAME_MS); })]); }
      finally { clearTimeout(timer); }
      if (stopped()) return drop();
      status('starting', '姿勢検出のプログラムを読み込み中…');
      lib = lib || await import(`${LIB}/vision_bundle.mjs`);
      const fileset = await lib.FilesetResolver.forVisionTasks(`${LIB}/wasm`);
      if (stopped()) return drop();
      const make = (delegate) => lib.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: o.model, delegate }, runningMode: 'VIDEO', numPoses: 1,
        minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
      status('starting', '姿勢検出を準備中…');
      try { lm = await make('GPU'); stat.delegate = 'GPU'; }
      catch (e) {
        if (stopped()) return drop();
        console.warn('GPU での姿勢検出を始められないので、CPU で動かします', e); lm = await make('CPU'); stat.delegate = 'CPU';
      }
      if (stopped()) return drop();
      landmarker = lm;
      running = true; lastVideoTime = -1; stat.frames = 0; stat.t0 = performance.now(); stat.fps = 0;
      status('on', '検出中');
      next();
      return true;
    } catch (e) {
      drop();
      if (stopped()) return false;              // 止めたために起きた失敗（再生の中断など）は、失敗として出さない
      cleanup();
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError'), none = e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError');
      const msg = String(e && e.message ? e.message : e);
      const badModel = /zip archive|model|flatbuffer|tflite/i.test(msg);
      if (badModel) e.badModel = true;
      status('error', denied ? 'カメラの使用が許可されませんでした（アドレス欄のカメラの印から許可できます）' : none ? 'カメラが見つかりません'
        : badModel ? 'モデルのファイルを読めませんでした（pose_landmarker の .task ファイルか確かめてください）' : `始められませんでした: ${msg.split('\n')[0].slice(0, 160)}`);
      throw e;
    } finally { if (!stopped()) starting = false; }
  }
  function next() {
    if (!running) return;
    const v = ctx.video;
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(onFrame); else requestAnimationFrame((t) => onFrame(t, null));
  }
  function onFrame(now, meta) {
    if (!running) return;
    const video = ctx.video, ts = performance.now();
    if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      let res;
      try { res = landmarker.detectForVideo(video, ts); }
      catch (e) { console.error(e); stop(); status('error', `姿勢検出が止まりました: ${e.message || e}`); return; }
      const done = performance.now();
      // 撮られた時刻：カメラが教えてくれればそれを使う（無ければ 60 ミリ秒前とみなす）。タイミングの判定に使う
      const captured = meta && meta.captureTime ? meta.captureTime : ts - 60;
      const world = res.worldLandmarks && res.worldLandmarks[0] ? res.worldLandmarks[0] : null, norm = res.landmarks && res.landmarks[0] ? res.landmarks[0] : null;
      stat.ms += (done - ts - stat.ms) * 0.1; stat.frames++;
      if (done - stat.t0 > 1000) { stat.fps = Math.round(stat.frames * 1000 / (done - stat.t0)); stat.frames = 0; stat.t0 = done; status('on', '検出中'); }
      draw(norm);
      try { ctx.onPose(world, Math.max(0, (done - captured) / 1000), norm); } catch (e) { console.error(e); }
    }
    next();
  }
  /** 映像の上に、見つけた体の線を描く */
  function draw(norm) {
    const cv = ctx.overlay; if (!cv) return;
    const video = ctx.video, w = video.videoWidth || 640, h = video.videoHeight || 480;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    if (!norm) return;
    g.lineWidth = Math.max(3, w / 160); g.lineCap = 'round';
    for (const [a, b] of LINES) {
      const p = norm[a], q = norm[b]; if (!p || !q) continue;
      const vis = Math.min(p.visibility == null ? 1 : p.visibility, q.visibility == null ? 1 : q.visibility);
      g.strokeStyle = vis >= 0.5 ? 'rgba(255,111,145,.95)' : 'rgba(160,170,180,.6)';
      g.beginPath(); g.moveTo(p.x * w, p.y * h); g.lineTo(q.x * w, q.y * h); g.stroke();
    }
    g.fillStyle = '#fff';
    for (const i of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) { const p = norm[i]; if (p && (p.visibility == null || p.visibility >= 0.5)) { g.beginPath(); g.arc(p.x * w, p.y * h, Math.max(3, w / 200), 0, Math.PI * 2); g.fill(); } }
  }
  function cleanup() {
    running = false;
    try { if (stream) for (const t of stream.getTracks()) t.stop(); } catch {}
    stream = null;
    try { if (landmarker) landmarker.close(); } catch {}
    landmarker = null;
    if (ctx && ctx.video) { try { ctx.video.pause(); } catch {} ctx.video.srcObject = null; }
    if (ctx && ctx.overlay) { const g = ctx.overlay.getContext('2d'); g.clearRect(0, 0, ctx.overlay.width, ctx.overlay.height); }
  }
  /** 止める。準備の途中でも止められる（進んでいた準備は、次の区切りでやめて自分のぶんを片付ける。すぐに始め直してもよい） */
  function stop() { gen++; starting = false; cleanup(); status('off', ''); }

  UI.pose = {
    LIB, init, start, stop, devices,
    running: () => running, starting: () => starting, stats: () => ({ ...stat }),
    /** 検出結果を外から入れる（確認用）。world：33 点のワールド座標、age：何秒前の姿勢か */
    feed: (world, age = 0, norm = null) => ctx.onPose(world, age, norm),
  };
})();
