// Render Maker: pannelli, apertura dei file, render e salvataggio delle immagini.
import { zipSync } from 'three/addons/libs/fflate.module.js';
import { Studio, DEFAULT_VIEWS } from './view.js?v=mx3e43dq';
import * as THREE from 'three';
import { ENVS, ENV_THUMBS, PROP_NAMES, WALL_ENVS } from './envs.js?v=mx3e43dq';
import { loadModel } from './loaders.js?v=mx3e43dq';
import { ColorWheel } from './colorwheel.js?v=mx3e43dq';
import { exportBlender } from './blender.js?v=mx3e43dq';
import { PaintModel } from './paint.js?v=mx3e43dq';
import { idbGet, idbSet, lsGet, lsSet } from './store.js?v=mx3e43dq';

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
let openMode = 'open'; // 'add': il prossimo file scelto si aggiunge alla scena
let selSlot = 0;
let mode = 'preview';
let moved = false;  // vista spostata rispetto all'inquadratura scelta
let busy = null;    // { cancel } durante il salvataggio di tutte le inquadrature

const studio = new Studio($('frame'));
window.renderMaker = { studio }; // per le prove automatiche e la console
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
const baseName = () => (studio.items.length ? studio.items[0].name : 'render').replace(/[^\w\-]+/g, '_');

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
  if (studio.items.length && !moved) goView(S.view);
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
  $('viewUpdate').disabled = !moved || !studio.items.length;
  $('viewReset').disabled = !S.views[S.view] && !moved;
  $('viewNote').innerHTML = moved
    ? `Vista spostata: <b>Aggiorna inquadratura</b> la tiene come «${DEFAULT_VIEWS[S.view].name}».`
    : 'Sposta la vista col mouse (rotella: zoom, tasto destro: sposta) e premi <i>Aggiorna</i> per tenerla.';
}
function goView(k) {
  if (!studio.items.length) return;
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
    b.onclick = () => { S.env = k; save(); renderEnvs(); applyEnv(); renderItems(); };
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
const pm = () => { const it = studio.selItem(); return it ? it.pm : null; };
function renderSlots() {
  const box = $('slots');
  box.innerHTML = '';
  $('slotTools').hidden = $('paintTools').hidden = $('wheel').hidden = $('matBox').hidden = !pm();
  if (!pm()) { box.innerHTML = '<p class="note">' + (studio.items.length ? 'Scegli un oggetto per vederne i colori.' : 'Nessun modello aperto.') + '</p>'; return; }
  const counts = pm().counts();
  if (selSlot >= pm().slots.length) selSlot = 0;
  pm().slots.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'slot' + (i === selSlot ? ' on' : '');
    row.innerHTML = `<span class="chip" style="background:${s.color}"></span><span class="nm"></span><span class="ct">${counts[i].toLocaleString('it-IT')} △</span>` +
      (pm().slots.length > 1 ? `<button type="button" class="del" title="Togli questo colore (i suoi triangoli passano al primo colore della lista)">×</button>` : '');
    row.querySelector('.nm').textContent = s.name;
    if (s.mat && s.mat !== 'plastic') { const b = document.createElement('span'); b.className = 'mt'; b.textContent = MAT_SHORT[s.mat]; row.insertBefore(b, row.querySelector('.ct')); }
    // lampada: questo colore fa da diffusore?
    const it = studio.selItem();
    if (it.lamp.on) {
      const dif = document.createElement('button');
      dif.type = 'button';
      dif.className = 'dif' + (it.lamp.diffuser.includes(i) ? ' on' : '');
      dif.textContent = '💡';
      dif.title = 'Diffusore: questo colore si illumina (plastica traslucida)';
      dif.onclick = e => {
        e.stopPropagation();
        const d = it.lamp.diffuser.includes(i) ? it.lamp.diffuser.filter(x => x !== i) : [...it.lamp.diffuser, i];
        studio.setLamp(it, { diffuser: d });
        renderSlots(); persistScene();
      };
      row.insertBefore(dif, row.querySelector('.ct'));
    }
    const del = row.querySelector('.del');
    if (del) del.onclick = e => {
      e.stopPropagation();
      pm().removeSlot(i, i === 0 ? 1 : 0);
      if (selSlot >= i && selSlot > 0) selSlot--;
      afterPaint();
    };
    row.onclick = () => { selectSlot(i); studio.flash(i); };
    box.appendChild(row);
  });
  $('slotAdd').disabled = !pm().canAddSlot();
  wheel.set(pm().slots[selSlot].color);
  renderMat();
  updateUndo();
}
function selectSlot(i) {
  selSlot = i;
  [...$('slots').children].forEach((r, k) => r.classList.toggle('on', k === i));
  const r = $('slots').children[i];
  if (r) r.scrollIntoView({ block: 'nearest' });
  if (pm()) { wheel.set(pm().slots[i].color); renderMat(); }
}
function setSlotColor(i, c) {
  studio.setColor(i, c);
  renderSlots(); persistScene();
}
// materiale del colore scelto: plastica, silk, trasparente, metallizzato + finitura
const MAT_SHORT = { silk: 'silk', clear: 'trasparente', metal: 'metallo' };
const FIN_WORDS = { plastic: ['lucida', 'satinata', 'opaca'], silk: ['lucidissima', 'lucida', 'satinata'], clear: ['limpida', 'satinata', 'smerigliata'], metal: ['specchio', 'lucida', 'spazzolata'] };
function finLabel(mat, f) { const w = FIN_WORDS[mat] || FIN_WORDS.plastic; return w[f < 0.34 ? 0 : f < 0.67 ? 1 : 2]; }
function renderMat() {
  const s = pm() && pm().slots[selSlot];
  if (!s) return;
  const mat = s.mat || 'plastic', f = s.finish ?? 0.5;
  $('slotMat').value = mat;
  $('slotFin').value = Math.round(f * 100);
  $('finVal').textContent = finLabel(mat, f);
}
$('slotMat').onchange = e => {
  if (!pm()) return;
  studio.setSlotMat(selSlot, e.target.value, null);
  renderSlots(); persistScene();
  if (e.target.value === 'clear') toast('Trasparente: nel render del sito conviene la qualità Buona o Alta', 4000);
};
let finT;
$('slotFin').oninput = e => {
  if (!pm()) return;
  const f = +e.target.value / 100;
  studio.setSlotMat(selSlot, null, f);
  $('finVal').textContent = finLabel(pm().slots[selSlot].mat || 'plastic', f);
  clearTimeout(finT); finT = setTimeout(persistScene, 400);
};

// ruota dei colori: cambia il colore scelto nella lista (dal vivo mentre si trascina)
const wheel = new ColorWheel($('wheel'), {
  onInput: c => {
    if (!pm()) return;
    studio.setColor(selSlot, c);
    const chip = $('slots').children[selSlot] && $('slots').children[selSlot].querySelector('.chip');
    if (chip) chip.style.background = c;
  },
  onChange: () => persistScene(),
  onError: msg => toast(msg),
});
/** Dopo ogni modifica dei triangoli: anteprima, render, lista, memoria locale. */
function afterPaint() {
  studio.colorsChanged();
  renderSlots();
  persistScene();
}
$('palette').innerHTML = PALETTE.map(([c, n]) => `<button type="button" style="background:${c}" title="${n}" data-c="${c}"></button>`).join('');
$('palette').onclick = e => { const c = e.target.dataset.c; if (c && pm()) setSlotColor(selSlot, c); };
$('slotAdd').onclick = () => {
  if (!pm()) return;
  const i = pm().addSlot(PALETTE[(pm().slots.length + 3) % PALETTE.length][0]);
  if (i < 0) return;
  selSlot = i;
  renderSlots(); persistScene();
  if (S.tool === 'orbit') setTool('brush');
  toast('Colore aggiunto: dipingilo col pennello o col secchiello');
};
$('slotSplit').onclick = () => {
  if (!pm()) return;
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
  $('btnUndo').disabled = !pm() || !pm().undoStack.length;
  $('btnRedo').disabled = !pm() || !pm().redoStack.length;
}
function undo() { if (pm() && pm().undo()) afterPaint(); }
function redo() { if (pm() && pm().redo()) afterPaint(); }
$('btnUndo').onclick = undo;
$('btnRedo').onclick = redo;

// ---------- oggetti: elenco, aggiungi, duplica, elimina, ruota ----------
const hasItems = () => studio.items.length > 0;
function renderItems() {
  const box = $('items');
  box.innerHTML = '';
  const sel = studio.selected;
  studio.items.forEach(it => {
    const row = document.createElement('div');
    row.className = 'slot item' + (studio.isSelected(it) ? ' on' : '');
    const [x, y, z] = studio.sizeMm(it);
    row.innerHTML = `<span class="ico">${it.hang ? '▣' : '◆'}</span><span class="nm"></span><span class="ct">${Math.round(x)}×${Math.round(y)}×${Math.round(z)} mm</span>`;
    row.querySelector('.nm').textContent = it.name;
    row.title = 'Clic: scegli. Shift o Ctrl + clic: aggiungi o togli dalla selezione';
    row.onclick = e => studio.select(it, e.shiftKey || e.ctrlKey || e.metaKey);
    box.appendChild(row);
  });
  if (S.env === 'scrivania') {
    for (const [k, n] of Object.entries(PROP_NAMES)) {
      const row = document.createElement('div');
      row.className = 'slot item prop' + (sel && sel.prop === k ? ' on' : '');
      row.innerHTML = `<span class="ico">▫</span><span class="nm">${n}</span><span class="ct">scrivania</span>`;
      row.onclick = () => studio.select({ prop: k });
      box.appendChild(row);
    }
  }
  if (!box.children.length) box.innerHTML = '<p class="note">Nessun oggetto: apri o trascina un modello.</p>';
  $('campad').hidden = !hasItems();
  const it = studio.selItem(), n = studio.selection.length;
  for (const id of ['itemDup', 'itemDel', 'itemFrame', 'itemDrop']) $(id).disabled = !n;
  document.querySelectorAll('[data-rot]').forEach(b => { b.disabled = !n; });
  $('itemSplit').disabled = n !== 1;
  $('itemMerge').disabled = n < 2;
  $('alignBox').hidden = n < 2;
  const wallEnv = WALL_ENVS.includes(S.env);
  $('hangRow').hidden = !wallEnv || !n;
  $('itemHang').checked = n > 0 && studio.selection.every(x => x.hang);
  document.querySelectorAll('#gizmoSeg button').forEach(b => b.classList.toggle('on', b.dataset.g === studio.gizmoMode));
  $('propsReset').hidden = !wallEnv;
  $('propsReset').textContent = S.env === 'scrivania' ? 'Rimetti a posto muro e oggetti della scrivania' : 'Rimetti il muro dietro agli oggetti';
  $('itemNote').textContent = sel && sel.prop
    ? 'Trascinalo per spostarlo; con Ruota lo giri su se stesso.'
    : n > 1 ? `${n} oggetti scelti: si spostano e ruotano insieme. Shift/Ctrl + clic per aggiungerne o toglierne.`
      : it ? (it.hang && wallEnv ? 'Appeso: trascinalo per farlo scorrere sul muro.' : 'Trascinalo sul piano; con le frecce anche in altezza. Shift/Ctrl + clic: più oggetti. Fuori dagli oggetti: giri la vista.')
        : 'Clic su un oggetto per sceglierlo, trascinalo per spostarlo. Fuori dagli oggetti: giri la vista.';
}
studio.onSelect = () => { selSlot = 0; renderItems(); renderSlots(); renderModelInfo(); renderLamp(); };

// lampada dell'oggetto scelto
function renderLamp() {
  const it = studio.selItem();
  $('lampBox').hidden = !it;
  if (!it) return;
  const L = it.lamp;
  $('lampOn').checked = L.on;
  $('lampRows').hidden = !L.on;
  $('lampH').value = Math.round(L.h * 100); $('lampHVal').textContent = Math.round(L.h * 100) + '%';
  $('lampPow').value = L.power; $('lampPowVal').textContent = L.power.toFixed(2).replace(/0$/, '') + '×';
  $('lampTemp').value = L.temp; $('lampTempVal').textContent = L.temp + ' K';
}
$('lampOn').onchange = e => {
  const it = studio.selItem();
  if (!it) return;
  const on = e.target.checked;
  const ch = { on };
  // prima volta: diffusore = il colore piu' chiaro (di solito il corpo bianco)
  if (on && !it.lamp.diffuser.length) {
    const lum = c => { const n = parseInt(c.slice(1), 16); return 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255); };
    let best = 0;
    it.pm.slots.forEach((s, i) => { if (lum(s.color) > lum(it.pm.slots[best].color)) best = i; });
    ch.diffuser = [best];
  }
  studio.setLamp(it, ch);
  renderLamp(); renderSlots(); persistScene();
  if (on && !S.night) toast('Lampada accesa: prova l’ambiente «Sera» per vederla risaltare', 4000);
};
let lampT;
const lampInput = (id, key, f) => { $(id).oninput = e => { const it = studio.selItem(); if (!it) return; studio.setLamp(it, { [key]: f(+e.target.value) }); renderLamp(); clearTimeout(lampT); lampT = setTimeout(persistScene, 400); }; };
lampInput('lampH', 'h', v => v / 100);
lampInput('lampPow', 'power', v => v);
lampInput('lampTemp', 'temp', v => v);

// giorno / sera
function renderNight() { document.querySelectorAll('#nightSeg button').forEach(b => b.classList.toggle('on', +b.dataset.night === (S.night ? 1 : 0))); }
document.querySelectorAll('#nightSeg button').forEach(b => b.onclick = () => { S.night = b.dataset.night === '1'; save(); renderNight(); studio.setNight(S.night); });
$('dofSel').value = String(S.dof ?? 8);
$('dofSel').onchange = e => { S.dof = +e.target.value; save(); };
studio.onItemsChanged = () => { renderItems(); persistScene(); };
document.querySelectorAll('[data-rot]').forEach(b => b.onclick = () => studio.rotate90(+b.dataset.rot));
$('itemAdd').onclick = () => { openMode = 'add'; $('fileModel').click(); };
$('itemDup').onclick = () => {
  const sel = [...studio.selection];
  if (!sel.length) return;
  const copies = sel.map(it => {
    const pm = new PaintModel(it.pm.pos, it.pm.tri.slice(), it.pm.slots.map(s => ({ ...s })));
    return studio.addItem({ name: it.name, pm, meta: { ...it.meta }, lamp: JSON.parse(JSON.stringify(it.lamp)), q: it.mesh.quaternion.toArray(), hang: it.hang, rest: it.rest, y: it.rest ? null : it.mesh.position.y }, false);
  });
  studio.sceneChanged();
  studio.select(copies[0]);
  for (const c of copies.slice(1)) studio.select(c, true);
  if (!moved) goView(S.view);
  persistScene();
};
function deleteSelection() {
  const sel = [...studio.selection];
  if (!sel.length) return;
  for (const it of sel) studio.removeItem(it, false);
  studio.sceneChanged();
  if (!hasItems()) { $('empty').hidden = false; if (mode === 'render') setMode('preview'); }
  else if (!moved) goView(S.view);
  renderItems(); renderSlots(); renderModelInfo(); persistScene();
}
$('itemDel').onclick = deleteSelection;
$('itemFrame').onclick = () => { if (studio.selection.length) { applying = true; studio.applyView(viewDef(S.view), studio.selection); requestAnimationFrame(() => { applying = false; }); moved = true; renderViews(); } };
$('propsReset').onclick = () => { studio.resetProps(); renderItems(); toast(S.env === 'scrivania' ? 'Muro e oggetti della scrivania rimessi attorno agli oggetti' : 'Muro rimesso dietro agli oggetti'); };
// sposta / ruota, appoggia, separa, unisci, allinea, appendi
function setGizmo(m) { studio.setGizmoMode(m); renderItems(); }
document.querySelectorAll('#gizmoSeg button').forEach(b => b.onclick = () => setGizmo(b.dataset.g));
$('itemDrop').onclick = () => studio.dropSelection();
$('itemSplit').onclick = () => {
  const it = studio.selItem();
  if (!it) return;
  const parts = studio.splitItem(it, PaintModel);
  if (!parts.length) { toast('È un pezzo unico: non c’è niente da separare'); return; }
  renderModelInfo(); persistScene();
  toast(`Separato in ${parts.length} oggetti: ora puoi spostarli uno per uno`);
};
$('itemMerge').onclick = () => {
  if (studio.selection.length < 2) return;
  studio.mergeSelection(PaintModel);
  renderModelInfo(); persistScene();
  toast('Oggetti uniti in uno solo');
};
document.querySelectorAll('[data-al]').forEach(b => b.onclick = () => { const [ax, w] = b.dataset.al.split(','); studio.align(ax, w); });
$('itemHang').onchange = e => { studio.setHang(e.target.checked); if (!moved) goView(S.view); };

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
  if (m === 'render' && !studio.items.length) { toast('Apri prima un modello'); return; }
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
  if (!studio.items.length) { toast('Apri prima un modello'); return; }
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
  if (!studio.items.length) { toast('Apri prima un modello'); return; }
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
// frecce della camera: tenendo premuto il movimento continua
for (const b of document.querySelectorAll('#campad button')) {
  let timer = null;
  const step = () => {
    if (b.dataset.z) studio.nudge(0, 0, +b.dataset.z);
    else { const [x, y] = b.dataset.n.split(',').map(Number); studio.nudge(x * 0.02, y * 0.02); }
  };
  const stop = () => { clearInterval(timer); timer = null; };
  b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); step(); stop(); timer = setInterval(step, 40); });
  b.addEventListener('pointerup', stop);
  b.addEventListener('pointercancel', stop);
  b.addEventListener('lostpointercapture', stop);
}

// esportazione per Blender (Cycles): campioni piu' alti di quelli del sito, Blender e' piu' veloce
const BLENDER_SAMPLES = { draft: 128, good: 256, high: 1024 };
$('btnBlender').onclick = async () => {
  if (!studio.items.length) { toast('Apri prima un modello'); return; }
  if (busy) return;
  busy = { cancel: false };
  lockUi(true);
  showStatus('Preparo il pacchetto per Blender…', null);
  try {
    const o = outSize();
    const zip = await exportBlender(studio, { name: baseName(), samples: BLENDER_SAMPLES[S.quality], exposure: studio.envObj.exposure * studio.userExposure, width: o.w, height: o.h, fstop: S.dof ?? 8 });
    download(zip, `${baseName()}-blender.zip`, 'application/zip');
    toast('Pacchetto per Blender scaricato: estrai lo ZIP e apri "Crea scena Blender.bat"', 5000);
  } catch (e) { console.error(e); toast('Errore: ' + (e.message || e), 5000); }
  finally { busy = null; lockUi(false); if (mode !== 'render') hideStatus(); }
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
$('btnOpen').onclick = $('btnOpen2').onclick = () => { openMode = 'open'; $('fileModel').click(); };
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
  // trascinati: si aggiungono alla scena (tutti i file rilasciati)
  for (const f of e.dataTransfer.files) await openFile(f.name, await f.arrayBuffer(), { add: studio.items.length > 0 });
});

/**
 * Apre un file. opts.add: si aggiunge alla scena (se no la sostituisce); opts.replace: oggetto da sostituire
 * nella stessa posizione (cambio di piatto); opts.plate: piatto del 3MF.
 */
async function openFile(name, bytes, opts = {}) {
  if (busy) return;
  const add = opts.add || openMode === 'add';
  openMode = 'open';
  showStatus('Lettura di ' + name + '…', null);
  await new Promise(r => setTimeout(r, 30));
  try {
    const r = await loadModel(name, bytes.slice(0), { plate: opts.plate });
    const pm = PaintModel.fromSlots(r.slots);
    // i file dei progetti con piu' piatti si tengono, per cambiare piatto
    const meta = { kind: r.kind, plates: r.plates || [], plate: r.plate, bytes: r.plates && r.plates.length > 1 ? bytes : null, file: name };
    let pose = null;
    if (opts.replace) { pose = studio.itemPose(opts.replace); studio.removeItem(opts.replace); }
    else if (!add) { studio.clearItems(); studio.setProps(null); }
    const it = studio.addItem({ name: name.replace(/\.[^.]+$/, ''), pm, meta, q: pose && pose.q, p: pose && pose.p });
    studio.select(it);
    $('empty').hidden = true;
    moved = false;
    goView(S.view);
    if (mode !== 'render') hideStatus();
    renderItems(); renderSlots(); renderModelInfo();
    persistScene();
  } catch (e) {
    console.error(e);
    hideStatus();
    toast('Non riesco ad aprire il file: ' + (e.message || e), 6000);
  }
}
function renderModelInfo() {
  const it = studio.selItem();
  const n = studio.items.length;
  $('modelInfo').innerHTML = n ? `<b></b>${n > 1 ? ` <span>· ${n} oggetti</span>` : ''}` : '';
  if (n) $('modelInfo').querySelector('b').textContent = it ? it.name : studio.items[0].name;
  const sel = $('plateSel');
  sel.hidden = !it || !it.meta.plates || it.meta.plates.length < 2 || !it.meta.bytes;
  if (!sel.hidden) {
    sel.innerHTML = it.meta.plates.map(p => `<option value="${p.id}">${p.name.replace(/</g, '&lt;')}</option>`).join('');
    sel.value = it.meta.plate;
  }
}
$('plateSel').onchange = e => { const it = studio.selItem(); if (it) openFile(it.meta.file, it.meta.bytes, { plate: e.target.value, replace: it }); };

// la scena resta nel browser: oggetti con colori, posizioni e rotazioni, oggetti da ufficio
let persistT;
function persistScene() {
  clearTimeout(persistT);
  persistT = setTimeout(() => {
    idbSet('scene', {
      items: studio.items.map(it => ({ name: it.name, meta: it.meta, pos: it.pm.pos, tri: it.pm.tri, slots: it.pm.slots.map(s => ({ ...s })), lamp: it.lamp, ...studio.itemPose(it) })),
      props: studio.props,
      walls: studio.walls,
    });
  }, 400);
}
async function restoreScene() {
  let sc = await idbGet('scene');
  if (!sc) {
    // salvataggio della versione con un oggetto solo
    const m = await idbGet('model');
    if (m && m.slots && m.slots.length) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(m.rot || [0, 0, 0]).map(a => a * Math.PI / 2), 'XYZ')).toArray();
      const pm = m.tri ? new PaintModel(m.pos, m.tri, m.slots) : PaintModel.fromSlots(m.slots);
      sc = { items: [{ name: m.name.replace(/\.[^.]+$/, ''), meta: { kind: m.kind, plates: m.plates || [], plate: m.plate, bytes: m.bytes, file: m.name }, pos: pm.pos, tri: pm.tri, slots: pm.slots, q, p: [0, 0] }], props: null };
    }
  }
  if (!sc || !sc.items || !sc.items.length) return;
  studio.setProps(sc.props);
  studio.setWalls(sc.walls);
  for (const s of sc.items) studio.addItem({ name: s.name, pm: new PaintModel(s.pos, s.tri, s.slots), meta: s.meta || {}, lamp: s.lamp, q: s.q, p: s.p, y: s.y, rest: s.rest, hang: s.hang }, false);
  studio.sceneChanged();
  studio.select(studio.items[0]);
  $('empty').hidden = true;
  moved = false;
  goView(S.view);
  renderItems(); renderSlots(); renderModelInfo();
}

// ---------- avvio ----------
renderFormats();
studio.setSize(outSize().w, outSize().h);
renderViews();
renderEnvs();
studio.night = !!S.night;
renderNight();
applyEnv();
renderItems();
renderLamp();
renderSlots();
renderQuality();
setBrush(S.brush);
$('bucketAngle').value = S.angle; $('angleVal').textContent = S.angle + '°';
$('bucketSame').checked = S.sameColor;
setTool('orbit');
(async () => {
  await restoreScene();
})();
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  if (arrow && studio.items.length) { e.preventDefault(); studio.nudge(arrow[0] * 0.03, arrow[1] * 0.03); return; }
  if ((e.key === '+' || e.key === '-') && studio.items.length) { studio.nudge(0, 0, e.key === '+' ? 0.94 : 1.064); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && studio.selection.length) { e.preventDefault(); deleteSelection(); return; }
  if (!e.ctrlKey && !e.metaKey && studio.selection.length) {
    const k = e.key.toLowerCase();
    if (k === 'm') { setGizmo('translate'); return; }
    if (k === 'r') { setGizmo('rotate'); return; }
    if (k === 'd') { studio.dropSelection(); return; }
  }
  if (e.key === '[') { setBrush(S.brush / 1.25); return; }
  if (e.key === ']') { setBrush(S.brush * 1.25); return; }
  const tk = { v: 'orbit', b: 'brush', f: 'bucket' }[e.key.toLowerCase()];
  if (tk && !e.ctrlKey && !e.metaKey) { setTool(tk); return; }
  const k = Object.keys(DEFAULT_VIEWS)[+e.key - 1];
  if (k) { S.view = k; save(); goView(k); }
});
