/* トレーナーさん core：カメラの姿勢検出の結果から、動きの深さ（0＝始めの姿勢、1＝お手本のいちばん深い姿勢）を求める
 * エンジン非依存（DOM・three.js・カメラを使わない）。Unity へは C# でそのまま書き直せる。
 *
 * 入力は「関節の位置」だけ。姿勢検出（MediaPipe の Pose Landmarker など、33 点を返すもの）の結果でも、
 * お手本のモーションを骨組みに当てはめた結果でも、同じ計算に通す。
 *
 * 考え方：
 *  1. 関節の位置から、体の大きさやカメラとの距離に左右されない「特徴」（ひざ・股関節・ひじの曲がり、腕の上がり、上体の傾き、脚の開き、腰の高さ）を出す
 *  2. お手本の「始めの姿勢」と「いちばん深い姿勢」の特徴の差を、その種目の動きの向きとする（種目ごとの決め打ちの式は持たない。取り込んだモーションにもそのまま使える）
 *  3. 利用者の特徴を、その向きに沿って測ったものが深さ。1.0 でお手本と同じ深さ
 *  4. 深さを core/sensor.js のピーク検出に通すと、回数とタイミングが出る（Joy-Con やリングコンと同じ道筋）
 *
 * 左右を交互に動かす種目（足踏み・もも上げ・ジャブとクロス など。1 レップ＝左と右）は、始めと真ん中の姿勢が同じになるので、
 * 上の 2 の代わりに「左右の差（左 − 右）」がいちばん大きくなる姿勢を動きの向きにする。左でも右でも同じ大きさになるよう絶対値を取り、
 * 1 レップに 2 回（左と右）数える。利用者がお手本と反対の足から始めても（鏡のようにまねても）同じ結果になる。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
  /** 2 つのベクトルのなす角（度） */
  function ang(u, v) {
    const l = vlen(u) * vlen(v);
    if (!(l > 1e-9)) return 0;          // 長さ 0 や、数でない値（NaN）のときも 0
    return Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / l))) * 180 / Math.PI;
  }
  /** 関節 b の曲がり（度）。まっすぐ伸びていれば 0 */
  const flex = (a, b, c) => 180 - ang(sub(a, b), sub(c, b));

  /** 姿勢検出の 33 点の番号（MediaPipe Pose Landmarker の並び） */
  const LM = { nose: 0, ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };
  const KEYS = Object.keys(LM);
  /** 姿勢検出の「ワールド座標」（腰の中心が原点・x は画像の右＝本人の左・y は下・z は奥、単位 m）から、使う関節を取り出す。
   *  向きを、お手本の骨組みと同じ（左 +X・上 +Y・カメラ側 +Z）にそろえる。v は見えている確からしさ（0〜1） */
  function jointsFromLandmarks(lm) {
    const J = {};
    // 数でない座標（NaN など）が来た点は、見えていない点として扱う（1 コマでも混ざると、ならした値がずっと NaN のままになる）
    for (const k of KEYS) {
      const p = lm && lm[LM[k]], ok = !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
      J[k] = ok ? { p: [p.x, -p.y, -p.z], v: p.visibility == null ? 1 : (Number.isFinite(p.visibility) ? p.visibility : 0) } : { p: [0, 0, 0], v: 0 };
    }
    return J;
  }
  /** 骨組みの骨の位置（VRM の人型の骨の名前 → [x, y, z]）から、同じ形の関節を作る */
  const BONE_OF = { ls: 'leftUpperArm', rs: 'rightUpperArm', le: 'leftLowerArm', re: 'rightLowerArm', lw: 'leftHand', rw: 'rightHand',
    lh: 'leftUpperLeg', rh: 'rightUpperLeg', lk: 'leftLowerLeg', rk: 'rightLowerLeg', la: 'leftFoot', ra: 'rightFoot', nose: 'head' };
  function jointsFromBones(pos) {
    const J = {};
    for (const k of KEYS) { const p = pos[BONE_OF[k]]; J[k] = p ? { p: p.slice(0, 3), v: 1 } : { p: [0, 0, 0], v: 0 }; }
    return J;
  }
  /** 関節を、姿勢検出のワールド座標の形（33 点・腰の中心が原点・y 下・z 奥）に直す（確認用。jointsFromLandmarks の逆） */
  function landmarksFromJoints(J) {
    const c = mid(J.lh.p, J.rh.p), out = [];
    for (let i = 0; i < 33; i++) out.push({ x: 0, y: 0, z: 0, visibility: 0 });
    for (const k of KEYS) { const p = J[k].p; out[LM[k]] = { x: p[0] - c[0], y: -(p[1] - c[1]), z: -(p[2] - c[2]), visibility: J[k].v }; }
    return out;
  }

  /** 正規化された人型のローカル回転（骨 → [x, y, z, w]）と腰の位置から、core/vrma.js の骨組みでの各骨のワールド位置を求める */
  function bonePositions(rot, hips) {
    const SK = TC.vrma.SKELETON, M = TC.retarget.math, W = {}, P = {};
    for (const b of TC.vrma.BONES) {
      const p = SK[b][0], l = rot[b] || [0, 0, 0, 1];
      if (!p) { W[b] = l; P[b] = hips ? hips.slice(0, 3) : SK[b].slice(1); continue; }
      W[b] = M.qmul(W[p], l);
      const o = M.qrot(W[p], [SK[b][1] - SK[p][1], SK[b][2] - SK[p][2], SK[b][3] - SK[p][3]]);
      P[b] = [P[p][0] + o[0], P[p][1] + o[1], P[p][2] + o[2]];
    }
    return P;
  }

  /* ---------- 特徴 ---------- */
  const FEATURES = ['kneeL', 'kneeR', 'hipL', 'hipR', 'elbowL', 'elbowR', 'armL', 'armR', 'lean', 'spread', 'height'];
  const SWAP = { kneeL: 'kneeR', kneeR: 'kneeL', hipL: 'hipR', hipR: 'hipL', elbowL: 'elbowR', elbowR: 'elbowL', armL: 'armR', armR: 'armL' };
  /** 関節から特徴を出す。見えていない関節を使う特徴は null。
   *  kneeL/R・hipL/R・elbowL/R：曲がり（度。伸びていれば 0）　armL/R：腕の上がり（度。体の横に下ろして 0、真上で 180）
   *  lean：上体の傾き（度。まっすぐ立って 0）　spread：左右の太もものなす角（度）　height：腰の高さ（足首からの高さ ÷ 脚の長さ × 100。立って 100 くらい） */
  function features(J, minVis = 0.5) {
    const ok = (...k) => k.every((n) => J[n] && J[n].v >= minVis), P = (n) => J[n].p, f = {};
    f.kneeL = ok('lh', 'lk', 'la') ? flex(P('lh'), P('lk'), P('la')) : null;
    f.kneeR = ok('rh', 'rk', 'ra') ? flex(P('rh'), P('rk'), P('ra')) : null;
    f.hipL = ok('ls', 'lh', 'lk') ? flex(P('ls'), P('lh'), P('lk')) : null;
    f.hipR = ok('rs', 'rh', 'rk') ? flex(P('rs'), P('rh'), P('rk')) : null;
    f.elbowL = ok('ls', 'le', 'lw') ? flex(P('ls'), P('le'), P('lw')) : null;
    f.elbowR = ok('rs', 're', 'rw') ? flex(P('rs'), P('re'), P('rw')) : null;
    f.armL = ok('ls', 'le', 'lh') ? ang(sub(P('le'), P('ls')), sub(P('lh'), P('ls'))) : null;
    f.armR = ok('rs', 're', 'rh') ? ang(sub(P('re'), P('rs')), sub(P('rh'), P('rs'))) : null;
    f.lean = ok('ls', 'rs', 'lh', 'rh') ? ang(sub(mid(P('ls'), P('rs')), mid(P('lh'), P('rh'))), [0, 1, 0]) : null;
    f.spread = ok('lh', 'lk', 'rh', 'rk') ? ang(sub(P('lk'), P('lh')), sub(P('rk'), P('rh'))) : null;
    if (ok('lh', 'rh', 'lk', 'rk', 'la', 'ra')) {
      const leg = (vlen(sub(P('lh'), P('lk'))) + vlen(sub(P('lk'), P('la'))) + vlen(sub(P('rh'), P('rk'))) + vlen(sub(P('rk'), P('ra')))) / 2;
      f.height = leg > 1e-6 ? 100 * (mid(P('lh'), P('rh'))[1] - mid(P('la'), P('ra'))[1]) / leg : null;
    } else f.height = null;
    return f;
  }

  /* ---------- お手本との比べ方 ---------- */
  const MIN_DELTA = 8;          // これより小さな変化しかない特徴は、その種目では使わない（検出の揺れに埋もれるため）
  const MIN_STRENGTH = 40;      // 動きの大きさ（使う特徴の変化をまとめた大きさ。度）がこれより小さい種目は、カメラでは数えない（検出の揺れで数え間違えるため）
  const MIN_COVER = 0.2;        // 動きの大きさのうち、これ以上の割合が見えていないと、深さを出さない（脚がまったく映っていない など）
  const ALT_MISMATCH = 0.35;    // 「半分ずらして左右を入れ替えた動き」との食い違いが、左右の差の大きさのこの割合以下なら、左右交互の種目とみなす
  const PAIRS = [['kneeL', 'kneeR'], ['hipL', 'hipR'], ['elbowL', 'elbowR'], ['armL', 'armR']];
  /** お手本の「始めの姿勢」と「いちばん深い姿勢」の特徴から、その種目の動きの向きを作る。
   *  kind 'single'：1 レップにいちばん深いところが 1 回（per = 1）
   *  usable が false のものは、動きが小さすぎてカメラでは数えられない（かかと上げ など） */
  function exemplar(fStart, fDeep) {
    const keys = [], delta = {};
    let norm = 0;
    for (const k of FEATURES) {
      if (fStart[k] == null || fDeep[k] == null) continue;
      const d = fDeep[k] - fStart[k];
      if (Math.abs(d) < MIN_DELTA) continue;
      keys.push(k); delta[k] = d; norm += d * d;
    }
    const strength = Math.sqrt(norm);
    return { kind: 'single', per: 1, peak: null, f0: { ...fStart }, delta, keys, strength, usable: keys.length > 0 && strength >= MIN_STRENGTH };
  }
  /** 1 レップぶんの特徴の並びから、動きの向きを作る。
   *  samples：モーションの中の位置 i / n（始めの姿勢が 0。n は 4 以上の偶数）での特徴。deepRatio：いちばん深い姿勢の位置（メニューの anim_down_ratio）。
   *  fDeep：その位置ちょうどの特徴（省略すると、いちばん近い samples を使う）
   *  ふつうの種目は exemplar（始め → いちばん深い姿勢）と同じ。
   *  左右を交互に動かす種目（半分ずらして左右を入れ替えると、ほぼ同じ動きになるもの）は kind 'alt'・per = 2：
   *    sides … 2 つの極み（「左 − 右」の差がいちばん大きい姿勢と、その反対側でいちばん大きい姿勢）。それぞれ { pos（モーションの中の位置）, keys, delta（その姿勢での左右の差） }。pos の小さい順
   *    peak / peak2 … sides[0].pos / sides[1].pos。keys / delta … sides[0] のもの */
  function exemplarCycle(samples, deepRatio, fDeep) {
    const n = samples.length, h = n >> 1;
    const single = exemplar(samples[0], fDeep || samples[Math.round(deepRatio * n) % n]);
    // profile：お手本そのものを測ったときの値の並び（モーションの中の位置 i / n での値）。動きの速さに合わせた補正（createTracker）に使う
    const withProfile = (ex) => { ex.profile = samples.map((f) => { const m = ex.usable ? measure(ex, f, false) : null; return m ? m.v : 0; }); return ex; };
    if (n < 4 || n % 2) return withProfile(single);
    const amp2 = [];
    let mis = 0;
    for (let i = 0; i < n; i++) {
      let s = 0, d = 0;
      for (const [l, r] of PAIRS) { const a = samples[i][l], b = samples[i][r]; if (a != null && b != null) s += (a - b) * (a - b); }
      amp2.push(s);
      const m = samples[(i + h) % n];
      for (const k of FEATURES) { const x = samples[i][k], y = m[SWAP[k] || k]; if (x != null && y != null) d += (x - y) * (x - y); }
      mis += Math.sqrt(d) / n;
    }
    let iMax = 0;
    for (let i = 1; i < n; i++) if (amp2[i] > amp2[iMax]) iMax = i;
    if (mis > ALT_MISMATCH * Math.sqrt(amp2[iMax])) return withProfile(single);
    // 反対側の極み：いちばん大きい位置から 1/4〜3/4 進んだ範囲で、いちばん大きいところ
    let jMax = (iMax + h) % n;
    for (let d = Math.ceil(n / 4); d <= Math.floor(3 * n / 4); d++) { const j = (iMax + d) % n; if (amp2[j] > amp2[jMax]) jMax = j; }
    const side = (i) => {
      // いちばん大きい位置を、前後の値から細かく求める（放物線の頂点）
      const a = amp2[(i + n - 1) % n], b = amp2[i], c = amp2[(i + 1) % n], den = a - 2 * b + c;
      const frac = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0;
      const keys = [], delta = {};
      let norm = 0;
      for (const [l, r] of PAIRS) {
        const x = samples[i][l], y = samples[i][r];
        if (x == null || y == null || Math.abs(x - y) < MIN_DELTA) continue;
        keys.push(l); delta[l] = x - y; norm += (x - y) * (x - y);
      }
      return { pos: ((((i + frac) / n) % 1) + 1) % 1, keys, delta, norm };
    };
    const s1 = side(iMax), s2 = side(jMax);
    let dot = 0;
    for (const k of s1.keys) if (s2.delta[k] != null) dot += s1.delta[k] * s2.delta[k];
    const strength = Math.sqrt(Math.min(s1.norm, s2.norm)) / Math.SQRT2;       // 左右の差は 2 つの値の差なので、揺れも √2 倍。ふつうの種目と比べられるよう √2 で割る
    if (strength < MIN_STRENGTH || !(dot < 0)) return withProfile(single);     // 2 つの極みが反対向きでなければ、交互ではない
    const sides = [s1, s2].sort((x, y) => x.pos - y.pos).map((x) => ({ pos: x.pos, keys: x.keys, delta: x.delta }));
    // ratio：sides[1] の極みを sides[0] の向きで測ったときの大きさ（左右が同じ形なら 1。ジャブとクロスのように大きさが違うと 1 から離れる）
    const m = along(sides[0].keys, sides[0].delta, (k) => sides[1].delta[k] == null ? 0 : sides[1].delta[k]);
    return withProfile({ kind: 'alt', per: 2, sides, ratio: m ? Math.abs(m.v) : 1, peak: sides[0].pos, peak2: sides[1].pos, f0: null, delta: sides[0].delta, keys: sides[0].keys, strength, usable: true });
  }
  /** profile（モーションの中の位置で並んだ値）を、時間で等間隔に並べ直す（1 レップを count 個に分ける）。
   *  map：{ downFrac（前半の時間の割合）, downRatio（モーションの中で前半が占める割合） }。省略すると、そのまま */
  const TOP_SHARE = 0.9;        // 極みの時刻を決めるのに使う、山の上のほうの範囲（最大の何割以上か）
  function timeWave(ex, map, count = 96) {
    const pr = ex.profile, n = pr ? pr.length : 0, out = [];
    if (!n) return null;
    for (let j = 0; j < count; j++) {
      const ph = j / count, pos = map ? TC.timeline.phaseToClipTime(ph, { downFrac: map.downFrac, downRatio: map.downRatio, offset: 0 }, 1) : ph;
      const x = pos * n, i = Math.floor(x), k = x - i;
      out.push(pr[i % n] + (pr[(i + 1) % n] - pr[i % n]) * k);
    }
    return out;
  }
  /** お手本の波（timeWave。1 レップぶん）の「極みの位置」（0〜1。レップの中の時間の割合）。波が無い・山が無ければ null。
   *  いちばん高い山の、上のほう（最大の TOP_SHARE 以上が続く範囲）の重みつきの真ん中。利用者の極みの時刻（pushCount）と同じ求め方にしてある。
   *  ふつうは前半の終わり（downFrac）と同じになる。いちばん深い姿勢のあたりで値が長く高いままの動き（バーピー：板の姿勢でしばらく止まる）では、
   *  その真ん中になる（前半の終わりを極みとすると、お手本どおりに動いても、いつも 0.2〜0.3 秒「早い」と判定されてしまう） */
  function wavePeak(wave) {
    const n = wave ? wave.length : 0;
    if (!n) return null;
    let b = 0;
    for (let i = 1; i < n; i++) if (wave[i] > wave[b]) b = i;
    if (!(wave[b] > 0)) return null;
    const th = TOP_SHARE * wave[b];
    let num = 0, den = 0;
    for (let d = 0; d < n; d++) { const v = wave[(b + d) % n]; if (!(v > th)) break; num += (v - th) * d; den += v - th; }
    for (let d = 1; d < n; d++) { const v = wave[(((b - d) % n) + n) % n]; if (!(v > th)) break; num -= (v - th) * d; den += v - th; }
    const pos = (b + (den > 0 ? num / den : 0)) / n;
    return ((pos % 1) + 1) % 1;
  }
  /** 時間で並んだお手本の値 wave（1 レップぶん）を、長さ tau 秒でならしたとき、山がどれだけ低く（gain）・遅く（lag 秒）なるか。
   *  戻り値 { plus: { gain, lag }, minus: … }。plus は正の山、minus は負の山（左右交互の種目の反対側。無ければ null） */
  function smoothingEffect(wave, repDur, tau) {
    const m = wave.length, sub = Math.max(1, Math.ceil(repDur / m / 0.004)), n = m * sub, dt = repDur / n, k = 1 - Math.exp(-dt / tau);
    const x = new Array(n), y = new Array(n);
    for (let i = 0; i < n; i++) { const j = Math.floor(i / sub), f = (i % sub) / sub; x[i] = wave[j] + (wave[(j + 1) % m] - wave[j]) * f; }
    let v = x[0];
    for (let c = 0; c < 3; c++) for (let i = 0; i < n; i++) { v += (x[i] - v) * k; if (c === 2) y[i] = v; }
    const top = (a, sg) => { let b = 0; for (let i = 1; i < n; i++) if (sg * a[i] > sg * a[b]) b = i; return b; };
    const one = (sg) => {
      const i0 = top(x, sg), i1 = top(y, sg);
      if (!(sg * x[i0] > 0.2)) return null;
      let d = (i1 - i0) * dt;
      if (d < -repDur / 2) d += repDur; else if (d > repDur / 2) d -= repDur;
      return { gain: Math.max(0.05, y[i1] / x[i0]), lag: Math.max(0, d) };
    };
    // 谷がどれだけ浮くか（ふつうの種目用）：ならすと、山が下がるだけでなく、谷（始めの姿勢）も上がる
    let xmin = Infinity, ymin = Infinity;
    for (let i = 0; i < n; i++) { if (x[i] < xmin) xmin = x[i]; if (y[i] < ymin) ymin = y[i]; }
    return { plus: one(1), minus: one(-1), floor: Math.max(0, ymin - xmin) };
  }
  /** 重みつきの「真ん中あたりの平均」：値の小さい順に並べ、重みで見て 40%〜60% のところにある値を平均する。
   *  中央値と同じく、少数の外れた値（お手本と違う動かし方をしている部位）に引っぱられない。items は [値, 重み] の並び */
  const MID_LO = 0.4, MID_HI = 0.6;
  function midmean(items, wsum) {
    items.sort((x, y) => x[0] - y[0]);
    const lo = MID_LO * wsum, hi = MID_HI * wsum;
    let acc = 0, num = 0;
    for (const [v, w] of items) {
      const from = Math.max(lo, acc), to = Math.min(hi, acc + w);
      if (to > from) num += v * (to - from);
      acc += w;
    }
    return num / (hi - lo);
  }
  /** 利用者の「始めの姿勢」での値 b を、お手本の始めの値 z0 から大きく離れない範囲（動きの大きさ d の 3 割・最大 25°）に収める。
   *  half：範囲を半分より狭く（1.5 割・最大 10°）する。左右交互の種目で使う（左右の差は、立っているだけならもともと 0 に近いので、大きく直す必要が無い） */
  const BASE_SHARE = 0.3, BASE_MAX = 25, BASE_SHARE_ALT = 0.15, BASE_MAX_ALT = 10, BASE_SHALLOW = 0.1;
  function baseValue(b, z0, d, half) {
    if (b == null || !Number.isFinite(b)) return z0;
    const tol = half ? Math.min(BASE_MAX_ALT, BASE_SHARE_ALT * Math.abs(d)) : Math.min(BASE_MAX, BASE_SHARE * Math.abs(d));
    if (half) return Math.max(z0 - tol, Math.min(z0 + tol, b));
    // 浅い側（深い姿勢と反対の向き）へは、動きの 1 割までしか寄せない。合図の間はふつうに立っていて、始まってから構える人がいる
    // （ランジなど）。立ち姿に 3 割も寄せると、正しい「始めの姿勢」が 3 割近く深く見えて、戻ったと判定できず 1 回も数えられない
    const shallow = Math.min(tol, BASE_SHALLOW * Math.abs(d));
    return d >= 0 ? Math.max(z0 - shallow, Math.min(z0 + tol, b)) : Math.max(z0 - tol, Math.min(z0 + shallow, b));
  }
  /** 利用者の特徴を、お手本の動きの向きに沿って測る。戻り値 { v, e } か、測れなければ null。
   *    v … 0＝始めの姿勢、1＝お手本と同じ深さ　e … 特徴どうしの食い違い（各特徴の「何割まで動いたか」が v からどれだけ離れているかの、重みつき平均）
   *  特徴ごとに「始めの姿勢からいちばん深い姿勢までの何割まで動いたか」を出し、動きの大きい特徴ほど重く見て、真ん中あたりを取る
   *  （たとえばスクワットで腕を前に出さなくても、脚と腰が動いていれば深さは変わらない）。
   *  swap：左右を入れ替えて比べる。base：利用者自身の始めの姿勢での特徴（合図の間に測ったもの。省略可）。人によって違う立ち方や、検出のくせを打ち消す。
   *  左右交互の種目（kind 'alt'）では、左右の差を 2 つの極みそれぞれの向きに沿って測る（s1・s2。その極みと同じ姿勢で +1）。
   *  v は、sides[0] の側にいれば s1、反対側にいれば −s2（+1＝sides[0] の極み、−1＝sides[1] の極み、0＝左右が同じ姿勢）。
   *  swap（鏡のようにまねている人として測る）は、左右の差の符号を逆にして同じことをする */
  function along(keys, delta, value) {
    const items = [];
    let all = 0, seen = 0;
    for (const k of keys) {
      const d = delta[k], w = d * d, x = value(k, d);
      all += w;
      if (x == null) continue;
      items.push([x / d, w]); seen += w;
    }
    if (!(seen > 0) || seen < MIN_COVER * all) return null;
    const v = midmean(items, seen);
    let e = 0;
    for (const [x, w] of items) e += Math.abs(x - v) * w;
    return { v, e: e / seen };
  }
  /** 左右交互の種目の値：sides[0] の側（s1 が正）なら s1、反対側なら −s2（s2 が負のときは 0） */
  const altValue = (s1, s2) => (s1 >= 0 ? s1 : -Math.max(0, s2));
  function measure(ex, f, swap, base) {
    if (ex.kind === 'alt') {
      const diff = (k, d) => {
        const a = f[k], b = f[SWAP[k]];
        if (a == null || b == null) return null;
        return a - b - baseValue(base && base[k] != null && base[SWAP[k]] != null ? base[k] - base[SWAP[k]] : null, 0, d, true);
      };
      const m1 = along(ex.sides[0].keys, ex.sides[0].delta, diff), m2 = along(ex.sides[1].keys, ex.sides[1].delta, diff);
      if (!m1 || !m2) return null;
      const sg = swap ? -1 : 1, s1 = sg * m1.v, s2 = sg * m2.v;
      return { v: altValue(s1, s2), e: s1 >= 0 ? m1.e : m2.e, s1, s2 };
    }
    return along(ex.keys, ex.delta, (k, d) => {
      const kk = swap ? (SWAP[k] || k) : k, v = f[kk];
      return v == null ? null : v - baseValue(base ? base[kk] : null, ex.f0[k], d);
    });
  }
  /** measure の v だけを返す（0＝始めの姿勢、1＝お手本と同じ深さ。測れなければ null） */
  function project(ex, f, swap, base) {
    const m = measure(ex, f, swap, base);
    return m ? m.v : null;
  }

  /** 深さを追いかける入れ物。左右どちらで比べるか（利用者がお手本と反対の足で動くこともある）は、自動で選ぶ：
   *  直近 WINDOW_SECONDS 秒の「振れ幅 − 特徴どうしの食い違い」が大きい方（片足の種目を反対の足でやると、振れ幅が小さくなるか、食い違いが大きくなる） */
  const SMOOTH_SECONDS = 0.08, WINDOW_SECONDS = 3, SWITCH_RATIO = 1.3;
  const ALT_RATIO_LOG = 0.18;   // 左右の極みの大きさの比が、これ（自然対数。約 1.2 倍）より 1 に近ければ「同じ形」として扱う
  /** repDur：1 レップの秒数。base：利用者自身の始めの姿勢での特徴（baseline の結果。省略可）。
   *  ならすと、動きの山は少し低く・遅く見える。そのぶん（gains：山の高さの割合、lags：遅れの秒数）を求めておき、値と時刻を補う。
   *  ・お手本の波（ex.wave。timeWave の結果）があれば、その波を実際にならしてみて求める。鋭い動き（パンチなど）で山が 8 割より低くなるときは、ならす長さ smooth を短くする（0.03 秒まで）
   *  ・波が無ければ、ゆるやかな波（ふつうの種目は 0 と山の間を行き来、左右交互の種目は正負に振れる）として式で求める
   *  ・repDur も無ければ補わない（1 倍・0.08 秒）
   *  gains / lags は [正の山, 負の山]（負の山は、左右交互の種目の反対側）。gain / lag は、いまの側の値 */
  const SMOOTH_STEPS = [0.08, 0.06, 0.045, 0.03], MIN_GAIN = 0.8;
  function createTracker(ex, repDur, base) {
    const tr = { ex, value: 0, t: null, swap: false, hist: [], smooth: SMOOTH_SECONDS, lag: SMOOTH_SECONDS, gain: 1, gains: [1, 1], lags: [SMOOTH_SECONDS, SMOOTH_SECONDS],
      base: base || null, signed: null, s1: 0, s2: 0, alt: { sign: 0, max: 0, plus: 0, minus: 0 }, floor: 0 };
    if (!(repDur > 0)) return tr;
    if (ex.wave && ex.wave.length) {
      for (const tau of SMOOTH_STEPS) {
        const e = smoothingEffect(ex.wave, repDur, tau), p = e.plus || { gain: 1, lag: tau }, q = e.minus || p;
        tr.smooth = tau; tr.gains = [p.gain, q.gain]; tr.lags = [p.lag, q.lag];
        tr.floor = ex.kind === 'alt' ? 0 : Math.min(e.floor || 0, p.gain - 0.05);
        if (Math.min(p.gain, q.gain) >= MIN_GAIN) break;
      }
    } else {
      const w = 2 * Math.PI * SMOOTH_SECONDS / repDur, g = 1 / Math.sqrt(1 + w * w), gain = ex.kind === 'alt' ? g : 0.5 + 0.5 * g, lag = Math.atan(w) * repDur / (2 * Math.PI);
      tr.gains = [gain, gain]; tr.lags = [lag, lag];
      tr.floor = ex.kind === 'alt' ? 0 : 0.5 - 0.5 * g;
    }
    tr.gain = tr.gains[0]; tr.lag = tr.lags[0];
    return tr;
  }
  /** 1 コマぶんの特徴を足す。戻り値 { value（ならした深さ）, raw, swap } か、測れなければ null。
   *  左右交互の種目では、value は左右の差をならしたものの大きさ（左でも右でも、お手本と同じ大きさで 1）。swap は、鏡のようにまねていると判断したとき true。
   *  side は、いまどちらの極みの側にいるか（0 か 1）。crossed は、前のコマから左右が入れ替わったとき true（tPrev は前のコマの時刻） */
  function pushTracker(tr, t, f) {
    const k = tr.t == null ? 1 : 1 - Math.exp(-Math.min(0.5, Math.max(0, t - tr.t)) / tr.smooth);
    if (tr.ex.kind === 'alt') {
      const m = measure(tr.ex, f, false, tr.base);
      if (!m || !Number.isFinite(m.s1) || !Number.isFinite(m.s2)) return null;
      const prev = tr.signed, tPrev = tr.t;
      tr.s1 = prev == null ? m.s1 : tr.s1 + (m.s1 - tr.s1) * k; tr.s2 = prev == null ? m.s2 : tr.s2 + (m.s2 - tr.s2) * k; tr.t = t;
      // 鏡のようにまねているか：左右の極みの大きさが違う種目では、s1 が正の側と負の側の山の高さの比から決める（同じ形の種目では、どちらでも同じ値になる）
      const sign = tr.s1 >= 0 ? 1 : -1, A = tr.alt;
      if (sign !== A.sign) { if (A.sign > 0) A.plus = A.max; else if (A.sign < 0) A.minus = A.max; A.sign = sign; A.max = 0; }
      A.max = Math.max(A.max, Math.abs(tr.s1));
      const lr = Math.log(tr.ex.ratio || 1);
      if (Math.abs(lr) > ALT_RATIO_LOG && A.plus > 0.25 && A.minus > 0.25) {
        const lp = Math.log(A.plus / A.minus);           // 鏡でなければ 1 / ratio、鏡なら ratio になるはず
        if (Math.abs(lp) > ALT_RATIO_LOG) tr.swap = lp * lr > 0;
      }
      tr.signed = tr.swap ? -altValue(-tr.s1, -tr.s2) : altValue(tr.s1, tr.s2);
      const side = tr.signed < 0 ? 1 : 0;
      tr.gain = tr.gains[side]; tr.lag = tr.lags[side];
      tr.value = Math.abs(tr.signed) / tr.gain;
      return { value: tr.value, raw: m.v, swap: tr.swap, side, crossed: prev != null && prev * tr.signed < 0, tPrev };
    }
    const ma = measure(tr.ex, f, false, tr.base), mb = measure(tr.ex, f, true, tr.base);
    if (!ma && !mb) return null;
    const a = ma && Number.isFinite(ma.v) ? ma.v : null, b = mb && Number.isFinite(mb.v) ? mb.v : null, h = tr.hist;
    if (a == null && b == null) return null;
    h.push({ t, a, b, ea: ma ? ma.e : 0, eb: mb ? mb.e : 0 });
    while (h.length && h[0].t < t - WINDOW_SECONDS) h.shift();
    const quality = (key, ek) => {
      let lo = Infinity, hi = -Infinity, num = 0, den = 0;
      for (const x of h) if (x[key] != null) { lo = Math.min(lo, x[key]); hi = Math.max(hi, x[key]); const w = Math.max(0, x[key]); num += w * x[ek]; den += w; }
      return (hi > lo ? hi - lo : 0) - (den > 1e-6 ? num / den : 0);
    };
    const qa = quality('a', 'ea'), qb = quality('b', 'eb');
    if (!tr.swap && (a == null || qb > Math.max(0, qa) * SWITCH_RATIO + 0.05)) tr.swap = b != null;
    else if (tr.swap && (b == null || qa > Math.max(0, qb) * SWITCH_RATIO + 0.05)) tr.swap = !(a != null);
    const raw = tr.swap ? b : a;
    if (raw == null) return null;
    tr.signed = tr.t == null ? raw : tr.signed + (raw - tr.signed) * k; tr.t = t;
    // ならした値を元に戻す：お手本をならしたときの谷（floor）が 0、山（gain）が 1 になるように。
    // 山だけで割ると、速い種目（1 レップ 1 秒以下）では谷が 0.2 近くまで浮き、「戻った」と判定できずに数え落とす
    tr.value = (tr.signed - tr.floor) / (tr.gain - tr.floor);
    return { value: tr.value, raw, swap: tr.swap };
  }
  /** 1 コマぶんの特徴を足し、ピーク検出（core/sensor.js。det は createPeakDetector のもの）まで通す。
   *  戻り値は pushTracker と同じものに events（確定した極み { t, value, rep, offset } の並び。ふつうは 0 個か 1 個）を足したもの。測れなければ null。
   *  左右交互の種目では、左右が入れ替わった瞬間を「いったん 0 に戻った」と数える（コマ数が少なくて 0 付近のコマが無くても、左と右を 1 回ずつに分けられる）。
   *  極みの時刻は、山の上のほう（最大の 9 割以上）にあるコマの重みつきの真ん中（検出の揺れで時刻がばらつくのを抑える） */
  function pushCount(tr, det, t, f, set, peaks) {
    const r = pushTracker(tr, t, f);
    if (!r) return null;
    const near = peaks ? (s, at) => nearestPeak(peaks, s, at) : (s, at) => TC.sensor.nearestExpectedPeak(s, at);
    r.events = [];
    // セットの外の極みにいちばん近いもの（始まる前の動きや、終わったあとの 1 回）は数えない
    const last = set.reps > 0 ? set.reps * (peaks ? peaks.length : 1) : Infinity;
    const take = (e) => {
      if (!e) return;
      // 極みの時刻：いちばん大きい 1 コマの時刻は、検出の揺れで前後にずれやすい（山の頂上はなだらかなので）。
      // 山の上のほう（最大の TOP_SHARE 以上）にあるコマの、重みつきの真ん中を取る
      const w = tr.win || [];
      if (w.length >= 3) {
        const th = TOP_SHARE * e.value;
        let num = 0, den = 0;
        for (const [wt, wv] of w) if (wv > th) { num += (wv - th) * wt; den += wv - th; }
        if (den > 0) { const at = num / den, np = near(set, at); e.t = at; e.rep = np.rep; e.offset = at - np.time; det.offsets[det.offsets.length - 1] = e.offset; }
      }
      tr.win = [];
      // 数えないもの：セットの外の極み。もう数えた極み（1 レップの中で 2 回動いた・揺れで山が割れた、を二重に数えない）
      const seen = tr.counted || (tr.counted = new Set());
      if (e.rep < 1 || e.rep > last || seen.has(e.rep)) { det.count--; det.offsets.pop(); return; }
      seen.add(e.rep);
      r.events.push(e);
    };
    const feed = (at, v) => {
      const was = det.deep, e = TC.sensor.pushPeak(det, at, v, set, near);
      if (det.deep) { if (!was) tr.win = []; (tr.win || (tr.win = [])).push([at, v]); if (tr.win.length > 2000) tr.win.shift(); }
      take(e);
    };
    if (r.crossed) feed((r.tPrev + t) / 2 - tr.lag, 0);
    feed(t - tr.lag, r.value);
    return r;
  }

  /** セットが始まる直前（合図の終わり）に測ったコマ samples（[{ t, f }]。時刻の順）のうち、追いかけ（pushCount）に先に通すぶんを返す。
   *  お手本が合図の間に動き始める種目（anim_offset つき）のためのもの：1 回目の極みが、セットの始まり t0 のすぐ近くに来るので、
   *  始まってから追いかけ始めると、極みを過ぎたあとの下り坂しか見えず、少し小さく・少し早く動いただけで 1 回目を数え落とす。
   *  ・t0 の前 lead 秒ぶんを返す
   *  ・ただし、その間ずっと「入った」状態（enter より大きい）のまま、ほとんど動いていない（幅が HOLD_RANGE 未満。1 回目の極みの姿勢で構えて待っている）なら、
   *    空を返す（通すと、止まっていた間の真ん中が極みの時刻になって、合図の中へ引っぱられる。通さなければ、始まった瞬間が極みになる） */
  const HOLD_RANGE = 0.15;
  function leadIn(ex, repDur, base, samples, t0, lead, enter = CAM.enter) {
    const use = (samples || []).filter((x) => x && x.t >= t0 - lead && x.t < t0);
    if (use.length < 2) return use;
    const tr = createTracker(ex, repDur, base);
    let lo = Infinity, hi = -Infinity, held = true, side = null;
    for (const x of use) {
      const r = pushTracker(tr, x.t, x.f);
      if (!r) continue;
      lo = Math.min(lo, r.value); hi = Math.max(hi, r.value);
      if (!(r.value > enter)) held = false;
      if (side == null) side = r.side || 0; else if ((r.side || 0) !== side) held = false;
    }
    return held && hi >= lo && hi - lo < HOLD_RANGE ? [] : use;
  }

  /** 利用者自身の「始めの姿勢」を決める：合図の間に測った特徴の並び（[{ t, f }]）のうち、終わりの seconds 秒ぶんの中央値を取る。
   *  4 コマ未満しか無い特徴と、その間に姿勢が変わっていった特徴（前半と後半の中央値が STILL_DRIFT 度を超えて違う。まだ姿勢を作っている途中）は null（お手本の値を使う）。
   *  1 つも決まらなければ null */
  const STILL_DRIFT = 8;
  const median = (v) => { v.sort((x, y) => x - y); return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
  function baseline(samples, seconds = 1.2) {
    if (!samples || !samples.length) return null;
    const from = samples[samples.length - 1].t - seconds, out = {};
    let any = false;
    for (const k of FEATURES) {
      const v = [];
      for (const s of samples) if (s.t >= from && s.f && Number.isFinite(s.f[k])) v.push(s.f[k]);
      out[k] = null;
      if (v.length < 4) continue;
      const h = v.length >> 1;
      if (Math.abs(median(v.slice(0, h)) - median(v.slice(v.length - h))) > STILL_DRIFT) continue;
      out[k] = median(v); any = true;
    }
    return any ? out : null;
  }

  /** 1 回ぶんの深さ（ピークの値）の評価：'deep'（お手本なみ）・'ok'・'shallow'（浅い） */
  const DEPTH = { deep: 0.85, ok: 0.6 };
  function depthGrade(v) { return v >= DEPTH.deep ? 'deep' : v >= DEPTH.ok ? 'ok' : 'shallow'; }
  /** 深さの検出のしきい値（ピーク検出に渡す。入る・抜ける）。浅い回も 1 回として数えたうえで「浅い」と伝えられるよう、低めにしてある */
  const CAM = { enter: 0.4, exit: 0.2 };
  /** ならすことで生じる遅れ（秒）の既定値。ピークの時刻からこの分を引くと、実際の動きの時刻に近くなる（追いかける入れ物ごとの値は tracker.lag） */
  const LAG = SMOOTH_SECONDS;

  /** 体の映り具合：'none'（見つからない）・'upper'（上半身だけ）・'noFeet'（足首が映っていない）・'ok' */
  function bodyStatus(J, minVis = 0.5) {
    if (!J) return 'none';
    const n = (keys) => keys.filter((k) => J[k] && J[k].v >= minVis).length;
    if (n(['ls', 'rs']) < 2) return 'none';
    if (n(['lh', 'rh', 'lk', 'rk']) < 3) return 'upper';
    if (n(['la', 'ra']) < 2) return 'noFeet';
    return 'ok';
  }
  /** こぶしをカメラへ突き出しているか（グータッチ用）：手首が肩より 28cm 以上カメラ側にあり、ひじがほぼ伸びている */
  const PUNCH_REACH = 0.28, PUNCH_FLEX = 60;      // 手首が肩よりカメラ側へ 0.28m 以上・ひじの曲がりが 60° 未満
  function punch(J, minVis = 0.5) {
    for (const [s, e, w] of [['ls', 'le', 'lw'], ['rs', 're', 'rw']]) {
      if (J[s].v < minVis || J[e].v < minVis || J[w].v < minVis) continue;
      if (J[w].p[2] - J[s].p[2] >= PUNCH_REACH && flex(J[s].p, J[e].p, J[w].p) < PUNCH_FLEX) return true;
    }
    return false;
  }

  /* ---------- いつが「極み」か（タイミングの判定用） ----------
   * peaks：1 レップの中で、動きがいちばん大きくなる時刻の位置（0〜1 の割合。時間で見たもの）の並び。
   *        ふつうの種目は [前半の終わり]、左右交互の種目は [片側の極み, 反対側の極み] */
  /** 時刻 t にいちばん近い極み。戻り値 { rep（セットの中で何番めの極みか。1 から）, time } */
  function nearestPeak(peaks, set, t) {
    const n = peaks.length, k0 = Math.floor((t - set.t0) / set.repDur);
    let best = null;
    for (let k = k0 - 1; k <= k0 + 1; k++) for (let j = 0; j < n; j++) {
      const time = set.t0 + (k + peaks[j]) * set.repDur, d = Math.abs(t - time);
      if (!best || d < best.d) best = { d, rep: k * n + j + 1, time };
    }
    return { rep: best.rep, time: best.time };
  }
  /** お手本の動きの大きさ（0〜1）が、レップの中の位置 phase でどうなるかの目安（グラフの点線用）。極みで 1、極みと極みの真ん中で 0 */
  function expectedAt(peaks, phase) {
    const n = peaks.length;
    if (n < 2) return null;
    const ps = peaks.slice().sort((a, b) => a - b);
    for (let j = 0; j < n; j++) {
      const a = ps[j], b = j + 1 < n ? ps[j + 1] : ps[0] + 1, p = phase < ps[0] ? phase + 1 : phase;
      if (p >= a && p < b) return Math.abs(Math.cos(Math.PI * (p - a) / (b - a)));
    }
    return 0;
  }

  /** 決まりごとの値の一覧（テストで固定する。Unity 版でも同じ値を使う。意味は、それぞれの定義のところと docs/SPEC.md の 13 章） */
  const RULES = { MIN_DELTA, MIN_STRENGTH, MIN_COVER, ALT_MISMATCH, TOP_SHARE, MID_LO, MID_HI, BASE_SHARE, BASE_MAX, BASE_SHARE_ALT, BASE_MAX_ALT, BASE_SHALLOW,
    SMOOTH_SECONDS, WINDOW_SECONDS, SWITCH_RATIO, ALT_RATIO_LOG, SMOOTH_STEPS, MIN_GAIN, HOLD_RANGE, STILL_DRIFT, PUNCH_REACH, PUNCH_FLEX };
  TC.pose = { LM, FEATURES, MIN_DELTA, MIN_STRENGTH, CAM, DEPTH, LAG, RULES, jointsFromLandmarks, jointsFromBones, landmarksFromJoints, bonePositions, features, exemplar, exemplarCycle, timeWave, wavePeak, smoothingEffect, measure, project,
    createTracker, pushTracker, pushCount, leadIn, baseline, depthGrade, bodyStatus, punch, nearestPeak, expectedAt };
})(typeof window !== 'undefined' ? window : globalThis);
