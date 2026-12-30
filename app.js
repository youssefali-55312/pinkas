'use strict';
/*
 * פנקס – פנקס חובות דיגיטלי למכולות (אב-טיפוס לפי PRD 2.0)
 *
 * Prototype notes:
 *  - Storage: localStorage stands in for the cloud DB (BR-06). Open the app in two tabs to see
 *    multi-device sync via the `storage` event.
 *  - PINs (customer + staff) are stored only as PBKDF2-SHA256 hashes with a per-record salt (BR-03).
 *  - Money is stored as integer agorot.
 *
 * Demo seed (test values only — see README.md):
 *  staff: owner 1234, employee 0000 · customers: משה כהן 1111, רחל לוי 2222, יוסי מזרחי 3333, דנה אברהם 4444
 */

const STORE_KEY = 'pinkas.v1';
const SESSION_KEY = 'pinkas.session';
const CANCEL_WINDOW_MS = 15 * 60 * 1000; // 5.3
const MAX_PIN_FAILS = 5;                 // consecutive wrong PINs before the customer is locked
const SUCCESS_MS = 1300;

const app = document.getElementById('app');
let db = null;
let session = null;          // { userId }
let view = { name: 'login' };
let keyHandler = null;       // active physical-keyboard handler
let flowStart = null;        // KPI timer: first search keystroke / customer pick → PIN approved

/* ================= utils ================= */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const ils0 = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 0 });
const ils2 = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (agorot) => (agorot % 100 === 0 ? ils0 : ils2).format(agorot / 100);
const last4 = (phone) => phone.slice(-4);
const normPhone = (p) => String(p).replace(/\D/g, '');
const initials = (name) => name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('');
const timeFmt = new Intl.DateTimeFormat('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const when = (t) => timeFmt.format(new Date(t));
function ago(t) {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return 'עכשיו';
  if (m < 60) return `לפני ${m} דק׳`;
  const h = Math.floor(m / 60);
  if (h < 24) return `לפני ${h} שע׳`;
  return when(t);
}

function toast(msg, kind) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'show' + (kind ? ' ' + kind : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.className = ''), 2600);
}

/* ================= PIN hashing (BR-03) ================= */
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
function newSalt() { const a = new Uint8Array(16); crypto.getRandomValues(a); return hex(a); }
async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return hex(bits);
}
async function makePinRecord(pin) { const salt = newSalt(); return { salt, pinHash: await hashPin(pin, salt) }; }
async function checkPin(rec, pin) { return (await hashPin(pin, rec.salt)) === rec.pinHash; }

/* ================= data ================= */
const upgrade = (d) => { d.donations ??= []; return d; }; // data saved before the help fund existed
function load() { try { const raw = localStorage.getItem(STORE_KEY); return raw ? upgrade(JSON.parse(raw)) : null; } catch { return null; } }
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); }
  catch { toast('שגיאה בשמירה – הפעולה לא נשמרה', 'err'); throw new Error('save failed'); }
}

async function seed() {
  const d = { version: 1, users: [], customers: [], txns: [], donations: [], audit: [] };
  d.users.push({ id: uid(), name: 'בעל המכולת', role: 'owner', ...(await makePinRecord('1234')) });
  d.users.push({ id: uid(), name: 'עובד/ת קופה', role: 'employee', ...(await makePinRecord('0000')) });
  const demo = [
    ['משה כהן', '0521234567', 50000, '1111'],
    ['רחל לוי', '0549876543', null, '2222'],
    ['יוסי מזרחי', '0505551234', 30000, '3333'],
    ['דנה אברהם', '0535557788', null, '4444'],
  ];
  for (const [name, phone, creditLimit, pin] of demo) {
    d.customers.push({ id: uid(), name, phone, creditLimit, failed: 0, locked: false, createdAt: Date.now() - 30 * 864e5, ...(await makePinRecord(pin)) });
  }
  const now = Date.now();
  const owner = d.users[0].id;
  const add = (ci, type, amount, daysAgo) => d.txns.push({
    id: uid(), customerId: d.customers[ci].id, type, amount, createdAt: now - daysAgo * 864e5,
    createdBy: owner, approval: 'pin', status: 'active',
  });
  add(0, 'debt', 12000, 9); add(0, 'debt', 4550, 4); add(0, 'payment', 10000, 2); add(0, 'debt', 8790, 1);
  add(1, 'debt', 23400, 6); add(1, 'debt', 6200, 3);
  add(2, 'debt', 3500, 5); add(2, 'payment', 3500, 1);
  add(3, 'debt', 21000, 12); add(3, 'debt', 13000, 7);
  d.audit.push({ id: uid(), at: now, userId: owner, action: 'seed', details: 'נתוני הדגמה נטענו' });
  return d;
}

const userById = (id) => db.users.find((u) => u.id === id);
const custById = (id) => db.customers.find((c) => c.id === id);
const me = () => (session ? userById(session.userId) : null);
const isOwner = () => me()?.role === 'owner';
const roleName = (r) => (r === 'owner' ? 'מנהל' : 'עובד');

function balance(cid) {
  let b = 0;
  for (const t of db.txns) if (t.customerId === cid && t.status === 'active') b += t.type === 'debt' ? t.amount : -t.amount;
  return b;
}
function lastActivity(cid) {
  let t = 0;
  for (const x of db.txns) if (x.customerId === cid && x.createdAt > t) t = x.createdAt;
  return t;
}
function audit(action, details, extra = {}) {
  db.audit.push({ id: uid(), at: Date.now(), userId: session?.userId ?? null, action, details, ...extra });
}
const ACTION_LABEL = {
  seed: 'אתחול', login: 'כניסה', logout: 'יציאה', customer_created: 'לקוח חדש', txn_created: 'עסקה',
  txn_override: 'עסקה ללא PIN (Override)', txn_cancelled: 'ביטול עסקה', txn_cancel_override: 'ביטול עסקה (Override)',
  pin_reset: 'איפוס PIN', pin_failed: 'PIN שגוי', customer_locked: 'לקוח ננעל', credit_override: 'חריגת תקרה',
  credit_limit_changed: 'שינוי תקרה', reminder_attempt: 'תזכורת SMS',
  gift_created: 'עזרה בסתר', donation_created: 'תרומה לקופה', donation_cancelled: 'ביטול תרומה',
};

/* ================= navigation ================= */
function go(name, params = {}) {
  view = { name, ...params };
  render();
  window.scrollTo(0, 0);
}
function render() {
  keyHandler = null;
  if (!session || !me()) { view = view.name === 'login' || view.name === 'staffPin' ? view : { name: 'login' }; }
  (VIEWS[view.name] || VIEWS.home)();
}
document.addEventListener('keydown', (e) => {
  if (keyHandler && !e.ctrlKey && !e.metaKey && !e.altKey) keyHandler(e);
});

function shell(active, body) {
  const u = me();
  const tabs = [['home', 'קופה'], ['recent', 'עסקאות אחרונות'], ['customers', 'לקוחות']];
  if (isOwner()) tabs.push(['fund', 'עזרה בסתר'], ['report', 'דוח יתרות'], ['audit', 'יומן פעולות']);
  app.innerHTML = `
    <header class="topbar">
      <div class="brand"><img src="icon.svg" alt="">פנקס</div>
      <div class="spacer"></div>
      <span class="who">${esc(u.name)}<span class="role-badge">${roleName(u.role)}</span></span>
      <button class="icon-btn" data-act="logout">יציאה</button>
    </header>
    <nav class="nav">${tabs.map(([k, l]) => `<button data-nav="${k}" class="${k === active ? 'active' : ''}">${l}</button>`).join('')}</nav>
    <section class="page">${body}</section>`;
  app.querySelectorAll('[data-nav]').forEach((b) => (b.onclick = () => go(b.dataset.nav)));
  app.querySelector('[data-act="logout"]').onclick = logout;
}

function logout() {
  audit('logout', '');
  save();
  session = null;
  try { sessionStorage.removeItem(SESSION_KEY); } catch {}
  go('login');
}

/* ================= PIN pad component ================= */
/**
 * Renders a 4-digit PIN pad into `host`. When the 4th digit is entered, `onComplete(pin)` is called
 * automatically (no confirm button – PRD 5.2.5). It must resolve to true (accepted) or a string error.
 */
function mountPinPad(host, onComplete) {
  let pin = '';
  let busy = false;
  host.innerHTML = `
    <div class="dots" aria-label="קוד PIN">${'<span class="dot"></span>'.repeat(4)}</div>
    <div class="pin-msg" role="alert"></div>
    <div class="keypad">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button class="key" data-k="${n}">${n}</button>`).join('')}
      <button class="key fn" data-k="clear" aria-label="נקה">נקה</button>
      <button class="key" data-k="0">0</button>
      <button class="key fn" data-k="back" aria-label="מחק">⌫</button>
    </div>`;
  const dotsEl = host.querySelector('.dots');
  const msgEl = host.querySelector('.pin-msg');
  const paint = () => dotsEl.querySelectorAll('.dot').forEach((d, i) => d.classList.toggle('on', i < pin.length));
  async function press(k) {
    if (busy) return;
    if (k === 'back') pin = pin.slice(0, -1);
    else if (k === 'clear') pin = '';
    else if (/^\d$/.test(k) && pin.length < 4) pin += k;
    dotsEl.classList.remove('bad');
    msgEl.textContent = '';
    paint();
    if (pin.length === 4) {
      busy = true;
      const res = await onComplete(pin);
      busy = false;
      if (res === null) { pin = ''; paint(); return; } // soft reset (e.g. "enter again")
      if (res !== true) {
        pin = '';
        paint();
        void dotsEl.offsetWidth;
        dotsEl.classList.add('bad');
        msgEl.textContent = typeof res === 'string' ? res : 'קוד שגוי, נסו שוב';
        if (navigator.vibrate) navigator.vibrate(120);
      }
    }
  }
  host.querySelectorAll('.key').forEach((b) => (b.onclick = () => press(b.dataset.k)));
  keyHandler = (e) => {
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('back');
    else if (e.key === 'Escape') press('clear');
    else return;
    e.preventDefault();
    const btn = host.querySelector(`[data-k="${/^\d$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'back' : 'clear'}"]`);
    if (btn) { btn.classList.add('pressed'); setTimeout(() => btn.classList.remove('pressed'), 90); }
  };
  return { setMessage: (m) => (msgEl.textContent = m) };
}

/* Shared customer-PIN verification incl. failure counting / lockout. */
async function verifyCustomerPin(c, pin) {
  if (c.locked) return 'החשבון נעול – נדרש איפוס PIN ע״י מנהל';
  if (await checkPin(c, pin)) {
    if (c.failed) { c.failed = 0; }
    return true;
  }
  c.failed = (c.failed || 0) + 1;
  audit('pin_failed', `${c.name} – ניסיון ${c.failed}`, { customerId: c.id });
  if (c.failed >= MAX_PIN_FAILS) {
    c.locked = true;
    audit('customer_locked', `${c.name} ננעל אחרי ${MAX_PIN_FAILS} ניסיונות שגויים`, { customerId: c.id });
    save();
    return 'החשבון ננעל – נדרש איפוס PIN ע״י מנהל';
  }
  save();
  const left = MAX_PIN_FAILS - c.failed;
  return `קוד שגוי · נותרו ${left} ניסיונות`;
}

function showSuccess({ big, small, cancelled = false, then }) {
  const el = document.createElement('div');
  el.className = 'success' + (cancelled ? ' cancelled' : '');
  el.innerHTML = `
    <svg class="check" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="56" fill="rgba(255,255,255,.18)"/>
      <path d="M36 62l16 16 32-34" stroke="#fff" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
    <div class="big">${big}</div><div class="small">${small || ''}</div>`;
  document.body.appendChild(el);
  keyHandler = null;
  let done = false;
  const finish = () => { if (done) return; done = true; el.remove(); then(); };
  el.onclick = finish;
  setTimeout(finish, SUCCESS_MS);
}

/* ================= views ================= */
const VIEWS = {};

VIEWS.login = () => {
  app.innerHTML = `
    <div class="center"><div class="card login">
      <img src="icon.svg" alt="">
      <h1>פנקס</h1>
      <p style="color:var(--muted);margin:0 0 18px">פנקס חובות דיגיטלי למכולת · בחרו משתמש</p>
      <div class="list">${db.users.map((u) => `
        <button class="row" data-u="${u.id}"><span class="avatar">${esc(initials(u.name))}</span>
          <span class="main"><span class="title">${esc(u.name)}</span><span class="sub">${roleName(u.role)}</span></span></button>`).join('')}
      </div>
      <div class="demo">אב-טיפוס · קודי הדגמה ב-README.md</div>
    </div></div>`;
  app.querySelectorAll('[data-u]').forEach((b) => (b.onclick = () => go('staffPin', { userId: b.dataset.u })));
};

VIEWS.staffPin = () => {
  const u = userById(view.userId);
  app.innerHTML = `
    <div class="center"><div class="card login">
      <button class="back" data-back>→ חזרה</button>
      <h2 style="margin:4px 0">${esc(u.name)}</h2>
      <div class="pin-title">הקישו קוד עובד</div>
      <div id="pad"></div>
    </div></div>`;
  app.querySelector('[data-back]').onclick = () => go('login');
  mountPinPad(app.querySelector('#pad'), async (pin) => {
    if (!(await checkPin(u, pin))) return 'קוד שגוי';
    session = { userId: u.id };
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch {}
    audit('login', u.name);
    save();
    go('home');
    return true;
  });
};

/* ---------- home: fast customer search (5.2.1) ---------- */
function searchCustomers(q) {
  q = q.trim();
  const digits = q.replace(/\D/g, '');
  let list = db.customers;
  if (q) {
    list = list.filter((c) => {
      if (digits && digits.length === q.replace(/\s/g, '').length) return normPhone(c.phone).endsWith(digits) || normPhone(c.phone).includes(digits);
      const ql = q.toLowerCase();
      return c.name.toLowerCase().startsWith(ql) || c.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(ql));
    });
  }
  return [...list].sort((a, b) => lastActivity(b.id) - lastActivity(a.id));
}

function customerRow(c, { action = 'pick' } = {}) {
  const b = balance(c.id);
  const cls = b > 0 ? 'owes' : b < 0 ? 'credit' : 'zero';
  const flags = (c.locked ? ' <span class="pill lock">נעול</span>' : '') +
    (c.creditLimit != null && b > c.creditLimit ? ' <span class="pill warn">מעל התקרה</span>' : '');
  return `<button class="row" data-${action}="${c.id}">
    <span class="avatar">${esc(initials(c.name))}</span>
    <span class="main"><span class="title">${esc(c.name)}${flags}</span>
      <span class="sub">טלפון ···<span class="num">${esc(last4(c.phone))}</span></span></span>
    <span class="bal ${cls} num">${fmt(b)}</span></button>`;
}

VIEWS.home = () => {
  shell('home', `
    <div class="search">
      <input id="q" type="search" inputmode="search" autocomplete="off" placeholder="חיפוש לקוח – אותיות ראשונות או ספרות טלפון" aria-label="חיפוש לקוח">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
    </div>
    <div class="hint">בחרו לקוח ← הזינו סכום ← הלקוח מקיש PIN</div>
    <div id="results" class="list"></div>
    ${isOwner() ? '<div style="margin-top:14px"><button class="btn block" data-new>+ פתיחת לקוח חדש</button></div>' : ''}`);
  const q = app.querySelector('#q');
  const results = app.querySelector('#results');
  const paint = () => {
    const list = searchCustomers(q.value);
    results.innerHTML = list.length ? list.map((c) => customerRow(c)).join('') :
      `<div class="empty">לא נמצא לקוח${isOwner() ? ' · אפשר לפתוח לקוח חדש' : ''}</div>`;
    results.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = () => {
      flowStart = flowStart || Date.now();
      go('amount', { cid: b.dataset.pick, type: 'debt', input: '' });
    }));
  };
  q.oninput = () => { if (!flowStart && q.value) flowStart = Date.now(); paint(); };
  q.onkeydown = (e) => {
    if (e.key === 'Enter') { const first = results.querySelector('[data-pick]'); if (first) first.click(); }
  };
  const nb = app.querySelector('[data-new]');
  if (nb) nb.onclick = () => go('newCustomer');
  flowStart = null;
  paint();
  q.focus();
};

/* ---------- amount + type (5.2.2) ---------- */
function parseInput(s) { if (!s || s === '.') return 0; return Math.round(parseFloat(s) * 100); }

VIEWS.amount = () => {
  const c = custById(view.cid);
  if (!c) return go('home');
  const prev = balance(c.id);
  shell('home', `
    <button class="back" data-back>→ חזרה לחיפוש</button>
    <div class="cust-chip"><span class="avatar">${esc(initials(c.name))}</span>
      <div style="flex:1"><div style="font-weight: 700;font-size:20px">${esc(c.name)}</div>
      <div class="sub" style="color:var(--muted);font-size:14px">···<span class="num">${esc(last4(c.phone))}</span> · יתרה <span class="num">${fmt(prev)}</span>${c.creditLimit != null ? ` · תקרה <span class="num">${fmt(c.creditLimit)}</span>` : ''}</div></div>
      <button class="btn sm" data-details>פרטים</button></div>
    <div class="seg" role="tablist">
      <button class="debt" data-type="debt" role="tab">חוב חדש +</button>
      <button class="pay" data-type="payment" role="tab">תשלום −</button>
    </div>
    <div class="card">
      <div id="amt" class="amount-display num"></div>
      <div id="prev" class="preview"></div>
      <div id="warn"></div>
      <div class="keypad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button class="key" data-k="${n}">${n}</button>`).join('')}
        <button class="key fn" data-k=".">.</button>
        <button class="key" data-k="0">0</button>
        <button class="key fn" data-k="back" aria-label="מחק">⌫</button>
      </div>
      <button id="go" class="btn primary block lg">הצג ללקוח לאישור</button>
    </div>`);
  app.querySelector('[data-back]').onclick = () => go('home');
  app.querySelector('[data-details]').onclick = () => go('customer', { cid: c.id });
  const amtEl = app.querySelector('#amt'), prevEl = app.querySelector('#prev'), warnEl = app.querySelector('#warn'), goBtn = app.querySelector('#go');

  function blocker() {
    const amt = parseInput(view.input);
    if (c.locked) return { block: !isOwner(), msg: 'החשבון נעול בגלל ניסיונות PIN שגויים. ' + (isOwner() ? 'אפשר לאפס PIN בעמוד הלקוח או לאשר ב-Override.' : 'פנו למנהל.') };
    if (view.type === 'debt' && c.creditLimit != null && prev + amt > c.creditLimit && amt > 0)
      return { block: !isOwner(), overLimit: true, msg: `חריגה מתקרת האשראי (${fmt(c.creditLimit)}). ` + (isOwner() ? 'כמנהל/ת אפשר להמשיך – החריגה תירשם ביומן.' : 'רק מנהל יכול לאשר חריגה.') };
    return { block: false };
  }
  function paint() {
    app.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('on', b.dataset.type === view.type));
    const amt = parseInput(view.input);
    amtEl.textContent = view.input ? '₪' + view.input : '₪0';
    amtEl.classList.toggle('placeholder', !view.input);
    const next = prev + (view.type === 'debt' ? amt : -amt);
    prevEl.innerHTML = amt ? `יתרה חדשה תהיה <b class="num">${fmt(next)}</b>` : '';
    const bl = blocker();
    warnEl.innerHTML = bl.msg ? `<div class="warnbox">${bl.msg}</div>` : '';
    goBtn.disabled = !amt || bl.block;
  }
  function press(k) {
    let s = view.input;
    if (k === 'back') s = s.slice(0, -1);
    else if (k === '.') { if (!s.includes('.')) s = (s || '0') + '.'; }
    else if (/^\d$/.test(k)) {
      if (s.includes('.') && s.split('.')[1].length >= 2) return;
      if (s === '0') s = '';
      if (!s.includes('.') && s.length >= 5) return; // up to ₪99,999.99
      s += k;
    }
    view.input = s;
    paint();
  }
  app.querySelectorAll('[data-type]').forEach((b) => (b.onclick = () => { view.type = b.dataset.type; paint(); }));
  app.querySelectorAll('.key').forEach((b) => (b.onclick = () => press(b.dataset.k)));
  goBtn.onclick = () => {
    const amt = parseInput(view.input);
    if (!amt || blocker().block) return;
    go('confirm', { cid: c.id, type: view.type, amount: amt, overLimit: !!blocker().overLimit, backInput: view.input });
  };
  keyHandler = (e) => {
    if (/^[\d.]$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('back');
    else if (e.key === 'Enter') goBtn.click();
    else if (e.key === '+') { view.type = 'debt'; paint(); }
    else if (e.key === '-') { view.type = 'payment'; paint(); }
    else if (e.key === 'Escape') go('home');
    else return;
    e.preventDefault();
  };
  paint();
};

/* ---------- customer-facing confirmation (5.2.3–5.2.5, BR-01, BR-04) ---------- */
function commitTxn(c, { type, amount, approval, overLimit, gift }) {
  const t = {
    id: uid(), customerId: c.id, type, amount, createdAt: Date.now(), createdBy: session.userId,
    approval, status: 'active', durationMs: flowStart ? Date.now() - flowStart : null,
    ...(gift ? { gift: true, fromFund: true } : {}),
  };
  db.txns.push(t);
  const label = `${type === 'debt' ? 'חוב' : 'תשלום'} ${fmt(amount)} · ${c.name}`;
  audit(gift ? 'gift_created' : approval === 'override' ? 'txn_override' : 'txn_created', label, { customerId: c.id, txnId: t.id });
  if (overLimit) audit('credit_override', `${c.name}: יתרה ${fmt(balance(c.id))} מעל תקרה ${fmt(c.creditLimit)}`, { customerId: c.id, txnId: t.id });
  save();
  return t;
}

VIEWS.confirm = () => {
  const c = custById(view.cid);
  const prev = balance(c.id);
  const isDebt = view.type === 'debt';
  const next = prev + (isDebt ? view.amount : -view.amount);
  app.innerHTML = `
    <div class="facing"><section class="page split">
      <div class="facing-left">
        <div class="facing-head"><div class="hello">שלום,</div><div class="name">${esc(c.name)}</div>
          <div style="margin-top:6px"><span class="pill ${isDebt ? 'debt' : 'pay'}" style="font-size:15px;padding:4px 12px">${isDebt ? 'רישום חוב חדש' : 'קבלה על תשלום'}</span></div></div>
        ${giftNotice(c.id)}
        <div class="summary">
          <div class="cell"><div class="lbl">יתרה קודמת</div><div class="val num">${fmt(prev)}</div></div>
          <div class="op">${isDebt ? '+' : '−'}</div>
          <div class="cell mid ${isDebt ? 'debt' : 'pay'}"><div class="lbl">${isDebt ? 'סכום הקנייה' : 'סכום ששולם'}</div><div class="val num">${fmt(view.amount)}</div></div>
          <div class="op">=</div>
          <div class="cell new"><div class="lbl">יתרה חדשה</div><div class="val num">${fmt(next)}</div></div>
        </div>
      </div>
      <div class="facing-right">
        <div class="pin-title">${isDebt ? 'לאישור החוב' : 'לאישור קבלת התשלום'} – הקישו את קוד ה-PIN שלכם</div>
        <div id="pad"></div>
        <div class="facing-foot">
          <button class="btn sm" data-cancel>ביטול וחזרה</button>
          ${isOwner() ? '<button class="btn sm danger" data-override title="נרשם ביומן הפעולות">Override – אישור ללא PIN</button>' : ''}
        </div>
      </div>
    </section></div>`;
  const back = () => go('amount', { cid: c.id, type: view.type, input: view.backInput });
  app.querySelector('[data-cancel]').onclick = back;
  const finish = (approval) => {
    if (approval === 'pin') unseenGifts(c.id).forEach((g) => (g.giftSeen = true)); // the customer saw the note; saved by commitTxn
    const t = commitTxn(c, { type: view.type, amount: view.amount, approval, overLimit: view.overLimit });
    const secs = t.durationMs ? ` · ${(t.durationMs / 1000).toFixed(1)} שנ׳` : '';
    showSuccess({
      big: isDebt ? `נרשם חוב ${fmt(view.amount)}` : `התקבל תשלום ${fmt(view.amount)}`,
      small: `${esc(c.name)} · יתרה חדשה ${fmt(balance(c.id))}${secs}${approval === 'override' ? ' · Override' : ''}`,
      then: () => go('home'),
    });
  };
  const ov = app.querySelector('[data-override]');
  if (ov) ov.onclick = () => finish('override');
  mountPinPad(app.querySelector('#pad'), async (pin) => {
    const res = await verifyCustomerPin(c, pin);
    if (res === true) finish('pin');
    return res;
  });
  const prevHandler = keyHandler;
  keyHandler = (e) => { if (e.key === 'Escape' && !e.repeat) { e.preventDefault(); back(); } else prevHandler(e); };
};

/* ---------- recent transactions & cancellation (5.3) ---------- */
function canCancel(t) {
  if (t.status !== 'active') return { ok: false };
  if (t.gift && !isOwner()) return { ok: false, reason: 'מנהל בלבד' };
  const within = Date.now() - t.createdAt <= CANCEL_WINDOW_MS;
  if (within) return { ok: true, needsPin: !isOwner(), within };
  return { ok: isOwner(), needsPin: false, within, reason: 'עברו 15 דק׳ – מנהל בלבד' };
}

function txnRow(t, { showName = true, actions = true } = {}) {
  const c = custById(t.customerId);
  const u = userById(t.createdBy);
  const isDebt = t.type === 'debt';
  const cc = actions ? canCancel(t) : null;
  let btn = '';
  if (actions && t.status === 'active') {
    btn = cc.ok ? `<button class="btn sm danger" data-cancel-txn="${t.id}">ביטול</button>`
      : `<button class="btn sm" disabled title="${esc(cc.reason || '')}">מנהל בלבד</button>`;
  }
  const status = t.status === 'cancelled' ? '<span class="pill cancel">בוטלה</span>' : '';
  // Only the owner sees that a payment was anonymous help; staff see a regular payment.
  const ov = t.gift ? (isOwner() ? ' <span class="pill pay">עזרה בסתר</span>' : '')
    : t.approval === 'override' ? ' <span class="pill warn">Override</span>' : '';
  return `<div class="row ${t.status === 'cancelled' ? 'strike' : ''}">
    <span class="main">
      <span class="title">${showName ? esc(c?.name ?? '—') + ' · ' : ''}<span class="pill ${isDebt ? 'debt' : 'pay'}">${isDebt ? 'חוב' : 'תשלום'}</span>${ov} ${status}</span>
      <span class="sub">${ago(t.createdAt)} · ${esc(u?.name ?? '')}${t.status === 'cancelled' ? ` · בוטלה ${ago(t.cancelledAt)}` : ''}</span>
    </span>
    <span class="bal amt num ${isDebt ? 'owes' : 'credit'}">${isDebt ? '+' : '−'}${fmt(t.amount)}</span>
    ${btn}</div>`;
}

function bindCancelButtons(root, returnTo) {
  root.querySelectorAll('[data-cancel-txn]').forEach((b) => (b.onclick = () => startCancel(b.dataset.cancelTxn, returnTo)));
}

function doCancel(t, method) {
  const c = custById(t.customerId);
  t.status = 'cancelled';
  t.cancelledAt = Date.now();
  t.cancelledBy = session.userId;
  t.cancelMethod = method;
  audit(method === 'pin' ? 'txn_cancelled' : 'txn_cancel_override',
    `${t.type === 'debt' ? 'חוב' : 'תשלום'} ${fmt(t.amount)} · ${c.name}`, { customerId: c.id, txnId: t.id });
  save();
}

function startCancel(txnId, returnTo) {
  const t = db.txns.find((x) => x.id === txnId);
  const cc = canCancel(t);
  if (!cc.ok) return toast(cc.reason || 'לא ניתן לבטל', 'err');
  if (!cc.within && isOwner()) {
    if (!confirm(`לבטל עסקה של ${fmt(t.amount)} ללא PIN לקוח? הפעולה תירשם ביומן.`)) return;
    doCancel(t, 'override');
    toast('העסקה בוטלה (Override)');
    return go(returnTo.name, returnTo);
  }
  go('cancelPin', { txnId, returnTo });
}

VIEWS.cancelPin = () => {
  const t = db.txns.find((x) => x.id === view.txnId);
  const c = custById(t.customerId);
  const ret = () => go(view.returnTo.name, view.returnTo);
  const isDebt = t.type === 'debt';
  app.innerHTML = `
    <div class="facing"><section class="page split">
      <div class="facing-left">
        <div class="facing-head"><div class="hello">ביטול עסקה</div><div class="name">${esc(c.name)}</div></div>
        <div class="summary">
          <div class="cell"><div class="lbl">יתרה נוכחית</div><div class="val num">${fmt(balance(c.id))}</div></div>
          <div class="op">${isDebt ? '−' : '+'}</div>
          <div class="cell mid ${isDebt ? 'debt' : 'pay'}"><div class="lbl">מבוטל: ${isDebt ? 'חוב' : 'תשלום'}</div><div class="val num">${fmt(t.amount)}</div></div>
          <div class="op">=</div>
          <div class="cell new"><div class="lbl">יתרה אחרי ביטול</div><div class="val num">${fmt(balance(c.id) + (isDebt ? -t.amount : t.amount))}</div></div>
        </div>
      </div>
      <div class="facing-right">
        <div class="pin-title">לאישור הביטול – הלקוח מקיש PIN</div>
        <div id="pad"></div>
        <div class="facing-foot">
          <button class="btn sm" data-back>חזרה</button>
          ${isOwner() ? '<button class="btn sm danger" data-override>Override – ביטול ללא PIN</button>' : ''}
        </div>
      </div>
    </section></div>`;
  app.querySelector('[data-back]').onclick = ret;
  const done = (method) => {
    doCancel(t, method);
    showSuccess({ big: 'העסקה בוטלה', small: `${esc(c.name)} · יתרה ${fmt(balance(c.id))}`, cancelled: true, then: ret });
  };
  const ov = app.querySelector('[data-override]');
  if (ov) ov.onclick = () => done('override');
  mountPinPad(app.querySelector('#pad'), async (pin) => {
    if (!canCancel(t).ok) return 'חלון הביטול נסגר – מנהל בלבד';
    const res = await verifyCustomerPin(c, pin);
    if (res === true) done('pin');
    return res;
  });
};

VIEWS.recent = () => {
  const list = [...db.txns].sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
  shell('recent', `
    <h2>עסקאות אחרונות</h2>
    <div class="hint" style="margin-top:-6px">ביטול תוך 15 דק׳ עם PIN הלקוח. אחרי 15 דק׳ – מנהל בלבד. עסקה מבוטלת נשארת בהיסטוריה.</div>
    <div class="list">${list.length ? list.map((t) => txnRow(t)).join('') : '<div class="empty">אין עסקאות עדיין</div>'}</div>`);
  bindCancelButtons(app, { name: 'recent' });
};

/* ---------- customers list & details ---------- */
VIEWS.customers = () => {
  shell('customers', `
    <h2>לקוחות</h2>
    <div class="search"><input id="q" type="search" placeholder="חיפוש לפי שם או טלפון" aria-label="חיפוש">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg></div>
    ${isOwner() ? '<button class="btn primary block" data-new style="margin-bottom:12px">+ פתיחת לקוח חדש</button>' : ''}
    <div id="results" class="list"></div>`);
  const q = app.querySelector('#q'), results = app.querySelector('#results');
  const paint = () => {
    const list = searchCustomers(q.value);
    results.innerHTML = list.map((c) => customerRow(c, { action: 'open' })).join('') || '<div class="empty">אין לקוחות</div>';
    results.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => go('customer', { cid: b.dataset.open })));
  };
  q.oninput = paint;
  const nb = app.querySelector('[data-new]');
  if (nb) nb.onclick = () => go('newCustomer');
  paint();
};

VIEWS.customer = () => {
  const c = custById(view.cid);
  if (!c) return go('customers');
  const b = balance(c.id);
  const txns = db.txns.filter((t) => t.customerId === c.id).sort((a, b2) => b2.createdAt - a.createdAt);
  shell('customers', `
    <button class="back" data-back>→ חזרה</button>
    <div class="card" style="margin-bottom:14px">
      <div class="cust-chip" style="margin-bottom:10px"><span class="avatar">${esc(initials(c.name))}</span>
        <div style="flex:1"><div style="font-weight: 700;font-size:22px">${esc(c.name)} ${c.locked ? '<span class="pill lock">נעול</span>' : ''}</div></div>
        <div class="bal num ${b > 0 ? 'owes' : b < 0 ? 'credit' : 'zero'}" style="font-size:26px">${fmt(b)}</div></div>
      <dl class="kv">
        <dt>טלפון</dt><dd class="num" style="text-align:right">${isOwner() ? esc(c.phone) : '···' + esc(last4(c.phone))}</dd>
        <dt>תקרת אשראי</dt><dd>${c.creditLimit != null ? `<span class="num">${fmt(c.creditLimit)}</span>` : 'ללא'}</dd>
        <dt>לקוח מאז</dt><dd>${new Date(c.createdAt).toLocaleDateString('he-IL')}</dd>
      </dl>
      <div class="btn-row" style="margin-top:14px">
        <button class="btn primary" data-txn>עסקה חדשה</button>
        ${isOwner() ? '<button class="btn" data-reset>איפוס PIN</button><button class="btn" data-limit>שינוי תקרה</button>' : ''}
      </div>
    </div>
    <div class="section-title">היסטוריית עסקאות</div>
    <div class="list">${txns.map((t) => txnRow(t, { showName: false })).join('') || '<div class="empty">אין עסקאות</div>'}</div>`);
  app.querySelector('[data-back]').onclick = () => go('customers');
  app.querySelector('[data-txn]').onclick = () => { flowStart = Date.now(); go('amount', { cid: c.id, type: 'debt', input: '' }); };
  const r = app.querySelector('[data-reset]');
  if (r) r.onclick = () => go('setPin', { mode: 'reset', cid: c.id });
  const l = app.querySelector('[data-limit]');
  if (l) l.onclick = () => {
    const cur = c.creditLimit != null ? String(c.creditLimit / 100) : '';
    const v = prompt('תקרת אשראי בש״ח (ריק = ללא תקרה):', cur);
    if (v === null) return;
    const n = v.trim() === '' ? null : Math.round(parseFloat(v) * 100);
    if (n !== null && (!Number.isFinite(n) || n < 0)) return toast('סכום לא תקין', 'err');
    audit('credit_limit_changed', `${c.name}: ${c.creditLimit != null ? fmt(c.creditLimit) : 'ללא'} → ${n != null ? fmt(n) : 'ללא'}`, { customerId: c.id });
    c.creditLimit = n;
    save();
    render();
  };
  bindCancelButtons(app, { name: 'customer', cid: c.id });
};

/* ---------- new customer (5.1, owner only) ---------- */
VIEWS.newCustomer = () => {
  if (!isOwner()) return go('home');
  const d = view.draft || { name: '', phone: '', limit: '' };
  shell('customers', `
    <button class="back" data-back>→ חזרה</button>
    <h2>פתיחת לקוח חדש</h2>
    <form class="card" id="f" novalidate>
      <div class="field"><label for="n">שם מלא</label><input id="n" required autocomplete="off" value="${esc(d.name)}"></div>
      <div class="field"><label for="p">טלפון נייד</label><input id="p" type="tel" inputmode="numeric" dir="ltr" style="text-align:right" required value="${esc(d.phone)}">
        <span class="note">מזהה ייחודי – לכל טלפון חשבון אחד בלבד</span></div>
      <div class="field"><label for="l">תקרת אשראי בש״ח (אופציונלי)</label><input id="l" inputmode="decimal" dir="ltr" style="text-align:right" value="${esc(d.limit)}"></div>
      <div class="err" id="e"></div>
      <button class="btn primary block lg" type="submit">המשך – הלקוח בוחר PIN</button>
    </form>`);
  app.querySelector('[data-back]').onclick = () => go('customers');
  app.querySelector('#n').focus();
  app.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const name = app.querySelector('#n').value.trim().replace(/\s+/g, ' ');
    const phone = normPhone(app.querySelector('#p').value);
    const limitRaw = app.querySelector('#l').value.trim();
    const err = (m) => (app.querySelector('#e').textContent = m);
    if (name.length < 2) return err('יש להזין שם');
    if (!/^0\d{8,9}$/.test(phone)) return err('מספר טלפון לא תקין (לדוגמה 0521234567)');
    const dup = db.customers.find((c) => normPhone(c.phone) === phone);
    if (dup) return err(`הטלפון כבר רשום על שם ${dup.name}`);
    let creditLimit = null;
    if (limitRaw) {
      creditLimit = Math.round(parseFloat(limitRaw) * 100);
      if (!Number.isFinite(creditLimit) || creditLimit <= 0) return err('תקרה לא תקינה');
    }
    go('setPin', { mode: 'new', draft: { name, phone, creditLimit, limit: limitRaw } });
  };
};

/* ---------- choose / reset PIN (customer enters twice) ---------- */
VIEWS.setPin = () => {
  if (!isOwner()) return go('home');
  const isNew = view.mode === 'new';
  const c = isNew ? null : custById(view.cid);
  const name = isNew ? view.draft.name : c.name;
  let first = null;
  app.innerHTML = `
    <div class="facing"><section class="page">
      <div class="facing-head"><div class="hello">${isNew ? 'ברוכים הבאים' : 'איפוס קוד PIN'}</div><div class="name">${esc(name)}</div></div>
      <div class="pin-title" id="t">בחרו קוד PIN בן 4 ספרות</div>
      <div id="pad"></div>
      <div class="facing-foot"><button class="btn sm" data-back>ביטול</button></div>
    </section></div>`;
  const title = app.querySelector('#t');
  app.querySelector('[data-back]').onclick = () => (isNew ? go('newCustomer', { draft: { ...view.draft, limit: view.draft.limit } }) : go('customer', { cid: c.id }));
  mountPinPad(app.querySelector('#pad'), async (pin) => {
    if (first === null) {
      if (/^(\d)\1{3}$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) return 'קוד פשוט מדי – בחרו קוד אחר';
      first = pin;
      title.textContent = 'הקישו שוב את אותו הקוד לאימות';
      return null;
    }
    if (pin !== first) {
      first = null;
      title.textContent = 'בחרו קוד PIN בן 4 ספרות';
      return 'הקודים לא תואמים – התחילו מחדש';
    }
    const rec = await makePinRecord(pin);
    if (isNew) {
      const { name: n, phone, creditLimit } = view.draft;
      if (db.customers.some((x) => normPhone(x.phone) === phone)) return 'הטלפון כבר רשום';
      const nc = { id: uid(), name: n, phone, creditLimit, failed: 0, locked: false, createdAt: Date.now(), ...rec };
      db.customers.push(nc);
      audit('customer_created', `${n} · ···${last4(phone)}${creditLimit != null ? ' · תקרה ' + fmt(creditLimit) : ''}`, { customerId: nc.id });
      save();
      showSuccess({ big: 'הלקוח נפתח בהצלחה', small: esc(n), then: () => go('customer', { cid: nc.id }) });
    } else {
      Object.assign(c, rec, { failed: 0, locked: false });
      audit('pin_reset', c.name, { customerId: c.id });
      save();
      showSuccess({ big: 'קוד ה-PIN עודכן', small: esc(c.name), then: () => go('customer', { cid: c.id }) });
    }
    return true;
  });
};

/* ---------- anonymous help fund ("עזרה בסתר", owner only) ----------
 * Donor:  give (amount) → givePhone → givePin (own PIN) → giveDone (thank-you). Money goes to the fund.
 * Owner:  fund → giftPick (customer) → giftAmount → giftApprove (owner PIN). Money leaves the fund.
 * Anonymity: a donation and an allocation are never linked. donorId is stored but shown on no screen and
 * written to no log; fund/give screens never show customer names, because the donor may be looking.
 * An allocation is a payment with approval 'override' (BR-01: owner approval, logged) and gift: true. */
const GIFT_PRESETS = [5000, 10000, 20000, 50000];
const HEART = '<svg class="heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21C5 15.5 2 12 2 8.2 2 5.3 4.2 3 7 3c2 0 3.9 1.1 5 2.9C13.1 4.1 15 3 17 3c2.8 0 5 2.3 5 5.2 0 3.8-3 7.3-10 12.8z" fill="currentColor"/></svg>';
const isToday = (t) => new Date(t).toDateString() === new Date().toDateString();
const unseenGifts = (cid) => db.txns.filter((t) => t.gift && !t.giftSeen && t.status === 'active' && t.customerId === cid);
const parseAmount = (raw) => (/^\d{1,5}(\.\d{1,2})?$/.test(raw.trim()) ? parseInput(raw.trim()) : 0);

function fundBalance() {
  let b = 0;
  for (const d of db.donations) if (d.status === 'active') b += d.amount;
  for (const t of db.txns) if (t.fromFund && t.status === 'active') b -= t.amount;
  return b;
}

function giftNotice(cid) {
  const gifts = unseenGifts(cid);
  if (!gifts.length) return '';
  const sum = gifts.reduce((s, t) => s + t.amount, 0);
  return `<div class="gift-note" role="status">${HEART}<div><b>מישהו עזר לך ${gifts.some((t) => isToday(t.createdAt)) ? 'היום' : 'לאחרונה'}</b>
    <span>ירדו <span class="num">${fmt(sum)}</span> מהחוב</span></div></div>`;
}

VIEWS.fund = () => {
  if (!isOwner()) return go('home');
  const bal = fundBalance();
  const moves = [
    ...db.donations.map((d) => ({ at: d.createdAt, amount: d.amount, cancelled: d.status !== 'active', donation: d })),
    ...db.txns.filter((t) => t.fromFund).map((t) => ({ at: t.createdAt, amount: t.amount, cancelled: t.status !== 'active' })),
  ].sort((a, b) => b.at - a.at).slice(0, 60);
  shell('fund', `
    <div class="card fund-card"><div class="gift-icon">${HEART}</div>
      <div class="lbl">קופת עזרה בסתר</div><div class="val num">${fmt(bal)}</div>
      <div class="fund-actions">
        <button class="btn primary lg" data-give>תרומה חדשה</button>
        <button class="btn lg" data-share ${bal > 0 ? '' : 'disabled'}>חלוקה ללקוח</button>
      </div></div>
    <div class="section-title">תנועות בקופה (בלי שמות)</div>
    <div class="list">${moves.map((m) => `
      <div class="row ${m.cancelled ? 'strike' : ''}"><span class="main">
        <span class="title">${m.donation ? 'תרומה התקבלה' : 'חולק ללקוח'}${m.cancelled ? ' <span class="pill cancel">בוטלה</span>' : ''}</span>
        <span class="sub">${ago(m.at)}</span></span>
        <span class="bal amt num ${m.donation ? 'credit' : 'zero'}">${m.donation ? '+' : '−'}${fmt(m.amount)}</span>
        ${m.donation && !m.cancelled ? `<button class="btn sm danger" data-undo="${m.donation.id}" ${bal >= m.amount ? '' : 'disabled title="הכסף כבר חולק"'}>ביטול</button>` : ''}
      </div>`).join('') || '<div class="empty">עוד אין תרומות</div>'}</div>`);
  app.querySelector('[data-give]').onclick = () => go('give');
  app.querySelector('[data-share]').onclick = () => go('giftPick');
  app.querySelectorAll('[data-undo]').forEach((b) => (b.onclick = () => {
    const d = db.donations.find((x) => x.id === b.dataset.undo);
    if (!d || d.status !== 'active' || fundBalance() < d.amount) return toast('הכסף כבר חולק – לא ניתן לבטל', 'err');
    if (!confirm(`לבטל תרומה של ${fmt(d.amount)}? הפעולה תירשם ביומן.`)) return;
    Object.assign(d, { status: 'cancelled', cancelledAt: Date.now(), cancelledBy: session.userId });
    audit('donation_cancelled', `תרומה ${fmt(d.amount)}`);
    save();
    render();
  }));
};

/* --- donor side --- */
VIEWS.give = () => {
  if (!isOwner()) return go('home');
  app.innerHTML = `
    <div class="facing"><section class="page">
      <div class="facing-head"><div class="gift-icon">${HEART}</div><div class="name">עזרה בסתר</div>
        <div class="hello">בחרו סכום. הוא ייכנס לקופה ויעזור למי שצריך, בלי שמות.</div></div>
      <div class="gift-amounts">${GIFT_PRESETS.map((a) => `<button class="btn num" data-amt="${a}">${fmt(a)}</button>`).join('')}</div>
      <form class="card" id="f" novalidate>
        <div class="field"><label for="a">סכום אחר בש״ח</label><input id="a" inputmode="decimal" dir="ltr" style="text-align:right" autocomplete="off"></div>
        <div class="err" id="e" role="alert"></div>
        <button class="btn primary block" type="submit">המשך</button>
      </form>
      <div class="facing-foot" style="margin-top:14px"><button class="btn sm" data-back>ביטול וחזרה</button></div>
    </section></div>`;
  const next = (amount) => go('givePhone', { amount });
  app.querySelectorAll('[data-amt]').forEach((b) => (b.onclick = () => next(Number(b.dataset.amt))));
  app.querySelector('[data-back]').onclick = () => go('fund');
  app.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const amount = parseAmount(app.querySelector('#a').value);
    if (!amount) { app.querySelector('#e').textContent = 'הזינו סכום תקין'; return; }
    next(amount);
  };
};

// The phone picks the account and the PIN proves it: two customers may have the same 4-digit PIN.
VIEWS.givePhone = () => {
  if (!isOwner()) return go('home');
  const { amount } = view;
  app.innerHTML = `
    <div class="facing"><section class="page">
      <div class="facing-head"><div class="gift-icon">${HEART}</div><div class="hello">תרומה של</div><div class="name num">${fmt(amount)}</div></div>
      <form class="card" id="f" novalidate>
        <div class="field"><label for="p">הטלפון שלכם</label><input id="p" type="tel" inputmode="numeric" dir="ltr" style="text-align:right" autocomplete="off" value="${esc(view.phone || '')}">
          <span class="note">הפרטים שלכם לא יוצגו למי שיקבל את העזרה</span></div>
        <div class="err" id="e" role="alert"></div>
        <button class="btn primary block lg" type="submit">המשך לקוד</button>
      </form>
      <div class="facing-foot" style="margin-top:14px"><button class="btn sm" data-back>שינוי סכום</button></div>
    </section></div>`;
  app.querySelector('#p').focus();
  app.querySelector('[data-back]').onclick = () => go('give');
  app.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const phone = normPhone(app.querySelector('#p').value);
    if (!/^0\d{8,9}$/.test(phone)) { app.querySelector('#e').textContent = 'מספר טלפון לא תקין (לדוגמה 0521234567)'; return; }
    go('givePin', { amount, phone });
  };
};

VIEWS.givePin = () => {
  if (!isOwner()) return go('home');
  const { amount, phone } = view;
  app.innerHTML = `
    <div class="facing"><section class="page">
      <div class="facing-head"><div class="gift-icon">${HEART}</div><div class="hello">תרומה של</div><div class="name num">${fmt(amount)}</div></div>
      <div class="pin-title">הקישו את הקוד האישי שלכם לאישור התרומה</div>
      <div id="pad"></div>
      <div class="facing-foot"><button class="btn sm" data-back>חזרה</button></div>
    </section></div>`;
  app.querySelector('[data-back]').onclick = () => go('givePhone', { amount, phone });
  mountPinPad(app.querySelector('#pad'), async (pin) => {
    const donor = db.customers.find((c) => normPhone(c.phone) === phone);
    const res = donor ? await verifyCustomerPin(donor, pin) : 'unknown';
    // Same message for an unknown phone and a wrong PIN, so nobody can test who is a customer here.
    if (res !== true) return donor?.locked ? res : 'הטלפון או הקוד שגויים';
    db.donations.push({ id: uid(), donorId: donor.id, amount, createdAt: Date.now(), createdBy: session.userId, status: 'active' });
    audit('donation_created', `תרומה ${fmt(amount)} נכנסה לקופה`); // no donor name on purpose
    save();
    go('giveDone', { amount, donorName: donor.name });
    return true;
  });
};

VIEWS.giveDone = () => {
  app.innerHTML = `
    <div class="gift-done" role="status">
      <svg class="check" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="56" fill="rgba(255,255,255,.18)"/>
        <path d="M36 62l16 16 32-34" stroke="#fff" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <div class="big">הפעולה בוצעה בהצלחה</div>
      <div class="thanks">תודה רבה, ${esc(view.donorName)}!</div>
      <div>התרומה שלך, <span class="num">${fmt(view.amount)}</span>, נכנסה לקופה.</div>
      <button class="btn lg" data-done>סיום</button>
    </div>`;
  app.querySelector('[data-done]').onclick = () => go('fund');
};

/* --- owner side --- */
VIEWS.giftPick = () => {
  if (!isOwner()) return go('home');
  const rows = db.customers.filter((c) => balance(c.id) > 0).sort((a, b) => balance(b.id) - balance(a.id));
  shell('fund', `
    <button class="back" data-back>→ חזרה לקופה</button>
    <h2>למי לעזור?</h2>
    <div class="hint" style="margin-top:-6px">בקופה <span class="num">${fmt(fundBalance())}</span> · רק אתם רואים את הרשימה</div>
    <div class="list">${rows.map((c) => customerRow(c)).join('') || '<div class="empty">אין לקוחות עם חוב</div>'}</div>`);
  app.querySelector('[data-back]').onclick = () => go('fund');
  app.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = () => go('giftAmount', { cid: b.dataset.pick })));
};

VIEWS.giftAmount = () => {
  const c = custById(view.cid);
  if (!isOwner() || !c) return go('home');
  const { cid } = view;
  const max = Math.min(fundBalance(), balance(cid));
  if (max <= 0) return go('fund');
  shell('fund', `
    <button class="back" data-back>→ בחירת לקוח אחר</button>
    <div class="facing-head"><div class="hello">עזרה בסתר עבור</div><div class="name">${esc(c.name)}</div>
      <div class="hello">חוב <span class="num">${fmt(balance(cid))}</span> · בקופה <span class="num">${fmt(fundBalance())}</span></div></div>
    <form class="card" id="f" novalidate>
      <div class="field"><label for="a">כמה להוריד מהחוב? (עד <span class="num">${fmt(max)}</span>)</label>
        <input id="a" inputmode="decimal" dir="ltr" style="text-align:right" autocomplete="off" value="${(view.amount || max) / 100}"></div>
      <div class="err" id="e" role="alert"></div>
      <button class="btn primary block lg" type="submit">המשך</button>
    </form>`);
  app.querySelector('[data-back]').onclick = () => go('giftPick');
  app.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const amount = parseAmount(app.querySelector('#a').value);
    if (!amount || amount > max) { app.querySelector('#e').textContent = `הזינו סכום עד ${fmt(max)}`; return; }
    go('giftApprove', { cid, amount });
  };
};

VIEWS.giftApprove = () => {
  const c = custById(view.cid);
  if (!isOwner() || !c) return go('home');
  const { amount, cid } = view;
  const prev = balance(cid);
  shell('fund', `
    <button class="back" data-back>→ שינוי סכום</button>
    <div class="facing-head"><div class="hello">עזרה בסתר עבור</div><div class="name">${esc(c.name)}</div></div>
    <div class="summary">
      <div class="cell"><div class="lbl">חוב היום</div><div class="val num">${fmt(prev)}</div></div>
      <div class="op">−</div>
      <div class="cell mid pay"><div class="lbl">מהקופה</div><div class="val num">${fmt(amount)}</div></div>
      <div class="op">=</div>
      <div class="cell new"><div class="lbl">חוב חדש</div><div class="val num">${fmt(prev - amount)}</div></div>
    </div>
    <div class="pin-title">הקישו קוד מנהל לאישור</div>
    <div id="pad"></div>`);
  app.querySelector('[data-back]').onclick = () => go('giftAmount', { cid, amount });
  mountPinPad(app.querySelector('#pad'), async (pin) => {
    if (!(await checkPin(me(), pin))) {
      audit('pin_failed', 'קוד מנהל שגוי באישור עזרה בסתר');
      save();
      return 'קוד מנהל שגוי';
    }
    // Re-read: another device may have changed the data meanwhile.
    if (balance(cid) < amount || fundBalance() < amount) return 'החוב או הקופה השתנו – בחרו סכום מחדש';
    flowStart = null;
    commitTxn(custById(cid), { type: 'payment', amount, approval: 'override', gift: true });
    showSuccess({ big: 'העזרה נרשמה', small: `${esc(c.name)} · חוב חדש ${fmt(balance(cid))}`, then: () => go('customer', { cid }) });
    return true;
  });
};

/* ---------- owner: balances report + premium teaser ---------- */
VIEWS.report = () => {
  if (!isOwner()) return go('home');
  const rows = db.customers.map((c) => ({ c, b: balance(c.id) })).sort((a, b) => b.b - a.b);
  const total = rows.reduce((s, r) => s + Math.max(0, r.b), 0);
  const debtors = rows.filter((r) => r.b > 0);
  const weekAgo = Date.now() - 7 * 864e5;
  const recent = db.txns.filter((t) => t.status === 'active' && t.createdAt > weekAgo);
  const timed = db.txns.filter((t) => t.durationMs);
  const avg = timed.length ? timed.reduce((s, t) => s + t.durationMs, 0) / timed.length / 1000 : null;
  const overrides = db.txns.filter((t) => t.approval === 'override').length;
  const pinShare = db.txns.length ? Math.round(((db.txns.length - overrides) / db.txns.length) * 100) : 100;
  shell('report', `
    <h2>דוח יתרות</h2>
    <div class="stats">
      <div class="card stat"><div class="lbl">סה״כ חוב פתוח</div><div class="val num" style="color:var(--debt)">${fmt(total)}</div></div>
      <div class="card stat"><div class="lbl">לקוחות עם חוב</div><div class="val num">${debtors.length}</div></div>
      <div class="card stat"><div class="lbl">עסקאות ב-7 ימים</div><div class="val num">${recent.length}</div></div>
      <div class="card stat"><div class="lbl">זמן עסקה ממוצע (יעד &lt; 7 שנ׳)</div><div class="val num">${avg != null ? avg.toFixed(1) + ' שנ׳' : '—'}</div></div>
      <div class="card stat"><div class="lbl">עסקאות שאושרו ב-PIN</div><div class="val num">${pinShare}%</div></div>
    </div>
    <div class="card premium" style="margin-bottom:16px">
      <h3>תזכורות SMS אוטומטיות <span class="pill warn">פרימיום</span></h3>
      <div style="color:var(--muted);font-size:15px;margin-bottom:10px">שליחה אוטומטית ב-10 לחודש לכל לקוח עם יתרת חוב, כולל לינק לתשלום מרחוק שמעדכן את היתרה באפליקציה.</div>
      <button class="btn primary" data-premium>שדרוג לפרימיום</button>
    </div>
    <div class="section-title">לקוחות לפי יתרה</div>
    <div class="list">${rows.map(({ c }) => customerRow(c, { action: 'open' })).join('')}</div>`);
  app.querySelector('[data-premium]').onclick = () => toast('תזכורות SMS וסליקה זמינות במסלול פרימיום (לא פעיל באב-טיפוס)');
  app.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => go('customer', { cid: b.dataset.open })));
};

/* ---------- owner: audit log ---------- */
VIEWS.audit = () => {
  if (!isOwner()) return go('home');
  const list = [...db.audit].sort((a, b) => b.at - a.at).slice(0, 200);
  const important = new Set(['txn_override', 'txn_cancel_override', 'credit_override', 'customer_locked', 'pin_reset']);
  shell('audit', `
    <h2>יומן פעולות (Audit Log)</h2>
    <div class="hint" style="margin-top:-6px">כל פעולה במערכת נרשמת כאן ואינה ניתנת למחיקה.</div>
    <div class="list">${list.map((a) => `
      <div class="row"><span class="main">
        <span class="title"><span class="pill ${important.has(a.action) ? 'warn' : a.action === 'pin_failed' ? 'lock' : 'pay'}">${ACTION_LABEL[a.action] || a.action}</span> ${esc(a.details)}</span>
        <span class="sub">${when(a.at)} · ${esc(userById(a.userId)?.name ?? 'מערכת')}</span></span></div>`).join('')}</div>`);
};

/* ================= boot ================= */
async function boot() {
  if (!window.crypto?.subtle) {
    app.innerHTML = '<div class="center"><div class="card login">יש לפתוח את האפליקציה דרך https או localhost (נדרש להצפנת PIN).</div></div>';
    return;
  }
  db = load();
  if (!db) { db = await seed(); save(); }
  try { session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { session = null; }
  if (session && !userById(session.userId)) session = null;
  go(session ? 'home' : 'login');

  // Multi-device simulation: another tab/device wrote → refresh passive screens.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY || !e.newValue) return;
    db = upgrade(JSON.parse(e.newValue));
    if (['recent', 'customers', 'customer', 'report', 'audit', 'fund'].includes(view.name)) render();
    else if (view.name === 'home') {
      const q = app.querySelector('#q');
      if (q && !q.value) render();
    }
  });
  // Keep "ago" labels and 15-min cancel windows fresh.
  setInterval(() => { if (view.name === 'recent') render(); }, 30000);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
boot();
