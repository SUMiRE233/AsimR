"""
AsimR 48kHz / 24-bit 高解析音源构建管线（v2 · 扩充高人气 ASMR 实录音源包）。

音源策略：
1. 优先从已验证 HTTP 200 的免登录直链并行拉取（本地缓存在 scripts/.audio_cache/）：
   - DIMENSHOP 素材部（专职人头麦单耳实录 32-bit Float / 16-bit WAV）：
     梵天绒球、医用棉签、棉球、魔术贴硬质耳搔、耳廓揉捏、精油耳沐推拿、洗发水绵密泡沫、
     碳酸气泡、近耳理发剪刀、猫咪贴耳呼噜。
   - Google Open Sound Library（48kHz 近场 Foley 实录 OGG）：
     化妆刷扫耳基底、竹耳勺微刮擦基底、胡桃木敲击、近场轴体打字、碎冰琉璃轻碰、窗外细雨等。
2. 关键声学防坑处理：
   - extract_dominant_capsule(): 对双声道人头麦素材提取能量更高的单侧胶囊声道，
     严禁直接 (L+R)/2 混缩以免稀释信噪比或产生相位抵消，交给前端 HRTF 实时做 3D 环绕。
   - compact_active_strokes(): 自动剔除真人录音动作间停顿空档，用 25ms 等功率交叉淡化
     拼成紧凑饱满的连续纹理，再做首尾无缝等功率循环。
3. 纯声学道具（432Hz 音叉、温热近耳吹气、深夜篝火）与网络抖动兜底项采用 48kHz 确定性物理合成。
"""

from __future__ import annotations

import concurrent.futures
import io
import json
import math
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
from scipy import signal

TARGET_SR = 48000
ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT_DIR / "public" / "audio"
CACHE_DIR = Path(__file__).resolve().parent / ".audio_cache"
OUT_DIR.mkdir(parents=True, exist_ok=True)
CACHE_DIR.mkdir(parents=True, exist_ok=True)

RNG = np.random.default_rng(20261228)

REMOTE_SOURCES: dict[str, str] = {
    # Google Open Sound Library (48kHz Foley)
    "sweeping": "https://actions.google.com/sounds/v1/household/sweeping_wooden_porch.ogg",
    "papers": "https://actions.google.com/sounds/v1/foley/papers_rustling_in_the_wind.ogg",
    "knock": "https://actions.google.com/sounds/v1/doors/knock_on_wooden_door.ogg",
    "humidifier": "https://actions.google.com/sounds/v1/water/humidifier_bubble.ogg",
    "bubbles_large": "https://actions.google.com/sounds/v1/water/large_bubbles_surfacing.ogg",
    "scissors_google": "https://actions.google.com/sounds/v1/office/scissor_snips.ogg",
    "rain": "https://actions.google.com/sounds/v1/weather/light_rain.ogg",
    "keyboard": "https://actions.google.com/sounds/v1/office/keyboard_typing_fast_close.ogg",
    "ice_glass": "https://actions.google.com/sounds/v1/household/ice_cubes_in_glass.ogg",
    # DIMENSHOP 素材部 (专职 ASMR 人头麦实录 WAV)
    "bonten": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2020/09/bonten_001_L.wav",
    "cotton_swab": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2018/04/mimikaki_008_L.wav",
    "cotton_puff": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2018/04/mimikaki_011_L.wav",
    "velcro": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2018/04/mimikaki_003_L.wav",
    "oil": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2018/05/oil_002_L.wav",
    "ear_massage": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2020/09/mimimassage_002_L.wav",
    "shampoo": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2020/09/shampoo_001.wav",
    "tansan": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2018/04/tansan_001_L.wav",
    "hasami": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2018/04/hasami_001_L.wav",
    "cat_purr": "https://oblsk.sakura.ne.jp/3d/wp-content/uploads/2020/09/neko_001.wav",
}


def db_to_lin(db: float) -> float:
    return 10.0 ** (db / 20.0)


def normalize_peak(x: np.ndarray, target_dbfs: float = -4.0) -> np.ndarray:
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak < 1e-8 or not np.isfinite(peak):
        return np.zeros_like(x, dtype=np.float32)
    gain = db_to_lin(target_dbfs) / peak
    out = (x * gain).astype(np.float32)
    return np.clip(out, -0.99, 0.99)


def extract_dominant_capsule(x: np.ndarray) -> np.ndarray:
    """
    提取双声道人头麦录音中能量更高的单侧胶囊声道，
    避免 (L+R)/2 混入另一侧头影底噪或导致双耳相位抵消。
    """
    if x.ndim == 1:
        return x.astype(np.float32)
    if x.shape[1] == 1:
        return x[:, 0].astype(np.float32)
    rms0 = float(np.sqrt(np.mean(x[:, 0].astype(np.float64) ** 2) + 1e-18))
    rms1 = float(np.sqrt(np.mean(x[:, 1].astype(np.float64) ** 2) + 1e-18))
    return (x[:, 0] if rms0 >= rms1 else x[:, 1]).astype(np.float32)


def butter_filter(x: np.ndarray, btype: str, cutoff: float | tuple[float, float], order: int = 3) -> np.ndarray:
    nyq = TARGET_SR * 0.5
    if isinstance(cutoff, tuple):
        norm = (max(10.0, cutoff[0]) / nyq, min(nyq * 0.96, cutoff[1]) / nyq)
    else:
        norm = min(max(10.0, cutoff), nyq * 0.96) / nyq
    sos = signal.butter(order, norm, btype=btype, output="sos")
    if x.ndim == 2:
        return np.stack([signal.sosfiltfilt(sos, x[:, c]) for c in range(x.shape[1])], axis=1).astype(np.float32)
    return signal.sosfiltfilt(sos, x).astype(np.float32)


def resample_to_target(x: np.ndarray, sr: int) -> np.ndarray:
    if sr == TARGET_SR:
        return x.astype(np.float32)
    gcd = math.gcd(sr, TARGET_SR)
    up = TARGET_SR // gcd
    down = sr // gcd
    if x.ndim == 2:
        return np.stack([signal.resample_poly(x[:, c], up, down) for c in range(x.shape[1])], axis=1).astype(np.float32)
    return signal.resample_poly(x, up, down).astype(np.float32)


def compact_active_strokes(
    x_mono: np.ndarray,
    target_sec: float = 7.2,
    percentile: float = 42.0,
    min_run_ms: float = 160.0,
    xfade_ms: float = 28.0,
) -> np.ndarray:
    """
    自动剔除真人录音动作间的停顿空档，提取有效发声片段并以等功率交叉淡化拼接，
    防止实时手搓道具时遇到随机断音空档。
    """
    frame_n = int(0.05 * TARGET_SR)  # 50ms 帧
    n_frames = len(x_mono) // frame_n
    if n_frames < 8:
        return x_mono
    frames = x_mono[: n_frames * frame_n].reshape(n_frames, frame_n)
    rms = np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1) + 1e-18)
    thresh = float(np.percentile(rms, percentile))
    if thresh < 1e-6:
        return x_mono

    active = rms >= thresh
    min_frames = max(2, int((min_run_ms / 1000.0) / 0.05))
    segments: list[np.ndarray] = []
    i = 0
    while i < n_frames:
        if not active[i]:
            i += 1
            continue
        j = i
        while j < n_frames and active[j]:
            j += 1
        if j - i >= min_frames:
            s = max(0, i * frame_n - frame_n // 2)
            e = min(len(x_mono), j * frame_n + frame_n // 2)
            segments.append(x_mono[s:e].astype(np.float32))
        i = j

    if not segments:
        return x_mono

    # 按顺序拼接，若长度不足目标则再循环一轮
    xf = int((xfade_ms / 1000.0) * TARGET_SR)
    out = segments[0].copy()
    need_n = int(target_sec * TARGET_SR)
    idx = 1
    while len(out) < need_n and idx < len(segments) * 3:
        nxt = segments[idx % len(segments)]
        idx += 1
        if len(nxt) <= xf * 2 or len(out) <= xf * 2:
            out = np.concatenate([out, nxt], axis=0)
            continue
        t = np.linspace(0.0, np.pi * 0.5, xf, dtype=np.float32)
        cross = out[-xf:] * np.cos(t) + nxt[:xf] * np.sin(t)
        out = np.concatenate([out[:-xf], cross, nxt[xf:]], axis=0)

    return out[: max(need_n, min(len(out), need_n + TARGET_SR))].astype(np.float32)


def equal_power_seamless_loop(x: np.ndarray, loop_sec: float, fade_sec: float = 0.65) -> np.ndarray:
    """将音频裁剪并做等功率首尾交叉淡化，生成无咔哒声的无缝循环。"""
    fade_n = int(fade_sec * TARGET_SR)
    target_n = int(loop_sec * TARGET_SR)
    need_n = target_n + fade_n
    if len(x) < need_n:
        repeats = math.ceil(need_n / max(1, len(x)))
        x = np.concatenate([x] * repeats, axis=0)
    seg = x[:need_n].copy()
    head = seg[:fade_n]
    body = seg[fade_n:target_n]
    tail = seg[target_n : target_n + fade_n]

    t = np.linspace(0.0, np.pi * 0.5, fade_n, dtype=np.float32)
    if seg.ndim == 2:
        t = t[:, None]
    cross = tail * np.cos(t) + head * np.sin(t)
    return np.concatenate([cross, body], axis=0).astype(np.float32)


def extract_best_window(x_mono: np.ndarray, window_sec: float, min_rms_percentile: float = 45.0) -> np.ndarray:
    win_n = int(window_sec * TARGET_SR)
    if len(x_mono) <= win_n:
        return x_mono
    hop = int(0.5 * TARGET_SR)
    scores: list[tuple[float, int]] = []
    for start in range(0, len(x_mono) - win_n, hop):
        chunk = x_mono[start : start + win_n]
        frame_n = TARGET_SR // 10
        n_frames = len(chunk) // frame_n
        if n_frames < 2:
            continue
        frames = chunk[: n_frames * frame_n].reshape(n_frames, frame_n)
        rms = np.sqrt(np.mean(frames**2, axis=1) + 1e-12)
        mean_rms = float(np.mean(rms))
        cv = float(np.std(rms) / (mean_rms + 1e-8))
        scores.append((mean_rms, start if cv < 0.9 else -start - 1))
    valid = [(r, s) for r, s in scores if s >= 0]
    if not valid:
        valid = [(r, abs(s + 1)) for r, s in scores]
    valid.sort(key=lambda t: t[0])
    idx = min(len(valid) - 1, max(0, int(len(valid) * (min_rms_percentile / 100.0))))
    best_start = valid[idx][1]
    return x_mono[best_start : best_start + win_n]


def detect_transients(
    x_mono: np.ndarray,
    max_count: int = 6,
    pre_ms: float = 6.0,
    dur_ms: float = 170.0,
    min_gap_ms: float = 280.0,
    threshold_ratio: float = 0.22,
) -> list[np.ndarray]:
    """基于平滑包络峰值检测切出干净的单次 Foley 瞬态切片。"""
    env_win = int(0.004 * TARGET_SR)
    env = np.convolve(np.abs(x_mono), np.ones(env_win, dtype=np.float32) / env_win, mode="same")
    peak_global = float(np.max(env))
    if peak_global < 1e-5:
        return []
    thresh = peak_global * threshold_ratio
    min_gap = int((min_gap_ms / 1000.0) * TARGET_SR)
    pre_n = int((pre_ms / 1000.0) * TARGET_SR)
    dur_n = int((dur_ms / 1000.0) * TARGET_SR)

    peaks, props = signal.find_peaks(env, height=thresh, distance=min_gap)
    if len(peaks) == 0:
        return []
    heights = props["peak_heights"]
    order = np.argsort(heights)[::-1]

    slices: list[np.ndarray] = []
    for i in order:
        p = int(peaks[i])
        search_start = max(0, p - int(0.045 * TARGET_SR))
        local_peak = env[p]
        onset = p
        for k in range(p, search_start, -1):
            if env[k] < local_peak * 0.14:
                onset = k
                break
        s = max(0, onset - pre_n)
        e = min(len(x_mono), s + dur_n)
        clip = x_mono[s:e].copy()
        if len(clip) < int(0.04 * TARGET_SR):
            continue
        fi = min(len(clip) // 5, int(0.003 * TARGET_SR))
        fo = min(len(clip) // 2, int(0.032 * TARGET_SR))
        clip[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
        clip[-fo:] *= np.cos(np.linspace(0.0, np.pi * 0.5, fo, dtype=np.float32))
        slices.append(normalize_peak(clip, -3.5))
        if len(slices) >= max_count:
            break
    return slices


def download_to_cache(name: str, url: str, timeout: float = 25.0) -> tuple[str, Path | None, str]:
    filename = url.split("/")[-1]
    cache_path = CACHE_DIR / f"{name}__{filename}"
    if cache_path.exists() and cache_path.stat().st_size > 1024:
        return name, cache_path, url
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "AsimRAudioBuilder/2.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
        cache_path.write_bytes(raw)
        print(f"[download OK] {name}: {len(raw)/(1024*1024):.2f} MB")
        return name, cache_path, url
    except Exception as exc:
        print(f"[download FALLBACK] {name}: {exc}")
        return name, None, "procedural-fallback"


def prefetch_all_sources() -> dict[str, tuple[np.ndarray | None, str]]:
    """并行预热下载到磁盘缓存，再逐个解码为 48kHz float32 数组。"""
    results: dict[str, tuple[np.ndarray | None, str]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as ex:
        futs = [ex.submit(download_to_cache, k, u) for k, u in REMOTE_SOURCES.items()]
        for fut in concurrent.futures.as_completed(futs):
            name, path, src = fut.result()
            if path is None:
                results[name] = (None, "procedural-fallback")
                continue
            try:
                data, sr = sf.read(str(path), dtype="float32")
                data = resample_to_target(data, sr)
                print(f"[decode OK] {name}: {len(data)/TARGET_SR:.2f}s @ {TARGET_SR}Hz shape={data.shape}")
                results[name] = (data, src)
            except Exception as exc:
                print(f"[decode FALLBACK] {name}: {exc}")
                results[name] = (None, "procedural-fallback")
    return results


# ---------------- 确定性离线物理合成（纯声学道具 & 兜底） ---------------- #

def pink_noise(n: int, rng: np.random.Generator) -> np.ndarray:
    white = rng.standard_normal(n).astype(np.float64)
    spec = np.fft.rfft(white)
    freqs = np.fft.rfftfreq(n, d=1.0 / TARGET_SR)
    scale = 1.0 / np.maximum(freqs, 18.0) ** 0.5
    scale[0] = 0.0
    out = np.fft.irfft(spec * scale, n=n).astype(np.float32)
    return normalize_peak(out, -6.0)


def synth_velvet_brush(duration: float = 8.0) -> np.ndarray:
    n = int(duration * TARGET_SR)
    body = butter_filter(pink_noise(n, RNG), "bandpass", (380.0, 4800.0), 3)
    silk = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (3200.0, 9200.0), 2) * 0.25
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    mod = 0.78 + 0.22 * np.sin(2 * np.pi * 0.65 * t) * np.sin(2 * np.pi * 0.19 * t + 0.8)
    return normalize_peak(equal_power_seamless_loop((body + silk) * mod, 6.0, 0.7), -5.0)


def synth_feather(duration: float = 8.0) -> np.ndarray:
    n = int(duration * TARGET_SR)
    air = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (2400.0, 12500.0), 2)
    rustle = butter_filter(pink_noise(n, RNG), "bandpass", (950.0, 4200.0), 2) * 0.35
    lfo = 0.68 + 0.32 * np.abs(butter_filter(RNG.standard_normal(n).astype(np.float32), "lowpass", 5.5, 2)) * 2.5
    return normalize_peak(equal_power_seamless_loop((air * 0.7 + rustle) * np.clip(lfo, 0.35, 1.25), 6.0, 0.7), -5.5)


def synth_wood_tap(variant: int = 0) -> np.ndarray:
    dur = 0.16
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    f0 = 560.0 + variant * 48.0 + RNG.uniform(-18.0, 18.0)
    body = (
        0.72 * np.sin(2 * np.pi * f0 * t) * np.exp(-t * 42.0)
        + 0.38 * np.sin(2 * np.pi * (f0 * 1.62) * t) * np.exp(-t * 68.0)
        + 0.22 * np.sin(2 * np.pi * (f0 * 2.74) * t) * np.exp(-t * 115.0)
    )
    click = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (1600.0, 5800.0), 2) * np.exp(-t * 210.0) * 0.55
    out = body + click
    fi = int(0.0008 * TARGET_SR)
    out[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    return normalize_peak(out, -3.5)


def synth_bamboo_pick(variant: int = 0) -> np.ndarray:
    dur = 0.085
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    f0 = 1480.0 + variant * 135.0
    tick = (
        0.55 * np.sin(2 * np.pi * f0 * t) * np.exp(-t * 95.0)
        + 0.30 * np.sin(2 * np.pi * (f0 * 2.13) * t) * np.exp(-t * 150.0)
    )
    scrape = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (2100.0, 8600.0), 2) * np.exp(-t * 135.0) * 0.45
    return normalize_peak(tick + scrape, -4.0)


def synth_bubble_pop(variant: int = 0) -> np.ndarray:
    dur = 0.065
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    f_start = 420.0 + variant * 115.0
    f_end = f_start * 3.1
    freq = f_start * (f_end / f_start) ** (t / dur)
    phase = 2 * np.pi * np.cumsum(freq) / TARGET_SR
    env = np.sin(np.pi * np.clip(t / 0.006, 0.0, 1.0) * 0.5) * np.exp(-t * 78.0)
    return normalize_peak(np.sin(phase) * env, -4.5)


def synth_ice_clink(variant: int = 0) -> np.ndarray:
    dur = 0.24
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    f0 = 2650.0 + variant * 320.0
    ring = (
        0.5 * np.sin(2 * np.pi * f0 * t) * np.exp(-t * 22.0)
        + 0.32 * np.sin(2 * np.pi * (f0 * 1.41) * t) * np.exp(-t * 32.0)
        + 0.18 * np.sin(2 * np.pi * (f0 * 2.19) * t) * np.exp(-t * 48.0)
    )
    click = butter_filter(RNG.standard_normal(n).astype(np.float32), "highpass", 4200.0, 2) * np.exp(-t * 220.0) * 0.4
    return normalize_peak(ring + click, -3.5)


def synth_key_tap(variant: int = 0) -> np.ndarray:
    dur = 0.075
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    thock = np.sin(2 * np.pi * (240.0 + variant * 18.0) * t) * np.exp(-t * 110.0) * 0.55
    clack = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (1200.0, 6200.0), 2) * np.exp(-t * 185.0) * 0.75
    return normalize_peak(thock + clack, -3.5)


def synth_scissor_snip(variant: int = 0) -> np.ndarray:
    dur = 0.14
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    slide = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (3200.0, 14000.0), 3)
    slide_env = np.exp(-((t - 0.022) / 0.016) ** 2)
    snap_t = np.maximum(0.0, t - 0.038)
    snap_gate = (t >= 0.038).astype(np.float32)
    f_metal = 4200.0 + variant * 280.0
    metal = (
        np.sin(2 * np.pi * f_metal * snap_t) * 0.32
        + np.sin(2 * np.pi * (f_metal * 1.47) * snap_t) * 0.24
        + butter_filter(RNG.standard_normal(n).astype(np.float32), "highpass", 4500.0, 2) * 0.55
    ) * np.exp(-snap_t * 140.0) * snap_gate
    return normalize_peak(slide * slide_env * 0.55 + metal, -3.5)


def synth_tuning_fork_432() -> np.ndarray:
    dur = 5.2
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    f0 = 432.0
    fundamental = (
        0.54 * np.sin(2 * np.pi * f0 * t)
        + 0.44 * np.sin(2 * np.pi * (f0 + 0.48) * t)
    ) * np.exp(-t * 0.62)
    overtone1 = 0.20 * np.sin(2 * np.pi * (f0 * 6.267) * t) * np.exp(-t * 6.5)
    overtone2 = 0.06 * np.sin(2 * np.pi * (f0 * 2.002) * t) * np.exp(-t * 1.8)
    strike = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (1800.0, 6500.0), 2) * np.exp(-t * 280.0) * 0.16
    env_in = np.clip(t / 0.004, 0.0, 1.0)
    fade_out = np.clip((dur - t) / 0.18, 0.0, 1.0)
    return normalize_peak((fundamental + overtone1 + overtone2 + strike) * env_in * fade_out, -3.5)


def synth_soft_breath_loop() -> np.ndarray:
    dur = 9.0
    n = int(dur * TARGET_SR)
    w = RNG.standard_normal(n).astype(np.float32)
    p = pink_noise(n, RNG)
    chest = butter_filter(p, "bandpass", (110.0, 420.0), 2) * 0.85
    mouth = butter_filter(w, "bandpass", (520.0, 1450.0), 2) * 0.42
    air = butter_filter(w, "bandpass", (1900.0, 4800.0), 2) * 0.16
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    swell = 0.72 + 0.28 * np.sin(2 * np.pi * (t / 7.5))
    return normalize_peak(equal_power_seamless_loop((chest + mouth + air) * swell, 7.5, 1.0), -5.0)


def synth_cat_purr_loop() -> np.ndarray:
    dur = 8.0
    n = int(dur * TARGET_SR)
    t = np.arange(n, dtype=np.float32) / TARGET_SR
    pulse = np.maximum(0.0, np.sin(2 * np.pi * 26.0 * t)) ** 1.6
    breath = 0.45 + 0.55 * (0.5 + 0.5 * np.sin(2 * np.pi * 0.42 * t))
    body = butter_filter(pink_noise(n, RNG), "bandpass", (36.0, 260.0), 2) * pulse * breath
    return normalize_peak(equal_power_seamless_loop(body, 6.5, 0.8), -4.5)


def synth_campfire_loop() -> np.ndarray:
    dur = 18.0
    n = int(dur * TARGET_SR)
    channels = []
    for ch in range(2):
        sub_rng = np.random.default_rng(20261290 + ch * 17)
        rumble = butter_filter(pink_noise(n, sub_rng), "bandpass", (48.0, 290.0), 2)
        t = np.arange(n, dtype=np.float32) / TARGET_SR
        breath = 0.76 + 0.24 * np.sin(2 * np.pi * 0.23 * t + ch * 1.1) * np.sin(2 * np.pi * 0.09 * t + 0.4)
        bed = rumble * breath * 0.55
        hiss = butter_filter(sub_rng.standard_normal(n).astype(np.float32), "bandpass", (900.0, 4200.0), 2) * 0.06
        crackle = np.zeros(n, dtype=np.float32)
        for pos in sub_rng.integers(200, n - 4000, size=48):
            amp = float(sub_rng.uniform(0.18, 0.75) ** 1.4)
            plen = int(sub_rng.uniform(0.004, 0.022) * TARGET_SR)
            pt = np.arange(plen, dtype=np.float32) / TARGET_SR
            pop = (
                sub_rng.standard_normal(plen).astype(np.float32) * np.exp(-pt * sub_rng.uniform(180.0, 480.0))
                + 0.35 * np.sin(2 * np.pi * sub_rng.uniform(1800.0, 4600.0) * pt) * np.exp(-pt * 320.0)
            )
            crackle[pos : pos + plen] += pop * amp
        channels.append(bed + hiss + butter_filter(crackle, "highpass", 680.0, 2) * 0.58)
    stereo = np.stack(channels, axis=1).astype(np.float32)
    return normalize_peak(equal_power_seamless_loop(stereo, 15.0, 1.5), -5.5)


def write_wav(
    filename: str,
    data: np.ndarray,
    source: str,
    category: str,
    license_note: str,
    tag: str,
    manifest: list[dict[str, Any]],
) -> None:
    path = OUT_DIR / filename
    sf.write(path, data, TARGET_SR, subtype="PCM_24")
    dur = len(data) / TARGET_SR
    channels = 1 if data.ndim == 1 else data.shape[1]
    peak = float(np.max(np.abs(data)))
    manifest.append(
        {
            "file": filename,
            "url": f"/audio/{filename}",
            "category": category,
            "tag": tag,
            "sampleRate": TARGET_SR,
            "bitDepth": 24,
            "channels": channels,
            "durationSec": round(dur, 3),
            "peakDbfs": round(20.0 * math.log10(max(peak, 1e-8)), 2),
            "sizeBytes": path.stat().st_size,
            "source": source,
            "license": license_note,
        }
    )


def main() -> None:
    fetched = prefetch_all_sources()
    manifest: list[dict[str, Any]] = []

    google_lic = "Google Open Sound Library (Free royalty-free)"
    dimenshop_lic = "DIMENSHOP 素材部 (ASMR Binaural Free Library, commercial OK / no raw resale)"
    proc_lic = "CC0 / AsimR Procedural Physical Synthesis (48kHz/24-bit)"

    def get(k: str) -> tuple[np.ndarray | None, str]:
        return fetched.get(k, (None, "procedural-fallback"))

    # 1. 化妆刷 (Google Foley)
    sweeping_raw, sweeping_src = get("sweeping")
    if sweeping_raw is not None:
        m = extract_dominant_capsule(sweeping_raw)
        brush_seg = extract_best_window(m, 7.2, 55.0)
        brush_loop = normalize_peak(equal_power_seamless_loop(butter_filter(brush_seg, "bandpass", (260.0, 7600.0), 3), 6.0, 0.7), -4.5)
        write_wav("brush_velvet_loop.wav", brush_loop, sweeping_src, "brush", google_lic, "foley-recorded", manifest)
    else:
        write_wav("brush_velvet_loop.wav", synth_velvet_brush(), "procedural", "brush", proc_lic, "procedural", manifest)

    # 2. 梵天绒球（升级为 DIMENSHOP 专录梵天掏耳）
    bonten_raw, bonten_src = get("bonten")
    if bonten_raw is not None:
        bm = butter_filter(extract_dominant_capsule(bonten_raw), "highpass", 110.0, 2)
        comp = compact_active_strokes(bm, target_sec=7.5, percentile=38.0)
        write_wav("feather_bonten_loop.wav", normalize_peak(equal_power_seamless_loop(comp, 6.2, 0.7), -4.5), bonten_src, "feather", dimenshop_lic, "asmr-recorded", manifest)
    elif sweeping_raw is not None:
        m = extract_dominant_capsule(sweeping_raw)
        f_air = butter_filter(extract_best_window(m, 7.2, 35.0), "bandpass", (1900.0, 13800.0), 3)
        write_wav("feather_bonten_loop.wav", normalize_peak(equal_power_seamless_loop(f_air, 6.0, 0.7), -5.0), sweeping_src, "feather", google_lic, "foley-recorded", manifest)
    else:
        write_wav("feather_bonten_loop.wav", synth_feather(), "procedural", "feather", proc_lic, "procedural", manifest)

    # 3. 耳廓揉捏（新增 DIMENSHOP 专录）
    massage_raw, massage_src = get("ear_massage")
    if massage_raw is not None:
        mm = butter_filter(extract_dominant_capsule(massage_raw), "bandpass", (65.0, 10500.0), 2)
        comp = compact_active_strokes(mm, target_sec=7.2, percentile=40.0)
        write_wav("ear_massage_loop.wav", normalize_peak(equal_power_seamless_loop(comp, 6.0, 0.65), -4.5), massage_src, "ear_massage", dimenshop_lic, "asmr-recorded", manifest)
    else:
        write_wav("ear_massage_loop.wav", synth_velvet_brush(), "procedural", "ear_massage", proc_lic, "procedural", manifest)

    # 4. 医用棉签（新增 DIMENSHOP 专录棉签+棉球组合）
    swab_raw, swab_src = get("cotton_swab")
    puff_raw, _ = get("cotton_puff")
    if swab_raw is not None:
        sm = butter_filter(extract_dominant_capsule(swab_raw), "highpass", 120.0, 2)
        if puff_raw is not None:
            pm = butter_filter(extract_dominant_capsule(puff_raw), "highpass", 120.0, 2)
            sm = np.concatenate([compact_active_strokes(sm, 4.0, 42.0), compact_active_strokes(pm, 4.0, 42.0)], axis=0)
        else:
            sm = compact_active_strokes(sm, 7.6, 42.0)
        write_wav("cotton_swab_loop.wav", normalize_peak(equal_power_seamless_loop(sm, 6.4, 0.7), -4.5), swab_src, "cotton_swab", dimenshop_lic, "asmr-recorded", manifest)
    else:
        write_wav("cotton_swab_loop.wav", synth_feather(), "procedural", "cotton_swab", proc_lic, "procedural", manifest)

    # 5. 魔术贴硬质耳搔（新增 DIMENSHOP 专录连续+瞬态切片）
    velcro_raw, velcro_src = get("velcro")
    velcro_slices: list[np.ndarray] = []
    if velcro_raw is not None:
        vm = butter_filter(extract_dominant_capsule(velcro_raw), "bandpass", (160.0, 14500.0), 2)
        comp = compact_active_strokes(vm, target_sec=7.6, percentile=44.0)
        write_wav("velcro_scrape_loop.wav", normalize_peak(equal_power_seamless_loop(comp, 6.2, 0.65), -4.5), velcro_src, "velcro", dimenshop_lic, "asmr-recorded", manifest)
        velcro_slices = detect_transients(vm, max_count=5, pre_ms=6.0, dur_ms=135.0, min_gap_ms=220.0, threshold_ratio=0.22)
    else:
        write_wav("velcro_scrape_loop.wav", synth_feather(), "procedural", "velcro", proc_lic, "procedural", manifest)
    while len(velcro_slices) < 5:
        velcro_slices.append(synth_bamboo_pick(len(velcro_slices)))
    for i, sl in enumerate(velcro_slices[:5], start=1):
        write_wav(f"velcro_tick_{i:02d}.wav", sl, velcro_src if velcro_raw is not None else "procedural", "velcro_tick", dimenshop_lic if velcro_raw is not None else proc_lic, "asmr-recorded" if velcro_raw is not None else "procedural", manifest)

    # 6. 竹制耳勺微刮擦基底 & 轻触瞬态
    papers_raw, papers_src = get("papers")
    if papers_raw is not None:
        m = extract_dominant_capsule(papers_raw)
        p_clean = butter_filter(extract_best_window(m, 8.0, 48.0), "bandpass", (1100.0, 10800.0), 3)
        write_wav("bamboo_scrape_loop.wav", normalize_peak(equal_power_seamless_loop(p_clean, 6.5, 0.75), -5.0), papers_src, "bamboo", google_lic, "foley-recorded", manifest)
    else:
        write_wav("bamboo_scrape_loop.wav", synth_feather(8.0), "procedural", "bamboo", proc_lic, "procedural", manifest)

    # 7. 胡桃木敲击切片 (6个) & 竹耳勺轻触瞬态 (4个)
    knock_raw, knock_src = get("knock")
    knock_slices: list[np.ndarray] = []
    if knock_raw is not None:
        m = butter_filter(extract_dominant_capsule(knock_raw), "bandpass", (160.0, 7200.0), 2)
        knock_slices = detect_transients(m, max_count=6, pre_ms=4.0, dur_ms=155.0, min_gap_ms=220.0, threshold_ratio=0.18)
    while len(knock_slices) < 6:
        knock_slices.append(synth_wood_tap(len(knock_slices)))
    for i, sl in enumerate(knock_slices[:6], start=1):
        write_wav(f"wood_tap_{i:02d}.wav", sl, knock_src if knock_raw is not None else "procedural", "wood_tap", google_lic if knock_raw is not None else proc_lic, "foley-recorded" if knock_raw is not None else "procedural", manifest)

    for i in range(1, 5):
        base_k = knock_slices[(i - 1) % len(knock_slices)]
        bright = butter_filter(base_k, "bandpass", (1350.0, 9600.0), 3)
        clip = bright[: min(len(bright), int(0.088 * TARGET_SR))].copy()
        fo = min(len(clip) // 2, int(0.028 * TARGET_SR))
        clip[-fo:] *= np.cos(np.linspace(0.0, np.pi * 0.5, fo, dtype=np.float32))
        syn = synth_bamboo_pick(i)
        n_mix = min(len(clip), len(syn))
        clip = normalize_peak(clip[:n_mix] * 0.78 + syn[:n_mix] * 0.22, -4.0)
        write_wav(f"bamboo_pick_{i:02d}.wav", clip, knock_src if knock_raw is not None else "procedural", "bamboo_pick", google_lic if knock_raw is not None else proc_lic, "foley-recorded" if knock_raw is not None else "procedural", manifest)

    # 8. 近场轴体打字（新增 Google 48kHz Close-Mic Typing）
    kb_raw, kb_src = get("keyboard")
    kb_slices: list[np.ndarray] = []
    if kb_raw is not None:
        km = butter_filter(extract_dominant_capsule(kb_raw), "bandpass", (110.0, 12500.0), 2)
        kb_slices = detect_transients(km, max_count=8, pre_ms=3.0, dur_ms=92.0, min_gap_ms=85.0, threshold_ratio=0.19)
    while len(kb_slices) < 8:
        kb_slices.append(synth_key_tap(len(kb_slices)))
    for i, sl in enumerate(kb_slices[:8], start=1):
        write_wav(f"key_tap_{i:02d}.wav", sl, kb_src if kb_raw is not None else "procedural", "mech_keyboard", google_lic if kb_raw is not None else proc_lic, "foley-recorded" if kb_raw is not None else "procedural", manifest)

    # 9. 碳酸气泡（升级为 DIMENSHOP 专录碳酸）、芦荟胶、气泡切片
    tansan_raw, tansan_src = get("tansan")
    hum_raw, hum_src = get("humidifier")
    bub_raw, bub_src = get("bubbles_large")
    if tansan_raw is not None:
        tm = butter_filter(extract_dominant_capsule(tansan_raw), "highpass", 180.0, 2)
        comp = compact_active_strokes(tm, target_sec=7.6, percentile=35.0)
        write_wav("fizz_bubbles_loop.wav", normalize_peak(equal_power_seamless_loop(comp, 6.5, 0.7), -4.5), tansan_src, "fizz", dimenshop_lic, "asmr-recorded", manifest)
    elif hum_raw is not None:
        hm = butter_filter(extract_dominant_capsule(hum_raw), "bandpass", (420.0, 12500.0), 2)
        write_wav("fizz_bubbles_loop.wav", normalize_peak(equal_power_seamless_loop(extract_best_window(hm, 8.0, 58.0), 6.5, 0.75), -5.0), hum_src, "fizz", google_lic, "foley-recorded", manifest)
    else:
        n = int(7.0 * TARGET_SR)
        bed = butter_filter(RNG.standard_normal(n).astype(np.float32), "bandpass", (1800.0, 11000.0), 2) * 0.22
        write_wav("fizz_bubbles_loop.wav", normalize_peak(equal_power_seamless_loop(bed, 6.0, 0.6), -5.0), "procedural", "fizz", proc_lic, "procedural", manifest)

    if bub_raw is not None:
        bm = butter_filter(extract_dominant_capsule(bub_raw), "bandpass", (180.0, 5200.0), 2)
        write_wav("aloe_gel_loop.wav", normalize_peak(equal_power_seamless_loop(extract_best_window(bm, 8.0, 52.0), 6.5, 0.75), -5.0), bub_src, "aloe", google_lic, "foley-recorded", manifest)
        pop_slices = detect_transients(bm, max_count=5, pre_ms=4.0, dur_ms=110.0, min_gap_ms=180.0, threshold_ratio=0.22)
    else:
        aloe = butter_filter(pink_noise(int(7.0 * TARGET_SR), RNG), "bandpass", (220.0, 2600.0), 3) * 0.45
        write_wav("aloe_gel_loop.wav", normalize_peak(equal_power_seamless_loop(aloe, 6.0, 0.6), -5.0), "procedural", "aloe", proc_lic, "procedural", manifest)
        pop_slices = []
    while len(pop_slices) < 5:
        pop_slices.append(synth_bubble_pop(len(pop_slices)))
    for i, sl in enumerate(pop_slices[:5], start=1):
        write_wav(f"bubble_pop_{i:02d}.wav", sl, bub_src if bub_raw is not None else "procedural", "bubble_pop", google_lic if bub_raw is not None else proc_lic, "foley-recorded" if bub_raw is not None else "procedural", manifest)

    # 10. 精油耳沐推拿（新增 DIMENSHOP 专录）
    oil_raw, oil_src = get("oil")
    if oil_raw is not None:
        om = butter_filter(extract_dominant_capsule(oil_raw), "bandpass", (90.0, 12500.0), 2)
        comp = compact_active_strokes(om, target_sec=7.6, percentile=40.0)
        write_wav("essential_oil_loop.wav", normalize_peak(equal_power_seamless_loop(comp, 6.4, 0.7), -4.5), oil_src, "essential_oil", dimenshop_lic, "asmr-recorded", manifest)
    else:
        write_wav("essential_oil_loop.wav", synth_velvet_brush(), "procedural", "essential_oil", proc_lic, "procedural", manifest)

    # 11. 洗发水绵密泡沫（新增 DIMENSHOP 专录）
    shampoo_raw, shampoo_src = get("shampoo")
    if shampoo_raw is not None:
        shm = butter_filter(extract_dominant_capsule(shampoo_raw), "highpass", 150.0, 2)
        comp = compact_active_strokes(shm, target_sec=7.6, percentile=38.0)
        write_wav("shampoo_foam_loop.wav", normalize_peak(equal_power_seamless_loop(comp, 6.4, 0.7), -4.5), shampoo_src, "shampoo_foam", dimenshop_lic, "asmr-recorded", manifest)
    else:
        write_wav("shampoo_foam_loop.wav", synth_feather(), "procedural", "shampoo_foam", proc_lic, "procedural", manifest)

    # 12. 理发剪刀（升级融合 DIMENSHOP 专录 + Google 干声，共 8 个切片）
    scis_slices: list[np.ndarray] = []
    scis_sources: list[tuple[str, str, str]] = []
    hasami_raw, hasami_src = get("hasami")
    if hasami_raw is not None:
        hm = butter_filter(extract_dominant_capsule(hasami_raw), "highpass", 750.0, 2)
        h_sl = detect_transients(hm, max_count=4, pre_ms=10.0, dur_ms=195.0, min_gap_ms=260.0, threshold_ratio=0.20)
        for s in h_sl:
            scis_slices.append(s)
            scis_sources.append((hasami_src, dimenshop_lic, "asmr-recorded"))
    scis_g_raw, scis_g_src = get("scissors_google")
    if scis_g_raw is not None:
        gm = butter_filter(extract_dominant_capsule(scis_g_raw), "highpass", 650.0, 2)
        g_sl = detect_transients(gm, max_count=8 - len(scis_slices), pre_ms=14.0, dur_ms=220.0, min_gap_ms=260.0, threshold_ratio=0.16)
        for s in g_sl:
            scis_slices.append(s)
            scis_sources.append((scis_g_src, google_lic, "foley-recorded"))
    while len(scis_slices) < 8:
        scis_slices.append(synth_scissor_snip(len(scis_slices)))
        scis_sources.append(("procedural", proc_lic, "procedural"))
    for i in range(8):
        src, lic, tag = scis_sources[i]
        write_wav(f"scissor_snip_{i+1:02d}.wav", scis_slices[i], src, "scissors", lic, tag, manifest)

    # 13. 碎冰琉璃轻碰（新增 Google 48kHz Ice Cubes in Glass）
    ice_raw, ice_src = get("ice_glass")
    ice_slices: list[np.ndarray] = []
    if ice_raw is not None:
        im = butter_filter(extract_dominant_capsule(ice_raw), "highpass", 550.0, 2)
        ice_slices = detect_transients(im, max_count=5, pre_ms=5.0, dur_ms=240.0, min_gap_ms=160.0, threshold_ratio=0.18)
    while len(ice_slices) < 5:
        ice_slices.append(synth_ice_clink(len(ice_slices)))
    for i, sl in enumerate(ice_slices[:5], start=1):
        write_wav(f"ice_clink_{i:02d}.wav", sl, ice_src if ice_raw is not None else "procedural", "ice_glass", google_lic if ice_raw is not None else proc_lic, "foley-recorded" if ice_raw is not None else "procedural", manifest)

    # 14. 猫咪贴耳呼噜（新增 DIMENSHOP 专录，保留 32Hz+ 温暖低频）
    cat_raw, cat_src = get("cat_purr")
    if cat_raw is not None:
        cm = butter_filter(extract_dominant_capsule(cat_raw), "highpass", 32.0, 2)
        comp = compact_active_strokes(cm, target_sec=8.2, percentile=28.0)
        write_wav("cat_purr_loop.wav", normalize_peak(equal_power_seamless_loop(comp, 6.8, 0.8), -4.5), cat_src, "cat_purr", dimenshop_lic, "asmr-recorded", manifest)
    else:
        write_wav("cat_purr_loop.wav", synth_cat_purr_loop(), "procedural", "cat_purr", proc_lic, "procedural", manifest)

    # 15. 432Hz 音叉 & 轻柔吹气
    write_wav("tuning_fork_432.wav", synth_tuning_fork_432(), "procedural-modal-432hz", "tuning_fork", proc_lic, "procedural", manifest)
    write_wav("soft_breath_loop.wav", synth_soft_breath_loop(), "procedural-formant-breath", "breath", proc_lic, "procedural", manifest)

    # 16. 环境铺底：窗外细雨 & 深夜篝火
    rain_raw, rain_src = get("rain")
    if rain_raw is not None:
        rain_stereo = np.stack([rain_raw, np.roll(rain_raw, 1200)], axis=1) if rain_raw.ndim == 1 else rain_raw
        mid = len(rain_stereo) // 3
        seg = butter_filter(rain_stereo[mid : mid + int(22.0 * TARGET_SR)], "bandpass", (120.0, 11500.0), 2)
        write_wav("ambience_rain_loop.wav", normalize_peak(equal_power_seamless_loop(seg, 18.0, 1.8), -6.5), rain_src, "ambience_rain", google_lic, "foley-recorded", manifest)
    else:
        n = int(18.0 * TARGET_SR)
        r_ch = np.stack([butter_filter(pink_noise(n, np.random.default_rng(70 + c)), "bandpass", (220.0, 9500.0), 2) for c in range(2)], axis=1)
        write_wav("ambience_rain_loop.wav", normalize_peak(equal_power_seamless_loop(r_ch, 15.0, 1.5), -6.5), "procedural", "ambience_rain", proc_lic, "procedural", manifest)

    write_wav("ambience_campfire_loop.wav", synth_campfire_loop(), "procedural-campfire", "ambience_campfire", proc_lic, "procedural", manifest)

    manifest_path = OUT_DIR / "manifest.json"
    payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "sampleRate": TARGET_SR,
        "bitDepth": 24,
        "fileCount": len(manifest),
        "totalBytes": sum(item["sizeBytes"] for item in manifest),
        "asmrRecordedCount": sum(1 for item in manifest if item["tag"] == "asmr-recorded"),
        "files": manifest,
    }
    manifest_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"\nDONE: {len(manifest)} WAV files "
        f"({payload['asmrRecordedCount']} ASMR-recorded, {payload['totalBytes'] / (1024*1024):.2f} MB) -> {manifest_path}"
    )


if __name__ == "__main__":
    main()
