/* トレーナーさん core：スカートが脚を突き抜けないようにする（幾何の計算だけ。three.js に依存しない）
 * 位置は [x, y, z]（メートル）。three.js 側（ui/skirt.js）・Unity 側のどちらからも同じ計算を使う。
 *
 * 考え方（docs/SPEC.md 15 章）
 *  1. スカートの揺れもの（SpringBone の鎖）を、名前に頼らず形から見分ける（腰の下にぶら下がり、下を向いている鎖）
 *  2. 太ももの太さを、メッシュの頂点（太ももの骨に付いているもの）から測る（モデルごとに違うため）
 *  3. 太ももを包む「守りのカプセル」を、測った太さ＋余白で作り、スカートの鎖の当たり判定に足す。
 *     脚を前に上げるほど（股関節の曲がりが大きいほど）余白を増やし、前へずらす
 *  4. 揺れものの計算のあと、スカートの鎖を守りのカプセルの外へ押し出す（長さは保つ）。
 *     鎖と鎖の間の布は、隣の鎖との中間でも確かめる（間から太ももが出るのを防ぐ）
 *  5. 貫通の量を数で出す（テストと、画面での確認用）
 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /* ---------- 小さなベクトル計算 ---------- */
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a); return l > 1e-12 ? mul(a, 1 / l) : [0, 0, 0]; };
  const lerp = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /** 線分 ab 上で p にいちばん近い点の割合 t（0〜1） */
  function segT(p, a, b) {
    const ab = sub(b, a), l2 = dot(ab, ab);
    return l2 > 1e-12 ? clamp(dot(sub(p, a), ab) / l2, 0, 1) : 0;
  }

  /* ---------- 決まりごとの値（テストで固定する） ---------- */
  /** 強さの段階。margin：太ももの太さに足す余白（太ももの長さに対する割合）、
   *  flexMargin：脚を 90° 上げたときに足す余白（同じ割合）、front：90° のとき前へずらす量（同じ割合）、
   *  project：揺れものの計算のあとで押し出すか、ring：鎖の間を何等分して確かめるか */
  const LEVELS = {
    off:    { margin: 0, flexMargin: 0, front: 0, project: false, ring: 0, stiffMin: 0, dragMin: 0, drive: 0, tau: 0 },
    normal: { margin: 0.01, flexMargin: 0.08, front: 0.04, project: true, ring: 2, stiffMin: 0.5, dragMin: 0.3, drive: 0.6, tau: 0.04 },
    strong: { margin: 0.03, flexMargin: 0.11, front: 0.07, project: true, ring: 3, stiffMin: 0.7, dragMin: 0.4, drive: 0.8, tau: 0.025 },
  };
  /** 揺れものの値の安全な範囲（スカートの鎖だけに当てる。髪には当てない） */
  const SAFE = { stiffMax: 4, dragMax: 0.9, gravityMax: 0.6, hitRadiusMin: 0.02, hitRadiusShare: 0.08 };
  const TOL = 0.004;   // 貫通とみなさない深さ（4mm）。メッシュの細かさ・数値の誤差のぶん

  /** 設定 { level, radius, front, stiff }（ユーザーの調整。radius・front は倍率、stiff は 0〜1）から、使う値を決める */
  function resolveLevel(cfg) {
    const c = cfg || {};
    const key = c.level === 'custom' ? 'normal' : (LEVELS[c.level] ? c.level : 'normal');
    const b = LEVELS[key];
    if (c.level !== 'custom') return { ...b, key };
    const num = (v, d) => (v == null || !Number.isFinite(+v) ? d : +v);
    const r = clamp(num(c.radius, 1), 0.5, 2), f = clamp(num(c.front, 1), 0, 3), s = clamp(c.stiff == null ? 0.5 : +c.stiff, 0, 1);
    return { ...b, key: 'custom', margin: b.margin * r, flexMargin: b.flexMargin * r, front: b.front * f, drive: b.drive * Math.min(1.4, f),
      stiffMul: 0.6 + 0.8 * s, dragMul: 0.8 + 0.4 * s };          // 布の硬さは、モデルの元の値の倍率（0.6〜1.4 倍。抵抗は 0.8〜1.2 倍。真ん中の 0.5 で元のまま）
  }

  /* ---------- 1. スカートの鎖を見分ける ---------- */
  /** chains：[{ joints: [[x,y,z], …]（根元から先へ、休めの姿勢の位置）, underHips, underLeg, underUpperBody, name }]
   *  underHips：根元が腰の骨の子孫か、underLeg：脚の骨の子孫か、underUpperBody：背骨より上の子孫か。
   *  hips：腰の位置、up：上向き（ふつう [0,1,0]）、legY：ひざの高さ（これより下まで垂れる鎖はスカートとして扱う）。
   *  戻り値：スカートとみなした鎖の番号の配列 */
  function findSkirtChains(chains, hips, up = [0, 1, 0], legY = null) {
    const out = [];
    chains.forEach((c, i) => {
      const J = c.joints;
      if (!J || J.length < 2 || !c.underHips || c.underLeg) return;
      const dir = norm(sub(J[J.length - 1], J[0]));
      const down = -dot(dir, up);
      const named = /skirt|スカート|dress|ドレス|裾/i.test(c.name || '');
      if (!named && /tail|尻尾|しっぽ|sword|剣|sheath|鞘|weapon|ribbon|リボン|chain|鎖/i.test(c.name || '')) return;      // 尻尾・剣・リボンなどは布ではない
      // 背骨より上（髪・胸のリボンなど）は、名前がスカートで、根元が腰より下のものだけ
      if (c.underUpperBody && !(named && hips && dot(sub(J[0], hips), up) < 0.05)) return;
      // 下を向いている（水平から 30° 以上下）、または名前がスカート
      if (down > 0.5 || (named && down > 0.1)) out.push(i);
      else if (legY != null && dot(J[J.length - 1], up) < legY && down > 0.2) out.push(i);
    });
    return out;
  }

  /** スカートの鎖を、腰のまわりの角度の順に並べる（鎖の間を確かめるため）。
   *  roots：各鎖の根元の位置、hips：腰の位置、fwd：前（顔の向き）、up。戻り値：並べた順の番号と角度（0=前、+=左） */
  function orderAround(roots, hips, fwd = [0, 0, 1], up = [0, 1, 0]) {
    const left = cross(up, fwd);
    const a = roots.map((p, i) => { const d = sub(p, hips); return { i, ang: Math.atan2(dot(d, left), dot(d, fwd)) }; });
    a.sort((x, y) => x.ang - y.ang);
    return a;
  }

  /* ---------- 2. 太ももの太さ ---------- */
  /** 太ももの軸（股関節 a → ひざ b）と、太ももの骨に付いた頂点 pts から、軸に沿った太さの並び（bins 個）を測る。
   *  各区間で、軸からの距離の pct（割合）番目。頂点が無い区間は、となりの区間の値。戻り値 { radii, len } */
  function thighProfile(a, b, pts, bins = 6, pct = 0.85) {
    const L = len(sub(b, a)), buckets = Array.from({ length: bins }, () => []);
    for (const p of pts) {
      const t = segT(p, a, b), raw = dot(sub(p, a), norm(sub(b, a))) / Math.max(L, 1e-9);
      if (raw < -0.05 || raw > 1.05) continue;              // 腰やすねの頂点を混ぜない
      const d = len(sub(p, lerp(a, b, t)));
      buckets[Math.min(bins - 1, Math.floor(t * bins))].push(d);
    }
    const radii = buckets.map((v) => { if (!v.length) return null; v.sort((x, y) => x - y); return v[Math.min(v.length - 1, Math.floor(v.length * pct))]; });
    // 抜けている区間は、近い区間の値で埋める。全部抜けていれば、太ももの長さの 0.22 倍（ふつうの体型の目安）
    if (radii.every((r) => r == null)) return { radii: radii.map(() => L * 0.22), len: L, guessed: true };
    const measured = radii.slice();
    for (let k = 0; k < bins; k++) if (measured[k] == null) {
      let best = null, bd = Infinity;
      for (let j = 0; j < bins; j++) if (measured[j] != null && Math.abs(j - k) < bd) { bd = Math.abs(j - k); best = measured[j]; }
      radii[k] = best;
    }
    return { radii, len: L, guessed: false };
  }
  /** 太さの並びの、割合 t（0=股関節、1=ひざ）での値（区間の真ん中の値をつないだ折れ線） */
  function radiusAt(profile, t) {
    const r = profile.radii, n = r.length, x = clamp(t * n - 0.5, 0, n - 1), i = Math.floor(x), k = x - i;
    return i + 1 < n ? r[i] + (r[i + 1] - r[i]) * k : r[i];
  }

  /* ---------- 3. 守りのカプセル ---------- */
  /** 股関節の曲がり（脚が前へ上がった角度、度）。thighDir：股関節→ひざの向き、down：体の下向き（腰の向きから）、fwd：体の前 */
  function hipFlex(thighDir, down, fwd) {
    const d = norm(thighDir);
    const a = Math.atan2(dot(d, fwd), dot(d, down));      // 前へ上げると +、後ろへ引くと −
    return a * 180 / Math.PI;
  }
  /** 守りのカプセル：太ももの軸 a→b、太さの並び profile、股関節の曲がり flexDeg、強さ lv（resolveLevel の結果）、体の前 fwd。
   *  戻り値 { a, b, r }（a・b はカプセルの両端、r は半径）。r は太さの最大＋余白。脚を上げるほど余白を増やし、前へずらす */
  function guardCapsule(a, b, profile, flexDeg, lv, fwd) {
    const L = profile.len, rMax = Math.max(...profile.radii);
    const f = clamp(flexDeg / 90, 0, 1.3);                 // 0：まっすぐ立つ、1：もも上げ 90°
    // ひざの側は太さの最大＋余白（脚を上げるほど増やし、前へずらす）。股関節の側は、付け根の太さ＋余白の半分だけ
    // （付け根を太くすると、腰に付いているスカートの根元まで包んでしまい、外へ出せなくなる）
    const r1 = rMax + L * (lv.margin + lv.flexMargin * f);
    const r0 = radiusAt(profile, 0) + L * lv.margin * 0.5;
    const shift = mul(norm(fwd), L * lv.front * f);
    // 股関節の側は、腰の中へ少し入れる（付け根のすき間から布が入りこまないように）。前へはずらさない
    const axis = norm(sub(b, a));
    return { a: sub(a, mul(axis, L * 0.08)), b: add(b, shift), r: (r0 + r1) / 2, r0, r1 };
  }

  /* ---------- 3b. 脚にあわせて前の布を持ち上げる ---------- */
  /** 脚を大きく上げたとき（もも上げ・バーピーで、ひざが胸に近づく）、前の布は太ももの上に乗って、ひざの方へ流れる。
   *  押し出しだけでは、体と太ももの間にはさまった布を外へ出せないので、先に鎖の向きを太ももの向きへ寄せる。
   *  寄せる割合：股関節の曲がり 45° までは 0、120° で lv.drive（その間はなめらかに）× 鎖の向きの重み w */
  const DRIVE_FROM = 45, DRIVE_FULL = 120;
  function driveAmount(flexDeg, lv) {
    const x = clamp((flexDeg - DRIVE_FROM) / (DRIVE_FULL - DRIVE_FROM), 0, 1);
    return (lv.drive || 0) * x * x * (3 - 2 * x);
  }
  /** 鎖の向きの重み：鎖の根元の角度 chainAng（腰のまわり。0=前、+=左）と、脚の角度 legAng が近く、前寄りほど 1。
   *  横から後ろの鎖は 0（後ろの布は、脚を上げても持ち上げない） */
  function driveWeight(chainAng, legAng) {
    let d = Math.abs(chainAng - legAng); if (d > Math.PI) d = 2 * Math.PI - d;
    const near = Math.max(0, Math.cos(Math.min(Math.PI / 2, d * 1.2)));
    const front = Math.max(0, Math.cos(chainAng));
    return near * near * Math.sqrt(front);
  }
  /** 鎖 P（根元〜先端）を、根元を中心に回して、根元→先端の向きを、太ももの向き thighDir へ割合 k だけ寄せる（新しい配列を返す） */
  function leanChain(P, thighDir, k) {
    if (!(k > 1e-4) || P.length < 2) return P.map((p) => p.slice());
    const root = P[0], cur = norm(sub(P[P.length - 1], root)), want = norm(thighDir);
    const ang = Math.acos(clamp(dot(cur, want), -1, 1)) * k;
    let axis = cross(cur, want);
    if (len(axis) < 1e-9 || ang < 1e-6) return P.map((p) => p.slice());
    axis = norm(axis);
    // ロドリゲスの回転。先の関節ほど大きく回す（根元の近くは 6 割、先端で全部）＝布が太ももに沿って曲がる。長さは呼んだ側で戻す
    const n = P.length - 1;
    const rot = (v, a) => { const c = Math.cos(a), sn = Math.sin(a); return add(add(mul(v, c), mul(cross(axis, v), sn)), mul(axis, dot(axis, v) * (1 - c))); };
    return P.map((p, i) => (i ? add(root, rot(sub(p, root), ang * (0.6 + 0.4 * i / n))) : p.slice()));
  }

  /* ---------- 4. 押し出し ---------- */
  /** 点 p がカプセル（a, b, r）の中に入っている深さ（入っていなければ 0 以下）と、押し出す向き */
  function capsuleDepth(p, cap) {
    const t = segT(p, cap.a, cap.b), c = lerp(cap.a, cap.b, t), d = sub(p, c), l = len(d);
    // 太さが両端で違うカプセル（r0 → r1）にも対応する（押し出しの向きは軸からまっすぐ外。円すいの面の傾きは無視する近似）
    const r = cap.r0 != null ? cap.r0 + (cap.r1 - cap.r0) * t : cap.r;
    let dir = l > 1e-9 ? mul(d, 1 / l) : [0, 0, 1];
    // 体の中心（腰の位置 cap.center）があれば、押す向きを「体の外」へ寄せる：
    // 軸のすぐ近くでは、いちばん近い外の向きが少しの動きで反対側へ切り替わり、布が 1 フレームで跳ぶため
    if (cap.center) {
      const ax = norm(sub(cap.b, cap.a)), o = sub(p, cap.center), op = sub(o, mul(ax, dot(o, ax))), ol = len(op);
      if (ol > 1e-9) {
        const w = clamp(1 - l / Math.max(1e-6, r), 0, 1) * OUT_BIAS;      // 軸に近いほど、体の外の向きを強く
        const nd = norm(add(mul(dir, 1 - w), mul(op, w / ol)));
        if (len(nd) > 1e-9) dir = nd;
      }
    }
    return { depth: r - l, dir, t };
  }
  const OUT_BIAS = 0.8;
  /** 鎖 joints（位置の配列。根元 joints[0] は動かさない）を、カプセルの外へ押し出す。
   *  関節の間の長さは保つ。radius：関節の太さ（SpringBone の hitRadius）。何回か繰り返す。
   *  戻り値：新しい位置の配列（元は変えない）と、動かした量の合計 */
  function projectChain(joints, caps, radius = 0, iters = 3, lens0 = null) {
    const P = joints.map((p) => p.slice()), lens = lens0 ? lens0.slice() : [];
    if (!lens0) for (let i = 1; i < P.length; i++) lens.push(len(sub(P[i], P[i - 1])));
    const big = caps.map((c) => ({ ...c, r: c.r + radius, r0: c.r0 != null ? c.r0 + radius : undefined, r1: c.r1 != null ? c.r1 + radius : undefined }));
    // 関節 q と、ひとつ前の関節との中間の、いちばん深い入りこみ（入っていなければ 0 以下）
    const worst = (prev, q) => {
      let w = { depth: -Infinity };
      for (const c of big) for (const [pt, wt] of [[q, 1], [lerp(prev, q, 0.5), 2]]) {
        const h = capsuleDepth(pt, c); if (h.depth > w.depth) w = { ...h, w: wt };
      }
      return w;
    };
    let moved = 0;
    for (let it = 0; it < iters; it++) {
      let any = false;
      for (let i = 1; i < P.length; i++) {
        // ひとつ前の関節を動かしたぶん、長さを保ったままついてくる（向きはそのまま）
        P[i] = add(P[i - 1], mul(norm(sub(P[i], P[i - 1])), lens[i - 1]));
        let h = worst(P[i - 1], P[i]);
        if (h.depth <= 1e-5) continue;
        const old = P[i];
        // ふつうは、外へ押して長さを保つ（＝ひとつ前の関節を中心に回す）
        P[i] = add(P[i - 1], mul(norm(sub(add(P[i], mul(h.dir, h.depth * h.w)), P[i - 1])), lens[i - 1]));
        h = worst(P[i - 1], P[i]);
        if (h.depth > 1e-5) {
          // 押す向きが布の向きと重なって回らないとき：外に出られるいちばん小さい回し方を探す
          const seg = norm(sub(old, P[i - 1]));
          const ref = Math.abs(seg[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
          const u = norm(cross(seg, ref)), v2 = cross(seg, u);
          let best = null;
          for (let deg = 15; deg <= 90 && !best; deg += 15) {
            const ang = deg * Math.PI / 180;
            for (let k = 0; k < 8; k++) {
              const ph = k * Math.PI / 4, ax = add(mul(u, Math.cos(ph)), mul(v2, Math.sin(ph)));      // 回す軸（布の向きに直角）
              const c = Math.cos(ang), sn = Math.sin(ang), r0 = mul(seg, lens[i - 1]);
              const r1 = add(add(mul(r0, c), mul(cross(ax, r0), sn)), mul(ax, dot(ax, r0) * (1 - c)));
              const q = add(P[i - 1], r1), hh = worst(P[i - 1], q);
              if (hh.depth <= 1e-5 && (!best || hh.depth < best.d)) best = { q, d: hh.depth };
            }
          }
          if (best) P[i] = best.q;
        }
        moved += len(sub(P[i], old)); any = true;
      }
      if (!any) break;
    }
    return { joints: P, moved };
  }

  /** 鎖と鎖の間の布が入りこまないよう、となり合う鎖の同じ段の関節の間（ring 等分した点）を確かめ、
   *  入っていれば、両側の関節を外へ押し出す（布は関節の間をまっすぐ張っているとみなす）。
   *  ordered：腰のまわりの順に並べた鎖（関節の位置の配列。書きかえる）。根元（0 段目）は動かさない。
   *  戻り値：押し出した量の合計 */
  const RING_SPACING = 0.03;     // 鎖の間を確かめる点の間隔の上限（m）。鎖が離れているほど、点を増やす
  function projectRing(ordered, caps, ring = 2, gapMax = Infinity, radius = 0, active = null) {
    const n = ordered.length;
    let moved = 0;
    if (n < 2 || ring < 1) return 0;
    for (let c = 0; c < n; c++) {
      const A = ordered[c], B = ordered[(c + 1) % n];
      if (len(sub(A[0], B[0])) > gapMax) continue;
      if (active && (!active[c] || !active[(c + 1) % n])) continue;
      const m = Math.min(A.length, B.length);
      for (let i = 1; i < m; i++) {
        const nr = Math.min(24, Math.max(ring, Math.ceil(len(sub(A[i], B[i])) / RING_SPACING) - 1));
        for (let r = 1; r <= nr; r++) {
          const k = r / (nr + 1), p = lerp(A[i], B[i], k);
          for (const cap of caps) {
            const h = capsuleDepth(p, { ...cap, r: cap.r + radius, r0: cap.r0 != null ? cap.r0 + radius : undefined, r1: cap.r1 != null ? cap.r1 + radius : undefined });
            if (h.depth <= 1e-5) continue;
            // 近い側の関節ほど大きく動かす（点を外へ出すのに足りる量）
            const wa = 1 - k, wb = k, s = h.depth / (wa * wa + wb * wb);
            A[i] = add(A[i], mul(h.dir, s * wa)); B[i] = add(B[i], mul(h.dir, s * wb));
            moved += h.depth;
          }
        }
      }
    }
    return moved;
  }

  /* ---------- 5. 貫通の量 ---------- */
  /** スカートの面の確かめる点：各鎖の関節と関節の間（seg 等分）、となりの鎖との間（ring 等分）。
   *  ordered：腰のまわりの順に並べた鎖（関節の位置の配列の配列）。閉じた輪とみなす（最後と最初もつなぐ）。
   *  gapMax：これより離れたとなりの鎖とはつながない（前があいたスカートなど） */
  function surfaceSamples(ordered, seg = 2, ring = 2, gapMax = Infinity, spacing = 0) {
    const out = [], n = ordered.length;
    for (let c = 0; c < n; c++) {
      const A = ordered[c], B = ordered[(c + 1) % n];
      const m = Math.min(A.length, B.length);
      const linked = n > 1 && len(sub(A[0], B[0])) <= gapMax;
      for (let i = 0; i < A.length; i++) {
        for (let s = 0; s < (i + 1 < A.length ? seg : 1); s++) {
          const pa = i + 1 < A.length ? lerp(A[i], A[i + 1], s / seg) : A[i];
          if (i > 0 || s > 0) out.push(pa);                  // 根元は腰に付いているので数えない
          if (!linked || i >= m || (i === 0 && s === 0)) continue;
          const pb = i + 1 < B.length ? lerp(B[i], B[i + 1], s / seg) : B[i];
          const nr = spacing > 0 ? Math.min(24, Math.max(ring, Math.ceil(len(sub(pa, pb)) / spacing) - 1)) : ring;
          for (let r = 1; r < nr + 1; r++) out.push(lerp(pa, pb, r / (nr + 1)));
        }
      }
    }
    return out;
  }
  /** 点 pts が、太もも（{ a, b, profile }）の中へ入りこんでいる量。
   *  戻り値 { max（いちばん深いところ、m）, count（TOL より深い点の数）, total（点の数） } */
  function penetration(pts, thighs, tol = TOL) {
    let max = 0, count = 0;
    for (const p of pts) {
      let d = -Infinity;
      for (const th of thighs) {
        const t = segT(p, th.a, th.b), c = lerp(th.a, th.b, t);
        // ひざより先・股関節より手前は数えない（すねや腰との重なりは、この仕組みの外）
        const raw = dot(sub(p, th.a), norm(sub(th.b, th.a))) / Math.max(1e-9, len(sub(th.b, th.a)));
        if (raw < 0 || raw > 1) continue;
        d = Math.max(d, radiusAt(th.profile, t) - len(sub(p, c)));
      }
      if (d > max) max = d;
      if (d > tol) count++;
    }
    return { max, count, total: pts.length };
  }

  /* ---------- 5b. ひとまとめ：1 フレームぶんの直し ---------- */
  /** 揺れものの計算のあとの、スカートの鎖の位置の直し（three.js 側・Unity 側の両方がこれを呼ぶ）。
   *  o：{ chains：腰のまわりの順に並べた鎖（関節の位置の配列。根元〜先端）, angs：鎖の根元の角度,
   *       thighs：[{ a, b, profile }]（左・右）, flex：[左, 右]（股関節の曲がり、度）, kneeAng：[左, 右]（ひざの角度）,
   *       fwd：体の前, lv：resolveLevel の結果, inset：布が骨の線より内側にある量, gapMax, hitRadius }
   *  順に：①脚を大きく上げているときは、前の鎖を太ももの向きへ寄せる ②鎖の間の布を外へ ③鎖ごとに外へ（長さを保つ）。
   *  戻り値 { chains（新しい位置）, caps（使った守りのカプセル）, moved } */
  const TILT_FROM = 35, TILT_TO = 50; // 体の傾きで守りを弱める範囲（度）
  const FIX_TAU = 0.04;            // 直す量をなめらかにする時定数（秒・段階の tau が無いとき）。揺れものの位置に書きこむので、毎フレーム少しずつ寄せれば足りる
  const ROOT_SKIP = 0.03;          // 根元がこれより深く太ももに入っている鎖は動かさない（m）
  const SOLVE_PASSES = 8;
  /** 股関節がこれより大きく曲がる（ひざを胸へ引き寄せる）と、守りを弱め、FADE_TO で切る。
   *  太ももが腹に重なり、腰に付いた布の根元そのものが太ももの中に入るので、押し出しても外へ出られず、かえって暴れるため */
  const FADE_FROM = 108, FADE_TO = 126;
  /** 布の内側へのずれ（inset）を、脚の上げ具合に合わせて効かせる：股関節 INSET_FULL° で全部、立っているときは 0
   *  （立っているときから足すと、守りが常に布の根元を包み、待機中に布がふるえ続けた） */
  const INSET_FULL = 60;
  function smooth01(x) { const k = clamp(x, 0, 1); return k * k * (3 - 2 * k); }
  /** 守りの強さ（0〜1）：脚を深く曲げた（FADE_FROM〜FADE_TO 度）とき・体を前へ大きく倒した（TILT_FROM〜TILT_TO 度：四つんばい・板の姿勢）ときは弱めて、0 で何もしない。
   *  そうした姿勢では、布の根元が太ももの中に入り、押すとかえって反対側へ抜けるため（モデルの揺れものに任せる） */
  function guardStrength(flexMax, tilt) {
    return (1 - smooth01((flexMax - FADE_FROM) / (FADE_TO - FADE_FROM))) * (1 - smooth01(((tilt || 0) - TILT_FROM) / (TILT_TO - TILT_FROM)));
  }
  /** 守りの強さを上げるときは、1 秒に rate までにする（下げるのはすぐ）。速い動き（バーピーなど）で、脚の角度が 1 フレームで
   *  大きく変わっても、布を急に押し出さないように。prev が無ければ target */
  const STRENGTH_RATE = 3;
  function limitStrength(prev, target, dt, rate = STRENGTH_RATE) {
    if (!Number.isFinite(prev)) return target;
    return target <= prev ? target : Math.min(target, prev + rate * clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1));
  }
  /** 体の傾き（度）：腰の上向き（体の上）と、真上との角度 */
  function bodyTilt(down) { const l = len(down) || 1; return Math.acos(clamp(-down[1] / l, -1, 1)) * 180 / Math.PI; }
  function solve(o) {
    const lv = o.lv, fmax = Math.max(...o.flex);
    const strength = Math.min(guardStrength(fmax, o.tilt || 0), o.maxStrength ?? 1);
    const caps = o.thighs.map((th, k) => {
      const c = guardCapsule(th.a, th.b, th.profile, o.flex[k], lv, o.fwd);
      const add2 = (o.inset || 0) * clamp(o.flex[k] / INSET_FULL, 0, 1);
      return { ...c, r: c.r + add2, r0: c.r0 + add2, r1: c.r1 + add2, center: o.center || null };
    });
    const pts = o.chains.map((P) => P.map((p) => p.slice()));
    if (!lv.project || strength <= 0) return { chains: pts, caps, moved: 0, strength };
    const lens = pts.map((P) => P.slice(1).map((p, i) => len(sub(p, P[i]))));      // 元の長さ（鎖の間を押したあとで、元へ戻す）
    // 守りから遠い鎖・根元が守りの中にある鎖（外へ出られない）は動かさない
    const active = pts.map((P, k) => {
      const total = lens[k].reduce((x, y) => x + y, 0);
      if (penetration([P[0]], o.thighs).max > ROOT_SKIP) return false;   // 根元が太もも（守りではなく本当の太さ）の深くにある：外へ出られない（浅いときは、先のほうを出せる）
      return caps.some((c) => capsuleDepth(P[0], c).depth > -total);
    });
    let moved = 0;
    const amt = o.flex.map((f) => driveAmount(f, lv));
    if (amt[0] > 0 || amt[1] > 0) pts.forEach((P, k) => {
      if (!active[k]) return;
      // 左右の脚の向きを、重みで混ぜて寄せる（どちらか一方を選ぶと、重みが入れ替わる瞬間に布が跳ぶ）
      const w = o.kneeAng.map((ka, j) => driveWeight(o.angs[k], ka) * amt[j]), kk = Math.max(w[0], w[1]);
      if (kk <= 1e-3) return;
      const dir = add(mul(norm(sub(o.thighs[0].b, o.thighs[0].a)), w[0]), mul(norm(sub(o.thighs[1].b, o.thighs[1].a)), w[1]));
      if (len(dir) < 1e-9) return;
      pts[k] = leanChain(P, dir, kk);
      for (let i = 1; i < pts[k].length; i++) pts[k][i] = add(pts[k][i - 1], mul(norm(sub(pts[k][i], pts[k][i - 1])), lens[k][i - 1]));
      moved += kk;
    });
    // 鎖の間 → 鎖ごと（長さを戻す）を、落ち着くまで何回か（長さを戻すと、鎖の間がまた入りこむことがあるため）
    for (let pass = 0; pass < SOLVE_PASSES; pass++) {
      const m0 = moved;
      moved += projectRing(pts, caps, lv.ring, o.gapMax ?? Infinity, 0, active);
      for (let k = 0; k < pts.length; k++) {
        if (!active[k]) continue;
        const r = projectChain(pts[k], caps, 0, 3, lens[k]);
        moved += r.moved; pts[k] = r.joints;
      }
      if (moved - m0 < 1e-5) break;
    }
    // 弱めているとき：元の位置との間を取る（向きで混ぜて、長さは元のまま）
    if (strength < 1) { const bl = blendChains(o.chains, pts, lens, strength); for (let k = 0; k < pts.length; k++) pts[k] = bl[k]; }
    // 悪くしない：直したあとの入りこみ（布の面の点で測る）が、直す前より深ければ、半分だけ直す。それでも深ければ直さない
    // （鎖が少なく長いスカートでは、関節を外へ出すと、鎖の間の布がかえって太ももを横切ることがある）
    const measure = (C) => penetration(surfaceSamples(C, 2, 2, o.gapMax ?? Infinity, 0.03), o.thighs).max;
    const before = measure(o.chains), after = measure(pts);
    if (after > before + 1e-4) {
      const half = blendChains(o.chains, pts, lens, 0.5);
      if (measure(half) <= before + 1e-4) return { chains: half, caps, moved: moved * 0.5, strength, guarded: 'half' };
      return { chains: o.chains.map((P) => P.map((p) => p.slice())), caps, moved: 0, strength, guarded: 'none' };
    }
    return { chains: pts, caps, moved, strength };
  }
  /** 鎖の向きを、A と B の間で混ぜる（k=1 で B）。長さは lens のまま */
  function blendChains(A, B, lens, k) {
    return B.map((P, c) => {
      const Q = A[c], out = [Q[0].slice()];
      for (let i = 1; i < P.length; i++) out.push(add(out[i - 1], mul(norm(add(mul(norm(sub(P[i], P[i - 1])), k), mul(norm(sub(Q[i], Q[i - 1])), 1 - k))), lens[c][i - 1])));
      return out;
    });
  }

  /* ---------- 5c. フレームをまたいだなめらかさ ---------- */
  /** 直した量（直した位置 − 揺れものの位置）が、1 フレームで大きく変わらないようにする（布が跳ばないように）。
   *  state：{ prev: Map }（鎖の番号ごとの、前のフレームの直した量）。maxSpeed：直した量が変わる速さの上限（m/秒）。
   *  戻り値：出す位置（揺れものの位置＋なめらかにした直した量）。長さは呼んだ側（骨の向き）で保たれる */
  const MAX_FIX_SPEED = 1.5;
  function createFilter() { return { prev: new Map() }; }
  function filterStep(state, raw, solved, dt, maxSpeed = MAX_FIX_SPEED, tau = 0) {
    const h = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0, 0.1);
    const step = Math.max(1e-4, maxSpeed * h), k1 = tau > 0 ? 1 - Math.exp(-h / tau) : 1;
    return raw.map((R, k) => {
      const S = solved[k], prev = state.prev.get(k) || R.map(() => [0, 0, 0]);
      const out = [], fix = [];
      for (let i = 0; i < R.length; i++) {
        const want = sub(S[i], R[i]), p = prev[i] || [0, 0, 0], d = mul(sub(want, p), k1), l = len(d);
        const f = l > step ? add(p, mul(d, step / l)) : add(p, d);
        fix.push(f); out.push(add(R[i], f));
      }
      state.prev.set(k, fix);
      return out;
    });
  }

  /* ---------- 6. 揺れものの値の補正 ---------- */
  /** スカートの関節の値 { stiffness, dragForce, gravityPower, hitRadius } を、安全な範囲へ。legLen：太ももの長さ */
  function tuneJoint(s, lv, legLen) {
    const st0 = s.stiffness ?? 1, dr0 = s.dragForce ?? 0.4;
    return {
      stiffness: clamp(lv.stiffMul != null ? st0 * lv.stiffMul : Math.max(st0, lv.stiffMin), 0, SAFE.stiffMax),
      dragForce: clamp(lv.dragMul != null ? dr0 * lv.dragMul : Math.max(dr0, lv.dragMin), 0, SAFE.dragMax),
      gravityPower: clamp(s.gravityPower ?? 0, 0, SAFE.gravityMax),
      hitRadius: Math.max(s.hitRadius ?? 0, lv.key === 'off' ? 0 : Math.max(SAFE.hitRadiusMin, legLen * SAFE.hitRadiusShare * (lv.key === 'strong' ? 1.2 : 1))),
    };
  }

  /** 1 フレームの経過時間を、揺れものの計算に使う刻みへ分ける。
   *  dt：経過時間（秒）。maxDt：これより長い経過は切りつめる（タブの切り替え・処理落ちで布が飛ばないように）。
   *  step：1 回の刻みの上限。戻り値 { n（回数）, h（1 回の秒数）, clamped（切りつめたか） } */
  function substeps(dt, maxDt = 1 / 15, step = 1 / 120, maxN = 8) {
    const d = Number.isFinite(dt) && dt > 0 ? Math.min(dt, maxDt) : 0;
    if (d <= 0) return { n: 0, h: 0, clamped: !(dt <= maxDt) && Number.isFinite(dt) };
    const n = Math.min(maxN, Math.max(1, Math.ceil(d / step - 1e-9)));
    return { n, h: d / n, clamped: dt > maxDt };
  }

  /* ---------- 確認用：揺れものの「落ち着いた姿」を作る ---------- */
  /** 揺れものの計算を、動きのない状態で落ち着くまで回した姿の近似（テスト用）。
   *  root：根元、rest：休めの姿勢での向き（根元からの単位ベクトル）、lens：関節の間の長さ、
   *  colliders：[{ a, b, r }]（カプセル。球は a = b）、o：{ stiffness, gravity, hitRadius }。
   *  向き＝休めの向き×硬さ＋下向き×重力 を正規化し、当たり判定の外へ押し出す（VRM の SpringBone と同じ順）。 */
  function settleChain(root, rest, lens, colliders, o = {}) {
    const stiff = o.stiffness ?? 1, grav = o.gravity ?? 0.3, hit = o.hitRadius ?? 0.02, down = o.down || [0, -1, 0];
    const P = [root.slice()];
    let dir = norm(rest);
    for (let i = 0; i < lens.length; i++) {
      const want = norm(add(mul(dir, stiff), mul(down, grav)));
      let p = add(P[i], mul(want, lens[i]));
      for (const c of colliders) {
        const h = capsuleDepth(p, { a: c.a, b: c.b, r: c.r + hit });
        if (h.depth > 0) { p = add(p, mul(h.dir, h.depth)); p = add(P[i], mul(norm(sub(p, P[i])), lens[i])); }
      }
      P.push(p);
      dir = norm(sub(p, P[i]));
    }
    return P;
  }

  TC.skirt = {
    LEVELS, SAFE, TOL, RING_SPACING,
    resolveLevel, findSkirtChains, orderAround, thighProfile, radiusAt, hipFlex, guardCapsule, driveAmount, driveWeight, leanChain, DRIVE_FROM, DRIVE_FULL,
    capsuleDepth, projectChain, projectRing, solve, createFilter, filterStep, MAX_FIX_SPEED, FIX_TAU, guardStrength, limitStrength, STRENGTH_RATE, bodyTilt, TILT_FROM, TILT_TO, FADE_FROM, FADE_TO, INSET_FULL, OUT_BIAS, surfaceSamples, penetration, tuneJoint, substeps, settleChain,
    vec: { sub, add, mul, dot, len, norm, lerp, cross },
  };
})(typeof window !== 'undefined' ? window : globalThis);
