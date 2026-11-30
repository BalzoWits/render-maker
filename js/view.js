// Studio: anteprima (WebGL normale), camera e inquadrature, modello coi colori, scena per il render.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { buildEnv, ENVS } from './envs.js?v=mx32x9w2';
import { createTracer } from './tracer.js?v=mx32x9w2';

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
    this.pm = null;          // PaintModel: triangoli e colori
    this.modelMesh = null;   // anteprima: una mesh sola coi colori per vertice
    this.rot = [0, 0, 0];    // quarti di giro attorno a X, Y, Z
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

  // ---------- modello ----------
  /** pm: PaintModel (triangoli in mm con Z in alto, colore per triangolo). rot: quarti di giro X, Y, Z. */
  setModel(pm, rot = [0, 0, 0]) {
    this.pm = pm;
    this.rot = rot.slice();
    this._buildGeometry();
  }
  setRotation(rot) { this.rot = rot.slice(); this._buildGeometry(); }

  _buildGeometry() {
    if (this.modelMesh) { this.modelGroup.remove(this.modelMesh); this.modelMesh.geometry.dispose(); }
    // Z in alto -> Y in alto, poi i quarti di giro scelti. Si resta in mm fino alle normali: toCreasedNormals
    // riconosce i vertici uguali arrotondando a 0,01 unita' (in metri unirebbe tutto in celle di 1 cm).
    const m = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    const r = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(this.rot[0] * Math.PI / 2, this.rot[1] * Math.PI / 2, this.rot[2] * Math.PI / 2, 'XYZ'));
    m.premultiply(r);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pm.pos), 3));
    g.applyMatrix4(m);
    g.computeBoundingBox();
    const box = g.boundingBox.clone();
    // centro in X/Z, appoggiato a terra
    const c = box.getCenter(new THREE.Vector3());
    g.translate(-c.x, -box.min.y, -c.z);
    box.translate(new THREE.Vector3(-c.x, -box.min.y, -c.z));
    const p = g.attributes.position.array;
    let rxz = 0;
    for (let k = 0; k < p.length; k += 3) { const d = p[k] * p[k] + p[k + 2] * p[k + 2]; if (d > rxz) rxz = d; }
    // normali morbide sulle curve, spigoli netti oltre i 30 gradi (stesso ordine dei triangoli); poi in metri
    const n = toCreasedNormals(g, deg(30));
    if (n !== g) g.dispose();
    n.scale(0.001, 0.001, 0.001);
    n.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.pm.n * 9), 3));
    n.computeBoundingBox(); n.computeBoundingSphere();
    // albero per trovare in fretta i triangoli sotto il mouse e sotto il pennello (aggiunge solo un indice)
    n.boundsTree = new MeshBVH(n);
    if (!this.modelMat) this.modelMat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, metalness: 0, side: THREE.DoubleSide });
    this.modelMesh = new THREE.Mesh(n, this.modelMat);
    this.modelMesh.raycast = acceleratedRaycast;
    this.modelMesh.castShadow = this.modelMesh.receiveShadow = true;
    this.modelGroup.add(this.modelMesh);
    box.min.multiplyScalar(0.001); box.max.multiplyScalar(0.001);
    this.box = box;
    this.rxz = Math.sqrt(rxz) * 0.001;
    this.U = Math.max(0.005, box.getBoundingSphere(new THREE.Sphere()).radius);
    this.updateColors();
    this.rebuildEnv();
    this.dirty = true;
  }
  /** Ricolora l'anteprima dai colori dei triangoli. hl: slot da evidenziare (k = forza 0..1). */
  updateColors(hl = -1, k = 0) {
    if (!this.modelMesh) return;
    const pm = this.pm, attr = this.modelMesh.geometry.attributes.color, a = attr.array;
    const accent = new THREE.Color('#2f7bf6');
    const cols = pm.slots.map((s, i) => { const c = new THREE.Color(s.color); if (i === hl) c.lerp(accent, k); return c; });
    const tri = pm.tri;
    for (let t = 0, o = 0; t < pm.n; t++, o += 9) {
      const c = cols[tri[t]] || cols[0];
      a[o] = a[o + 3] = a[o + 6] = c.r; a[o + 1] = a[o + 4] = a[o + 7] = c.g; a[o + 2] = a[o + 5] = a[o + 8] = c.b;
    }
    attr.needsUpdate = true;
    this.dirty = true;
  }
  /** Colore di uno slot cambiato. */
  setColor(i, color) {
    this.pm.slots[i].color = color;
    this.updateColors();
    if (this.tracing && this.traceMats && this.traceMats[i]) { this.traceMats[i].color.set(color); this.tracer.updateMaterials(); }
  }
  /** Triangoli ridipinti: anteprima subito, render rifatto (la divisione per colore cambia). */
  colorsChanged() {
    this.updateColors();
    if (this.tracing) this._buildTraceScene();
  }
  /** Breve lampeggio della parte scelta (solo anteprima). */
  flash(i) {
    const t0 = performance.now();
    const step = () => {
      const k = Math.max(0, 1 - (performance.now() - t0) / 600);
      this.updateColors(i, k * 0.6);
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
    // davanti a un muro fermo non si gira oltre i lati del muro
    const lim = ENVS[this.envKey] && ENVS[this.envKey].maxAz;
    this.controls.minAzimuthAngle = lim ? -deg(lim) : -Infinity;
    this.controls.maxAzimuthAngle = lim ? deg(lim) : Infinity;
    this.controls.update();
    this._followCamera(this.envObj.group);
    this._applyExposure();
    this.dirty = true;
    if (this.tracing) this._buildTraceScene();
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
    const lim = ENVS[this.envKey] && ENVS[this.envKey].maxAz;
    const az = lim ? Math.max(-lim, Math.min(lim, v.az)) : v.az;
    const d = new THREE.Vector3(Math.sin(deg(az)) * Math.cos(deg(v.el)), Math.sin(deg(v.el)), Math.cos(deg(az)) * Math.cos(deg(v.el)));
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

  // ---------- strumenti: vista (clic = scegli la parte), pennello, secchiello ----------
  /** tool: 'orbit' | 'brush' | 'bucket'. Col pennello e il secchiello si gira col tasto destro. */
  setTool(tool) {
    this.tool = tool;
    const M = THREE.MOUSE;
    this.controls.mouseButtons = tool === 'orbit' ? { LEFT: M.ROTATE, MIDDLE: M.DOLLY, RIGHT: M.PAN } : { LEFT: -1, MIDDLE: M.PAN, RIGHT: M.ROTATE };
    this.controls.touches = tool === 'orbit' ? { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN } : { ONE: -1, TWO: THREE.TOUCH.DOLLY_ROTATE };
    this.frame.classList.toggle('painting', tool !== 'orbit');
    this.cursor.visible = false;
    this.dirty = true;
  }
  /** Triangolo del modello sotto il puntatore: { tri, point, normal } oppure null. */
  _hit(e) {
    if (!this.modelMesh) return null;
    const r = this.frame.getBoundingClientRect();
    const ndc = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.firstHitOnly = true;
    rc.setFromCamera(ndc, this.camera);
    const h = rc.intersectObject(this.modelMesh, false)[0];
    if (!h) return null;
    const n = h.face.normal.clone();
    if (n.dot(rc.ray.direction) > 0) n.negate();
    return { tri: Math.floor(h.face.a / 3), point: h.point, normal: n };
  }
  /** Triangoli rivolti verso la camera dentro la sfera del pennello. */
  _brushTris(hit) {
    const geo = this.modelMesh.geometry, idx = geo.index.array;
    const sphere = new THREE.Sphere(hit.point, this.brushMm * 0.001);
    const cam = this.camera.position, nrm = new THREE.Vector3(), mid = new THREE.Vector3();
    const out = [];
    geo.boundsTree.shapecast({
      intersectsBounds: box => sphere.intersectsBox(box),
      intersectsTriangle: (tri, i) => {
        if (!tri.intersectsSphere(sphere)) return false;
        tri.getNormal(nrm); tri.getMidpoint(mid);
        // solo le facce viste dalla camera (non si dipinge attraverso le pareti sottili)
        if (nrm.dot(mid.sub(cam)) > 0 && nrm.dot(hit.normal) < 0.2) return false;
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
    let down = null, painting = false;
    const placeCursor = h => {
      if (this.tool !== 'brush' || !h) { if (ring.visible) { ring.visible = false; this.dirty = true; } return; }
      ring.visible = true;
      ring.scale.setScalar(this.brushMm * 0.001);
      ring.position.copy(h.point).addScaledVector(h.normal, 0.0002);
      ring.lookAt(h.point.clone().add(h.normal));
      this.dirty = true;
    };
    el.addEventListener('pointerdown', e => {
      down = { x: e.clientX, y: e.clientY };
      if (e.button !== 0 || this.tool !== 'brush') return;
      const h = this._hit(e);
      if (!h) return;
      painting = true;
      el.setPointerCapture(e.pointerId);
      if (this.onPaintStart) this.onPaintStart();
      if (this.onBrush) this.onBrush(this._brushTris(h));
      placeCursor(h);
    });
    el.addEventListener('pointermove', e => {
      if (this.tool !== 'brush') return;
      const h = this._hit(e);
      placeCursor(h);
      if (painting && h && this.onBrush) this.onBrush(this._brushTris(h));
    });
    el.addEventListener('pointerleave', () => { if (!painting) placeCursor(null); });
    el.addEventListener('pointerup', e => {
      if (painting) { painting = false; if (this.onPaintEnd) this.onPaintEnd(); down = null; return; }
      if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; return; }
      down = null;
      const h = this._hit(e);
      if (!h) return;
      if (this.tool === 'bucket') { if (this.onBucket) this.onBucket(h.tri); }
      else if (this.tool === 'orbit' && this.onPick) this.onPick(this.pm.tri[h.tri]);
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
    if (this.traceModel) for (const m of this.traceModel) m.geometry.dispose();
    this.traceModel = [];
    if (withModel && this.modelMesh) for (const m of this._slotMeshes()) { scene.add(m); this.traceModel.push(m); }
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
  /** Per il path tracer: una mesh per colore (stesse posizioni e normali dell'anteprima). */
  _slotMeshes() {
    const pm = this.pm, geo = this.modelMesh.geometry;
    const P = geo.attributes.position.array, N = geo.attributes.normal.array;
    const counts = pm.counts();
    this.traceMats = pm.slots.map((s, i) => (this.traceMats && this.traceMats[i]) || new THREE.MeshPhysicalMaterial({ roughness: 0.42, metalness: 0, side: THREE.DoubleSide }));
    pm.slots.forEach((s, i) => this.traceMats[i].color.set(s.color));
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
      out.push(new THREE.Mesh(g, this.traceMats[i]));
    });
    return out;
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
    scene.add(new THREE.Mesh(this.modelMesh.geometry, white));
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
