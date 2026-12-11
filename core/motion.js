/* トレーナーさん core：動きの「生きている感じ」（呼吸・拍に合わせたリズム・切り替えのなめらかさ）の計算
 * three.js に依存しない。角度は度、時刻は秒。three.js 側（ui/motion.js）・Unity 側のどちらも、この値を骨に上乗せするだけ。
 *
 * 考え方（docs/SPEC.md 16 章）
 *  - 上乗せは小さく（最大でも数度）。お手本のフォームを崩さないよう、運動中（レップの最中）は呼吸だけを弱く
 *  - 呼吸の速さは、直前の運動の強さ（effort）で変える：運動のあとは速く深く、落ち着くとゆっくり
 *  - 拍（BGM、無ければ種目の拍）に合わせて、合図・休憩・待機の間に、うなずき・肩の上下・体の横揺れ
 *  - 切り替えは、前の姿勢を写しておき、決まった時間でなめらかに（ease）移る
 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /* ---------- 決まりごとの値（テストで固定する） ---------- */
  /** 場面ごとの上乗せの強さ。breath：呼吸、rhythm：拍のリズム、sway：ゆっくりした体の揺れ */
  const MODE_AMP = {
    idle:     { breath: 1, rhythm: 0.5, sway: 1 },
    intro:    { breath: 1, rhythm: 0.6, sway: 0.8 },
    leadin:   { breath: 0.8, rhythm: 1, sway: 0.4 },          // 合図（よーい・3・2・1）：拍に合わせてうなずく
    exercise: { breath: 0.35, rhythm: 0, sway: 0, arms: 0 },  // レップの最中：フォームを崩さない（腕の身ぶりもしない）
    finish:   { breath: 1.2, rhythm: 0.6, sway: 0.4 },        // セットの終わりの励まし
    rest:     { breath: 1.3, rhythm: 0.7, sway: 0.7 },        // 休憩：息が上がっている＋リズムを取る
    fistbump: { breath: 0.6, rhythm: 0, sway: 0, arms: 0 },
    done:     { breath: 1, rhythm: 0.8, sway: 0.6 },
  };
  /** 呼吸：1 回の秒数（落ち着いているとき → いちばん息が上がったとき）、胸・肩の角度（度） */
  const BREATH = { calm: 3.8, hard: 1.9, chest: 1.6, shoulder: 1.2, spine: 0.6, hardDepth: 1.8 };
  /** リズム：うなずき・肩の上下・横揺れ（度） */
  const RHYTHM = { nod: 2.6, shoulder: 1.4, bounce: 1.0, roll: 1.8 };
  /** ゆっくりした揺れ（周期の秒数・角度） */
  const SWAY = { period: 6.5, roll: 1.4, yaw: 1.8 };
  /** 運動の強さ（effort）：運動中に上がり、休むと下がる（それぞれの時定数、秒） */
  const EFFORT = { rise: 40, fall: 30 };
  /** 切り替えの秒数：ふつう、待機⇔運動、身ぶり（グータッチなど） */
  const FADE = { normal: 0.3, toExercise: 0.45, fromExercise: 0.5, gesture: 0.25, toIdle: 0.6 };

  /** 運動の強さを 1 歩進める。active：レップの最中か、met：その種目の METs（強さの目安。3〜10） */
  function stepEffort(e, dt, active, met = 5) {
    const d = Number.isFinite(dt) ? clamp(dt, 0, 1) : 0;
    const target = active ? clamp((met - 2) / 8, 0.15, 1) : 0;
    const tau = target > e ? EFFORT.rise : EFFORT.fall;
    return e + (target - e) * (1 - Math.exp(-d / tau));
  }
  /** 呼吸の 1 回の秒数（effort 0〜1） */
  function breathPeriod(effort) {
    return BREATH.calm + (BREATH.hard - BREATH.calm) * clamp(effort, 0, 1);
  }
  /** 吸う・吐くの形：0〜1 の位相 → −1〜1。吸う（前の 4 割）は速く、吐く（後の 6 割）はゆっくり */
  function breathShape(ph) {
    const p = ((ph % 1) + 1) % 1;
    return p < 0.4 ? -Math.cos(Math.PI * p / 0.4) : Math.cos(Math.PI * (p - 0.4) / 0.6);
  }
  /** 拍の中のうなずきの形：拍の頭で下がり、すぐ戻る（0〜1 の位相 → 0〜1） */
  function beatPulse(ph) {
    const p = ((ph % 1) + 1) % 1;
    return Math.exp(-p * 7) * (1 - Math.exp(-p * 60));
  }
  /** 拍の位置：grid { origin, beat }（秒）と今の時刻 → { phase（0〜1）, index（何拍目）}。grid が無ければ null */
  function beatAt(grid, now) {
    if (!grid || !(grid.beat > 0) || !Number.isFinite(now)) return null;
    const x = (now - grid.origin) / grid.beat, i = Math.floor(x);
    return { phase: x - i, index: i };
  }

  /** 上乗せする骨の回転（度。[x（前へ倒す +）, y（左を向く +）, z（左へ傾く +）]）。
   *  ctx：{ t（ふだんの時計、秒）, breathPhase（呼吸の位相 0〜1）, effort, beat（beatAt の結果か null）, mode, amp（利用者の設定 0〜1.5、既定 1）, speaking } */
  /** 場面ごとの強さ（breath・rhythm・sway・arms。arms は腕の身ぶりを出してよいか 0〜1）を、時定数 tau 秒でなめらかに追う。
   *  場面が変わった瞬間に上乗せが段差で変わらないように（state はこの関数が書きかえる） */
  function smoothWeights(state, mode, dt, tau = 0.3) {
    const m = MODE_AMP[mode] || MODE_AMP.idle, k = 1 - Math.exp(-clamp(Number.isFinite(dt) ? dt : 0, 0, 1) / tau);
    for (const key of ['breath', 'rhythm', 'sway', 'arms']) {
      const want = m[key] ?? 1;
      state[key] = state[key] == null ? want : state[key] + (want - state[key]) * k;
    }
    return state;
  }
  function additive(ctx) {
    const m = ctx.weights || MODE_AMP[ctx.mode] || MODE_AMP.idle, amp = clamp(ctx.amp == null ? 1 : ctx.amp, 0, 1.5);
    const out = { hips: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], leftShoulder: [0, 0, 0], rightShoulder: [0, 0, 0], leftUpperArm: [0, 0, 0], rightUpperArm: [0, 0, 0], leftLowerArm: [0, 0, 0], rightLowerArm: [0, 0, 0] };
    // amp（設定「呼吸・リズムの揺れ」）は呼吸・揺れ・リズムだけに掛ける。ほめる・はげます身ぶりは 0 でも出す
    // 呼吸：吸うと胸が起き、肩が上がる。息が上がっているほど深く
    const depth = 1 + (BREATH.hardDepth - 1) * clamp(ctx.effort || 0, 0, 1);
    const b = breathShape(ctx.breathPhase || 0) * m.breath * depth * amp;
    out.chest[0] -= BREATH.chest * 0.5 * b; out.spine[0] -= BREATH.spine * 0.5 * b;
    out.leftShoulder[2] += BREATH.shoulder * 0.5 * b; out.rightShoulder[2] -= BREATH.shoulder * 0.5 * b;
    out.head[0] += BREATH.chest * 0.25 * b;                   // 頭は少しだけ戻して、顔の向きを保つ
    // ゆっくりした揺れ（重心を左右に移す感じ）
    if (m.sway > 0) {
      const w = 2 * Math.PI * (ctx.t || 0) / SWAY.period, s = m.sway * amp;
      out.hips[2] += SWAY.roll * Math.sin(w) * s; out.spine[2] -= SWAY.roll * 0.6 * Math.sin(w) * s;
      out.hips[1] += SWAY.yaw * 0.5 * Math.sin(w * 0.5) * s; out.head[2] -= SWAY.roll * 0.4 * Math.sin(w + 0.6) * s;
    }
    // 拍のリズム：拍の頭で軽くうなずく・肩が弾む。2 拍で左右に体を揺らす
    if (m.rhythm > 0 && ctx.beat) {
      const r = m.rhythm * amp, pulse = beatPulse(ctx.beat.phase);
      const swing = Math.sin(Math.PI * ((((ctx.beat.index % 2) + 2) % 2) + ctx.beat.phase));    // 2 拍で一往復
      out.head[0] += RHYTHM.nod * pulse * r * (ctx.speaking ? 0.4 : 1);
      out.neck[0] += RHYTHM.nod * 0.35 * pulse * r;
      out.leftShoulder[2] += RHYTHM.shoulder * pulse * r; out.rightShoulder[2] -= RHYTHM.shoulder * pulse * r;
      out.spine[2] += RHYTHM.roll * 0.5 * swing * r; out.hips[2] -= RHYTHM.roll * 0.3 * swing * r;
      out.chest[0] += RHYTHM.bounce * pulse * r;
    }
    // 身ぶり（反応）：首のうなずき・かしげは、いつでも。腕を使うもの（ガッツポーズ）は、レップの最中には出さない
    for (const g of ctx.gestures || []) {
      const k = gestureEnvelope(g, ctx.t);
      if (k <= 0) continue;
      const G = GESTURE[g.name]; if (!G) continue;
      const gate = G.arms ? clamp(m.arms ?? 1, 0, 1) : 1;            // 腕の身ぶりは、レップの最中・グータッチでは出さない（なめらかに閉じる）
      if (gate <= 0) continue;
      // wave：腕を上げたまま、1 秒に wave 回だけ小さく弾ませる（向きは変えない）
      const f = k * gate * (G.wave ? 1 + 0.15 * Math.sin(Math.PI * 2 * G.wave * (ctx.t - g.t0)) : 1);
      for (const bone in G.add) if (out[bone]) for (let i = 0; i < 3; i++) out[bone][i] += G.add[bone][i] * f;
    }
    return out;
  }
  /** 身ぶりの形（度）。wave があれば、その回数だけ往復する */
  const GESTURE = {
    nod:      { add: { head: [7, 0, 0], neck: [3, 0, 0] }, wave: 0 },
    tilt:     { add: { head: [0, 0, 9], neck: [0, 0, 3] } },
    // 腕の身ぶりは、腕を下ろした姿勢（待機・休憩）に掛ける前提。正規化した骨の、その骨の向きでの回転（度・YXZ）。
    // VRM の正規化した骨（体は +Z を向く）では、右腕は +Y で前へ、−Z で横へ上がる。前腕は +Y で前へ曲がる。左腕は Y・Z の符号が逆。
    // 実際のモデルで確かめた手の位置（肩から）：fistPump の右手は 上 6cm・前 20cm、cheer の両手は 肩の高さ・前 26cm
    fistPump: { arms: true, add: { rightUpperArm: [0, 40, -35], rightLowerArm: [0, 100, 0], rightShoulder: [0, 0, -4], head: [-3, 0, -4], spine: [0, 0, -2] } },
    cheer:    { arms: true, add: { leftUpperArm: [0, -35, 30], leftLowerArm: [0, -70, 0], rightUpperArm: [0, 35, -30], rightLowerArm: [0, 70, 0], head: [-4, 0, 0] }, wave: 2 },
  };
  /** 身ぶり g = { name, t0, dur } の時刻 t での強さ（立ち上がり 0.15 秒・消え際 0.3 秒、なめらかに） */
  function gestureEnvelope(g, t) {
    const x = t - g.t0;
    if (!(x >= 0) || x > g.dur) return 0;
    const k = Math.min(1, x / 0.15, (g.dur - x) / 0.3);
    return k * k * (3 - 2 * k);
  }

  /** 切り替えの秒数（前の場面 → 次の場面。from・to は 'exercise'・'gesture'・'idle'・'other'） */
  function fadeSeconds(from, to) {
    if (to === 'gesture' || from === 'gesture') return FADE.gesture;
    if (to === 'exercise' && from !== 'exercise') return FADE.toExercise;
    if (from === 'exercise' && to !== 'exercise') return FADE.fromExercise;
    if (to === 'idle') return FADE.toIdle;
    return FADE.normal;
  }
  /** なめらかな移り方（0〜1 → 0〜1。始めと終わりの速さ・加速が 0。smootherstep） */
  function ease(k) {
    const x = clamp(k, 0, 1);
    return x * x * x * (x * (x * 6 - 15) + 10);
  }

  TC.motion = { GESTURE, gestureEnvelope, MODE_AMP, smoothWeights, BREATH, RHYTHM, SWAY, EFFORT, FADE, stepEffort, breathPeriod, breathShape, beatPulse, beatAt, additive, fadeSeconds, ease };
})(typeof window !== 'undefined' ? window : globalThis);
