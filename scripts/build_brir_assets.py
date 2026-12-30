"""
离线 HTTP Range 切片提取 RWTH Aachen AIR v1.4 数据库（MIT License）中的 4 组真实人头麦双耳房间脉冲响应（BRIR）：
- public/acoustics/brir_booth.wav     (录音棚 Booth, 1m, ~0.28s)
- public/acoustics/brir_study.wav     (静谧书房 Office, 2m, ~0.52s)
- public/acoustics/brir_stairway.wav  (瓷砖回廊 Stairway, 2m, ~0.95s)
- public/acoustics/brir_hall.wav      (木质厅堂 Lecture, 4m, ~0.90s)
- public/acoustics/brir_manifest.json

遵循 AIR load_air.m 官方通道约定：
- 文件名格式: air_binaural_<room>_<channel>_<head>_<rir_no>[_<az>].mat
- channel: '0' = RIGHT 右耳, '1' = LEFT 左耳
- head:    '1' = WITH dummy head（真实人头麦测量）

声学处理：
- 自动定位直达声峰值，切除 0 .. peak + 2.5ms 的直达声尖峰并施加 2.5ms half-Hann 起音窗，
  避免与 Path A（KU100 NF-HRIR）直达声叠加产生梳状滤波。
- 在 9kHz 以上施加柔和 -2.5dB 高架阻尼，并按双耳积分能量归一化使不同房间切换响度一致。
"""

from __future__ import annotations

import json
import math
import struct
import subprocess
import zlib
from pathlib import Path
from typing import Any

import numpy as np
import scipy.io
import soundfile as sf
from scipy import signal

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "scripts" / ".hrir_cache" / "air"
OUT_DIR = ROOT / "public" / "acoustics"
MANIFEST_PATH = OUT_DIR / "brir_manifest.json"

ZIP_URL = "https://openslr.magicdatatech.com/resources/20/air_database_release_1_4.zip"
ZIP_SIZE = 175639439
TARGET_SR = 48000

ROOMS: list[dict[str, Any]] = [
    {
        "id": "booth",
        "label": "录音棚",
        "left": "AIR_1_4/air_binaural_booth_1_1_2.mat",
        "right": "AIR_1_4/air_binaural_booth_0_1_2.mat",
        "tail_sec": 0.28,
        "target_rms_gain": 0.52,
        "note": "紧凑吸音控制室（1m，RT60≈0.12s）",
    },
    {
        "id": "study",
        "label": "静谧书房",
        "left": "AIR_1_4/air_binaural_office_1_1_2.mat",
        "right": "AIR_1_4/air_binaural_office_0_1_2.mat",
        "tail_sec": 0.52,
        "target_rms_gain": 0.55,
        "note": "私密居家书房（2m，RT60≈0.37s）",
    },
    {
        "id": "stairway",
        "label": "瓷砖回廊",
        "left": "AIR_1_4/air_binaural_stairway_1_1_2_0.mat",
        "right": "AIR_1_4/air_binaural_stairway_0_1_2_0.mat",
        "tail_sec": 0.95,
        "target_rms_gain": 0.56,
        "note": "反射性瓷砖空间（2m，RT60≈0.80s）",
    },
    {
        "id": "hall",
        "label": "木质厅堂",
        "left": "AIR_1_4/air_binaural_lecture_1_1_2.mat",
        "right": "AIR_1_4/air_binaural_lecture_0_1_2.mat",
        "tail_sec": 0.90,
        "target_rms_gain": 0.56,
        "note": "温润木质阶梯厅（4m，RT60≈0.70s）",
    },
]


def fetch_range(start: int, end: int) -> bytes:
    for attempt in range(1, 3):
        try:
            return subprocess.check_output(
                ["curl.exe", "-f", "-s", "-L", "--max-time", "30", "-r", f"{start}-{end}", ZIP_URL]
            )
        except Exception:
            if attempt == 2:
                raise
    raise RuntimeError("unreachable")


def load_zip_index() -> dict[str, tuple[int, int, int, int]]:
    tail = fetch_range(ZIP_SIZE - 65536, ZIP_SIZE - 1)
    eocd = tail.rfind(b"PK\x05\x06")
    if eocd < 0:
        raise RuntimeError("Could not locate ZIP EOCD")
    cd_size, cd_offset = struct.unpack("<II", tail[eocd + 12 : eocd + 20])
    cd = fetch_range(cd_offset, cd_offset + cd_size - 1)
    index: dict[str, tuple[int, int, int, int]] = {}
    pos = 0
    while pos < len(cd) and cd[pos : pos + 4] == b"PK\x01\x02":
        method = struct.unpack("<H", cd[pos + 10 : pos + 12])[0]
        comp_size, uncomp_size = struct.unpack("<II", cd[pos + 20 : pos + 28])
        fn_len, ex_len, cm_len = struct.unpack("<HHH", cd[pos + 28 : pos + 34])
        lh_offset = struct.unpack("<I", cd[pos + 42 : pos + 46])[0]
        fn = cd[pos + 46 : pos + 46 + fn_len].decode("latin1")
        index[fn] = (method, comp_size, uncomp_size, lh_offset)
        pos += 46 + fn_len + ex_len + cm_len
    return index


def extract_mat(entry_name: str, index: dict[str, tuple[int, int, int, int]]) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    local_name = Path(entry_name).name
    dst = CACHE_DIR / local_name
    if dst.exists() and dst.stat().st_size > 10_000:
        print(f"[cache hit] {local_name} ({dst.stat().st_size / 1024:.1f} KB)")
        return dst
    if entry_name not in index:
        # 兼容不同角度命名回退
        raise KeyError(f"Entry {entry_name} not found in AIR ZIP")
    method, csz, _usz, off = index[entry_name]
    lh = fetch_range(off, off + 30 + len(entry_name) + 128)
    lf, le = struct.unpack("<HH", lh[26:30])
    data_off = off + 30 + lf + le
    raw = fetch_range(data_off, data_off + csz - 1)
    if method == 8:
        raw = zlib.decompress(raw, -15)
    tmp = dst.with_suffix(".tmp")
    tmp.write_bytes(raw)
    tmp.replace(dst)
    print(f"[extracted] {local_name} ({len(raw) / 1024:.1f} KB)")
    return dst


def load_air_mat(path: Path) -> tuple[np.ndarray, int]:
    mat = scipy.io.loadmat(str(path), squeeze_me=True, struct_as_record=False)
    h = np.asarray(mat["h_air"], dtype=np.float64).reshape(-1)
    sr = TARGET_SR
    if "air_info" in mat:
        info = mat["air_info"]
        if hasattr(info, "fs"):
            sr = int(np.asarray(info.fs).reshape(-1)[0])
    return h, sr


def high_shelf_biquad(sr: int, fc: float, gain_db: float, q: float = 0.707) -> tuple[np.ndarray, np.ndarray]:
    A = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * fc / sr
    cos_w0 = math.cos(w0)
    sin_w0 = math.sin(w0)
    alpha = sin_w0 / (2.0 * q)
    sqrt_a = math.sqrt(A)
    b0 = A * ((A + 1.0) + (A - 1.0) * cos_w0 + 2.0 * sqrt_a * alpha)
    b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cos_w0)
    b2 = A * ((A + 1.0) + (A - 1.0) * cos_w0 - 2.0 * sqrt_a * alpha)
    a0 = (A + 1.0) - (A - 1.0) * cos_w0 + 2.0 * sqrt_a * alpha
    a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cos_w0)
    a2 = (A + 1.0) - (A - 1.0) * cos_w0 - 2.0 * sqrt_a * alpha
    return np.array([b0 / a0, b1 / a0, b2 / a0]), np.array([1.0, a1 / a0, a2 / a0])


def process_room_pair(left_raw: np.ndarray, right_raw: np.ndarray, sr: int, tail_sec: float, target_energy_gain: float):
    if sr != TARGET_SR:
        g = math.gcd(sr, TARGET_SR)
        left_raw = signal.resample_poly(left_raw, TARGET_SR // g, sr // g)
        right_raw = signal.resample_poly(right_raw, TARGET_SR // g, sr // g)

    n = min(len(left_raw), len(right_raw))
    L = left_raw[:n].copy()
    R = right_raw[:n].copy()

    # 断言：确认为真实双耳立体声脉冲响应（非单声道复制）
    corr = float(np.corrcoef(L[: min(n, 24000)], R[: min(n, 24000)])[0, 1])
    rms_l_raw = float(np.sqrt(np.mean(L * L) + 1e-18))
    rms_r_raw = float(np.sqrt(np.mean(R * R) + 1e-18))
    lr_diff_db = abs(20.0 * math.log10(max(rms_l_raw, 1e-12) / max(rms_r_raw, 1e-12)))
    if abs(1.0 - corr) <= 0.05:
        raise AssertionError(f"BRIR pair appears nearly mono (corr={corr:.4f})")
    if lr_diff_db > 1.5:
        print(f"  [balance] L/R level skew {lr_diff_db:.2f} dB -> matching L/R tail RMS")
        avg_rms = 0.5 * (rms_l_raw + rms_r_raw)
        L *= avg_rms / max(rms_l_raw, 1e-12)
        R *= avg_rms / max(rms_r_raw, 1e-12)

    # 定位直达声脉冲峰值并切除直达尖峰（0 .. peak + 2.5ms），避免与 KU100 HRIR 产生梳状滤波
    peak_idx = int(max(np.argmax(np.abs(L)), np.argmax(np.abs(R))))
    strip_samples = int(0.0025 * TARGET_SR)
    start_idx = min(n - 256, peak_idx + strip_samples)
    tail_len = int(tail_sec * TARGET_SR)
    end_idx = min(n, start_idx + tail_len)
    L = L[start_idx:end_idx].copy()
    R = R[start_idx:end_idx].copy()

    # 2.5ms half-Hann 起音窗
    fade_in = min(len(L) // 4, int(0.0025 * TARGET_SR))
    if fade_in > 4:
        win_in = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, fade_in)))
        L[:fade_in] *= win_in
        R[:fade_in] *= win_in

    # 末尾 80ms 平滑淡出（保持尾部零截断爆音）
    fade_out = min(len(L) // 3, int(0.08 * TARGET_SR))
    if fade_out > 8:
        win_out = 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, fade_out)))
        L[-fade_out:] *= win_out
        R[-fade_out:] *= win_out

    # 柔和 9kHz -2.5dB 高架阻尼，带来自然温暖的 ASMR 空间尾音
    b, a = high_shelf_biquad(TARGET_SR, 9000.0, -2.5, 0.707)
    L = signal.lfilter(b, a, L)
    R = signal.lfilter(b, a, R)

    # 双耳积分能量归一化（normalize=false 的 Web Audio ConvolverNode 可直接等响度切换）
    energy = float(np.sqrt(0.5 * (np.sum(L * L) + np.sum(R * R)) + 1e-18))
    scale = target_energy_gain / max(energy, 1e-12)
    L *= scale
    R *= scale

    # 防削波保护
    pk = float(max(np.max(np.abs(L)), np.max(np.abs(R))))
    if pk > 0.96:
        clip_scale = 0.96 / pk
        L *= clip_scale
        R *= clip_scale

    stereo = np.stack([L, R], axis=1).astype(np.float32)
    stats = {
        "durationSec": round(len(L) / TARGET_SR, 3),
        "samples": int(len(L)),
        "rawSr": int(sr),
        "rawPeakIdx": peak_idx,
        "rawCorrLR": round(corr, 4),
        "rawLrDiffDb": round(lr_diff_db, 2),
        "finalPeakDbfs": round(20.0 * math.log10(max(float(np.max(np.abs(stereo))), 1e-12)), 2),
    }
    return stereo, stats


def main() -> None:
    print("[index] loading AIR_1_4 ZIP central directory ...")
    index = load_zip_index()
    print(f"[index] {len(index)} entries indexed")
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    manifest_rooms = []
    total_bytes = 0
    for room in ROOMS:
        print(f"\n=== Room: {room['id']} ({room['label']}) ===")
        p_l = extract_mat(room["left"], index)
        p_r = extract_mat(room["right"], index)
        L_raw, sr_l = load_air_mat(p_l)
        R_raw, sr_r = load_air_mat(p_r)
        if sr_l != sr_r:
            raise RuntimeError(f"Mismatched SR in {room['id']}: {sr_l} vs {sr_r}")
        stereo, stats = process_room_pair(
            L_raw, R_raw, sr_l, room["tail_sec"], room["target_rms_gain"]
        )
        out_wav = OUT_DIR / f"brir_{room['id']}.wav"
        sf.write(str(out_wav), stereo, TARGET_SR, subtype="PCM_16")
        sz = out_wav.stat().st_size
        total_bytes += sz
        print(f"[wrote] {out_wav.name}: {sz / 1024:.1f} KB | {stats}")
        manifest_rooms.append(
            {
                "id": room["id"],
                "label": room["label"],
                "url": f"/acoustics/{out_wav.name}",
                "note": room["note"],
                "sizeBytes": sz,
                "sourceLeft": room["left"],
                "sourceRight": room["right"],
                **stats,
            }
        )

    manifest = {
        "version": 1,
        "sampleRate": TARGET_SR,
        "bitDepth": 16,
        "directSoundStripped": True,
        "totalBytes": total_bytes,
        "attribution": "RWTH Aachen University AIR Database v1.4 (Jeub et al., MIT License, mirror: OpenSLR SLR20)",
        "rooms": manifest_rooms,
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[done] total BRIR WAVs: {total_bytes / 1024:.1f} KB -> {MANIFEST_PATH}")


if __name__ == "__main__":
    main()
