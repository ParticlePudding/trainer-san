/* トレーナーさん ui：動きの「生きている感じ」を three-vrm の骨へ反映する（呼吸・拍のリズム・切り替えのなめらかさ）
 * 計算の決まりは core/motion.js。ここは正規化された骨（humanoid の normalized bone）へ上乗せするだけ。
 * 上乗せは毎フレームの最初に元へ戻す（モーションに無い骨へ、上乗せが積み重ならないように）。
 * このファイルは file:// でも読めるよう、ふつうのスクリプトにしてある。THREE は init() で受け取る。 */
(function () {
  'use strict';
  const UI = window.TrainerUI = window.TrainerUI || {};
  const TC = window.TrainerCore;
  const M = () => TC.motion;

  let T = null;
  const BONES = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm',
    'leftHand', 'rightHand', 'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg', 'leftFoot', 'rightFoot', 'leftToes', 'rightToes'];
  const gestures = [];                 // 身ぶり { name, t0, dur }（t0 はふだんの時計）
  const st = { effort: 0, breath: 0, amp: 1, last: new Map(), lastHips: null, blend: null, applied: new Map(), key: null, kind: null, vrm: null };
  let qE = null, eE = null;

  function init(o) { T = o.THREE; qE = new T.Quaternion(); eE = new T.Euler(); st.lastHips = new T.Vector3(); }
  function setAmp(a) { st.amp = Math.max(0, Math.min(1.5, +a || 0)); }
  function nodes(vrm) {
    if (st.vrm !== vrm) {
      st.vrm = vrm; st.nodes = BONES.map((n) => [n, vrm.humanoid.getNormalizedBoneNode(n)]).filter((x) => x[1]);
      st.last.clear(); st.applied.clear(); st.blend = null; st.key = null;
    }
    return st.nodes;
  }

  /** フレームの最初：前のフレームで上乗せした回転を元へ戻し、今の姿勢を写しておく（切り替えのなめらかさの起点） */
  function begin(vrm) {
    const ns = nodes(vrm);
    for (const [n, b] of ns) { const q = st.applied.get(n); if (q) b.quaternion.copy(q); }
    st.applied.clear();
    for (const [n, b] of ns) { let q = st.last.get(n); if (!q) st.last.set(n, (q = new T.Quaternion())); q.copy(b.quaternion); }
    const h = vrm.humanoid.getNormalizedBoneNode('hips'); if (h) st.lastHips.copy(h.position);
  }
  /** モーションを選んだあとに呼ぶ。key（モーションの名前など）が変わっていたら、写しておいた姿勢から、なめらかに移り始める */
  function track(vrm, key, kind) {
    if (st.key === null) { st.key = key; st.kind = kind; return; }
    if (key === st.key) return;
    const dur = M().fadeSeconds(st.kind, kind);
    const from = new Map(); for (const [n, q] of st.last) from.set(n, q.clone());
    st.blend = { from, hips: st.lastHips.clone(), t: 0, dur };
    st.key = key; st.kind = kind;
  }
  /** 移っている途中なら、写しておいた姿勢と今の姿勢を混ぜる */
  function applyBlend(vrm, dt) {
    const b = st.blend;
    if (!b) return;
    b.t += Math.max(0, Math.min(0.1, dt));
    const k = M().ease(b.t / b.dur);
    for (const [n, bone] of nodes(vrm)) { const q = b.from.get(n); if (q) bone.quaternion.copy(q.clone().slerp(bone.quaternion, k)); }
    const h = vrm.humanoid.getNormalizedBoneNode('hips'); if (h) h.position.lerpVectors(b.hips, h.position.clone(), k);
    if (b.t >= b.dur) st.blend = null;
  }
  /** 呼吸・リズムを上乗せする。o：{ dt, t, mode, active（レップの最中）, met, grid, now, speaking } */
  function applyLife(vrm, o) {
    st.effort = M().stepEffort(st.effort, o.dt, !!o.active, o.met);
    st.breath = (st.breath + Math.max(0, Math.min(0.1, o.dt)) / M().breathPeriod(st.effort)) % 1;
    for (let i = gestures.length - 1; i >= 0; i--) if (o.t > gestures[i].t0 + gestures[i].dur) gestures.splice(i, 1);
    st.weights = M().smoothWeights(st.weights || {}, o.mode, o.dt);          // 場面が変わっても、上乗せの強さは 0.3 秒でなめらかに移る
    const add = M().additive({ t: o.t, breathPhase: st.breath, effort: st.effort, beat: M().beatAt(o.grid, o.now), mode: o.mode, weights: st.weights, amp: st.amp, speaking: o.speaking, gestures });
    const R = Math.PI / 180;
    for (const n in add) {
      const a = add[n]; if (!a[0] && !a[1] && !a[2]) continue;
      const b = vrm.humanoid.getNormalizedBoneNode(n); if (!b) continue;
      if (!st.applied.has(n)) st.applied.set(n, b.quaternion.clone());
      qE.setFromEuler(eE.set(a[0] * R, a[1] * R, a[2] * R, 'YXZ'));
      b.quaternion.multiply(qE);
    }
  }
  /** 身ぶりを出す（name は core/motion.js の GESTURE。t は今のふだんの時計） */
  function gesture(name, dur, t) { if (M().GESTURE[name]) { gestures.push({ name, t0: t, dur }); if (gestures.length > 6) gestures.shift(); } }
  UI.motion = { gesture, init, setAmp, begin, track, applyBlend, applyLife, state: () => ({ effort: st.effort, breath: st.breath, blending: !!st.blend, key: st.key, kind: st.kind }) };
})();
