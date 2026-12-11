/* トレーナーさん core：AI 連携（送る文章の組み立てと、返事の読み取り）
 * 通信そのもの（fetch / UnityWebRequest）はここには無い。形式は OpenAI 互換の Chat Completions
 * （POST {endpoint}/chat/completions）。Meta の Muse（Model API）・ローカルの Ollama / LM Studio などがこの形式で使える。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};

  const DEFAULT_CHARACTER =
    'あなたは「トレーナーさん」。ユーザーと一緒に筋トレをする、明るくてやさしいトレーナーの女の子です。' +
    '話し方は丁寧語で、親しみやすく、短く。絵文字や顔文字、記号（！？以外）は使いません。医療的な助言はしません。';

  /** 接続先が自分のPCか（外部へ送信するかどうかの表示に使う）。
   *  URL として読み、ホスト名で決める：localhost・127.0.0.1・[::1]・○○.localhost。
   *  （文字の並びだけで見ると、http://localhost:x@外のホスト/ を「PCの中」と取り違える） */
  function isLocal(endpoint) {
    let u;
    try { u = new URL(String(endpoint || '').trim()); } catch { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h.endsWith('.localhost');
  }

  /** エンドポイント（…/v1 でも …/chat/completions でも可）→ 送信先のURL */
  function chatUrl(endpoint) {
    const e = String(endpoint || '').trim().replace(/\/+$/, '');
    return /\/chat\/completions$/.test(e) ? e : `${e}/chat/completions`;
  }
  /** 送信する本文。noThink=true なら「考える過程（思考）は要らない」と伝える（reasoning_effort: "none"）。
   *  考えてから答えるモデル（qwen3 など）は、思考だけで max_tokens を使い切って本文が空になることがあるため。
   *  この項目を受け付けないサーバーにはエラーで断られるので、そのときは呼び出し側が項目なしで送り直す（nextTry） */
  function chatBody(model, messages, maxTokens = 200, noThink = false) {
    const b = { messages, max_tokens: maxTokens, temperature: 0.8 };
    if (model) b.model = model;
    if (noThink) b.reasoning_effort = 'none';
    return b;
  }
  /** 本文に混ざった思考（<think>…</think>）を取り除く。閉じていない <think> は、そこから後ろをすべて捨てる */
  function stripThink(text) {
    return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/i, '').trim();
  }
  /** 応答(JSON) → 本文。形が違えば null（本文が空なら ''） */
  function parseChat(json) {
    const c = json && json.choices && json.choices[0];
    const t = c && c.message && c.message.content;
    if (typeof t === 'string') return stripThink(t);
    if (Array.isArray(t)) return stripThink(t.map((p) => (p && p.text) || '').join('')) || null;
    return null;
  }
  /** 応答(JSON)が「思考で字数を使い切って本文が出なかった」ものか */
  function exhausted(json) {
    const c = json && json.choices && json.choices[0], m = c && c.message;
    if (!m || parseChat(json)) return false;
    return c.finish_reason === 'length' || !!(m.reasoning || m.reasoning_content) || /<think>/i.test(String(m.content || ''));
  }
  /** 送り直しの方針。今の試行 cur = { noThink, maxTokens } と結果 res = { status, json } から、次に試す設定（無ければ null）。
   *  ・思考なしの指定を断られた（400・422）→ 指定を外して同じ字数で
   *  ・本文が空で思考だけ返ってきた → 字数を増やして（6倍、最低 1500）一度だけ */
  function nextTry(cur, res) {
    if (cur.noThink && (res.status === 400 || res.status === 422)) return { noThink: false, maxTokens: cur.maxTokens, grown: cur.grown };
    if (res.status >= 200 && res.status < 300 && !cur.grown && exhausted(res.json)) return { noThink: cur.noThink, maxTokens: Math.max(cur.maxTokens * 6, 1500), grown: true };
    return null;
  }

  /** トレーニング後のひとこと（summary は TC.record.summaryForAI の結果） */
  function resultMessages(character, summary) {
    return [
      { role: 'system', content: character || DEFAULT_CHARACTER },
      { role: 'user', content:
        '今日のトレーニングが終わりました。下の記録を見て、ユーザーにかける言葉を日本語で2文以内（80字以内）で書いてください。' +
        '具体的な数字か種目名を1つ入れて、ほめて、次も続けたくなるように。前置きや説明は不要で、セリフだけを書いてください。\n\n' +
        JSON.stringify(summary) },
    ];
  }
  /** 開始前のひとこと */
  function greetingMessages(character, info) {
    return [
      { role: 'system', content: character || DEFAULT_CHARACTER },
      { role: 'user', content:
        'これからトレーニングを始めます。ユーザーにかける開始のあいさつを日本語で1〜2文（60字以内）で書いてください。セリフだけを書いてください。\n\n' +
        JSON.stringify(info) },
    ];
  }

  /** AI にメニューを作ってもらうための依頼文。
   *  request：ユーザーの希望（文章）、catalog：使えるモーションの一覧（assets/motions/catalog.json の motions）、
   *  base：ひな形にするメニュー（model・common_voice_dir・bgm などを引き継ぐ） */
  function menuPrompt(request, catalog, base) {
    // 有酸素の種目の1拍は、BGM があればその1拍に合わせる
    const bpm = base && base.bgm_bpm, beatOf = (m) => (m.kind === 'cardio' && bpm ? Math.round(60 / bpm * 10000) / 10000 : m.beat_seconds);
    const rows = (catalog || []).filter((m) => m.kind !== 'gesture').map((m) =>
      `- ${m.name} | animation: "motions/${m.file}" | 種類: ${m.kind === 'cardio' ? '有酸素' : '筋トレ'} | tempo_down: ${m.tempo_down}, tempo_up: ${m.tempo_up}` +
      (beatOf(m) ? `, beat_seconds: ${beatOf(m)}` : '') + ` | met: ${m.met}` +
      (m.phase_labels ? ` | phase_labels: ${JSON.stringify(m.phase_labels)}` : '') +
      (m.camera ? ` | camera: "${m.camera}"` : '') + (m.rest_pose ? ` | rest_pose: "${m.rest_pose}"` : '') +
      (m.sensor_signal ? ` | sensor_signal: "${m.sensor_signal}"` : '') + (m.anim_offset ? ` | anim_offset: ${m.anim_offset}` : '') +
      (m.mirror ? ' | 片側だけ動かす種目（sets を偶数にして mirror: "alternate" を付けると左右交互になる）' : ''));
    const head = {};
    for (const k of ['model', 'common_voice_dir', 'bgm', 'bgm_bpm', 'beat_seconds']) if (base && base[k] != null) head[k] = base[k];
    return [
      '筋トレアプリ「トレーナーさん」のメニューJSONを1つ作ってください。',
      '',
      '## 希望',
      request || '（おまかせ。初心者向けに10分くらい）',
      '',
      '## 形式',
      '最上位：menu_name（文字列）、transition_seconds（種目の間の休憩秒数）、items（配列）。' +
      (Object.keys(head).length ? `次の項目はこの値のまま入れてください：${JSON.stringify(head)}` : ''),
      'items の各要素：exercise（表示名）、animation、sets（整数）、reps（1セットの回数・整数）または duration_seconds（1セットの秒数。有酸素向け。reps とは同時に書かない）、' +
      'tempo_down・tempo_up（前半・後半の拍数）、rest_seconds（セット間の休憩秒数）、met、intro_text（始める前に読み上げる、フォームのコツ。60字以内）。',
      '下の一覧にある phase_labels・camera・rest_pose・sensor_signal・anim_offset・beat_seconds は、その種目の行に書いてある値をそのまま入れてください。',
      '有酸素の種目は duration_seconds（20〜40）で、筋トレの種目は reps で書いてください。',
      '',
      '## 使える種目（animation はこの一覧のものだけを使う）',
      ...rows,
      '',
      '## 出力',
      'JSON だけを出力してください（説明文・コメント・```は不要）。',
    ].join('\n');
  }

  /** AI の返事から JSON の部分だけを取り出す（``` で囲まれていても、前後に文章があってもよい）。無ければ null */
  function extractJSON(text) {
    let s = String(text || '');
    const f = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
    if (f) s = f[1];
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    return s.slice(a, b + 1);
  }

  /** セリフとして使う前の整形：前後の「」や改行を取り、長すぎれば切る */
  function cleanLine(text, max = 120) {
    let s = String(text || '').replace(/\s+/g, ' ').trim().replace(/^[「『"]+|[」』"]+$/g, '');
    if (s.length > max) s = s.slice(0, max - 1) + '…';
    return s;
  }

  TC.ai = { DEFAULT_CHARACTER, isLocal, chatUrl, chatBody, stripThink, parseChat, exhausted, nextTry, resultMessages, greetingMessages, menuPrompt, extractJSON, cleanLine };
})(typeof window !== 'undefined' ? window : globalThis);
