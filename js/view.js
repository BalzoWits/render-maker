// Studio: anteprima (WebGL normale), camera e inquadrature, modello coi colori, scena per il render.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildEnv } from './envs.js?v=mx31ysh6';
import { createTracer } from './tracer.js?v=mx31ysh6';

const FOV = 30;
const deg = d => d * Math.PI / 180, rad2deg = r => r * 180 / Math.PI;

// inquadrature di partenza: az (0 = davanti, positivo = da destra), el, zoom (1 = modello che riempie
// l'immagine con un po' di margine), t = spostamento del punto guardato (in raggi del modello)
export const DEFAULT_VIEWS = {
  fronte:    { name: 'Fronte', az: 0, el: 10, zoom: 1, t: [0, 0, 0] },
  tq:        { name: '¾', az: 35, el: 24, zoom: 1, t: [0, 0, 0] },
  lato:      { name: 'Lato', az: 90, el: 10, zoom: 1, t: [0, 0, 0] },
  alto:      { name: 'Alto', az: 25, el: 62, zoom: 1, t: [0, 0, 0] },
  dettaglio: { name: 'Dettaglio', az: 30, el: 20, zoom: 0.5, t: [0, 0.15, 0] },
};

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

    this.modelGroup = new THREE.Group();
    this.scene.add(this.modelGroup);
    this.slots = [];      // { name, color, src (Float32Array mm Z-up), mat, geo, mesh }
    this.rot = [0, 0, 0]; // quarti di giro attorno a X, Y, Z
    this.U = 0.05; this.box = new THREE.Box3(new THREE.Vector3(-0.05, 0, -0.05), new THREE.Vector3(0.05, 0.1, 0.05)); this.rxz = 0.05;
    this.envKey = 'bianco'; this.tint = null; this.light = 0; this.userExposure = 1;
    this.size = { w: 2048, h: 1536 };
    this.dirty = true;
    this._pickHandlers();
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

  // ---------- modello ----------
  /** slots: [{ name, color, pos (Float32Array, mm, Z in alto) }] */
  setModel(slots, rot = [0, 0, 0]) {
    for (const s of this.slots) { s.geo.dispose(); s.mat.dispose(); }
    this.slots = slots.map(s => ({ name: s.name, color: s.color, src: s.pos }));
    this.rot = rot.slice();
    this._buildGeometry();
  }
  setRotation(rot) { this.rot = rot.slice(); for (const s of this.slots) s.geo.dispose(); this._buildGeometry(); }

  _buildGeometry() {
    this.modelGroup.clear();
    // Z in alto -> Y in alto, poi i quarti di giro scelti. Si resta in mm fino alle normali: toCreasedNormals
    // riconosce i vertici uguali arrotondando a 0,01 unita' (in metri unirebbe tutto in celle di 1 cm).
    const m = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    const r = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(this.rot[0] * Math.PI / 2, this.rot[1] * Math.PI / 2, this.rot[2] * Math.PI / 2, 'XYZ'));
    m.premultiply(r);
    const box = new THREE.Box3();
    const geos = this.slots.map(s => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(s.src), 3));
      g.applyMatrix4(m);
      g.computeBoundingBox();
      box.union(g.boundingBox);
      return g;
    });
    // centro in X/Z, appoggiato a terra
    const c = box.getCenter(new THREE.Vector3());
    const shift = new THREE.Vector3(-c.x, -box.min.y, -c.z);
    let rxz = 0;
    this.slots.forEach((s, i) => {
      let g = geos[i];
      g.translate(shift.x, shift.y, shift.z);
      const p = g.attributes.position.array;
      for (let k = 0; k < p.length; k += 3) { const d = p[k] * p[k] + p[k + 2] * p[k + 2]; if (d > rxz) rxz = d; }
      // normali morbide sulle curve, spigoli netti oltre i 30 gradi; poi da mm a metri
      const n = toCreasedNormals(g, deg(30));
      if (n !== g) g.dispose();
      n.scale(0.001, 0.001, 0.001);
      n.computeBoundingBox(); n.computeBoundingSphere();
      if (!s.mat) s.mat = new THREE.MeshPhysicalMaterial({ color: s.color, roughness: 0.42, metalness: 0, side: THREE.DoubleSide });
      s.geo = n;
      s.mesh = new THREE.Mesh(n, s.mat);
      s.mesh.castShadow = s.mesh.receiveShadow = true;
      s.mesh.userData.slot = i;
      this.modelGroup.add(s.mesh);
    });
    box.translate(shift);
    box.min.multiplyScalar(0.001); box.max.multiplyScalar(0.001);
    this.box = box;
    this.rxz = Math.sqrt(rxz) * 0.001;
    this.U = Math.max(0.005, box.getBoundingSphere(new THREE.Sphere()).radius);
    this.rebuildEnv();
    this.dirty = true;
  }
  setColor(i, color) {
    const s = this.slots[i];
    s.color = color; s.mat.color.set(color);
    this.dirty = true;
    if (this.tracing) this.tracer.updateMaterials();
  }
  /** Breve lampeggio della parte scelta (solo anteprima). */
  flash(i) {
    const s = this.slots[i];
    if (!s) return;
    const t0 = performance.now();
    const step = () => {
      const k = Math.max(0, 1 - (performance.now() - t0) / 700);
      s.mat.emissive.setRGB(0.18 * k, 0.35 * k, 0.9 * k);
      this.dirty = true;
      if (k > 0) requestAnimationFrame(step);
    };
    step();
  }
  modelSizeMm() { const s = this.box.getSize(new THREE.Vector3()).multiplyScalar(1000); return [s.x, s.z, s.y]; }

  // ---------- ambiente ----------
  setEnv(key, tint, light) {
    this.envKey = key; this.tint = tint; this.light = light;
    this.rebuildEnv();
  }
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
  _envOpts(trace) { return { U: this.U, box: this.box, rxz: this.rxz, tint: this.tint, light: this.light, trace }; }
  rebuildEnv() {
    if (this.envObj) { this.scene.remove(this.envObj.group); disposeGroup(this.envObj.group); }
    this.envObj = buildEnv(this.envKey, this._envOpts(false));
    this.scene.add(this.envObj.group);
    this.scene.environment = this.envObj.env;
    this.scene.environmentIntensity = this.envObj.envIntensity;
    this.scene.background = this.envObj.background;
    this._followCamera(this.envObj.group);
    this._applyExposure();
    this.dirty = true;
    if (this.tracing) this._buildTraceScene();
  }
  camAzimuth() {
    const t = this.controls.target, p = this.camera.position;
    return Math.atan2(p.x - t.x, p.z - t.z);
  }
  _followCamera(group) {
    const az = this.camAzimuth();
    if (Math.abs(group.rotation.y - az) > 1e-6) { group.rotation.y = az; group.updateMatrixWorld(true); this.dirty = true; }
  }

  // ---------- inquadrature ----------
  /** Distanza a cui il modello (gli 8 spigoli del suo ingombro) sta nell'immagine con il margine. */
  fitDistance(dirv, target) {
    const pts = [];
    const b = this.box;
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
    let lo = this.U * 0.2, hi = this.U * 40;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    return hi;
  }
  center() { return this.box.getCenter(new THREE.Vector3()); }
  /** Porta la camera su un'inquadratura { az, el, zoom, t }. */
  applyView(v) {
    const c = this.center();
    const target = c.clone().add(new THREE.Vector3(...v.t).multiplyScalar(this.U));
    const d = new THREE.Vector3(Math.sin(deg(v.az)) * Math.cos(deg(v.el)), Math.sin(deg(v.el)), Math.cos(deg(v.az)) * Math.cos(deg(v.el)));
    const dist = this.fitDistance(d, c) * v.zoom;
    this.controls.target.copy(target);
    this.camera.position.copy(d).multiplyScalar(dist).add(target);
    this.camera.lookAt(target);
    this.controls.update();
    this._followCamera(this.envObj.group);
    this.dirty = true;
    if (this.tracing) this._syncTrace(true);
  }
  /** Inquadratura attuale nello stesso formato (per salvarla al posto di quella di partenza). */
  currentView() {
    const c = this.center(), t = this.controls.target;
    const off = this.camera.position.clone().sub(t);
    const dist = off.length();
    const d = off.clone().normalize();
    const az = rad2deg(Math.atan2(d.x, d.z)), el = rad2deg(Math.asin(Math.max(-1, Math.min(1, d.y))));
    const zoom = dist / this.fitDistance(d, c);
    const tt = t.clone().sub(c).divideScalar(this.U);
    const r = x => Math.round(x * 1000) / 1000;
    return { az: r(az), el: r(el), zoom: r(zoom), t: [r(tt.x), r(tt.y), r(tt.z)] };
  }

  // ---------- selezione di una parte col clic ----------
  _pickHandlers() {
    const el = this.frame;
    let down = null;
    el.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; return; }
      down = null;
      const r = el.getBoundingClientRect();
      const ndc = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
      const rc = new THREE.Raycaster();
      rc.setFromCamera(ndc, this.camera);
      const hit = rc.intersectObjects(this.modelGroup.children, false)[0];
      if (hit && this.onPick) this.onPick(hit.object.userData.slot);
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
  }
  stopTrace() {
    if (!this.tracing) return;
    this.tracing = false;
    this.tracer.stop();
    this.renderer.domElement.style.visibility = '';
    this.dirty = true;
  }
  setSamples(n) { if (this.traceOpts) this.traceOpts.samples = n; if (this.tracing) this.tracer.setSamples(n); }
  /** Scena per il path tracer: ambiente senza le luci di sola anteprima, modello (stesse geometrie e materiali). */
  _buildTraceScene(withModel = true) {
    const scene = new THREE.Scene();
    const env = buildEnv(this.envKey, this._envOpts(true));
    scene.add(env.group);
    if (withModel) for (const s of this.slots) scene.add(new THREE.Mesh(s.geo, s.mat));
    scene.environment = env.env;
    scene.environmentIntensity = env.envIntensity;
    scene.background = env.background;
    if (this.traceEnv) disposeGroup(this.traceEnv.group, true);
    this.traceEnv = env;
    this.traceScene = scene;
    this.traceCam = this.traceCam || new THREE.PerspectiveCamera();
    this._copyCam();
    this._followCamera(env.group);
    this._traceAz = env.group.rotation.y;
    this.tracer.setScene(scene, this.traceCam, this.traceOpts.samples);
  }
  /** Rifa la scena del render con o senza il modello (seconda passata del "solo ombra"). */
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

  /** Sagoma del modello (0..1 per pixel, antialias) alla dimensione dell'immagine: per il "solo ombra". */
  renderMask() {
    const { w, h } = this.size;
    const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4 });
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    for (const s of this.slots) scene.add(new THREE.Mesh(s.geo, white));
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

function disposeGroup(g, keepShared = false) {
  g.traverse(o => {
    if (o.isMesh) {
      o.geometry.dispose();
      if (!keepShared) { const m = o.material; if (m.map) m.map.dispose(); m.dispose(); }
    }
  });
}
