import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveKey, randomSalt, encryptJSON, decryptJSON, makeKeyCheck, verifyKey, voucherAad, checkPassphrase, KDF_ITERATIONS } from '../app/js/crypto.js';

const secret = { code: '1234 5678 9012 3456', pin: '987', barcode: '', notes: 'מתנה מהעבודה' };

test('round-trip with the production iteration count', async () => {
  const salt = randomSalt();
  const key = await deriveKey('סיסמה משפחתית ארוכה', salt, KDF_ITERATIONS);
  const ct = await encryptJSON(key, secret, voucherAad('v1'));
  assert.match(ct, /^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
  assert.ok(!ct.includes('1234'), 'ciphertext must not contain the code');
  assert.deepEqual(await decryptJSON(key, ct, voucherAad('v1')), secret);
  // Same passphrase + salt on "another phone" derives a key that decrypts too.
  const key2 = await deriveKey('סיסמה משפחתית ארוכה', salt, KDF_ITERATIONS);
  assert.deepEqual(await decryptJSON(key2, ct, voucherAad('v1')), secret);
});

test('fresh IV every time', async () => {
  const key = await deriveKey('passphrase-123', randomSalt(), 1000);
  const a = await encryptJSON(key, secret, 'x'); const b = await encryptJSON(key, secret, 'x');
  assert.notEqual(a, b);
});

test('wrong passphrase, wrong salt, wrong AAD and tampering all fail', async () => {
  const salt = randomSalt();
  const key = await deriveKey('right passphrase', salt, 1000);
  const ct = await encryptJSON(key, secret, voucherAad('v1'));
  await assert.rejects(decryptJSON(await deriveKey('wrong passphrase', salt, 1000), ct, voucherAad('v1')));
  await assert.rejects(decryptJSON(await deriveKey('right passphrase', randomSalt(), 1000), ct, voucherAad('v1')));
  await assert.rejects(decryptJSON(key, ct, voucherAad('v2')), 'ciphertext moved to another voucher row');
  const [v, iv, body] = ct.split('.');
  const bytes = Buffer.from(body, 'base64'); bytes[0] ^= 1;
  await assert.rejects(decryptJSON(key, `${v}.${iv}.${bytes.toString('base64')}`, voucherAad('v1')));
  await assert.rejects(decryptJSON(key, 'garbage', ''));
});

test('key check verifies the passphrase per household', async () => {
  const salt = randomSalt();
  const key = await deriveKey('family passphrase', salt, 1000);
  const kc = await makeKeyCheck(key, 'h1');
  assert.equal(await verifyKey(key, 'h1', kc), true);
  assert.equal(await verifyKey(await deriveKey('nope nope nope', salt, 1000), 'h1', kc), false);
  assert.equal(await verifyKey(key, 'h2', kc), false);
});

test('derived key is non-extractable', async () => {
  const key = await deriveKey('family passphrase', randomSalt(), 1000);
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', key));
});

test('unicode normalization: NFD and NFC passphrases derive the same key', async () => {
  const salt = randomSalt();
  const nfc = 'café-passphrase'.normalize('NFC'); const nfd = nfc.normalize('NFD');
  const ct = await encryptJSON(await deriveKey(nfc, salt, 1000), secret, 'a');
  assert.deepEqual(await decryptJSON(await deriveKey(nfd, salt, 1000), ct, 'a'), secret);
});

test('passphrase policy', () => {
  assert.ok(checkPassphrase('short'));
  assert.equal(checkPassphrase('long enough pass'), null);
});
