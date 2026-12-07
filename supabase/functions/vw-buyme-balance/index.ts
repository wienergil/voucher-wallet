// Optional, EXPERIMENTAL proxy for BuyMe live balance (opt-in in the app's settings).
//
// Why a proxy: buyme.co.il does not allow cross-origin calls from our web app (CORS),
// so the phone asks this function, which asks BuyMe.
// Privacy note: this function necessarily sees the voucher serial number in plaintext
// for the duration of the request. It does NOT store or log it (no console.log of inputs).
// Endpoint observed in BuyMe's public site JavaScript (Dec 2026); undocumented, untested,
// and BuyMe may change or block it at any time. The app falls back to the manual check.
//
// Deploy:  supabase functions deploy vw-buyme-balance --project-ref <REF>
// (JWT verification stays ON, so only signed-in household members can call it.)

const ORIGINS = ['https://wienergil.github.io', 'http://localhost:8080'];
const BUYME = 'https://buyme.co.il/siteapi/voucherBalance';

function cors(origin: string | null) {
  return {
    'Access-Control-Allow-Origin': origin && ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

const json = (body: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(origin), 'Content-Type': 'application/json' } });

// Find a plausible balance number in an unknown JSON shape.
function findBalance(data: unknown, depth = 0): number | null {
  if (depth > 4 || data === null || typeof data !== 'object') return null;
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (/balance|yitra|amount|sum/i.test(k) && (typeof v === 'number' || (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)))) {
      return Number(v);
    }
  }
  for (const v of Object.values(data as Record<string, unknown>)) {
    const r = findBalance(v, depth + 1);
    if (r !== null) return r;
  }
  return null;
}

Deno.serve(async (req) => {
  const origin = req.headers.get('Origin');
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) });
  if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405, origin);

  let serial = '', expiry = '';
  try {
    const b = await req.json();
    serial = String(b.serialNumber || '').replace(/\s+/g, '');
    expiry = String(b.expiryDate || '');
  } catch { return json({ ok: false, error: 'bad_request' }, 400, origin); }
  if (!/^[0-9A-Za-z-]{4,40}$/.test(serial) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) {
    return json({ ok: false, error: 'bad_input' }, 400, origin);
  }

  const url = `${BUYME}?serialNumber=${encodeURIComponent(serial)}&expiryDate=${expiry}`;
  try {
    const r = await fetch(url, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0 (family voucher wallet)' },
      signal: AbortSignal.timeout(8000),
    });
    const text = await r.text();
    let data: unknown = null;
    try { data = JSON.parse(text); } catch { /* not JSON (blocked / captcha page) */ }
    if (!r.ok || data === null) return json({ ok: false, error: 'upstream', status: r.status }, 502, origin);
    return json({ ok: true, balance: findBalance(data), data }, 200, origin);
  } catch {
    return json({ ok: false, error: 'timeout' }, 504, origin);
  }
});
