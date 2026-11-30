// Cubo della vista (come in Tinkercad e Nomad): gira con la camera; clic su una faccia = vista da quel lato,
// trascinandolo si gira la vista (utile quando l'oggetto riempie l'inquadratura). In CSS 3D: leggero e nitido.
import * as THREE from 'three';

const FACES = [
  // nome, trasformazione CSS della faccia, direzione da cui si guarda (az, el)
  ['Fronte', 'rotateY(0deg)', 0, 8],
  ['Destra', 'rotateY(90deg)', 90, 8],
  ['Retro', 'rotateY(180deg)', 180, 8],
  ['Sinistra', 'rotateY(-90deg)', -90, 8],
  ['Sopra', 'rotateX(90deg) rotateZ(180deg)', null, 88],
  ['Sotto', 'rotateX(-90deg) rotateZ(180deg)', null, null],
];

export class ViewCube {
  /** host: elemento in cui mettere il cubo; studio: la vista; onHome: clic sulla casetta. */
  constructor(host, studio, onHome) {
    this.studio = studio;
    const box = document.createElement('div');
    box.className = 'viewcube';
    box.innerHTML = '<div class="vc-cube"></div><button type="button" class="vc-home" title="Torna all\'inquadratura scelta">⌂</button>';
    host.appendChild(box);
    this.box = box;
    this.cube = box.querySelector('.vc-cube');
    const H = 26; // meta' del lato
    for (const [name, tr, az, el] of FACES) {
      const f = document.createElement('div');
      f.className = 'vc-face' + (el == null ? ' off' : '');
      f.textContent = name;
      f.style.transform = `${tr} translateZ(${H}px)`;
      f.dataset.az = az ?? '';
      f.dataset.el = el ?? '';
      f.title = el == null ? 'Da sotto non si guarda (c’è il piano)' : 'Vista da ' + name.toLowerCase();
      this.cube.appendChild(f);
    }
    box.querySelector('.vc-home').onclick = () => onHome && onHome();
    // clic: vista dalla faccia; trascinamento: gira la vista
    let down = null;
    this.cube.addEventListener('pointerdown', e => {
      down = { x: e.clientX, y: e.clientY, a: studio.camAngles(), moved: false, face: e.target.closest('.vc-face') };
      this.cube.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    this.cube.addEventListener('pointermove', e => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!down.moved && Math.hypot(dx, dy) < 3) return;
      down.moved = true;
      studio.orbitTo(down.a.az - dx * 0.6, down.a.el + dy * 0.6, false);
    });
    this.cube.addEventListener('pointerup', () => {
      const d = down;
      down = null;
      if (!d || d.moved || !d.face || d.face.dataset.el === '') return;
      const cur = studio.camAngles();
      const az = d.face.dataset.az === '' ? cur.az : +d.face.dataset.az;
      studio.orbitTo(az, +d.face.dataset.el);
    });
    // segue la camera
    const F = new THREE.Matrix4().makeScale(1, -1, 1), M = new THREE.Matrix4();
    let last = '';
    const loop = () => {
      const cam = studio.camera;
      cam.updateMatrixWorld();
      // rotazione della camera nel sistema del CSS (Y verso il basso): F * R * F
      M.extractRotation(cam.matrixWorldInverse).premultiply(F).multiply(F);
      const key = M.elements.map(v => v.toFixed(4)).join(',');
      if (key !== last) { last = key; this.cube.style.transform = `translateZ(-60px) matrix3d(${key})`; }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  set hidden(v) { this.box.hidden = v; }
}
