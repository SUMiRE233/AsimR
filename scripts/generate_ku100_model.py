"""
基于 Neumann 官方高清 KU 100 实拍图进行 Image-to-3D 重建。

优先级：
1. VAST-AI/TripoSG（高几何保真度，先导出 ku100_geom.glb 再尝试 /run_texture 贴图）
2. trellis-community/TRELLIS（单图模式）
3. microsoft/TRELLIS.2（resolution=512 轻量模式）

所有中间参考图与未校准原始模型保存在 scripts/.model_cache/（已被 .gitignore 排除）。
"""

from __future__ import annotations

import shutil
import urllib.request
from pathlib import Path

from gradio_client import Client, handle_file

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".model_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
GEOM_GLB = CACHE_DIR / "ku100_geom.glb"
RAW_GLB = CACHE_DIR / "ku100_raw.glb"

OFFICIAL_IMAGES = {
    "diagonal.png": "https://assets.sennheiser.com/assets/KU-100-Diagonal_Neumann-Dummy-Head_M.png/Zz00OWY0OWJiNGU3YWIxMWYwYWUzMDdhZWFhOWMzNzY0YQ==",
    "frontal.jpg": "https://assets.sennheiser.com/assets/KU-100-Frontal_Neumann-Dummy-Head_G.jpg/Zz03MjNhNWE3MmU3YzUxMWYwYjViMzc2OGVlOGU5N2FlYQ==",
    "side.jpg": "https://assets.sennheiser.com/assets/KU-100-Side_Neumann-Dummy-Head_G.jpg/Zz03NWQ1ZDlmZWU3YzUxMWYwYTg4MDdhZWFhOWMzNzY0YQ==",
    "back.jpg": "https://assets.sennheiser.com/assets/KU-100-Back_Neumann-Dummy-Head_G.jpg/Zz03MDc0MjZkY2U3YzUxMWYwYWE5OGVhNTViNWQyZmI4Ng==",
    "ear.jpg": "https://assets.sennheiser.com/assets/KU-100-Ear_Neumann-Dummy-Head_G.jpg/Zz03MTUxNGEwOGU3YzUxMWYwOTllMjdhZWFhOWMzNzY0YQ==",
}


def download_refs() -> dict[str, Path]:
    paths: dict[str, Path] = {}
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
    for name, url in OFFICIAL_IMAGES.items():
        dst = CACHE_DIR / name
        if not dst.exists() or dst.stat().st_size < 4096:
            print(f"[download] {name} ...")
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=20) as resp:
                dst.write_bytes(resp.read())
        print(f"[ref OK] {name}: {dst.stat().st_size / 1024:.1f} KB")
        paths[name] = dst
    return paths


def extract_local_path(val) -> Path | None:
    if isinstance(val, str) and Path(val).exists():
        return Path(val)
    if isinstance(val, dict):
        p = val.get("path") or val.get("value")
        if isinstance(p, str) and Path(p).exists():
            return Path(p)
    if isinstance(val, (list, tuple)):
        for item in val:
            found = extract_local_path(item)
            if found and found.suffix.lower() in (".glb", ".gltf", ".png", ".jpg", ".webp"):
                return found
    return None


def try_triposg(diagonal_path: Path) -> bool:
    print("\n=== Priority 1: VAST-AI/TripoSG ===")
    try:
        client = Client("VAST-AI/TripoSG")
        try:
            client.predict(api_name="/start_session")
        except Exception as exc:
            print(f"[info] /start_session skipped: {exc}")

        print("[TripoSG] /run_segmentation ...")
        seg_res = client.predict(
            image=handle_file(str(diagonal_path)),
            api_name="/run_segmentation",
        )
        seg_path = extract_local_path(seg_res) or diagonal_path
        print(f"[TripoSG] segmented -> {seg_path}")

        print("[TripoSG] /image_to_3d (steps=50, guidance=7.0, target_face_num=80000) ...")
        geom_res = client.predict(
            image=handle_file(str(seg_path)),
            seed=42,
            num_inference_steps=50,
            guidance_scale=7.0,
            simplify=True,
            target_face_num=80000,
            api_name="/image_to_3d",
        )
        geom_path = extract_local_path(geom_res)
        if geom_path is None:
            print(f"[TripoSG] unexpected geometry output: {geom_res}")
            return False
        shutil.copy2(geom_path, GEOM_GLB)
        print(f"[TripoSG GEOM OK] {GEOM_GLB} ({GEOM_GLB.stat().st_size / (1024*1024):.2f} MB)")

        try:
            print("[TripoSG] /run_texture ...")
            tex_res = client.predict(
                image=handle_file(str(seg_path)),
                mesh_path=handle_file(str(GEOM_GLB)),
                seed=42,
                api_name="/run_texture",
            )
            tex_path = extract_local_path(tex_res)
            if tex_path is not None and tex_path.stat().st_size > 100_000:
                shutil.copy2(tex_path, RAW_GLB)
                print(
                    f"[TripoSG TEXTURED SUCCESS] {RAW_GLB} "
                    f"({RAW_GLB.stat().st_size / (1024*1024):.2f} MB)"
                )
                return True
            print(f"[TripoSG] /run_texture returned unexpected value: {tex_res}")
        except Exception as tex_exc:
            print(f"[TripoSG] /run_texture failed/timed out, falling back to geometry mesh: {tex_exc}")

        shutil.copy2(GEOM_GLB, RAW_GLB)
        print(
            f"[TripoSG GEOM-ONLY SUCCESS] {RAW_GLB} "
            f"({RAW_GLB.stat().st_size / (1024*1024):.2f} MB) (material will be built in Blender)"
        )
        return True
    except Exception as exc:
        print(f"[TripoSG FAILED] {exc}")
        return False


def try_trellis_single(diagonal_path: Path) -> bool:
    print("\n=== Priority 2: trellis-community/TRELLIS (single-image) ===")
    try:
        client = Client("trellis-community/TRELLIS")
        try:
            client.predict(api_name="/start_session")
        except Exception as exc:
            print(f"[info] /start_session skipped: {exc}")

        print("[TRELLIS] /preprocess_image ...")
        pre_single = client.predict(
            image=handle_file(str(diagonal_path)),
            api_name="/preprocess_image",
        )
        pre_single_path = extract_local_path(pre_single) or diagonal_path

        print("[TRELLIS] /generate_and_extract_glb (multiimages=[], mesh_simplify=0.92, tex=1024) ...")
        res = client.predict(
            image=handle_file(str(pre_single_path)),
            multiimages=[],
            seed=42,
            ss_guidance_strength=7.5,
            ss_sampling_steps=12,
            slat_guidance_strength=3.0,
            slat_sampling_steps=12,
            multiimage_algo="stochastic",
            mesh_simplify=0.92,
            texture_size=1024,
            api_name="/generate_and_extract_glb",
        )
        glb_path = extract_local_path(res)
        if glb_path is None:
            print(f"[TRELLIS] unexpected output: {res}")
            return False
        shutil.copy2(glb_path, RAW_GLB)
        print(f"[TRELLIS SUCCESS] {RAW_GLB} ({RAW_GLB.stat().st_size / (1024*1024):.2f} MB)")
        return True
    except Exception as exc:
        print(f"[TRELLIS FAILED] {exc}")
        return False


def try_trellis2_512(diagonal_path: Path) -> bool:
    print("\n=== Priority 3: microsoft/TRELLIS.2 (resolution=512) ===")
    try:
        client = Client("microsoft/TRELLIS.2")
        try:
            client.predict(api_name="/start_session")
        except Exception as exc:
            print(f"[info] /start_session skipped: {exc}")

        print("[TRELLIS.2] /preprocess_image ...")
        pre = client.predict(
            input=handle_file(str(diagonal_path)),
            api_name="/preprocess_image",
        )
        pre_path = extract_local_path(pre) or diagonal_path
        print(f"[TRELLIS.2] preprocessed -> {pre_path}")

        print("[TRELLIS.2] /generate_glb (resolution=512, decimation=100000, tex=1024) ...")
        res = client.predict(
            image=handle_file(str(pre_path)),
            seed=42,
            resolution="512",
            ss_guidance_strength=7.5,
            ss_guidance_rescale=0.7,
            ss_sampling_steps=12,
            ss_rescale_t=5.0,
            shape_slat_guidance_strength=7.5,
            shape_slat_guidance_rescale=0.5,
            shape_slat_sampling_steps=12,
            shape_slat_rescale_t=3.0,
            tex_slat_guidance_strength=1.0,
            tex_slat_guidance_rescale=0.0,
            tex_slat_sampling_steps=12,
            tex_slat_rescale_t=3.0,
            decimation_target=100000,
            texture_size=1024,
            api_name="/generate_glb",
        )
        glb_path = extract_local_path(res)
        if glb_path is None:
            print(f"[TRELLIS.2] unexpected output: {res}")
            return False
        shutil.copy2(glb_path, RAW_GLB)
        print(f"[TRELLIS.2 SUCCESS] {RAW_GLB} ({RAW_GLB.stat().st_size / (1024*1024):.2f} MB)")
        return True
    except Exception as exc:
        print(f"[TRELLIS.2 FAILED] {exc}")
        return False


def main() -> None:
    refs = download_refs()
    if RAW_GLB.exists() and RAW_GLB.stat().st_size > 100_000:
        print(f"[cache hit] {RAW_GLB} ({RAW_GLB.stat().st_size / (1024*1024):.2f} MB)")
        return

    if try_triposg(refs["diagonal.png"]):
        return
    if try_trellis_single(refs["diagonal.png"]):
        return
    if try_trellis2_512(refs["diagonal.png"]):
        return
    raise SystemExit("ALL_3D_SPACES_FAILED")


if __name__ == "__main__":
    main()
