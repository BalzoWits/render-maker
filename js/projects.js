// Progetti: scena (oggetti, colori, materiali, ambiente, inquadrature) salvata nel browser, online (cloud.js) e
// in un file .rmk da esportare/importare. I modelli (triangoli) stanno a parte, compressi e identificati dal
// contenuto (SHA-256): lo stesso modello usato in piu' progetti si salva una volta sola.
import { zipSync, unzipSync, deflateSync, inflateSync, strToU8, strFromU8 } from 'three/addons/libs/fflate.module.js';

const DB = 'render-maker-progetti';
let dbp = null;
function openDB() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('projects', { keyPath: 'id' });
      r.result.createObjectStore('blobs');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const q = fn(t.objectStore(store));
    t.oncomplete = () => res(q && q.result);
    t.onerror = () => rej(t.error);
  });
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------- progetti nel browser ----------
/** Record: { id, name, updated, rev (versione online), dirty (da caricare online), remoteOnly, doc, thumb } */
export const listProjects = async () => ((await tx('projects', 'readonly', s => s.getAll())) || []).sort((a, b) => (b.updated || 0) - (a.updated || 0));
export const loadProject = id => tx('projects', 'readonly', s => s.get(id));
export async function saveProject(rec, { keepTime = false } = {}) {
  const r = { ...rec };
  if (!keepTime) r.updated = Date.now();
  await tx('projects', 'readwrite', s => s.put(r));
  return r;
}
export const deleteProject = id => tx('projects', 'readwrite', s => s.delete(id));
export const getBlob = hash => tx('blobs', 'readonly', s => s.get(hash));
export const putBlob = (hash, bytes) => tx('blobs', 'readwrite', s => s.put(bytes, hash));

// ---------- dalla scena al documento e ritorno ----------
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
export { b64, unb64 };
async function sha256(u8) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', u8));
  return [...h].map(x => x.toString(16).padStart(2, '0')).join('');
}
// stessa geometria -> stesso codice, senza ricalcolare a ogni salvataggio
const hashCache = new WeakMap();

/**
 * Scena -> { doc (JSON), blobs (Map codice -> byte compressi) }. settings: impostazioni dell'app da salvare.
 */
export async function serialize(studio, settings, name) {
  const blobs = new Map();
  const items = [];
  for (const it of studio.items) {
    const pos = it.pm.pos;
    let h = hashCache.get(pos);
    if (!h) {
      const raw = new Uint8Array(pos.buffer, pos.byteOffset, pos.byteLength);
      h = { hash: await sha256(raw), raw };
      hashCache.set(pos, h);
    }
    if (!blobs.has(h.hash)) blobs.set(h.hash, h);
    items.push({
      name: it.name,
      mesh: h.hash, n: it.pm.n,
      tri: b64(deflateSync(it.pm.tri)),
      slots: it.pm.slots.map(s => ({ ...s })),
      lamp: it.lamp,
      meta: { kind: it.meta.kind, file: it.meta.file, plates: it.meta.plates || [], plate: it.meta.plate },
      ...studio.itemPose(it),
    });
  }
  const doc = { v: 1, app: 'Render Maker', name, settings, items, props: studio.props, walls: studio.walls };
  return { doc, blobs };
}
/** Byte compressi di un modello (si comprime solo quando serve davvero, e una volta sola). */
const zipCache = new Map();
export function compressBlob(entry) {
  if (!zipCache.has(entry.hash)) zipCache.set(entry.hash, deflateSync(entry.raw, { level: 6 }));
  return zipCache.get(entry.hash);
}
/** Documento -> dati per ricreare gli oggetti. fetchBlob(hash) -> byte compressi (o null). */
export async function deserialize(doc, fetchBlob) {
  const items = [];
  for (const s of doc.items || []) {
    const z = await fetchBlob(s.mesh);
    if (!z) throw new Error(`Manca il modello di «${s.name}»`);
    const raw = inflateSync(z);
    const pos = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4).slice();
    hashCache.set(pos, { hash: s.mesh, raw: new Uint8Array(pos.buffer) });
    const tri = inflateSync(unb64(s.tri));
    items.push({ ...s, pos, tri: new Uint8Array(tri) });
  }
  return items;
}

/** Salva nel browser i modelli che mancano. */
export async function storeBlobs(blobs) {
  for (const [hash, entry] of blobs) if (!(await getBlob(hash))) await putBlob(hash, compressBlob(entry));
}

// ---------- file .rmk (ZIP: progetto.json + modelli) ----------
export async function exportFile(doc, blobs) {
  const files = { 'progetto.json': strToU8(JSON.stringify(doc)) };
  for (const [hash, entry] of blobs) files[`modelli/${hash}.bin`] = compressBlob(entry);
  return zipSync(files, { level: 0 });
}
/** Legge un .rmk: { doc, getBlob }. */
export function importFile(bytes) {
  const z = unzipSync(new Uint8Array(bytes));
  if (!z['progetto.json']) throw new Error('Non è un progetto di Render Maker (.rmk)');
  const doc = JSON.parse(strFromU8(z['progetto.json']));
  return { doc, blobs: hash => z[`modelli/${hash}.bin`] || null };
}
