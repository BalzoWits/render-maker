// Render Maker: pannelli, apertura dei file, render e salvataggio delle immagini.
import { zipSync } from 'three/addons/libs/fflate.module.js';
import { Studio, DEFAULT_VIEWS } from './view.js?v=mx32x9w2';
import { ENVS, ENV_THUMBS } from './envs.js?v=mx32x9w2';
import { loadModel } from './loaders.js?v=mx32x9w2';
import { PaintModel } from './paint.js?v=mx32x9w2';
import { idbGet, idbSet, lsGet, lsSet } from './store.js?v=mx32x9w2';

const $ = id => document.getElementById(id);

const FORMATS = [
  { k: '1:1', w: 1, h: 1 }, { k: '4:3', w: 4, h: 3 }, { k: '3:4', w: 3, h: 4 },
  { k: '16:9', w: 16, h: 9 }, { k: '9:16', w: 9, h: 16 }, { k: 'libero', name: 'Libero' },
];
const SIZES = [1080, 1600, 2048, 3000, 4096];
const QUALITY = { draft: { name: 'Bozza', samples: 32 }, good: { name: 'Buona', samples: 96 }, high: { name: 'Alta', samples: 400 } };
const PALETTE = [
  ['#f4f4f2', 'Bianco'], ['#1d1d1f', 'Nero'], ['#8e9093', 'Grigio'], ['#c9cbcd', 'Grigio chiaro'], ['#d22f27', 'Rosso'],
  ['#f26b1d', 'Arancione'], ['#f5c518', 'Giallo'], ['#b8d65a', 'Lime'], ['#3aa655', 'Verde'], ['#2e6f6a', 'Petrolio'],
  ['#5fb7e5', 'Azzurro'], ['#1f5fbf', 'Blu'], ['#7b4fb3', 'Viola'], ['#f08fb0', 'Rosa'], ['#8a5a3b', 'Marrone'], ['#e8d8b8', 'Beige'],
];

// ---------- stato ----------
const S = {
  fmt: '4:3', custom: [1600, 1200], size: 1600,
  view: 'tq', views: {},          // inquadrature modificate dall'utente (sostituiscono quelle di partenza)
  env: 'bianco', tints: {}, light: 0, exposure: 1,
  quality: 'good',
  tool: 'orbit', brush: 3, angle: 30, sameColor: false, // colorazione: pennello (mm), secchiello (angolo degli spigoli)
  ...lsGet('rm.settings', {}),
};
const save = () => lsSet('rm.settings', S);
let model = null;   // { name, bytes, kind, plates, plate, rot, pm (PaintModel) }
let selSlot = 0;
let mode = 'preview';
let moved = false;  // vista spostata rispetto all'inquadratura scelta
let busy = null;    // { cancel } durante il salvataggio di tutte le inquadrature

const studio = new Studio($('frame'));
studio.onCameraChange = () => { if (!applying && !moved) { moved = true; renderViews(); } };
let applying = false;

// ---------- utilita' ----------
let toastT;
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function outSize() {
  if (S.fmt === 'libero') return { w: clampPx(S.custom[0]), h: clampPx(S.custom[1]) };
  const f = FORMATS.find(x => x.k === S.fmt);
  const long = S.size;
  return f.w >= f.h ? { w: long, h: Math.round(long * f.h / f.w) } : { w: Math.round(long * f.w / f.h), h: long };
}
const clampPx = v => Math.max(256, Math.min(8192, Math.round(+v || 0)));
const viewDef = k => S.views[k] || DEFAULT_VIEWS[k];
const baseName = () => (model ? model.name.replace(/\.[^.]+$/, '') : 'render').replace(/[^\w\-]+/g, '_');

// ---------- formato ----------
function renderFormats() {
  const box = $('fmtChips');
  box.innerHTML = '';
  for (const f of FORMATS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = S.fmt === f.k ? 'on' : '';
    const w = f.w ? (f.w >= f.h ? 22 : 22 * f.w / f.h) : 18, h = f.w ? (f.w >= f.h ? 22 * f.h / f.w : 22) : 14;
    b.innerHTML = `<i style="width:${w}px;height:${h}px;${f.w ? '' : 'border-style:dashed'}"></i>${f.name || f.k}`;
    b.onclick = () => { S.fmt = f.k; save(); renderFormats(); applyFormat(); };
    box.appendChild(b);
  }
  $('fmtCustom').hidden = S.fmt !== 'libero';
  $('fmtSizeRow').hidden = S.fmt === 'libero';
  const o = outSize();
  $('fmtInfo').textContent = `${o.w} × ${o.h} pixel`;
}
function applyFormat() {
  const o = outSize();
  $('fmtInfo').textContent = `${o.w} × ${o.h} pixel`;
  studio.setSize(o.w, o.h);
  // la stessa inquadratura col nuovo formato (il modello resta dentro l'immagine)
  if (model && !moved) goView(S.view);
}
$('fmtSize').innerHTML = SIZES.map(s => `<option value="${s}">${s} px</option>`).join('');
$('fmtSize').value = S.size;
$('fmtSize').onchange = e => { S.size = +e.target.value; save(); applyFormat(); };
$('fmtW').value = S.custom[0]; $('fmtH').value = S.custom[1];
for (const id of ['fmtW', 'fmtH']) $(id).onchange = () => { S.custom = [clampPx($('fmtW').value), clampPx($('fmtH').value)]; $('fmtW').value = S.custom[0]; $('fmtH').value = S.custom[1]; save(); applyFormat(); };

// ---------- inquadrature ----------
function renderViews() {
  const box = $('views');
  box.innerHTML = '';
  for (const [k, v] of Object.entries(DEFAULT_VIEWS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = v.name;
    b.className = (S.view === k ? 'on' : '') + (S.views[k] ? ' custom' : '') + (S.view === k && moved ? ' moved' : '');
    b.title = S.views[k] ? 'Inquadratura modificata da te' : 'Inquadratura di partenza';
    b.onclick = () => { S.view = k; save(); goView(k); };
    box.appendChild(b);
  }
  $('viewUpdate').disabled = !moved || !model;
  $('viewReset').disabled = !S.views[S.view] && !moved;
  $('viewNote').innerHTML = moved
    ? `Vista spostata: <b>Aggiorna inquadratura</b> la tiene come «${DEFAULT_VIEWS[S.view].name}».`
    : 'Sposta la vista col mouse (rotella: zoom, tasto destro: sposta) e premi <i>Aggiorna</i> per tenerla.';
}
function goView(k) {
  if (!model) return;
  applying = true;
  studio.applyView(viewDef(k));
  // l'evento "change" dei controlli arriva subito: si ignora
  requestAnimationFrame(() => { applying = false; });
  moved = false;
  renderViews();
}
$('viewUpdate').onclick = () => {
  S.views[S.view] = studio.currentView();
  save(); moved = false; renderViews();
  toast(`Inquadratura «${DEFAULT_VIEWS[S.view].name}» aggiornata`);
};
$('viewReset').onclick = () => { delete S.views[S.view]; save(); goView(S.view); };

// ---------- ambiente ----------
function renderEnvs() {
  const box = $('envs');
  box.innerHTML = '';
  for (const [k, e] of Object.entries(ENVS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = S.env === k ? 'on' : '';
    b.title = e.hint;
    const tint = S.tints[k] || e.tint;
    const [bg, fl] = ENV_THUMBS[k];
    const back = bg || tint, floor = fl || tint;
    b.innerHTML = `<span class="th" style="background:linear-gradient(${floor},${floor}) bottom/100% 34% no-repeat, ${back}"></span><span>${e.name}</span>`;
    b.onclick = () => { S.env = k; save(); renderEnvs(); applyEnv(); };
    box.appendChild(b);
  }
  const e = ENVS[S.env];
  $('envHint').textContent = e.hint;
  $('tintRow').hidden = !e.tint;
  $('tintLabel').textContent = S.env === 'colorato' ? 'Colore del fondale' : 'Colore del muro';
  $('tint').value = S.tints[S.env] || e.tint || '#ffffff';
}
function applyEnv() {
  const e = ENVS[S.env];
  studio.setEnv(S.env, e.tint ? (S.tints[S.env] || e.tint) : null, S.light);
}
$('tint').oninput = e => { S.tints[S.env] = e.target.value; save(); applyEnvSoon(); };
$('tint').onchange = () => renderEnvs();
let envT;
function applyEnvSoon() { clearTimeout(envT); envT = setTimeout(applyEnv, 120); }

// ---------- luce ----------
$('lightRot').value = S.light;
$('exposure').value = S.exposure;
$('lightRot').oninput = e => { S.light = +e.target.value; save(); applyEnvSoon(); };
$('exposure').oninput = e => { S.exposure = +e.target.value; save(); studio.setExposure(S.exposure); };
studio.setExposure(S.exposure);

// ---------- colori: lista dei colori, pennello e secchiello ----------
const pm = () => model && model.pm;
function renderSlots() {
  const box = $('slots');
  box.innerHTML = '';
  $('slotTools').hidden = $('paintTools').hidden = !model;
  if (!model) { box.innerHTML = '<p class="note">Nessun modello aperto.</p>'; return; }
  const counts = pm().counts();
  if (selSlot >= pm().slots.length) selSlot = 0;
  pm().slots.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'slot' + (i === selSlot ? ' on' : '');
    row.innerHTML = `<span class="chip" style="background:${s.color}"><input type="color" value="${s.color}" title="Scegli il colore"></span><span class="nm"></span><span class="ct">${counts[i].toLocaleString('it-IT')} △</span>` +
      (pm().slots.length > 1 ? `<button type="button" class="del" title="Togli questo colore (i suoi triangoli passano al primo colore della lista)">×</button>` : '');
    row.querySelector('.nm').textContent = s.name;
    const inp = row.querySelector('input');
    inp.oninput = e => { studio.setColor(i, e.target.value); row.querySelector('.chip').style.background = e.target.value; };
    inp.onchange = () => persistModel();
    const del = row.querySelector('.del');
    if (del) del.onclick = e => {
      e.stopPropagation();
      pm().removeSlot(i, i === 0 ? 1 : 0);
      if (selSlot >= i && selSlot > 0) selSlot--;
      afterPaint();
    };
    row.onclick = e => { if (e.target !== inp) { selectSlot(i); studio.flash(i); } };
    box.appendChild(row);
  });
  $('slotAdd').disabled = !pm().canAddSlot();
  updateUndo();
}
function selectSlot(i) {
  selSlot = i;
  [...$('slots').children].forEach((r, k) => r.classList.toggle('on', k === i));
  const r = $('slots').children[i];
  if (r) r.scrollIntoView({ block: 'nearest' });
}
function setSlotColor(i, c) {
  studio.setColor(i, c);
  renderSlots(); persistModel();
}
/** Dopo ogni modifica dei triangoli: anteprima, render, lista, memoria locale. */
function afterPaint() {
  studio.colorsChanged();
  renderSlots();
  persistModel();
}
$('palette').innerHTML = PALETTE.map(([c, n]) => `<button type="button" style="background:${c}" title="${n}" data-c="${c}"></button>`).join('');
$('palette').onclick = e => { const c = e.target.dataset.c; if (c && model) setSlotColor(selSlot, c); };
$('slotAdd').onclick = () => {
  if (!model) return;
  const i = pm().addSlot(PALETTE[(pm().slots.length + 3) % PALETTE.length][0]);
  if (i < 0) return;
  selSlot = i;
  renderSlots(); persistModel();
  if (S.tool === 'orbit') setTool('brush');
  toast('Colore aggiunto: dipingilo col pennello o col secchiello');
};
$('slotSplit').onclick = () => {
  if (!model) return;
  const n = pm().splitSlot(selSlot);
  if (n < 2) { toast('Questo colore è un pezzo unico: non si può dividere'); return; }
  afterPaint();
  toast(`Diviso in ${n} pezzi`);
};

// strumenti
function setTool(t) {
  S.tool = t; save();
  document.querySelectorAll('#toolSeg button').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  $('brushRow').hidden = t !== 'brush';
  $('bucketRows').hidden = t !== 'bucket';
  $('toolNote').innerHTML = {
    orbit: 'Clic sul modello per scegliere il colore di una parte.',
    brush: 'Tieni premuto il tasto sinistro e passa sul modello. Tasto destro: ruota, rotella: zoom. Tasti <b>[</b> e <b>]</b>: dimensione.',
    bucket: 'Clic su una faccia: si riempie fino agli spigoli più netti dell’angolo scelto. Tasto destro: ruota.',
  }[t];
  // si dipinge sull'anteprima
  if (t !== 'orbit' && mode === 'render') setMode('preview');
  studio.setTool(t);
}
document.querySelectorAll('#toolSeg button').forEach(b => b.onclick = () => setTool(b.dataset.tool));
const brushLabel = () => { $('brushVal').textContent = (S.brush < 10 ? S.brush.toFixed(1) : Math.round(S.brush)) + ' mm'; };
// cursore logaritmico: 0,3 - 50 mm
const brushFromSlider = v => Math.round(0.3 * Math.pow(50 / 0.3, v / 100) * 10) / 10;
const sliderFromBrush = b => Math.round(Math.log(b / 0.3) / Math.log(50 / 0.3) * 100);
function setBrush(mm) {
  S.brush = Math.max(0.3, Math.min(50, mm)); save();
  studio.brushMm = S.brush;
  $('brushSize').value = sliderFromBrush(S.brush);
  brushLabel();
}
$('brushSize').oninput = e => setBrush(brushFromSlider(+e.target.value));
$('bucketAngle').oninput = e => { S.angle = +e.target.value; save(); $('angleVal').textContent = S.angle + '°'; };
$('bucketSame').onchange = e => { S.sameColor = e.target.checked; save(); };

studio.onPick = i => { selectSlot(i); studio.flash(i); };
studio.onPaintStart = () => pm().snapshot();
studio.onBrush = tris => { if (pm().paint(tris, selSlot)) studio.updateColors(); };
studio.onPaintEnd = () => afterPaint();
studio.onBucket = t => {
  const n = pm().bucket(t, selSlot, S.angle, S.sameColor);
  afterPaint();
  if (n === 1) toast('Riempito un solo triangolo: prova ad alzare l’angolo degli spigoli');
};

// annulla / ripeti
function updateUndo() {
  $('btnUndo').disabled = !model || !pm().undoStack.length;
  $('btnRedo').disabled = !model || !pm().redoStack.length;
}
function undo() { if (model && pm().undo()) afterPaint(); }
function redo() { if (model && pm().redo()) afterPaint(); }
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;

// ---------- orientamento ----------
document.querySelectorAll('[data-rot]').forEach(b => b.onclick = () => {
  if (!model) return;
  const a = +b.dataset.rot;
  model.rot[a] = (model.rot[a] + 1) % 4;
  studio.setRotation(model.rot);
  goView(S.view);
  showSize(); persistModel();
});
function showSize() {
  if (!model) { $('sizeInfo').textContent = ''; return; }
  const [x, y, z] = studio.modelSizeMm();
  $('sizeInfo').textContent = `Ingombro: ${x.toFixed(1)} × ${y.toFixed(1)} × ${z.toFixed(1)} mm (L × P × H)`;
}

// ---------- qualita' ----------
function renderQuality() {
  document.querySelectorAll('#qualSeg button').forEach(b => b.classList.toggle('on', b.dataset.q === S.quality));
  $('engineInfo').textContent = `${QUALITY[S.quality].samples} passaggi${studio.tracer ? (studio.tracer.gpu ? ' · WebGPU con pulizia del rumore' : ' · WebGL (più lento, senza pulizia del rumore' + (studio.tracerWhy ? ': ' + studio.tracerWhy : '') + ')') : ''}.`;
}
document.querySelectorAll('#qualSeg button').forEach(b => b.onclick = () => {
  S.quality = b.dataset.q; save(); renderQuality();
  studio.setSamples(QUALITY[S.quality].samples);
});

// ---------- anteprima / render ----------
document.querySelectorAll('#modeSeg button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
async function setMode(m) {
  if (m === mode) return;
  if (m === 'render' && !model) { toast('Apri prima un modello'); return; }
  mode = m;
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  if (m === 'render') {
    showStatus('Avvio del motore di render…', null);
    await studio.startTrace({ samples: QUALITY[S.quality].samples, denoise: true }, onProgress);
    renderQuality();
    if (studio.tracerWhy) toast('Render in WebGL: ' + studio.tracerWhy, 5000);
  } else {
    studio.stopTrace();
    hideStatus();
  }
}
let passLabel = '';
function onProgress(p) {
  if (mode !== 'render') return;
  const pre = passLabel ? passLabel + ' · ' : '';
  if (p.stage === 'building') showStatus(pre + 'Preparazione della scena…', p.progress);
  else if (p.stage === 'compiling') showStatus(pre + 'Preparazione del motore (la prima volta ci mette un po’)…', null);
  else if (p.stage === 'denoising') showStatus(pre + 'Pulizia del rumore…', 1);
  else if (p.stage === 'done' || p.done) showStatus(pre + 'Pronto', 1, true);
  else showStatus(`${pre}Render · ${p.samples} / ${p.max} passaggi`, p.max ? p.samples / p.max : null);
}
function showStatus(text, frac, done = false) {
  $('status').hidden = false;
  $('statusText').textContent = text;
  $('status').classList.toggle('done', done);
  $('statusBar').style.width = frac == null ? '0' : Math.round(Math.min(1, frac) * 100) + '%';
  $('btnCancel').hidden = !busy;
}
function hideStatus() { $('status').hidden = true; }

// ---------- salvataggio ----------
/** Immagine finita della vista attuale (aspetta la fine del render). Con "solo ombra": due passate e sagoma. */
async function capture() {
  const t = studio.tracer;
  await t.whenDone();
  const A = t.grab();
  if (S.env !== 'ombra') return A;
  passLabel = 'Ombra, seconda passata';
  studio.traceWithModel(false);
  await t.whenDone();
  const B = t.grab();
  passLabel = '';
  studio.traceWithModel(true);
  const mask = studio.renderMask();
  return compositeShadow(A, B, mask);
}
/** Sfondo trasparente: modello dalla passata A, ombra = quanto A e' piu' scura di B (stessa scena senza modello). */
function compositeShadow(A, B, mask) {
  const w = A.width, h = A.height;
  const a = A.getContext('2d').getImageData(0, 0, w, h), b = B.getContext('2d').getImageData(0, 0, w, h).data;
  const d = a.data;
  const lin = v => Math.pow(v / 255, 2.2);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    const m = mask[p];
    const la = lin(d[i]) * 0.2126 + lin(d[i + 1]) * 0.7152 + lin(d[i + 2]) * 0.0722;
    const lb = lin(b[i]) * 0.2126 + lin(b[i + 1]) * 0.7152 + lin(b[i + 2]) * 0.0722;
    const sh = lb > 1e-4 ? Math.max(0, Math.min(1, 1 - la / lb)) : 0;
    const alpha = m + (1 - m) * sh;
    if (alpha <= 0) { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; continue; }
    // colore non premoltiplicato: il modello pesa m, l'ombra e' nera
    const k = m / alpha;
    d[i] = d[i] * k; d[i + 1] = d[i + 1] * k; d[i + 2] = d[i + 2] * k;
    d[i + 3] = Math.round(alpha * 255);
  }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(a, 0, 0);
  return c;
}
const pngBytes = c => new Promise(res => c.toBlob(b => b.arrayBuffer().then(x => res(new Uint8Array(x))), 'image/png'));
function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function fileTag() {
  const o = outSize();
  const v = moved ? 'vista' : DEFAULT_VIEWS[S.view].name.replace('¾', 'tre-quarti').toLowerCase();
  return `${baseName()}-${v}-${S.env}-${o.w}x${o.h}`;
}
$('btnSave').onclick = async () => {
  if (!model) { toast('Apri prima un modello'); return; }
  if (busy) return;
  busy = { cancel: false };
  lockUi(true);
  try {
    await setMode('render');
    const c = await capture();
    if (busy.cancel) return;
    download(await pngBytes(c), fileTag() + '.png', 'image/png');
    toast('Immagine salvata');
  } catch (e) { console.error(e); toast('Errore: ' + (e.message || e), 5000); }
  finally { busy = null; lockUi(false); $('btnCancel').hidden = true; }
};
$('btnSaveAll').onclick = async () => {
  if (!model) { toast('Apri prima un modello'); return; }
  if (busy) return;
  busy = { cancel: false };
  lockUi(true);
  const keep = { view: S.view, moved, cam: moved ? studio.currentView() : null };
  try {
    await setMode('render');
    const files = {};
    const keys = Object.keys(DEFAULT_VIEWS);
    for (let i = 0; i < keys.length; i++) {
      if (busy.cancel) break;
      const k = keys[i];
      passLabel = `Inquadratura ${i + 1} di ${keys.length} (${DEFAULT_VIEWS[k].name})`;
      S.view = k; goView(k);
      const c = await capture();
      if (busy.cancel) break;
      const o = outSize();
      files[`${baseName()}-${i + 1}-${DEFAULT_VIEWS[k].name.replace('¾', 'tre-quarti').toLowerCase()}-${o.w}x${o.h}.png`] = await pngBytes(c);
    }
    passLabel = '';
    if (!busy.cancel && Object.keys(files).length) {
      download(zipSync(files, { level: 0 }), `${baseName()}-render-${S.env}.zip`, 'application/zip');
      toast(`Salvate ${Object.keys(files).length} immagini nello ZIP`);
    }
  } catch (e) { console.error(e); toast('Errore: ' + (e.message || e), 5000); }
  finally {
    passLabel = '';
    S.view = keep.view; save();
    if (keep.cam) { studio.applyView(keep.cam); moved = true; renderViews(); } else goView(keep.view);
    busy = null; lockUi(false); $('btnCancel').hidden = true;
  }
};
$('btnCancel').onclick = () => {
  if (!busy) return;
  busy.cancel = true;
  // sblocca le attese in corso
  const t = studio.tracer;
  if (t) { const w = t.waiters; t.waiters = []; w.forEach(f => f()); }
  toast('Annullato');
};
function lockUi(on) {
  for (const id of ['btnSave', 'btnSaveAll', 'btnOpen', 'plateSel']) $(id).disabled = on;
  $('panel').style.pointerEvents = on ? 'none' : '';
  $('panel').style.opacity = on ? 0.55 : '';
}

// ---------- apertura dei file ----------
$('btnOpen').onclick = $('btnOpen2').onclick = () => $('fileModel').click();
$('fileModel').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) openFile(f.name, await f.arrayBuffer());
};
let dragN = 0;
window.addEventListener('dragenter', e => { if ([...e.dataTransfer.types].includes('Files')) { dragN++; $('dropzone').hidden = false; e.preventDefault(); } });
window.addEventListener('dragleave', () => { dragN = Math.max(0, dragN - 1); if (!dragN) $('dropzone').hidden = true; });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', async e => {
  e.preventDefault(); dragN = 0; $('dropzone').hidden = true;
  const f = e.dataTransfer.files[0];
  if (f) openFile(f.name, await f.arrayBuffer());
});

async function openFile(name, bytes, plate = null, restore = null) {
  if (busy) return;
  showStatus('Lettura di ' + name + '…', null);
  await new Promise(r => setTimeout(r, 30));
  try {
    const r = restore || await loadModel(name, bytes.slice(0), { plate });
    // dal browser: triangoli e colori salvati; dal file (o salvataggi vecchi): un elenco per colore
    const paint = r.tri ? new PaintModel(r.pos, r.tri, r.slots) : PaintModel.fromSlots(r.slots);
    model = { name, bytes, kind: r.kind, plates: r.plates || [], plate: r.plate, rot: restore ? restore.rot : [0, 0, 0], pm: paint };
    selSlot = 0;
    studio.setModel(model.pm, model.rot);
    $('empty').hidden = true;
    renderModelInfo(); renderSlots(); showSize();
    moved = false;
    goView(S.view);
    if (mode !== 'render') hideStatus();
    if (!restore) persistModel();
  } catch (e) {
    console.error(e);
    hideStatus();
    toast('Non riesco ad aprire il file: ' + (e.message || e), 6000);
  }
}
function renderModelInfo() {
  $('modelInfo').innerHTML = model ? `<b></b>` : '';
  if (model) $('modelInfo').querySelector('b').textContent = model.name;
  const sel = $('plateSel');
  sel.hidden = !model || model.plates.length < 2;
  if (!sel.hidden) {
    sel.innerHTML = model.plates.map(p => `<option value="${p.id}">${p.name.replace(/</g, '&lt;')}</option>`).join('');
    sel.value = model.plate;
  }
}
$('plateSel').onchange = e => { if (model) openFile(model.name, model.bytes, e.target.value); };

// l'ultimo modello aperto resta nel browser (con colori, pezzi divisi e orientamento)
let persistT;
function persistModel() {
  clearTimeout(persistT);
  persistT = setTimeout(() => {
    if (!model) return;
    const p = model.pm;
    idbSet('model', { name: model.name, bytes: model.bytes, kind: model.kind, plates: model.plates, plate: model.plate, rot: model.rot, pos: p.pos, tri: p.tri, slots: p.slots.map(s => ({ name: s.name, color: s.color })) });
  }, 400);
}

// ---------- avvio ----------
renderFormats();
studio.setSize(outSize().w, outSize().h);
renderViews();
renderEnvs();
applyEnv();
renderSlots();
renderQuality();
setBrush(S.brush);
$('bucketAngle').value = S.angle; $('angleVal').textContent = S.angle + '°';
$('bucketSame').checked = S.sameColor;
setTool('orbit');
(async () => {
  const m = await idbGet('model');
  if (m && m.slots && m.slots.length) openFile(m.name, m.bytes, m.plate, m);
})();
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (e.key === '[') { setBrush(S.brush / 1.25); return; }
  if (e.key === ']') { setBrush(S.brush * 1.25); return; }
  const tk = { v: 'orbit', b: 'brush', f: 'bucket' }[e.key.toLowerCase()];
  if (tk && !e.ctrlKey && !e.metaKey) { setTool(tk); return; }
  const k = Object.keys(DEFAULT_VIEWS)[+e.key - 1];
  if (k) { S.view = k; save(); goView(k); }
});
