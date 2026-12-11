/* トレーナーさん ui：モーションの取り込み画面
 * ほかのツールで作った動き（Mixamo などの FBX・BVH・VRMA）を読み、使う区間を決めて、.vrma として書き出す。
 * 骨の合わせ直し・区間の切り出し・.vrma の書き出しは core/retarget.js と core/vrma.js。
 * ここは、ファイルを three.js の読み込み器で開いて各フレームの骨の向きを取り出すところと、画面の部品だけを受け持つ。
 * three.js や読み込み器は index.html から open() で受け取る（このファイルは file:// でも読めるよう、ふつうのスクリプトにしてある）。 */
(function () {
  'use strict';
  const UI = window.TrainerUI = window.TrainerUI || {};
  const TC = window.TrainerCore;
  const FPS = 30, MAX_SECONDS = 180;

  let host = null, ctx = null;
  let src = null;          // 読み込んだ元の動き { name, kind, bones, rest, quat, hipsPos, footPos, frames, duration, map, auto }
  let solved = null;       // 合わせ直した全体（core の solve の結果）
  let st = null;           // 画面の状態
  let fullPath = null, cutPath = null, playing = false, playTimer = 0, lastTick = 0, cutDirty = true, building = 0;

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const k in (attrs || {})) {
      const v = attrs[k];
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }
  const opt = (v, t, cur) => h('option', { value: v, selected: String(v) === String(cur) }, t);
  const r2 = (v) => Math.round(v * 100) / 100;
  function note(msg, bad = false) { const e = host && host.querySelector('.imsg'); if (e) { e.textContent = msg; e.style.color = bad ? 'var(--err)' : ''; } }

  /* ---------- 元のファイルを読む ---------- */
  /** FBX・BVH：three.js の読み込み器で開き、30 コマ/秒で各骨のワールドでの向きを取り出す */
  async function readSkeletal(file, ext) {
    const T = ctx.THREE, buf = await file.arrayBuffer();
    let rootObj, clip;
    if (ext === 'fbx') {
      const FBXLoader = await ctx.loaders.fbx();
      // FBX が外のファイル（テクスチャなど）を指していても、取りに行かない（骨の動きしか使わない。通信もしない）
      const manager = new T.LoadingManager();
      manager.setURLModifier(() => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=');
      try { rootObj = new FBXLoader(manager).parse(buf, ''); }
      catch (e) { console.error(e); throw new Error('FBX として読めませんでした（ファイルがこわれているか、別の形式です）'); }
      clip = (rootObj.animations || []).slice().sort((a, b) => b.duration - a.duration)[0];
    } else {
      const BVHLoader = await ctx.loaders.bvh();
      let res;
      try { res = new BVHLoader().parse(new TextDecoder('utf-8').decode(buf)); }
      catch (e) { console.error(e); throw new Error('BVH として読めませんでした（ファイルがこわれているか、別の形式です）'); }
      if (!res || !res.skeleton || !res.skeleton.bones.length || !res.clip) throw new Error('BVH として読めませんでした（骨組みが入っていません）');
      // 骨の名前に「:」「.」などがあると（mixamorig:Hips など）、動きを骨に結び付けられず、止まったままの動きになる。結び付けられる名前にそろえる。
      // その文字は消さずに「_」に替える（Hand.L → Hand_L、rig.Hips → rig_Hips。区切りが残るので、左右や骨組みの接頭辞を見分けられる）
      const ren = new Map(), used = new Set(res.skeleton.bones.map((b) => b.name));
      for (const b of res.skeleton.bones) {
        let c = T.PropertyBinding.sanitizeNodeName(String(b.name).replace(/[\[\]\.:\/]/g, '_'));
        if (c === b.name) continue;
        while (used.has(c)) c += '_';                    // 替えた結果が、ほかの骨と同じ名前にならないように
        used.add(c); ren.set(b.name, c); b.name = c;
      }
      if (ren.size) for (const tr of res.clip.tracks) { const k = tr.name.lastIndexOf('.'), nm = tr.name.slice(0, k); if (ren.has(nm)) tr.name = ren.get(nm) + tr.name.slice(k); }
      rootObj = new T.Group(); rootObj.add(res.skeleton.bones[0]); clip = res.clip;
    }
    if (!clip || !(clip.duration > 0)) throw new Error('このファイルには動き（アニメーション）が入っていません');
    // 骨の一覧。同じ名前の骨が重なって入っているファイルがあるので（メッシュが複数ある FBX など）、名前ごとに最初の 1 つだけを使う。アニメーションが動かすのも最初の 1 つ
    const seen = new Set(), uniq = (o) => { if (!o.name || seen.has(o.name)) return false; seen.add(o.name); return true; };
    let nodes = []; rootObj.traverse((o) => { if (o.isBone && uniq(o)) nodes.push(o); });
    if (nodes.length < 8) { nodes = []; seen.clear(); rootObj.traverse((o) => { if (o !== rootObj && !o.isMesh && uniq(o)) nodes.push(o); }); }
    const set = new Set(nodes);
    const bones = nodes.map((o) => { let p = o.parent; while (p && !set.has(p)) p = p.parent; return { name: o.name, parent: p ? p.name : null }; });
    const byName = new Map(nodes.map((o) => [o.name, o]));
    // レスト（読み込んだままの姿勢）
    rootObj.updateMatrixWorld(true);
    const rest = {}, v = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3();
    for (const o of nodes) { o.matrixWorld.decompose(v, q, s); rest[o.name] = { p: v.toArray(), q: q.toArray() }; }
    const duration = Math.min(clip.duration, MAX_SECONDS), frames = Math.max(2, Math.round(duration * FPS) + 1);
    const auto = TC.retarget.autoMap(bones);
    const out = { name: file.name, kind: ext, bones, rest, frames, duration, auto, map: { ...auto.map }, clipped: clip.duration > MAX_SECONDS };
    /** 対応が決まった骨について、各フレームのワールドでの向きを取り出す（対応を直したら取り直す） */
    out.sample = () => {
      const mixer = new T.AnimationMixer(rootObj), action = mixer.clipAction(clip);
      action.setLoop(T.LoopOnce, 1); action.clampWhenFinished = true; action.play();
      const used = [...new Set(Object.values(out.map))].filter((n) => byName.has(n));
      const quat = {}; for (const n of used) quat[n] = new Float32Array(frames * 4);
      const hipsPos = new Float32Array(frames * 3);
      const hipsNode = byName.get(out.map.hips);
      for (let i = 0; i < frames; i++) {
        mixer.setTime(Math.min(i / FPS, clip.duration));
        rootObj.updateMatrixWorld(true);
        for (const n of used) { byName.get(n).matrixWorld.decompose(v, q, s); quat[n][i * 4] = q.x; quat[n][i * 4 + 1] = q.y; quat[n][i * 4 + 2] = q.z; quat[n][i * 4 + 3] = q.w; }
        if (hipsNode) { v.setFromMatrixPosition(hipsNode.matrixWorld); hipsPos.set(v.toArray(), i * 3); }
      }
      mixer.stopAllAction(); mixer.uncacheRoot(rootObj);
      return { fps: FPS, frames, map: out.map, rest, quat, hipsPos };
    };
    return out;
  }
  /** VRMA：もう VRM の人型に合った値が入っているので、30 コマ/秒に取り直すだけ（骨組みに無い upperChest の動きは、その先の骨に含める） */
  async function readVrma(file) {
    const M = TC.retarget.math, anim = await ctx.parseVRMA(await file.arrayBuffer());
    const rotT = anim.humanoidTracks.rotation, posT = anim.humanoidTracks.translation.get('hips');
    const duration = Math.min(anim.duration, MAX_SECONDS), frames = Math.max(2, Math.round(duration * FPS) + 1);
    const at = (track) => { const ip = track.createInterpolant(); return (t) => ip.evaluate(Math.max(track.times[0], Math.min(track.times[track.times.length - 1], t))); };
    const rot = {}, evals = {};
    for (const [name, track] of rotT) evals[name] = at(track);
    for (const b of TC.vrma.BONES) if (evals[b] || (evals.upperChest && TC.vrma.SKELETON[b][0] === 'chest')) rot[b] = new Float32Array(frames * 4);
    if (!rot.hips) throw new Error('腰（hips）の動きが入っていません');
    const hips = new Float32Array(frames * 3), pe = posT ? at(posT) : null, k = TC.vrma.HIPS_HEIGHT / ((anim.restHipsPosition && anim.restHipsPosition.y) || TC.vrma.HIPS_HEIGHT);
    for (let i = 0; i < frames; i++) {
      const t = i / FPS, uc = evals.upperChest ? Array.from(evals.upperChest(t)) : null;
      for (const b in rot) {
        let qv = evals[b] ? Array.from(evals[b](t)) : [0, 0, 0, 1];
        if (uc && TC.vrma.SKELETON[b][0] === 'chest') qv = M.qmul(uc, qv);          // 首・肩は upperChest の子だったもの
        qv = M.qnorm(qv);
        if (i > 0) { const o = (i - 1) * 4, r = rot[b]; if (r[o] * qv[0] + r[o + 1] * qv[1] + r[o + 2] * qv[2] + r[o + 3] * qv[3] < 0) qv = qv.map((x) => -x); }
        rot[b].set(qv, i * 4);
      }
      const p = pe ? pe(t) : [0, TC.vrma.HIPS_HEIGHT / k, 0];
      hips[i * 3] = p[0] * k; hips[i * 3 + 1] = p[1] * k; hips[i * 3 + 2] = p[2] * k;
    }
    const x0 = hips[0], z0 = hips[2];
    for (let i = 0; i < frames; i++) { hips[i * 3] -= x0; hips[i * 3 + 2] -= z0; }
    return { name: file.name, kind: 'vrma', frames, duration, clipped: anim.duration > MAX_SECONDS, solved: { fps: FPS, frames, rot, hips, scale: k, warnings: [] } };
  }

  /* ---------- 計算と、お手本の更新 ---------- */
  function resolve() {
    if (src.kind === 'vrma') solved = src.solved;
    else {
      if (!src.map.hips) throw new Error('腰にあたる骨が決まっていません');
      solved = TC.retarget.solve(src.sample());
    }
  }
  const cutOpts = (whole) => ({ start: whole ? 0 : st.start, end: whole ? src.duration : st.end, loopBlend: whole ? 0 : (st.blendOn ? st.blend : 0), inPlace: whole ? false : st.inPlace, lift: st.lift / 100, turn: st.turn });
  /** 全体（区間を決めるための早送り・巻き戻し用）のお手本を作り直す */
  async function rebuildFull() {
    const my = ++building;
    const buf = TC.vrma.build(TC.retarget.cut(solved, cutOpts(true)), { name: src.name });
    const p = await ctx.setClip('full', buf);
    if (my === building) { fullPath = p; cutDirty = true; showPose(); }
  }
  function cutData() { return TC.retarget.cut(solved, cutOpts(false)); }
  function cutBuffer() { return TC.vrma.build(cutData(), { name: st.name || src.name }); }
  function showPose() { if (fullPath && !st.loopView) ctx.pose(fullPath, st.time); }
  function stopPlay() { playing = false; cancelAnimationFrame(playTimer); const b = host && host.querySelector('.iplay'); if (b) b.textContent = '▶ 再生'; }
  function tick() {
    if (!playing) return;
    const now = performance.now(), dt = Math.min(0.1, (now - lastTick) / 1000); lastTick = now;
    const a = Math.min(st.start, st.end), b = Math.max(st.start, st.end);
    st.time += dt; if (st.time > b || st.time < a) st.time = a;
    syncTime(); showPose();
    playTimer = requestAnimationFrame(tick);
  }
  function syncTime() {
    const s = host.querySelector('.itime'); if (s) s.value = st.time;
    const l = host.querySelector('.itimeval'); if (l) l.textContent = `${st.time.toFixed(2)} / ${src.duration.toFixed(2)} 秒`;
  }
  /** メニューでの見え方（切り出した区間を、決めた拍数で繰り返す） */
  async function loopView(on) {
    st.loopView = on; stopPlay();
    if (!on) { ctx.stopLoop(); showPose(); return; }
    if (cutDirty || !cutPath) { cutPath = await ctx.setClip('cut', cutBuffer()); cutDirty = false; }
    ctx.loop(cutPath, { tempo_down: st.tempoDown, tempo_up: st.tempoUp, anim_down_ratio: downRatio(), kind: st.kind });
  }
  const downRatio = () => { const len = st.end - st.start; return len > 0 ? Math.max(0.05, Math.min(0.95, (st.turnAt - st.start) / len)) : 0.5; };
  function rangeChanged() {
    cutDirty = true;
    const len = st.end - st.start, gap = TC.retarget.loopGap(TC.retarget.cut(solved, { start: st.start, end: st.end }));
    const e = host.querySelector('.irange');
    if (e) e.textContent = `1 回 ${len.toFixed(2)} 秒・前半 ${Math.round(downRatio() * 100)}%・始まりと終わりの姿勢の差 ${gap.toFixed(0)}°` + (gap > 25 && !st.blendOn ? '（大きいので、下の「なめらかにつなぐ」をおすすめします）' : '');
    const bar = host.querySelector('.ibar');
    if (bar) { const d = src.duration || 1; bar.style.left = `${st.start / d * 100}%`; bar.style.width = `${Math.max(0.5, len / d * 100)}%`; host.querySelector('.iturn').style.left = `${st.turnAt / d * 100}%`; }
    if (st.loopView) loopView(true);
  }
  function entry() {
    return TC.retarget.catalogEntry({ file: fileName(), name: st.name, kind: st.kind, tempo_down: st.tempoDown, tempo_up: st.tempoUp, met: st.met,
      phase_labels: [st.label0, st.label1], anim_down_ratio: downRatio(), mirror: st.oneSide, camera: st.camera,
      note: `取り込み元: ${src.name}` });
  }
  const fileName = () => TC.retarget.safeFileName(st.file || st.name || src.name) + '.vrma';

  /* ---------- 画面 ---------- */
  function num(key, o = {}) {
    return h('input', { type: 'number', class: 'en' + (o.cls ? ' ' + o.cls : ''), min: o.min, max: o.max, step: o.step ?? 1, value: r2(st[key]),
      oninput: (e) => { const v = e.target.value; if (v === '' || !isFinite(+v)) return; st[key] = Math.max(o.min ?? -1e9, Math.min(o.max ?? 1e9, +v)); if (o.after) o.after(); },
      onchange: () => { if (o.redraw) render(); } });
  }
  function render() {
    stopPlay();
    const body = [];
    body.push(h('div', { class: 'erow' },
      h('label', { class: 'ebtn pri ifile' }, 'ファイルを選ぶ', h('input', { type: 'file', accept: '.fbx,.bvh,.vrma,.glb', style: 'display:none', onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) load(f); } })),
      h('span', { class: 'small' }, 'FBX（Mixamo など）・BVH・VRMA。この画面へのドロップでも開けます')));
    body.push(h('div', { class: 'small' }, 'ファイルはこの PC の中で読むだけで、どこにも送りません。取り込んだ動きは .vrma（VRM の標準のアニメーション形式）で保存します。動きのデータの利用条件（再配布の可否など）は、入手元の決まりに従ってください。'));
    if (src && solved) {
      const d = src.duration, kinds = { fbx: 'FBX', bvh: 'BVH', vrma: 'VRMA' };
      const mapped = src.kind === 'vrma' ? Object.keys(solved.rot).length : Object.keys(src.map).length;
      body.push(h('h3', {}, '読み込んだ動き'));
      body.push(h('div', {}, `${src.name}（${kinds[src.kind]}・${d.toFixed(1)} 秒` + (src.kind === 'vrma' ? '' : `・骨 ${src.bones.length} 本`) + `・対応できた骨 ${mapped}）` + (src.clipped ? `　※ 長いので最初の ${MAX_SECONDS} 秒だけを読みました` : '')));
      const warn = [...(src.auto ? src.auto.notes : []), ...solved.warnings];
      if (warn.length) body.push(h('div', { class: 'small', style: 'color:var(--warn)' }, warn.map((w) => h('div', {}, '⚠ ' + w))));
      if (src.kind !== 'vrma') body.push(mapEditor());

      body.push(h('h3', {}, '使う区間'));
      body.push(h('div', { class: 'itrack' }, h('div', { class: 'iline' }), h('div', { class: 'ibar', title: '使う区間' }), h('div', { class: 'iturn', title: '折り返し' }),
        h('input', { type: 'range', class: 'itime', min: 0, max: d, step: 1 / FPS, value: st.time, oninput: (e) => { st.time = +e.target.value; if (st.loopView) { st.loopView = false; host.querySelector('.iloop').checked = false; ctx.stopLoop(); } stopPlay(); syncTime(); showPose(); } })));
      body.push(h('div', { class: 'erow' },
        h('button', { class: 'ebtn iplay', onclick: () => { if (playing) { stopPlay(); return; } if (st.loopView) { st.loopView = false; host.querySelector('.iloop').checked = false; ctx.stopLoop(); } playing = true; lastTick = performance.now(); host.querySelector('.iplay').textContent = '⏸ 止める'; tick(); } }, '▶ 再生'),
        h('span', { class: 'small itimeval' }),
        h('button', { class: 'ebtn', onclick: () => { st.start = Math.min(st.time, d - 2 / FPS); if (st.end <= st.start) st.end = d; st.turnAt = (st.start + st.end) / 2; render(); } }, 'ここを始まりに'),
        h('button', { class: 'ebtn', onclick: () => { if (st.time > st.start && st.time < st.end) { st.turnAt = st.time; render(); } else note('折り返しは、始まりと終わりの間にしてください。', true); } }, 'ここを折り返しに'),
        h('button', { class: 'ebtn', onclick: () => { st.end = Math.max(st.time, st.start + 2 / FPS); st.turnAt = Math.min(Math.max(st.turnAt, st.start + 1 / FPS), st.end - 1 / FPS); render(); } }, 'ここを終わりに')));
      body.push(h('div', { class: 'erow' },
        h('label', {}, '始まり ', num('start', { min: 0, max: d, step: 0.01, redraw: true, after: () => { if (st.end <= st.start) st.end = Math.min(d, st.start + 0.1); fixTurn(); rangeChanged(); } }), ' 秒'),
        h('label', { title: '前半（下ろす・しゃがむ）が終わる時刻' }, '折り返し ', num('turnAt', { min: 0, max: d, step: 0.01, redraw: true, after: () => { fixTurn(); rangeChanged(); } }), ' 秒'),
        h('label', {}, '終わり ', num('end', { min: 0, max: d, step: 0.01, redraw: true, after: () => { if (st.end <= st.start) st.start = Math.max(0, st.end - 0.1); fixTurn(); rangeChanged(); } }), ' 秒')));
      body.push(h('div', { class: 'erow' },
        h('button', { class: 'ebtn', title: '始まりの姿勢にいちばん近いところを、終わりにします', onclick: () => { const r = TC.retarget.findLoopEnd(solved, st.start, 0.5, 12); if (r) { st.end = r.time; st.turnAt = TC.retarget.findTurn(solved, st.start, st.end); note(`終わりを ${r.time.toFixed(2)} 秒にしました。`); render(); } } }, '終わりを自動で探す'),
        h('button', { class: 'ebtn', title: '区間の中で、始まりの姿勢からいちばん離れるところを、折り返しにします', onclick: () => { st.turnAt = TC.retarget.findTurn(solved, st.start, st.end); render(); } }, '折り返しを自動で探す')));
      body.push(h('div', { class: 'small irange' }));
      body.push(h('div', { class: 'erow' },
        h('label', {}, h('input', { type: 'checkbox', checked: st.blendOn, onchange: (e) => { st.blendOn = e.target.checked; rangeChanged(); } }), ' 終わりを始まりへなめらかにつなぐ'), h('label', {}, num('blend', { min: 0.05, max: 2, step: 0.05, after: rangeChanged }), ' 秒かけて'),
        h('label', { title: '歩く・走るなど前へ進む動きを、その場で繰り返せるようにします' }, h('input', { type: 'checkbox', checked: st.inPlace, onchange: (e) => { st.inPlace = e.target.checked; rangeChanged(); } }), ' その場で動かす（前後左右へ流れるぶんを消す）')));
      body.push(h('div', { class: 'erow' },
        h('label', { title: '足が床に沈む・浮くときに直します' }, '高さ ', num('lift', { min: -100, max: 100, step: 1, after: () => rebuildFull() }), ' cm'),
        h('label', { title: '体が横や後ろを向いているときに直します' }, '向き ', num('turn', { min: -180, max: 180, step: 15, after: () => rebuildFull() }), ' °')));

      body.push(h('h3', {}, '種目としての設定'));
      body.push(h('div', { class: 'erow' }, h('label', { class: 'grow' }, '表示名 ', h('input', { type: 'text', class: 'et grow', value: st.name, maxlength: 40, oninput: (e) => { st.name = e.target.value; } })),
        h('label', {}, 'ファイル名 ', h('input', { type: 'text', class: 'et short', value: st.file, maxlength: 40, oninput: (e) => { st.file = e.target.value; }, onchange: (e) => { st.file = TC.retarget.safeFileName(e.target.value); e.target.value = st.file; } }), '.vrma')));
      body.push(h('div', { class: 'erow' },
        h('label', {}, '種類 ', h('select', { class: 'es', onchange: (e) => {
          st.kind = e.target.value;
          if (st.kind === 'cardio' && st.met === 3.8) st.met = 6; else if (st.kind === 'strength' && st.met === 6) st.met = 3.8;       // 強さの初期値を種類に合わせる（自分で変えてあればそのまま）
          render();
        } }, opt('strength', '筋トレ（回数で数える）', st.kind), opt('cardio', '有酸素（時間で続ける）', st.kind))),
        h('label', {}, '前半 ', num('tempoDown', { min: 0.5, max: 16, step: 0.5, after: () => { if (st.loopView) loopView(true); } }), ' 拍'),
        h('label', {}, '後半 ', num('tempoUp', { min: 0.5, max: 16, step: 0.5, after: () => { if (st.loopView) loopView(true); } }), ' 拍'),
        h('label', { title: '運動の強さ。消費カロリーの計算に使います' }, '強さ ', num('met', { min: 1, max: 20, step: 0.1 }), ' メッツ')));
      body.push(h('div', { class: 'erow' },
        h('label', {}, '動きの名前 ', h('input', { type: 'text', class: 'et short', value: st.label0, maxlength: 12, oninput: (e) => { st.label0 = e.target.value; } }), ' → ', h('input', { type: 'text', class: 'et short', value: st.label1, maxlength: 12, oninput: (e) => { st.label1 = e.target.value; } })),
        h('label', { title: '片足だけ・片腕だけの動き。メニューで「セットごとに左右交互」にできます' }, h('input', { type: 'checkbox', checked: st.oneSide, onchange: (e) => { st.oneSide = e.target.checked; } }), ' 片側だけの動き'),
        h('label', {}, 'カメラ ', h('select', { class: 'es', onchange: (e) => { st.camera = e.target.value; } }, opt('', '変えない', st.camera), opt('front', '正面', st.camera), opt('diag', '斜め', st.camera), opt('close', '寄り', st.camera), opt('side', '横', st.camera)))));
      body.push(h('div', { class: 'erow' }, h('label', { title: '切り出した区間を、上の拍数で繰り返します（メニューで使うときと同じ見え方）' }, h('input', { type: 'checkbox', class: 'iloop', checked: st.loopView, onchange: (e) => loopView(e.target.checked) }), ' メニューでの見え方で繰り返す')));
    }
    else if (src && src.kind !== 'vrma') {
      // 骨の対応を自動では決めきれなかった：表を開いて、手で選んでもらう
      body.push(h('h3', {}, '読み込んだ動き'));
      body.push(h('div', {}, `${src.name}（${src.kind === 'fbx' ? 'FBX' : 'BVH'}・${src.duration.toFixed(1)} 秒・骨 ${src.bones.length} 本）` + (src.clipped ? `　※ 長いので最初の ${MAX_SECONDS} 秒だけを読みました` : '')));
      body.push(h('div', { class: 'small', style: 'color:var(--warn)' },
        h('div', {}, `⚠ 骨の名前から、対応を自動では決めきれませんでした（決まっていない骨: ${src.auto.missing.map(jp).join('、')}）。下の表で、それぞれにあたる骨を選んでください。`),
        src.auto.notes.map((w) => h('div', {}, '⚠ ' + w))));
      body.push(mapEditor(true));
    }
    host.replaceChildren(
      h('div', { class: 'ehead' }, h('h2', { text: '🏃 モーションを取り込む' }), h('button', { class: 'x', title: '閉じる', onclick: () => close() }, '×')),
      h('div', { class: 'ebody' }, body),
      h('div', { class: 'efoot' },
        h('div', { class: 'imsg small' }),
        h('textarea', { class: 'icat hidden', rows: 6, readonly: true, spellcheck: 'false' }),
        h('div', { class: 'erow' },
          h('button', { class: 'ebtn pri', disabled: !solved, title: '今だけ使えるようにします（ページを閉じると消えます）', onclick: useNow }, '▶ このまま使う'),
          h('button', { class: 'ebtn', disabled: !solved || !window.showDirectoryPicker, title: 'assets の motions フォルダを選ぶと、.vrma を書きこみ、一覧（catalog.json）にも足します', onclick: saveFolder }, 'motions フォルダに保存'),
          h('button', { class: 'ebtn', disabled: !solved, title: '.vrma をダウンロードし、一覧（catalog.json）に足す内容を表示します', onclick: saveFile }, 'ファイルに保存'))));
    if (src && solved) { syncTime(); rangeChanged(); }
  }
  function fixTurn() { st.turnAt = Math.min(Math.max(st.turnAt, st.start + 1 / FPS), st.end - 1 / FPS); }

  /** 骨の対応を直す表（ふだんは閉じておく）。first：自動では決めきれなかったとき。開いた状態で出し、押すと読み込みを続ける */
  const MAIN = ['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
    'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes'];
  const JP = { hips: '腰', spine: '背骨（下）', chest: '胸', neck: '首', head: '頭', Shoulder: '肩（鎖骨）', UpperArm: '上腕', LowerArm: '前腕', Hand: '手', UpperLeg: '太もも', LowerLeg: 'すね', Foot: '足首', Toes: 'つま先' };
  const jp = (b) => JP[b] || ((b.startsWith('left') ? '左 ' : '右 ') + JP[b.replace(/^(left|right)/, '')]);
  function mapEditor(first) {
    const names = src.bones.map((b) => b.name);
    const run = async () => {
      try {
        if (first) { note('計算中…'); await begin(); note(LOADED); }
        else { resolve(); await rebuildFull(); render(); note('この対応でやり直しました。'); }
      } catch (e) { note(e.message || String(e), true); }
    };
    const box = h('div', { class: 'imap' + (first ? '' : ' hidden') },
      h('div', { class: 'small' }, first ? '腰は必ず選んでください。選ばなかった骨は動きません（指は自動のままです）。選んだら「この対応で読み込む」を押します。'
        : '自動の割り当てが違うときだけ直してください（指は自動のままです）。直したら「この対応でやり直す」を押します。'),
      h('div', { class: 'imapgrid' }, MAIN.map((b) => h('label', {}, h('span', {}, jp(b)), h('select', { class: 'es', onchange: (e) => { if (e.target.value) src.map[b] = e.target.value; else delete src.map[b]; } }, opt('', '（なし）', src.map[b] || ''), names.map((n) => opt(n, n, src.map[b] || '')))))),
      h('div', { class: 'erow' }, h('button', { class: 'ebtn' + (first ? ' pri' : ''), onclick: run }, first ? 'この対応で読み込む' : 'この対応でやり直す')));
    if (first) return h('div', {}, box);
    return h('div', {}, h('button', { class: 'elink', onclick: (e) => { box.classList.toggle('hidden'); e.target.textContent = box.classList.contains('hidden') ? '▸ 骨の対応を直す' : '▾ 骨の対応を閉じる'; } }, '▸ 骨の対応を直す'), box);
  }

  /* ---------- 読み込み ---------- */
  const LOADED = '読み込みました。下のつまみを動かして、使う区間を決めてください。';
  /** 読み込んだ骨組み（src）と骨の対応（src.map）から動きを計算し、調整の画面を出す */
  async function begin() {
    resolve();
    const d = src.duration;
    st = { time: 0, start: 0, end: d, turnAt: d / 2, blendOn: false, blend: 0.3, inPlace: false, lift: 0, turn: 0, loopView: false,
      name: src.name.replace(/\.[a-z0-9]+$/i, ''), file: TC.retarget.safeFileName(src.name), kind: 'strength', tempoDown: 2, tempoUp: 2, met: 3.8, label0: '下ろす', label1: '上げる', oneSide: false, camera: '' };
    st.turnAt = TC.retarget.findTurn(solved, 0, d);
    fullPath = null; cutPath = null; cutDirty = true;
    render();
    await rebuildFull();
  }
  async function load(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!['fbx', 'bvh', 'vrma', 'glb'].includes(ext)) { note('FBX・BVH・VRMA のファイルを選んでください。', true); return; }
    if (!ctx.hasModel()) { note('先に VRM モデルを読み込んでください（取り込んだ動きを、モデルで確かめながら調整します）。', true); return; }
    stopPlay(); ctx.stopLoop(); ctx.pose(null);
    note('読み込み中…');
    try {
      const s = ext === 'vrma' || ext === 'glb' ? await readVrma(file) : await readSkeletal(file, ext);
      src = s; solved = null; st = null; fullPath = null; cutPath = null;
      if (s.kind !== 'vrma' && s.auto.missing.length) {
        // 骨の名前から自動では決めきれなかった：骨の表を開いた状態で出し、手で選んでもらう
        render();
        note(`骨の対応を、自動では決めきれませんでした（決まっていない骨: ${s.auto.missing.map(jp).join('、')}）。上の表で骨を選んで「この対応で読み込む」を押してください。`, true);
        return;
      }
      await begin();
      note(LOADED);
    } catch (e) {
      console.error(e);
      if (!solved) { src = null; st = null; render(); }
      note(`読み込めませんでした: ${e.message || e}`, true);
    }
  }

  /* ---------- 使う・保存 ---------- */
  function checkName() { if (!(st.name || '').trim()) { note('表示名を入れてください。', true); return false; } return true; }
  async function useNow() {
    if (!checkName()) return;
    try { const e = entry(); await ctx.addMotion(e, cutBuffer()); note(`「${e.name}」を使えるようにしました。メニュー編集の「種目を選ぶ…」に出ます（ページを閉じると消えるので、残すときは保存してください）。`); }
    catch (e) { note('登録できませんでした: ' + (e.message || e), true); }
  }
  async function saveFolder() {
    if (!checkName()) return;
    try {
      const dir = await window.showDirectoryPicker({ id: 'trainer-san-motions', mode: 'readwrite' });
      // 「無い」のと「読めない」のを分ける：書き間違いで読めない catalog.json を、新しい 1 件だけの内容で上書きしない
      const handle = async (name) => { try { return await dir.getFileHandle(name); } catch (er) { if (er && er.name === 'NotFoundError') return null; throw er; } };
      let cat = null;
      const ch = await handle('catalog.json');
      if (ch) {
        try { cat = JSON.parse((await (await ch.getFile()).text()).replace(/^\uFEFF/, '')); }
        catch (er) { note(`「${dir.name}」の catalog.json に書き間違いがあって読めないので、保存をやめました（${er.message}）。catalog.json を直してから、もう一度押してください。`, true); return; }
        if (!cat || typeof cat !== 'object' || Array.isArray(cat) || ('motions' in cat && !Array.isArray(cat.motions))) { note(`「${dir.name}」の catalog.json の形が違うので、保存をやめました（{ "motions": [ … ] } の形にしてください）。`, true); return; }
      } else if (!window.confirm(`選んだフォルダ「${dir.name}」には catalog.json がありません。assets の中の motions フォルダで合っていますか？（合っていれば、新しく catalog.json を作ります）`)) return;
      const e = entry(), buf = cutBuffer();
      if ((await handle(e.file)) && !window.confirm(`「${dir.name}」には、もう ${e.file} があります。上書きしますか？（やめて、ファイル名を変えることもできます）`)) return;
      const write = async (name, data) => { const fh = await dir.getFileHandle(name, { create: true }), w = await fh.createWritable(); await w.write(data); await w.close(); };
      await write(e.file, buf);
      await write('catalog.json', JSON.stringify(TC.retarget.addToCatalog(cat, e), null, 1) + '\n');
      await ctx.addMotion(e, buf);
      note(`${dir.name} フォルダに ${e.file} を保存し、一覧（catalog.json）に「${e.name}」を足しました。`);
    } catch (e) { if (e && e.name === 'AbortError') return; note('保存できませんでした: ' + (e.message || e), true); }
  }
  function saveFile() {
    if (!checkName()) return;
    const e = entry();
    ctx.download(e.file, cutBuffer(), 'model/gltf-binary');
    const ta = host.querySelector('.icat');
    ta.value = JSON.stringify(e, null, 1); ta.classList.remove('hidden');
    note(`${e.file} をダウンロードしました。assets の motions フォルダに入れ、同じフォルダの catalog.json の "motions": [ … ] の中に、下の内容を足してください（前の項目との間に , が要ります）。`);
  }

  /** 開く。o: { host, THREE, loaders: { fbx(), bvh() }（読み込み器のクラスを返す）, parseVRMA(buf)→VRMAnimation, hasModel(),
   *   setClip(key, buf)→Promise<path>（お手本用に登録）, pose(path, 秒)（その時刻の姿勢で止める。null で解除）, loop(path, 設定) / stopLoop(), addMotion(entry, buf), download(name, data, mime), onClose() } */
  function open(o) {
    ctx = o; host = o.host;
    host.classList.remove('hidden');
    render();
    if (!ctx.hasModel()) note('先に VRM モデルを読み込んでください。', true);
  }
  function close() {
    if (!host || host.classList.contains('hidden')) return true;
    stopPlay(); ctx.stopLoop(); ctx.pose(null);
    host.classList.add('hidden'); host.replaceChildren();
    ctx.onClose?.();
    return true;
  }
  const isOpen = () => !!host && !host.classList.contains('hidden');

  UI.importer = { open, close, isOpen, load: (f) => (isOpen() ? load(f) : null), state: () => ({ src, solved, st, fullPath, cutPath }) };
})();
