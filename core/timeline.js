/* トレーナーさん core：再生のタイミング計算
 * すべての時刻は「音声の時計」（秒）。一時停止中はその時計が止まるので、表示・動き・声が一緒に止まる。
 * Web では AudioContext.currentTime、Unity では AudioSettings.dspTime に当たる。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** 1レップの秒数と、その根拠。
   *  優先順：種目の beat_seconds → count.mp3 の長さ → メニューの beat_seconds → BGMの拍（bgm_bpm）→ 1.0秒/拍 */
  function resolveRepDuration(item, menu, countClipSeconds) {
    const beats = item.tempo_down + item.tempo_up;
    if (item.beat_seconds) return { repDur: beats * item.beat_seconds, beats, source: `beat_seconds=${item.beat_seconds}` };
    if (countClipSeconds) return { repDur: countClipSeconds, beats, source: `count.mp3の長さ(${countClipSeconds.toFixed(2)}秒)` };
    if (menu && menu.beat_seconds) return { repDur: beats * menu.beat_seconds, beats, source: `1拍=${menu.beat_seconds}秒` };
    if (menu && menu.bgm_bpm) { const b = 60 / menu.bgm_bpm; return { repDur: beats * b, beats, source: `BGM ${menu.bgm_bpm}BPM（1拍=${b.toFixed(3)}秒）` }; }
    return { repDur: beats * 1.0, beats, source: '1拍=1秒' };
  }

  /** セットの記録 set = { t0, repDur, reps, downFrac } について、時刻 t のレップ番号（1始まり）と位相（0〜1）。
   *  セット外なら null */
  function phaseAt(set, t) {
    const el = t - set.t0;
    if (!isFinite(el) || el < 0 || el >= set.reps * set.repDur) return null;
    const k = Math.floor(el / set.repDur);
    return { rep: k + 1, phase: el / set.repDur - k };
  }

  /** 位相 → アニメーションの再生位置（秒）。
   *  前半（拍の比率 downFrac）をクリップの前半（downRatio）に、後半を残りに対応させ、offset でずらす */
  function phaseToClipTime(phase, ex, clipDur) {
    let p = phase < ex.downFrac
      ? (phase / ex.downFrac) * ex.downRatio
      : ex.downRatio + ((phase - ex.downFrac) / (1 - ex.downFrac)) * (1 - ex.downRatio);
    p = (p + (ex.offset || 0)) % 1;
    return Math.min(p * clipDur, clipDur - 1e-4);
  }

  /** phaseToClipTime の逆（offset を除く）：モーションの中の位置（0〜1。始めの姿勢が 0、いちばん深い姿勢が downRatio）→ レップの中の時間の位置（0〜1） */
  function clipPosToPhase(pos, ex) {
    pos = ((pos % 1) + 1) % 1;
    return pos < ex.downRatio
      ? (pos / ex.downRatio) * ex.downFrac
      : ex.downFrac + ((pos - ex.downRatio) / (1 - ex.downRatio)) * (1 - ex.downFrac);
  }

  /** お手本の深さ（0＝開始姿勢、1＝一番深い）。前半で0→1、後半で1→0 の三角波 */
  function expectedDepth(phase, downFrac) {
    return phase < downFrac ? phase / downFrac : 1 - (phase - downFrac) / (1 - downFrac);
  }

  /** 1レップ内の各拍の開始時刻（t0 はレップの開始） */
  function beatTimes(t0, repDur, beats) {
    const n = Math.round(beats), b = repDur / beats, out = [];
    for (let k = 0; k < n; k++) out.push(t0 + k * b);
    return out;
  }

  /** 拍の番号 k（0始まり）が前半・後半それぞれの最初の拍か（カウントの強拍） */
  function isAccentBeat(k, tempoDown) {
    return k === 0 || k === tempoDown;
  }

  /** 3・2・1 の合図の間隔：1拍の長さを 0.6〜1.0秒に収める */
  function leadInStep(beatSeconds) {
    return Math.max(0.6, Math.min(1.0, beatSeconds));
  }

  /** 1セットのレップ数。回数指定（reps）ならそのまま、時間指定（duration_seconds）なら 秒数÷1レップ を四捨五入（最低1） */
  function resolveReps(item, repDur) {
    if (item.reps) return item.reps;
    return Math.max(1, Math.round((item.duration_seconds || 0) / repDur));
  }

  /** t 以降で最初の、周期 period の区切りの時刻（origin が0拍目）。BGM の小節の頭にセットの開始を合わせるのに使う */
  function quantizeUp(t, origin, period) {
    if (!(period > 0)) return t;
    return origin + Math.ceil((t - origin) / period - 1e-9) * period;
  }

  /** BGM の拍の長さ（秒）と、3・2・1 の合図に使う間隔（拍の整数倍で 0.6〜1.2秒に収める） */
  function bgmGrid(bpm) {
    const beat = 60 / bpm;
    let n = 1;
    while (beat * n < 0.6) n++;
    return { beat, bar: beat * 4, step: beat * n };
  }

  /** メニューの運動＋休憩のおおよその合計秒数（イントロ等の音声時間を除く） */
  function estimateMenuSeconds(menu, repDurs) {
    const items = menu.items;
    let s = 0;
    items.forEach((it, i) => {
      s += it.sets * resolveReps(it, repDurs[i]) * repDurs[i] + (it.sets - 1) * (it.rest_seconds ?? 30);
    });
    return s + (items.length - 1) * (menu.transition_seconds ?? 10);
  }

  TC.timeline = { resolveRepDuration, resolveReps, phaseAt, phaseToClipTime, clipPosToPhase, expectedDepth, beatTimes, isAccentBeat, leadInStep, quantizeUp, bgmGrid, estimateMenuSeconds };
})(typeof window !== 'undefined' ? window : globalThis);
