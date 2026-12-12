/* トレーナーさん core：表情・まばたき・首の動き
 * 表情名は VRM 1.0 のプリセット（happy / relaxed / angry / sad / surprised / blink / aa…）と、
 * カスタム表情（wink / sparkle / joy / effort / puff / jito / blush）。カスタムが無いVRMではプリセットで代用する。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  const NAMES = ['happy', 'relaxed', 'angry', 'sad', 'surprised', 'wink', 'sparkle', 'joy', 'effort', 'puff', 'jito', 'blush'];
  /** カスタム表情が無いVRMでの代用（プリセットの重み） */
  const FALLBACK = {
    wink: { blinkLeft: 1, relaxed: 0.8 }, sparkle: { happy: 0.9 }, joy: { happy: 0.45, relaxed: 0.3 },
    effort: { angry: 0.45 }, puff: { oh: 0.5 }, jito: { angry: 0.2 }, blush: {},
  };

  /** 一時的な表情（エモート）e = { name, t0, dur, peak, solo } の時刻 wall での強さ。立ち上がり0.12秒・消え際0.3秒 */
  function envelope(e, wall) {
    const t = wall - e.t0;
    if (t < 0 || t > e.dur) return 0;
    return Math.min(1, t / 0.12, (e.dur - t) / 0.3) * (e.peak ?? 1);
  }

  /** 場面ごとの目標の表情の重み。
   *  ctx = { mode, now, wall, happyUntil, paused, speaking(0〜1), emotes:[…], ex:{ t0, repDur, reps, downFrac }|null }
   *  mode: 'idle' | 'intro' | 'leadin' | 'exercise' | 'rest' | 'finish' | 'fistbump' | 'done'
   *  now は音声の時計、wall は実時間（一時停止中も進む。エモート用） */
  function targets(ctx) {
    const t = {};
    for (const n of NAMES) t[n] = 0;
    switch (ctx.mode) {
      case 'intro': t.joy = 0.45; t.relaxed = 0.3; break;
      case 'leadin': t.relaxed = 0.35; t.effort = 0.15; break;
      case 'rest': t.relaxed = 0.55; t.blush = 0.5; break;
      case 'finish': t.joy = 0.6; t.blush = 0.5; break;
      case 'fistbump': t.joy = 0.7; t.blush = 0.3; break;
      case 'done': t.sparkle = 0.85; t.blush = 0.4; break;
      case 'exercise': {
        const ex = ctx.ex;
        t.relaxed = 0.3;
        if (ex && isFinite(ex.t0)) {
          const el = ctx.now - ex.t0;
          if (el >= 0 && el < ex.reps * ex.repDur) {
            const phase = (el % ex.repDur) / ex.repDur;
            const rep = Math.floor(el / ex.repDur) + 1;
            const late = Math.min(1, rep / Math.max(1, ex.reps));              // セットの後半ほどきつそうに
            const bump = Math.max(0, 1 - Math.abs(phase - ex.downFrac) / 0.3);  // 一番きつい所（前半の終わり）
            t.effort = bump * (rep > ex.reps - 2 ? 0.9 : 0.45 + 0.3 * late);
            const up = phase > ex.downFrac ? (phase - ex.downFrac) / (1 - ex.downFrac) : -1;
            t.puff = up >= 0.15 && up < 0.6 ? 0.6 * (1 - Math.abs(up - 0.375) / 0.225) : 0;   // 戻りながら息を吐く
            t.relaxed = (1 - bump) * 0.3;
            t.blush = 0.25 + 0.35 * late;
          }
        }
        break;
      }
      default: t.relaxed = 0.45;      // 待機中もほほえむ
    }
    if (ctx.paused) { for (const n of NAMES) t[n] *= 0.3; t.relaxed = 0.4; }
    if (ctx.now < (ctx.happyUntil || 0)) { t.happy = 1; t.joy = 0; t.relaxed = 0; t.effort = 0; t.puff = 0; }
    for (const e of ctx.emotes || []) {
      const w = envelope(e, ctx.wall);
      if (w <= 0) continue;
      if (e.solo) for (const n of NAMES) if (n !== e.name && n !== 'blush') t[n] *= 1 - w;
      t[e.name] = Math.max(t[e.name] || 0, w);
    }
    t.effort *= 1 - 0.3 * (ctx.speaking || 0);     // 話している間は、口を使う表情を少し弱める
    return t;
  }

  /** 現在値を目標へなめらかに近づける（時定数 1/8 秒）。ごく小さい値は 0 に丸める
   *  （VRM の overrideBlink: block は重みが 0 でない限りまばたきを止めるため、残りかすを残さない） */
  function smooth(current, target, dt) {
    const a = 1 - Math.exp(-dt * 8);
    for (const k in target) {
      const v = (current[k] || 0) + (target[k] - (current[k] || 0)) * a;
      current[k] = v < 0.002 && target[k] === 0 ? 0 : v;
    }
    return current;
  }

  /** 表情の重み → そのVRMで使える表情名の重み。has(name) はその表情があるか */
  function resolve(w, has) {
    const out = {};
    const add = (n, x) => { if (x > 0) out[n] = Math.min(1, (out[n] || 0) + x); };
    for (const n of NAMES) {
      const x = w[n] || 0;
      if (x <= 0) continue;
      if (has(n)) add(n, x);
      else if (FALLBACK[n]) for (const k in FALLBACK[n]) if (has(k)) add(k, x * FALLBACK[n][k]);
    }
    return out;
  }

  /** まばたき。閉じ0.07秒・保持0.04秒・開き0.12秒、2〜4.5秒ごと、20%で2回続けて */
  function createBlink() { return { next: 1.5, t: -1, double: false }; }
  function stepBlink(s, dt, wall, rand = Math.random) {
    if (s.t < 0 && wall > s.next) s.t = 0;
    let v = 0;
    if (s.t >= 0) {
      s.t += dt;
      v = s.t < 0.07 ? s.t / 0.07 : s.t < 0.11 ? 1 : Math.max(0, 1 - (s.t - 0.11) / 0.12);
      if (s.t > 0.23) {
        s.t = -1;
        if (!s.double && rand() < 0.2) { s.double = true; s.next = wall + 0.12; }
        else { s.double = false; s.next = wall + 2 + rand() * 2.5; }
      }
    }
    return v;
  }
  /** 笑顔の目：happy の中の「目の形」のモーフか（名前で判断。口・眉・頬は入れない） */
  function isEyeMorph(name) {
    const n = String(name || '').toLowerCase();
    if (/mouth|口|mth|brow|眉|cheek|頬|tongue|舌|teeth|歯/.test(n)) return false;
    return /blink|brink|eye|wink|まばたき|笑い目|目|閉じ|^fcl_eye/.test(n);
  }
  /** 笑顔の目を足す強さ。happy が弱く（例 0.45）ても目はしっかり閉じる（h×2.5 で 1）。happy 自身の目の分（h）は引く */
  function smileEyesWeight(h) {
    const v = Math.max(0, Math.min(1, h || 0));
    return Math.max(0, Math.min(1, v * 2.5) - v);
  }
  /** 目を閉じる表情（happy・wink）の間は、まばたきを弱める */
  function blinkWithHappy(blink, closing) {
    return blink * (1 - Math.min(1, closing * 1.5));
  }

  /** アニメーションに上乗せする首の動き（度）。待機・休憩中のゆらぎ、エモートに合わせたかしげ・うなずき */
  function head(ctx) {
    const w = ctx.wall, s = Math.sin;
    let pitch = 0, yaw = 0, roll = 0;
    if (ctx.mode !== 'exercise' && ctx.mode !== 'leadin') {
      yaw = 3 * s(w * 0.55); roll = 2.5 * s(w * 0.37 + 1); pitch = 1.5 * s(w * 0.8 + 2);
    }
    for (const e of ctx.emotes || []) {
      const k = envelope(e, w);
      if (k <= 0) continue;
      if (e.name === 'wink') roll += 7 * k;
      else if (e.name === 'happy' || e.name === 'sparkle' || e.name === 'surprised') pitch -= 4 * k;
      else if (e.name === 'jito') roll -= 5 * k;
      else if (e.name === 'joy') pitch += 3 * k * s(w * 9);       // うんうん、とうなずく
    }
    pitch += 1.5 * (ctx.speaking || 0) * s(w * 6);
    return { pitch, yaw, roll };
  }

  /* ---------- 視線（アイコンタクトと、細かな目の動き） ---------- */
  /** 視線の決まりごと。どの場面でも基本はカメラ（あなた）を見る。
   *  hold：1 か所を見ている秒数（最短・最長）、jitter：見つめている間の細かなずれ（度）、away：目をそらす割合と角度、
   *  saccade：目が跳ぶ速さ（1 回の秒数）、blinkOnJump：大きく跳んだときにまばたきする割合 */
  const GAZE = {
    hold: { exercise: [1.2, 2.6], other: [0.5, 1.8] },
    jitter: { exercise: 1.0, other: 2.2 },
    away: { rest: 0.22, idle: 0.12, done: 0.08, exercise: 0, leadin: 0, other: 0.05, yaw: 14, pitch: -6 },
    saccade: 0.045, blinkOnJump: 0.35, jumpDeg: 8,
  };
  function createGaze() { return { yaw: 0, pitch: 0, fromYaw: 0, fromPitch: 0, toYaw: 0, toPitch: 0, t: 1, next: 0.8, blink: false, away: false }; }
  /** 視線を 1 歩進める。戻り値 { yaw, pitch }（カメラの方向からのずれ、度。yaw は + で左、pitch は + で上）。
   *  大きく跳んだ瞬間は s.blink が true（まばたきの合図。呼んだ側が消す） */
  function stepGaze(s, dt, mode, rand = Math.random) {
    const d = Math.max(0, Math.min(0.2, Number.isFinite(dt) ? dt : 0));
    s.next -= d;
    if (s.next <= 0) {
      const ex = mode === 'exercise' || mode === 'leadin';
      const h = ex ? GAZE.hold.exercise : GAZE.hold.other, j = ex ? GAZE.jitter.exercise : GAZE.jitter.other;
      const pAway = GAZE.away[mode] ?? GAZE.away.other;
      s.away = !s.away && rand() < pAway;            // 続けてそらさない（そらしたら、次は必ずあなたを見る）
      s.fromYaw = s.yaw; s.fromPitch = s.pitch;
      if (s.away) { s.toYaw = (rand() < 0.5 ? -1 : 1) * GAZE.away.yaw * (0.7 + 0.3 * rand()); s.toPitch = GAZE.away.pitch * (0.5 + 0.5 * rand()); }
      else { s.toYaw = (rand() * 2 - 1) * j; s.toPitch = (rand() * 2 - 1) * j * 0.6; }
      s.t = 0;
      s.next = s.away ? 0.5 + 0.5 * rand() : h[0] + (h[1] - h[0]) * rand();
      if (Math.hypot(s.toYaw - s.fromYaw, s.toPitch - s.fromPitch) > GAZE.jumpDeg && rand() < GAZE.blinkOnJump) s.blink = true;
    }
    if (s.t < 1) {
      s.t = Math.min(1, s.t + d / GAZE.saccade);
      const k = s.t * s.t * (3 - 2 * s.t);
      s.yaw = s.fromYaw + (s.toYaw - s.fromYaw) * k; s.pitch = s.fromPitch + (s.toPitch - s.fromPitch) * k;
    }
    return { yaw: s.yaw, pitch: s.pitch };
  }

  /* ---------- 判定・コンボへの反応 ---------- */
  /** 反応の決まりごと：PERFECT の反応は 1.2 秒に 1 回まで（毎回だと落ち着かない）、コンボの区切り、MISS が続いたときの励まし */
  const REACT = { perfectGap: 1.2, combos: [5, 10, 20, 30, 50, 100], missRun: 2 };
  function createReact() { return { lastPerfect: -Infinity, missRun: 0, cheered: 0 }; }
  /** 判定 kind（'perfect' | 'good' | 'ok' | 'miss'）・コンボ combo・時刻 wall・レップの最中か active から、出す反応を決める。
   *  戻り値：[{ emote, dur, peak } | { gesture, dur } | { popup, color } | { line }] の配列（何もしなければ空）。
   *  身ぶり（腕を使うもの）は、レップの最中（active）には出さない（フォームを崩さない。顔と首だけ） */
  function reactTo(m, kind, combo, wall, active) {
    const out = [];
    if (kind === 'miss' || kind === 'ok') {
      m.missRun++;
      // MISS が続いても責めない：やさしくほほえんで、首をかしげる。声かけは 1 回だけ（続けば、また 3 回あと）
      if (m.missRun === REACT.missRun || (m.missRun > REACT.missRun && (m.missRun - REACT.missRun) % 3 === 0)) {
        out.push({ emote: 'relaxed', dur: 1.6, peak: 0.9 }, { gesture: 'tilt', dur: 1.2 });
        out.push({ popup: m.missRun === REACT.missRun ? 'だいじょうぶ、音に合わせて！' : 'いっしょに、ゆっくり！' });      // 色・置き場所は画面の側で決める
      }
      return out;
    }
    const wasMissing = m.missRun >= REACT.missRun;
    m.missRun = 0;
    if (wasMissing) { out.push({ emote: 'joy', dur: 1.2, peak: 0.9 }, { gesture: 'nod', dur: 0.8 }); return out; }     // 戻ってこられたら、うれしそうに
    if (REACT.combos.includes(combo)) {
      const big = combo >= 20, mid = combo >= 10;
      out.push({ emote: big ? 'sparkle' : mid ? 'sparkle' : 'joy', dur: big ? 2 : 1.4, peak: 1 });
      // レップの最中は首だけ。大きなコンボのガッツポーズは、レップが終わって腕が空いたときに出す（defer）
      if (active) { out.push({ gesture: 'nod', dur: 0.9 }); if (big) out.push({ gesture: 'fistPump', dur: 1.1, defer: true }); }
      else out.push({ gesture: big ? 'fistPump' : 'tilt', dur: big ? 1.1 : 0.9 });
      if (big) out.push({ emote: 'wink', dur: 1.2, peak: 0.9 });
      m.cheered = combo;
      return out;
    }
    if (kind === 'perfect' && wall - m.lastPerfect >= REACT.perfectGap) {
      m.lastPerfect = wall;
      out.push({ emote: 'happy', dur: 0.6, peak: 0.45 }, { gesture: 'nod', dur: 0.5 });
    }
    return out;
  }

  TC.face = { NAMES, FALLBACK, GAZE, REACT, envelope, targets, smooth, resolve, createBlink, stepBlink, blinkWithHappy, isEyeMorph, smileEyesWeight, head, createGaze, stepGaze, createReact, reactTo };
})(typeof window !== 'undefined' ? window : globalThis);
