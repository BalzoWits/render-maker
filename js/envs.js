// Ambienti del render: superfici, luci e cielo. I fondali da studio girano insieme alla camera (come un piatto
// girevole davanti al fondale): lo sfondo resta dietro al modello e la luce uguale in ogni inquadratura.
// Gli ambienti "veri" (fixed: scrivania, muro, mensola, aperto) restano fermi come una stanza; davanti a un
// muro la camera gira al massimo di maxAz gradi, per non uscire dai lati del muro.
// Unita': metri. Il modello e' centrato in X/Z e appoggiato su Y = 0. U = misura di riferimento del modello.
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { texture } from './textures.js?v=mx382q0m';

let rectReady = false;
export const NIGHT = 0.06; // luci dell'ambiente di sera

// tint: l'ambiente ha una tinta che si sceglie (fondale colorato, colore del muro)
export const ENVS = {
  bianco:    { name: 'Fondale bianco', hint: 'Studio fotografico: fondale curvo bianco, luci morbide' },
  colorato:  { name: 'Fondale colorato', hint: 'Come il fondale bianco, con la tinta che scegli', tint: '#a9c4d4' },
  muro:      { name: 'Muro', hint: 'Su un ripiano chiaro davanti a un muro, luce di finestra. L’ambiente resta fermo mentre giri la vista', tint: '#e6ddd0', fixed: true, maxAz: 70 },
  scrivania: { name: 'Scrivania', hint: 'Piano in noce con tazza, portapenne e quaderno, muro sullo sfondo, luce calda laterale. L’ambiente resta fermo mentre giri la vista', fixed: true, maxAz: 70 },
  mensola:   { name: 'Mensola', hint: 'Su una mensola di rovere appesa al muro, luce dall’alto. L’ambiente resta fermo mentre giri la vista', tint: '#ebe6dc', fixed: true, maxAz: 45 },
  cemento:   { name: 'Cemento', hint: 'Fondale di cemento grigio, luce più dura: per pezzi tecnici' },
  aperto:    { name: 'All’aperto', hint: 'Lastre di pietra, cielo e sole. L’ambiente resta fermo mentre giri la vista', fixed: true },
  ombra:     { name: 'Solo ombra', hint: 'Sfondo trasparente con l’ombra sotto il modello (PNG da montare)' },
};

/** Colori per l'anteprima dei bottoni (fondo, piano). */
export const ENV_THUMBS = {
  bianco: ['#f3f2ef', '#e7e5e0'], colorato: [null, null], muro: [null, '#eceae6'], scrivania: ['#d9d4cc', '#6e4a30'],
  mensola: [null, '#d6b98f'], cemento: ['#a4a29d', '#8f8d88'], aperto: ['#9cc3ec', '#c8c0b2'],
  ombra: ['repeating-conic-gradient(#e8e8e8 0 25%, #fff 0 50%) 0 0/12px 12px', 'transparent'],
};

const deg = d => d * Math.PI / 180;
/** Direzione da azimut (0 = dalla camera, negativo = a sinistra) ed elevazione, in gradi. */
const dir = (az, el) => new THREE.Vector3(Math.sin(deg(az)) * Math.cos(deg(el)), Math.sin(deg(el)), Math.cos(deg(az)) * Math.cos(deg(el)));

/** Cielo a gradiente equirettangolare (mezza precisione): alto, orizzonte, suolo. */
function gradientEnv(top, hor, gnd, sharp = 0.55) {
  const W = 256, H = 128, data = new Uint16Array(W * H * 4), f = THREE.DataUtils.toHalfFloat;
  for (let y = 0; y < H; y++) {
    const el = (0.5 - (y + 0.5) / H) * Math.PI;
    let c;
    if (el >= 0) { const t = Math.pow(Math.sin(el), sharp); c = hor.map((h, i) => h + (top[i] - h) * t); }
    else { const t = Math.min(1, -el * 5); c = hor.map((h, i) => h + (gnd[i] - h) * t); }
    for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; data[o] = f(c[0]); data[o + 1] = f(c[1]); data[o + 2] = f(c[2]); data[o + 3] = f(1); }
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/**
 * Fondale curvo (piano + raccordo + parete), centrato in X. front: quanto il piano viene verso la camera,
 * back: distanza della parete, rad: raggio del raccordo, H: altezza. UV in metri / tile.
 */
function sweepGeometry(W, front, back, rad, H, tile) {
  const prof = [[front, 0], [-back + rad, 0]];
  const seg = 24;
  for (let i = 1; i <= seg; i++) { const p = i / seg * Math.PI / 2; prof.push([-back + rad - rad * Math.sin(p), rad - rad * Math.cos(p)]); }
  prof.push([-back, H]);
  const pos = [], uv = [], idx = [];
  let len = 0;
  for (let i = 0; i < prof.length; i++) {
    if (i) len += Math.hypot(prof[i][0] - prof[i - 1][0], prof[i][1] - prof[i - 1][1]);
    for (const x of [-W / 2, W / 2]) { pos.push(x, prof[i][1], prof[i][0]); uv.push(x / tile, -len / tile); }
    if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Piano rettangolare orizzontale (in alto la faccia), UV in metri / tile. */
function slab(w, d, h, tile, mat) {
  const g = new THREE.BoxGeometry(w, h, d);
  const p = g.attributes.position, uv = g.attributes.uv, n = g.attributes.normal;
  // UV in metri secondo la faccia (cosi' le venature hanno la stessa scala ovunque)
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i));
    const u = ay > 0.5 ? p.getX(i) : ax > 0.5 ? p.getZ(i) : p.getX(i);
    const v = ay > 0.5 ? p.getZ(i) : p.getY(i);
    uv.setXY(i, u / tile, v / tile);
  }
  const m = new THREE.Mesh(g, mat);
  m.position.y = -h / 2;
  return m;
}
function wall(w, h, tile, mat) {
  const g = new THREE.PlaneGeometry(w, h);
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / tile, p.getY(i) / tile);
  return new THREE.Mesh(g, mat);
}
function texMat(key, tile, color = '#ffffff', rough = 0.8) {
  const t = texture(key).clone();
  t.needsUpdate = true;
  // il nome del materiale dice a Blender che superficie e' (per il rilievo): vedi blender/setup_blender.py
  const m = new THREE.MeshStandardMaterial({ map: t, color, roughness: rough, metalness: 0 });
  m.name = 'RM ' + key;
  return m;
}

/** Luce rettangolare morbida che guarda il modello. */
function rect(rig, az, el, dist, w, h, I, color, target) {
  const L = new THREE.RectAreaLight(new THREE.Color(color), I, w, h);
  L.position.copy(dir(az, el).multiplyScalar(dist)).add(target);
  L.lookAt(target);
  rig.add(L);
  return L;
}
/** Sole (luce direzionale). In anteprima fa anche le ombre. */
function sun(rig, az, el, I, color, U, target) {
  const L = new THREE.DirectionalLight(new THREE.Color(color), I);
  L.position.copy(dir(az, el).multiplyScalar(20 * U)).add(target);
  L.target.position.copy(target);
  L.castShadow = true;
  const s = L.shadow;
  s.mapSize.set(2048, 2048);
  s.camera.left = s.camera.bottom = -6 * U; s.camera.right = s.camera.top = 6 * U;
  s.camera.near = 2 * U; s.camera.far = 40 * U;
  s.bias = -0.0006; s.normalBias = 0.05 * U;
  s.radius = 4;
  rig.add(L, L.target);
  return L;
}
/** Solo anteprima: luce che fa l'ombra dove la luce principale e' rettangolare (le rettangolari non fanno ombre). */
function previewShadow(rig, az, el, U, target) {
  const L = sun(rig, az, el, 0.9, '#ffffff', U, target);
  L.userData.previewOnly = true;
  return L;
}

// ---------- oggetti da ufficio (misure reali, metri) ----------
const shadowAll = g => { g.traverse(o => { if (o.isMesh) o.castShadow = o.receiveShadow = true; }); return g; };
function mug() {
  const g = new THREE.Group();
  const r = 0.041, h = 0.095, t = 0.0045;
  const prof = [[0.0005, 0], [r - 0.005, 0], [r - 0.001, 0.002], [r, 0.008], [r, h - 0.002], [r - 0.0015, h], [r - t + 0.0005, h], [r - t, h - 0.004], [r - t, 0.012], [r - t - 0.006, 0.009], [0.0005, 0.009]]
    .map(([x, y]) => new THREE.Vector2(x, y));
  const glaze = new THREE.MeshPhysicalMaterial({ name: 'RM ceramica', color: '#3d4b58', roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05 });
  g.add(new THREE.Mesh(new THREE.LatheGeometry(prof, 64), glaze));
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.025, 0.0065, 16, 32, Math.PI), glaze);
  handle.rotation.z = Math.PI / 2;
  handle.position.set(-r + 0.002, h * 0.52, 0);
  g.add(handle);
  return shadowAll(g);
}
function penHolder() {
  const g = new THREE.Group();
  const r = 0.036, h = 0.1;
  const prof = [[0.0005, 0], [r, 0], [r, h], [r - 0.002, h], [r - 0.002, 0.003], [0.0005, 0.003]].map(([x, y]) => new THREE.Vector2(x, y));
  g.add(new THREE.Mesh(new THREE.LatheGeometry(prof, 48), new THREE.MeshStandardMaterial({ name: 'RM metallo', color: '#26282b', roughness: 0.45, metalness: 0.7 })));
  // penne e una matita, appoggiate sul fondo e inclinate verso il bordo
  const items = [
    { c: '#1f4fa8', len: 0.142, r: 0.0048, ax: 0.10, az: 0.06, x: 0.008, z: -0.006 },
    { c: '#1b1b1d', len: 0.138, r: 0.0046, ax: -0.08, az: 0.11, x: -0.01, z: 0.004 },
    { c: '#d24b2b', len: 0.140, r: 0.0047, ax: 0.03, az: -0.13, x: 0.002, z: 0.012 },
    { c: '#f2c230', len: 0.165, r: 0.0042, ax: -0.13, az: -0.05, x: -0.004, z: -0.012, pencil: true },
  ];
  for (const p of items) {
    const pen = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(p.r, p.r, p.len, p.pencil ? 6 : 24), new THREE.MeshPhysicalMaterial({ color: p.c, roughness: p.pencil ? 0.55 : 0.25, clearcoat: p.pencil ? 0 : 0.6 }));
    body.position.y = p.len / 2;
    pen.add(body);
    // cappuccio / punta in alto
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(p.r * (p.pencil ? 1 : 1.08), p.r * (p.pencil ? 1 : 1.08), p.pencil ? 0.012 : 0.05, p.pencil ? 6 : 24),
      new THREE.MeshStandardMaterial({ color: p.pencil ? '#c9c9c9' : '#d8d8d8', roughness: 0.3, metalness: p.pencil ? 0.8 : 0.9 }));
    cap.position.y = p.len - (p.pencil ? 0.006 : 0.025) + (p.pencil ? 0 : 0.001);
    if (!p.pencil) cap.material.color.set(p.c).multiplyScalar(0.85), cap.material.metalness = 0.1;
    pen.add(cap);
    if (p.pencil) { const er = new THREE.Mesh(new THREE.CylinderGeometry(p.r * 0.95, p.r * 0.95, 0.01, 16), new THREE.MeshStandardMaterial({ color: '#e58a9a', roughness: 0.8 })); er.position.y = p.len + 0.005; pen.add(er); }
    pen.position.set(p.x, 0.004, p.z);
    pen.rotation.set(p.ax, 0, p.az);
    g.add(pen);
  }
  return shadowAll(g);
}
function notebook() {
  const g = new THREE.Group();
  const w = 0.148, d = 0.21, t = 0.0013;
  const cover = new THREE.MeshStandardMaterial({ name: 'RM copertina', color: '#2f4f5a', roughness: 0.75 });
  const paper = new THREE.MeshStandardMaterial({ name: 'RM carta', color: '#f1ece0', roughness: 0.9 });
  const bot = new THREE.Mesh(new THREE.BoxGeometry(w, t, d), cover); bot.position.y = t / 2;
  const pages = new THREE.Mesh(new THREE.BoxGeometry(w - 0.003, 0.011, d - 0.004), paper); pages.position.set(0.0015, t + 0.0055, 0);
  const top = new THREE.Mesh(new THREE.BoxGeometry(w, t, d), cover); top.position.y = t * 1.5 + 0.011;
  const band = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.0142, d + 0.0012), new THREE.MeshStandardMaterial({ color: '#141516', roughness: 0.6 }));
  band.position.set(w / 2 - 0.018, 0.0071, 0);
  g.add(bot, pages, top, band);
  return shadowAll(g);
}
/**
 * Posizioni di partenza degli oggetti da ufficio attorno all'ingombro dei modelli (box): tazza a sinistra dietro,
 * portapenne a destra dietro, quaderno a sinistra davanti; dalle inquadrature di 3/4 da destra non li coprono.
 * Restituisce { chiave: { x, z, q: [x, y, z, w] } }.
 */
export function defaultProps(box) {
  const gap = 0.04;
  const q = a => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a).toArray();
  return {
    mug: { x: box.min.x - gap - 0.05, z: box.min.z - gap - 0.06, q: q(0.5) },
    pens: { x: box.max.x + gap + 0.05, z: box.min.z - gap - 0.1, q: q(0) },
    notebook: { x: box.min.x - gap - 0.1, z: box.max.z - 0.03, q: q(0.32) },
  };
}
export const PROP_NAMES = { mug: 'Tazza', pens: 'Portapenne', notebook: 'Quaderno' };
/** Oggetti da ufficio nelle posizioni date; ognuno e' un gruppo con userData.prop = chiave (si sposta come i modelli). */
function deskProps(pos) {
  const g = new THREE.Group();
  const make = { mug, pens: penHolder, notebook };
  for (const [k, fn] of Object.entries(make)) {
    const p = pos[k];
    if (!p) continue;
    const o = fn();
    o.position.set(p.x, 0, p.z);
    o.quaternion.fromArray(p.q);
    o.userData.prop = k;
    g.add(o);
  }
  return g;
}

/**
 * Posizione del muro (Z) negli ambienti con un muro fermo: dietro agli oggetti appoggiati (e a quelli da ufficio).
 * Si calcola una volta e poi la vista la tiene ferma (cosi' gli oggetti appesi restano sul muro).
 */
export function wallZFor(key, U, box, props) {
  U = Math.max(U, 0.015);
  let backZ = box.min.z;
  if (key === 'scrivania' && props) for (const p of Object.values(props)) backZ = Math.min(backZ, p.z - 0.06);
  if (key === 'scrivania') return Math.min(-8 * U, backZ - 5 * U);
  if (key === 'muro') return Math.min(-2.2 * U, backZ - 0.8 * U);
  if (key === 'mensola') return box.min.z - 0.35 * U;
  return null;
}
export const WALL_ENVS = ['muro', 'scrivania', 'mensola'];

/** Luci da studio: principale a sinistra, riempimento a destra, controluce dall'alto dietro. */
function studioRig(rig, U, target, k = 1, hardKey = false) {
  if (hardKey) sun(rig, -55, 36, 2.0 * k, '#fffaf2', U, target);
  else { rect(rig, -45, 38, 6 * U, 5 * U, 5 * U, 6 * k, '#fffaf4', target); previewShadow(rig, -45, 38, U, target); }
  rect(rig, 55, 15, 7 * U, 6 * U, 4 * U, (hardKey ? 1.6 : 1.9) * k, '#f4f8ff', target);
  rect(rig, 170, 62, 8 * U, 4 * U, 4 * U, 4.5 * k, '#ffffff', target);
}

/**
 * Costruisce l'ambiente. o: { U (raggio del modello, m), box (Box3 del modello), rxz (distanza massima
 * dall'asse verticale), tint, light (rotazione
 * della luce in gradi), trace (true per il path tracer: senza le luci di sola anteprima) }.
 * Restituisce { group, rig, env, envIntensity, background, exposure }.
 */
export function buildEnv(key, o) {
  if (!rectReady) { RectAreaLightUniformsLib.init(); rectReady = true; }
  const def = ENVS[key] || ENVS.bianco;
  const U = Math.max(o.U, 0.015);
  const tint = o.tint || def.tint || '#ffffff';
  const group = new THREE.Group();
  const rig = new THREE.Group();
  rig.rotation.y = deg(o.light || 0);
  group.add(rig);
  const box = o.box || new THREE.Box3(new THREE.Vector3(-U, 0, -U), new THREE.Vector3(U, 2 * U, U));
  const h = box.max.y;
  // ingombro attorno all'asse verticale: i fondali ruotano con la camera, quindi vale in ogni direzione
  const depth = o.rxz || U;
  const c = box.getCenter(new THREE.Vector3());
  const target = new THREE.Vector3(def.fixed ? c.x : 0, h * 0.45, def.fixed ? c.z : 0);
  let env, envI = 0.35, exposure = 1, background = null;

  switch (key) {
    case 'colorato':
    case 'bianco':
    case 'ombra': {
      const col = key === 'colorato' ? tint : key === 'ombra' ? '#ffffff' : '#f2f1ee';
      const m = new THREE.MeshStandardMaterial({ name: 'RM fondale', color: col, roughness: 0.9, metalness: 0 });
      const s = new THREE.Mesh(sweepGeometry(40 * U, 14 * U, Math.max(3.5 * U, depth + 1.5 * U), 2.5 * U, 16 * U, 1), m);
      s.receiveShadow = true;
      group.add(s);
      studioRig(rig, U, target);
      env = gradientEnv([0.75, 0.75, 0.76], [0.55, 0.55, 0.55], [0.3, 0.3, 0.3]);
      envI = 0.35;
      exposure = key === 'colorato' ? 1.05 : 0.95;
      break;
    }
    case 'cemento': {
      const m = texMat('concrete', 1.2, '#b4b1ab', 0.85);
      const s = new THREE.Mesh(sweepGeometry(40 * U, 14 * U, Math.max(4 * U, depth + 2 * U), 2.5 * U, 16 * U, Math.max(0.3, 18 * U)), m);
      s.receiveShadow = true;
      group.add(s);
      studioRig(rig, U, target, 1, true);
      env = gradientEnv([0.5, 0.52, 0.55], [0.4, 0.4, 0.4], [0.2, 0.2, 0.2]);
      envI = 0.3;
      exposure = 1.1;
      break;
    }
    case 'muro':
    case 'scrivania': {
      const desk = key === 'scrivania';
      // ambiente fermo: muro dietro a tutti gli oggetti (e agli oggetti da ufficio), pareti oltre i lati
      let backZ = box.min.z, maxX = Math.max(Math.abs(box.min.x), Math.abs(box.max.x));
      if (desk && o.props) for (const p of Object.values(o.props)) { backZ = Math.min(backZ, p.z - 0.06); maxX = Math.max(maxX, Math.abs(p.x) + 0.12); }
      // muro fermo (lo tiene la vista); se non c'e' ancora, dietro agli oggetti
      const wallZ = o.wallZ ?? wallZFor(key, U, box, o.props);
      const top = desk ? texMat('wood', 0.5, '#ffffff', 0.5) : texMat('plaster', 0.6, '#e9e6e1', 0.7);
      const d = Math.max(30 * U, box.max.z - wallZ + 12 * U);
      // stanza chiusa: piano da parete a parete, muro di fondo e due pareti laterali (la camera gira fino a 70°)
      const side = Math.max(30 * U, maxX + 10 * U);
      const s = slab(2 * side, d, Math.max(0.02, 0.6 * U), desk ? 0.3 : 0.5, top);
      s.position.z = wallZ + d / 2;
      s.receiveShadow = true;
      group.add(s);
      if (desk) group.add(deskProps(o.props || defaultProps(box)));
      const wallMat = texMat('plaster', 1, desk ? '#d9d4cc' : tint, 0.95);
      const w = wall(2 * side, 30 * U, 1, wallMat);
      w.position.set(0, 15 * U - 1.5 * U, wallZ);
      w.receiveShadow = true;
      group.add(w);
      // pareti laterali; in quella di sinistra una finestra grande da cui entra il sole (che arriva da sinistra,
      // alto 26-32 gradi: i suoi raggi escono dalla parete a circa 15-23 U d'altezza)
      const zMin = wallZ, zMax = wallZ + d + 40 * U, yMin = -1.5 * U, yMax = 28.5 * U;
      const piece = (sx, z0, z1, y0, y1) => {
        if (z1 - z0 <= 1e-6 || y1 - y0 <= 1e-6) return;
        const p = wall(z1 - z0, y1 - y0, 1, wallMat);
        p.rotation.y = -sx * Math.PI / 2;
        p.position.set(sx * side, (y0 + y1) / 2, (z0 + z1) / 2);
        p.receiveShadow = true;
        group.add(p);
      };
      piece(1, zMin, zMax, yMin, yMax);
      const hz0 = Math.max(zMin, -6 * U), hz1 = Math.min(zMax, 32 * U), hy0 = 7 * U, hy1 = 26.5 * U;
      piece(-1, zMin, zMax, yMin, hy0);
      piece(-1, zMin, zMax, hy1, yMax);
      piece(-1, zMin, hz0, hy0, hy1);
      piece(-1, hz1, zMax, hy0, hy1);
      sun(rig, desk ? -70 : -55, desk ? 26 : 32, desk ? 2.6 : 2.3, '#fff0d8', U, target);
      rect(rig, 50, 18, 8 * U, 6 * U, 5 * U, 1.3, '#f2f6ff', target);
      env = gradientEnv([0.62, 0.66, 0.74], [0.75, 0.7, 0.62], [0.35, 0.3, 0.25]);
      // la luce del cielo ora entra solo dalla finestra: piu' forte
      envI = 1.0;
      exposure = 1.1;
      break;
    }
    case 'mensola': {
      // mensola su misura: dietro agli oggetti, profonda e larga quanto serve
      const wallZ = o.wallZ ?? wallZFor(key, U, box, o.props);
      const front = Math.max(box.max.z, wallZ + 0.5 * U) + 0.8 * U;
      const th = Math.max(0.012, 0.28 * U);
      const s = slab(Math.max(26 * U, 2 * Math.max(Math.abs(box.min.x), Math.abs(box.max.x)) + 4 * U), front - wallZ, th, 0.5, texMat('woodLight', 0.5, '#ffffff', 0.6));
      s.position.z = (front + wallZ) / 2;
      s.receiveShadow = s.castShadow = true;
      group.add(s);
      const w = wall(60 * U, 40 * U, 1, texMat('plaster', 1, tint, 0.95));
      w.position.set(0, 0, wallZ);
      w.receiveShadow = true;
      group.add(w);
      rect(rig, 8, 62, 7 * U, 6 * U, 3 * U, 7, '#fff4e4', target);
      previewShadow(rig, 8, 62, U, target);
      rect(rig, -40, 12, 9 * U, 6 * U, 6 * U, 1.0, '#f2f6ff', target);
      env = gradientEnv([0.6, 0.6, 0.62], [0.62, 0.58, 0.52], [0.3, 0.27, 0.24]);
      envI = 0.45;
      exposure = 1.0;
      break;
    }
    case 'aperto': {
      const g = new THREE.Mesh(new THREE.CircleGeometry(300 * U, 64), texMat('stone', 1.2, '#ffffff', 0.9));
      g.rotation.x = -Math.PI / 2;
      // UV in metri
      const p = g.geometry.attributes.position, uv = g.geometry.attributes.uv;
      for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 0.7, p.getY(i) / 0.7);
      g.receiveShadow = true;
      group.add(g);
      sun(rig, -40, 40, 3.0, '#fff3e0', U, target);
      env = gradientEnv([0.22, 0.42, 0.85], [0.95, 0.95, 0.92], [0.45, 0.43, 0.4], 0.5);
      envI = 0.9;
      background = env;
      exposure = 0.9;
      break;
    }
  }
  if (!background) background = env;
  // sera: le luci dell'ambiente quasi spente, cosi' le lampade fanno la scena
  if (o.night) {
    rig.traverse(x => { if (x.isLight) x.intensity *= NIGHT; });
    envI *= NIGHT;
  }
  if (o.trace) {
    const drop = [];
    rig.traverse(x => { if (x.userData.previewOnly) drop.push(x); });
    for (const x of drop) { x.parent.remove(x); if (x.target) x.target.parent && x.target.parent.remove(x.target); }
  }
  return { group, rig, env, envIntensity: envI, background, exposure };
}
