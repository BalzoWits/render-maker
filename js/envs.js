// Ambienti del render: superfici, luci e cielo. Il gruppo restituito si ruota insieme alla camera (come un
// piatto girevole davanti al fondale): lo sfondo resta dietro al modello e la luce uguale in ogni inquadratura.
// Unita': metri. Il modello e' centrato in X/Z e appoggiato su Y = 0. U = misura di riferimento del modello.
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { texture } from './textures.js?v=mx31ysh6';

let rectReady = false;

// tint: l'ambiente ha una tinta che si sceglie (fondale colorato, colore del muro)
export const ENVS = {
  bianco:    { name: 'Fondale bianco', hint: 'Studio fotografico: fondale curvo bianco, luci morbide' },
  colorato:  { name: 'Fondale colorato', hint: 'Come il fondale bianco, con la tinta che scegli', tint: '#a9c4d4' },
  muro:      { name: 'Muro', hint: 'Su un ripiano chiaro davanti a un muro, luce di finestra', tint: '#e6ddd0' },
  scrivania: { name: 'Scrivania', hint: 'Piano in noce, muro sullo sfondo, luce calda laterale' },
  mensola:   { name: 'Mensola', hint: 'Su una mensola di rovere appesa al muro, luce dall’alto', tint: '#ebe6dc' },
  cemento:   { name: 'Cemento', hint: 'Fondale di cemento grigio, luce più dura: per pezzi tecnici' },
  aperto:    { name: 'All’aperto', hint: 'Lastre di pietra, cielo e sole' },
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
  return new THREE.MeshStandardMaterial({ map: t, color, roughness: rough, metalness: 0 });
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
  const h = o.box ? o.box.max.y : U;
  // ingombro attorno all'asse verticale: l'ambiente ruota con la camera, quindi vale in ogni direzione
  const depth = o.rxz || U;
  const target = new THREE.Vector3(0, h * 0.45, 0);
  let env, envI = 0.35, exposure = 1, background = null;

  switch (key) {
    case 'colorato':
    case 'bianco':
    case 'ombra': {
      const col = key === 'colorato' ? tint : key === 'ombra' ? '#ffffff' : '#f2f1ee';
      const m = new THREE.MeshStandardMaterial({ color: col, roughness: 0.9, metalness: 0 });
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
      const wallZ = desk ? -Math.max(8 * U, depth + 5 * U) : -Math.max(2.2 * U, depth + 0.8 * U);
      const top = desk ? texMat('wood', 0.5, '#ffffff', 0.5) : texMat('plaster', 0.6, '#e9e6e1', 0.7);
      const d = 30 * U;
      const s = slab(40 * U, d, Math.max(0.02, 0.6 * U), desk ? 0.3 : 0.5, top);
      s.position.z = wallZ + d / 2;
      s.receiveShadow = true;
      group.add(s);
      const w = wall(60 * U, 30 * U, 1, texMat('plaster', 1, desk ? '#d9d4cc' : tint, 0.95));
      w.position.set(0, 15 * U - 1.5 * U, wallZ);
      w.receiveShadow = true;
      group.add(w);
      sun(rig, desk ? -70 : -55, desk ? 26 : 32, desk ? 2.6 : 2.3, '#fff0d8', U, target);
      rect(rig, 50, 18, 8 * U, 6 * U, 5 * U, 1.3, '#f2f6ff', target);
      env = gradientEnv([0.62, 0.66, 0.74], [0.75, 0.7, 0.62], [0.35, 0.3, 0.25]);
      envI = 0.5;
      exposure = 1.0;
      break;
    }
    case 'mensola': {
      const wallZ = -(depth + 0.35 * U);
      const front = depth + 0.8 * U;
      const th = Math.max(0.012, 0.28 * U);
      const s = slab(26 * U, front - wallZ, th, 0.5, texMat('woodLight', 0.5, '#ffffff', 0.6));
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
  if (o.trace) {
    const drop = [];
    rig.traverse(x => { if (x.userData.previewOnly) drop.push(x); });
    for (const x of drop) { x.parent.remove(x); if (x.target) x.target.parent && x.target.parent.remove(x.target); }
  }
  return { group, rig, env, envIntensity: envI, background, exposure };
}
