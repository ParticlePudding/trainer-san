/* core/viewer.js — 鑑賞モード（長いモーションと曲をいっしょに再生する）の時間の計算
 * 基準は曲の再生位置（musicTime）。モーションの位置 = 曲の位置 + ずれ（offset 秒。＋ならモーションが先に進む）。
 * 曲が無いときは、モーションだけを壁時計で進める（musicTime をそのまま使う）。 */
(function (root) {
  'use strict';
  const TC = (root.TrainerCore = root.TrainerCore || {});

  /** 全体の長さ（秒）。曲があれば曲の長さ、無ければモーションの長さ（ずれの分を引く） */
  function totalDuration(musicDur, motionDur, offset = 0) {
    if (musicDur > 0) return musicDur;
    return Math.max(0, (motionDur || 0) - (offset || 0));
  }
  /** 曲の位置から、モーションの位置（0〜長さ）。範囲の外は、はじめ・終わりの姿勢で止める */
  function motionTimeAt(musicTime, offset, motionDur) {
    const d = Math.max(0, motionDur || 0);
    return Math.max(0, Math.min(d > 0 ? d - 1e-4 : 0, (musicTime || 0) + (offset || 0)));
  }
  /** 終わりに着いたか（ループするなら先頭へ戻す位置、しないなら止める位置） */
  function atEnd(musicTime, total, loop) {
    if (!(total > 0) || musicTime < total) return null;
    return loop ? { pos: 0, play: true } : { pos: total, play: false };
  }
  /** 0:00 の形 */
  function fmt(t) {
    const s = Math.max(0, Math.floor(t || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  /** ずれ（ミリ秒）を、使える範囲（±10 秒）に丸める */
  function clampOffsetMs(ms) {
    const v = Math.round(Number(ms) || 0);
    return Math.max(-10000, Math.min(10000, v));
  }
  /** 鑑賞モードで読めるモーションのファイルか（いまは VRMA だけ。FBX・BVH は「取り込む」で VRMA にしてから） */
  function motionKind(name) {
    const n = String(name || '').toLowerCase();
    return /\.vrma$/.test(n) ? 'vrma' : /\.(fbx|bvh)$/.test(n) ? 'convert' : /\.vmd$/.test(n) ? 'vmd' : 'other';
  }

  TC.viewer = { totalDuration, motionTimeAt, atEnd, fmt, clampOffsetMs, motionKind };
})(typeof window !== 'undefined' ? window : globalThis);
