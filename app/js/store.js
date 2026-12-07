// Data layer. SupabaseStore = real shared sync. DemoStore (?demo=1) = local-only preview, used for testing.
import { applySpend, round2 } from './logic.js';

const ERRORS = [
  [/Invalid login credentials/i, 'מייל או סיסמה שגויים'],
  [/Email not confirmed/i, 'צריך לאשר את המייל (בדקו את תיבת הדואר) ואז להתחבר'],
  [/User already registered/i, 'כבר קיים משתמש עם המייל הזה – התחברו במקום להירשם'],
  [/Password should be|New password should be different/i, 'הסיסמה קצרה מדי (לפחות 6 תווים) או זהה לסיסמה הקודמת'],
  [/same as the old password|should be different/i, 'בחרו סיסמה שונה מהסיסמה הקודמת'],
  [/Auth session missing|Not authenticated/i, 'פג תוקף השחזור. שלחו קישור חדש מהמסך של שכחתי סיסמה'],
  [/already in a household/i, 'המשתמש כבר שייך למשק בית'],
  [/invalid or expired invite/i, 'קוד ההזמנה לא תקין, כבר נוצל או שפג תוקפו'],
  [/amount exceeds balance/i, 'הסכום גדול מהיתרה בשובר'],
  [/does not exist|Could not find the (function|table)|schema cache/i, 'מסד הנתונים עוד לא הוגדר (צריך להריץ את קובץ ה-SQL פעם אחת – ראו README)'],
  [/Failed to fetch|NetworkError|Load failed/i, 'אין חיבור לשרת. בדקו אינטרנט ונסו שוב'],
  [/rate limit/i, 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות'],
];

export function friendlyError(e) {
  const msg = (e && (e.message || e.error_description || e.msg)) || String(e);
  for (const [re, he] of ERRORS) if (re.test(msg)) return he;
  return msg;
}

function check({ data, error }) {
  if (error) throw error;
  return data;
}

export class SupabaseStore {
  constructor(url, anonKey) {
    this.mode = 'supabase';
    this.sb = window.supabase.createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  }
  async getUser() { const { data } = await this.sb.auth.getSession(); return data.session ? data.session.user : null; }
  onAuthChange(cb) { this.sb.auth.onAuthStateChange((e, sess) => cb(e, sess ? sess.user : null)); }
  async signIn(email, password) { check(await this.sb.auth.signInWithPassword({ email, password })); }
  async signUp(email, password) {
    const redirectTo = location.origin + location.pathname;
    const d = check(await this.sb.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } }));
    return { needsConfirm: !d.session };
  }
  async resetPassword(email) {
    check(await this.sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
  }
  async updatePassword(password) {
    check(await this.sb.auth.updateUser({ password }));
  }
  async signOut() { await this.sb.auth.signOut(); }

  async getMembership(userId) {
    const m = check(await this.sb.from('vw_members').select('household_id, display_name').eq('user_id', userId).maybeSingle());
    if (!m) return null;
    const household = check(await this.sb.from('vw_households').select('*').eq('id', m.household_id).single());
    const members = check(await this.sb.from('vw_members').select('user_id, display_name, joined_at').eq('household_id', m.household_id));
    return { household, members, me: m };
  }
  async createHousehold(p) {
    return check(await this.sb.rpc('vw_create_household', {
      p_id: p.id, p_name: p.name, p_display_name: p.displayName, p_kdf_salt: p.salt, p_kdf_iterations: p.iterations, p_key_check: p.keyCheck,
    }));
  }
  async joinHousehold(code, displayName) { return check(await this.sb.rpc('vw_join_household', { p_code: code, p_display_name: displayName })); }
  async createInvite(hid) { return check(await this.sb.rpc('vw_create_invite', { p_household: hid })); }
  async updateDisplayName(userId, name) { check(await this.sb.from('vw_members').update({ display_name: name }).eq('user_id', userId)); }

  async listVouchers(hid) { return check(await this.sb.from('vw_vouchers').select('*').eq('household_id', hid)); }
  async listEvents(voucherId) {
    return check(await this.sb.from('vw_voucher_events').select('*').eq('voucher_id', voucherId).order('created_at', { ascending: false }).limit(50));
  }
  async insertVoucher(row) { return check(await this.sb.from('vw_vouchers').insert(row).select().single()); }
  async updateVoucher(id, patch, householdId) {
    const v = check(await this.sb.from('vw_vouchers').update(patch).eq('id', id).select().single());
    const { data: u } = await this.sb.auth.getUser();
    await this.sb.from('vw_voucher_events').insert({ voucher_id: id, household_id: householdId, kind: 'edited', balance_after: v.balance, actor: u.user.id });
    return v;
  }
  async deleteVoucher(id) { check(await this.sb.from('vw_vouchers').delete().eq('id', id)); }
  async spend(id, amount) { return check(await this.sb.rpc('vw_spend', { p_voucher: id, p_amount: amount })); }
  async setBalance(id, balance, kind = 'balance_set') { return check(await this.sb.rpc('vw_set_balance', { p_voucher: id, p_balance: balance, p_kind: kind })); }
  async setStatus(id, status) { return check(await this.sb.rpc('vw_set_status', { p_voucher: id, p_status: status })); }

  subscribe(hid, onChange) {
    const ch = this.sb.channel(`vw-${hid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vw_vouchers', filter: `household_id=eq.${hid}` }, (p) => onChange('vouchers', p))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'vw_voucher_events', filter: `household_id=eq.${hid}` }, (p) => onChange('events', p))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vw_members', filter: `household_id=eq.${hid}` }, (p) => onChange('members', p))
      .subscribe();
    return () => this.sb.removeChannel(ch);
  }

  // EXPERIMENTAL – only called when the user enabled it in settings AND pressed the button.
  async buymeBalance(serialNumber, expiryDate) {
    const { data, error } = await this.sb.functions.invoke('vw-buyme-balance', { body: { serialNumber, expiryDate } });
    if (error) throw new Error('הבדיקה האוטומטית לא זמינה כרגע');
    if (!data || !data.ok || typeof data.balance !== 'number') throw new Error('BuyMe לא החזירו יתרה');
    return data.balance;
  }
}

// ---------- Demo (local only, never synced) ----------
const DEMO_KEY = 'vw-demo-db';
const uuid = () => globalThis.crypto.randomUUID();

export class DemoStore {
  constructor() {
    this.mode = 'demo';
    this.listeners = [];
    window.addEventListener('storage', (e) => { if (e.key === DEMO_KEY) this.listeners.forEach((f) => f('vouchers', null)); });
  }
  db() { return JSON.parse(localStorage.getItem(DEMO_KEY) || '{"user":null,"users":{},"households":[],"members":[],"invites":[],"vouchers":[],"events":[]}'); }
  save(db) { localStorage.setItem(DEMO_KEY, JSON.stringify(db)); this.listeners.forEach((f) => f('vouchers', null)); }
  async getUser() { return this.db().user; }
  onAuthChange(cb) { this.authCb = cb; }
  async signIn(email) { const db = this.db(); db.users[email] = db.users[email] || uuid(); db.user = { id: db.users[email], email }; this.save(db); this.authCb && this.authCb('SIGNED_IN', db.user); }
  async signUp(email, pw) { await this.signIn(email, pw); return { needsConfirm: false }; }
  async resetPassword(email) { if (!String(email || '').includes('@')) throw new Error('Invalid login credentials'); }
  async updatePassword(password) { if (!password || String(password).length < 6) throw new Error('Password should be at least 6 characters'); }
  async signOut() { const db = this.db(); db.user = null; this.save(db); this.authCb && this.authCb('SIGNED_OUT', null); }
  async getMembership(userId) {
    const db = this.db();
    const me = db.members.find((m) => m.user_id === userId);
    if (!me) return null;
    return { household: db.households.find((h) => h.id === me.household_id), members: db.members.filter((m) => m.household_id === me.household_id), me };
  }
  async createHousehold(p) {
    const db = this.db();
    if (db.members.some((m) => m.user_id === db.user.id)) throw new Error('already in a household');
    const h = { id: p.id, name: p.name, kdf_salt: p.salt, kdf_iterations: p.iterations, key_check: p.keyCheck, created_by: db.user.id };
    db.households.push(h);
    db.members.push({ household_id: h.id, user_id: db.user.id, display_name: p.displayName, joined_at: new Date().toISOString() });
    this.save(db); return h;
  }
  async joinHousehold(code, displayName) {
    const db = this.db();
    const inv = db.invites.find((i) => i.code === code.trim().toUpperCase() && !i.used_by);
    if (!inv) throw new Error('invalid or expired invite');
    if (db.members.some((m) => m.user_id === db.user.id)) throw new Error('already in a household');
    inv.used_by = db.user.id;
    db.members.push({ household_id: inv.household_id, user_id: db.user.id, display_name: displayName, joined_at: new Date().toISOString() });
    this.save(db); return db.households.find((h) => h.id === inv.household_id);
  }
  async createInvite(hid) { const db = this.db(); const code = uuid().replace(/-/g, '').slice(0, 8).toUpperCase(); db.invites.push({ code, household_id: hid }); this.save(db); return code; }
  async updateDisplayName(userId, name) { const db = this.db(); db.members.filter((m) => m.user_id === userId).forEach((m) => { m.display_name = name; }); this.save(db); }
  async listVouchers(hid) { return this.db().vouchers.filter((v) => v.household_id === hid); }
  async listEvents(id) { return this.db().events.filter((e) => e.voucher_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at)); }
  ev(db, v, kind, amount = null) { db.events.push({ id: uuid(), voucher_id: v.id, household_id: v.household_id, kind, amount, balance_after: v.balance, actor: db.user.id, created_at: new Date().toISOString() }); }
  async insertVoucher(row) { const db = this.db(); const v = { status: 'active', created_by: db.user.id, created_at: new Date().toISOString(), ...row }; db.vouchers.push(v); this.ev(db, v, 'created', v.original_amount); this.save(db); return v; }
  async updateVoucher(id, patch) { const db = this.db(); const v = db.vouchers.find((x) => x.id === id); Object.assign(v, patch); this.ev(db, v, 'edited'); this.save(db); return v; }
  async deleteVoucher(id) { const db = this.db(); db.vouchers = db.vouchers.filter((v) => v.id !== id); db.events = db.events.filter((e) => e.voucher_id !== id); this.save(db); }
  async spend(id, amount) {
    const db = this.db(); const v = db.vouchers.find((x) => x.id === id);
    const r = applySpend(v.balance, amount);
    v.balance = r.balance; this.ev(db, v, 'spent', round2(amount));
    if (r.fullyUsed) { v.status = 'used'; this.ev(db, v, 'used_up'); }
    this.save(db); return v;
  }
  async setBalance(id, balance, kind = 'balance_set') { const db = this.db(); const v = db.vouchers.find((x) => x.id === id); v.balance = round2(balance); v.status = balance > 0.005 ? 'active' : 'used'; this.ev(db, v, kind); this.save(db); return v; }
  async setStatus(id, status) { const db = this.db(); const v = db.vouchers.find((x) => x.id === id); v.status = status; if (status === 'used') v.balance = 0; this.ev(db, v, status === 'used' ? 'used_up' : 'restored'); this.save(db); return v; }
  subscribe(_hid, onChange) { this.listeners.push(onChange); return () => { this.listeners = this.listeners.filter((f) => f !== onChange); }; }
  async buymeBalance() { throw new Error('לא זמין במצב הדגמה'); }
}
