// Pure balance / expiry / sorting logic (no DOM, no network) – unit tested in tests/.
export const EPS = 0.005;
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Accepts "1,234.50", "₪ 50", "50.5" etc. Returns a number with 2 decimals or null if invalid.
export function parseAmount(input) {
  if (input === null || input === undefined) return null;
  const s = String(input).replace(/[₪,\s]/g, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return round2(Number(s));
}

// Spend `amount` from `balance`. Throws on invalid input; returns { balance, fullyUsed }.
export function applySpend(balance, amount) {
  const b = round2(balance);
  const a = round2(amount);
  if (!(a > 0)) throw new Error('הסכום צריך להיות גדול מאפס');
  if (a > b + EPS) throw new Error('הסכום גדול מהיתרה בשובר');
  const next = Math.max(0, round2(b - a));
  return { balance: next, fullyUsed: next <= EPS };
}

export function validateVoucher({ original, balance }) {
  if (original !== null && original !== undefined && !(original >= 0)) return 'סכום מקורי לא תקין';
  if (balance === null || balance === undefined || !(balance >= 0)) return 'יתרה לא תקינה';
  if (original !== null && original !== undefined && balance > original + EPS) return 'היתרה לא יכולה להיות גדולה מהסכום המקורי';
  return null;
}

// Local-calendar day difference between today and an ISO date (YYYY-MM-DD). Negative = expired.
export function daysUntil(expiry, today = new Date()) {
  if (!expiry) return null;
  const [y, m, d] = String(expiry).slice(0, 10).split('-').map(Number);
  const e = Date.UTC(y, m - 1, d);
  const t = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((e - t) / 86400000);
}

export function expiryStatus(expiry, today = new Date()) {
  const days = daysUntil(expiry, today);
  if (days === null) return { level: 'none', days: null, label: 'ללא תוקף' };
  if (days < 0) return { level: 'expired', days, label: 'פג תוקף' };
  if (days === 0) return { level: 'urgent', days, label: 'פג היום!' };
  if (days === 1) return { level: 'urgent', days, label: 'פג מחר' };
  if (days <= 7) return { level: 'urgent', days, label: `עוד ${days} ימים` };
  if (days <= 30) return { level: 'soon', days, label: `עוד ${days} ימים` };
  return { level: 'ok', days, label: formatDate(expiry) };
}

export function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

const isActive = (v) => v.status === 'active';

// Active vouchers first by soonest expiry; no-expiry after; expired at the end. Ties: larger balance first.
export function sortVouchers(list, today = new Date()) {
  const rank = (v) => {
    const d = daysUntil(v.expiry, today);
    if (d === null) return [1, 0];
    if (d < 0) return [2, -d];
    return [0, d];
  };
  return [...list].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    return ra[0] - rb[0] || ra[1] - rb[1] || (Number(b.balance) || 0) - (Number(a.balance) || 0);
  });
}

// Usable balance per issuer (active, not expired, balance > 0). Returns [{ issuer, total, count }] sorted by total desc.
export function totalsByIssuer(list, today = new Date()) {
  const map = new Map();
  for (const v of list) {
    if (!isActive(v)) continue;
    const d = daysUntil(v.expiry, today);
    if (d !== null && d < 0) continue;
    const bal = Number(v.balance) || 0;
    if (bal <= EPS) continue;
    const cur = map.get(v.issuer) || { issuer: v.issuer, total: 0, count: 0 };
    cur.total = round2(cur.total + bal);
    cur.count += 1;
    map.set(v.issuer, cur);
  }
  return [...map.values()].sort((a, b) => b.total - a.total);
}

export const grandTotal = (totals) => round2(totals.reduce((s, t) => s + t.total, 0));

// Vouchers that need attention: active, positive balance, expiring within `withinDays` (incl. today).
export function dueReminders(list, today = new Date(), withinDays = 30) {
  return sortVouchers(
    list.filter((v) => {
      if (!isActive(v) || !(Number(v.balance) > EPS)) return false;
      const d = daysUntil(v.expiry, today);
      return d !== null && d >= 0 && d <= withinDays;
    }),
    today,
  );
}

// Free-text search over non-secret fields (label, issuer name, amounts).
export function searchVouchers(list, query, issuerName = (id) => id) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter((v) =>
    [v.label, issuerName(v.issuer), v.issuer, String(v.balance ?? ''), String(v.original_amount ?? '')]
      .some((f) => String(f || '').toLowerCase().includes(q)));
}

export const formatILS = (n) =>
  new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 }).format(Number(n) || 0);

// Groups a code for readability: "1234567890123456" -> "1234 5678 9012 3456".
export const groupCode = (code) => String(code || '').replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ');

// iCalendar file with alarms 30/7/1 days before expiry (works with iPhone Calendar and Google Calendar).
export function buildIcs({ uid, title, expiry, url }, alarmDays = [30, 7, 1]) {
  const ymd = String(expiry).slice(0, 10).replace(/-/g, '');
  const [y, m, d] = String(expiry).slice(0, 10).split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10).replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s) => String(s).replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//voucher-wallet//HE', 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', `UID:${uid}@voucher-wallet`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${ymd}`, `DTEND;VALUE=DATE:${next}`,
    `SUMMARY:${esc(`פג תוקף: ${title}`)}`,
    ...(url ? [`URL:${url}`] : []),
  ];
  for (const days of alarmDays) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`השובר "${title}" פג בעוד ${days} ימים`)}`,
      `TRIGGER:-P${days - 1}DT15H`, 'END:VALARM');
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}
