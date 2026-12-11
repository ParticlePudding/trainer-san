/* トレーナーさん core：運動の記録（形式は schema/record.schema.json）
 * 保存場所（localStorage / ファイル / PlayerPrefs）には依存しない。記録の組み立て・集計・書き出しだけを行う。 */
(function (root) {
  'use strict';
  const TC = root.TrainerCore = root.TrainerCore || {};
  const z = (n) => String(n).padStart(2, '0');

  /** 端末の現地時間での日付 'YYYY-MM-DD' */
  function localDate(d) { return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; }
  /** 現地時間のオフセット付き ISO 8601 */
  function localISO(d) {
    const o = -d.getTimezoneOffset(), s = o >= 0 ? '+' : '-', a = Math.abs(o);
    return `${localDate(d)}T${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}${s}${z(Math.floor(a / 60))}:${z(a % 60)}`;
  }

  /** セッションの開始。以後 itemStart → setDone … → finish の順に呼ぶ */
  function start(menuName, date) {
    return {
      version: 1, id: `${localDate(date).replace(/-/g, '')}-${z(date.getHours())}${z(date.getMinutes())}${z(date.getSeconds())}`,
      started_at: localISO(date), date: localDate(date), menu_name: menuName,
      completed: false, duration_s: 0, active_s: 0, kcal: 0, total_reps: 0, fist_bump: false,
      judge: { perfect: 0, good: 0, ok: 0, miss: 0 }, max_combo: 0, items: [], _combo: 0,
    };
  }
  function itemStart(s, exercise, met) {
    s.items.push({ exercise, met, sets: 0, reps: 0, seconds: 0, kcal: 0, skipped: false });
  }
  const cur = (s) => s.items[s.items.length - 1];
  function setDone(s, reps, seconds) {
    const it = cur(s); if (!it) return;
    it.sets++; it.reps += reps; it.seconds += seconds; s.total_reps += reps;
  }
  function itemSkipped(s) { const it = cur(s); if (it) it.skipped = true; }
  function addKcal(s, kcal, toItem) {
    s.kcal += kcal;
    const it = cur(s); if (toItem && it) it.kcal += kcal;
  }
  /** タイミング判定を1回分追加。kind: 'perfect' | 'good' | 'ok' | 'miss' */
  function addJudge(s, kind) {
    s.judge[kind] = (s.judge[kind] || 0) + 1;
    s._combo = kind === 'perfect' || kind === 'good' ? s._combo + 1 : 0;
    s.max_combo = Math.max(s.max_combo, s._combo);
    return s._combo;
  }
  function finish(s, info) {
    const r = { ...s, ...info };
    delete r._combo;
    r.kcal = Math.round(r.kcal * 10) / 10;
    r.duration_s = Math.round(r.duration_s); r.active_s = Math.round(r.active_s);
    r.items = r.items.map((it) => ({ ...it, seconds: Math.round(it.seconds), kcal: Math.round(it.kcal * 10) / 10 }));
    return r;
  }

  /** 集計。today は 'YYYY-MM-DD'。streak は今日（または昨日）まで続いている連続日数 */
  function stats(records, today) {
    const days = new Set(records.map((r) => r.date));
    const dayMs = 86400000, t0 = Date.parse(today + 'T00:00:00Z');
    const has = (k) => days.has(new Date(t0 - k * dayMs).toISOString().slice(0, 10));
    let streak = 0;
    for (let k = has(0) ? 0 : 1; has(k); k++) streak++;
    let best = 0, run = 0, prev = null;
    for (const d of [...days].sort()) {
      const t = Date.parse(d + 'T00:00:00Z');
      run = prev !== null && t - prev === dayMs ? run + 1 : 1;
      best = Math.max(best, run); prev = t;
    }
    let week = 0;
    for (let k = 0; k < 7; k++) if (has(k)) week++;
    const sum = (f) => records.reduce((a, r) => a + (f(r) || 0), 0);
    return {
      sessions: records.length, completed: records.filter((r) => r.completed).length, days: days.size,
      totalSeconds: sum((r) => r.duration_s), totalKcal: Math.round(sum((r) => r.kcal) * 10) / 10, totalReps: sum((r) => r.total_reps),
      streak, bestStreak: best, weekDays: week, fistBumps: records.filter((r) => r.fist_bump).length,
    };
  }

  /** バッジ（実績）。stats から判定する */
  const BADGES = [
    { id: 'first', icon: '🌱', name: 'はじめの一歩', desc: 'はじめて完走', test: (s) => s.completed >= 1 },
    { id: 'streak3', icon: '🔥', name: '三日坊主卒業', desc: '3日連続', test: (s) => s.bestStreak >= 3 },
    { id: 'streak7', icon: '🏅', name: '一週間つづいた', desc: '7日連続', test: (s) => s.bestStreak >= 7 },
    { id: 'streak30', icon: '👑', name: '習慣になった', desc: '30日連続', test: (s) => s.bestStreak >= 30 },
    { id: 'count10', icon: '💪', name: '10回達成', desc: '完走10回', test: (s) => s.completed >= 10 },
    { id: 'count50', icon: '🏆', name: '50回達成', desc: '完走50回', test: (s) => s.completed >= 50 },
    { id: 'kcal1000', icon: '⚡', name: '1000kcal', desc: '合計1000kcal消費', test: (s) => s.totalKcal >= 1000 },
    { id: 'reps1000', icon: '🎯', name: '1000レップ', desc: '合計1000回', test: (s) => s.totalReps >= 1000 },
    { id: 'bump10', icon: '👊', name: 'グータッチ仲間', desc: 'グータッチ10回', test: (s) => s.fistBumps >= 10 },
  ];
  function badges(st) { return BADGES.map((b) => ({ id: b.id, icon: b.icon, name: b.name, desc: b.desc, earned: !!b.test(st) })); }
  /** 今回新しく獲得したバッジ */
  function newBadges(before, after) {
    const had = new Set(badges(before).filter((b) => b.earned).map((b) => b.id));
    return badges(after).filter((b) => b.earned && !had.has(b.id));
  }

  function fmtTime(sec) { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${z(sec % 60)}`; }

  /** SNS 向けの文章 */
  function shareText(r, st, tag = '#トレーナーさん') {
    const lines = [`「${r.menu_name}」${r.completed ? 'を完走！' : 'をやりました'}`,
      `⏱ ${fmtTime(r.duration_s)}　🔥 ${Math.round(r.kcal)}kcal　💪 ${r.total_reps}回`];
    if (st && st.streak >= 2) lines.push(`📅 ${st.streak}日連続`);
    lines.push(tag);
    return lines.join('\n');
  }

  /** AI に渡す用の要約（体重などの個人データは含めない） */
  function summaryForAI(r, st) {
    return {
      menu: r.menu_name, completed: r.completed, minutes: Math.round(r.duration_s / 6) / 10, kcal: Math.round(r.kcal), total_reps: r.total_reps,
      items: r.items.map((it) => ({ exercise: it.exercise, sets: it.sets, reps: it.reps, skipped: it.skipped || undefined })),
      judge: r.judge.perfect + r.judge.good + r.judge.ok + r.judge.miss > 0 ? r.judge : undefined,
      streak_days: st ? st.streak : undefined, total_sessions: st ? st.sessions : undefined,
    };
  }

  function toCSV(records) {
    // 表計算ソフトが式として実行しないよう、= + - @ で始まる文字は ' を前に付ける
    const q = (v) => { const t = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`; };
    const head = 'started_at,menu_name,completed,duration_s,active_s,kcal,total_reps,perfect,good,ok,miss,max_combo,fist_bump,items';
    const rows = records.map((r) => [r.started_at, q(r.menu_name), r.completed, r.duration_s, r.active_s, r.kcal, r.total_reps,
      r.judge?.perfect ?? 0, r.judge?.good ?? 0, r.judge?.ok ?? 0, r.judge?.miss ?? 0, r.max_combo ?? 0, !!r.fist_bump,
      q(r.items.map((it) => `${it.exercise}×${it.reps}`).join(' / '))].join(','));
    return '﻿' + [head, ...rows].join('\r\n');
  }

  /** 読み込んだ記録の最低限の検査（インポート用） */
  function isRecord(r) {
    return !!r && typeof r === 'object' && typeof r.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') &&
      typeof r.menu_name === 'string' && Array.isArray(r.items) && typeof r.duration_s === 'number';
  }
  /** 読み込んだ記録を、決まった形に直す。記録として読めないものは null。
   *  手で直したファイルや、ほかの人が作ったファイルを取り込んでも、表示・集計・書き出しが止まらないようにする
   *  （数のはずの項目に文字が入っていれば 0、items の中の壊れた行は捨てる、started_at が無ければ日付から作る） */
  function normalize(r) {
    if (!isRecord(r)) return null;
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
    const j = r.judge && typeof r.judge === 'object' ? r.judge : {};
    return {
      ...r,
      started_at: typeof r.started_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(r.started_at) ? r.started_at : `${r.date}T00:00:00`,
      completed: !!r.completed, duration_s: num(r.duration_s), active_s: num(r.active_s), kcal: num(r.kcal), total_reps: num(r.total_reps), fist_bump: !!r.fist_bump,
      judge: { perfect: num(j.perfect), good: num(j.good), ok: num(j.ok), miss: num(j.miss) }, max_combo: num(r.max_combo),
      items: r.items.filter((it) => it && typeof it === 'object' && !Array.isArray(it)).map((it) => ({
        ...it, exercise: String(it.exercise ?? ''), sets: num(it.sets), reps: num(it.reps), seconds: num(it.seconds), kcal: num(it.kcal), skipped: !!it.skipped })),
    };
  }
  /** 既存の記録に取り込む（id が同じものは上書きしない）。日付順に並べて返す */
  function merge(existing, incoming) {
    const ids = new Set(existing.map((r) => r.id));
    const add = [];
    for (const x of incoming) { const r = normalize(x); if (r && !ids.has(r.id)) { ids.add(r.id); add.push(r); } }
    return { records: [...existing, ...add].sort((a, b) => (a.started_at < b.started_at ? -1 : 1)), added: add.length };
  }

  TC.record = { localDate, localISO, start, itemStart, setDone, itemSkipped, addKcal, addJudge, finish, stats, BADGES, badges, newBadges,
    fmtTime, shareText, summaryForAI, toCSV, isRecord, normalize, merge };
})(typeof window !== 'undefined' ? window : globalThis);
