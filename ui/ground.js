/* トレーナーさん ui：ランタイム床接地補正（ui/ground.js）
 * モデルの体型差（腕の長さ・脚の長さ・靴底や掌の厚み）による「手足のわずかな浮き・めり込み」を、
 * 読み込んだ実 VRM のボーン位置から毎フレーム自動補正する。
 * - VRM ファイル自体は変更しない
 * - 立ち姿勢：4.5cm 以内のわずかな浮きだけ床へ吸着（ジャンプは妨げない）
 * - 床種目（上体が 45° 以上傾いた姿勢）：最低点を床へ合わせ、さらに前側（手）と後ろ側（つま先・膝）に
 *   高さ差があるときは後ろ側の接地点を支点にわずかに前傾させて、手と足の両方を y = 0 にぴったり着ける。
 * このファイルは file:// でも読めるよう classic script にしてある。THREE は init() で受け取る。 */
(function () {
  'use strict';
  const UI = window.TrainerUI = window.TrainerUI || {};

  let T = null;
  let enabled = true;
  const st = {
    vrm: null, cal: null, v: null, v2: null, q: null, q2: null, axisX: null,
    curY: 0, curPitch: 0, curPivotZ: 0, curShiftZ: 0,
    curRearUpL: 0, curRearLoL: 0, curRearUpR: 0, curRearLoR: 0,
    curSupineL: 0, curSupineR: 0,
    splitSide: null, anchorFrontZ: 0, anchorRearZ: 0
  };

  function init(o) {
    T = o.THREE;
    st.v = new T.Vector3();
    st.v2 = new T.Vector3();
    st.q = new T.Quaternion();
    st.q2 = new T.Quaternion();
    st.axisX = new T.Vector3(1, 0, 0);
  }

  function setEnabled(on) {
    enabled = !!on;
    if (!enabled && st.vrm) resetScene(st.vrm);
  }

  function resetScene(vrm) {
    if (!vrm || !vrm.scene) return;
    vrm.scene.position.y = 0;
    vrm.scene.position.z = 0;
    vrm.scene.rotation.x = 0;
  }

  /** VRM 読み込み時（T ポーズ）に、そのモデル固有の靴底・掌・膝の厚みを自動計測する */
  function calibrate(vrm) {
    st.vrm = vrm;
    st.curY = 0; st.curPitch = 0; st.curPivotZ = 0; st.curShiftZ = 0;
    st.curRearUpL = 0; st.curRearLoL = 0; st.curRearUpR = 0; st.curRearLoR = 0;
    st.curSupineL = 0; st.curSupineR = 0;
    st.splitSide = null; st.anchorFrontZ = 0; st.anchorRearZ = 0;
    resetScene(vrm);
    vrm.scene.updateMatrixWorld(true);
    const raw = (n) => vrm.humanoid && vrm.humanoid.getRawBoneNode(n);
    const wy = (n, fallback) => {
      const b = raw(n);
      return b ? b.getWorldPosition(st.v).y : fallback;
    };
    const hipsY = wy('hips', 0.95);
    const k = hipsY / 0.95;
    // T ポーズのメッシュ底面（靴底・ヒールの先端）を基準に、そのモデル固有の足首・つま先高さを実測する
    let floorY = 0;
    try {
      const box = new T.Box3().setFromObject(vrm.scene);
      if (Number.isFinite(box.min.y)) floorY = Math.max(-0.08, Math.min(0.08, box.min.y));
    } catch (_) {}
    const rawFootH = wy('leftFoot', 0.09 * k) - floorY;
    const rawToeH = wy('leftToes', 0.025 * k) - floorY;
    // 立位用（ヒール高さも含めた実測値）と、うつ伏せ・四つんばい用（つま先立ち時の厚み）を分ける
    const footOff = Math.max(0.04, Math.min(0.24 * k, rawFootH - 0.004 * k));
    const toeOff = Math.max(0.012, Math.min(0.10 * k, rawToeH - 0.003 * k));
    const proneFootOff = Math.min(footOff, 0.085 * k);
    const proneToeOff = Math.min(toeOff, 0.028 * k);
    const handOff = 0.018 * k;
    const fingerOff = 0.010 * k;
    const kneeOff = 0.040 * k;
    const hipsOff = 0.062 * k;
    st.cal = { hipsY, k, footOff, toeOff, proneFootOff, proneToeOff, handOff, fingerOff, kneeOff, hipsOff };
  }

  function smoothstep(a, b, x) {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  /** Raw ボーンをワールド X 軸まわりに angleRad だけ回す（VRM 0.x / 1.0 共通） */
  function rotateBoneWorldX(bone, angleRad) {
    if (!bone || !bone.parent || Math.abs(angleRad) < 1e-4) return;
    bone.parent.getWorldQuaternion(st.q);
    st.q2.setFromAxisAngle(st.axisX, angleRad);
    st.q.invert().multiply(st.q2);
    bone.parent.getWorldQuaternion(st.q2);
    st.q.multiply(st.q2);
    bone.quaternion.premultiply(st.q);
  }

  /** 毎フレーム（vrm.update の直後・SpringBone 更新の前）に呼ぶ */
  function apply(vrm, dt) {
    if (!vrm || !vrm.humanoid || !T) return;
    if (!enabled) { resetScene(vrm); return; }
    if (st.vrm !== vrm || !st.cal) calibrate(vrm);

    const cal = st.cal;
    const raw = (n) => vrm.humanoid.getRawBoneNode(n);
    const wp = (n, out) => {
      const b = raw(n);
      return b ? b.getWorldPosition(out) : null;
    };

    // いったん補正を外して素のポーズでの実ボーン座標を測る
    resetScene(vrm);
    vrm.scene.updateMatrixWorld(true);

    // 上体の傾き（直立 = 0°、水平 = 90°）と向き（うつ伏せか仰向けか）を判定
    const pHips = wp('hips', new T.Vector3());
    const pChest = wp('chest', new T.Vector3()) || wp('spine', new T.Vector3());
    const pHead = wp('head', new T.Vector3());
    let torsoTiltDeg = 0;
    let isProne = false;
    if (pHips && pChest) {
      const dx = pChest.x - pHips.x, dy = pChest.y - pHips.y, dz = pChest.z - pHips.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      torsoTiltDeg = Math.acos(Math.max(-1, Math.min(1, dy / len))) * 180 / Math.PI;
      // 胸が腰より前（+Z）にあればうつ伏せ・四つんばい・プランク側
      isProne = dz > 0.08;
    }

    // 各部位の床からの浮き量（y - 厚み）を計測
    // うつ伏せ・四つんばい時はつま先立ちになるためヒール高さではなくつま先厚みを使う
    const useFootOff = (isProne && torsoTiltDeg > 45) ? cal.proneFootOff : cal.footOff;
    const useToeOff = (isProne && torsoTiltDeg > 45) ? cal.proneToeOff : cal.toeOff;
    const probe = (name, off) => {
      const p = wp(name, st.v);
      return p ? { y: p.y - off, z: p.z, x: p.x, rawY: p.y } : null;
    };
    const lFoot = probe('leftFoot', useFootOff), rFoot = probe('rightFoot', useFootOff);
    const lToe = probe('leftToes', useToeOff), rToe = probe('rightToes', useToeOff);
    const lKnee = probe('leftLowerLeg', cal.kneeOff), rKnee = probe('rightLowerLeg', cal.kneeOff);
    const lHand = probe('leftHand', cal.handOff), rHand = probe('rightHand', cal.handOff);
    const lMid = probe('leftMiddleProximal', cal.fingerOff), rMid = probe('rightMiddleProximal', cal.fingerOff);
    const cHips = pHips ? { y: pHips.y - cal.hipsOff, z: pHips.z, x: pHips.x, rawY: pHips.y } : null;
    const cChest = pChest ? { y: pChest.y - cal.hipsOff * 0.9, z: pChest.z, x: pChest.x, rawY: pChest.y } : null;

    // 後ろ側（脚・腰）の最低点
    const lowerPts = [lFoot, rFoot, lToe, rToe, lKnee, rKnee, cHips].filter(Boolean);
    let minLower = { y: Infinity, z: 0 };
    for (const pt of lowerPts) if (pt.y < minLower.y) minLower = pt;

    // 前側（手・指）の最低点
    const handPts = [lHand, rHand, lMid, rMid].filter(Boolean);
    let minHand = { y: Infinity, z: 0 };
    for (const pt of handPts) if (pt.y < minHand.y) minHand = pt;

    // 手が肩より十分に下にあるか（腕で体を支えているか：腕立て・プランク・ドンキーキック）
    const pShldrL = wp('leftUpperArm', new T.Vector3());
    const pShldrR = wp('rightUpperArm', new T.Vector3());
    const shldrY = (pShldrL && pShldrR) ? 0.5 * (pShldrL.y + pShldrR.y) : (pChest ? pChest.y : 0.5);
    const handsSupporting = (minHand.y + cal.handOff) < (shldrY - 0.14);

    const floorWeight = smoothstep(38, 58, torsoTiltDeg); // 0=立位, 1=床種目
    const isSupine = !isProne && floorWeight > 0.5 && cHips;
    const isProneArch = isProne && !handsSupporting && floorWeight > 0.5 && cHips;

    // 仰向け（フロントクランチ・レッグレイズ）やうつ伏せアーチ（ボディーアーチ）は腰・体幹を基準に接地する
    let minAllY = Math.min(minLower.y, minHand.y);
    if (isSupine) {
      minAllY = cHips.y;
    } else if (isProneArch) {
      minAllY = cChest ? Math.min(cHips.y, cChest.y) : cHips.y;
    }
    if (!Number.isFinite(minAllY)) return;

    // 1. 垂直方向の接地補正（床貫通は常に 0 に戻し、浮きは姿勢に応じた範囲だけ吸着）
    let targetY = 0;
    if (minAllY < 0) {
      targetY = -minAllY;
    } else if (floorWeight > 0.01) {
      // 床種目（腕立て・プランク・ドンキーキック・仰向けなど）：最大 18cm まで床へ吸着
      const snapFloor = minAllY < 0.18 ? -minAllY * smoothstep(0.22, 0.16, minAllY) : 0;
      const snapStand = minAllY < 0.045 ? -minAllY * smoothstep(0.065, 0.04, minAllY) : 0;
      targetY = snapStand * (1 - floorWeight) + snapFloor * floorWeight;
    } else {
      // 立位（スクワット・ランジ・待機など）：4.5cm 未満の小さな浮きだけ吸着し、ジャンプ（8cm+）はそのまま跳ばす
      if (minAllY < 0.065) targetY = -minAllY * smoothstep(0.065, 0.04, minAllY);
    }

    // 2. うつ伏せ・四つんばい・プランクでの「手と足の同時接地」補正（後ろの接地点を支点にわずかに前傾）
    let targetPitch = 0;
    let pivotZ = minLower.z;
    if (isProne && handsSupporting && floorWeight > 0.2 && minLower.y < Infinity && minHand.y < Infinity) {
      const lowerYAfter = minLower.y + targetY;
      const handYAfter = minHand.y + targetY;
      const dzSpan = minHand.z - minLower.z;
      // 後ろ側（つま先・膝）が床に着いていて、手だけが 0.2cm〜15cm 浮いているとき
      if (lowerYAfter < 0.03 && handYAfter > 0.002 && handYAfter < 0.16 && dzSpan > 0.25) {
        const wHand = floorWeight * smoothstep(0.18, 0.12, handYAfter);
        const rawAngle = Math.atan2(handYAfter, dzSpan);
        targetPitch = Math.min(12 * Math.PI / 180, rawAngle) * wHand;
        if (pHead) {
          const headYAfter = pHead.y + targetY - Math.sin(targetPitch) * Math.max(0, pHead.z - pivotZ);
          if (headYAfter < 0.10) targetPitch *= 0.5;
        }
      }
    }

    // 3. 仰向け種目（フロントクランチ等）でお尻を接地させた結果、足が床下へめり込む場合は太ももをわずかに起こして足を床へ合わせる
    let targetSupineL = 0, targetSupineR = 0;
    if (isSupine && pHips) {
      const calcSupine = (foot, toe) => {
        const low = (foot && toe) ? (foot.y < toe.y ? foot : toe) : (foot || toe);
        if (!low) return 0;
        const pen = -(low.y + targetY); // >0 なら床下めり込み
        const dz = low.z - pHips.z;
        if (pen > 0.003 && dz > 0.20) {
          // ワールド +X まわり負回転で +Z 側の足先が上がる（y' = y cos θ - z sin θ）
          return -Math.min(18 * Math.PI / 180, pen / Math.max(0.25, dz));
        }
        return 0;
      };
      targetSupineL = calcSupine(lFoot, lToe);
      targetSupineR = calcSupine(rFoot, rToe);
    }

    // 4. 立位スプリットスタンス（ランジ等）で前足・後ろ足の両方を床へ固定する
    //    - 前足：わずかな Z ドリフトを scene.position.z で吸収して滑りを防止（±4.5cm まで）
    //    - 後ろ足：太もも＋すねの 2 ボーン YZ 補正で、つま先の Z 位置もロックしたまま床へ接地
    let targetShiftZ = 0;
    let targetRearUpL = 0, targetRearLoL = 0, targetRearUpR = 0, targetRearLoR = 0;
    let activeSplitSide = null;
    if (floorWeight < 0.2 && pHips && lFoot && rFoot) {
      const lMin = lToe && lToe.y < lFoot.y ? lToe : lFoot;
      const rMin = rToe && rToe.y < rFoot.y ? rToe : rFoot;
      const lY = lMin.y + targetY;
      const rY = rMin.y + targetY;
      const pHipL = wp('leftUpperLeg', new T.Vector3());
      const pHipR = wp('rightUpperLeg', new T.Vector3());

      const checkSplit = (side, frontMin, frontY, rearMin, rearY, rearHip, rearKnee) => {
        if (!rearHip || !rearKnee) return null;
        const isFrontGrounded = frontY < 0.025 && frontMin.z > pHips.z + 0.05;
        const isRearSplit = rearMin.z < pHips.z - 0.12 && rearMin.z < rearKnee.z - 0.08 && Math.abs(rearMin.x - pHips.x) < 0.28;
        if (isFrontGrounded && isRearSplit && rearY > -0.02 && rearY < 0.12) {
          return { side, frontMin, rearMin, rearY, rearHip, rearKnee };
        }
        return null;
      };

      const sp = checkSplit('L', lMin, lY, rMin, rY, pHipR, rKnee) ||
                 checkSplit('R', rMin, rY, lMin, lY, pHipL, lKnee);
      if (sp) {
        activeSplitSide = sp.side;
        if (st.splitSide !== sp.side) {
          st.splitSide = sp.side;
          st.anchorFrontZ = sp.frontMin.z;
          st.anchorRearZ = sp.rearMin.z;
        }
        const clampZ = (v) => Math.max(-0.045, Math.min(0.045, v));
        targetShiftZ = clampZ(st.anchorFrontZ - sp.frontMin.z);

        const desiredDy = sp.rearY > 0.002 ? -sp.rearY : 0;
        const desiredDz = clampZ(st.anchorRearZ - (sp.rearMin.z + targetShiftZ));
        const w = sp.rearY > 0 ? smoothstep(0.13, 0.095, sp.rearY) : 1;
        const ry1 = sp.rearMin.rawY - sp.rearHip.y, rz1 = sp.rearMin.z - sp.rearHip.z;
        const ry2 = sp.rearMin.rawY - sp.rearKnee.rawY, rz2 = sp.rearMin.z - sp.rearKnee.z;
        const det = rz2 * ry1 - rz1 * ry2;
        let d1 = 0, d2 = 0;
        if (Math.abs(det) > 0.02) {
          const maxA = 20 * Math.PI / 180;
          d1 = Math.max(-maxA, Math.min(maxA, (ry2 * desiredDy + rz2 * desiredDz) / det)) * w;
          d2 = Math.max(-maxA, Math.min(maxA, (-ry1 * desiredDy - rz1 * desiredDz) / det)) * w;
        } else if (desiredDy < 0) {
          const rz = sp.rearKnee.z - sp.rearMin.z;
          d2 = -Math.min(20 * Math.PI / 180, (-desiredDy) / Math.max(0.16, rz)) * w;
        }
        if (sp.side === 'L') { targetRearUpR = d1; targetRearLoR = d2; }
        else { targetRearUpL = d1; targetRearLoL = d2; }
      }
    }
    if (!activeSplitSide) st.splitSide = null;

    // なめらかに追従（急なガタつきを防止。ランジ足ロックは遅れによる滑りを防ぐため高応答にする）
    const alpha = dt > 0 ? Math.min(1, 1 - Math.exp(-Math.min(0.05, dt) / 0.04)) : 1;
    const alphaFast = dt > 0 ? Math.min(1, 1 - Math.exp(-Math.min(0.05, dt) / 0.012)) : 1;
    st.curY += (targetY - st.curY) * alpha;
    st.curPitch += (targetPitch - st.curPitch) * alpha;
    if (targetPitch > 0.001) st.curPivotZ += (pivotZ - st.curPivotZ) * alpha;
    st.curShiftZ += (targetShiftZ - st.curShiftZ) * alphaFast;
    st.curSupineL += (targetSupineL - st.curSupineL) * alpha;
    st.curSupineR += (targetSupineR - st.curSupineR) * alpha;
    st.curRearUpL += (targetRearUpL - st.curRearUpL) * alphaFast;
    st.curRearLoL += (targetRearLoL - st.curRearLoL) * alphaFast;
    st.curRearUpR += (targetRearUpR - st.curRearUpR) * alphaFast;
    st.curRearLoR += (targetRearLoR - st.curRearLoR) * alphaFast;

    // 脚の微調整を適用（upperLeg を回したあと lowerLeg を回す前に world matrix を更新）
    const lUp = raw('leftUpperLeg'), rUp = raw('rightUpperLeg');
    if (Math.abs(st.curSupineL) > 1e-4) rotateBoneWorldX(lUp, st.curSupineL);
    if (Math.abs(st.curSupineR) > 1e-4) rotateBoneWorldX(rUp, st.curSupineR);
    if (Math.abs(st.curRearUpL) > 1e-4) { rotateBoneWorldX(lUp, st.curRearUpL); if (lUp) lUp.updateMatrixWorld(true); }
    if (Math.abs(st.curRearLoL) > 1e-4) rotateBoneWorldX(raw('leftLowerLeg'), st.curRearLoL);
    if (Math.abs(st.curRearUpR) > 1e-4) { rotateBoneWorldX(rUp, st.curRearUpR); if (rUp) rUp.updateMatrixWorld(true); }
    if (Math.abs(st.curRearLoR) > 1e-4) rotateBoneWorldX(raw('rightLowerLeg'), st.curRearLoR);

    // 支点 (0, 0, pz)（親グループがある場合はローカル Z）まわりに +X 回転（前傾：+Z 側を下げる）を scene へ適用
    const p = st.curPitch;
    const parentZ = vrm.scene.parent ? vrm.scene.parent.position.z : 0;
    const pz = st.curPivotZ - parentZ;
    vrm.scene.rotation.x = p;
    vrm.scene.position.y = st.curY + Math.sin(p) * pz;
    vrm.scene.position.z = pz * (1 - Math.cos(p)) + st.curShiftZ;
    vrm.scene.updateMatrixWorld(true);
  }

  UI.ground = { init, calibrate, apply, setEnabled, isEnabled: () => enabled };
})();
