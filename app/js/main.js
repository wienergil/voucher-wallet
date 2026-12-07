import { deriveKey, randomSalt, makeKeyCheck, verifyKey, encryptJSON, decryptJSON, voucherAad, checkPassphrase, KDF_ITERATIONS } from './crypto.js';
import { saveKey, loadKey, clearKeys } from './keystore.js';
import { ISSUERS, issuerById } from './issuers.js';
import {
  parseAmount, applySpend, validateVoucher, expiryStatus, sortVouchers, totalsByIssuer, grandTotal,
  dueReminders, searchVouchers, formatILS, groupCode, buildIcs, formatDate,
} from './logic.js';
import { SupabaseStore, DemoStore, friendlyError } from './store.js';
import { parseAuthParams, authErrorMessage, clearAuthParams } from './auth-url.js';
import { $, $$, esc, toast, copyText, openSheet, closeSheet, busy, fmtDateTime } from './ui.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const APP_URL = location.origin + location.pathname;
const LS_BUYME = 'vw-buyme-live';

const S = {
  store: null, user: null, m: null, key: null,
  vouchers: [], secrets: new Map(), tab: 'active', issuerFilter: null, query: '',
  unsub: null, pendingCheck: null, openId: null, installPrompt: null,
};
const app = $('#app');

if (params.get('join')) sessionStorage.setItem('vw-join', params.get('join').toUpperCase());

// ---------------- boot ----------------
async function boot() {
  if ('serviceWorker' in navigator && !DEMO) navigator.serviceWorker.register('sw.js').catch(() => {});
  const incoming = parseAuthParams(location.href);
  const linkError = authErrorMessage(incoming);
  if (linkError) clearAuthParams();

  const C = window.VW_CONFIG || {};
  if (DEMO) S.store = new DemoStore();
  else if (C.SUPABASE_URL && C.SUPABASE_ANON_KEY && window.supabase) S.store = new SupabaseStore(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);
  else return renderFatal('חסרות הגדרות חיבור לשרת (config.js).');
  S.store.onAuthChange((event, u) => {
    if (event === 'PASSWORD_RECOVERY') {
      S.recovery = true;
      clearAuthParams();
      renderNewPassword();
      return;
    }
    if (!u && S.user && !S.recovery) { S.user = null; route(); }
  });
  if (DEMO && incoming.type === 'recovery') {
    S.recovery = true;
    clearAuthParams();
    return renderNewPassword();
  }
  if (linkError) return renderForgot('', linkError);
  await route();
}

async function route() {
  try {
    if (S.recovery) return renderNewPassword();
    S.user = await S.store.getUser();
    if (!S.user) return renderAuth();
    S.m = await S.store.getMembership(S.user.id);
    if (!S.m) return renderSetup();
    S.key = await loadKey(S.m.household.id).catch(() => null);
    if (!S.key || !(await verifyKey(S.key, S.m.household.id, S.m.household.key_check))) { S.key = null; return renderUnlock(); }
    await enterApp();
  } catch (e) {
    renderFatal(friendlyError(e));
  }
}

function shell(inner, cls = '') {
  app.innerHTML = `${DEMO ? '<div class="demo-bar">מצב הדגמה – הנתונים נשמרים רק בדפדפן הזה ולא מסתנכרנים</div>' : ''}<main class="${cls}">${inner}</main>`;
}

function renderFatal(msg) {
  shell(`<div class="center-card card"><div class="logo">🎁</div><h1>ארנק שוברים</h1><p class="error">${esc(msg)}</p>
    <button class="btn" data-act="reload">נסו שוב</button>
    ${S.user ? '<button class="btn ghost" data-act="signout">התנתקות</button>' : ''}</div>`, 'narrow');
}

// ---------------- auth ----------------
function renderAuth(mode = 'signin', msg = '') {
  shell(`<div class="center-card card">
    <div class="logo">🎁</div><h1>ארנק שוברים</h1>
    <p class="muted">כל השוברים של המשפחה במקום אחד, מוצפנים.</p>
    <form id="authForm" class="form" autocomplete="on">
      <label>מייל<input name="email" type="email" required autocomplete="email" inputmode="email" dir="ltr"></label>
      <label>סיסמת התחברות<input name="password" type="password" required minlength="6" autocomplete="${mode === 'signin' ? 'current-password' : 'new-password'}" dir="ltr"></label>
      ${msg ? `<p class="${msg.startsWith('✓') ? 'ok' : 'error'}">${esc(msg)}</p>` : ''}
      <button class="btn" type="submit">${mode === 'signin' ? 'התחברות' : 'הרשמה'}</button>
    </form>
    ${mode === 'signin' ? '<button class="link" data-act="forgot">שכחתי סיסמה</button>' : ''}
    <button class="link" data-act="authmode" data-mode="${mode === 'signin' ? 'signup' : 'signin'}">${mode === 'signin' ? 'אין לך משתמש? הרשמה' : 'כבר רשום? התחברות'}</button>
    <p class="fine">סיסמת ההתחברות שונה מהסיסמה המשפחתית שמצפינה את הקודים.</p>
  </div>`, 'narrow');
  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target); const btn = e.target.querySelector('button');
    busy(btn, true);
    try {
      if (mode === 'signin') { await S.store.signIn(f.get('email').trim(), f.get('password')); await route(); }
      else {
        const r = await S.store.signUp(f.get('email').trim(), f.get('password'));
        if (r.needsConfirm) return renderAuth('signin', '✓ נשלח מייל אישור. לחצו על הקישור במייל ואז התחברו כאן.');
        await route();
      }
    } catch (err) { renderAuth(mode, friendlyError(err)); }
  };
}

// ---------------- forgot / new password ----------------
function renderForgot(email = '', msg = '') {
  const ok = msg.startsWith('✓');
  shell(`<div class="center-card card">
    <div class="logo">🔑</div><h1>שחזור סיסמה</h1>
    <p class="muted">נשלח קישור למייל. לחצו עליו באותו הטלפון, ואז בחרו סיסמת התחברות חדשה. (זה לא הסיסמה המשפחתית שמפענחת את הקודים.)</p>
    <form id="forgotForm" class="form" autocomplete="on">
      <label>מייל<input name="email" type="email" required autocomplete="email" inputmode="email" dir="ltr" value="${esc(email)}" autofocus></label>
      ${msg ? `<p class="${ok ? 'ok' : 'error'}">${esc(msg)}</p>` : ''}
      <button class="btn" type="submit">שליחת קישור</button>
    </form>
    <button class="link" data-act="authmode" data-mode="signin">חזרה להתחברות</button>
  </div>`, 'narrow');
  $('#forgotForm').onsubmit = async (e) => {
    e.preventDefault();
    const mail = new FormData(e.target).get('email').trim();
    const btn = e.target.querySelector('button[type=submit]');
    busy(btn, true, 'שולח…');
    try {
      await S.store.resetPassword(mail);
      renderForgot(mail, '✓ אם קיים משתמש עם המייל הזה, נשלח קישור. בדקו גם בספאם. אם הקישור הישן פג – זה הקישור החדש.');
    } catch (err) { renderForgot(mail, friendlyError(err)); }
  };
}

function renderNewPassword(msg = '') {
  shell(`<div class="center-card card">
    <div class="logo">🔐</div><h1>בחרו סיסמה חדשה</h1>
    <p class="muted">סיסמת ההתחברות לאפליקציה (לפחות 6 תווים). הסיסמה המשפחתית לא משתנה.</p>
    <form id="newPassForm" class="form" autocomplete="on">
      <label>סיסמה חדשה<input name="password" type="password" required minlength="6" autocomplete="new-password" dir="ltr" autofocus></label>
      <label>שוב, לאימות<input name="password2" type="password" required minlength="6" autocomplete="new-password" dir="ltr"></label>
      ${msg ? `<p class="error">${esc(msg)}</p>` : ''}
      <button class="btn" type="submit">שמירת סיסמה חדשה</button>
    </form>
    <button class="link" data-act="cancel-recovery">ביטול והתחברות מחדש</button>
  </div>`, 'narrow');
  $('#newPassForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const pw = f.get('password');
    if (pw !== f.get('password2')) return renderNewPassword('הסיסמאות לא תואמות');
    if (pw.length < 6) return renderNewPassword('הסיסמה צריכה לפחות 6 תווים');
    const btn = e.target.querySelector('button[type=submit]');
    busy(btn, true, 'שומר…');
    try {
      await S.store.updatePassword(pw);
      S.recovery = false;
      toast('הסיסמה עודכנה', 'ok');
      await route();
    } catch (err) { renderNewPassword(friendlyError(err)); }
  };
}

// ---------------- household setup ----------------
function renderSetup(msg = '') {
  const join = sessionStorage.getItem('vw-join') || '';
  shell(`<div class="card">
      <h1>ברוכים הבאים 👋</h1>
      <p class="muted">מחוברים כ-<span dir="ltr">${esc(S.user.email)}</span>. עכשיו צריך משק בית משותף.</p>
      ${msg ? `<p class="error">${esc(msg)}</p>` : ''}
    </div>
    <form id="joinForm" class="card form ${join ? 'highlight' : ''}">
      <h2>הצטרפות עם קוד הזמנה</h2>
      <p class="muted">קיבלתם קוד מבן/בת הזוג? הזינו אותו יחד עם הסיסמה המשפחתית.</p>
      <label>קוד הזמנה<input name="code" required value="${esc(join)}" dir="ltr" autocapitalize="characters" autocomplete="off" class="mono"></label>
      <label>השם שלי<input name="display" required maxlength="40" placeholder="למשל: גיל"></label>
      <label>סיסמה משפחתית<input name="pass" type="password" required autocomplete="off" dir="ltr"></label>
      <button class="btn" type="submit">הצטרפות</button>
    </form>
    <form id="createForm" class="card form">
      <h2>יצירת משק בית חדש</h2>
      <label>שם משק הבית<input name="name" required maxlength="60" value="משפחת וינר"></label>
      <label>השם שלי<input name="display" required maxlength="40" placeholder="למשל: גיל"></label>
      <label>סיסמה משפחתית (לפחות 10 תווים)<input name="pass" type="password" required minlength="10" autocomplete="new-password" dir="ltr"></label>
      <label>שוב, לאימות<input name="pass2" type="password" required autocomplete="new-password" dir="ltr"></label>
      <p class="warn">🔐 הסיסמה המשפחתית מצפינה את קודי השוברים בטלפון. היא לא נשמרת בשרת ואין דרך לשחזר אותה – שמרו אותה במקום בטוח ושתפו אותה רק פנים אל פנים.</p>
      <button class="btn" type="submit">יצירה</button>
    </form>
    <button class="link" data-act="signout">התנתקות</button>`, 'narrow');

  $('#createForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target); const btn = e.target.querySelector('button[type=submit]');
    const pass = f.get('pass');
    const bad = checkPassphrase(pass);
    if (bad) return toast(bad, 'error');
    if (pass !== f.get('pass2')) return toast('הסיסמאות לא תואמות', 'error');
    busy(btn, true, 'מצפין…');
    try {
      const id = crypto.randomUUID();
      const salt = randomSalt();
      const key = await deriveKey(pass, salt, KDF_ITERATIONS);
      const keyCheck = await makeKeyCheck(key, id);
      await S.store.createHousehold({ id, name: f.get('name').trim(), displayName: f.get('display').trim(), salt, iterations: KDF_ITERATIONS, keyCheck });
      await saveKey(id, key);
      await route();
    } catch (err) { busy(btn, false); renderSetup(friendlyError(err)); }
  };
  $('#joinForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target); const btn = e.target.querySelector('button[type=submit]');
    busy(btn, true, 'מצטרף…');
    try {
      const h = await S.store.joinHousehold(f.get('code'), f.get('display').trim());
      sessionStorage.removeItem('vw-join');
      const key = await deriveKey(f.get('pass'), h.kdf_salt, h.kdf_iterations);
      if (await verifyKey(key, h.id, h.key_check)) await saveKey(h.id, key);
      else toast('הצטרפתם! אבל הסיסמה המשפחתית שגויה – נסו שוב', 'error');
      await route();
    } catch (err) { busy(btn, false); renderSetup(friendlyError(err)); }
  };
}

// ---------------- unlock ----------------
function renderUnlock(msg = '') {
  shell(`<div class="center-card card">
    <div class="logo">🔐</div><h1>${esc(S.m.household.name)}</h1>
    <p class="muted">הזינו את הסיסמה המשפחתית כדי לפתוח את הקודים במכשיר הזה. צריך לעשות את זה פעם אחת בכל מכשיר.</p>
    <form id="unlockForm" class="form">
      <label>סיסמה משפחתית<input name="pass" type="password" required autocomplete="off" dir="ltr" autofocus></label>
      ${msg ? `<p class="error">${esc(msg)}</p>` : ''}
      <button class="btn" type="submit">פתיחה</button>
    </form>
    <button class="link" data-act="signout">התנתקות</button>
  </div>`, 'narrow');
  $('#unlockForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); busy(btn, true, 'בודק…');
    const h = S.m.household;
    const key = await deriveKey(new FormData(e.target).get('pass'), h.kdf_salt, h.kdf_iterations);
    if (!(await verifyKey(key, h.id, h.key_check))) return renderUnlock('סיסמה משפחתית שגויה');
    await saveKey(h.id, key);
    await route();
  };
}

// ---------------- main app ----------------
async function enterApp() {
  await reloadVouchers();
  renderHome();
  if (S.unsub) S.unsub();
  let t;
  S.unsub = S.store.subscribe(S.m.household.id, (kind) => {
    clearTimeout(t);
    t = setTimeout(async () => {
      if (kind === 'members') S.m = (await S.store.getMembership(S.user.id)) || S.m;
      await reloadVouchers();
      refreshViews();
    }, 250);
  });
}

async function reloadVouchers() {
  const list = await S.store.listVouchers(S.m.household.id);
  await Promise.all(list.map(async (v) => {
    const cached = S.secrets.get(v.id);
    if (cached && cached.ct === v.secret_ct) return;
    try { S.secrets.set(v.id, { ct: v.secret_ct, ...(await decryptJSON(S.key, v.secret_ct, voucherAad(v.id))) }); }
    catch { S.secrets.set(v.id, { ct: v.secret_ct, error: true }); }
  }));
  S.vouchers = list;
}

function refreshViews() {
  if ($('#home')) renderHome(true);
  const sheet = $('#sheet');
  if (sheet && S.openId && sheet.dataset.view === 'detail') {
    if (S.vouchers.some((v) => v.id === S.openId)) openDetail(S.openId, true);
  }
}

const memberName = (uid) => (S.m.members.find((x) => x.user_id === uid) || {}).display_name || 'מישהו';
const byId = (id) => S.vouchers.find((v) => v.id === id);

function voucherCard(v) {
  const iss = issuerById(v.issuer);
  const st = expiryStatus(v.expiry);
  const orig = Number(v.original_amount) || 0;
  const pct = orig > 0 ? Math.max(0, Math.min(100, (Number(v.balance) / orig) * 100)) : 100;
  return `<button class="vcard" data-act="open" data-id="${v.id}" style="--c:${iss.color}">
    <div class="vtop"><span class="vissuer">${esc(iss.name)}</span>
      ${v.status === 'used' ? '<span class="badge used">נוצל</span>' : `<span class="badge ${st.level}">${esc(st.label)}</span>`}</div>
    <div class="vlabel">${esc(v.label)}</div>
    <div class="vbal"><strong>${formatILS(v.balance)}</strong>${orig ? `<span class="muted"> מתוך ${formatILS(orig)}</span>` : ''}</div>
    ${orig ? `<div class="bar"><span style="width:${pct}%"></span></div>` : ''}
  </button>`;
}

function renderHome(keepScroll = false) {
  const y = window.scrollY;
  const active = S.vouchers.filter((v) => v.status === 'active');
  const used = S.vouchers.filter((v) => v.status === 'used');
  const totals = totalsByIssuer(S.vouchers);
  const due = dueReminders(S.vouchers);
  let list = S.tab === 'active' ? sortVouchers(active) : [...used].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  if (S.issuerFilter) list = list.filter((v) => v.issuer === S.issuerFilter);
  list = searchVouchers(list, S.query, (id) => issuerById(id).name);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);

  shell(`<div id="home">
    <header class="top">
      <div><div class="hh">${esc(S.m.household.name)}</div><div class="muted small">${S.m.members.map((x) => esc(x.display_name)).join(' · ')}</div></div>
      <button class="icon-btn" data-act="settings" aria-label="הגדרות">⚙️</button>
    </header>
    ${!standalone && !DEMO && ios && !localStorage.getItem('vw-hide-install') ? `<div class="banner info">📲 להתקנה: לחצו על <b>שיתוף</b> ⬆️ ואז <b>"הוספה למסך הבית"</b> <button class="x" data-act="hideinstall" aria-label="סגירה">✕</button></div>` : ''}
    ${S.installPrompt ? '<button class="banner info as-btn" data-act="install">📲 התקנת האפליקציה בטלפון</button>' : ''}
    ${due.length ? `<div class="banner warn"><div><b>⏰ ${due.length === 1 ? 'שובר אחד פג' : `${due.length} שוברים פגים`} ב-30 הימים הקרובים</b></div>
      ${due.slice(0, 3).map((v) => `<button class="due" data-act="open" data-id="${v.id}">${esc(v.label)} · ${formatILS(v.balance)} · ${esc(expiryStatus(v.expiry).label)}</button>`).join('')}</div>` : ''}
    <section class="summary card">
      <div class="muted small">סה״כ זמין לשימוש</div>
      <div class="grand">${formatILS(grandTotal(totals))}</div>
      <div class="chips">${totals.map((t) => { const i = issuerById(t.issuer); return `<button class="chip ${S.issuerFilter === t.issuer ? 'on' : ''}" data-act="filter" data-issuer="${t.issuer}" style="--c:${i.color}"><i></i>${esc(i.name)} <b>${formatILS(t.total)}</b></button>`; }).join('')}
      ${S.issuerFilter ? '<button class="chip clear" data-act="filter" data-issuer="">הכל ✕</button>' : ''}</div>
    </section>
    <input id="search" class="search" type="search" placeholder="🔍 חיפוש לפי שם או ספק" value="${esc(S.query)}" autocomplete="off">
    <div class="tabs" role="tablist">
      <button role="tab" class="${S.tab === 'active' ? 'on' : ''}" data-act="tab" data-tab="active">פעילים (${active.length})</button>
      <button role="tab" class="${S.tab === 'used' ? 'on' : ''}" data-act="tab" data-tab="used">ארכיון (${used.length})</button>
    </div>
    <div class="list">${list.map(voucherCard).join('') || `<div class="empty">${S.vouchers.length ? 'אין שוברים להצגה' : 'עוד אין שוברים. לחצו על + כדי להוסיף את הראשון 🎁'}</div>`}</div>
    <button class="fab" data-act="add" aria-label="הוספת שובר">+</button>
  </div>`);
  const s = $('#search');
  s.oninput = () => { S.query = s.value; const pos = s.selectionStart; renderHome(true); const n = $('#search'); n.focus(); n.setSelectionRange(pos, pos); };
  if (keepScroll) window.scrollTo(0, y);
}

// ---------------- voucher detail ----------------
async function openDetail(id, refresh = false) {
  const v = byId(id); if (!v) return closeSheet();
  S.openId = id;
  const iss = issuerById(v.issuer);
  const sec = S.secrets.get(id) || {};
  const st = expiryStatus(v.expiry);
  const buymeLive = v.issuer === 'buyme' && localStorage.getItem(LS_BUYME) === '1' && !DEMO;
  const html = `<div class="sheet-head" style="--c:${iss.color}">
      <div><div class="vissuer">${esc(iss.name)}</div><h2>${esc(v.label)}</h2></div>
      <button class="icon-btn" data-act="close" aria-label="סגירה">✕</button></div>
    <div class="detail-bal"><strong>${formatILS(v.balance)}</strong>${v.original_amount ? `<span class="muted"> מתוך ${formatILS(v.original_amount)}</span>` : ''}</div>
    <div class="detail-meta">${v.status === 'used' ? '<span class="badge used">נוצל – בארכיון</span>' : `<span class="badge ${st.level}">${esc(st.label)}</span>`}
      ${v.expiry ? `<span class="muted small">תוקף: ${formatDate(v.expiry)}</span>` : ''}</div>
    ${sec.error ? '<p class="error">לא ניתן לפענח את הקוד – ייתכן שהוצפן בסיסמה משפחתית אחרת.</p>' : ''}
    <button class="btn big" data-act="checkout" data-id="${id}" ${sec.error ? 'disabled' : ''}>🛒 הצגה בקופה</button>
    <div class="grid2">
      ${v.status === 'active' ? `<button class="btn soft" data-act="spend" data-id="${id}">➖ ניצלתי חלק</button>
      <button class="btn soft" data-act="usedup" data-id="${id}">✅ נוצל במלואו</button>` : `<button class="btn soft" data-act="restore" data-id="${id}">↩️ החזרה לפעילים</button>`}
      ${iss.balanceUrl ? `<button class="btn soft" data-act="check" data-id="${id}" ${sec.error ? 'disabled' : ''}>🔎 בדיקת יתרה באתר</button>` : ''}
      <button class="btn soft" data-act="setbal" data-id="${id}">✏️ עדכון יתרה</button>
      ${buymeLive ? `<button class="btn soft" data-act="buyme" data-id="${id}">⚡ משיכת יתרה מ-BuyMe (ניסיוני)</button>` : ''}
      ${v.expiry ? `<button class="btn soft" data-act="ics" data-id="${id}">📅 תזכורת ביומן</button>` : ''}
      <button class="btn soft" data-act="edit" data-id="${id}">⚙️ עריכה</button>
    </div>
    ${sec.notes ? `<div class="notes"><b>הערות:</b> ${esc(sec.notes)}</div>` : ''}
    <h3>היסטוריה</h3><ul class="history" id="history"><li class="muted">טוען…</li></ul>
    <button class="link danger" data-act="delete" data-id="${id}">מחיקת השובר</button>`;
  let w = $('#sheet');
  if (refresh && w) w.querySelector('.sheet').innerHTML = html;
  else w = openSheet(html, { onClose: () => { S.openId = null; } });
  w.dataset.view = 'detail';
  try {
    const evs = await S.store.listEvents(id);
    const h = $('#history'); if (!h) return;
    h.innerHTML = evs.map((e) => `<li><span>${esc(eventText(e))}</span><span class="muted small">${esc(fmtDateTime(e.created_at))}</span></li>`).join('') || '<li class="muted">אין עדיין</li>';
  } catch { /* ignore */ }
}

function eventText(e) {
  const who = memberName(e.actor);
  const bal = e.balance_after !== null && e.balance_after !== undefined ? ` · יתרה ${formatILS(e.balance_after)}` : '';
  switch (e.kind) {
    case 'created': return `${who} הוסיף/ה את השובר${bal}`;
    case 'spent': return `${who} ניצל/ה ${formatILS(e.amount)}${bal}`;
    case 'balance_set': return `${who} עדכן/ה יתרה${bal}`;
    case 'balance_checked': return `${who} בדק/ה יתרה באתר${bal}`;
    case 'used_up': return `${who} סימן/ה שנוצל במלואו`;
    case 'restored': return `${who} החזיר/ה לפעילים${bal}`;
    case 'edited': return `${who} ערך/ה פרטים${bal}`;
    default: return e.kind;
  }
}

// ---------------- checkout (show code) ----------------
function openCheckout(id) {
  const v = byId(id); const sec = S.secrets.get(id) || {};
  const payload = (sec.barcode || sec.code || '').trim();
  const w = openSheet(`<div class="checkout">
    <div class="sheet-head"><div><div class="vissuer">${esc(issuerById(v.issuer).name)}</div><h2>${esc(v.label)}</h2></div>
      <button class="icon-btn" data-act="close" aria-label="סגירה">✕</button></div>
    <div class="co-bal">יתרה: <b>${formatILS(v.balance)}</b></div>
    <div class="code-big mono" dir="ltr">${esc(groupCode(sec.code))}</div>
    <button class="btn soft" data-act="copy" data-what="code" data-id="${id}">📋 העתקת הקוד</button>
    ${sec.pin ? `<div class="pin">PIN / CVV: <span class="mono" id="pinVal" data-hidden="1">••••</span>
      <button class="link" data-act="pin" data-id="${id}">הצגה</button><button class="link" data-act="copy" data-what="pin" data-id="${id}">העתקה</button></div>` : ''}
    <div class="code-tabs"><button class="on" data-act="codefmt" data-fmt="bar">ברקוד</button><button data-act="codefmt" data-fmt="qr">QR</button></div>
    <div class="code-img" id="codeImg"></div>
    <p class="fine">הגבירו את בהירות המסך לסריקה בקופה.</p>
    ${v.status === 'active' ? `<button class="btn" data-act="spend" data-id="${id}">סיימתי – עדכון כמה ניצלתי</button>` : ''}
  </div>`, { full: true });
  w.dataset.view = 'checkout';
  w.dataset.id = id;
  drawCode('bar', payload);
}

function drawCode(fmt, payload) {
  const box = $('#codeImg'); if (!box) return;
  $$('.code-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.fmt === fmt));
  if (!payload) { box.innerHTML = '<p class="muted">אין קוד</p>'; return; }
  try {
    if (fmt === 'qr') {
      const q = window.qrcode(0, 'M'); q.addData(payload); q.make();
      box.innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    } else {
      box.innerHTML = '<svg id="bc"></svg>';
      window.JsBarcode('#bc', payload, { format: 'CODE128', displayValue: false, height: 90, margin: 8, width: 2 });
    }
  } catch { box.innerHTML = '<p class="muted">לא ניתן להציג ברקוד לקוד הזה – השתמשו ב-QR או בקוד המספרי</p>'; }
}

// ---------------- spend / balance ----------------
function openSpend(id) {
  const v = byId(id);
  const w = openSheet(`<form id="spendForm" class="form">
    <div class="sheet-head"><h2>כמה ניצלת?</h2><button type="button" class="icon-btn" data-act="close" aria-label="סגירה">✕</button></div>
    <p class="muted">${esc(v.label)} · יתרה נוכחית ${formatILS(v.balance)}</p>
    <label>סכום בש״ח<input name="amount" inputmode="decimal" required autocomplete="off" class="amount" autofocus></label>
    <button type="button" class="link" data-act="spendall">ניצלתי את כל היתרה</button>
    <p class="muted small" id="spendPreview"></p>
    <button class="btn" type="submit">שמירה</button></form>`);
  w.dataset.view = 'spend';
  const inp = $('input[name=amount]', w);
  inp.oninput = () => {
    const a = parseAmount(inp.value);
    try { $('#spendPreview').textContent = a ? `יתרה חדשה: ${formatILS(applySpend(v.balance, a).balance)}` : ''; }
    catch (e) { $('#spendPreview').textContent = e.message; }
  };
  $('[data-act=spendall]', w).onclick = () => { inp.value = String(v.balance); inp.oninput(); };
  $('#spendForm').onsubmit = async (e) => {
    e.preventDefault();
    const a = parseAmount(inp.value);
    try { if (a === null) throw new Error('סכום לא תקין'); applySpend(v.balance, a); } catch (err) { return toast(err.message, 'error'); }
    const btn = e.target.querySelector('button[type=submit]'); busy(btn, true);
    try {
      const nv = await S.store.spend(id, a);
      await reloadVouchers();
      toast(nv.status === 'used' ? 'השובר נוצל במלואו ועבר לארכיון ✅' : `נשמר. יתרה: ${formatILS(nv.balance)}`, 'ok');
      closeSheet(); renderHome(true);
      if (nv.status === 'active') openDetail(id);
    } catch (err) { busy(btn, false); toast(friendlyError(err), 'error'); }
  };
}

function openSetBalance(id, kind = 'balance_set') {
  const v = byId(id);
  const w = openSheet(`<form id="balForm" class="form">
    <div class="sheet-head"><h2>${kind === 'balance_checked' ? 'מה היתרה שראיתם באתר?' : 'עדכון יתרה'}</h2><button type="button" class="icon-btn" data-act="close" aria-label="סגירה">✕</button></div>
    <p class="muted">${esc(v.label)} · יתרה רשומה ${formatILS(v.balance)}</p>
    <label>יתרה בש״ח<input name="bal" inputmode="decimal" required autocomplete="off" class="amount" value="${esc(v.balance)}" autofocus></label>
    <button class="btn" type="submit">שמירה</button>
    ${kind === 'balance_checked' ? '<button type="button" class="link" data-act="close">היתרה לא השתנתה</button>' : ''}</form>`);
  w.dataset.view = 'balance';
  $('#balForm').onsubmit = async (e) => {
    e.preventDefault();
    const b = parseAmount(new FormData(e.target).get('bal'));
    if (b === null) return toast('סכום לא תקין', 'error');
    const btn = e.target.querySelector('button[type=submit]'); busy(btn, true);
    try { await S.store.setBalance(id, b, kind); await reloadVouchers(); toast('היתרה עודכנה', 'ok'); closeSheet(); renderHome(true); openDetail(id); }
    catch (err) { busy(btn, false); toast(friendlyError(err), 'error'); }
  };
}

async function checkBalance(id) {
  const v = byId(id); const iss = issuerById(v.issuer); const sec = S.secrets.get(id) || {};
  const ok = sec.code ? await copyText(sec.code.replace(/\s+/g, '')) : false;
  S.pendingCheck = id;
  window.open(iss.balanceUrl, '_blank', 'noopener');
  toast(ok ? 'הקוד הועתק – הדביקו אותו באתר' : 'פתחנו את האתר', 'ok');
  if (iss.hint) setTimeout(() => toast(iss.hint), 3000);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.pendingCheck) {
    const id = S.pendingCheck; S.pendingCheck = null;
    if (byId(id)) setTimeout(() => openSetBalance(id, 'balance_checked'), 300);
  }
});

async function buymeLive(id, btn) {
  const v = byId(id); const sec = S.secrets.get(id) || {};
  if (!v.expiry) return toast('צריך תאריך תפוגה כדי לבדוק ב-BuyMe', 'error');
  busy(btn, true, 'בודק מול BuyMe…');
  try {
    const bal = await S.store.buymeBalance(sec.code.replace(/\s+/g, ''), v.expiry);
    busy(btn, false);
    if (confirm(`BuyMe מחזירים יתרה של ${formatILS(bal)}. לעדכן?`)) {
      await S.store.setBalance(id, bal, 'balance_checked'); await reloadVouchers(); renderHome(true); openDetail(id);
    }
  } catch (err) {
    busy(btn, false);
    toast(`${friendlyError(err)} – פותחים בדיקה ידנית`, 'error');
    setTimeout(() => checkBalance(id), 1200);
  }
}

// ---------------- add / edit ----------------
function openForm(id = null) {
  const v = id ? byId(id) : null;
  const sec = id ? S.secrets.get(id) || {} : {};
  const cur = v ? v.issuer : '';
  const w = openSheet(`<form id="vForm" class="form" autocomplete="off">
    <div class="sheet-head"><h2>${v ? 'עריכת שובר' : 'שובר חדש'}</h2><button type="button" class="icon-btn" data-act="close" aria-label="סגירה">✕</button></div>
    <div class="issuers">${ISSUERS.map((i) => `<label class="iss" style="--c:${i.color}"><input type="radio" name="issuer" value="${i.id}" ${cur === i.id ? 'checked' : ''} required><span>${esc(i.name)}</span></label>`).join('')}</div>
    <label>שם / תיאור<input name="label" required maxlength="80" value="${esc(v ? v.label : '')}" placeholder="למשל: BuyMe מהעבודה"></label>
    <label>קוד השובר / מספר כרטיס<input name="code" required dir="ltr" class="mono" value="${esc(sec.code || '')}" autocomplete="off" autocorrect="off" spellcheck="false"></label>
    <div class="row2">
      <label>PIN / CVV <span class="muted small">(אם יש)</span><input name="pin" dir="ltr" class="mono" value="${esc(sec.pin || '')}" autocomplete="off"></label>
      <label>תוקף<input name="expiry" type="date" value="${esc(v && v.expiry ? v.expiry : '')}"></label>
    </div>
    <div class="row2">
      <label>סכום מקורי ₪<input name="original" inputmode="decimal" value="${esc(v && v.original_amount !== null ? v.original_amount : '')}"></label>
      <label>יתרה נוכחית ₪<input name="balance" inputmode="decimal" value="${esc(v ? v.balance : '')}" placeholder="כמו המקורי"></label>
    </div>
    <details ${sec.barcode || sec.notes ? 'open' : ''}><summary>עוד (ברקוד שונה, הערות)</summary>
      <label>תוכן ברקוד <span class="muted small">(רק אם שונה מהקוד)</span><input name="barcode" dir="ltr" class="mono" value="${esc(sec.barcode || '')}"></label>
      <label>הערות <span class="muted small">(מוצפן)</span><textarea name="notes" rows="2">${esc(sec.notes || '')}</textarea></label>
    </details>
    <p class="fine">🔐 הקוד, ה-PIN, הברקוד וההערות מוצפנים בטלפון לפני השליחה לשרת.</p>
    <button class="btn" type="submit">${v ? 'שמירה' : 'הוספה'}</button></form>`);
  w.dataset.view = 'form';
  const f = $('#vForm');
  f.addEventListener('change', (e) => {
    if (e.target.name === 'issuer' && !f.label.value) f.label.value = issuerById(e.target.value).name;
  });
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = new FormData(f);
    const original = d.get('original').trim() ? parseAmount(d.get('original')) : null;
    if (d.get('original').trim() && original === null) return toast('סכום מקורי לא תקין', 'error');
    const balance = d.get('balance').trim() ? parseAmount(d.get('balance')) : original;
    if (balance === null) return toast('צריך יתרה או סכום מקורי', 'error');
    const bad = validateVoucher({ original, balance });
    if (bad) return toast(bad, 'error');
    const btn = f.querySelector('button[type=submit]'); busy(btn, true, 'מצפין ושומר…');
    try {
      const vid = v ? v.id : crypto.randomUUID();
      const secret = { code: d.get('code').trim(), pin: d.get('pin').trim(), barcode: d.get('barcode').trim(), notes: d.get('notes').trim() };
      const secret_ct = await encryptJSON(S.key, secret, voucherAad(vid));
      const row = { issuer: d.get('issuer'), label: d.get('label').trim(), secret_ct, original_amount: original, balance, expiry: d.get('expiry') || null };
      if (v) {
        if (balance > 0.005 && v.status === 'used') row.status = 'active';
        await S.store.updateVoucher(vid, row, S.m.household.id);
      } else {
        await S.store.insertVoucher({ id: vid, household_id: S.m.household.id, status: balance > 0.005 ? 'active' : 'used', ...row });
      }
      await reloadVouchers();
      closeSheet(); renderHome(true); toast(v ? 'נשמר' : 'השובר נוסף 🎉', 'ok');
      openDetail(vid);
    } catch (err) { busy(btn, false); toast(friendlyError(err), 'error'); }
  };
}

// ---------------- settings ----------------
function openSettings() {
  const me = S.m.members.find((x) => x.user_id === S.user.id) || {};
  const w = openSheet(`<div class="sheet-head"><h2>הגדרות</h2><button class="icon-btn" data-act="close" aria-label="סגירה">✕</button></div>
    <section class="set"><h3>משק הבית</h3>
      <ul class="members">${S.m.members.map((x) => `<li>👤 ${esc(x.display_name)}${x.user_id === S.user.id ? ' <span class="muted small">(אני)</span>' : ''}</li>`).join('')}</ul>
      <form id="nameForm" class="inline"><input name="n" value="${esc(me.display_name || '')}" maxlength="40" aria-label="השם שלי"><button class="btn soft small">עדכון שם</button></form>
      <button class="btn" data-act="invite">➕ הזמנת בן/בת הזוג</button>
      <div id="inviteBox"></div>
    </section>
    <section class="set"><h3>בדיקת יתרה אוטומטית ב-BuyMe (ניסיוני)</h3>
      <label class="switch"><input type="checkbox" id="buymeToggle" ${localStorage.getItem(LS_BUYME) === '1' ? 'checked' : ''}><span>הפעלה במכשיר הזה</span></label>
      <p class="fine">כשמופעל, יופיע בשוברי BuyMe כפתור שמושך את היתרה דרך שרת הביניים שלנו (Supabase). לצורך הבדיקה השרת רואה את קוד השובר לרגע (לא שומר ולא רושם אותו). זה לא ממשק רשמי של BuyMe ועלול להפסיק לעבוד – אז תיפתח בדיקה ידנית.</p>
    </section>
    <section class="set"><h3>אבטחה</h3>
      <p class="fine">הקודים מוצפנים (AES-256-GCM) במפתח שנגזר מהסיסמה המשפחתית ונשמר במכשיר בלבד, בצורה שאי אפשר לייצא.</p>
      <button class="btn soft" data-act="lock">🔒 שכחת המפתח במכשיר הזה</button>
      <button class="btn ghost" data-act="signout">התנתקות</button>
    </section>
    <p class="fine center">מחובר כ-<span dir="ltr">${esc(S.user.email || '')}</span> · ארנק שוברים v1</p>`);
  w.dataset.view = 'settings';
  $('#buymeToggle').onchange = (e) => { localStorage.setItem(LS_BUYME, e.target.checked ? '1' : '0'); toast(e.target.checked ? 'הופעל' : 'כובה'); };
  $('#nameForm').onsubmit = async (e) => {
    e.preventDefault(); const n = new FormData(e.target).get('n').trim(); if (!n) return;
    try { await S.store.updateDisplayName(S.user.id, n); S.m = await S.store.getMembership(S.user.id); toast('השם עודכן', 'ok'); openSettings(); }
    catch (err) { toast(friendlyError(err), 'error'); }
  };
}

async function createInvite(btn) {
  busy(btn, true);
  try {
    const code = await S.store.createInvite(S.m.household.id);
    busy(btn, false);
    const link = `${APP_URL}?join=${code}`;
    $('#inviteBox').innerHTML = `<div class="invite"><div class="muted small">קוד הזמנה (חד-פעמי, בתוקף 7 ימים)</div>
      <div class="code-big mono" dir="ltr">${esc(code)}</div>
      <button class="btn soft" data-act="share" data-link="${esc(link)}">📤 שליחת קישור הזמנה</button>
      <p class="fine">⚠️ את הסיסמה המשפחתית אמרו בעל-פה או במקום בטוח – לא באותה הודעה עם הקישור.</p></div>`;
  } catch (err) { busy(btn, false); toast(friendlyError(err), 'error'); }
}

function downloadIcs(id) {
  const v = byId(id);
  const ics = buildIcs({ uid: v.id, title: `${v.label} (${issuerById(v.issuer).name})`, expiry: v.expiry, url: APP_URL });
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = 'voucher-expiry.ics'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('נוצרה תזכורת – 30, 7 ויום לפני', 'ok');
}

// ---------------- events ----------------
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const { act, id } = el.dataset;
  switch (act) {
    case 'reload': return location.reload();
    case 'authmode': return renderAuth(el.dataset.mode);
    case 'forgot': {
      const mail = document.querySelector('#authForm input[name=email]')?.value || '';
      return renderForgot(mail.trim());
    }
    case 'cancel-recovery':
      S.recovery = false;
      try { await S.store.signOut(); } catch { /* ignore */ }
      S.user = null;
      return renderAuth('signin');
    case 'signout': if (S.unsub) S.unsub(); closeSheet(); await S.store.signOut(); S.user = null; return route();
    case 'close': return closeSheet();
    case 'open': return openDetail(id);
    case 'add': return openForm();
    case 'edit': return openForm(id);
    case 'settings': return openSettings();
    case 'tab': S.tab = el.dataset.tab; return renderHome();
    case 'filter': S.issuerFilter = el.dataset.issuer && S.issuerFilter !== el.dataset.issuer ? el.dataset.issuer : null; return renderHome(true);
    case 'checkout': return openCheckout(id);
    case 'codefmt': { const sec = S.secrets.get($('#sheet').dataset.id) || {}; return drawCode(el.dataset.fmt, (sec.barcode || sec.code || '').trim()); }
    case 'copy': { const sec = S.secrets.get(id) || {}; const val = el.dataset.what === 'pin' ? sec.pin : (sec.code || '').replace(/\s+/g, ''); return toast((await copyText(val || '')) ? 'הועתק ✓' : 'ההעתקה נכשלה', 'ok'); }
    case 'pin': { const p = $('#pinVal'); const sec = S.secrets.get(id) || {}; const hidden = p.dataset.hidden === '1'; p.textContent = hidden ? sec.pin : '••••'; p.dataset.hidden = hidden ? '0' : '1'; el.textContent = hidden ? 'הסתרה' : 'הצגה'; return; }
    case 'spend': return openSpend(id);
    case 'setbal': return openSetBalance(id);
    case 'check': return checkBalance(id);
    case 'buyme': return buymeLive(id, el);
    case 'ics': return downloadIcs(id);
    case 'usedup':
      if (!confirm('לסמן שהשובר נוצל במלואו ולהעביר לארכיון?')) return;
      try { await S.store.setStatus(id, 'used'); await reloadVouchers(); closeSheet(); renderHome(true); toast('הועבר לארכיון ✅', 'ok'); } catch (err) { toast(friendlyError(err), 'error'); }
      return;
    case 'restore':
      try { await S.store.setStatus(id, 'active'); await reloadVouchers(); renderHome(true); openDetail(id, true); toast('הוחזר לפעילים – עדכנו יתרה', 'ok'); openSetBalance(id); } catch (err) { toast(friendlyError(err), 'error'); }
      return;
    case 'delete':
      if (!confirm('למחוק את השובר לצמיתות (כולל ההיסטוריה)?')) return;
      try { await S.store.deleteVoucher(id); await reloadVouchers(); closeSheet(); renderHome(true); toast('נמחק'); } catch (err) { toast(friendlyError(err), 'error'); }
      return;
    case 'invite': return createInvite(el);
    case 'share': {
      const link = el.dataset.link;
      if (navigator.share) { try { await navigator.share({ title: 'ארנק שוברים', text: 'הצטרפות לארנק השוברים המשפחתי', url: link }); } catch { /* cancelled */ } }
      else toast((await copyText(link)) ? 'הקישור הועתק' : link);
      return;
    }
    case 'lock':
      if (!confirm('למחוק את מפתח ההצפנה מהמכשיר? תצטרכו להזין שוב את הסיסמה המשפחתית.')) return;
      await clearKeys(); S.secrets.clear(); closeSheet(); return route();
    case 'hideinstall': localStorage.setItem('vw-hide-install', '1'); return renderHome(true);
    case 'install': if (S.installPrompt) { S.installPrompt.prompt(); S.installPrompt = null; renderHome(true); } return;
    default:
  }
});

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installPrompt = e; if ($('#home')) renderHome(true); });

boot();
