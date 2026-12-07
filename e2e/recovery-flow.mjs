// Password recovery UI: forgot-password, expired-link hash, new-password screen (demo mode).
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const BASE = (process.argv[2] || 'http://localhost:8080/').replace(/\/?$/, '/');
const SHOTS = new URL('../e2e-shots/', import.meta.url).pathname; mkdirSync(SHOTS, { recursive: true });
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const shot = async (name) => { await new Promise((r) => setTimeout(r, 250)); await page.screenshot({ path: `${SHOTS}${name}.png` }); console.log('✓', name); };
const text = () => page.evaluate(() => document.body.innerText);

// 1. Forgot-password from the sign-in screen.
await page.goto(`${BASE}?demo=1`, { waitUntil: 'networkidle0' });
await page.waitForSelector('#authForm');
if (!(await text()).includes('שכחתי סיסמה')) throw new Error('missing forgot link');
await page.type('input[name=email]', 'gil@example.com');
await page.click('[data-act=forgot]');
await page.waitForSelector('#forgotForm');
const prefilled = await page.$eval('#forgotForm input[name=email]', (el) => el.value);
if (prefilled !== 'gil@example.com') throw new Error(`email not carried over: ${prefilled}`);
await page.click('#forgotForm button[type=submit]');
await page.waitForFunction(() => document.body.innerText.includes('נשלח קישור'));
await shot('12-forgot-sent');

// 2. Expired recovery link (the hash Gil actually hit) → Hebrew message, hash cleared, can send a new link.
const hash = '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=';
await page.goto('about:blank');
await page.goto(`${BASE}?demo=1${hash}`, { waitUntil: 'networkidle0' });
await page.waitForFunction(() => document.body.innerText.includes('הקישור פג תוקף, שלח קישור חדש'));
await page.waitForSelector('#forgotForm');
const leftover = await page.evaluate(() => location.hash);
if (leftover && leftover !== '#') throw new Error(`hash not cleared: ${leftover}`);
if ((await page.evaluate(() => location.search)).includes('error=')) throw new Error('error query not cleared');
await shot('13-expired-link');

// 3. Demo recovery screen: set a new password (and reject a mismatch first).
await page.goto('about:blank');
await page.goto(`${BASE}?demo=1#type=recovery`, { waitUntil: 'networkidle0' });
await page.waitForSelector('#newPassForm');
if (!(await text()).includes('בחרו סיסמה חדשה')) throw new Error('missing new-password heading');
const urlAfter = await page.evaluate(() => location.href);
if (urlAfter.includes('type=recovery')) throw new Error(`recovery hash not cleared: ${urlAfter}`);
await page.type('input[name=password]', 'newpass1');
await page.type('input[name=password2]', 'other12');
await page.click('#newPassForm button[type=submit]');
await page.waitForFunction(() => document.body.innerText.includes('הסיסמאות לא תואמות'));
await page.click('input[name=password]', { clickCount: 3 }); await page.type('input[name=password]', 'newpass1');
await page.click('input[name=password2]', { clickCount: 3 }); await page.type('input[name=password2]', 'newpass1');
await page.click('#newPassForm button[type=submit]');
await page.waitForSelector('#authForm, #home, #createForm, #joinForm', { timeout: 10000 });
await shot('14-password-updated');

await browser.close();
if (errors.length) { console.error('Console errors:', errors); process.exit(1); }
console.log('E2E recovery flow passed');
