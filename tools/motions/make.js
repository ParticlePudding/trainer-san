#!/usr/bin/env node
/* トレーナーさん モーション生成ツール（tools/motions/make.js）
 *
 * Node.js 標準モジュールのみで動作する（npm install 不要）。
 * tools/motions/defs/<name>.json のキーフレーム表から 30fps の .vrma を生成し、
 * assets/motions/<name>.vrma に書き出す。
 *
 * 使い方：
 *   node tools/motions/make.js                 # defs/ 内の全モーションを生成
 *   node tools/motions/make.js squat lunge     # 指定したモーションのみ生成
 *   node tools/motions/make.js --check         # 書き出さずに検証のみ実行
 *   node tools/motions/make.js --report        # カメラ判定（core/pose.js）の詳細も表示
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFS_DIR = path.join(__dirname, 'defs');
const OUT_DIR = path.join(ROOT, 'assets', 'motions');
const CATALOG_PATH = path.join(OUT_DIR, 'catalog.json');

// core モジュールを globalThis.TrainerCore へ読み込む
require(path.join(ROOT, 'core', 'vrma.js'));
require(path.join(ROOT, 'core', 'retarget.js'));
require(path.join(ROOT, 'core', 'timeline.js'));
require(path.join(ROOT, 'core', 'pose.js'));

const TC = globalThis.TrainerCore;
const M = TC.retarget.math;
const SK = TC.vrma.SKELETON;
const BONES = TC.vrma.BONES;
const DEG = Math.PI / 180;

/* ---------- 回転・補間ユーティリティ ---------- */

/** オイラー角 [rx, ry, rz]（度）をクォータニオン [x, y, z, w] に変換する。
 *  回転順は R = Rx * Ry * Rz（Tポーズの骨に Z → Y → X の順で親座標系回転を掛ける＝固有 XYZ）。
 *  左右反転は [rx, -ry, -rz] → [x, -y, -z, w] と一致する。 */
function eulerDegToQuat(deg) {
  const hx = (deg[0] || 0) * DEG * 0.5;
  const hy = (deg[1] || 0) * DEG * 0.5;
  const hz = (deg[2] || 0) * DEG * 0.5;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  // q = qx * qy * qz
  return M.qnorm([
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ]);
}

/** 2つの単位クォータニオン間の角度差（度） */
function quatAngleDeg(a, b) {
  const d = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
  return 2 * Math.acos(d) * 180 / Math.PI;
}

/** 周期的 Fritsch-Carlson 単調3次エルミート補間（PCHIP）の接線計算。
 *  - 各キーフレームを正確に通過する
 *  - 折り返し点（極値）で速度が 0 になりオーバーシュートしない（関節の逆曲がり・床貫通を防ぐ）
 *  - 単調区間の中間キーフレームやループの継ぎ目（t=0/1）では速度がなめらかにつながる */
function buildPeriodicPchip(ts, ys) {
  const m = ts.length - 1; // ts[0] === 0, ts[m] === 1, ys[0] === ys[m]
  const h = new Array(m);
  const d = new Array(m);
  for (let i = 0; i < m; i++) {
    h[i] = ts[i + 1] - ts[i];
    d[i] = (ys[i + 1] - ys[i]) / h[i];
  }
  const tang = new Array(m + 1);
  for (let i = 0; i < m; i++) {
    const prev = (i - 1 + m) % m;
    const d0 = d[prev], d1 = d[i];
    if (d0 * d1 <= 0) {
      tang[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[prev];
      const w2 = h[i] + 2 * h[prev];
      tang[i] = (w1 + w2) / (w1 / d0 + w2 / d1);
    }
  }
  tang[m] = tang[0];
  return function evalAt(u) {
    if (u <= 0) return ys[0];
    if (u >= 1) return ys[m];
    let i = 0;
    while (i < m - 1 && u > ts[i + 1]) i++;
    const hi = h[i];
    const s = (u - ts[i]) / hi;
    const s2 = s * s, s3 = s2 * s;
    return (
      (2 * s3 - 3 * s2 + 1) * ys[i] +
      (s3 - 2 * s2 + s) * hi * tang[i] +
      (-2 * s3 + 3 * s2) * ys[i + 1] +
      (s3 - s2) * hi * tang[i + 1]
    );
  };
}

/* ---------- 指の握り（自然な手の形） ---------- */

const FINGER_JOINTS = [
  ['IndexProximal', 0.85], ['IndexIntermediate', 0.95], ['IndexDistal', 0.65],
  ['MiddleProximal', 0.92], ['MiddleIntermediate', 1.00], ['MiddleDistal', 0.70],
  ['RingProximal', 0.98], ['RingIntermediate', 1.05], ['RingDistal', 0.72],
  ['LittleProximal', 1.05], ['LittleIntermediate', 1.10], ['LittleDistal', 0.75],
];

function applyFingerGrip(rotMap, side, grip) {
  const g = Math.max(0, Math.min(1, grip));
  const sg = side === 'left' ? -1 : 1; // 左手の指曲げは -Z、右手は +Z
  for (const [part, scale] of FINGER_JOINTS) {
    const bone = side + part;
    if (!rotMap[bone]) {
      rotMap[bone] = [0, 0, sg * 68 * g * scale];
    }
  }
  // 親指は内側（掌側）へ軽く曲げる
  const tm = side + 'ThumbMetacarpal';
  const tp = side + 'ThumbProximal';
  const td = side + 'ThumbDistal';
  if (!rotMap[tm]) rotMap[tm] = [14 * g, -sg * 22 * g, sg * 18 * g];
  if (!rotMap[tp]) rotMap[tp] = [10 * g, -sg * 18 * g, sg * 24 * g];
  if (!rotMap[td]) rotMap[td] = [8 * g, -sg * 12 * g, sg * 28 * g];
}

/* ---------- キーフレーム展開・左右反転 ---------- */

function mirrorEuler(deg) {
  return [deg[0] || 0, -(deg[1] || 0), -(deg[2] || 0)];
}

function swapBoneName(b) {
  if (b.startsWith('left')) return 'right' + b.slice(4);
  if (b.startsWith('right')) return 'left' + b.slice(5);
  return b;
}

function mirrorDef(srcDef, newName) {
  const out = JSON.parse(JSON.stringify(srcDef));
  out.name = newName;
  delete out.mirror_from;
  for (const kf of out.keyframes) {
    if (kf.hips) kf.hips = [-kf.hips[0], kf.hips[1], kf.hips[2]];
    const gL = kf.gripL, gR = kf.gripR;
    if (gL !== undefined || gR !== undefined) {
      kf.gripL = gR;
      kf.gripR = gL;
    }
    if (kf.rot) {
      const nextRot = {};
      for (const [b, v] of Object.entries(kf.rot)) {
        nextRot[swapBoneName(b)] = mirrorEuler(v);
      }
      kf.rot = nextRot;
    }
  }
  return out;
}

function expandKeyframe(kf, def) {
  const rot = {};
  if (kf.sym) {
    for (const [suffix, v] of Object.entries(kf.sym)) {
      rot['left' + suffix] = [v[0] || 0, v[1] || 0, v[2] || 0];
      rot['right' + suffix] = mirrorEuler(v);
    }
  }
  if (kf.rot) {
    for (const [b, v] of Object.entries(kf.rot)) {
      rot[b] = [v[0] || 0, v[1] || 0, v[2] || 0];
    }
  }
  const defaultGrip = def.finger_grip !== undefined ? def.finger_grip : 0.35;
  const gL = kf.gripL !== undefined ? kf.gripL : (kf.grip !== undefined ? kf.grip : defaultGrip);
  const gR = kf.gripR !== undefined ? kf.gripR : (kf.grip !== undefined ? kf.grip : defaultGrip);
  if (gL > 0) applyFingerGrip(rot, 'left', gL);
  if (gR > 0) applyFingerGrip(rot, 'right', gR);

  // 未指定の骨のチェック（タイプミス防止）
  for (const b of Object.keys(rot)) {
    if (!SK[b]) throw new Error(`未知の骨名です: "${b}"`);
  }
  const expr = {};
  const mergedExpr = Object.assign({}, def.expr || {}, kf.expr || {});
  for (const [k, v] of Object.entries(mergedExpr)) {
    if (!TC.vrma.EXPR_PRESETS || !TC.vrma.EXPR_PRESETS.has(k)) {
      throw new Error(`未知の表情名です: "${k}"`);
    }
    expr[k] = Math.max(0, Math.min(1, Number(v) || 0));
  }
  return {
    t: kf.t,
    hips: kf.hips ? kf.hips.slice(0, 3) : [0, TC.vrma.HIPS_HEIGHT, 0],
    lift: kf.lift || 0,
    rot,
    expr,
  };
}

/* ---------- 解析的 2 ボーン脚 IK（足裏固定・膝トラッキング・重心安定用） ---------- */

const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vadd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vscale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
const vnorm = (a) => { const l = vlen(a); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };

/** 基底ベクトル (X, Y, Z)（列ベクトル＝ローカル軸のワールド向き）からクォータニオンを作る */
function quatFromBasis(X, Y, Z) {
  // M.qFromRows は行ベクトルを取るため転置して渡す
  return M.qFromRows([X[0], Y[0], Z[0]], [X[1], Y[1], Z[1]], [X[2], Y[2], Z[2]]);
}

/** 片脚の解析的 2 ボーン IK を解き、UpperLeg / LowerLeg / Foot のローカル回転を frameRot に書き込む。
 *  - hipPos: 股関節のワールド位置
 *  - ankleTarget: 足首（Foot 骨）の目標ワールド位置（床接地なら y = 0.10）
 *  - poleDir: 膝を向けるワールド方向（例：つま先方向 [sin(toeOut), 0, cos(toeOut)]）
 *  - toeOutDeg: 足先の外向き角度（左足 +、右足 -）
 *  - footPitchDeg: 足首の底屈（つま先立ちなら +、フラットなら 0） */
function solveLegIK(frameRot, hipsWorldQ, side, hipPos, ankleTarget, poleDir, toeOutDeg, footPitchDeg = 0) {
  const upperB = side + 'UpperLeg';
  const lowerB = side + 'LowerLeg';
  const footB = side + 'Foot';
  const L1 = Math.abs(SK[lowerB][2] - SK[upperB][2]); // 0.41m
  const L2 = Math.abs(SK[footB][2] - SK[lowerB][2]);  // 0.41m

  const toTarget = vsub(ankleTarget, hipPos);
  const distRaw = vlen(toTarget);
  const maxD = (L1 + L2) * 0.9995;
  const minD = Math.abs(L1 - L2) + 0.02;
  const d = Math.max(minD, Math.min(maxD, distRaw));
  const dir = distRaw > 1e-9 ? vscale(toTarget, 1 / distRaw) : [0, -1, 0];

  // 余弦定理で股関節〜膝の距離成分を計算
  const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // dir に直交する pole 方向（膝の曲がる方向）
  const pProj = vsub(poleDir, vscale(dir, vdot(poleDir, dir)));
  const bendDir = vlen(pProj) > 1e-6 ? vnorm(pProj) : [0, 0, 1];

  const kneePos = vadd(hipPos, vadd(vscale(dir, L1 * cosA), vscale(bendDir, L1 * sinA)));
  const anklePos = vadd(hipPos, vscale(dir, d));

  // 1. UpperLeg のワールド回転（ローカル -Y が thighDir、ローカル +Z が膝の前方向 bendDir に近づく）
  const thighDir = vnorm(vsub(kneePos, hipPos));
  const uY = vscale(thighDir, -1);
  const uX = vnorm(vcross(uY, bendDir));
  const uZ = vcross(uX, uY);
  const qUpperW = quatFromBasis(uX, uY, uZ);

  // 2. LowerLeg のワールド回転（ローカル -Y が shinDir、ローカル +X は膝ヒンジ軸 uX と一致）
  const shinDir = vnorm(vsub(anklePos, kneePos));
  const lY = vscale(shinDir, -1);
  const lZ = vnorm(vcross(uX, lY));
  const lX = vcross(lY, lZ);
  const qLowerW = quatFromBasis(lX, lY, lZ);

  // 3. Foot のワールド回転（床に対して水平・つま先を外向き toeOutDeg、必要なら footPitchDeg で底屈）
  const qFootW = eulerDegToQuat([footPitchDeg, toeOutDeg, 0]);

  frameRot[upperB] = M.qnorm(M.qmul(M.qinv(hipsWorldQ), qUpperW));
  frameRot[lowerB] = M.qnorm(M.qmul(M.qinv(qUpperW), qLowerW));
  frameRot[footB] = M.qnorm(M.qmul(M.qinv(qLowerW), qFootW));
}

/** 片腕の解析的 2 ボーン IK を解き、UpperArm / LowerArm / Hand のローカル回転を frameRot に書き込む。
 *  - shoulderParentQ: leftShoulder / rightShoulder のワールド回転
 *  - shoulderPos: UpperArm 付け根のワールド位置
 *  - handTarget: Hand（手首）の目標ワールド位置（床接地なら y = 0.03）
 *  - elbowPoleDir: ひじを向けるワールド方向（例：外後ろ [±0.7, 0.25, -0.7]）
 *  - handFloor: true のとき掌を床（y=0）にぴったり平らに着く回転にする（指先 +Z、わずかに外向き handOutDeg） */
function solveArmIK(frameRot, shoulderParentQ, side, shoulderPos, handTarget, elbowPoleDir, handFloor = true, handOutDeg = 8) {
  const upperB = side + 'UpperArm';
  const lowerB = side + 'LowerArm';
  const handB = side + 'Hand';
  const L1 = Math.abs(SK[lowerB][1] - SK[upperB][1]); // 0.27m
  const L2 = Math.abs(SK[handB][1] - SK[lowerB][1]);  // 0.25m

  const toTarget = vsub(handTarget, shoulderPos);
  const distRaw = vlen(toTarget);
  const maxD = (L1 + L2) * 0.998;
  const minD = Math.abs(L1 - L2) + 0.05;
  const d = Math.max(minD, Math.min(maxD, distRaw));
  const dir = distRaw > 1e-9 ? vscale(toTarget, 1 / distRaw) : [0, -1, 0];

  const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  const pProj = vsub(elbowPoleDir, vscale(dir, vdot(elbowPoleDir, dir)));
  const bendDir = vlen(pProj) > 1e-6 ? vnorm(pProj) : [0, 0, -1];

  const elbowPos = vadd(shoulderPos, vadd(vscale(dir, L1 * cosA), vscale(bendDir, L1 * sinA)));
  const wristPos = vadd(shoulderPos, vscale(dir, d));

  const uDir = vnorm(vsub(elbowPos, shoulderPos));
  const fDir = vnorm(vsub(wristPos, elbowPos));

  let qUpperW, qLowerW, qHandW;
  if (side === 'left') {
    const uX = uDir;
    const rawY = vcross(fDir, uDir);
    const uY = vlen(rawY) > 1e-6 ? vnorm(rawY) : vnorm(vcross(bendDir, uX));
    const uZ = vcross(uX, uY);
    qUpperW = quatFromBasis(uX, uY, uZ);

    const lX = fDir;
    const lY = uY;
    const lZ = vcross(lX, lY);
    qLowerW = quatFromBasis(lX, lY, lZ);

    if (handFloor) {
      const a = handOutDeg * DEG;
      const hX = [Math.sin(a), 0, Math.cos(a)]; // 指先：前＋わずかに外
      const hY = [0, 1, 0];                     // 手の甲：真上
      const hZ = vcross(hX, hY);
      qHandW = quatFromBasis(hX, hY, hZ);
    }
  } else {
    const uX = vscale(uDir, -1);
    const rawY = vcross(uDir, fDir);
    const uY = vlen(rawY) > 1e-6 ? vnorm(rawY) : vnorm(vcross(uX, bendDir));
    const uZ = vcross(uX, uY);
    qUpperW = quatFromBasis(uX, uY, uZ);

    const lX = vscale(fDir, -1);
    const lY = uY;
    const lZ = vcross(lX, lY);
    qLowerW = quatFromBasis(lX, lY, lZ);

    if (handFloor) {
      const a = -handOutDeg * DEG;
      const hX = [-Math.sin(a), 0, -Math.cos(a)]; // -X が指先（前＋わずかに外）
      const hY = [0, 1, 0];                       // 手の甲：真上
      const hZ = vcross(hX, hY);
      qHandW = quatFromBasis(hX, hY, hZ);
    }
  }

  frameRot[upperB] = M.qnorm(M.qmul(M.qinv(shoulderParentQ), qUpperW));
  frameRot[lowerB] = M.qnorm(M.qmul(M.qinv(qUpperW), qLowerW));
  if (qHandW) frameRot[handB] = M.qnorm(M.qmul(M.qinv(qLowerW), qHandW));
}

/** 全身のおおよその重心（CoM）を主要体節の質量比（Dempster 近似）から計算する */
function computeCoM(pos) {
  const segs = [
    ['hips', 'hips', 0.14],
    ['hips', 'spine', 0.14],
    ['spine', 'chest', 0.22],
    ['neck', 'head', 0.08],
    ['leftUpperArm', 'leftLowerArm', 0.028],
    ['rightUpperArm', 'rightLowerArm', 0.028],
    ['leftLowerArm', 'leftHand', 0.022],
    ['rightLowerArm', 'rightHand', 0.022],
    ['leftUpperLeg', 'leftLowerLeg', 0.10],
    ['rightUpperLeg', 'rightLowerLeg', 0.10],
    ['leftLowerLeg', 'leftFoot', 0.06],
    ['rightLowerLeg', 'rightFoot', 0.06],
  ];
  let cx = 0, cy = 0, cz = 0, wsum = 0;
  for (const [a, b, w] of segs) {
    if (!pos[a] || !pos[b]) continue;
    cx += 0.5 * (pos[a][0] + pos[b][0]) * w;
    cy += 0.5 * (pos[a][1] + pos[b][1]) * w;
    cz += 0.5 * (pos[a][2] + pos[b][2]) * w;
    wsum += w;
  }
  return wsum > 0 ? [cx / wsum, cy / wsum, cz / wsum] : [0, 0, 0];
}

/* ---------- 接地計算（床 y=0 への自動合わせ） ---------- */

// 各骨の肉厚（床面までのオフセット m）
const CONTACT_OFFSET = {
  leftToes: 0.02, rightToes: 0.02,
  leftFoot: 0.10, rightFoot: 0.10,
  leftLowerLeg: 0.055, rightLowerLeg: 0.055,
  leftHand: 0.03, rightHand: 0.03,
  hips: 0.085, spine: 0.085, chest: 0.095, head: 0.10,
};

function lowestClearance(pos, mode) {
  let bones;
  if (mode === 'feet') {
    bones = ['leftToes', 'rightToes', 'leftFoot', 'rightFoot'];
  } else if (mode === 'toes') {
    bones = ['leftToes', 'rightToes'];
  } else if (mode === 'floor') {
    bones = ['leftToes', 'rightToes', 'leftFoot', 'rightFoot', 'leftLowerLeg', 'rightLowerLeg', 'leftHand', 'rightHand', 'hips', 'spine', 'chest', 'head'];
  } else if (Array.isArray(mode)) {
    bones = mode;
  } else {
    return 0;
  }
  let minY = Infinity;
  for (const b of bones) {
    if (!pos[b]) continue;
    const off = CONTACT_OFFSET[b] || 0.03;
    const y = pos[b][1] - off;
    if (y < minY) minY = y;
  }
  return minY;
}

/* ---------- モーション生成 ---------- */

function generateMotion(def) {
  const fps = def.fps || 30;
  const duration = def.duration || 2.0;
  const frames = Math.max(2, Math.round(duration * fps) + 1); // 0..duration を含む（先頭と末尾が同一姿勢）
  const groundMode = def.ground !== undefined ? def.ground : 'feet';

  // キーフレームを展開し、t=0 と t=1 を保証する
  let kfs = def.keyframes.map((kf) => expandKeyframe(kf, def)).sort((a, b) => a.t - b.t);
  if (kfs.length < 2) throw new Error('キーフレームは2つ以上必要です');
  if (Math.abs(kfs[0].t) > 1e-6) throw new Error('最初のキーフレームは t=0 にしてください');
  if (Math.abs(kfs[kfs.length - 1].t - 1) > 1e-6) {
    // t=1 が省略されている場合は t=0 をコピーしてループを閉じる
    const end = JSON.parse(JSON.stringify(kfs[0]));
    end.t = 1;
    kfs.push(end);
  }

  // 使用するすべての骨を集める（主要 21 骨は常に含め、モーション切り替え時に前の姿勢が残らないようにする）
  const CORE_BONES = [
    'hips', 'spine', 'chest', 'neck', 'head',
    'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand',
    'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg', 'leftFoot', 'rightFoot', 'leftToes', 'rightToes',
  ];
  const boneSet = new Set(CORE_BONES);
  for (const kf of kfs) for (const b of Object.keys(kf.rot)) boneSet.add(b);
  const usedBones = BONES.filter((b) => boneSet.has(b));

  const ts = kfs.map((kf) => kf.t);

  // 各チャンネルの周期的 PCHIP 補間器を構築
  const hipsEval = [0, 1, 2].map((ax) => buildPeriodicPchip(ts, kfs.map((kf) => kf.hips[ax])));
  const liftEval = buildPeriodicPchip(ts, kfs.map((kf) => kf.lift));
  const boneEval = {};
  for (const b of usedBones) {
    boneEval[b] = [0, 1, 2].map((ax) => buildPeriodicPchip(ts, kfs.map((kf) => (kf.rot[b] ? kf.rot[b][ax] : 0))));
  }
  const exprSet = new Set();
  for (const kf of kfs) if (kf.expr) for (const k of Object.keys(kf.expr)) exprSet.add(k);
  const usedExprs = [...exprSet];
  const exprEval = {};
  const exprOut = {};
  for (const k of usedExprs) {
    exprEval[k] = buildPeriodicPchip(ts, kfs.map((kf) => (kf.expr && kf.expr[k] != null ? kf.expr[k] : 0)));
    exprOut[k] = new Float32Array(frames);
  }

  // 全フレームを評価
  const rotOut = {};
  for (const b of usedBones) rotOut[b] = new Float32Array(frames * 4);
  const hipsOut = new Float32Array(frames * 3);
  const prevQ = {};

  // 定数トラックは three-vrm-animation の最適化で省略され、前のモーションの姿勢が残ることがあるため、
  // 全フレームが同一の骨には視認できない微小揺らぎ（0.05°・両端 0°）を入れてトラックを確実に保持する。
  const isConstBone = {};
  for (const b of usedBones) {
    const v0 = kfs[0].rot[b] || [0, 0, 0];
    isConstBone[b] = kfs.every((kf) => {
      const v = kf.rot[b] || [0, 0, 0];
      return Math.abs(v[0] - v0[0]) < 1e-4 && Math.abs(v[1] - v0[1]) < 1e-4 && Math.abs(v[2] - v0[2]) < 1e-4;
    });
  }

  for (let i = 0; i < frames; i++) {
    const u = i / (frames - 1);
    const micro = 0.05 * Math.sin(2 * Math.PI * u);
    const frameRot = {};
    for (const b of usedBones) {
      const rx = boneEval[b][0](u) + (isConstBone[b] ? micro : 0);
      const ry = boneEval[b][1](u);
      const rz = boneEval[b][2](u);
      frameRot[b] = eulerDegToQuat([rx, ry, rz]);
    }

    let hx = hipsEval[0](u);
    let hy = hipsEval[1](u);
    let hz = hipsEval[2](u);

    if (def.foot_ik) {
      const ik = def.foot_ik;
      const hipsQ = frameRot.hips;
      const toeOut = ik.toe_out != null ? ik.toe_out : 12;
      const kneeOut = ik.knee_out != null ? ik.knee_out : toeOut + 3;
      const footPitch = ik.foot_pitch != null ? ik.foot_pitch : 0;
      const lTarget = ik.left || [0.16, 0.10, 0];
      const rTarget = ik.right || [-0.16, 0.10, 0];
      const lHipOff = [SK.leftUpperLeg[1] - SK.hips[1], SK.leftUpperLeg[2] - SK.hips[2], SK.leftUpperLeg[3] - SK.hips[3]];
      const rHipOff = [SK.rightUpperLeg[1] - SK.hips[1], SK.rightUpperLeg[2] - SK.hips[2], SK.rightUpperLeg[3] - SK.hips[3]];
      const lHipPos = vadd([hx, hy, hz], M.qrot(hipsQ, lHipOff));
      const rHipPos = vadd([hx, hy, hz], M.qrot(hipsQ, rHipOff));
      const lPole = [Math.sin(kneeOut * DEG), 0, Math.cos(kneeOut * DEG)];
      const rPole = [-Math.sin(kneeOut * DEG), 0, Math.cos(kneeOut * DEG)];
      solveLegIK(frameRot, hipsQ, 'left', lHipPos, lTarget, lPole, toeOut, footPitch);
      solveLegIK(frameRot, hipsQ, 'right', rHipPos, rTarget, rPole, -toeOut, footPitch);
    } else if (def.plank_pivot) {
      // つま先または膝を床上の固定支点 (y, z) に厳密固定する（腕立て伏せ・膝つき腕立て伏せ用）
      const pv = def.plank_pivot;
      const bone = pv.bone || 'leftToes';
      const pos0 = TC.pose.bonePositions(frameRot, [hx, hy, hz]);
      const p0 = pos0[bone];
      if (p0) {
        if (pv.y != null) hy += pv.y - p0[1];
        if (pv.z != null) hz += pv.z - p0[2];
      }
    } else if (groundMode && groundMode !== 'none') {
      const pos = TC.pose.bonePositions(frameRot, [hx, hy, hz]);
      const low = lowestClearance(pos, groundMode);
      const lift = liftEval(u);
      hy += lift - low;
    }

    if (def.floor_clamp) {
      const posC = TC.pose.bonePositions(frameRot, [hx, hy, hz]);
      const lowC = lowestClearance(posC, 'feet');
      if (lowC < 0) hy -= lowC;
    }

    if (def.arm_ik) {
      const aik = def.arm_ik;
      let w = 1;
      if (aik.range) {
        const [a0, a1, b0, b1] = aik.range; // [fadeInStart, fullStart, fullEnd, fadeOutEnd]
        const sm = (x) => x * x * (3 - 2 * x);
        if (u <= a0 || u >= b1) w = 0;
        else if (u < a1) w = sm((u - a0) / (a1 - a0));
        else if (u > b0) w = sm((b1 - u) / (b1 - b0));
      }
      if (w > 1e-4) {
        const lTarget = aik.left || [0.27, 0.015, 0.42];
        const rTarget = aik.right || [-lTarget[0], lTarget[1], lTarget[2]];
        const lPole = aik.left_pole || [0.65, 0.25, -0.72];
        const rPole = aik.right_pole || [-lPole[0], lPole[1], lPole[2]];
        const handFloor = aik.hand_floor !== false;
        const handOut = aik.hand_out != null ? aik.hand_out : 8;

        // 肩から手目標までが腕の長さ（0.515m）を超える場合は、腰を自動降下させて手の浮きをゼロにする
        let posA = TC.pose.bonePositions(frameRot, [hx, hy, hz]);
        if (aik.pull_hips !== false && w > 0.5) {
          const maxReach = 0.518;
          const dx = posA.leftUpperArm[0] - lTarget[0];
          const dz = posA.leftUpperArm[2] - lTarget[2];
          const horiz2 = dx * dx + dz * dz;
          const maxDy = Math.sqrt(Math.max(0.01, maxReach * maxReach - horiz2));
          const dy = posA.leftUpperArm[1] - lTarget[1];
          if (dy > maxDy) {
            let pull = (dy - maxDy) * w;
            if (def.floor_clamp) {
              const footClear = Math.max(0, lowestClearance(posA, 'feet'));
              pull = Math.min(pull, footClear);
            }
            hy -= pull;
            posA = TC.pose.bonePositions(frameRot, [hx, hy, hz]);
          }
        }

        const qSpineW = M.qmul(frameRot.hips, frameRot.spine);
        const qChestW = M.qmul(qSpineW, frameRot.chest);
        const qLShW = M.qmul(qChestW, frameRot.leftShoulder);
        const qRShW = M.qmul(qChestW, frameRot.rightShoulder);
        const ikRot = { ...frameRot };
        solveArmIK(ikRot, qLShW, 'left', posA.leftUpperArm, lTarget, lPole, handFloor, handOut);
        solveArmIK(ikRot, qRShW, 'right', posA.rightUpperArm, rTarget, rPole, handFloor, handOut);
        for (const b of ['leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand']) {
          frameRot[b] = w >= 0.9999 ? ikRot[b] : M.qslerp(frameRot[b], ikRot[b], w);
        }
      }
    }

    for (const b of usedBones) {
      let q = frameRot[b];
      if (prevQ[b]) {
        const dot = prevQ[b][0] * q[0] + prevQ[b][1] * q[1] + prevQ[b][2] * q[2] + prevQ[b][3] * q[3];
        if (dot < 0) q = [-q[0], -q[1], -q[2], -q[3]];
      }
      prevQ[b] = q;
      rotOut[b][i * 4] = q[0];
      rotOut[b][i * 4 + 1] = q[1];
      rotOut[b][i * 4 + 2] = q[2];
      rotOut[b][i * 4 + 3] = q[3];
    }

    hipsOut[i * 3] = hx;
    hipsOut[i * 3 + 1] = hy;
    hipsOut[i * 3 + 2] = hz;
    for (const k of usedExprs) {
      let val = exprEval[k](u);
      // 定数トラック最適化による表情の抜け・ちらつきを防ぐため極小の揺らぎ（±0.002）を乗せる
      if (i > 0 && i < frames - 1 && val > 0.01 && val < 0.99) {
        val += 0.002 * Math.sin(2 * Math.PI * u);
      }
      exprOut[k][i] = Math.max(0, Math.min(1, val));
    }
  }

  // 最終フレームを先頭フレームと厳密一致させる（浮動小数点誤差をゼロに）
  const last = frames - 1;
  hipsOut[last * 3] = hipsOut[0];
  hipsOut[last * 3 + 1] = hipsOut[1];
  hipsOut[last * 3 + 2] = hipsOut[2];
  for (const k of usedExprs) exprOut[k][last] = exprOut[k][0];
  for (const b of usedBones) {
    let q0 = [rotOut[b][0], rotOut[b][1], rotOut[b][2], rotOut[b][3]];
    const qp = [rotOut[b][(last - 1) * 4], rotOut[b][(last - 1) * 4 + 1], rotOut[b][(last - 1) * 4 + 2], rotOut[b][(last - 1) * 4 + 3]];
    const dot = qp[0] * q0[0] + qp[1] * q0[1] + qp[2] * q0[2] + qp[3] * q0[3];
    if (dot < 0) q0 = [-q0[0], -q0[1], -q0[2], -q0[3]];
    rotOut[b][last * 4] = q0[0];
    rotOut[b][last * 4 + 1] = q0[1];
    rotOut[b][last * 4 + 2] = q0[2];
    rotOut[b][last * 4 + 3] = q0[3];
  }

  return usedExprs.length ? { fps, frames, rot: rotOut, hips: hipsOut, expr: exprOut } : { fps, frames, rot: rotOut, hips: hipsOut };
}

/* ---------- 品質検証 ---------- */

function validateMotion(name, data, buf, catEntry) {
  const errors = [];
  const warnings = [];
  const n = data.frames;

  // 1. glTF / VRMA ラウンドトリップ検証
  const parsed = TC.vrma.parse(buf);
  if (parsed.frames !== n) errors.push(`フレーム数不一致: ${parsed.frames} != ${n}`);
  const { json } = TC.vrma.readGlb(buf);
  if (!json.extensions || !json.extensions.VRMC_vrm_animation) errors.push('VRMC_vrm_animation 拡張がありません');
  if (json.extensions.VRMC_vrm_animation.specVersion !== '1.0') errors.push('specVersion が 1.0 ではありません');

  // 2. NaN / 無限大 / クォータニオン正規化
  for (let i = 0; i < data.hips.length; i++) {
    if (!Number.isFinite(data.hips[i])) { errors.push(`hips[${i}] が数値ではありません`); break; }
  }
  for (const [b, arr] of Object.entries(data.rot)) {
    for (let i = 0; i < n; i++) {
      const x = arr[i * 4], y = arr[i * 4 + 1], z = arr[i * 4 + 2], w = arr[i * 4 + 3];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
        errors.push(`${b} frame ${i} に NaN/Inf`);
        break;
      }
      const len = Math.hypot(x, y, z, w);
      if (Math.abs(len - 1) > 1e-3) {
        errors.push(`${b} frame ${i} が単位クォータニオンではありません (len=${len.toFixed(4)})`);
        break;
      }
    }
  }

  // 3. ループ連続性（最初と最後の姿勢差 <= 1°、腰位置差 <= 2mm）
  const last = n - 1;
  const hDiff = Math.hypot(
    data.hips[last * 3] - data.hips[0],
    data.hips[last * 3 + 1] - data.hips[1],
    data.hips[last * 3 + 2] - data.hips[2]
  );
  if (hDiff > 0.002) errors.push(`ループ端の腰位置ずれ: ${(hDiff * 1000).toFixed(1)}mm`);
  for (const [b, arr] of Object.entries(data.rot)) {
    const q0 = [arr[0], arr[1], arr[2], arr[3]];
    const q1 = [arr[last * 4], arr[last * 4 + 1], arr[last * 4 + 2], arr[last * 4 + 3]];
    const deg = quatAngleDeg(q0, q1);
    if (deg > 1.0) errors.push(`ループ端の回転ずれ (${b}): ${deg.toFixed(2)}°`);
  }

  // 4. 床貫通チェック（FK で全フレームの関節高さを検査）
  let minJointY = Infinity, minJointName = '', minJointFrame = 0;
  for (let i = 0; i < n; i++) {
    const rot = {};
    for (const [b, arr] of Object.entries(data.rot)) {
      rot[b] = [arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3]];
    }
    const hips = [data.hips[i * 3], data.hips[i * 3 + 1], data.hips[i * 3 + 2]];
    const pos = TC.pose.bonePositions(rot, hips);
    for (const b of ['leftToes', 'rightToes', 'leftFoot', 'rightFoot', 'leftLowerLeg', 'rightLowerLeg', 'leftHand', 'rightHand', 'hips', 'head']) {
      if (!pos[b]) continue;
      if (pos[b][1] < minJointY) {
        minJointY = pos[b][1];
        minJointName = b;
        minJointFrame = i;
      }
    }
  }
  if (minJointY < -0.015) {
    errors.push(`床貫通: ${minJointName} y=${(minJointY * 100).toFixed(1)}cm (frame ${minJointFrame})`);
  }

  // 5. カメラ姿勢検出（core/pose.js）での特徴抽出チェック
  let poseInfo = null;
  if (catEntry && catEntry.kind !== 'gesture') {
    const SAMPLES = 48;
    const sampleFeat = (u) => {
      const f = (((u % 1) + 1) % 1) * (n - 1);
      const i0 = Math.floor(f), i1 = Math.min(n - 1, i0 + 1), k = f - i0;
      const rot = {};
      for (const [b, arr] of Object.entries(data.rot)) {
        const a = [arr[i0 * 4], arr[i0 * 4 + 1], arr[i0 * 4 + 2], arr[i0 * 4 + 3]];
        const c = [arr[i1 * 4], arr[i1 * 4 + 1], arr[i1 * 4 + 2], arr[i1 * 4 + 3]];
        rot[b] = M.qslerp(a, c, k);
      }
      const hips = [
        data.hips[i0 * 3] + (data.hips[i1 * 3] - data.hips[i0 * 3]) * k,
        data.hips[i0 * 3 + 1] + (data.hips[i1 * 3 + 1] - data.hips[i0 * 3 + 1]) * k,
        data.hips[i0 * 3 + 2] + (data.hips[i1 * 3 + 2] - data.hips[i0 * 3 + 2]) * k,
      ];
      return TC.pose.features(TC.pose.jointsFromBones(TC.pose.bonePositions(rot, hips)));
    };
    const off = catEntry.anim_offset || 0;
    const dr = catEntry.anim_down_ratio || 0.5;
    const samples = [];
    for (let i = 0; i < SAMPLES; i++) samples.push(sampleFeat(off + i / SAMPLES));
    const ex = TC.pose.exemplarCycle(samples, dr, sampleFeat(off + dr));
    const downFrac = catEntry.tempo_down / (catEntry.tempo_down + catEntry.tempo_up);
    const wave = TC.pose.timeWave(ex, { downFrac, downRatio: dr });
    const peak = ex.kind === 'single' ? TC.pose.wavePeak(wave) : [ex.peak, ex.peak2];
    poseInfo = { kind: ex.kind, usable: ex.usable, strength: ex.strength, keys: ex.keys, peak };
    if (!ex.usable && !catEntry.ring && name !== 'calf_raise') {
      warnings.push(`カメラ判定 strength=${ex.strength.toFixed(1)}° (< 40°)`);
    }
  }

  return { errors, warnings, minJointY, minJointName, poseInfo };
}

/* ---------- メイン処理 ---------- */

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const showReport = args.includes('--report');
  const targets = args.filter((a) => !a.startsWith('--'));

  if (!fs.existsSync(DEFS_DIR)) {
    console.error(`定義ディレクトリがありません: ${DEFS_DIR}`);
    process.exit(1);
  }

  const catalog = fs.existsSync(CATALOG_PATH) ? JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8')).motions : [];
  const catByName = {};
  for (const m of catalog) catByName[m.file.replace(/\.vrma$/i, '')] = m;

  let files = fs.readdirSync(DEFS_DIR).filter((f) => f.endsWith('.json')).sort();
  if (targets.length) {
    files = targets.map((t) => (t.endsWith('.json') ? t : t + '.json'));
  }
  if (!files.length) {
    console.log('対象の定義ファイルがありません。');
    return;
  }

  let failed = 0;
  for (const file of files) {
    const defPath = path.join(DEFS_DIR, file);
    if (!fs.existsSync(defPath)) {
      console.error(`✖ 見つかりません: ${defPath}`);
      failed++;
      continue;
    }
    const name = file.replace(/\.json$/i, '');
    try {
      let def = JSON.parse(fs.readFileSync(defPath, 'utf8'));
      if (def.mirror_from) {
        const srcPath = path.join(DEFS_DIR, def.mirror_from + '.json');
        const srcDef = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
        def = mirrorDef(srcDef, name);
      }
      const data = generateMotion(def);
      const buf = TC.vrma.build(data, { name: def.name || name, generator: 'trainer-san tools/motions/make.js' });
      const res = validateMotion(name, data, buf, catByName[name]);

      if (res.errors.length) {
        console.error(`✖ ${name}: ${res.errors.join(' / ')}`);
        failed++;
        continue;
      }

      if (!checkOnly) {
        fs.writeFileSync(path.join(OUT_DIR, name + '.vrma'), Buffer.from(buf));
      }

      const kb = (buf.byteLength / 1024).toFixed(1);
      let extra = `minY=${(res.minJointY * 100).toFixed(1)}cm(${res.minJointName})`;
      if (res.poseInfo) {
        const p = res.poseInfo;
        const pk = Array.isArray(p.peak) ? p.peak.map((x) => x.toFixed(2)).join(',') : (p.peak != null ? p.peak.toFixed(2) : '-');
        extra += ` | pose:${p.kind}${p.usable ? '' : '(weak)'} str=${p.strength.toFixed(0)}° peak=${pk}`;
        if (showReport) extra += ` keys=[${p.keys.join(',')}]`;
      }
      const warn = res.warnings.length ? ` ⚠ ${res.warnings.join('; ')}` : '';
      console.log(`✔ ${name.padEnd(18)} ${String(data.frames).padStart(3)}f ${kb.padStart(5)}KB  ${extra}${warn}`);
    } catch (err) {
      console.error(`✖ ${name}: ${err.message}`);
      failed++;
    }
  }

  if (failed) {
    console.error(`\n${failed} 件のエラーがありました。`);
    process.exit(1);
  }
}

main();
