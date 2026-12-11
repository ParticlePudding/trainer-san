/* トレーナーさん core：見た目（シェーダー）の数値の換算
 * Web では lilToon 風の再現と MToon の調整に使う。Unity では本物の lilToon が使えるので、
 * 主に「VRM に埋め込んだ lilToon 設定 ↔ MToon」の換算と、影の濃さの考え方を移す。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** lilToon の段階化：半ランバート値 v が border を中心に幅 blur で 0→1 */
  function lilTooning(v, border, blur) {
    return Math.max(0, Math.min(1, (v - border) / Math.max(1e-3, blur) + 0.5));
  }

  /** lilToon の影設定 → MToon の値。
   *  lilToon：半ランバート(lns = N・L×0.5＋0.5) > border で明るい側、幅 blur
   *  MToon ：N・L + shift > 0 で明るい側、幅 2(1 − toony) */
  function lilToMToon(l) {
    return {
      shadeColorFactor: l.shadowColor.slice(0, 3),
      shadingShiftFactor: 1 - 2 * l.shadowBorder,
      shadingToonyFactor: Math.max(0, Math.min(0.98, 1 - l.shadowBlur)),
    };
  }

  /** 影の濃さ（depth 0〜0.6）：影色の一番明るいチャンネルが (1 − depth) 以下になるよう色合いを保って暗くする */
  function deepenShadow(rgb, depth) {
    const mx = Math.max(rgb[0], rgb[1], rgb[2], 1e-4), lim = 1 - depth;
    const k = mx > lim ? lim / mx : 1;
    return [rgb[0] * k, rgb[1] * k, rgb[2] * k];
  }
  /** 影の範囲：lilToon の境界を光の側へ寄せる */
  function widenBorder(border, depth) { return Math.min(0.9, border + depth * 0.7); }
  /** 同じことを MToon の shift で */
  function widenShift(shift, depth) {
    return Math.min(shift, 1 - 2 * Math.min(0.9, (1 - shift) / 2 + depth * 0.7));
  }

  /** lilToon 設定が無い VRM で lilToon 風に使う標準値 */
  const LIL_DEFAULT = {
    shadowColor: [0.9, 0.88, 0.94], shadowBorder: 0.45, shadowBlur: 0.1,
    shadow2ndColor: [0.75, 0.72, 0.82], shadow2ndBorder: 0.15, shadow2ndBlur: 0.1,
    useRim: true, rimColor: [0.5, 0.68, 0.9, 1], rimBorder: 0.88, rimBlur: 0.24, rimFresnelPower: 1,
    outlineColor: [0.6, 0.6, 0.6], outlineWidth: 0.07,
  };

  TC.look = { lilTooning, lilToMToon, deepenShadow, widenBorder, widenShift, LIL_DEFAULT };
})(typeof window !== 'undefined' ? window : globalThis);
