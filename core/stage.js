/* トレーナーさん core：ステージの情報と、拍に合わせた演出の計算
 * エンジン非依存（DOM・three.js・Web Audio を使わない）。Unity へは C# でそのまま書き直せる。
 *
 * ステージのファイルは glTF 2.0（.glb）。約束ごとは docs/SPEC.md の「ステージ」を参照。
 *   ・シーンの extras.trainer_stage … ステージ全体の情報（背景色・色の組・影の濃さ など）
 *   ・ノード名が fx_ で始まる        … 演出つきの部品（fx_beat / fx_bar / fx_flash / fx_tint / fx_sway / fx_spin / fx_bounce / fx_drift）
 *   ・ノードの extras.trainer_fx      … 演出の細かい値（省略可）
 * ここでは「いま各部品をどれだけ光らせ・回し・動かすか」を数値で返すだけで、実際に絵へ反映するのは描画側（ui/stage.js）。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(isNum);
  const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const mod = (a, n) => ((a % n) + n) % n;
  const smooth = (x) => x * x * (3 - 2 * x);

  /** 省略時の値 */
  const DEFAULT_INFO = {
    name: '',
    background: null,                                  // 背景色（null ならアプリの設定の色）
    palette: ['#ff6f91', '#3aa0ff', '#ffd166', '#7ae582'],   // 色が変わる部品（fx_tint）が順に使う色
    key_beat: 0,                                       // キャラクターを照らす光を、拍でどれだけ明るくするか（0〜0.3。0.05 で 5%）
    shadow: 0.3,                                       // 床に落ちる影の濃さ（0〜1）
    shadow_dir: [0.28, 1, 0.44],                       // 影を作る光の来る向き（原点から見た光の方向。y は正）
    fog: null,                                         // { color, near, far }：遠くをかすませる
    hud: 'light',                                      // 画面の文字の色合わせ：明るいステージは 'light'、暗いステージは 'dark'
  };
  /** 場面ごとの盛り上がり（0〜1）。拍で光る強さにかかる */
  const MODE_ENERGY = { idle: 0.25, intro: 0.5, leadin: 0.75, exercise: 1, rest: 0.4, finish: 0.6, fistbump: 0.8, done: 1 };
  const MIN_PULSE = 0.4;        // 光の明滅はこれより速くしない（秒）。速い曲では1拍おきにする（1秒に3回を超える点滅を避ける）
  const FREE_PULSE = 0.6;       // 拍が無いとき（待機中）の、ゆれの速さの基準（秒）
  const IDLE_COLOR_SECONDS = 8; // 拍が無いとき、色が1つ進むまでの秒数
  const COLOR_PULSES = 8;       // 拍があるとき、色が1つ進むまでの拍数（2 小節）
  const FX_WORDS = ['beat', 'bar', 'flash', 'tint', 'sway', 'spin', 'bounce', 'drift'];

  /** シーンの extras からステージの情報を取り出す。おかしな値は既定値にして warnings に書く */
  function parseInfo(extras) {
    const src = isObj(extras) && isObj(extras.trainer_stage) ? extras.trainer_stage : {};
    const o = JSON.parse(JSON.stringify(DEFAULT_INFO));
    const warnings = [];
    const bad = (k, why) => warnings.push(`trainer_stage.${k}: ${why}`);
    if ('name' in src) { if (typeof src.name === 'string') o.name = src.name; else bad('name', '文字列にしてください'); }
    if ('background' in src && src.background !== null) { if (isHex(src.background)) o.background = src.background; else bad('background', '"#rrggbb" の形にしてください'); }
    if ('palette' in src) {
      if (Array.isArray(src.palette) && src.palette.length && src.palette.every(isHex)) o.palette = src.palette.slice(0, 16);
      else bad('palette', '"#rrggbb" の配列（1色以上）にしてください');
    }
    if ('key_beat' in src) { if (isNum(src.key_beat) && src.key_beat >= 0) o.key_beat = Math.min(0.3, src.key_beat); else bad('key_beat', '0〜0.3 の数値にしてください'); }
    if ('shadow' in src) { if (isNum(src.shadow) && src.shadow >= 0 && src.shadow <= 1) o.shadow = src.shadow; else bad('shadow', '0〜1 の数値にしてください'); }
    if ('shadow_dir' in src) { if (isVec3(src.shadow_dir) && src.shadow_dir[1] > 0.05) o.shadow_dir = src.shadow_dir.slice(); else bad('shadow_dir', '[x, y, z]（y は正）にしてください'); }
    if ('fog' in src && src.fog !== null) {
      const f = src.fog;
      if (isObj(f) && isHex(f.color) && isNum(f.near) && isNum(f.far) && f.near >= 0 && f.far > f.near) o.fog = { color: f.color, near: f.near, far: f.far };
      else bad('fog', '{ "color": "#rrggbb", "near": 数値, "far": 数値 } にしてください');
    }
    if ('hud' in src) { if (src.hud === 'light' || src.hud === 'dark') o.hud = src.hud; else bad('hud', '"light" か "dark" にしてください'); }
    o.warnings = warnings;
    return o;
  }

  const num = (v, d, lo, hi) => (isNum(v) ? clamp(v, lo, hi) : d);
  const int = (v, d, lo, hi) => (isNum(v) ? clamp(Math.round(v), lo, hi) : d);
  const vec = (v, d) => (isVec3(v) ? v.slice() : d.slice());
  function unit(v, d) {
    const a = vec(v, d), l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-6 ? [a[0] / l, a[1] / l, a[2] / l] : d.slice();
  }
  function normGlow(g, on) {
    g = isObj(g) ? g : {};
    on = ['beat', 'bar', 'flash', 'none'].includes(g.on) ? g.on : on;
    const d = { beat: [0.55, 0.6], bar: [0.5, 0.7], flash: [0.15, 1], none: [1, 0] }[on];
    return {
      on, base: num(g.base, d[0], 0, 8), amp: num(g.amp, d[1], 0, 8),
      gate: num(g.gate, 0, 0, 0.95),              // これより弱いときは光らせない（レベルメーターの上の段など）
      rand: int(g.rand, 0, 0, 1e6),               // 0 以外なら、拍ごとに強さをばらつかせる（値は乱数の種）
      every: int(g.every, 1, 1, 64), offset: int(g.offset, 0, -64, 64),   // every 拍に1回、offset 拍目に光る
      flash: num(g.flash, on === 'flash' ? 0 : 0.4, 0, 8),                // PERFECT などの瞬間に足す明るさ
    };
  }

  /** ノード名と extras から、その部品の演出を決める。演出が無ければ null */
  function parseFx(name, extras) {
    const ex = isObj(extras) && isObj(extras.trainer_fx) ? extras.trainer_fx : null;
    const n = String(name || '').toLowerCase();
    const words = /^fx[_-]/.test(n) ? n.slice(3).split(/[^a-z]+/).filter((w) => FX_WORDS.includes(w)) : [];
    if (!ex && !words.length) return null;
    const has = (w) => words.includes(w);
    const fx = { glow: null, tint: null, sway: null, spin: null, bounce: null, drift: null };
    const on = has('beat') ? 'beat' : has('bar') ? 'bar' : has('flash') ? 'flash' : null;
    if (on || (ex && isObj(ex.glow))) fx.glow = normGlow(ex && ex.glow, on || 'none');
    const t = ex ? ex.tint : undefined;
    if (has('tint') || t === true || isNum(t) || isObj(t)) fx.tint = { offset: int(isNum(t) ? t : isObj(t) ? t.offset : 0, 0, -64, 64) };
    if (has('sway') || (ex && isObj(ex.sway))) {
      const s = (ex && isObj(ex.sway) && ex.sway) || {};
      fx.sway = { axis: unit(s.axis, [0, 0, 1]), deg: num(s.deg, 14, -180, 180), beats: num(s.beats, 8, 0.25, 256), phase: num(s.phase, 0, -64, 64) };
    }
    if (has('spin') || (ex && isObj(ex.spin))) {
      const s = (ex && isObj(ex.spin) && ex.spin) || {};
      fx.spin = { axis: unit(s.axis, [0, 1, 0]), dps: num(s.dps, 20, -720, 720) };
    }
    if (has('bounce') || (ex && isObj(ex.bounce))) {
      const s = (ex && isObj(ex.bounce) && ex.bounce) || {};
      fx.bounce = { amp: num(s.amp, 0.05, 0, 8), axis: vec(s.axis, [1, 1, 1]), every: int(s.every, 1, 1, 64), offset: int(s.offset, 0, -64, 64), rand: int(s.rand, 0, 0, 1e6) };
    }
    if (has('drift') || (ex && isObj(ex.drift))) {
      const s = (ex && isObj(ex.drift) && ex.drift) || {};
      fx.drift = { vec: vec(s.vec, [1, 0, 0]), period: num(s.period, 60, 1, 3600), phase: num(s.phase, 0, -64, 64) };
    }
    return Object.values(fx).some(Boolean) ? fx : null;
  }

  /** 種と拍の番号から 0〜1 の決まった乱数を作る（同じ入力なら同じ値。C# でも同じ式で同じ結果になる） */
  function hash01(a, b) {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  /** 拍の明滅の間隔：速すぎる曲では2拍・4拍おきにする */
  function pulseSeconds(beat) {
    let p = beat > 0 ? beat : FREE_PULSE;
    while (p < MIN_PULSE) p *= 2;
    return p;
  }
  /** 拍の瞬間に 1、そのあと次の拍までになめらかに 0 へ（frac：拍の中での位置 0〜1） */
  function pulseEnv(frac, power = 3, attack = 0.04) {
    const a = attack;                     // 立ち上がり（一瞬で最大にせず、ほんの少しだけなめらかに）
    return frac < a ? frac / a : Math.pow((1 - frac) / (1 - a), power);
  }

  /** 演出の進行役。毎フレーム update を呼ぶと、その時点の状態（拍の強さ・色の位置など）を返す */
  function createDirector(info) {
    info = info || DEFAULT_INFO;
    const st = {
      time: 0,            // 演出用の時計（秒。一時停止中と、演出の強さ 0 のときは止まる）
      pos: 0,             // ゆれの位相（拍の数。テンポに合わせて進む）
      hasGrid: false, pulse: FREE_PULSE,
      beatIdx: 0,         // 何拍目か（整数。基準より前は負）
      beatEnv: 0, barEnv: 0,     // 拍・小節（4拍）の瞬間に 1、そのあと 0 へ
      flash: 0, flashEnv: 0,     // PERFECT などの瞬間の光
      energy: MODE_ENERGY.idle,  // 場面の盛り上がり
      colorPos: 0,        // 色の位置（整数部＝色の番号、小数部＝次の色への混ざり具合）
      keyGain: 1,         // キャラクターを照らす光の倍率
    };
    let colorBase = 0, gridKey = '', idleBase = 0, idleT = 0;
    const eased = (x, from) => smooth(clamp((x - from) / (1 - from), 0, 1));
    function update(dt, inp) {
      inp = inp || {};
      const level = clamp(isNum(inp.level) ? inp.level : 1, 0, 1), g = inp.grid;
      const moving = !inp.paused && level > 0;
      dt = isNum(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;
      const target = MODE_ENERGY[inp.mode] != null ? MODE_ENERGY[inp.mode] : MODE_ENERGY.idle;
      st.energy += (target - st.energy) * Math.min(1, dt * 3);
      if (g && isNum(g.origin) && isNum(g.beat) && g.beat > 0 && isNum(inp.now)) {
        const pulse = pulseSeconds(g.beat), x = (inp.now - g.origin) / pulse, idx = Math.floor(x), frac = x - idx;
        const xb = x / 4, bars = Math.floor(xb), fb = xb - bars;
        const xc = x / COLOR_PULSES, blocks = Math.floor(xc), fc = xc - blocks;
        const key = `${g.origin.toFixed(3)}|${pulse.toFixed(4)}`;
        const mixIn = smooth(Math.min(1, fc / 0.1));                             // 色は 2 小節（8 拍）ごと。その頭の 1 割で次の色へ移る
        if (key !== gridKey) { gridKey = key; colorBase = Math.round(st.colorPos) - (blocks - 1 + Math.round(mixIn)); }     // 拍の基準が変わったら、色が飛ばないようにつなぐ
        st.hasGrid = true; st.pulse = pulse; st.beatIdx = idx;
        st.beatEnv = pulseEnv(frac, 3); st.barEnv = pulseEnv(fb, 2, 0.01);        // 立ち上がりの時間は拍も小節も同じ（拍の 4%）
        st.colorPos = colorBase + blocks - 1 + mixIn;
      } else {
        if (st.hasGrid || gridKey !== 'idle') { gridKey = 'idle'; idleBase = Math.round(st.colorPos); idleT = 0; }
        st.hasGrid = false; st.pulse = FREE_PULSE; st.beatEnv = 0; st.barEnv = 0;
        if (moving) idleT += dt / IDLE_COLOR_SECONDS;                            // 拍が無いときは、しばらく同じ色でいて、ゆっくり次の色へ移る
        st.colorPos = idleBase + Math.floor(idleT) + eased(idleT - Math.floor(idleT), 0.75);
      }
      if (moving) { st.time += dt; st.pos += dt / st.pulse; }
      if (!inp.paused) st.flash = Math.max(0, st.flash - dt / 0.5);
      st.flashEnv = st.flash * st.flash;
      st.keyGain = 1 + level * info.key_beat * (st.energy * st.beatEnv + 1.5 * st.flashEnv);
      return st;
    }
    /** できごとを知らせる：'perfect' | 'good' | 'combo' | 'bump' | 'clear' | 'finish' */
    function event(kind) {
      const s = { perfect: 1, good: 0.55, combo: 1, bump: 1, clear: 0.8, finish: 1 }[kind];
      if (s == null) return;
      st.flash = Math.max(st.flash, s);
      if (kind === 'combo' || kind === 'bump' || kind === 'finish') { colorBase += 1; idleBase += 1; st.colorPos += 1; }     // 色を1つ進める
    }
    return { state: st, update, event };
  }

  /** 拍で動く量（0〜1）を、部品ごとの条件（every / offset / rand / gate）で絞る */
  function gatedEnv(g, st, onBar) {
    if (!st.hasGrid) return 0;
    const idx = onBar ? Math.floor(st.beatIdx / 4) : st.beatIdx;
    if (g.every > 1 && mod(idx - g.offset, g.every) !== 0) return 0;
    let env = (onBar ? st.barEnv : st.beatEnv) * st.energy;
    if (g.rand) env *= 0.35 + 0.65 * hash01(g.rand, idx);
    return env;
  }
  /** 部品1つ分の演出の値。out に書いて返す
   *  gain：明るさの倍率　tintA / tintB / tintK：色の組の何番と何番をどれだけ混ぜるか（色を変えない部品は tintA = -1）
   *  swayDeg / spinDeg：ゆれ・回転の角度（度。軸は部品ごとの sway.axis / spin.axis）　scale：[x, y, z] の倍率　drift：[x, y, z] の移動量 */
  function fxValue(fx, st, level, paletteSize, out) {
    out = out || {};
    level = clamp(isNum(level) ? level : 1, 0, 1);
    const g = fx.glow;
    if (g) {
      let env = g.on === 'flash' ? st.flashEnv : g.on === 'none' ? 0 : gatedEnv(g, st, g.on === 'bar');
      if (g.gate > 0) env = clamp((env - g.gate) / (1 - g.gate), 0, 1);
      out.gain = g.base + level * (g.amp * env + (g.on === 'flash' ? 0 : g.flash * st.flashEnv));
    } else out.gain = 1;
    if (fx.tint && paletteSize > 0) {
      const p = st.colorPos + fx.tint.offset, i = Math.floor(p);
      out.tintA = mod(i, paletteSize); out.tintB = mod(i + 1, paletteSize); out.tintK = p - i;
    } else { out.tintA = -1; out.tintB = -1; out.tintK = 0; }
    out.swayDeg = fx.sway ? fx.sway.deg * level * Math.sin(2 * Math.PI * (st.pos / fx.sway.beats + fx.sway.phase)) : 0;
    out.spinDeg = fx.spin ? (fx.spin.dps * st.time) % 360 : 0;
    const sc = out.scale || (out.scale = [1, 1, 1]), dr = out.drift || (out.drift = [0, 0, 0]);
    if (fx.bounce) {
      const k = fx.bounce.amp * level * gatedEnv(fx.bounce, st, false);
      sc[0] = 1 + k * fx.bounce.axis[0]; sc[1] = 1 + k * fx.bounce.axis[1]; sc[2] = 1 + k * fx.bounce.axis[2];
    } else { sc[0] = 1; sc[1] = 1; sc[2] = 1; }
    if (fx.drift) {
      const k = 0.5 * Math.sin(2 * Math.PI * (st.time / fx.drift.period + fx.drift.phase));
      dr[0] = fx.drift.vec[0] * k; dr[1] = fx.drift.vec[1] * k; dr[2] = fx.drift.vec[2] * k;
    } else { dr[0] = 0; dr[1] = 0; dr[2] = 0; }
    return out;
  }

  /** どのステージを使うか：準備欄の選択（'auto' / 'none' / パス）→ メニューの指定 → 既定、の順。使わないなら null */
  function resolve(selected, menuStage, fallback) {
    const pick = (v) => (typeof v === 'string' && v && v !== 'auto' ? v : null);
    const s = pick(selected) || pick(menuStage) || pick(fallback);
    return !s || s === 'none' ? null : s;
  }

  /** 材質名の先頭の印を読む：add_（加算合成）・nofog_（かすみをかけない）。重ねて書ける（add_nofog_〜） */
  function materialFlags(name) {
    const f = { add: false, nofog: false };
    const parts = String(name || '').toLowerCase().split(/[_-]/);
    for (const p of parts) { if (p === 'add') f.add = true; else if (p === 'nofog') f.nofog = true; else break; }
    return f;
  }

  TC.stage = { DEFAULT_INFO, MODE_ENERGY, MIN_PULSE, FX_WORDS, parseInfo, parseFx, createDirector, fxValue, pulseSeconds, pulseEnv, hash01, resolve, materialFlags };
})(typeof window !== 'undefined' ? window : globalThis);
