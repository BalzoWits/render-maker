// Esportazione per Blender: ZIP con scena.glb (oggetti e ambiente), scena.json (camera, luci, impostazioni),
// cielo.png (luce del cielo), setup_blender.py (prepara Cycles) e "Crea scena Blender.bat" (crea scena.blend e
// la apre). Le luci rettangolari non esistono in glTF: vanno nel JSON e lo script le ricrea come luci ad area.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { zipSync, strToU8 } from 'three/addons/libs/fflate.module.js';
import { buildEnv, ENVS } from './envs.js?v=mx3fxrwb';
import { kelvinColor } from './view.js?v=mx3fxrwb';

const CATCHER = 'Fondale ombra';
// cieli HDRI di Poly Haven (CC0) che lo script scarica: studio per i fondali, interno con finestre per le
// stanze, cielo aperto per l'esterno. Se non si scaricano resta cielo.png.
const HDRI = {
  bianco: 'studio_small_08', colorato: 'studio_small_08', cemento: 'studio_small_08', ombra: 'studio_small_08',
  scrivania: 'lebombo', muro: 'lebombo', mensola: 'lebombo', aperto: 'kloofendal_48d_partly_cloudy_puresky',
};

/**
 * Densita' di diffusione (1/m) della plastica di una lampada. Un guscio sottile (rapporto volume/superficie
 * piccolo) diffonde molto; un pezzo pieno (spesso: i modelli per la stampa "a vaso" sono solidi) diffonde meno,
 * cosi' la luce della lampadina all'interno arriva comunque in superficie. Circa 1,5 / (volume / superficie).
 */
function scatterDensity(it) {
  const p = it.mesh.geometry.attributes.position.array;
  let vol = 0, area = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (let i = 0; i < p.length; i += 9) {
    a.fromArray(p, i); b.fromArray(p, i + 3); c.fromArray(p, i + 6);
    vol += a.dot(b.clone().cross(c)) / 6;
    area += ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() / 2;
  }
  const ratio = Math.abs(vol) / Math.max(area, 1e-9);
  return Math.round(Math.max(60, Math.min(6000, 1.5 / Math.max(ratio, 1e-5))));
}

/** Cielo (DataTexture a mezza precisione, lineare) -> PNG sRGB. */
async function skyPng(tex) {
  const { width: W, height: H, data } = tex.image;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(W, H);
  const f = THREE.DataUtils.fromHalfFloat;
  const srgb = v => { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); };
  // DataTexture: la prima riga e' in basso (flipY falso); in un'immagine equirettangolare la prima riga e' il cielo
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, o = ((H - 1 - y) * W + x) * 4;
    img.data[o] = srgb(f(data[i])); img.data[o + 1] = srgb(f(data[i + 1])); img.data[o + 2] = srgb(f(data[i + 2])); img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer());
}

/**
 * Prepara il pacchetto. studio: la vista; o: { name, samples, exposure (totale), width, height }.
 * Restituisce i byte dello ZIP.
 */
export async function exportBlender(studio, o) {
  const env = buildEnv(studio.envKey, studio._envOpts(true));
  // l'ambiente nella posizione attuale (i fondali girano con la camera)
  studio._followCamera(env.group);
  env.group.updateMatrixWorld(true);
  const root = new THREE.Scene();
  const envGroup = new THREE.Group();
  envGroup.name = 'Ambiente';
  root.add(envGroup);

  // luci: dal gruppo dell'ambiente al JSON (posizione, bersaglio, misure, intensita', colore)
  const lights = [];
  const drop = [];
  env.group.traverse(x => {
    if (!x.isLight) return;
    drop.push(x);
    const pos = new THREE.Vector3().setFromMatrixPosition(x.matrixWorld);
    const col = x.color.toArray().map(v => +v.toFixed(4));
    if (x.isRectAreaLight) {
      const dir = new THREE.Vector3(0, 0, -1).transformDirection(x.matrixWorld);
      lights.push({ type: 'area', position: pos.toArray(), target: pos.clone().add(dir).toArray(), width: x.width, height: x.height, intensity: x.intensity, color: col });
    } else if (x.isDirectionalLight) {
      x.target.updateMatrixWorld();
      const tgt = new THREE.Vector3().setFromMatrixPosition(x.target.matrixWorld);
      lights.push({ type: 'sun', position: pos.toArray(), target: tgt.toArray(), intensity: x.intensity, color: col, angle: 1.5 });
    }
  });
  for (const x of drop) { x.parent.remove(x); if (x.target && x.target.parent) x.target.parent.remove(x.target); }

  // ambiente: le mesh coi loro materiali e texture, posizioni nel mondo
  const envMeshes = [];
  env.group.traverse(x => { if (x.isMesh) envMeshes.push(x); });
  let k = 0;
  for (const m of envMeshes) {
    const c = new THREE.Mesh(m.geometry, m.material);
    m.matrixWorld.decompose(c.position, c.quaternion, c.scale);
    let p = m, prop = null;
    while (p && !prop) { prop = p.userData.prop; p = p.parent; }
    c.name = studio.envKey === 'ombra' && m.geometry.type !== 'CircleGeometry' && !prop ? CATCHER : (prop ? 'Scrivania ' + prop : 'Ambiente') + ' ' + (++k);
    envGroup.add(c);
  }

  // oggetti: una mesh per colore, col nome dell'oggetto e del colore
  const objs = new THREE.Group();
  objs.name = 'Oggetti';
  root.add(objs);
  // i nomi dei materiali dicono allo script che cosa sono: "RM PLA ..." plastica, "RM diffusore ..." plastica
  // traslucida di una lampada (con la sua densita' di diffusione in cfg.diffusers)
  // "RM silk", "RM vetro", "RM metallo": materiali dei colori; cfg.finishes: finitura (0 lucida .. 1 satinata)
  const diffusers = {}, lamps = [], finishes = {}, transps = {};
  studio.items.forEach((it, k) => {
    const g = new THREE.Group();
    g.name = it.name;
    const L = it.lamp, lampOn = L.on && L.diffuser.length > 0;
    for (const m of studio._slotMeshes(it)) {
      const i = it.traceMats.indexOf(m.material);
      const dif = lampOn && L.diffuser.includes(i);
      m.name = `${it.name} - ${it.pm.slots[i] ? it.pm.slots[i].name : 'colore'}`;
      m.userData = {}; // dati interni del sito: non vanno nel file
      m.material = m.material.clone();
      m.material.emissive.set(0); m.material.emissiveIntensity = 0;
      const slot = it.pm.slots[i] || {};
      const kind = dif ? 'diffusore' : { silk: 'silk', clear: 'vetro', metal: 'metallo' }[slot.mat] || 'PLA';
      m.material.name = `RM ${kind} ${k + 1}.${i + 1} ${m.material.color.getHexString()}`;
      if (dif) diffusers[m.material.name] = { density: scatterDensity(it) };
      finishes[m.material.name] = slot.finish ?? 0.5;
      if (slot.mat === 'clear') transps[m.material.name] = slot.transp ?? 0.85;
      g.add(m);
    }
    objs.add(g);
    if (lampOn) {
      const c = kelvinColor(L.temp);
      lamps.push({ position: studio.bulbWorld(it).toArray(), color: [c.r, c.g, c.b].map(v => +v.toFixed(4)), power: L.power, temp: L.temp, radius: Math.max(0.002, Math.min(0.012, it.r * 0.12)) });
    }
  });
  // messa a fuoco: l'oggetto scelto, se no il centro di tutti
  const sel = studio.selItem();
  const focus = sel ? new THREE.Box3().setFromObject(sel.mesh).getCenter(new THREE.Vector3()) : studio.center();

  const glb = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: false, maxTextureSize: 2048 });
  for (const it of objs.children) for (const m of it.children) m.geometry.dispose();

  const cam = studio.camera;
  const cfg = {
    app: 'Render Maker',
    width: o.width, height: o.height,
    samples: o.samples,
    exposure: +o.exposure.toFixed(4),
    transparent: studio.envKey === 'ombra',
    catcher: studio.envKey === 'ombra' ? CATCHER : null,
    camera: { position: cam.position.toArray(), target: studio.controls.target.toArray(), fov: cam.fov, near: cam.near, fstop: o.fstop || 0, focus: focus.toArray() },
    lights,
    lamps,
    diffusers,
    finishes,
    transps,
    night: !!studio.night,
    world: { strength: env.envIntensity, rotation: env.group.rotation.y, hdri: HDRI[studio.envKey] || null },
    environment: ENVS[studio.envKey].name,
    output: o.name + '-blender',
    blend: 'scena.blend',
  };
  const [py, bat] = await Promise.all([
    fetch(new URL('../blender/setup_blender.py', import.meta.url)).then(r => r.arrayBuffer()),
    fetch(new URL('../blender/crea_scena.bat', import.meta.url)).then(r => r.arrayBuffer()),
  ]);
  const readme = [
    'Render Maker - pacchetto per Blender',
    '',
    'Su Windows: doppio clic su "Crea scena Blender.bat". Blender prepara scena.blend (Cycles, luci, camera,',
    'cielo, risoluzione ' + o.width + 'x' + o.height + ', ' + o.samples + ' campioni con pulizia del rumore) e lo apre: premi F12 per il render.',
    '',
    'Senza il file .bat (o su Mac e Linux): apri Blender, scheda Scripting, Apri > setup_blender.py, Esegui (Alt+P).',
    'I file del pacchetto devono restare tutti nella stessa cartella.',
    '',
    'La scheda grafica: lo script usa la GPU se Blender la trova (OptiX, CUDA, HIP, oneAPI, Metal).',
    'Se il render va sul processore: Modifica > Preferenze > Sistema > Cycles Render Devices.',
    cfg.transparent ? '\nAmbiente "Solo ombra": il fondale e\' uno shadow catcher e lo sfondo e\' trasparente (PNG con canale alfa).' : '',
    '',
    'Contenuto: scena.glb (oggetti e ambiente, in metri), scena.json (camera, luci, impostazioni), cielo.png (luce del cielo).',
  ].join('\r\n');
  return zipSync({
    'scena.glb': new Uint8Array(glb),
    'scena.json': strToU8(JSON.stringify(cfg, null, 2)),
    'cielo.png': await skyPng(env.env),
    'setup_blender.py': new Uint8Array(py),
    'Crea scena Blender.bat': new Uint8Array(bat),
    'LEGGIMI.txt': strToU8(readme),
  }, { level: 6 });
}
