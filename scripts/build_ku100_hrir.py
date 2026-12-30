"""
离线编译 TH Köln Audio Group Neumann KU100 近场实测 SOFA 数据集为网页紧凑二进制包：
- public/acoustics/ku100_nf_hrir.bin  (Int16 little-endian, shape [R, D, 2, T])
- public/acoustics/ku100_nf_hrir.json (元数据 + 单位方向向量 + QA 声学指标)

数据源（CC-BY-4.0 / TH Köln Audio Group, Arend et al.）:
- HRIR_CIRC360_NF025.sofa (0.25 m, 360° horizontal)
- HRIR_L2702_NF050.sofa   (0.50 m, 2702 Lebedev 3D)
- HRIR_L2702_NF100.sofa   (1.00 m, 2702 Lebedev 3D)
- HRIR_L2702_NF150.sofa   (1.50 m, 2702 Lebedev 3D)

坐标系转换：
- SOFA spherical: az_deg CCW from front (0°=front, +90°=left, 270°/-90°=right), el_deg
- AsimR / Three.js / Web Audio right-handed: +X right ear, +Y up, -Z front, +Z back
  ux = -cos(el) * sin(az), uy = sin(el), uz = -cos(el) * cos(az)
"""

from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path
from typing import Any

import h5py
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "scripts" / ".hrir_cache"
OUT_DIR = ROOT / "public" / "acoustics"
OUT_BIN = OUT_DIR / "ku100_nf_hrir.bin"
OUT_JSON = OUT_DIR / "ku100_nf_hrir.json"

BASE_URL = "https://raw.githubusercontent.com/AudioGroupCologne/SUpDEq/master/materials/HRIRs_ref"
SOFA_FILES = {
    0.25: "HRIR_CIRC360_NF025.sofa",
    0.50: "HRIR_L2702_NF050.sofa",
    1.00: "HRIR_L2702_NF100.sofa",
    1.50: "HRIR_L2702_NF150.sofa",
}

TARGET_SR = 48000
TARGET_TAPS = 128


def download_sofa(filename: str) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    dst = CACHE_DIR / filename
    if dst.exists() and dst.stat().st_size > 100_000:
        try:
            with h5py.File(dst, "r"):
                pass
            print(f"[cache hit] {filename}: {dst.stat().st_size / 1024:.1f} KB")
            return dst
        except Exception:
            print(f"[cache invalid] removing truncated {filename}")
            dst.unlink(missing_ok=True)
    url = f"{BASE_URL}/{filename}"
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    print(f"[download] {filename} ...")
    last_err: Exception | None = None
    # 优先走 gh api raw（本机 TLS 更稳定），失败再回退 curl.exe
    for attempt in range(1, 3):
        try:
            raw = subprocess.check_output(
                [
                    "gh",
                    "api",
                    "-H",
                    "Accept: application/vnd.github.raw",
                    f"repos/AudioGroupCologne/SUpDEq/contents/materials/HRIRs_ref/{filename}",
                ],
                timeout=90,
            )
            tmp.write_bytes(raw)
            with h5py.File(tmp, "r"):
                pass
            tmp.replace(dst)
            break
        except Exception as gh_exc:
            tmp.unlink(missing_ok=True)
            last_err = gh_exc
            print(f"[retry {attempt}] gh api failed ({gh_exc}), trying curl.exe ...")
            try:
                subprocess.run(
                    ["curl.exe", "-f", "-s", "-L", "--max-time", "90", url, "-o", str(tmp)],
                    check=True,
                )
                with h5py.File(tmp, "r"):
                    pass
                tmp.replace(dst)
                break
            except Exception as exc:
                tmp.unlink(missing_ok=True)
                last_err = exc
                print(f"[retry {attempt}] curl.exe failed: {exc}")
    else:
        raise RuntimeError(f"Failed to download {filename}: {last_err}")

    if not dst.exists() or dst.stat().st_size < 100_000:
        raise RuntimeError(f"Downloaded {filename} looks too small: {dst.stat().st_size if dst.exists() else 0} bytes")
    print(f"[downloaded] {filename}: {dst.stat().st_size / 1024:.1f} KB")
    return dst


def sofa_to_three_vec(az_deg: np.ndarray | float, el_deg: np.ndarray | float) -> np.ndarray:
    az = np.radians(az_deg)
    el = np.radians(el_deg)
    ux = -np.cos(el) * np.sin(az)
    uy = np.sin(el)
    uz = -np.cos(el) * np.cos(az)
    return np.stack([ux, uy, uz], axis=-1).astype(np.float64)


def load_sofa(path: Path) -> dict[str, Any]:
    with h5py.File(path, "r") as f:
        sr = float(np.array(f["Data.SamplingRate"]).reshape(-1)[0])
        pos = np.array(f["SourcePosition"], dtype=np.float64)  # [M, 3]: az, el, r
        ir = np.array(f["Data.IR"], dtype=np.float64)  # [M, R=2, N]
        pos_type = f["SourcePosition"].attrs.get("Type", b"spherical")
        if isinstance(pos_type, bytes):
            pos_type = pos_type.decode("utf-8", errors="ignore")
    if abs(sr - TARGET_SR) > 1.0:
        raise RuntimeError(f"Expected {TARGET_SR} Hz in {path.name}, got {sr}")
    if ir.shape[1] != 2:
        raise RuntimeError(f"Expected 2 ear channels in {path.name}, got {ir.shape}")
    vecs = sofa_to_three_vec(pos[:, 0], pos[:, 1])
    norms = np.linalg.norm(vecs, axis=1, keepdims=True)
    vecs = vecs / np.maximum(norms, 1e-12)
    return {
        "name": path.name,
        "sr": sr,
        "pos_type": pos_type,
        "pos": pos,
        "vecs": vecs,
        "ir": ir,
        "raw_taps": ir.shape[2],
    }


def window_ir(ir: np.ndarray, target_taps: int = TARGET_TAPS) -> np.ndarray:
    """截取/补齐到 target_taps，并在末端 12 个采样施加余弦淡出。"""
    n = ir.shape[-1]
    if n >= target_taps:
        out = ir[..., :target_taps].copy()
    else:
        pad = np.zeros((*ir.shape[:-1], target_taps - n), dtype=ir.dtype)
        out = np.concatenate([ir, pad], axis=-1)
    fade_len = 12
    t = np.linspace(0.0, math.pi, fade_len, dtype=np.float64)
    win = 0.5 * (1.0 + np.cos(t))
    out[..., -fade_len:] *= win
    return out


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x) + 1e-18))


def estimate_onset(x: np.ndarray, frac: float = 0.12) -> float:
    ax = np.abs(x)
    pk = float(np.max(ax))
    if pk < 1e-10:
        return 0.0
    thr = pk * frac
    idx = int(np.argmax(ax >= thr))
    if idx > 0 and ax[idx] > ax[idx - 1]:
        prev_v = float(ax[idx - 1])
        cur_v = float(ax[idx])
        return (idx - 1) + (thr - prev_v) / max(1e-12, cur_v - prev_v)
    return float(idx)


def fractional_shift(x: np.ndarray, shift_samples: float) -> np.ndarray:
    """线性时域分数延迟移位（正数向后延迟，负数提前）。"""
    n = x.shape[0]
    idx = np.arange(n, dtype=np.float64) - shift_samples
    return np.interp(idx, np.arange(n, dtype=np.float64), x, left=0.0, right=0.0)


def nearest_index(vecs: np.ndarray, target_vec: np.ndarray) -> int:
    dots = vecs @ target_vec
    return int(np.argmax(dots))


def build_grid() -> list[tuple[float, float]]:
    """
    构建紧凑 3D 球面采样网格（总计 146 方向，赤道每 10°）。
    返回 (az_deg_three, el_deg_three) 列表，这里 az=0° 对应 -Z (正前), +90° 对应 +X (右耳)。
    """
    grid: list[tuple[float, float]] = []
    # el = 0°: 36 points
    for az in range(0, 360, 10):
        grid.append((float(az), 0.0))
    # el = ±15°: 24 points each
    for el in (-15.0, 15.0):
        for az in range(0, 360, 15):
            grid.append((float(az), el))
    # el = ±30°: 18 points each
    for el in (-30.0, 30.0):
        for az in range(0, 360, 20):
            grid.append((float(az), el))
    # el = ±60°: 12 points each
    for el in (-60.0, 60.0):
        for az in range(0, 360, 30):
            grid.append((float(az), el))
    # poles: 2 points
    grid.append((0.0, 90.0))
    grid.append((0.0, -90.0))
    return grid


def three_azel_to_vec(az_deg: float, el_deg: float) -> np.ndarray:
    """AsimR 方位角定义：az=0° 正前(-Z), +90° 右耳(+X), 180° 后脑(+Z), 270° 左耳(-X)。"""
    az = math.radians(az_deg)
    el = math.radians(el_deg)
    return np.array(
        [math.cos(el) * math.sin(az), math.sin(el), -math.cos(el) * math.cos(az)],
        dtype=np.float64,
    )


def measure_lateral(ds: dict[str, Any], label: str) -> dict[str, float]:
    right_vec = np.array([1.0, 0.0, 0.0], dtype=np.float64)
    idx = nearest_index(ds["vecs"], right_vec)
    ir = window_ir(ds["ir"][idx])
    r_l = rms(ir[0])
    r_r = rms(ir[1])
    ratio = r_r / max(r_l, 1e-12)
    ild_db = 20.0 * math.log10(max(ratio, 1e-12))
    onset_l = estimate_onset(ir[0])
    onset_r = estimate_onset(ir[1])
    itd_us = (onset_l - onset_r) / TARGET_SR * 1e6
    print(
        f"[QA {label}] idx={idx} vec={np.round(ds['vecs'][idx], 3)} "
        f"RMS(R)/RMS(L)={ratio:.2f} ILD={ild_db:+.2f}dB "
        f"onsetL={onset_l:.2f} onsetR={onset_r:.2f} ITD={itd_us:+.1f}us raw_taps={ds['raw_taps']}"
    )
    if ratio <= 3.5:
        raise AssertionError(
            f"Coordinate sanity check FAILED for {label}: RMS(R)/RMS(L)={ratio:.2f} <= 3.5"
        )
    if onset_r >= onset_l:
        raise AssertionError(
            f"ITD sanity check FAILED for {label}: onsetR={onset_r:.2f} >= onsetL={onset_l:.2f}"
        )
    return {
        "rmsRatioRL": round(ratio, 3),
        "ildDb": round(ild_db, 2),
        "itdUs": round(itd_us, 1),
        "onsetLeftSamples": round(onset_l, 2),
        "onsetRightSamples": round(onset_r, 2),
        "rawTaps": int(ds["raw_taps"]),
    }


def main() -> None:
    datasets: dict[float, dict[str, Any]] = {}
    for r, fn in SOFA_FILES.items():
        path = download_sofa(fn)
        datasets[r] = load_sofa(path)
        print(
            f"[loaded] r={r:.2f}m {fn}: M={datasets[r]['ir'].shape[0]} "
            f"N={datasets[r]['raw_taps']} type={datasets[r]['pos_type']}"
        )

    qa: dict[str, Any] = {}
    for r in (0.25, 0.50, 1.00, 1.50):
        qa[f"r_{r:.2f}m"] = measure_lateral(datasets[r], f"r={r:.2f}m")

    grid = build_grid()
    dirs = np.stack([three_azel_to_vec(az, el) for az, el in grid], axis=0)  # [D, 3]
    radii = [0.25, 0.50, 1.00, 1.50]
    D = len(grid)
    out_table = np.zeros((len(radii), D, 2, TARGET_TAPS), dtype=np.float64)

    # 填充 0.50 / 1.00 / 1.50 m 全三维球面（最近邻 L2702，最大角误差 < 1.8°，无时域梳状模糊）
    for ri, r in enumerate(radii):
        if r == 0.25:
            continue
        ds = datasets[r]
        for di in range(D):
            idx = nearest_index(ds["vecs"], dirs[di])
            out_table[ri, di] = window_ir(ds["ir"][idx])

    # 填充 0.25 m：赤道直接用 CIRC360_NF025；非赤道用 L2702_NF050 叠加同方位角 0.25/0.50m 实测宽带增益与 ITD 偏移
    ds025 = datasets[0.25]
    ds050 = datasets[0.50]
    for di, (az, el) in enumerate(grid):
        vec_h = three_azel_to_vec(az, 0.0)
        idx25_h = nearest_index(ds025["vecs"], vec_h)
        ir25_h = window_ir(ds025["ir"][idx25_h])
        if abs(el) < 1e-6:
            out_table[0, di] = ir25_h
        else:
            idx50_h = nearest_index(ds050["vecs"], vec_h)
            ir50_h = window_ir(ds050["ir"][idx50_h])
            ir50_el = out_table[1, di]
            cos_el = max(0.0, math.cos(math.radians(el)))
            # 按仰角余弦平滑把赤道近场增益/ITD 偏移收敛到头顶/正下方对称比例
            avg_ratio = 0.5 * (
                rms(ir25_h[0]) / max(rms(ir50_h[0]), 1e-12)
                + rms(ir25_h[1]) / max(rms(ir50_h[1]), 1e-12)
            )
            for ch in range(2):
                ear_ratio = rms(ir25_h[ch]) / max(rms(ir50_h[ch]), 1e-12)
                gain_ratio = float(np.clip(avg_ratio + (ear_ratio - avg_ratio) * cos_el, 0.5, 3.2))
                dt_samples = (estimate_onset(ir25_h[ch]) - estimate_onset(ir50_h[ch])) * cos_el
                dt_samples = float(np.clip(dt_samples, -6.0, 6.0))
                out_table[0, di, ch] = fractional_shift(ir50_el[ch], dt_samples) * gain_ratio

    # 全局归一化：让 0.50m 正前方向 (0, 0, -1) 双耳平均宽带增益 = 1.0 (0 dB)，完整保留 4 层距离衰减/近场增强物理关系
    front_idx = nearest_index(dirs, np.array([0.0, 0.0, -1.0]))
    front_050 = out_table[1, front_idx]
    # 使用频域宽带平均幅值（避免脉冲峰值缩放受单点相位影响）
    spec_l = np.abs(np.fft.rfft(front_050[0], n=512))
    spec_r = np.abs(np.fft.rfft(front_050[1], n=512))
    band_ref = float(np.mean(0.5 * (spec_l[4:192] + spec_r[4:192])))
    global_scale = 1.0 / max(band_ref, 1e-12)
    out_table *= global_scale

    # 量化为 Int16（保留最大值余量）
    abs_max = float(np.max(np.abs(out_table)))
    int16_scale = abs_max / 32000.0
    quant = np.clip(np.round(out_table / max(int16_scale, 1e-12)), -32767, 32767).astype("<i2")

    # 打印跨距离壳体增益对比
    shell_rms = [
        round(0.5 * (rms(out_table[ri, front_idx, 0]) + rms(out_table[ri, front_idx, 1])), 4)
        for ri in range(len(radii))
    ]
    print("[shell front RMS after norm]", dict(zip(radii, shell_rms)))
    print(f"[quant] abs_max={abs_max:.4f} int16_scale={int16_scale:.8f} bytes={quant.nbytes}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    OUT_BIN.write_bytes(quant.tobytes())

    meta = {
        "version": 1,
        "sampleRate": TARGET_SR,
        "taps": TARGET_TAPS,
        "radii": radii,
        "directionCount": D,
        "layout": "[radius, direction, ear(0=L,1=R), tap] Int16 LE",
        "coordinateSystem": "+X right ear, +Y up, -Z front, +Z back",
        "int16Scale": int16_scale,
        "binaryFile": "/acoustics/ku100_nf_hrir.bin",
        "binaryBytes": int(quant.nbytes),
        "frontShellRms": dict(zip([f"{r:.2f}" for r in radii], shell_rms)),
        "directions": [[round(float(x), 5) for x in v] for v in dirs],
        "qaMetrics": qa,
        "attribution": "TH Köln Audio Group Neumann KU100 Near-Field HRIR Compilation (Arend et al., CC-BY-4.0)",
    }
    OUT_JSON.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[wrote] {OUT_BIN} ({OUT_BIN.stat().st_size / 1024:.1f} KB)")
    print(f"[wrote] {OUT_JSON} ({OUT_JSON.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
