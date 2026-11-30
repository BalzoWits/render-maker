# Render Maker

Render fotorealistici dei modelli per la stampa 3D, da pubblicare su MakerWorld. Tutto nel browser: il file non viene caricato da nessuna parte.

- **Modelli**: STL, OBJ e 3MF. Dai 3MF di Bambu Studio / PrusaSlicer prende i colori dei filamenti, gli estrusori di oggetti e parti, la pittura multicolore (triangolo per triangolo) e i piatti. STL e OBJ si dividono nei pezzi staccati.
- **Colori come in Bambu Studio**: un colore per triangolo. Pennello (sfera attorno al punto, solo facce visibili; tasti [ e ]), secchiello che si ferma sugli spigoli piu' netti dell'angolo scelto (opzione: anche dove cambia colore), + Colore, Dividi in pezzi, annulla/ripeti (Ctrl+Z / Ctrl+Y). Tasti V / B / F per Vista, Pennello, Secchiello. Il pennello segue i triangoli del modello (non li suddivide come Bambu Studio).
- **Ambienti**: fondale bianco, fondale colorato, muro, scrivania, mensola, cemento, all'aperto, solo ombra (PNG trasparente: due passate, con e senza modello, più la sagoma). I fondali girano con la camera (piatto girevole); scrivania, muro, mensola e aperto restano fermi come una stanza, con rotazione limitata davanti al muro. Scrivania e muro sono stanze chiuse con una finestra a sinistra da cui entra il sole; sulla scrivania tazza, portapenne e quaderno a misura reale, sempre fuori dall'ingombro del modello.
- **Più oggetti**: + Modello (o trascina altri file), Duplica, Elimina, Inquadra. In modalità Vista: trascini un oggetto e si sposta appoggiato sul piano; i tre anelli lo ruotano e poi ricade sul piano; fuori dagli oggetti giri la vista. Sulla scrivania si spostano anche tazza, portapenne e quaderno. La scena intera resta salvata nel browser.
- **Spostare e assemblare**: Sposta (frecce X/Y/Z, anche in altezza: l'oggetto sollevato resta dov'è) o Ruota (anelli); Shift/Ctrl + clic per più oggetti, che si muovono insieme; Appoggia (D) fa scendere sul piano o sull'oggetto sotto; Separa divide un oggetto nei pezzi staccati; Unisci; Allinea come Tinkercad (sinistra/centro/destra, dietro/centro/davanti, basso/centro/alto); tasti M, R, D, Canc.
- **Appendi al muro** (Muro, Mensola, Scrivania): la faccia del piatto di stampa va contro il muro, l'oggetto scorre sul muro; il muro resta fermo (Rimetti a posto lo ricalcola).
- **Materiale per colore**: Plastica, Plastica lucida (silk), Trasparente (PETG/resina, tinta che cresce con lo spessore), Metallizzato; Finitura da lucida/limpida/specchio a satinata/smerigliata/spazzolata. Anteprima approssimata, render del sito e Blender veri.
- **Progetti**: tanti progetti nel browser (salvataggio automatico, miniatura), accesso con Google per averli online (Firebase di Pianta/Officina, users/<uid>/rendermaker: meta, data, blobs = modelli compressi a pezzi da 4 MB, uno per contenuto SHA-256), esporta/importa file .rmk (ZIP: progetto.json + modelli).
- **Passo indietro / avanti** (Ctrl+Z / Ctrl+Y) per tutta la scena; **cubo della vista** (clic sulle facce, trascinamento, casetta); Alt + trascinamento gira la vista anche sopra un oggetto; Trasparenza regolabile per il materiale Trasparente.
- **Ruota dei colori** con luminosità e codice HEX (la stessa di Pianta), più la tavolozza.
- **Esporta per Blender**: ZIP con scena.glb, scena.json (camera, luci ad area e sole convertiti, impostazioni), cielo.png, setup_blender.py e un .bat che crea scena.blend (Cycles, GPU se c'è, denoise, gestione colore, shadow catcher per "solo ombra") e lo apre: in Blender basta F12. Provato con Blender 4.0.
- **Lampade**: su un oggetto "È una lampada", i colori con 💡 sono il diffusore, lampadina con altezza, potenza e temperatura (K); ambiente Giorno/Sera. Sul sito il diffusore emette luce (approssimazione); in Blender è PLA traslucido vero (trasmissione satinata + volume che diffonde, densità dal rapporto volume/superficie: funziona sia coi gusci sia coi modelli pieni "a vaso").
- **Realismo in Blender**: profondità di campo sull'oggetto scelto (Sfocatura sfondo), PLA con micro-rilievo/traslucenza/spigoli smussati, legno-intonaco-cemento-pietra con rilievo dalla texture, cielo HDRI di Poly Haven (CC0) scaricato al primo uso nella cartella hdri (senza rete resta cielo.png).
- **Frecce della camera** in basso a sinistra (e frecce della tastiera, + e −).
- **Inquadrature**: Fronte, ¾, Lato, Alto, Dettaglio (tasti 1-5); si spostano col mouse e "Aggiorna inquadratura" le tiene.
- **Formato**: 1:1, 4:3, 3:4, 16:9, 9:16 o libero, lato lungo fino a 4096 px.
- **Render**: path tracing su WebGPU con pulizia del rumore (lo stesso motore di Pianta); ripiego su WebGL. "Tutte le inquadrature" salva uno ZIP.

Le normali morbide si calcolano in millimetri: `toCreasedNormals` di three unisce i vertici arrotondando a 0,01 unità, in metri farebbe gradini di 1 cm.

Librerie (in `lib`, copiate da Pianta): [three.js](https://threejs.org), [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer), [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh), [oidn-webgpu](https://github.com/pissang/oidn-webgpu) con i pesi di [Open Image Denoise](https://github.com/RenderKit/oidn-weights) (Apache 2.0), [fflate](https://github.com/101arrowz/fflate) (MIT, da three). Licenze in `lib/licenses` e `lib/oidn`.

Pubblicazione: `powershell -File publish.ps1 "messaggio"` (API Git di GitHub via `gh`, per il blocco SSL di `git push`).
