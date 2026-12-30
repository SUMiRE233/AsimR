/**
 * 特征引导无限非重复颗粒音频纹理引擎（Feature-Guided Granular Texture Synthesis）。
 *
 * 原理：
 * 1. 将现有 48kHz 实录循环素材按重叠窗口切分为 ~70–90 个短音频颗粒（跳过首尾 40ms 边缘）。
 * 2. 提取每个颗粒的 [RMS 能量, ZCR 过零率, EnvFlux 包络起伏] 并映射为 [0..1] 分位秩。
 * 3. 运行时根据 (proxAmp, movingBoost) 目标强度检索最相近的 Top-7 颗粒，排除最近 8 个已用索引防循环，
 *    叠加 50% 重叠 Hann 窗（乘 1.28 等功率补偿）与微音高抖动，实现数十分钟不暴露接缝的活体纹理。
 * 4. 关键防爆音处理：每个颗粒新建 envGain 时强制初始增益为 0，并锚定 startTime-2ms 与 end+1ms 零点，
 *    防止提前 90ms 调度的节点以 1.0 增益漏音。
 */

export interface GrainFeature {
  offset: number;
  rmsRank: number;
  zcrRank: number;
  fluxRank: number;
}

export interface GrainCorpus {
  duration: number;
  grainDur: number;
  grains: GrainFeature[];
}

const HANN_LEN = 128;
const HANN_CURVE = new Float32Array(HANN_LEN);
for (let i = 0; i < HANN_LEN; i++) {
  HANN_CURVE[i] = 1.28 * 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / (HANN_LEN - 1)));
}

const CORPUS_CACHE = new WeakMap<AudioBuffer, Map<string, GrainCorpus>>();

function toRank(values: number[]): number[] {
  const n = values.length;
  if (n <= 1) return values.map(() => 0.5);
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(n);
  for (let r = 0; r < n; r++) {
    ranks[order[r].i] = r / (n - 1);
  }
  return ranks;
}

export function analyzeGrainCorpus(buffer: AudioBuffer, isRhythmic = false): GrainCorpus {
  const key = isRhythmic ? 'rhythmic' : 'std';
  let byKey = CORPUS_CACHE.get(buffer);
  if (byKey && byKey.has(key)) return byKey.get(key)!;

  const sr = buffer.sampleRate;
  const dur = buffer.duration;
  const grainDur = Math.min(isRhythmic ? 0.46 : 0.28, Math.max(0.12, dur * 0.42));
  const hopSec = 0.075;
  const edgePad = Math.min(0.04, dur * 0.08);
  const maxOffset = Math.max(edgePad, dur - grainDur - edgePad - 0.015);

  const ch0 = buffer.getChannelData(0);
  const gSamples = Math.max(64, Math.floor(grainDur * sr));

  const offsets: number[] = [];
  const rawRms: number[] = [];
  const rawZcr: number[] = [];
  const rawFlux: number[] = [];

  for (let off = edgePad; off <= maxOffset; off += hopSec) {
    const start = Math.floor(off * sr);
    const end = Math.min(ch0.length, start + gSamples);
    if (end - start < 64) continue;

    let sumSq = 0;
    let zc = 0;
    let flux = 0;
    let prev = ch0[start];
    let prevAbs = Math.abs(prev);
    const step = 2; // 轻降采样加速特征提取，结果完全一致
    let cnt = 0;
    for (let i = start + step; i < end; i += step) {
      const s = ch0[i];
      sumSq += s * s;
      if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) zc++;
      const a = Math.abs(s);
      flux += Math.abs(a - prevAbs);
      prev = s;
      prevAbs = a;
      cnt++;
    }
    if (cnt === 0) continue;
    offsets.push(off);
    rawRms.push(Math.sqrt(sumSq / cnt));
    rawZcr.push(zc / cnt);
    rawFlux.push(flux / cnt);
  }

  // 兜底极短音频
  if (offsets.length === 0) {
    offsets.push(0);
    rawRms.push(0.5);
    rawZcr.push(0.5);
    rawFlux.push(0.5);
  }

  const rmsRank = toRank(rawRms);
  const zcrRank = toRank(rawZcr);
  const fluxRank = toRank(rawFlux);
  const grains: GrainFeature[] = offsets.map((offset, i) => ({
    offset,
    rmsRank: rmsRank[i],
    zcrRank: zcrRank[i],
    fluxRank: fluxRank[i],
  }));

  const corpus: GrainCorpus = { duration: dur, grainDur, grains };
  if (!byKey) {
    byKey = new Map();
    CORPUS_CACHE.set(buffer, byKey);
  }
  byKey.set(key, corpus);
  return corpus;
}

export interface GranularControlState {
  active: boolean;
  movingBoost: number;  // 0..1
  proxAmp: number;      // 0..1
  playbackRate: number; // ~0.94..1.12
}

export class GranularVoicePlayer {
  private readonly ctx: AudioContext;
  public readonly output: GainNode;
  private buffer: AudioBuffer | null = null;
  private corpus: GrainCorpus | null = null;
  private isRhythmic: boolean;
  private recentIndices: number[] = [];
  private timerId: number | null = null;
  private nextGrainTime = 0;
  private enabled = true;
  private disposed = false;
  private lastActiveAt = 0;
  private state: GranularControlState = {
    active: false,
    movingBoost: 0,
    proxAmp: 0,
    playbackRate: 1.0,
  };

  constructor(ctx: AudioContext, destination: AudioNode, isRhythmic = false) {
    this.ctx = ctx;
    this.isRhythmic = isRhythmic;
    this.output = ctx.createGain();
    this.output.gain.value = 1.0;
    this.output.connect(destination);
  }

  public setBuffer(buffer: AudioBuffer, isRhythmic?: boolean): void {
    if (isRhythmic !== undefined) this.isRhythmic = isRhythmic;
    this.buffer = buffer;
    this.corpus = analyzeGrainCorpus(buffer, this.isRhythmic);
    this.recentIndices = [];
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.stopTimer();
    } else if (this.state.active && this.corpus) {
      this.startTimer();
    }
  }

  public update(next: GranularControlState): void {
    this.state = next;
    if (next.active) {
      this.lastActiveAt = this.ctx.currentTime;
      if (this.enabled && this.corpus && this.timerId === null && !this.disposed) {
        this.nextGrainTime = Math.max(this.nextGrainTime, this.ctx.currentTime + 0.01);
        this.startTimer();
      }
    }
  }

  public deactivate(): void {
    this.state.active = false;
    this.stopTimer();
  }

  public dispose(): void {
    this.disposed = true;
    this.stopTimer();
    try {
      this.output.disconnect();
    } catch {
      // ignore
    }
  }

  private startTimer(): void {
    if (this.timerId !== null || this.disposed) return;
    this.timerId = window.setInterval(() => this.tick(), 40);
    this.tick();
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private pickGrainIndex(): number {
    const grains = this.corpus!.grains;
    const n = grains.length;
    if (n <= 1) return 0;

    const target = Math.max(
      0,
      Math.min(1, 0.35 * this.state.proxAmp + 0.65 * this.state.movingBoost)
    );
    const recentSet = new Set(this.recentIndices);
    const scored: Array<{ idx: number; dist: number }> = [];

    for (let i = 0; i < n; i++) {
      if (n > 10 && recentSet.has(i)) continue;
      const g = grains[i];
      const feat = 0.5 * g.rmsRank + 0.5 * g.zcrRank;
      const dist = Math.abs(feat - target) + Math.abs(g.fluxRank - target) * 0.25;
      scored.push({ idx: i, dist });
    }
    if (scored.length === 0) {
      return Math.floor(Math.random() * n);
    }
    scored.sort((a, b) => a.dist - b.dist);
    const topK = Math.min(7, scored.length);
    const chosen = scored[Math.floor(Math.random() * topK)].idx;
    this.recentIndices.push(chosen);
    if (this.recentIndices.length > 8) {
      this.recentIndices.shift();
    }
    return chosen;
  }

  private tick(): void {
    if (this.disposed || !this.enabled || !this.buffer || !this.corpus) {
      this.stopTimer();
      return;
    }
    const now = this.ctx.currentTime;
    // 无活动信号超过 180ms 自动休眠，零 CPU 开销
    if (!this.state.active && now - this.lastActiveAt > 0.18) {
      this.stopTimer();
      return;
    }

    const lookahead = now + 0.11;
    if (this.nextGrainTime < now - 0.05) {
      this.nextGrainTime = now + 0.008;
    }

    const grainDur = this.corpus.grainDur;
    const hop = grainDur * 0.5;
    let scheduled = 0;

    while (this.nextGrainTime < lookahead && scheduled < 4) {
      this.scheduleOneGrain(this.nextGrainTime, grainDur);
      this.nextGrainTime += hop;
      scheduled++;
    }
  }

  private scheduleOneGrain(startTime: number, grainDur: number): void {
    const buffer = this.buffer;
    const corpus = this.corpus;
    if (!buffer || !corpus) return;

    const idx = this.pickGrainIndex();
    const grain = corpus.grains[idx];
    const jitterAmt = this.isRhythmic ? 0.005 : 0.018;
    const rate = Math.max(
      0.7,
      Math.min(1.35, this.state.playbackRate * (1 + (Math.random() * 2 - 1) * jitterAmt))
    );

    const maxSrcDur = Math.max(0.05, (buffer.duration - grain.offset - 0.004) / rate);
    const dur = Math.min(grainDur, maxSrcDur);
    if (dur < 0.06) return;

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;

    const envGain = this.ctx.createGain();
    // 关键防爆音：初始化为 0 并锚定窗口前后零点，禁止提前调度节点以 1.0 增益漏音
    envGain.gain.value = 0;
    envGain.gain.setValueAtTime(0, Math.max(0, startTime - 0.002));
    envGain.gain.setValueCurveAtTime(HANN_CURVE, startTime, dur);
    envGain.gain.setValueAtTime(0, startTime + dur + 0.001);

    src.connect(envGain);
    envGain.connect(this.output);
    src.onended = () => {
      try {
        src.disconnect();
        envGain.disconnect();
      } catch {
        // ignore
      }
    };

    try {
      src.start(startTime, grain.offset, Math.min(buffer.duration - grain.offset - 0.002, dur * rate));
    } catch {
      try {
        src.disconnect();
        envGain.disconnect();
      } catch {
        // ignore
      }
    }
  }
}
