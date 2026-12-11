/* トレーナーさん ui：ステージ（.glb）の読み込みと、床に落ちる影（three.js 側）
 * 何をどれだけ光らせるかの計算は core/stage.js。ここはそれを three.js の部品へ反映するだけ。
 * THREE とシーンは index.html から init() で受け取る（このファイルは file:// でも読めるよう、ふつうのスクリプトにしてある）。 */
(function () {
  'use strict';
  const UI = window.TrainerUI = window.TrainerUI || {};
  const TC = window.TrainerCore;

  let T = null, ctx = null;            // THREE と { scene, renderer, GLTFLoader, log }
  let root = null, info = null, director = null, palette = [], fx = [], gen = 0;
  let shadowLight = null, catcher = null, shadowOn = true, shadowUser = null;
  const OUT = {};                      // fxValue の結果の入れ物（毎フレーム作り直さない）
  let qA = null, cA = null, vA = null;

  function init(o) {
    T = o.THREE; ctx = o;
    qA = new T.Quaternion(); cA = new T.Color(); vA = new T.Vector3();
    director = TC.stage.createDirector(TC.stage.DEFAULT_INFO);
    // 影：影だけを作る専用の平行光（明るさ 0。キャラクターの色には影響しない）と、影だけを映す透明な床
    ctx.renderer.shadowMap.enabled = true;
    ctx.renderer.shadowMap.type = T.PCFShadowMap;
    shadowLight = new T.DirectionalLight(0xffffff, 0);
    shadowLight.castShadow = true;
    shadowLight.shadow.mapSize.set(2048, 2048);
    const c = shadowLight.shadow.camera;
    c.left = -2.8; c.right = 2.8; c.top = 2.8; c.bottom = -2.8; c.near = 0.5; c.far = 16;
    shadowLight.shadow.radius = 5; shadowLight.shadow.blurSamples = 16; shadowLight.shadow.bias = -0.0005;
    catcher = new T.Mesh(new T.PlaneGeometry(10, 10), new T.ShadowMaterial({ color: 0x000000, opacity: 0.3, transparent: true, depthWrite: false, fog: false }));
    catcher.rotation.x = -Math.PI / 2; catcher.position.y = 0.004;
    catcher.receiveShadow = true; catcher.renderOrder = -1;
    catcher.name = 'TrainerShadowCatcher';
    ctx.scene.add(shadowLight, shadowLight.target, catcher);
    applyShadow();
  }

  function applyShadow() {
    const dir = (info || TC.stage.DEFAULT_INFO).shadow_dir;
    vA.set(dir[0], dir[1], dir[2]).normalize().multiplyScalar(8);
    shadowLight.position.copy(vA); shadowLight.target.position.set(0, 0, 0);
    shadowLight.visible = shadowOn; catcher.visible = shadowOn;
    catcher.material.opacity = shadowUser != null ? shadowUser : (info || TC.stage.DEFAULT_INFO).shadow;
  }
  /** 本物の影を出す／出さない。opacity を数値で渡すとステージの指定より優先（null でステージの指定どおり） */
  function setShadow(on, opacity = null) { shadowOn = !!on; shadowUser = opacity; applyShadow(); }

  function disposeTree(obj) {
    obj.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) {
        if (!m) continue;
        for (const k of ['map', 'emissiveMap', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) m[k]?.dispose?.();
        m.dispose();
      }
    });
  }
  function clear() {
    gen++;
    if (root) { ctx.scene.remove(root); disposeTree(root); }
    root = null; info = null; fx = []; palette = [];
    director = TC.stage.createDirector(TC.stage.DEFAULT_INFO);
    applyShadow();
  }

  /** 材質の下ごしらえ：名前の印（add_ / nofog_）を反映し、テクスチャを斜めから見てもぼやけにくくする */
  function prepMaterial(m, aniso) {
    if (!m || m.userData.trainerPrepped) return;
    m.userData.trainerPrepped = true;
    const f = TC.stage.materialFlags(m.name);
    if (f.add) { m.blending = T.AdditiveBlending; m.transparent = true; m.depthWrite = false; }
    if (f.nofog) m.fog = false;
    for (const k of ['map', 'emissiveMap']) if (m[k]) { m[k].anisotropy = aniso; m[k].needsUpdate = true; }
  }

  /** ステージを読み込んで差し替える。成功すると情報（core の parseInfo の結果）を返す。読み込みが重なったら新しい方だけを生かす */
  async function load(url, label) {
    const my = ++gen;
    const ld = new ctx.GLTFLoader(ctx.manager);              // manager：ファイルの中の外部 URL を取りに行かないもの
    ld.setRequestHeader({ 'Cache-Control': 'max-age=0' });  // 作り直した .glb が、すぐ反映されるように毎回確かめる
    const gltf = await ld.loadAsync(url);
    if (my !== gen) { disposeTree(gltf.scene); return null; }
    if (root) { ctx.scene.remove(root); disposeTree(root); }
    root = gltf.scene; root.name = 'TrainerStage';
    // ステージ全体の情報：シーンの extras。無ければ、最初に見つかったノードの extras
    let ex = root.userData;
    if (!ex || !ex.trainer_stage) root.traverse((o) => { if ((!ex || !ex.trainer_stage) && o.userData && o.userData.trainer_stage) ex = o.userData; });
    info = TC.stage.parseInfo(ex);
    for (const w of info.warnings) ctx.log?.(`⚠ ステージ ${label}: ${w}`, 'w');
    palette = info.palette.map((h) => new T.Color(h));
    director = TC.stage.createDirector(info);

    const aniso = Math.min(8, ctx.renderer.capabilities.getMaxAnisotropy());
    const fxNodes = new Map(), lights = [];
    let meshes = 0, tris = 0;
    root.traverse((o) => {
      if (o.isLight) lights.push(o);
      if (o.isMesh) {
        meshes++; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
        o.castShadow = false; o.receiveShadow = false;
        for (const m of (Array.isArray(o.material) ? o.material : [o.material])) prepMaterial(m, aniso);
      }
      // 演出の印を読むのは glTF の「ノード」だけ（1つのノードに材質が複数あると、three.js は材質ごとの子メッシュを同じような名前で作るため）
      const as = gltf.parser.associations.get(o);
      const spec = as && as.nodes !== undefined ? TC.stage.parseFx(o.userData.name || o.name, o.userData) : null;
      if (spec) fxNodes.set(o, spec);
    });
    // ファイルに入っている照明は使わない（キャラクターの色や影が、ステージごとに変わってしまうため）
    for (const l of lights) { if (l.parent) l.parent.remove(l); l.dispose?.(); }
    if (lights.length) ctx.log?.(`ステージ ${label}: ファイルの中の照明 ${lights.length} 個は使いません（明るさは頂点の色やテクスチャで付けてください）`);
    fx = [];
    for (const [o, spec] of fxNodes) {
      const f = { o, spec, mats: [], q0: o.quaternion.clone(), s0: o.scale.clone(), p0: o.position.clone(),
        swayAxis: spec.sway ? new T.Vector3(...spec.sway.axis) : null, spinAxis: spec.spin ? new T.Vector3(...spec.spin.axis) : null };
      if (spec.glow || spec.tint) {
        // この部品の下のメッシュの材質を写しに替える（同じ材質を使うほかの部品まで光らないように）。入れ子の演出部品は、その部品自身に任せる
        const visit = (c) => {
          if (c !== o && fxNodes.has(c) && (fxNodes.get(c).glow || fxNodes.get(c).tint)) return;
          if (c.isMesh) {
            const one = (m) => {
              const k = m.clone(); k.userData = { ...m.userData };
              const emis = k.emissive && (k.emissive.r + k.emissive.g + k.emissive.b) > 0 && !k.isMeshBasicMaterial;
              f.mats.push(emis ? { m: k, emis: k.emissiveIntensity ?? 1, base: k.emissive.clone() } : { m: k, emis: 0, base: (k.color || new T.Color(1, 1, 1)).clone() });
              return k;
            };
            c.material = Array.isArray(c.material) ? c.material.map(one) : one(c.material);
          }
          for (const ch of c.children) visit(ch);
        };
        visit(o);
      }
      fx.push(f);
    }
    // 半透明の部品は、影やキャラクターの半透明部分より先に描く
    root.traverse((o) => { if (o.isMesh) { const ms = Array.isArray(o.material) ? o.material : [o.material]; if (ms.some((m) => m && m.transparent)) o.renderOrder = -2; } });
    ctx.scene.add(root);
    applyShadow();
    info.stats = { meshes, triangles: Math.round(tris), fx: fx.length };
    return info;
  }

  /** 毎フレーム：演出を進めて部品に反映する。戻り値はキャラクターを照らす光の倍率（ふつうは 1） */
  function update(dt, inp) {
    if (!director) return 1;
    const st = director.update(dt, inp);
    if (!root) return 1;
    const level = inp && typeof inp.level === 'number' ? inp.level : 1;
    for (const f of fx) {
      const v = TC.stage.fxValue(f.spec, st, level, palette.length, OUT), s = f.spec;
      if (f.mats.length) {
        if (v.tintA >= 0) cA.copy(palette[v.tintA]).lerp(palette[v.tintB], v.tintK);
        for (const x of f.mats) {
          if (x.emis) {
            x.m.emissiveIntensity = x.emis * v.gain;
            if (v.tintA >= 0) x.m.emissive.copy(cA);
          } else if (x.m.color) {
            x.m.color.copy(x.base).multiplyScalar(v.gain);
            if (v.tintA >= 0) x.m.color.multiply(cA);
          }
        }
      }
      if (s.sway || s.spin) {
        f.o.quaternion.copy(f.q0);
        if (s.spin) f.o.quaternion.multiply(qA.setFromAxisAngle(f.spinAxis, v.spinDeg * Math.PI / 180));
        if (s.sway) f.o.quaternion.multiply(qA.setFromAxisAngle(f.swayAxis, v.swayDeg * Math.PI / 180));
      }
      if (s.bounce) f.o.scale.set(f.s0.x * v.scale[0], f.s0.y * v.scale[1], f.s0.z * v.scale[2]);
      if (s.drift) f.o.position.set(f.p0.x + v.drift[0], f.p0.y + v.drift[1], f.p0.z + v.drift[2]);
    }
    return st.keyGain;
  }

  UI.stage = {
    init, load, clear, update, setShadow,
    event: (kind) => director && director.event(kind),
    info: () => info,
    state: () => director && director.state,
    root: () => root,
  };
})();
