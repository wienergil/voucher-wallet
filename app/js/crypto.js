// Client-side encryption for voucher secrets (code, PIN/CVV, barcode, notes).
// AES-256-GCM with a key derived from the family passphrase via PBKDF2-SHA256.
// The passphrase and the plaintext never leave the device; the server stores only ciphertext.

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export const KDF_ITERATIONS = 600000; // OWASP 2023+ recommendation for PBKDF2-HMAC-SHA256
export const MIN_PASSPHRASE = 10;
const KEY_CHECK_TEXT = 'vw-key-check-v1';

export function toB64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}

export function fromB64(str) {
  const s = atob(str);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

export function randomSalt(bytes = 16) {
  return toB64(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));
}

export function checkPassphrase(passphrase) {
  const p = (passphrase || '').normalize('NFC');
  if (p.trim().length < MIN_PASSPHRASE) return `הסיסמה המשפחתית צריכה לפחות ${MIN_PASSPHRASE} תווים`;
  return null;
}

// Returns a NON-extractable AES-GCM CryptoKey (can be stored in IndexedDB, can't be exported).
export async function deriveKey(passphrase, saltB64, iterations = KDF_ITERATIONS) {
  if (!saltB64) throw new Error('missing salt');
  const base = await subtle.importKey('raw', te.encode((passphrase || '').normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: fromB64(saltB64), iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// Payload format: "v1.<iv b64>.<ciphertext b64>". `aad` binds the ciphertext to its row (e.g. voucher id).
export async function encryptJSON(key, obj, aad = '') {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, te.encode(JSON.stringify(obj)));
  return `v1.${toB64(iv)}.${toB64(ct)}`;
}

export async function decryptJSON(key, payload, aad = '') {
  const parts = String(payload || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('bad ciphertext format');
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(parts[1]), additionalData: te.encode(aad) }, key, fromB64(parts[2]));
  return JSON.parse(td.decode(pt));
}

export function makeKeyCheck(key, householdId) {
  return encryptJSON(key, { check: KEY_CHECK_TEXT }, `keycheck:${householdId}`);
}

export async function verifyKey(key, householdId, keyCheck) {
  try {
    const r = await decryptJSON(key, keyCheck, `keycheck:${householdId}`);
    return r && r.check === KEY_CHECK_TEXT;
  } catch {
    return false;
  }
}

export const voucherAad = (voucherId) => `voucher:${voucherId}`;
