# Render Maker -> Blender: prepara la scena pronta per il render con Cycles.
# Si usa in due modi:
#   1) doppio clic su "Crea scena Blender.bat" (crea scena.blend in background e lo apre)
#   2) in Blender: Scripting > Apri questo file > Esegui (Alt+P), con i file del pacchetto nella stessa cartella
# Legge scena.glb (oggetti e ambiente), scena.json (camera, luci, lampade, impostazioni) e cielo.png.
# In piu' rispetto al sito: materiali veri (PLA, plastica traslucida delle lampade, legno e intonaco con rilievo),
# profondita' di campo, cielo HDRI di Poly Haven (CC0) scaricato al primo uso.
import bpy
import json
import math
import os
import urllib.request
from mathutils import Vector


def cartella():
    """Cartella del pacchetto: quella dello script (anche se aperto nell'editor di testo di Blender)."""
    try:
        d = os.path.dirname(os.path.abspath(__file__))
        if os.path.exists(os.path.join(d, 'scena.json')):
            return d
    except NameError:
        pass
    for t in bpy.data.texts:
        if t.filepath and os.path.exists(os.path.join(os.path.dirname(bpy.path.abspath(t.filepath)), 'scena.json')):
            return os.path.dirname(bpy.path.abspath(t.filepath))
    raise RuntimeError('Non trovo scena.json: lo script deve stare nella cartella del pacchetto Render Maker')


def v3(p):
    """Da three.js (Y in alto) a Blender (Z in alto)."""
    return Vector((p[0], -p[2], p[1]))


def punta(obj, bersaglio):
    """Orienta un oggetto (camera o luce, che guardano lungo -Z) verso un punto."""
    d = bersaglio - obj.location
    obj.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def ingresso(node, *nomi):
    """Primo ingresso che esiste fra i nomi dati (i nomi cambiano fra Blender 3 e 4)."""
    for n in nomi:
        if n in node.inputs:
            return node.inputs[n]
    return None


def imposta(node, valore, *nomi):
    i = ingresso(node, *nomi)
    if i is not None:
        i.default_value = valore


def principled(mat):
    for n in mat.node_tree.nodes:
        if n.type == 'BSDF_PRINCIPLED':
            return n
    return None


def uscita(mat):
    for n in mat.node_tree.nodes:
        if n.type == 'OUTPUT_MATERIAL':
            return n
    return None


# ---------- materiali ----------
def rilievo(mat, bsdf, forza, distanza, immagine=True, bevel=0.0, rumore=0.0):
    """Rilievo dalla texture (chiaro = in alto) e/o micro-rilievo a rumore, piu' spigoli smussati (bevel)."""
    nt = mat.node_tree
    normale = None
    if bevel > 0:
        bv = nt.nodes.new('ShaderNodeBevel')
        bv.inputs['Radius'].default_value = bevel
        bv.samples = 8
        bv.location = (bsdf.location.x - 600, bsdf.location.y - 400)
        normale = bv.outputs['Normal']
    altezza = None
    if immagine:
        tex = next((n for n in nt.nodes if n.type == 'TEX_IMAGE'), None)
        if tex is not None:
            bw = nt.nodes.new('ShaderNodeRGBToBW')
            bw.location = (tex.location.x + 250, tex.location.y - 250)
            nt.links.new(tex.outputs['Color'], bw.inputs['Color'])
            altezza = bw.outputs['Val']
            # anche la ruvidita' varia un po' con la texture (venature piu' lucide o opache)
            mr = nt.nodes.new('ShaderNodeMapRange')
            mr.location = (bw.location.x + 200, bw.location.y - 150)
            r = ingresso(bsdf, 'Roughness').default_value
            mr.inputs['To Min'].default_value = max(0.05, r - 0.12)
            mr.inputs['To Max'].default_value = min(1.0, r + 0.08)
            nt.links.new(bw.outputs['Val'], mr.inputs['Value'])
            nt.links.new(mr.outputs['Result'], ingresso(bsdf, 'Roughness'))
    if rumore > 0:
        nz = nt.nodes.new('ShaderNodeTexNoise')
        nz.inputs['Scale'].default_value = rumore
        nz.inputs['Detail'].default_value = 6
        nz.location = (bsdf.location.x - 800, bsdf.location.y - 600)
        co = nt.nodes.new('ShaderNodeTexCoord')
        co.location = (nz.location.x - 200, nz.location.y)
        nt.links.new(co.outputs['Object'], nz.inputs['Vector'])
        altezza = nz.outputs['Fac'] if altezza is None else altezza
    if altezza is None and normale is None:
        return
    bump = nt.nodes.new('ShaderNodeBump')
    bump.location = (bsdf.location.x - 250, bsdf.location.y - 400)
    bump.inputs['Strength'].default_value = forza
    bump.inputs['Distance'].default_value = distanza
    if altezza is not None:
        nt.links.new(altezza, bump.inputs['Height'])
    if normale is not None:
        nt.links.new(normale, bump.inputs['Normal'])
    nt.links.new(bump.outputs['Normal'], ingresso(bsdf, 'Normal'))


def pla(mat, finitura=0.5):
    """PLA stampato: satinato, un filo di traslucenza, micro-rilievo e spigoli appena smussati."""
    b = principled(mat)
    if b is None:
        return
    imposta(b, 0.25 + 0.35 * finitura, 'Roughness')
    imposta(b, 0.12, 'Subsurface Weight', 'Subsurface')
    imposta(b, (1.0, 0.9, 0.8), 'Subsurface Radius')
    imposta(b, 0.0015, 'Subsurface Scale')
    rilievo(mat, b, 0.12, 0.00004, immagine=False, bevel=0.0004, rumore=4000)


def silk(mat, finitura):
    """PLA silk: plastica molto lucida e perlacea (vernice trasparente sopra, un filo di riflesso metallico)."""
    b = principled(mat)
    if b is None:
        return
    imposta(b, 0.06 + 0.3 * finitura, 'Roughness')
    imposta(b, 0.15, 'Metallic')
    imposta(b, 1.0, 'Coat Weight', 'Clearcoat')
    imposta(b, 0.03 + 0.2 * finitura, 'Coat Roughness', 'Clearcoat Roughness')
    imposta(b, 0.4, 'Sheen Weight', 'Sheen')
    rilievo(mat, b, 0.06, 0.00004, immagine=False, bevel=0.0004, rumore=4000)


def vetro(mat, finitura, trasparenza=0.85):
    """
    Plastica trasparente (PETG/resina): trasmissione (quanto e' trasparente), rugosita' dalla finitura,
    tinta che cresce con lo spessore.
    """
    b = principled(mat)
    out = uscita(mat)
    if b is None or out is None:
        return
    colore = tuple(ingresso(b, 'Base Color').default_value)
    # molto trasparente: in superficie quasi bianco (la tinta la da' lo spessore); poco: il colore pieno
    imposta(b, tuple(c + (0.55 + 0.45 * c - c) * trasparenza for c in colore[:3]) + (1.0,), 'Base Color')
    imposta(b, trasparenza, 'Transmission Weight', 'Transmission')
    imposta(b, 0.02 + 0.45 * finitura, 'Roughness')
    imposta(b, 1.5, 'IOR')
    imposta(b, 0.0, 'Subsurface Weight', 'Subsurface')
    nt = mat.node_tree
    ab = nt.nodes.new('ShaderNodeVolumeAbsorption')
    ab.location = (b.location.x, b.location.y - 600)
    ab.inputs['Color'].default_value = colore
    ab.inputs['Density'].default_value = 40.0
    nt.links.new(ab.outputs['Volume'], out.inputs['Volume'])


def metallo(mat, finitura):
    """Metallizzato: metallo del colore scelto, da lucido a specchio a spazzolato."""
    b = principled(mat)
    if b is None:
        return
    imposta(b, 1.0, 'Metallic')
    imposta(b, 0.08 + 0.45 * finitura, 'Roughness')
    imposta(b, 0.0, 'Subsurface Weight', 'Subsurface')
    try:
        b.distribution = 'MULTI_GGX'
    except TypeError:
        pass
    rilievo(mat, b, 0.05, 0.00004, immagine=False, bevel=0.0004, rumore=4000)


def diffusore(mat, densita):
    """Plastica traslucida di una lampada: superficie satinata che lascia passare la luce + volume che la diffonde."""
    b = principled(mat)
    out = uscita(mat)
    if b is None or out is None:
        return
    colore = tuple(ingresso(b, 'Base Color').default_value)
    imposta(b, 1.0, 'Transmission Weight', 'Transmission')
    imposta(b, 0.55, 'Roughness')
    imposta(b, 1.45, 'IOR')
    nt = mat.node_tree
    vol = nt.nodes.new('ShaderNodeVolumePrincipled')
    vol.location = (b.location.x, b.location.y - 600)
    vol.inputs['Color'].default_value = colore
    vol.inputs['Density'].default_value = densita
    vol.inputs['Anisotropy'].default_value = 0.3
    # un po' di assorbimento del colore: la luce prende la tinta della plastica
    vol.inputs['Absorption Color'].default_value = colore
    nt.links.new(vol.outputs['Volume'], out.inputs['Volume'])
    rilievo(mat, b, 0.08, 0.00004, immagine=False, rumore=4000)


def materiali(cfg):
    dif = cfg.get('diffusers', {})
    fin = cfg.get('finishes', {})

    def cerca(diz, n, predef):
        # Blender aggiunge ".001" ai nomi doppi: si cerca anche cosi'
        return next((v for k, v in diz.items() if n == k or n.startswith(k + '.')), predef)

    for m in bpy.data.materials:
        if not m.use_nodes:
            continue
        n = m.name
        f = cerca(fin, n, 0.5)
        if n.startswith('RM diffusore'):
            diffusore(m, cerca(dif, n, {}).get('density', 800))
        elif n.startswith('RM PLA'):
            pla(m, f)
        elif n.startswith('RM silk'):
            silk(m, f)
        elif n.startswith('RM vetro'):
            vetro(m, f, cerca(cfg.get('transps', {}), n, 0.85))
        elif n.startswith('RM metallo'):
            metallo(m, f)
        else:
            b = principled(m)
            if b is None:
                continue
            if n.startswith('RM wood'):          # noce e rovere: venature in rilievo
                rilievo(m, b, 0.35, 0.0006)
            elif n.startswith('RM plaster'):    # intonaco
                rilievo(m, b, 0.25, 0.0008)
            elif n.startswith('RM concrete'):
                rilievo(m, b, 0.4, 0.001)
            elif n.startswith('RM stone'):
                rilievo(m, b, 0.5, 0.0015)
            elif n.startswith('RM carta') or n.startswith('RM copertina'):
                rilievo(m, b, 0.05, 0.0002, immagine=False, rumore=3000)


# ---------- luci, lampade, camera, cielo ----------
def luci(cfg):
    for i, L in enumerate(cfg['lights']):
        if L['type'] == 'area':
            d = bpy.data.lights.new(f'Luce {i + 1}', 'AREA')
            d.shape = 'RECTANGLE'
            d.size, d.size_y = L['width'], L['height']
            # three.js: radianza; Blender: potenza (W) = radianza x area x pi
            d.energy = L['intensity'] * L['width'] * L['height'] * math.pi
        else:
            d = bpy.data.lights.new('Sole', 'SUN')
            d.energy = L['intensity']
            d.angle = math.radians(L.get('angle', 1.5))
        d.color = L['color']
        o = bpy.data.objects.new(d.name, d)
        bpy.context.scene.collection.objects.link(o)
        o.location = v3(L['position'])
        punta(o, v3(L['target']))


def lampade(cfg):
    """Lampadine dentro i modelli lampada: piccole sfere luminose (watt in proporzione alla potenza scelta)."""
    for i, L in enumerate(cfg.get('lamps', [])):
        d = bpy.data.lights.new(f'Lampadina {i + 1}', 'POINT')
        d.energy = 2.5 * L['power']
        d.shadow_soft_size = L.get('radius', 0.005)
        d.color = L['color']
        o = bpy.data.objects.new(d.name, d)
        bpy.context.scene.collection.objects.link(o)
        o.location = v3(L['position'])


def camera(scene, cfg):
    c = cfg['camera']
    d = bpy.data.cameras.new('Camera')
    d.sensor_fit = 'VERTICAL'
    d.angle_y = math.radians(c['fov'])
    d.clip_start = c.get('near', 0.001)
    d.clip_end = 1000
    o = bpy.data.objects.new('Camera', d)
    scene.collection.objects.link(o)
    o.location = v3(c['position'])
    punta(o, v3(c['target']))
    scene.camera = o
    # profondita' di campo: a fuoco l'oggetto scelto
    if c.get('fstop'):
        d.dof.use_dof = True
        d.dof.focus_distance = (v3(c['focus']) - o.location).length
        d.dof.aperture_fstop = c['fstop']
        d.dof.aperture_blades = 7


def scarica_hdri(dir_, nome):
    """HDRI di Poly Haven (2k): si scarica una volta nella cartella del pacchetto. None se non riesce."""
    if not nome:
        return None
    p = os.path.join(dir_, 'hdri', nome + '_2k.hdr')
    if os.path.exists(p):
        return p
    url = f'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/{nome}_2k.hdr'
    try:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        print('Render Maker: scarico il cielo', url)
        with urllib.request.urlopen(url, timeout=60) as r, open(p + '.part', 'wb') as f:
            f.write(r.read())
        os.replace(p + '.part', p)
        return p
    except Exception as e:
        print('Render Maker: cielo HDRI non scaricato, uso il cielo semplice:', e)
        return None


def mondo(scene, dir_, cfg):
    w = bpy.data.worlds.new('Cielo Render Maker')
    scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = nt.nodes.new('ShaderNodeBackground')
    tex = nt.nodes.new('ShaderNodeTexEnvironment')
    hdri = scarica_hdri(dir_, cfg['world'].get('hdri'))
    if hdri:
        tex.image = bpy.data.images.load(hdri)
        # gli HDRI veri sono piu' luminosi del cielo semplice del sito
        bg.inputs['Strength'].default_value = cfg['world']['strength'] * 0.6
    else:
        tex.image = bpy.data.images.load(os.path.join(dir_, 'cielo.png'))
        bg.inputs['Strength'].default_value = cfg['world']['strength']
    mapping = nt.nodes.new('ShaderNodeMapping')
    coord = nt.nodes.new('ShaderNodeTexCoord')
    mapping.inputs['Rotation'].default_value[2] = cfg['world'].get('rotation', 0.0)
    nt.links.new(coord.outputs['Generated'], mapping.inputs['Vector'])
    nt.links.new(mapping.outputs['Vector'], tex.inputs['Vector'])
    nt.links.new(tex.outputs['Color'], bg.inputs['Color'])
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
    out.location = (300, 0); bg.location = (100, 0); tex.location = (-200, 0); mapping.location = (-400, 0); coord.location = (-600, 0)
    return bool(hdri)


def usa_gpu(scene):
    """Cycles sulla scheda grafica, se ce n'e' una adatta; altrimenti processore."""
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
    except KeyError:
        return 'CPU'
    for tipo in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL'):
        try:
            prefs.compute_device_type = tipo
        except TypeError:
            continue
        try:
            prefs.get_devices()
        except Exception:
            pass
        dev = [d for d in prefs.devices if d.type == tipo]
        if dev:
            for d in prefs.devices:
                d.use = d.type in (tipo, 'CPU')
            scene.cycles.device = 'GPU'
            return tipo
    scene.cycles.device = 'CPU'
    return 'CPU'


def gestione_colore(scene, esposizione):
    vs = scene.view_settings
    # stessa resa dei colori del sito (Khronos PBR Neutral, Blender 4.2+); prima: AgX, poi Filmic
    for vt in ('Khronos PBR Neutral', 'AgX', 'Filmic'):
        try:
            vs.view_transform = vt
            break
        except TypeError:
            continue
    try:
        vs.look = 'None'
    except TypeError:
        pass
    vs.exposure = math.log2(max(esposizione, 1e-3))


def main():
    dir_ = cartella()
    with open(os.path.join(dir_, 'scena.json'), encoding='utf-8') as f:
        cfg = json.load(f)
    scene = bpy.context.scene
    # scena vuota: via gli oggetti di partenza (cubo, luce, camera)
    for o in list(scene.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(dir_, 'scena.glb'))
    # "solo ombra": il fondale raccoglie solo l'ombra (sfondo trasparente)
    catcher = cfg.get('catcher')
    if catcher:
        for o in scene.objects:
            if o.type == 'MESH' and o.name.startswith(catcher):
                o.is_shadow_catcher = True
    materiali(cfg)
    luci(cfg)
    lampade(cfg)
    camera(scene, cfg)
    con_hdri = mondo(scene, dir_, cfg)
    r = scene.render
    r.engine = 'CYCLES'
    r.resolution_x, r.resolution_y = cfg['width'], cfg['height']
    r.resolution_percentage = 100
    r.film_transparent = bool(cfg.get('transparent'))
    r.image_settings.file_format = 'PNG'
    r.image_settings.color_mode = 'RGBA' if cfg.get('transparent') else 'RGB'
    r.filepath = os.path.join(dir_, cfg.get('output', 'render') + '.png')
    cy = scene.cycles
    cy.samples = cfg.get('samples', 256)
    cy.use_adaptive_sampling = True
    cy.use_denoising = True
    try:
        cy.denoiser = 'OPENIMAGEDENOISE'
    except TypeError:
        pass
    # la luce delle lampade attraversa la plastica: servono rimbalzi di trasmissione e di volume
    cy.max_bounces = 16
    cy.transmission_bounces = 16
    cy.volume_bounces = 4
    cy.transparent_max_bounces = 16
    cy.blur_glossy = 1.0
    dev = usa_gpu(scene)
    gestione_colore(scene, cfg.get('exposure', 1.0))
    blend = os.path.join(dir_, cfg.get('blend', 'scena.blend'))
    bpy.ops.wm.save_as_mainfile(filepath=blend)
    extra = ', cielo HDRI' if con_hdri else ''
    print(f'Render Maker: scena pronta in {blend} (Cycles, {dev}, {cy.samples} campioni{extra}). F12 per il render.')


main()
