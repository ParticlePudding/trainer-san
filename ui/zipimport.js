/* ui/zipimport.js — zip を 1 つ選んで、アセット（モデル・モーション・メニュー・音）を取りこむ。
 * スマホでは、ファイルを選ぶ画面から Google ドライブなどの zip を選べる（Google の登録は要らない）。
 * 取りこんだものは、このブラウザの IndexedDB（trainer-san-zip）に保存し、次からはそれを使う（通信しない）。
 * あわせて、記録と設定の「控え」（1 つの JSON）の書き出し・取りこみ。 */
(function (root) {
  'use strict';
  const UI = (root.TrainerUI = root.TrainerUI || {});
  const TC = () => root.TrainerCore;
  const DB = 'trainer-san-zip', FILES = 'files', META = 'meta';
  let ctx = null, busy = false, info = null;

  /* ---- IndexedDB ---- */
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains(FILES)) d.createObjectStore(FILES, { keyPath: 'path' }); if (!d.objectStoreNames.contains(META)) d.createObjectStore(META); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }).catch((e) => { dbp = null; throw e; });
    return dbp;
  }
  const tx = async (stores, mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(stores, mode); const out = fn(t); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
  const getAll = () => tx([FILES], 'readonly', (t) => t.objectStore(FILES).getAll());
  const getMeta = () => tx([META], 'readonly', (t) => t.objectStore(META).get('info'));

  /* ---- 展開 ---- */
  async function inflate(bytes) {
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  const MIME = { vrm: 'model/gltf-binary', glb: 'model/gltf-binary', vrma: 'model/gltf-binary', json: 'application/json', ogg: 'audio/ogg', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', txt: 'text/plain', task: 'application/octet-stream' };
  const mimeOf = (p) => MIME[(p.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
  const asFile = (path, blob) => { try { return new File([blob], path.split('/').pop(), { type: blob.type || mimeOf(path) }); } catch { return blob; } };

  /* ---- アプリのファイル置き場に並べる ---- */
  async function register(files, name) {
    const DF = TC().datafolder, mode = DF.folderMode(files.map((f) => f.path));
    if (mode === 'assets') {
      const store = ctx.store; store.clear(); store.rootName = '📦 ' + name;
      for (const f of files) store.add(f.path, asFile(f.path, f.blob));
      await ctx.onIndexed?.();
    } else if (mode === 'models') {
      const list = [];
      for (const f of files) if (/\.vrm$/i.test(f.path)) { const k = DF.MODEL_PREFIX + f.path; ctx.store.addMemory(k, asFile(f.path, f.blob)); list.push(k); }
      ctx.addModels?.(list);
    }
    return mode;
  }

  /** zip を取りこむ。onProgress(文章) */
  async function importZip(file, onProgress) {
    if (busy) return false;
    busy = true; status();
    const say = (m) => { try { onProgress?.(m); } catch {} if (ctx.statusEl) ctx.statusEl.textContent = m; };
    try {
      if (typeof DecompressionStream === 'undefined') throw new Error('このブラウザは zip の展開に対応していません（Chrome・Edge の新しいものを使ってください）');
      say(`「${file.name}」を読んでいます…`);
      const u8 = new Uint8Array(await file.arrayBuffer());
      const Z = TC().zip, DF = TC().datafolder;
      const entries = Z.parse(u8).filter((e) => !e.dir && !Z.isJunk(e.name));
      const pre = Z.rootPrefix(entries.map((e) => e.name));
      const files = [], dataDocs = [];
      let i = 0;
      for (const e of entries) {
        i++;
        if (e.encrypted) throw new Error(`パスワード付きの zip には対応していません（${e.name}）`);
        if (e.method !== 0 && e.method !== 8) throw new Error(`この圧縮方式には対応していません（${e.name}）`);
        const path = pre && e.name.startsWith(pre) ? e.name.slice(pre.length) : e.name;
        if (!path || path.includes('..')) continue;
        say(`展開しています… ${i} / ${entries.length}（${path}）`);
        const at = Z.dataOffset(u8, e), raw = u8.subarray(at, at + e.compSize);
        const data = e.method === 0 ? raw.slice() : await inflate(raw);
        if (/^trainer-san-data\//i.test(path)) {
          const nm = path.split('/').pop();
          if (DF.isRecordFile(nm) || /^settings.*\.json$/i.test(nm)) { try { dataDocs.push({ name: nm, json: JSON.parse(new TextDecoder().decode(data)) }); } catch {} }
          continue;
        }
        if (DF.isPrivatePath(path)) continue;
        files.push({ path, blob: new Blob([data], { type: mimeOf(path) }) });
      }
      const mode = DF.folderMode(files.map((f) => f.path));
      if (mode === 'none' && !dataDocs.length) throw new Error('メニュー（.json）・モーション（.vrma）・モデル（.vrm）が入っていません');
      if (mode !== 'none') {
        say('この端末に保存しています…');
        const bytes = files.reduce((a, f) => a + f.blob.size, 0);
        await tx([FILES, META], 'readwrite', (t) => {
          const s = t.objectStore(FILES); s.clear();
          for (const f of files) s.put(f);
          t.objectStore(META).put({ name: file.name, at: Date.now(), count: files.length, bytes, mode }, 'info');
        });
        info = await getMeta();
        await register(files, file.name);
      }
      if (dataDocs.length) applyBackupDocs(dataDocs.map((d) => d.json));
      const mb = (files.reduce((a, f) => a + f.blob.size, 0) / 1048576).toFixed(1);
      ctx.log?.(`📦 「${file.name}」を取りこみました（${files.length} ファイル・${mb}MB${mode === 'models' ? '・モデルだけ' : ''}）。次からは、この端末に保存したものを使います`, 'o');
      return true;
    } catch (e) {
      ctx.log?.(`📦 zip を取りこめませんでした：${e.message || e}`, 'e');
      return false;
    } finally { busy = false; status(); }
  }

  /** 起動したとき：前に取りこんだものがあれば使う */
  async function restore() {
    try {
      info = await getMeta();
      if (!info) { status(); return false; }
      const files = await getAll();
      if (!files.length) { status(); return false; }
      const mode = await register(files, info.name);
      ctx.log?.(`📦 取りこんだ「${info.name}」を使います（${new Date(info.at).toLocaleString()}）`, 'o');
      status();
      return mode !== 'none';
    } catch { status(); return false; }
  }

  /** 取りこんだものを消す */
  async function forget() {
    await tx([FILES, META], 'readwrite', (t) => { t.objectStore(FILES).clear(); t.objectStore(META).delete('info'); }).catch(() => {});
    info = null; status();
  }

  function status() {
    const el = ctx?.statusEl; if (!el) return;
    if (busy) return;
    el.textContent = info ? `📦 取りこみ済み：${info.name}（${info.count} ファイル・${(info.bytes / 1048576).toFixed(1)}MB）` : '';
    ctx.onStatus?.(!!info);
  }

  /* ---- 記録と設定の控え ---- */
  /** 控えの中身（記録すべて＋設定。鍵・トークン・パスワードは入れない） */
  function backupDoc() {
    const s = ctx.getSettings?.();
    return { kind: 'trainer-san-backup', version: 1, saved_at: new Date().toISOString(), ...ctx.records.doc(), settings: s ? TC().datafolder.stripSecrets(s) : null };
  }
  /** 控えの JSON（いくつでも）を反映する。記録はまとめ（重なりは 1 つに）、設定は控えのほうが新しければ使う */
  function applyBackupDocs(docs) {
    const recDocs = docs.filter((d) => d && Array.isArray(d.records));
    let added = 0, settings = false;
    if (recDocs.length) {
      const before = ctx.records.doc().records.length;
      const m = TC().datafolder.mergeRecordDocs([ctx.records.doc(), ...recDocs]);
      ctx.records.replaceDoc(m); added = m.records.length - before;
      ctx.onRecordsMerged?.();
    }
    const sets = docs.map((d) => (d && d.settings) || (d && d.v ? d : null)).filter(Boolean);
    if (sets.length) {
      const best = sets.sort((a, b) => (+b.savedAt || 0) - (+a.savedAt || 0))[0];
      const cur = ctx.getSettings?.();
      if (!cur || (+best.savedAt || 0) > (+cur.savedAt || 0)) { ctx.applySettingsObj?.(TC().datafolder.keepSecrets(best, cur), best.savedAt); settings = true; }
    }
    ctx.log?.(`📦 控えを反映しました（記録 ${added >= 0 ? `+${added}` : added} 件${settings ? '・設定も' : '・設定はこの端末のほうが新しいのでそのまま'}）`, 'o');
    return { added, settings };
  }
  const stamp = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
  /** 書き出す。スマホでは共有メニュー（「ドライブに保存」など）を開く。できなければダウンロード */
  async function exportBackup() {
    const name = `trainer-san-backup-${stamp()}.json`;
    const blob = new Blob([JSON.stringify(backupDoc(), null, 1)], { type: 'application/json' });
    const file = (() => { try { return new File([blob], name, { type: 'application/json' }); } catch { return null; } })();
    if (file && root.navigator.canShare && root.navigator.canShare({ files: [file] })) {
      try { await root.navigator.share({ files: [file], title: 'トレーナーさんの記録と設定' }); ctx.log?.('📦 記録と設定の控えを共有しました（ドライブに保存したなら、別の端末で「控えを取りこむ」）', 'o'); return 'share'; }
      catch (e) { if (e && e.name === 'AbortError') return 'cancel'; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    ctx.log?.(`📦 記録と設定の控えを保存しました（${name}）`, 'o');
    return 'download';
  }
  /** 控えのファイルを取りこむ */
  async function importBackup(file) {
    let j;
    try { j = JSON.parse(await file.text()); } catch { ctx.log?.('📦 控えのファイルを読めませんでした（JSON ではありません）', 'e'); return null; }
    if (!j || (!Array.isArray(j.records) && !j.settings)) { ctx.log?.('📦 トレーナーさんの控え（記録・設定）ではないようです', 'e'); return null; }
    return applyBackupDocs([j]);
  }

  function init(c) { ctx = c; status(); }
  UI.zipimport = { init, importZip, restore, forget, exportBackup, importBackup, backupDoc, applyBackupDocs, connected: () => !!info, busy: () => busy };
})(typeof window !== 'undefined' ? window : globalThis);
