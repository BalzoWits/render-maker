// Studio: anteprima (WebGL normale), camera e inquadrature, oggetti (piu' modelli, ognuno coi suoi colori,
// spostabili sul piano e ruotabili con gli anelli), oggetti da ufficio spostabili, scena per il render.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { buildEnv, defaultProps, ENVS, WALL_ENVS, wallZFor } from './envs.js?v=mx3fxrwb';
import { createTracer } from './tracer.js?v=mx3fxrwb';

const FOV = 30;
const deg = d => d * Math.PI / 180, rad2deg = r => r * 180 / Math.PI;
const SAMPLE_PTS = 20000; // vertici usati per appoggiare l'oggetto sul piano mentre ruota (alla fine: tutti)

// inquadrature di partenza: az (0 = davanti, positivo = da destra), el, zoom (1 = oggetti che riempiono
// l'immagine con un po' di margine), t = spostamento del punto guardato (in raggi dell'insieme)
export const DEFAULT_VIEWS = {
  fronte:    { name: 'Fronte', az: 0, el: 10, zoom: 1, t: [0, 0, 0] },
  tq:        { name: '¾', az: 35, el: 24, zoom: 1, t: [0, 0, 0] },
  lato:      { name: 'Lato', az: 90, el: 10, zoom: 1, t: [0, 0, 0] },
  alto:      { name: 'Alto', az: 25, el: 62, zoom: 1, t: [0, 0, 0] },
  dettaglio: { name: 'Dettaglio', az: 30, el: 20, zoom: 0.5, t: [0, 0.15, 0] },
};

let nextId = 1;

/** Colore di una lampadina dalla temperatura (kelvin), approssimazione di Tanner Helland. */
export function kelvinColor(k) {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = v => Math.max(0, Math.min(255, v)) / 255;
  return new THREE.Color().setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}
export const DEFAULT_LAMP = { on: false, diffuser: [], h: 0.35, power: 1, temp: 2700 };
// anteprima: candele della lampadina e luminosita' del diffusore; render: radianza del diffusore
const BULB_CD = 0.004, GLOW_PREVIEW = 0.9, GLOW_TRACE = 3;

/** Materiale dell'anteprima: colori per vertice + "glow" (1 sui triangoli del diffusore di una lampada). */
function modelMaterial() {
  const m = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, metalness: 0, side: THREE.DoubleSide, emissive: 0x000000 });
  // pbr (per vertice): ruvidita', metallo, trasparenza del materiale del colore (anteprima approssimata)
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float glow;\nattribute vec3 pbr;\nvarying float vGlow;\nvarying vec3 vPbr;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;\nvPbr = pbr;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGlow;\nvarying vec3 vPbr;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= 1.0 - 0.6 * vPbr.z;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vPbr.x;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vPbr.y;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vGlow * vColor.rgb;');
  };
  return m;
}

// Materiali dei colori: plastica (PLA), plastica lucida (silk), trasparente (PETG/resina), metallizzato.
// finish: 0 = lucida/limpida, 1 = satinata/smerigliata/spazzolata.
export const MATS = {
  plastic: { name: 'Plastica' },
  silk: { name: 'Plastica lucida (silk)' },
  clear: { name: 'Trasparente' },
  metal: { name: 'Metallizzato' },
};
/** Proprieta' fisiche del materiale di un colore (per il render e, approssimate, per l'anteprima). */
export function matParams(slot) {
  const f = slot.finish ?? 0.5;
  switch (slot.mat) {
    case 'silk': return { roughness: 0.06 + 0.3 * f, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.03 + 0.2 * f, transmission: 0 };
    // transp: quanto e' trasparente (1 = limpido, 0 = pieno)
    case 'clear': return { roughness: 0.02 + 0.45 * f, metalness: 0, clearcoat: 0, clearcoatRoughness: 0, transmission: slot.transp ?? 0.85, ior: 1.5 };
    case 'metal': return { roughness: 0.08 + 0.45 * f, metalness: 1, clearcoat: 0, clearcoatRoughness: 0, transmission: 0 };
    default: return { roughness: 0.25 + 0.35 * f, metalness: 0, clearcoat: 0, clearcoatRoughness: 0, transmission: 0 };
  }
}
/** Applica il materiale di un colore a un materiale three.js (render). */
function applyMat(m, slot) {
  const p = matParams(slot);
  m.roughness = p.roughness; m.metalness = p.metalness;
  m.clearcoat = p.clearcoat; m.clearcoatRoughness = p.clearcoatRoughness;
  m.transmission = p.transmission;
  m.ior = p.ior || 1.5;
  if (p.transmission) {
    // vetro colorato: la tinta cresce con lo spessore attraversato
    m.thickness = 0.01;
    m.attenuationColor.set(slot.color);
    m.attenuationDistance = 0.03;
  } else { m.thickness = 0; m.attenuationDistance = Infinity; m.attenuationColor.set(0xffffff); }
}

export class Studio {
  constructor(frame) {
    this.frame = frame;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = 'preview';
    frame.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 4 / 3, 0.001, 1000);
    this.camera.position.set(0, 0.1, 0.3);
    this.controls = new OrbitControls(this.camera, frame);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = deg(89);
    this.controls.addEventListener('change', () => { this.dirty = true; if (this.onCameraChange) this.onCameraChange(); });
    this.controls.addEventListener('end', () => this._traceRotateEnd());

    // frecce (sposta) o anelli (ruota) sugli oggetti scelti: agiscono su un perno al centro della selezione
    this.pivot = new THREE.Object3D();
    this.scene.add(this.pivot);
    this.tc = new TransformControls(this.camera, frame);
    this.gizmoMode = 'translate';
    this.tc.setMode(this.gizmoMode);
    this.tc.setSpace('world');
    this.tc.setSize(0.9);
    this.tc.addEventListener('dragging-changed', e => { this.controls.enabled = !e.value; });
    this.tc.addEventListener('mouseDown', () => this._gizmoStart());
    this.tc.addEventListener('objectChange', () => this._gizmoMove(false));
    this.tc.addEventListener('mouseUp', () => this._gizmoMove(true));
    this.tc.addEventListener('change', () => { this.dirty = true; });
    this.scene.add(this.tc.getHelper());

    this.modelGroup = new THREE.Group();
    this.scene.add(this.modelGroup);
    this.items = [];          // { id, name, pm, mesh, r, pts, traceMats, meta }
    this.selected = null;     // oggetto scelto principale (o oggetto da ufficio: { prop: chiave })
    this.selection = [];      // oggetti scelti (Shift/Ctrl + clic per sceglierne piu' d'uno)
    this.props = null;        // posizioni degli oggetti da ufficio { chiave: { x, z, q } }
    this.walls = {};          // muro fermo per ambiente { muro: z, scrivania: z, mensola: z }
    this.U = 0.05; this.box = new THREE.Box3(new THREE.Vector3(-0.05, 0, -0.05), new THREE.Vector3(0.05, 0.1, 0.05)); this.rxz = 0.05;
    this.envKey = 'bianco'; this.tint = null; this.light = 0; this.userExposure = 1;
    this.size = { w: 2048, h: 1536 };
    this.dirty = true;
    this._toolHandlers();
    new ResizeObserver(() => this.layout()).observe(frame.parentElement);
    const loop = () => {
      this.controls.update();
      if (this.envObj) this._followCamera(this.envObj.group);
      if (this.dirty && !this.tracing) { this.renderer.render(this.scene, this.camera); this.dirty = false; }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---------- impaginazione ----------
  /** Formato dell'immagine (pixel): la cornice a schermo prende le stesse proporzioni. */
  setSize(w, h) {
    this.size = { w, h };
    this.layout();
    if (this.tracer) { this.tracer.setSize(w, h); if (this.tracing) this.tracer.updateCamera(); }
  }
  layout() {
    const stage = this.frame.parentElement;
    const pad = 24;
    const sw = stage.clientWidth - pad * 2, sh = stage.clientHeight - pad * 2;
    if (sw <= 0 || sh <= 0) return;
    const a = this.size.w / this.size.h;
    let w = sw, h = sw / a;
    if (h > sh) { h = sh; w = sh * a; }
    w = Math.floor(w); h = Math.floor(h);
    this.frame.style.width = w + 'px'; this.frame.style.height = h + 'px';
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(w, h);
    this.camera.aspect = a;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  // ---------- oggetti ----------
  /**
   * Aggiunge un oggetto. it: { name, pm (PaintModel, mm, Z in alto), q ([x,y,z,w]), p ([x, z] in metri) o null
   * per metterlo accanto agli altri, meta (dati dell'app) }. Restituisce l'oggetto.
   */
  addItem(it, rebuild = true) {
    const item = {
      id: nextId++, name: it.name, pm: it.pm, meta: it.meta || {}, lamp: { ...DEFAULT_LAMP, ...(it.lamp || {}) },
      // rest: appoggiato sul piano (ci ricade dopo le rotazioni); hang: appeso al muro
      rest: it.rest !== false, hang: !!it.hang,
    };
    this._buildMesh(item);
    item.mesh.quaternion.fromArray(it.q || [0, 0, 0, 1]);
    if (it.p) item.mesh.position.set(it.p[0], it.y ?? 0, it.p[1]);
    else { this._placeBeside(item); if (it.y != null) item.mesh.position.y = it.y; }
    if (it.y == null || item.rest) this._settle(item, true);
    this.items.push(item);
    this.modelGroup.add(item.mesh);
    if (rebuild) this.sceneChanged();
    return item;
  }
  removeItem(item, rebuild = true) {
    const i = this.items.indexOf(item);
    if (i < 0) return;
    this.items.splice(i, 1);
    this.modelGroup.remove(item.mesh);
    item.mesh.geometry.dispose();
    this.selection = this.selection.filter(x => x !== item);
    if (this.selected === item) this.select(this.selection[this.selection.length - 1] || null);
    else this._attachGizmo();
    if (rebuild) this.sceneChanged();
  }
  clearItems() {
    for (const it of this.items) { this.modelGroup.remove(it.mesh); it.mesh.geometry.dispose(); }
    this.items = [];
    this.walls = {};
    this.select(null);
  }
  /** Rimette posizione, rotazione e stato (appoggiato/appeso) salvati con itemPose (passo indietro). */
  setPose(item, s) {
    item.mesh.quaternion.fromArray(s.q);
    item.mesh.position.set(s.p[0], s.y ?? item.mesh.position.y, s.p[1]);
    item.rest = s.rest !== false; item.hang = !!s.hang;
    item.mesh.updateMatrixWorld();
  }
  /** Stato salvabile di un oggetto: posizione (anche l'altezza), rotazione, appoggiato o appeso. */
  itemPose(item) { return { q: item.mesh.quaternion.toArray(), p: [item.mesh.position.x, item.mesh.position.z], y: item.mesh.position.y, rest: item.rest, hang: item.hang }; }

  /** Geometria nel riferimento dell'oggetto: Y in alto, centrata nel suo ingombro (il centro e' il perno). */
  _buildMesh(item) {
    // Si resta in mm fino alle normali: toCreasedNormals riconosce i vertici uguali arrotondando a 0,01 unita'
    // (in metri unirebbe tutto in celle di 1 cm).
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(item.pm.pos), 3));
    g.rotateX(-Math.PI / 2);
    g.computeBoundingBox();
    const c = g.boundingBox.getCenter(new THREE.Vector3());
    g.translate(-c.x, -c.y, -c.z);
    item.centerMm = c.clone(); // centro del modello (mm, Y in alto): serve per Separa e Unisci
    // normali morbide sulle curve, spigoli netti oltre i 30 gradi (stesso ordine dei triangoli); poi in metri
    const n = toCreasedNormals(g, deg(30));
    if (n !== g) g.dispose();
    n.scale(0.001, 0.001, 0.001);
    n.setAttribute('color', new THREE.BufferAttribute(new Float32Array(item.pm.n * 9), 3));
    n.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(item.pm.n * 3), 1));
    n.setAttribute('pbr', new THREE.BufferAttribute(new Float32Array(item.pm.n * 9), 3));
    n.computeBoundingBox(); n.computeBoundingSphere();
    // albero per trovare in fretta i triangoli sotto il mouse e sotto il pennello (aggiunge solo un indice)
    n.boundsTree = new MeshBVH(n);
    const mesh = new THREE.Mesh(n, modelMaterial());
    // lampadina (anteprima: luce senza ombre, cosi' passa attraverso il diffusore chiuso)
    item.bulb = new THREE.PointLight(0xffffff, 0, 0, 2);
    item.bulb.castShadow = false;
    mesh.add(item.bulb);
    mesh.raycast = acceleratedRaycast;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.item = item;
    item.mesh = mesh;
    item.r = n.boundingSphere.radius;
    // campione di vertici per appoggiare l'oggetto mentre ruota
    const P = n.attributes.position.array, nv = P.length / 3, step = Math.max(1, Math.floor(nv / SAMPLE_PTS));
    const pts = [];
    for (let v = 0; v < nv; v += step) pts.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
    item.pts = new Float32Array(pts);
    this.updateColors(item);
  }
  /** Punto piu' basso (Y) e piu' arretrato (Z) dell'oggetto ruotato, rispetto al suo centro. */
  _extent(item, exact) {
    const P = exact ? item.mesh.geometry.attributes.position.array : item.pts;
    const e = new THREE.Matrix4().makeRotationFromQuaternion(item.mesh.quaternion).elements;
    let minY = Infinity, minZ = Infinity;
    for (let k = 0; k < P.length; k += 3) {
      const y = e[1] * P[k] + e[5] * P[k + 1] + e[9] * P[k + 2], z = e[2] * P[k] + e[6] * P[k + 1] + e[10] * P[k + 2];
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
    }
    return { minY, minZ };
  }
  /** Appoggia l'oggetto sul piano (Y = 0): il punto piu' basso dopo la rotazione tocca il piano. */
  _drop(item, exact) {
    item.mesh.position.y = -this._extent(item, exact).minY;
    item.mesh.updateMatrixWorld();
  }
  /**
   * Vincoli dell'oggetto: appeso -> aderisce al muro (e non sotto il piano); appoggiato -> sul piano;
   * sollevato -> resta dov'e', ma non sotto il piano.
   */
  _settle(item, exact) {
    const ex = this._extent(item, exact), p = item.mesh.position;
    const wz = this.hangWallZ();
    if (item.hang && wz != null) {
      p.z = wz + 0.0003 - ex.minZ;
      if (p.y + ex.minY < 0.001) p.y = 0.001 - ex.minY;
    } else if (item.rest) p.y = -ex.minY;
    else if (p.y + ex.minY < 0) { p.y = -ex.minY; item.rest = true; }
    // gli oggetti appoggiati non vanno dietro al muro
    if (!item.hang && wz != null && p.z + ex.minZ < wz + 0.0005) p.z = wz + 0.0005 - ex.minZ;
    item.mesh.updateMatrixWorld();
  }
  /** Muro su cui si appendono gli oggetti nell'ambiente attuale (null se non c'e' un muro). */
  hangWallZ() { return WALL_ENVS.includes(this.envKey) ? this._wallZ() : null; }
  /** Nuovo oggetto accanto agli altri, a destra, senza sovrapporsi. */
  _placeBeside(item) {
    if (!this.items.length) { item.mesh.position.set(0, 0, 0); return; }
    const b = this._union();
    item.mesh.position.set(b.max.x + item.r * 1.1 + 0.01, 0, (b.min.z + b.max.z) / 2);
  }
  /** Ingombro di tutti gli oggetti (ruotati e spostati). */
  _union() {
    const b = new THREE.Box3();
    for (const it of this.items) { it.mesh.updateMatrixWorld(); b.union(new THREE.Box3().setFromObject(it.mesh)); }
    if (b.isEmpty()) b.set(new THREE.Vector3(-0.03, 0, -0.03), new THREE.Vector3(0.03, 0.06, 0.03));
    return b;
  }
  /** Oggetti cambiati (aggiunti, tolti, spostati, ruotati): misure della scena e ambiente. */
  sceneChanged() {
    const box = this._union();
    this.box = box;
    let rxz = 0;
    for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) rxz = Math.max(rxz, Math.hypot(x, z));
    this.rxz = rxz;
    // misura di riferimento per luci e ambienti: l'oggetto piu' grande (non lo spazio fra gli oggetti)
    this.U = Math.max(0.005, ...this.items.map(it => it.r), 0.005);
    if (this.items.length > 1) this.U = Math.max(this.U, box.getBoundingSphere(new THREE.Sphere()).radius * 0.6);
    this.rebuildEnv();
    this.dirty = true;
  }

  /** Ricolora l'anteprima di un oggetto dai colori dei suoi triangoli. hl: slot da evidenziare (k = forza 0..1). */
  updateColors(item = this.selected, hl = -1, k = 0) {
    if (!item || !item.mesh) return;
    const pm = item.pm, attr = item.mesh.geometry.attributes.color, a = attr.array;
    const accent = new THREE.Color('#2f7bf6');
    const cols = pm.slots.map((s, i) => { const c = new THREE.Color(s.color); if (i === hl) c.lerp(accent, k); return c; });
    const tri = pm.tri;
    for (let t = 0, o = 0; t < pm.n; t++, o += 9) {
      const c = cols[tri[t]] || cols[0];
      a[o] = a[o + 3] = a[o + 6] = c.r; a[o + 1] = a[o + 4] = a[o + 7] = c.g; a[o + 2] = a[o + 5] = a[o + 8] = c.b;
    }
    attr.needsUpdate = true;
    // materiale di ogni colore (anteprima): ruvidita', metallo, trasparenza
    const pbrAttr = item.mesh.geometry.attributes.pbr, pb = pbrAttr.array;
    const pp = pm.slots.map(s => { const p = matParams(s); return [p.roughness, p.metalness, p.transmission]; });
    for (let t = 0, o = 0; t < pm.n; t++, o += 9) {
      const p = pp[tri[t]] || pp[0];
      for (let v = 0; v < 9; v += 3) { pb[o + v] = p[0]; pb[o + v + 1] = p[1]; pb[o + v + 2] = p[2]; }
    }
    pbrAttr.needsUpdate = true;
    const anyClear = pp.some(p => p[2] > 0);
    if (item.mesh.material.transparent !== anyClear) { item.mesh.material.transparent = anyClear; item.mesh.material.needsUpdate = true; }
    this._updateLamp(item);
    this.dirty = true;
  }
  /** Diffusore (triangoli che si illuminano) e lampadina dell'oggetto, in anteprima. */
  _updateLamp(item) {
    const L = item.lamp, pm = item.pm, geo = item.mesh.geometry;
    const glow = geo.attributes.glow, g = glow.array;
    const on = L.on && L.diffuser.length > 0;
    const dif = new Uint8Array(pm.slots.length);
    if (on) for (const i of L.diffuser) if (i < dif.length) dif[i] = 1;
    for (let t = 0; t < pm.n; t++) g[t * 3] = g[t * 3 + 1] = g[t * 3 + 2] = dif[pm.tri[t]];
    glow.needsUpdate = true;
    // la plastica bianca accesa sembra quasi bianca: luce della lampadina schiarita (la tinta la mette il colore)
    const col = kelvinColor(L.temp), glowCol = col.clone().lerp(new THREE.Color(1, 1, 1), 0.45);
    item.mesh.material.emissive.copy(on ? glowCol : new THREE.Color(0));
    item.mesh.material.emissiveIntensity = GLOW_PREVIEW * L.power * (this.night ? 1 : 0.6);
    const bb = geo.boundingBox;
    item.bulb.position.set(0, bb.min.y + L.h * (bb.max.y - bb.min.y), 0);
    item.bulb.color.copy(col);
    item.bulb.intensity = on ? BULB_CD * L.power : 0;
    this.dirty = true;
  }
  /** Impostazioni della lampada di un oggetto cambiate. */
  setLamp(item, lamp) {
    Object.assign(item.lamp, lamp);
    this._updateLamp(item);
    if (this.tracing) this._buildTraceScene();
  }
  /** Giorno o sera (luci dell'ambiente quasi spente). */
  setNight(on) {
    this.night = !!on;
    for (const it of this.items) this._updateLamp(it);
    this.rebuildEnv();
  }
  /** Posizione della lampadina nel mondo. */
  bulbWorld(item) { item.mesh.updateMatrixWorld(); return item.bulb.getWorldPosition(new THREE.Vector3()); }
  /** Colore di uno slot dell'oggetto scelto cambiato. */
  setColor(i, color) {
    const it = this.selItem();
    if (!it) return;
    it.pm.slots[i].color = color;
    this.updateColors(it);
    if (this.tracing && it.traceMats && it.traceMats[i]) { it.traceMats[i].color.set(color); applyMat(it.traceMats[i], it.pm.slots[i]); this.tracer.updateMaterials(); }
  }
  /** Materiale (plastic | silk | clear | metal) e finitura (0 lucida .. 1 satinata) di un colore dell'oggetto scelto. */
  setSlotMat(i, mat, finish, transp) {
    const it = this.selItem();
    if (!it || !it.pm.slots[i]) return;
    const s = it.pm.slots[i];
    if (mat != null) s.mat = mat;
    if (finish != null) s.finish = finish;
    if (transp != null) s.transp = transp;
    this.updateColors(it);
    if (this.tracing) {
      // trasparente o no cambia il tipo di superficie: si rifa' la scena; se no basta aggiornare i materiali
      if (mat != null) this._buildTraceScene();
      else if (it.traceMats && it.traceMats[i]) { applyMat(it.traceMats[i], s); this.tracer.updateMaterials(); }
    }
  }
  /** Triangoli ridipinti: anteprima subito, render rifatto (la divisione per colore cambia). */
  colorsChanged(item = this.selItem()) {
    this.updateColors(item);
    if (this.tracing) this._buildTraceScene();
  }
  /** Breve lampeggio di un colore dell'oggetto scelto (solo anteprima). */
  flash(i) {
    const it = this.selItem();
    if (!it) return;
    const t0 = performance.now();
    const step = () => {
      const k = Math.max(0, 1 - (performance.now() - t0) / 600);
      this.updateColors(it, i, k * 0.6);
      if (k > 0) requestAnimationFrame(step);
    };
    step();
  }
  /** Oggetto (modello) scelto principale, o null se e' scelto un oggetto da ufficio o niente. */
  selItem() { return this.selected && this.selected.pm ? this.selected : null; }
  /**
   * Sceglie un oggetto (modello o oggetto da ufficio). add: aggiunge o toglie dalla selezione (Shift/Ctrl + clic).
   */
  select(sel, add = false) {
    if (sel && sel.pm && add) {
      if (this.selection.includes(sel)) {
        this.selection = this.selection.filter(x => x !== sel);
        sel = this.selection[this.selection.length - 1] || null;
      } else this.selection = [...this.selection.filter(x => x.pm), sel];
    } else this.selection = sel && sel.pm ? [sel] : [];
    this.selected = sel;
    this._attachGizmo();
    if (this.onSelect) this.onSelect(sel);
  }
  isSelected(item) { return this.selection.includes(item); }
  /** Frecce o anelli: 'translate' | 'rotate'. */
  setGizmoMode(m) {
    this.gizmoMode = m;
    this.tc.setMode(m);
    this._attachGizmo();
  }
  /** Mette le frecce o gli anelli al centro degli oggetti scelti (o sull'oggetto da ufficio scelto). */
  _attachGizmo() {
    const sel = this.selected;
    if (this.tool !== 'orbit' || !sel || this.tracing) { this.tc.detach(); this.dirty = true; return; }
    const prop = !!sel.prop;
    if (prop) {
      const o = this._propObj(sel.prop);
      if (!o) { this.tc.detach(); return; }
      this.tc.attach(o);
      // gli oggetti da ufficio stanno sul piano: si spostano in X/Z e girano solo su se stessi
      this.tc.showX = this.gizmoMode === 'translate'; this.tc.showZ = this.gizmoMode === 'translate'; this.tc.showY = this.gizmoMode === 'rotate';
    } else {
      if (!this.selection.length) { this.tc.detach(); return; }
      const b = new THREE.Box3();
      for (const it of this.selection) b.union(new THREE.Box3().setFromObject(it.mesh));
      this.pivot.position.copy(b.getCenter(new THREE.Vector3()));
      this.pivot.quaternion.identity();
      this.pivot.updateMatrixWorld();
      this.tc.attach(this.pivot);
      // appesi: niente freccia verso il muro
      const allHang = this.selection.every(it => it.hang) && this.hangWallZ() != null;
      this.tc.showX = this.tc.showY = true;
      this.tc.showZ = !(allHang && this.gizmoMode === 'translate');
    }
    this.dirty = true;
  }
  _gizmoStart() {
    if (this.selected && this.selected.prop) return;
    this.pivot.updateMatrixWorld();
    this._gz = {
      pivot: this.pivot.matrixWorld.clone(),
      items: this.selection.map(it => ({ it, m: it.mesh.matrixWorld.clone() })),
    };
  }
  /** Frecce o anelli trascinati: gli oggetti scelti seguono il perno (end: a fine trascinamento, vincoli esatti). */
  _gizmoMove(end) {
    const sel = this.selected;
    if (!sel) return;
    if (sel.prop) {
      // oggetto da ufficio: si ricordano posizione e rotazione
      const o = this._propObj(sel.prop);
      if (o) { o.position.y = 0; Object.assign(this.props[sel.prop], { x: o.position.x, z: o.position.z, q: o.quaternion.toArray() }); }
    } else if (this._gz) {
      this.pivot.updateMatrixWorld();
      const delta = this.pivot.matrixWorld.clone().multiply(this._gz.pivot.clone().invert());
      for (const { it, m } of this._gz.items) {
        delta.clone().multiply(m).decompose(it.mesh.position, it.mesh.quaternion, new THREE.Vector3());
        // spostato in altezza: non e' piu' appoggiato (ci torna se lo si porta giu' fino al piano)
        if (this.gizmoMode === 'translate' && !it.hang) {
          const minY = it.mesh.position.y + this._extent(it, false).minY;
          it.rest = minY < 0.0008;
        }
        this._settle(it, end);
      }
    }
    this.dirty = true;
    if (this.tracing) this._traceTransforms();
    if (end) {
      this._gz = null;
      this.sceneChanged();
      this._attachGizmo();
      if (this.onItemsChanged) this.onItemsChanged();
    }
  }
  /** Sposta gli oggetti scelti di (dx, dy, dz) metri, poi i vincoli. */
  moveSelection(d, exact = false) {
    for (const it of this.selection) {
      it.mesh.position.add(d);
      this._settle(it, exact);
    }
    if (this.tracing) this._traceTransforms();
    this.dirty = true;
  }
  sizeMm(item) { const s = new THREE.Box3().setFromObject(item.mesh).getSize(new THREE.Vector3()).multiplyScalar(1000); return [s.x, s.z, s.y]; }
  _changed() { this.sceneChanged(); this._attachGizmo(); if (this.onItemsChanged) this.onItemsChanged(); }
  /** Rotazione di 90 gradi attorno a un asse del mondo (0 X, 1 Y, 2 Z) degli oggetti scelti, ognuno sul suo centro. */
  rotate90(axis) {
    if (!this.selection.length) return;
    const ax = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)][axis];
    for (const it of this.selection) {
      it.mesh.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(ax, Math.PI / 2));
      this._settle(it, true);
    }
    this._changed();
  }
  /**
   * Appoggia: ogni oggetto scelto scende finche' tocca il piano o un altro oggetto sotto (raggi verso il basso
   * dai suoi punti piu' bassi).
   */
  dropSelection() {
    const others = this.items.filter(x => !this.selection.includes(x)).map(x => x.mesh);
    const rc = new THREE.Raycaster();
    rc.firstHitOnly = true;
    const down = new THREE.Vector3(0, -1, 0), v = new THREE.Vector3();
    // dal piu' basso al piu' alto: cosi' si puo' impilare
    const order = [...this.selection].sort((a, b) => new THREE.Box3().setFromObject(a.mesh).min.y - new THREE.Box3().setFromObject(b.mesh).min.y);
    for (const it of order) {
      if (it.hang) continue;
      it.mesh.updateMatrixWorld();
      const P = it.pts, m = it.mesh.matrixWorld;
      const ex = this._extent(it, false), bottom = it.mesh.position.y + ex.minY, h = new THREE.Box3().setFromObject(it.mesh).getSize(new THREE.Vector3()).y;
      let fall = bottom; // fino al piano
      for (let k = 0; k < P.length; k += 3) {
        v.set(P[k], P[k + 1], P[k + 2]).applyMatrix4(m);
        if (v.y > bottom + h * 0.35) continue; // solo i punti bassi
        rc.set(v.clone().addScaledVector(down, -1e-5), down);
        rc.far = fall + 1e-4;
        const hit = rc.intersectObjects(others, false)[0];
        if (hit) fall = Math.min(fall, hit.distance - 1e-5);
      }
      it.mesh.position.y -= Math.max(0, fall);
      it.rest = it.mesh.position.y + ex.minY < 0.0008;
      this._settle(it, true);
      if (!others.includes(it.mesh)) others.push(it.mesh);
    }
    this._changed();
  }
  /**
   * Allinea gli oggetti scelti come in Tinkercad. axis: 'x' | 'y' | 'z'; where: 'min' | 'mid' | 'max'
   * (riferimento: l'ingombro di tutti gli oggetti scelti).
   */
  align(axis, where) {
    if (this.selection.length < 2) return;
    const boxes = this.selection.map(it => new THREE.Box3().setFromObject(it.mesh));
    const all = boxes.reduce((a, b) => a.union(b), new THREE.Box3());
    const ref = where === 'min' ? all.min[axis] : where === 'max' ? all.max[axis] : (all.min[axis] + all.max[axis]) / 2;
    this.selection.forEach((it, i) => {
      const b = boxes[i];
      const cur = where === 'min' ? b.min[axis] : where === 'max' ? b.max[axis] : (b.min[axis] + b.max[axis]) / 2;
      it.mesh.position[axis] += ref - cur;
      if (axis === 'y') it.rest = it.mesh.position.y + this._extent(it, false).minY < 0.0008;
      this._settle(it, true);
    });
    this._changed();
  }
  /** Appende al muro (on) o rimette sul piano gli oggetti scelti. Appeso: la faccia del piatto di stampa va al muro. */
  setHang(on) {
    const wz = this.hangWallZ();
    if (wz == null) return;
    const U = this.U;
    for (const it of this.selection) {
      if (it.hang === on) continue;
      it.hang = on;
      if (on) {
        // la faccia che stava sul piatto (sotto) guarda il muro, il davanti del modello guarda la camera
        it.mesh.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
        const ex = this._extent(it, true);
        // appeso un po' sopra il piano (almeno 0,6 volte la misura di riferimento)
        it.mesh.position.y = Math.max(it.mesh.position.y, 0.6 * U - ex.minY);
        it.rest = false;
      } else {
        it.mesh.quaternion.identity();
        it.rest = true;
        const ex = this._extent(it, true);
        it.mesh.position.z = wz + 0.002 - ex.minZ + 0.2 * U;
      }
      this._settle(it, true);
    }
    this._changed();
  }
  /**
   * Separa un oggetto nei suoi pezzi staccati: ogni pezzo diventa un oggetto, nello stesso punto e con gli stessi
   * colori. Restituisce i nuovi oggetti (o [] se e' un pezzo solo).
   */
  splitItem(item, PaintModel) {
    const parts = item.pm.components(32);
    if (parts.length < 2) return [];
    item.mesh.updateMatrixWorld();
    const out = [];
    const toY = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    parts.forEach((tris, k) => {
      const pos = new Float32Array(tris.length * 9), tri = new Uint8Array(tris.length);
      tris.forEach((t, j) => { pos.set(item.pm.pos.subarray(t * 9, t * 9 + 9), j * 9); tri[j] = item.pm.tri[t]; });
      const pm = new PaintModel(pos, tri, item.pm.slots.map(s => ({ ...s })));
      // centro del pezzo (mm, Y in alto) -> punto nel mondo dell'oggetto di partenza
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos.slice(), 3));
      g.applyMatrix4(toY); g.computeBoundingBox();
      const c = g.boundingBox.getCenter(new THREE.Vector3());
      g.dispose();
      const world = c.sub(item.centerMm).multiplyScalar(0.001).applyMatrix4(item.mesh.matrixWorld);
      const it = this.addItem({ name: `${item.name} ${k + 1}`, pm, meta: { ...item.meta }, lamp: JSON.parse(JSON.stringify(item.lamp)), q: item.mesh.quaternion.toArray(), p: [world.x, world.z], y: world.y, rest: false, hang: item.hang }, false);
      out.push(it);
    });
    this.removeItem(item, false);
    for (const it of out) { it.rest = item.rest && it.mesh.position.y + this._extent(it, true).minY < 0.0015; this._settle(it, true); }
    this.selection = out; this.selected = out[0];
    this._changed();
    if (this.onSelect) this.onSelect(this.selected);
    return out;
  }
  /** Unisce gli oggetti scelti in un oggetto solo (dove sono adesso), coi loro colori. */
  mergeSelection(PaintModel) {
    const sel = this.selection;
    if (sel.length < 2) return null;
    // tutto nel riferimento del mondo, in mm con Z in alto (come i file)
    const toZ = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    const chunks = [], tris = [], slots = [];
    let n = 0;
    for (const it of sel) {
      it.mesh.updateMatrixWorld();
      const m = new THREE.Matrix4().makeScale(1000, 1000, 1000).multiply(toZ).multiply(it.mesh.matrixWorld)
        .multiply(new THREE.Matrix4().makeScale(0.001, 0.001, 0.001))
        .multiply(new THREE.Matrix4().makeTranslation(-it.centerMm.x, -it.centerMm.y, -it.centerMm.z))
        .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(it.pm.pos.slice(), 3));
      g.applyMatrix4(m);
      chunks.push(g.attributes.position.array);
      // colori: uguali (stesso nome e tinta) si uniscono
      const map = it.pm.slots.map(s => {
        let i = slots.findIndex(x => x.color === s.color && x.name === s.name);
        if (i < 0 && slots.length < 64) { slots.push({ ...s }); i = slots.length - 1; }
        return Math.max(0, i);
      });
      for (let t = 0; t < it.pm.n; t++) tris.push(map[it.pm.tri[t]]);
      n += it.pm.n;
    }
    const pos = new Float32Array(n * 9);
    let o = 0;
    for (const c of chunks) { pos.set(c, o); o += c.length; }
    const pm = new PaintModel(pos, Uint8Array.from(tris), slots);
    // centro esatto dei vertici (mm, Z in alto -> metri, Y in alto): li' va il nuovo oggetto
    const gb = new THREE.BufferGeometry();
    gb.setAttribute('position', new THREE.BufferAttribute(pos.slice(), 3));
    gb.rotateX(-Math.PI / 2); gb.computeBoundingBox();
    const c = gb.boundingBox.getCenter(new THREE.Vector3()).multiplyScalar(0.001);
    gb.dispose();
    const rest = sel.some(it => it.rest);
    const hang = sel.every(it => it.hang);
    for (const it of [...sel]) this.removeItem(it, false);
    const it = this.addItem({ name: sel[0].name, pm, meta: { ...sel[0].meta, bytes: null, plates: [] }, q: [0, 0, 0, 1], p: [c.x, c.z], y: c.y, rest, hang }, false);
    this._settle(it, true);
    this.selection = [it]; this.selected = it;
    this._changed();
    if (this.onSelect) this.onSelect(it);
    return it;
  }

  // ---------- ambiente ----------
  setEnv(key, tint, light) {
    const changed = key !== this.envKey;
    this.envKey = key; this.tint = tint; this.light = light;
    // nuovo ambiente: gli appesi vanno sul suo muro, gli altri non devono stare dietro al muro
    if (changed) for (const it of this.items) this._settle(it, true);
    this.rebuildEnv();
    if (changed) this._attachGizmo();
  }
  /** Posizioni salvate degli oggetti da ufficio (null = attorno agli oggetti). */
  setProps(p) { this.props = p ? JSON.parse(JSON.stringify(p)) : null; }
  resetProps() {
    // rimette tazza, portapenne e quaderno attorno agli oggetti, e i muri dietro di loro
    this.props = null; this.walls = {};
    for (const it of this.items) this._settle(it, true);
    this.rebuildEnv();
    if (this.onItemsChanged) this.onItemsChanged();
  }
  setWalls(w) { this.walls = w ? { ...w } : {}; }
  setExposure(e) {
    this.userExposure = e;
    this._applyExposure();
  }
  _applyExposure() {
    const e = (this.envObj ? this.envObj.exposure : 1) * this.userExposure;
    this.renderer.toneMappingExposure = e;
    if (this.tracer) this.tracer.setExposure(e);
    this.dirty = true;
  }
  /** Ingombro degli oggetti appoggiati (quelli appesi stanno sul muro e non decidono piano e mensola). */
  _envBox() {
    const b = new THREE.Box3();
    for (const it of this.items) if (!(it.hang && WALL_ENVS.includes(this.envKey))) b.union(new THREE.Box3().setFromObject(it.mesh));
    return b.isEmpty() ? this.box.clone() : b;
  }
  /** Muro fermo dell'ambiente: si calcola la prima volta dietro agli oggetti appoggiati, poi resta li'. */
  _wallZ() {
    const k = this.envKey;
    if (!WALL_ENVS.includes(k)) return null;
    if (k === 'scrivania' && !this.props) this.props = defaultProps(this._envBox());
    if (this.walls[k] == null) this.walls[k] = wallZFor(k, this.U, this._envBox(), this.props);
    return this.walls[k];
  }
  _envOpts(trace) {
    // gli oggetti da ufficio, la prima volta, si mettono attorno agli oggetti e poi restano dove sono
    if (this.envKey === 'scrivania' && !this.props) this.props = defaultProps(this._envBox());
    return { U: this.U, box: this._envBox(), rxz: this.rxz, tint: this.tint, light: this.light, props: this.props, night: this.night, wallZ: this._wallZ(), trace };
  }
  rebuildEnv() {
    const selProp = this.selected && this.selected.prop;
    if (selProp) this.tc.detach();
    if (this.envObj) { this.scene.remove(this.envObj.group); disposeGroup(this.envObj.group); }
    this.envObj = buildEnv(this.envKey, this._envOpts(false));
    this.scene.add(this.envObj.group);
    this.scene.environment = this.envObj.env;
    this.scene.environmentIntensity = this.envObj.envIntensity;
    this.scene.background = this.envObj.background;
    // davanti a un muro fermo non si gira oltre i lati del muro
    const lim = ENVS[this.envKey] && ENVS[this.envKey].maxAz;
    this.controls.minAzimuthAngle = lim ? -deg(lim) : -Infinity;
    this.controls.maxAzimuthAngle = lim ? deg(lim) : Infinity;
    this.controls.update();
    this._followCamera(this.envObj.group);
    this._applyExposure();
    if (selProp) { if (this._propObj(selProp)) this.select({ prop: selProp }); else this.select(null); }
    this.dirty = true;
    if (this.tracing) this._buildTraceScene();
  }
  _propObj(key, group = this.envObj && this.envObj.group) {
    let found = null;
    if (group) group.traverse(o => { if (!found && o.userData.prop === key) found = o; });
    return found;
  }
  camAzimuth() {
    const t = this.controls.target, p = this.camera.position;
    return Math.atan2(p.x - t.x, p.z - t.z);
  }
  /** Fondali da studio: girano con la camera (piatto girevole). Ambienti "veri" (fixed): restano fermi. */
  _followCamera(group) {
    const az = ENVS[this.envKey] && ENVS[this.envKey].fixed ? 0 : this.camAzimuth();
    if (Math.abs(group.rotation.y - az) > 1e-6) { group.rotation.y = az; group.updateMatrixWorld(true); this.dirty = true; }
  }

  // ---------- inquadrature ----------
  /** Distanza a cui gli oggetti (gli 8 spigoli del loro ingombro) stanno nell'immagine con il margine. */
  fitDistance(dirv, target, box = this.box) {
    const pts = [];
    const b = box;
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(new THREE.Vector3(x, y, z));
    const cam = this.camera.clone();
    cam.aspect = this.size.w / this.size.h; cam.updateProjectionMatrix();
    const margin = 0.82;
    const fits = d => {
      cam.position.copy(dirv).multiplyScalar(d).add(target);
      cam.lookAt(target); cam.updateMatrixWorld();
      for (const p of pts) {
        const q = p.clone().project(cam);
        if (q.z > 1 || q.z < -1 || Math.abs(q.x) > margin || Math.abs(q.y) > margin) return false;
      }
      return true;
    };
    const R = box.getBoundingSphere(new THREE.Sphere()).radius;
    let lo = R * 0.1, hi = R * 40;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    return hi;
  }
  center() { return this.box.getCenter(new THREE.Vector3()); }
  _R() { return this.box.getBoundingSphere(new THREE.Sphere()).radius; }
  /** Porta la camera su un'inquadratura { az, el, zoom, t } dell'insieme (o di un solo oggetto: only). */
  applyView(v, only = null) {
    const list = only ? (Array.isArray(only) ? only : [only]) : null;
    const box = list ? list.reduce((b, it) => b.union(new THREE.Box3().setFromObject(it.mesh)), new THREE.Box3()) : this.box;
    const c = box.getCenter(new THREE.Vector3());
    const R = box.getBoundingSphere(new THREE.Sphere()).radius;
    const target = c.clone().add(new THREE.Vector3(...v.t).multiplyScalar(R));
    const lim = ENVS[this.envKey] && ENVS[this.envKey].maxAz;
    const az = lim ? Math.max(-lim, Math.min(lim, v.az)) : v.az;
    const d = new THREE.Vector3(Math.sin(deg(az)) * Math.cos(deg(v.el)), Math.sin(deg(v.el)), Math.cos(deg(az)) * Math.cos(deg(v.el)));
    const dist = this.fitDistance(d, c, box) * v.zoom;
    this.controls.target.copy(target);
    this.camera.position.copy(d).multiplyScalar(dist).add(target);
    this.camera.lookAt(target);
    this.controls.update();
    this._followCamera(this.envObj.group);
    this.dirty = true;
    if (this.tracing) this._syncTrace(true);
  }
  /** Angoli della camera attorno al punto guardato: { az, el } in gradi (az 0 = davanti, positivo = da destra). */
  camAngles() {
    const d = this.camera.position.clone().sub(this.controls.target).normalize();
    return { az: rad2deg(Math.atan2(d.x, d.z)), el: rad2deg(Math.asin(Math.max(-1, Math.min(1, d.y)))) };
  }
  /**
   * Gira la camera attorno al punto guardato fino agli angoli dati (stessa distanza), con una breve animazione.
   * Rispetta i limiti dell'ambiente (davanti a un muro) e l'orizzonte.
   */
  orbitTo(az, el, animate = true) {
    const lim = ENVS[this.envKey] && ENVS[this.envKey].maxAz;
    if (lim) az = Math.max(-lim, Math.min(lim, az));
    el = Math.max(1.5, Math.min(88.5, el)); // sopra il piano e non esattamente dall'alto (camera instabile)
    const t = this.controls.target, dist = this.camera.position.distanceTo(t);
    const from = this.camAngles();
    let daz = ((az - from.az + 540) % 360) - 180;
    const set = (a, e) => {
      this.camera.position.set(Math.sin(deg(a)) * Math.cos(deg(e)), Math.sin(deg(e)), Math.cos(deg(a)) * Math.cos(deg(e))).multiplyScalar(dist).add(t);
      this.camera.lookAt(t);
      this.controls.update();
      this.dirty = true;
      if (this.onCameraChange) this.onCameraChange();
    };
    if (!animate) { set(from.az + daz, el); return; }
    const t0 = performance.now(), D = 280;
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / D), s = k * k * (3 - 2 * k);
      set(from.az + daz * s, from.el + (el - from.el) * s);
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }
  /**
   * Frecce: sposta camera e punto guardato insieme (dx destra/sinistra, dy su/giu', in frazioni della distanza),
   * oppure avvicina/allontana (zoom < 1 avvicina).
   */
  nudge(dx, dy, zoom = 1) {
    const cam = this.camera, t = this.controls.target;
    const dist = cam.position.distanceTo(t);
    if (zoom !== 1) {
      const off = cam.position.clone().sub(t).multiplyScalar(zoom);
      cam.position.copy(t).add(off);
    } else {
      cam.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      const move = right.multiplyScalar(dx * dist).add(up.multiplyScalar(dy * dist));
      cam.position.add(move); t.add(move);
    }
    this.controls.update();
    this.dirty = true;
    if (this.onCameraChange) this.onCameraChange();
  }
  /** Inquadratura attuale nello stesso formato (per salvarla al posto di quella di partenza). */
  currentView() {
    const c = this.center(), t = this.controls.target;
    const off = this.camera.position.clone().sub(t);
    const dist = off.length();
    const d = off.clone().normalize();
    const az = rad2deg(Math.atan2(d.x, d.z)), el = rad2deg(Math.asin(Math.max(-1, Math.min(1, d.y))));
    const zoom = dist / this.fitDistance(d, c);
    const tt = t.clone().sub(c).divideScalar(this._R());
    const r = x => Math.round(x * 1000) / 1000;
    return { az: r(az), el: r(el), zoom: r(zoom), t: [r(tt.x), r(tt.y), r(tt.z)] };
  }

  // ---------- strumenti: vista (sposta e ruota gli oggetti, gira la camera), pennello, secchiello ----------
  /** tool: 'orbit' | 'brush' | 'bucket'. Col pennello e il secchiello si gira col tasto destro. */
  setTool(tool) {
    this.tool = tool;
    const M = THREE.MOUSE;
    this.controls.mouseButtons = tool === 'orbit' ? { LEFT: M.ROTATE, MIDDLE: M.DOLLY, RIGHT: M.PAN } : { LEFT: -1, MIDDLE: M.PAN, RIGHT: M.ROTATE };
    this.controls.touches = tool === 'orbit' ? { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN } : { ONE: -1, TWO: THREE.TOUCH.DOLLY_ROTATE };
    this.frame.classList.toggle('painting', tool !== 'orbit');
    this.cursor.visible = false;
    // frecce e anelli solo in modalita' vista
    this._attachGizmo();
    this.dirty = true;
  }
  _ray(e) {
    const r = this.frame.getBoundingClientRect();
    const ndc = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.firstHitOnly = true;
    rc.setFromCamera(ndc, this.camera);
    return rc;
  }
  /** Oggetto sotto il puntatore: { item, tri, point, normal (mondo), lnormal (locale) } oppure null. */
  _hit(e, only = null) {
    const rc = this._ray(e);
    const meshes = only ? [only.mesh] : this.items.map(it => it.mesh);
    const h = rc.intersectObjects(meshes, false)[0];
    if (!h) return null;
    const ln = h.face.normal.clone();
    const n = ln.clone().transformDirection(h.object.matrixWorld);
    if (n.dot(rc.ray.direction) > 0) { n.negate(); ln.negate(); }
    return { item: h.object.userData.item, tri: Math.floor(h.face.a / 3), point: h.point, normal: n, lnormal: ln, dist: h.distance };
  }
  /** Oggetto da ufficio sotto il puntatore (chiave) e distanza. */
  _hitProp(e) {
    if (this.envKey !== 'scrivania' || !this.envObj) return null;
    const rc = this._ray(e);
    const props = [];
    this.envObj.group.traverse(o => { if (o.userData.prop) props.push(o); });
    const h = rc.intersectObjects(props, true)[0];
    if (!h) return null;
    let o = h.object;
    while (o && !o.userData.prop) o = o.parent;
    return o ? { prop: o.userData.prop, point: h.point, dist: h.distance } : null;
  }
  /** Triangoli dell'oggetto rivolti verso la camera dentro la sfera del pennello. */
  _brushTris(hit) {
    const mesh = hit.item.mesh, geo = mesh.geometry, idx = geo.index.array;
    const inv = mesh.matrixWorld.clone().invert();
    const sphere = new THREE.Sphere(hit.point.clone().applyMatrix4(inv), this.brushMm * 0.001);
    const cam = this.camera.position.clone().applyMatrix4(inv), nrm = new THREE.Vector3(), mid = new THREE.Vector3();
    const out = [];
    geo.boundsTree.shapecast({
      intersectsBounds: box => sphere.intersectsBox(box),
      intersectsTriangle: (tri, i) => {
        if (!tri.intersectsSphere(sphere)) return false;
        tri.getNormal(nrm); tri.getMidpoint(mid);
        // solo le facce viste dalla camera (non si dipinge attraverso le pareti sottili)
        if (nrm.dot(mid.sub(cam)) > 0 && nrm.dot(hit.lnormal) < 0.2) return false;
        out.push(Math.floor(idx[i * 3] / 3));
        return false;
      },
    });
    return out;
  }
  _toolHandlers() {
    const el = this.frame;
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 48), new THREE.MeshBasicMaterial({ color: 0x2f7bf6, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
    ring.renderOrder = 10; ring.visible = false;
    this.scene.add(ring);
    this.cursor = ring;
    this.tool = 'orbit'; this.brushMm = 3;
    let down = null, painting = false, drag = null;
    const placeCursor = h => {
      if (this.tool !== 'brush' || !h || h.item !== this.selected) { if (ring.visible) { ring.visible = false; this.dirty = true; } return; }
      ring.visible = true;
      ring.scale.setScalar(this.brushMm * 0.001);
      ring.position.copy(h.point).addScaledVector(h.normal, 0.0002);
      ring.lookAt(h.point.clone().add(h.normal));
      this.dirty = true;
    };
    // punto del piano orizzontale (all'altezza y) sotto il puntatore
    const onPlane = (e, y) => {
      const p = new THREE.Vector3();
      return this._ray(e).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), p) ? p : null;
    };
    el.addEventListener('pointerdown', e => {
      down = { x: e.clientX, y: e.clientY };
      if (e.button !== 0) return;
      // sugli anelli di rotazione decidono loro
      if (this.tool === 'orbit' && this.tc.axis) return;
      // Alt: si gira la vista anche partendo sopra un oggetto
      if (this.tool === 'orbit' && e.altKey) return;
      if (this.tool === 'orbit') {
        const h = this._hit(e), hp = this._hitProp(e);
        const useProp = hp && (!h || hp.dist < h.dist);
        if (!h && !useProp) return; // fuori dagli oggetti: gira la vista
        // sull'oggetto: lo si sceglie e lo si trascina (la vista resta ferma). Shift/Ctrl: selezione multipla
        this.controls.enabled = false;
        el.setPointerCapture(e.pointerId);
        const add = e.shiftKey || e.ctrlKey || e.metaKey;
        if (useProp) {
          if (!this.selected || this.selected.prop !== hp.prop) this.select({ prop: hp.prop });
          const obj = this._propObj(hp.prop), start = onPlane(e, hp.point.y);
          drag = { kind: 'prop', obj, y: hp.point.y, off: start ? obj.position.clone().sub(start) : new THREE.Vector3(), moved: false, prop: hp.prop };
          return;
        }
        if (add) { this.select(h.item, true); drag = { kind: 'none', moved: false }; return; }
        if (!this.selection.includes(h.item)) this.select(h.item);
        else if (this.selected !== h.item) { this.selected = h.item; if (this.onSelect) this.onSelect(h.item); }
        // il gruppo scelto scorre sul piano orizzontale (o sul muro, se l'oggetto preso e' appeso)
        const wall = h.item.hang && this.hangWallZ() != null;
        const plane = wall ? new THREE.Plane(new THREE.Vector3(0, 0, 1), -h.point.z) : new THREE.Plane(new THREE.Vector3(0, 1, 0), -h.point.y);
        const start = this._ray(e).ray.intersectPlane(plane, new THREE.Vector3());
        drag = { kind: 'items', plane, start, from: this.selection.map(it => ({ it, p: it.mesh.position.clone() })), moved: false, hit: h };
        return;
      }
      const h = this._hit(e);
      if (!h) return;
      // si dipinge solo l'oggetto scelto: il primo clic su un altro lo sceglie
      if (h.item !== this.selected) { this.select(h.item); down = null; return; }
      if (this.tool !== 'brush') return;
      painting = true;
      el.setPointerCapture(e.pointerId);
      if (this.onPaintStart) this.onPaintStart();
      if (this.onBrush) this.onBrush(this._brushTris(h));
      placeCursor(h);
    });
    el.addEventListener('pointermove', e => {
      if (drag) {
        if (drag.kind === 'none') return;
        if (!drag.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) return;
        if (drag.kind === 'prop') {
          const p = onPlane(e, drag.y);
          if (!p) return;
          drag.moved = true;
          drag.obj.position.x = p.x + drag.off.x;
          drag.obj.position.z = p.z + drag.off.z;
          drag.obj.updateMatrixWorld();
          this.props[drag.prop].x = drag.obj.position.x; this.props[drag.prop].z = drag.obj.position.z;
        } else {
          const p = drag.start && this._ray(e).ray.intersectPlane(drag.plane, new THREE.Vector3());
          if (!p) return;
          drag.moved = true;
          const d = p.sub(drag.start);
          for (const { it, p: p0 } of drag.from) { it.mesh.position.copy(p0).add(d); this._settle(it, false); }
          this._attachGizmo();
        }
        this.dirty = true;
        if (this.tracing) this._traceTransforms();
        return;
      }
      if (this.tool !== 'brush') return;
      const h = this._hit(e, this.selItem());
      placeCursor(h);
      if (painting && h && this.onBrush) this.onBrush(this._brushTris(h));
    });
    el.addEventListener('pointerleave', () => { if (!painting) placeCursor(null); });
    // la vista torna sempre libera a fine clic (anche se il puntatore si perde o qualcosa si interrompe)
    const release = () => { if (!this.tc.dragging) this.controls.enabled = true; };
    el.addEventListener('pointercancel', () => { drag = null; painting = false; release(); });
    el.addEventListener('lostpointercapture', () => { if (drag && !drag.moved) drag = null; release(); });
    window.addEventListener('pointerup', release);
    el.addEventListener('pointerup', e => {
      if (drag) {
        const d = drag;
        drag = null;
        this.controls.enabled = true;
        if (d.moved) {
          if (d.kind === 'items') for (const { it } of d.from) this._settle(it, true);
          this._changed();
        }
        // clic senza spostare su un modello: si sceglie anche il colore sotto il puntatore
        else if (d.hit && d.kind === 'items' && this.onPick) this.onPick(d.hit.item.pm.tri[d.hit.tri]);
        down = null;
        return;
      }
      if (painting) { painting = false; if (this.onPaintEnd) this.onPaintEnd(); down = null; return; }
      if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; return; }
      down = null;
      if (this.tool === 'orbit') { if (!this.tc.dragging && !this.tc.axis) this.select(null); return; }
      const h = this._hit(e, this.selItem());
      if (h && this.tool === 'bucket' && this.onBucket) this.onBucket(h.tri);
    });
  }

  // ---------- render ----------
  async startTrace(opts, onProgress) {
    this.traceOpts = opts;
    this.onProgress = onProgress;
    if (!this.tracerReady) this.tracerReady = (async () => {
      const { tracer, why } = await createTracer(this.frame);
      this.tracer = tracer; this.tracerWhy = why;
      this.tracer.onFrame = () => this._syncTrace(false);
    })();
    await this.tracerReady;
    this.tracer.setSize(this.size.w, this.size.h);
    await this.tracer.setDenoise(opts.denoise !== false);
    this.tracing = true;
    this._buildTraceScene();
    this._applyExposure();
    this.tracer.start(onProgress);
    this.renderer.domElement.style.visibility = 'hidden';
    this.tc.getHelper().visible = false;
  }
  stopTrace() {
    if (!this.tracing) return;
    this.tracing = false;
    this.tracer.stop();
    this.renderer.domElement.style.visibility = '';
    this.tc.getHelper().visible = true;
    this._attachGizmo();
    this.dirty = true;
  }
  setSamples(n) { if (this.traceOpts) this.traceOpts.samples = n; if (this.tracing) this.tracer.setSamples(n); }
  /** Scena per il path tracer: ambiente senza le luci di sola anteprima, oggetti (stesse posizioni e normali). */
  _buildTraceScene(withModel = true) {
    const scene = new THREE.Scene();
    const env = buildEnv(this.envKey, this._envOpts(true));
    scene.add(env.group);
    if (this.traceModel) for (const m of this.traceModel) m.geometry.dispose();
    this.traceModel = [];
    if (withModel) for (const it of this.items) {
      for (const m of this._slotMeshes(it)) { scene.add(m); this.traceModel.push(m); }
      // lampadina: illumina cio' che vede direttamente (es. il piano sotto una lampada aperta in basso)
      if (it.lamp.on && it.lamp.diffuser.length) {
        const b = new THREE.PointLight(kelvinColor(it.lamp.temp), BULB_CD * it.lamp.power, 0, 2);
        b.position.copy(this.bulbWorld(it));
        scene.add(b);
      }
    }
    scene.environment = env.env;
    scene.environmentIntensity = env.envIntensity;
    scene.background = env.background;
    if (this.traceEnv) disposeGroup(this.traceEnv.group);
    this.traceEnv = env;
    this.traceScene = scene;
    this.traceCam = this.traceCam || new THREE.PerspectiveCamera();
    this._copyCam();
    this._followCamera(env.group);
    this._traceAz = env.group.rotation.y;
    this.tracer.setScene(scene, this.traceCam, this.traceOpts.samples);
  }
  /** Per il path tracer: una mesh per colore dell'oggetto, con la sua posizione e rotazione. */
  _slotMeshes(it) {
    const pm = it.pm, geo = it.mesh.geometry;
    const P = geo.attributes.position.array, N = geo.attributes.normal.array;
    const counts = pm.counts();
    it.traceMats = pm.slots.map((s, i) => (it.traceMats && it.traceMats[i]) || new THREE.MeshPhysicalMaterial({ roughness: 0.42, metalness: 0, side: THREE.DoubleSide }));
    pm.slots.forEach((s, i) => { it.traceMats[i].color.set(s.color); applyMat(it.traceMats[i], s); });
    // lampada: il diffusore emette luce (sul sito non si simula la luce che attraversa la plastica: lo fa Blender)
    const L = it.lamp, lampOn = L.on && L.diffuser.length > 0, col = kelvinColor(L.temp);
    pm.slots.forEach((s, i) => {
      const m = it.traceMats[i], dif = lampOn && L.diffuser.includes(i);
      if (dif) applyMat(m, { ...s, mat: 'plastic' }); // il diffusore resta plastica (la luce la fa l'emissione)
      m.emissive.copy(dif ? col.clone().lerp(new THREE.Color(1, 1, 1), 0.45).multiply(m.color) : new THREE.Color(0));
      m.emissiveIntensity = dif ? GLOW_TRACE * L.power : 0;
    });
    const bufs = counts.map(c => ({ p: new Float32Array(c * 9), n: new Float32Array(c * 9), o: 0 }));
    for (let t = 0; t < pm.n; t++) {
      const b = bufs[pm.tri[t]];
      b.p.set(P.subarray(t * 9, t * 9 + 9), b.o); b.n.set(N.subarray(t * 9, t * 9 + 9), b.o); b.o += 9;
    }
    const out = [];
    bufs.forEach((b, i) => {
      if (!counts[i]) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.p, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(b.n, 3));
      const m = new THREE.Mesh(g, it.traceMats[i]);
      m.userData.item = it;
      m.position.copy(it.mesh.position); m.quaternion.copy(it.mesh.quaternion);
      out.push(m);
    });
    return out;
  }
  /** Oggetti spostati o ruotati durante il render: si copiano posizioni e rotazioni. */
  _traceTransforms() {
    if (!this.tracing || !this.traceModel) return;
    for (const m of this.traceModel) { m.position.copy(m.userData.item.mesh.position); m.quaternion.copy(m.userData.item.mesh.quaternion); }
    if (this.props) for (const [k, p] of Object.entries(this.props)) {
      const o = this._propObj(k, this.traceEnv.group);
      if (o) { o.position.set(p.x, 0, p.z); o.quaternion.fromArray(p.q); }
    }
    this.tracer.updateTransforms();
  }
  /** Rifa la scena del render con o senza gli oggetti (seconda passata del "solo ombra"). */
  traceWithModel(on) { this._buildTraceScene(on); }
  _copyCam() {
    const v = this.camera, c = this.traceCam;
    v.updateMatrixWorld();
    const key = v.matrixWorld.elements.join(',') + v.fov + '|' + this.size.w + 'x' + this.size.h;
    if (key === this._camKey) return false;
    this._camKey = key;
    c.position.copy(v.position); c.quaternion.copy(v.quaternion);
    c.fov = v.fov; c.aspect = this.size.w / this.size.h; c.near = v.near; c.far = v.far;
    c.updateProjectionMatrix(); c.updateMatrixWorld();
    return true;
  }
  _syncTrace(force) {
    if (!this.tracing || !this.traceCam) return;
    if (force) this._camKey = null;
    if (!this._copyCam()) return;
    this._followCamera(this.traceEnv.group);
    const az = this.traceEnv.group.rotation.y;
    if (az !== this._traceAz) {
      // WebGPU: si sposta l'ambiente subito; WebGL: a fine trascinamento (va rifatta la scena)
      if (this.tracer.gpu || force) { this._traceAz = az; this.tracer.updateTransforms(); }
      else this._rotPending = true;
    }
    this.tracer.updateCamera();
  }
  _traceRotateEnd() {
    if (this._rotPending && this.tracing) { this._rotPending = false; this._traceAz = this.traceEnv.group.rotation.y; this.tracer.updateTransforms(); }
  }

  /** Miniatura della scena per l'elenco dei progetti (JPEG piccolo), senza frecce ne' cursore. */
  thumb() {
    if (!this.items.length) return null;
    try {
      const h = this.tc.getHelper(), hv = h.visible, cv = this.cursor.visible;
      h.visible = false; this.cursor.visible = false;
      this.renderer.render(this.scene, this.camera);
      const c = document.createElement('canvas');
      c.width = 160; c.height = Math.round(160 * this.size.h / this.size.w);
      c.getContext('2d').drawImage(this.renderer.domElement, 0, 0, c.width, c.height);
      h.visible = hv; this.cursor.visible = cv;
      this.dirty = true;
      return c.toDataURL('image/jpeg', 0.72);
    } catch (e) { return null; }
  }
  /** Sagoma degli oggetti (0..1 per pixel, antialias) alla dimensione dell'immagine: per il "solo ombra". */
  renderMask() {
    const { w, h } = this.size;
    const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4 });
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    for (const it of this.items) { const m = new THREE.Mesh(it.mesh.geometry, white); m.position.copy(it.mesh.position); m.quaternion.copy(it.mesh.quaternion); scene.add(m); }
    const cam = this.camera.clone();
    cam.aspect = w / h; cam.updateProjectionMatrix();
    const r = this.renderer;
    const tm = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(rt);
    r.render(scene, cam);
    const px = new Uint8Array(w * h * 4);
    r.readRenderTargetPixels(rt, 0, 0, w, h, px);
    r.setRenderTarget(null);
    r.toneMapping = tm;
    rt.dispose(); white.dispose();
    // le righe arrivano dal basso: si capovolgono
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[(h - 1 - y) * w + x] = px[(y * w + x) * 4] / 255;
    this.dirty = true;
    return out;
  }
}

function disposeGroup(g) {
  g.traverse(o => {
    if (o.isMesh) {
      o.geometry.dispose();
      const m = o.material; if (m.map) m.map.dispose(); m.dispose();
    }
  });
}
