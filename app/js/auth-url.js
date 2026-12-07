// Parse and clean the hash/query that Supabase (and email links) append to the app URL.
// Covers password recovery, signup confirmation, magic links, and their error forms.

const QUERY_DROP = ['error', 'error_code', 'error_description', 'code'];
const HASH_DROP = [
  'error', 'error_code', 'error_description', 'error_hint',
  'access_token', 'refresh_token', 'token_type', 'type',
  'expires_in', 'expires_at', 'provider_token', 'provider_refresh_token', 'sb',
];

export function parseAuthParams(href) {
  const u = new URL(href, 'https://example.invalid');
  const hash = new URLSearchParams((u.hash || '').replace(/^#/, ''));
  const get = (k) => hash.get(k) || u.searchParams.get(k);
  return {
    error: get('error') || '',
    errorCode: get('error_code') || '',
    errorDescription: get('error_description') || '',
    type: get('type') || '',
    code: get('code') || '',
  };
}

// Hebrew message for an expired / invalid email link, or null if the URL has no auth error.
export function authErrorMessage(params) {
  if (!params || !params.error) return null;
  const code = params.errorCode.toLowerCase();
  const desc = params.errorDescription.toLowerCase();
  if (code === 'otp_expired' || /invalid or has expired/.test(desc) || (code !== 'signup_disabled' && /expired/.test(desc))) {
    return 'הקישור פג תוקף, שלח קישור חדש';
  }
  return 'הקישור לא תקין או שכבר נוצל. שלחו קישור חדש.';
}

export function appRedirectUrl(loc = location) {
  return loc.origin + loc.pathname;
}

// Path + remaining query (keeps ?demo= / ?join=) and any non-auth hash, for replaceState.
export function strippedUrl(href) {
  const u = new URL(href, 'https://example.invalid');
  for (const k of QUERY_DROP) u.searchParams.delete(k);
  const hash = new URLSearchParams((u.hash || '').replace(/^#/, ''));
  for (const k of HASH_DROP) hash.delete(k);
  const leftover = hash.toString();
  const q = u.searchParams.toString();
  return u.pathname + (q ? `?${q}` : '') + (leftover ? `#${leftover}` : '');
}

export function clearAuthParams(loc = location, hist = history) {
  const next = strippedUrl(loc.href);
  const cur = loc.pathname + loc.search + loc.hash;
  if (next !== cur) hist.replaceState(hist.state, '', next);
}
