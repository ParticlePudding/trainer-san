/* トレーナーさん core：Google ドライブ（API）との受け渡しの決まり。通信そのものは ui/gdrive.js。
 * スマホ（同期フォルダが無い）のための仕組み。利用者が「Google でサインイン」を押したときだけ、Google と通信する。
 * PC のデータフォルダ（core/datafolder.js）と同じフォルダ・同じファイル名の決まりを使い、PC とスマホの記録・設定をまとめる：
 *   記録：各端末は自分のファイル（スマホは records-<端末>.json、PC は records.json）に書き、読むときは records*.json を全部まとめる
 *   設定：各端末は自分のファイル（settings-<端末>.json、PC は settings.json）に書き、読むときは settings*.json のいちばん新しいものを使う */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  const API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const FOLDER = 'application/vnd.google-apps.folder';
  /** 読み書きの範囲：ドライブ全体（選んだフォルダの中のファイルを読み、記録・設定を書くため。drive.file だと、
   *  ほかの端末やドライブのアプリが置いたファイルを読めない）。アプリが触るのは選んだフォルダの中だけ（このファイルと ui/gdrive.js） */
  const SCOPE = 'https://www.googleapis.com/auth/drive';
  const FIELDS = 'nextPageToken,files(id,name,mimeType,modifiedTime,size,md5Checksum)';

  /** ドライブの検索の式で、文字列を ' で囲むときの書き方（\ と ' に \ を付ける） */
  const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  /** あるフォルダの中身を一覧する URL（ごみ箱は除く。foldersOnly ならフォルダだけ） */
  function listUrl(parentId, opt = {}) {
    let expr = `${q(parentId)} in parents and trashed = false`;
    if (opt.foldersOnly) expr += ` and mimeType = ${q(FOLDER)}`;
    if (opt.name) expr += ` and name = ${q(opt.name)}`;
    const p = new URLSearchParams({ q: expr, fields: FIELDS, pageSize: '1000', orderBy: 'folder,name', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
    if (opt.pageToken) p.set('pageToken', opt.pageToken);
    return `${API}/files?${p}`;
  }
  const mediaUrl = (id) => `${API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  const createUrl = () => `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,modifiedTime,md5Checksum`;
  const updateUrl = (id) => `${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media&supportsAllDrives=true&fields=id,name,modifiedTime,md5Checksum`;
  const folderUrl = () => `${API}/files?supportsAllDrives=true&fields=id,name`;

  /** 新しいファイルを作るときの本文（multipart/related）。戻り値 { body, contentType } */
  function multipart(meta, text, boundary = 'trainer' + Math.random().toString(36).slice(2)) {
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: ${meta.mimeType || 'application/json'}\r\n\r\n${text}\r\n--${boundary}--`;
    return { body, contentType: `multipart/related; boundary=${boundary}` };
  }

  /** 一覧（フォルダ id → 中身）から、選んだフォルダから見た相対パスの一覧を作る。
   *  戻り値 [{ id, path, name, mimeType, modifiedTime, size, md5 }]（フォルダは含まない）。
   *  同じフォルダに同じ名前が 2 つあれば、新しい方だけ（ドライブは同じ名前を許す） */
  function flatten(rootId, byFolder) {
    const out = [], seen = new Set();
    const walk = (id, pre, depth) => {
      if (depth > 12 || seen.has(id)) return; seen.add(id);
      const items = (byFolder[id] || []).slice().sort((a, b) => String(b.modifiedTime).localeCompare(String(a.modifiedTime)));
      const names = new Set();
      for (const f of items) {
        const key = f.name.toLowerCase();
        if (names.has(key)) continue; names.add(key);
        const path = pre + f.name;
        if (f.mimeType === FOLDER) walk(f.id, path + '/', depth + 1);
        else out.push({ id: f.id, path, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, size: +f.size || 0, md5: f.md5Checksum || '' });
      }
    };
    walk(rootId, '', 0);
    return out.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** 端末の中に保存してある写し（cached：{ id → { md5, modifiedTime } }）と、今のドライブの一覧を比べる。
   *  戻り値 { get：取り直すもの, keep：そのまま使えるもの, drop：もう無いので消すもの（id の配列） } */
  function diff(cached, files) {
    const get = [], keep = [], ids = new Set();
    for (const f of files) {
      ids.add(f.id);
      const c = cached && cached[f.id];
      const same = c && (f.md5 ? c.md5 === f.md5 : c.modifiedTime === f.modifiedTime);
      (same ? keep : get).push(f);
    }
    const drop = Object.keys(cached || {}).filter((id) => !ids.has(id));
    return { get, keep, drop };
  }

  /** ドライブのファイルのうち、Google ドキュメントなど（中身を直接読めない形式）は除く */
  const readable = (f) => !/^application\/vnd\.google-apps\./.test(f.mimeType || '');

  /** 端末ごとのファイル名。kind：'records' | 'settings'。device：端末の名前（英数字と - だけにする） */
  function deviceFile(kind, device) {
    const d = String(device || 'phone').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'phone';
    return `${kind}-${d}.json`;
  }
  const isSettingsFile = (name) => /^settings\b[^/\\]*\.json$/i.test(String(name || ''));

  /** 設定の書類（{ savedAt, settings }）のうち、いちばん新しいもの（無ければ null） */
  function newestSettings(docs) {
    let best = null;
    for (const d of docs || []) if (d && d.settings && typeof d.settings === 'object' && (!best || (+d.savedAt || 0) > (+best.savedAt || 0))) best = d;
    return best;
  }

  /** つないだまま、ファイルを取り直すまでの目安（大きいファイルを、毎回取り直さないため。中身が変わったかは md5 で見る） */
  const MAX_FILE = 200 * 1024 * 1024;

  TC.gdrive = { API, UPLOAD, FOLDER, SCOPE, FIELDS, listUrl, mediaUrl, createUrl, updateUrl, folderUrl, multipart, flatten, diff, readable,
    deviceFile, isSettingsFile, newestSettings, MAX_FILE };
})(typeof window !== 'undefined' ? window : globalThis);
