// Texture degli ambienti disegnate al volo (niente immagini da scaricare): legno, intonaco, cemento, pietra.
import * as THREE from 'three';

let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const cache = new Map();

/** Texture ripetibile (colore, sRGB). key: wood | woodLight | plaster | concrete | stone. */
export function texture(key) {
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  DRAW[key](c);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  cache.set(key, t);
  return t;
}

/** Rumore a valori lisci (somma di ottave) su una griglia che si ripete: per macchie e venature. */
// cellsY diverso da cells: rumore allungato (fibre del legno)
function valueNoise(S, cells, oct, s0, cellsY = cells) {
  seed = s0;
  const out = new Float32Array(S * S);
  let amp = 1, tot = 0;
  for (let o = 0; o < oct; o++) {
    const n = cells << o, m = cellsY << o;
    const g = new Float32Array(n * m);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    for (let y = 0; y < S; y++) {
      const fy = y / S * m, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
      const r0 = (y0 % m) * n, r1 = ((y0 + 1) % m) * n;
      for (let x = 0; x < S; x++) {
        const fx = x / S * n, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
        const a = g[r0 + x0 % n], b = g[r0 + (x0 + 1) % n];
        const c = g[r1 + x0 % n], d = g[r1 + (x0 + 1) % n];
        out[y * S + x] += amp * ((a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy);
      }
    }
    tot += amp; amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= tot;
  return out;
}

function paint(c, fn) {
  const S = c.width, ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const [r, g, b] = fn(x, y, y * S + x);
    const o = (y * S + x) * 4;
    img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
const mix = (a, b, t) => a + (b - a) * t;

/**
 * Legno tagliato lungo la fibra (asse X): fibre sottili e allungate, linee degli anelli strette e irregolari,
 * leggere differenze di tono larghe.
 */
function wood(c, dark, light, s0, rings = 8) {
  const S = c.width;
  const warp = valueNoise(S, 2, 3, s0, 6);         // ondeggiamento lento degli anelli
  const fiber = valueNoise(S, 6, 3, s0 + 11, 220); // fibre: lunghe in X, fitte in Y
  const tone = valueNoise(S, 2, 2, s0 + 23, 5);
  paint(c, (x, y, i) => {
    const v = y / S * rings + (warp[i] - 0.5) * 3;
    const f = v - Math.floor(v);
    // linea scura dell'anello: stretta e sfumata da un lato (legno tardivo)
    const line = Math.exp(-Math.pow((f - 0.15) / 0.06, 2)) + 0.35 * Math.exp(-Math.pow((f - 0.15) / 0.2, 2));
    const t = Math.min(1, Math.max(0, line * 0.38 + (fiber[i] - 0.5) * 0.55 + (tone[i] - 0.5) * 0.5 + 0.32));
    return [mix(light[0], dark[0], t), mix(light[1], dark[1], t), mix(light[2], dark[2], t)];
  });
}

const DRAW = {
  // noce caldo per la scrivania
  wood: c => wood(c, [104, 68, 44], [168, 124, 86], 5, 14),
  // rovere chiaro per la mensola
  woodLight: c => wood(c, [176, 136, 96], [222, 192, 152], 9, 12),
  // intonaco: quasi bianco con macchie leggere (si colora col colore del materiale)
  plaster: c => {
    const S = c.width, n = valueNoise(S, 8, 4, 3), g = valueNoise(S, 128, 1, 4);
    paint(c, (x, y, i) => { const v = 236 + (n[i] - 0.5) * 14 + (g[i] - 0.5) * 6; return [v, v, v]; });
  },
  // cemento: grigio medio, macchie e puntini
  concrete: c => {
    const S = c.width, n = valueNoise(S, 6, 5, 13), g = valueNoise(S, 200, 1, 14);
    paint(c, (x, y, i) => {
      let v = 172 + (n[i] - 0.5) * 40 + (g[i] - 0.5) * 14;
      if (g[i] > 0.93) v -= 10;
      return [v, v - 1, v - 4];
    });
  },
  // lastre di pietra chiara (per l'esterno): 2x2 lastre con fughe
  stone: c => {
    const S = c.width, n = valueNoise(S, 5, 5, 31), g = valueNoise(S, 160, 1, 32), tone = valueNoise(S, 2, 1, 33);
    paint(c, (x, y, i) => {
      const gx = x % (S / 2), gy = y % (S / 2);
      const joint = gx < 6 || gy < 6;
      const tile = (Math.floor(x / (S / 2)) + Math.floor(y / (S / 2)) * 2);
      let v = 188 + (n[i] - 0.5) * 36 + (g[i] - 0.5) * 16 + (tile % 3 - 1) * 8 + (tone[i] - 0.5) * 10;
      if (joint) v = 120 + (g[i] - 0.5) * 20;
      return [v + 4, v, v - 8];
    });
  },
};
