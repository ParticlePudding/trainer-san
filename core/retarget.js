/* トレーナーさん core：ほかのツールで作った動き（FBX・BVH など）を、VRM の人型の骨に合わせ直す計算
 * エンジン非依存（DOM・three.js を使わない）。Unity へは C# でそのまま書き直せる。
 *
 * 考え方：
 *  1. 元の骨組みの骨に、VRM の人型の骨の名前を割り当てる（autoMap。名前と親子関係から推測する）
 *  2. 元の骨組みの「何も動かしていない姿勢（レスト）」から、体の左・上・前の向きを求めて、VRM と同じ向き（左 +X・上 +Y・前 +Z）にそろえる
 *  3. 骨ごとに、レストでの骨の向きを VRM の T ポーズの向きへ重ねる補正を求める（A ポーズや腕を下ろしたレストでも合うように）
 *  4. 各フレームで「レストからどれだけ回ったか（ワールドでの回転）」を取り出し、補正をかけて、親の骨から見た回転に直す
 *  5. 腰の位置は、脚の長さの比で大きさを合わせ、足の裏がいちばん低くなるときに床へ着く高さにする
 * 出てくる値は core/vrma.js の骨組み（T ポーズ・骨の向きがワールド軸にそろったもの）用で、そのまま .vrma に書ける。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /* ---------- 小さな道具（クォータニオンは [x, y, z, w]） ---------- */
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
  const vnorm = (a) => { const l = vlen(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };
  const qmul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
  const qnorm = (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
  function qrot(q, v) {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
    return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
  }
  /** 単位ベクトル a を b に重ねる、いちばん小さな回転 */
  function qFromTo(a, b) {
    const d = dot(a, b);
    if (d > 0.9999999) return [0, 0, 0, 1];
    if (d < -0.9999999) { const n = vnorm(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])); return [n[0], n[1], n[2], 0]; }
    const c = cross(a, b);
    return qnorm([c[0], c[1], c[2], 1 + d]);
  }
  /** 行が X・Y・Z の回転行列（v → (v·X, v·Y, v·Z)）をクォータニオンにする */
  function qFromRows(X, Y, Z) {
    const m00 = X[0], m01 = X[1], m02 = X[2], m10 = Y[0], m11 = Y[1], m12 = Y[2], m20 = Z[0], m21 = Z[1], m22 = Z[2], tr = m00 + m11 + m22;
    let q;
    if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]; }
    else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
    else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]; }
    else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]; }
    return qnorm(q);
  }
  function qslerp(a, b, t) {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3], s = 1;
    if (d < 0) { d = -d; s = -1; }
    if (d > 0.9995) return qnorm([a[0] + (s * b[0] - a[0]) * t, a[1] + (s * b[1] - a[1]) * t, a[2] + (s * b[2] - a[2]) * t, a[3] + (s * b[3] - a[3]) * t]);
    const th = Math.acos(d), k0 = Math.sin((1 - t) * th) / Math.sin(th), k1 = s * Math.sin(t * th) / Math.sin(th);
    return [a[0] * k0 + b[0] * k1, a[1] * k0 + b[1] * k1, a[2] * k0 + b[2] * k1, a[3] * k0 + b[3] * k1];
  }
  const smooth = (x) => x * x * (3 - 2 * x);

  /* ---------- 1. 骨の名前の割り当て ---------- */
  /** 名前から、骨組みの接頭辞を外し、左右と、左右を除いた名前（英数字の小文字）を取り出す */
  function splitName(name) {
    let s = String(name || '');
    s = s.slice(Math.max(s.lastIndexOf(':'), s.lastIndexOf('|')) + 1);           // mixamorig:Hips / Armature|Hips
    s = s.replace(/^(mixamorig\d*|valvebiped\.bip\d+|bip\d+|j_bip_|j_sec_|def-|org-)[\s_.]*/i, (m) => (/^j_bip_/i.test(m) ? '' : ''));
    s = s.replace(/^[clr]_(?=[a-z])/i, (m) => (m[0].toLowerCase() === 'c' ? '' : m));     // J_Bip_C_Hips の C_
    let side = null, rest = s, m;
    if (/left/i.test(s)) { side = 'left'; rest = s.replace(/left/i, ''); }
    else if (/right/i.test(s)) { side = 'right'; rest = s.replace(/right/i, ''); }
    else if ((m = /(^|[_.\s-])([lr])(?=[_.\s-]|$)/i.exec(s))) { side = m[2].toLowerCase() === 'l' ? 'left' : 'right'; rest = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length); }
    else if ((m = /^([lLrR])(?=[A-Z])/.exec(s))) { side = m[1].toLowerCase() === 'l' ? 'left' : 'right'; rest = s.slice(1); }
    else if ((m = /[a-z]([LR])$/.exec(s))) { side = m[1] === 'L' ? 'left' : 'right'; rest = s.slice(0, -1); }
    else if ((m = /^([lr])([a-z]+\d*)$/.exec(s)) && SIDED_WORDS.some((w) => m[2].startsWith(w))) { side = m[1] === 'l' ? 'left' : 'right'; rest = m[2]; }
    return { side, core: rest.toLowerCase().replace(/[^a-z0-9]/g, '') };
  }
  const SIDED_WORDS = ['hand', 'wrist', 'foot', 'ankle', 'toe', 'femur', 'tibia', 'thigh', 'shin', 'calf', 'knee', 'leg', 'upleg', 'hip', 'butt', 'clavicle', 'collar', 'shoulder', 'shldr', 'humerus',
    'radius', 'arm', 'uparm', 'forearm', 'elbow', 'thumb', 'index', 'mid', 'ring', 'pinky', 'little', 'finger'];
  const FINGERS = [['Thumb', ['thumb']], ['Index', ['index']], ['Middle', ['middle', 'mid']], ['Ring', ['ring']], ['Little', ['pinky', 'little']]];

  /** 骨の一覧 [{ name, parent }] から、VRM の人型の骨 → 元の骨の名前、の対応を推測する。
   *  手・足・頭を名前で見つけ、腕・脚・背骨は親子関係をたどって決める（骨組みごとに名前の付け方が違うため）。
   *  戻り値 { map, missing: 見つからなかった必須の骨, notes } */
  /** ほとんどの骨（8 割以上・8 本以上）の名前に共通する、いちばん長い頭の文字列（無ければ ''）。Character1_Hips・rigHips・MyRig.Spine など */
  function sharedPrefix(names) {
    const need = Math.max(8, Math.ceil(names.length * 0.8)), tried = new Set();
    let best = '';
    for (const n of names) {
      for (let len = n.length - 1; len > best.length; len--) {
        const pre = n.slice(0, len);
        if (tried.has(pre)) continue;
        tried.add(pre);
        let c = 0; for (const m of names) if (m.startsWith(pre)) c++;
        if (c >= need) { best = pre; break; }
      }
    }
    return best.length >= 2 ? best : '';
  }
  function autoMap(bones) {
    const first = autoMapWith(bones, splitName);
    if (!first.missing.length) return first;
    // 決まらない骨があるとき：ほとんどの骨に共通する接頭辞（Character1_・MyRig_・rig など）を外して、もう一度だけ試す。
    // 外したほうが決まらない骨が減るときだけ、そちらを使う（意味の無い名前の骨組みで、たまたま頭がそろっているだけなら、元のまま）
    const pre = sharedPrefix(bones.map((x) => String(x.name || '')));
    if (!pre) return first;
    const second = autoMapWith(bones, (n) => splitName(String(n).startsWith(pre) ? String(n).slice(pre.length) : n));
    if (second.missing.length >= first.missing.length) return first;
    second.notes.push(`骨の名前の頭の「${pre}」を外して対応させました`);
    return second;
  }
  function autoMapWith(bones, splitName) {
    const byName = new Map(bones.map((b) => [b.name, b]));
    const info = bones.map((b) => ({ ...b, ...splitName(b.name) })).filter((b) => !/^ik/.test(b.core) && !/(end|nub|site)$/.test(b.core));
    const parentOf = (n) => (byName.get(n) ? byName.get(n).parent : null);
    const chainUp = (n) => { const a = []; let p = parentOf(n), guard = 0; while (p && guard++ < 200) { a.push(p); p = parentOf(p); } return a; };       // 親・祖父…の順
    const depthOf = (n) => chainUp(n).length;
    // 腕・脚を手先・足先から親へたどるとき、間にはさまった「ねじり用の骨」は飛ばす（Daz の lForearmTwist、HumanIK の LeftArmRoll など。
    // 飛ばさないと、ねじり用の骨が前腕、ひじから先の骨が上腕、と 1 つずつずれて決まってしまう）
    const isTwist = (n) => /twist|roll\d*$/.test(splitName(n).core);
    const limbUp = (n) => { let p = parentOf(n), guard = 0; while (p && isTwist(p) && guard++ < 8) p = parentOf(p); return p; };
    const shallowest = (list) => list.slice().sort((a, b) => depthOf(a.name) - depthOf(b.name))[0];
    const find = (side, cores, exact = true) => shallowest(info.filter((b) => b.side === side && cores.some((c) => (exact ? b.core === c : b.core.startsWith(c)))));
    const map = {}, notes = [];
    const set = (k, n) => { if (n && !Object.values(map).includes(n)) map[k] = n; };

    const head = find(null, ['head']);
    for (const side of ['left', 'right']) {
      const hand = find(side, ['hand', 'wrist']) || find(side, ['hand', 'wrist'], false);
      if (hand) {
        set(`${side}Hand`, hand.name);
        const lower = limbUp(hand.name), upper = lower && limbUp(lower), sh = upper && limbUp(upper);
        set(`${side}LowerArm`, lower); set(`${side}UpperArm`, upper);
        if (sh) { const s = splitName(sh); if (s.side === side || /(shoulder|collar|clavicle)/.test(s.core)) set(`${side}Shoulder`, sh); }
        // 指：手の下にある骨を、指ごとに浅い順に並べて割り当てる
        const under = info.filter((b) => chainUp(b.name).includes(hand.name));
        for (const [F, words] of FINGERS) {
          const fs = under.filter((b) => words.some((w) => b.core.includes(w)) && !(F === 'Ring' && /string/.test(b.core))).sort((a, b) => depthOf(a.name) - depthOf(b.name));
          const slots = F === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'];
          fs.slice(0, 3).forEach((b, i) => set(`${side}${F}${slots[i]}`, b.name));
        }
      }
      const foot = find(side, ['foot', 'ankle']) || find(side, ['foot', 'ankle'], false);
      if (foot) {
        set(`${side}Foot`, foot.name);
        const lower = limbUp(foot.name), upper = lower && limbUp(lower);
        set(`${side}LowerLeg`, lower); set(`${side}UpperLeg`, upper);
        const toe = shallowest(info.filter((b) => b.core.startsWith('toe') && chainUp(b.name).includes(foot.name)));
        if (toe) set(`${side}Toes`, toe.name);
      }
    }
    // 腰：名前（hips / hip / pelvis）→ 無ければ、左右の脚の共通の親
    let hips = find(null, ['hips', 'hip', 'pelvis']);
    if (!hips && map.leftUpperLeg && map.rightUpperLeg) {
      const a = chainUp(map.leftUpperLeg), b = new Set(chainUp(map.rightUpperLeg)), c = a.find((n) => b.has(n));
      if (c) hips = byName.get(c);
    }
    if (hips) map.hips = hips.name;
    // 背骨：腰から頭までの道のりにある骨。首を除いた残りの、いちばん下を spine、いちばん上を chest にする
    if (head && hips) {
      map.head = head.name;
      const up = chainUp(head.name), at = up.indexOf(hips.name);
      if (at >= 0) {
        const path = up.slice(0, at).reverse().filter((n) => !Object.values(map).includes(n));      // 腰のすぐ上 → 頭のすぐ下
        let necks = path.filter((n) => /neck/.test(splitName(n).core));
        if (!necks.length && path.length >= 3) necks = [path[path.length - 1]];
        const spine = path.filter((n) => !necks.includes(n));
        if (necks.length) map.neck = necks[0];
        if (spine.length) map.spine = spine[0];
        if (spine.length >= 2) map.chest = spine[spine.length - 1];
        if (spine.length > 2) notes.push(`背骨の骨が ${spine.length} 本あります。いちばん下を spine、いちばん上を chest にしました（間の骨の動きは chest に含まれます）`);
      } else notes.push('頭の骨が腰の骨の下につながっていません');
    }
    const required = ['hips', 'spine', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand',
      'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'];
    return { map, missing: required.filter((k) => !map[k]), notes };
  }

  /* ---------- 2〜5. 合わせ直し ---------- */
  /** 骨の向きを決めるのに使う「先の骨」 */
  const MAIN_CHILD = { spine: 'chest', chest: 'neck', neck: 'head' };
  for (const s of ['left', 'right']) {
    Object.assign(MAIN_CHILD, {
      [`${s}Shoulder`]: `${s}UpperArm`, [`${s}UpperArm`]: `${s}LowerArm`, [`${s}LowerArm`]: `${s}Hand`, [`${s}Hand`]: `${s}MiddleProximal`,
      [`${s}UpperLeg`]: `${s}LowerLeg`, [`${s}LowerLeg`]: `${s}Foot`, [`${s}Foot`]: `${s}Toes`,
      [`${s}ThumbMetacarpal`]: `${s}ThumbProximal`, [`${s}ThumbProximal`]: `${s}ThumbDistal`,
    });
    for (const f of ['Index', 'Middle', 'Ring', 'Little']) Object.assign(MAIN_CHILD, { [`${s}${f}Proximal`]: `${s}${f}Intermediate`, [`${s}${f}Intermediate`]: `${s}${f}Distal` });
  }

  /** 元の骨組みのレストから、VRM と同じ向き（左 +X・上 +Y・前 +Z）にそろえる回転を求める */
  function alignRotation(map, rest) {
    const P = (k) => (map[k] && rest[map[k]] ? rest[map[k]].p : null);
    const hips = P('hips'), top = P('head') || P('neck') || P('chest') || P('spine'), l = P('leftUpperLeg') || P('leftUpperArm'), r = P('rightUpperLeg') || P('rightUpperArm');
    if (!hips || !top || !l || !r) return [0, 0, 0, 1];
    const up = vnorm(sub(top, hips));
    let left = sub(l, r);
    left = vnorm(sub(left, up.map((v) => v * dot(left, up))));        // 上の向きと直角にする
    if (vlen(left) < 0.5 || vlen(up) < 0.5) return [0, 0, 0, 1];
    return qFromRows(left, up, cross(left, up));
  }

  /** 合わせ直す。
   *  src: { fps, frames, map, rest: { 骨: { p:[x,y,z], q:[x,y,z,w] } }（レストでのワールド位置・回転）,
   *         quat: { 骨: Float32Array(frames*4) }（各フレームのワールド回転）, hipsPos: Float32Array(frames*3)（腰のワールド位置） }
   *  戻り値 { fps, frames, rot: { VRM の骨: Float32Array(frames*4) }, hips: Float32Array(frames*3), scale, warnings } */
  function solve(src) {
    const SK = TC.vrma.SKELETON, map = src.map, rest = src.rest, n = src.frames, warnings = [];
    const A0 = alignRotation(map, rest), A0i = qinv(A0);
    const out = TC.vrma.BONES.filter((b) => map[b] && rest[map[b]] && src.quat[map[b]]);
    if (!out.includes('hips')) throw new Error('腰（hips）にあたる骨が見つかりません');
    const has = new Set(out);
    // 骨ごとの補正：レストでの骨の向き（そろえたあと）を、T ポーズの向きに重ねる。
    // 親の補正をまずかけ、それでも向きが合わないぶんだけを足す（A ポーズなら肩で一度直せば、その先の腕や指は直さずに済み、余計なねじれが入らない）。
    // 向きが決められない骨（先の骨が無い）は、親の補正をそのまま使う
    const C = {}, parentOut = {};
    for (const b of out) {
      let p = SK[b][0]; while (p && !has.has(p)) p = SK[p][0];
      parentOut[b] = p || null;
      let c = b !== 'hips' && p ? C[p] : [0, 0, 0, 1];
      const child = MAIN_CHILD[b];
      if (b !== 'hips' && child && map[child] && rest[map[child]]) {
        const ds = vnorm(qrot(c, qrot(A0, sub(rest[map[child]].p, rest[map[b]].p)))), dt = vnorm(sub(SK[child].slice(1), SK[b].slice(1)));
        if (vlen(ds) > 0.5) c = qnorm(qmul(qFromTo(ds, dt), c));
      }
      C[b] = c;
    }
    // 大きさ：脚の長さ（股 → ひざ → 足首）の比
    const legLen = (get, s) => { const a = get(`${s}UpperLeg`), k = get(`${s}LowerLeg`), f = get(`${s}Foot`); return a && k && f ? vlen(sub(a, k)) + vlen(sub(k, f)) : 0; };
    const srcLeg = ['left', 'right'].map((s) => legLen((k) => (map[k] && rest[map[k]] ? rest[map[k]].p : null), s)).filter((v) => v > 0);
    const tgtLeg = legLen((k) => SK[k].slice(1), 'left');
    let scale = srcLeg.length ? tgtLeg / (srcLeg.reduce((a, b) => a + b, 0) / srcLeg.length) : 0;
    if (!(scale > 0) || !isFinite(scale)) { scale = 1; warnings.push('脚の長さが分からないので、大きさを合わせられませんでした'); }

    const rot = {}, restInv = {};
    for (const b of out) { rot[b] = new Float32Array(n * 4); restInv[b] = qinv(rest[map[b]].q); }
    const hips = new Float32Array(n * 3), T = {}, lows = [];
    // 足の裏の点（かかと・指の付け根の下）。足首から見た位置（T ポーズ）。床の高さを決めるのに使う
    const offs = (a, b) => sub(SK[b].slice(1), SK[a].slice(1)), legOK = (s) => has.has(`${s}UpperLeg`) && has.has(`${s}LowerLeg`) && has.has(`${s}Foot`);
    const SOLE = [[0, -SK.leftFoot[2], -0.05], [0, -SK.leftFoot[2], SK.leftToes[3]]];
    for (let i = 0; i < n; i++) {
      for (const b of out) {
        const q = src.quat[map[b]], w = [q[i * 4], q[i * 4 + 1], q[i * 4 + 2], q[i * 4 + 3]];
        // レストからの回転（ワールド）を VRM の向きにそろえ、骨ごとの補正をかける
        T[b] = qmul(qmul(qmul(A0, qmul(w, restInv[b])), A0i), qinv(C[b]));
      }
      for (const b of out) {
        let l = parentOut[b] ? qmul(qinv(T[parentOut[b]]), T[b]) : T[b];
        l = qnorm(l);
        if (!(isFinite(l[0]) && isFinite(l[1]) && isFinite(l[2]) && isFinite(l[3]))) l = i > 0 ? Array.from(rot[b].subarray((i - 1) * 4, i * 4)) : [0, 0, 0, 1];      // 大きさ 0 の骨など：前のコマの向きを使う（NaN を書き出さない）
        if (i > 0) { const o = (i - 1) * 4, r = rot[b]; if (r[o] * l[0] + r[o + 1] * l[1] + r[o + 2] * l[2] + r[o + 3] * l[3] < 0) l = [-l[0], -l[1], -l[2], -l[3]]; }       // 前のフレームと同じ側に（補間で遠回りしないように）
        rot[b].set(l, i * 4);
      }
      const p = qrot(A0, [src.hipsPos[i * 3], src.hipsPos[i * 3 + 1], src.hipsPos[i * 3 + 2]]);
      hips[i * 3] = p[0] * scale; hips[i * 3 + 1] = p[1] * scale; hips[i * 3 + 2] = p[2] * scale;
      // このフレームで、足の裏のいちばん低い点の高さ（書き出す骨組みで、腰 → 太もも → すね → 足首とたどって求める）
      let low = Infinity;
      for (const sd of ['left', 'right']) {
        if (!legOK(sd)) continue;
        const U = `${sd}UpperLeg`, L = `${sd}LowerLeg`, F = `${sd}Foot`;
        const a = qrot(T.hips, offs('hips', U)), b2 = qrot(T[U], offs(U, L)), c2 = qrot(T[L], offs(L, F));
        const ankleY = hips[i * 3 + 1] + a[1] + b2[1] + c2[1];
        for (const pt of SOLE) low = Math.min(low, ankleY + qrot(T[F], pt)[1]);
      }
      if (isFinite(low)) lows.push(low);
    }
    // 床：足の裏がいちばん低くなるところが床に着くようにする（1 コマだけの乱れに引きずられないよう、低い方から 2% のところを取る）
    let lift = 0;
    if (lows.length) { lows.sort((x, y) => x - y); lift = -lows[Math.min(lows.length - 1, Math.floor(lows.length * 0.02))]; }
    else warnings.push('床の高さが分からないので、高さは手で合わせてください');
    const x0 = hips[0], z0 = hips[2];
    for (let i = 0; i < n; i++) { hips[i * 3] -= x0; hips[i * 3 + 1] += lift; hips[i * 3 + 2] -= z0; }       // 最初のフレームで原点の真上に立つ
    const missing = TC.vrma.BONES.filter((b) => !has.has(b) && !/(Thumb|Index|Middle|Ring|Little|Toes|Shoulder)/.test(b) && b !== 'neck' && b !== 'chest');
    if (missing.length) warnings.push(`対応する骨が無いため動かない骨: ${missing.join(', ')}`);
    return { fps: src.fps, frames: n, rot, hips, scale, warnings };
  }

  /** 使う区間を切り出して整える。
   *  opts: { start, end（秒）, loopBlend（秒。終わりを始まりの姿勢へなめらかにつなぐ長さ。0 でつながない）,
   *          inPlace（true で、区間の終わりに元の位置へ戻るよう、前後左右の流れを取り除く）, lift（m。高さの手直し）, turn（度。体の向きの手直し。上から見て反時計回り） } */
  function cut(data, opts) {
    opts = opts || {};
    const fps = data.fps, last = data.frames - 1;
    let a = Math.max(0, Math.min(last, Math.round((opts.start || 0) * fps)));
    let b = Math.max(0, Math.min(last, Math.round((opts.end == null ? last / fps : opts.end) * fps)));
    if (b < a) [a, b] = [b, a];
    if (b - a < 1) { if (b < last) b = a + 1; else a = b - 1; }
    const n = b - a + 1, rot = {};
    for (const k in data.rot) rot[k] = data.rot[k].slice(a * 4, (b + 1) * 4);
    const hips = data.hips.slice(a * 3, (b + 1) * 3);
    // 体の向き：腰の回転と位置を、上向きの軸まわりに回す
    if (opts.turn) {
      const h = (opts.turn * Math.PI / 180) / 2, qy = [0, Math.sin(h), 0, Math.cos(h)];
      for (let i = 0; i < n; i++) {
        rot.hips.set(qmul(qy, [rot.hips[i * 4], rot.hips[i * 4 + 1], rot.hips[i * 4 + 2], rot.hips[i * 4 + 3]]), i * 4);
        hips.set(qrot(qy, [hips[i * 3], hips[i * 3 + 1], hips[i * 3 + 2]]), i * 3);
      }
    }
    const x0 = hips[0], z0 = hips[2], dx = hips[(n - 1) * 3] - x0, dz = hips[(n - 1) * 3 + 2] - z0;
    for (let i = 0; i < n; i++) {
      const t = n > 1 ? i / (n - 1) : 0;
      hips[i * 3] -= x0 + (opts.inPlace ? dx * t : 0);
      hips[i * 3 + 1] += opts.lift || 0;
      hips[i * 3 + 2] -= z0 + (opts.inPlace ? dz * t : 0);
    }
    // 終わりを始まりへつなぐ：最後の k フレームを、だんだん最初のフレームの姿勢へ寄せる
    const k = Math.min(n - 1, Math.max(0, Math.round((opts.loopBlend || 0) * fps)));
    if (k > 0) {
      for (let i = n - k; i < n; i++) {
        const w = smooth((i - (n - 1 - k)) / k);
        for (const key in rot) {
          const r = rot[key], q = qslerp([r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]], [r[0], r[1], r[2], r[3]], w);
          r.set(q, i * 4);
        }
        for (let c = 0; c < 3; c++) hips[i * 3 + c] += (hips[c] - hips[i * 3 + c]) * w;
      }
    }
    return { fps, frames: n, rot, hips };
  }

  /** 始まりと終わりの姿勢がどれだけ違うか（度。全部の骨の回転の差のうち最大のもの）。繰り返しのつなぎ目の目安 */
  function loopGap(data) {
    let worst = 0;
    const n = data.frames;
    for (const k in data.rot) {
      const r = data.rot[k], o = (n - 1) * 4;
      const d = Math.abs(r[0] * r[o] + r[1] * r[o + 1] + r[2] * r[o + 2] + r[3] * r[o + 3]);
      worst = Math.max(worst, 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI);
    }
    return worst;
  }

  /** 2 つのフレームの姿勢の違い（度。全部の骨の回転の差の平均に、腰の高さの差（1cm を 1° と数える）を足したもの） */
  function poseDistance(data, i, j) {
    let sum = 0, cnt = 0;
    for (const k in data.rot) {
      const r = data.rot[k], a = i * 4, b = j * 4;
      const d = Math.abs(r[a] * r[b] + r[a + 1] * r[b + 1] + r[a + 2] * r[b + 2] + r[a + 3] * r[b + 3]);
      sum += 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI; cnt++;
    }
    return (cnt ? sum / cnt : 0) + Math.abs(data.hips[i * 3 + 1] - data.hips[j * 3 + 1]) * 100;
  }
  /** 繰り返しの終わりを探す：start（秒）の姿勢にいちばん近いフレームの時刻（秒）。minLen〜maxLen（秒）先までを調べる */
  function findLoopEnd(data, start, minLen, maxLen) {
    const fps = data.fps, a = Math.max(0, Math.min(data.frames - 1, Math.round(start * fps)));
    const lo = Math.min(data.frames - 1, a + Math.max(2, Math.round((minLen || 0.4) * fps))), hi = Math.min(data.frames - 1, a + Math.round((maxLen || 1e9) * fps));
    let best = -1, bd = Infinity;
    for (let j = lo; j <= hi; j++) { const d = poseDistance(data, a, j); if (d < bd) { bd = d; best = j; } }
    return best < 0 ? null : { time: best / fps, distance: bd };
  }
  /** 折り返しを探す：区間（秒）の中で、始まりの姿勢からいちばん離れるフレームの時刻（秒） */
  function findTurn(data, start, end) {
    const fps = data.fps, a = Math.max(0, Math.round(start * fps)), b = Math.min(data.frames - 1, Math.round(end * fps));
    let best = a, bd = -1;
    for (let j = a + 1; j < b; j++) { const d = poseDistance(data, a, j); if (d > bd) { bd = d; best = j; } }
    return best / fps;
  }

  /** ファイル名にできる名前にする（半角の英数字と _ だけ。空なら motion） */
  function safeFileName(name) {
    const s = String(name || '').replace(/\.[a-z0-9]+$/i, '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
    return (s || 'motion').slice(0, 40);
  }
  /** モーションの一覧（motions/catalog.json）に足す 1 件を作る */
  function catalogEntry(o) {
    const e = { file: o.file, name: o.name || o.file.replace(/\.vrma$/i, ''), kind: o.kind === 'cardio' ? 'cardio' : 'strength',
      tempo_down: o.tempo_down > 0 ? o.tempo_down : 2, tempo_up: o.tempo_up > 0 ? o.tempo_up : 2, met: o.met > 0 ? o.met : (o.kind === 'cardio' ? 6 : 3.8) };
    const labels = o.phase_labels;
    if (Array.isArray(labels) && labels.length === 2 && labels.every((s) => typeof s === 'string' && s)) e.phase_labels = labels.slice();
    if (o.anim_down_ratio > 0 && o.anim_down_ratio < 1 && Math.abs(o.anim_down_ratio - 0.5) > 0.005) e.anim_down_ratio = Math.round(o.anim_down_ratio * 1000) / 1000;
    if (o.mirror) e.mirror = 'alternate';
    if (o.camera) e.camera = o.camera;
    if (o.intro) e.intro = o.intro;
    if (o.note) e.note = o.note;
    return e;
  }
  /** 一覧（catalog.json の中身）に 1 件を足す。同じファイル名があれば、その項目に重ねる（今回決めた項目だけを書き換え、
   *  手で足してあった説明（intro など）は残す）。新しいオブジェクトを返す */
  function addToCatalog(catalog, entry) {
    const c = catalog && typeof catalog === 'object' ? JSON.parse(JSON.stringify(catalog)) : { version: 1, motions: [] };
    if (!Array.isArray(c.motions)) c.motions = [];
    const i = c.motions.findIndex((m) => m && String(m.file).toLowerCase() === entry.file.toLowerCase());
    if (i >= 0) c.motions[i] = { ...c.motions[i], ...entry }; else c.motions.push(entry);
    return c;
  }

  TC.retarget = { splitName, sharedPrefix, autoMap, alignRotation, solve, cut, loopGap, poseDistance, findLoopEnd, findTurn, safeFileName, catalogEntry, addToCatalog, MAIN_CHILD,
    math: { qmul, qinv, qnorm, qrot, qFromTo, qFromRows, qslerp } };
})(typeof window !== 'undefined' ? window : globalThis);
