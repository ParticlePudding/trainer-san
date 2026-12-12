/* トレーナーさん ui：Google ドライブ（API）につなぐ。スマホ向け（PC は同期フォルダの「データフォルダ」で同じことができる）。
 * ・「Google でサインイン」を押したときだけ、Google のサインインの仕組み（accounts.google.com/gsi/client）を読みこみ、
 *   ドライブの API（www.googleapis.com）と通信する。押さなければ、どこにも通信しない
 * ・選んだフォルダの中身（メニュー・models・motions・bgm・voice・se・pose など）を端末に写して（IndexedDB）、次からは通信なしでも使える
 * ・記録と設定は trainer-san-data/ に、この端末のファイル（records-<端末>.json・settings-<端末>.json）として書き、
 *   ほかの端末（PC の records.json・settings.json も）とまとめる
 * 決まり（URL・一覧の作り方・比べ方・ファイル名）は core/gdrive.js、記録のまとめ方は core/datafolder.js。 */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const G = () => root.TrainerCore.gdrive;
  const DF = () => root.TrainerCore.datafolder;
  const GIS_URL = 'https://accounts.google.com/gsi/client';
  const LS_CLIENT = 'trainer-san-gdrive-client', LS_STATE = 'trainer-san-gdrive';
  const DB = 'trainer-san-gdrive';

  let ctx = null, token = null, tokenExp = 0, tokenClient = null, busy = false, dirtyRecords = false, dirtySettings = false, timerS = 0, timerR = 0;
  let state = load();          // { folderId, folderName, device, syncedAt, ids: { records, settings, dataDir } }
  function load() { try { return JSON.parse(localStorage.getItem(LS_STATE) || '{}') || {}; } catch { return {}; } }
  function saveState() { try { localStorage.setItem(LS_STATE, JSON.stringify(state)); } catch {} }
  const clientId = () => { try { return (localStorage.getItem(LS_CLIENT) || '').trim(); } catch { return ''; } };
  if (!state.device) { state.device = 'phone-' + Math.random().toString(36).slice(2, 8); saveState(); }

  /* ---- 端末の中の写し（IndexedDB）：files（id → { blob, md5, modifiedTime, path }）・meta（'list' → 一覧） ---- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('files'); r.result.createObjectStore('meta'); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function tx(store, mode, fn) {
    const db = await idb();
    try {
      return await new Promise((res, rej) => {
        const t = db.transaction(store, mode), st = t.objectStore(store);
        let out; const r = fn(st); if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
        t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('保存できませんでした（端末の空きが足りない可能性があります）'));
      });
    } finally { db.close(); }
  }
  const cacheGet = (id) => tx('files', 'readonly', (s) => s.get(id));
  const cachePut = (id, v) => tx('files', 'readwrite', (s) => s.put(v, id));
  const cacheDel = (ids) => tx('files', 'readwrite', (s) => { for (const id of ids) s.delete(id); });
  const metaGet = () => tx('meta', 'readonly', (s) => s.get('list'));
  const metaPut = (v) => tx('meta', 'readwrite', (s) => s.put(v, 'list'));
  async function cacheClear() { await tx('files', 'readwrite', (s) => s.clear()); await tx('meta', 'readwrite', (s) => s.clear()); }

  /* ---- サインイン（Google Identity Services のトークン） ---- */
  function loadGis() {
    if (root.google?.accounts?.oauth2) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = GIS_URL; s.async = true; s.onload = () => res(); s.onerror = () => rej(new Error('Google のサインインの仕組みを読みこめませんでした（ネットにつながっていますか？）'));
      document.head.appendChild(s);
    });
  }
  /** トークンをもらう。interactive：ボタンを押したとき（初回は同意の画面が出る） */
  async function getToken(interactive) {
    if (token && Date.now() < tokenExp - 60000) return token;
    if (!clientId()) throw new Error('Google のクライアント ID が入っていません（準備の「Google ドライブ」で入れてください）');
    await loadGis();
    return new Promise((res, rej) => {
      tokenClient = root.google.accounts.oauth2.initTokenClient({
        client_id: clientId(), scope: G().SCOPE,
        callback: (r) => {
          if (r.error) { rej(new Error(`サインインできませんでした（${r.error}）`)); return; }
          token = r.access_token; tokenExp = Date.now() + (+r.expires_in || 3600) * 1000; res(token);
        },
        error_callback: (e) => rej(new Error(e?.type === 'popup_closed' ? 'サインインの画面が閉じられました' : `サインインできませんでした（${e?.type || e?.message || e}）`)),
      });
      tokenClient.requestAccessToken({ prompt: interactive && !state.granted ? 'consent' : '' });
    });
  }
  /** ドライブの API を呼ぶ（期限切れなら 1 回だけ取り直す） */
  async function api(url, opt = {}, retry = true) {
    const t = await getToken(false);
    const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + t } });
    if (r.status === 401 && retry) { token = null; return api(url, opt, false); }
    if (!r.ok) {
      let msg = ''; try { msg = (await r.json()).error?.message || ''; } catch {}
      throw new Error(`ドライブ：${r.status}${msg ? ' ' + msg : ''}`);
    }
    return r;
  }
  async function listAll(parentId, opt = {}) {
    const out = []; let pageToken = '';
    do {
      const j = await (await api(G().listUrl(parentId, { ...opt, pageToken }))).json();
      out.push(...(j.files || [])); pageToken = j.nextPageToken || '';
    } while (pageToken);
    return out;
  }
  async function readJSON(id) { try { return JSON.parse((await (await api(G().mediaUrl(id))).text()).replace(/^﻿/, '')); } catch { return null; } }
  async function createJSON(parentId, name, obj) {
    const m = G().multipart({ name, parents: [parentId], mimeType: 'application/json' }, JSON.stringify(obj, null, 1));
    return (await api(G().createUrl(), { method: 'POST', headers: { 'Content-Type': m.contentType }, body: m.body })).json();
  }
  async function updateJSON(id, obj) {
    return (await api(G().updateUrl(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(obj, null, 1) })).json();
  }
  /** trainer-san-data フォルダ（無ければ作る） */
  async function dataDir() {
    if (state.ids?.dataDir) return state.ids.dataDir;
    const found = await listAll(state.folderId, { foldersOnly: true, name: DF().DATA_DIR });
    const id = found[0]?.id || (await (await api(G().folderUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: DF().DATA_DIR, mimeType: G().FOLDER, parents: [state.folderId] }) })).json()).id;
    state.ids = { ...(state.ids || {}), dataDir: id }; saveState();
    return id;
  }

  /* ---- 同期 ---- */
  /** フォルダの中を全部たどって一覧にする（trainer-san-data は記録・設定用なので、アセットの一覧からは除く） */
  async function listFolder() {
    const byFolder = {}, queue = [state.folderId], seen = new Set();
    while (queue.length) {
      const id = queue.shift(); if (seen.has(id)) continue; seen.add(id);
      const items = await listAll(id);
      byFolder[id] = items;
      for (const f of items) if (f.mimeType === G().FOLDER && !(id === state.folderId && f.name.toLowerCase() === DF().DATA_DIR)) queue.push(f.id);
      if (id === state.folderId) byFolder[id] = items.filter((f) => !(f.mimeType === G().FOLDER && f.name.toLowerCase() === DF().DATA_DIR));
    }
    return G().flatten(state.folderId, byFolder).filter((f) => G().readable(f) && !DF().isPrivatePath(f.path));
  }
  /** ドライブと同期する：アセットを取り直し（変わったものだけ）、記録と設定をまとめる。interactive：ボタンから */
  async function sync(interactive = true) {
    if (busy) return false;
    if (!state.folderId) { await chooseFolder(); return false; }
    busy = true;
    try {
      status('サインイン中…');
      await getToken(interactive); state.granted = true; saveState();
      status('一覧を作っています…');
      const files = await listFolder();
      const meta = (await metaGet()) || { files: [] }, cached = {};
      for (const f of meta.files || []) cached[f.id] = f;
      const d = G().diff(cached, files);
      let done = 0, bytes = 0;
      const total = d.get.reduce((a, f) => a + (f.size || 0), 0);
      for (const f of d.get) {
        if (f.size > G().MAX_FILE) { ctx.log?.(`☁ 大きすぎるので取りません：${f.path}（${Math.round(f.size / 1048576)}MB）`, 'w'); continue; }
        status(`取りこみ中… ${++done}/${d.get.length}（${Math.round(bytes / 1048576)}/${Math.round(total / 1048576)}MB）`);
        const blob = await (await api(G().mediaUrl(f.id))).blob();
        await cachePut(f.id, { blob, md5: f.md5, modifiedTime: f.modifiedTime, path: f.path });
        bytes += f.size || blob.size;
      }
      if (d.drop.length) await cacheDel(d.drop);
      await metaPut({ folderId: state.folderId, files, at: Date.now() });
      await register(files);
      await syncSettings();
      await syncRecords();
      state.syncedAt = Date.now(); saveState();
      ctx.log?.(`☁ Google ドライブ「${state.folderName}」と同期しました（${files.length} ファイル・取りこみ ${d.get.length}・削除 ${d.drop.length}）`, 'o');
      return true;
    } catch (e) {
      ctx.log?.(`☁ Google ドライブ：${e.message || e}`, 'e');
      return false;
    } finally { busy = false; status(); }
  }
  /** 写してあるファイルを、アプリのファイル置き場（AssetStore）に並べる。使い方は中身で決める（core/datafolder.js の folderMode） */
  async function register(files) {
    const mode = DF().folderMode(files.map((f) => f.path));
    if (mode === 'none') return mode;
    const got = [];
    for (const f of files) { const c = await cacheGet(f.id).catch(() => null); if (c?.blob) got.push([f, c.blob]); }
    const asFile = (f, b) => { try { return new File([b], f.name, { type: b.type || f.mimeType || '' }); } catch { return b; } };
    if (mode === 'assets') {
      const store = ctx.store; store.clear(); store.rootName = '☁ ' + (state.folderName || 'ドライブ');
      for (const [f, b] of got) store.add(f.path, asFile(f, b));
      await ctx.onIndexed?.();
    } else {
      const list = [];
      for (const [f, b] of got) if (/\.vrm$/i.test(f.path)) { const k = DF().MODEL_PREFIX + f.path; ctx.store.addMemory(k, asFile(f, b)); list.push(k); }
      ctx.addModels?.(list);
    }
    return mode;
  }
  /** 起動したとき：前に写したものがあれば、通信せずにそれを使う */
  async function restore() {
    status();
    if (!state.folderId) return false;
    const meta = await metaGet().catch(() => null);
    if (!meta || meta.folderId !== state.folderId || !meta.files?.length) return false;
    const mode = await register(meta.files);
    ctx.log?.(`☁ Google ドライブ「${state.folderName}」の写しを使います（${new Date(meta.at).toLocaleString()} に同期。最新にするには「同期」）`, 'o');
    return mode !== 'none';
  }

  /* ---- 記録と設定 ---- */
  async function dataFiles() { return (await listAll(await dataDir())).filter((f) => f.mimeType !== G().FOLDER); }
  async function syncRecords() {
    const dir = await dataDir(), files = await dataFiles(), mine = G().deviceFile('records', state.device);
    const docs = [ctx.records.doc()];
    for (const f of files) if (DF().isRecordFile(f.name)) { const j = await readJSON(f.id); if (j) docs.push(j); }
    const m = DF().mergeRecordDocs(docs), before = ctx.records.doc().records.length;
    ctx.records.replaceDoc(m);
    const body = { version: 1, device: state.device, saved_at: new Date().toISOString(), ...m };
    const own = files.find((f) => f.name === mine);
    if (own) await updateJSON(own.id, body); else await createJSON(dir, mine, body);
    dirtyRecords = false;
    if (m.records.length !== before) ctx.log?.(`☁ 記録をまとめました（${before} → ${m.records.length} 件）`, 'o');
    ctx.onRecordsMerged?.();
  }
  async function syncSettings() {
    const dir = await dataDir(), files = await dataFiles(), mine = G().deviceFile('settings', state.device);
    const docs = [];
    for (const f of files) if (G().isSettingsFile(f.name)) { const j = await readJSON(f.id); if (j) docs.push(j); }
    const remote = G().newestSettings(docs), local = ctx.getSettings();
    const dirn = DF().settingsDirection(local?.savedAt, remote?.savedAt, !!local, !!remote);
    if (dirn === 'pull') { ctx.applySettingsObj(root.TrainerCore.datafolder.keepSecrets(remote.settings, ctx.getSettings()), remote.savedAt); ctx.log?.('☁ ほかの端末の新しい設定を使いました', 'o'); return; }
    if (dirn !== 'push') return;
    const s = ctx.getSettings(); if (!s) return;
    const body = { version: 1, device: state.device, savedAt: s.savedAt || Date.now(), settings: DF().stripSecrets(s) };
    const own = files.find((f) => f.name === mine);
    if (own) await updateJSON(own.id, body); else await createJSON(dir, mine, body);
    dirtySettings = false;
  }
  const signedIn = () => !!token && Date.now() < tokenExp - 60000;
  /** 記録・設定が変わったとき：サインイン中なら少し待って書く。サインインしていなければ、次の同期で書く */
  function recordsChanged() {
    if (!state.folderId) return; dirtyRecords = true;
    if (!signedIn()) { status(); return; }
    clearTimeout(timerR); timerR = setTimeout(() => syncRecords().catch((e) => ctx.log?.(`☁ 記録をドライブに書けませんでした：${e.message || e}`, 'w')).finally(() => status()), 500);
  }
  function settingsChanged() {
    if (!state.folderId) return; dirtySettings = true;
    if (!signedIn()) return;
    clearTimeout(timerS); timerS = setTimeout(() => syncSettings().catch(() => {}), 2000);
  }

  /* ---- フォルダを選ぶ（ドライブのフォルダをたどる小さな画面） ---- */
  async function chooseFolder() {
    const modal = ctx.folderModal; if (!modal) return;
    try { status('サインイン中…'); await getToken(true); state.granted = true; saveState(); }
    catch (e) { ctx.log?.(`☁ ${e.message || e}`, 'e'); status(); return; }
    status();
    const path = [{ id: 'root', name: 'マイドライブ' }];
    const body = modal.querySelector('[data-gd-list]'), crumb = modal.querySelector('[data-gd-path]');
    const show = async () => {
      crumb.textContent = path.map((p) => p.name).join(' / ');
      body.innerHTML = '<div class="small">読みこみ中…</div>';
      try {
        const items = await listAll(path[path.length - 1].id, { foldersOnly: true });
        body.innerHTML = '';
        if (path.length > 1) body.appendChild(btn('⬑ 上のフォルダへ', () => { path.pop(); show(); }));
        for (const f of items) body.appendChild(btn('📁 ' + f.name, () => { path.push({ id: f.id, name: f.name }); show(); }));
        if (!items.length) body.insertAdjacentHTML('beforeend', '<div class="small">（この中にフォルダはありません）</div>');
      } catch (e) { body.innerHTML = `<div class="small">✖ ${esc(e.message || e)}</div>`; }
    };
    const btn = (label, on) => { const b = document.createElement('button'); b.className = 'btn s gd-item'; b.textContent = label; b.onclick = on; return b; };
    modal.querySelector('[data-gd-use]').onclick = async () => {
      const cur = path[path.length - 1];
      if (cur.id === 'root') { ctx.log?.('☁ マイドライブの中の、トレーナーさん用のフォルダを選んでください', 'w'); return; }
      const changed = state.folderId !== cur.id;
      state.folderId = cur.id; state.folderName = cur.name; state.ids = {}; saveState();
      modal.classList.add('hidden');
      if (changed) await cacheClear();
      await sync(true);
    };
    modal.classList.remove('hidden');
    await show();
  }

  /* ---- 画面 ---- */
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function status(text) {
    const el = ctx?.statusEl; if (!el) return;
    if (text) { el.textContent = '☁ ' + text; return; }
    const parts = [];
    if (!clientId()) parts.push('クライアント ID が未設定です');
    else if (!state.folderId) parts.push('フォルダが未選択です');
    else parts.push(`☁ ${state.folderName}${state.syncedAt ? `（${new Date(state.syncedAt).toLocaleString()} に同期）` : ''}${dirtyRecords ? '・まだ送っていない記録があります' : ''}`);
    el.textContent = parts.join('');
  }
  /** サインアウト：この端末のトークンを取り消す（写したファイルは残す。消すときは「写しを消す」） */
  async function signOut() {
    if (token && root.google?.accounts?.oauth2) try { root.google.accounts.oauth2.revoke(token, () => {}); } catch {}
    token = null; tokenExp = 0; state.granted = false; saveState(); status();
    ctx.log?.('☁ Google からサインアウトしました（端末に写したファイルは、そのまま使えます）', 'o');
  }
  async function forget() {
    await signOut(); await cacheClear();
    state = { device: state.device }; saveState(); status();
    ctx.log?.('☁ Google ドライブのフォルダと、端末に写したファイルを消しました', 'o');
  }

  /** ctx：{ store, log, statusEl, folderModal, records, onIndexed, addModels, getSettings, applySettingsObj, onRecordsMerged } */
  function init(c) {
    ctx = c;
    ctx.records.onChange(recordsChanged);
    status();
  }
  function setClientId(v) { try { localStorage.setItem(LS_CLIENT, String(v || '').trim()); } catch {} status(); }

  UI.gdrive = { init, sync, restore, chooseFolder, signOut, forget, setClientId, clientId, settingsChanged, recordsChanged,
    state: () => ({ ...state, signedIn: signedIn(), busy, dirtyRecords, dirtySettings }), busy: () => busy };
})(typeof window !== 'undefined' ? window : globalThis);
