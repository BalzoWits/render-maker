// Studio: anteprima (WebGL normale), camera e inquadrature, oggetti (piu' modelli, ognuno coi suoi colori,
// spostabili sul piano e ruotabili con gli anelli), oggetti da ufficio spostabili, scena per il render.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { buildEnv, defaultProps, ENVS } from './envs.js?v=mx36m8io';
import { createTracer } from './tracer.js?v=mx36m8io';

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
  m.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float glow;\nvarying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vGlow * vColor.rgb;');
  };
  return m;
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

    // anelli di rotazione sull'oggetto scelto
    this.tc = new TransformControls(this.camera, frame);
    this.tc.setMode('rotate');
    this.tc.setSpace('world');
    this.tc.setSize(0.9);
    this.tc.addEventListener('dragging-changed', e => { this.controls.enabled = !e.value; });
    this.tc.addEventListener('objectChange', () => this._onGizmoChange(false));
    this.tc.addEventListener('mouseUp', () => this._onGizmoChange(true));
    this.tc.addEventListener('change', () => { this.dirty = true; });
    this.scene.add(this.tc.getHelper());

    this.modelGroup = new THREE.Group();
    this.scene.add(this.modelGroup);
    this.items = [];          // { id, name, pm, mesh, r, pts, traceMats, meta }
    this.selected = null;     // oggetto scelto (o oggetto da ufficio: { prop: chiave })
    this.props = null;        // posizioni degli oggetti da ufficio { chiave: { x, z, q } }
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
    const item = { id: nextId++, name: it.name, pm: it.pm, meta: it.meta || {}, lamp: { ...DEFAULT_LAMP, ...(it.lamp || {}) } };
    this._buildMesh(item);
    item.mesh.quaternion.fromArray(it.q || [0, 0, 0, 1]);
    if (it.p) item.mesh.position.set(it.p[0], 0, it.p[1]);
    else this._placeBeside(item);
    this._drop(item, true);
    this.items.push(item);
    this.modelGroup.add(item.mesh);
    if (rebuild) this.sceneChanged();
    return item;
  }
  removeItem(item) {
    const i = this.items.indexOf(item);
    if (i < 0) return;
    this.items.splice(i, 1);
    this.modelGroup.remove(item.mesh);
    item.mesh.geometry.dispose();
    if (this.selected === item) this.select(null);
    this.sceneChanged();
  }
  clearItems() {
    for (const it of this.items) { this.modelGroup.remove(it.mesh); it.mesh.geometry.dispose(); }
    this.items = [];
    this.select(null);
  }
  /** Stato salvabile di un oggetto: posizione e rotazione. */
  itemPose(item) { return { q: item.mesh.quaternion.toArray(), p: [item.mesh.position.x, item.mesh.position.z] }; }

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
    // normali morbide sulle curve, spigoli netti oltre i 30 gradi (stesso ordine dei triangoli); poi in metri
    const n = toCreasedNormals(g, deg(30));
    if (n !== g) g.dispose();
    n.scale(0.001, 0.001, 0.001);
    n.setAttribute('color', new THREE.BufferAttribute(new Float32Array(item.pm.n * 9), 3));
    n.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(item.pm.n * 3), 1));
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
  /** Appoggia l'oggetto sul piano (Y = 0): il punto piu' basso dopo la rotazione tocca il piano. */
  _drop(item, exact) {
    const P = exact ? item.mesh.geometry.attributes.position.array : item.pts;
    const e = new THREE.Matrix4().makeRotationFromQuaternion(item.mesh.quaternion).elements;
    let minY = Infinity;
    for (let k = 0; k < P.length; k += 3) { const y = e[1] * P[k] + e[5] * P[k + 1] + e[9] * P[k + 2]; if (y < minY) minY = y; }
    item.mesh.position.y = -minY;
    item.mesh.updateMatrixWorld();
  }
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
    if (this.tracing && it.traceMats && it.traceMats[i]) { it.traceMats[i].color.set(color); this.tracer.updateMaterials(); }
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
  /** Oggetto (modello) scelto, o null se e' scelto un oggetto da ufficio o niente. */
  selItem() { return this.selected && this.selected.pm ? this.selected : null; }
  /** Sceglie un oggetto (modello o oggetto da ufficio) e ci mette gli anelli. */
  select(sel) {
    this.selected = sel;
    const obj = sel ? (sel.pm ? sel.mesh : this._propObj(sel.prop)) : null;
    if (obj && this.tool === 'orbit') this.tc.attach(obj); else this.tc.detach();
    // gli oggetti da ufficio girano solo su se stessi
    const prop = !!(sel && sel.prop);
    this.tc.showX = this.tc.showZ = !prop;
    this.dirty = true;
    if (this.onSelect) this.onSelect(sel);
  }
  sizeMm(item) { const s = new THREE.Box3().setFromObject(item.mesh).getSize(new THREE.Vector3()).multiplyScalar(1000); return [s.x, s.z, s.y]; }
  /** Rotazione di 90 gradi attorno a un asse del mondo (0 X, 1 Y, 2 Z) dell'oggetto scelto. */
  rotate90(axis) {
    const it = this.selItem();
    if (!it) return;
    const ax = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)][axis];
    it.mesh.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(ax, Math.PI / 2));
    this._drop(it, true);
    this.sceneChanged();
    if (this.onItemsChanged) this.onItemsChanged();
  }
  _onGizmoChange(end) {
    const sel = this.selected;
    if (!sel) return;
    if (sel.pm) this._drop(sel, end);
    else {
      // oggetto da ufficio: resta appoggiato, si ricorda la rotazione
      const o = this._propObj(sel.prop);
      if (o) { this.props[sel.prop].q = o.quaternion.toArray(); }
    }
    this.dirty = true;
    if (this.tracing) this._traceTransforms();
    if (end) { this.sceneChanged(); if (this.onItemsChanged) this.onItemsChanged(); }
  }

  // ---------- ambiente ----------
  setEnv(key, tint, light) {
    this.envKey = key; this.tint = tint; this.light = light;
    this.rebuildEnv();
  }
  /** Posizioni salvate degli oggetti da ufficio (null = attorno agli oggetti). */
  setProps(p) { this.props = p ? JSON.parse(JSON.stringify(p)) : null; }
  resetProps() { this.props = null; this.rebuildEnv(); if (this.onItemsChanged) this.onItemsChanged(); }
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
  _envOpts(trace) {
    // gli oggetti da ufficio, la prima volta, si mettono attorno agli oggetti e poi restano dove sono
    if (this.envKey === 'scrivania' && !this.props) this.props = defaultProps(this.box);
    return { U: this.U, box: this.box, rxz: this.rxz, tint: this.tint, light: this.light, props: this.props, night: this.night, trace };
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
    const box = only ? new THREE.Box3().setFromObject(only.mesh) : this.box;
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
    // gli anelli solo in modalita' vista
    if (tool === 'orbit' && this.selected) this.select(this.selected); else this.tc.detach();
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
      if (this.tool === 'orbit') {
        const h = this._hit(e), hp = this._hitProp(e);
        const useProp = hp && (!h || hp.dist < h.dist);
        if (!h && !useProp) return; // fuori dagli oggetti: gira la vista
        // sull'oggetto: lo si sceglie e lo si trascina sul piano (la vista resta ferma)
        this.controls.enabled = false;
        el.setPointerCapture(e.pointerId);
        const sel = useProp ? { prop: hp.prop } : h.item;
        if (!this.selected || (sel.pm ? this.selected !== sel : this.selected.prop !== sel.prop)) this.select(sel);
        const obj = useProp ? this._propObj(hp.prop) : h.item.mesh;
        const pt = (useProp ? hp.point : h.point).y;
        const start = onPlane(e, pt);
        drag = { obj, y: pt, off: start ? obj.position.clone().sub(start) : new THREE.Vector3(), moved: false, prop: useProp ? hp.prop : null, hit: h };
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
        const p = onPlane(e, drag.y);
        if (!p) return;
        if (!drag.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) return;
        drag.moved = true;
        drag.obj.position.x = p.x + drag.off.x;
        drag.obj.position.z = p.z + drag.off.z;
        drag.obj.updateMatrixWorld();
        if (drag.prop) { this.props[drag.prop].x = drag.obj.position.x; this.props[drag.prop].z = drag.obj.position.z; }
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
    el.addEventListener('pointerup', e => {
      if (drag) {
        const d = drag;
        drag = null;
        this.controls.enabled = true;
        if (d.moved) { this.sceneChanged(); if (this.onItemsChanged) this.onItemsChanged(); }
        // clic senza spostare su un modello: si sceglie anche il colore sotto il puntatore
        else if (d.hit && !d.prop && this.onPick) this.onPick(d.hit.item.pm.tri[d.hit.tri]);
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
    pm.slots.forEach((s, i) => it.traceMats[i].color.set(s.color));
    // lampada: il diffusore emette luce (sul sito non si simula la luce che attraversa la plastica: lo fa Blender)
    const L = it.lamp, lampOn = L.on && L.diffuser.length > 0, col = kelvinColor(L.temp);
    pm.slots.forEach((s, i) => {
      const m = it.traceMats[i], dif = lampOn && L.diffuser.includes(i);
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
