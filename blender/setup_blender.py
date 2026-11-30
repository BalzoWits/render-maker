# Render Maker -> Blender: prepara la scena pronta per il render con Cycles.
# Si usa in due modi:
#   1) doppio clic su "Crea scena Blender.bat" (crea scena.blend in background e lo apre)
#   2) in Blender: Scripting > Apri questo file > Esegui (Alt+P), con i file del pacchetto nella stessa cartella
# Legge scena.glb (oggetti e ambiente), scena.json (camera, luci, impostazioni) e cielo.png (luce del cielo).
import bpy
import json
import math
import os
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


def mondo(scene, dir_, cfg):
    w = bpy.data.worlds.new('Cielo Render Maker')
    scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = nt.nodes.new('ShaderNodeBackground')
    tex = nt.nodes.new('ShaderNodeTexEnvironment')
    tex.image = bpy.data.images.load(os.path.join(dir_, 'cielo.png'))
    bg.inputs['Strength'].default_value = cfg['world']['strength']
    # il cielo ruota con l'ambiente (fondali che girano con la camera)
    mapping = nt.nodes.new('ShaderNodeMapping')
    coord = nt.nodes.new('ShaderNodeTexCoord')
    mapping.inputs['Rotation'].default_value[2] = cfg['world'].get('rotation', 0.0)
    nt.links.new(coord.outputs['Generated'], mapping.inputs['Vector'])
    nt.links.new(mapping.outputs['Vector'], tex.inputs['Vector'])
    nt.links.new(tex.outputs['Color'], bg.inputs['Color'])
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])
    out.location = (300, 0); bg.location = (100, 0); tex.location = (-200, 0); mapping.location = (-400, 0); coord.location = (-600, 0)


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
    luci(cfg)
    camera(scene, cfg)
    mondo(scene, dir_, cfg)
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
    cy.max_bounces = 8
    dev = usa_gpu(scene)
    gestione_colore(scene, cfg.get('exposure', 1.0))
    blend = os.path.join(dir_, cfg.get('blend', 'scena.blend'))
    bpy.ops.wm.save_as_mainfile(filepath=blend)
    print(f'Render Maker: scena pronta in {blend} (Cycles, {dev}, {cy.samples} campioni). F12 per il render.')


main()
