/* core/zip.js — zip ファイルの中身の一覧を読む（展開は ui/zipimport.js がブラウザの DecompressionStream で行う）
 * 対応：無圧縮（0）と deflate（8）。ZIP64・暗号化は非対応。
 * 名前：UTF-8 の印（フラグ 0x800）があれば UTF-8。無ければ UTF-8 として読めるか試し、だめなら Shift_JIS（Windows の古い圧縮）。 */
(function (root) {
  'use strict';
  const TC = (root.TrainerCore = root.TrainerCore || {});

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

  /** ファイル名のバイト列を文字列に */
  function decodeName(bytes, utf8Flag) {
    if (utf8Flag) return new TextDecoder('utf-8').decode(bytes);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {}
    try { return new TextDecoder('shift_jis').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
  }

  /** 一覧を読む。[{ name, method, compSize, size, localOffset, dir }]。読めなければ Error */
  function parse(u8) {
    const b = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
    // 終わりの記録（End of central directory）を後ろから探す
    let e = -1;
    for (let i = b.length - 22, stop = Math.max(0, b.length - 22 - 65535); i >= stop; i--) {
      if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) { e = i; break; }
    }
    if (e < 0) throw new Error('zip ファイルではないようです');
    const count = u16(b, e + 10), cdOff = u32(b, e + 16);
    if (count === 0xffff || cdOff === 0xffffffff) throw new Error('大きすぎる zip（ZIP64）には対応していません');
    const out = [];
    let p = cdOff;
    for (let n = 0; n < count; n++) {
      if (u32(b, p) !== 0x02014b50) throw new Error('zip の中の一覧が壊れています');
      const flag = u16(b, p + 8), method = u16(b, p + 10);
      const compSize = u32(b, p + 20), size = u32(b, p + 24);
      const nl = u16(b, p + 28), xl = u16(b, p + 30), cl = u16(b, p + 32), localOffset = u32(b, p + 42);
      const name = decodeName(b.subarray(p + 46, p + 46 + nl), !!(flag & 0x800)).replace(/\\/g, '/');
      out.push({ name, method, compSize, size, localOffset, encrypted: !!(flag & 1), dir: /\/$/.test(name) });
      p += 46 + nl + xl + cl;
    }
    return out;
  }

  /** 中身のデータが始まる位置（ローカルヘッダーの後ろ） */
  function dataOffset(u8, entry) {
    const b = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8), o = entry.localOffset;
    if (u32(b, o) !== 0x04034b50) throw new Error(`zip の中の「${entry.name}」が壊れています`);
    return o + 30 + u16(b, o + 26) + u16(b, o + 28);
  }

  /** 取りこまない名前（Mac・Windows が勝手に作るものなど） */
  function isJunk(name) {
    return /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini|\.git)(\/|$)/i.test(name) || /(^|\/)\._/.test(name);
  }

  /** すべてのファイルが 1 つのフォルダ（例：mydata/ や assets/）の下にあるなら、その頭の部分を返す（取り除くため）。
   *  中身の目印（menus/ motions/ models/ など）がもっと下にあるときは、その手前まで */
  function rootPrefix(names) {
    const files = names.filter((n) => !/\/$/.test(n));
    if (!files.length) return '';
    const MARK = /^(menus|motions|models|bgm|se|stages|voice|pose|trainer-san-data)\//i;
    const tops = (n) => n.split('/');
    // 目印のフォルダの手前を、いちばん短い共通部分として探す
    let prefix = null;
    for (const n of files) {
      const parts = tops(n); let k = -1;
      for (let i = 0; i < parts.length - 1; i++) if (MARK.test(parts.slice(i).join('/'))) { k = i; break; }
      const pre = k >= 0 ? parts.slice(0, k).join('/') : null;
      if (pre === null) continue;
      if (prefix === null || pre.length < prefix.length) prefix = pre;
    }
    if (prefix !== null) return prefix ? prefix + '/' : '';
    // 目印が無いとき：全部が同じ 1 つのフォルダの下なら、それを取る
    const first = tops(files[0]);
    if (first.length > 1 && files.every((n) => n.startsWith(first[0] + '/'))) return first[0] + '/';
    return '';
  }

  TC.zip = { parse, dataOffset, decodeName, isJunk, rootPrefix };
})(typeof window !== 'undefined' ? window : globalThis);
