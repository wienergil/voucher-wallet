// Headless Chrome walk-through of the app in ?demo=1 (local store; real crypto, no network).
// Usage: node e2e/demo-flow.mjs [baseUrl]   (default http://localhost:8080/)
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://localhost:8080/';
const SHOTS = new URL('../e2e-shots/', import.meta.url).pathname; mkdirSync(SHOTS, { recursive: true });
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('dialog', (d) => d.accept());
const step = async (name) => { await new Promise((r) => setTimeout(r, 350)); await page.screenshot({ path: `${SHOTS}${name}.png` }); console.log('✓', name); };
const type = async (sel, val) => { await page.click(sel, { clickCount: 3 }); await page.type(sel, val); };
const text = () => page.evaluate(() => document.body.innerText);

await page.goto(`${BASE}?demo=1`, { waitUntil: 'networkidle0' });
await page.waitForSelector('#authForm');
await step('01-auth');
await type('input[name=email]', 'gil@example.com'); await type('input[name=password]', 'secret123');
await page.click('#authForm button[type=submit]');
await page.waitForSelector('#createForm');
await step('02-setup');
await type('#createForm input[name=display]', 'גיל');
await type('#createForm input[name=pass]', 'correct horse battery'); await type('#createForm input[name=pass2]', 'correct horse battery');
await page.click('#createForm button[type=submit]');
await page.waitForSelector('#home', { timeout: 20000 });
await step('03-empty-home');

async function addVoucher({ issuer, label, code, pin = '', original, expiry }) {
  await page.click('[data-act=add]'); await page.waitForSelector('#vForm');
  await page.click(`input[name=issuer][value=${issuer}] + span`);
  await type('input[name=label]', label); await type('input[name=code]', code);
  if (pin) await type('input[name=pin]', pin);
  await type('input[name=original]', String(original));
  if (expiry) await page.$eval('input[name=expiry]', (el, v) => { el.value = v; }, expiry);
  await page.click('#vForm button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#sheet')?.dataset.view === 'detail', { timeout: 20000 });
  await page.click('[data-act=close]');
}
const soon = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
await addVoucher({ issuer: 'htz', label: 'הייטקזון מהעבודה', code: '5555666677778888', pin: '123', original: 300, expiry: soon });
await addVoucher({ issuer: 'buyme', label: 'BuyMe יום הולדת', code: 'BM12345678', original: 200, expiry: '2027-08-01' });
await step('04-home-with-vouchers');
let t = await text();
if (!t.includes('500') || !t.includes('פגים') && !t.includes('פג ב')) throw new Error('home totals/reminder missing');

// Server-side data must be ciphertext only.
const leaked = await page.evaluate(() => localStorage.getItem('vw-demo-db').includes('5555666677778888'));
if (leaked) throw new Error('plaintext code found in stored data');

// Partial use.
await page.click('.vcard'); await page.waitForSelector('[data-act=spend]');
await step('05-detail');
await page.click('[data-act=checkout]'); await page.waitForSelector('#codeImg svg');
t = await text(); if (!t.includes('5555 6666 7777 8888')) throw new Error('code not shown at checkout');
await step('06-checkout-barcode');
await page.click('[data-act=codefmt][data-fmt=qr]'); await page.waitForSelector('#codeImg svg');
await step('07-checkout-qr');
await page.click('.checkout [data-act=spend]'); await page.waitForSelector('#spendForm');
await type('input[name=amount]', '120.5'); await page.click('#spendForm button[type=submit]');
await page.waitForFunction(() => document.querySelector('#sheet')?.dataset.view === 'detail');
await page.waitForFunction(() => document.querySelector('#history')?.innerText.includes('ניצל'));
t = await text(); if (!t.includes('179.50')) throw new Error('balance after spend wrong');
await step('08-after-spend');
// Full use -> archive.
await page.click('[data-act=usedup]'); await page.waitForSelector('#home');
await new Promise((r) => setTimeout(r, 300));
t = await text(); if (!t.includes('ארכיון (1)')) throw new Error('not archived');
// Search.
await page.type('#search', 'BuyMe'); await new Promise((r) => setTimeout(r, 200));
const cards = await page.$$eval('.vcard', (els) => els.length); if (cards !== 1) throw new Error('search failed');
await step('09-search');
await page.$eval('#search', (el) => { el.value = ''; el.dispatchEvent(new Event('input')); });
// Lock & unlock with wrong then right passphrase.
await page.click('[data-act=settings]'); await page.waitForSelector('[data-act=invite]');
await page.click('[data-act=invite]'); await page.waitForSelector('.invite');
await step('10-settings-invite');
await page.click('[data-act=lock]'); await page.waitForSelector('#unlockForm');
await type('input[name=pass]', 'wrong passphrase'); await page.click('#unlockForm button');
await page.waitForFunction(() => document.body.innerText.includes('שגויה'));
await type('input[name=pass]', 'correct horse battery'); await page.click('#unlockForm button');
await page.waitForSelector('#home', { timeout: 20000 });
await page.click('[data-act=tab][data-tab=used]'); await page.click('.vcard'); await page.click('[data-act=checkout]');
t = await text(); if (!t.includes('5555 6666 7777 8888')) throw new Error('decrypt after unlock failed');
await step('11-unlocked-again');

await browser.close();
if (errors.length) { console.error('Console errors:', errors); process.exit(1); }
console.log('E2E demo flow passed');
