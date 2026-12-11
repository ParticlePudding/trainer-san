/* トレーナーさん core：カメラの構図（どこから撮るか・どれだけの速さで動かすか）
 * three.js に依存しない。位置は [x, y, z]、長さはモデルの身長 H を 1 とした割合。キャラクターは原点に立ち、+Z（カメラの側）を向く。
 *
 * 考え方（docs/SPEC.md 17 章）
 *  - 「フォームが分かる」と「顔がかわいく映る」を両立する構図を、場面と種目から選ぶ（オート）
 *  - 酔わないよう、動かす時間は距離と回る角度に応じて長く（0.9〜2.2 秒）、始めと終わりはなめらかに
 *  - 利用者がボタンで選んだ構図は、オートに戻すまでそのまま
 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /** 構図（身長 H を 1 とした位置と注視点）。ボタンで選べるのは front・diag・side・bust（と auto） */
  const PRESETS = {
    front:  { pos: [0, 0.5, 3.1], tgt: [0, 0.45, 0] },                 // 正面：全身
    diag:   { pos: [1.35, 0.55, 2.8], tgt: [0, 0.45, 0] },              // 斜め前：全身。脚の曲げ伸ばしが分かる
    side:   { pos: [2.3, 0.42, 0.55], tgt: [0, 0.3, 0] },               // 横：フォーム確認
    bust:   { pos: [0.3, 0.78, 1.35], tgt: [0, 0.7, 0] },               // バストアップ：顔が主役（待機・休憩）
    floor:  { pos: [1.75, 0.24, 1.35], tgt: [0, 0.2, 0] },              // 床の種目：低い斜め横（腕立て・体幹）。顔も見える
    bump:   { pos: [0, 0.78, 1.25], tgt: [0, 0.74, 0] },                // グータッチ
    face:   { pos: [0.12, 0.86, 0.95], tgt: [0, 0.84, 0] },             // グータッチのあとの余韻：顔に寄る
    result: { pos: [0.75, 0.55, 3.0], tgt: [0.55, 0.5, 0] },            // 結果：キャラを左に寄せる
    shot:   { pos: [0.65, 0.64, 2.3], tgt: [0, 0.62, 0] },              // 共有画像用
  };
  /** 古い名前（以前の版のボタン「寄り」）→ 今の名前 */
  const ALIAS = { close: 'bust' };
  const BUTTONS = ['auto', 'front', 'diag', 'side', 'bust'];
  /** 床で行う種目（モーションのファイル名）。腕立て・体幹・寝て行うもの */
  const FLOOR = ['push_up', 'narrow_push_up', 'knee_push_up', 'superman', 'donkey_kick', 'crunch', 'leg_raise', 'mountain_climber'];
  /** 正面から撮る種目：左右に動く・ステップ・パンチなど、正面のほうが動きが分かり、目が合うもの */
  const FRONT = ['march', 'step_touch', 'jumping_jack', 'high_knees', 'jab_cross', 'skater', 'squat_jump', 'burpee', 'side_lunge'];

  /** 構図の位置（H 倍した実際の値）。知らない名前は diag */
  function preset(name, H = 1) {
    const p = PRESETS[ALIAS[name] || name] || PRESETS.diag;
    return { pos: p.pos.map((v) => v * H), tgt: p.tgt.map((v) => v * H) };
  }
  /** オートの構図を選ぶ。ctx：{ mode, motion（モーションのパス）, hint（種目の camera の指定）, kind（strength / cardio）, demo（休憩中にお手本を見せているか） }。
   *  グータッチ・結果の間は null（演出の側が決める） */
  function shotFor(ctx) {
    const mode = ctx.mode;
    if (mode === 'fistbump' || mode === 'done') return null;
    // 待機・はじまり・休憩は顔が主役。ただし休憩の終わりに次の種目のお手本を見せている間（demo）は、その種目の構図
    // 休憩のあと、すぐ（MIN_HOLD 秒以内）に次のお手本が始まるなら、バストアップへ寄らずに、次の種目の構図へ（行って戻るのは酔う）
    if (mode === 'rest' && !ctx.demo && ctx.next && Number.isFinite(ctx.demoIn) && ctx.demoIn < MIN_HOLD) return shotFor({ mode: 'exercise', motion: ctx.next.motion, hint: ctx.next.hint, kind: ctx.next.kind });
    if (mode === 'idle' || mode === 'intro' || (mode === 'rest' && !ctx.demo)) return 'bust';
    // 合図・運動・セットの終わり：種目の構図
    const m = String(ctx.motion || '').replace(/#mirror$/, '').replace(/^.*\//, '').replace(/\.vrma$/i, '');
    if (FLOOR.includes(m)) return 'floor';
    if (FRONT.includes(m)) return 'front';
    const hint = ALIAS[ctx.hint] || ctx.hint;
    if (hint === 'side') return 'floor';                 // 横からの指定は、床の種目なので低い斜め横に
    if (hint && PRESETS[hint] && hint !== 'bust') return hint;
    return ctx.kind === 'cardio' ? 'front' : 'diag';
  }
  /** 動かす秒数：位置の移動（H を 1 とした距離）と、注視点のまわりで回る角度（度）から。0.9〜2.2 秒 */
  function tweenSeconds(from, to, H = 1) {
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const move = d(from.pos, to.pos) / Math.max(1e-6, H);
    const v1 = from.pos.map((v, i) => v - from.tgt[i]), v2 = to.pos.map((v, i) => v - to.tgt[i]);
    const c = (v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]) / Math.max(1e-9, Math.hypot(...v1) * Math.hypot(...v2));
    const ang = Math.acos(clamp(c, -1, 1)) * 180 / Math.PI;
    return clamp(0.9 + move * 0.35 + ang / 90 * 0.6, 0.9, 2.2);
  }
  /** なめらかな動かし方（0〜1 → 0〜1。始めと終わりの速さ・加速が 0） */
  function ease(k) { const x = clamp(k, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); }
  /** 画面の欄（上の種目名・下のリズムの欄）にキャラクターが隠れないよう、少し引いて（zoom）・上下にずらす（dy）量を決める。
   *  feetY・headY：ずらす前の画面での足元と頭の上の高さ（px、下が大きい）、H：画面の高さ、safeT・safeB：隠れない範囲の上と下。
   *  足元が画面の下の外（バストアップなど）なら何もしない。引くのは FIT_MIN（0.6）倍まで。戻り値 { zoom, dy }（dy > 0 で絵を上へ） */
  const FIT_MIN = 0.6;
  function fitFrame(o) {
    const { feetY, headY, H, safeT, safeB } = o, m = o.margin ?? 8;
    if (!(H > 0) || !(feetY > headY) || feetY > H * 1.15 || !(safeB > safeT)) return { zoom: 1, dy: 0 };
    const c = H / 2, zoom = clamp((safeB - safeT - 2 * m) / (feetY - headY), FIT_MIN, 1);
    const f = c + (feetY - c) * zoom, h = c + (headY - c) * zoom;
    let dy = 0;
    if (f > safeB - m) dy = f - (safeB - m);          // 足元を下の欄の上へ
    if (h - dy < safeT + m) dy = h - (safeT + m);      // 頭は上の欄より下に（両方は無理なら、頭を優先）
    return { zoom, dy };
  }
  /** 構図を保つ最短の秒数（これより短く寄ってすぐ戻る構図は飛ばす） */
  const MIN_HOLD = 3;
  /** 動かしている途中で行き先が変わっても、速さがつながる動かし方。
   *  u：0〜1、dur：秒、p0・p1：始めと終わりの位置、v0：始めの速さ（単位/秒。前の動きの今の速さ）。
   *  位置 = p0 + (p1 − p0)·ease(u) + v0·dur·h(u)。h(u) = u − 6u³ + 8u⁴ − 3u⁵（始めの傾き 1、終わりの位置・傾きが 0）。
   *  戻り値 { p, v }（v は単位/秒） */
  function tweenAt(u, dur, p0, p1, v0) {
    const x = clamp(u, 0, 1), d = Math.max(1e-6, dur), e = ease(x), de = 30 * x * x * (1 - x) * (1 - x);
    const h = x - 6 * x ** 3 + 8 * x ** 4 - 3 * x ** 5, dh = 1 - 18 * x * x + 32 * x ** 3 - 15 * x ** 4;
    const p = p0.map((a, i) => a + (p1[i] - a) * e + (v0 ? v0[i] : 0) * d * h);
    const v = p0.map((a, i) => ((p1[i] - a) * de + (v0 ? v0[i] : 0) * d * dh) / d);
    return { p, v };
  }

  /** 3 点照明（カメラの向きを基準にした角度・度と、強さの割合）。
   *  key：主光。カメラから右へ 38°・上から 42°（顔の陰が鼻の横に小さく出る程度。以前の 60° より正面寄りで、顔に大きな影を作らない）
   *  fill：補助光。左手前・低め。主光の 12%（影をわずかに持ち上げる。トゥーンの影は光を足すと消えやすいので弱く）
   *  rim：輪郭の光。後ろ右・低め。主光の 35%、少し青みがかった白（髪と肩の輪郭を浮かせる。上からだと頭の上が白く飛ぶので低め） */
  const LIGHT_RIG = {
    key:  { az: 38, el: 42, k: 1 },
    fill: { az: -55, el: 14, k: 0.12 },
    rim:  { az: 160, el: 18, k: 0.35, color: [0.86, 0.92, 1] },
  };
  /** 照明の向き：カメラの位置 cam と注視点 tgt から、各光の「光が来る向き」（注視点から光源への単位ベクトル）を返す */
  function lightDirs(cam, tgt, rig = LIGHT_RIG) {
    let fx = cam[0] - tgt[0], fz = cam[2] - tgt[2];
    const l = Math.hypot(fx, fz) || 1; fx /= l; fz /= l;               // 注視点からカメラへの水平の向き
    const out = {};
    for (const k in rig) {
      const a = rig[k].az * Math.PI / 180, e = rig[k].el * Math.PI / 180;
      // カメラの向きを、上から見て右回り（カメラから見て右）へ a だけ回す
      const x = fx * Math.cos(a) + fz * Math.sin(a), z = -fx * Math.sin(a) + fz * Math.cos(a);
      out[k] = [x * Math.cos(e), Math.sin(e), z * Math.cos(e)];
    }
    return out;
  }

  TC.camera = { LIGHT_RIG, lightDirs, PRESETS, ALIAS, BUTTONS, FLOOR, FRONT, preset, shotFor, tweenSeconds, ease, tweenAt, MIN_HOLD, fitFrame, FIT_MIN };
})(typeof window !== 'undefined' ? window : globalThis);
