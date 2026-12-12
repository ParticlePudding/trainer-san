/* トレーナーさん ui：データフォルダ（Google ドライブのパソコン版などが同期するフォルダ）を使う。
 * ・フォルダの中身（メニュー・models・motions・bgm・voice・se など）を、「📁 フォルダを開く」と同じように読む
 * ・記録（trainer-san-data/records.json）と設定（trainer-san-data/settings.json）を書き、つないだときに手元とまとめる
 * ブラウザの「フォルダを選ぶ」機能（File System Access API。Chrome・Edge）を使う。このアプリ自身は通信しない。
 * 選んだフォルダは、次に開いたときもつなぎ直せるよう、このブラウザの中（IndexedDB）に覚えておく。
 * 決まり（どのファイルを使うか・どちらの設定を残すか・記録のまとめ方）は core/datafolder.js。 */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const D = () => root.TrainerCore.datafolder;

  const IDB = 'trainer-san-datafolder', STORE = 'handles', HKEY = 'main';
  let dir = null, ctx = null, busy = false, settingsTimer = 0, recordsTimer = 0, lastError = '';
  const supported = () => typeof root.showDirectoryPicker === 'function';

  /* ---- 選んだフォルダを、このブラウザに覚えておく（IndexedDB。フォルダの中身ではなく「どのフォルダか」だけ） ---- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(IDB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbDo(mode, fn) {
    const db = await idb();
    try {
      return await new Promise((res, rej) => {
        const tx = db.transaction(STORE, mode), st = tx.objectStore(STORE), r = fn(st);
        tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
      });
    } finally { db.close(); }
  }
  const remember = (h) => idbDo('readwrite', (s) => s.put(h, HKEY)).catch(() => {});
  const forget = () => idbDo('readwrite', (s) => s.delete(HKEY)).catch(() => {});
  const recall = () => idbDo('readonly', (s) => s.get(HKEY)).catch(() => null);

  /* ---- 読み書きの小さな道具 ---- */
  async function permission(h, ask) {
    const o = { mode: 'readwrite' };
    try {
      if ((await h.queryPermission(o)) === 'granted') return true;
      return ask ? (await h.requestPermission(o)) === 'granted' : false;
    } catch { return false; }
  }
  async function sub(name, create) { try { return await dir.getDirectoryHandle(name, { create }); } catch { return null; } }
  async function readJSON(d, name) {
    try { const f = await (await d.getFileHandle(name)).getFile(); return JSON.parse((await f.text()).replace(/^﻿/, '')); } catch { return null; }
  }
  /** 書きこむ。いったん別名に書いてから入れかえる仕組み（createWritable）なので、途中で止まっても元のファイルは壊れない */
  async function writeJSON(d, name, obj) {
    const fh = await d.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify(obj, null, 1)); await w.close();
  }
  /** フォルダの中のファイルを全部たどる（記録・設定のフォルダ、同期のアプリの作業ファイルは除く） */
  async function walk(d, pre, out) {
    for await (const [name, h] of d.entries()) {
      const p = pre + name;
      if (D().isPrivatePath(p)) continue;
      if (h.kind === 'directory') await walk(h, p + '/', out);
      else out.push([p, h]);
    }
    return out;
  }

  /* ---- つなぐ・切る ---- */
  /** opt.ask：許可をたずねてよいか（ボタンを押したときだけ。ブラウザの決まりで、操作のないときにはたずねられない） */
  async function connect(h, opt = {}) {
    if (busy) return false;
    busy = true; lastError = '';
    try {
      if (!(await permission(h, !!opt.ask))) { dir = null; status(); ctx.log?.(`☁ データフォルダ「${h.name}」につなぐには、許可が要ります（「つなぎ直す」を押してください）`, 'w'); return false; }
      dir = h; await remember(h);
      status('読みこみ中…');
      const files = await walk(h, '', []);
      const mode = D().folderMode(files.map(([p]) => p));
      if (mode === 'assets') {
        // メニュー・モーションがある：「📁 フォルダを開く」と同じに、フォルダの中身だけを使う
        const store = ctx.store; store.clear(); store.rootName = h.name;
        for (const [p, fh] of files) { try { store.add(p, await fh.getFile()); } catch {} }
      } else if (mode === 'models') {
        // モデルだけ：今のアセットはそのまま、モデルの一覧に足す（☁ の付いた名前で読む）
        const list = [];
        for (const [p, fh] of files) if (/\.vrm$/i.test(p)) { try { const k = D().MODEL_PREFIX + p; ctx.store.addMemory(k, await fh.getFile()); list.push(k); } catch {} }
        ctx.addModels?.(list);
      }
      ctx.log?.(`☁ データフォルダ「${h.name}」につなぎました（${files.length} ファイル${mode === 'models' ? '・モデルだけを足しました' : mode === 'none' ? '・記録と設定だけ' : ''}）`, 'o');
      await syncSettings();
      await syncRecords();
      if (mode === 'assets') await ctx.onIndexed?.();
      status();
      return true;
    } catch (e) {
      lastError = e && e.message || String(e);
      ctx.log?.(`☁ データフォルダを読めませんでした：${lastError}`, 'e');
      status(); return false;
    } finally { busy = false; }
  }
  async function choose() {
    if (!supported()) { ctx.log?.('☁ このブラウザは、フォルダを選んで書きこむ機能に対応していません（Chrome・Edge で開いてください）', 'w'); return false; }
    let h;
    try { h = await root.showDirectoryPicker({ id: 'trainer-san-data', mode: 'readwrite' }); } catch { return false; }   // 選ぶのをやめた
    return connect(h, { ask: true });
  }
  async function reconnect() { const h = dir || await recall(); return h ? connect(h, { ask: true }) : choose(); }
  async function disconnect() {
    dir = null; await forget(); clearTimeout(settingsTimer); clearTimeout(recordsTimer);
    ctx.log?.('☁ データフォルダとのつながりを切りました（読みこんだものは、ページを開き直すまで使えます）', 'o');
    status();
  }
  /** 起動したとき：前に選んだフォルダがあれば、許可が残っていればそのままつなぐ。無ければ「つなぎ直す」を出す */
  async function restore() {
    if (!supported()) { status(); return; }
    const h = await recall();
    if (!h) { status(); return; }
    if (await permission(h, false)) await connect(h);
    else { dir = null; pending = h; status(); }
  }
  let pending = null;

  /* ---- 設定 ---- */
  /** つないだとき：新しい方に合わせる（core の settingsDirection） */
  async function syncSettings() {
    const d = await sub(D().DATA_DIR, true); if (!d) return;
    // settings.json（この PC）と、スマホが書く settings-<端末>.json のうち、いちばん新しいもの
    const docs = [];
    for await (const [name, h] of d.entries()) if (h.kind === 'file' && root.TrainerCore.gdrive.isSettingsFile(name)) { const j = await readJSON(d, name); if (j) docs.push(j); }
    const remote = root.TrainerCore.gdrive.newestSettings(docs), local = ctx.getSettings();
    const dirn = D().settingsDirection(local?.savedAt, remote?.savedAt, !!local, !!remote);
    if (dirn === 'pull') { ctx.applySettingsObj(root.TrainerCore.datafolder.keepSecrets(remote.settings, ctx.getSettings()), remote.savedAt); ctx.log?.('☁ データフォルダの設定を使いました（こちらより新しかったので）', 'o'); }
    else if (dirn === 'push') await writeSettingsNow();
  }
  async function writeSettingsNow() {
    if (!dir) return;
    const s = ctx.getSettings(); if (!s) return;
    const d = await sub(D().DATA_DIR, true); if (!d) return;
    try { await writeJSON(d, D().SETTINGS, { version: 1, savedAt: s.savedAt || Date.now(), settings: D().stripSecrets(s) }); }
    catch (e) { ctx.log?.(`☁ 設定をデータフォルダに書けませんでした：${e.message || e}`, 'w'); }
  }
  /** 設定が変わったら、少し待ってから書く（スライダーを動かす間に何度も書かない） */
  function settingsChanged() { if (!dir) return; clearTimeout(settingsTimer); settingsTimer = setTimeout(writeSettingsNow, 1500); }

  /* ---- 記録 ---- */
  /** 手元とデータフォルダの記録（records.json と、同期のアプリが作った衝突のコピー）をまとめ、両方に書く */
  async function syncRecords() {
    if (!dir) return;
    const d = await sub(D().DATA_DIR, true); if (!d) return;
    const docs = [ctx.records.doc()];
    for await (const [name, h] of d.entries()) if (h.kind === 'file' && D().isRecordFile(name)) { const j = await readJSON(d, name); if (j) docs.push(j); }
    const m = D().mergeRecordDocs(docs);
    const before = ctx.records.doc().records.length;
    ctx.records.replaceDoc(m);
    try { await writeJSON(d, D().RECORDS, { version: 1, saved_at: new Date().toISOString(), ...m }); }
    catch (e) { ctx.log?.(`☁ 記録をデータフォルダに書けませんでした：${e.message || e}`, 'w'); return; }
    if (m.records.length !== before) ctx.log?.(`☁ 記録をまとめました（${before} → ${m.records.length} 件）`, 'o');
    ctx.onRecordsMerged?.();
  }
  function recordsChanged() { if (!dir) return; clearTimeout(recordsTimer); recordsTimer = setTimeout(() => syncRecords().catch(() => {}), 300); }

  /* ---- 画面 ---- */
  function status(text) {
    const el = ctx?.statusEl; if (!el) return;
    const btn = (id, label) => `<button class="btn s" data-df="${id}">${label}</button>`;
    if (!supported()) { el.innerHTML = '<span class="small">このブラウザでは使えません（Chrome・Edge で開いてください）</span>'; return; }
    if (text) { el.innerHTML = `<span class="small">☁ ${text}</span>`; return; }
    if (dir) el.innerHTML = `<span class="small">✔ ☁ ${esc(dir.name)}（記録・設定も保存）</span> ${btn('sync', '今すぐ同期')} ${btn('off', '切る')}`;
    else if (pending) el.innerHTML = `<span class="small">☁ ${esc(pending.name)}：許可が要ります</span> ${btn('re', 'つなぎ直す')} ${btn('off', '忘れる')}`;
    else el.innerHTML = `<span class="small">未選択${lastError ? '（' + esc(lastError) + '）' : ''}</span>`;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /** ctx：{ store, onIndexed, getSettings, applySettingsObj, records, onRecordsMerged, log, statusEl } */
  function init(c) {
    ctx = c;
    ctx.records.onChange(recordsChanged);
    ctx.statusEl?.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-df]'); if (!b) return;
      const k = b.dataset.df;
      if (k === 're') { const h = pending; pending = null; if (h) await connect(h, { ask: true }); else await choose(); }
      else if (k === 'off') { pending = null; await disconnect(); }
      else if (k === 'sync') { await writeSettingsNow(); await syncRecords(); ctx.log?.('☁ データフォルダと同期しました', 'o'); }
    });
    status();
  }

  UI.datafolder = { init, choose, connect, reconnect, disconnect, restore, settingsChanged, syncRecords, supported,
    connected: () => !!dir, name: () => dir?.name || pending?.name || '', busy: () => busy };
})(typeof window !== 'undefined' ? window : globalThis);
