/* トレーナーさん ui：AI との通信（OpenAI 互換の Chat Completions）
 * 送る文章の組み立てと返事の読み取りは core/ai.js。ここは fetch だけ。
 * 既定では何も送信しない。設定で接続先を入れ、機能をオンにしたときだけ、その接続先にだけ送る。 */
(function (root) {
  'use strict';
  const UI = root.TrainerUI = root.TrainerUI || {};
  const TC = root.TrainerCore;

  const headersOf = (cfg) => { const h = { 'Content-Type': 'application/json' }; if (cfg.key) h.Authorization = `Bearer ${cfg.key}`; return h; };

  /** cfg = { endpoint, key, model }。返事の本文を返す。失敗したら理由つきの Error。
   *  まず「思考なし」で頼み、断られたら指定を外して、思考だけで本文が空なら字数を増やして送り直す（方針は core/ai.js の nextTry）。
   *  timeoutMs は送り直しを含めた全体の制限時間 */
  async function chat(cfg, messages, maxTokens = 200, timeoutMs = 45000) {
    if (!cfg || !cfg.endpoint) throw new Error('接続先（エンドポイント）が設定されていません');
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), timeoutMs);
    try {
      let cur = { noThink: true, maxTokens, grown: false };
      for (let n = 0; n < 4; n++) {
        let r;
        try {
          r = await fetch(TC.ai.chatUrl(cfg.endpoint), { method: 'POST', headers: headersOf(cfg), body: JSON.stringify(TC.ai.chatBody(cfg.model, messages, cur.maxTokens, cur.noThink)), signal: ac.signal });
        } catch (e) {
          if (e.name === 'AbortError') throw new Error('応答がありません（時間切れ）。初回はモデルの読み込みに時間がかかることがあります');
          throw new Error('つながりません。接続先のURL・サーバーの起動・ブラウザからの接続の許可（CORS）を確認してください');
        }
        let body = null;
        try { body = await r.json(); } catch (e) { if (e.name === 'AbortError') throw new Error('応答がありません（時間切れ）'); }
        const next = TC.ai.nextTry(cur, { status: r.status, json: body });
        if (next) { cur = next; continue; }
        if (!r.ok) {
          const m = body && (body.error?.message || body.error || body.message);
          throw new Error(`エラーが返りました（${r.status}）${m ? '：' + (typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 200) : ''}`);
        }
        const text = TC.ai.parseChat(body);
        if (text) return text;
        if (TC.ai.exhausted(body)) throw new Error('AIが考える過程だけで字数を使い切り、返事が出ませんでした。考えずに答えるモデルに替えるか、モデルの設定で思考（thinking）を切ってください');
        throw new Error('返事を読み取れませんでした（OpenAI 互換の形式ではないようです）');
      }
      throw new Error('返事を読み取れませんでした');
    } finally { clearTimeout(tm); }
  }

  /** モデルをあらかじめ読み込ませておく（返事は使わない）。自分のPCで動かしている AI は、最初の1回だけ読み込みに数十秒かかるため */
  function warm(cfg, timeoutMs = 120000) {
    if (!cfg || !cfg.endpoint) return;
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), timeoutMs);
    fetch(TC.ai.chatUrl(cfg.endpoint), { method: 'POST', headers: headersOf(cfg), body: JSON.stringify(TC.ai.chatBody(cfg.model, [{ role: 'user', content: 'OK' }], 1, true)), signal: ac.signal })
      .then((r) => r.text()).catch(() => {}).finally(() => clearTimeout(tm));
  }

  UI.ai = { chat, warm };
})(window);
