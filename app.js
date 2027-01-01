/* Life Tracker — GitHub Pages front end
 * Talks to an Apps Script web app (see apps-script/Code.gs) that reads/writes the Google Sheet.
 * No build step, no framework. Chart.js is loaded from cdnjs.
 */
'use strict';

/* =========================================================
 * Small utilities
 * ======================================================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else if (['value', 'checked', 'disabled', 'type', 'min', 'max', 'step', 'placeholder', 'hidden', 'open'].includes(k)) e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

// append/replace children, skipping empty slots (null/false) instead of printing them
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false));

const store = {
  get(k, fallback) { try { const v = localStorage.getItem('lt.' + k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem('lt.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem('lt.' + k); } catch { /* ignore */ } }
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// dates are 'YYYY-MM-DD' strings everywhere
const pad = n => String(n).padStart(2, '0');
const keyOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
const diffDays = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5);
const todayKey = () => keyOf(new Date());
const dow = k => parseKey(k).getDay();
const monthOf = k => k.slice(0, 7);
const fmt = (k, o = { day: 'numeric', month: 'short' }) => parseKey(k).toLocaleDateString('en-IN', o);
const fmtLong = k => fmt(k, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const monthLabel = ym => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const rupee = n => n === null || n === undefined || isNaN(n) ? '—' : '₹' + Math.round(n).toLocaleString('en-IN');
const pct = (x, d = 0) => x === null || x === undefined || isNaN(x) ? '—' : (x * 100).toFixed(d) + '%';
const norm = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const sd = a => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const rangeDays = (a, b) => { const out = []; for (let k = a; k <= b; k = addDays(k, 1)) out.push(k); return out; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** action: optional { label, fn } shows a button in the toast (e.g. Undo) and keeps it up a little longer */
function toast(msg, isErr = false, action = null) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '') + (action ? ' has-action' : '');
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'toast-action'; b.textContent = action.label;
    b.onclick = () => { t.hidden = true; action.fn(); };
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, isErr ? 6000 : action ? 5500 : 2600);
}

// full-screen loading overlay with rotating motivation
const QUOTES = [
  'Small steps every day add up to big change.',
  'Drink water. Your future self says thanks.',
  'You do not have to be perfect, just consistent.',
  'Move your body: even ten minutes counts.',
  'Eat colourful, feel energetic.',
  'Progress, not perfection.',
  'A healthy habit today is a gift to tomorrow.',
  'Your body hears everything your mind says. Be kind.',
  'Sip, stretch, smile, repeat.',
  'Tracking it is the first step to changing it.'
];
const loaderQuote = { i: Math.floor(Math.random() * QUOTES.length), t: null };
function setLoader(on) {
  const l = $('#loader');
  if (!l) return;
  l.hidden = !on;
  clearInterval(loaderQuote.t);
  if (!on) return;
  const q = $('#loaderQuote'), show = () => { q.textContent = QUOTES[loaderQuote.i++ % QUOTES.length]; };
  show();
  loaderQuote.t = setInterval(() => {
    q.classList.add('fade');
    setTimeout(() => { show(); q.classList.remove('fade'); }, 400);
  }, 2800);
}

/* =========================================================
 * State
 * ======================================================= */
const S = {
  user: null,          // signed-in member { uid, userName, email, role }
  members: [],         // admin only: everyone, for the person picker
  years: [],           // document_link rows of the person being viewed
  year: null,
  viewUid: null,       // whose tracker is on screen (admin can view others, read-only)
  readOnly: false,
  demo: false,
  data: null,          // raw response of 'read'
  idx: null,           // derived indexes
  tab: 'log',
  logDate: todayKey(),
  pending: null,
  buyMonth: null,
  buyDraft: null,
  buyDirty: false,
  mode: 'day',
  weekCat: 'dos',
  countFns: [],
  view: 'overview',
  groupMode: false,    // admin 'Everyone' view
  group: null,
  memberYears: {},     // admin: uid -> that person's document_link rows
  gRange: null,
  gMonths: null,
  range: 'all',
  charts: []
};
const freshPending = () => ({ grid: { products: {}, dos: {}, habits: {} }, period: {}, weight: {}, newProducts: [] });
S.pending = freshPending();

/* =========================================================
 * API
 * ======================================================= */
async function api(action, payload = {}) {
  if (S.demo) return demoApi(action, payload);
  const scriptUrl = window.APP_CONFIG?.scriptUrl;
  if (!scriptUrl) throw new Error('scriptUrl is missing in config.js.');
  const idToken = await Account.token();
  // chat never targets another person's file (the admin's 'Everyone' view is not one)
  const asUid = action !== 'chat' && S.viewUid && S.viewUid !== S.user.uid ? S.viewUid : undefined;
  const res = await fetch(scriptUrl, {
    method: 'POST',
    // no content-type header => text/plain, so the browser skips the CORS preflight Apps Script can't answer
    body: JSON.stringify({ action, idToken, year: S.year, asUid, ...payload })
  });
  let j;
  try { j = await res.json(); } catch { throw new Error('The script did not return JSON. Check the deployment URL and that access is "Anyone".'); }
  if (!j.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

// applies a write to the in-memory data — used by demo mode and for instant UI updates
function applyLocal(action, p) {
  const sh = S.data.sheets;
  const setMark = (sheet, name, date, on, allowAdd) => {
    if (!sheet) return;
    let it = sheet.items.find(i => norm(i.name) === norm(name));
    if (!it) { if (!on || !allowAdd) return; it = { name: name.trim(), marked: [] }; sheet.items.push(it); }
    const has = it.marked.includes(date);
    if (on && !has) { it.marked.push(date); it.marked.sort(); }
    if (!on && has) it.marked = it.marked.filter(d => d !== date);
  };
  if (action === 'saveDay') {
    for (const k of ['products', 'dos', 'habits']) {
      for (const [name, on] of Object.entries(p.grid[k] || {})) setMark(sh[k], name, p.date, on, k === 'products');
    }
    if (typeof p.period === 'boolean' && sh.period) {
      const m = new Set(sh.period.marked);
      p.period ? m.add(p.date) : m.delete(p.date);
      sh.period.marked = [...m].sort();
    }
    if (p.weight !== undefined && sh.weight) {
      const wt = typeof p.weight === 'object' ? p.weight : { m: p.weight };   // plain number = morning
      const put = (map, v) => { if (v === '') delete map[p.date]; else map[p.date] = Number(v); };
      if (wt.m !== undefined) put(sh.weight.entries, wt.m);
      if (wt.n !== undefined) put(sh.weight.night ||= {}, wt.n);
    }
  } else if (action === 'saveDays') {
    p.days.forEach(d => applyLocal('saveDay', d));
  } else if (action === 'saveBuyList') {
    sh.buy.months[p.month] = p.items.map(i => ({ product: i.product, cost: i.cost === '' || i.cost === null ? null : Number(i.cost) }));
    sh.buy.slots = Math.max(sh.buy.slots, p.items.length);
    if (p.budget !== undefined) {
      if (p.budget === '' || p.budget === null) delete S.data.budgets[p.month]; else S.data.budgets[p.month] = Number(p.budget);
    }
  } else if (action === 'markBought') {
    // only a product already in Products is ticked there; anything else is a one-time buy
    if (sh.products?.items.some(i => norm(i.name) === norm(p.product))) setMark(sh.products, p.product, p.date, p.bought !== false, false);
    else {
      const list = (S.data.oneTime ||= []);
      const at = list.findIndex(o => o.date === p.date && norm(o.product) === norm(p.product));
      if (p.bought !== false && at < 0) list.push({ product: p.product.trim(), date: p.date });
      if (p.bought === false && at >= 0) list.splice(at, 1);
    }
  } else if (action === 'saveProfile') {
    S.data.profile = { height: Number(p.height), waterGoal: Number(p.waterGoal), tumbler: Number(p.tumbler) };
  } else if (action === 'addWater' || action === 'undoWater') {
    const goal = S.data.profile.waterGoal;
    const day = (S.data.water.days[p.date] ||= { goal, total: 0, log: [] });
    if (action === 'addWater') day.log.push({ t: p.time, ml: p.ml }); else day.log.pop();
    day.total = day.log.reduce((s, e) => s + e.ml, 0);
    day.goal = goal;
  } else if (action === 'setSleep') {
    const day = (S.data.sleep.days[p.date] ||= { wake: '', sleep: '' });
    day[p.kind] = p.time;
  } else if (action === 'setWork') {
    const days = (S.data.work ||= { days: {} }).days;
    if (!p.status && !p.note) delete days[p.date]; else days[p.date] = { status: p.status || '', note: p.note || '' };
  } else if (['addFood', 'updateFood', 'deleteFood', 'saveDiet'].includes(action)) {
    if (typeof Food !== 'undefined') Food.applyLocal(action, p);
  } else if (action === 'saveHealth' || action === 'deleteHealth') {
    if (typeof Health !== 'undefined') Health.applyLocal(action, p);
  } else if (action === 'setCategories') {
    if (typeof Cats !== 'undefined') Cats.applyLocal(action, p);
  } else if (['saveMoney', 'deleteMoney', 'saveBill', 'deleteBill', 'setSavingsItems'].includes(action)) {
    if (typeof Money !== 'undefined') Money.applyLocal(action, p);
  } else if (action === 'saveTask') {
    const tasks = (S.data.tasks ||= {}), name = String(p.name).replace(/\s+/g, ' ').trim();
    let kind = p.kind;
    if (p.create) { if (sh[kind] && !sh[kind].items.some(i => norm(i.name) === norm(name))) sh[kind].items.push({ name, marked: [] }); }
    else kind = ['dos', 'habits'].find(k => sh[k]?.items.some(i => norm(i.name) === norm(name))) || kind;
    const key = Object.keys(tasks).find(k => norm(k) === norm(name)) || name;
    let newName = key;
    const rn = p.rename ? String(p.rename).replace(/\s+/g, ' ').trim() : '';
    if (!p.create && rn && rn !== name) {
      const item = sh[kind]?.items.find(i => norm(i.name) === norm(name));
      if (item) item.name = rn;
      delete tasks[key];
      const g = store.get('groups', {});
      if (g[name] !== undefined) { g[rn] = g[name]; delete g[name]; store.set('groups', g); }
      newName = rn;
    }
    const prevDays = (Object.entries(tasks).find(([k]) => norm(k) === norm(newName))?.[1] || {}).days || '';
    tasks[newName] = { kind, start: p.start || '', duration: p.duration ? Number(p.duration) : null, priority: Number(p.priority) || 2, period: p.period || '', end: p.end || '', days: p.days !== undefined ? p.days : prevDays };
    buildIndex();
  }
}

async function demoApi(action, payload) {
  await new Promise(r => setTimeout(r, 250));
  if (action === 'read') return S.data || makeDemoData();
  if (action === 'ping') return {};
  applyLocal(action, payload);
  return { ok: true };
}

/* =========================================================
 * Loading & indexing
 * ======================================================= */
async function loadSheet({ quiet = false } = {}) {
  if (!S.demo && !S.year) { toast('Choose a year first, or upload one in the Upload tab.', true); return; }
  const btn = $('#loadBtn');
  btn.disabled = true; btn.textContent = 'Loading…';
  if (!quiet) setLoader(true);
  S.groupMode = false;
  $$('.grp').forEach(e => { e.hidden = true; });
  try {
    const data = await api('read');
    data.profile ||= { height: null, waterGoal: null, tumbler: null };
    data.water ||= { days: {} };
    data.sleep ||= { days: {} };
    data.tasks ||= {};
    data.work ||= { days: {} };
    data.categories ||= { items: {}, defaults: [] };
    data.health ||= { entries: [] };
    if (hidesPeriod()) data.sheets.period = null;   // male accounts: no period tracking or analysis
    S.data = data;
    buildIndex();
    S.readOnly = !S.demo && S.viewUid !== S.user.uid;
    document.body.classList.toggle('readonly', S.readOnly);
    $$('[data-sheet-title]').forEach(e => { e.textContent = (S.demo ? 'Demo · ' : '') + data.title; });
    $$('[data-empty]').forEach(e => { e.hidden = true; });
    $$('[data-ready]').forEach(e => { e.hidden = false; });
    showBanner();
    if (!quiet) {
      S.pending = freshPending();
      S.logDate = clampDate(S.logDate);
      S.buyDraft = null; S.buyDirty = false;
      if (!S.buyMonth) S.buyMonth = defaultBuyMonth();
    }
    renderAll();
    renderGroupEditor();
    renderProfileBox();
    if (!quiet) maybePromptProfile();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = 'Load';
    if (!quiet) setLoader(false);
  }
}

function buildIndex() {
  const sh = S.data.sheets;
  const grid = k => {
    const s = sh[k];
    if (!s) return null;
    const sets = {};
    s.items.forEach(i => { sets[i.name] = new Set(i.marked); });
    const loggedDays = new Set(s.items.flatMap(i => i.marked));
    return { dates: s.dates, dateSet: new Set(s.dates), items: s.items.map(i => i.name), sets, loggedDays };
  };
  const allDates = [...new Set([...(sh.dos?.dates || []), ...(sh.habits?.dates || []), ...(sh.products?.dates || []), ...(sh.period?.dates || []), ...(sh.weight?.dates || [])])].sort();
  S.idx = {
    products: grid('products'), dos: grid('dos'), habits: grid('habits'),
    period: sh.period ? { dateSet: new Set(sh.period.dates), marked: new Set(sh.period.marked) } : null,
    weight: sh.weight ? { dateSet: new Set(sh.weight.dates), entries: sh.weight.entries, night: (sh.weight.night ||= {}) } : null,
    tasks: new Map(Object.entries(S.data.tasks || {}).map(([k, v]) => [norm(k), v])),
    first: allDates[0], last: allDates[allDates.length - 1],
    year: (allDates[0] || todayKey()).slice(0, 4)
  };
}

function clampDate(k) {
  if (!S.idx) return k;
  if (k < S.idx.first) return S.idx.first;
  if (k > S.idx.last) return S.idx.last;
  return k;
}

function showBanner() {
  const b = $('#banner');
  const missing = ['products', 'dos', 'habits', 'period', 'weight', 'buy'].filter(k => !S.data.sheets[k] && !(k === 'period' && hidesPeriod()));
  if (S.demo) {
    b.className = 'banner info'; b.hidden = false;
    b.textContent = 'Demo mode — made-up data, changes stay in this tab. Pick a year above and press Load to go back to your tracker.';
  } else if (S.readOnly) {
    const who = S.members.find(m => m.uid === S.viewUid)?.userName || 'this person';
    b.className = 'banner info'; b.hidden = false;
    b.textContent = `Viewing ${who}'s ${S.year} tracker.`;
  } else if (missing.length) {
    b.className = 'banner'; b.hidden = false;
    b.textContent = 'Some sheets were not found in this file: ' + missing.join(', ') + '. Those sections are hidden.';
  } else b.hidden = true;
}

/* =========================================================
 * Tabs
 * ======================================================= */
function switchTab(tab) {
  S.tab = tab;
  $$('.nav-btn').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $('.nav-btn[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  window.scrollTo(0, 0);
  $$('.tab-panel').forEach(p => { p.hidden = p.id !== 'tab-' + tab; });
  if (S.data || S.groupMode || ['upload', 'files', 'admin', 'settings', 'astro'].includes(tab)) renderTab();
  if (tab === 'log') astro()?.banner();
}
// pwa.js handles home-screen shortcuts (./?tab=buy); fall back quietly if it did not load
const push = () => (typeof Push !== 'undefined' ? Push : null);
const firstTab = fallback => (typeof startTab === 'function' ? startTab(fallback) : fallback);
// astro.js loads after this file; reach it lazily so a failed load never breaks the app
const astro = () => (typeof Astro !== 'undefined' ? Astro : null);
function renderAll() { renderTab(); }
function renderTab() {
  if (S.tab === 'astro') return astro()?.render();
  if (S.groupMode && ['log', 'buy', 'analysis'].includes(S.tab)) return renderGroupTab(S.tab);
  if (S.tab === 'log') renderLog();
  else if (S.tab === 'buy') renderBuy();
  else if (S.tab === 'analysis') renderAnalysis();
  else if (S.tab === 'settings') { renderGroupEditor(); renderProfileBox(); }
  else if (S.tab === 'upload') renderUpload();
  else if (S.tab === 'files') renderFiles();
  else if (S.tab === 'tasks') renderTasks();
  else if (S.tab === 'food') { if (typeof Food !== 'undefined') Food.render(); }
  else if (S.tab === 'money') { if (typeof Money !== 'undefined') Money.render(); }
  else if (S.tab === 'timegen') renderTimegen();
  else if (S.tab === 'assistant') renderAssistant();
  else if (S.tab === 'admin') renderAdmin();
}

/* =========================================================
 * ICONS & GROUPS
 * ======================================================= */
const ICONS = [
  [/brush teeth|teeth|colgate|tooth/i, 'dental'], [/bath|shower/i, 'bath'], [/breakfast/i, 'coffee'], [/lunch/i, 'salad'],
  [/dinner/i, 'tools-kitchen-2'], [/exercise|workout|gym|walk|run/i, 'run'], [/bed/i, 'bed'], [/language/i, 'language'],
  [/meditat|yoga/i, 'yoga'], [/face exercise|face massage/i, 'mood-smile'], [/face/i, 'droplet'], [/read|book|art/i, 'book'],
  [/restroom/i, 'hourglass'], [/study|tech|learn|course/i, 'device-laptop'], [/work/i, 'briefcase'], [/curry|leaf|leaves/i, 'leaf'],
  [/oil/i, 'bottle'], [/seed|fenu/i, 'seeding'], [/nut|badam|cashew|walnut|almond/i, 'nut'], [/sugar|sweet/i, 'candy-off'],
  [/sun|vitamin/i, 'sun'], [/\btea\b|coffee/i, 'cup'], [/water/i, 'glass-full'], [/serum|mask/i, 'flask'], [/hair/i, 'brush'],
  [/cheese/i, 'cheese'], [/maida|bread/i, 'bread-off'], [/harpic|toilet|cleaner|spray/i, 'spray'], [/razor/i, 'razor'],
  [/fruit|apple/i, 'apple'], [/salt|powder|turmeric/i, 'salt'], [/dettol/i, 'first-aid-kit'], [/balls/i, 'circle-dot'],
  [/surf/i, 'wash-machine'], [/soap|wash|scrub|clinic|shampoo|conditioner|lotion|cream/i, 'bottle'], [/brush/i, 'brush'], [/egg/i, 'egg']
];
const iconFor = (name, k) => (ICONS.find(([re]) => re.test(name)) || [0, k === 'products' ? 'shopping-bag' : 'circle-check'])[1];
const icon = (name, cls = '') => h('i', { class: `ti ti-${name} ${cls}`, 'aria-hidden': 'true' });

const GROUPS = [['Morning', 'sunrise'], ['Daytime', 'sun-high'], ['Evening', 'moon']];
function autoGroup(name) {
  if (/morning|breakfast|bath|fold bed|vitamin/i.test(name)) return 'Morning';
  if (/night|dinner|evening|sleep/i.test(name)) return 'Evening';
  return 'Daytime';
}
const taskMeta = name => S.idx?.tasks?.get(norm(name)) || null;
const groupOf = name => store.get('groups', {})[name] || taskMeta(name)?.period || autoGroup(name);
/* ----- which days a task applies to -----
 * days: '' every day | 'Weekdays' (Mon-Fri) | 'Weekends' (Sat-Sun) | 'Mon,Wed,Fri' (exact days).
 * A day marked Leave or Holiday in Work counts as a weekend day for the two presets. */
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const isOffDay = date => { const w = dow(date); if (w === 0 || w === 6) return true; const st = S.data?.work?.days?.[date]?.status; return st === 'Leave' || st === 'Holiday'; };
function scheduledOn(days, date) {
  if (!days) return true;
  if (days === 'Weekdays') return !isOffDay(date);
  if (days === 'Weekends') return isOffDay(date);
  return days.split(',').includes(DOW_SHORT[dow(date)]);
}
const daysLabel = days => !days ? 'Every day' : days === 'Weekdays' ? 'Weekdays' : days === 'Weekends' ? 'Weekends' : days.split(',').join(' ');
/** true when a task applies on this date: started, not stopped, and scheduled for this day */
const taskStarted = (name, date) => { const m = taskMeta(name); return (!m?.start || date >= m.start) && (!m?.end || date < m.end) && scheduledOn(m?.days, date); };

/* =========================================================
 * TODAY — pending edits can span many days
 * ======================================================= */
const pkey = (date, name) => date + '|' + name;
function originalGrid(k, name, date) { return !!S.idx[k]?.sets[name]?.has(date); }
function currentGrid(k, name, date) {
  const p = S.pending.grid[k], key = pkey(date, name);
  return key in p ? p[key] : originalGrid(k, name, date);
}
function setGrid(k, name, date, on) {
  const p = S.pending.grid[k], key = pkey(date, name);
  if (on === originalGrid(k, name, date)) delete p[key]; else p[key] = on;
}
const originalPeriod = date => !!S.idx.period?.marked.has(date);
const currentPeriod = date => date in S.pending.period ? S.pending.period[date] : originalPeriod(date);
function setPeriod(date, on) { if (on === originalPeriod(date)) delete S.pending.period[date]; else S.pending.period[date] = on; }
function pendingCount() {
  const p = S.pending;
  return Object.values(p.grid).reduce((s, o) => s + Object.keys(o).length, 0) + Object.keys(p.period).length + Object.values(p.weight).reduce((s, o) => s + Object.keys(o).length, 0);
}
function pendingDates() {
  const p = S.pending, out = new Set([...Object.keys(p.period), ...Object.keys(p.weight)]);
  Object.values(p.grid).forEach(o => Object.keys(o).forEach(k => out.add(k.slice(0, 10))));
  return out;
}
/* weight: morning ('m') lives in the sheet's Weight column, night ('n') in its own column */
const origW = (date, w) => (w === 'm' ? S.idx.weight.entries : S.idx.weight.night)[date];
function curW(date, w) {
  const p = S.pending.weight[date]?.[w];
  const v = p !== undefined ? p : origW(date, w);
  return v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v);
}
/** most recent weigh-in on or before `date`; night beats morning on the same day */
function latestWeigh(date) {
  const iw = S.idx.weight;
  if (!iw) return null;
  const days = new Set([...Object.keys(iw.entries), ...Object.keys(iw.night), ...Object.keys(S.pending.weight)]);
  for (const d of [...days].filter(x => x <= date).sort().reverse()) {
    const n = curW(d, 'n'), m = curW(d, 'm');
    if (n !== null || m !== null) return { date: d, kg: n ?? m, when: n !== null ? 'night' : 'morning' };
  }
  return null;
}

/** BMI (WHO bands) plus the healthy weight range for this height */
function bmiInfo(kg, cm) {
  const m = cm / 100, bmi = kg / (m * m);
  const lo = +(18.5 * m * m).toFixed(1), hi = +(24.9 * m * m).toFixed(1);
  let label, cls, ico, advice;
  if (bmi < 16) { label = 'Severely underweight'; cls = 'bad'; ico = 'alert-triangle'; advice = `About ${(lo - kg).toFixed(1)} kg below the healthy range. Please speak to a doctor.`; }
  else if (bmi < 18.5) { label = 'Underweight'; cls = 'warn'; ico = 'alert-triangle'; advice = `About ${(lo - kg).toFixed(1)} kg below the healthy range. Consider eating a bit more or checking with a dietitian.`; }
  else if (bmi < 25) { label = 'Healthy weight'; cls = 'good'; ico = 'circle-check'; advice = 'Right in the healthy range. Keep it up.'; }
  else if (bmi < 30) { label = 'Overweight'; cls = 'warn'; ico = 'alert-triangle'; advice = `About ${(kg - hi).toFixed(1)} kg above the healthy range.`; }
  else { label = 'Obese'; cls = 'bad'; ico = 'alert-octagon'; advice = `About ${(kg - hi).toFixed(1)} kg above the healthy range. Consider checking in with a doctor.`; }
  return { bmi, label, cls, ico, advice, lo, hi };
}

/** consecutive done days ending at date; with a task name, days it does not apply to are skipped, not counted as breaks */
function streakEnding(set, date, name) {
  let n = 0, k = date;
  for (let guard = 0; guard < 800; guard++) {
    if (name && !taskStarted(name, k)) { if (!S.idx || k < S.idx.first) break; k = addDays(k, -1); continue; }
    if (!set.has(k)) break;
    n++; k = addDays(k, -1);
  }
  return n;
}

function dayScore(date) {
  let done = 0, total = 0;
  for (const k of ['dos', 'habits']) {
    const ix = S.idx[k]; if (!ix) continue;
    const items = ix.items.filter(n => taskStarted(n, date));
    total += items.length;
    done += items.filter(n => currentGrid(k, n, date)).length;
  }
  return { done, total, pct: total ? done / total : 0 };
}
const ringBg = pct => `conic-gradient(var(--done) ${Math.round(pct * 360)}deg, var(--miss) 0)`;
const mondayOf = k => addDays(k, -((dow(k) + 6) % 7));

function renderLog() {
  const date = S.logDate, t = todayKey();
  $('#dateLabel').textContent = date === t ? 'Today' : fmt(date, { weekday: 'long' });
  $('#dateSub').textContent = fmt(date, { day: 'numeric', month: 'long', year: 'numeric' }) + (date === t ? ` · ${fmt(date, { weekday: 'long' })}` : '');
  if (date !== t && t >= S.idx.first && t <= S.idx.last) $('#dateSub').append(' · ', h('button', { class: 'linkbtn', onclick: () => { S.logDate = t; renderLog(); } }, 'Go to today'));
  $$('.seg:not(.notify-mode) button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === S.mode)));
  S.countFns = [];
  renderWeekStrip();
  const body = $('#logBody');
  fill(body, S.mode === 'week' ? buildWeek() : buildDay());
  updateSaveBar();
}

function updateLogMeta() {
  renderWeekStrip();
  const old = $('#summaryCard');
  if (old) old.replaceWith(buildSummary(S.logDate));
  S.countFns.forEach(f => f());
  updateSaveBar();
}

function renderWeekStrip() {
  const start = mondayOf(S.logDate), t = todayKey(), pend = pendingDates();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const strip = $('#weekStrip');
  const inRange = d => d >= S.idx.first && d <= S.idx.last;
  fill(strip,
    h('button', { class: 'icon-btn', 'aria-label': 'Previous week', disabled: addDays(start, -1) < S.idx.first, onclick: () => { S.logDate = clampDate(addDays(S.logDate, -7)); renderLog(); } }, icon('chevron-left')),
    h('div', { class: 'week-days' }, days.map(d => {
      const sc = dayScore(d);
      return h('button', {
        class: 'day-chip' + (d === S.logDate ? ' sel' : '') + (d === t ? ' today' : '') + (pend.has(d) ? ' pend' : ''),
        disabled: !inRange(d), 'aria-label': fmtLong(d) + ` — ${sc.done} of ${sc.total} done`,
        onclick: () => { S.logDate = d; renderLog(); }
      }, h('span', { class: 'dw' }, DOW[dow(d)]), h('span', { class: 'dn' }, parseKey(d).getDate()),
        h('span', { class: 'ring', style: `background:${ringBg(sc.pct)}` }));
    })),
    h('button', { class: 'icon-btn', 'aria-label': 'Next week', disabled: addDays(start, 7) > S.idx.last, onclick: () => { S.logDate = clampDate(addDays(S.logDate, 7)); renderLog(); } }, icon('chevron-right')),
    !days.includes(t) && inRange(t) ? h('button', { class: 'btn small ghost', onclick: () => { S.logDate = t; renderLog(); } }, 'Today') : null
  );
}

function buildSummary(date) {
  const sc = dayScore(date);
  const pills = [];
  if (S.idx.period) {
    const P = analyzePeriod();
    if (currentPeriod(date)) pills.push(h('span', { class: 'pill pink' }, icon('droplet'), 'Period day'));
    if (P.periods.length) {
      const cd = cycleDayOn(P, date);
      if (cd) pills.push(h('span', { class: 'pill pink' }, `Cycle day ${cd.day} · ${cd.phase}`));
      if (P.next && date <= addDays(P.next, 10)) pills.push(h('span', { class: 'pill' }, P.late && date >= P.next ? `Period ${plural(P.late, 'day')} late` : `Next period ${fmt(P.next)}`));
    }
  }
  if (S.idx.weight) {
    const wm = curW(date, 'm'), wn = curW(date, 'n');
    if (wm !== null || wn !== null) pills.push(h('span', { class: 'pill teal' }, icon('scale'), [wm !== null ? `AM ${wm}` : null, wn !== null ? `PM ${wn}` : null].filter(Boolean).join(' · ') + ' kg'));
    const lw = latestWeigh(date), cm = S.data.profile?.height;
    if (lw && cm) { const b = bmiInfo(lw.kg, cm); if (b.cls !== 'good') pills.push(h('span', { class: 'pill ' + b.cls }, icon(b.ico), `BMI ${b.bmi.toFixed(1)} · ${b.label}`)); }
  }
  const best = ['dos', 'habits'].flatMap(k => (S.idx[k]?.items || []).filter(n => taskStarted(n, date)).map(n => ({ n, s: streakEnding(S.idx[k].sets[n], addDays(date, -1), n) + (currentGrid(k, n, date) ? 1 : 0) }))).sort((a, b) => b.s - a.s)[0];
  if (best && best.s >= 3) pills.push(h('span', { class: 'pill' }, icon('flame'), `${best.n} · ${best.s} days`));
  const left = sc.total - sc.done;
  return h('div', { class: 'card summary', id: 'summaryCard' },
    h('div', { class: 'big-ring', style: `background:${ringBg(sc.pct)}` }, h('div', null, Math.round(sc.pct * 100) + '%')),
    h('div', null,
      h('div', { class: 'lead' }, `${sc.done} of ${sc.total} done`),
      h('p', { class: 'sub' }, left === 0 ? 'Everything ticked. Lovely.' : `${plural(left, 'item')} to go across Daily Dos and Habits`),
      pills.length ? h('div', { class: 'pillset' }, pills) : null));
}

function tapTile(k, name, date, extra = {}) {
  const ix = S.idx[k];
  const inSheet = ix.dateSet.has(date) && taskStarted(name, date);
  const btn = h('button', { class: 'tap', disabled: !inSheet, title: inSheet ? name : 'This date is not in the sheet' });
  const paint = () => {
    const on = currentGrid(k, name, date);
    btn.classList.toggle('on', on);
    btn.classList.toggle('changed', pkey(date, name) in S.pending.grid[k]);
    btn.setAttribute('aria-pressed', String(on));
    const streak = ix.sets[name] ? streakEnding(ix.sets[name], addDays(date, -1), name) + (on ? 1 : 0) : 0;
    let meta = null;
    if (k !== 'products' && streak >= 2) meta = h('span', { class: 'tm', title: `${streak}-day streak` }, icon('flame'), streak);
    if (k === 'products' && extra.last) meta = h('span', { class: 'tm', title: 'Last bought' }, fmt(extra.last));
    fill(btn, icon(iconFor(name, k), 'ic'),
      extra.planned ? h('span', { class: 'tag-mini' }, 'On list') : null,
      h('span', { class: 'tn' }, name), meta, h('span', { class: 'ck' }, icon('check')));
  };
  btn.addEventListener('click', () => { setGrid(k, name, date, !currentGrid(k, name, date)); paint(); updateLogMeta(); });
  paint();
  return btn;
}

function section(iconName, title, countFn, ...content) {
  const count = h('span', { class: 'count' });
  if (countFn) { const f = () => { count.textContent = countFn(); }; f(); S.countFns.push(f); }
  return h('div', { class: 'section' }, h('div', { class: 'section-head' }, icon(iconName), h('h2', null, title), count), ...content);
}

function buildDay() {
  const date = S.logDate;
  const wrap = h('div');
  wrap.append(buildSummary(date));
  const doneOf = (k, names) => () => `${names.filter(n => currentGrid(k, n, date)).length}/${names.length}`;

  if (S.idx.dos) {
    for (const [g, ic] of GROUPS) {
      const names = S.idx.dos.items.filter(n => groupOf(n) === g && taskStarted(n, date));
      if (!names.length) continue;
      wrap.append(section(ic, g, doneOf('dos', names), h('div', { class: 'tiles-grid' }, names.map(n => tapTile('dos', n, date)))));
    }
  }
  if (S.idx.habits) {
    const names = S.idx.habits.items.filter(n => taskStarted(n, date));
    wrap.append(section('leaf', 'Habits', doneOf('habits', names), h('div', { class: 'tiles-grid' }, names.map(n => tapTile('habits', n, date)))));
  }

  // body: period + weight
  const body = [];
  if (S.idx.period) {
    const inCal = S.idx.period.dateSet.has(date);
    const pb = h('button', { class: 'tap pink', disabled: !inCal });
    const paintP = () => {
      const on = currentPeriod(date);
      pb.classList.toggle('on', on); pb.classList.toggle('changed', date in S.pending.period);
      pb.setAttribute('aria-pressed', String(on));
      fill(pb, icon('droplet', 'ic'), h('span', { class: 'tn' }, on ? 'Period day' : 'Period'), h('span', { class: 'ck' }, icon('check')));
    };
    pb.addEventListener('click', () => { setPeriod(date, !currentPeriod(date)); paintP(); updateLogMeta(); });
    paintP();
    body.push(pb);
  }
  if (S.idx.weight) body.push(buildWeightTile(date));
  if (body.length) {
    const sec = section('heart-rate-monitor', 'Body', null, h('div', { class: 'tiles-grid' }, body));
    if (S.idx.weight) {
      const box = h('div');
      const paintBmi = () => fill(box, buildBmi(date));
      paintBmi(); S.countFns.push(paintBmi);
      sec.append(box);
    }
    wrap.append(sec);
  }
  wrap.append(buildWater(date));
  wrap.append(buildSleep(date));
  if (typeof Health !== 'undefined') wrap.append(Health.build(date));
  wrap.append(buildWork(date));

  if (S.idx.products || S.data.sheets.buy) wrap.append(buildBoughtLink(date));
  return wrap;
}

function buildWeightTile(date) {
  const enabled = S.idx.weight.dateSet.has(date);
  const prev = latestWeigh(addDays(date, -1));
  const tile = h('div', { class: 'tap weight' + (date in S.pending.weight ? ' changed' : '') });
  const field = (w, label, ico) => {
    const orig = origW(date, w);
    const inp = h('input', {
      type: 'number', step: '0.1', min: '20', max: '300', value: S.pending.weight[date]?.[w] ?? (orig ?? ''), placeholder: 'kg',
      inputmode: 'decimal', 'aria-label': `${label} weight in kg`, disabled: !enabled,
      oninput: e => {
        const v = e.target.value, o = orig === undefined ? '' : String(orig), pw = S.pending.weight;
        if (v === o) { if (pw[date]) { delete pw[date][w]; if (!Object.keys(pw[date]).length) delete pw[date]; } }
        else (pw[date] ||= {})[w] = v;
        tile.classList.toggle('changed', date in pw);
        updateLogMeta();
      }
    });
    return h('label', { class: 'wfield' }, h('span', { class: 'wl' }, icon(ico), label), h('div', { class: 'wrow' }, inp, h('span', null, 'kg')));
  };
  fill(tile, icon('scale', 'ic'),
    h('div', { class: 'wfields' }, field('m', 'Morning', 'sunrise'), field('n', 'Night', 'moon')),
    h('div', { class: 'tn' }, prev ? `Last ${prev.kg} kg (${prev.when}) · ${fmt(prev.date)}` : 'Weight'));
  return tile;
}

function buildBmi(date) {
  const cm = S.data.profile?.height, lw = latestWeigh(date);
  if (!cm) {
    return h('div', { class: 'bmi' }, icon('ruler-measure'), h('div', null, h('b', null, 'Add your height to see BMI'),
      h('p', { class: 'sub' }, 'We will warn you when your weight drifts out of the healthy range. ', h('button', { class: 'linkbtn', onclick: () => openProfileDialog() }, 'Set height'))));
  }
  if (!lw) return null;
  const b = bmiInfo(lw.kg, cm);
  return h('div', { class: 'bmi ' + b.cls }, icon(b.ico), h('div', null,
    h('b', null, `BMI ${b.bmi.toFixed(1)} · ${b.label}`),
    h('p', { class: 'sub' }, `${b.advice} Healthy range for ${cm} cm: ${b.lo}–${b.hi} kg. Based on ${lw.kg} kg (${lw.when}, ${fmt(lw.date)}).`)));
}

/* ---------- water tracker: a body that fills up ---------- */
const BODY_SHAPES = {
  female: '<circle cx="50" cy="20" r="13"/><path d="M36 38 L64 38 L67 58 L60 86 L75 142 L25 142 L40 86 L33 58 Z"/><path d="M33 42 L20 50 L14 98 L23 100 L31 66 Z"/><path d="M67 42 L80 50 L86 98 L77 100 L69 66 Z"/><path d="M33 138 L49 138 L47 228 L36 228 Z"/><path d="M51 138 L67 138 L64 228 L53 228 Z"/>',
  male: '<circle cx="50" cy="20" r="13"/><path d="M28 38 L72 38 L69 100 L65 128 L35 128 L31 100 Z"/><path d="M29 41 L16 50 L10 108 L21 110 L30 68 Z"/><path d="M71 41 L84 50 L90 108 L79 110 L70 68 Z"/><path d="M35 124 L49 124 L47 228 L35 228 Z"/><path d="M51 124 L65 124 L65 228 L53 228 Z"/>'
};
/* When the goal is met the body turns into a happy, glossy green figure (shown by .happy on .water-body). */
const HAPPY_LAYER = `<defs>
    <linearGradient id="hGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="0" spreadMethod="repeat">
      <stop offset="0" style="stop-color:color-mix(in srgb, var(--accent) 60%, white)"/>
      <stop offset=".5" style="stop-color:var(--accent-strong)"/>
      <stop offset="1" style="stop-color:color-mix(in srgb, var(--accent) 60%, white)"/>
      <animateTransform attributeName="gradientTransform" type="translate" from="0 0" to="100 0" dur="4s" repeatCount="indefinite"/>
    </linearGradient>
    <linearGradient id="hCyl" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#000" stop-opacity=".38"/><stop offset=".3" stop-color="#fff" stop-opacity=".22"/>
      <stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".42"/>
    </linearGradient>
    <radialGradient id="hGloss" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
  </defs>
  <g class="happy-layer" clip-path="url(#wclip)">
    <rect x="-10" y="0" width="120" height="240" fill="url(#hGrad)"/>
    <rect x="-10" y="0" width="120" height="240" fill="url(#hCyl)"/>
    <ellipse cx="44" cy="12" rx="6" ry="4" fill="url(#hGloss)"/>
    <ellipse cx="38" cy="52" rx="4" ry="14" fill="url(#hGloss)" opacity=".5"/>
  </g>
  <g class="face">
    <ellipse class="eye" cx="44.5" cy="17" rx="3" ry="3.6" fill="#fff"/><ellipse class="eye" cx="55.5" cy="17" rx="3" ry="3.6" fill="#fff"/>
    <circle class="pupil" cx="45" cy="17.6" r="1.5" fill="#0b2a20"/><circle class="pupil" cx="56" cy="17.6" r="1.5" fill="#0b2a20"/>
    <path d="M42.5 22.5 Q50 33.5 57.5 22.5 Z" fill="#0b2a20"/>
    <path d="M43.6 22.5 H56.4 Q54.6 26.6 50 26.9 Q45.4 26.6 43.6 22.5 Z" fill="#fff"/>
    <path d="M47 29.6 Q50 27.8 53 29.6 Q50 31.4 47 29.6 Z" fill="#e8737f"/>
    <ellipse cx="40.5" cy="22" rx="2.2" ry="1.4" fill="#ff8a9a" opacity=".45"/><ellipse cx="59.5" cy="22" rx="2.2" ry="1.4" fill="#ff8a9a" opacity=".45"/>
  </g>`;
const WAVE_PATH = 'M-100 4 Q-75 -3 -50 4 T0 4 T50 4 T100 4 T150 4 T200 4 V260 H-100 Z';
const svgBox = html => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; };
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const mlText = ml => Math.round(ml).toLocaleString('en-IN');

function buildWater(date) {
  const prof = S.data.profile, ready = prof.waterGoal && prof.tumbler;
  if (!ready) {
    return section('glass-full', 'Water tracker', null, h('div', { class: 'card water-card' },
      h('div', { class: 'water-info' }, h('b', null, 'Set up your water goal'),
        h('p', { class: 'sub' }, 'Choose how much you want to drink each day and the size of your tumbler, then tap to fill your body up.'),
        h('button', { class: 'btn primary', onclick: () => openProfileDialog() }, icon('droplet'), 'Set up'))));
  }
  const goal = prof.waterGoal, tumbler = prof.tumbler;
  const shape = viewedGender() === 'female' ? BODY_SHAPES.female : BODY_SHAPES.male;
  const fig = svgBox(`<svg viewBox="0 0 100 240" role="img" aria-label="Body filling with water">
    <defs><clipPath id="wclip">${shape}</clipPath></defs>
    <g class="outline">${shape}</g>
    <g class="shape">${shape}</g>
    <g clip-path="url(#wclip)"><g class="water-level"><g class="water-wave"><path d="${WAVE_PATH}" fill="var(--water)" opacity=".85"/></g></g></g>${HAPPY_LAYER}</svg>`);
  const level = $('.water-level', fig);
  const bodyBox = h('div', { class: 'water-body' }, fig);

  const total = h('div', { class: 'water-total' }), sub = h('p', { class: 'sub' }), logBox = h('div', { class: 'water-log' });
  const undoBtn = h('button', { class: 'btn small ghost', onclick: () => change(() => undoWater(date)) }, icon('arrow-back-up'), 'Undo last');
  const inRange = date >= S.idx.first && date <= S.idx.last;
  const paint = () => {
    const day = S.data.water.days[date] || { total: 0, log: [] };
    const p = day.total / goal;
    level.style.transform = `translateY(${7 + (1 - Math.min(p, 1)) * 223}px)`;
    bodyBox.classList.toggle('happy', p >= 1);
    fill(total, mlText(day.total), h('small', null, ` / ${mlText(goal)} ml · ${Math.round(p * 100)}%`));
    const left = goal - day.total;
    sub.textContent = !day.total ? `Nothing yet. Tap the tumbler when you drink.`
      : left > 0 ? `${mlText(left)} ml to go, about ${plural(Math.ceil(left / tumbler), 'tumbler')}.`
      : `Goal reached${day.total > goal ? ` (+${mlText(day.total - goal)} ml extra)` : ''}. Well done!`;
    fill(logBox, day.log.map(e => h('span', { class: 'tag' }, `${e.t} · +${e.ml} ml`)));
    undoBtn.disabled = !day.log.length;
  };
  const change = fn => { fn(); paint(); };
  const glass = svgBox('<svg viewBox="0 0 40 56"><defs><clipPath id="gclip"><path d="M5 3 H35 L31 50 Q31 54 27 54 H13 Q9 54 9 50 Z"/></clipPath></defs><path d="M5 3 H35 L31 50 Q31 54 27 54 H13 Q9 54 9 50 Z" fill="none" stroke="var(--water)" stroke-width="2.5" stroke-linejoin="round"/><rect x="0" y="20" width="40" height="40" fill="var(--water)" clip-path="url(#gclip)"/></svg>');
  const custom = h('input', { type: 'number', min: '1', max: '3000', step: '10', placeholder: 'ml', inputmode: 'numeric', 'aria-label': 'Custom amount in ml' });
  const addCustom = e => { e.preventDefault(); const ml = Number(custom.value); if (!(ml >= 1 && ml <= 3000)) return toast('Enter between 1 and 3000 ml.', true); change(() => drinkWater(date, ml)); custom.value = ''; };

  const card = h('div', { class: 'card water-card' },
    bodyBox,
    h('div', { class: 'water-info' }, total, sub,
      h('div', { class: 'water-actions' },
        h('button', { class: 'glass-btn', disabled: !inRange, onclick: () => change(() => drinkWater(date, tumbler)), 'aria-label': `Add one tumbler, ${tumbler} ml` },
          glass, h('span', null, `+ ${mlText(tumbler)} ml`, h('small', null, 'one tumbler'))),
        h('form', { class: 'water-custom', onsubmit: addCustom }, custom, h('button', { class: 'btn ghost', disabled: !inRange }, icon('plus'), 'Add')),
        undoBtn),
      logBox));
  paint();
  return section('glass-full', 'Water tracker', () => `${mlText(S.data.water.days[date]?.total || 0)} ml`, card);
}

/* ---------- sleep: tap Wake up / Sleep to stamp the current time ---------- */
/** hour (0-6) before which a Sleep tap counts as the previous day's bedtime; 0 = off */
const sleepCutoff = () => { const v = Number(store.get('sleepCutoff', 4)); return v >= 0 && v <= 6 ? v : 4; };
const clockMins = t => { const [hh, mm] = t.split(':').map(Number); return hh * 60 + mm; };
const durText = m => `${Math.floor(m / 60)}h ${pad(m % 60)}m`;

/** saves the current time as wake-up or bedtime; just after midnight, bedtime belongs to the day that ended */
function stampSleep(kind, date = todayKey()) {
  const now = nowHM();
  let target = date;
  if (kind === 'sleep' && clockMins(now) < sleepCutoff() * 60 && addDays(date, -1) >= S.idx.first) target = addDays(date, -1);
  sendQuick('setSleep', { date: target, kind, time: now });
  if (target !== date) toast(`Saved as bedtime for ${fmt(target)}, since it is past midnight.`);
  return { target, time: now };
}

/* ---------- home-screen shortcuts: ./?do=wake | sleep | buy (long-press the app icon) ---------- */
const SHORTCUT = (() => { try { return new URLSearchParams(location.search).get('do') || ''; } catch { return ''; } })();
function runShortcut() {
  if (!SHORTCUT || runShortcut.done) return;
  runShortcut.done = true;
  try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
  if (!S.data || S.groupMode || S.readOnly) return;
  const t = todayKey();
  if (SHORTCUT === 'wake' || SHORTCUT === 'sleep') {
    if (t < S.idx.first || t > S.idx.last) return toast(`Your ${S.idx.year} file does not cover today. Upload this year's file first.`, true);
    const was = S.data.sleep.days[t]?.[SHORTCUT];
    const r = stampSleep(SHORTCUT, t);
    switchTab('log');
    const time = new Date(`2000-01-01T${r.time}`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    toast(SHORTCUT === 'wake' ? `Good morning ☀️ Woke up at ${time}, saved${was ? ` (was ${was})` : ''}` : `Good night 🌙 Bedtime ${time} saved`);
  } else if (SHORTCUT === 'buy') {
    if (!S.data.sheets.buy) return;
    S.buyMonth = MONTHS[parseKey(t).getMonth()]; S.buyDraft = null;
    switchTab('buy');
    setTimeout(() => { const s = $('#qbSearch'); s?.scrollIntoView({ block: 'start', behavior: 'auto' }); s?.focus(); }, 120);
  }
}

function buildSleep(date) {
  const inRange = date >= S.idx.first && date <= S.idx.last, isToday = date === todayKey();
  const get = d => S.data.sleep.days[d] || { wake: '', sleep: '' };
  const summary = h('p', { class: 'sub' });
  const col = (kind, ico, label, doneLabel) => {
    const input = h('input', { type: 'time', 'aria-label': `${label} time`, disabled: !inRange,
      onchange: e => { sendQuick('setSleep', { date, kind, time: e.target.value }); paint(); } });
    const btn = h('button', { class: 'btn sleep-btn', disabled: !(inRange && isToday), title: isToday ? '' : 'Buttons record the current time, so they work on today only. Use the time box to fix other days.',
      onclick: () => { stampSleep(kind, date); paint(); } }, icon(ico), label);
    const paintCol = () => { input.value = get(date)[kind]; };
    return { box: h('div', { class: 'sleep-col' }, btn, h('label', { class: 'sleep-time' }, h('span', null, doneLabel), input)), input, paintCol };
  };
  const wake = col('wake', 'sunrise', 'Wake up', 'Woke at'), bed = col('sleep', 'moon', 'Sleep', 'Slept at');
  function paint() {
    wake.paintCol(); bed.paintCol();
    const w = get(date).wake, prevBed = get(addDays(date, -1)).sleep;
    summary.textContent = w && prevBed ? `Last night: ${durText((clockMins(w) - clockMins(prevBed) + 1440) % 1440)} (${prevBed} → ${w})`
      : w || get(date).sleep ? "The sleep total appears once last night's bedtime and this morning's wake-up are both logged."
      : isToday ? 'Tap Wake up in the morning and Sleep at night. The current time is saved.' : 'Nothing logged for this day.';
    if (isToday && sleepCutoff() && clockMins(nowHM()) < sleepCutoff() * 60 && addDays(date, -1) >= S.idx.first) summary.textContent += ` It is past midnight, so Sleep will be saved to ${fmt(addDays(date, -1))}.`;
  }
  paint();
  return section('moon', 'Sleep', null, h('div', { class: 'card sleep-card' }, h('div', { class: 'sleep-actions' }, wake.box, bed.box), summary));
}

/* ---------- work location: WFO / WFH / Leave / Holiday ---------- */
const WORK = [['WFO', 'building', 'Office'], ['WFH', 'home', 'Home'], ['Leave', 'beach', 'Leave'], ['Holiday', 'confetti', 'Holiday']];
const WORK_LABEL = { WFO: 'Office', WFH: 'Home', Leave: 'Leave', Holiday: 'Holiday' };

function buildWork(date) {
  const inRange = date >= S.idx.first && date <= S.idx.last;
  const get = () => S.data.work.days[date] || { status: '', note: '' };
  const btns = h('div', { class: 'work-opts' });
  const note = h('input', { type: 'text', maxlength: '120', placeholder: 'Note (optional)', 'aria-label': 'Work note', disabled: !inRange,
    onchange: e => sendQuick('setWork', { date, status: get().status, note: e.target.value.trim() }) });
  const hint = h('p', { class: 'sub' });
  const paint = () => {
    const cur = get().status;
    fill(btns, WORK.map(([v, ico, label]) => h('button', { class: 'btn small ' + (cur === v ? 'primary' : 'ghost'), 'aria-pressed': String(cur === v), disabled: !inRange,
      onclick: () => {
        const before = ['dos', 'habits'].flatMap(k => (S.idx[k]?.items || []).filter(n => taskStarted(n, date))).join('|');
        sendQuick('setWork', { date, status: cur === v ? '' : v, note: get().note }); paint();
        // Leave / Holiday turn the day into a weekend day for Weekdays / Weekends tasks
        if (['dos', 'habits'].flatMap(k => (S.idx[k]?.items || []).filter(n => taskStarted(n, date))).join('|') !== before) renderLog();
      } }, icon(ico), label)));
    note.value = get().note;
    hint.textContent = cur ? '' : [0, 6].includes(dow(date)) ? 'Weekend. Nothing needs logging unless you worked.' : 'Where are you working today? Tap again to clear.';
  };
  paint();
  return section('building', 'Work', () => WORK_LABEL[get().status] || '', h('div', { class: 'card work-card' }, btns, note, hint));
}

/** Updates the screen straight away, then tells the sheet; reloads from the sheet if that fails. */
async function sendQuick(action, payload) {
  if (S.readOnly) return toast('This is a read-only view.', true);
  applyLocal(action, payload);
  S.countFns.forEach(f => f());
  if (S.demo) return;
  try { await api(action, payload); }
  catch (err) { toast(err.message, true); loadSheet({ quiet: true }); }
}
function drinkWater(date, ml) {
  const before = S.data.water.days[date]?.total || 0, goal = S.data.profile.waterGoal;
  sendQuick('addWater', { date, ml: Math.round(ml), time: nowHM() });
  if (before < goal && before + ml >= goal) toast('Daily water goal reached! 🎉');
}
function undoWater(date) { sendQuick('undoWater', { date }); }

/* ---------- height, water goal and tumbler setup ---------- */
function profileForm(onDone, onCancel) {
  const cur = S.data.profile || {}, last = store.get('profile', {});
  const val = k => cur[k] || last[k] || '';
  const num = (v, ph, extra = {}) => h('input', { type: 'number', inputmode: 'decimal', placeholder: ph, value: v, required: true, ...extra });
  const height = num(val('height'), 'e.g. 160', { min: '80', max: '250', step: '0.5' });
  const goal = num(val('waterGoal') || 2000, 'ml', { min: '500', max: '10000', step: '50' });
  const tumbler = num(val('tumbler') || 250, 'ml', { min: '50', max: '3000', step: '10' });
  const chips = (input, opts) => h('div', { class: 'chips' }, opts.map(([ml, lbl]) => h('button', { type: 'button', class: 'chip', onclick: () => { input.value = ml; sync(); } }, lbl)));
  const sync = () => $$('.chip', form).forEach(c => { const inp = c.parentNode.previousElementSibling; c.setAttribute('aria-pressed', String(inp && Number(inp.value) === Number(c.dataset.ml))); });
  const status = h('p', { class: 'sub err' });
  const form = h('form', {
    class: 'profile-form',
    onsubmit: async e => {
      e.preventDefault();
      const p = { height: Number(height.value), waterGoal: Number(goal.value), tumbler: Number(tumbler.value) };
      const btn = $('button[type=submit]', form);
      btn.disabled = true; status.textContent = '';
      try {
        await api('saveProfile', p);
        if (!S.demo) applyLocal('saveProfile', p);
        store.set('profile', p);
        toast('Saved');
        onDone();
      } catch (err) { status.textContent = err.message; btn.disabled = false; }
    }
  },
    h('label', null, 'Height (cm)', height),
    h('label', null, 'Daily water goal (ml)', goal, chips(goal, [[1500, '1.5 L'], [2000, '2 L'], [2500, '2.5 L'], [3000, '3 L']])),
    h('label', null, 'Tumbler size (ml)', tumbler, chips(tumbler, [[250, '250'], [350, '350'], [500, '500'], [750, '750'], [1000, '1 L']])),
    h('p', { class: 'sub' }, 'You can also add any custom amount while logging water.'),
    status,
    h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save'), onCancel ? h('button', { class: 'btn ghost', type: 'button', onclick: onCancel }, 'Later') : null));
  $$('.chip', form).forEach(c => { c.dataset.ml = c.textContent.includes('L') ? parseFloat(c.textContent) * 1000 : c.textContent; });
  [height, goal, tumbler].forEach(i => i.addEventListener('input', sync));
  sync();
  return form;
}

function openProfileDialog() {
  if (S.readOnly) return toast('This is a read-only view.', true);
  const dlg = h('dialog', { class: 'modal' });
  const close = () => { dlg.close(); dlg.remove(); };
  const done = () => { close(); if (S.data) { renderAll(); renderProfileBox(); } };
  dlg.append(h('div', { class: 'card' }, h('h2', null, 'Set up body & water'),
    h('p', { class: 'sub' }, 'Height gives you BMI and a healthy weight range. The goal and tumbler power the water tracker.'),
    profileForm(done, close)));
  dlg.addEventListener('cancel', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

/** asks once per file when height / water goal / tumbler have never been set */
function maybePromptProfile() {
  const p = S.data.profile;
  if (S.readOnly || S.demo || (p.height && p.waterGoal && p.tumbler)) return;
  const key = `${S.viewUid}_${S.year}`;
  (S.profileAsked ||= new Set());
  if (S.profileAsked.has(key)) return;
  S.profileAsked.add(key);
  openProfileDialog();
}

function renderProfileBox() {
  const box = $('#profileBox');
  if (!box) return;
  if (!S.data) { fill(box, h('p', { class: 'sub' }, 'Load your sheet to edit these.')); return; }
  if (S.readOnly) {
    const p = S.data.profile;
    fill(box, h('p', { class: 'sub' }, `Height ${p.height || '—'} cm · Goal ${p.waterGoal || '—'} ml · Tumbler ${p.tumbler || '—'} ml`));
    return;
  }
  fill(box, profileForm(() => { renderProfileBox(); if (S.tab === 'log') renderLog(); }));
}

/** Today: what was bought that day; buying itself happens in Buy list → Quick buy */
function buildBoughtLink(date) {
  const names = new Map();
  (S.idx.products?.items || []).forEach(n => { if (S.idx.products.sets[n]?.has(date)) names.set(norm(n), n); });
  (S.data.oneTime || []).forEach(o => { if (o.date === date) names.set(norm(o.product), o.product); });
  const month = MONTHS[parseKey(date).getMonth()];
  const price = n => (S.data.sheets.buy?.months[month] || []).find(i => norm(i.product) === norm(n))?.cost;
  const list = [...names.values()];
  const go = () => {
    S.buyMonth = month; S.buyDraft = null; S.buyEdit = false;
    switchTab('buy');
    setTimeout(() => { const s = $('#qbSearch'); s?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }); s?.focus({ preventScroll: true }); }, 120);
  };
  const isToday = date === todayKey();
  return section('shopping-bag', isToday ? 'Bought today' : 'Bought', () => plural(list.length, 'item'),
    list.length ? h('div', { class: 'bought-today' }, list.map(n => h('span', { class: 'bought-today-item' }, icon(iconFor(n, 'products')), ' ', n,
      Number(price(n)) > 0 ? h('b', null, ' ' + rupee(Number(price(n)))) : null)))
      : h('p', { class: 'sub', style: 'margin:0 0 10px' }, isToday ? 'Nothing logged yet today.' : 'Nothing bought on this day.'),
    S.readOnly ? null : h('button', { class: 'btn ghost', type: 'button', onclick: go }, icon('bolt'), isToday ? ' Log a purchase in Buy list' : ' Open Buy list'));
}

function buildProducts(date) {
  const ix = S.idx.products;
  const monthName = MONTHS[parseKey(date).getMonth()];
  const planned = new Set((S.data.sheets.buy?.months[monthName] || []).map(i => norm(i.product)));
  const all = () => [...ix.items, ...S.pending.newProducts.filter(n => !ix.items.some(i => norm(i) === norm(n)))];
  const lastBought = name => [...(ix.sets[name] || [])].filter(d => d < date).sort().pop();
  const grid = h('div', { class: 'tiles-grid' });
  let q = '';
  const draw = () => {
    const names = all();
    let show;
    if (q) show = names.filter(n => norm(n).includes(norm(q)));
    else {
      show = names.filter(n => planned.has(norm(n)) || currentGrid('products', n, date));
      if (!show.length) show = [...names].sort((a, b) => (ix.sets[b]?.size || 0) - (ix.sets[a]?.size || 0)).slice(0, 6);
    }
    show.sort((a, b) => (planned.has(norm(b)) - planned.has(norm(a))) || a.localeCompare(b));
    fill(grid, ...show.slice(0, 30).map(n => tapTile('products', n, date, { planned: planned.has(norm(n)), last: lastBought(n) })));
    if (!show.length) grid.append(h('p', { class: 'sub' }, `No product matches “${q}”. Add it below.`));
  };
  draw();
  const newInp = h('input', { placeholder: 'New product name' });
  const countFn = () => `${all().filter(n => currentGrid('products', n, date)).length} bought`;
  return section('shopping-bag', 'Bought today', countFn,
    h('p', { class: 'sub', style: 'margin:-4px 0 10px' }, planned.size ? `Showing this month's list. Search to find any product.` : 'Search to find any product.'),
    h('div', { class: 'search-row' },
      h('input', { class: 'search', type: 'search', placeholder: 'Search products', oninput: e => { q = e.target.value; draw(); } }),
      h('form', {
        onsubmit: e => {
          e.preventDefault();
          const n = newInp.value.trim(); if (!n) return;
          const existing = all().find(x => norm(x) === norm(n));
          if (!existing) S.pending.newProducts.push(n);
          setGrid('products', existing || n, date, true);
          newInp.value = ''; draw(); updateLogMeta();
        }
      }, newInp, h('button', { class: 'btn ghost' }, icon('plus'), 'Add'))),
    grid);
}

function buildWeek() {
  const start = mondayOf(S.logDate), t = todayKey();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const cats = [['dos', 'Daily Dos'], ['habits', 'Habits'], ['products', 'Products'], ['period', 'Period']].filter(([k]) => S.idx[k]);
  if (!cats.some(([k]) => k === S.weekCat)) S.weekCat = cats[0]?.[0];
  const wrap = h('div', { class: 'card' });
  wrap.append(h('div', { class: 'week-cats' }, cats.map(([k, l]) => h('button', { class: 'chip', 'aria-pressed': String(S.weekCat === k), onclick: () => { S.weekCat = k; renderLog(); } }, l))));
  const grid = h('div', { class: 'wgrid' });
  grid.append(h('div'), ...days.map(d => h('div', { class: 'wh' + (d === t ? ' today' : '') }, DOW[dow(d)].slice(0, 2), h('br'), parseKey(d).getDate())));

  const cell = (getOn, setOn, isChanged, enabled, label, pink) => {
    const b = h('button', { class: 'wcell', disabled: !enabled, 'aria-label': label });
    if (pink) b.style.setProperty('--done', 'var(--pink)');
    const paint = () => { const on = getOn(); b.classList.toggle('on', on); b.classList.toggle('changed', isChanged()); b.setAttribute('aria-pressed', String(on)); fill(b, icon('check')); };
    b.addEventListener('click', () => { setOn(!getOn()); paint(); updateLogMeta(); });
    paint();
    return b;
  };
  const row = (k, name) => {
    grid.append(h('div', { class: 'wn', title: name }, icon(iconFor(name, k)), h('span', null, name)));
    days.forEach(d => grid.append(cell(() => currentGrid(k, name, d), on => setGrid(k, name, d, on), () => pkey(d, name) in S.pending.grid[k],
      S.idx[k].dateSet.has(d) && taskStarted(name, d), `${name}, ${fmtLong(d)}`)));
  };

  const k = S.weekCat;
  if (k === 'dos') {
    for (const [g] of GROUPS) {
      const names = S.idx.dos.items.filter(n => groupOf(n) === g);
      if (!names.length) continue;
      grid.append(h('div', { class: 'wg' }, g));
      names.forEach(n => row('dos', n));
    }
  } else if (k === 'habits') S.idx.habits.items.forEach(n => row('habits', n));
  else if (k === 'products') {
    const ix = S.idx.products;
    const months = new Set(days.map(d => MONTHS[parseKey(d).getMonth()]));
    const planned = new Set([...months].flatMap(m => (S.data.sheets.buy?.months[m] || []).map(i => norm(i.product))));
    const active = ix.items.filter(n => planned.has(norm(n)) || days.some(d => currentGrid('products', n, d)));
    const rest = ix.items.filter(n => !active.includes(n));
    if (active.length) { grid.append(h('div', { class: 'wg' }, 'Planned or bought this week')); active.forEach(n => row('products', n)); }
    grid.append(h('div', { class: 'wg' }, 'All other products'));
    rest.forEach(n => row('products', n));
  } else if (k === 'period') {
    grid.append(h('div', { class: 'wn' }, icon('droplet'), h('span', null, 'Period day')));
    days.forEach(d => grid.append(cell(() => currentPeriod(d), on => setPeriod(d, on), () => d in S.pending.period,
      S.idx.period.dateSet.has(d), `Period, ${fmtLong(d)}`, true)));
  }
  wrap.append(h('div', { class: 'wscroll' }, grid));
  wrap.append(h('p', { class: 'sub', style: 'margin-top:12px' }, 'Tap circles to mark days. Changes across the week save together.'));
  return wrap;
}

function updateSaveBar() {
  const n = pendingCount();
  $('#saveBar').hidden = n === 0;
  const dcount = pendingDates().size;
  $('#pendingText').textContent = plural(n, 'change') + (dcount > 1 ? ` on ${dcount} days` : '');
}

async function saveAll() {
  if (S.readOnly) return toast('This is a read-only view.', true);
  const p = S.pending, days = {};
  const day = d => (days[d] ||= { date: d, grid: { products: {}, dos: {}, habits: {} } });
  for (const k of ['products', 'dos', 'habits']) {
    for (const [key, on] of Object.entries(p.grid[k])) day(key.slice(0, 10)).grid[k][key.slice(11)] = on;
  }
  for (const [d, on] of Object.entries(p.period)) day(d).period = on;
  for (const [d, w] of Object.entries(p.weight)) day(d).weight = Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v === '' ? '' : Number(v)]));
  const list = Object.values(days).sort((a, b) => a.date < b.date ? -1 : 1);
  const btn = $('#saveDayBtn');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    try {
      await api('saveDays', { days: list });
    } catch (err) {
      // older deployed script without saveDays: save one day at a time
      if (!/unknown action/i.test(err.message)) throw err;
      for (const d of list) await api('saveDay', d);
    }
    if (!S.demo) applyLocal('saveDays', { days: list });
    const fresh = S.pending.newProducts.slice();
    S.pending = freshPending();
    if (fresh.length && typeof Cats !== 'undefined') Cats.soon(fresh);
    buildIndex();
    renderLog();
    toast(list.length > 1 ? `Saved ${list.length} days` : 'Saved');
    if (!S.demo) loadSheet({ quiet: true });
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = 'Save to sheet';
  }
}

/* =========================================================
 * BUY LIST
 * ======================================================= */
function defaultBuyMonth() {
  const t = todayKey();
  if (t.slice(0, 4) === S.idx.year) return MONTHS[parseKey(t).getMonth()];
  const months = S.data.sheets.buy?.months || {};
  return MONTHS.find(m => (months[m] || []).length) || MONTHS[parseKey(S.idx.first).getMonth()];
}
function monthKey(monthName) { return `${S.idx.year}-${pad(MONTHS.indexOf(monthName) + 1)}`; }
function boughtInMonth(product, monthName) {
  const ix = S.idx.products;
  const ym = monthKey(monthName);
  const name = ix?.items.find(i => norm(i) === norm(product));
  if (name) return [...ix.sets[name]].filter(d => monthOf(d) === ym).sort()[0] || null;
  // not a regular product: look in the one-time buys
  return (S.data.oneTime || []).filter(o => norm(o.product) === norm(product) && monthOf(o.date) === ym).map(o => o.date).sort()[0] || null;
}
function ensureDraft() {
  if (S.buyDraft && S.buyDraft.month === S.buyMonth) return;
  const items = (S.data.sheets.buy?.months[S.buyMonth] || []).map(i => ({ product: i.product, cost: i.cost ?? '' }));
  S.buyDraft = { month: S.buyMonth, items, budget: S.data.budgets?.[S.buyMonth] ?? '' };
  S.buyDirty = false;
}

function renderBuy() {
  if (!S.data.sheets.buy) { fill($('#tab-buy [data-ready]'), h('p', { class: 'empty' }, 'No "Month List To buy" sheet in this file.')); return; }
  ensureDraft();
  const months = S.data.sheets.buy.months;
  fill($('#monthChips'), ...MONTHS.map(m => h('button', {
    class: 'chip', 'aria-pressed': String(m === S.buyMonth),
    onclick: () => {
      if (S.buyDirty && !confirm('Discard unsaved changes to ' + S.buyMonth + '?')) return;
      S.buyMonth = m; S.buyDraft = null; S.buyEdit = false; S.boughtEditing = null; renderBuy();
    }
  }, m.slice(0, 3), (months[m] || []).length ? h('span', { class: 'dot', 'aria-label': 'has items' }) : null)));
  $('#buyMonthTitle').textContent = `${S.buyMonth} ${S.idx.year}`;
  const bi = $('#budgetInput');
  bi.value = S.buyDraft.budget;
  bi.oninput = () => { S.buyDraft.budget = bi.value; markBuyDirty(); renderBuySummary(); };
  fill($('#productNames'), ...(S.idx.products?.items || []).map(n => h('option', { value: n })));
  // the editor only shows what is still to buy; bought items stay in the list (and are saved) but live in the Bought card
  const rows = $('#buyRows');
  const pendingIdx = S.buyDraft.items.map((it, i) => [it, i]).filter(([it]) => !it.product.trim() || !boughtInMonth(it.product, S.buyMonth));
  fill(rows, ...pendingIdx.map(([it, i]) => buyRow(it, i)));
  if (!pendingIdx.length) rows.append(h('div', { class: 'empty-row' }, S.buyDraft.items.length ? 'Everything on this list is bought. Add more below.' : `Nothing planned for ${S.buyMonth} yet. Add a product below.`));
  $('#buyDirty').hidden = !S.buyDirty;
  $('#buyEditorWrap').dataset.open = String(!!S.buyEdit);
  renderQuickBuy();
  renderToBuy();
  renderBought();
  renderCatsCard();
  renderBuySummary();
}

/* ---------- Quick buy: log anything bought today, planned or not ---------- */
function renderQuickBuy() {
  const card = $('#quickBuyCard');
  if (!card) return;
  const t = todayKey(), isNow = monthOf(t) === monthKey(S.buyMonth);
  card.hidden = !isNow || S.readOnly;
  if (card.hidden) return fill(card);
  const counts = S.idx.products?.sets || {};
  const names = (typeof Cats !== 'undefined' ? Cats.allProducts() : (S.idx.products?.items || []));
  // one price per product per month, so anything already bought this month (here or ticked on Today) opens its row instead
  const boughtOn = new Map(names.map(n => [norm(n), boughtInMonth(n, S.buyMonth)]).filter(x => x[1]));
  const grid = h('div', { class: 'qb-grid' });
  let q = S.qbQuery || '';
  const draw = () => {
    let show = q ? names.filter(n => norm(n).includes(norm(q)))
      : [...names].filter(n => !boughtOn.has(norm(n))).sort((a, b) => (counts[b]?.size || 0) - (counts[a]?.size || 0) || a.localeCompare(b)).slice(0, 6);
    fill(grid, ...show.slice(0, 24).map(n => {
      const on = boughtOn.get(norm(n)), cat = typeof Cats !== 'undefined' ? Cats.of(n) : '';
      const tileEl = h('button', { class: 'qb-tile' + (on ? ' done' : ''), type: 'button', title: on ? `Bought ${fmt(on)}: tap to change the price or date` : `Bought ${n} today`,
        style: cat ? `--cat:${Cats.colorOf(cat)}` : '', onclick: () => pickBuy(n) },
        h('span', { class: 'qb-ico' }, icon(on ? 'check' : iconFor(n, 'products'))),
        h('span', { class: 'qb-name' }, n, on ? h('small', null, `bought ${fmt(on, { day: 'numeric', month: 'short' })}`) : null));
      return tileEl;
    }));
    if (q && !names.some(n => norm(n) === norm(q))) grid.append(h('button', { class: 'qb-tile qb-new', type: 'button', onclick: () => pickBuy(q.trim()) },
      h('span', { class: 'qb-ico' }, icon('plus')), h('span', { class: 'qb-name' }, `Add “${q.trim()}”`)));
    if (!grid.children.length) grid.append(h('p', { class: 'sub' }, 'Type a product to add it.'));
  };
  const search = h('input', { class: 'search', type: 'search', placeholder: 'What did you buy today?', value: q, 'aria-label': 'Search or add a product', id: 'qbSearch',
    oninput: e => { q = S.qbQuery = e.target.value; draw(); },
    onkeydown: e => { if (e.key === 'Enter' && q.trim()) { e.preventDefault(); const hit = names.find(n => norm(n) === norm(q)); pickBuy(hit || q.trim()); } } });
  draw();
  fill(card,
    h('div', { class: 'qb-head' }, h('span', { class: 'bought-bar-ico' }, icon('bolt')), h('div', null, h('h2', null, 'Quick buy'), h('p', { class: 'sub' }, 'Bought something today? Tap it (or type it), enter the price, done.'))),
    S.qbPick ? checkoutPanel(S.qbPick) : null,
    S.qbPick ? null : search, S.qbPick ? null : grid);
  if (S.qbPick) setTimeout(() => { const c = card.querySelector('.qb-checkout input[type=number]'); c?.focus(); }, 60);
}

/** the price the product cost last time (this year's lists, newest month first) */
function lastPrice(name) {
  for (let i = MONTHS.length - 1; i >= 0; i--) {
    const it = (S.data.sheets.buy?.months[MONTHS[i]] || []).find(x => norm(x.product) === norm(name));
    if (it && Number(it.cost) > 0) return Number(it.cost);
  }
  return null;
}
function pickBuy(name) {
  name = String(name || '').replace(/\s+/g, ' ').trim();
  if (!name) return;
  S.qbPick = { product: name };
  renderQuickBuy();
}
/** Quick buy step 2: price (and category) for the picked product, then one tap saves it all */
function checkoutPanel(pick) {
  const month = MONTHS[parseKey(todayKey()).getMonth()];
  const onList = (S.buyDraft?.items || S.data.sheets.buy?.months[month] || []).find(x => norm(x.product) === norm(pick.product));
  const already = boughtInMonth(pick.product, month);
  const listCost = onList && Number(onList.cost) > 0 ? Number(onList.cost) : null, prev = lastPrice(pick.product);
  const price = h('input', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', placeholder: '₹ Price paid', class: 'qb-price', 'aria-label': 'Price paid',
    value: already && listCost ? listCost : '' });
  let cat = null;
  const picker = typeof Cats !== 'undefined' ? Cats.picker(pick.product, v => { cat = v; }) : null;
  if (picker && !Cats.of(pick.product)) {   // guess now so the menu shows something sensible; the AI may refine it later
    const g = Cats.guessLocal(pick.product);
    if (g !== 'Other') { picker.value = g; cat = g; }
  }
  const go = async () => {
    const v = price.value === '' ? '' : Number(price.value);
    if (v !== '' && !(v >= 0)) return toast('Enter the price paid.', true);
    btn.disabled = true;
    await buyNow(pick.product, btn, v, cat);
    btn.disabled = false;
  };
  price.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  const btn = h('button', { class: 'btn primary', type: 'button', onclick: go }, icon('check'), already ? ' Save price' : ' Bought today');
  const chips = [listCost && !already ? listCost : null, prev && prev !== listCost ? prev : null].filter(Boolean);
  return h('div', { class: 'qb-checkout' },
    h('div', { class: 'qb-checkout-head' },
      h('span', { class: 'qb-ico' }, icon(iconFor(pick.product, 'products'))),
      h('div', null, h('b', null, pick.product), h('span', { class: 'muted' }, already ? `Already bought ${fmt(already)} · one price per month, so enter the total` : onList ? 'On this month’s list' : 'New this month')),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back', onclick: () => { S.qbPick = null; renderQuickBuy(); } }, icon('x'))),
    h('div', { class: 'qb-checkout-row' }, h('label', null, 'Price paid (₹)', price), picker ? h('label', null, 'Category', picker) : null),
    chips.length ? h('div', { class: 'chips' }, chips.map((c, i) => h('button', { class: 'chip', type: 'button', onclick: () => { price.value = c; price.focus(); } },
      `${rupee(c)} ${i === 0 && listCost && !already ? '(planned)' : '(last time)'}`))) : null,
    h('div', { class: 'row-actions' }, h('span', { class: 'muted qb-skip' }, 'No bill handy? Leave the price empty and add it later.'), h('span', { class: 'spacer' }), btn));
}

/** opens a bought item's row (price, date, category) */
function openBought(name, msg) {
  S.boughtOpen = true; S.boughtEditing = norm(name); S.qbQuery = ''; renderBuy();
  setTimeout(() => { const c = $('#boughtCard .bought-edit input[type=number]'); c?.focus(); c?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }); }, 60);
  toast(msg || 'Already bought this month. To add a second purchase, raise the price to the total.');
}

/** marks a product bought today; adds it to this month's list first if it is not there, then asks for the price */
async function buyNow(product, tileEl, price = '', cat = null) {
  if (S.readOnly) return toast('This is a read-only view.', true);
  product = String(product || '').replace(/\s+/g, ' ').trim();
  if (!product) return;
  const date = todayKey(), month = MONTHS[parseKey(date).getMonth()];
  if (S.buyMonth !== month) { S.buyMonth = month; S.buyDraft = null; }
  ensureDraft();
  if (tileEl) { tileEl.disabled = true; tileEl.classList.add('pressed'); burst(tileEl); }
  if (navigator.vibrate) try { navigator.vibrate(12); } catch { /* ignore */ }
  let it = S.buyDraft.items.find(x => norm(x.product) === norm(product));
  const added = !it;
  if (added) { it = { product, cost: '' }; S.buyDraft.items.push(it); S.buyDirty = true; }
  if (price !== '' && price !== null && Number(price) !== Number(it.cost)) { it.cost = Number(price); S.buyDirty = true; }
  if (cat && typeof Cats !== 'undefined' && cat !== Cats.of(it.product)) Cats.set(it.product, cat);
  const already = boughtInMonth(product, month);
  if (already) {   // bought earlier this month (maybe ticked on Today): put it on the list if needed, save the price
    try {
      if (S.buyDirty) await saveBuyDraft();
      buildIndex();
      S.qbPick = null; S.qbQuery = '';
      if (typeof Cats !== 'undefined') Cats.soon([it.product]);
      if (price === '' || price === null) return openBought(it.product, added ? `${it.product} was ticked on ${fmt(already)}. Add the price paid.` : undefined);
      renderBuy();
      return toast(`${it.product}: ${rupee(Number(price))} saved`);
    } catch (err) { if (tileEl) { tileEl.disabled = false; tileEl.classList.remove('pressed'); } return toast(err.message, true); }
  }
  try {
    if (S.buyDirty) await saveBuyDraft();
    await api('markBought', { product: it.product, date, bought: true });
    if (!S.demo) applyLocal('markBought', { product: it.product, date, bought: true });
    buildIndex();
    S.qbQuery = ''; S.qbPick = null;
    renderBought.pop = true;
    const noPrice = it.cost === '' || it.cost === null || it.cost === undefined;
    if (noPrice) { S.boughtOpen = true; S.boughtEditing = norm(it.product); }
    renderBuy();
    if (noPrice) setTimeout(() => { const c = $('#boughtCard .bought-edit input[type=number]'); c?.focus(); c?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }); }, 80);
    if (typeof Cats !== 'undefined') Cats.soon([it.product]);
    toast(noPrice ? `${it.product} bought · add the price paid` : `${it.product} bought today · ${rupee(Number(it.cost))}`, false, { label: 'Undo', fn: () => undoBuyNow(it.product, date, added) });
  } catch (err) {
    if (tileEl) { tileEl.disabled = false; tileEl.classList.remove('pressed'); }
    toast(err.message, true);
  }
}
async function undoBuyNow(product, date, added) {
  S.boughtEditing = null;
  if (!added) return doMarkBought(product, date, false);
  const month = MONTHS[parseKey(date).getMonth()];
  try {
    await api('markBought', { product, date, bought: false });
    if (!S.demo) applyLocal('markBought', { product, date, bought: false });
    const saved = S.data.sheets.buy.months[month] || [];
    const payload = { month, items: saved.filter(x => norm(x.product) !== norm(product)).map(x => ({ product: x.product, cost: x.cost ?? '' })), budget: S.data.budgets?.[month] ?? '' };
    await api('saveBuyList', payload);
    if (!S.demo) applyLocal('saveBuyList', payload);
    S.buyDraft = null; buildIndex(); renderBuy(); toast('Undone');
  } catch (err) { toast(err.message, true); }
}

/* ---------- Categories: every product grouped, change any, let the AI sort the rest ---------- */
function renderCatsCard() {
  const card = $('#catsCard');
  if (!card || typeof Cats === 'undefined') return;
  const names = Cats.allProducts();
  card.hidden = !names.length;
  if (!names.length) return fill(card);
  const open = !!S.catsOpen, unsorted = names.filter(n => !Cats.of(n));
  const groups = {};
  names.forEach(n => { const c = Cats.of(n) || 'Not sorted yet'; (groups[c] ||= []).push(n); });
  const order = [...(unsorted.length ? ['Not sorted yet'] : []), ...Cats.list().filter(c => groups[c])];
  const bar = h('button', { class: 'bought-bar', type: 'button', 'aria-expanded': String(open), onclick: () => { S.catsOpen = !S.catsOpen; renderCatsCard(); } },
    h('span', { class: 'bought-bar-ico' }, icon('category')), h('span', { class: 'bought-bar-title' }, 'Categories'),
    order.length - (unsorted.length ? 1 : 0) ? h('span', { class: 'pill' }, String(order.length - (unsorted.length ? 1 : 0))) : null, h('span', { class: 'spacer' }),
    unsorted.length ? h('span', { class: 'pill warn' }, `${unsorted.length} not sorted`) : null, h('span', { class: 'bought-chev' }, icon('chevron-down')));
  const sortBtn = unsorted.length && !S.readOnly ? h('button', { class: 'btn small primary', type: 'button', onclick: async e => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Sorting…';
    const n = await Cats.ensure(unsorted, { force: true });
    toast(n ? `Sorted ${plural(n, 'product')}` : 'Nothing to sort');
  } }, icon('sparkles'), ` Sort ${plural(unsorted.length, 'product')} with AI`) : null;
  const inner = h('div', { class: 'bought-inner' }, h('div', { class: 'cats-inner' },
    h('div', { class: 'cats-top' }, h('p', { class: 'sub' }, 'New products get a category by themselves. Change any with its menu.'), sortBtn),
    ...order.map(c => h('div', { class: 'cats-group' },
      h('div', { class: 'cats-group-head' }, c === 'Not sorted yet' ? h('span', { class: 'cat-chip muted-chip' }, icon('help-circle'), ' Not sorted yet') : Cats.chip(c), h('span', { class: 'muted' }, String(groups[c].length))),
      h('ul', { class: 'cats-list' }, groups[c].map(n => h('li', null, h('span', { class: 'cats-name' }, n), S.readOnly ? null : Cats.picker(n))))))));
  fill(card, bar, h('div', { class: 'bought-wrap', 'data-open': String(open) }, inner));
}

/* ---------- To buy: read-only list, tap the circle to mark bought ---------- */
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const defaultBuyDate = () => { const t = todayKey(), ym = monthKey(S.buyMonth); return monthOf(t) === ym ? t : clampDate(`${ym}-01`); };

/** counts a number up from its last shown value */
function countUp(el, to, fmtFn, key) {
  const from = (countUp.last ||= {})[key] ?? to;
  countUp.last[key] = to;
  if (from === to || reduceMotion()) { el.textContent = fmtFn(to); return; }
  const t0 = performance.now(), dur = 650;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmtFn(k < 1 ? Math.round(from + (to - from) * e) : to);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function buyState() {
  const items = S.buyDraft.items.filter(i => i.product.trim());
  const bought = items.map(i => ({ ...i, date: boughtInMonth(i.product, S.buyMonth) })).filter(i => i.date);
  const pending = items.filter(i => !boughtInMonth(i.product, S.buyMonth));
  const sum = list => list.reduce((t, i) => t + (Number(i.cost) || 0), 0);
  return { items, bought, pending, left: sum(pending), spent: sum(bought) };
}

function renderToBuy() {
  const card = $('#toBuyCard');
  const st = buyState(), n = st.items.length, done = st.bought.length, frac = n ? done / n : 0;
  const R = 30, C = 2 * Math.PI * R;
  const prev = renderToBuy.prev?.month === S.buyMonth ? renderToBuy.prev.frac : frac;
  renderToBuy.prev = { month: S.buyMonth, frac };
  const ring = h('div', { class: 'tb-ring', role: 'img', 'aria-label': `${done} of ${n} bought` });
  ring.innerHTML = `<svg viewBox="0 0 72 72" aria-hidden="true"><circle class="tb-ring-bg" cx="36" cy="36" r="${R}"/><circle class="tb-ring-fg" cx="36" cy="36" r="${R}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - prev)).toFixed(1)}"/></svg>`;
  const ringNum = h('b', { class: 'tb-ring-num' }, `${done}/${n}`);
  ring.append(ringNum);
  requestAnimationFrame(() => requestAnimationFrame(() => ring.querySelector('.tb-ring-fg')?.setAttribute('stroke-dashoffset', (C * (1 - frac)).toFixed(1))));
  const leftEl = h('b', { class: 'tb-left-num' });
  countUp(leftEl, st.left, rupee, 'left-' + S.buyMonth);
  const budget = S.buyDraft.budget === '' ? null : Number(S.buyDraft.budget);
  const ro = S.readOnly;

  const head = h('div', { class: 'tb-head' },
    h('div', null, h('h2', null, 'To buy'), h('p', { class: 'sub' }, `${S.buyMonth} ${S.idx.year}`)),
    ro ? null : h('button', { class: 'btn small ' + (S.buyEdit ? 'primary' : 'ghost'), type: 'button', 'aria-expanded': String(!!S.buyEdit), onclick: () => {
      if (S.buyEdit && S.buyDirty && !confirm('Close the editor? Your unsaved changes stay until you save or switch month.')) return;
      S.buyEdit = !S.buyEdit; $('#buyEditorWrap').dataset.open = String(S.buyEdit); renderToBuy();
      if (S.buyEdit) setTimeout(() => $('#buyEditorWrap').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'nearest' }), 120);
    } }, icon(S.buyEdit ? 'x' : 'pencil'), S.buyEdit ? ' Close editor' : ' Edit list'));

  const stats = h('div', { class: 'tb-stats' }, ring,
    h('div', { class: 'tb-stat-text' },
      h('div', { class: 'tb-left' }, leftEl, h('span', null, ' still to buy')),
      h('p', { class: 'sub' }, n ? `${plural(st.pending.length, 'item')} left · ${rupee(st.spent)} bought` : 'Nothing planned yet'),
      budget !== null ? h('p', { class: 'sub' }, `Budget ${rupee(budget)} · ${rupee(Math.max(0, budget - st.spent))} unspent`) : null));

  let body;
  if (!n) body = h('div', { class: 'tb-empty' }, icon('shopping-bag'), h('p', null, `Nothing planned for ${S.buyMonth}.`), ro ? null : h('button', { class: 'btn small primary', type: 'button', onclick: () => { S.buyEdit = true; renderBuy(); } }, icon('plus'), ' Plan this month'));
  else if (!st.pending.length) body = h('div', { class: 'tb-done' + (renderToBuy.celebrate ? ' celebrate' : '') },
    h('div', { class: 'tb-done-bag' }, icon('shopping-bag-check')), h('b', null, `All bought for ${S.buyMonth}!`), h('p', { class: 'sub' }, `${plural(n, 'item')} · ${rupee(st.spent)}`));
  else body = h('ul', { class: 'tb-list' }, st.pending.map((it, i) => toBuyItem(it, i)));
  if (renderToBuy.celebrate) { const c = body; setTimeout(() => burst(c.querySelector('.tb-done-bag') || c, 28, true), 60); }
  renderToBuy.celebrate = false;
  fill(card, head, stats, body);
}

function toBuyItem(it, i) {
  const check = h('button', { class: 'tb-check', type: 'button', 'aria-label': `Mark ${it.product} bought`, disabled: S.readOnly });
  check.innerHTML = '<svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="12"/><path d="M8.5 14.5l3.8 3.8 7.4-7.8"/></svg>';
  const li = h('li', { class: 'tb-item', style: `--i:${i}` },
    h('span', { class: 'tb-ico' }, icon(iconFor(it.product, 'products'))),
    h('span', { class: 'tb-name' }, it.product),
    h('span', { class: 'tb-cost' }, it.cost === '' || it.cost === null ? '' : rupee(Number(it.cost))),
    check);
  check.onclick = () => quickBuy(it, li, check);
  return li;
}

/** little particles flying out of an element */
function burst(el, count = 14, big = false) {
  if (reduceMotion() || !el) return;
  const r = el.getBoundingClientRect(), layer = h('div', { class: 'burst', 'aria-hidden': 'true', style: `left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px` });
  const colors = ['var(--accent)', 'var(--pink)', 'var(--warn)', 'var(--good)', '#7aa2ff'];
  for (let k = 0; k < count; k++) {
    const a = (Math.PI * 2 * k) / count + Math.random() * 0.5, d = (big ? 70 : 34) + Math.random() * (big ? 70 : 26);
    layer.append(h('i', { style: `--x:${(Math.cos(a) * d).toFixed(1)}px;--y:${(Math.sin(a) * d).toFixed(1)}px;--r:${Math.round(Math.random() * 360)}deg;background:${colors[k % colors.length]};animation-delay:${(Math.random() * 60).toFixed(0)}ms` + (k % 3 === 0 ? ';border-radius:50%' : '') }));
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), 1100);
}

async function quickBuy(it, li, check) {
  if (S.readOnly) return toast('This is a read-only view.', true);
  const date = defaultBuyDate(), product = it.product.trim();
  check.disabled = true;
  li.classList.add('checking');
  burst(check);
  if (navigator.vibrate) try { navigator.vibrate(12); } catch { /* ignore */ }
  const wait = ms => new Promise(r => setTimeout(r, reduceMotion() ? 0 : ms));
  try {
    if (S.buyDirty) await saveBuyDraft();   // keep the prices typed in the editor
    await Promise.all([api('markBought', { product, date, bought: true }), wait(380)]);
    li.classList.add('leaving');
    await wait(420);
    if (!S.demo) applyLocal('markBought', { product, date, bought: true });
    buildIndex();
    if (!buyState().pending.length) renderToBuy.celebrate = true;
    renderBought.pop = true;
    const noPrice = it.cost === '' || it.cost === null || it.cost === undefined;
    if (noPrice) { S.boughtOpen = true; S.boughtEditing = norm(product); }
    renderBuy();
    if (noPrice) setTimeout(() => { const c = $('#boughtCard .bought-edit input[type=number]'); c?.focus(); c?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }); }, 80);
    toast(noPrice ? `${product} bought · add the price paid` : `${product} bought · ${fmt(date)}`, false, { label: 'Undo', fn: () => { S.boughtEditing = null; doMarkBought(product, date, false); } });
  } catch (err) {
    li.classList.remove('checking', 'leaving'); check.disabled = false;
    toast(err.message, true);
  }
}

/* ---------- Bought: collapsed bar, pen to edit name, price and date ---------- */
function renderBought() {
  const card = $('#boughtCard');
  const st = buyState();
  card.hidden = !st.bought.length;
  if (!st.bought.length) { fill(card); return; }
  const open = !!S.boughtOpen, pop = renderBought.pop; renderBought.pop = false;
  const list = st.bought.sort((a, b) => b.date < a.date ? -1 : 1);
  const bar = h('button', { class: 'bought-bar', type: 'button', 'aria-expanded': String(open), onclick: () => { S.boughtOpen = !S.boughtOpen; bar.setAttribute('aria-expanded', String(S.boughtOpen)); wrap.dataset.open = String(S.boughtOpen); } },
    h('span', { class: 'bought-bar-ico' }, icon('circle-check')),
    h('span', { class: 'bought-bar-title' }, 'Bought'),
    h('span', { class: 'pill bought-count' + (pop ? ' pop' : '') }, String(list.length)),
    h('span', { class: 'spacer' }),
    h('b', { class: 'bought-total' + (pop ? ' pop' : '') }, rupee(st.spent)),
    h('span', { class: 'bought-chev' }, icon('chevron-down')));
  const wrap = h('div', { class: 'bought-wrap', 'data-open': String(open) }, h('div', { class: 'bought-inner' },
    h('ul', { class: 'bought-list' }, list.map(it => S.boughtEditing === norm(it.product) ? boughtEditRow(it) : boughtRow(it)))));
  fill(card, bar, wrap);
}

function boughtRow(it) {
  return h('li', { class: 'bought-item' },
    h('span', { class: 'tb-ico done' }, icon(iconFor(it.product, 'products'))),
    h('span', { class: 'bought-name' }, h('b', null, it.product), h('span', { class: 'muted' }, fmt(it.date, { weekday: 'short', day: 'numeric', month: 'short' }),
      typeof Cats !== 'undefined' && Cats.of(it.product) ? Cats.chip(Cats.of(it.product)) : null)),
    h('span', { class: 'tb-cost' }, it.cost === '' || it.cost === null ? '—' : rupee(Number(it.cost))),
    S.readOnly ? null : h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Edit ${it.product}`, onclick: () => {
      if (S.buyDirty) return toast('Save or close your list changes first.', true);
      S.boughtEditing = norm(it.product); renderBought();
      setTimeout(() => $('#boughtCard .bought-edit input')?.focus(), 50);
    } }, icon('pencil')));
}

function boughtEditRow(it) {
  const ym = monthKey(S.buyMonth), [yy, mm] = ym.split('-').map(Number);
  const last = `${ym}-${pad(new Date(yy, mm, 0).getDate())}`;
  const nameI = h('input', { type: 'text', list: 'productNames', value: it.product, maxlength: '80', 'aria-label': 'Name' });
  const costI = h('input', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', value: it.cost ?? '', placeholder: '₹', 'aria-label': 'Price paid' });
  const dateI = h('input', { type: 'date', value: it.date, min: clampDate(`${ym}-01`), max: clampDate(last), 'aria-label': 'Date bought' });
  let pickedCat = null;
  const catI = typeof Cats !== 'undefined' ? Cats.picker(it.product, v => { pickedCat = v; }) : null;
  const save = h('button', { class: 'btn small primary', type: 'button' }, icon('device-floppy'), ' Save');
  save.onclick = async () => {
    const product = nameI.value.replace(/\s+/g, ' ').trim(), date = dateI.value, cost = costI.value === '' ? '' : Number(costI.value);
    if (!product) return toast('Enter a name.', true);
    if (!date) return toast('Pick the date you bought it.', true);
    if (cost !== '' && !(cost >= 0)) return toast('Enter a valid price.', true);
    if (norm(product) !== norm(it.product) && buyState().items.some(x => norm(x.product) === norm(product))) return toast(`${product} is already on this month's list.`, true);
    save.disabled = true; save.textContent = 'Saving…';
    try {
      await editBought(it, { product, date, cost });
      if (catI && (pickedCat || (norm(product) !== norm(it.product) && Cats.of(it.product))))
        Cats.set(product, pickedCat || Cats.of(it.product));
      S.boughtEditing = null; renderBuy(); toast('Saved');
    }
    catch (err) { toast(err.message, true); save.disabled = false; save.textContent = 'Save'; }
  };
  return h('li', { class: 'bought-edit' },
    h('label', null, 'Name', nameI), h('label', null, 'Price paid ₹', costI), h('label', null, 'Bought on', dateI),
    catI ? h('label', null, 'Category', catI) : null,
    h('div', { class: 'row-actions bought-edit-actions' },
      h('button', { class: 'icon-btn danger-text', type: 'button', title: 'Delete', 'aria-label': `Delete ${it.product}`, onclick: () => removeBought(it, true) }, icon('trash')),
      h('button', { class: 'btn small ghost', type: 'button', title: 'Move back to To buy', onclick: () => removeBought(it, false) }, icon('arrow-back-up'), ' Not bought'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { S.boughtEditing = null; renderBought(); } }, 'Cancel'), save));
}

/** Not bought: clears the bought mark, the item goes back to To buy. Delete: also takes it off this month's list. */
async function removeBought(it, del) {
  if (S.readOnly) return toast('This is a read-only view.', true);
  if (del && !confirm(`Delete ${it.product} from ${S.buyMonth}? It also stops counting in Money.`)) return;
  const month = S.buyMonth;
  try {
    await api('markBought', { product: it.product, date: it.date, bought: false });
    if (!S.demo) applyLocal('markBought', { product: it.product, date: it.date, bought: false });
    if (del) {
      const saved = S.data.sheets.buy.months[month] || [];
      const payload = { month, items: saved.filter(x => norm(x.product) !== norm(it.product)).map(x => ({ product: x.product, cost: x.cost ?? '' })), budget: S.data.budgets?.[month] ?? '' };
      await api('saveBuyList', payload);
      if (!S.demo) applyLocal('saveBuyList', payload);
    }
    S.boughtEditing = null; S.buyDraft = null;
    buildIndex(); renderBuy();
    toast(del ? `${it.product} deleted` : `${it.product} moved back to To buy`);
  } catch (err) { toast(err.message, true); }
}

/** Uses the existing script actions: move the bought mark if the name or date changed, then save the month list. */
async function editBought(it, next) {
  const month = S.buyMonth;
  const renamed = norm(next.product) !== norm(it.product), moved = next.date !== it.date;
  if (renamed || moved) {
    await api('markBought', { product: it.product, date: it.date, bought: false });
    if (!S.demo) applyLocal('markBought', { product: it.product, date: it.date, bought: false });
    await api('markBought', { product: next.product, date: next.date, bought: true });
    if (!S.demo) applyLocal('markBought', { product: next.product, date: next.date, bought: true });
  }
  const oldCost = it.cost === '' || it.cost === null || it.cost === undefined ? '' : Number(it.cost);
  if (renamed || next.cost !== oldCost) {
    const saved = S.data.sheets.buy.months[month] || [];
    const items = saved.map(x => norm(x.product) === norm(it.product) ? { product: next.product, cost: next.cost } : { product: x.product, cost: x.cost ?? '' });
    if (!saved.some(x => norm(x.product) === norm(it.product))) items.push({ product: next.product, cost: next.cost });
    const payload = { month, items, budget: S.data.budgets?.[month] ?? '' };
    await api('saveBuyList', payload);
    if (!S.demo) applyLocal('saveBuyList', payload);
  }
  S.buyDraft = null;
  buildIndex();
}

function buyRow(it, i) {
  const statusCell = h('div', { class: 'status' });
  const bic = h('div', { class: 'bic' }, icon(iconFor(it.product, 'products')));
  const rowEl = h('div', { class: 'buy-row' });
  const drawStatus = () => {
    fill(statusCell, );
    fill(bic, icon(iconFor(it.product, 'products')));
    rowEl.classList.remove('bought');
    if (!it.product.trim()) return;
    const b = boughtInMonth(it.product, S.buyMonth);
    const known = S.idx.products?.items.some(n => norm(n) === norm(it.product));
    if (b) {
      rowEl.classList.add('bought');
      statusCell.className = 'status bought';
      statusCell.append(icon('circle-check'), 'Bought ' + fmt(b), h('button', { class: 'btn small ghost', onclick: () => doMarkBought(it.product, b, false) }, 'Undo'));
      return;
    }
    statusCell.className = 'status';
    const t = todayKey(), ym = monthKey(S.buyMonth);
    const def = monthOf(t) === ym ? t : clampDate(`${ym}-01`);
    const di = h('input', { type: 'date', value: def, min: S.idx.first, max: S.idx.last, 'aria-label': 'Bought on' });
    statusCell.append(h('div', { class: 'buy-bought-form' }, di, h('button', { class: 'btn small', onclick: () => doMarkBought(it.product, di.value, true) }, icon('check'), 'Bought')));
    if (!known) statusCell.append(h('div', { class: 'new-tag' }, 'One-time buy — not added to Products'));
  };
  rowEl.append(bic,
    h('input', { class: 'p', list: 'productNames', value: it.product, placeholder: 'Product', 'aria-label': `Product ${i + 1}`, oninput: e => { it.product = e.target.value; markBuyDirty(); drawStatus(); renderBuySummary(); } }),
    h('input', { class: 'c', type: 'number', min: '0', step: 'any', inputmode: 'decimal', value: it.cost, placeholder: '₹', 'aria-label': 'Approx cost', oninput: e => { it.cost = e.target.value; markBuyDirty(); renderBuySummary(); } }),
    statusCell,
    h('button', { class: 'remove', 'aria-label': 'Remove', onclick: () => { S.buyDraft.items.splice(i, 1); markBuyDirty(); renderBuy(); } }, icon('x')));
  drawStatus();
  return rowEl;
}

function markBuyDirty() { S.buyDirty = true; $('#buyDirty').hidden = false; }

async function doMarkBought(product, date, bought) {
  if (S.readOnly) return toast('This is a read-only view.', true);
  if (!date) return toast('Pick the date you bought it.', true);
  try {
    await api('markBought', { product, date, bought });
    if (!S.demo) applyLocal('markBought', { product, date, bought });
    buildIndex();
    renderBuy();
    toast(bought ? `${product} marked bought on ${fmt(date)}` : 'Undone');
  } catch (err) { toast(err.message, true); }
}

/** saves the editor's list as it is now (names, prices, budget) */
async function saveBuyDraft() {
  const d = S.buyDraft;
  const items = d.items.filter(i => i.product.trim()).map(i => ({ product: i.product.trim(), cost: i.cost === '' || i.cost === null ? '' : Number(i.cost) }));
  const payload = { month: d.month, items, budget: d.budget === '' ? '' : Number(d.budget) };
  await api('saveBuyList', payload);
  if (!S.demo) applyLocal('saveBuyList', payload);
  S.buyDraft = null; S.buyDirty = false;
  ensureDraft();
  if (typeof Cats !== 'undefined') Cats.soon(items.map(i => i.product));   // new names get a category
}
async function saveBuy() {
  if (S.readOnly) return toast('This is a read-only view.', true);
  const d = S.buyDraft;
  const btn = $('#saveBuyBtn');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    await saveBuyDraft();
    S.buyDraft = null;
    buildIndex();
    renderBuy();
    toast(`${d.month} list saved`);
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Save list'; }
}

function renderBuySummary() {
  const d = S.buyDraft;
  const items = d.items.filter(i => i.product.trim());
  const total = items.reduce((s, i) => s + (Number(i.cost) || 0), 0);
  const boughtItems = items.filter(i => boughtInMonth(i.product, d.month));
  const boughtVal = boughtItems.reduce((s, i) => s + (Number(i.cost) || 0), 0);
  const budget = d.budget === '' ? null : Number(d.budget);
  const used = budget ? total / budget : 0;
  const over = budget !== null && total > budget;
  const mi = MONTHS.indexOf(d.month), carry = [], months = S.data.sheets.buy.months;
  for (let m = 0; m < mi; m++) {
    for (const it of months[MONTHS[m]] || []) {
      const ix = S.idx.products;
      const name = ix?.items.find(n => norm(n) === norm(it.product));
      const since = `${S.idx.year}-${pad(m + 1)}-01`;
      // bought since that month, as a regular product (Products sheet) or as a one-time buy
      const everBought = (name && [...ix.sets[name]].some(x => x >= since))
        || (S.data.oneTime || []).some(o => norm(o.product) === norm(it.product) && o.date >= since);
      if (!everBought && !items.some(i => norm(i.product) === norm(it.product)) && !carry.some(c => norm(c.product) === norm(it.product))) carry.push({ ...it, from: MONTHS[m] });
    }
  }
  fill($('#buySummary'), ...[
    h('h2', null, 'Summary'),
    budget !== null ? h('div', null,
      h('div', { class: 'meter' + (over ? ' over' : '') }, h('span', { style: `width:${Math.min(100, used * 100).toFixed(1)}%` })),
      h('p', { class: 'sub' + (over ? ' down' : '') }, over ? `Over budget by ${rupee(total - budget)}` : `${pct(used)} of budget planned · ${rupee(budget - total)} left`)
    ) : h('p', { class: 'sub' }, 'Set a budget to track it.'),
    h('div', { class: 'kv' }, h('span', null, 'Planned items'), h('b', null, items.length)),
    h('div', { class: 'kv' }, h('span', null, 'Planned total'), h('b', null, rupee(total))),
    h('div', { class: 'kv' }, h('span', null, 'Budget'), h('b', null, rupee(budget))),
    h('div', { class: 'kv' }, h('span', null, `Bought (${boughtItems.length}/${items.length})`), h('b', null, rupee(boughtVal))),
    h('div', { class: 'kv' }, h('span', null, 'Still to buy'), h('b', null, rupee(total - boughtVal))),
    carry.length ? h('div', { style: 'margin-top:18px' },
      h('h3', null, 'Not bought from earlier months'),
      h('ul', { class: 'insights', style: 'margin-top:10px' }, carry.slice(0, 8).map(c => h('li', { style: 'align-items:center' },
        h('span', { class: 'ico' }, icon(iconFor(c.product, 'products'))),
        h('span', { style: 'flex:1;padding:0' }, c.product, h('span', { class: 'muted' }, ` · ${c.from.slice(0, 3)}${c.cost ? ' · ' + rupee(c.cost) : ''}`)),
        h('button', { class: 'btn small ghost', onclick: () => { S.buyDraft.items.push({ product: c.product, cost: c.cost ?? '' }); markBuyDirty(); renderBuy(); } }, icon('plus'), 'Add')
      )))) : null
  ].filter(Boolean));
}

/* =========================================================
 * SETTINGS — groups editor & theme
 * ======================================================= */
function renderGroupEditor() {
  const box = $('#groupEditor');
  if (!S.idx?.dos) return;
  const groups = store.get('groups', {});
  fill(box, ...S.idx.dos.items.map(n => h('div', { class: 'group-row' }, icon(iconFor(n, 'dos')), h('span', null, n),
    h('select', {
      'aria-label': `Group for ${n}`, onchange: e => {
        const g = store.get('groups', {});
        if (e.target.value === autoGroup(n)) delete g[n]; else g[n] = e.target.value;
        store.set('groups', g);
      }
    }, GROUPS.map(([g]) => { const o = h('option', { value: g }, g); if ((groups[n] || autoGroup(n)) === g) o.selected = true; return o; })))));
}

const THEMES = ['auto', 'light', 'dark'];
function applyTheme(t) {
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  $$('[data-theme-label]').forEach(e => { e.textContent = 'Theme: ' + t; });
  store.set('theme', t === 'auto' ? null : t);
}

/* =========================================================
 * ANALYSIS ENGINE
 * ======================================================= */
function analysisWindow() {
  const t = todayKey();
  const last = S.idx.last < t ? S.idx.last : t;
  const first = S.idx.first;
  const r = S.range;
  if (r === 'last7') return [addDays(last, -6) < first ? first : addDays(last, -6), last];
  if (r === 'last30') return [addDays(last, -29) < first ? first : addDays(last, -29), last];
  if (/^\d{4}-\d{2}$/.test(r)) {
    const s = r + '-01';
    const e = keyOf(new Date(Number(r.slice(0, 4)), Number(r.slice(5)), 0));
    return [s < first ? first : s, e > last ? last : e];
  }
  return [first, last];
}

function previousWindow([s, e]) {
  const len = diffDays(s, e) + 1;
  return [addDays(s, -len), addDays(s, -1)];
}

function analyzeGrid(k, [start, end]) {
  const ix = S.idx[k];
  if (!ix) return null;
  // only days a task applies to count (start / stop dates, weekdays / weekends, picked days)
  const active = (n, d) => taskStarted(n, d);
  const days = ix.dates.filter(d => d >= start && d <= end);
  const logged = days.filter(d => ix.loggedDays.has(d) && ix.items.some(n => active(n, d)));
  const score = logged.map(d => { const its = ix.items.filter(n => active(n, d)); return its.filter(n => ix.sets[n].has(d)).length / its.length; });

  const items = ix.items.map(name => {
    const set = ix.sets[name];
    const sched = logged.filter(d => active(name, d));
    const done = sched.filter(d => set.has(d));
    // streaks inside the window over the days it applies to
    let longest = 0, run = 0;
    for (const d of days) { if (!active(name, d)) continue; if (set.has(d)) { run++; longest = Math.max(longest, run); } else run = 0; }
    const t = todayKey();
    const anchor = set.has(end) ? end : (end === t ? addDays(end, -1) : end);
    const current = streakEnding(set, anchor, name);
    const byDow = Array.from({ length: 7 }, (_, w) => {
      const ld = sched.filter(d => dow(d) === w);
      return ld.length ? ld.filter(d => set.has(d)).length / ld.length : null;
    });
    const half = Math.floor(sched.length / 2);
    const a = sched.slice(0, half), b = sched.slice(half);
    const trend = (a.length >= 3 && b.length >= 3) ? (b.filter(d => set.has(d)).length / b.length) - (a.filter(d => set.has(d)).length / a.length) : null;
    const lastDone = [...set].filter(d => d <= end).sort().pop() || null;
    return { name, done: done.length, rate: sched.length ? done.length / sched.length : null, longest, current, byDow, trend, lastDone, days: taskMeta(name)?.days || '' };
  });

  // keystone: other items' completion on days this item is done vs not
  for (const it of items) {
    const set = ix.sets[it.name];
    const on = [], off = [];
    for (const d of logged) {
      if (!active(it.name, d)) continue;
      const others = ix.items.filter(n => n !== it.name && active(n, d));
      if (!others.length) continue;
      const sc = others.filter(n => ix.sets[n].has(d)).length / others.length;
      (set.has(d) ? on : off).push(sc);
    }
    it.lift = (on.length >= 3 && off.length >= 3) ? mean(on) - mean(off) : null;
  }

  const dowAvg = Array.from({ length: 7 }, (_, w) => {
    const idx = logged.map((d, i) => dow(d) === w ? score[i] : null).filter(x => x !== null);
    return idx.length ? mean(idx) : null;
  });
  return { k, days, logged, unlogged: days.length - logged.length, score, items, dowAvg, avg: mean(score) };
}

function rolling(arr, n) {
  return arr.map((_, i) => { const s = arr.slice(Math.max(0, i - n + 1), i + 1).filter(x => x !== null); return s.length ? mean(s) : null; });
}

/* ---------- period ---------- */
function analyzePeriod() {
  if (!S.idx.period) return { periods: [], spotting: [], cycles: [] };
  const marks = [...S.idx.period.marked].sort();
  const runs = [];
  for (const d of marks) {
    const r = runs[runs.length - 1];
    if (r && diffDays(r.end, d) <= 2) r.end = d, r.days.push(d);
    else runs.push({ start: d, end: d, days: [d] });
  }
  const periods = [], spotting = [];
  for (const r of runs) {
    const prev = periods[periods.length - 1];
    if (prev && diffDays(prev.start, r.start) < 15) spotting.push(r);
    else periods.push(r);
  }
  periods.forEach(p => { p.length = diffDays(p.start, p.end) + 1; });
  const cycles = periods.slice(1).map((p, i) => ({ from: periods[i].start, to: p.start, length: diffDays(periods[i].start, p.start) }));
  const cl = cycles.map(c => c.length);
  const avgCycle = cl.length ? mean(cl) : null;
  const usedCycle = Math.round(avgCycle || 28);
  const variation = cl.length >= 2 ? Math.max(...cl) - Math.min(...cl) : null;
  const spread = cl.length >= 2 ? Math.max(2, Math.round(sd(cl))) : 3;
  const avgLen = periods.length ? mean(periods.map(p => p.length)) : null;
  const last = periods[periods.length - 1];
  const t = todayKey();
  let next = null, nextList = [], ovulation = null, fertile = null, late = null;
  if (last) {
    next = addDays(last.start, usedCycle);
    // if the expected date has passed with no new period, keep the date but flag it late
    if (t > addDays(next, 2)) late = diffDays(next, t);
    for (let i = 0; i < 3; i++) nextList.push(addDays(last.start, usedCycle * (i + 1)));
    ovulation = addDays(next, -14);
    fertile = [addDays(ovulation, -5), addDays(ovulation, 1)];
  }
  const flags = [];
  if (cl.some(c => c < 21)) flags.push('A cycle shorter than 21 days was recorded.');
  if (cl.some(c => c > 35)) flags.push('A cycle longer than 35 days was recorded.');
  if (periods.some(p => p.length > 7)) flags.push('A period lasted more than 7 days.');
  if (variation !== null && variation > 7) flags.push(`Cycle length varies by ${variation} days — that counts as irregular.`);
  if (spotting.length) flags.push(`${plural(spotting.length, 'short bleed')} between periods logged (treated as spotting, not a new cycle).`);
  return { periods, spotting, cycles, avgCycle, usedCycle, variation, spread, avgLen, next, nextList, ovulation, fertile, late, flags, estimated: !avgCycle };
}

function cycleDayOn(P, date) {
  const start = [...P.periods].reverse().find(p => p.start <= date);
  if (!start) return null;
  const day = diffDays(start.start, date) + 1;
  const len = P.usedCycle;
  let phase;
  if (date <= start.end) phase = 'Menstrual';
  else if (day <= len - 16) phase = 'Follicular';
  else if (day <= len - 12) phase = 'Ovulation window';
  else phase = 'Luteal';
  if (day > len + 7) phase = 'Beyond expected cycle';
  return { day, phase };
}

/* ---------- weight ---------- */
function analyzeWeight([start, end]) {
  const iw = S.idx.weight;
  if (!iw) return null;
  const all = Object.entries(iw.entries).sort(([a], [b]) => a < b ? -1 : 1);
  const pts = all.filter(([d]) => d >= start && d <= end);
  if (!pts.length) return { n: 0, all };
  const ws = pts.map(p => p[1]);
  const first = pts[0], latest = pts[pts.length - 1];
  const minP = pts.reduce((a, b) => b[1] < a[1] ? b : a), maxP = pts.reduce((a, b) => b[1] > a[1] ? b : a);
  // least-squares slope (kg/day)
  let slope = null;
  if (pts.length >= 3) {
    const xs = pts.map(p => diffDays(first[0], p[0]));
    const mx = mean(xs), my = mean(ws);
    const num = xs.reduce((s, x, i) => s + (x - mx) * (ws[i] - my), 0);
    const den = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    slope = den ? num / den : null;
  }
  const ma7 = pts.map(([d]) => mean(pts.filter(([x]) => x <= d && diffDays(x, d) < 7).map(p => p[1])));
  const span = diffDays(first[0], latest[0]) + 1;

  // next-day change after doing each item
  const deltas = [];
  for (let i = 0; i < all.length - 1; i++) {
    if (diffDays(all[i][0], all[i + 1][0]) === 1 && all[i][0] >= start && all[i][0] <= end) deltas.push({ d: all[i][0], delta: all[i + 1][1] - all[i][1] });
  }

  // morning = before breakfast, night = after dinner:
  //   gain = morning → same night (what the day adds), drop = night → next morning (what sleep takes off)
  const nt = iw.night || {};
  const dow = d => parseKey(d).getDay();
  const dayRows = pts.filter(([d]) => nt[d] !== undefined).map(([d, m]) => ({ d, gain: nt[d] - m, dow: dow(d) }));
  const nightRows = Object.keys(nt).filter(d => d >= start && d <= end && iw.entries[addDays(d, 1)] !== undefined).sort()
    .map(d => ({ d, drop: iw.entries[addDays(d, 1)] - nt[d], dow: dow(d) }));
  const cycles = dayRows.filter(r => iw.entries[addDays(r.d, 1)] !== undefined)
    .map(r => { const drop = iw.entries[addDays(r.d, 1)] - nt[r.d]; return { d: r.d, gain: r.gain, drop, net: r.gain + drop }; });
  const nightPts = Object.keys(nt).filter(d => d >= start && d <= end).sort().map(d => [d, nt[d]]);
  let nightSlope = null;
  if (nightPts.length >= 3) {
    const xs = nightPts.map(p => diffDays(nightPts[0][0], p[0])), ys = nightPts.map(p => p[1]);
    const mx = mean(xs), my = mean(ys);
    const den = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    nightSlope = den ? xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / den : null;
  }
  const rhythm = {
    pairs: dayRows.length, nights: nightRows.length, cycles,
    gainAvg: dayRows.length ? mean(dayRows.map(r => r.gain)) : null,
    dropAvg: nightRows.length ? mean(nightRows.map(r => r.drop)) : null,
    netAvg: cycles.length ? mean(cycles.map(r => r.net)) : null,
    nightAvg: nightPts.length ? mean(nightPts.map(p => p[1])) : null,
    nightSlope, nightN: nightPts.length,
    maxGain: dayRows.length ? dayRows.reduce((a, b) => (b.gain > a.gain ? b : a)) : null,
    minGain: dayRows.length ? dayRows.reduce((a, b) => (b.gain < a.gain ? b : a)) : null,
    morningOnly: pts.filter(([d]) => nt[d] === undefined).length,
    nightOnly: nightPts.filter(([d]) => iw.entries[d] === undefined).length,
    byDow: DOW.map((_, i) => ({ gain: mean(dayRows.filter(r => r.dow === i).map(r => r.gain)), drop: mean(nightRows.filter(r => r.dow === i).map(r => r.drop)), n: dayRows.filter(r => r.dow === i).length }))
  };
  // share of the day's gain that sleep takes back (only over complete morning → night → morning cycles)
  const cg = cycles.length ? mean(cycles.map(r => r.gain)) : null;
  rhythm.recovery = cg !== null && cg > 0.1 ? -mean(cycles.map(r => r.drop)) / cg : null;

  // does doing an item go with a bigger day gain, a bigger overnight drop, or a different next morning?
  const metrics = {
    day: dayRows.map(r => ({ d: r.d, v: r.gain })),
    over: nightRows.map(r => ({ d: r.d, v: r.drop })),
    next: deltas.map(x => ({ d: x.d, v: x.delta }))
  };
  const effects = [];
  for (const k of ['dos', 'habits']) {
    const ix = S.idx[k];
    if (!ix) continue;
    for (const name of ix.items) {
      const e = { name, sheet: k };
      let best = 0;
      for (const [mk, rows] of Object.entries(metrics)) {
        const on = rows.filter(x => ix.loggedDays.has(x.d) && taskStarted(name, x.d) && ix.sets[name].has(x.d)).map(x => x.v);
        const off = rows.filter(x => ix.loggedDays.has(x.d) && taskStarted(name, x.d) && !ix.sets[name].has(x.d)).map(x => x.v);
        if (on.length >= 3 && off.length >= 3) { e[mk] = { on: mean(on), off: mean(off), diff: mean(on) - mean(off) }; best = Math.max(best, Math.abs(e[mk].diff)); }
      }
      if (best) { e.best = best; effects.push(e); }
    }
  }
  effects.sort((a, b) => b.best - a.best);
  return { n: pts.length, pts, all, first, latest, minP, maxP, avg: mean(ws), slope, ma7, span, deltas, effects, rhythm, nightPts };
}

/* ---------- spending ---------- */
function analyzeSpending() {
  const buy = S.data.sheets.buy;
  const ix = S.idx.products;
  const months = MONTHS.map(m => {
    const items = buy?.months[m] || [];
    const planned = items.reduce((s, i) => s + (i.cost || 0), 0);
    const bought = items.filter(i => boughtInMonth(i.product, m));
    const boughtVal = bought.reduce((s, i) => s + (i.cost || 0), 0);
    const ym = monthKey(m);
    const plannedNames = new Set(items.map(i => norm(i.product)));
    const unplanned = ix ? ix.items.filter(n => [...ix.sets[n]].some(d => monthOf(d) === ym) && !plannedNames.has(norm(n))) : [];
    return { m, items, planned, boughtCount: bought.length, boughtVal, budget: S.data.budgets?.[m] ?? null, unplanned };
  });
  const t = todayKey();
  const restock = ix ? ix.items.map(name => {
    const ds = [...ix.sets[name]].sort();
    const gaps = ds.slice(1).map((d, i) => diffDays(ds[i], d));
    const interval = gaps.length ? mean(gaps) : null;
    const lastD = ds[ds.length - 1] || null;
    const nextD = lastD && interval ? addDays(lastD, Math.round(interval)) : null;
    let status = 'never';
    if (ds.length === 1) status = 'once';
    if (nextD) {
      const dd = diffDays(t, nextD);
      status = dd < 0 ? 'overdue' : dd <= 7 ? 'soon' : 'ok';
    }
    return { name, count: ds.length, interval, last: lastD, next: nextD, status };
  }) : [];
  const repeatPlanned = {};
  months.forEach(mo => mo.items.forEach(i => { const n = norm(i.product); (repeatPlanned[n] ||= { name: i.product, months: [] }).months.push(mo.m.slice(0, 3)); }));
  const allPlanned = months.flatMap(mo => mo.items.map(i => ({ ...i, m: mo.m })));
  return {
    months, restock,
    repeat: Object.values(repeatPlanned).filter(r => r.months.length >= 2),
    priciest: allPlanned.filter(i => i.cost).sort((a, b) => b.cost - a.cost).slice(0, 6),
    yearPlanned: months.reduce((s, m) => s + m.planned, 0),
    yearBudget: months.reduce((s, m) => s + (m.budget || 0), 0),
    yearBought: months.reduce((s, m) => s + m.boughtVal, 0)
  };
}

/* =========================================================
 * ANALYSIS RENDERING
 * ======================================================= */
const VIEWS = [
  ['overview', 'Overview'], ['dos', 'Daily Dos'], ['habits', 'Habits'],
  ['period', 'Period cycle'], ['weight', 'Weight'], ['sleep', 'Sleep'], ['work', 'Work'], ['spending', 'Spending & restock'], ['health', 'Health']
];

const views = () => VIEWS.filter(([v]) => !(v === 'period' && hidesPeriod()));

function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
function destroyCharts() { S.charts.forEach(c => c.destroy()); S.charts = []; }

function chart(canvas, config) {
  if (!window.Chart) { canvas.replaceWith(h('p', { class: 'muted' }, 'Charts are loading…')); return; }
  const ink2 = css('--ink-2'), line = css('--line');
  Chart.defaults.font.family = css('--font') || 'sans-serif';
  Chart.defaults.color = ink2;
  config.options = Object.assign({
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { labels: { boxWidth: 12, boxHeight: 12, usePointStyle: true } } }
  }, config.options || {});
  const sc = config.options.scales || {};
  for (const ax of Object.values(sc)) {
    ax.grid = Object.assign({ color: line, drawTicks: false }, ax.grid || {});
    ax.border = { display: false };
    ax.ticks = Object.assign({ padding: 6 }, ax.ticks || {});
  }
  S.charts.push(new Chart(canvas, config));
}

function renderAnalysis() {
  destroyCharts();
  // range options
  const sel = $('#rangeSelect');
  const ms = [...new Set(rangeDays(S.idx.first, S.idx.last).map(monthOf))];
  const opts = [['all', 'All tracked'], ['last30', 'Last 30 days'], ['last7', 'Last 7 days'], ...ms.map(m => [m, monthLabel(m)])];
  fill(sel, ...opts.map(([v, l]) => h('option', { value: v }, l)));
  sel.value = S.range;
  sel.onchange = () => { S.range = sel.value; renderAnalysis(); };
  if (!views().some(([v]) => v === S.view)) S.view = 'overview';
  fill($('#analysisPills'), ...views().map(([v, l]) => h('button', { class: 'chip', 'aria-pressed': String(S.view === v), onclick: () => { S.view = v; renderAnalysis(); } }, l)));

  const body = $('#analysisBody');
  fill(body, );
  const win = analysisWindow();
  $('#analysisSub').textContent = windowLabel(win);
  const fn = { overview: viewOverview, dos: (w, b) => viewGrid('dos', w, b), habits: (w, b) => viewGrid('habits', w, b), period: viewPeriod, weight: viewWeight, sleep: viewSleep, work: viewWork, spending: viewSpending, health: (w, b) => Health.view(w, b) }[S.view];
  fn(win, body);
}

function tile(k, v, s, cls) {
  return h('div', { class: 'tile' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), s ? h('div', { class: 's ' + (cls || '') }, s) : null);
}
function deltaText(cur, prev, unit = 'pts') {
  if (cur === null || prev === null || cur === undefined || prev === undefined) return null;
  const d = (cur - prev) * 100;
  if (Math.abs(d) < 0.5) return ['≈ same as previous period', ''];
  return [`${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)} ${unit} vs previous period`, d > 0 ? 'up' : 'down'];
}
const INSIGHT_ICONS = {
  '🏆': ['trophy'], '💤': ['zzz', 'warn'], '📈': ['trending-up'], '📉': ['trending-down', 'bad'], '🔑': ['key'], '📝': ['pencil', 'warn'],
  '🩸': ['droplet', 'pink'], '⚠️': ['alert-triangle', 'warn'], '🛒': ['shopping-cart'], '⚖️': ['scale'], '✨': ['sparkles'], '📅': ['calendar'],
  '🌸': ['flower', 'pink'], '🔻': ['arrow-down', 'bad'], '🔺': ['arrow-up'], 'ℹ️': ['info-circle'], '🔴': ['alert-circle', 'bad'],
  '✅': ['circle-check'], '🟡': ['clock', 'warn'], '🛍️': ['shopping-bag', 'warn'], '🔁': ['repeat'], '💸': ['cash']
};
function insightList(items) {
  return h('ul', { class: 'insights' }, items.filter(Boolean).map(([ico, text]) => {
    const [name, tone] = INSIGHT_ICONS[ico] || ['point'];
    return h('li', null, h('span', { class: 'ico ' + (tone || '') }, icon(name)), h('span', null, text));
  }));
}
function windowLabel([s, e]) { return `${fmt(s)} – ${fmt(e)}`; }

/* ---------- overview ---------- */
function viewOverview(win, body) {
  const D = analyzeGrid('dos', win), H = analyzeGrid('habits', win);
  const pw = previousWindow(win);
  const Dp = analyzeGrid('dos', pw), Hp = analyzeGrid('habits', pw);
  const P = analyzePeriod(), W = analyzeWeight(win), $p = analyzeSpending();
  const t = todayKey();
  const allStreaks = [...(D?.items || []), ...(H?.items || [])].sort((a, b) => b.current - a.current);
  const top = allStreaks[0];
  const curMonth = MONTHS[parseKey(t).getMonth()];
  const cm = $p.months.find(m => m.m === curMonth);

  const tiles = h('div', { class: 'tiles' });
  if (D) { const dt = deltaText(D.avg, Dp?.avg); tiles.append(tile('Daily Dos completion', pct(D.avg), dt?.[0] || `${D.logged.length} logged days`, dt?.[1])); }
  if (H) { const dt = deltaText(H.avg, Hp?.avg); tiles.append(tile('Habits completion', pct(H.avg), dt?.[0] || `${H.logged.length} logged days`, dt?.[1])); }
  if (top) tiles.append(tile('Best running streak', top.current ? `${top.current} days` : '—', top.current ? top.name : 'No active streak'));
  if (P.next) tiles.append(tile('Next period', fmt(P.next), P.late ? `Late by ${plural(P.late, 'day')}` : `in ${plural(Math.max(0, diffDays(t, P.next)), 'day')}${P.estimated ? ' · estimate' : ''}`, P.late ? 'down' : ''));
  if (W && W.n) tiles.append(tile('Weight', `${W.latest[1]} kg`, W.n > 1 ? `${W.latest[1] - W.first[1] >= 0 ? '+' : ''}${(W.latest[1] - W.first[1]).toFixed(1)} kg since ${fmt(W.first[0])}` : 'First weigh-in'));
  else if (W) tiles.append(tile('Weight', '—', 'No weigh-ins in this period'));
  if (W && W.n && S.data.profile?.height) { const b = bmiInfo(W.latest[1], S.data.profile.height); tiles.append(tile('BMI', b.bmi.toFixed(1), b.label, b.cls === 'good' ? 'up' : 'down')); }
  const Sl = analyzeSleep(win);
  if (Sl.n) tiles.append(tile('Average sleep', durText(Math.round(Sl.avg)), Sl.inRange !== null ? `${pct(Sl.inRange)} of nights in the 7–9 h range` : `${plural(Sl.n, 'night')} logged`, Sl.avg >= 420 && Sl.avg <= 540 ? 'up' : 'down'));
  if (cm) tiles.append(tile(`${curMonth} buy list`, rupee(cm.planned), cm.budget ? `of ${rupee(cm.budget)} budget · ${cm.boughtCount}/${cm.items.length} bought` : `${cm.boughtCount}/${cm.items.length} bought`));
  body.append(tiles);

  // combined insights
  const ins = [];
  const both = [...(D?.items || []), ...(H?.items || [])].filter(i => i.rate !== null);
  const best = [...both].sort((a, b) => b.rate - a.rate).slice(0, 3);
  if (best.length) ins.push(['🏆', `Most consistent: ${best.map(i => `${i.name} (${pct(i.rate)})`).join(', ')}.`]);
  const never = both.filter(i => i.done === 0).map(i => i.name);
  if (never.length) ins.push(['💤', `Not done even once in this period: ${never.slice(0, 6).join(', ')}${never.length > 6 ? '…' : ''}.`]);
  const improving = both.filter(i => i.trend !== null && i.trend >= 0.15).sort((a, b) => b.trend - a.trend);
  if (improving.length) ins.push(['📈', `Picking up lately: ${improving.slice(0, 3).map(i => `${i.name} (+${(i.trend * 100).toFixed(0)} pts)`).join(', ')}.`]);
  const slipping = both.filter(i => i.trend !== null && i.trend <= -0.15).sort((a, b) => a.trend - b.trend);
  if (slipping.length) ins.push(['📉', `Slipping lately: ${slipping.slice(0, 3).map(i => `${i.name} (${(i.trend * 100).toFixed(0)} pts)`).join(', ')}.`]);
  const ks = (D?.items || []).filter(i => i.lift !== null && i.lift > 0.1).sort((a, b) => b.lift - a.lift)[0];
  if (ks) ins.push(['🔑', `Keystone: on days you do “${ks.name}”, you complete ${(ks.lift * 100).toFixed(0)} pts more of your other Daily Dos.`]);
  if (D && D.unlogged) ins.push(['📝', `${plural(D.unlogged, 'day')} in this period have nothing ticked in Daily Dos — they may just be unlogged.`]);
  if (P.late) ins.push(['🩸', `Period expected ${fmt(P.next)} — now ${plural(P.late, 'day')} late.`]);
  P.flags.slice(0, 2).forEach(f => ins.push(['⚠️', f]));
  const due = analyzeSpending().restock.filter(r => r.status === 'overdue' || r.status === 'soon');
  if (due.length) ins.push(['🛒', `Restock due: ${due.slice(0, 5).map(r => r.name).join(', ')}.`]);
  if (W && W.n && S.data.profile?.height) { const b = bmiInfo(W.latest[1], S.data.profile.height); if (b.cls !== 'good') ins.push(['⚠️', `BMI ${b.bmi.toFixed(1)} (${b.label.toLowerCase()}). ${b.advice} Healthy range: ${b.lo}–${b.hi} kg.`]); }
  if (W && W.slope !== null) ins.push(['⚖️', `Weight trend: ${W.slope * 7 >= 0 ? '+' : ''}${(W.slope * 7).toFixed(2)} kg per week over ${plural(W.n, 'weigh-in')}.`]);

  const g = h('div', { class: 'grid-2' });
  g.append(h('div', { class: 'card' }, h('h2', null, 'What stands out'), h('p', { class: 'sub' }, windowLabel(win)), h('div', { style: 'margin-top:12px' }, ins.length ? insightList(ins) : h('p', { class: 'muted' }, 'Log a few more days to see insights.'))));
  const cv = h('canvas');
  g.append(h('div', { class: 'card' }, h('h2', null, 'Daily completion'), h('p', { class: 'sub' }, 'Share of items ticked on each logged day'), h('div', { class: 'chart-box' }, cv)));
  body.append(g);

  const labels = [...new Set([...(D?.logged || []), ...(H?.logged || [])])].sort();
  const ser = (A) => labels.map(d => { const i = A?.logged.indexOf(d); return i >= 0 ? Math.round(A.score[i] * 100) : null; });
  const ds = [];
  if (D) ds.push({ label: 'Daily Dos', data: ser(D), borderColor: css('--accent'), backgroundColor: css('--accent'), borderWidth: 2, pointRadius: 3, spanGaps: true, tension: .25 });
  if (H) ds.push({ label: 'Habits', data: ser(H), borderColor: css('--orange'), backgroundColor: css('--orange'), borderWidth: 2, pointRadius: 3, spanGaps: true, tension: .25 });
  chart(cv, { type: 'line', data: { labels: labels.map(d => fmt(d)), datasets: ds }, options: { scales: { y: { min: 0, max: 100, ticks: { callback: v => v + '%' } }, x: { grid: { display: false } } } } });
}

/* ---------- daily dos / habits ---------- */
function viewGrid(k, win, body) {
  const A = analyzeGrid(k, win);
  const title = k === 'dos' ? 'Daily Dos' : 'Habits';
  if (!A) { body.append(h('p', { class: 'empty' }, `No ${title} sheet found.`)); return; }
  if (!A.logged.length) { body.append(h('p', { class: 'empty' }, `Nothing ticked in ${title} for ${windowLabel(win)}.`)); return; }
  const Ap = analyzeGrid(k, previousWindow(win));
  const perfect = A.score.filter(s => s === 1).length;
  const best = [...A.items].sort((a, b) => b.longest - a.longest)[0];
  const dt = deltaText(A.avg, Ap?.avg);
  const validDow = A.dowAvg.map((v, i) => [v, i]).filter(([v]) => v !== null);
  const bestDow = validDow.sort((a, b) => b[0] - a[0])[0];
  const worstDow = validDow.sort((a, b) => a[0] - b[0])[0];

  body.append(h('div', { class: 'tiles' },
    tile('Average completion', pct(A.avg), dt?.[0], dt?.[1]),
    tile('Logged days', `${A.logged.length}/${A.days.length}`, A.unlogged ? `${A.unlogged} with nothing ticked` : 'Every day logged'),
    tile('100% days', perfect, perfect ? 'Every item ticked' : 'No perfect days yet'),
    tile('Longest streak', best.longest ? `${best.longest} days` : '—', best.longest ? best.name : ''),
    bestDow ? tile('Strongest day', DOW[bestDow[1]], `${pct(bestDow[0])} avg · weakest ${DOW[worstDow[1]]} ${pct(worstDow[0])}`) : null
  ));

  // charts
  const c1 = h('canvas'), c2 = h('canvas');
  body.append(h('div', { class: 'grid-2' },
    h('div', { class: 'card' }, h('h2', null, 'Completion over time'), h('p', { class: 'sub' }, 'Each logged day, with a 7-day rolling average'), h('div', { class: 'chart-box' }, c1)),
    h('div', { class: 'card' }, h('h2', null, 'By day of the week'), h('p', { class: 'sub' }, 'Average completion on logged days'), h('div', { class: 'chart-box' }, c2))
  ));
  const pctScore = A.score.map(s => Math.round(s * 100));
  chart(c1, {
    type: 'line',
    data: {
      labels: A.logged.map(d => fmt(d)), datasets: [
        { label: 'Daily', data: pctScore, borderColor: css('--line'), backgroundColor: css('--ink-3'), borderWidth: 1, pointRadius: 3 },
        { label: '7-day average', data: rolling(pctScore, 7).map(v => v === null ? null : Math.round(v)), borderColor: css('--accent'), backgroundColor: css('--accent'), borderWidth: 2, pointRadius: 0, tension: .3 }
      ]
    },
    options: { scales: { y: { min: 0, max: 100, ticks: { callback: v => v + '%' } }, x: { grid: { display: false } } } }
  });
  const order = [1, 2, 3, 4, 5, 6, 0];
  chart(c2, {
    type: 'bar',
    data: { labels: order.map(i => DOW[i]), datasets: [{ label: 'Completion', data: order.map(i => A.dowAvg[i] === null ? null : Math.round(A.dowAvg[i] * 100)), backgroundColor: css('--accent'), borderRadius: 4, maxBarThickness: 36 }] },
    options: { plugins: { legend: { display: false } }, scales: { y: { min: 0, max: 100, ticks: { callback: v => v + '%' } }, x: { grid: { display: false } } } }
  });

  // per item table
  const rows = [...A.items].sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
  const trendTag = t => t === null ? h('span', { class: 'muted' }, '—') : t >= 0.15 ? h('span', { class: 'tag good' }, `▲ ${(t * 100).toFixed(0)}`) : t <= -0.15 ? h('span', { class: 'tag bad' }, `▼ ${Math.abs(t * 100).toFixed(0)}`) : h('span', { class: 'tag' }, 'steady');
  body.append(h('div', { class: 'card', style: 'margin-bottom:16px' },
    h('h2', null, 'Every item'), h('p', { class: 'sub' }, 'Rate = days done ÷ logged days. Trend compares the second half of the period with the first.'),
    h('div', { class: 'table-wrap', style: 'margin-top:10px' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['Item', 'Done', 'Rate', 'Current streak', 'Longest', 'Trend', 'Best day', 'Last done'].map(t => h('th', null, t)))),
      h('tbody', null, rows.map(r => {
        const bd = r.byDow.map((v, i) => [v, i]).filter(([v]) => v !== null).sort((a, b) => b[0] - a[0])[0];
        return h('tr', null,
          h('td', { class: 'name' }, r.name),
          h('td', null, r.done),
          h('td', null, h('div', { class: 'bar-cell' }, h('div', { class: 'bar' }, h('span', { style: `width:${((r.rate || 0) * 100).toFixed(1)}%` })), pct(r.rate))),
          h('td', null, r.current ? h('span', { class: 'tag good' }, icon('flame'), ' ', r.current) : '—'),
          h('td', null, r.longest || '—'),
          h('td', null, trendTag(r.trend)),
          h('td', null, bd && bd[0] > 0 ? DOW[bd[1]] : '—'),
          h('td', null, r.lastDone ? fmt(r.lastDone) : 'never'));
      }))
    ))
  ));

  // heatmap
  const days = A.days.slice(-62);
  const heat = h('div', { class: 'heat', style: `grid-template-columns: minmax(140px, 220px) repeat(${days.length}, 14px)` });
  heat.append(h('div', { class: 'hn' }, ''));
  days.forEach(d => { const n = parseKey(d).getDate(); heat.append(h('div', { class: 'hd', title: fmtLong(d) }, n === 1 || n % 5 === 0 ? n : '')); });
  const ix = S.idx[k];
  for (const name of ix.items) {
    heat.append(h('div', { class: 'hn', title: name }, name));
    days.forEach(d => {
      const logged = ix.loggedDays.has(d);
      const on = ix.sets[name].has(d), applies = taskStarted(name, d);
      heat.append(h('div', { class: 'hc' + (on ? ' on' : !applies ? ' rest' : logged ? '' : ' off-log'), title: `${name} · ${fmtLong(d)}: ${on ? 'done' : !applies ? 'not scheduled' : logged ? 'not done' : 'day not logged'}` }));
    });
  }
  body.append(h('div', { class: 'card', style: 'margin-bottom:16px' },
    h('h2', null, 'Day-by-day map'), h('p', { class: 'sub' }, days.length < A.days.length ? 'Last 62 days of the selected period' : windowLabel(win)),
    h('div', { class: 'heat-wrap', style: 'margin-top:12px' }, heat),
    h('div', { class: 'legend' }, h('span', null, h('i', { style: 'background:var(--done)' }), 'Done'), h('span', null, h('i', { style: 'background:var(--miss)' }), 'Not done'), h('span', null, h('i', { style: 'border:1px dashed var(--line)' }), 'Day not logged'), h('span', null, h('i', { class: 'rest-key' }), 'Not scheduled'))
  ));

  // insights
  const ins = [];
  const keys = A.items.filter(i => i.lift !== null).sort((a, b) => b.lift - a.lift);
  if (keys[0] && keys[0].lift > 0.05) ins.push(['🔑', `When you do “${keys[0].name}”, the rest of your ${title.toLowerCase()} go ${(keys[0].lift * 100).toFixed(0)} pts better that day. It looks like a keystone item.`]);
  if (keys.length > 1 && keys[keys.length - 1].lift < -0.05) ins.push(['⚖️', `Days with “${keys[keys.length - 1].name}” have ${Math.abs(keys[keys.length - 1].lift * 100).toFixed(0)} pts lower completion of everything else — maybe it crowds the day.`]);
  const zero = A.items.filter(i => i.done === 0);
  if (zero.length) ins.push(['💤', `Never ticked in this period: ${zero.map(i => i.name).join(', ')}. Worth asking whether they still belong on the list, or need a smaller version.`]);
  const always = A.items.filter(i => i.rate === 1);
  if (always.length) ins.push(['✨', `Done on every logged day: ${always.map(i => i.name).join(', ')}.`]);
  const weekend = mean([A.dowAvg[0], A.dowAvg[6]].filter(v => v !== null)), weekday = mean([1, 2, 3, 4, 5].map(i => A.dowAvg[i]).filter(v => v !== null));
  if (weekend !== null && weekday !== null && Math.abs(weekend - weekday) >= 0.1) ins.push(['📅', `Weekends run ${Math.abs((weekend - weekday) * 100).toFixed(0)} pts ${weekend > weekday ? 'higher' : 'lower'} than weekdays (${pct(weekend)} vs ${pct(weekday)}).`]);
  const P = analyzePeriod();
  if (P.periods.length) {
    const pd = new Set(P.periods.flatMap(p => rangeDays(p.start, p.end)));
    const onP = A.logged.map((d, i) => pd.has(d) ? A.score[i] : null).filter(v => v !== null);
    const offP = A.logged.map((d, i) => !pd.has(d) ? A.score[i] : null).filter(v => v !== null);
    if (onP.length >= 2 && offP.length >= 3) ins.push(['🌸', `On period days your completion is ${pct(mean(onP))} vs ${pct(mean(offP))} on other days.`]);
  }
  if (ins.length) body.append(h('div', { class: 'card' }, h('h2', null, 'Patterns'), h('div', { style: 'margin-top:10px' }, insightList(ins))));
}

/* ---------- period ---------- */
function viewPeriod(win, body) {
  const P = analyzePeriod();
  if (!S.idx.period) { body.append(h('p', { class: 'empty' }, 'No period tracker sheet found.')); return; }
  if (!P.periods.length) { body.append(h('p', { class: 'empty' }, 'No period days logged yet.')); return; }
  const t = todayKey();
  const cd = cycleDayOn(P, t);
  body.append(h('div', { class: 'tiles' },
    tile('Next period', fmt(P.next), P.late ? `Late by ${plural(P.late, 'day')}` : `in ${plural(Math.max(0, diffDays(t, P.next)), 'day')} · window ${fmt(addDays(P.next, -P.spread))}–${fmt(addDays(P.next, P.spread))}`, P.late ? 'down' : ''),
    tile('Average cycle', P.avgCycle ? `${P.avgCycle.toFixed(1)} d` : '—', P.avgCycle ? `${plural(P.cycles.length, 'cycle')}${P.variation !== null ? ` · varies ${P.variation} d` : ''}` : 'Needs 2 periods — using 28 days for now'),
    tile('Average period', `${P.avgLen.toFixed(1)} d`, `${plural(P.periods.length, 'period')} logged`),
    cd ? tile('Today', `Day ${cd.day}`, cd.phase) : null,
    P.ovulation && P.ovulation >= t ? tile('Est. ovulation', fmt(P.ovulation), `Fertile window ${fmt(P.fertile[0])}–${fmt(P.fertile[1])}`) : null
  ));

  // calendar
  const months = [...new Set([...S.idx.period.dateSet].map(monthOf))].sort();
  const markSet = S.idx.period.marked;
  const spotSet = new Set(P.spotting.flatMap(r => r.days));
  const predSet = new Set();
  P.nextList.forEach(n => rangeDays(n, addDays(n, Math.max(1, Math.round(P.avgLen)) - 1)).forEach(d => { if (d >= t) predSet.add(d); }));
  const fertSet = new Set(P.fertile && P.fertile[1] >= t ? rangeDays(P.fertile[0], P.fertile[1]) : []);
  const cal = h('div', { class: 'cal-months' }, months.map(ym => {
    const [y, m] = ym.split('-').map(Number);
    const first = new Date(y, m - 1, 1).getDay();
    const n = new Date(y, m, 0).getDate();
    const grid = h('div', { class: 'cal-grid' }, ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(x => h('div', { class: 'dow' }, x)));
    for (let i = 0; i < first; i++) grid.append(h('div'));
    for (let d = 1; d <= n; d++) {
      const k = `${ym}-${pad(d)}`;
      let cls = 'd';
      if (markSet.has(k)) cls += spotSet.has(k) ? ' s' : ' p';
      else if (predSet.has(k)) cls += ' pred';
      else if (fertSet.has(k)) cls += ' fert';
      if (k === t) cls += ' today';
      grid.append(h('div', { class: cls, title: fmtLong(k) }, d));
    }
    return h('div', { class: 'cal' }, h('h3', null, monthLabel(ym)), grid);
  }));
  body.append(h('div', { class: 'card', style: 'margin-bottom:16px' }, h('h2', null, 'Calendar'),
    h('div', { style: 'margin-top:12px' }, cal),
    h('div', { class: 'legend' },
      h('span', null, h('i', { style: 'background:var(--pink)' }), 'Period'),
      h('span', null, h('i', { style: 'background:var(--pink-soft)' }), 'Spotting'),
      h('span', null, h('i', { style: 'border:2px dashed var(--pink)' }), 'Predicted'),
      h('span', null, h('i', { style: 'background:var(--accent-soft)' }), 'Est. fertile window'))));

  const g = h('div', { class: 'grid-2' });
  // periods table
  g.append(h('div', { class: 'card' }, h('h2', null, 'Logged periods'),
    h('div', { class: 'table-wrap', style: 'margin-top:10px' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['Start', 'End', 'Days', 'Cycle length'].map(x => h('th', null, x)))),
      h('tbody', null, P.periods.map((p, i) => h('tr', null, h('td', null, fmt(p.start)), h('td', null, fmt(p.end)), h('td', null, p.length),
        h('td', null, P.cycles[i] ? `${P.cycles[i].length} d` : (i === P.periods.length - 1 ? 'current' : '—')))))))));
  // cycle chart or note
  if (P.cycles.length >= 2) {
    const cv = h('canvas');
    g.append(h('div', { class: 'card' }, h('h2', null, 'Cycle length'), h('p', { class: 'sub' }, '21–35 days is the usual range'), h('div', { class: 'chart-box' }, cv)));
    setTimeout(() => chart(cv, { type: 'bar', data: { labels: P.cycles.map(c => fmt(c.from)), datasets: [{ label: 'Days', data: P.cycles.map(c => c.length), backgroundColor: css('--pink'), borderRadius: 4, maxBarThickness: 40 }] }, options: { plugins: { legend: { display: false } }, scales: { y: { suggestedMin: 15, suggestedMax: 40 }, x: { grid: { display: false } } } } }));
  }
  // cross-sheet effects
  const ins = [];
  const pd = new Set(P.periods.flatMap(p => rangeDays(p.start, p.end)));
  for (const k of ['dos', 'habits']) {
    const ix = S.idx[k];
    if (!ix) continue;
    const logged = [...ix.loggedDays];
    const on = logged.filter(d => pd.has(d)), off = logged.filter(d => !pd.has(d));
    if (on.length < 2 || off.length < 3) continue;
    const drops = ix.items.map(n => ({ n, a: on.filter(d => ix.sets[n].has(d)).length / on.length, b: off.filter(d => ix.sets[n].has(d)).length / off.length }))
      .map(x => ({ ...x, d: x.a - x.b })).filter(x => Math.abs(x.d) >= 0.2).sort((a, b) => a.d - b.d);
    drops.slice(0, 3).forEach(x => ins.push([x.d < 0 ? '🔻' : '🔺', `${x.n}: ${pct(x.a)} on period days vs ${pct(x.b)} otherwise.`]));
  }
  const W = S.idx.weight;
  if (W) {
    const byPhase = {};
    for (const [d, w] of Object.entries(W.entries)) { const c = cycleDayOn(P, d); if (c) (byPhase[c.phase] ||= []).push(w); }
    const ph = Object.entries(byPhase).filter(([, a]) => a.length >= 2);
    if (ph.length >= 2) ins.push(['⚖️', 'Average weight by phase: ' + ph.map(([p, a]) => `${p} ${mean(a).toFixed(1)} kg`).join(' · ') + '.']);
  }
  P.flags.forEach(f => ins.push(['⚠️', f]));
  if (P.estimated) ins.push(['ℹ️', 'Predictions use a 28-day cycle until two periods are logged.']);
  ins.push(['ℹ️', 'Ovulation and fertile-window dates are calendar estimates (14 days before the next period), not medical advice.']);
  g.append(h('div', { class: 'card' }, h('h2', null, 'How your cycle shows up elsewhere'), h('div', { style: 'margin-top:10px' }, insightList(ins))));
  body.append(g);
}

/* ---------- weight ---------- */
function viewWeight(win, body) {
  const W = analyzeWeight(win);
  if (!W) { body.append(h('p', { class: 'empty' }, 'No weight sheet found.')); return; }
  if (!W.n) { body.append(h('p', { class: 'empty' }, `No weigh-ins logged for ${windowLabel(win)}. Add one from “Log a day”.`)); return; }
  const R = W.rhythm;
  const change = W.latest[1] - W.first[1];
  const cm = S.data.profile?.height, bmi = cm ? bmiInfo(W.latest[1], cm) : null;
  const g = v => `${v >= 0 ? '+' : ''}${(v * 1000).toFixed(0)} g`;
  const lastNight = W.nightPts[W.nightPts.length - 1];
  if (bmi && bmi.cls !== 'good') body.append(h('div', { class: 'bmi ' + bmi.cls, style: 'margin:0 0 16px' }, icon(bmi.ico), h('div', null, h('b', null, `BMI ${bmi.bmi.toFixed(1)} · ${bmi.label}`), h('p', { class: 'sub' }, `${bmi.advice} Healthy range for ${cm} cm: ${bmi.lo}–${bmi.hi} kg.`))));
  body.append(h('div', { class: 'tiles' },
    tile('Latest morning', `${W.latest[1]} kg`, `before breakfast · ${fmt(W.latest[0])}`),
    lastNight ? tile('Latest night', `${lastNight[1]} kg`, `after dinner · ${fmt(lastNight[0])}`) : null,
    tile('Change', `${change >= 0 ? '+' : ''}${change.toFixed(1)} kg`, `morning to morning since ${fmt(W.first[0])}`, change < 0 ? 'up' : change > 0 ? 'down' : ''),
    tile('Weekly trend', W.slope !== null ? `${W.slope * 7 >= 0 ? '+' : ''}${(W.slope * 7).toFixed(2)} kg` : '—', W.slope !== null ? 'per week, from mornings' : 'Needs 3+ morning weigh-ins'),
    tile('Day gain', R.gainAvg !== null ? g(R.gainAvg) : '—', R.pairs ? `morning → night, avg of ${plural(R.pairs, 'day')}` : 'Needs a morning and a night weigh-in on one day'),
    tile('Overnight', R.dropAvg !== null ? g(R.dropAvg) : '—', R.nights ? `night → next morning, avg of ${plural(R.nights, 'night')}` : 'Needs a night and the next morning'),
    tile('Net per day', R.netAvg !== null ? g(R.netAvg) : '—', R.cycles.length ? `morning → next morning, ${plural(R.cycles.length, 'full day')}` : 'Needs a full morning → night → morning', R.netAvg === null ? '' : R.netAvg <= 0 ? 'up' : 'down'),
    tile('Range', `${W.minP[1]}–${W.maxP[1]} kg`, `low ${fmt(W.minP[0])} · high ${fmt(W.maxP[0])}`),
    bmi ? tile('BMI', bmi.bmi.toFixed(1), `${bmi.label} · healthy ${bmi.lo}–${bmi.hi} kg`, bmi.cls === 'good' ? 'up' : 'down') : null,
    W.slope !== null && W.n >= 5 ? tile('In 30 days, at this pace', `${(W.latest[1] + W.slope * 30).toFixed(1)} kg`, 'Rough projection') : null
  ));

  // what the data says
  const ins = [];
  if (R.gainAvg !== null) {
    ins.push(['⚖️', `Over the day (breakfast to after dinner) you ${R.gainAvg >= 0 ? 'gain' : 'lose'} about ${(Math.abs(R.gainAvg) * 1000).toFixed(0)} g${R.pairs >= 2 ? `, ranging from ${g(R.minGain.gain)} on ${fmt(R.minGain.d)} to ${g(R.maxGain.gain)} on ${fmt(R.maxGain.d)}` : ''}. That is mostly food, drink and water, not fat.`]);
  }
  if (R.dropAvg !== null) {
    ins.push(R.dropAvg < 0
      ? ['📉', `Overnight you lose about ${(-R.dropAvg * 1000).toFixed(0)} g (breathing, sweat, digestion).`]
      : ['🔺', `You weigh about ${(R.dropAvg * 1000).toFixed(0)} g more in the morning than the night before. Late or salty dinners can do this.`]);
  }
  if (R.recovery !== null) {
    const pc = Math.round(R.recovery * 100);
    ins.push(pc >= 90 ? ['✅', `Sleep takes back ${pc}% of the day’s gain, so your morning weight is a steady baseline.`]
      : pc >= 0 ? ['🔺', `Sleep takes back only ${pc}% of the day’s gain. The rest carries into the next morning (${g(R.netAvg)} a day on average).`]
      : ['🔺', 'Your morning weight is usually higher than the night before, so the gain keeps building day to day.']);
  } else if (R.netAvg !== null) {
    ins.push(R.netAvg > 0.05 ? ['🔺', `Each full day leaves you ${g(R.netAvg)} heavier by the next morning.`] : R.netAvg < -0.05 ? ['📉', `Each full day leaves you ${g(R.netAvg)} lighter by the next morning.`] : ['✅', 'A full day nets out to about zero by the next morning.']);
  }
  if (R.nightSlope !== null && W.slope !== null) {
    const nw = R.nightSlope * 7, mw = W.slope * 7, sgn = v => (v >= 0 ? '+' : '') + v.toFixed(2);
    ins.push(Math.abs(nw - mw) < 0.1 ? ['✨', `Mornings (${sgn(mw)} kg/week) and nights (${sgn(nw)} kg/week) are moving together, so the trend is real, not water noise.`]
      : ['ℹ️', `Mornings are trending ${sgn(mw)} kg/week but nights ${sgn(nw)} kg/week. They disagree, so wait for more days before trusting either.`]);
  }
  const dw = R.byDow.map((x, i) => [x, i]).filter(([x]) => x.n >= 2 && x.gain !== null);
  if (dw.length >= 3) {
    const hi = dw.reduce((a, b) => (b[0].gain > a[0].gain ? b : a)), lo = dw.reduce((a, b) => (b[0].gain < a[0].gain ? b : a));
    if (hi[0].gain - lo[0].gain >= 0.3) ins.push(['📅', `${DOW[hi[1]]} is your heaviest day (${g(hi[0].gain)} avg) and ${DOW[lo[1]]} the lightest (${g(lo[0].gain)}).`]);
  }
  if (R.morningOnly && R.nightN) ins.push(['📝', `${plural(R.morningOnly, 'morning')} in this period ${R.morningOnly === 1 ? 'has' : 'have'} no night weigh-in. Log both to make the day-gain numbers more reliable.`]);
  if (!R.nightN) ins.push(['📝', 'No night weigh-ins yet. Add one after dinner to see day gain, overnight loss and how much of it you keep.']);
  if (R.pairs && R.pairs < 5) ins.push(['ℹ️', `Based on ${plural(R.pairs, 'day')} of paired weigh-ins so far. Patterns firm up after 1–2 weeks.`]);
  if (ins.length) body.append(h('div', { class: 'card', style: 'margin-bottom:16px' }, h('h2', null, 'What your weigh-ins say'), h('p', { class: 'sub' }, 'Morning is before breakfast, night is after dinner.'), h('div', { style: 'margin-top:10px' }, insightList(ins))));

  const cv = h('canvas');
  body.append(h('div', { class: 'card', style: 'margin-bottom:16px' }, h('h2', null, 'Weight over time'), h('p', { class: 'sub' }, 'Morning and night weigh-ins, with a 7-day average of mornings to smooth daily water swings'), h('div', { class: 'chart-box tall' }, cv)));
  // one x-axis of every date that has either weigh-in
  const morn = Object.fromEntries(W.pts), nightMap = Object.fromEntries(W.nightPts);
  const dates = [...new Set([...W.pts.map(p => p[0]), ...W.nightPts.map(p => p[0])])].sort();
  const ma = Object.fromEntries(W.pts.map((p, i) => [p[0], +W.ma7[i].toFixed(2)]));
  const allKg = [...W.pts.map(p => p[1]), ...W.nightPts.map(p => p[1])];
  const lo = Math.floor(Math.min(...allKg) - 1), hi = Math.ceil(Math.max(...allKg) + 1);
  chart(cv, {
    type: 'line',
    data: {
      labels: dates.map(d => fmt(d)), datasets: [
        { label: 'Morning', data: dates.map(d => morn[d] ?? null), borderColor: css('--line'), backgroundColor: css('--ink-3'), borderWidth: 1, pointRadius: 3, spanGaps: true },
        ...(W.nightPts.length ? [{ label: 'Night', data: dates.map(d => nightMap[d] ?? null), borderColor: css('--line'), backgroundColor: css('--water'), borderWidth: 1, borderDash: [4, 4], pointRadius: 3, spanGaps: true }] : []),
        { label: '7-day average', data: dates.map(d => ma[d] ?? null), borderColor: css('--accent'), backgroundColor: css('--accent'), borderWidth: 2, pointRadius: 0, tension: .3, spanGaps: true }
      ]
    },
    options: { scales: { y: { min: lo, max: hi, ticks: { callback: v => v + ' kg' } }, x: { grid: { display: false } } } }
  });

  if (R.pairs || R.nights) {
    const c1 = h('canvas'), c2 = h('canvas');
    body.append(h('div', { class: 'grid-2', style: 'margin-bottom:16px' },
      h('div', { class: 'card' }, h('h2', null, 'Day gain and overnight change'), h('p', { class: 'sub' }, 'Up: what the day added. Down: what sleep took off'), h('div', { class: 'chart-box' }, c1)),
      h('div', { class: 'card' }, h('h2', null, 'By day of the week'), h('p', { class: 'sub' }, 'Average day gain, on days with both weigh-ins'), h('div', { class: 'chart-box' }, c2))
    ));
    const gainBy = Object.fromEntries(W.pts.filter(([d]) => nightMap[d] !== undefined).map(([d, m]) => [d, nightMap[d] - m]));
    const dropBy = Object.fromEntries(W.nightPts.filter(([d]) => morn[addDays(d, 1)] !== undefined || S.idx.weight.entries[addDays(d, 1)] !== undefined).map(([d, n]) => [d, S.idx.weight.entries[addDays(d, 1)] - n]));
    const ds = [...new Set([...Object.keys(gainBy), ...Object.keys(dropBy)])].sort();
    chart(c1, {
      type: 'bar',
      data: { labels: ds.map(d => fmt(d)), datasets: [
        { label: 'Day gain', data: ds.map(d => gainBy[d] === undefined ? null : Math.round(gainBy[d] * 1000)), backgroundColor: css('--orange'), borderRadius: 4, maxBarThickness: 28 },
        { label: 'Overnight', data: ds.map(d => dropBy[d] === undefined ? null : Math.round(dropBy[d] * 1000)), backgroundColor: css('--water'), borderRadius: 4, maxBarThickness: 28 }
      ] },
      options: { scales: { y: { ticks: { callback: v => v + ' g' } }, x: { grid: { display: false } } } }
    });
    const order = [1, 2, 3, 4, 5, 6, 0];
    chart(c2, {
      type: 'bar',
      data: { labels: order.map(i => DOW[i]), datasets: [{ label: 'Day gain', data: order.map(i => R.byDow[i].gain === null ? null : Math.round(R.byDow[i].gain * 1000)), backgroundColor: css('--accent'), borderRadius: 4, maxBarThickness: 36 }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { ticks: { callback: v => v + ' g' } }, x: { grid: { display: false } } } }
    });
  }

  const card = h('div', { class: 'card' }, h('h2', null, 'What moves your weight'), h('p', { class: 'sub' }, 'Average on days you did each item vs days you didn’t: how much the day adds, how much sleep takes off, and the change by next morning.'));
  if (W.effects.length) {
    const cell = m => (m ? h('span', { class: 'tag ' + (m.diff < -0.05 ? 'good' : m.diff > 0.05 ? 'bad' : '') }, `${m.diff >= 0 ? '+' : ''}${(m.diff * 1000).toFixed(0)} g`) : '—');
    card.append(h('div', { class: 'table-wrap', style: 'margin-top:10px' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['Item', 'Day gain', 'Overnight', 'Next morning'].map(x => h('th', null, x)))),
      h('tbody', null, W.effects.slice(0, 10).map(e => h('tr', null, h('td', { class: 'name' }, e.name), h('td', null, cell(e.day)), h('td', null, cell(e.over)), h('td', null, cell(e.next))))))));
    card.append(h('p', { class: 'hint' }, `Each cell is the difference on days you did the item. Green is lighter, red is heavier. Based on ${plural(R.pairs, 'paired day')} and ${plural(W.deltas.length, 'consecutive-morning pair')}. These are associations, not proof; more data makes them more trustworthy.`));
  } else {
    card.append(h('p', { class: 'muted', style: 'margin-top:10px' }, `Not enough data yet (${plural(R.pairs, 'paired day')}, ${plural(W.deltas.length, 'consecutive-morning pair')}). Each item needs 3 days done and 3 days not done. Weigh in morning and night for 1–2 weeks to unlock this.`));
  }
  body.append(card);
}

/* ---------- sleep ---------- */
/** A "night" = last evening's bedtime + this morning's wake-up, so it is dated by the wake-up day. */
function analyzeSleep([start, end]) {
  const days = S.data.sleep?.days || {};
  const mins = t => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
  const nights = [];
  for (const d of rangeDays(start, end)) {
    const wake = days[d]?.wake, bed = days[addDays(d, -1)]?.sleep;
    if (!wake || !bed) continue;
    const dur = (mins(wake) - mins(bed) + 1440) % 1440;
    if (dur < 60 || dur > 16 * 60) continue;   // almost certainly a mis-tap (a 20 min or 18 h "night")
    // bedtime on a continuous scale where 00:30 comes after 23:30 (anything before noon counts as past midnight)
    const bm = mins(bed), wm = mins(wake);
    nights.push({ date: d, bed, wake, dur, bedN: bm < 720 ? bm + 1440 : bm, wakeM: wm, dow: parseKey(d).getDay() });
  }
  const n = nights.length;
  const out = { nights, n, avg: null, inRange: null };
  if (!n) return out;
  const durs = nights.map(x => x.dur);
  out.avg = mean(durs);
  out.inRange = n >= 3 ? nights.filter(x => x.dur >= 420 && x.dur <= 540).length / n : null;
  out.shortest = nights.reduce((a, b) => (b.dur < a.dur ? b : a));
  out.longest = nights.reduce((a, b) => (b.dur > a.dur ? b : a));
  out.avgBed = mean(nights.map(x => x.bedN));
  out.avgWake = mean(nights.map(x => x.wakeM));
  const sd = (arr, m) => Math.sqrt(mean(arr.map(v => (v - m) ** 2)));
  out.bedSd = n >= 3 ? sd(nights.map(x => x.bedN), out.avgBed) : null;
  out.debt = nights.reduce((a, x) => a + Math.max(0, 480 - x.dur), 0);   // minutes short of 8 h
  // current run of 7–9 h nights that ends on the latest logged night
  let streak = 0;
  for (let i = n - 1; i >= 0 && nights[i].dur >= 420 && nights[i].dur <= 540; i--) streak++;
  out.streak = streak;
  const wk = nights.filter(x => x.dow === 0 || x.dow === 6), wd = nights.filter(x => x.dow !== 0 && x.dow !== 6);
  out.weekend = wk.length >= 2 && wd.length >= 3 ? [mean(wd.map(x => x.dur)), mean(wk.map(x => x.dur))] : null;
  out.recent = n >= 6 ? [mean(durs.slice(-3)), mean(durs.slice(-6, -3))] : null;
  // how the day after short vs long sleep went
  const dos = S.idx.dos;
  if (dos) {
    const score = d => { const its = dos.items.filter(nm => taskStarted(nm, d)); return its.length ? its.filter(nm => dos.sets[nm].has(d)).length / its.length : 0; };
    const lg = nights.filter(x => dos.loggedDays.has(x.date));
    const short = lg.filter(x => x.dur < 390), good = lg.filter(x => x.dur >= 420);
    if (short.length >= 2 && good.length >= 2) out.next = { short: mean(short.map(x => score(x.date))), good: mean(good.map(x => score(x.date))), ns: short.length, ng: good.length };
  }
  return out;
}

const clockText = m => { m = Math.round(((m % 1440) + 1440) % 1440); return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };

/* ---------- work location ---------- */
function analyzeWork([s, e]) {
  const days = S.data.work?.days || {}, all = rangeDays(s, e), t = todayKey();
  const by = { WFO: [], WFH: [], Leave: [], Holiday: [] };
  all.forEach(d => { const st = days[d]?.status; if (by[st]) by[st].push(d); });
  const worked = [...by.WFO, ...by.WFH].sort();
  const missing = all.filter(d => d <= t && ![0, 6].includes(dow(d)) && !days[d]?.status);
  let streak = 0, streakKind = null;
  if (worked.length) {
    streakKind = days[worked[worked.length - 1]].status;
    for (let i = worked.length - 1; i >= 0 && days[worked[i]].status === streakKind; i--) streak++;
  }
  const score = d => {
    if (!(S.idx.dos?.loggedDays.has(d) || S.idx.habits?.loggedDays.has(d))) return null;
    let done = 0, total = 0;
    for (const k of ['dos', 'habits']) { const ix = S.idx[k]; if (ix) ix.items.filter(n => taskStarted(n, d)).forEach(n => { total++; if (ix.sets[n].has(d)) done++; }); }
    return total ? done / total : null;
  };
  const sleepDur = d => { const w = S.data.sleep?.days[d]?.wake, b = S.data.sleep?.days[addDays(d, -1)]?.sleep; return w && b ? (clockMins(w) - clockMins(b) + 1440) % 1440 : null; };
  const cmp = st => ({ n: by[st].length, score: mean(by[st].map(score).filter(x => x !== null)), sleep: mean(by[st].map(sleepDur).filter(x => x !== null)) });
  const months = [...new Set(all.map(monthOf))];
  const perMonth = months.map(m => Object.fromEntries(Object.keys(by).map(k => [k, by[k].filter(d => monthOf(d) === m).length])));
  const perDow = [1, 2, 3, 4, 5].map(i => ({ dow: i, WFO: by.WFO.filter(d => dow(d) === i).length, WFH: by.WFH.filter(d => dow(d) === i).length }));
  return { by, worked, missing, streak, streakKind, office: worked.length ? by.WFO.length / worked.length : null, cmpO: cmp('WFO'), cmpH: cmp('WFH'), months, perMonth, perDow };
}

function viewWork(win, body) {
  const A = analyzeWork(win);
  const logged = A.by.WFO.length + A.by.WFH.length + A.by.Leave.length + A.by.Holiday.length;
  if (!logged) { body.append(h('p', { class: 'empty' }, `No work days logged for ${windowLabel(win)}. Use the Work section on the Today screen.`)); return; }
  body.append(h('div', { class: 'tiles' },
    tile('Office days', A.by.WFO.length, A.office !== null ? `${pct(A.office)} of working days` : null),
    tile('Home days', A.by.WFH.length, A.office !== null ? `${pct(1 - A.office)} of working days` : null),
    tile('Leave', A.by.Leave.length), tile('Holidays', A.by.Holiday.length),
    A.streak ? tile('Current run', `${A.streak} ${A.streakKind === 'WFO' ? 'office' : 'home'}`, 'working days in a row') : null,
    tile('Not logged', A.missing.length, 'weekdays with no status', A.missing.length ? 'down' : 'up')));

  const c1 = h('canvas'), c2 = h('canvas');
  body.append(h('div', { class: 'grid-2' },
    h('div', { class: 'card' }, h('h2', null, 'By month'), h('p', { class: 'sub' }, 'Days of each kind'), h('div', { class: 'chart-box' }, c1)),
    h('div', { class: 'card' }, h('h2', null, 'By weekday'), h('p', { class: 'sub' }, 'Which weekdays you are in the office'), h('div', { class: 'chart-box' }, c2))));
  const colors = { WFO: css('--accent'), WFH: css('--water'), Leave: css('--orange'), Holiday: css('--ink-3') };
  chart(c1, {
    type: 'bar',
    data: { labels: A.months.map(monthLabel), datasets: Object.keys(colors).map(k => ({ label: WORK_LABEL[k], data: A.perMonth.map(m => m[k]), backgroundColor: colors[k], borderRadius: 4 })) },
    options: { scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } } } }
  });
  chart(c2, {
    type: 'bar',
    data: { labels: A.perDow.map(x => DOW[x.dow]), datasets: [
      { label: 'Office', data: A.perDow.map(x => x.WFO), backgroundColor: colors.WFO, borderRadius: 4 },
      { label: 'Home', data: A.perDow.map(x => x.WFH), backgroundColor: colors.WFH, borderRadius: 4 }] },
    options: { scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } } } }
  });

  const O = A.cmpO, Hm = A.cmpH;
  if (O.n && Hm.n && ((O.score !== null && Hm.score !== null) || (O.sleep !== null && Hm.sleep !== null))) {
    const row = (label, f) => h('tr', null, h('th', null, label), h('td', null, f(O)), h('td', null, f(Hm)));
    body.append(h('div', { class: 'card', style: 'margin-top:18px' }, h('h2', null, 'Office vs home'),
      h('p', { class: 'sub' }, 'Averages over the days in this range. These are associations, not causes.'),
      h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Office'), h('th', null, 'Home'))),
        h('tbody', null, row('Days', x => x.n), row('Daily Dos and Habits done', x => pct(x.score)), row('Sleep the night before', x => x.sleep === null ? '—' : durText(Math.round(x.sleep)))))));
  }

  const ins = [];
  if (A.office !== null) ins.push(['📅', `You were in the office ${plural(A.by.WFO.length, 'day')} and at home ${plural(A.by.WFH.length, 'day')} (${pct(A.office)} office).`]);
  const best = [...A.perDow].sort((a, b) => b.WFO - a.WFO)[0];
  if (best && best.WFO >= 2) ins.push(['ℹ️', `${fmt(addDays('2026-11-02', best.dow - 1), { weekday: 'long' })} is your most common office day (${best.WFO} times).`]);
  if (O.score !== null && Hm.score !== null && Math.abs(O.score - Hm.score) >= .05) ins.push(O.score > Hm.score ? ['📈', `You tick ${Math.round((O.score - Hm.score) * 100)} points more of your list on office days.`] : ['📉', `You tick ${Math.round((Hm.score - O.score) * 100)} points more of your list on home days.`]);
  if (A.missing.length) ins.push(['⚠️', `${plural(A.missing.length, 'weekday')} in this range ${A.missing.length === 1 ? 'has' : 'have'} no work status, most recently ${fmt(A.missing[A.missing.length - 1])}. Fill them in on the Today screen.`]);
  body.append(h('div', { class: 'card', style: 'margin-top:18px' }, h('h2', null, 'What stands out'), insightList(ins)));
}

function viewSleep(win, body) {
  const A = analyzeSleep(win);
  const logged = Object.values(S.data.sleep?.days || {}).filter(d => d.wake || d.sleep).length;
  if (!A.n) {
    body.append(h('p', { class: 'empty' }, logged
      ? 'No complete nights yet. A night needs a Sleep time one evening and a Wake up time the next morning.'
      : `No sleep logged for ${windowLabel(win)}. Tap Sleep at night and Wake up in the morning on the Today screen.`));
    return;
  }
  const ok = A.avg >= 420 && A.avg <= 540;
  body.append(h('div', { class: 'tiles' },
    tile('Average sleep', durText(Math.round(A.avg)), ok ? 'Within the 7–9 h range' : A.avg < 420 ? `${durText(Math.round(420 - A.avg))} under 7 h` : 'Over 9 h', ok ? 'up' : 'down'),
    tile('Nights logged', A.n, `${durText(A.shortest.dur)} shortest · ${durText(A.longest.dur)} longest`),
    A.inRange !== null ? tile('In the 7–9 h range', pct(A.inRange), A.streak ? `${plural(A.streak, 'night')} in a row now` : 'Not currently on a run') : null,
    tile('Usual bedtime', clockText(A.avgBed), A.bedSd !== null ? `varies by about ${Math.round(A.bedSd)} min` : 'Needs 3+ nights'),
    tile('Usual wake-up', clockText(A.avgWake)),
    tile('Sleep debt', durText(Math.round(A.debt)), `short of 8 h a night, over ${plural(A.n, 'night')}`, A.debt > 0 ? 'down' : 'up')
  ));

  const c1 = h('canvas'), c2 = h('canvas');
  body.append(h('div', { class: 'grid-2' },
    h('div', { class: 'card' }, h('h2', null, 'Hours slept'), h('p', { class: 'sub' }, 'Green nights are in the 7–9 h range'), h('div', { class: 'chart-box' }, c1)),
    h('div', { class: 'card' }, h('h2', null, 'Bedtime and wake-up'), h('p', { class: 'sub' }, 'Steadier lines mean a steadier body clock'), h('div', { class: 'chart-box' }, c2))));
  const labels = A.nights.map(x => fmt(x.date));
  const good = css('--accent'), low = css('--warn');
  chart(c1, {
    type: 'bar',
    data: { labels, datasets: [
      { label: 'Hours', data: A.nights.map(x => +(x.dur / 60).toFixed(2)), backgroundColor: A.nights.map(x => (x.dur >= 420 && x.dur <= 540 ? good : low)), borderRadius: 6 },
      { type: 'line', label: '7 h', data: A.nights.map(() => 7), borderColor: css('--ink-3'), borderDash: [5, 4], borderWidth: 1, pointRadius: 0 },
      { type: 'line', label: '9 h', data: A.nights.map(() => 9), borderColor: css('--ink-3'), borderDash: [5, 4], borderWidth: 1, pointRadius: 0 }
    ] },
    options: { scales: { y: { min: 0, ticks: { callback: v => v + ' h' } }, x: { grid: { display: false } } }, plugins: { legend: { display: false } } }
  });
  chart(c2, {
    type: 'line',
    data: { labels, datasets: [
      { label: 'Bedtime', data: A.nights.map(x => +(x.bedN / 60).toFixed(2)), borderColor: css('--water'), backgroundColor: css('--water'), borderWidth: 2, pointRadius: 3, tension: .25 },
      { label: 'Wake-up', data: A.nights.map(x => +((x.wakeM + 1440) / 60).toFixed(2)), borderColor: css('--orange'), backgroundColor: css('--orange'), borderWidth: 2, pointRadius: 3, tension: .25 }
    ] },
    options: { scales: { y: { reverse: true, ticks: { callback: v => clockText(v * 60) } }, x: { grid: { display: false } } },
      plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${clockText(c.parsed.y * 60)}` } } } }
  });

  const ins = [];
  if (A.n < 3) ins.push(['ℹ️', 'Log a few more nights and patterns will show up here.']);
  if (A.avg < 420) ins.push(['⚠️', `You average ${durText(Math.round(A.avg))}, about ${durText(Math.round(480 - A.avg))} short of a full 8 hours. Even moving bedtime 20–30 min earlier helps.`]);
  else if (A.avg > 540) ins.push(['ℹ️', `You average ${durText(Math.round(A.avg))}. Regularly sleeping over 9 hours can mean poor-quality sleep or low energy.`]);
  else ins.push(['✅', `Your average of ${durText(Math.round(A.avg))} is in the healthy 7–9 hour range.`]);
  if (A.bedSd !== null) ins.push(A.bedSd > 60
    ? ['🔴', `Your bedtime swings by about ${Math.round(A.bedSd)} minutes. A fixed bedtime matters as much as total hours.`]
    : ['✅', `Your bedtime is steady (within about ${Math.round(A.bedSd)} min), which is good for your body clock.`]);
  if (A.recent) { const d = A.recent[0] - A.recent[1]; if (Math.abs(d) >= 20) ins.push(d > 0 ? ['📈', `Sleeping ${durText(Math.round(d))} more lately than the nights before.`] : ['📉', `Sleeping ${durText(Math.round(-d))} less lately than the nights before.`]); }
  if (A.weekend) { const [wd, we] = A.weekend, d = we - wd; if (Math.abs(d) >= 45) ins.push(['📅', `Weekend nights are ${durText(Math.round(Math.abs(d)))} ${d > 0 ? 'longer' : 'shorter'} than weekday nights (${durText(Math.round(we))} vs ${durText(Math.round(wd))}).`]); }
  if (A.next) { const d = (A.next.good - A.next.short) * 100; if (Math.abs(d) >= 5) ins.push([d > 0 ? '🔑' : 'ℹ️', `After 7+ hours you complete ${pct(A.next.good)} of Daily Dos vs ${pct(A.next.short)} after under 6.5 h (${A.next.ng} and ${A.next.ns} days).`]); }
  ins.push(['🏆', `Best night: ${durText(A.longest.dur)} on ${fmt(A.longest.date)}. Shortest: ${durText(A.shortest.dur)} on ${fmt(A.shortest.date)}.`]);
  ins.push(['ℹ️', 'Based on the Sleep and Wake up times you log. These are associations, not medical advice.']);
  body.append(h('div', { class: 'card' }, h('h2', null, 'What stands out'), h('div', { style: 'margin-top:10px' }, insightList(ins))));
}

/* ---------- spending ---------- */
function viewSpending(win, body) {
  const A = analyzeSpending();
  const t = todayKey();
  const activeMonths = A.months.filter(m => m.items.length || m.budget);
  body.append(h('div', { class: 'tiles' },
    tile('Planned this year', rupee(A.yearPlanned), `${plural(activeMonths.length, 'month')} with a list`),
    tile('Budgets set', A.yearBudget ? rupee(A.yearBudget) : '—', A.yearBudget ? `${pct(A.yearPlanned / A.yearBudget)} planned against it` : 'Set budgets in Buy list'),
    tile('Planned & bought', rupee(A.yearBought), A.yearPlanned ? `${pct(A.yearBought / A.yearPlanned)} of planned value` : ''),
    tile('Restock due', A.restock.filter(r => r.status === 'overdue' || r.status === 'soon').length, 'overdue or within 7 days')
  ));

  const cv = h('canvas');
  const g = h('div', { class: 'grid-2' });
  g.append(h('div', { class: 'card' }, h('h2', null, 'Budget, planned and bought by month'), h('div', { class: 'chart-box' }, cv)));
  const ins = [];
  A.months.forEach(m => {
    if (m.budget && m.planned > m.budget) ins.push(['🔴', `${m.m}: planned ${rupee(m.planned)} is ${rupee(m.planned - m.budget)} over the ${rupee(m.budget)} budget.`]);
    if (m.items.length && monthKey(m.m) < monthOf(t)) {
      const rate = m.boughtCount / m.items.length;
      ins.push([rate >= .8 ? '✅' : '🟡', `${m.m}: bought ${m.boughtCount} of ${m.items.length} planned (${pct(rate)}).`]);
    }
    if (m.unplanned.length) ins.push(['🛍️', `${m.m}: ${plural(m.unplanned.length, 'unplanned purchase')} — ${m.unplanned.slice(0, 5).join(', ')}${m.unplanned.length > 5 ? '…' : ''}.`]);
  });
  if (A.repeat.length) ins.push(['🔁', `On the list in several months: ${A.repeat.slice(0, 5).map(r => `${r.name} (${r.months.join(', ')})`).join('; ')}.`]);
  if (A.priciest.length) ins.push(['💸', `Biggest planned items: ${A.priciest.slice(0, 4).map(i => `${i.product} ${rupee(i.cost)} (${i.m.slice(0, 3)})`).join(', ')}.`]);
  g.append(h('div', { class: 'card' }, h('h2', null, 'Buy-list insights'), h('div', { style: 'margin-top:10px' }, ins.length ? insightList(ins) : h('p', { class: 'muted' }, 'Add items and costs in the Buy list tab to see insights.'))));
  body.append(g);
  const shown = A.months.filter(m => m.items.length || m.budget || monthKey(m.m) >= monthOf(S.idx.first) && monthKey(m.m) <= monthOf(S.idx.last));
  chart(cv, {
    type: 'bar',
    data: {
      labels: shown.map(m => m.m.slice(0, 3)), datasets: [
        { label: 'Planned', data: shown.map(m => m.planned), backgroundColor: css('--accent'), borderRadius: 4, maxBarThickness: 28 },
        { label: 'Bought (planned items)', data: shown.map(m => m.boughtVal), backgroundColor: css('--orange'), borderRadius: 4, maxBarThickness: 28 },
        { label: 'Budget', data: shown.map(m => m.budget), backgroundColor: css('--ink-3'), borderRadius: 4, maxBarThickness: 28 }
      ]
    },
    options: { scales: { y: { beginAtZero: true, ticks: { callback: v => '₹' + Number(v).toLocaleString('en-IN') } }, x: { grid: { display: false } } }, plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${rupee(c.raw)}` } } } }
  });

  if (typeof Cats !== 'undefined') body.append(categorySpendCard());

  // restock table
  const order = { overdue: 0, soon: 1, ok: 2, once: 3, never: 4 };
  const label = { overdue: ['bad', 'Overdue'], soon: ['warn', 'Due soon'], ok: ['good', 'Stocked'], once: ['', 'Bought once'], never: ['', 'Not bought yet'] };
  const rows = [...A.restock].sort((a, b) => order[a.status] - order[b.status] || (a.next || '').localeCompare(b.next || '') || b.count - a.count);
  body.append(h('div', { class: 'card', style: 'margin-top:16px' },
    h('h2', null, 'Restock tracker'), h('p', { class: 'sub' }, 'From the dates you ticked in Products. “Usually lasts” is the average gap between purchases.'),
    h('div', { class: 'table-wrap', style: 'margin-top:10px' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['Product', 'Times bought', 'Usually lasts', 'Last bought', 'Next expected', 'Status'].map(x => h('th', null, x)))),
      h('tbody', null, rows.map(r => h('tr', null,
        h('td', { class: 'name' }, r.name), h('td', null, r.count),
        h('td', null, r.interval ? `${Math.round(r.interval)} days` : '—'),
        h('td', null, r.last ? fmt(r.last) : '—'),
        h('td', null, r.next ? fmt(r.next) : '—'),
        h('td', null, h('span', { class: 'tag ' + label[r.status][0] }, label[r.status][1])))))))));
}

/** Insights: what the Buy list cost each month, by category; this month against the usual; top items */
function categorySpendCard() {
  const SBM = Cats.spendByMonth();
  const withSpend = MONTHS.filter(m => SBM[m].total > 0);
  const card = h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', null, 'Spending by category'),
    h('p', { class: 'sub' }, 'Price paid for Buy list items you marked bought, by category.'));
  if (!withSpend.length) { card.append(h('p', { class: 'muted', style: 'margin-top:10px' }, 'Mark items bought with a price in the Buy list to see this.')); return card; }
  const cats = [...new Set(withSpend.flatMap(m => Object.keys(SBM[m].cats)))]
    .sort((a, b) => withSpend.reduce((t, m) => t + (SBM[m].cats[b] || 0), 0) - withSpend.reduce((t, m) => t + (SBM[m].cats[a] || 0), 0));
  const col = c => c === 'Not sorted' ? css('--ink-3') : Cats.colorOf(c);
  const first = MONTHS.indexOf(withSpend[0]), last = MONTHS.indexOf(withSpend[withSpend.length - 1]);
  const shown = MONTHS.slice(first, last + 1);
  const cv = h('canvas');
  // this month (or the latest with spending) against the average of the months before it
  const tm = MONTHS[parseKey(clampDate(todayKey())).getMonth()];
  const cur = SBM[tm].total > 0 ? tm : withSpend[withSpend.length - 1];
  const before = withSpend.filter(m => MONTHS.indexOf(m) < MONTHS.indexOf(cur));
  const usual = c => before.length ? before.reduce((t, m) => t + (SBM[m].cats[c] || 0), 0) / before.length : null;
  const curCats = cats.filter(c => SBM[cur].cats[c] || usual(c));
  const maxV = Math.max(1, ...curCats.map(c => Math.max(SBM[cur].cats[c] || 0, usual(c) || 0)));
  const rows = curCats.map((c, i) => {
    const v = SBM[cur].cats[c] || 0, u = usual(c);
    let note = '';
    if (u) { const d = (v - u) / u; note = !v ? `none yet · usually ${rupee(Math.round(u))}` : Math.abs(d) < .1 ? 'about usual' : `${Math.round(Math.abs(d) * 100)}% ${d > 0 ? 'above' : 'below'} usual (${rupee(Math.round(u))})`; }
    else if (before.length) note = 'new this month';
    return h('div', { class: 'catx-row', style: `--cat:${col(c)}` },
      c === 'Not sorted' ? h('span', { class: 'cat-chip muted-chip' }, c) : Cats.chip(c),
      h('span', { class: 'catx-track' }, h('i', { style: `--w:${(v / maxV * 100).toFixed(1)}%; animation-delay:${i * 50}ms` })),
      h('span', null, h('b', null, rupee(Math.round(v))), note ? h('span', { class: 'muted' }, ' · ' + note) : null));
  });
  // insights: biggest category of the year, the most bought item per category
  const year = {}; withSpend.forEach(m => Object.entries(SBM[m].cats).forEach(([c, v]) => { year[c] = (year[c] || 0) + v; }));
  const yearTotal = Object.values(year).reduce((a, b) => a + b, 0);
  const tops = {};
  withSpend.forEach(m => SBM[m].items.forEach(it => { const k = it.category + '|' + norm(it.product); (tops[k] ||= { ...it, n: 0, sum: 0 }); tops[k].n++; tops[k].sum += it.cost; }));
  const ins = [];
  const big = Object.entries(year).sort((a, b) => b[1] - a[1]);
  if (big.length) ins.push(['🏷️', `Biggest category this year: ${big[0][0]}, ${rupee(Math.round(big[0][1]))} (${pct(big[0][1] / yearTotal)} of Buy list spending).`]);
  cats.filter(c => c !== 'Not sorted').slice(0, 4).forEach(c => {
    const t = Object.values(tops).filter(x => x.category === c).sort((a, b) => b.sum - a.sum)[0];
    if (t) ins.push(['🛒', `${c}: most spent on ${t.product}, ${rupee(Math.round(t.sum))} over ${plural(t.n, 'month')}.`]);
  });
  if (year['Not sorted']) ins.push(['❔', `${rupee(Math.round(year['Not sorted']))} is on products without a category. Sort them in Buy list → Categories.`]);
  card.append(
    h('div', { class: 'chart-box', style: 'margin-top:10px' }, cv),
    h('h3', { style: 'margin:18px 0 0' }, `${cur} ${S.idx.year}${before.length ? ' against your usual' : ''}`),
    h('div', { class: 'catx-rows' }, rows),
    h('div', { style: 'margin-top:14px' }, insightList(ins)));
  setTimeout(() => chart(cv, {
    type: 'bar',
    data: { labels: shown.map(m => m.slice(0, 3)), datasets: cats.map(c => ({ label: c, data: shown.map(m => SBM[m].cats[c] || 0), backgroundColor: col(c), borderRadius: 3, maxBarThickness: 34, stack: 's' })) },
    options: { scales: { y: { stacked: true, beginAtZero: true, ticks: { callback: v => '₹' + Number(v).toLocaleString('en-IN') } }, x: { stacked: true, grid: { display: false } } },
      plugins: { tooltip: { callbacks: { label: c => `${c.dataset.label}: ${rupee(c.raw)}`, footer: items => `Total ${rupee(items.reduce((t, i) => t + i.raw, 0))}` } } } }
  }), 0);
  return card;
}

/* =========================================================
 * Demo data (made up)
 * ======================================================= */
function makeDemoData() {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const year = new Date().getFullYear();
  const dates = rangeDays(`${year}-09-01`, `${year}-12-31`);
  const t = todayKey();
  const past = dates.filter(d => d < t);
  const dos = ['Bath', 'Breakfast', 'Brush Teeth morning', 'Dinner', 'Exercise - 45 mins', 'Fold bed sheet', 'Learn a new language', 'Lunch', 'Meditate - 10 mins', 'Night brush teeth', 'Night face wash', 'Read books/ Art - 1 hour', 'Study Technology - 1 hour', 'Work', 'Face exercise 5 mins'];
  const dosP = [.97, .9, .97, .95, .45, .8, .2, .93, .35, .6, .55, .4, .5, .7, .25];
  const habits = ['Eat curry leaves', 'Eat fenu greek seeds', 'Eat Nuts', 'Exercise 30-45 mins', 'Face Massage', 'No sugar', 'Sun - Vitamin D - 10 mins', 'Tea', 'Water (2 liters)', 'Eat sesame seeds', 'Massage hair', 'No cheese', 'No maida'];
  const habP = [.5, .45, .6, .4, .35, .5, .3, .85, .55, .3, .25, .7, .6];
  const products = ['Blue harpic', 'Body scrub', 'Bodywise body wash', 'Brush', 'Clinic plus', 'Coconut oil', 'Colgate Active salt', 'Dettol', 'Fruits', 'Hair growth serum', 'Pears soap', 'Sesame oil', 'Surf excel', 'Tea varieties', 'Turmeric'];
  const prodEvery = [30, 45, 40, 60, 35, 25, 28, 50, 6, 40, 20, 30, 30, 21, 45];
  const gridOf = (names, probs, skip = .1) => {
    const logged = past.filter(() => rnd() > skip);
    return { sheetName: '', dates, items: names.map((n, i) => ({ name: n, marked: logged.filter(d => rnd() < probs[i] + (dow(d) % 6 === 0 ? -.1 : .05)) })) };
  };
  const prod = { sheetName: '', dates, items: products.map((n, i) => {
    const m = []; let d = addDays(dates[0], Math.floor(rnd() * 12));
    while (d < t) { m.push(d); d = addDays(d, Math.round(prodEvery[i] * (0.8 + rnd() * 0.4))); }
    return { name: n, marked: m };
  }) };
  const period = [];
  for (const [s, len] of [[`${year}-09-04`, 5], [`${year}-10-02`, 4], [`${year}-10-30`, 5]]) rangeDays(s, addDays(s, len - 1)).forEach(d => { if (d < t) period.push(d); });
  if (`${year}-09-15` < t) period.push(`${year}-09-15`);
  const entries = {}, nightW = {};
  let w = 64.8;
  past.forEach(d => { w += (rnd() - .55) * .35; if (rnd() > .25) entries[d] = +w.toFixed(1); if (rnd() > .4) nightW[d] = +(w + .4 + rnd() * .5).toFixed(1); });
  const waterDays = {};
  const sleepDays = {};
  past.slice(-14).forEach(d => { const bed = 22 * 60 + Math.floor(rnd() * 150), wake = 5 * 60 + 30 + Math.floor(rnd() * 120); sleepDays[d] = { sleep: `${pad(Math.floor(bed / 60) % 24)}:${pad(bed % 60)}`, wake: `${pad(Math.floor(wake / 60))}:${pad(wake % 60)}` }; });
  past.slice(-14).forEach(d => { const log = []; let tt = 8 * 60; const n = 4 + Math.floor(rnd() * 6); for (let i = 0; i < n; i++) { log.push({ t: `${pad(Math.floor(tt / 60))}:${pad(tt % 60)}`, ml: rnd() > .3 ? 250 : 350 }); tt += 60 + Math.floor(rnd() * 70); } waterDays[d] = { goal: 2000, total: log.reduce((s, e) => s + e.ml, 0), log }; });
  const buy = { sheetName: 'Month List To buy', slots: 11, months: {} };
  MONTHS.forEach(m => { buy.months[m] = []; });
  buy.months.September = [{ product: 'Coconut oil', cost: 220 }, { product: 'Bodywise body wash', cost: 499 }, { product: 'Tea varieties', cost: 350 }, { product: 'Brush', cost: 90 }];
  buy.months.October = [{ product: 'Hair growth serum', cost: 650 }, { product: 'Surf excel', cost: 310 }, { product: 'Fruits', cost: 600 }, { product: 'Running shoes', cost: 2800 }, { product: 'Turmeric', cost: 80 }];
  buy.months.November = [{ product: 'Coconut oil', cost: 220 }, { product: 'Winter moisturiser', cost: 420 }, { product: 'Sesame oil', cost: 260 }];
  buy.months.December = [{ product: 'Body scrub', cost: 550 }, { product: 'Fruits', cost: 600 }];
  return {
    title: `${year} Tracker (demo)`, timezone: 'Asia/Kolkata',
    sheets: {
      products: prod, dos: gridOf(dos, dosP), habits: gridOf(habits, habP, .25),
      period: { sheetName: '', dates, marked: period.sort() },
      weight: { sheetName: '', dates, entries, night: nightW },
      buy
    },
    profile: { height: 162, waterGoal: 2000, tumbler: 250 },
    water: { days: waterDays },
    sleep: { days: sleepDays },
    budgets: { September: 1500, October: 4000, November: 1200 }
  };
}

/* =========================================================
 * Wiring
 * ======================================================= */
/* =========================================================
 * ACCOUNT — sign in, years, upload, admin
 * ======================================================= */
/** Gender of whoever is on screen (the admin can be looking at someone else). */
const viewedGender = () => (S.viewUid === S.user?.uid ? S.user : S.members.find(m => m.uid === S.viewUid))?.gender || '';
const hidesPeriod = () => viewedGender() === 'male';

const confirmDiscard =() => !(pendingCount() || S.buyDirty) || confirm('Discard unsaved changes?');

function setAuthMsg(msg, isErr = true) {
  const m = $('#authMsg');
  m.textContent = msg || '';
  m.classList.toggle('err', !!msg && isErr);
}

function showAuth(msg) {
  $('#appRoot').hidden = true; $('#authScreen').hidden = false;
  setAuthMsg(msg);
}

function clearSheet() {
  S.data = null; S.idx = null; S.readOnly = false;
  document.body.classList.remove('readonly');
  $$('[data-empty]').forEach(e => { e.hidden = false; });
  $$('[data-ready]').forEach(e => { e.hidden = true; });
  $$('.grp').forEach(e => { e.hidden = true; });
  $$('[data-sheet-title]').forEach(e => { e.textContent = 'No sheet loaded'; });
  $('#banner').hidden = true;
  destroyCharts();
}

/** Called by Account whenever the signed-in person changes. */
async function onAuthChange(profile, msg) {
  if (!profile) {
    stopWatchingMessages();
    astro()?.reset();
    $$('.modal-overlay').forEach(o => o.remove());
    Object.assign(S, { user: null, members: [], memberYears: {}, groupMode: false, group: null, years: [], year: null, viewUid: null, demo: false, files: null, fileCache: {}, nextYear: null, pending: freshPending(), buyDraft: null, buyDirty: false });
    clearSheet();
    setLoader(false);
    showAuth(msg);
    return;
  }
  S.user = profile; S.viewUid = profile.uid;
  $('#authScreen').hidden = true; $('#appRoot').hidden = false; setAuthMsg('');
  $$('[data-user-label]').forEach(e => { e.textContent = profile.userName + (profile.role === 'admin' ? ' · admin' : ''); });
  $$('[data-hello]').forEach(e => { e.textContent = profile.userName; });
  $('#accountInfo').textContent =`Signed in as ${profile.userName} (${profile.email})`;
  const admin = profile.role === 'admin';
  $('#navAdmin').hidden = !admin;
  $('#navUpload').hidden = admin;   // admins do not upload files for themselves
  // an admin only sees completion across everyone: no personal pages, no files, no tasks; the assistant only knows completion
  $$('.nav-btn').forEach(b => { if (['buy', 'money', 'files', 'tasks', 'timegen', 'food'].includes(b.dataset.tab)) b.hidden = admin; });
  S.members = []; S.memberYears = {};
  astro()?.onSignIn(profile);   // finds this person's linked pair, shows the Astrology tab and the Today banner
  push()?.onSignIn(profile);    // refreshes this phone's notification token (pwa.js)
  if (admin) {
    try { S.members = (await Account.listMembers()).filter(m => !m.deleted); await loadMemberYears(); } catch (err) { toast(err.message, true); }
    await enterGroup();
    switchTab(firstTab('log'));
    setLoader(false);
    return;
  }
  fillUserSelect();
  await refreshYears();
  if (S.year) { await loadSheet(); switchTab(firstTab('log')); runShortcut(); } else { clearSheet(); switchTab('upload'); }
  setLoader(false);
  // admin messages come first; the upload notice follows once they are dismissed (so the pop ups never overlap).
  // The wait is capped so a slow connection never holds the upload notice back.
  await Promise.race([watchMessages(), new Promise(r => setTimeout(r, 5000))]);
  await showAdminUploadNotice();
}

/** Tells a member when an admin uploaded a year for them, then deletes the notice so it shows only once. */
async function showAdminUploadNotice() {
  const notices = await Account.listNotices(S.user.uid);
  if (!notices.length) return;
  const by = [...new Set(notices.map(n => n.by))].join(', ');
  const years = notices.map(n => n.year).join(', ');
  const close = () => { overlay.remove(); Account.clearNotices(notices.map(n => n.id)); };
  const overlay = h('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'card notice-modal' },
      h('div', { class: 'notice-ico' }, icon('file-check')),
      h('h2', null, 'New file added'),
      h('p', null, `${by} uploaded your tracker for `, h('b', null, years), '.'),
      h('div', { class: 'notice-actions' }, h('button', { class: 'btn primary', onclick: close }, 'Got it'))));
  document.body.append(overlay);
}

async function loadMemberYears() {
  const ys = await Promise.all(S.members.map(m => Account.listYears(m.uid)));
  S.memberYears = Object.fromEntries(S.members.map((m, i) => [m.uid, ys[i]]));
}

function fillUserSelect() {
  const sel = $('#userSelect'), show = false;   // admins only see the Everyone completion view, never one person's tracker
  sel.hidden = !show; $('#userIcon').hidden = !show;
  // the admin does not keep a tracker, so only list members who have uploaded something
  const people = S.members.filter(m => m.uid !== S.user.uid || (S.memberYears[m.uid] || []).length || m.uid === S.viewUid);
  fill(sel, h('option', { value: 'all' }, 'Everyone'), ...people.map(m => h('option', { value: m.uid }, m.uid === S.user.uid ? `Me (${m.userName})` : m.userName)));
  sel.value = S.viewUid;
}

/** Loads the year list of whoever is on screen and fills the year picker. */
async function refreshYears(preferred) {
  try {
    S.years = S.viewUid === 'all'
      ? [...new Set(Object.values(S.memberYears).flat().map(r => r.year))].sort().map(year => ({ year }))
      : await Account.listYears(S.viewUid);
  } catch (err) { S.years = []; toast(err.message, true); }
  const ys = S.years.map(r => r.year);
  S.year = [preferred, S.year, new Date().getFullYear(), ys[ys.length - 1]].find(y => ys.includes(y)) || null;
  const sel = $('#yearSelect');
  fill(sel, ...(ys.length ? ys.map(y => h('option', { value: y }, y)) : [h('option', { value: '' }, 'No files yet')]));
  sel.value = S.year || '';
  sel.disabled = !ys.length;
}

async function viewPerson(uid) {
  if (uid !== 'all') return;   // no per-person view: admins see completion across everyone only
  if (uid === 'all') {
    await enterGroup();
    switchTab(['log', 'buy', 'analysis'].includes(S.tab) ? S.tab : 'log');
    return;
  }
  S.viewUid = uid; S.demo = false; S.groupMode = false; S.group = null;
  await refreshYears();
  if (!S.year) { clearSheet(); toast('Nothing has been uploaded for this person yet.'); return; }
  await loadSheet();
  switchTab(['log', 'buy', 'analysis'].includes(S.tab) ? S.tab : 'log');
}

const fileToBase64 = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(new Error('Could not read that file.'));
  r.readAsDataURL(file);
});

async function renderUpload() {
  renderNextYear();
  const box = $('#myYears');
  try {
    const rows = await Account.listYears(S.user.uid);
    fill(box, rows.length
      ? h('div', { class: 'rows' }, rows.map(r => h('div', { class: 'row' }, h('b', null, r.year),
        h('span', { class: 'muted' }, r.uploadedAt?.toDate ? 'uploaded ' + r.uploadedAt.toDate().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''))))
      : h('p', { class: 'sub' }, 'Nothing uploaded yet.'));
  } catch (err) { fill(box, h('p', { class: 'sub err' }, err.message)); }
}

/* ---------- files: read-only view of any uploaded year (members: their own, admin: everyone's) ---------- */
const FILE_SHEETS = [['dos', 'Daily Dos'], ['habits', 'Habits'], ['products', 'Products'], ['period', 'Period'], ['weight', 'Weight'], ['buy', 'Month list'], ['sleep', 'Sleep'], ['water', 'Water']];

async function renderFiles() {
  S.fileCache = {};
  const list = $('#filesList');
  if (S.demo) { fill(list, h('p', { class: 'sub' }, 'Files are not available in demo mode.')); fill($('#filesViewer')); return; }
  const admin = S.user.role === 'admin';
  if (admin) { fill(list, h('p', { class: 'sub' }, 'Members’ files are private. Admins only see completion in the Today and Insights tabs.')); fill($('#filesViewer')); return; }
  try {
    if (admin) { S.members = (await Account.listMembers()).filter(m => !m.deleted); await loadMemberYears(); }
    const people = admin ? S.members.filter(m => m.role !== 'admin') : [S.user];
    const rows = await Promise.all(people.map(async p => ({ p, years: admin ? S.memberYears[p.uid] || [] : await Account.listYears(p.uid) })));
    $('#filesSub').textContent = admin ? 'Open any member’s uploaded year to read it here. Nothing on this page can be edited.' : 'Open one of your uploaded years to read it here. Nothing on this page can be edited.';
    fill(list, rows.length ? h('div', { class: 'rows', style: 'margin-top:0' }, rows.map(({ p, years }) => h('div', { class: 'row' },
      h('div', { class: 'who' }, h('b', null, admin ? p.userName : 'Your files')),
      h('div', { class: 'years' }, years.length
        ? years.map(r => h('button', { class: 'chip', 'data-file': p.uid + '_' + r.year, 'aria-pressed': String(S.files?.uid === p.uid && S.files?.year === r.year), onclick: () => openFile(p, r.year) }, r.year))
        : h('span', { class: 'muted' }, 'No files yet'))))) : h('p', { class: 'sub' }, 'No members yet.'));
    if (!S.files) fill($('#filesViewer'));
  } catch (err) { fill(list, h('p', { class: 'sub err' }, err.message)); }
}

async function openFile(person, year) {
  const prev = S.files;
  S.files = { uid: person.uid, name: person.userName, gender: person.gender, year, data: null, sheet: prev?.sheet || 'dos', month: null };
  $$('#filesList .chip').forEach(c => c.setAttribute('aria-pressed', String(c.dataset.file === person.uid + '_' + year)));
  const key = person.uid + '_' + year;
  // the year already on screen, or one opened a moment ago, needs no second trip to Google
  const loaded = !S.groupMode && S.data && person.uid === S.viewUid && year === S.year ? S.data : S.fileCache[key];
  if (loaded) { S.files.data = loaded; renderFileViewer(); return; }
  fill($('#filesViewer'), h('p', { class: 'sub' }, `Loading ${year}. Reading it from Google Sheets can take several seconds…`));
  setLoader(true);
  try {
    const data = await api('read', { year, asUid: person.uid === S.user.uid ? undefined : person.uid });
    S.fileCache[key] = data;
    if (S.files?.uid !== person.uid || S.files.year !== year) return;   // another file was opened meanwhile
    S.files.data = data;
    renderFileViewer();
  } catch (err) { S.files = null; fill($('#filesViewer'), h('p', { class: 'sub err' }, err.message)); }
  finally { setLoader(false); }
}

/** the sheets of the open file that have something to show, in tab order */
function fileKinds(F) {
  const d = F.data, sh = d.sheets;
  return FILE_SHEETS.filter(([k]) => {
    if (k === 'period') return sh.period && F.gender !== 'male';
    if (k === 'sleep') return Object.keys(d.sleep?.days || {}).length;
    if (k === 'water') return Object.keys(d.water?.days || {}).length;
    return sh[k];
  });
}

function fileMonths(F, kind) {
  const d = F.data, sh = d.sheets;
  const dates = kind === 'sleep' ? Object.keys(d.sleep.days) : kind === 'water' ? Object.keys(d.water.days) : sh[kind]?.dates || [];
  return [...new Set(dates.map(monthOf))].sort();
}

function renderFileViewer() {
  const F = S.files, box = $('#filesViewer');
  if (!F?.data) return;
  const d = F.data, kinds = fileKinds(F);
  if (!kinds.length) { fill(box, h('div', { class: 'card' }, h('p', { class: 'sub' }, 'This file has no sheets the app can read.'))); return; }
  if (!kinds.some(([k]) => k === F.sheet)) F.sheet = kinds[0][0];
  const months = fileMonths(F, F.sheet);
  const perMonth = F.sheet !== 'buy';
  if (perMonth) {
    if (!months.includes(F.month)) { const now = monthOf(todayKey()); F.month = months.includes(now) ? now : months[months.length - 1]; }
  }
  const pr = d.profile || {};
  const bits = [pr.height ? `Height ${pr.height} cm` : null, pr.waterGoal ? `Water goal ${pr.waterGoal} ml` : null, pr.tumbler ? `Tumbler ${pr.tumbler} ml` : null].filter(Boolean);

  const body = h('div', { class: 'table-wrap' });
  const ym = F.month, inMonth = k => k.startsWith(ym);
  const none = text => h('p', { class: 'sub' }, text);
  const gridTable = (items, dates) => {
    const days = dates.filter(inMonth);
    return h('table', { class: 'table files-grid' },
      h('thead', null, h('tr', null, h('th', null, 'Item'), days.map(k => h('th', { title: fmt(k) }, Number(k.slice(8)))), h('th', null, 'Total'))),
      h('tbody', null, items.map(it => { const set = new Set(it.marked); return h('tr', null, h('td', { class: 'name' }, it.name), days.map(k => h('td', { class: set.has(k) ? 'on' : '' }, set.has(k) ? '✓' : '')), h('td', { class: 'tot' }, days.filter(k => set.has(k)).length)); })));
  };
  const simpleTable = (head, rows) => h('table', { class: 'table' }, h('thead', null, h('tr', null, head.map(x => h('th', null, x)))), h('tbody', null, rows.map(r => h('tr', null, r.map((c, i) => h('td', i === 0 ? { class: 'name' } : null, c))))));
  const dayLabel = k => fmt(k, { weekday: 'short', day: 'numeric', month: 'short' });
  const sh = d.sheets;
  if (['dos', 'habits', 'products'].includes(F.sheet)) {
    const s = sh[F.sheet];
    body.append(s.items.length ? gridTable(s.items, s.dates) : none('No items in this sheet.'));
  } else if (F.sheet === 'period') {
    body.append(gridTable([{ name: 'Period', marked: sh.period.marked }], sh.period.dates));
  } else if (F.sheet === 'weight') {
    const rows = sh.weight.dates.filter(inMonth).filter(k => sh.weight.entries[k] !== undefined || sh.weight.night?.[k] !== undefined)
      .map(k => [dayLabel(k), sh.weight.entries[k] !== undefined ? `${sh.weight.entries[k]} kg` : '—', sh.weight.night?.[k] !== undefined ? `${sh.weight.night[k]} kg` : '—']);
    body.append(rows.length ? simpleTable(['Date', 'Morning', 'Night'], rows) : none('No weigh-ins this month.'));
  } else if (F.sheet === 'buy') {
    const rows = MONTHS.filter(m => sh.buy.months[m]?.length || d.budgets?.[m] !== undefined)
      .map(m => [m, d.budgets?.[m] !== undefined ? rupee(d.budgets[m]) : '—', (sh.buy.months[m] || []).map(i => i.cost !== null ? `${i.product} (${rupee(i.cost)})` : i.product).join(', ') || '—']);
    body.append(rows.length ? simpleTable(['Month', 'Budget', 'Planned items'], rows) : none('Nothing planned in the buy list.'));
  } else if (F.sheet === 'sleep') {
    const rows = Object.keys(d.sleep.days).filter(inMonth).sort().map(k => [dayLabel(k), d.sleep.days[k].wake || '—', d.sleep.days[k].sleep || '—']);
    body.append(rows.length ? simpleTable(['Date', 'Wake up', 'Sleep'], rows) : none('No sleep logged this month.'));
  } else if (F.sheet === 'water') {
    const rows = Object.keys(d.water.days).filter(inMonth).sort().map(k => { const w = d.water.days[k]; return [dayLabel(k), `${w.total} ml`, w.goal ? `${w.goal} ml` : '—']; });
    body.append(rows.length ? simpleTable(['Date', 'Drunk', 'Goal'], rows) : none('No water logged this month.'));
  }

  const pick = (key, value) => () => { F[key] = value; renderFileViewer(); };
  fill(box, h('div', { class: 'card' },
    h('h2', null, `${F.name} · ${F.year}`),
    h('p', { class: 'sub' }, [d.title, bits.join(' · ')].filter(Boolean).join(' · ')),
    h('div', { class: 'pills', style: 'margin-top:12px' }, kinds.map(([k, label]) => h('button', { class: 'chip', 'aria-pressed': String(k === F.sheet), onclick: pick('sheet', k) }, label))),
    perMonth && months.length ? h('div', { class: 'month-chips' }, months.map(m => h('button', { class: 'chip', 'aria-pressed': String(m === F.month), onclick: pick('month', m) }, MONTHS[Number(m.slice(5)) - 1].slice(0, 3)))) : null,
    body));
}

/* ---------- next year's file: start from your tasks, add / remove, then upload ---------- */
const XLSX_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
let xlsxLoading = null;
const loadXlsx = () => window.XLSX ? Promise.resolve(window.XLSX) : (xlsxLoading ||= new Promise((resolve, reject) => {
  document.head.append(h('script', { src: XLSX_SRC, onload: () => resolve(window.XLSX), onerror: () => { xlsxLoading = null; reject(new Error('Could not load the Excel library. Check your connection.')); } }));
}));

/** The same layout the app reads: one date row + a task per row, a Period calendar, Weight, Month List and Body Settings. */
function buildYearWorkbook(X, { year, dos, habits, products, profile, slots, period }) {
  const days = [];
  for (let m = 0; m < 12; m++) for (let d = 1, n = new Date(year, m + 1, 0).getDate(); d <= n; d++) days.push([m, d]);
  // written as plain serial numbers with a date format, so no time zone can shift a day
  const D = (m, d, z = 'd-mmm') => ({ serial: Math.round((Date.UTC(year, m, d) - Date.UTC(1899, 11, 30)) / 864e5), z });
  const make = (rows, widths) => {
    const ws = {}, cols = Math.max(...rows.map(r => r.length));
    rows.forEach((row, r) => row.forEach((v, c) => {
      if (v === null || v === undefined || v === '') return;
      ws[X.utils.encode_cell({ r, c })] = typeof v === 'object' ? { t: 'n', v: v.serial, z: v.z } : typeof v === 'number' ? { t: 'n', v } : { t: 's', v: String(v) };
    }));
    ws['!ref'] = X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: cols - 1 } });
    if (widths) ws['!cols'] = widths.map(wch => ({ wch }));
    return ws;
  };
  const grid = (label, items) => make([[label, ...days.map(([m, d]) => D(m, d))], ...items.map(n => [n])], [28]);
  const wb = X.utils.book_new();
  const add = (name, ws) => X.utils.book_append_sheet(wb, ws, name);
  add('Products', grid('Products', products));
  add('Daily Dos', grid('Daily Dos', dos));
  add('Habits', grid('Habits', habits));
  if (period) {
    // a row of dates per month, with the row beneath it for the X marks
    add('Period', make(MONTHS.flatMap((name, m) => [[name, ...days.filter(x => x[0] === m).map(([mm, d]) => D(mm, d))], ['Period day: X']]), [16]));
  }
  add('Weight', make([['Date', 'Weight (kg)', 'Night Weight (kg)'], ...days.map(([m, d]) => [D(m, d, 'd-mmm-yy')])], [14, 14, 18]));
  add('Month List To buy', make([['Month', ...Array.from({ length: slots }, (_, i) => [`Product-${i + 1}`, `Product - ${i + 1} Cost Approx`]).flat()], ...MONTHS.map(m => [m])], [14]));
  if (profile && (profile.height || profile.waterGoal || profile.tumbler)) {
    add('Body Settings', make([['Setting', 'Value'], ['Height (cm)', profile.height], ['Water goal (ml)', profile.waterGoal], ['Tumbler (ml)', profile.tumbler]], [18, 10]));
  }
  return wb;
}

async function renderNextYear() {
  const box = $('#nextYearBox');
  if (!box || S.user?.role === 'admin') return;
  const N = S.nextYear;
  if (!N) {
    fill(box, h('h2', null, 'Create next year’s file'),
      h('p', { class: 'sub' }, 'Start from the tasks in your latest year, add or remove any, and the app builds the Excel file and uploads it for you. Daily ticks, weights and sleep start empty.'),
      h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', id: 'startNextYear', onclick: startNextYear }, icon('file-plus'), ' Start')),
      h('p', { class: 'sub', id: 'nextYearStatus' }));
    return;
  }
  const list = (key, title, hint) => {
    const input = h('input', { placeholder: hint, maxlength: '80', 'aria-label': `Add to ${title}` });
    const add = () => {
      const name = input.value.replace(/\s+/g, ' ').trim();
      if (!name) return;
      if (N[key].some(x => norm(x) === norm(name))) { toast(`“${name}” is already in ${title}.`, true); return; }
      N[key].push(name); renderNextYear();
      $$('#nextYearBox input').find(i => i.getAttribute('aria-label') === `Add to ${title}`)?.focus();
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    return h('div', { class: 'task-list' }, h('h3', null, `${title} (${N[key].length})`),
      h('div', { class: 'pillset' }, N[key].length ? N[key].map((name, i) => h('span', { class: 'year-tag' }, name,
        h('button', { class: 'x', type: 'button', title: `Remove ${name}`, 'aria-label': `Remove ${name}`, onclick: () => { N[key].splice(i, 1); renderNextYear(); } }, icon('x')))) : h('span', { class: 'muted' }, 'Nothing here')),
      h('div', { class: 'task-add' }, input, h('button', { class: 'btn small ghost', type: 'button', onclick: add }, icon('plus'), ' Add')));
  };
  const yearInput = h('input', { type: 'number', min: '2000', max: '2100', step: '1', value: N.year, id: 'nextYearNum', style: 'max-width:120px', oninput: e => { N.year = Number(e.target.value); } });
  fill(box, h('h2', null, `Create the ${N.year} file`),
    h('p', { class: 'sub' }, N.from ? `Started from your ${N.from} tasks. Remove what you no longer do and add anything new.` : 'You have no uploaded year yet, so add your own tasks.'),
    h('label', null, 'Year ', yearInput),
    list('dos', 'Daily Dos', 'e.g. Read 20 pages'), list('habits', 'Habits', 'e.g. No sugar'), list('products', 'Products', 'e.g. Shampoo'),
    h('div', { class: 'row-actions' },
      h('button', { class: 'btn primary', id: 'nextYearGo', onclick: () => createNextYear(true) }, icon('upload'), ' Create and upload'),
      h('button', { class: 'btn ghost', onclick: () => createNextYear(false) }, icon('download'), ' Download only'),
      h('button', { class: 'btn ghost', onclick: () => { S.nextYear = null; renderNextYear(); } }, 'Cancel')),
    h('p', { class: 'sub', id: 'nextYearStatus' }));
}

async function startNextYear() {
  const btn = $('#startNextYear'), st = $('#nextYearStatus');
  btn.disabled = true; st.className = 'sub'; st.textContent = 'Reading your latest year…';
  try {
    const years = (await Account.listYears(S.user.uid)).map(r => r.year);
    const latest = years.length ? Math.max(...years) : null;
    let d = null;
    if (latest) d = latest === S.year && S.viewUid === S.user.uid && S.data ? S.data : await api('read', { year: latest, asUid: undefined });
    const names = k => (d?.sheets?.[k]?.items || []).map(i => i.name);
    S.nextYear = {
      year: latest ? latest + 1 : new Date().getFullYear(), from: latest,
      dos: names('dos'), habits: names('habits'), products: names('products'),
      profile: d?.profile || null, slots: Math.max(d?.sheets?.buy?.slots || 0, 5), period: !hidesPeriod()
    };
    renderNextYear();
  } catch (err) { st.className = 'sub err'; st.textContent = err.message; btn.disabled = false; }
}

async function createNextYear(upload) {
  const N = S.nextYear, st = $('#nextYearStatus'), go = $('#nextYearGo');
  const problem = m => { st.className = 'sub err'; st.textContent = m; };
  st.className = 'sub';
  if (!Number.isInteger(N.year) || N.year < 2000 || N.year > 2100) return problem('Enter a year between 2000 and 2100.');
  if (!N.dos.length && !N.habits.length && !N.products.length) return problem('Add at least one task first.');
  if (upload && !confirmDiscard()) return;
  go.disabled = true; st.textContent = 'Building the file…';
  try {
    if (upload && (await Account.listYears(S.user.uid)).some(r => r.year === N.year)) return problem(`${N.year} has already been uploaded and cannot be replaced.`);
    const X = await loadXlsx();
    const wb = buildYearWorkbook(X, N);
    if (!upload) { X.writeFile(wb, `${N.year}.xlsx`); st.textContent = `${N.year}.xlsx downloaded.`; return; }
    st.textContent = 'Uploading and converting to Google Sheets — this can take up to a minute…';
    S.demo = false;
    await api('upload', { year: N.year, data: X.write(wb, { bookType: 'xlsx', type: 'base64' }) });
    const year = N.year;
    S.nextYear = null; renderNextYear();
    toast(`${year} created and uploaded`);
    S.viewUid = S.user.uid; fillUserSelect();
    await refreshYears(year);
    await loadSheet();
    switchTab('log');
  } catch (err) { problem(err.message); }
  finally { go.disabled = false; }
}

async function doUpload(e) {
  e.preventDefault();
  const st = $('#uploadStatus'), btn = $('#uploadBtn');
  const year = Number($('#uploadYear').value), file = $('#uploadFile').files[0];
  const problem = m => { st.textContent = m; st.className = 'sub err'; };
  st.className = 'sub';
  if (!file) return problem('Choose an Excel file.');
  if (!/\.xlsx$/i.test(file.name)) return problem('Please choose an .xlsx file.');
  if (file.size > 10 * 1024 * 1024) return problem('That file is larger than 10 MB.');
  if (!confirmDiscard()) return;
  btn.disabled = true; st.textContent = 'Checking…';
  try {
    if ((await Account.listYears(S.user.uid)).some(r => r.year === year)) return problem(`${year} has already been uploaded and cannot be replaced.`);
    st.textContent = 'Uploading and converting to Google Sheets — this can take up to a minute…';
    S.demo = false;
    await api('upload', { year, data: await fileToBase64(file) });
    e.target.reset(); st.textContent = '';
    toast(`${year} uploaded`);
    S.viewUid = S.user.uid; fillUserSelect();
    await refreshYears(year);
    await loadSheet();
    switchTab('log');
  } catch (err) { problem(err.message); }
  finally { btn.disabled = false; }
}

async function doAdminUpload(e) {
  e.preventDefault();
  const st = $('#adminUploadStatus'), btn = $('#adminUploadBtn');
  const uid = $('#adminUploadUser').value, year = Number($('#adminUploadYear').value), file = $('#adminUploadFile').files[0];
  const member = S.members.find(m => m.uid === uid);
  const problem = m => { st.textContent = m; st.className = 'sub err'; };
  st.className = 'sub';
  if (!member) return problem('Choose a person.');
  if (!file) return problem('Choose an Excel file.');
  if (!/\.xlsx$/i.test(file.name)) return problem('Please choose an .xlsx file.');
  if (file.size > 10 * 1024 * 1024) return problem('That file is larger than 10 MB.');
  btn.disabled = true; st.textContent = 'Checking…';
  try {
    // no client-side duplicate check: the server knows whether the Drive file still exists
    st.textContent = 'Uploading and converting to Google Sheets — this can take up to a minute…';
    const res = await api('upload', { year, asUid: uid, data: await fileToBase64(file) });
    e.target.reset(); st.textContent = '';
    toast(res?.noticeError ? `${year} uploaded, but ${member.userName} will not get a notice: ${res.noticeError}` : `${year} uploaded for ${member.userName}`, !!res?.noticeError);
    renderAdmin();
  } catch (err) { problem(err.message); }
  finally { btn.disabled = false; }
}

/** In-app confirm dialog (instead of the browser's). Resolves true on OK, false on Cancel / Esc / backdrop click. */
function askConfirm(title, message, okLabel = 'OK') {
  return new Promise(resolve => {
    const done = v => { overlay.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = e => { if (e.key === 'Escape') done(false); };
    const ok = h('button', { class: 'btn primary', onclick: () => done(true) }, okLabel);
    const overlay = h('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === overlay) done(false); } },
      h('div', { class: 'card notice-modal' },
        h('div', { class: 'notice-ico warn' }, icon('trash')),
        h('h2', null, title),
        h('p', null, message),
        h('div', { class: 'notice-actions' }, h('button', { class: 'btn ghost', onclick: () => done(false) }, 'Cancel'), ok)));
    document.addEventListener('keydown', onKey);
    document.body.append(overlay);
    ok.focus();
  });
}

async function removeYear(member, year) {
  if (!await askConfirm(`Remove ${year}?`, `${member.userName}'s ${year} file will be unlinked. You can then upload ${year} again, and the new file replaces the old one in Drive.`, 'Remove')) return;
  try {
    await Account.removeLink(member.uid, year);
    toast('Removed');
    if (S.viewUid === member.uid) { await refreshYears(); if (S.year) await loadSheet(); else clearSheet(); }
    renderAdmin();
  } catch (err) { toast(err.message, true); }
}

async function removeMember(member, years) {
  if (!await askConfirm(`Remove ${member.userName}?`, `This clears ${member.userName}'s row, year links, username and invite. Their Google Drive files are not touched. They need a new invite to join again.`, 'Remove')) return;
  try { await Account.removeMember(member, years); toast('Removed'); renderAdmin(); }
  catch (err) { toast(err.message, true); }
}

/* =========================================================
 * NOTIFICATIONS — admin sends a pop up message; each person sees it once, first thing on login
 * ======================================================= */
const NOTIFY_ICONS = ['bell', 'speakerphone', 'heart', 'star', 'gift', 'trophy', 'flame', 'confetti', 'calendar-event', 'alert-triangle', 'thumb-up', 'mood-smile', 'bulb', 'cake', 'rocket', 'message-circle'];
const safeNotifyIcon = n => (NOTIFY_ICONS.includes(n) ? n : 'bell');
const NF = { icon: 'bell', recipients: [], selected: new Set() };   // recipients: [{ email, name, invited }]

function buildNotifyIcons() {
  const box = $('#notifyIcons');
  fill(box, ...NOTIFY_ICONS.map(n => h('button', { type: 'button', role: 'radio', 'aria-checked': String(n === NF.icon), 'aria-label': n.replace(/-/g, ' '), title: n.replace(/-/g, ' '),
    onclick: () => { NF.icon = n; $$('#notifyIcons button').forEach(b => b.setAttribute('aria-checked', String(b === box.children[NOTIFY_ICONS.indexOf(n)]))); } }, icon(n))));
}

function fillNotifyPeople(members, invites) {
  const joined = new Set(members.map(m => m.email));
  NF.recipients = [
    ...members.filter(m => m.role !== 'admin' && !m.deleted).map(m => ({ email: m.email, name: m.userName, invited: false })),
    ...invites.filter(i => !joined.has(i.email)).map(i => ({ email: i.email, name: i.email, invited: true }))];
  const all = new Set(NF.recipients.map(r => r.email));
  NF.selected = new Set([...NF.selected].filter(e => all.has(e)));
  const sync = () => {
    $('#notifyAll').checked = NF.recipients.length > 0 && NF.selected.size === NF.recipients.length;
    $('#notifyPicked').textContent = `${NF.selected.size} selected`;
    $$('#notifyPeople .person').forEach(l => l.classList.toggle('on', l.querySelector('input').checked));
  };
  fill($('#notifyPeople'), ...(NF.recipients.length ? NF.recipients.map(r => {
    const cb = h('input', { type: 'checkbox', checked: NF.selected.has(r.email), onchange: () => { cb.checked ? NF.selected.add(r.email) : NF.selected.delete(r.email); sync(); } });
    return h('label', { class: 'person' }, cb, h('span', { class: 'person-txt' }, h('b', null, r.name), r.invited ? h('span', { class: 'muted' }, 'Invited, not registered yet') : null));
  }) : [h('p', { class: 'sub' }, 'No one to send to yet.')]));
  sync();
}

/* ----- when: now · once later · several times a day ----- */
const REMIND_PRESET = ['10:00', '14:00', '18:00', '22:00'];
const NFW = { mode: 'now', times: null };
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm12 = t => { const [hh, mm] = t.split(':').map(Number); return `${hh % 12 || 12}${mm ? ':' + pad(mm) : ''} ${hh < 12 ? 'AM' : 'PM'}`; };
function remindTimes() {
  if (!NFW.times) { try { NFW.times = JSON.parse(localStorage.getItem('lt.remindTimes')) || null; } catch { NFW.times = null; } }
  if (!Array.isArray(NFW.times) || !NFW.times.length) NFW.times = REMIND_PRESET.slice();
  return NFW.times;
}
function keepTimes() { try { localStorage.setItem('lt.remindTimes', JSON.stringify(NFW.times)); } catch { /* fine */ } }
function setNotifyMode(mode) {
  NFW.mode = mode;
  $$('#notifyMode button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('#notifyOnce').hidden = mode !== 'once';
  $('#notifyMulti').hidden = mode !== 'multi';
  if (mode === 'multi') { if (!$('#notifyMultiDate').value) $('#notifyMultiDate').value = localDay(); renderNotifyTimes(); }
  setWhenHint();
}
function renderNotifyTimes() {
  const times = remindTimes();
  fill($('#notifyTimes'), ...times.map((t, i) => {
    const inp = h('input', { type: 'time', value: t, 'aria-label': `Time ${i + 1}`, onchange: e => { if (e.target.value) { times[i] = e.target.value; times.sort(); keepTimes(); renderNotifyTimes(); } } });
    return h('div', { class: 'notify-time' }, inp,
      times.length > 1 ? h('button', { type: 'button', class: 'x', 'aria-label': `Remove ${hm12(t)}`, onclick: () => { times.splice(i, 1); keepTimes(); renderNotifyTimes(); } }, icon('x')) : null);
  }));
  setWhenHint();
}
/** The Date list for "several times a day" on the chosen date; times already past are left out. */
function multiDates() {
  const day = $('#notifyMultiDate').value || localDay(), [y, mo, d] = day.split('-').map(Number), now = Date.now();
  const all = [...new Set(remindTimes())].sort().map(t => { const [hh, mm] = t.split(':').map(Number); return new Date(y, mo - 1, d, hh, mm); });
  return { all, future: all.filter(x => x.getTime() > now), day };
}
function setWhenHint() {
  const hint = $('#notifyWhenHint');
  if (NFW.mode === 'now') { hint.textContent = 'Each person sees it when they next open the app (or straight away if online), and on their phone if notifications are on.'; return; }
  if (NFW.mode === 'multi') {
    const { all, future, day } = multiDates();
    const when = day === localDay() ? 'today' : fmt(day);
    hint.textContent = !future.length ? `All these times have passed ${when}. Pick another date.`
      : `${plural(future.length, 'reminder')} ${when}: ${future.map(x => hm12(`${pad(x.getHours())}:${pad(x.getMinutes())}`)).join(' · ')}${all.length > future.length ? ` (${all.length - future.length} already passed, skipped)` : ''}. Phones get each within 5 minutes of its time.`;
    return;
  }
  const d = $('#notifyDate').value, t = $('#notifyTime').value;
  hint.textContent = d && t ? 'Shown at that date and time (your local time), or at their next login after it.'
    : d ? 'No time chosen, so it is shown at 9:00 AM on that date.'
    : t ? 'No date chosen, so it is shown today at that time.'
    : 'Pick a date and/or a time.';
}

async function doNotify(e) {
  e.preventDefault();
  const st = $('#notifyStatus'), btn = $('#notifyBtn'), text = $('#notifyText').value.trim();
  const problem = m => { st.textContent = m; st.className = 'sub err'; };
  st.className = 'sub';
  if (!text) return problem('Type a message.');
  if (!NF.selected.size) return problem('Choose at least one person.');
  const n = NF.selected.size, people = `${n} ${n === 1 ? 'person' : 'people'}`;
  let when = null;   // null = now
  if (NFW.mode === 'once') {
    const dStr = $('#notifyDate').value, tStr = $('#notifyTime').value;
    if (!dStr && !tStr) return problem('Pick a date and/or a time, or choose Now.');
    const now = new Date(), [y, mo, d] = dStr ? dStr.split('-').map(Number) : [now.getFullYear(), now.getMonth() + 1, now.getDate()];
    const [hh, mm] = tStr ? tStr.split(':').map(Number) : [9, 0];   // a date alone means 9:00 AM
    when = new Date(y, mo - 1, d, hh, mm);
    if (when <= now) return problem(dStr ? 'That date and time has already passed.' : 'That time has already passed today. Pick a date.');
  } else if (NFW.mode === 'multi') {
    when = multiDates().future;
    if (!when.length) return problem('All these times have passed. Pick another date.');
  }
  btn.disabled = true; st.textContent = 'Sending…';
  try {
    const group = NFW.mode === 'multi' ? 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : '';
    const ids = await Account.sendMessage([...NF.selected], text, NF.icon, S.user.userName, when, group);
    $('#notifyDate').value = ''; $('#notifyTime').value = '';
    $('#notifyText').value = ''; $('#notifyCount').textContent = '0 / 300'; st.textContent = '';
    if (Array.isArray(when)) toast(`${plural(when.length, 'reminder')} scheduled for ${people}: ${when.map(x => x.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })).join(' · ')}`);
    else if (when) toast(`Scheduled for ${people}: ${when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`);
    else {
      // always ask the script: it knows which phones have notifications on, the browser's config does not matter here
      let phones = '';
      try { const r = await api('push', { ids }); phones = r.phones ? ` · ${plural(r.phones, 'phone')} notified` : ' · no phones have notifications on'; }
      catch (err) { toast(`Sent to ${people}, but the phone notification failed: ${err.message}`, true); }
      if (!phones) { /* toast already shown */ } else toast(`Sent to ${people}${phones}`);
    }
    setWhenHint();
    if (Array.isArray(when)) RM.day = multiDates().day; else if (when) RM.day = localDay(when);
    renderReminders(true);
  } catch (err) { problem(err.message); }
  finally { btn.disabled = false; }
}

/* ----- schedule & status: what goes out on a day, what went out, who opened it ----- */
const RM = { day: null, list: [], editing: null };
function remindName(email) { return NF.recipients.find(r => r.email === email)?.name || (S.members || []).find(m => m.email === email)?.userName || email; }
async function renderReminders(reload) {
  const box = $('#remindList');
  if (!box) return;
  RM.day ||= localDay();
  $('#remindDay').textContent = RM.day === localDay() ? 'Today' : fmt(RM.day, { weekday: 'short', day: 'numeric', month: 'short' });
  if (reload !== false) {
    if (!RM.list.length) fill(box, h('p', { class: 'sub' }, 'Loading…'));
    try {
      const [y, mo, d] = RM.day.split('-').map(Number);
      RM.list = await Account.listMessagesOn(new Date(y, mo - 1, d), new Date(y, mo - 1, d + 1));
    } catch (err) { return fill(box, h('p', { class: 'sub err' }, `${err.message} (publish the latest Firestore rules: README step 2).`)); }
  }
  const now = Date.now(), at = m => (m.deliverAt || m.createdAt)?.toMillis?.() ?? now;
  // one block per send: same group, or (older sends) same text and time
  const groups = new Map();
  for (const m of RM.list) {
    const key = m.group || `t:${m.text}|${at(m)}`;
    if (!groups.has(key)) groups.set(key, { key, text: m.text, icon: m.icon, msgs: [] });
    groups.get(key).msgs.push(m);
  }
  const blocks = [...groups.values()].sort((a, b) => Math.min(...a.msgs.map(at)) - Math.min(...b.msgs.map(at)));
  if (!blocks.length) return fill(box, h('div', { class: 'remind-empty' }, icon('calendar-off'), h('p', { class: 'sub' }, 'Nothing scheduled or sent on this day.')));
  const sentN = RM.list.filter(m => at(m) <= now).length, openN = RM.list.filter(m => m.seenAt).length;
  fill(box,
    h('div', { class: 'remind-sum' }, h('span', null, h('b', null, String(RM.list.length)), ' total'), h('span', null, h('b', null, String(sentN)), ' gone out'),
      h('span', null, h('b', null, String(RM.list.length - sentN)), ' waiting'), h('span', null, h('b', null, String(openN)), ' opened')),
    ...blocks.map(g => remindBlock(g, at, now)));
}
function remindBlock(g, at, now) {
  const slots = new Map();
  g.msgs.forEach(m => { const t = at(m); if (!slots.has(t)) slots.set(t, []); slots.get(t).push(m); });
  const times = [...slots.keys()].sort((a, b) => a - b);
  const pending = g.msgs.filter(m => at(m) > now);
  const editing = RM.editing === g.key;
  const tLabel = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const head = h('div', { class: 'remind-block-head' },
    h('span', { class: 'notice-ico small' }, icon(safeNotifyIcon(g.icon))),
    h('p', { class: 'remind-text' }, g.text),
    pending.length && !editing ? h('div', { class: 'remind-actions' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Edit', title: 'Edit what has not gone out yet', onclick: () => { RM.editing = g.key; renderReminders(false); } }, icon('pencil')),
      h('button', { class: 'icon-btn danger-text', type: 'button', 'aria-label': 'Cancel', title: 'Cancel what has not gone out yet', onclick: () => cancelReminders(pending, `Cancel ${plural(pending.length, 'message')} that ${pending.length === 1 ? 'has' : 'have'} not gone out yet?`) }, icon('trash'))) : null);
  if (editing) return h('div', { class: 'remind-block editing' }, head, remindEditor(g, slots, times, at, now));
  return h('div', { class: 'remind-block' }, head,
    h('div', { class: 'remind-slots' }, times.map(t => {
      const ms = slots.get(t), out = t <= now, opened = ms.filter(m => m.seenAt).length;
      return h('div', { class: 'remind-slot' + (out ? ' out' : '') },
        h('div', { class: 'remind-slot-time' }, h('b', null, tLabel(t)),
          h('span', { class: 'pill ' + (out ? (opened === ms.length ? 'teal' : '') : 'warn') }, out ? `${opened}/${ms.length} opened` : 'waiting'),
          !out ? h('button', { class: 'x', type: 'button', 'aria-label': `Cancel ${tLabel(t)}`, title: 'Cancel this time', onclick: () => cancelReminders(ms, `Cancel the ${tLabel(t)} message?`) }, icon('x')) : null),
        h('div', { class: 'remind-people' }, ms.map(m => h('span', { class: 'remind-person ' + (m.seenAt ? 'seen' : out ? 'sent' : 'wait'),
          title: m.seenAt ? `Opened ${m.seenAt.toDate().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : out ? (m.pushed ? 'Gone out, also to the phone · not opened yet' : 'Gone out · not opened yet') : 'Waiting for its time' },
          icon(m.seenAt ? 'checks' : out ? 'check' : 'clock'), ' ', remindName(m.email),
          m.seenAt ? h('span', { class: 'muted' }, ' ' + m.seenAt.toDate().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : null))));
    })));
}
function remindEditor(g, slots, times, at, now) {
  const text = h('textarea', { rows: '3', maxlength: '300' }); text.value = g.text;
  const timeInputs = times.filter(t => t > now).map(t => { const d = new Date(t); return { t, inp: h('input', { type: 'time', value: `${pad(d.getHours())}:${pad(d.getMinutes())}`, 'aria-label': 'Time' }) }; });
  const save = async () => {
    const v = text.value.trim();
    if (!v) return toast('Type a message.', true);
    const changes = [];
    for (const { t, inp } of timeInputs) {
      const d = new Date(t), [hh, mm] = (inp.value || '').split(':').map(Number);
      if (!inp.value) return toast('Fill in every time.', true);
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm);
      if (next.getTime() <= Date.now()) return toast(`${inp.value} has already passed.`, true);
      slots.get(t).forEach(m => changes.push({ id: m.id, text: v, icon: m.icon || 'bell', deliverAt: next }));
    }
    try { await Account.updateMessages(changes); RM.editing = null; toast('Updated'); renderReminders(true); }
    catch (err) { toast(err.message, true); }
  };
  return h('div', { class: 'remind-editor' },
    h('label', null, 'Message', text),
    h('div', { class: 'field-label' }, 'Times not gone out yet'),
    h('div', { class: 'notify-times' }, timeInputs.map(x => h('div', { class: 'notify-time' }, x.inp))),
    h('p', { class: 'sub' }, 'Times that have already gone out stay as they are.'),
    h('div', { class: 'row-actions' }, h('span', { class: 'spacer' }),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { RM.editing = null; renderReminders(false); } }, 'Close'),
      h('button', { class: 'btn small primary', type: 'button', onclick: save }, 'Save')));
}
async function cancelReminders(msgs, question) {
  if (!await askConfirm('Cancel?', question, 'Cancel them')) return;
  try { await Account.cancelMessages(msgs.map(m => m.id)); toast('Cancelled'); renderReminders(true); }
  catch (err) { toast(err.message, true); }
}

/** Starts listening for admin messages; resolves once the first batch has been shown and dismissed.
 *  Later messages pop up as they arrive. Each is deleted when the person taps Got it. */
function watchMessages() {
  stopWatchingMessages();
  const shown = new Set(), queue = [];
  let open = false, first = true, resolveFirst;
  const firstDone = new Promise(r => { resolveFirst = r; });
  const next = () => {
    const m = queue.shift();
    if (!m) { open = false; if (first) { first = false; resolveFirst(); } return; }
    open = true;
    const close = () => { overlay.remove(); Account.deleteMessage(m.id); next(); };
    const overlay = h('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'card notice-modal' },
        h('div', { class: 'notice-ico' }, icon(safeNotifyIcon(m.icon))),
        h('h2', null, `Message from ${m.by || 'admin'}`),
        h('p', { class: 'notice-text' }, m.text),
        h('div', { class: 'notice-actions' }, h('button', { class: 'btn primary', onclick: close }, 'Got it'))));
    document.body.append(overlay);
  };
  // a scheduled message stays unseen until its time; while the app is open a timer brings it up on time
  let latest = [], timer = null;
  const due = m => !m.deliverAt || m.deliverAt.toMillis() <= Date.now();
  const process = () => {
    clearTimeout(timer);
    latest.filter(m => due(m) && !shown.has(m.id)).forEach(m => { shown.add(m.id); queue.push(m); });
    const waits = latest.filter(m => !due(m)).map(m => m.deliverAt.toMillis() - Date.now());
    if (waits.length) timer = setTimeout(process, Math.min(Math.max(Math.min(...waits), 1000), 2147483647));
    S.msgTimer = timer;
    if (!open) next();
  };
  S.msgUnsub = Account.watchMessages(S.user.email, list => { latest = list.filter(m => !m.seenAt); process(); });
  if (typeof Health !== 'undefined' && S.user.role !== 'admin') Health.watch();   // own medicine reminders
  return firstDone;
}
function stopWatchingMessages() {
  if (S.msgUnsub) { S.msgUnsub(); S.msgUnsub = null; }
  if (typeof Health !== 'undefined') Health.stop();
  clearTimeout(S.msgTimer);
}

async function renderAdmin() {
  const memberBox = $('#memberList'), inviteBox = $('#inviteList');
  try {
    const [members, invites, pushOn] = await Promise.all([Account.listMembers(), Account.listInvites(), Account.pushUids()]);
    const years = await Promise.all(members.map(m => Account.listYears(m.uid)));
    S.members = members.filter(m => !m.deleted);   // deleted people are only listed below, never offered as a view
    S.memberYears = Object.fromEntries(members.map((m, i) => [m.uid, years[i]]));
    fillUserSelect();
    const upSel = $('#adminUploadUser'), prev = upSel.value;
    fill(upSel, ...S.members.filter(m => m.role !== 'admin').map(m => h('option', { value: m.uid }, m.userName)));
    if (prev) upSel.value = prev;
    const driveHref = l => (/^https:\/\/docs\.google\.com\//.test(l) ? l : null);
    fill(memberBox, ...members.map((m, i) => h('div', { class: 'row member' },
      h('div', { class: 'who' }, h('b', null, m.userName), m.role === 'admin' ? h('span', { class: 'pill' }, 'admin') : null, m.deleted ? h('span', { class: 'pill bad' }, 'Deleted') : null,
        pushOn.has(m.uid) ? h('span', { class: 'pill teal', title: 'Has phone notifications on' }, icon('bell'), 'phone') : null, h('div', { class: 'muted' }, m.email)),
      h('div', { class: 'years' }, m.role === 'admin' ? null : years[i].length
        ? years[i].map(r => h('span', { class: 'year-tag' }, r.year,
          driveHref(r.driveLink) ? h('a', { href: driveHref(r.driveLink), target: '_blank', rel: 'noopener', title: 'Open in Google Drive', 'aria-label': `Open ${r.year} in Google Drive` }, icon('external-link')) : null,
          h('button', { class: 'x', title: 'Remove this year so it can be uploaded again', 'aria-label': `Remove ${r.year}`, onclick: () => removeYear(m, r.year) }, icon('x'))))
        : h('span', { class: 'muted' }, 'No files yet')),
      m.deleted
        ? h('button', { class: 'btn small', onclick: () => removeMember(m, years[i]) }, icon('trash'), 'Remove')
        : null)));
    fillNotifyPeople(members, invites);
    renderReminders(true);
    Account.pruneMessages();
    fill(inviteBox, ...invites.map(inv => {
      const joined = members.some(m => m.email === inv.email);
      return h('div', { class: 'row' }, h('span', null, inv.email), h('span', { class: 'muted' }, joined ? 'registered' : 'waiting'),
        joined ? null : h('button', { class: 'btn small ghost', onclick: async () => { try { await Account.removeInvite(inv.email); renderAdmin(); } catch (err) { toast(err.message, true); } } }, 'Remove'));
    }));
  } catch (err) { fill(memberBox, h('p', { class: 'sub err' }, err.message)); }
}

/* =========================================================
 * TASKS — add Daily Dos / Habits mid-year, set duration / priority / period
 * ======================================================= */
const PRIORITIES = [[1, 'High'], [2, 'Medium'], [3, 'Low']];
const DEFAULT_MIN = { dos: 30, habits: 10 };
const KIND_LABEL = { dos: 'Daily Do', habits: 'Habit' };

/** Every day / Weekdays / Weekends / pick days. Returns { el, get() } where get() is the saved Days value or null if invalid. */
function daysPicker(value = '') {
  const mode = h('select', { 'aria-label': 'Days' },
    [['', 'Every day'], ['Weekdays', 'Weekdays (Mon–Fri)'], ['Weekends', 'Weekends (Sat–Sun)'], ['Custom', 'Pick days…']].map(([v, l]) => h('option', { value: v }, l)));
  const custom = value && value !== 'Weekdays' && value !== 'Weekends';
  mode.value = custom ? 'Custom' : value;
  const picked = new Set(custom ? value.split(',') : []);
  const chips = h('div', { class: 'chips day-chips', role: 'group', 'aria-label': 'Pick days', hidden: !custom },
    DOW_ORDER.map(d => { const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(picked.has(d)), onclick: () => { picked.has(d) ? picked.delete(d) : picked.add(d); b.setAttribute('aria-pressed', String(picked.has(d))); } }, d); return b; }));
  const hint = h('p', { class: 'sub days-hint' });
  const sync = () => {
    chips.hidden = mode.value !== 'Custom';
    hint.textContent = mode.value === 'Weekdays' ? 'Hidden on Saturdays, Sundays and days marked Leave or Holiday.'
      : mode.value === 'Weekends' ? 'Shows on Saturdays, Sundays and days marked Leave or Holiday.'
      : mode.value === 'Custom' ? 'Shows only on the days you pick.' : '';
  };
  mode.addEventListener('change', sync); sync();
  return {
    el: h('div', { class: 'days-picker' }, mode, chips, hint),
    get() {
      if (mode.value !== 'Custom') return mode.value;
      const list = DOW_ORDER.filter(d => picked.has(d));
      if (!list.length) return null;
      return list.length === 7 ? '' : list.join(',');
    }
  };
}

function renderTasks() {
  const body = $('#tasksBody');
  if (!S.data || S.groupMode) return fill(body, h('p', { class: 'sub' }, 'Open one person’s year to manage tasks.'));
  const ro = S.readOnly;
  const opt = (v, l, sel) => { const o = h('option', { value: String(v) }, l); if (String(sel) === String(v)) o.selected = true; return o; };

  // ----- add form -----
  const nameIn = h('input', { type: 'text', placeholder: 'e.g. Evening walk', required: true, maxlength: '80', disabled: ro });
  const kindSel = h('select', { disabled: ro }, ['dos', 'habits'].filter(k => S.idx[k]).map(k => opt(k, KIND_LABEL[k], 'dos')));
  const startIn = h('input', { type: 'date', min: S.idx.first, max: S.idx.last, value: clampDate(todayKey()), required: true, disabled: ro });
  const durIn = h('input', { type: 'number', min: '1', max: '720', step: '1', placeholder: `${DEFAULT_MIN.dos}`, inputmode: 'numeric', disabled: ro });
  const priSel = h('select', { disabled: ro }, PRIORITIES.map(([v, l]) => opt(v, l, 2)));
  const perSel = h('select', { disabled: ro }, GROUPS.map(([g]) => opt(g, g, 'Daytime')));
  const dayPick = daysPicker('');
  kindSel.addEventListener('change', () => { durIn.placeholder = String(DEFAULT_MIN[kindSel.value]); });
  const form = h('form', { class: 'card settings', onsubmit: e => {
    e.preventDefault();
    const name = nameIn.value.replace(/\s+/g, ' ').trim();
    if (!name) return;
    if (['dos', 'habits', 'products'].some(k => S.idx[k]?.items.some(n => norm(n) === norm(name)))) return toast('A Daily Do, Habit or Product with that name already exists.', true);
    if (!startIn.value || startIn.value < S.idx.first || startIn.value > S.idx.last) return toast(`Pick a start date inside ${S.idx.year}.`, true);
    const kind = kindSel.value, days = dayPick.get();
    if (days === null) return toast('Pick at least one day.', true);
    if (kind === 'dos') { const g = store.get('groups', {}); g[name] = perSel.value; store.set('groups', g); }
    sendQuick('saveTask', { name, kind, create: true, start: startIn.value, duration: durIn.value ? Number(durIn.value) : null, priority: Number(priSel.value), period: perSel.value, days });
    toast(`Added “${name}”. It shows from ${fmt(startIn.value)}.`);
    renderTasks();
  } },
    h('h2', null, 'Add a task'),
    h('p', { class: 'sub' }, 'It is added to your sheet and shows in tracking from its start date. Earlier days are left untouched.'),
    h('label', null, 'Name', nameIn),
    h('label', null, 'List', kindSel),
    h('label', null, 'Starts on', startIn),
    h('label', null, 'Takes (minutes, optional)', durIn),
    h('label', null, 'Priority', priSel),
    h('label', null, 'Best time of day', perSel),
    h('label', null, 'Days', dayPick.el),
    h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', disabled: ro }, icon('plus'), 'Add task')));

  // ----- existing tasks -----
  const today = todayKey();
  // every save sends the full settings, so nothing is lost between edits
  const send = (k, name, changes) => {
    const m = taskMeta(name) || {};
    const per = changes.period ?? groupOf(name);
    if (k === 'dos' && !changes.rename) { const g = store.get('groups', {}); g[name] = per; store.set('groups', g); }
    sendQuick('saveTask', { name, kind: k, create: false, start: m.start || '', end: m.end || '', duration: m.duration || null,
      priority: m.priority || 2, period: per, days: m.days || '', ...changes });
  };
  const exists = (n, except) => ['dos', 'habits', 'products'].some(k => S.idx[k]?.items.some(x => norm(x) === norm(n) && norm(x) !== norm(except)));
  const stoppedNow = name => { const e = taskMeta(name)?.end; return !!e && e <= today; };

  const rowFor = (k, name) => {
    const m = taskMeta(name) || {};
    const durI = h('input', { type: 'number', min: '1', max: '720', step: '1', value: m.duration || '', placeholder: String(DEFAULT_MIN[k]), 'aria-label': `Minutes for ${name}`, disabled: ro });
    const priS = h('select', { 'aria-label': `Priority for ${name}`, disabled: ro }, PRIORITIES.map(([v, l]) => opt(v, l, m.priority || 2)));
    const perS = h('select', { 'aria-label': `Time of day for ${name}`, disabled: ro }, GROUPS.map(([g]) => opt(g, g, groupOf(name))));
    const save = () => {
      if (durI.value && !(Number(durI.value) >= 1 && Number(durI.value) <= 720)) return toast('Minutes should be between 1 and 720.', true);
      send(k, name, { duration: durI.value ? Number(durI.value) : null, priority: Number(priS.value), period: perS.value });
    };
    [durI, priS, perS].forEach(el => el.addEventListener('change', save));

    // edit panel: name and start date
    const panel = h('div', { class: 'task-edit', hidden: true });
    const openEdit = () => {
      const nameI = h('input', { type: 'text', value: name, maxlength: '80', required: true, 'aria-label': 'Task name' });
      const startI = h('input', { type: 'date', min: S.idx.first, max: S.idx.last, value: m.start || '', 'aria-label': 'Starts on' });
      const dp = daysPicker(m.days || '');
      fill(panel,
        h('label', null, 'Name', nameI),
        h('label', null, 'Starts on (blank = whole year)', startI),
        h('label', null, 'Days', dp.el),
        h('p', { class: 'sub' }, 'Renaming keeps every past tick. Days before the start date, and days it is not scheduled, are hidden, not erased.'),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => { panel.hidden = true; } }, 'Cancel'),
          h('button', { class: 'btn primary small', type: 'button', onclick: () => {
            const nn = nameI.value.replace(/\s+/g, ' ').trim();
            if (!nn) return toast('Enter a name.', true);
            if (nn !== name && exists(nn, name)) return toast('A Daily Do, Habit or Product with that name already exists.', true);
            if (startI.value && m.end && startI.value >= m.end) return toast('The start date must be before the stop date.', true);
            const days = dp.get();
            if (days === null) return toast('Pick at least one day.', true);
            send(k, name, { start: startI.value || '', days, ...(nn !== name ? { rename: nn } : {}) });
            toast(nn !== name ? `Renamed to “${nn}”` : 'Saved');
            renderTasks();
          } }, icon('device-floppy'), ' Save')));
      panel.hidden = false;
    };
    const openStop = () => {
      const lo = m.start && m.start >= clampDate(today) ? addDays(m.start, 1) : clampDate(today);
      const endI = h('input', { type: 'date', min: addDays(m.start || S.idx.first, 1), max: S.idx.last, value: lo, 'aria-label': 'Stop from' });
      fill(panel,
        h('label', null, 'Stop showing it from', endI),
        h('p', { class: 'sub' }, `“${name}” is hidden from this day on. Past ticks stay in your sheet and Insights, and you can restore it any time.`),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => { panel.hidden = true; } }, 'Cancel'),
          h('button', { class: 'btn small danger', type: 'button', onclick: () => {
            if (!endI.value) return toast('Pick a date.', true);
            if (m.start && endI.value <= m.start) return toast('The stop date must be after the start date.', true);
            send(k, name, { end: endI.value });
            toast(`“${name}” stops from ${fmt(endI.value)}`);
            renderTasks();
          } }, icon('player-stop'), ' Stop')));
      panel.hidden = false;
    };
    return h('div', { class: 'task-row-wrap' },
      h('div', { class: 'task-row' },
        h('div', { class: 'task-name' }, icon(iconFor(name, k)), h('span', null, name),
          m.days ? h('span', { class: 'pill teal' }, daysLabel(m.days)) : null,
          m.start ? h('span', { class: 'pill' }, `from ${fmt(m.start)}`) : null,
          m.end ? h('span', { class: 'pill warn' }, `until ${fmt(addDays(m.end, -1))}`) : null),
        h('label', { class: 'task-f' }, h('span', null, 'Min'), durI), h('label', { class: 'task-f' }, h('span', null, 'Priority'), priS), h('label', { class: 'task-f' }, h('span', null, 'When'), perS),
        ro ? null : h('div', { class: 'task-acts' },
          h('button', { class: 'icon-btn', type: 'button', title: 'Edit name, start date or days', 'aria-label': `Edit ${name}`, onclick: openEdit }, icon('pencil')),
          h('button', { class: 'icon-btn', type: 'button', title: 'Stop this task', 'aria-label': `Stop ${name}`, onclick: openStop }, icon('player-stop')))),
      panel);
  };
  const stoppedRow = (k, name) => {
    const m = taskMeta(name) || {};
    return h('div', { class: 'task-row stopped' },
      h('div', { class: 'task-name' }, icon(iconFor(name, k)), h('span', null, name), h('span', { class: 'pill' }, KIND_LABEL[k])),
      h('span', { class: 'muted' }, `${m.start ? fmt(m.start) : 'Start of year'} – ${fmt(addDays(m.end, -1))}`),
      ro ? null : h('button', { class: 'btn small ghost', type: 'button', onclick: () => {
        send(k, name, { end: '' });
        toast(`“${name}” is back from today`);
        renderTasks();
      } }, icon('arrow-back-up'), ' Restore'));
  };
  const lists = ['dos', 'habits'].filter(k => S.idx[k]?.items.some(n => !stoppedNow(n))).map(k =>
    h('div', { class: 'card settings' }, h('h2', null, k === 'dos' ? 'Daily Dos' : 'Habits'),
      h('p', { class: 'sub' }, 'Minutes, priority and time of day are used by TimeGenerator. Tap ✏️ to rename it, change its start date or pick its days (weekdays, weekends…), ⏹ to stop it.'),
      h('div', { class: 'task-list' }, S.idx[k].items.filter(n => !stoppedNow(n)).map(n => rowFor(k, n)))));
  const stopped = ['dos', 'habits'].flatMap(k => (S.idx[k]?.items || []).filter(stoppedNow).map(n => stoppedRow(k, n)));
  if (stopped.length) lists.push(h('div', { class: 'card settings' }, h('h2', null, 'Stopped'),
    h('p', { class: 'sub' }, 'Hidden from their stop date. Their past ticks are still in your sheet and Insights.'),
    h('div', { class: 'task-list' }, stopped)));
  fill(body, h('div', { class: 'settings-grid' }, form), h('div', { class: 'settings-grid', style: 'margin-top:18px' }, lists));
}

/* =========================================================
 * TIMEGENERATOR — suggested times for tasks and water
 * ======================================================= */
const TG = { date: null, wake: '', sleep: '', skipDone: true, wakeEdited: false, sleepEdited: false };

/** median wake / bedtime over the last 14 logged days, with sensible fallbacks */
function typicalSleep() {
  const days = S.data.sleep?.days || {}, keys = Object.keys(days).sort().slice(-14);
  const med = a => a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null;
  const wake = med(keys.map(d => days[d].wake).filter(Boolean).map(clockMins));
  const bed = med(keys.map(d => days[d].sleep).filter(Boolean).map(clockMins).map(m => m < 720 ? m + 1440 : m));
  return { wake: wake ?? 390, sleep: (bed ?? 1380) % 1440 };
}

function planDay(date, wakeM, sleepM, skipDone) {
  if (sleepM <= wakeM) sleepM += 1440;   // bedtime after midnight
  const L = sleepM - wakeM;
  const wins = [['Morning', wakeM], ['Daytime', wakeM + L * .3], ['Evening', wakeM + L * .75]];
  const tasks = [];
  for (const k of ['dos', 'habits']) (S.idx[k]?.items || []).forEach((n, i) => {
    if (!taskStarted(n, date) || (skipDone && currentGrid(k, n, date))) return;
    const m = taskMeta(n);
    tasks.push({ name: n, kind: k, dur: m?.duration || DEFAULT_MIN[k], pri: m?.priority || 2, period: groupOf(n), order: i + (k === 'habits' ? 1000 : 0) });
  });
  const end = sleepM - 30;   // keep the last half hour free to wind down
  const placed = [], unplaced = [];
  let cursor = wakeM;
  for (const [per, from] of wins) {
    cursor = Math.max(cursor, Math.round(from / 5) * 5);
    for (const t of tasks.filter(x => x.period === per).sort((a, b) => a.pri - b.pri || a.order - b.order)) {
      if (cursor + t.dur > end) { unplaced.push(t); continue; }
      placed.push({ ...t, start: cursor, end: cursor + t.dur });
      cursor += t.dur + 5;
    }
  }
  return { placed, unplaced, sleepM };
}

/** even spacing from just after waking to two hours before bed */
function waterPlan(wakeM, sleepM) {
  const p = S.data.profile;
  if (!p?.waterGoal || !p?.tumbler) return null;
  if (sleepM <= wakeM) sleepM += 1440;
  const n = Math.ceil(p.waterGoal / p.tumbler), a = wakeM + 15, b = Math.max(a, sleepM - 120);
  let sum = 0;
  return Array.from({ length: n }, (_, i) => {
    const ml = Math.min(p.tumbler, p.waterGoal - i * p.tumbler);
    sum += ml;
    return { t: Math.round((n === 1 ? a : a + i * (b - a) / (n - 1)) / 5) * 5, ml, sum };
  });
}

function renderTimegen() {
  const body = $('#timegenBody');
  if (!S.data || S.groupMode) return fill(body, h('p', { class: 'sub' }, 'Open one person’s year to use TimeGenerator.'));
  if (!TG.date || TG.date < S.idx.first || TG.date > S.idx.last) TG.date = clampDate(todayKey());
  // Defaults: what was logged for the planned day, else the recent typical time.
  // Once the user edits a field by hand, their value is kept.
  const applyDefaults = () => {
    const ty = typicalSleep(), logged = S.data.sleep?.days?.[TG.date] || {};
    if (!TG.wakeEdited) TG.wake = logged.wake || clockText(ty.wake);
    if (!TG.sleepEdited) TG.sleep = logged.sleep || clockText(ty.sleep);
  };
  applyDefaults();
  const out = h('div');
  const dateIn = h('input', { type: 'date', min: S.idx.first, max: S.idx.last, value: TG.date });
  const wakeIn = h('input', { type: 'time', value: TG.wake }), sleepIn = h('input', { type: 'time', value: TG.sleep });
  wakeIn.addEventListener('input', () => { TG.wakeEdited = true; });
  sleepIn.addEventListener('input', () => { TG.sleepEdited = true; });
  dateIn.addEventListener('change', () => {
    if (!dateIn.value) return;
    TG.date = dateIn.value; applyDefaults();
    wakeIn.value = TG.wake; sleepIn.value = TG.sleep;
  });
  const skip = h('input', { type: 'checkbox', checked: TG.skipDone });
  const go = () => {
    if (!dateIn.value || !wakeIn.value || !sleepIn.value) return toast('Fill in the day, wake-up and sleep times.', true);
    Object.assign(TG, { date: dateIn.value, wake: wakeIn.value, sleep: sleepIn.value, skipDone: skip.checked });
    fill(out, buildPlan());
  };
  const form = h('form', { class: 'card settings', onsubmit: e => { e.preventDefault(); go(); } },
    h('h2', null, 'Plan a day'),
    h('p', { class: 'sub' }, 'Wake and sleep times start from your recent average. Change them for the day you are planning. A sleep time after midnight is fine.'),
    h('label', null, 'Day', dateIn),
    h('label', null, 'Wake up', wakeIn),
    h('label', null, 'Sleep', sleepIn),
    h('label', { class: 'check-row' }, skip, 'Skip tasks already ticked'),
    h('div', { class: 'row-actions' }, h('button', { class: 'btn primary' }, icon('clock-play'), 'Generate')));
  fill(body, form, out);
  go();
}

function buildPlan() {
  const wakeM = clockMins(TG.wake), sleepM = clockMins(TG.sleep);
  const P = planDay(TG.date, wakeM, sleepM, TG.skipDone);
  const water = waterPlan(wakeM, sleepM);
  const taskRows = P.placed.map(x => h('div', { class: 'tg-row' },
    h('span', { class: 'tg-time' }, `${clockText(x.start)} – ${clockText(x.end)}`),
    h('span', { class: 'tg-name' }, icon(iconFor(x.name, x.kind)), x.name),
    h('span', { class: 'pill' + (x.pri === 1 ? ' warn' : '') }, `${x.dur} min · ${PRIORITIES[x.pri - 1][1]}`)));
  const tasksCard = h('div', { class: 'card', style: 'margin-top:18px' },
    h('h2', null, `Tasks · ${fmt(TG.date, { weekday: 'long', day: 'numeric', month: 'short' })}`),
    h('p', { class: 'sub' }, `Awake ${clockText(wakeM)} to ${clockText(sleepM)}. Tasks follow their time of day, high priority first.`),
    taskRows.length ? h('div', { class: 'tg-list' }, taskRows) : h('p', { class: 'sub' }, 'No tasks left to schedule.'),
    P.unplaced.length ? h('p', { class: 'sub', style: 'margin-top:12px' }, `Not enough time before bed for: ${P.unplaced.map(x => x.name).join(', ')}. Shorten durations or move bedtime later.`) : null);
  const waterCard = h('div', { class: 'card', style: 'margin-top:18px' },
    h('h2', null, 'Water'),
    water ? [h('p', { class: 'sub' }, `${S.data.profile.waterGoal} ml in ${water.length} drinks of up to ${S.data.profile.tumbler} ml, spaced evenly. The last one is two hours before bed.`),
      h('div', { class: 'tg-list' }, water.map(w => h('div', { class: 'tg-row' },
        h('span', { class: 'tg-time' }, clockText(w.t)), h('span', { class: 'tg-name' }, icon('glass-full'), `${w.ml} ml`), h('span', { class: 'pill teal' }, `${w.sum} ml total`))))]
      : h('p', { class: 'sub' }, 'Set your water goal and tumbler size in Settings to get a water schedule.'));
  return [tasksCard, waterCard];
}

/* =========================================================
 * ASSISTANT — chat with the tracker data (Groq) and build reports
 * The agent loop and the data tools run here; Code.gs only proxies to Groq.
 * Tools return aggregates and short series, never free-text notes.
 * ======================================================= */
const AI_METRICS = ['dos', 'habits', 'sleep', 'weight', 'water', 'work', 'spending', 'money', 'health', 'food', 'period'];
const AI_NAME = { dos: 'Daily Dos', habits: 'Habits', sleep: 'Sleep', weight: 'Weight', water: 'Water', work: 'Work location', spending: 'Spending', money: 'Money', health: 'Health', food: 'Food', period: 'Period cycle' };
S.chat = { msgs: [], ui: [], reports: [], busy: false, paint: null };

const r1 = x => x === null || x === undefined || isNaN(x) ? null : Math.round(x * 10) / 10;
const pci = x => x === null || x === undefined || isNaN(x) ? null : Math.round(x * 100);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** validated [from, to] inside the tracked, already-elapsed days */
function aiWin(a) {
  const hi = todayKey() < S.idx.last ? todayKey() : S.idx.last;
  let from = DATE_RE.test(String(a?.from)) ? a.from : S.idx.first, to = DATE_RE.test(String(a?.to)) ? a.to : hi;
  if (from < S.idx.first) from = S.idx.first;
  if (to > hi) to = hi;
  if (from > to) throw new Error(`No tracked days in that range. Tracked days run ${S.idx.first} to ${hi}.`);
  return [from, to];
}

function summaryOf(metric, win) {
  const [a, b] = win;
  if (metric === 'dos' || metric === 'habits') {
    const g = analyzeGrid(metric, win);
    if (!g) return { available: false };
    const items = g.items.filter(i => i.rate !== null).sort((x, y) => y.rate - x.rate);
    const pick = i => ({ name: i.name, done_pct: pci(i.rate), longest_streak_days: i.longest });
    return { days_in_range: g.days.length, days_logged: g.logged.length, avg_completion_pct: pci(g.avg), best_items: items.slice(0, 5).map(pick), weakest_items: items.slice(-5).reverse().map(pick) };
  }
  if (metric === 'sleep') {
    const A = analyzeSleep(win);
    if (!A.n) return { nights: 0 };
    return { nights: A.n, avg_hours: r1(A.avg / 60), shortest_hours: r1(A.shortest.dur / 60), longest_hours: r1(A.longest.dur / 60), pct_nights_7_to_9h: pci(A.inRange),
      usual_bedtime: clockText(A.avgBed), usual_wake: clockText(A.avgWake), sleep_debt_hours_vs_8h: r1(A.debt / 60) };
  }
  if (metric === 'weight') {
    const W = analyzeWeight(win);
    if (!W || !W.n) return { readings: 0 };
    return { readings: W.n, first: { date: W.first[0], kg: W.first[1] }, latest: { date: W.latest[0], kg: W.latest[1] }, change_kg: r1(W.latest[1] - W.first[1]),
      min_kg: W.minP[1], max_kg: W.maxP[1], avg_kg: r1(W.avg), trend_kg_per_week: W.slope === null ? null : r1(W.slope * 7) };
  }
  if (metric === 'water') {
    const goal = S.data.profile?.waterGoal || null;
    const days = Object.entries(S.data.water?.days || {}).filter(([d]) => d >= a && d <= b);
    if (!days.length) return { days_logged: 0 };
    const tot = days.map(([, v]) => v.total);
    return { days_logged: days.length, avg_ml_per_day: Math.round(mean(tot)), goal_ml: goal, days_goal_met: goal ? tot.filter(t => t >= goal).length : null };
  }
  if (metric === 'work') {
    const A = analyzeWork(win);
    const side = c => ({ days: c.n, avg_list_completion_pct: pci(c.score), avg_sleep_hours: c.sleep === null ? null : r1(c.sleep / 60) });
    return { office_days: A.by.WFO.length, home_days: A.by.WFH.length, leave_days: A.by.Leave.length, holiday_days: A.by.Holiday.length,
      office_pct_of_working_days: pci(A.office), unlogged_weekdays: A.missing.length, office: side(A.cmpO), home: side(A.cmpH) };
  }
  if (metric === 'spending') {
    const SP = analyzeSpending(), yms = new Set(rangeDays(a, b).map(monthOf));
    const months = SP.months.filter(m => yms.has(monthKey(m.m)));
    const SBM = typeof Cats !== 'undefined' ? Cats.spendByMonth() : null;
    const byCat = {};
    if (SBM) months.forEach(m => Object.entries(SBM[m.m].cats).forEach(([c, v]) => { byCat[c] = (byCat[c] || 0) + v; }));
    return { months: months.map(m => ({ month: m.m, planned_inr: m.planned, bought_inr: m.boughtVal, items_bought: m.boughtCount, budget_inr: m.budget,
        ...(SBM ? { bought_by_category_inr: SBM[m.m].cats, items: SBM[m.m].items.map(i => `${i.product} (${i.category}) ${i.cost}`) } : {}) })),
      bought_by_category_inr: byCat,
      overdue_restock: SP.restock.filter(r => r.status === 'overdue').slice(0, 5).map(r => r.name) };
  }
  if (metric === 'food') {
    const fd = S.data.food?.days || {}, have = typeof Food !== 'undefined';
    const days = Object.keys(fd).filter(d => d >= a && d <= b && fd[d].length).sort();
    const t = have ? Food.targets(b <= todayKey() ? b : todayKey()) : {};
    const target = t.kcal ? { kcal: t.kcal, protein_g: t.protein, carbs_g: t.carbs, fat_g: t.fat, fixed_by_user: t.fixed, goal: S.data.diet?.goal || null } : null;
    if (!days.length) return { days_logged: 0, target, missing_for_target: t.missing?.length ? t.missing : undefined };
    const tot = days.map(d => have ? Food.sum(fd[d]) : { kcal: 0, protein: 0, carbs: 0, fat: 0 });
    const avg = k => r1(mean(tot.map(x => x[k])));
    const counts = {}, meals = {};
    days.forEach(d => fd[d].forEach(i => {
      const k = i.food.toLowerCase(); counts[k] = counts[k] || { food: i.food, times: 0, kcal: 0 }; counts[k].times++; counts[k].kcal += +i.kcal || 0;
      (meals[i.meal] ||= []).push(+i.kcal || 0);
    }));
    const today = fd[todayKey()] && todayKey() >= a && todayKey() <= b && have ? Food.sum(fd[todayKey()]) : null;
    return {
      days_logged: days.length, avg_per_logged_day: { kcal: Math.round(avg('kcal')), protein_g: avg('protein'), carbs_g: avg('carbs'), fat_g: avg('fat') }, target,
      days_within_10pct_of_target: target ? tot.filter(x => Math.abs(x.kcal - target.kcal) <= target.kcal * 0.1).length : null,
      days_over_target: target ? tot.filter(x => x.kcal > target.kcal * 1.1).length : null, days_under_target: target ? tot.filter(x => x.kcal < target.kcal * 0.9).length : null,
      days_protein_target_met: target ? tot.filter(x => x.protein >= target.protein_g * 0.9).length : null,
      avg_kcal_by_meal: Object.fromEntries(Object.entries(meals).map(([m, v]) => [m, Math.round(v.reduce((x, y) => x + y, 0) / days.length)])),
      most_logged_foods: Object.values(counts).sort((x, y) => y.times - x.times).slice(0, 8).map(c => ({ food: c.food, times: c.times, avg_kcal: Math.round(c.kcal / c.times) })),
      today: today ? { kcal: Math.round(today.kcal), protein_g: r1(today.protein), carbs_g: r1(today.carbs), fat_g: r1(today.fat), left_kcal: target ? Math.round(target.kcal - today.kcal) : null } : null,
      note: 'Calories are estimates the user logged or corrected.'
    };
  }
  if (metric === 'health') {
    if (typeof Health === 'undefined') return { available: false };
    return Health.summary(a, b);
  }
  if (metric === 'money') {
    if (typeof Money === 'undefined') return { available: false };
    return Money.summary(a, b);
  }
  if (metric === 'period') {
    if (!S.idx.period) return { available: false, reason: 'This tracker has no Period Tracker sheet.' };
    const P = analyzePeriod(), t = todayKey();
    if (!P.periods.length) return { available: true, periods_logged: 0 };
    const last = P.periods[P.periods.length - 1], now = cycleDayOn(P, t);
    return {
      periods_logged: P.periods.length, periods_in_range: P.periods.filter(x => x.start >= a && x.start <= b).map(x => ({ start: x.start, end: x.end, days: x.length })),
      last_period: { start: last.start, end: last.end, days: last.length },
      avg_cycle_days: P.avgCycle ? r1(P.avgCycle) : null, cycle_used_for_prediction_days: P.usedCycle, cycle_variation_days: P.variation, avg_period_days: P.avgLen ? r1(P.avgLen) : null,
      next_period_expected: P.next, expected_window: P.next ? [addDays(P.next, -P.spread), addDays(P.next, P.spread)] : null, following_periods: P.nextList.slice(1),
      late_by_days: P.late, today: now ? { cycle_day: now.day, phase: now.phase } : null,
      ovulation_estimate: P.ovulation, fertile_window_estimate: P.fertile, prediction_is_rough: P.estimated, flags: P.flags,
      note: 'Calendar estimates from logged days, not medical or contraceptive advice.'
    };
  }
  throw new Error('Unknown metric.');
}

/** daily [date, value] points for a metric */
function seriesPoints(metric, win) {
  const [a, b] = win;
  if (metric === 'sleep') return (analyzeSleep(win).nights || []).map(x => [x.date, r1(x.dur / 60)]);
  if (metric === 'weight') return (analyzeWeight(win)?.pts || []).map(p => [p[0], p[1]]);
  if (metric === 'water') return Object.entries(S.data.water?.days || {}).filter(([d]) => d >= a && d <= b).sort(([x], [y]) => x < y ? -1 : 1).map(([d, v]) => [d, v.total]);
  if (metric === 'dos' || metric === 'habits') { const g = analyzeGrid(metric, win); return g ? g.logged.map((d, i) => [d, pci(g.score[i])]) : []; }
  if (metric === 'food' && typeof Food !== 'undefined') { const fd = S.data.food?.days || {}; return Object.keys(fd).filter(d => d >= a && d <= b && fd[d].length).sort().map(d => [d, Math.round(Food.sum(fd[d]).kcal)]); }
  return [];
}
/** long series are averaged per week so the model and the charts stay small */
function bucket(pts) {
  if (pts.length <= 40) return pts;
  const m = new Map();
  pts.forEach(([d, v]) => { const k = mondayOf(d); (m.get(k) || m.set(k, []).get(k)).push(v); });
  return [...m].map(([k, vs]) => [k, r1(mean(vs))]);
}

function runTool(name, a) {
  a = a || {};
  if (name === 'list_tasks') {
    return ['dos', 'habits'].flatMap(k => (S.idx[k]?.items || []).map(n => { const m = taskMeta(n); return { name: n, list: k, starts: m?.start || null, minutes: m?.duration || null, priority: m?.priority || null, days: daysLabel(m?.days) }; })).slice(0, 80);
  }
  if (name === 'get_summary') {
    if (!AI_METRICS.includes(a.metric)) throw new Error('metric must be one of ' + AI_METRICS.join(', '));
    const win = aiWin(a);
    return { metric: a.metric, from: win[0], to: win[1], ...summaryOf(a.metric, win) };
  }
  if (name === 'get_series') {
    if (!AI_METRICS.includes(a.metric)) throw new Error('metric must be one of ' + AI_METRICS.join(', '));
    const win = aiWin(a);
    if (a.metric === 'work') {
      const A = analyzeWork(win);
      return { metric: 'work', from: win[0], to: win[1], months: A.months.map((m, i) => ({ month: m, ...A.perMonth[i] })) };
    }
    if (a.metric === 'spending' || a.metric === 'period' || a.metric === 'money' || a.metric === 'health') return { metric: a.metric, ...summaryOf(a.metric, win) };
    const raw = seriesPoints(a.metric, win), pts = bucket(raw);
    return { metric: a.metric, from: win[0], to: win[1], averaged_per_week: pts.length !== raw.length, points: pts.map(([date, value]) => ({ date, value })) };
  }
  if (name === 'get_report_data') {
    // period is only in a report when asked for by name
    const win = aiWin(a), ids = (Array.isArray(a.sections) && a.sections.length ? a.sections : AI_METRICS.filter(x => x !== 'period')).filter(x => AI_METRICS.includes(x));
    return { from: win[0], to: win[1], sections: Object.fromEntries(ids.map(id => [id, summaryOf(id, win)])) };
  }
  if (name === 'publish_report') {
    // a report is only built on request; otherwise the model must answer in the chat
    const asked = S.chat.msgs.some(m => m.role === 'user' && /report|document|docs?|pdf|download|export/i.test(m.content));
    if (!asked) throw new Error('The user did not ask for a report or document. Answer in the chat with a short summary instead.');
    const rep = buildReport(a);
    S.chat.reports.push(rep);
    S.chat.ui.push({ role: 'report', report: rep });
    return { ok: true, message: 'The report is now shown to the user with download buttons.' };
  }
  if (name === 'get_astrology') {
    if (typeof Astro === 'undefined' || !Astro) throw new Error('Astrology is not available.');
    return Astro.forAssistant(a);
  }
  throw new Error('Unknown tool ' + name);
}

const AI_TOOLS = (() => {
  const metric = { type: 'string', enum: AI_METRICS };
  const range = { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } };
  const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
  return [
    fn('get_summary', 'Aggregated statistics for one metric over a date range.', { metric, ...range }, ['metric', 'from', 'to']),
    fn('get_series', 'Day-by-day (or weekly average) values for one metric over a date range.', { metric, ...range }, ['metric', 'from', 'to']),
    fn('list_tasks', 'The Daily Dos and Habits the user tracks, with start date, minutes, priority and the days they apply to.', {}),
    fn('get_astrology', 'Vedic astrology for the user and their linked partner: birth charts (lagna, rasi, nakshatra, planets), the next Chandrashtamam, and day-by-day readings (rating, Moon cautions, Tara balam, tithi, Rahu kalam, advice, slow-planet background).',
      { from: { type: 'string', description: 'First day, YYYY-MM-DD (default today)' }, days: { type: 'integer', description: 'Number of days, 1 to 14 (default 1)' } }),
    fn('get_report_data', 'All statistics needed to write a report for a date range and chosen sections.', { ...range, sections: { type: 'array', items: metric } }, ['from', 'to', 'sections']),
    fn('publish_report', 'Show the finished report to the user. Call once, after get_report_data. Charts and figures are added automatically from the real data; you supply only the headings and narrative.',
      { title: { type: 'string' }, subtitle: { type: 'string' }, ...range,
        sections: { type: 'array', items: { type: 'object', properties: { id: metric, heading: { type: 'string' }, markdown: { type: 'string', description: 'Short narrative, bullets allowed with "- ", **bold** allowed.' } }, required: ['id', 'heading', 'markdown'] } } },
      ['title', 'from', 'to', 'sections'])
  ];
})();

/* ---------- report model, charts and exports ---------- */
const CH = { green: '#1B9E77', blue: '#3B8FD9', orange: '#E08A1E', grey: '#8A9A94', pink: '#D9548F' };

function chartSpec(metric, win) {
  const one = (type, label, color) => { const b = bucket(seriesPoints(metric, win)); return b.length >= 2 ? { type, labels: b.map(p => fmt(p[0])), datasets: [{ label, data: b.map(p => p[1]), color }] } : null; };
  if (metric === 'sleep') return one('bar', 'Hours slept', CH.blue);
  if (metric === 'weight') return one('line', 'Weight (kg)', CH.green);
  if (metric === 'water') return one('bar', 'Water (ml)', CH.blue);
  if (metric === 'food') return one('bar', 'Calories (kcal)', CH.orange);
  if (metric === 'dos') return one('line', 'Daily Dos done (%)', CH.green);
  if (metric === 'habits') return one('line', 'Habits done (%)', CH.green);
  if (metric === 'work') {
    const A = analyzeWork(win);
    if (!A.months.length || !Object.values(A.by).some(x => x.length)) return null;
    return { type: 'bar', stacked: true, labels: A.months.map(monthLabel), datasets: [['WFO', 'Office', CH.green], ['WFH', 'Home', CH.blue], ['Leave', 'Leave', CH.orange], ['Holiday', 'Holiday', CH.grey]].map(([k, l, c]) => ({ label: l, data: A.perMonth.map(m => m[k]), color: c })) };
  }
  if (metric === 'spending') {
    const months = summaryOf('spending', win).months.filter(m => m.planned_inr || m.bought_inr);
    return months.length ? { type: 'bar', labels: months.map(m => m.month.slice(0, 3)), datasets: [{ label: 'Planned (₹)', data: months.map(m => m.planned_inr), color: CH.grey }, { label: 'Bought (₹)', data: months.map(m => m.bought_inr), color: CH.green }] } : null;
  }
  return null;
}

/** renders a chart off-screen on a white-friendly palette and returns a PNG data URL */
function chartImage(spec) {
  if (!spec || !window.Chart) return '';
  const c = document.createElement('canvas');
  c.width = 720; c.height = 320;
  const ch = new Chart(c, {
    type: spec.type,
    data: { labels: spec.labels, datasets: spec.datasets.map(d => ({ label: d.label, data: d.data, backgroundColor: d.color, borderColor: d.color, borderWidth: spec.type === 'line' ? 2 : 0, pointRadius: 2, tension: .25, fill: false, borderRadius: spec.type === 'bar' ? 3 : 0 })) },
    options: { responsive: false, animation: false, devicePixelRatio: 2, plugins: { legend: { display: spec.datasets.length > 1, labels: { color: '#333' } } },
      scales: { x: { stacked: !!spec.stacked, ticks: { color: '#444', maxTicksLimit: 10 }, grid: { display: false } }, y: { stacked: !!spec.stacked, beginAtZero: spec.type === 'bar', ticks: { color: '#444' }, grid: { color: '#e5e5e5' } } } }
  });
  const url = c.toDataURL('image/png');
  ch.destroy();
  return url;
}

function tilesFor(metric, s) {
  const v = (x, suf = '') => x === null || x === undefined ? '—' : x + suf;
  if (metric === 'food') return s.days_logged ? [['Average', v(s.avg_per_logged_day.kcal, ' kcal')], ['Target', s.target ? s.target.kcal + ' kcal' : '—'], ['Protein', v(s.avg_per_logged_day.protein_g, ' g')], ['Days logged', s.days_logged]] : [];
  if (metric === 'health') return [['Sick days', String(s.sick_days)], ['Spells', String(s.spells.length)]];
  if (metric === 'money') return s.tracking_since ? [['Balance now', rupee(s.balance_now)], ['Income', rupee(s.period.income)], ['Spent', rupee(s.period.spent)], ['Saved', rupee(s.period.saved)]] : [];
  if (metric === 'period') return s.periods_logged ? [['Average cycle', v(s.avg_cycle_days, ' d')], ['Next expected', s.next_period_expected ? fmt(s.next_period_expected) : '—'], ['Average length', v(s.avg_period_days, ' d')]] : [];
  if (metric === 'dos' || metric === 'habits') return s.days_logged ? [['Average done', v(s.avg_completion_pct, '%')], ['Days logged', s.days_logged], ['Best', s.best_items?.[0]?.name || '—']] : [];
  if (metric === 'sleep') return s.nights ? [['Average', v(s.avg_hours, ' h')], ['Nights', s.nights], ['Usual bedtime', s.usual_bedtime], ['Usual wake-up', s.usual_wake], ['In 7–9 h', v(s.pct_nights_7_to_9h, '%')]] : [];
  if (metric === 'weight') return s.readings ? [['Latest', v(s.latest.kg, ' kg')], ['Change', v(s.change_kg, ' kg')], ['Average', v(s.avg_kg, ' kg')]] : [];
  if (metric === 'water') return s.days_logged ? [['Average', v(s.avg_ml_per_day, ' ml')], ['Goal met', s.goal_ml ? `${s.days_goal_met} of ${s.days_logged} days` : '—'], ['Daily goal', v(s.goal_ml, ' ml')]] : [];
  if (metric === 'work') return [['Office days', s.office_days], ['Home days', s.home_days], ['Leave', s.leave_days], ['In office', v(s.office_pct_of_working_days, '%')]];
  if (metric === 'spending') { const sum = k => s.months.reduce((t, m) => t + (m[k] || 0), 0); return s.months.length ? [['Planned', rupee(sum('planned_inr'))], ['Bought', rupee(sum('bought_inr'))], ['Budget', sum('budget_inr') ? rupee(sum('budget_inr')) : '—']] : []; }
  return [];
}

function buildReport(a) {
  const win = aiWin(a);
  const secs = (Array.isArray(a.sections) ? a.sections : []).filter(x => x && AI_METRICS.includes(x.id)).slice(0, AI_METRICS.length);
  if (!secs.length) throw new Error('No valid sections.');
  const sections = secs.map(x => {
    const sum = summaryOf(x.id, win), spec = chartSpec(x.id, win);
    return { id: x.id, heading: String(x.heading || AI_NAME[x.id]).slice(0, 80), tiles: tilesFor(x.id, sum), spec, img: chartImage(spec), md: String(x.markdown || '').slice(0, 3000) };
  });
  return { title: String(a.title || 'Life Tracker report').slice(0, 100), subtitle: String(a.subtitle || '').slice(0, 160), from: win[0], to: win[1], created: todayKey(), sections };
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** tiny, safe markdown: paragraphs, "- " bullets, ### headings, **bold**. Everything is escaped first. */
function mdToHtml(md) {
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const out = []; let list = false;
  for (const raw of String(md || '').split('\n')) {
    const line = raw.trim(), li = line.match(/^[-*•]\s+(.*)/);
    if (li) { if (!list) { out.push('<ul>'); list = true; } out.push('<li>' + inline(li[1]) + '</li>'); continue; }
    if (list) { out.push('</ul>'); list = false; }
    if (!line) continue;
    const hd = line.match(/^#{1,4}\s+(.*)/);
    out.push(hd ? '<h4>' + inline(hd[1]) + '</h4>' : '<p>' + inline(line) + '</p>');
  }
  if (list) out.push('</ul>');
  return out.join('');
}

const REPORT_CSS = `.rep{background:#fff;color:#1d2b26;font:15px/1.55 -apple-system,'Segoe UI',Roboto,sans-serif;padding:28px;border-radius:14px;max-width:820px;margin:0 auto;text-align:left}
.rep h1{font-size:1.6rem;margin:0 0 4px}.rep .rep-sub{color:#5b6b65;margin:0 0 18px}
.rep h2{font-size:1.15rem;margin:26px 0 10px;padding-bottom:6px;border-bottom:2px solid #1B9E77;color:#1d2b26}
.rep-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin:10px 0}
.rep-tiles div{background:#f1f6f4;border-radius:10px;padding:10px 12px}
.rep-tiles span{display:block;font-size:.74rem;color:#5b6b65}.rep-tiles b{font-size:1.1rem}
.rep img{width:100%;height:auto;margin:8px 0;border:1px solid #e3ebe8;border-radius:10px}
.rep p,.rep li{margin:6px 0}.rep ul{padding-left:20px;margin:6px 0}.rep h4{margin:10px 0 2px}
.rep-foot{margin-top:26px;color:#8a9a94;font-size:.8rem}
@media print{.rep{padding:0;border-radius:0}.rep section{break-inside:avoid}}`;

function reportRange(r) { return `${fmt(r.from, { day: 'numeric', month: 'short', year: 'numeric' })} to ${fmt(r.to, { day: 'numeric', month: 'short', year: 'numeric' })}`; }
function reportHTML(r) {
  return `<article class="rep"><header><h1>${esc(r.title)}</h1><p class="rep-sub">${esc(r.subtitle ? r.subtitle + ' · ' : '')}${esc(reportRange(r))}</p></header>` +
    r.sections.map(s => `<section><h2>${esc(s.heading)}</h2>` +
      (s.tiles.length ? `<div class="rep-tiles">${s.tiles.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>` : '') +
      (s.img ? `<img src="${s.img}" alt="${esc(s.heading)} chart">` : '') + mdToHtml(s.md) + '</section>').join('') +
    `<p class="rep-foot">Made with Life Tracker on ${esc(fmt(r.created, { day: 'numeric', month: 'long', year: 'numeric' }))}. Based on what you logged; patterns, not medical advice.</p></article>`;
}
function reportMarkdown(r) {
  const lines = [`# ${r.title}`, '', `${r.subtitle ? r.subtitle + ' · ' : ''}${reportRange(r)}`, ''];
  r.sections.forEach(s => {
    lines.push(`## ${s.heading}`, '');
    s.tiles.forEach(([k, v]) => lines.push(`- **${k}:** ${v}`));
    if (s.tiles.length) lines.push('');
    if (s.spec) {
      lines.push(`| | ${s.spec.datasets.map(d => d.label).join(' | ')} |`, `|---|${s.spec.datasets.map(() => '---').join('|')}|`);
      s.spec.labels.forEach((l, i) => lines.push(`| ${l} | ${s.spec.datasets.map(d => d.data[i] ?? '').join(' | ')} |`));
      lines.push('');
    }
    lines.push(s.md.trim(), '');
  });
  lines.push('---', `Made with Life Tracker on ${r.created}. Patterns, not medical advice.`);
  return lines.join('\n');
}
function downloadFile(name, mime, text) {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: mime })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const reportFile = (r, ext) => `life-tracker-report-${r.from}_to_${r.to}.${ext}`;
function downloadReportHtml(r) {
  downloadFile(reportFile(r, 'html'), 'text/html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.title)}</title><style>body{margin:0;padding:20px;background:#eef3f1}${REPORT_CSS}</style></head><body>${reportHTML(r)}</body></html>`);
}
function printReport(r) {
  const area = $('#printArea');
  area.innerHTML = `<style>${REPORT_CSS}</style>` + reportHTML(r);
  document.body.classList.add('printing-report');
  const done = () => { document.body.classList.remove('printing-report'); area.innerHTML = ''; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}

/* ---------- admin assistant: participants' completion only ---------- */
const isAdminChat = () => S.user?.role === 'admin';

function adminPerson(name) {
  const rows = S.group?.rows || [], key = norm(name);
  return rows.find(r => norm(r.name) === key) || rows.find(r => norm(r.name).includes(key)) || null;
}
function personFacts(r) {
  const s = r.st;
  return {
    name: r.name, daily_dos_count: s.dos?.total ?? 0, habits_count: s.habits?.total ?? 0,
    logged_today: s.todayPct !== null, today_pct: pci(s.todayPct), today_ticked: s.todayDone, today_total: s.total,
    avg_7d_pct: pci(s.d7), avg_previous_7d_pct: pci(s.p7), avg_30d_pct: pci(s.d30),
    daily_dos_30d_pct: pci(s.dos?.d30), habits_30d_pct: pci(s.habits?.d30),
    days_logged_last_30: s.logged30, streak_days: s.streak, last_logged: s.lastLogged,
    perfect_days_30d: s.perfect30, items_ticked_30d: s.ticks30, items_possible_30d: s.possible30,
    water_goal_ml: s.water.goal, water_days_logged: s.water.daysLogged, water_avg_ml_7d: s.water.avg7 === null ? null : Math.round(s.water.avg7),
    water_avg_ml_30d: s.water.avg30 === null ? null : Math.round(s.water.avg30), water_goal_met_days_30d: s.water.met30,
    water_goal_met_days_all_year: s.water.metTotal, water_goal_ever_met: s.water.metTotal > 0, water_goal_last_met: s.water.lastMet
  };
}
function groupFacts() {
  const rows = S.group.rows, avg = f => { const v = rows.map(f).filter(x => x !== null && x !== undefined); return v.length ? mean(v) : null; };
  const t = todayKey(), by = [...rows].filter(r => r.st.d30 !== null).sort((a, b) => b.st.d30 - a.st.d30);
  const sum = k => rows.reduce((s, r) => s + (r.st[k] || 0), 0);
  return {
    year: S.group.year, people: rows.length,
    invited_not_registered: S.group.pending || [], registered_without_file_for_year: S.group.noFile || [],
    logged_today: rows.filter(r => r.st.todayPct !== null).length,
    avg_today_pct: pci(avg(r => r.st.todayPct)), avg_7d_pct: pci(avg(r => r.st.d7)), avg_30d_pct: pci(avg(r => r.st.d30)),
    daily_dos_30d_pct: pci(avg(r => r.st.dos?.d30)), habits_30d_pct: pci(avg(r => r.st.habits?.d30)),
    items_ticked_30d: sum('ticks30'), items_possible_30d: sum('possible30'), perfect_days_30d: sum('perfect30'),
    water_goal_met_person_days_30d: rows.reduce((s, r) => s + r.st.water.met30, 0), people_who_ever_met_water_goal: rows.filter(r => r.st.water.metTotal > 0).map(r => r.name),
    people_who_never_met_water_goal: rows.filter(r => r.st.water.goal && r.st.water.metTotal === 0).map(r => r.name),
    top_30d: by.slice(0, 3).map(r => ({ name: r.name, pct: pci(r.st.d30) })), lowest_30d: by.slice(-3).reverse().map(r => ({ name: r.name, pct: pci(r.st.d30) })),
    not_logged_for_3_days_or_more: rows.filter(r => !r.st.lastLogged || diffDays(r.st.lastLogged, t) >= 3).map(r => r.name),
    bands_30d: { at_least_80: rows.filter(r => r.st.d30 !== null && r.st.d30 >= .8).length, from_50_to_79: rows.filter(r => r.st.d30 !== null && r.st.d30 >= .5 && r.st.d30 < .8).length, under_50: rows.filter(r => r.st.d30 !== null && r.st.d30 < .5).length }
  };
}

function runAdminTool(name, a) {
  a = a || {};
  const G = S.group;
  if (!G || !G.rows.length) throw new Error('No participant data is loaded for this year.');
  if (name === 'list_participants') return { year: G.year, participants: G.rows.map(personFacts), invited_not_registered: G.pending || [], registered_without_file_for_year: G.noFile || [] };
  if (name === 'get_group_summary') return groupFacts();
  if (name === 'get_participant' || name === 'get_series') {
    const r = adminPerson(a.name);
    if (!r) throw new Error(`No participant called "${a.name}". Known participants: ${G.rows.map(x => x.name).join(', ')}.`);
    if (name === 'get_participant') return { ...personFacts(r), weekday_avg_pct: Object.fromEntries(DOW.map((d, i) => [d, pci(r.st.dowAvg[i])])) };
    const days = rangeDays(addDays(todayKey(), -29), todayKey());
    return { name: r.name, points: days.map((d, i) => ({ date: d, completion_pct: r.st.series[i] === null ? null : pci(r.st.series[i]) })) };
  }
  if (name === 'publish_report') {
    const asked = S.chat.msgs.some(m => m.role === 'user' && /report|document|\bdocs?\b|pdf|download|export/i.test(m.content));
    if (!asked) throw new Error('The user did not ask for a report or document. Answer in the chat with a short summary instead.');
    const rep = buildAdminReport(a);
    S.chat.reports.push(rep);
    S.chat.ui.push({ role: 'report', report: rep });
    return { ok: true, message: 'The report is now shown to the user with download buttons.' };
  }
  throw new Error('Unknown tool ' + name);
}

const ADMIN_TOOLS = (() => {
  const fn = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
  const who = { name: { type: 'string', description: 'Participant name as shown in the app' } };
  return [
    fn('get_group_summary', 'Completion totals for everyone: averages, ticks, perfect days, top and lowest people, who has not logged lately.'),
    fn('list_participants', 'Completion and water-goal statistics for every participant.'),
    fn('get_participant', 'Completion and water-goal statistics for one participant, including weekday averages.', who, ['name']),
    fn('get_series', 'Daily completion percentage for one participant over the last 30 days.', who, ['name']),
    fn('publish_report', 'Show the finished completion report to the user. Call once, after get_group_summary and list_participants. An overview chart is added automatically; supply only the headings and narrative.',
      { title: { type: 'string' }, subtitle: { type: 'string' },
        sections: { type: 'array', items: { type: 'object', properties: { heading: { type: 'string' }, markdown: { type: 'string', description: 'Short narrative, bullets allowed with "- ", **bold** allowed.' } }, required: ['heading', 'markdown'] } } },
      ['title', 'sections'])
  ];
})();

function buildAdminReport(a) {
  const G = S.group, t = todayKey(), rows = G.rows;
  const secs = (Array.isArray(a.sections) ? a.sections : []).filter(x => x && x.heading && x.markdown).slice(0, 6);
  if (!secs.length) throw new Error('No sections.');
  const f = groupFacts(), ord = [...rows].sort((x, y) => (y.st.d30 ?? -1) - (x.st.d30 ?? -1));
  const show = v => v === null || v === undefined ? '—' : v + '%';
  const spec = { type: 'bar', labels: ord.map(r => r.name), datasets: [
    { label: 'Daily Dos (%)', data: ord.map(r => r.st.dos?.d30 == null ? null : pci(r.st.dos.d30)), color: CH.green },
    { label: 'Habits (%)', data: ord.map(r => r.st.habits?.d30 == null ? null : pci(r.st.habits.d30)), color: CH.blue }] };
  const overview = { id: 'group', heading: 'Completion overview (last 30 days)', spec, img: chartImage(spec), md: '',
    tiles: [['People', f.people], ['Logged today', f.logged_today], ['Average (30 days)', show(f.avg_30d_pct)], ['Daily Dos', show(f.daily_dos_30d_pct)], ['Habits', show(f.habits_30d_pct)],
      ['Items ticked', f.items_possible_30d ? `${f.items_ticked_30d}/${f.items_possible_30d}` : '—'], ['Perfect days', f.perfect_days_30d],
      ['Water goal met (30d)', f.water_goal_met_person_days_30d], ['Not registered yet', f.invited_not_registered.length], [`No ${G.year} file`, f.registered_without_file_for_year.length]] };
  const missing = [];
  if (f.invited_not_registered.length) missing.push(`**Invited, not registered (${f.invited_not_registered.length}):**`, ...f.invited_not_registered.map(e => '- ' + e));
  if (f.registered_without_file_for_year.length) missing.push(`**Registered, no ${G.year} file (${f.registered_without_file_for_year.length}):**`, ...f.registered_without_file_for_year.map(n => '- ' + n));
  const missingSection = missing.length ? [{ id: 'note', heading: 'Not started yet', tiles: [], spec: null, img: '', md: missing.join('\n') }] : [];
  return { title: String(a.title || 'Participant completion report').slice(0, 100), subtitle: String(a.subtitle || '').slice(0, 160), from: addDays(t, -29), to: t, created: t,
    sections: [overview, ...secs.map(x => ({ id: 'note', heading: String(x.heading).slice(0, 80), tiles: [], spec: null, img: '', md: String(x.markdown).slice(0, 3000) })), ...missingSection] };
}

/* ---------- agent loop ---------- */
const trimMsgs = msgs => { let m = msgs.slice(-30); while (m.length && m[0].role !== 'user') m.shift(); return m; };

async function agentLoop() {
  const admin = isAdminChat();
  const ctx = admin ? { today: todayKey(), first: `${S.group.year}-01-01`, last: `${S.group.year}-12-31` } : { today: todayKey(), first: S.idx.first, last: S.idx.last };
  for (let round = 0; round < 8; round++) {
    const { message } = await api('chat', { messages: trimMsgs(S.chat.msgs), tools: admin ? ADMIN_TOOLS : AI_TOOLS, context: ctx });
    S.chat.msgs.push(message);
    const calls = message.tool_calls || [];
    if (message.content?.trim()) S.chat.ui.push({ role: 'bot', text: message.content.trim() });
    S.chat.paint?.();
    if (!calls.length) return;
    for (const tc of calls) {
      let out;
      try { out = await (admin ? runAdminTool : runTool)(tc.function.name, JSON.parse(tc.function.arguments || '{}')); }
      catch (err) { out = { error: err.message }; }
      S.chat.msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) });
    }
    S.chat.paint?.();
  }
  throw new Error('That took too many steps. Try a simpler question.');
}

async function sendChat(text) {
  text = text.trim();
  if (!text || S.chat.busy) return;
  S.chat.ui.push({ role: 'user', text });
  S.chat.msgs.push({ role: 'user', content: text });
  S.chat.busy = true; S.chat.paint?.();
  try { await agentLoop(); }
  catch (err) { S.chat.ui.push({ role: 'err', text: err.message }); }
  finally { S.chat.busy = false; S.chat.paint?.(); }
}

function renderAssistant() {
  const body = $('#assistantBody');
  S.chat.paint = null;
  const admin = isAdminChat();
  if (admin) {
    $$('#tab-assistant [data-empty]').forEach(e => { e.hidden = true; });
    $$('#tab-assistant [data-ready]').forEach(e => { e.hidden = false; });
    if (!S.group || !S.group.rows.length) return fill(body, h('p', { class: 'sub' }, S.year ? 'Loading everyone… open Today, then come back.' : 'Nobody has uploaded a file yet.'));
  } else {
    if (!S.data || S.groupMode) return fill(body, h('p', { class: 'sub' }, 'Open one person’s year to use the assistant.'));
    if (S.demo) return fill(body, h('p', { class: 'sub' }, 'The assistant needs your real tracker and is not available in demo mode.'));
    if (S.readOnly) return fill(body, h('p', { class: 'sub' }, 'The assistant is only available on your own tracker.'));
  }

  const log = h('div', { class: 'chat-log', 'aria-live': 'polite' });
  const bubble = u => {
    if (u.role === 'report') {
      const r = u.report;
      return h('div', { class: 'chat-report' },
        h('div', { class: 'chat-rep-bar' }, h('b', null, 'Report ready'),
          h('div', { class: 'row-actions', style: 'margin:0' },
            h('button', { class: 'btn small ghost', onclick: () => printReport(r) }, icon('file-type-pdf'), 'PDF'),
            h('button', { class: 'btn small ghost', onclick: () => downloadReportHtml(r) }, icon('file-code'), 'HTML'),
            h('button', { class: 'btn small ghost', onclick: () => downloadFile(reportFile(r, 'md'), 'text/markdown', reportMarkdown(r)) }, icon('markdown'), 'Markdown'))),
        (() => { const v = h('div', { class: 'chat-rep-view' }); v.innerHTML = reportHTML(r); return v; })());
    }
    if (u.role === 'bot') { const m = h('div', { class: 'chat-msg bot md' }); m.innerHTML = mdToHtml(u.text); return m; }
    return h('div', { class: 'chat-msg ' + u.role }, u.text);
  };
  const paint = () => {
    const empty = !S.chat.ui.length;
    fill(log, empty ? h('div', { class: 'chat-empty' }, h('p', null, admin ? 'Ask about how participants are doing: who completes the most, who has gone quiet, trends, or ask for a completion report.' : 'Ask about your sleep, habits, water, weight, work days or spending, or ask for a weekly, monthly or yearly report.'),
      h('div', { class: 'chips-row' }, (admin ? ['Who is doing best this month?', 'Who has not logged lately?', 'How is the group doing overall?', 'I’d like a report'] : ['How did I sleep this month?', 'Which habits am I missing most?', 'Compare my office and home days', 'I’d like a report']).map(q => h('button', { class: 'chip', onclick: () => sendChat(q) }, q)))) : null,
      S.chat.ui.map(bubble), S.chat.busy ? h('div', { class: 'chat-msg bot typing' }, h('span'), h('span'), h('span')) : null);
    input.disabled = S.chat.busy; sendBtn.disabled = S.chat.busy;
    log.scrollTop = log.scrollHeight;
  };
  const input = h('input', { type: 'text', placeholder: 'Ask anything about your tracker…', maxlength: '500', 'aria-label': 'Message' });
  const sendBtn = h('button', { class: 'btn primary' }, icon('send'), 'Send');
  const form = h('form', { class: 'chat-form', onsubmit: e => { e.preventDefault(); const t = input.value; input.value = ''; sendChat(t); } }, input, sendBtn);
  const newBtn = h('button', { class: 'btn small ghost', onclick: () => { if (S.chat.busy) return; S.chat.msgs = []; S.chat.ui = []; paint(); } }, icon('refresh'), 'New chat');
  fill(body, h('div', { class: 'card chat-card' },
    h('div', { class: 'chat-head' }, h('p', { class: 'sub' }, admin ? 'Participant names, invited email addresses, completion and water statistics (no task names or other personal data) are sent to Groq to write answers.' : 'Your questions and summary statistics (tasks, sleep, weight, water, work, spending, money, food, period cycle and astrology readings; no notes) are sent to Groq to write answers. Not medical advice.'), newBtn),
    log, form));
  S.chat.paint = paint;
  paint();
}

function init() {
  setLoader(true);
  $$('.nav-btn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  const cutSel = $('#cutoffSel');
  for (let i = 0; i <= 6; i++) cutSel.append(h('option', { value: String(i) }, i === 0 ? 'Off (always same day)' : `${i}:00 am`));
  cutSel.value = String(sleepCutoff());
  cutSel.addEventListener('change', () => { store.set('sleepCutoff', Number(cutSel.value)); toast('Saved'); });
  applyTheme(store.get('theme', null) || 'auto');
  $$('[data-theme-toggle]').forEach(b => b.addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme || 'auto';
    applyTheme(THEMES[(THEMES.indexOf(cur) + 1) % 3]);
    if (S.data && S.tab === 'analysis') renderAnalysis();
  }));
  $$('.seg:not(.notify-mode) button').forEach(b => b.addEventListener('click', () => { S.mode = b.dataset.mode; renderLog(); }));
  $('#sheetForm').addEventListener('submit', e => { e.preventDefault(); S.demo = false; if (S.groupMode) loadGroup(); else loadSheet(); });
  $('#yearSelect').addEventListener('change', e => {
    if (!confirmDiscard()) { e.target.value = S.year || ''; return; }
    S.year = Number(e.target.value) || null; S.demo = false;
    if (S.groupMode) loadGroup(); else loadSheet();
  });
  $('#userSelect').addEventListener('change', e => {
    if (!confirmDiscard()) { e.target.value = S.viewUid; return; }
    viewPerson(e.target.value);
  });

  $('#discardBtn').addEventListener('click', () => { S.pending = freshPending(); renderLog(); });
  $('#saveDayBtn').addEventListener('click', saveAll);

  $('#addBuyRow').addEventListener('click', () => { S.buyDraft.items.push({ product: '', cost: '' }); markBuyDirty(); renderBuy(); const ins = $$('#buyRows input.p'); ins[ins.length - 1]?.focus(); });
  $('#saveBuyBtn').addEventListener('click', saveBuy);

  // ----- account screens -----
  $$('[data-auth]').forEach(b => b.addEventListener('click', () => {
    const reg = b.dataset.auth === 'register';
    $('#loginForm').hidden = reg; $('#registerForm').hidden = !reg;
    $$('[data-auth]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    setAuthMsg('');
  }));
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault(); setAuthMsg('Signing in…', false);
    try { await Account.signIn($('#loginEmail').value, $('#loginPassword').value); }
    catch (err) { setAuthMsg(err.message); }
  });
  $('#forgotBtn').addEventListener('click', async () => {
    const email = $('#loginEmail').value.trim();
    if (!email) return setAuthMsg('Type your email above first.');
    try { await Account.resetPassword(email); setAuthMsg('If that email is registered, a reset link is on its way.', false); }
    catch (err) { setAuthMsg(err.message); }
  });
  $('#registerForm').addEventListener('submit', async e => {
    e.preventDefault();
    if ($('#regPassword').value !== $('#regPassword2').value) return setAuthMsg('The two passwords do not match.');
    setAuthMsg('Creating your account…', false);
    try { await Account.register({ userName: $('#regUserName').value, gender: $('#regGender').value, email: $('#regEmail').value, password: $('#regPassword').value }); }
    catch (err) { setAuthMsg(err.message); }
  });
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault();
    const st = $('#pwStatus');
    if ($('#pwNew').value !== $('#pwNew2').value) { st.textContent = 'The two new passwords do not match.'; return; }
    st.textContent = 'Changing…';
    try { await Account.changePassword($('#pwCur').value, $('#pwNew').value); e.target.reset(); st.textContent = '✓ Password changed'; toast('Password changed'); }
    catch (err) { st.textContent = '✗ ' + err.message; }
  });
  $('#delForm').addEventListener('submit', async e => {
    e.preventDefault();
    const st = $('#delStatus');
    if (S.user.role === 'admin') { st.textContent = '✗ The admin account cannot be deleted here.'; return; }
    if (!await askConfirm('Delete your account?', 'Your login will be removed and you will be signed out. This cannot be undone.', 'Delete')) return;
    st.textContent = 'Deleting…';
    try { await Account.deleteAccount($('#delPw').value); e.target.reset(); st.textContent = ''; }
    catch (err) { st.textContent = '✗ ' + err.message; }
  });
  $$('#signOutBtn, #topSignOut').forEach(b => b.addEventListener('click', async () => {
    if (!confirmDiscard()) return;
    try { await push()?.beforeSignOut(); } catch { /* sign out anyway */ }
    Account.signOut();
  }));
  $('#uploadForm').addEventListener('submit', doUpload);
  $('#adminUploadForm').addEventListener('submit', doAdminUpload);
  buildNotifyIcons();
  $('#notifyForm').addEventListener('submit', doNotify);
  $('#notifyDate').min = $('#notifyMultiDate').min = localDay();
  $$('#notifyMode button').forEach(b => b.addEventListener('click', () => setNotifyMode(b.dataset.mode)));
  $('#notifyMultiDate').addEventListener('input', setWhenHint);
  $('#notifyAddTime').addEventListener('click', () => {
    const times = remindTimes(), last = times[times.length - 1] || '09:00', [hh, mm] = last.split(':').map(Number);
    times.push(`${pad(Math.min(23, hh + 4))}:${pad(mm)}`); keepTimes(); renderNotifyTimes();
  });
  $('#notifyResetTimes').addEventListener('click', () => { NFW.times = REMIND_PRESET.slice(); keepTimes(); renderNotifyTimes(); });
  const shiftDay = n => { const [y, mo, d] = (RM.day || localDay()).split('-').map(Number); RM.day = localDay(new Date(y, mo - 1, d + n)); RM.editing = null; renderReminders(true); };
  $('#remindPrev').addEventListener('click', () => shiftDay(-1));
  $('#remindNext').addEventListener('click', () => shiftDay(1));
  $('#remindDay').addEventListener('click', () => { RM.day = localDay(); RM.editing = null; renderReminders(true); });
  $('#remindRefresh').addEventListener('click', () => renderReminders(true));
  ['#notifyDate', '#notifyTime'].forEach(s => $(s).addEventListener('input', setWhenHint));
  $('#notifyClearWhen').addEventListener('click', () => { $('#notifyDate').value = ''; $('#notifyTime').value = ''; setWhenHint(); });
  $('#notifyText').addEventListener('input', e => { $('#notifyCount').textContent = `${e.target.value.length} / 300`; });
  $('#notifyAll').addEventListener('change', e => {
    NF.selected = new Set(e.target.checked ? NF.recipients.map(r => r.email) : []);
    $$('#notifyPeople input').forEach(cb => { cb.checked = e.target.checked; cb.closest('.person')?.classList.toggle('on', cb.checked); });
    $('#notifyPicked').textContent = `${NF.selected.size} selected`;
  });
  $('#inviteForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { await Account.addInvite($('#inviteEmail').value); e.target.reset(); toast('Invited'); renderAdmin(); }
    catch (err) { toast(err.message, true); }
  });
  $('#demoBtn').addEventListener('click', () => { S.demo = true; S.data = null; loadSheet().then(() => switchTab('log')); });

  window.addEventListener('beforeunload', e => { if (pendingCount() || S.buyDirty) { e.preventDefault(); e.returnValue = ''; } });

  if (!Account.configured()) { setLoader(false); return showAuth('Setup needed: fill in config.js (see README).'); }
  Account.init(onAuthChange);   // shows the sign-in screen or the app once Firebase answers
}

document.addEventListener('DOMContentLoaded', init);
