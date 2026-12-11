/* トレーナーさん core：センサーの計算（傾き・回数・ずれ・リングコン）
 * 入力は加速度（G）と時刻（秒）だけ。接続方式（WebHID / Unity の HID ライブラリ）とは独立。
 * Joy-Con の通信手順は docs/SPEC.md の「センサー」の章を参照。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** 低域通過フィルタ（1次）。alpha は 0〜1（大きいほど速く追従） */
  function lowpass(prev, x, alpha) { return prev + (x - prev) * alpha; }

  /** 重力方向 g0（単位ベクトル）と、平滑化した加速度 lp から、基準姿勢からの傾き（度） */
  function tiltDeg(lp, g0) {
    const m = Math.hypot(lp[0], lp[1], lp[2]) || 1;
    const d = (lp[0] * g0[0] + lp[1] * g0[1] + lp[2] * g0[2]) / m;
    return Math.acos(Math.max(-1, Math.min(1, d))) * 180 / Math.PI;
  }

  /** 重力方向に沿った加速度（G、重力分を引いたもの） */
  function verticalAccel(a, g0, gmag) {
    return a[0] * g0[0] + a[1] * g0[1] + a[2] * g0[2] - gmag;
  }

  /** 静止判定つきの基準取得。add(a) で加速度を足し、finish(requireStill) で { g0, gmag } か null */
  function createCalibration() {
    return { n: 0, sx: 0, sy: 0, sz: 0, sm: 0, sm2: 0 };
  }
  function addCalibration(c, a) {
    const m = Math.hypot(a[0], a[1], a[2]);
    c.n++; c.sx += a[0]; c.sy += a[1]; c.sz += a[2]; c.sm += m; c.sm2 += m * m;
  }
  /** 採用しないとき（null を返す）：
   *  ・20 個に満たない　・値がおかしい（数でない・全部 0・大きさの平均が 1G から 2 割より離れている。つないだ直後で、まだ加速度が来ていないときなど）
   *  ・requireStill のとき：大きさのばらつきが stillSd を超える（動いていた）、または向きが変わっていった
   *    （向きがそろっていれば「平均したベクトルの大きさ ÷ 大きさの平均」は 1。STILL_DIR を下回るのは、測る間に 10° ほど以上向きが変わったとき。
   *      ゆっくり向きを変えただけだと大きさは 1G のままなので、ばらつきだけでは見つけられない） */
  const G_RANGE = [0.8, 1.2], STILL_DIR = 0.995;
  function finishCalibration(c, requireStill, stillSd = 0.06) {
    if (!c || c.n < 20) return null;
    const mean = c.sm / c.n, sd = Math.sqrt(Math.max(0, c.sm2 / c.n - mean * mean));
    const m = Math.hypot(c.sx, c.sy, c.sz);
    if (!Number.isFinite(m) || !(m > 0) || !(mean >= G_RANGE[0] && mean <= G_RANGE[1])) return null;
    if (requireStill && (sd > stillSd || m / c.n / mean < STILL_DIR)) return null;
    return { g0: [c.sx / m, c.sy / m, c.sz / m], gmag: m / c.n };
  }

  /** お手本の一番深いタイミングのうち、時刻 t に最も近いもの。set = { t0, repDur, downFrac } */
  function nearestExpectedPeak(set, t) {
    const k = Math.round((t - set.t0) / set.repDur - set.downFrac);
    return { rep: k + 1, time: set.t0 + (k + set.downFrac) * set.repDur };
  }

  /** ヒステリシスつきのピーク検出（しゃがみ・リングの押しこみ共通）。
   *  値が enter を超えたら「入った」、exit 未満に戻ったら1回と数え、その間の最大値の時刻をピークとする。
   *  push(t, v, set) は1回分が確定したとき { t, value, rep, offset } を返す（offset > 0 は遅れ）。
   *  nearest：お手本の「いちばん深い時刻」の求め方を差し替える（(set, t) → { rep, time }。省略時は 1 レップに 1 回・downFrac の位置） */
  function createPeakDetector(enter, exit) {
    return { enter, exit, deep: false, max: 0, maxT: 0, count: 0, offsets: [] };
  }
  function pushPeak(d, t, v, set, nearest) {
    if (!Number.isFinite(v)) return null;          // 数でない値は無視する（そのまま通すと「戻った」と取り違えて 1 回数える）
    if (!d.deep) {
      if (v > d.enter) { d.deep = true; d.max = v; d.maxT = t; }
      return null;
    }
    if (v > d.max) { d.max = v; d.maxT = t; }
    if (v >= d.exit) return null;
    d.deep = false; d.count++;
    const ex = (nearest || nearestExpectedPeak)(set, d.maxT);
    const offset = d.maxT - ex.time;
    d.offsets.push(offset);
    return { t: d.maxT, value: d.max, rep: ex.rep, offset };
  }
  function summarize(d) {
    if (!d.count) return { count: 0, meanOffset: null };
    return { count: d.count, meanOffset: d.offsets.reduce((a, b) => a + b, 0) / d.offsets.length };
  }

  /** セット終了後も、半レップ分（最大1.5秒）は同じセットとして検出を続ける猶予 */
  function detectionGrace(repDur) { return Math.min(1.5, repDur * 0.5); }

  /** リングコンの生値を 0〜1 に。
   *  cal（押しこみの記録 { sign, full }）があれば向きを区別、無ければ絶対値を自動の最大値で割る */
  function ringNorm(raw, neutral, cal, dir, autoMax) {
    if (raw == null || neutral == null) return null;
    const dev = raw - neutral;
    // 押しこみの記録がこわれている（向きや大きさが入っていない）ときは、記録が無いものとして扱う
    if (cal && (cal.sign === 1 || cal.sign === -1) && cal.full > 0 && Number.isFinite(cal.full)) return dev * cal.sign * (dir === 'pull' ? -1 : 1) / cal.full;
    return Math.abs(dev) / Math.max(200, autoMax || 0);
  }

  /** 検出した 1 回（pushPeak の結果 ev）が、セットの外の極みにいちばん近いもの（始まる前の動き・終わったあとのもう 1 回）なら、
   *  数えなかったことにして null を返す。セットの中なら ev をそのまま返す。per：1 レップに数える回数（左右交互を左右で数えるときは 2） */
  function withinSet(d, ev, set, per = 1) {
    if (!ev) return null;
    const last = set && set.reps > 0 ? set.reps * per : Infinity;
    if (ev.rep >= 1 && ev.rep <= last) return ev;
    d.count--; d.offsets.pop();
    return null;
  }

  /** タイミングの判定。offset はお手本とのずれ（秒） */
  const JUDGE = { perfect: 0.15, good: 0.35 };
  function judge(offset) {
    const a = Math.abs(offset);
    return a <= JUDGE.perfect ? 'perfect' : a <= JUDGE.good ? 'good' : 'ok';
  }

  /** 突き出し（グータッチ・パンチ）の検出。加速度の大きさが 1G から threshold 以上ずれたら1回。
   *  refractory 秒の間は続けて検出しない。pushPunch は検出した瞬間だけ true */
  function createPunchDetector(threshold = 1.2, refractory = 0.5) {
    return { threshold, refractory, lastT: -Infinity, count: 0 };
  }
  function pushPunch(d, t, a) {
    const dev = Math.abs(Math.hypot(a[0], a[1], a[2]) - 1);
    if (dev < d.threshold || t - d.lastT < d.refractory) return false;
    d.lastT = t; d.count++;
    return true;
  }

  TC.sensor = {
    lowpass, tiltDeg, verticalAccel,
    createCalibration, addCalibration, finishCalibration, withinSet,
    nearestExpectedPeak, createPeakDetector, pushPeak, summarize, detectionGrace,
    ringNorm, JUDGE, judge, createPunchDetector, pushPunch,
    TILT: { enter: 35, exit: 15 }, RING: { enter: 0.5, exit: 0.2 },
    RULES: { G_RANGE, STILL_DIR, STILL_SD: 0.06, CAL_MIN: 20 },       // 基準を採用する条件（finishCalibration）。テストで固定する
  };
})(typeof window !== 'undefined' ? window : globalThis);
