#!/usr/bin/env node
'use strict';
/**
 * Sendagaya_Shino_spats.vrm（CC0）にマテリアル情報を埋め込むスクリプト（依存なし・Node.js 標準モジュールのみ）。
 * 1. 全 17 マテリアルへ部位別の extras.lilToon 設定（3段影・リム・輪郭線色）を追加
 * 2. MToon 標準パラメータ（服・靴・リボンの影色修正、上品なリムライト）を調整
 * 3. 自作 64x64 MatCap テクスチャ（髪ツヤ／靴・リボン艶）を GLB へ埋め込み _SphereAdd に紐付け
 *
 * 使い方: node tools/models/enhance_shino.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '../..');
const VRM_PATH = path.join(ROOT, 'assets/models/Sendagaya_Shino_spats.vrm');

/* ---------- 最小 PNG エンコーダ（RGB 8bit、外部依存なし） ---------- */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePngRgb(w, h, rgbBytes) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0; // filter None
    rgbBytes.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 髪用 MatCap（上部やや右寄りの柔らかい天使の輪＋微シアン光沢。加算 _SphereAdd 前提で暗めベース） */
function makeHairMatcapPng(size = 64) {
  const buf = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size * 2 - 1;
      const ny = 1 - (y + 0.5) / size * 2; // +Y が上
      const r2 = nx * nx + ny * ny;
      let v = 0, rim = 0;
      if (r2 <= 1.0) {
        // 控えめで上品な天使の輪（VRoid 元の髪ハイライトと喧嘩しない強さ）
        const band = Math.exp(-Math.pow((ny - 0.42) / 0.16, 2)) * Math.exp(-Math.pow((nx - 0.08) / 0.62, 2));
        const edge = Math.pow(Math.min(1, r2), 2.8) * Math.max(0, ny * 0.6 + 0.4);
        v = band * 0.10 + edge * 0.04;
        rim = edge * 0.03;
      }
      const idx = (y * size + x) * 3;
      buf[idx] = Math.min(255, Math.round((v * 0.86 + rim * 0.70) * 255));
      buf[idx + 1] = Math.min(255, Math.round((v * 0.94 + rim * 0.92) * 255));
      buf[idx + 2] = Math.min(255, Math.round((v * 1.00 + rim * 1.00) * 255));
    }
  }
  return encodePngRgb(size, size, buf);
}

/** 制服サージ／ギャバジン用の細かい斜め綾織り（45° Twill）ノーマルマップ（256x256・シームレス） */
function makeTwillNormalPng(size = 256) {
  const buf = Buffer.alloc(size * size * 3);
  const freq = 32; // 256px あたり 32 本の細かい斜め畝（遠目では上品な織り感、近距離で綾織りが見える）
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      // 45° 斜めの綾織り（2/2 サージ風）＋ごく微細な横糸の揺らぎ
      const phase = (u + v) * freq * Math.PI * 2;
      const weft = Math.sin(u * freq * 2 * Math.PI * 2) * 0.18;
      const d = Math.cos(phase) * 0.24 + weft * 0.06; // 勾配（控えめにしてノイズ化を防ぐ）
      const nx = Math.max(-0.35, Math.min(0.35, d * 0.707));
      const ny = Math.max(-0.35, Math.min(0.35, d * 0.707));
      const nz = Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny));
      const idx = (y * size + x) * 3;
      buf[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      buf[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      buf[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    }
  }
  return encodePngRgb(size, size, buf);
}

/** 制服スカート・ベスト用の高級感ある布 Sheen＋プリーツ微光沢 MatCap（64x64） */
function makeClothSheenMatcapPng(size = 64) {
  const buf = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size * 2 - 1;
      const ny = 1 - (y + 0.5) / size * 2;
      const r2 = nx * nx + ny * ny;
      let v = 0;
      if (r2 <= 1.0) {
        // 細かいサージ生地の控えめな縁 Sheen のみ（プラスチック・金属のようなテカリは出さない）
        const sheen = Math.pow(Math.min(1, r2), 2.6) * 0.10;
        const soft = Math.exp(-((nx - 0.12) ** 2 + (ny - 0.40) ** 2) / 0.35) * 0.05;
        v = sheen + soft;
      }
      const idx = (y * size + x) * 3;
      buf[idx] = Math.min(255, Math.round(v * 0.88 * 255));
      buf[idx + 1] = Math.min(255, Math.round(v * 0.92 * 255));
      buf[idx + 2] = Math.min(255, Math.round(v * 1.00 * 255));
    }
  }
  return encodePngRgb(size, size, buf);
}

/** 靴・リボン用 MatCap（ローファーの革ツヤ・リボンの上品なサテン光沢） */
function makeGlossMatcapPng(size = 64) {
  const buf = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size * 2 - 1;
      const ny = 1 - (y + 0.5) / size * 2;
      const r2 = nx * nx + ny * ny;
      let v = 0;
      if (r2 <= 1.0) {
        const spot = Math.exp(-((nx - 0.24) ** 2 + (ny - 0.48) ** 2) / 0.09);
        const soft = Math.exp(-((nx - 0.10) ** 2 + (ny - 0.30) ** 2) / 0.38);
        const edge = Math.pow(Math.min(1, r2), 3.0) * 0.14;
        v = spot * 0.20 + soft * 0.05 + edge * 0.7;
      }
      const idx = (y * size + x) * 3;
      buf[idx] = Math.min(255, Math.round(v * 0.96 * 255));
      buf[idx + 1] = Math.min(255, Math.round(v * 0.98 * 255));
      buf[idx + 2] = Math.min(255, Math.round(v * 1.00 * 255));
    }
  }
  return encodePngRgb(size, size, buf);
}

/* ---------- 部位ごとのマテリアルプリセット ---------- */
function presetFor(name) {
  const n = (name || '').toLowerCase();
  if (/eyehighlight|eyewhite|eyeextra/.test(n)) {
    return {
      lil: {
        shadowColor: [0.97, 0.97, 1.0], shadowBorder: 0.20, shadowBlur: 0.25,
        shadow2ndColor: [0.93, 0.93, 0.98], shadow2ndBorder: 0.05, shadow2ndBlur: 0.25,
        useRim: false, rimColor: [0, 0, 0, 0], rimBorder: 0.9, rimBlur: 0.2, rimFresnelPower: 2,
        outlineColor: [0.5, 0.5, 0.55], outlineWidth: 0.0,
      },
      mtoon: { shade: [0.97, 0.97, 1.0, 1], rim: [0, 0, 0, 1], rimPow: 2 },
    };
  }
  if (/eyeiris/.test(n)) {
    return {
      lil: {
        shadowColor: [0.94, 0.93, 0.98], shadowBorder: 0.30, shadowBlur: 0.20,
        shadow2ndColor: [0.86, 0.85, 0.94], shadow2ndBorder: 0.10, shadow2ndBlur: 0.20,
        useRim: false, rimColor: [0, 0, 0, 0], rimBorder: 0.9, rimBlur: 0.2, rimFresnelPower: 2,
        outlineColor: [0.35, 0.32, 0.40], outlineWidth: 0.0,
      },
      mtoon: { shade: [0.94, 0.93, 0.98, 1], rim: [0, 0, 0, 1], rimPow: 2 },
    };
  }
  if (/eyeline|eyelash|brow|mouth/.test(n)) {
    return {
      lil: {
        shadowColor: [0.92, 0.84, 0.86], shadowBorder: 0.35, shadowBlur: 0.15,
        shadow2ndColor: [0.82, 0.72, 0.76], shadow2ndBorder: 0.12, shadow2ndBlur: 0.15,
        useRim: false, rimColor: [0, 0, 0, 0], rimBorder: 0.9, rimBlur: 0.2, rimFresnelPower: 2,
        outlineColor: [0.32, 0.24, 0.24], outlineWidth: 0.0,
      },
      mtoon: null, // 元の設定を維持
    };
  }
  if (/face_00_skin/.test(n)) {
    return {
      lil: {
        shadowColor: [0.96, 0.84, 0.85], shadowBorder: 0.42, shadowBlur: 0.18,
        shadow2ndColor: [0.89, 0.73, 0.77], shadow2ndBorder: 0.14, shadow2ndBlur: 0.18,
        useRim: true, rimColor: [1.0, 0.94, 0.92, 0.22], rimBorder: 0.72, rimBlur: 0.35, rimFresnelPower: 3.0,
        outlineColor: [0.58, 0.40, 0.38], outlineWidth: 0.045,
      },
      mtoon: { shade: [0.98, 0.87, 0.88, 1], rim: [0.16, 0.14, 0.14, 1], rimPow: 3.2 },
    };
  }
  if (/body_00_skin/.test(n)) {
    return {
      lil: {
        shadowColor: [0.94, 0.80, 0.82], shadowBorder: 0.46, shadowBlur: 0.12,
        shadow2ndColor: [0.84, 0.66, 0.71], shadow2ndBorder: 0.16, shadow2ndBlur: 0.14,
        useRim: true, rimColor: [1.0, 0.93, 0.91, 0.30], rimBorder: 0.68, rimBlur: 0.30, rimFresnelPower: 2.8,
        outlineColor: [0.56, 0.38, 0.38], outlineWidth: 0.055,
      },
      mtoon: { shade: [0.95, 0.82, 0.84, 1], rim: [0.22, 0.19, 0.19, 1], rimPow: 3.0 },
    };
  }
  if (/hair/.test(n)) {
    return {
      lil: {
        shadowColor: [0.74, 0.76, 0.88], shadowBorder: 0.46, shadowBlur: 0.10,
        shadow2ndColor: [0.54, 0.56, 0.72], shadow2ndBorder: 0.18, shadow2ndBlur: 0.12,
        useRim: true, rimColor: [0.76, 0.88, 1.0, 0.42], rimBorder: 0.68, rimBlur: 0.28, rimFresnelPower: 2.8,
        outlineColor: [0.18, 0.18, 0.28], outlineWidth: 0.06,
      },
      // 髪は均一な MatCap を乗せると一枚板の金属っぽくなるため MatCap なし（元の描き込みハイライト＋控えめリムのみ）
      mtoon: { shade: [0.52, 0.54, 0.72, 1], rim: [0.20, 0.26, 0.36, 1], rimPow: 3.2 },
    };
  }
  if (/accessoryneck/.test(n)) {
    // 水色リボン
    return {
      lil: {
        shadowColor: [0.68, 0.82, 0.94], shadowBorder: 0.46, shadowBlur: 0.10,
        shadow2ndColor: [0.48, 0.66, 0.84], shadow2ndBorder: 0.16, shadow2ndBlur: 0.12,
        useRim: true, rimColor: [0.85, 0.96, 1.0, 0.55], rimBorder: 0.65, rimBlur: 0.26, rimFresnelPower: 2.4,
        outlineColor: [0.22, 0.36, 0.48], outlineWidth: 0.055,
      },
      mtoon: { shade: [0.66, 0.80, 0.94, 1], rim: [0.35, 0.48, 0.56, 1], rimPow: 2.6, matcap: 'gloss' },
    };
  }
  if (/shoes/.test(n)) {
    // ローファー靴
    return {
      lil: {
        shadowColor: [0.72, 0.66, 0.70], shadowBorder: 0.46, shadowBlur: 0.10,
        shadow2ndColor: [0.50, 0.44, 0.50], shadow2ndBorder: 0.16, shadow2ndBlur: 0.12,
        useRim: true, rimColor: [0.90, 0.92, 0.98, 0.55], rimBorder: 0.64, rimBlur: 0.24, rimFresnelPower: 2.4,
        outlineColor: [0.20, 0.16, 0.18], outlineWidth: 0.06,
      },
      mtoon: { shade: [0.68, 0.62, 0.66, 1], rim: [0.34, 0.34, 0.40, 1], rimPow: 2.4, matcap: 'gloss' },
    };
  }
  // トップス（ニットベスト・シャツ：マットに維持）とボトムス（プリーツスカート：サージ綾織り＋高級布 Sheen）
  const isSkirt = /bottoms|skirt/.test(n);
  return {
    lil: {
      shadowColor: isSkirt ? [0.74, 0.77, 0.88] : [0.78, 0.80, 0.89], shadowBorder: 0.46, shadowBlur: isSkirt ? 0.08 : 0.09,
      shadow2ndColor: isSkirt ? [0.52, 0.56, 0.72] : [0.58, 0.60, 0.74], shadow2ndBorder: isSkirt ? 0.18 : 0.16, shadow2ndBlur: isSkirt ? 0.10 : 0.11,
      useRim: true, rimColor: [0.84, 0.91, 1.0, isSkirt ? 0.56 : 0.46], rimBorder: isSkirt ? 0.64 : 0.66, rimBlur: isSkirt ? 0.25 : 0.26, rimFresnelPower: isSkirt ? 2.4 : 2.6,
      outlineColor: isSkirt ? [0.20, 0.22, 0.32] : [0.24, 0.25, 0.34], outlineWidth: isSkirt ? 0.055 : 0.06,
    },
    mtoon: isSkirt
      ? { shade: [0.68, 0.72, 0.86, 1], rim: [0.22, 0.28, 0.40, 1], rimPow: 2.8, matcap: 'cloth' }
      : { shade: [0.76, 0.78, 0.88, 1], rim: [0.28, 0.33, 0.42, 1], rimPow: 2.8 },
  };
}

/* ---------- GLB 読み書き ---------- */
const raw = fs.readFileSync(VRM_PATH);
if (raw.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a GLB file');
const jsonLen = raw.readUInt32LE(12);
const json = JSON.parse(raw.subarray(20, 20 + jsonLen).toString('utf8'));
const binChunkStart = 20 + jsonLen;
const binLen = raw.readUInt32LE(binChunkStart);
let bin = Buffer.from(raw.subarray(binChunkStart + 8, binChunkStart + 8 + binLen));

function appendPngTexture(name, pngBuf) {
  // 既に同名テクスチャがあれば再利用（冪等）
  const existingIdx = (json.textures || []).findIndex((t) => t.name === name);
  if (existingIdx >= 0) return existingIdx;
  const pad = (4 - (bin.length % 4)) % 4;
  if (pad) bin = Buffer.concat([bin, Buffer.alloc(pad)]);
  const byteOffset = bin.length;
  bin = Buffer.concat([bin, pngBuf]);
  const bvIdx = json.bufferViews.length;
  json.bufferViews.push({ buffer: 0, byteOffset, byteLength: pngBuf.length });
  const imgIdx = json.images.length;
  json.images.push({ name, bufferView: bvIdx, mimeType: 'image/png' });
  const texIdx = json.textures.length;
  json.textures.push({ name, sampler: 0, source: imgIdx });
  return texIdx;
}

const glossMatcapIdx = appendPngTexture('shino_gloss_matcap', makeGlossMatcapPng(64));
const clothMatcapIdx = appendPngTexture('shino_cloth_sheen_matcap', makeClothSheenMatcapPng(64));

// 1. glTF materials[].extras.lilToon
for (const mat of json.materials) {
  const pr = presetFor(mat.name);
  mat.extras = { ...(mat.extras || {}), lilToon: pr.lil };
}

// 2. VRM 0.x materialProperties（MToon）
for (const mp of json.extensions.VRM.materialProperties) {
  const pr = presetFor(mp.name);
  if (!pr.mtoon) continue;
  mp.vectorProperties = mp.vectorProperties || {};
  mp.floatProperties = mp.floatProperties || {};
  mp.textureProperties = mp.textureProperties || {};
  mp.vectorProperties._ShadeColor = pr.mtoon.shade;
  mp.vectorProperties._RimColor = pr.mtoon.rim;
  mp.floatProperties._RimFresnelPower = pr.mtoon.rimPow;
  mp.floatProperties._RimLightingMix = 0.7;
  if (pr.mtoon.matcap === 'gloss') mp.textureProperties._SphereAdd = glossMatcapIdx;
  else if (pr.mtoon.matcap === 'cloth') mp.textureProperties._SphereAdd = clothMatcapIdx;
}

// 4 バイト境界に揃えて GLB 再パック
const binPad = (4 - (bin.length % 4)) % 4;
if (binPad) bin = Buffer.concat([bin, Buffer.alloc(binPad)]);
json.buffers[0].byteLength = bin.length;

let jsBuf = Buffer.from(JSON.stringify(json), 'utf8');
const jsPad = (4 - (jsBuf.length % 4)) % 4;
if (jsPad) jsBuf = Buffer.concat([jsBuf, Buffer.alloc(jsPad, 0x20)]);

const total = 12 + 8 + jsBuf.length + 8 + bin.length;
const out = Buffer.alloc(total);
out.writeUInt32LE(0x46546c67, 0);
out.writeUInt32LE(2, 4);
out.writeUInt32LE(total, 8);
out.writeUInt32LE(jsBuf.length, 12);
out.writeUInt32LE(0x4e4f534a, 16);
jsBuf.copy(out, 20);
const bo = 20 + jsBuf.length;
out.writeUInt32LE(bin.length, bo);
out.writeUInt32LE(0x004e4942, bo + 4);
bin.copy(out, bo + 8);

fs.writeFileSync(VRM_PATH, out);
console.log(`Enhanced ${path.basename(VRM_PATH)}: ${json.materials.length} materials updated, tex=[gloss:${glossMatcapIdx}, cloth:${clothMatcapIdx}], size=${(out.length / 1024).toFixed(1)}KB`);
