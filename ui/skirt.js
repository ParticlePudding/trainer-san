/* トレーナーさん ui：スカートが脚を突き抜けないようにする（three.js・three-vrm 側）
 * 計算の決まりは core/skirt.js。ここは VRM の揺れもの（SpringBone）への反映と、確認用の計測だけ。
 * モデルのファイルは変えない。読み込んだあと、メモリーの中で当たり判定を足し、毎フレーム押し出すだけ（別のモデルでも動く）。
 * このファイルは file:// でも読めるよう、ふつうのスクリプトにしてある。THREE などは init() で受け取る。 */
(function () {
  'use strict';
  const UI = window.TrainerUI = window.TrainerUI || {};
  const TC = window.TrainerCore;
  const K = () => TC.skirt;

  let T = null, Lib = null;
  let st = null;                       // 今のモデルの状態
  let cfg = { level: 'normal', radius: 1, front: 1, stiff: 0.5 };
  const stats = { frames: 0, projected: 0, lastMax: 0 };

  function init(o) { T = o.THREE; Lib = o.VRMLib; }
  const arr = (v) => [v.x, v.y, v.z];

  /** 揺れものの関節を、鎖（根元→先）ごとにまとめる */
  function chainsOf(sbm) {
    const byBone = new Map();
    for (const j of sbm.joints) byBone.set(j.bone, j);
    const out = [];
    for (const j of sbm.joints) {
      if (byBone.has(j.bone.parent)) continue;            // 根元だけから始める
      const c = [j];
      let cur = j;
      for (let g = 0; g < 64 && cur.child && byBone.has(cur.child); g++) { cur = byBone.get(cur.child); c.push(cur); }
      out.push(c);
    }
    return out;
  }
  const isUnder = (o, anc) => { for (let p = o; p; p = p.parent) if (p === anc) return true; return false; };
  /** 関節の鎖の位置（根元〜先端）。先端は、最後の関節の子の骨、無ければ初めの向きに 7cm */
  const tipLen = new Map();            // 子の骨が無い最後の関節：布（メッシュ）が実際に届く長さ（ローカルの長さ）
  function chainPoints(c, out = []) {
    out.length = 0;
    for (const j of c) out.push(arr(new T.Vector3().setFromMatrixPosition(j.bone.matrixWorld)));
    const last = c[c.length - 1];
    if (last.child) out.push(arr(new T.Vector3().setFromMatrixPosition(last.child.matrixWorld)));
    else {
      // 子の骨が無いとき、three-vrm は 7cm 先を先端にする。布はそれより長いことが多いので、測った長さまで伸ばす
      const v = new T.Vector3().copy(last.initialLocalChildPosition), L = tipLen.get(last);
      if (L) v.setLength(L);
      out.push(arr(last.bone.localToWorld(v)));
    }
    return out;
  }
  /** 子の骨が無い最後の関節に付いた布の長さ（その骨にいちばん大きい重みで付いた頂点の、骨の向きへの距離の 95% 番目。ローカルの長さ） */
  function measureTips(vrm, skirt) {
    tipLen.clear();
    const lasts = new Map(); for (const c of skirt) { const j = c[c.length - 1]; if (!j.child) lasts.set(j.bone, { j, d: [] }); }
    if (!lasts.size) return;
    const v = new T.Vector3(), inv = new T.Matrix4();
    vrm.scene.traverse((m) => {
      if (!m.isSkinnedMesh) return;
      const g = m.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, sk = m.skeleton.bones;
      if (!si) return;
      for (let i = 0; i < g.attributes.position.count; i++) {
        let best = -1, bw = 0;
        for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
        const e = lasts.get(sk[best]); if (!e) continue;
        m.getVertexPosition(i, v); m.localToWorld(v);
        inv.copy(e.j.bone.matrixWorld).invert(); v.applyMatrix4(inv);
        e.d.push(v.dot(new T.Vector3().copy(e.j.initialLocalChildPosition).normalize()));
      }
    });
    for (const { j, d } of lasts.values()) {
      if (d.length < 8) continue;
      d.sort((a, b) => a - b);
      const L = d[Math.floor(d.length * 0.95)], L0 = j.initialLocalChildPosition.length();
      if (L > L0) tipLen.set(j, Math.min(L, L0 * 8));
    }
  }

  /** 太ももの骨に付いている頂点（休めの姿勢）を集める */
  function thighVerts(vrm, rawBone) {
    const pts = [], v = new T.Vector3();
    vrm.scene.traverse((m) => {
      if (!m.isSkinnedMesh || !m.skeleton) return;
      const bi = m.skeleton.bones.indexOf(rawBone);
      if (bi < 0) return;
      const g = m.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
      if (!si || !sw) return;
      const n = g.attributes.position.count, step = Math.max(1, Math.floor(n / 40000));
      for (let i = 0; i < n; i += step) {
        // いちばん重みの大きい骨が太ももの骨のものだけ
        let best = -1, bw = 0;
        for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
        if (best !== bi || bw < 0.5) continue;
        m.getVertexPosition(i, v); m.localToWorld(v);
        pts.push(arr(v));
      }
    });
    return pts;
  }

  /** スカートの布が、骨の線よりどれだけ内側（体の側）にあるか（休めの姿勢。メートル）。守りのカプセルを、そのぶん太くする */
  function skirtInset(vrm, skirt, hips) {
    const bones = new Map(); for (const c of skirt) for (const j of c) bones.set(j.bone, j);
    const ins = [], v = new T.Vector3(), bp = new T.Vector3(), cp = new T.Vector3();
    vrm.scene.traverse((m) => {
      if (!m.isSkinnedMesh) return;
      const g = m.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, sk = m.skeleton.bones;
      if (!si) return;
      for (let i = 0; i < g.attributes.position.count; i += 2) {
        let best = -1, bw = 0;
        for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
        const j = bones.get(sk[best]); if (!j) continue;
        m.getVertexPosition(i, v); m.localToWorld(v);
        bp.setFromMatrixPosition(j.bone.matrixWorld);
        if (j.child) cp.setFromMatrixPosition(j.child.matrixWorld); else j.bone.localToWorld(cp.copy(j.initialLocalChildPosition));
        const t = K().vec.dot(K().vec.sub(arr(v), arr(bp)), K().vec.norm(K().vec.sub(arr(cp), arr(bp)))) / Math.max(1e-6, bp.distanceTo(cp));
        const q = arr(bp.clone().lerp(cp, Math.max(0, Math.min(1, t))));
        // 腰の縦の線からの、水平の距離の差（骨の線のほうが外なら +）
        const rad = (p) => Math.hypot(p[0] - hips[0], p[2] - hips[2]);
        ins.push(rad(q) - rad(arr(v)));
      }
    });
    if (!ins.length) return 0;
    ins.sort((a, b) => a - b);
    return Math.max(0, Math.min(0.05, ins[Math.floor(ins.length * 0.9)]));
  }

  /** モデルを読み込んだあとに呼ぶ。休めの姿勢で、スカートの鎖と太ももの太さを調べ、守りの当たり判定を足す */
  function attach(vrm) {
    detach();
    const sbm = vrm.springBoneManager, h = vrm.humanoid;
    if (!sbm || !h) return null;
    const raw = (n) => h.getRawBoneNode(n);
    const hips = raw('hips'), legs = [raw('leftUpperLeg'), raw('rightUpperLeg')], knees = [raw('leftLowerLeg'), raw('rightLowerLeg')];
    if (!hips || !legs[0] || !legs[1] || !knees[0] || !knees[1]) return null;
    h.resetNormalizedPose(); vrm.update(0); vrm.scene.updateMatrixWorld(true);
    const P = (o) => arr(new T.Vector3().setFromMatrixPosition(o.matrixWorld));
    const upperBody = raw('spine');
    const chains = chainsOf(sbm);
    const info = chains.map((c) => ({ joints: chainPoints(c, []), name: c[0].bone.name,
      underHips: isUnder(c[0].bone, hips), underLeg: legs.some((l) => isUnder(c[0].bone, l)), underUpperBody: !!upperBody && isUnder(c[0].bone, upperBody) }));
    const idx = K().findSkirtChains(info, P(hips), [0, 1, 0], P(knees[0])[1]);
    const skirt = idx.map((i) => chains[i]);
    // 腰のまわりの順に並べる（鎖の間も確かめるため）
    const ord = K().orderAround(idx.map((i) => info[i].joints[0]), P(hips), [0, 0, 1], [0, 1, 0]);
    const ordered = ord.map((o) => skirt[o.i]);
    const angs = ord.map((o) => o.ang);       // 鎖の根元の、腰のまわりの角度（0=前、+=左）
    // となりの鎖との間のふつうの距離（これより大きく離れた所はつながない）
    const roots = ordered.map((c) => P(c[0].bone));
    const gaps = roots.map((r, i) => K().vec.len(K().vec.sub(r, roots[(i + 1) % roots.length]))).sort((a, b) => a - b);
    const gapMax = gaps.length ? gaps[Math.floor(gaps.length / 2)] * 2.5 : Infinity;
    // 太ももの太さ
    const thighs = legs.map((l, k) => {
      const a = P(l), b = P(knees[k]);
      return { bone: l, knee: knees[k], profile: K().thighProfile(a, b, thighVerts(vrm, l)) };
    });
    // 揺れものの値（元の値を覚えておく。強さを替えたら、元の値から計算し直す）
    const orig = new Map();
    for (const c of skirt) for (const j of c) orig.set(j, { ...j.settings, gravityDir: j.settings.gravityDir.clone() });
    // 守りの当たり判定：左右の太ももにカプセルを 1 つずつ。スカートの関節だけが使う
    const Cap = Lib.VRMSpringBoneColliderShapeCapsule, Col = Lib.VRMSpringBoneCollider;
    const guards = thighs.map(() => { const c = new Col(new Cap({ offset: new T.Vector3(), tail: new T.Vector3(0, -0.1, 0), radius: 0 })); c.name = 'TrainerSkirtGuard'; vrm.scene.add(c); return c; });
    const group = { colliders: guards.slice(), name: 'TrainerSkirtGuard' };
    const seen = new Set();
    for (const c of skirt) for (const j of c) { if (!seen.has(j.colliderGroups)) { seen.add(j.colliderGroups); } j.colliderGroups = j.colliderGroups.includes(group) ? j.colliderGroups : [...j.colliderGroups, group]; }
    const inset = skirtInset(vrm, skirt, P(hips));
    measureTips(vrm, skirt);
    st = { angs, inset, vrm, sbm, hips, legs, knees, skirt, ordered, gapMax, thighs, orig, guards, group, caps: [null, null], flex: [0, 0], kneeAng: [0, 0], pts: [], legLen: (thighs[0].profile.len + thighs[1].profile.len) / 2,
      hipsRestInv: hips.getWorldQuaternion(new T.Quaternion()).invert() };
    applyTuning();
    sbm.reset();
    return summary();
  }
  function detach() {
    if (!st) return;
    for (const g of st.guards) g.parent?.remove(g);
    for (const c of st.skirt) for (const j of c) {
      j.colliderGroups = j.colliderGroups.filter((g) => g !== st.group);
      const o = st.orig.get(j); if (o) Object.assign(j.settings, o);
    }
    st = null;
  }
  function summary() {
    if (!st) return null;
    return { chains: st.skirt.length, joints: st.skirt.reduce((a, c) => a + c.length, 0),
      inset: +st.inset.toFixed(3), thigh: st.thighs.map((t) => ({ len: +t.profile.len.toFixed(3), rMax: +Math.max(...t.profile.radii).toFixed(3), guessed: t.profile.guessed })) };
  }
  /** 揺れものの値を、強さに合わせて補正する（元の値から計算） */
  function applyTuning() {
    if (!st) return;
    const lv = K().resolveLevel(cfg);
    for (const c of st.skirt) for (const j of c) {
      const o = st.orig.get(j), t = lv.key === 'off' ? o : K().tuneJoint(o, lv, st.legLen);
      j.settings.stiffness = t.stiffness; j.settings.dragForce = t.dragForce; j.settings.gravityPower = t.gravityPower; j.settings.hitRadius = t.hitRadius;
    }
  }
  function setConfig(c) { cfg = { ...cfg, ...c }; applyTuning(); }

  /** 守りのカプセルを、今の姿勢に合わせて動かす（揺れものの計算の前に呼ぶ） */
  function beforeSpring() {
    if (!st) return;
    const lv = K().resolveLevel(cfg);
    const hq = st.hips.getWorldQuaternion(new T.Quaternion());
    // 体の前と下：腰の骨の向き（モデルは +Z を向く）。生の骨は休めの向きが骨ごとに違うので、休めの姿勢との差で求める
    const fwd = arr(new T.Vector3(0, 0, 1).applyQuaternion(hq.clone().multiply(st.hipsRestInv)));
    const down = arr(new T.Vector3(0, -1, 0).applyQuaternion(hq.clone().multiply(st.hipsRestInv)));
    const inv = new T.Matrix4().copy(st.vrm.scene.matrixWorld).invert();
    st.tilt = K().bodyTilt(down);
    const gs = K().guardStrength(0, st.tilt);          // 体を倒した姿勢では、揺れものの守りも弱める（脚の曲げは、下で脚ごとに）
    st.thighs.forEach((th, k) => {
      const a = arr(new T.Vector3().setFromMatrixPosition(th.bone.matrixWorld)), b = arr(new T.Vector3().setFromMatrixPosition(th.knee.matrixWorld));
      th.a = a; th.b = b;
      const flex = K().hipFlex(K().vec.sub(b, a), down, fwd);
      st.flex[k] = flex; st.fwd = fwd;
      // ひざが腰のまわりのどの角度にあるか（前の布をどの脚に寄せるかを決める）
      const kn = K().vec.sub(b, a), left = K().vec.cross(down.map((x) => -x), fwd);
      st.kneeAng[k] = Math.atan2(K().vec.dot(kn, left), K().vec.dot(kn, fwd));
      const cap = K().guardCapsule(a, b, th.profile, flex, lv, fwd);
      // 揺れもの側の守りも、押し出し側と同じ太さに（布の内側へのずれを、脚の上げ具合に合わせて足す）
      const ins = st.inset * Math.max(0, Math.min(1, flex / K().INSET_FULL));
      cap.r += ins; cap.r0 += ins; cap.r1 += ins;
      st.caps[k] = cap;
      const g = st.guards[k];
      const gk = Math.min(gs * K().guardStrength(flex, 0), st.gStr ?? 1);   // 押し出しと同じく、上げるのはゆっくり（前のフレームの値）
      if (lv.key === 'off' || opt.noCol || gk <= 0.02) { g.shape.radius = 0; g.shape.offset.set(0, -100, 0); g.shape.tail.set(0, -100, 0); }
      else {
        g.shape.offset.fromArray(cap.a).applyMatrix4(inv); g.shape.tail.fromArray(cap.b).applyMatrix4(inv); g.shape.radius = cap.r1 * gk;      // 揺れもの側は押し出し側のいちばん太い所に合わせる（細いと、揺れものと押し出しが毎フレーム引っ張り合って震える）
      }
      g.updateWorldMatrix(true, false);
    });
  }
  /** 揺れものの計算のあと：スカートの鎖を、守りのカプセルの外へ押し出す（長さは保つ）。揺れものの内部の位置も合わせる */
  const vA = () => new T.Vector3();
  const opt = {};                     // 調べるための切り替え（trainerDebug.skirt._opt から。noCol：揺れものの守りなし／noProject：押し出しなし／noTail：揺れものの位置へ書きこまない）
  function afterSpring(dt = 1 / 60) {
    if (!st) return;
    const lv = K().resolveLevel(cfg);
    stats.frames++;
    if (!lv.project || opt.noProject) return;
    const before = st.ordered.map((c) => chainPoints(c, []));
    // 守りの強さ：上げるのはゆっくり（core の limitStrength）
    st.gStr = K().limitStrength(st.gStr, K().guardStrength(Math.max(...st.flex), st.tilt), dt);
    const r = K().solve({ chains: before, angs: st.angs, thighs: st.thighs, flex: st.flex, kneeAng: st.kneeAng, fwd: st.fwd, lv,
      inset: st.inset, gapMax: st.gapMax, tilt: st.tilt, maxStrength: st.gStr, center: arr(vA().setFromMatrixPosition(st.hips.matrixWorld)) });
    // 揺れものの位置（_currentTail）に書きこむので、直した量は次のフレームへ持ちこされる。毎フレーム、残りを時定数 tau の割合だけ寄せ、
    // 1 フレームで動かす量も MAX_FIX_SPEED までにする（core の filterStep を、前の状態を持たずに使う）。一度に全部直すと、布が細かく震える
    const shown = K().filterStep(K().createFilter(), before, r.moved > 0 ? r.chains : before, dt, K().MAX_FIX_SPEED, lv.tau ?? K().FIX_TAU);
    if (r.moved > 0) stats.projected++;
    st.ordered.forEach((c, k) => {
      if (shown[k].some((p, i) => K().vec.len(K().vec.sub(p, before[k][i])) > 1e-5)) applyChain(c, before[k], shown[k]);
    });
  }
  /** 鎖の骨を回して、関節の位置を P（根元〜先端）に合わせる。
   *  揺れものの内部の位置（_currentTail・_prevTail）も合わせる：押した向きへ内側に向かう速さは消す（次のフレームで、また入りこもうとしないように）。
   *  それ以外の速さ（揺れ）は残す */
  function applyChain(c, before, P) {
    const qW = new T.Quaternion(), qP = new T.Quaternion(), qD = new T.Quaternion(), from = vA(), to = vA(), pos = vA();
    for (let i = 0; i < c.length; i++) {
      const j = c[i], bone = j.bone;
      pos.setFromMatrixPosition(bone.matrixWorld);
      const tip = i + 1 < c.length ? vA().setFromMatrixPosition(c[i + 1].bone.matrixWorld) : vA().fromArray(chainPoints(c, [])[c.length]);
      from.subVectors(tip, pos).normalize();
      to.fromArray(P[i + 1]).sub(pos).normalize();
      if (from.dot(to) > 0.99999) continue;
      qD.setFromUnitVectors(from, to);
      bone.getWorldQuaternion(qW);
      (bone.parent ? bone.parent.getWorldQuaternion(qP) : qP.identity());
      bone.quaternion.copy(qP.invert().multiply(qD.multiply(qW)));
      bone.updateMatrix();
      bone.updateWorldMatrix(false, true);
      if (!opt.noTail && j._currentTail && j._prevTail) {
        // 揺れものの先端は、骨の長さ（worldSpaceBoneLength）の所。中心のある揺れものは、中心の座標に直して書く
        const nt = vA().copy(to).multiplyScalar(j.worldSpaceBoneLength || from.length()).add(pos);
        const toC = j.center && j._getMatrixWorldToCenter ? j._getMatrixWorldToCenter() : null;
        if (toC) nt.applyMatrix4(toC);
        const v = vA().subVectors(j._currentTail, j._prevTail), n = vA().subVectors(nt, j._currentTail);
        if (n.lengthSq() > 1e-12) { n.normalize(); const vn = v.dot(n); if (vn < 0) v.addScaledVector(n, -vn); }
        j._currentTail.copy(nt); j._prevTail.copy(nt).sub(v);
      }
    }
  }
  /** 今の貫通の量（揺れものの関節と、鎖の間の点で。メートル） */
  function measure() {
    if (!st) return null;
    const lv = K().resolveLevel(cfg);
    const ordered = st.ordered.map((c) => chainPoints(c, []));
    const pts = K().surfaceSamples(ordered, 2, Math.max(2, lv.ring), st.gapMax, 0.02);
    const thighs = st.thighs.map((t) => ({ a: arr(vA().setFromMatrixPosition(t.bone.matrixWorld)), b: arr(vA().setFromMatrixPosition(t.knee.matrixWorld)), profile: t.profile }));
    const r = K().penetration(pts, thighs);
    stats.lastMax = r.max;
    return { ...r, flex: st.flex.map((f) => Math.round(f)) };
  }
  /** いちばん深い所の詳しい情報（確認用）：どの鎖の何段目か、どちらの脚か、太ももの軸のどこか */
  function debugWorst() {
    if (!st) return null;
    const V = K().vec, ordered = st.ordered.map((c) => chainPoints(c, []));
    const thighs = st.thighs.map((t) => ({ a: arr(vA().setFromMatrixPosition(t.bone.matrixWorld)), b: arr(vA().setFromMatrixPosition(t.knee.matrixWorld)), profile: t.profile }));
    let best = null;
    ordered.forEach((C, c) => C.forEach((p, i) => {
      if (!i) return;
      thighs.forEach((th, k) => {
        const tt = V.dot(V.sub(p, th.a), V.norm(V.sub(th.b, th.a))) / V.len(V.sub(th.b, th.a));
        if (tt < 0 || tt > 1) return;
        const c2 = V.lerp(th.a, th.b, tt), d = K().radiusAt(th.profile, tt) - V.len(V.sub(p, c2));
        if (!best || d > best.depth) best = { depth: +d.toFixed(3), chain: c, level: i, leg: k, along: +tt.toFixed(2), flex: st.flex.map(Math.round), capR: +(st.caps[k]?.r || 0).toFixed(3) };
      });
    }));
    return best;
  }
  /** メッシュの頂点での貫通の量（確認用。重い）：スカートの骨に付いた頂点が、太ももの中に入っている数と深さ */
  function measureMesh(step = 2) {
    if (!st) return null;
    const bones = new Set(); for (const c of st.skirt) for (const j of c) bones.add(j.bone);
    const pts = [], v = vA();
    st.vrm.scene.traverse((m) => {
      if (!m.isSkinnedMesh) return;
      const g = m.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, sk = m.skeleton.bones;
      if (!si) return;
      for (let i = 0; i < g.attributes.position.count; i += step) {
        let best = -1, bw = 0;
        for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
        if (!bones.has(sk[best])) continue;
        m.getVertexPosition(i, v); m.localToWorld(v); pts.push(arr(v));
      }
    });
    const thighs = st.thighs.map((t) => ({ a: arr(vA().setFromMatrixPosition(t.bone.matrixWorld)), b: arr(vA().setFromMatrixPosition(t.knee.matrixWorld)), profile: t.profile }));
    return K().penetration(pts, thighs);
  }

  UI.skirt = { _state: () => st, _opt: opt, chainPoints: (c) => chainPoints(c, []), init, attach, detach, setConfig, config: () => ({ ...cfg }), beforeSpring, afterSpring, measure, measureMesh, debugWorst, summary, stats, active: () => !!st };
})();
