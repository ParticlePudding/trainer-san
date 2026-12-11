/* トレーナーさん core：消費カロリーの目安
 * 消費カロリー(kcal) = メッツ × 体重(kg) × 時間(h) × 1.05
 * メッツの既定値は 2024 Adult Compendium of Physical Activities による。あくまで目安。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  const MET = {
    rest: 1.3,        // 立って休む
    light: 2.8,       // 軽い体操（腹筋・プランクなど）02024
    moderate: 3.8,    // 中くらいの自重トレーニング（腕立て・ランジなど）02022
    squat: 5.0,       // スクワット 02052
    vigorous: 7.5,    // きつい自重トレーニング（ジャンピングジャック・バーピーなど）02020
    default: 3.8,
  };
  const DEFAULT_WEIGHT = 60;

  function kcalPerSecond(met, weightKg) { return met * weightKg * 1.05 / 3600; }

  /** 積算器。add(m, met, 秒, 運動中か) を毎フレーム（または区間ごと）に呼ぶ */
  function createMeter(weightKg) {
    return { weightKg: weightKg > 0 ? weightKg : DEFAULT_WEIGHT, kcal: 0, activeSeconds: 0, restSeconds: 0 };
  }
  function add(m, met, seconds, active) {
    if (!(seconds > 0)) return 0;
    const k = kcalPerSecond(met, m.weightKg) * seconds;
    m.kcal += k;
    if (active) m.activeSeconds += seconds; else m.restSeconds += seconds;
    return k;
  }
  /** メニュー全体の見積もり（開始前の表示用） */
  function estimate(menu, repDurs, weightKg) {
    let k = 0;
    menu.items.forEach((it, i) => {
      const reps = it.reps || Math.max(1, Math.round((it.duration_seconds || 0) / repDurs[i]));
      k += kcalPerSecond(it.met || MET.default, weightKg) * it.sets * reps * repDurs[i];
      k += kcalPerSecond(MET.rest, weightKg) * (it.sets - 1) * (it.rest_seconds ?? 30);
    });
    return k + kcalPerSecond(MET.rest, weightKg) * (menu.items.length - 1) * (menu.transition_seconds ?? 10);
  }

  TC.calorie = { MET, DEFAULT_WEIGHT, kcalPerSecond, createMeter, add, estimate };
})(typeof window !== 'undefined' ? window : globalThis);
