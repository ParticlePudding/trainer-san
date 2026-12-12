/* トレーナーさん core：データフォルダ（Google ドライブのパソコン版などが同期するフォルダ）との受け渡しの決まり。
 * ファイルの読み書きそのものは ui/datafolder.js。ここは「どのファイルを使うか」「どちらの設定を残すか」「記録をどうまとめるか」だけ。
 * このアプリ自身は通信しない。フォルダの中身をほかの PC と同期するのは、利用者が入れている同期のアプリ。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  /** 記録・設定を置く、データフォルダの中のフォルダ名（アセットとは分ける。メニューの候補にも出さない） */
  const DATA_DIR = 'trainer-san-data';
  const RECORDS = 'records.json', SETTINGS = 'settings.json';

  /** 記録のファイルか：records.json と、同期のアプリが作る衝突のコピー（「records (1).json」「records-PC名.json」など） */
  function isRecordFile(name) { return /^records\b[^/\\]*\.json$/i.test(String(name || '')); }

  /** アセットとして読まないパス（記録・設定のフォルダ、同期のアプリの作業ファイル） */
  function isPrivatePath(path) {
    const p = String(path || '').replace(/\\/g, '/').toLowerCase();
    return p === DATA_DIR || p.startsWith(DATA_DIR + '/') || /(^|\/)(\.tmp\.drivedownload|\.tmp\.driveupload|\.git)(\/|$)/.test(p) || /(^|\/)desktop\.ini$/.test(p);
  }

  /** 設定をどちらへ合わせるか。local・remote：保存した時刻（ミリ秒。無ければ 0）。
   *  'pull'：フォルダの方が新しい（フォルダの設定を使う）、'push'：手元の方が新しい・同じ（手元をフォルダへ書く）、
   *  'none'：どちらも無い */
  function settingsDirection(localAt, remoteAt, hasLocal, hasRemote) {
    if (!hasRemote && !hasLocal) return 'none';
    if (!hasRemote) return 'push';
    if (!hasLocal) return 'pull';
    return (+remoteAt || 0) > (+localAt || 0) ? 'pull' : 'push';
  }

  /** フォルダへ書く設定から、鍵（API キーなど）にあたる項目を除く。鍵はこの PC のブラウザにだけ置く */
  const SECRET = /(key|token|secret|password|passwd)/i;
  function stripSecrets(obj) {
    if (Array.isArray(obj)) return obj.map(stripSecrets);
    if (!obj || typeof obj !== 'object') return obj;
    const out = {};
    for (const k in obj) if (!SECRET.test(k)) out[k] = stripSecrets(obj[k]);
    return out;
  }

  /** ほかから来た設定（鍵などは抜いてある）に、この端末の鍵・トークン・パスワードを戻す（上書きで消さないため） */
  function keepSecrets(incoming, local) {
    const put = (dst, src) => {
      if (!src || typeof src !== 'object' || Array.isArray(src) || !dst || typeof dst !== 'object') return;
      for (const k in src) {
        if (SECRET.test(k)) dst[k] = src[k];
        else if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && dst[k] && typeof dst[k] === 'object') put(dst[k], src[k]);
      }
    };
    const out = JSON.parse(JSON.stringify(incoming || {}));
    put(out, local);
    return out;
  }

  /** 記録の書類（{ records, cleared_before }）をいくつかまとめる。
   *  ・同じ id の記録は 1 つ（TC.record.merge）
   *  ・どれかの書類で「全部消した」（cleared_before：その時刻より前に始めた記録を消した）とあれば、それより前の記録は除く
   *    （別の PC や衝突のコピーに残っていた記録が、消したあとに戻ってこないように）
   *  戻り値 { records, cleared_before } */
  function mergeRecordDocs(docs) {
    let cleared = '';
    for (const d of docs) if (d && typeof d.cleared_before === 'string' && d.cleared_before > cleared) cleared = d.cleared_before;
    let recs = [];
    for (const d of docs) {
      const list = Array.isArray(d) ? d : d && Array.isArray(d.records) ? d.records : [];
      recs = TC.record.merge(recs, list).records;
    }
    if (cleared) recs = recs.filter((r) => String(r.started_at) >= cleared);
    return cleared ? { records: recs, cleared_before: cleared } : { records: recs };
  }

  /** データフォルダの使い方を、中のファイル（記録・設定のフォルダは除いた相対パス）から決める。
   *  'assets'：メニュー（.json）かモーション（.vrma）がある → フォルダの中身だけでアセットにする（「📁 フォルダを開く」と同じ）
   *  'models'：モデル（.vrm）だけある → 今のアセットはそのまま、モデルの一覧に足す
   *  'none'：どちらも無い → 記録と設定だけを置く */
  function folderMode(paths) {
    const ps = (paths || []).map((p) => String(p).toLowerCase());
    if (ps.some((p) => p.endsWith('.vrma') || (p.endsWith('.json') && !p.endsWith('.schema.json')))) return 'assets';
    if (ps.some((p) => p.endsWith('.vrm'))) return 'models';
    return 'none';
  }
  /** モデルだけを足したときの、一覧での名前の頭（ほかのモデルと区別する） */
  const MODEL_PREFIX = '☁/';

  TC.datafolder = { DATA_DIR, RECORDS, SETTINGS, folderMode, MODEL_PREFIX, isRecordFile, isPrivatePath, settingsDirection, stripSecrets, keepSecrets, mergeRecordDocs };
})(typeof window !== 'undefined' ? window : globalThis);
