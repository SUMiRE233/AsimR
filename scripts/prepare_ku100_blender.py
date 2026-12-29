"""
Blender 5.0.1 后处理与校准脚本：将 scripts/.model_cache/ku100_raw.glb 校准为
商品级比例、朝向、Nextel 哑光 PBR 材质与网页 GLB（public/models/ku100.glb）。

坐标系约定：
- Blender 内部：+X 右耳 / +Y 后脑 / +Z 头顶 / -Y 人脸
- glTF / Three.js / Web Audio（export_yup=True）：+X 右耳 / +Y 头顶 / -Z 人脸 / +Z 后脑
  转换关系：three = (bx, bz, -by)
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Vector

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "scripts" / ".model_cache"
RAW_GLB = CACHE_DIR / "ku100_raw.glb"
CHECK_PNG = CACHE_DIR / "orientation_check.png"
EAR_CHECK_PNG = CACHE_DIR / "ear_closeup_check.png"
OUT_DIR = ROOT / "public" / "models"
OUT_GLB = OUT_DIR / "ku100.glb"
OUT_META = OUT_DIR / "ku100_meta.json"


def parse_args() -> dict:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    opts = {
        "yaw_deg": 0.0,
        "pitch_deg": 0.0,
        "roll_deg": 0.0,
        "target_width": 0.190,
        "target_tris": 56000,
        "trim_pole": True,
        "pole_cut_frac": 0.24,  # 底部细杆最大宽度占总宽度比例
        "no_export": False,
        "export_albedo": False,
        "add_studio_base": True,
    }
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--yaw-deg" and i + 1 < len(argv):
            opts["yaw_deg"] = float(argv[i + 1])
            i += 2
        elif a == "--pitch-deg" and i + 1 < len(argv):
            opts["pitch_deg"] = float(argv[i + 1])
            i += 2
        elif a == "--roll-deg" and i + 1 < len(argv):
            opts["roll_deg"] = float(argv[i + 1])
            i += 2
        elif a == "--target-width" and i + 1 < len(argv):
            opts["target_width"] = float(argv[i + 1])
            i += 2
        elif a == "--no-trim-pole":
            opts["trim_pole"] = False
            i += 1
        elif a == "--no-base":
            opts["add_studio_base"] = False
            i += 1
        elif a == "--export-albedo":
            opts["export_albedo"] = True
            i += 1
        elif a == "--no-export":
            opts["no_export"] = True
            i += 1
        else:
            i += 1
    return opts


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_and_join(filepath: Path) -> bpy.types.Object:
    bpy.ops.import_scene.gltf(filepath=str(filepath))
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError(f"No mesh objects found in {filepath}")
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = "KU100_Head"
    for o in list(bpy.context.scene.objects):
        if o != obj:
            bpy.data.objects.remove(o, do_unlink=True)
    return obj


def get_bbox_stats(obj: bpy.types.Object):
    verts = np.empty(len(obj.data.vertices) * 3, dtype=np.float32)
    obj.data.vertices.foreach_get("co", verts)
    verts = verts.reshape(-1, 3)
    mn = verts.min(axis=0)
    mx = verts.max(axis=0)
    return verts, mn, mx, mx - mn


def trim_bottom_pole(obj: bpy.types.Object, pole_cut_frac: float = 0.24) -> float | None:
    """裁掉 TRELLIS 从 diagonal.png 重建出的底部细方杆，保留干净的下颌与颈底。"""
    verts, mn, mx, size = get_bbox_stats(obj)
    height = float(size[2])
    max_x = float(size[0])
    n_bins = 100
    z_edges = np.linspace(mn[2], mx[2], n_bins + 1)
    cut_z = None
    in_pole = False
    for b in range(int(n_bins * 0.30)):
        z0, z1 = z_edges[b], z_edges[b + 1]
        mask = (verts[:, 2] >= z0) & (verts[:, 2] < z1)
        if np.count_nonzero(mask) < 4:
            continue
        sub = verts[mask]
        x_span = float(sub[:, 0].max() - sub[:, 0].min())
        frac = x_span / max(max_x, 1e-6)
        if frac <= pole_cut_frac:
            in_pole = True
            cut_z = float(z1)
        elif in_pole and frac > pole_cut_frac * 1.25:
            # 紧贴方杆与颈底平面交界处裁切，不咬进下巴铭牌下方裙边
            cut_z = float(z0) - height * 0.003
            break
    if not in_pole or cut_z is None:
        print("[trim] no narrow bottom pole detected")
        return None
    if (cut_z - mn[2]) > height * 0.25:
        print(f"[trim] pole candidate too tall ({(cut_z - mn[2]) / height:.2%}), skipping")
        return None

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    to_del = [v for v in bm.verts if v.co.z < cut_z]
    if to_del:
        bmesh.ops.delete(bm, geom=to_del, context="VERTS")
        bm.to_mesh(obj.data)
        obj.data.update()
        print(f"[trim] removed {len(to_del)} bottom pole verts below z={cut_z:.4f}")
    bm.free()
    return cut_z


def refine_ku100_material(obj: bpy.types.Object, export_albedo: bool = False) -> None:
    """
    修正 TRELLIS 导出 GLB 默认 Metallic=1.0 / Roughness=1.0 导致的死黑金属错误：
    - 保留原始 1024x1024 贴图（保留下巴红色 Neumann 菱形铭牌、耳廓暗部与接缝细节）
    - 对过暗死黑的非红色阴影区域做柔和 Nextel 橄榄深灰提亮，避免后脑勺全黑
    - 设置 Metallic=0.05、Roughness=0.72 还原 Neumann KU 100 标志性哑光 Nextel 漆面
    """
    for mat in obj.data.materials:
        if not mat:
            continue
        nt = mat.node_tree
        if nt is None:
            continue
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue

        # 关键修正：KU 100 外壳是哑光 Nextel 橄榄深灰声学涂料 + 深灰硅胶耳，不是纯金属
        bsdf.inputs["Metallic"].default_value = 0.04
        bsdf.inputs["Roughness"].default_value = 0.78
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = 0.30

        tex = next((n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image is not None), None)
        if tex and tex.image:
            img = tex.image
            w, h = img.size[0], img.size[1]
            arr = np.empty(w * h * 4, dtype=np.float32)
            img.pixels.foreach_get(arr)
            arr = arr.reshape(h, w, 4)

            if export_albedo:
                raw_out = CACHE_DIR / "trellis_albedo_raw.png"
                tmp_img = img.copy()
                tmp_img.filepath_raw = str(raw_out)
                tmp_img.file_format = "PNG"
                tmp_img.save()
                bpy.data.images.remove(tmp_img)

            rgb = arr[:, :, :3].copy()
            r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
            is_red = (r > g * 1.45) & (r > b * 1.45) & (r > 0.16)

            # 对齐实拍 diagonal.png / back.jpg 的 Nextel 暖橄榄深灰（保留暗部耳朵与接缝对比）
            luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
            # 轻微压暗过曝像素并往暖橄榄炭灰偏移，仅对近乎死黑的后脑烤死阴影做克制抬升
            olive_tint = np.array([1.00, 0.96, 0.84], dtype=np.float32)
            toned = np.power(np.clip(rgb, 0.0, 1.0), 1.06) * olive_tint[None, None, :] * 0.72
            shadow_w = np.clip((0.12 - luma) / 0.12, 0.0, 1.0) ** 1.3
            nextel_shadow = np.array([0.088, 0.083, 0.071], dtype=np.float32)
            blended = toned * (1.0 - shadow_w[:, :, None] * 0.55) + nextel_shadow[None, None, :] * (
                shadow_w[:, :, None] * 0.55
            )
            blended = np.clip(blended, 0.0, 1.0)

            rgb_out = np.where(is_red[:, :, None], np.clip(rgb * 1.15, 0.0, 1.0), blended)
            arr[:, :, :3] = rgb_out
            img.pixels.foreach_set(arr.ravel())
            img.pack()

            if export_albedo:
                lift_out = CACHE_DIR / "trellis_albedo_lifted.png"
                tmp2 = img.copy()
                tmp2.filepath_raw = str(lift_out)
                tmp2.file_format = "PNG"
                tmp2.save()
                bpy.data.images.remove(tmp2)

            print(
                f"[material] fixed {mat.name}: Metallic=0.04 Roughness=0.78 "
                f"img={w}x{h} med={np.median(rgb_out, axis=(0, 1)).round(3)}"
            )


def scale_by_width_and_center(obj: bpy.types.Object, target_width: float) -> None:
    """按真实 KU 100 两耳外缘宽度 (约 190mm) 缩放，并把耳道中线对齐原点。"""
    verts, mn, mx, size = get_bbox_stats(obj)
    cur_w = float(size[0])
    if cur_w <= 1e-6:
        raise RuntimeError("Degenerate mesh width")
    scale = target_width / cur_w
    obj.scale = (scale, scale, scale)
    bpy.context.view_layer.update()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    verts, mn, mx, size = get_bbox_stats(obj)
    cx = float((mn[0] + mx[0]) * 0.5)
    abs_x = np.abs(verts[:, 0] - cx)
    ear_mask = abs_x > abs_x.max() * 0.88
    if np.count_nonzero(ear_mask) >= 20:
        ear_z = float(np.median(verts[ear_mask, 2]))
        ear_y = float(np.median(verts[ear_mask, 1]))
    else:
        ear_z = float(mn[2] + size[2] * 0.52)
        ear_y = float((mn[1] + mx[1]) * 0.5)

    obj.location = (-cx, -ear_y, -ear_z)
    bpy.context.view_layer.update()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def add_rear_controls(head_obj: bpy.types.Object) -> list[bpy.types.Object]:
    """按官方 back.jpg 在后脑 (+Y) 贴合安装两枚标志性黑色旋钮（带白色刻度）与底部电源开关板。"""
    def make_mat(name: str, color, metallic: float, roughness: float):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        return mat

    mat_recess = make_mat("KU100_Knob_Recess", (0.012, 0.012, 0.013), 0.15, 0.72)
    mat_knob = make_mat("KU100_Knob_Body", (0.025, 0.026, 0.028), 0.12, 0.48)
    mat_tick = make_mat("KU100_Knob_Tick", (0.86, 0.85, 0.82), 0.0, 0.42)
    mat_led = make_mat("KU100_LowBatt_LED", (0.35, 0.03, 0.02), 0.0, 0.25)

    created: list[bpy.types.Object] = []
    bpy.context.view_layer.update()

    def hit_back_surface(z_height: float):
        origin = Vector((0.0, 0.45, z_height))
        direction = Vector((0.0, -1.0, 0.0))
        ok, loc, norm, _ = head_obj.ray_cast(origin, direction)
        if not ok:
            return Vector((0.0, 0.095, z_height)), Vector((0.0, 1.0, 0.0))
        return loc, norm.normalized()

    # 上下两枚 KU 100 标志性滤波器/衰减器旋钮
    for idx, z_h in enumerate((0.046, -0.074)):
        loc, norm = hit_back_surface(z_h)
        quat = norm.to_track_quat("Z", "Y")
        # 凹槽外圈（紧贴外壳，避免侧面看突出过多）
        bpy.ops.mesh.primitive_cylinder_add(vertices=40, radius=0.0185, depth=0.008)
        cup = bpy.context.active_object
        cup.name = f"KU100_RearKnobRecess_{idx}"
        cup.location = loc - norm * 0.0032
        cup.rotation_euler = quat.to_euler()
        cup.data.materials.append(mat_recess)
        bpy.ops.object.shade_smooth()
        created.append(cup)

        # 圆形旋钮基座
        bpy.ops.mesh.primitive_cylinder_add(vertices=36, radius=0.0148, depth=0.009)
        dial = bpy.context.active_object
        dial.name = f"KU100_RearKnobDial_{idx}"
        dial.location = loc - norm * 0.0005
        dial.rotation_euler = quat.to_euler()
        dial.data.materials.append(mat_knob)
        bpy.ops.object.shade_smooth()
        created.append(dial)

        # 扁长拨翼手柄（参考 back.jpg 水平指向左）
        bpy.ops.mesh.primitive_cube_add(size=1.0)
        bar = bpy.context.active_object
        bar.name = f"KU100_RearKnobBar_{idx}"
        bar.scale = (0.029, 0.0092, 0.0065)
        bar.location = loc + norm * 0.0032
        bar.rotation_euler = quat.to_euler()
        bar.data.materials.append(mat_knob)
        bev = bar.modifiers.new(name="Bevel", type="BEVEL")
        bev.width = 0.0020
        bev.segments = 3
        bpy.ops.object.modifier_apply(modifier=bev.name)
        bpy.ops.object.shade_smooth()
        created.append(bar)

        # 白色指针刻度线
        bpy.ops.mesh.primitive_cube_add(size=1.0)
        tick = bpy.context.active_object
        tick.name = f"KU100_RearKnobTick_{idx}"
        tick.scale = (0.0092, 0.0014, 0.0012)
        tick_offset = quat @ Vector((-0.0086, 0.0, 0.0066))
        tick.location = loc + tick_offset
        tick.rotation_euler = quat.to_euler()
        tick.data.materials.append(mat_tick)
        created.append(tick)

    # 底部 LOW BATT. 电源开关暗槽面板
    b_loc, b_norm = hit_back_surface(-0.126)
    b_quat = b_norm.to_track_quat("Z", "Y")
    bpy.ops.mesh.primitive_cube_add(size=1.0)
    panel = bpy.context.active_object
    panel.name = "KU100_LowBattPanel"
    panel.scale = (0.028, 0.016, 0.008)
    panel.location = b_loc - b_norm * 0.0015
    panel.rotation_euler = b_quat.to_euler()
    panel.data.materials.append(mat_recess)
    created.append(panel)

    bpy.ops.mesh.primitive_cube_add(size=1.0)
    sw = bpy.context.active_object
    sw.name = "KU100_PowerSwitch"
    sw.scale = (0.016, 0.0055, 0.004)
    sw.location = b_loc + b_quat @ Vector((0.0, 0.003, 0.0026))
    sw.rotation_euler = b_quat.to_euler()
    sw.data.materials.append(mat_knob)
    created.append(sw)

    bpy.ops.mesh.primitive_uv_sphere_add(segments=14, ring_count=10, radius=0.0018)
    led = bpy.context.active_object
    led.name = "KU100_LowBattLED"
    led.location = b_loc + b_quat @ Vector((-0.0045, -0.0028, 0.0028))
    led.data.materials.append(mat_led)
    created.append(led)

    print(f"[rear] added 2 Neumann rotary knobs + LOW BATT panel ({len(created)} parts)")
    return created


def add_studio_stand(head_obj: bpy.types.Object) -> list[bpy.types.Object]:
    """在裁掉粗糙支撑杆的头底，装配精密 CNC 阳极氧化黑铝支架颈柱与重型圆盘底座。"""
    _, mn, _, _ = get_bbox_stats(head_obj)
    neck_top_z = float(mn[2]) + 0.010

    def make_metal_mat(name: str, color, metallic: float, roughness: float):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        return mat

    mat_anodized = make_metal_mat("KU100_Stand_Anodized", (0.045, 0.048, 0.052), 0.78, 0.36)
    mat_steel = make_metal_mat("KU100_Stand_Steel", (0.55, 0.56, 0.58), 0.92, 0.24)

    created = []
    # 颈底压紧圆盘（干净遮盖底部接缝）
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=48,
        radius=0.046,
        depth=0.012,
        location=(0.0, -0.004, neck_top_z - 0.005),
    )
    skirt = bpy.context.active_object
    skirt.name = "KU100_Stand_Skirt"
    skirt.data.materials.append(mat_anodized)
    bpy.ops.object.shade_smooth()
    created.append(skirt)

    # 主立柱 (类似原厂麦克风杆)
    stem_h = 0.056
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=48,
        radius=0.016,
        depth=stem_h,
        location=(0.0, 0.0, neck_top_z - stem_h * 0.5),
    )
    stem = bpy.context.active_object
    stem.name = "KU100_Stand_Stem"
    stem.data.materials.append(mat_anodized)
    bpy.ops.object.shade_smooth()
    created.append(stem)

    # 顶口拉丝不锈钢锁紧环
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=48,
        radius=0.020,
        depth=0.008,
        location=(0.0, 0.0, neck_top_z - 0.008),
    )
    collar = bpy.context.active_object
    collar.name = "KU100_Stand_Collar"
    collar.data.materials.append(mat_steel)
    bpy.ops.object.shade_smooth()
    created.append(collar)

    # 重型圆盘底座
    base_z = neck_top_z - stem_h - 0.007
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=64,
        radius=0.095,
        depth=0.014,
        location=(0.0, 0.0, base_z),
    )
    base = bpy.context.active_object
    base.name = "KU100_Stand_Base"
    base.data.materials.append(mat_anodized)
    bpy.ops.object.shade_smooth()
    created.append(base)

    # 底座细金属倒角边环
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=64,
        radius=0.0962,
        depth=0.0024,
        location=(0.0, 0.0, base_z + 0.0055),
    )
    trim = bpy.context.active_object
    trim.name = "KU100_Stand_Trim"
    trim.data.materials.append(mat_steel)
    bpy.ops.object.shade_smooth()
    created.append(trim)

    print(f"[stand] added CNC anodized studio stand (neck_top_z={neck_top_z:.4f}, base_z={base_z:.4f})")
    return created


def smooth_normals(obj: bpy.types.Object) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.shade_smooth()
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    obj.data.calc_loop_triangles()
    print(f"[mesh] head: {len(obj.data.vertices)} verts, {len(obj.data.loop_triangles)} tris")


def measure_three_coords(head_obj: bpy.types.Object, stand_objs: list[bpy.types.Object]) -> dict:
    verts, _, _, _ = get_bbox_stats(head_obj)
    tv = np.column_stack([verts[:, 0], verts[:, 2], -verts[:, 1]])
    tmn = tv.min(axis=0)
    tmx = tv.max(axis=0)

    # 包含底座的整体 minY
    all_min_y = float(tmn[1])
    for s in stand_objs:
        sv, _, _, _ = get_bbox_stats(s)
        stv_y = sv[:, 2] + float(s.location.z)
        all_min_y = min(all_min_y, float(stv_y.min()))

    left_ear = tv[tv[:, 0] < tmn[0] * 0.88]
    right_ear = tv[tv[:, 0] > tmx[0] * 0.88]

    def ear_center(arr: np.ndarray, fallback_x: float) -> list[float]:
        if len(arr) < 10:
            return [round(fallback_x, 4), 0.0, 0.0]
        sign = -1.0 if fallback_x < 0 else 1.0
        outer_x = float(np.percentile(arr[:, 0], 5 if sign < 0 else 95))
        return [
            round(outer_x - sign * 0.011, 4),
            round(float(np.median(arr[:, 1])), 4),
            round(float(np.median(arr[:, 2])), 4),
        ]

    lc = ear_center(left_ear, float(tmn[0]))
    rc = ear_center(right_ear, float(tmx[0]))
    return {
        "source": "Neumann KU 100 official studio photo (TRELLIS Image-to-3D + Blender 5.0 Nextel calibrated)",
        "coordinateSystem": "+X right ear, +Y up, -Z front/face, +Z back",
        "headMinY": round(float(tmn[1]), 4),
        "headMaxY": round(float(tmx[1]), 4),
        "standMinY": round(all_min_y, 4),
        "bboxSize": {
            "width": round(float(tmx[0] - tmn[0]), 4),
            "height": round(float(tmx[1] - tmn[1]), 4),
            "depth": round(float(tmx[2] - tmn[2]), 4),
        },
        "leftEarCenter": lc,
        "rightEarCenter": rc,
        "earCanalX": round(0.5 * (abs(lc[0]) + abs(rc[0])), 4),
        "earCanalY": round(0.5 * (lc[1] + rc[1]), 4),
        "earCanalZ": round(0.5 * (lc[2] + rc[2]), 4),
        "outerEarX": round(0.5 * (abs(float(tmn[0])) + abs(float(tmx[0]))), 4),
        "headTriangles": len(head_obj.data.loop_triangles),
    }


def look_at(cam_obj: bpy.types.Object, target: Vector) -> None:
    direction = target - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def render_checks(out_4view: Path, out_ear: Path) -> None:
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "AgX"

    world = bpy.data.worlds.new("CheckWorld")
    scene.world = world
    world.use_nodes = True
    bg = next((n for n in world.node_tree.nodes if n.type == "BACKGROUND"), None)
    if bg:
        bg.inputs[0].default_value = (0.11, 0.115, 0.125, 1.0)
        bg.inputs[1].default_value = 1.25

    lights = [
        ("Key", (0.55, -0.58, 0.62), 20.0, (1.0, 0.94, 0.87)),
        ("Fill", (-0.60, -0.35, 0.35), 11.0, (0.86, 0.92, 1.0)),
        ("BackKey", (0.0, 0.68, 0.45), 18.0, (0.98, 0.95, 0.90)),
        ("RimR", (0.62, 0.32, 0.18), 10.0, (1.0, 0.90, 0.78)),
    ]
    created_objs = []
    for name, loc, energy, color in lights:
        ld = bpy.data.lights.new(name=name, type="AREA")
        ld.energy = energy
        ld.color = color
        ld.size = 0.65
        lo = bpy.data.objects.new(name=name, object_data=ld)
        lo.location = loc
        scene.collection.objects.link(lo)
        look_at(lo, Vector((0, 0, -0.02)))
        created_objs.append(lo)

    cd = bpy.data.cameras.new("CheckCam")
    cd.lens = 50
    cam = bpy.data.objects.new("CheckCam", cd)
    scene.collection.objects.link(cam)
    scene.camera = cam
    created_objs.append(cam)

    views = [
        ("front", (0.0, -0.60, -0.02), (0, 0, -0.03)),
        ("right", (0.60, 0.0, -0.02), (0, 0, -0.03)),
        ("back", (0.0, 0.60, -0.02), (0, 0, -0.03)),
        ("overview_3q", (0.34, 0.42, 0.28), (0, 0, -0.02)),
    ]
    tiles = []
    for label, pos, tgt in views:
        cam.location = pos
        look_at(cam, Vector(tgt))
        tmp = CACHE_DIR / f"_check_{label}.png"
        scene.render.filepath = str(tmp)
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(str(tmp))
        arr = np.empty(img.size[0] * img.size[1] * 4, dtype=np.float32)
        img.pixels.foreach_get(arr)
        arr = arr.reshape(img.size[1], img.size[0], 4)
        if label == "front":
            arr[-10:, :, :3] = (0.88, 0.64, 0.36)
        elif label == "right":
            arr[-10:, :, :3] = (0.48, 0.72, 0.75)
        elif label == "back":
            arr[-10:, :, :3] = (0.65, 0.55, 0.85)
        else:
            arr[-10:, :, :3] = (0.52, 0.80, 0.56)
        tiles.append(arr)
        bpy.data.images.remove(img)
        tmp.unlink(missing_ok=True)

    top = np.concatenate([tiles[0], tiles[1]], axis=1)
    bottom = np.concatenate([tiles[2], tiles[3]], axis=1)
    full = np.concatenate([bottom, top], axis=0)
    h, w, _ = full.shape
    out_img = bpy.data.images.new("orientation_check", width=w, height=h, alpha=True)
    out_img.pixels.foreach_set(full.ravel())
    out_img.filepath_raw = str(out_4view)
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)

    # 额外渲染一张右耳特写
    scene.render.resolution_x = 640
    scene.render.resolution_y = 640
    cd.lens = 65
    cam.location = (0.28, -0.05, 0.02)
    look_at(cam, Vector((0.08, 0.0, 0.0)))
    scene.render.filepath = str(out_ear)
    bpy.ops.render.render(write_still=True)

    for co in created_objs:
        bpy.data.objects.remove(co, do_unlink=True)
    print(f"[render] saved {out_4view} and {out_ear}")


def export_glb(out_path: Path) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    kwargs = dict(
        filepath=str(out_path),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
    )
    try:
        bpy.ops.export_scene.gltf(**kwargs, export_image_format="JPEG", export_jpeg_quality=92)
    except TypeError:
        bpy.ops.export_scene.gltf(**kwargs)
    print(f"[export] {out_path} ({out_path.stat().st_size / (1024 * 1024):.2f} MB)")


def main() -> None:
    opts = parse_args()
    clear_scene()
    head_obj = import_and_join(RAW_GLB)

    if opts["trim_pole"]:
        trim_bottom_pole(head_obj, opts["pole_cut_frac"])

    if any(abs(opts[k]) > 1e-4 for k in ("yaw_deg", "pitch_deg", "roll_deg")):
        head_obj.rotation_euler = Euler(
            (math.radians(opts["pitch_deg"]), math.radians(opts["roll_deg"]), math.radians(opts["yaw_deg"])),
            "XYZ",
        )
        bpy.context.view_layer.update()
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)

    scale_by_width_and_center(head_obj, opts["target_width"])
    refine_ku100_material(head_obj, export_albedo=opts["export_albedo"])
    smooth_normals(head_obj)
    add_rear_controls(head_obj)

    stand_objs = add_studio_stand(head_obj) if opts["add_studio_base"] else []
    meta = measure_three_coords(head_obj, stand_objs)
    print("[meta]", json.dumps(meta, ensure_ascii=False, indent=2))

    render_checks(CHECK_PNG, EAR_CHECK_PNG)

    if not opts["no_export"]:
        export_glb(OUT_GLB)
        OUT_META.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[export] {OUT_META}")


if __name__ == "__main__":
    main()
