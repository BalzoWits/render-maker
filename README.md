# Render Maker

Render fotorealistici dei modelli per la stampa 3D, da pubblicare su MakerWorld. Tutto nel browser: il file non viene caricato da nessuna parte.

- **Modelli**: STL, OBJ e 3MF. Dai 3MF di Bambu Studio / PrusaSlicer prende i colori dei filamenti, gli estrusori di oggetti e parti, la pittura multicolore (triangolo per triangolo) e i piatti. STL e OBJ si dividono nei pezzi staccati.
- **Colori**: un colore per filamento o per pezzo, si cambia dalla lista o cliccando il modello; "Dividi in pezzi" separa un colore nei suoi pezzi.
- **Ambienti**: fondale bianco, fondale colorato, muro, scrivania, mensola, cemento, all'aperto, solo ombra (PNG trasparente: due passate, con e senza modello, più la sagoma). L'ambiente gira con la camera, come un piatto girevole davanti al fondale.
- **Inquadrature**: Fronte, ¾, Lato, Alto, Dettaglio (tasti 1-5); si spostano col mouse e "Aggiorna inquadratura" le tiene.
- **Formato**: 1:1, 4:3, 3:4, 16:9, 9:16 o libero, lato lungo fino a 4096 px.
- **Render**: path tracing su WebGPU con pulizia del rumore (lo stesso motore di Pianta); ripiego su WebGL. "Tutte le inquadrature" salva uno ZIP.

Le normali morbide si calcolano in millimetri: `toCreasedNormals` di three unisce i vertici arrotondando a 0,01 unità, in metri farebbe gradini di 1 cm.

Librerie (in `lib`, copiate da Pianta): [three.js](https://threejs.org), [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer), [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh), [oidn-webgpu](https://github.com/pissang/oidn-webgpu) con i pesi di [Open Image Denoise](https://github.com/RenderKit/oidn-weights) (Apache 2.0), [fflate](https://github.com/101arrowz/fflate) (MIT, da three). Licenze in `lib/licenses` e `lib/oidn`.

Pubblicazione: `powershell -File publish.ps1 "messaggio"` (API Git di GitHub via `gh`, per il blocco SSL di `git push`).
