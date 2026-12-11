/* トレーナーさん core：画面の表示の計算（リズムレーン・進み具合）。描き方には依存しない
 * リズムレーン：拍の印が右から流れてきて、左の「今」の線を通る。下ろす拍はピンク、上げる拍は青、
 * 判定の的（いちばん深い所＝前半の終わり）は大きな印。合図の 3・2・1 も同じレーンに流す。
 * 位置 x は 0〜1（レーンの左端 0・右端 1）、「今」は x = NOW_X。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** レーンの決まりごと：今の線の位置、見せる未来・過去の秒数 */
  const LANE = { NOW_X: 0.22, AHEAD: 2.4, BEHIND: 0.55 };

  /** 時刻 t がレーンのどこか（0〜1。見せる範囲の外なら null） */
  function laneX(t, now) {
    const d = t - now;
    if (d > LANE.AHEAD + 1e-9 || d < -LANE.BEHIND - 1e-9) return null;
    return Math.min(1, Math.max(0, d >= 0 ? LANE.NOW_X + (1 - LANE.NOW_X) * d / LANE.AHEAD : LANE.NOW_X * (1 + d / LANE.BEHIND)));
  }

  /** レーンに描く印。ex：{ t0, repDur, reps, beatsDown, beatsUp, downFrac }（S.ex）、leadIn：{ times, labels }（合図）。
   *  戻り値 { marks: [{ x, t, kind: 'down'|'up'|'peak'|'rep'|'count', label?, rep?, past }], band: [{ x0, x1, kind }], phase: { kind, k } | null }
   *  band は、下ろす・上げるの区間の帯（流れる）。phase は今の位置が下ろす／上げるのどちらで、その区間のどこまで来たか */
  function laneItems(now, ex, leadIn) {
    const marks = [], band = [];
    if (leadIn && leadIn.times) leadIn.times.forEach((t, i) => {
      const x = laneX(t, now); if (x != null) marks.push({ x, t, kind: 'count', label: String(leadIn.labels[i] ?? ''), past: t < now });
    });
    let phase = null;
    if (ex && Number.isFinite(ex.t0) && ex.repDur > 0 && ex.reps > 0) {
      const nb = Math.max(1, Math.round((ex.beatsDown || 1) + (ex.beatsUp || 1))), bd = Math.round(ex.beatsDown || 1), beat = ex.repDur / nb;
      const df = ex.downFrac ?? bd / nb, end = ex.t0 + ex.reps * ex.repDur;
      const r0 = Math.max(0, Math.floor((now - LANE.BEHIND - ex.t0) / ex.repDur)), r1 = Math.min(ex.reps - 1, Math.floor((now + LANE.AHEAD - ex.t0) / ex.repDur));
      for (let r = r0; r <= r1; r++) {
        const ts = ex.t0 + r * ex.repDur, tp = ts + df * ex.repDur, te = ts + ex.repDur;
        const xs = laneX(ts, now); if (xs != null) marks.push({ x: xs, t: ts, kind: 'rep', rep: r + 1, past: ts < now });
        for (let k = 1; k < nb; k++) {
          const t = ts + k * beat; if (Math.abs(t - tp) < 1e-6) continue;
          const x = laneX(t, now); if (x != null) marks.push({ x, t, kind: k < bd ? 'down' : 'up', past: t < now });
        }
        const xp = laneX(tp, now); if (xp != null) marks.push({ x: xp, t: tp, kind: 'peak', rep: r + 1, past: tp < now });
        // 帯：見える範囲に切りつめる
        const cut = (a, b, kind) => {
          const lo = Math.max(a, now - LANE.BEHIND), hi = Math.min(b, now + LANE.AHEAD);
          if (hi > lo) band.push({ x0: laneX(lo, now), x1: laneX(hi, now), kind });
        };
        cut(ts, tp, 'down'); cut(tp, te, 'up');
      }
      if (now >= ex.t0 && now < end) {
        const el = (now - ex.t0) % ex.repDur, p = el / ex.repDur;
        phase = p < df ? { kind: 'down', k: p / df } : { kind: 'up', k: (p - df) / (1 - df) };
      }
    }
    marks.sort((a, b) => a.x - b.x);
    return { marks, band, phase };
  }

  /** メニュー全体の進み具合（0〜1）：終わった種目＋今の種目の中（セットと回数） */
  function progress(itemIdx, items, set, sets, rep, reps, finished) {
    if (finished) return 1;                                   // 全部終わったあと（グータッチ・結果）は 100% のまま
    if (!(items > 0) || itemIdx < 0) return 0;
    const inSet = reps > 0 ? Math.min(1, Math.max(0, rep / reps)) : 0;
    const inItem = sets > 0 ? Math.min(1, Math.max(0, (Math.max(1, set) - 1 + inSet) / sets)) : 0;
    return Math.min(1, (itemIdx + inItem) / items);
  }

  /** 文字を置ける横の空き：[xmin, xmax] の中で、縦の範囲 [y0, y1] に重なる障害物（[左, 上, 右, 下]）を除いた、いちばん広い区間 [a, b]。
   *  空きが無ければ null。単位はなんでもよい（画面の px など） */
  function freeBand(obstacles, y0, y1, xmin, xmax) {
    const cut = (obstacles || []).filter((o) => o && o[3] > y0 && o[1] < y1 && o[2] > xmin && o[0] < xmax).map((o) => [Math.max(xmin, o[0]), Math.min(xmax, o[2])]).sort((a, b) => a[0] - b[0]);
    let best = null, x = xmin;
    const take = (a, b) => { if (b > a && (!best || b - a > best[1] - best[0])) best = [a, b]; };
    for (const [a, b] of cut) { take(x, a); x = Math.max(x, b); }
    take(x, xmax);
    return best;
  }
  TC.hud = { freeBand, LANE, laneX, laneItems, progress };
})(typeof window !== 'undefined' ? window : globalThis);
