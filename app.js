/* 英语试卷复盘 P2 — SAMPLE ONLY
   所有数据来自 window.EN_PAPER_SAMPLE，全部是 sample_only 占位数据。 */
(function () {
  'use strict';

  const DATA = window.EN_PAPER_SAMPLE;
  if (!DATA) throw new Error('sample paper data missing');

  const APP_ID = 'english-paper-review-p2';
  const DB_NAME = 'english-paper-review-p2';
  const LS_KEY = 'english-paper-review-p2-state';

  const STATUS_LABEL = { new: '未重做', review: '复习中', archived: '已归档' };
  const RESULT_LABEL = { correct: '会了', partial: '半会', wrong: '不会' };
  const ERROR_TYPES = [
    { key: 'word', label: '词不认识', quick: ['关键词不认识', '熟词生义', '词组没认出', '选项词不认识'] },
    { key: 'sentence', label: '句子没看懂', quick: ['长句没拆开', '指代没弄清', '转折没看懂', '从句没看懂'] },
    { key: 'grammar', label: '语法/结构', quick: ['时态没判断', '非谓语没判断', '从句连接词', '词性/形式错'] },
    { key: 'logic', label: '逻辑/选项', quick: ['转折没抓', '因果没对上', '选项偷换', '主旨偏了'] },
    { key: 'careless', label: '粗心/看错', quick: ['题干看错', '选项看串', '抄错答案', '漏看 NOT'] },
    { key: 'time', label: '时间/猜', quick: ['时间不够', '纯猜', '没定位就选', '犹豫太久'] }
  ];
  const ERROR_LABEL = {}; ERROR_TYPES.forEach(t => { ERROR_LABEL[t.key] = t.label; });
  const SECTION_OPTIONS = [
    { key: 'reading', label: '阅读' }, { key: 'sevenfive', label: '七选五' }, { key: 'cloze', label: '完形' },
    { key: 'grammar', label: '语法填空' }, { key: 'listening', label: '听力' }
  ];
  const SECTION_LABEL = {}; SECTION_OPTIONS.forEach(t => { SECTION_LABEL[t.key] = t.label; });

  let state = null;
  let ui = { name: 'boot', params: {} };
  let redo = null;
  let wrongForm = null;
  let paperForm = null;
  let toast = '';
  let storageStatus = 'unknown';

  // ---------- date helpers ----------
  function pad2(n) { return String(n).padStart(2, '0'); }
  function dateKey(value) {
    const d = value ? new Date(value) : new Date();
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function dateFromKey(key) { const a = String(key).split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); }
  function formatDateKey(key) {
    if (!key) return '';
    const d = dateFromKey(key);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日（' + ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()] + '）';
  }
  function currentWeekendSaturday(from) {
    const d = from ? new Date(from) : new Date();
    const day = d.getDay();
    const diff = day === 6 ? 0 : (day === 0 ? 1 : day + 1);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - diff, 0, 0, 0, 0);
  }
  function currentWeekendSaturdayKey(from) { return dateKey(currentWeekendSaturday(from)); }
  function reviewSaturdayKey(weeks, from) {
    const d = currentWeekendSaturday(from);
    d.setDate(d.getDate() + 7 * weeks);
    return dateKey(d);
  }
  function nextWeekendStart(from) {
    const d = currentWeekendSaturday(from);
    d.setDate(d.getDate() + 7);
    return d.getTime();
  }

  // ---------- storage ----------
  function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }
  function uid(prefix) { return prefix + '_' + Date.now() + '_' + Math.floor(Math.random() * 100000); }

  function openIDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('no indexedDB'));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('state')) req.result.createObjectStore('state'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbGet() {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readonly');
      const r = tx.objectStore('state').get('main');
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => reject(r.error);
    });
  }
  async function idbSet(val) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite');
      tx.objectStore('state').put(val, 'main');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }
  async function loadState() {
    try { const v = await idbGet(); if (v) return v; } catch (e) {}
    try { const raw = localStorage.getItem(LS_KEY); if (raw) return JSON.parse(raw); } catch (e) {}
    return null;
  }
  function normalizeState(s) {
    if (!s) return s;
    if (!Array.isArray(s.papers)) s.papers = [];
    if (!Array.isArray(s.wrongItems)) s.wrongItems = [];
    if (!Array.isArray(s.reviewLogs)) s.reviewLogs = [];
    if (!s.settings) s.settings = { snoozeUntil: null };
    if (typeof s.lastBackupAt === 'undefined') s.lastBackupAt = null;
    s.schemaVersion = 1;
    return s;
  }
  function saveState() {
    try { idbSet(state).catch(() => {}); } catch (e) {}
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {}
  }
  async function detectStorage() {
    try {
      const db = await openIDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('state', 'readwrite');
        tx.objectStore('state').put({ probe: 1 }, '__probe__');
        tx.oncomplete = () => { try { const tx2 = db.transaction('state', 'readwrite'); tx2.objectStore('state').delete('__probe__'); } catch (e) {} resolve(); };
        tx.onerror = () => reject(tx.error);
      });
      storageStatus = 'idb'; return;
    } catch (e) {}
    try { localStorage.setItem('__paper_probe__', '1'); localStorage.removeItem('__paper_probe__'); storageStatus = 'local'; return; } catch (e) {}
    storageStatus = 'none';
  }
  function storageText() {
    if (storageStatus === 'idb') return 'IndexedDB 可用';
    if (storageStatus === 'local') return 'IndexedDB 不可用，已降级 localStorage 可用';
    if (storageStatus === 'none') return '存储不可用，请换浏览器';
    return '检测中';
  }

  // ---------- state factories ----------
  function emptyState() {
    return { schemaVersion: 1, createdAt: new Date().toISOString(), lastBackupAt: null,
      settings: { snoozeUntil: null }, papers: [], wrongItems: [], reviewLogs: [] };
  }
  function sampleState(now) {
    const d = now ? new Date(now) : new Date();
    const s = emptyState();
    s.papers = deepCopy(DATA.papers).map(p => Object.assign({}, p, { date: dateKey(d), createdAt: new Date(d.getTime() - 3600000).toISOString() }));
    s.wrongItems = deepCopy(DATA.wrongItems).map((w, i) => {
      const out = Object.assign({}, w);
      out.createdAt = new Date(d.getTime() - (i + 1) * 60000).toISOString();
      if (out.status === 'new') out.nextReviewWeekend = currentWeekendSaturdayKey(d);
      else if (out.status === 'review') out.nextReviewWeekend = out.lastResult === 'correct' ? reviewSaturdayKey(2, d) : currentWeekendSaturdayKey(d);
      else out.nextReviewWeekend = null;
      if (out.reviewCount > 0) out.lastReviewedAt = new Date(d.getTime() - 1800000).toISOString();
      return out;
    });
    s.reviewLogs = [];
    return s;
  }
  function createInitialState() { return sampleState(new Date()); }
  function hasSampleData(s) {
    s = s || state;
    return s.papers.some(p => String(p.id).indexOf('paper.sample') === 0) || s.wrongItems.some(w => String(w.id).indexOf('wi.sample') === 0);
  }
  function clearSampleFromState(s) {
    s.papers = s.papers.filter(p => String(p.id).indexOf('paper.sample') !== 0);
    s.wrongItems = s.wrongItems.filter(w => String(w.id).indexOf('wi.sample') !== 0);
    s.reviewLogs = s.reviewLogs.filter(l => String(l.id).indexOf('log.sample') !== 0);
    return s;
  }

  // ---------- queries / rules ----------
  function paperById(id, s) { s = s || state; return s.papers.find(p => p.id === id); }
  function wrongById(id, s) { s = s || state; return s.wrongItems.find(w => w.id === id); }
  function wrongsForPaper(paperId, s) { s = s || state; return s.wrongItems.filter(w => w.paperId === paperId); }
  function recountPaper(paperId, s) { s = s || state; const p = paperById(paperId, s); if (p) p.wrongCount = wrongsForPaper(paperId, s).length; }
  function isDue(w, now) {
    if (!w || w.status === 'archived') return false;
    if (w.status === 'new') return true;
    if (!w.nextReviewWeekend) return true;
    return w.nextReviewWeekend <= dateKey(now || new Date());
  }
  function dueItems(s, now) {
    s = s || state;
    return s.wrongItems.filter(w => isDue(w, now)).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }
  function askItems(s) { s = s || state; return s.wrongItems.filter(w => w.needAsk && w.status !== 'archived'); }
  function computeClosedRate(s) {
    s = s || state;
    const reviewed = s.wrongItems.filter(w => (w.reviewCount || 0) > 0);
    const numerator = reviewed.filter(w => w.status === 'archived' || w.lastResult === 'correct').length;
    const denominator = reviewed.length;
    return { numerator: numerator, denominator: denominator, rate: denominator ? Math.round(numerator / denominator * 100) : null };
  }
  function topErrorTypes(s, limit) {
    s = s || state; limit = limit || 2;
    const cutoff = Date.now() - 28 * 24 * 3600 * 1000;
    let pool = s.wrongItems.filter(w => w.status !== 'archived' && Date.parse(w.createdAt || 0) >= cutoff);
    if (!pool.length) pool = s.wrongItems.filter(w => w.status !== 'archived');
    if (!pool.length) pool = s.wrongItems;
    const counts = {}; ERROR_TYPES.forEach(t => { counts[t.key] = 0; });
    pool.forEach(w => { if (counts[w.errorType] !== undefined) counts[w.errorType]++; });
    return ERROR_TYPES.map((t, i) => ({ key: t.key, label: t.label, count: counts[t.key], i: i }))
      .filter(x => x.count > 0)
      .sort((a, b) => b.count - a.count || a.i - b.i)
      .slice(0, limit);
  }
  function sectionCounts(s) {
    s = s || state;
    const counts = {}; SECTION_OPTIONS.forEach(o => { counts[o.key] = 0; });
    s.wrongItems.filter(w => w.status !== 'archived').forEach(w => { if (counts[w.section] !== undefined) counts[w.section]++; });
    return SECTION_OPTIONS.map(o => ({ key: o.key, label: o.label, count: counts[o.key] })).filter(x => x.count > 0);
  }
  function getLatestPaper(s) {
    s = s || state;
    const list = s.papers.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return list[0] || null;
  }
  function getWeekPaper(s) {
    s = s || state;
    const wk = currentWeekendSaturdayKey();
    return s.papers.find(p => p.autoWeek && p.weekKey === wk) || null;
  }
  function getOrCreateWeekPaper() {
    let p = getWeekPaper();
    if (p) return p;
    const wk = currentWeekendSaturdayKey();
    p = { id: 'paper.week.' + wk, title: '本周试卷', date: dateKey(new Date()), totalScore: null, wrongCount: 0, note: '', createdAt: new Date().toISOString(), autoWeek: true, weekKey: wk };
    state.papers.unshift(p); saveState();
    return p;
  }
  function weekendStats(s, now) {
    s = s || state; now = now || new Date();
    const wk = currentWeekendSaturdayKey(now);
    const thisWeekNew = s.wrongItems.filter(w => dateKey(w.createdAt) >= wk).length;
    const thisWeekDone = s.wrongItems.filter(w => w.lastReviewedAt && dateKey(w.lastReviewedAt) >= wk).length;
    const due = dueItems(s, now).length;
    const ask = askItems(s).length;
    return { newThisWeekend: thisWeekNew, doneThisWeekend: thisWeekDone, due: due, ask: ask, closed: computeClosedRate(s) };
  }

  function validateWrongForm(f) {
    const miss = [];
    if (!f.section) miss.push('题型');
    if (!String(f.questionNo || '').trim()) miss.push('题号');
    if (!f.errorType) miss.push('错因');
    return miss;
  }
  function makeWrongItem(paperId, f, now) {
    const d = now ? new Date(now) : new Date();
    return {
      id: uid('wi'), paperId: paperId,
      questionNo: String(f.questionNo || '').trim(), section: f.section || 'reading',
      questionType: String(f.questionType || '').trim(),
      myAnswer: String(f.myAnswer || '').trim(), correctAnswer: String(f.correctAnswer || '').trim(),
      errorType: f.errorType, reason: String(f.reason || '').trim(),
      keySentence: String(f.keySentence || '').trim(), explanationNote: String(f.explanationNote || '').trim(),
      needAsk: !!f.needAsk, photoDataUrl: f.photoDataUrl || null, photoName: f.photoName || '',
      status: 'new', consecutivePass: 0, reviewCount: 0,
      lastResult: null, nextReviewWeekend: currentWeekendSaturdayKey(d), lastReviewedAt: null,
      createdAt: d.toISOString()
    };
  }
  function addWrongItem(paperId, f, now) {
    const item = makeWrongItem(paperId, f, now);
    state.wrongItems.push(item); recountPaper(paperId); saveState();
    return item;
  }
  function addPaper(f) {
    const now = new Date();
    const fallbackN = state.papers.filter(p => String(p.id).indexOf('paper.sample') !== 0).length + 1;
    const title = String(f.title || '').trim() || ('星火英语 第 ' + fallbackN + ' 套');
    const scoreRaw = String(f.totalScore == null ? '' : f.totalScore).trim();
    const totalScore = scoreRaw === '' ? null : (isNaN(Number(scoreRaw)) ? null : Number(scoreRaw));
    const p = { id: uid('paper'), title: title, date: f.date || dateKey(now), totalScore: totalScore, wrongCount: 0, note: String(f.note || '').trim(), createdAt: now.toISOString() };
    state.papers.push(p); saveState();
    return p;
  }
  function applyRedoToState(s, item, result, needAskFlag, now) {
    const d = now ? new Date(now) : new Date();
    item.reviewCount = (item.reviewCount || 0) + 1;
    item.lastReviewedAt = d.toISOString();
    item.lastResult = result;
    if (result === 'correct') {
      item.consecutivePass = (item.consecutivePass || 0) + 1;
      item.needAsk = false;
      if (item.consecutivePass >= 2) { item.status = 'archived'; item.nextReviewWeekend = null; }
      else { item.status = 'review'; item.nextReviewWeekend = reviewSaturdayKey(2, d); }
    } else {
      item.consecutivePass = 0; item.status = 'review';
      item.nextReviewWeekend = reviewSaturdayKey(1, d);
      item.needAsk = !!needAskFlag;
    }
    if (!Array.isArray(s.reviewLogs)) s.reviewLogs = [];
    s.reviewLogs.push({ id: uid('log'), wrongItemId: item.id, result: result, needAsk: item.needAsk, at: d.toISOString(), consecutivePass: item.consecutivePass, status: item.status });
    return item;
  }
  function applyRedo(item, result, needAskFlag) { applyRedoToState(state, item, result, needAskFlag, new Date()); saveState(); }

  // ---------- backup ----------
  function buildBackupFromState(s) { return { app: APP_ID, schemaVersion: 1, exportedAt: new Date().toISOString(), state: deepCopy(s) }; }
  function buildBackup() { return buildBackupFromState(state); }
  function validateBackup(o) {
    return !!(o && o.app === APP_ID && o.schemaVersion === 1 && o.state && o.state.schemaVersion === 1 && Array.isArray(o.state.papers) && Array.isArray(o.state.wrongItems));
  }
  function backupReminderDue() {
    if (state.settings.snoozeUntil && Date.now() < state.settings.snoozeUntil) return false;
    if (!state.lastBackupAt) return true;
    return dateKey(state.lastBackupAt) < currentWeekendSaturdayKey();
  }
  function doExport() {
    const obj = buildBackup(); const text = JSON.stringify(obj, null, 2);
    state.lastBackupAt = new Date().toISOString(); saveState();
    try {
      const blob = new Blob([text], { type: 'application/json' });
      const u = URL.createObjectURL(blob); const a = document.createElement('a');
      a.href = u; a.download = 'paper-review-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 1000);
    } catch (e) {}
    window.__lastBackupText = text;
    toast = '已导出 backup.json，发给哥哥'; render();
  }
  function applyBackupObject(o) {
    if (!validateBackup(o)) { alert('不是有效的 backup.json'); return false; }
    state = normalizeState(o.state); saveState(); ui = { name: 'home', params: {} }; toast = '已从 backup.json 恢复'; render(); return true;
  }
  function importBackupText(text) {
    try { const o = JSON.parse(String(text || '')); return applyBackupObject(o); } catch (e) { alert('JSON 解析失败'); return false; }
  }
  function doImport(file) {
    const r = new FileReader();
    r.onload = () => { try { applyBackupObject(JSON.parse(r.result)); } catch (e) { alert('JSON 解析失败'); } };
    r.readAsText(file);
  }
  function copyTextFallback(text) {
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
    } catch (e) { return false; }
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => true).catch(() => copyTextFallback(text));
    return Promise.resolve(copyTextFallback(text));
  }

  // ---------- view helpers ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function topBanner() { return '<div class="sample-banner">P2 英语试卷复盘 · 本地离线 · SAMPLE ONLY 演示</div>'; }
  function bottomNav() { return '<nav class="bottom-nav"><button data-action="go-home">首页</button><button data-action="go-papers">试卷</button><button data-action="start-redo">重做</button><button data-action="go-stats">统计</button><button data-action="go-backup">备份</button></nav>'; }
  function statusChip(status) { const cls = status === 'archived' ? 'good' : (status === 'new' ? 'bad' : 'mid'); return '<span class="chip ' + cls + '">' + esc(STATUS_LABEL[status] || status) + '</span>'; }
  function resultChip(r) { if (!r) return '<span class="chip gray">还没重做</span>'; return '<span class="chip ' + (r === 'correct' ? 'good' : (r === 'partial' ? 'mid' : 'bad')) + '">' + esc(RESULT_LABEL[r] || r) + '</span>'; }
  function sectionLabel(k) { return SECTION_LABEL[k] || k || ''; }
  function errorLabel(k) { return ERROR_LABEL[k] || k || ''; }
  function samplePill(p) { return String(p.id).indexOf('paper.sample') === 0 ? ' <span class="pill sample">SAMPLE</span>' : ''; }

  // ---------- views ----------
  function renderHome() {
    const ws = weekendStats(); const top = topErrorTypes(); const latest = getWeekPaper() || getLatestPaper();
    let s = '<header class="top"><div><div class="kicker">英语 · 本周末</div><h1>试卷复盘</h1></div><button class="linkbtn" data-action="go-settings">设置</button></header>';
    s += '<p class="muted">请用手机自带浏览器打开：别在微信里点链接，复制链接到自带浏览器。</p>';
    if (storageStatus === 'none') s += '<div class="warn">⚠ 存储自检：本机浏览器无法保存进度，请换浏览器（手机自带浏览器 / Chrome）。</div>';
    else s += '<p class="muted">存储自检：' + esc(storageText()) + '</p>';
    if (hasSampleData()) s += '<div class="warn">当前含样例数据（SAMPLE ONLY）。正式使用前请到「设置 → 清空样例数据」。</div>';
    if (backupReminderDue()) s += '<div class="warn">⚠ 本周末还没备份 <button data-action="export-backup">导出 backup.json</button> <button data-action="snooze-backup">下周末再提醒</button></div>';
    s += '<section class="card big"><div class="kicker">本周末概况</div><div class="stat-grid">'
      + '<div class="stat"><b>' + ws.due + '</b><span>待重做</span></div>'
      + '<div class="stat"><b>' + ws.ask + '</b><span>待问</span></div>'
      + '<div class="stat"><b>' + (ws.closed.rate === null ? '—' : ws.closed.rate + '%') + '</b><span>错题闭环率</span></div></div>'
      + '<p class="muted">本周新错题 ' + ws.newThisWeekend + ' · 已重做 ' + ws.doneThisWeekend + ' · 已重做错题 ' + ws.closed.denominator + '</p>'
      + '<div class="action-row"><button class="primary" data-action="start-wrong-entry">快速录错题</button><button data-action="start-redo">开始重做</button><button data-action="go-ask">待问筛查</button></div></section>';
    if (top.length) {
      s += '<section class="card top-pick"><div class="kicker">先盯 2 个错因</div><h2>本周末先盯</h2>'
        + top.map(t => '<div class="row"><span>' + esc(t.label) + '</span><span>' + t.count + ' 题</span></div>').join('')
        + '<button data-action="go-stats">看统计 →</button></section>';
    } else {
      s += '<section class="card"><div class="kicker">先盯 2 个错因</div><p class="muted">还没有错题；先录入本周试卷。</p></section>';
    }
    if (latest) {
      const wc = wrongsForPaper(latest.id).length;
      s += '<section class="card"><div class="kicker">本周试卷</div><h2>' + esc(latest.title) + samplePill(latest) + '</h2><p class="muted">' + esc(latest.date || '') + (latest.totalScore != null ? ' · 总分 ' + esc(latest.totalScore) : '') + ' · 错题 ' + wc + ' 道</p><div class="action-row"><button class="primary" data-action="start-wrong-entry" data-paper-id="' + esc(latest.id) + '">快速录错题</button><button data-action="go-papers">全部试卷</button></div></section>';
    } else {
      s += '<section class="card"><div class="kicker">本周试卷</div><p class="muted">还没有试卷。</p><button class="primary" data-action="go-paper-new">录入本周试卷</button></section>';
    }
    s += '<p class="muted">周末流程：① 录错题 → ② 遮答案重做 → ③ 导出备份。只在周末使用，工作日不用打开。</p>';
    return s;
  }

  function sortedPapers() { return state.papers.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))); }
  function renderPapers() {
    let s = '<header class="top"><h1>试卷</h1><button class="primary" data-action="go-paper-new">+ 录入试卷</button></header>';
    const list = sortedPapers();
    if (!list.length) return s + '<div class="card">还没有试卷。先录入最近做过的星火英语试卷。</div>';
    list.forEach(p => {
      const wc = wrongsForPaper(p.id).length;
      s += '<div class="card"><div class="kicker">' + esc(p.date || '') + '</div><h2>' + esc(p.title) + samplePill(p) + '</h2><p class="muted">' + (p.totalScore != null ? '总分 ' + esc(p.totalScore) + ' · ' : '') + '错题 ' + wc + ' 道' + (p.note ? ' · ' + esc(p.note) : '') + '</p><div class="action-row"><button class="primary" data-action="start-wrong-entry" data-paper-id="' + esc(p.id) + '">录错题</button><button data-action="start-redo-paper" data-paper-id="' + esc(p.id) + '">重做该卷</button></div></div>';
    });
    return s;
  }

  function defaultPaperForm() {
    const n = state.papers.filter(p => String(p.id).indexOf('paper.sample') !== 0).length + 1;
    return { title: '星火英语 第 ' + n + ' 套', date: dateKey(new Date()), totalScore: '', note: '' };
  }
  function renderPaperNew() {
    const f = paperForm || defaultPaperForm();
    return '<header class="top"><button class="linkbtn" data-action="go-papers">← 试卷</button></header>'
      + '<section class="card"><h1>试卷录入</h1><p class="muted">只录入最近做过的一张；其余字段都可以不填。</p>'
      + '<div class="field"><label>试卷名</label><input type="text" data-pfield="title" value="' + esc(f.title) + '" placeholder="星火英语 第 __ 套"></div>'
      + '<div class="field"><label>日期</label><input type="date" data-pfield="date" value="' + esc(f.date) + '"></div>'
      + '<div class="field"><label>总分（选填）</label><input type="number" data-pfield="totalScore" value="' + esc(f.totalScore) + '" placeholder="如 72"></div>'
      + '<div class="field"><label>备注（选填）</label><textarea data-pfield="note" placeholder="如：老师讲评只记了阅读 3 题">' + esc(f.note) + '</textarea></div>'
      + '<div class="action-row"><button class="primary" data-action="save-paper-wrong">保存并录错题</button><button data-action="save-paper-only">只保存</button></div></section>';
  }

  function newWrongForm(paperId) {
    return { paperId: paperId, questionNo: '', section: '', questionType: '', myAnswer: '', correctAnswer: '', errorType: '', reason: '', keySentence: '', explanationNote: '', needAsk: false, photoDataUrl: null, photoName: '', _optOpen: false };
  }
  function focusQuestionNo() { try { const el = document.getElementById('questionNoInput'); if (el) el.focus(); } catch (e) {} }
  function captureOptOpen() { try { const el = document.getElementById('optionalBox'); if (el && wrongForm) wrongForm._optOpen = !!el.open; } catch (e) {} }
  function startWrongEntry(paperId) {
    const pid = paperId || getOrCreateWeekPaper().id;
    if (!paperById(pid)) { toast = '先选一张试卷'; render(); return; }
    wrongForm = newWrongForm(pid); ui = { name: 'wrong_new', params: { paperId: pid } }; render(); setTimeout(focusQuestionNo, 0);
  }
  function renderWrongNew() {
    if (!wrongForm) return renderHome();
    const p = paperById(wrongForm.paperId); if (!p) return renderHome();
    const type = ERROR_TYPES.find(t => t.key === wrongForm.errorType);
    const count = wrongsForPaper(p.id).length;
    let s = '<header class="top"><button class="linkbtn" data-action="go-home">← 首页</button></header>'
      + '<div class="qhead">10 秒快捷录错题 · ' + esc(p.title) + ' · 已录 ' + count + ' 题</div>'
      + '<section class="card">'
      + '<div class="field"><label>题型（必填，5 选 1）</label><div class="big-grid">' + SECTION_OPTIONS.map(o => '<button class="big-btn ' + (wrongForm.section === o.key ? 'active' : '') + '" data-action="pick-section" data-section="' + o.key + '">' + esc(o.label) + '</button>').join('') + '</div></div>'
      + '<div class="field"><label>题号（必填，数字）</label><input id="questionNoInput" type="text" inputmode="numeric" pattern="[0-9]*" data-wfield="questionNo" value="' + esc(wrongForm.questionNo) + '" placeholder="如 24 / 41 / 62"></div>'
      + '<div class="field"><label>错因（必填，6 选 1）</label><div class="error-grid">' + ERROR_TYPES.map(t => '<button class="error-btn ' + (wrongForm.errorType === t.key ? 'active' : '') + '" data-action="pick-error" data-error="' + t.key + '">' + esc(t.label) + '</button>').join('') + '</div></div>';
    if (type) {
      s += '<div class="field"><label>快捷理由（选填，点一下自动填入）</label><div class="quick-tags">'
        + type.quick.map(tag => '<button class="tag ' + (wrongForm.reason === tag ? 'active' : '') + '" data-action="quick-reason" data-tag="' + esc(tag) + '">' + esc(tag) + '</button>').join('')
        + '</div></div>';
    }
    s += '<details class="optional-box" id="optionalBox"' + (wrongForm._optOpen ? ' open' : '') + '><summary>补充（选填）</summary>'
      + '<div class="grid2"><div class="field"><label>我的答案</label><input type="text" data-wfield="myAnswer" value="' + esc(wrongForm.myAnswer) + '" placeholder="B"></div><div class="field"><label>正确答案</label><input type="text" data-wfield="correctAnswer" value="' + esc(wrongForm.correctAnswer) + '" placeholder="C"></div></div>'
      + '<div class="field"><label>一句话错因</label><input type="text" data-wfield="reason" value="' + esc(wrongForm.reason) + '" placeholder="点上面的快捷理由，或自己写一句"></div>'
      + '<div class="field"><label>questionType（选填）</label><input type="text" data-wfield="questionType" value="' + esc(wrongForm.questionType) + '" placeholder="细节 / 主旨 / 推断（选填）"></div>'
      + '<div class="field"><label>关键句 / 题干</label><textarea data-wfield="keySentence" placeholder="只抄影响做题的那一句">' + esc(wrongForm.keySentence) + '</textarea></div>'
      + '<div class="field"><label>答案册解析</label><textarea data-wfield="explanationNote" placeholder="只抄 1 句：为什么选这个">' + esc(wrongForm.explanationNote) + '</textarea></div>'
      + '<label class="checkline"><input type="checkbox" data-wfield="needAsk"' + (wrongForm.needAsk ? ' checked' : '') + '> 这题要先问（待问）</label>'
      + '<div class="field"><label>拍照留证（选填，最多 1 张，不识别）</label><input type="file" id="photoInput" accept="image/*" capture="environment">'
      + (wrongForm.photoDataUrl ? '<div class="photo-preview"><img src="' + esc(wrongForm.photoDataUrl) + '" alt="拍照留证"><button class="small" data-action="clear-photo">删除照片</button></div>' : '')
      + '</div>'
      + '</details>'
      + '<div class="action-row"><button class="primary" data-action="save-wrong-more">保存，下一题</button><button data-action="save-wrong-redo">保存并去重做</button><button data-action="save-wrong-home">保存，回首页</button></div></section>';
    return s;
  }

  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type || file.type.indexOf('image/') !== 0) return reject(new Error('not image'));
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          try {
            const maxSide = 720;
            let w = img.width, h = img.height;
            if (w > maxSide || h > maxSide) { const scale = maxSide / Math.max(w, h); w = Math.round(w * scale); h = Math.round(h * scale); }
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, w, h);
            resolve({ dataUrl: c.toDataURL('image/jpeg', 0.58), name: file.name || 'photo.jpg', width: w, height: h });
          } catch (e) { reject(e); }
        };
        img.onerror = () => reject(new Error('image load failed'));
        img.src = reader.result;
      };
      reader.onerror = () => reject(reader.error || new Error('read failed'));
      reader.readAsDataURL(file);
    });
  }
  function handlePhotoFile(file) {
    captureOptOpen();
    compressImageFile(file).then(p => { if (!wrongForm) return; wrongForm.photoDataUrl = p.dataUrl; wrongForm.photoName = p.name; toast = '照片已压缩保存（不识别）'; render(); }).catch(() => { toast = '照片处理失败，可跳过（选填）'; render(); });
  }

  function ensureRedoCurrent() {
    if (!redo) return null;
    let changed = false;
    while (redo.index < redo.ids.length) {
      const w = wrongById(redo.ids[redo.index]);
      if (w && w.status !== 'archived') {
        if (changed) { redo.revealed = false; redo.needAsk = !!w.needAsk; }
        return w;
      }
      redo.index++; changed = true;
    }
    return null;
  }
  function renderRedo() {
    const item = ensureRedoCurrent();
    if (!item) return renderRedoDone();
    const p = paperById(item.paperId); const total = redo.ids.length;
    let s = '<header class="top"><button class="linkbtn" data-action="go-home">← 首页</button><button class="linkbtn" data-action="go-ask">待问筛查（' + askItems().length + '）</button></header>'
      + '<div class="qhead">遮答案重做 · ' + (redo.index + 1) + '/' + total + '</div>'
      + '<section class="card qcard"><div class="kicker">' + esc(p ? p.title : '') + ' · ' + esc(item.questionNo) + '</div>'
      + '<p class="qtext">' + esc(item.questionNo) + '</p>'
      + '<p class="muted">' + esc(sectionLabel(item.section)) + (item.questionType ? ' · ' + esc(item.questionType) : '') + '</p>'
      + (item.keySentence ? '<div class="rule"><b>关键句：</b>' + esc(item.keySentence) + '</div>' : '');
    if (!redo.revealed) {
      s += '<p class="muted">请拿原卷，找到这道题，先自己做一遍；不要看答案。</p><button class="primary" data-action="redo-reveal">看答案</button>';
    } else {
      s += '<div class="rule"><b>我的答案：</b>' + (item.myAnswer ? esc(item.myAnswer) : '<span class="muted">未填（选填）</span>') + '　<b>正确答案：</b>' + (item.correctAnswer ? esc(item.correctAnswer) : '<span class="muted">未填（选填）</span>') + '</div>'
        + '<p><b>错因：</b>' + esc(errorLabel(item.errorType)) + (item.reason ? ' · ' + esc(item.reason) : '') + '</p>'
        + (item.explanationNote ? '<p class="muted"><b>答案册：</b>' + esc(item.explanationNote) + '</p>' : '')
        + (item.photoDataUrl ? '<details class="optional-box"><summary>看拍照留证</summary><div class="photo-preview"><img src="' + esc(item.photoDataUrl) + '" alt="拍照留证"></div></details>' : '')
        + '<label class="checkline"><input type="checkbox" id="redoNeedAsk"' + (redo.needAsk ? ' checked' : '') + '> 这题要问（待问）</label>'
        + '<div class="result-row"><button class="result-btn good" data-action="redo-result" data-result="correct">会了</button><button class="result-btn mid" data-action="redo-result" data-result="partial">半会</button><button class="result-btn bad" data-action="redo-result" data-result="wrong">不会</button></div>';
    }
    s += '</section>';
    return s;
  }
  function renderRedoDone() {
    const c = { correct: 0, partial: 0, wrong: 0 };
    if (redo && redo.results) redo.results.forEach(r => { c[r.result] = (c[r.result] || 0) + 1; });
    return '<header class="top"><h1>本周末重做完成</h1></header><section class="card"><p class="big-num">会了 ' + c.correct + ' · 半会 ' + c.partial + ' · 不会 ' + c.wrong + '</p><p class="muted">每道题的复习时间已按规则排好；半会/不会的下周六再来，会了的 2 周后周六再来。</p><div class="action-row"><button class="primary" data-action="go-home">回首页</button><button data-action="go-stats">看统计</button><button data-action="start-redo">继续重做</button></div></section>';
  }

  function renderAsk() {
    const asks = askItems().slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const others = state.wrongItems.filter(w => !w.needAsk && w.status !== 'archived').slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    let s = '<header class="top"><h1>待问筛查</h1><button class="linkbtn" data-action="go-home">← 首页</button></header>';
    s += '<section class="card"><div class="kicker">待问（' + asks.length + '）</div>';
    if (!asks.length) s += '<p class="muted">没有待问题目。</p>';
    asks.forEach(w => {
      const p = paperById(w.paperId);
      s += '<div class="list-item"><div class="title">' + esc(w.questionNo) + (w.reason ? ' · ' + esc(w.reason) : '') + '</div><div class="meta">' + esc(p ? p.title : '') + ' · ' + esc(errorLabel(w.errorType)) + ' · ' + esc(STATUS_LABEL[w.status] || w.status) + '</div><div class="action-row"><button class="small" data-action="toggle-ask" data-id="' + esc(w.id) + '">已问，取消待问</button><button class="small primary" data-action="redo-one" data-id="' + esc(w.id) + '">去重做</button></div></div>';
    });
    s += '</section><section class="card"><div class="kicker">其他未归档错题（可标待问）</div>';
    if (!others.length) s += '<p class="muted">没有其他未归档错题。</p>';
    others.slice(0, 20).forEach(w => {
      const p = paperById(w.paperId);
      s += '<div class="list-item"><div class="title">' + esc(w.questionNo) + (w.reason ? ' · ' + esc(w.reason) : '') + '</div><div class="meta">' + esc(p ? p.title : '') + ' · ' + esc(RESULT_LABEL[w.lastResult] || '未重做') + '</div><div class="action-row"><button class="small" data-action="toggle-ask" data-id="' + esc(w.id) + '">标为待问</button><button class="small primary" data-action="redo-one" data-id="' + esc(w.id) + '">去重做</button></div></div>';
    });
    s += '</section>';
    return s;
  }

  function barRow(label, count, max, isTop) { return '<div class="bar-row"><span>' + esc(label) + '</span><div class="bar"><div class="bar-fill' + (isTop ? ' top' : '') + '" style="width:' + (max ? Math.round(count / max * 100) : 0) + '%"></div></div><span>' + count + '</span></div>'; }
  function renderStats() {
    const closed = computeClosedRate(); const top = topErrorTypes(); const topKeys = {}; top.forEach(t => { topKeys[t.key] = true; });
    const errCounts = {}; ERROR_TYPES.forEach(t => { errCounts[t.key] = 0; }); state.wrongItems.forEach(w => { if (errCounts[w.errorType] !== undefined) errCounts[w.errorType]++; });
    const maxErr = Math.max(1, ...Object.values(errCounts));
    const sec = sectionCounts(); const maxSec = Math.max(1, ...sec.map(x => x.count));
    const total = state.wrongItems.length; const archived = state.wrongItems.filter(w => w.status === 'archived').length; const active = total - archived; const due = dueItems().length; const ask = askItems().length;
    let s = '<header class="top"><h1>统计</h1><button class="linkbtn" data-action="go-home">← 首页</button></header>';
    s += '<section class="card"><div class="kicker">错题闭环率</div><p class="big-num">' + (closed.rate === null ? '—' : closed.rate + '%') + '</p><p class="muted">最近一次“会了”或已归档：' + closed.numerator + ' / 已重做过的错题：' + closed.denominator + '</p><p class="muted">按每道错题最近一次重做结果计算；从未重做过的题不计入分母。</p></section>';
    s += '<section class="card"><div class="stat-grid"><div class="stat"><b>' + total + '</b><span>错题</span></div><div class="stat"><b>' + active + '</b><span>未归档</span></div><div class="stat"><b>' + archived + '</b><span>已归档</span></div><div class="stat"><b>' + due + '</b><span>待重做</span></div><div class="stat"><b>' + ask + '</b><span>待问</span></div><div class="stat"><b>' + state.papers.length + '</b><span>试卷</span></div></div></section>';
    s += '<section class="card top-pick"><div class="kicker">先盯 2 个错因</div><h2>本周末先盯</h2>' + (top.length ? top.map(t => '<div class="row"><span>' + esc(t.label) + '</span><span>' + t.count + ' 题</span></div>').join('') : '<p class="muted">暂无错因数据。</p>') + '</section>';
    s += '<section class="card"><div class="kicker">错因分布</div><h3>6 类错因</h3>' + ERROR_TYPES.map(t => barRow(t.label, errCounts[t.key], maxErr, !!topKeys[t.key])).join('') + '</section>';
    s += '<section class="card"><div class="kicker">题型分布</div>' + (sec.length ? sec.map(x => barRow(x.label, x.count, maxSec, false)).join('') : '<p class="muted">暂无未归档错题。</p>') + '</section>';
    s += '<section class="card"><div class="action-row"><button class="primary" data-action="start-redo">去重做</button><button data-action="go-ask">待问筛查</button><button data-action="go-paper-new">录入试卷</button></div></section>';
    return s;
  }

  function renderBackup() {
    let s = '<header class="top"><h1>备份与恢复</h1><button class="linkbtn" data-action="go-home">← 首页</button></header>';
    if (hasSampleData()) s += '<div class="warn">当前含样例数据（SAMPLE ONLY）。正式使用前请到设置清空样例。</div>';
    s += '<section class="card"><p>上次备份：' + esc(state.lastBackupAt || '从未') + '</p><p class="muted">手机自带浏览器可能清理本地数据。每周末结束前导出 backup.json，导出后把文件发给哥哥。</p><div class="action-row"><button class="primary" data-action="export-backup">导出 backup.json</button><button data-action="copy-backup">复制备份文本</button></div><details class="optional-box"><summary>查看备份文本（可长按复制）</summary><textarea id="backupText" readonly rows="3" placeholder="点“复制备份文本”生成">' + esc(window.__lastBackupText || '') + '</textarea></details><p class="muted">如果下载不了，点“复制备份文本”，到微信里粘贴发给哥哥。</p><div class="field"><label>选文件导入 backup.json</label><label class="filebtn">选择 backup.json <input type="file" id="importFile" accept="application/json"></label></div><div class="field"><label>或粘贴 backup.json 文本导入</label><textarea id="importText" placeholder="把收到/复制的 backup.json 文本粘贴到这里"></textarea></div><button data-action="import-backup-text">从文本导入</button><p class="muted">导入会替换当前进度。导入前请先导出当前备份。</p></section>';
    s += '<section class="card"><h3>数据管理</h3><p class="muted">当前：' + state.papers.length + ' 张试卷 · ' + state.wrongItems.length + ' 道错题</p><div class="action-row"><button class="danger" data-action="reset-all">清空全部数据</button><button data-action="load-sample">恢复样例数据</button></div></section>';
    return s;
  }

  function renderSettings() {
    let s = '<header class="top"><h1>设置</h1><button class="linkbtn" data-action="go-home">← 首页</button></header>';
    s += '<section class="card"><p>存储：' + esc(storageText()) + '（优先 IndexedDB，失败降级 localStorage）。数据只在本机，不上传。</p><p>状态：schemaVersion ' + esc(state.schemaVersion || 1) + ' · contentVersion ' + esc(DATA.meta.contentVersion) + '</p><p class="muted">使用方法：只在周末打开。周六录错题，周日遮答案重做 + 导出 backup.json 发给哥哥。</p></section>';
    s += '<section class="card"><h3>样例数据</h3><p class="muted">当前' + (hasSampleData() ? '还含' : '不含') + '样例数据。样例不是真实试卷。</p><div class="action-row">' + (hasSampleData() ? '<button class="danger" data-action="clear-sample">清空样例数据（保留正式数据）</button>' : '') + '<button data-action="load-sample">恢复样例数据</button><button class="danger" data-action="reset-all">清空全部数据</button></div></section>';
    return s;
  }

  function renderWechat() {
    return '<div class="block-screen"><h1>请先在手机自带浏览器打开</h1><p>别在微信里点开链接：微信内置浏览器可能清空本地进度。请复制本页链接，粘贴到手机自带浏览器（华为/小米/OPPO/vivo 的浏览器）打开。</p><p class="muted">P2 英语试卷复盘 · SAMPLE ONLY 演示</p><button data-action="wechat-copy">复制本页地址</button><button data-action="wechat-ok">我已在自带浏览器打开，继续</button></div>';
  }

  function render() {
    const app = document.getElementById('app');
    if (!app) return;
    if (ui.name === 'wechat') { app.innerHTML = topBanner() + renderWechat(); return; }
    let h = '';
    if (ui.name === 'home') h = renderHome();
    else if (ui.name === 'papers') h = renderPapers();
    else if (ui.name === 'paper_new') h = renderPaperNew();
    else if (ui.name === 'wrong_new') h = renderWrongNew();
    else if (ui.name === 'redo') h = renderRedo();
    else if (ui.name === 'redo_done') h = renderRedoDone();
    else if (ui.name === 'ask') h = renderAsk();
    else if (ui.name === 'stats') h = renderStats();
    else if (ui.name === 'backup') h = renderBackup();
    else if (ui.name === 'settings') h = renderSettings();
    else h = renderHome();
    const nav = ['home', 'papers', 'stats', 'backup', 'ask', 'settings'].indexOf(ui.name) >= 0 ? bottomNav() : '';
    app.innerHTML = topBanner() + h + nav + (toast ? '<div class="toast">' + esc(toast) + '</div>' : '');
    if (toast) toast = '';
  }

  // ---------- actions ----------
  function startRedo(ids) {
    const valid = [];
    (ids || []).forEach(id => { const w = wrongById(id); if (w && w.status !== 'archived' && valid.indexOf(id) < 0) valid.push(id); });
    if (!valid.length) { toast = '本周末没有待重做的题'; render(); return; }
    redo = { ids: valid, index: 0, revealed: false, needAsk: false, results: [] };
    const first = wrongById(valid[0]); redo.needAsk = !!first.needAsk;
    ui = { name: 'redo', params: {} }; render();
  }
  function savePaperFromForm() {
    if (!paperForm) paperForm = defaultPaperForm();
    if (!String(paperForm.title || '').trim()) paperForm.title = defaultPaperForm().title;
    return addPaper(paperForm);
  }
  function handleAction(action, el) {
    switch (action) {
      case 'go-home': ui = { name: 'home', params: {} }; render(); break;
      case 'go-papers': ui = { name: 'papers', params: {} }; render(); break;
      case 'go-stats': ui = { name: 'stats', params: {} }; render(); break;
      case 'go-backup': ui = { name: 'backup', params: {} }; render(); break;
      case 'go-settings': ui = { name: 'settings', params: {} }; render(); break;
      case 'go-ask': ui = { name: 'ask', params: {} }; render(); break;
      case 'go-paper-new': paperForm = defaultPaperForm(); ui = { name: 'paper_new', params: {} }; render(); break;
      case 'start-wrong-entry': startWrongEntry(el.dataset.paperId); break;
      case 'save-paper-wrong': { const p = savePaperFromForm(); if (p) { paperForm = null; startWrongEntry(p.id); } break; }
      case 'save-paper-only': { savePaperFromForm(); paperForm = null; ui = { name: 'papers', params: {} }; toast = '试卷已保存'; render(); break; }
      case 'pick-section': if (wrongForm) { captureOptOpen(); wrongForm.section = el.dataset.section || ''; render(); } break;
      case 'pick-error': { if (wrongForm) { captureOptOpen(); const prev = ERROR_TYPES.find(t => t.key === wrongForm.errorType); if (prev && prev.quick.indexOf(wrongForm.reason) >= 0) wrongForm.reason = ''; wrongForm.errorType = el.dataset.error || ''; render(); } break; }
      case 'quick-reason': if (wrongForm) { captureOptOpen(); wrongForm.reason = el.dataset.tag || ''; render(); } break;
      case 'clear-photo': if (wrongForm) { captureOptOpen(); wrongForm.photoDataUrl = null; wrongForm.photoName = ''; toast = '已删除照片'; render(); } break;
      case 'save-wrong-more': { if (!wrongForm) break; const miss = validateWrongForm(wrongForm); if (miss.length) { toast = '还差：' + miss.join('、'); render(); break; } const pid = wrongForm.paperId; addWrongItem(pid, wrongForm); wrongForm = newWrongForm(pid); toast = '已保存，下一题'; render(); setTimeout(focusQuestionNo, 0); break; }
      case 'save-wrong-redo': { if (!wrongForm) break; const miss = validateWrongForm(wrongForm); if (miss.length) { toast = '还差：' + miss.join('、'); render(); break; } const item = addWrongItem(wrongForm.paperId, wrongForm); wrongForm = null; startRedo([item.id]); break; }
      case 'save-wrong-home': { if (!wrongForm) break; const miss = validateWrongForm(wrongForm); if (miss.length) { toast = '还差：' + miss.join('、'); render(); break; } addWrongItem(wrongForm.paperId, wrongForm); wrongForm = null; ui = { name: 'home', params: {} }; toast = '已保存'; render(); break; }
      case 'start-redo': startRedo(dueItems().map(w => w.id)); break;
      case 'start-redo-paper': { const pid = el.dataset.paperId; const ids = dueItems().filter(w => w.paperId === pid).map(w => w.id); if (!ids.length) { toast = '这张卷本周末没有待重做的题'; render(); break; } startRedo(ids); break; }
      case 'redo-reveal': if (redo) { redo.revealed = true; render(); } break;
      case 'redo-result': { if (!redo) break; const item = ensureRedoCurrent(); const result = el.dataset.result; if (!item || !result) break; applyRedo(item, result, redo.needAsk); redo.results.push({ id: item.id, result: result }); redo.index++; redo.revealed = false; const next = ensureRedoCurrent(); if (!next) { ui = { name: 'redo_done', params: {} }; render(); } else { redo.needAsk = !!next.needAsk; render(); } break; }
      case 'toggle-ask': { const w = wrongById(el.dataset.id); if (w && w.status !== 'archived') { w.needAsk = !w.needAsk; saveState(); toast = w.needAsk ? '已标为待问' : '已取消待问'; render(); } break; }
      case 'redo-one': startRedo([el.dataset.id]); break;
      case 'export-backup': doExport(); break;
      case 'copy-backup': { const text = JSON.stringify(buildBackup(), null, 2); window.__lastBackupText = text; const box = document.getElementById('backupText'); if (box) box.value = text; copyText(text).then(ok => { toast = ok ? '已复制备份文本，发给哥哥' : '复制失败，请长按文本框手动复制'; render(); }); break; }
      case 'import-backup-text': { const box = document.getElementById('importText'); const text = box ? box.value : ''; if (!String(text || '').trim()) { toast = '先粘贴 backup.json 文本'; render(); break; } importBackupText(text); break; }
      case 'snooze-backup': state.settings.snoozeUntil = nextWeekendStart(); saveState(); toast = '下周末再提醒'; render(); break;
      case 'clear-sample': state = clearSampleFromState(state); saveState(); toast = '已清空样例数据'; ui = { name: 'home', params: {} }; render(); break;
      case 'reset-all': if (confirm('确认清空全部数据？不会上传，也不可恢复。')) { state = emptyState(); saveState(); ui = { name: 'home', params: {} }; toast = '已清空全部数据'; render(); } break;
      case 'load-sample': state = sampleState(new Date()); getOrCreateWeekPaper(); saveState(); ui = { name: 'home', params: {} }; toast = '已恢复样例数据'; render(); break;
      case 'wechat-copy': if (navigator.clipboard) navigator.clipboard.writeText(location.href).catch(() => {}); toast = '已复制地址'; render(); break;
      case 'wechat-ok': try { sessionStorage.setItem('paper_wechat_ok', '1'); } catch (e) {} ui = { name: 'home', params: {} }; render(); break;
    }
  }

  function syncField(e) {
    const t = e.target; if (!t || !t.dataset) return;
    if (t.dataset.wfield && wrongForm) { if (t.type === 'checkbox') wrongForm[t.dataset.wfield] = t.checked; else wrongForm[t.dataset.wfield] = t.value; }
    if (t.dataset.pfield && paperForm) { if (t.type === 'checkbox') paperForm[t.dataset.pfield] = t.checked; else paperForm[t.dataset.pfield] = t.value; }
  }
  function bind() {
    document.addEventListener('click', e => { const el = e.target.closest('[data-action]'); if (el) handleAction(el.dataset.action, el); });
    document.addEventListener('input', syncField);
    document.addEventListener('change', e => {
      syncField(e);
      if (e.target && e.target.id === 'redoNeedAsk' && redo) redo.needAsk = e.target.checked;
      if (e.target && e.target.id === 'importFile' && e.target.files && e.target.files[0]) doImport(e.target.files[0]);
      if (e.target && e.target.id === 'photoInput' && e.target.files && e.target.files[0]) handlePhotoFile(e.target.files[0]);
    });
  }

  // ---------- self test ----------
  function assert(cond, msg, arr) { arr.push((cond ? 'PASS ' : 'FAIL ') + msg); }
  function runSelfTest() {
    const arr = [];
    const now = new Date(2026, 11, 19, 12, 0, 0); // Saturday
    const s = sampleState(now);
    assert(ERROR_TYPES.length === 6 && ERROR_TYPES.every(t => t.quick.length === 4), '6 error types x 4 quick tags', arr);
    assert(!!STATUS_LABEL.new && !!STATUS_LABEL.review && !!STATUS_LABEL.archived, 'status enum new/review/archived', arr);
    assert(s.papers.length === 1 && s.wrongItems.length === 6, 'sample state loads', arr);
    assert(dueItems(s, now).length === 3, 'sample due = 3', arr);
    assert(askItems(s).length === 1, 'sample needAsk = 1', arr);
    const closed = computeClosedRate(s);
    assert(closed.numerator === 3 && closed.denominator === 4 && closed.rate === 75, 'closed rate 3/4 = 75%', arr);
    const top = topErrorTypes(s);
    assert(top.length === 2 && top[0].count === 2 && top[1].count === 2 && new Set(top.map(x => x.key)).size === 2, 'top 2 error types', arr);

    const s2 = sampleState(now); const w = s2.wrongItems.find(x => x.id === 'wi.sample.01');
    applyRedoToState(s2, w, 'correct', false, now);
    assert(w.consecutivePass === 1 && w.status === 'review' && w.lastResult === 'correct' && w.nextReviewWeekend === reviewSaturdayKey(2, now) && w.needAsk === false, 'first correct -> review + 2 weeks', arr);
    applyRedoToState(s2, w, 'correct', true, now);
    assert(w.consecutivePass === 2 && w.status === 'archived' && w.nextReviewWeekend === null && w.lastResult === 'correct', 'second correct -> archived', arr);

    const s3 = sampleState(now); const w3 = s3.wrongItems.find(x => x.id === 'wi.sample.02');
    applyRedoToState(s3, w3, 'partial', true, now);
    assert(w3.consecutivePass === 0 && w3.status === 'review' && w3.lastResult === 'partial' && w3.needAsk === true && w3.nextReviewWeekend === reviewSaturdayKey(1, now), 'partial -> reset + next Saturday + needAsk', arr);
    applyRedoToState(s3, w3, 'wrong', false, now);
    assert(w3.consecutivePass === 0 && w3.needAsk === false && w3.nextReviewWeekend === reviewSaturdayKey(1, now), 'wrong -> reset + next Saturday', arr);

    const s4 = sampleState(now); const newItem = s4.wrongItems.find(x => x.id === 'wi.sample.01'); const future = s4.wrongItems.find(x => x.id === 'wi.sample.04'); const archived = s4.wrongItems.find(x => x.id === 'wi.sample.05');
    assert(isDue(newItem, now) === true && isDue(future, now) === false && isDue(archived, now) === false, 'isDue rules', arr);

    const wi = makeWrongItem('paper.sample.01', { questionNo: 'T1', section: 'reading', questionType: '', myAnswer: 'A', correctAnswer: 'B', errorType: 'word', reason: '关键词不认识', needAsk: false }, now);
    assert(wi.status === 'new' && wi.consecutivePass === 0 && wi.needAsk === false && wi.createdAt === now.toISOString() && wi.questionType === '' && wi.lastResult === null && wi.nextReviewWeekend === currentWeekendSaturdayKey(now), 'new wrong item fields incl optional questionType', arr);
    assert(SECTION_OPTIONS.length === 5, '5 section big buttons', arr);
    const minForm = { questionNo: '24', section: 'reading', errorType: 'logic' };
    assert(validateWrongForm(minForm).length === 0, 'lightweight required fields only: section+questionNo+errorType', arr);
    const lite = makeWrongItem('paper.sample.01', minForm, now);
    assert(lite.myAnswer === '' && lite.correctAnswer === '' && lite.reason === '' && lite.keySentence === '' && lite.explanationNote === '' && lite.needAsk === false && lite.photoDataUrl === null, 'optional fields may be empty', arr);

    assert(validateBackup(buildBackupFromState(s)) === true, 'backup validates', arr);
    const sun = new Date(2026, 11, 20, 12, 0, 0);
    assert(currentWeekendSaturdayKey(sun) === '2026-12-19' && reviewSaturdayKey(1, sun) === '2026-12-26' && reviewSaturdayKey(2, sun) === '2027-01-02', 'weekend date helpers', arr);
    assert(new Date(nextWeekendStart(sun)).getDate() === 26, 'snooze -> next Saturday', arr);
    assert(typeof computeClosedRate(s) === 'object' && computeClosedRate(s).denominator === 4, 'closed rate denominator = reviewed items', arr);
    document.body.innerHTML = '<pre id="selftest-report">' + arr.join('\n') + '\n' + (arr.every(x => x.startsWith('PASS')) ? 'SELFTEST OK' : 'SELFTEST FAIL') + '</pre>';
  }

  // ---------- boot ----------
  function isWechat() { return /MicroMessenger/i.test(navigator.userAgent) || new URLSearchParams(location.search).get('wechat') === '1'; }
  function hasWechatOk() { try { return sessionStorage.getItem('paper_wechat_ok') === '1'; } catch (e) { return false; } }

  async function boot() {
    try {
      if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) navigator.serviceWorker.register('./sw.js').catch(() => {});
      await detectStorage();
      const saved = await loadState();
      state = saved ? normalizeState(saved) : sampleState(new Date()); if (!saved) saveState();
      getOrCreateWeekPaper();
      if (isWechat() && !hasWechatOk()) ui.name = 'wechat'; else ui.name = 'home';
      if (new URLSearchParams(location.search).get('selftest') === '1') { runSelfTest(); return; }
      bind(); render();
    } catch (e) { document.getElementById('app').textContent = 'BOOT ERROR: ' + (e && e.stack || e); }
  }

  window.__paper = { getState: () => state, setStateForTest: (s) => { state = s; render(); }, getUI: () => ui, getStorageStatus: () => storageStatus,
    go: (name, params) => { ui = { name: name, params: params || {} }; render(); },
    reset: () => { state = sampleState(new Date()); saveState(); ui = { name: 'home', params: {} }; render(); },
    clearAll: () => { state = emptyState(); saveState(); ui = { name: 'home', params: {} }; render(); },
    buildBackup, validateBackup, isDue, dueItems: () => dueItems(), askItems: () => askItems(), computeClosedRate: () => computeClosedRate(), topErrorTypes: () => topErrorTypes(), applyRedo, applyRedoToState, makeWrongItem, addWrongItem, addPaper,
    currentWeekendSaturdayKey, reviewSaturdayKey, nextWeekendStart, ERROR_TYPES, STATUS_LABEL, RESULT_LABEL,
    getLatestPaper: () => getLatestPaper(), getWeekPaper: () => getWeekPaper(), getRedo: () => redo, getWrongForm: () => wrongForm, startRedo, startWrongEntry,
    validateWrongForm, getOrCreateWeekPaper, importBackupText, compressImageFile };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
