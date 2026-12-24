# The laptop on the admin app's download page: modelled and lit here, no outside model. Run:
#   blender -b -P laptop.py -- <screen.png> <out.png> <width> <samples> [name=value ...]
import bpy, sys, math
from mathutils import Vector, Matrix
argv = sys.argv[sys.argv.index('--') + 1:]
SCREEN, OUT, WIDTH, SAMPLES = argv[0], argv[1], int(argv[2]), int(argv[3])
P = dict(open=112.0, yaw=-26.0, pitch=17.0, roll=-7.0, fov=30.0, dist=15.5, lift=0.20, margin=0.02, glow=1.0, part='all')
for a in argv[4:]:
    k, v = a.split('='); P[k] = v if k == 'part' else float(v)

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
try:
    cp = bpy.context.preferences.addons['cycles'].preferences
    for kind in ('OPTIX', 'CUDA'):
        try:
            cp.compute_device_type = kind; cp.get_devices()
            if any(d.type == kind for d in cp.devices): break
        except Exception: pass
    for d in cp.devices: d.use = d.type != 'CPU'
    sc.cycles.device = 'GPU'
    print('device', cp.compute_device_type, [d.name for d in cp.devices if d.use])
except Exception as e:
    print('cpu', e)
sc.cycles.samples = SAMPLES
sc.cycles.use_denoising = True
sc.cycles.max_bounces = 8
sc.render.film_transparent = True
sc.render.image_settings.file_format = 'PNG'
sc.render.image_settings.color_mode = 'RGBA'
sc.render.image_settings.color_depth = '16'
sc.view_settings.view_transform = 'Standard'   # the dashboard's colours stay the app's own colours
sc.view_settings.look = 'None'

# ---------- materials ----------
def mat(name, color, metallic=0.0, rough=0.5, coat=0.0, emit=None, strength=1.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Metallic'].default_value = metallic
    b.inputs['Roughness'].default_value = rough
    if 'Coat Weight' in b.inputs: b.inputs['Coat Weight'].default_value = coat
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = strength
    return m
def lin(h):
    h = h.lstrip('#'); f = lambda c: c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return tuple(f(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4))
BODY = mat('body', lin('#234a31'), 0.78, 0.36, 0.2)
DECK = mat('deck', lin('#74b67e'), 0.62, 0.42, 0.1)
WELL = mat('well', lin('#1c3a28'), 0.3, 0.6)
KEY = mat('key', lin('#0b1710'), 0.0, 0.7, 0.0)
KEY.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = 0.22
PAD = mat('pad', lin('#8ccb94'), 0.55, 0.32, 0.2)
BEZEL = mat('bezel', lin('#0c140f'), 0.0, 0.22, 0.4)
DARK = mat('dark', lin('#101a14'), 0.3, 0.5)
MINT = mat('mint', lin('#a9d8a9'), 0.0, 0.4, emit=lin('#c9f0c4'), strength=2.2)

def link(o, m):
    sc.collection.objects.link(o); o.data.materials.append(m); return o
def rounded(name, w, d, h, r, m, bevel=0.03, seg=10, loc=(0, 0, 0)):
    """A slab w x d x h with round corners (radius r) and a soft edge."""
    import bmesh
    bm = bmesh.new(); pts = []
    for cx, cy, a0 in ((w/2-r, d/2-r, 0), (-w/2+r, d/2-r, 90), (-w/2+r, -d/2+r, 180), (w/2-r, -d/2+r, 270)):
        for i in range(seg + 1):
            a = math.radians(a0 + 90 * i / seg); pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    f = bm.faces.new([bm.verts.new((x, y, 0)) for x, y in pts])
    ext = bmesh.ops.extrude_face_region(bm, geom=[f])
    bmesh.ops.translate(bm, vec=(0, 0, h), verts=[v for v in ext['geom'] if isinstance(v, bmesh.types.BMVert)])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    o = link(bpy.data.objects.new(name, me), m); o.location = loc
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL'); b.width = bevel; b.segments = 5; b.limit_method = 'ANGLE'; b.angle_limit = math.radians(50); b.harden_normals = True
    for p in me.polygons: p.use_smooth = True
    try:
        me.set_sharp_from_angle(angle=math.radians(40))
    except Exception: pass
    return o

root = bpy.data.objects.new('root', None); sc.collection.objects.link(root)
lid = bpy.data.objects.new('lid', None); sc.collection.objects.link(lid)
W, D = 6.4, 4.35           # the base; the panel is 16:10
T = 0.19                   # thickness of the base
parts = []
base = rounded('base', W, D, T, 0.30, BODY, 0.055)
deck = rounded('deck', W - 0.10, D - 0.10, 0.012, 0.26, DECK, 0.004, loc=(0, 0, T - 0.004))
parts += [base, deck]
# keyboard
kw, kd, ky = 5.55, 1.92, 0.62
parts.append(rounded('well', kw, kd, 0.01, 0.10, WELL, 0.0, loc=(0, ky, T + 0.004)))
LEG = mat('legend', lin('#b9d9bc'), 0.0, 0.6)
LETTERS = [None, '`1234567890-=', ' QWERTYUIOP[]\\', ' ASDFGHJKL;\' ', ' ZXCVBNM,./ ', None]
def legend(ch, x, y, z):
    c = bpy.data.curves.new('legend', 'FONT'); c.body = ch; c.size = 0.135; c.align_x = 'CENTER'; c.align_y = 'CENTER'; c.fill_mode = 'FRONT'
    o = link(bpy.data.objects.new('legend', c), LEG); o.location = (x, y, z); parts.append(o)
rows = [[1]*14, [1]*13 + [1.5], [1.5] + [1]*12 + [1], [1.75] + [1]*11 + [1.75], [2.25] + [1]*10 + [2.25], [1, 1, 1, 1.25, 5.5, 1.25, 1, 1, 1.5]]
gap = 0.045; y = ky + kd / 2 - 0.05
for ri, row in enumerate(rows):
    hh = 0.20 if ri == 0 else 0.315
    unit = (kw - 0.10 - gap * (len(row) - 1)) / sum(row); x = -kw / 2 + 0.05
    for ki, u in enumerate(row):
        w = unit * u
        L = LETTERS[ri]
        if L and ki < len(L) and L[ki] != ' ': legend(L[ki], x + w / 2, y - hh / 2, T + 0.0462)
        parts.append(rounded('key', w, hh, 0.035, 0.035, KEY, 0.010, seg=4, loc=(x + w / 2, y - hh / 2, T + 0.010)))
        x += w + gap
    y -= hh + gap
parts.append(rounded('pad', 2.35, 1.28, 0.008, 0.09, PAD, 0.004, loc=(0, -1.33, T + 0.006)))
parts.append(rounded('padline', 2.38, 1.31, 0.006, 0.10, WELL, 0.0, loc=(0, -1.33, T + 0.0055)))
parts.append(rounded('notch', 0.95, 0.10, 0.03, 0.045, WELL, 0.0, loc=(0, -D / 2 + 0.02, T - 0.018)))
parts.append(rounded('led', 0.16, 0.035, 0.02, 0.016, MINT, 0.0, loc=(-W/2 + 0.52, -D / 2 - 0.004, T * 0.42)))
# the lid: built lying on the base, turned about the hinge
LT = 0.105
Lh = 4.22
def onlid(o, loc): o.parent = lid; o.location = loc; return o
shell = onlid(rounded('shell', W, Lh, LT, 0.30, BODY, 0.045), (0, -Lh / 2, 0))
bez = onlid(rounded('bezel', W - 0.09, Lh - 0.09, 0.012, 0.26, BEZEL, 0.004), (0, -Lh / 2, -0.010))
sw = W - 0.32; sh = sw * 900 / 1440
me = bpy.data.meshes.new('screen')
r, seg, pts = 0.10, 8, []
for cx, cy, a0 in ((sw/2-r, sh/2-r, 0), (-sw/2+r, sh/2-r, 90), (-sw/2+r, -sh/2+r, 180), (sw/2-r, -sh/2+r, 270)):
    for i in range(seg + 1):
        a = math.radians(a0 + 90 * i / seg); pts.append((cx + r * math.cos(a), cy + r * math.sin(a), 0))
me.from_pydata(pts, [], [list(range(len(pts)))[::-1]])      # faces down on the closed lid, so to the front when open
uv = me.uv_layers.new(name='uv')
for lp in me.loops:
    v = me.vertices[lp.vertex_index].co
    uv.data[lp.index].uv = (v.x / sw + 0.5, 0.5 - v.y / sh)
SM = bpy.data.materials.new('screen'); SM.use_nodes = True
nt = SM.node_tree; nt.nodes.clear()
tex = nt.nodes.new('ShaderNodeTexImage'); tex.image = bpy.data.images.load(SCREEN); tex.interpolation = 'Cubic'
em = nt.nodes.new('ShaderNodeEmission'); em.inputs['Strength'].default_value = 0.97 * P['glow']
gl = nt.nodes.new('ShaderNodeBsdfGlossy'); gl.inputs['Roughness'].default_value = 0.35; gl.inputs['Color'].default_value = (0.006, 0.006, 0.006, 1)
add = nt.nodes.new('ShaderNodeAddShader'); out = nt.nodes.new('ShaderNodeOutputMaterial')
nt.links.new(tex.outputs['Color'], em.inputs['Color']); nt.links.new(em.outputs[0], add.inputs[0]); nt.links.new(gl.outputs[0], add.inputs[1]); nt.links.new(add.outputs[0], out.inputs['Surface'])
scr = bpy.data.objects.new('screen', me); sc.collection.objects.link(scr); me.materials.append(SM)
onlid(scr, (0, -Lh / 2 + 0.03, -0.0118))
cam_dot = onlid(rounded('camdot', 0.05, 0.05, 0.004, 0.024, DARK, 0.0), (0, -Lh + 0.105, -0.0135))
hinge = rounded('hinge', W - 1.5, 0.17, 0.12, 0.06, DARK, 0.02, loc=(0, D / 2 - 0.10, T - 0.075))
parts.append(hinge)
for o in parts: o.parent = root
lid.parent = root
lid.location = (0, D / 2 - 0.10, T + 0.035)
lid.rotation_euler = (-math.radians(P['open']), 0, 0)
# the whole laptop floats, turned towards the reader
root.rotation_euler = (math.radians(P['pitch']), math.radians(P['roll']), math.radians(P['yaw']))

# ---------- studio: big soft boxes ----------
def area(name, loc, target, size, power, color=(1, 1, 1), sy=None):
    l = bpy.data.lights.new(name, 'AREA'); l.shape = 'RECTANGLE'; l.size = size; l.size_y = sy or size; l.energy = power; l.color = color
    o = bpy.data.objects.new(name, l); sc.collection.objects.link(o); o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler(); o.visible_camera = False
    return o
area('key', (-7, -7, 9), (0, 0, 1), 6, 900)
area('rim', (6, 6, 7), (0, 0, 1.5), 5, 900, (0.86, 1.0, 0.88))
area('fill', (8, -8, 3), (0, 0, 1), 7, 260, (0.9, 1.0, 0.92))
area('strip', (-6, 2, 4), (0, 0, 1.6), 1.2, 260, (1, 1, 1), 6)
area('front', (0, -10, 1.0), (0, 0, 0.6), 8, 130, (0.95, 1.0, 0.95), 2)
w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.75, 0.85, 0.77, 1); w.node_tree.nodes['Background'].inputs[1].default_value = 0.42

cam = bpy.data.cameras.new('cam'); cam.lens_unit = 'FOV'; cam.angle = math.radians(P['fov']); cam.sensor_fit = 'HORIZONTAL'
co = bpy.data.objects.new('cam', cam); sc.collection.objects.link(co); sc.camera = co
t = Vector((0, 0, 1.0)); co.location = t + Vector((0, -P['dist'], P['dist'] * P['lift']))
co.rotation_euler = (t - co.location).to_track_quat('-Z', 'Y').to_euler()
# frame the laptop exactly: measure every point, then move the lens, never the laptop
from bpy_extras.object_utils import world_to_camera_view as wv
sc.render.resolution_x = sc.render.resolution_y = 1000
bpy.context.view_layer.update()
def bounds():
    dg = bpy.context.evaluated_depsgraph_get(); xs, ys = [], []
    for o in sc.objects:
        if o.type != 'MESH': continue
        e = o.evaluated_get(dg)
        for c in e.bound_box if o.name not in ('shell', 'base') else [v.co for v in e.data.vertices]:
            p = wv(sc, co, e.matrix_world @ Vector(c)); xs.append(p.x); ys.append(p.y)
    return min(xs), max(xs), min(ys), max(ys)
x0, x1, y0, y1 = bounds(); m = P['margin']
cam.shift_x += (x0 + x1) / 2 - 0.5; cam.shift_y += (y0 + y1) / 2 - 0.5
k = (x1 - x0) * (1 + 2 * m)
cam.angle = 2 * math.atan(math.tan(cam.angle / 2) * k); cam.shift_x /= k; cam.shift_y /= k
asp = (y1 - y0 + 2 * m * (x1 - x0)) / k
sc.render.resolution_x = WIDTH; sc.render.resolution_y = int(round(WIDTH * asp / 2) * 2)
print('FRAME', WIDTH, sc.render.resolution_y)
sc.render.filepath = OUT
bpy.ops.render.render(write_still=True)
