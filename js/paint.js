// Colori del modello come in Bambu Studio: ogni triangolo ha il suo colore (slot = filamento).
// Pennello (sfera attorno al punto toccato), secchiello (riempie fino agli spigoli piu' netti dell'angolo scelto),
// divisione di un colore nei suoi pezzi staccati, annulla/ripeti.
import { weld, DEFAULT_COLOR } from './loaders.js?v=mx382q0m';

const MAX_SLOTS = 64;
const MAX_UNDO = 20;

export class PaintModel {
  /** pos: triangoli in mm (Float32Array, 9 numeri per triangolo); tri: slot di ogni triangolo; slots: [{ name, color }] */
  constructor(pos, tri, slots) {
    this.pos = pos;
    this.n = pos.length / 9;
    this.tri = tri;
    this.slots = slots;
    this.undoStack = []; this.redoStack = [];
    this._adj = null; this._normals = null;
  }
  /** Dagli slot del caricamento (ognuno coi suoi triangoli) a un unico elenco di triangoli. */
  static fromSlots(list) {
    const total = list.reduce((a, s) => a + s.pos.length, 0);
    const pos = new Float32Array(total);
    const tri = new Uint8Array(total / 9);
    let o = 0;
    list.forEach((s, i) => { pos.set(s.pos, o); tri.fill(Math.min(i, MAX_SLOTS - 1), o / 9, (o + s.pos.length) / 9); o += s.pos.length; });
    return new PaintModel(pos, tri, list.slice(0, MAX_SLOTS).map(s => ({ name: s.name, color: s.color })));
  }
  counts() {
    const c = new Array(this.slots.length).fill(0);
    for (let t = 0; t < this.n; t++) c[this.tri[t]]++;
    return c;
  }
  canAddSlot() { return this.slots.length < MAX_SLOTS; }
  addSlot(color = DEFAULT_COLOR) {
    if (!this.canAddSlot()) return -1;
    let k = this.slots.length + 1;
    while (this.slots.some(s => s.name === 'Colore ' + k)) k++;
    this.slots.push({ name: 'Colore ' + k, color });
    return this.slots.length - 1;
  }
  /** Toglie uno slot: i suoi triangoli passano allo slot "into". */
  removeSlot(i, into) {
    this.snapshot();
    for (let t = 0; t < this.n; t++) { const s = this.tri[t]; if (s === i) this.tri[t] = into > i ? into - 1 : into; else if (s > i) this.tri[t] = s - 1; }
    this.slots.splice(i, 1);
  }

  // ---------- annulla ----------
  /** Da chiamare prima di ogni modifica (un tratto di pennello = una modifica). */
  snapshot() {
    this.undoStack.push({ tri: this.tri.slice(), slots: this.slots.map(s => ({ ...s })) });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
  }
  undo() { return this._swap(this.undoStack, this.redoStack); }
  redo() { return this._swap(this.redoStack, this.undoStack); }
  _swap(from, to) {
    const s = from.pop();
    if (!s) return false;
    to.push({ tri: this.tri, slots: this.slots });
    this.tri = s.tri; this.slots = s.slots;
    return true;
  }

  // ---------- geometria di supporto ----------
  /** Normale di ogni triangolo (per il secchiello). */
  normals() {
    if (this._normals) return this._normals;
    const p = this.pos, N = new Float32Array(this.n * 3);
    for (let t = 0; t < this.n; t++) {
      const o = t * 9;
      const ux = p[o + 3] - p[o], uy = p[o + 4] - p[o + 1], uz = p[o + 5] - p[o + 2];
      const vx = p[o + 6] - p[o], vy = p[o + 7] - p[o + 1], vz = p[o + 8] - p[o + 2];
      let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      const l = Math.hypot(x, y, z) || 1;
      N[t * 3] = x / l; N[t * 3 + 1] = y / l; N[t * 3 + 2] = z / l;
    }
    return (this._normals = N);
  }
  /** Triangoli vicini lungo i lati (3 per triangolo, -1 se il lato e' libero). */
  adjacency() {
    if (this._adj) return this._adj;
    const { ids, max } = weld(this.pos);
    const adj = new Int32Array(this.n * 3).fill(-1);
    const edges = new Map();
    for (let t = 0; t < this.n; t++) {
      for (let e = 0; e < 3; e++) {
        const a = ids[t * 3 + e], b = ids[t * 3 + (e + 1) % 3];
        if (a === b) continue;
        const key = a < b ? a * max + b : b * max + a;
        const prev = edges.get(key);
        if (prev === undefined) edges.set(key, t * 3 + e);
        else if (prev >= 0) { adj[t * 3 + e] = Math.floor(prev / 3); adj[prev] = t; edges.set(key, -1); }
      }
    }
    return (this._adj = adj);
  }

  // ---------- strumenti ----------
  /**
   * Secchiello: dal triangolo "seed" si allarga ai vicini finche' l'angolo fra due facce vicine resta entro
   * "angleDeg" (gli spigoli piu' netti fanno da bordo). Con sameColor si ferma anche dove cambia colore.
   * Restituisce quanti triangoli ha colorato.
   */
  bucket(seed, slot, angleDeg, sameColor = false) {
    const adj = this.adjacency(), N = this.normals();
    const cosMax = Math.cos(angleDeg * Math.PI / 180);
    const from = this.tri[seed];
    const seen = new Uint8Array(this.n);
    const stack = [seed];
    seen[seed] = 1;
    this.snapshot();
    let count = 0;
    while (stack.length) {
      const t = stack.pop();
      this.tri[t] = slot; count++;
      for (let e = 0; e < 3; e++) {
        const u = adj[t * 3 + e];
        if (u < 0 || seen[u]) continue;
        if (sameColor && this.tri[u] !== from) continue;
        const d = N[t * 3] * N[u * 3] + N[t * 3 + 1] * N[u * 3 + 1] + N[t * 3 + 2] * N[u * 3 + 2];
        if (d < cosMax) continue;
        seen[u] = 1;
        stack.push(u);
      }
    }
    return count;
  }
  /** Pennello: colora i triangoli indicati (li trova la vista, che conosce camera e superficie). */
  paint(tris, slot) {
    let changed = 0;
    for (const t of tris) if (this.tri[t] !== slot) { this.tri[t] = slot; changed++; }
    return changed;
  }
  /**
   * Pezzi staccati di tutto il modello (per Separa): elenchi di triangoli, dal piu' grande. Oltre "max" pezzi
   * i piu' piccoli finiscono insieme nell'ultimo.
   */
  components(max = 32) {
    const adj = this.adjacency();
    const comp = new Int32Array(this.n).fill(-1);
    const lists = [];
    for (let s = 0; s < this.n; s++) {
      if (comp[s] >= 0) continue;
      const id = lists.length, list = [];
      const stack = [s]; comp[s] = id;
      while (stack.length) {
        const t = stack.pop(); list.push(t);
        for (let e = 0; e < 3; e++) { const u = adj[t * 3 + e]; if (u >= 0 && comp[u] < 0) { comp[u] = id; stack.push(u); } }
      }
      lists.push(list);
    }
    lists.sort((a, b) => b.length - a.length);
    if (lists.length > max) { const rest = lists.splice(max - 1).flat(); lists.push(rest); }
    return lists;
  }
  /** Divide i triangoli di uno slot nei pezzi staccati: il pezzo piu' grande resta, gli altri diventano slot nuovi. */
  splitSlot(i) {
    const list = [];
    for (let t = 0; t < this.n; t++) if (this.tri[t] === i) list.push(t);
    if (!list.length) return 0;
    const adj = this.adjacency();
    const comp = new Int32Array(this.n).fill(-1);
    const sizes = [];
    for (const s of list) {
      if (comp[s] >= 0) continue;
      const id = sizes.length; let size = 0;
      const stack = [s]; comp[s] = id;
      while (stack.length) {
        const t = stack.pop(); size++;
        for (let e = 0; e < 3; e++) { const u = adj[t * 3 + e]; if (u >= 0 && comp[u] < 0 && this.tri[u] === i) { comp[u] = id; stack.push(u); } }
      }
      sizes.push(size);
    }
    if (sizes.length < 2) return 1;
    this.snapshot();
    const order = sizes.map((s, k) => k).sort((a, b) => sizes[b] - sizes[a]);
    const slotOf = new Map();
    const base = this.slots[i];
    order.forEach((k, r) => {
      if (r === 0) { slotOf.set(k, i); return; }
      if (!this.canAddSlot()) { slotOf.set(k, slotOf.get(order[r - 1])); return; }
      this.slots.push({ name: `${base.name} · ${r + 1}`, color: base.color });
      slotOf.set(k, this.slots.length - 1);
    });
    for (const t of list) this.tri[t] = slotOf.get(comp[t]);
    return sizes.length;
  }
}
