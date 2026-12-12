/* トレーナーさん core：VRM アニメーション（.vrma）の書き出し
 * エンジン非依存（DOM・three.js を使わない）。Unity へは C# でそのまま書き直せる。
 *
 * 書き出す形式は VRM コンソーシアムの「VRMC_vrm_animation 1.0」（glTF 2.0 のバイナリ .glb に、人型の骨の対応表を足したもの）。
 * 骨組みは下の SKELETON（T ポーズ・全部の骨の向きがワールド軸にそろったもの）を使うので、
 * 回転は「正規化された人型」の値をそのまま、腰の位置は SKELETON の大きさ（腰の高さ 0.95m）での値を書く。
 * 読む側（three-vrm-animation や UniVRM）は、腰の高さの比でモデルの大きさに合わせる。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** 書き出しに使う骨組み：骨の名前 → [親, x, y, z]（T ポーズでのワールド位置。左が +X、前が +Z、単位 m） */
  const SKELETON = {
    hips: [null, 0, 0.95, 0], spine: ['hips', 0, 1.05, 0], chest: ['spine', 0, 1.18, 0], neck: ['chest', 0, 1.38, 0], head: ['neck', 0, 1.46, 0],
    leftShoulder: ['chest', 0.02, 1.35, 0], leftUpperArm: ['leftShoulder', 0.15, 1.35, 0], leftLowerArm: ['leftUpperArm', 0.42, 1.35, 0], leftHand: ['leftLowerArm', 0.67, 1.35, 0],
    leftThumbMetacarpal: ['leftHand', 0.69, 1.345, 0.03], leftThumbProximal: ['leftThumbMetacarpal', 0.7126, 1.345, 0.0526], leftThumbDistal: ['leftThumbProximal', 0.7324, 1.345, 0.0724],
    leftIndexProximal: ['leftHand', 0.755, 1.35, 0.028], leftIndexIntermediate: ['leftIndexProximal', 0.791, 1.35, 0.028], leftIndexDistal: ['leftIndexIntermediate', 0.813, 1.35, 0.028],
    leftMiddleProximal: ['leftHand', 0.76, 1.35, 0.008], leftMiddleIntermediate: ['leftMiddleProximal', 0.8, 1.35, 0.008], leftMiddleDistal: ['leftMiddleIntermediate', 0.826, 1.35, 0.008],
    leftRingProximal: ['leftHand', 0.755, 1.35, -0.012], leftRingIntermediate: ['leftRingProximal', 0.791, 1.35, -0.012], leftRingDistal: ['leftRingIntermediate', 0.813, 1.35, -0.012],
    leftLittleProximal: ['leftHand', 0.745, 1.35, -0.03], leftLittleIntermediate: ['leftLittleProximal', 0.773, 1.35, -0.03], leftLittleDistal: ['leftLittleIntermediate', 0.791, 1.35, -0.03],
    leftUpperLeg: ['hips', 0.09, 0.92, 0], leftLowerLeg: ['leftUpperLeg', 0.09, 0.51, 0], leftFoot: ['leftLowerLeg', 0.09, 0.1, 0], leftToes: ['leftFoot', 0.09, 0.02, 0.12],
  };
  // 右側は左側の鏡写し
  for (const k of Object.keys(SKELETON)) {
    if (!k.startsWith('left')) continue;
    const [p, x, y, z] = SKELETON[k], r = (n) => (n && n.startsWith('left') ? 'right' + n.slice(4) : n);
    SKELETON[r(k)] = [r(p), -x, y, z];
  }
  const BONES = Object.keys(SKELETON);        // 親が必ず子より先に来る順
  BONES.sort((a, b) => depth(a) - depth(b));
  function depth(n) { let d = 0; while (SKELETON[n][0]) { n = SKELETON[n][0]; d++; } return d; }
  const HIPS_HEIGHT = SKELETON.hips[2];

  const EXPR_PRESETS = new Set([
    'happy', 'angry', 'sad', 'relaxed', 'surprised',
    'aa', 'ih', 'ou', 'ee', 'oh',
    'blink', 'blinkLeft', 'blinkRight',
    'lookUp', 'lookDown', 'lookLeft', 'lookRight', 'neutral',
  ]);

  /** 動きのデータから .vrma（ArrayBuffer）を作る。
   *  data: { fps, frames, rot: { 骨の名前: Float32Array(frames*4) }, hips: Float32Array(frames*3), expr?: { 表情名: Float32Array(frames) } }
   *  （rot は正規化された人型のローカル回転、hips は SKELETON の大きさでの腰の位置、expr は VRMA 1.0 preset 表情の重み 0〜1）
   *  opts: { name: アニメーションの名前, generator } */
  function build(data, opts) {
    opts = opts || {};
    const n = data.frames | 0;
    if (!(n >= 2) || !(data.fps > 0)) throw new Error('フレームが足りません（2 フレーム以上が必要です）');
    const used = BONES.filter((b) => b === 'hips' || (data.rot[b] && data.rot[b].length === n * 4));
    if (!data.rot.hips || data.rot.hips.length !== n * 4) throw new Error('腰（hips）の回転がありません');
    if (!data.hips || data.hips.length !== n * 3) throw new Error('腰（hips）の位置がありません');
    // ノード：骨組みの全部の骨を書く（動かない骨も、読む側が人型として組めるように）
    const index = {}; BONES.forEach((b, i) => { index[b] = i; });
    const nodes = BONES.map((b) => {
      const [p, x, y, z] = SKELETON[b], pp = p ? SKELETON[p] : [null, 0, 0, 0];
      const nd = { name: b, translation: [x - pp[1], y - pp[2], z - pp[3]].map((v) => Math.round(v * 1e6) / 1e6) };
      const kids = BONES.filter((c) => SKELETON[c][0] === b).map((c) => index[c]);
      if (kids.length) nd.children = kids;
      return nd;
    });
    const humanBones = {}; for (const b of BONES) humanBones[b] = { node: index[b] };
    const sceneNodes = [index.hips];

    // 表情トラック（VRMA 1.0 expressions.preset）：各表情にダミーノードを割り当て、translation.x に重み（0〜1）を格納する
    const exprPreset = {};
    const exprList = [];
    if (data.expr && typeof data.expr === 'object') {
      for (const name of Object.keys(data.expr)) {
        if (!EXPR_PRESETS.has(name)) continue;
        const arr = data.expr[name];
        if (!arr || arr.length !== n) continue;
        const nodeIdx = nodes.length;
        nodes.push({ name: 'expr_' + name, translation: [0, 0, 0] });
        sceneNodes.push(nodeIdx);
        exprPreset[name] = { node: nodeIdx };
        exprList.push({ name, nodeIdx, arr });
      }
    }

    const parts = [], views = [], accessors = [];
    let offset = 0;
    const push = (f32, type, minmax) => {
      const bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
      views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
      parts.push(bytes); offset += bytes.byteLength;             // Float32 は 4 バイト単位なので、詰め物は要らない
      const a = { bufferView: views.length - 1, componentType: 5126, count: f32.length / (type === 'SCALAR' ? 1 : type === 'VEC3' ? 3 : 4), type };
      if (minmax) { a.min = minmax[0]; a.max = minmax[1]; }
      accessors.push(a);
      return accessors.length - 1;
    };
    const times = new Float32Array(n);
    for (let i = 0; i < n; i++) times[i] = i / data.fps;
    const tAcc = push(times, 'SCALAR', [[0], [times[n - 1]]]);
    const samplers = [], channels = [];
    const add = (node, path, f32, type) => { samplers.push({ input: tAcc, output: push(new Float32Array(f32), type), interpolation: 'LINEAR' }); channels.push({ sampler: samplers.length - 1, target: { node, path } }); };
    add(index.hips, 'translation', data.hips, 'VEC3');
    for (const b of used) add(index[b], 'rotation', data.rot[b], 'VEC4');
    for (const ex of exprList) {
      const vec = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) vec[i * 3] = Math.max(0, Math.min(1, ex.arr[i]));
      add(ex.nodeIdx, 'translation', vec, 'VEC3');
    }

    const vrmaExt = { specVersion: '1.0', humanoid: { humanBones } };
    if (exprList.length) vrmaExt.expressions = { preset: exprPreset };
    const json = {
      asset: { version: '2.0', generator: opts.generator || 'trainer-san motion import' },
      extensionsUsed: ['VRMC_vrm_animation'],
      extensions: { VRMC_vrm_animation: vrmaExt },
      scene: 0, scenes: [{ nodes: sceneNodes }], nodes,
      animations: [{ name: opts.name || 'motion', channels, samplers }],
      accessors, bufferViews: views, buffers: [{ byteLength: offset }],
    };
    return packGlb(json, parts, offset);
  }

  /** JSON とバイナリを .glb（ArrayBuffer）にまとめる */
  function packGlb(json, parts, binLength) {
    let js = utf8(JSON.stringify(json));
    const pad = (4 - (js.length % 4)) % 4;
    if (pad) { const t = new Uint8Array(js.length + pad); t.set(js); t.fill(0x20, js.length); js = t; }
    const total = 12 + 8 + js.length + 8 + binLength, out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
    dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
    let o = 20 + js.length;
    dv.setUint32(o, binLength, true); dv.setUint32(o + 4, 0x004e4942, true); o += 8;
    for (const p of parts) { out.set(p, o); o += p.byteLength; }
    return out.buffer;
  }
  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    return Uint8Array.from(Buffer.from(s, 'utf8'));
  }
  /** .glb の JSON 部分とバイナリ部分を取り出す（確認用） */
  function readGlb(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('glb ではありません');
    const jl = dv.getUint32(12, true);
    const text = typeof TextDecoder !== 'undefined' ? new TextDecoder().decode(u8.subarray(20, 20 + jl)) : Buffer.from(u8.subarray(20, 20 + jl)).toString('utf8');
    return { json: JSON.parse(text), bin: u8.subarray(20 + jl + 8) };
  }
  /** .vrma から動きのデータを読み戻す（build の逆。確認用。骨組みの向きがワールド軸にそろったファイルだけ） */
  function parse(buf) {
    const { json, bin } = readGlb(buf);
    const ext = json.extensions.VRMC_vrm_animation;
    const hb = ext.humanoid.humanBones, byNode = {};
    for (const k in hb) byNode[hb[k].node] = k;
    const exprByNode = {};
    const preset = ext.expressions && ext.expressions.preset;
    if (preset) for (const k in preset) if (preset[k] && preset[k].node != null) exprByNode[preset[k].node] = k;
    const anim = json.animations[0], acc = (i) => {
      const a = json.accessors[i], v = json.bufferViews[a.bufferView], w = a.type === 'SCALAR' ? 1 : a.type === 'VEC3' ? 3 : 4;
      return new Float32Array(bin.buffer.slice(bin.byteOffset + (v.byteOffset || 0), bin.byteOffset + (v.byteOffset || 0) + a.count * w * 4));
    };
    const out = { rot: {}, hips: null, expr: {}, times: null };
    for (const c of anim.channels) {
      const s = anim.samplers[c.sampler], b = byNode[c.target.node], ex = exprByNode[c.target.node];
      out.times = out.times || acc(s.input);
      if (c.target.path === 'translation') {
        if (b === 'hips') out.hips = acc(s.output);
        else if (ex) {
          const v = acc(s.output), n = v.length / 3, w = new Float32Array(n);
          for (let i = 0; i < n; i++) w[i] = v[i * 3];
          out.expr[ex] = w;
        }
      } else if (c.target.path === 'rotation' && b) {
        out.rot[b] = acc(s.output);
      }
    }
    out.frames = out.times.length; out.fps = out.frames > 1 ? (out.frames - 1) / out.times[out.frames - 1] : 30;
    return out;
  }

  TC.vrma = { SKELETON, BONES, HIPS_HEIGHT, EXPR_PRESETS, build, parse, readGlb, packGlb };
})(typeof window !== 'undefined' ? window : globalThis);
