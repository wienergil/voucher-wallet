import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthParams, authErrorMessage, strippedUrl, appRedirectUrl } from '../app/js/auth-url.js';

const expired = 'https://wienergil.github.io/voucher-wallet/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=';

test('parses the expired-reset hash Gil hit (and + in the description)', () => {
  const p = parseAuthParams(expired);
  assert.equal(p.error, 'access_denied');
  assert.equal(p.errorCode, 'otp_expired');
  assert.equal(p.errorDescription, 'Email link is invalid or has expired');
  assert.equal(authErrorMessage(p), 'הקישור פג תוקף, שלח קישור חדש');
});

test('same error in the query string (some email clients rewrite the hash)', () => {
  const p = parseAuthParams('https://example.com/voucher-wallet/?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  assert.equal(authErrorMessage(p), 'הקישור פג תוקף, שלח קישור חדש');
});

test('other denied links get a generic Hebrew message; no error means null', () => {
  assert.equal(
    authErrorMessage(parseAuthParams('https://x/#error=access_denied&error_code=access_denied')),
    'הקישור לא תקין או שכבר נוצל. שלחו קישור חדש.',
  );
  assert.equal(authErrorMessage(parseAuthParams('https://x/voucher-wallet/?demo=1')), null);
  assert.equal(authErrorMessage(null), null);
});

test('strippedUrl drops auth hash/query but keeps demo and join', () => {
  assert.equal(strippedUrl(expired), '/voucher-wallet/');
  assert.equal(
    strippedUrl('https://wienergil.github.io/voucher-wallet/?demo=1&join=ABC&code=xyz#error=access_denied&error_code=otp_expired&sb='),
    '/voucher-wallet/?demo=1&join=ABC',
  );
  assert.equal(
    strippedUrl('https://wienergil.github.io/voucher-wallet/#access_token=aaa&refresh_token=bbb&type=recovery&expires_in=3600'),
    '/voucher-wallet/',
  );
});

test('recovery and signup types are detected; appRedirectUrl is origin+path', () => {
  assert.equal(parseAuthParams('https://x/voucher-wallet/#type=recovery&access_token=t').type, 'recovery');
  assert.equal(parseAuthParams('https://x/voucher-wallet/#type=signup&access_token=t').type, 'signup');
  assert.equal(appRedirectUrl({ origin: 'https://wienergil.github.io', pathname: '/voucher-wallet/' }), 'https://wienergil.github.io/voucher-wallet/');
});
