// Stores the non-extractable CryptoKey in IndexedDB so the passphrase is typed once per device.
const DB = 'voucher-wallet';
const STORE = 'keys';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(r && 'result' in r ? r.result : undefined); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const saveKey = (householdId, key) => tx('readwrite', (s) => s.put(key, householdId));
export const loadKey = (householdId) => tx('readonly', (s) => s.get(householdId));
export const clearKeys = () => tx('readwrite', (s) => s.clear());
