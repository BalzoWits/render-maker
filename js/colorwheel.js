// Ruota dei colori (come in Pianta): tinta = angolo, saturazione = distanza dal centro, luminosita' a parte,
// codice esadecimale. onInput mentre si trascina, onChange quando si lascia o si conferma il codice.
const hex2rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
function rgb2hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx];
}
function hsv2rgb(h, s, v) {
  const f = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5) * 255, f(3) * 255, f(1) * 255];
}

export class ColorWheel {
  constructor(box, { onInput, onChange, onError }) {
    this.onInput = onInput; this.onChange = onChange; this.onError = onError;
    const N = 180, R = N / 2;
    this.N = N; this.R = R;
    box.classList.add('wheel');
    const cv = document.createElement('canvas');
    cv.width = cv.height = N;
    this.ctx = cv.getContext('2d');
    this.disc = this.ctx.createImageData(N, N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - R + 0.5, dy = y - R + 0.5, r = Math.hypot(dx, dy) / R, o = (y * N + x) * 4;
      if (r > 1) continue;
      const [cr, cg, cb] = hsv2rgb((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, r, 1);
      this.disc.data[o] = cr; this.disc.data[o + 1] = cg; this.disc.data[o + 2] = cb; this.disc.data[o + 3] = 255;
    }
    const side = document.createElement('div');
    side.className = 'wheelside';
    side.innerHTML = '<label class="lum">Luminosità<input type="range" min="0" max="100" step="1"></label><div class="hexrow"><span class="chip"></span><input type="text" maxlength="7" spellcheck="false" class="hex" title="Codice esadecimale, es. #e8590c"></div>';
    box.append(cv, side);
    this.cv = cv;
    this.val = side.querySelector('input[type=range]');
    this.chip = side.querySelector('.chip');
    this.hexIn = side.querySelector('.hex');
    this.hsv = [0, 0, 1];
    const fromXY = e => {
      const r = cv.getBoundingClientRect();
      const dx = (e.clientX - r.left) * N / r.width - R, dy = (e.clientY - r.top) * N / r.height - R;
      this.hsv[0] = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      this.hsv[1] = Math.min(1, Math.hypot(dx, dy) / R);
      if (this.hsv[2] < 0.05) this.hsv[2] = 1; // da nero, scegliendo una tinta si torna alla luce
      this.draw();
      this.onInput(this.hex());
    };
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); fromXY(e); });
    cv.addEventListener('pointermove', e => { if (cv.hasPointerCapture(e.pointerId)) fromXY(e); });
    cv.addEventListener('pointerup', () => this.onChange(this.hex()));
    this.val.addEventListener('input', () => { this.hsv[2] = this.val.value / 100; this.draw(); this.onInput(this.hex()); });
    this.val.addEventListener('change', () => this.onChange(this.hex()));
    const applyHex = () => {
      let t = this.hexIn.value.trim();
      if (!t.startsWith('#')) t = '#' + t;
      if (/^#[0-9a-f]{3}$/i.test(t)) t = '#' + t.slice(1).split('').map(c => c + c).join('');
      if (!/^#[0-9a-f]{6}$/i.test(t)) { if (this.onError) this.onError('Codice non valido: usa #rrggbb'); this.draw(); return; }
      this.set(t);
      this.onInput(t.toLowerCase());
      this.onChange(t.toLowerCase());
    };
    this.hexIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyHex(); this.hexIn.blur(); } });
    this.hexIn.addEventListener('change', applyHex);
    this.draw();
  }
  hex() { return rgb2hex(...hsv2rgb(...this.hsv)); }
  /** Mostra un colore (senza avvisare). */
  set(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    this.hsv = rgb2hsv(...hex2rgb(hex));
    this.draw(hex);
  }
  draw(exact) {
    const { ctx, N, R } = this;
    const [h, s, v] = this.hsv;
    ctx.clearRect(0, 0, N, N);
    ctx.putImageData(this.disc, 0, 0);
    // la luminosita' scurisce tutta la ruota
    ctx.globalCompositeOperation = 'source-atop'; ctx.fillStyle = `rgba(0,0,0,${1 - v})`; ctx.fillRect(0, 0, N, N); ctx.globalCompositeOperation = 'source-over';
    const a = h * Math.PI / 180, mx = R + Math.cos(a) * s * R, my = R + Math.sin(a) * s * R;
    ctx.beginPath(); ctx.arc(mx, my, 7, 0, 7); ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#000'; ctx.stroke();
    const c = exact || this.hex();
    this.chip.style.background = c;
    if (document.activeElement !== this.hexIn) this.hexIn.value = c;
    this.val.value = Math.round(v * 100);
    this.val.style.background = `linear-gradient(to right, #000, ${rgb2hex(...hsv2rgb(h, s, 1))})`;
  }
}
