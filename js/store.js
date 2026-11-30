// Memoria locale: l'ultimo modello aperto (IndexedDB, puo' essere grande) e le impostazioni (localStorage).
const DB = 'render-maker', ST = 'kv';
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function idbGet(key) {
  try {
    const db = await open();
    return await new Promise((res, rej) => { const q = db.transaction(ST).objectStore(ST).get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  } catch (e) { return undefined; }
}
export async function idbSet(key, val) {
  try {
    const db = await open();
    await new Promise((res, rej) => { const t = db.transaction(ST, 'readwrite'); t.objectStore(ST).put(val, key); t.oncomplete = res; t.onerror = () => rej(t.error); });
  } catch (e) { console.warn('Salvataggio locale non riuscito', e); }
}
export function lsGet(key, def) { try { const v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch (e) { return def; } }
export function lsSet(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* niente */ } }
