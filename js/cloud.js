// Salvataggio online dei progetti: accesso Google e Firebase Realtime Database, lo stesso progetto Firebase di
// Pianta e Officina; ogni utente vede solo users/<suo uid>/rendermaker/...
//
//   meta/<progetto>  = { name, rev, updated, size }        elenco dei progetti
//   data/<progetto>  = { rev, json }                        scena (oggetti, colori, impostazioni)
//   blobs/<codice>   = { size, n, c: { 0: base64, ... } }   modelli compressi, a pezzi da 4 MB, uno per contenuto
// "rev" cresce a ogni salvataggio: se online c'e' una versione piu' nuova di quella su cui si e' lavorato,
// si chiede quale tenere.
import { firebaseConfig } from './firebase-config.js?v=mxoln2tw';
import { b64, unb64 } from './projects.js?v=mxoln2tw';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const CHUNK = 4 * 1024 * 1024;

export class Cloud {
  constructor({ onUser, onStatus }) {
    this.onUser = onUser; this.onStatus = onStatus;
    this.user = null; this.ready = null;
  }
  status(state, msg = '') { this.state = state; if (this.onStatus) this.onStatus(state, msg); }
  /** Carica Firebase e ascolta l'accesso (una volta sola). */
  start() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const load = m => import(SDK + m);
      const [{ initializeApp }, A, D] = await Promise.all([load('firebase-app.js'), load('firebase-auth.js'), load('firebase-database.js')]);
      // stesso progetto Firebase di Pianta, ma un'app con nome proprio (nessun conflitto se aperte insieme)
      const app = initializeApp(firebaseConfig, 'render-maker');
      this.A = A; this.D = D;
      this.auth = A.getAuth(app);
      this.db = D.getDatabase(app);
      A.getRedirectResult(this.auth).catch(() => { /* nessun rientro da redirect */ });
      A.onAuthStateChanged(this.auth, u => {
        this.user = u ? { uid: u.uid, name: u.displayName, email: u.email, photo: u.photoURL } : null;
        this.status(u ? 'ok' : 'out');
        if (this.onUser) this.onUser(this.user);
      });
    })().catch(e => { this.ready = null; this.status('error', 'Servizio online non raggiungibile'); throw e; });
    return this.ready;
  }
  R(p) { return this.D.ref(this.db, `users/${this.user.uid}/rendermaker/${p}`); }
  async signIn() {
    await this.start();
    const prov = new this.A.GoogleAuthProvider();
    try { await this.A.signInWithPopup(this.auth, prov); } catch (e) {
      if (/popup|cancelled|operation-not-supported/i.test(String(e && e.code))) await this.A.signInWithRedirect(this.auth, prov); else throw e;
    }
  }
  async signOut() { if (this.auth) await this.A.signOut(this.auth); }

  async list() {
    const s = await this.D.get(this.R('meta'));
    return Object.entries(s.val() || {}).map(([id, m]) => ({ id, ...m }));
  }
  async getDoc(id) { const s = await this.D.get(this.R(`data/${id}`)); const v = s.val(); return v ? { rev: v.rev, doc: JSON.parse(v.json) } : null; }
  /** Modello compresso dal cloud (o null). */
  async getBlob(hash) {
    const s = await this.D.get(this.R(`blobs/${hash}`));
    const v = s.val();
    if (!v || !v.c) return null;
    const parts = [];
    for (let i = 0; i < v.n; i++) parts.push(unb64(v.c[i]));
    const out = new Uint8Array(v.size);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  async hasBlob(hash) { const s = await this.D.get(this.R(`blobs/${hash}/size`)); return s.exists(); }
  /** Carica un modello compresso a pezzi; la misura si scrive per ultima (cosi' "c'e'" vuol dire completo). */
  async putBlob(hash, bytes, onProgress) {
    const n = Math.max(1, Math.ceil(bytes.length / CHUNK));
    for (let i = 0; i < n; i++) {
      await this.D.set(this.R(`blobs/${hash}/c/${i}`), b64(bytes.subarray(i * CHUNK, (i + 1) * CHUNK)));
      if (onProgress) onProgress((i + 1) / n);
    }
    await this.D.update(this.R(`blobs/${hash}`), { n, size: bytes.length });
  }
  /**
   * Prende la versione successiva solo se online c'e' ancora quella attesa.
   * Attenzione: Firebase chiama la funzione una prima volta con la copia locale, che all'inizio e' vuota (null)
   * anche se online il progetto c'e'. Con null non si rinuncia: si propone il valore e Firebase, se online e'
   * diverso, richiama la funzione col valore vero (solo allora si decide se c'e' davvero un conflitto).
   */
  async claim(id, expectRev, meta) {
    let remote = null;
    const res = await this.D.runTransaction(this.R(`meta/${id}`), cur => {
      remote = cur;
      if (cur !== null && (cur.rev || 0) !== expectRev) return undefined;
      return { ...meta, rev: expectRev + 1 };
    }, { applyLocally: false });
    if (res.committed) return { ok: true, rev: (res.snapshot.val() || {}).rev || expectRev + 1 };
    return { ok: false, remote: res.snapshot.val() || remote };
  }
  putDoc(id, rev, doc) { return this.D.set(this.R(`data/${id}`), { rev, json: JSON.stringify(doc) }); }
  async remove(id) { await this.D.remove(this.R(`data/${id}`)); await this.D.remove(this.R(`meta/${id}`)); }
}
