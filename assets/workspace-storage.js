const TAB_KEY = 'forever.item-tabs.v1';
const dbPromise = new Promise(resolve => {
  if (!globalThis.indexedDB) { resolve(null); return; }
  let request;
  try { request = indexedDB.open('forever-auction-workspace', 1); }
  catch { resolve(null); return; }
  request.onupgradeneeded = () => request.result.createObjectStore('runs', { keyPath: 'id' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => resolve(null);
  request.onblocked = () => resolve(null);
});

export function loadItemTabs() {
  try {
    const value = JSON.parse(localStorage.getItem(TAB_KEY) || '[]');
    return Array.isArray(value) ? [...new Set(value.filter(id => Number.isInteger(id) && id > 0))].slice(-20) : [];
  } catch { return []; }
}

export function saveItemTabs(ids) {
  try { localStorage.setItem(TAB_KEY, JSON.stringify(ids.slice(-20))); } catch { /* Tabs still work without persistent browser storage. */ }
}

async function transaction(mode, operation) {
  const db = await dbPromise;
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('runs', mode), store = tx.objectStore('runs');
    let result;
    try { const request = operation(store); request.onsuccess = () => { result = request.result; }; } catch (error) { reject(error); return; }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error('Unable to save browser data'));
    tx.onabort = () => reject(tx.error || new Error('Browser storage transaction aborted'));
  });
}

export async function savedRuns() {
  const runs = await transaction('readonly', store => store.getAll());
  return (runs || []).sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveRun(run) {
  const record = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, savedAt: Date.now(), ...run };
  const db = await dbPromise;
  if (!db) return null;
  await transaction('readwrite', store => store.put(record));
  const records = await savedRuns();
  for (const old of records.slice(10)) await deleteRun(old.id);
  return record;
}

export const deleteRun = id => transaction('readwrite', store => store.delete(id));
