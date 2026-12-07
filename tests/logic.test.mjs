import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, applySpend, validateVoucher, daysUntil, expiryStatus, sortVouchers, totalsByIssuer, grandTotal, dueReminders, searchVouchers, groupCode, buildIcs } from '../app/js/logic.js';

const today = new Date(2026, 11, 7); // 7 Dec 2026, local time

test('parseAmount', () => {
  assert.equal(parseAmount('150'), 150);
  assert.equal(parseAmount('1,234.5'), 1234.5);
  assert.equal(parseAmount('₪ 99.90'), 99.9);
  assert.equal(parseAmount('0.1'), 0.1);
  for (const bad of ['', 'abc', '-5', '1.234', null, '1e3']) assert.equal(parseAmount(bad), null, String(bad));
});

test('applySpend: partial, exact, float-safe and invalid', () => {
  assert.deepEqual(applySpend(200, 50), { balance: 150, fullyUsed: false });
  assert.deepEqual(applySpend(200, 200), { balance: 0, fullyUsed: true });
  assert.deepEqual(applySpend(0.3, 0.1), { balance: 0.2, fullyUsed: false });
  assert.deepEqual(applySpend(100.1, 100.1), { balance: 0, fullyUsed: true });
  assert.throws(() => applySpend(100, 0));
  assert.throws(() => applySpend(100, -1));
  assert.throws(() => applySpend(100, 100.02));
});

test('validateVoucher', () => {
  assert.equal(validateVoucher({ original: 200, balance: 150 }), null);
  assert.equal(validateVoucher({ original: null, balance: 150 }), null);
  assert.ok(validateVoucher({ original: 100, balance: 150 }));
  assert.ok(validateVoucher({ original: 100, balance: null }));
});

test('daysUntil / expiryStatus', () => {
  assert.equal(daysUntil('2026-12-07', today), 0);
  assert.equal(daysUntil('2026-12-08', today), 1);
  assert.equal(daysUntil('2026-12-06', today), -1);
  assert.equal(daysUntil('2027-03-29', today), 112); // crosses DST change
  assert.equal(expiryStatus(null, today).level, 'none');
  assert.equal(expiryStatus('2026-12-01', today).level, 'expired');
  assert.equal(expiryStatus('2026-12-07', today).label, 'פג היום!');
  assert.equal(expiryStatus('2026-12-10', today).level, 'urgent');
  assert.equal(expiryStatus('2026-12-30', today).level, 'soon');
  assert.equal(expiryStatus('2027-06-01', today).level, 'ok');
});

const V = (id, issuer, balance, expiry, status = 'active') => ({ id, issuer, label: id, balance, original_amount: 200, expiry, status });
const list = [
  V('noexp', 'buyme', 50, null), V('late', 'htz', 300, '2027-05-01'), V('soon', 'buyme', 100, '2026-12-20'),
  V('expired', 'max', 80, '2026-11-01'), V('used', 'htz', 0, '2026-12-15', 'used'), V('zero', 'htz', 0, '2027-01-01'),
];

test('sortVouchers: soonest expiry first, no-expiry next, expired last', () => {
  assert.deepEqual(sortVouchers(list, today).map((v) => v.id), ['used', 'soon', 'zero', 'late', 'noexp', 'expired']);
});

test('totalsByIssuer: only active, unexpired, positive balances', () => {
  const t = totalsByIssuer(list, today);
  assert.deepEqual(t, [{ issuer: 'htz', total: 300, count: 1 }, { issuer: 'buyme', total: 150, count: 2 }]);
  assert.equal(grandTotal(t), 450);
  assert.equal(grandTotal(totalsByIssuer([V('a', 'x', 0.1, null), V('b', 'x', 0.2, null)], today)), 0.3);
});

test('dueReminders: active with balance expiring within 30 days', () => {
  assert.deepEqual(dueReminders(list, today).map((v) => v.id), ['soon']);
});

test('searchVouchers matches label and Hebrew issuer name, not secrets', () => {
  const names = { htz: 'הייטקזון (HTZ)', buyme: 'BuyMe', max: 'Max Gift' };
  assert.deepEqual(searchVouchers(list, 'הייטק', (id) => names[id]).map((v) => v.id), ['late', 'used', 'zero']);
  assert.equal(searchVouchers(list, '').length, list.length);
});

test('groupCode', () => assert.equal(groupCode('1234567890'), '1234 5678 90'));

test('buildIcs has an all-day event with 30/7/1-day alarms', () => {
  const ics = buildIcs({ uid: 'u1', title: 'BuyMe; test', expiry: '2026-12-31' });
  assert.match(ics, /DTSTART;VALUE=DATE:20261231/);
  assert.match(ics, /DTEND;VALUE=DATE:20270101/);
  assert.equal((ics.match(/BEGIN:VALARM/g) || []).length, 3);
  assert.match(ics, /TRIGGER:-P29DT15H/);
  assert.match(ics, /TRIGGER:-P0DT15H/);
  assert.match(ics, /BuyMe\\; test/);
});
