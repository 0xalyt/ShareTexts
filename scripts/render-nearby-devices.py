"""Original, unbranded Nearby studio portraits. No third-party models/textures.

Regenerate with Blender 4.2 LTS:
  blender -b -t 4 --python scripts/render-nearby-devices.py
Then encode the PNGs as lossless-alpha WebP (quality 88). Blender is an offline
art tool, not a build/runtime dependency. Hardware category, never an exact model.
"""
import math
from pathlib import Path
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'audit' / 'nearby-renders'
OUT.mkdir(parents=True, exist_ok=True)


def material(name, color, metal=0, rough=.3):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*color, 1)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*color, 1)
    bsdf.inputs['Metallic'].default_value = metal
    bsdf.inputs['Roughness'].default_value = rough
    return m


def box(name, position, size, mat, radius=.03):
    if radius > size[1] / 2 and size[1] < size[0] and size[1] < size[2]:
        # Extruded rounded-rectangle profile: a cube bevel would clamp the
        # corner radius to half the glass thickness, making a square phone.
        w, d, h = size
        radius = min(radius, w/2, h/2)
        ring = []
        for cx, cz, start in [(w/2-radius, h/2-radius, 0), (-w/2+radius, h/2-radius, 90),
                               (-w/2+radius, -h/2+radius, 180), (w/2-radius, -h/2+radius, 270)]:
            for step in range(9):
                a = math.radians(start+step*90/8)
                ring.append((cx+radius*math.cos(a), cz+radius*math.sin(a)))
        count = len(ring)
        vertices = [(x, y, z) for y in [-d/2, d/2] for x, z in ring]
        faces = [tuple(range(count)), tuple(reversed(range(count, 2*count)))]
        faces += [(i, i+count, (i+1)%count+count, (i+1)%count) for i in range(count)]
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], faces)
        mesh.update()
        o = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(o)
        o.location = position
        o.data.materials.append(mat)
        bevel = o.modifiers.new('Fine edge', 'BEVEL')
        bevel.width, bevel.segments = min(.004, d/4), 3
        o.modifiers.new('Weighted normals', 'WEIGHTED_NORMAL')
        return o
    bpy.ops.mesh.primitive_cube_add(size=1, location=position)
    o = bpy.context.object
    o.name = name
    o.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    o.data.materials.append(mat)
    if radius:
        bevel = o.modifiers.new('Machined edge', 'BEVEL')
        bevel.width = radius
        bevel.segments = 8
        o.modifiers.new('Weighted normals', 'WEIGHTED_NORMAL')
    return o


def lens(x, y, z, radius, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=radius, location=(x, y, z))
    o = bpy.context.object
    o.scale.y = .2
    o.data.materials.append(mat)
    for f in o.data.polygons:
        f.use_smooth = True


def light(name, location, energy, size, color=(1, 1, 1)):
    bpy.ops.object.light_add(type='AREA', location=location)
    o = bpy.context.object
    o.name = name
    o.data.energy, o.data.shape, o.data.size, o.data.color = energy, 'DISK', size, color
    o.rotation_euler = (Vector((0, 0, 1.2)) - o.location).to_track_quat('-Z', 'Y').to_euler()


def screen_material():
    # A luminous pearl wallpaper made from mathematical bands; no OS artwork.
    m = material('Original pearl wallpaper', (.43, .48, .49), rough=.19)
    n, links = m.node_tree.nodes, m.node_tree.links
    uv = n.new('ShaderNodeTexCoord')
    wave = n.new('ShaderNodeTexWave')
    wave.wave_type, wave.bands_direction = 'BANDS', 'DIAGONAL'
    wave.inputs['Scale'].default_value = .9
    wave.inputs['Distortion'].default_value = 2.7
    wave.inputs['Detail Scale'].default_value = .45
    links.new(uv.outputs['Generated'], wave.inputs['Vector'])
    ramp = n.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = .12
    ramp.color_ramp.elements[0].color = (.045, .065, .068, 1)
    ramp.color_ramp.elements[1].position = .88
    ramp.color_ramp.elements[1].color = (.64, .7, .69, 1)
    middle = ramp.color_ramp.elements.new(.52)
    middle.color = (.21, .28, .29, 1)
    links.new(wave.outputs['Color'], ramp.inputs[0])
    shader = n.get('Principled BSDF')
    links.new(ramp.outputs[0], shader.inputs['Base Color'])
    links.new(ramp.outputs[0], shader.inputs['Emission Color'])
    shader.inputs['Emission Strength'].default_value = .35
    shader.inputs['Coat Weight'].default_value = .6
    shader.inputs['Coat Roughness'].default_value = .15
    return m


for kind in ['phone', 'tablet', 'desktop']:
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.cycles.adaptive_threshold = .03
    scene.render.resolution_x, scene.render.resolution_y = 720, 576
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.world.color = (.4, .4, .4)
    scene.view_settings.view_transform = 'AgX'
    silver = material('Satin aluminium', (.46, .48, .5), .82, .24)
    edge = material('Polished chamfer', (.65, .67, .69), .92, .18)
    black = material('Graphite glass border', (.009, .011, .013), .25, .23)
    lens_glass = material('Coated camera lens', (.012, .026, .031), .6, .1)
    line = material('Antenna inlay', (.14, .15, .16), .05, .48)
    wallpaper = screen_material()
    if kind in ['phone', 'tablet']:
        w, h = (1.02, 2.12) if kind == 'phone' else (1.75, 2.32)
        z = h / 2 + .13
        r = .13 if kind == 'phone' else .1
        box('Aluminium chassis', (0, 0, z), (w, .105, h), silver, r)
        box('Bright perimeter', (0, -.042, z), (w-.012, .035, h-.012), edge, r)
        box('Cover glass', (0, -.064, z), (w-.035, .035, h-.035), black, r-.01)
        inset = .064 if kind == 'phone' else .1
        box('Edge-to-edge display', (0, -.085, z), (w-inset, .012, h-inset), wallpaper, r-.02)
        # The same original hardware language, not a branded camera cutout.
        lens(0, -.098, h+.08, .018 if kind == 'phone' else .014, black)
        lens(0, -.101, h+.08, .008, lens_glass)
        box('Side key', (w/2+.007, .003, z+.26), (.018, .055, .24), edge, .008)
        box('Volume key', (-w/2-.007, .003, z+.33), (.018, .055, .3), edge, .008)
        for side in [-1, 1]:
            for zz in [.4, h-.25]:
                box('Antenna break', (side*w/2, .002, zz), (.008, .108, .015), line, .002)
        box('Charging port', (0, -.002, .126), (.14, .055, .008), black, .003)
        target = (0, 0, z)
        camera = (3.1, -8.5, 3.5) if kind == 'phone' else (-3.2, -9, 3.7)
        ortho = 2.85 if kind == 'phone' else 3.12
    else:
        box('Display enclosure', (0, .025, 1.38), (2.5, .12, 1.52), silver, .065)
        box('Polished display edge', (0, -.032, 1.38), (2.49, .05, 1.51), edge, .06)
        box('Cover glass', (0, -.068, 1.38), (2.46, .03, 1.48), black, .05)
        box('Display', (0, -.088, 1.4), (2.36, .01, 1.34), wallpaper, .018)
        lens(0, -.092, 2.09, .012, lens_glass)
        box('Adjustable stand', (0, .09, .46), (.19, .22, .74), silver, .04)
        box('Weighted foot', (0, -.04, .12), (.92, .7, .06), silver, .06)
        box('Foot edge', (0, -.04, .092), (.9, .68, .015), black, .04)
        box('Power light', (1.13, -.087, .68), (.02, .006, .009), silver, .003)
        # Real keys and contact shadows make this a photographed object,
        # rather than a flat monitor symbol.
        box('Keyboard tray', (0, -.61, .1), (1.82, .52, .045), silver, .035)
        for row in range(5):
            for col in range(14):
                if row == 0 and 4 <= col <= 9:
                    continue
                box('Keycap', (-.824+col*.127, -.81+row*.092, .136), (.11, .074, .024), black, .009)
        box('Space bar', (0, -.81, .136), (.74, .074, .024), black, .009)
        target, camera, ortho = (0, -.1, 1.13), (3.9, -9, 4.1), 3.55
    # Invisible floor retains physically cast contact shadows in the alpha.
    floor = box('Shadow catcher', (0, 0, .045), (200, 200, .02), material('Floor', (.7, .7, .7)), 0)
    floor.is_shadow_catcher = True
    light('Large window', (-3, -4, 6), 550, 5)
    light('Rim strip', (3, 2, 4), 700, 3, (.87, .92, 1))
    light('Front bounce', (1, -5, 2), 100, 3)
    bpy.ops.object.camera_add(location=camera)
    scene.camera = bpy.context.object
    scene.camera.rotation_euler = (Vector(target)-scene.camera.location).to_track_quat('-Z', 'Y').to_euler()
    scene.camera.data.type, scene.camera.data.ortho_scale = 'ORTHO', ortho
    scene.render.filepath = str(OUT / f'{kind}.png')
    bpy.ops.render.render(write_still=True)
