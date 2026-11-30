// Render fotorealistico (path tracing), lo stesso motore di Pianta: three-gpu-pathtracer su WebGPU con la
// pulizia del rumore OIDN; dove WebGPU manca, la versione WebGL (piu' lenta a partire, senza pulizia).
// La tela ha la dimensione dell'immagine da salvare (es. 2048x1536) e a schermo viene rimpicciolita.
import * as THREE from 'three';

/** WebGPU utilizzabile? { ok, why } */
export async function webgpuAvailable() {
  if (!navigator.gpu) return { ok: false, why: 'questo browser non ha WebGPU' };
  try { const a = await navigator.gpu.requestAdapter(); return a ? { ok: true } : { ok: false, why: 'la scheda grafica non è disponibile per WebGPU' }; }
  catch (e) { return { ok: false, why: 'WebGPU non si è avviato (' + e.message + ')' }; }
}

class Base {
  constructor(host) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'trace';
    this.canvas.hidden = true;
    host.appendChild(this.canvas);
    this.running = false;
    this.state = { stage: 'building', samples: 0, done: false };
    this.waiters = [];
    this.camera = null;
    this.onFrame = null; // chiamata a ogni fotogramma prima del passaggio (per copiare la camera)
  }
  _emit() {
    if (this.onProgress) this.onProgress({ ...this.state, max: this.maxSamples });
    if (this.state.done) { const w = this.waiters; this.waiters = []; w.forEach(f => f()); }
  }
  /** Promessa che si risolve quando il render e' finito (passaggi + pulizia). */
  whenDone() { return this.state.done ? Promise.resolve() : new Promise(r => this.waiters.push(r)); }
  start(onProgress) {
    this.onProgress = onProgress;
    if (this.running) return;
    this.running = true;
    this.canvas.hidden = false;
    const loop = () => {
      if (!this.running) return;
      if (this.onFrame) this.onFrame();
      this._sample();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  stop() { this.running = false; this.canvas.hidden = true; }
  /** Copia dell'immagine attuale (un passaggio e lettura nello stesso giro, poi la tela si puo' svuotare). */
  grab() {
    this._present();
    const c = document.createElement('canvas');
    c.width = this.canvas.width; c.height = this.canvas.height;
    c.getContext('2d').drawImage(this.canvas, 0, 0);
    return c;
  }
}

export class GpuTracer extends Base {
  async init() {
    const { WebGPURenderer } = await import('three/webgpu');
    const { WebGPUPathTracer, OIDNDenoiser } = await import('pathtracer-webgpu');
    this.OIDNDenoiser = OIDNDenoiser;
    this.renderer = new WebGPURenderer({ canvas: this.canvas, antialias: false, trackTimestamp: true });
    await this.renderer.init();
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(1);
    this.pt = new WebGPUPathTracer(this.renderer);
    this.pt.renderDelay = 0;
    this.pt.fadeDuration = 150;
    this.pt.filterGlossyFactor = 0.5;
    this.pt.clampIndirect = 6;
    this.pt.addEventListener('progress', e => {
      this.state.stage = e.stage; this.state.progress = e.progress; this.state.done = false;
      if (e.samples) this.state.samples = Math.floor(e.samples.avg);
      this._emit();
    });
    this.pt.addEventListener('complete', () => { this.state.done = true; this.state.stage = 'done'; this._emit(); });
    this.gpu = true;
  }
  async setDenoise(on) {
    if (on && !this.denoiser) {
      try {
        const { initUNetFromURL } = await import('../lib/oidn-webgpu.js');
        this.denoiser = new this.OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: new URL('../lib/oidn/rt_hdr_alb_nrm_small.tza', import.meta.url).href, maxTileSize: 512 });
        this.denoiser.addEventListener('error', e => console.warn('denoiser', e));
      } catch (e) { console.warn('Pulizia del rumore non disponibile', e); this.denoiser = null; return; }
    }
    this.pt.setDenoiser(on ? this.denoiser : null);
  }
  get maxSamples() { return this.pt.maxSamples; }
  setSize(w, h) {
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.renderer.setSize(w, h, false);
  }
  setScene(scene, camera, samples) {
    this.scene = scene; this.camera = camera;
    this.pt.maxBounces = 5;
    this.pt.maxSamples = samples;
    this._restart('building');
    this.pt.setScene(scene, camera);
  }
  setSamples(n) { this.pt.maxSamples = n; this._restart(); this.pt.reset(); }
  updateCamera() { this._restart(); this.pt.updateCamera(); }
  /** Ambiente ruotato: posizioni, luci e cielo. */
  updateTransforms() { this._restart(); this.pt.updateTransforms(); this.pt.updateLights(); this.pt.updateEnvironment(); }
  updateMaterials() { this._restart(); this.pt.updateMaterials(); }
  setExposure(e) { this.renderer.toneMappingExposure = e; }
  /** Render ricominciato: lo si dice subito (se no resterebbe scritto "Pronto"). */
  _restart(stage = 'rendering') {
    this.state = { stage, samples: 0, done: false };
    this._measuredAt = performance.now();
    this._emit();
  }
  _sample() {
    this.pt.renderSample();
    // il motore misura i passaggi di rado: li si chiede circa una volta al secondo per la barra
    const now = performance.now();
    if (this.state.stage === 'rendering' && !this.state.done && !this._measuring && now - (this._measuredAt || 0) > 900) {
      this._measuring = true; this._measuredAt = now;
      const st = this.state;
      this.pt.getSampleCountsAsync().then(s => {
        this._measuring = false;
        if (st !== this.state || this.state.done || this.state.stage !== 'rendering') return;
        this.state.samples = Math.min(this.pt.maxSamples, Math.floor(s.avg));
        this._emit();
      }, () => { this._measuring = false; });
    }
  }
  _present() { this.pt.renderSample(); }
}

export class GlTracer extends Base {
  async init() {
    const { WebGLPathTracer } = await import('three-gpu-pathtracer');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, preserveDrawingBuffer: true });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(1);
    this.pt = new WebGLPathTracer(this.renderer);
    this.pt.tiles.set(2, 2);
    this.pt.minSamples = 1;
    this.pt.renderDelay = 0;
    this.pt.fadeDuration = 150;
    this.pt.dynamicLowRes = true;
    this.pt.lowResScale = 0.3;
    this.pt.filterGlossyFactor = 0.5;
    this.max = 256;
    this.gpu = false;
  }
  async setDenoise() { /* non disponibile in WebGL */ }
  get maxSamples() { return this.max; }
  setSize(w, h) {
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.renderer.setSize(w, h, false);
    if (this.scene) this.pt.updateCamera();
  }
  setScene(scene, camera, samples) {
    this.scene = scene; this.camera = camera; this.max = samples;
    this.pt.bounces = 5;
    this.state = { stage: 'compiling', samples: 0, done: false };
    this._emit();
    this.pt.setScene(scene, camera);
  }
  setSamples(n) { this.max = n; this.state.done = false; this.pt.reset(); }
  updateCamera() { this.state.done = false; this.pt.updateCamera(); }
  // nella versione WebGL gli oggetti spostati richiedono di rifare la scena (la geometria e' unita)
  updateTransforms() { this.state.done = false; this.pt.setScene(this.scene, this.camera); }
  updateMaterials() { this.state.done = false; this.pt.updateMaterials(); }
  setExposure(e) { this.renderer.toneMappingExposure = e; }
  _sample() {
    if (this.state.done) { this.pt.renderSample(); return; }
    this.pt.renderSample();
    const s = Math.floor(this.pt.samples);
    if (s !== this.state.samples || this.state.stage !== 'rendering') {
      this.state.samples = s; this.state.stage = 'rendering';
      if (s >= this.max) { this.state.done = true; this.state.stage = 'done'; }
      this._emit();
    }
  }
  _present() { /* preserveDrawingBuffer: la tela contiene gia' l'ultima immagine */ }
}

/** Crea il motore migliore disponibile. Restituisce { tracer, why } (why: perche' non c'e' WebGPU). */
export async function createTracer(host) {
  const r = await webgpuAvailable();
  if (r.ok) {
    try { const t = new GpuTracer(host); await t.init(); return { tracer: t, why: '' }; }
    catch (e) { console.warn('WebGPU non disponibile, uso WebGL', e); r.why = 'WebGPU si è fermato: ' + (e.message || e); host.querySelectorAll('canvas.trace').forEach(c => c.remove()); }
  }
  const t = new GlTracer(host);
  await t.init();
  return { tracer: t, why: r.why };
}
