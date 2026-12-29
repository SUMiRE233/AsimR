import { AmbienceType, BUILTIN_PROPS, PropDefinition } from './propCatalog';
import { WavEncodeResult, encodeStereoWav } from './wavEncoder';

export interface SpatialFrame {
  nx: number;       // 舞台归一化 X ∈ [-1, 1]，负为左耳，正为右耳
  ny: number;       // 舞台归一化 Y ∈ [-1, 1]，负为额前，正为脑后
  elevation: number; // 高度归一化 ∈ [-1, 1]，-1 颈侧，0 耳道平齐，1 头顶
  speed: number;    // 移动速度（归一化坐标 / 秒）
  active: boolean;  // 是否处于按住/悬停激活态
}

export interface EngineEffectsState {
  masterVolume: number;       // 0..1.2
  proximityStrength: number;  // 0..1
  inEarStrength: number;      // 0..1 入耳直耦深度
  delayEnabled: boolean;
  delayTimeMs: number;        // 80..650
  delayFeedback: number;      // 0..0.72
  delayMix: number;           // 0..0.75
  cupLeft: boolean;
  cupRight: boolean;
  ambienceType: AmbienceType;
  ambienceVolume: number;     // 0..0.85
  muted: boolean;
}

export interface MeterSnapshot {
  rmsL: number;
  rmsR: number;
  peakL: number;
  peakR: number;
  delayPulseL: number;
  delayPulseR: number;
}

export interface RippleEvent {
  nx: number;
  ny: number;
  color: string;
  intensity: number;
  kind: 'impulse' | 'grain' | 'brush';
}

export const DEFAULT_EFFECTS: EngineEffectsState = {
  masterVolume: 0.82,
  proximityStrength: 0.85,
  inEarStrength: 0.95,
  delayEnabled: true,
  delayTimeMs: 260,
  delayFeedback: 0.38,
  delayMix: 0.24,
  cupLeft: false,
  cupRight: false,
  ambienceType: 'preamp',
  ambienceVolume: 0.24,
  muted: false,
};

// 舞台坐标耳道参考位置（精确对齐 680x680 SVG 中 x = ±101 的左右黄铜拾音振膜圆心）
export const EAR_CANAL_NX = 0.3174;
export const LEFT_EAR_POS = { nx: -EAR_CANAL_NX, ny: 0.0 };
export const RIGHT_EAR_POS = { nx: EAR_CANAL_NX, ny: 0.0 };

/**
 * 兼容本地根路径 `/` 与 GitHub Pages 子路径 `/AsimR/` 的静态资源地址解析。
 * 注意：仅用于网络请求（fetch / addModule），不改变 bufferCache 中的逻辑路径 Key。
 */
export function resolvePublicAssetUrl(url: string): string {
  if (
    url.startsWith('custom://') ||
    url.startsWith('blob:') ||
    url.startsWith('http://') ||
    url.startsWith('https://')
  ) {
    return url;
  }
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const cleanRel = url.startsWith('/') ? url.slice(1) : url;
  return `${normalizedBase}${cleanRel}`;
}

interface EarCupChain {
  lowpass: BiquadFilterNode;
  cavityPeak: BiquadFilterNode;
  outputGain: GainNode;
  palmRumbleGain: GainNode;
}

interface VoiceChannel {
  id: string;
  prop: PropDefinition;
  inputGain: GainNode;
  loopGain: GainNode;
  filter: BiquadFilterNode;
  proxLow: BiquadFilterNode;
  proxAir: BiquadFilterNode;
  // Path A: 耳外远场 3D HRTF 通路
  panner: PannerNode;
  hrtfGain: GainNode;
  voiceDelaySend: GainNode;
  // Path B: 近场耳道直耦通路（半闭管腔体塑形 + >42dB 单侧声道隔离）
  inEarOccludeLP: BiquadFilterNode;
  inEarTympanicShelf: BiquadFilterNode;
  inEarCanalPeak: BiquadFilterNode;
  inEarGainL: GainNode;
  inEarGainR: GainNode;
  inEarMerger: ChannelMergerNode;
  loopSource: AudioBufferSourceNode | null;
  lastNx: number;
  lastNy: number;
  accumDist: number;
  lastMoveTime: number;
  lastGrainTime: number;
  lastTriggerTime: number;
  sliceCursor: number;
  volumeScale: number;
  currentProx: number;
  currentInEar: number;
  isLive: boolean;
}

/**
 * 将舞台归一化坐标映射到 Web Audio 3D 米制坐标，
 * 并计算精准的「入耳深度 (inEarDepth)」与耳道口距离。
 * 注意：仅对送入远场 HRTF PannerNode 的坐标做椭球防穿模夹紧；
 * 物理耳距与入耳深度基于未夹紧的真实位置计算，使道具可直接“探入”左右黄铜胶囊中心。
 */
export function stageToListenerMeters(nx: number, ny: number, elevation: number): {
  x: number;
  y: number;
  z: number;
  minEarDistMeters: number;
  proxFactor: number;
  inEarDepth: number;
  earSide: -1 | 1;
  azimuthDeg: number;
} {
  const rawX = nx * 0.32;
  const rawZ = ny * 0.32;
  const rawY = elevation * 0.24;

  // 左/右耳道口米制坐标恰好对齐 nx = ±0.3174, ny = 0, elevation = 0 -> 0.0 cm
  const earOffsetX = 0.1015;
  const dL = Math.hypot(rawX + earOffsetX, rawY, rawZ);
  const dR = Math.hypot(rawX - earOffsetX, rawY, rawZ);
  const minEarDistMeters = Math.min(dL, dR);
  const earSide: -1 | 1 = rawX < 0 ? -1 : 1;

  // 倾角对准门限：拉平倾角时才可对准耳道口深入
  const elevAlign = Math.max(0, 1 - Math.abs(elevation) * 1.45);
  const dNormL = Math.hypot(nx + EAR_CANAL_NX, ny * 0.85);
  const dNormR = Math.hypot(nx - EAR_CANAL_NX, ny * 0.85);
  const dNormMin = Math.min(dNormL, dNormR);

  const rawInEar = Math.max(0, Math.min(1, (0.145 - dNormMin) / 0.123)) * elevAlign;
  const inEarDepth = rawInEar * rawInEar * (3 - 2 * rawInEar);

  // 头颅声学障板椭球外表面夹紧（仅作用于远场 HRTF，避免穿模进 (0,0,0) 相位突变）
  let x = rawX;
  let z = rawZ;
  let y = rawY;
  const rx = 0.095;
  const ry = 0.115;
  const rz = 0.11;
  const ellip = (x * x) / (rx * rx) + (y * y) / (ry * ry) + (z * z) / (rz * rz);
  if (ellip < 1.0 && ellip > 1e-6) {
    const scale = 1.0 / Math.sqrt(ellip);
    x *= scale;
    y *= scale;
    z *= scale;
  } else if (ellip <= 1e-6) {
    z = -rz;
  }

  const proxFactor = Math.max(inEarDepth, Math.max(0, Math.min(1, (0.13 - minEarDistMeters) / 0.115)));
  const azimuthDeg = (Math.atan2(x, -z) * 180) / Math.PI;

  return { x, y, z, minEarDistMeters, proxFactor, inEarDepth, earSide, azimuthDeg };
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private isInitializing = false;
  private ready = false;
  private bufferCache = new Map<string, AudioBuffer>();
  private loadingPromises = new Map<string, Promise<AudioBuffer | null>>();

  private propDryBus: GainNode | null = null;
  private propDelayBus: GainNode | null = null;
  private delaySendGain: GainNode | null = null;
  private delayL: DelayNode | null = null;
  private delayR: DelayNode | null = null;
  private delayFbL: GainNode | null = null;
  private delayFbR: GainNode | null = null;
  private delayWetGain: GainNode | null = null;
  private delayAnalyserL: AnalyserNode | null = null;
  private delayAnalyserR: AnalyserNode | null = null;

  private ambienceGain: GainNode | null = null;
  private ambienceSource: AudioBufferSourceNode | null = null;
  private preampBuffer: AudioBuffer | null = null;

  private cupLeftChain: EarCupChain | null = null;
  private cupRightChain: EarCupChain | null = null;

  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private meterBufL = new Float32Array(256);
  private meterBufR = new Float32Array(256);
  private delayBufL = new Float32Array(128);
  private delayBufR = new Float32Array(128);

  private recorderNode: AudioWorkletNode | null = null;
  private isRecording = false;
  private recLeftChunks: Float32Array[] = [];
  private recRightChunks: Float32Array[] = [];
  private recSampleCount = 0;
  private recStartCallback: (() => void) | null = null;
  private recStopResolve: ((res: WavEncodeResult) => void) | null = null;
  private workletReady = false;

  private voices = new Map<string, VoiceChannel>();
  private propsById = new Map<string, PropDefinition>();
  private effects: EngineEffectsState = { ...DEFAULT_EFFECTS };
  private onRipple: ((e: RippleEvent) => void) | null = null;

  constructor() {
    for (const p of BUILTIN_PROPS) {
      this.propsById.set(p.id, p);
    }
  }

  public setRippleListener(cb: ((e: RippleEvent) => void) | null): void {
    this.onRipple = cb;
  }

  public get isReady(): boolean {
    return this.ready && this.ctx !== null;
  }

  public get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  public get recordedDurationSec(): number {
    return this.recSampleCount / this.sampleRate;
  }

  public get recordedByteEstimate(): number {
    return 44 + this.recSampleCount * 6; // stereo 24-bit
  }

  public get recordingActive(): boolean {
    return this.isRecording;
  }

  public get workletSupported(): boolean {
    return this.workletReady;
  }

  public registerProp(prop: PropDefinition): void {
    this.propsById.set(prop.id, prop);
  }

  public getProp(id: string): PropDefinition | undefined {
    return this.propsById.get(id);
  }

  public async ensureStarted(): Promise<void> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }
    if (this.isInitializing) {
      // 等待正在进行的初始化完成，避免并发调用提前返回导致后续 ensureVoice 看到 ready=false
      while (this.isInitializing) {
        await new Promise((r) => setTimeout(r, 25));
      }
      return;
    }
    this.isInitializing = true;

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({ sampleRate: 48000, latencyHint: 'interactive' });
      this.ctx = ctx;

      // Listener 朝向 -Z（画面上方额前），头顶朝 +Y
      const listener = ctx.listener;
      if (listener.positionX) {
        listener.positionX.value = 0;
        listener.positionY.value = 0;
        listener.positionZ.value = 0;
        listener.forwardX.value = 0;
        listener.forwardY.value = 0;
        listener.forwardZ.value = -1;
        listener.upX.value = 0;
        listener.upY.value = 1;
        listener.upZ.value = 0;
      } else {
        listener.setPosition(0, 0, 0);
        listener.setOrientation(0, 0, -1, 0, 1, 0);
      }

      this.buildMasterGraph(ctx);
      this.applyEffects(this.effects);

      // 预加载 AudioWorklet 无损录音节点
      if (ctx.audioWorklet) {
        try {
          await ctx.audioWorklet.addModule(resolvePublicAssetUrl('/worklets/pcm-recorder-worklet.js'));
          const recNode = new AudioWorkletNode(ctx, 'pcm-recorder-processor', {
            numberOfInputs: 1,
            numberOfOutputs: 0,
            channelCount: 2,
            channelCountMode: 'explicit',
          });
          recNode.port.onmessage = (event) => this.handleRecorderMessage(event.data);
          this.limiter!.connect(recNode);
          this.recorderNode = recNode;
          this.workletReady = true;
        } catch (err) {
          console.warn('[AsimR] AudioWorklet 初始化失败，无损内录不可用：', err);
          this.workletReady = false;
        }
      }

      await ctx.resume();
      this.ready = true;

      // 后台并行预加载常用采样池，避免首次拖动卡顿
      void this.preloadAllBuiltin();
      void this.updateAmbienceSource();
    } catch (err) {
      console.error('[AsimR] AudioEngine 启动失败：', err);
      throw err;
    } finally {
      this.isInitializing = false;
    }
  }

  private buildMasterGraph(ctx: AudioContext): void {
    const propDryBus = ctx.createGain();
    propDryBus.gain.value = 1.0;
    const propDelayBus = ctx.createGain();
    propDelayBus.gain.value = 1.0;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1.0;

    // Stereo Ping-Pong Delay 回路：L -> delayL -> filterL -> delayR -> filterR -> delayL
    const delaySendGain = ctx.createGain();
    const delayL = ctx.createDelay(1.5);
    const delayR = ctx.createDelay(1.5);
    const delayFilterL = ctx.createBiquadFilter();
    const delayFilterR = ctx.createBiquadFilter();
    delayFilterL.type = 'lowpass';
    delayFilterR.type = 'lowpass';
    delayFilterL.frequency.value = 2850;
    delayFilterR.frequency.value = 2600;
    const delayFbL = ctx.createGain();
    const delayFbR = ctx.createGain();
    const delayWetGain = ctx.createGain();
    const delayMerger = ctx.createChannelMerger(2);

    const delayAnalyserL = ctx.createAnalyser();
    const delayAnalyserR = ctx.createAnalyser();
    delayAnalyserL.fftSize = 256;
    delayAnalyserR.fftSize = 256;

    // 把延迟总线信号混缩送入乒乓首端（每个声部入耳时自动闪避 voiceDelaySend）
    const monoSend = ctx.createGain();
    monoSend.gain.value = 0.72;
    propDryBus.connect(dryGain);
    propDelayBus.connect(monoSend);
    monoSend.connect(delaySendGain);

    delaySendGain.connect(delayL);
    delayL.connect(delayFilterL);
    delayFilterL.connect(delayFbL);
    delayFbL.connect(delayR);
    delayR.connect(delayFilterR);
    delayFilterR.connect(delayFbR);
    delayFbR.connect(delayL);

    delayFilterL.connect(delayMerger, 0, 0);
    delayFilterR.connect(delayMerger, 0, 1);
    delayFilterL.connect(delayAnalyserL);
    delayFilterR.connect(delayAnalyserR);
    delayMerger.connect(delayWetGain);

    // 环境铺底 / 3Dio 模拟底噪总线
    const ambienceGain = ctx.createGain();
    ambienceGain.gain.value = 0.0;

    // 捂耳效应（Ear Cupping L / R）前汇总
    const preCupBus = ctx.createGain();
    dryGain.connect(preCupBus);
    delayWetGain.connect(preCupBus);
    ambienceGain.connect(preCupBus);

    // 独立左/右耳通道处理
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    preCupBus.connect(splitter);

    const palmNoiseBuf = this.createPalmRumbleBuffer(ctx);
    this.cupLeftChain = this.createEarCupChain(ctx, palmNoiseBuf);
    this.cupRightChain = this.createEarCupChain(ctx, palmNoiseBuf);

    splitter.connect(this.cupLeftChain.lowpass, 0);
    splitter.connect(this.cupRightChain.lowpass, 1);
    this.cupLeftChain.outputGain.connect(merger, 0, 0);
    this.cupRightChain.outputGain.connect(merger, 0, 1);

    // 主音量 + 柔和护耳 Limiter（防止戴耳机突然爆音）
    const masterGain = ctx.createGain();
    masterGain.gain.value = this.effects.masterVolume;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2.0;
    limiter.knee.value = 6.0;
    limiter.ratio.value = 12.0;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;

    merger.connect(masterGain);
    masterGain.connect(limiter);
    limiter.connect(ctx.destination);

    // 左右耳独立实时电平分析
    const meterSplit = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    analyserL.fftSize = 512;
    analyserR.fftSize = 512;
    analyserL.smoothingTimeConstant = 0.72;
    analyserR.smoothingTimeConstant = 0.72;
    limiter.connect(meterSplit);
    meterSplit.connect(analyserL, 0);
    meterSplit.connect(analyserR, 1);

    this.propDryBus = propDryBus;
    this.propDelayBus = propDelayBus;
    this.delaySendGain = delaySendGain;
    this.delayL = delayL;
    this.delayR = delayR;
    this.delayFbL = delayFbL;
    this.delayFbR = delayFbR;
    this.delayWetGain = delayWetGain;
    this.delayAnalyserL = delayAnalyserL;
    this.delayAnalyserR = delayAnalyserR;
    this.ambienceGain = ambienceGain;
    this.masterGain = masterGain;
    this.limiter = limiter;
    this.analyserL = analyserL;
    this.analyserR = analyserR;
    this.preampBuffer = this.createPreampNoiseBuffer(ctx);
  }

  private createEarCupChain(ctx: AudioContext, palmNoiseBuf: AudioBuffer): EarCupChain {
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 20000;
    lowpass.Q.value = 0.7;

    const cavityPeak = ctx.createBiquadFilter();
    cavityPeak.type = 'peaking';
    cavityPeak.frequency.value = 145;
    cavityPeak.Q.value = 2.6;
    cavityPeak.gain.value = 0;

    const outputGain = ctx.createGain();
    outputGain.gain.value = 1.0;

    // 捂住耳朵时伴随极微弱的手掌贴耳次低频腔体共鸣（约 -38dB）
    const palmSrc = ctx.createBufferSource();
    palmSrc.buffer = palmNoiseBuf;
    palmSrc.loop = true;
    const palmFilter = ctx.createBiquadFilter();
    palmFilter.type = 'bandpass';
    palmFilter.frequency.value = 95;
    palmFilter.Q.value = 1.8;
    const palmRumbleGain = ctx.createGain();
    palmRumbleGain.gain.value = 0;
    palmSrc.connect(palmFilter);
    palmFilter.connect(palmRumbleGain);
    palmRumbleGain.connect(outputGain);
    palmSrc.start();

    lowpass.connect(cavityPeak);
    cavityPeak.connect(outputGain);

    return { lowpass, cavityPeak, outputGain, palmRumbleGain };
  }

  private createPalmRumbleBuffer(ctx: AudioContext): AudioBuffer {
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.03 * white) / 1.03;
      data[i] = last * 3.0;
    }
    return buf;
  }

  private createPreampNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const len = ctx.sampleRate * 6;
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      // 模拟 3Dio 话放温暖柔和的微弱模拟底噪（略带粉红倾向）
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.015) * 0.36;
      }
    }
    return buf;
  }

  private async preloadAllBuiltin(): Promise<void> {
    // 延迟 1500ms 启动后台渐进预热，优先把公网带宽让给当前选中道具或刚触发的演示预设
    await new Promise((r) => setTimeout(r, 1500));
    const urls = new Set<string>();
    for (const p of BUILTIN_PROPS) {
      if (p.loopUrl) urls.add(p.loopUrl);
      if (p.sliceUrls) p.sliceUrls.forEach((u) => urls.add(u));
    }
    urls.add('/audio/ambience_rain_loop.wav');
    urls.add('/audio/ambience_campfire_loop.wav');
    const list = [...urls];
    const batchSize = 2;
    for (let i = 0; i < list.length; i += batchSize) {
      const batch = list.slice(i, i + batchSize);
      await Promise.allSettled(batch.map((u) => this.loadBuffer(u)));
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  public async loadBuffer(url: string): Promise<AudioBuffer | null> {
    if (this.bufferCache.has(url)) return this.bufferCache.get(url)!;
    if (this.loadingPromises.has(url)) return this.loadingPromises.get(url)!;
    if (!this.ctx) return null;

    const p = (async () => {
      try {
        const res = await fetch(resolvePublicAssetUrl(url));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const arr = await res.arrayBuffer();
        const decoded = await this.ctx!.decodeAudioData(arr);
        this.bufferCache.set(url, decoded);
        return decoded;
      } catch (err) {
        console.warn('[AsimR] 音频解码失败：', url, err);
        return null;
      } finally {
        this.loadingPromises.delete(url);
      }
    })();

    this.loadingPromises.set(url, p);
    return p;
  }

  public async registerCustomAudioFile(
    file: File,
    mode: 'continuous_friction' | 'distance_tap'
  ): Promise<PropDefinition> {
    await this.ensureStarted();
    const arr = await file.arrayBuffer();
    const decoded = await this.ctx!.decodeAudioData(arr);
    const id = `custom_${Date.now()}`;
    const pseudoUrl = `custom://${id}`;
    this.bufferCache.set(pseudoUrl, decoded);

    const cleanName = file.name.replace(/\.[^/.]+$/, '').slice(0, 14) || '自定义音源';
    const prop: PropDefinition = {
      id,
      name: cleanName,
      enName: `Custom · ${mode === 'continuous_friction' ? 'Loop' : 'Slice'}`,
      category: 'custom',
      mode,
      color: '#cf92a3',
      description: `本地导入文件（${(decoded.duration).toFixed(1)}s · ${decoded.sampleRate}Hz）。`,
      icon: 'custom',
      loopUrl: mode === 'continuous_friction' ? pseudoUrl : undefined,
      sliceUrls: mode === 'distance_tap' ? [pseudoUrl] : undefined,
      baseGain: 0.9,
      pitchJitter: mode === 'distance_tap' ? 0.05 : 0.01,
      filterBaseHz: mode === 'continuous_friction' ? 2200 : 12000,
      filterSpeedHz: mode === 'continuous_friction' ? 4200 : 2000,
      filterQ: 0.75,
      filterType: 'lowpass',
      triggerDistance: 0.19,
      isCustom: true,
    };

    this.propsById.set(prop.id, prop);
    return prop;
  }

  public applyEffects(next: EngineEffectsState): void {
    this.effects = { ...next };
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const tau = 0.028;

    const targetMaster = next.muted ? 0 : next.masterVolume;
    this.masterGain?.gain.setTargetAtTime(targetMaster, now, 0.025);

    const sec = Math.max(0.08, Math.min(0.65, next.delayTimeMs / 1000));
    this.delayL?.delayTime.setTargetAtTime(sec, now, 0.045);
    this.delayR?.delayTime.setTargetAtTime(sec, now, 0.045);

    const fb = Math.max(0, Math.min(0.72, next.delayFeedback));
    this.delayFbL?.gain.setTargetAtTime(next.delayEnabled ? fb : 0, now, tau);
    this.delayFbR?.gain.setTargetAtTime(next.delayEnabled ? fb : 0, now, tau);
    this.delaySendGain?.gain.setTargetAtTime(next.delayEnabled ? 1.0 : 0, now, tau);
    this.delayWetGain?.gain.setTargetAtTime(next.delayEnabled ? next.delayMix : 0, now, tau);

    // 独立左右耳捂耳耳压效应（Ear Cupping）
    this.applyCupChain(this.cupLeftChain, next.cupLeft, now);
    this.applyCupChain(this.cupRightChain, next.cupRight, now);

    // 更新环境声音量与源
    const ambTarget = next.ambienceType === 'off' ? 0 : next.ambienceType === 'preamp' ? next.ambienceVolume * 0.22 : next.ambienceVolume * 0.65;
    this.ambienceGain?.gain.setTargetAtTime(ambTarget, now, 0.08);
    void this.updateAmbienceSource();
  }

  private currentAmbienceType: AmbienceType = 'off';

  private async updateAmbienceSource(): Promise<void> {
    if (!this.ctx || !this.ambienceGain) return;
    const desired = this.effects.ambienceType;
    if (desired === this.currentAmbienceType && (desired === 'off' || this.ambienceSource)) return;

    this.currentAmbienceType = desired;
    if (this.ambienceSource) {
      try {
        this.ambienceSource.stop();
        this.ambienceSource.disconnect();
      } catch {
        // ignore already stopped
      }
      this.ambienceSource = null;
    }

    if (desired === 'off') return;

    let buf: AudioBuffer | null = null;
    if (desired === 'preamp') {
      buf = this.preampBuffer;
    } else if (desired === 'rain') {
      buf = await this.loadBuffer('/audio/ambience_rain_loop.wav');
    } else if (desired === 'campfire') {
      buf = await this.loadBuffer('/audio/ambience_campfire_loop.wav');
    }

    if (!buf || !this.ctx || !this.ambienceGain || this.currentAmbienceType !== desired) return;

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(this.ambienceGain);
    src.start();
    this.ambienceSource = src;
  }

  private applyCupChain(chain: EarCupChain | null, cupped: boolean, now: number): void {
    if (!chain) return;
    const tau = 0.055;
    if (cupped) {
      chain.lowpass.frequency.setTargetAtTime(380, now, tau);
      chain.lowpass.Q.setTargetAtTime(1.15, now, tau);
      chain.cavityPeak.gain.setTargetAtTime(6.5, now, tau);
      chain.outputGain.gain.setTargetAtTime(0.86, now, tau);
      chain.palmRumbleGain.gain.setTargetAtTime(0.015, now, 0.08);
    } else {
      chain.lowpass.frequency.setTargetAtTime(20000, now, tau);
      chain.lowpass.Q.setTargetAtTime(0.7, now, tau);
      chain.cavityPeak.gain.setTargetAtTime(0, now, tau);
      chain.outputGain.gain.setTargetAtTime(1.0, now, tau);
      chain.palmRumbleGain.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  public async ensureVoice(voiceId: string, propId: string, isLive = false, volumeScale = 1.0): Promise<VoiceChannel | null> {
    if (!this.ready) await this.ensureStarted();
    const ctx = this.ctx;
    const dryBus = this.propDryBus;
    const delayBus = this.propDelayBus;
    const prop = this.propsById.get(propId);
    if (!ctx || !dryBus || !delayBus || !prop) return null;

    const existing = this.voices.get(voiceId);
    if (existing && existing.prop.id === propId) {
      existing.volumeScale = volumeScale;
      return existing;
    }
    if (existing) {
      this.destroyVoice(voiceId);
    }

    const inputGain = ctx.createGain();
    inputGain.gain.value = prop.baseGain * volumeScale;

    const loopGain = ctx.createGain();
    loopGain.gain.value = 0.0;

    const filter = ctx.createBiquadFilter();
    filter.type = prop.filterType;
    filter.frequency.value = prop.filterBaseHz;
    filter.Q.value = prop.filterQ;

    const proxLow = ctx.createBiquadFilter();
    proxLow.type = 'lowshelf';
    proxLow.frequency.value = 200;
    proxLow.gain.value = 0;

    const proxAir = ctx.createBiquadFilter();
    proxAir.type = 'highshelf';
    proxAir.frequency.value = 9500;
    proxAir.gain.value = 0;

    // Path A: 耳外远场 3D HRTF 通路
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 0.14;
    panner.maxDistance = 4.0;
    panner.rolloffFactor = 1.15;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 360;
    panner.positionX.value = 0.25;
    panner.positionY.value = 0;
    panner.positionZ.value = -0.18;

    const hrtfGain = ctx.createGain();
    hrtfGain.gain.value = 1.0;

    const voiceDelaySend = ctx.createGain();
    voiceDelaySend.gain.value = 1.0;

    // Path B: 近场耳道直耦通路（半闭管腔体塑形 + 单侧振膜高隔离直通）
    const inEarOccludeLP = ctx.createBiquadFilter();
    inEarOccludeLP.type = 'lowpass';
    inEarOccludeLP.frequency.value = 16000;
    inEarOccludeLP.Q.value = 0.8;

    const inEarTympanicShelf = ctx.createBiquadFilter();
    inEarTympanicShelf.type = 'lowshelf';
    inEarTympanicShelf.frequency.value = 115;
    inEarTympanicShelf.gain.value = 0;

    const inEarCanalPeak = ctx.createBiquadFilter();
    inEarCanalPeak.type = 'peaking';
    inEarCanalPeak.frequency.value = 2600;
    inEarCanalPeak.Q.value = 1.6;
    inEarCanalPeak.gain.value = 0;

    const inEarGainL = ctx.createGain();
    inEarGainL.gain.value = 0;
    const inEarGainR = ctx.createGain();
    inEarGainR.gain.value = 0;
    const inEarMerger = ctx.createChannelMerger(2);

    loopGain.connect(filter);
    filter.connect(inputGain);
    inputGain.connect(proxLow);
    proxLow.connect(proxAir);

    // 连接 Path A
    proxAir.connect(panner);
    panner.connect(hrtfGain);
    hrtfGain.connect(dryBus);
    hrtfGain.connect(voiceDelaySend);
    voiceDelaySend.connect(delayBus);

    // 连接 Path B
    proxAir.connect(inEarOccludeLP);
    inEarOccludeLP.connect(inEarTympanicShelf);
    inEarTympanicShelf.connect(inEarCanalPeak);
    inEarCanalPeak.connect(inEarGainL);
    inEarCanalPeak.connect(inEarGainR);
    inEarGainL.connect(inEarMerger, 0, 0);
    inEarGainR.connect(inEarMerger, 0, 1);
    inEarMerger.connect(dryBus);

    const voice: VoiceChannel = {
      id: voiceId,
      prop,
      inputGain,
      loopGain,
      filter,
      proxLow,
      proxAir,
      panner,
      hrtfGain,
      voiceDelaySend,
      inEarOccludeLP,
      inEarTympanicShelf,
      inEarCanalPeak,
      inEarGainL,
      inEarGainR,
      inEarMerger,
      loopSource: null,
      lastNx: 0,
      lastNy: -0.6,
      accumDist: 0,
      lastMoveTime: 0,
      lastGrainTime: 0,
      lastTriggerTime: 0,
      sliceCursor: 0,
      volumeScale,
      currentProx: 0,
      currentInEar: 0,
      isLive,
    };

    this.voices.set(voiceId, voice);

    if (prop.loopUrl) {
      const buf = await this.loadBuffer(prop.loopUrl);
      if (buf && this.voices.get(voiceId) === voice && this.ctx) {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        // 避免不同轨道同起点造成梳状滤波
        src.start(0, Math.random() * Math.max(0.1, buf.duration - 0.1));
        src.connect(loopGain);
        voice.loopSource = src;
      }
    }

    if (prop.sliceUrls) {
      void Promise.allSettled(prop.sliceUrls.map((u) => this.loadBuffer(u)));
    }

    return voice;
  }

  public setVoiceVolume(voiceId: string, scale: number): void {
    const v = this.voices.get(voiceId);
    if (!v || !this.ctx) return;
    v.volumeScale = scale;
    v.inputGain.gain.setTargetAtTime(v.prop.baseGain * scale, this.ctx.currentTime, 0.03);
  }

  public destroyVoice(voiceId: string): void {
    const v = this.voices.get(voiceId);
    if (!v) return;
    this.voices.delete(voiceId);
    try {
      if (v.loopSource) {
        v.loopSource.stop();
        v.loopSource.disconnect();
      }
      v.loopGain.disconnect();
      v.filter.disconnect();
      v.inputGain.disconnect();
      v.proxLow.disconnect();
      v.proxAir.disconnect();
      v.panner.disconnect();
      v.hrtfGain.disconnect();
      v.voiceDelaySend.disconnect();
      v.inEarOccludeLP.disconnect();
      v.inEarTympanicShelf.disconnect();
      v.inEarCanalPeak.disconnect();
      v.inEarGainL.disconnect();
      v.inEarGainR.disconnect();
      v.inEarMerger.disconnect();
    } catch {
      // ignore teardown errors
    }
  }

  public silenceVoice(voiceId: string): void {
    const v = this.voices.get(voiceId);
    if (!v || !this.ctx) return;
    v.loopGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.055);
  }

  private applySpatialRouting(v: VoiceChannel, frame: SpatialFrame, now: number): {
    proxAmp: number;
    inEarApplied: number;
  } {
    const coords = stageToListenerMeters(frame.nx, frame.ny, frame.elevation);
    v.panner.positionX.setTargetAtTime(coords.x, now, 0.014);
    v.panner.positionY.setTargetAtTime(coords.y, now, 0.014);
    v.panner.positionZ.setTargetAtTime(coords.z, now, 0.014);

    v.currentProx = coords.proxFactor;
    const proxAmp = coords.proxFactor * this.effects.proximityStrength;
    const d = coords.inEarDepth * this.effects.inEarStrength;
    v.currentInEar = d;

    // 抑制远场前置低频随 d 增大对对侧耳造成衍射串音，把贴膜低频交给 Path B 纯单侧输出
    v.proxLow.gain.setTargetAtTime(proxAmp * 6.5 * (1 - d * 0.85), now, 0.025);
    v.proxAir.gain.setTargetAtTime(proxAmp * 5.2 * (1 - d * 0.45), now, 0.025);

    // 等功率交叉淡化：耳外 HRTF ⇄ 耳道单侧直耦
    const hrtfWeight = Math.cos(d * Math.PI * 0.5);
    const directWeight = Math.sin(d * Math.PI * 0.5);
    v.hrtfGain.gain.setTargetAtTime(hrtfWeight, now, 0.018);

    // 入耳自动闪避回声：进入耳道瞬间切断 95% 乒乓延迟发送，保持极致干声贴膜感
    v.voiceDelaySend.gain.setTargetAtTime(1 - d * 0.95, now, 0.025);

    // 耳道半闭管腔体塑形：柔化外耳高频散射 + 鼓膜气压微振 + 管腔共振峰偏移
    v.inEarOccludeLP.frequency.setTargetAtTime(16000 - d * 9400, now, 0.025);
    v.inEarTympanicShelf.gain.setTargetAtTime(d * 8.5, now, 0.025);
    v.inEarCanalPeak.frequency.setTargetAtTime(2650 - d * 700, now, 0.025);
    v.inEarCanalPeak.gain.setTargetAtTime(d * 4.2, now, 0.025);

    // >42dB 单侧胶囊隔离（对侧仅留极微弱骨导质感，彻底消除双耳正中拉扯）
    const ipsiGain = directWeight * 1.16;
    const contraGain = directWeight * 0.007 * (1 - d * 0.5);
    if (coords.earSide < 0) {
      v.inEarGainL.gain.setTargetAtTime(ipsiGain, now, 0.018);
      v.inEarGainR.gain.setTargetAtTime(contraGain, now, 0.018);
    } else {
      v.inEarGainL.gain.setTargetAtTime(contraGain, now, 0.018);
      v.inEarGainR.gain.setTargetAtTime(ipsiGain, now, 0.018);
    }

    return { proxAmp, inEarApplied: d };
  }

  public updateVoice(voiceId: string, frame: SpatialFrame): void {
    const v = this.voices.get(voiceId);
    if (!v || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const { proxAmp } = this.applySpatialRouting(v, frame, now);

    const moved = Math.hypot(frame.nx - v.lastNx, frame.ny - v.lastNy);
    v.lastNx = frame.nx;
    v.lastNy = frame.ny;

    if (!frame.active) {
      v.loopGain.gain.setTargetAtTime(0, now, 0.06);
      v.accumDist = 0;
      return;
    }

    const speed = Math.max(0, frame.speed);
    if (speed > 0.06) {
      v.lastMoveTime = now;
    }
    const idleMs = (now - v.lastMoveTime) * 1000;
    const movingBoost = idleMs < 95 ? Math.min(1.0, speed / 1.55) : 0;

    const mode = v.prop.mode;

    if (mode === 'continuous_friction') {
      // 吹气/猫咪呼噜/耳廓揉捏按住时保持各自基底共鸣；纯刷子/羽毛停止移动后平滑归零
      const holdFloor = v.prop.holdFloor ? v.prop.holdFloor + proxAmp * 0.45 : 0.0;
      const targetGain = Math.min(1.0, Math.max(holdFloor, Math.pow(movingBoost, 0.72) * (0.85 + proxAmp * 0.35)));
      const targetFreq = Math.min(16000, v.prop.filterBaseHz + movingBoost * v.prop.filterSpeedHz + proxAmp * 850);
      v.loopGain.gain.setTargetAtTime(targetGain, now, targetGain > 0.05 ? 0.024 : 0.055);
      v.filter.frequency.setTargetAtTime(targetFreq, now, 0.028);
      if (v.loopSource) {
        const rate = 0.94 + movingBoost * 0.14 + proxAmp * 0.03;
        v.loopSource.playbackRate.setTargetAtTime(rate, now, 0.05);
      }
      if (movingBoost > 0.24 && now - v.lastGrainTime > 0.14) {
        v.lastGrainTime = now;
        this.emitRipple(frame.nx, frame.ny, v.prop.color, movingBoost * 0.7, 'brush');
      }
    } else if (mode === 'hybrid_earpick') {
      // 竹制耳勺：连续微刮擦 + 移动累积清脆轻触切片
      const scrapeFloor = proxAmp * 0.12;
      const targetGain = Math.min(0.85, Math.max(scrapeFloor, movingBoost * (0.65 + proxAmp * 0.45)));
      v.loopGain.gain.setTargetAtTime(targetGain, now, 0.026);
      v.filter.frequency.setTargetAtTime(
        Math.max(1200, v.prop.filterBaseHz + (1 - movingBoost) * 600),
        now,
        0.03
      );
      v.accumDist += moved;
      const step = v.prop.triggerDistance ?? 0.13;
      if (v.accumDist >= step && now - v.lastTriggerTime > 0.095) {
        v.accumDist = 0;
        this.triggerSliceOnVoice(v, frame.nx, frame.ny, 0.48 + movingBoost * 0.42);
      }
    } else if (mode === 'distance_tap') {
      v.loopGain.gain.setTargetAtTime(0, now, 0.04);
      v.accumDist += moved;
      const step = v.prop.triggerDistance ?? 0.16;
      if (v.accumDist >= step && now - v.lastTriggerTime > 0.11) {
        v.accumDist = 0;
        this.triggerSliceOnVoice(v, frame.nx, frame.ny, 0.56 + movingBoost * 0.4);
      }
    } else if (mode === 'granular_liquid') {
      // 碳酸气泡 & 芦荟胶：靠近耳侧密度与湿润感上升
      const wetBase = 0.22 + proxAmp * 0.55;
      const targetGain = Math.min(1.0, wetBase + movingBoost * 0.48);
      v.loopGain.gain.setTargetAtTime(targetGain, now, 0.04);
      const targetFreq = Math.min(14500, v.prop.filterBaseHz + proxAmp * 2600 + movingBoost * v.prop.filterSpeedHz);
      v.filter.frequency.setTargetAtTime(targetFreq, now, 0.035);

      const grainInterval = v.prop.grainFast
        ? Math.max(0.085, 0.36 - proxAmp * 0.21 - movingBoost * 0.1)
        : Math.max(0.18, 0.58 - proxAmp * 0.26 - movingBoost * 0.16);
      if (now - v.lastGrainTime > grainInterval) {
        v.lastGrainTime = now;
        this.triggerSliceOnVoice(v, frame.nx, frame.ny, 0.24 + proxAmp * 0.42 + movingBoost * 0.28, 'grain');
      }
    } else if (mode === 'impulse_snip') {
      v.loopGain.gain.setTargetAtTime(0, now, 0.03);
      v.accumDist += moved;
      const step = v.prop.triggerDistance ?? 0.24;
      if (v.accumDist >= step && now - v.lastTriggerTime > 0.2) {
        v.accumDist = 0;
        this.triggerSliceOnVoice(v, frame.nx, frame.ny, 0.72 + movingBoost * 0.25);
      }
    } else if (mode === 'resonance_fork') {
      v.loopGain.gain.setTargetAtTime(0, now, 0.03);
    }
  }

  public async triggerVoiceImpulse(voiceId: string, propId: string, frame: SpatialFrame): Promise<void> {
    const v = await this.ensureVoice(voiceId, propId, voiceId === 'live', 1.0);
    if (!v || !this.ctx) return;
    // 若目标切片尚未解码进缓存，先等待首片加载完成，防止首次点击新道具丢音
    const slices = v.prop.sliceUrls;
    if (slices && slices.length > 0) {
      const nextUrl = slices[v.sliceCursor % slices.length];
      if (!this.bufferCache.has(nextUrl)) {
        await this.loadBuffer(nextUrl);
      }
    }
    const now = this.ctx.currentTime;
    this.applySpatialRouting(v, frame, now);
    this.triggerSliceOnVoice(v, frame.nx, frame.ny, 0.92, 'impulse');
  }

  private triggerSliceOnVoice(
    v: VoiceChannel,
    nx: number,
    ny: number,
    gain = 0.85,
    rippleKind: 'impulse' | 'grain' = 'impulse'
  ): void {
    const ctx = this.ctx;
    const slices = v.prop.sliceUrls;
    if (!ctx || !slices || slices.length === 0) return;

    const url = slices[v.sliceCursor % slices.length];
    v.sliceCursor = (v.sliceCursor + 1 + Math.floor(Math.random() * Math.max(1, slices.length - 1))) % slices.length;
    const buf = this.bufferCache.get(url);
    if (!buf) {
      void this.loadBuffer(url);
      return;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const jitter = (Math.random() * 2 - 1) * v.prop.pitchJitter;
    src.playbackRate.value = Math.max(0.6, Math.min(1.5, 1 + jitter));

    const g = ctx.createGain();
    const volJitter = 0.88 + Math.random() * 0.22;
    g.gain.value = gain * volJitter;

    src.connect(g);
    g.connect(v.inputGain);
    src.start();
    v.lastTriggerTime = ctx.currentTime;

    this.emitRipple(nx, ny, v.prop.color, Math.min(1, gain), rippleKind);
  }

  private emitRipple(nx: number, ny: number, color: string, intensity: number, kind: 'impulse' | 'grain' | 'brush'): void {
    if (this.onRipple) {
      this.onRipple({ nx, ny, color, intensity, kind });
    }
  }

  public getMeters(): MeterSnapshot {
    if (!this.analyserL || !this.analyserR) {
      return { rmsL: 0, rmsR: 0, peakL: 0, peakR: 0, delayPulseL: 0, delayPulseR: 0 };
    }
    this.analyserL.getFloatTimeDomainData(this.meterBufL);
    this.analyserR.getFloatTimeDomainData(this.meterBufR);

    let sumL = 0;
    let sumR = 0;
    let peakL = 0;
    let peakR = 0;
    for (let i = 0; i < this.meterBufL.length; i++) {
      const aL = Math.abs(this.meterBufL[i]);
      const aR = Math.abs(this.meterBufR[i]);
      sumL += aL * aL;
      sumR += aR * aR;
      if (aL > peakL) peakL = aL;
      if (aR > peakR) peakR = aR;
    }

    let dSumL = 0;
    let dSumR = 0;
    if (this.delayAnalyserL && this.delayAnalyserR && this.effects.delayEnabled) {
      this.delayAnalyserL.getFloatTimeDomainData(this.delayBufL);
      this.delayAnalyserR.getFloatTimeDomainData(this.delayBufR);
      for (let i = 0; i < this.delayBufL.length; i++) {
        dSumL += this.delayBufL[i] * this.delayBufL[i];
        dSumR += this.delayBufR[i] * this.delayBufR[i];
      }
    }

    return {
      rmsL: Math.min(1, Math.sqrt(sumL / this.meterBufL.length) * 3.1),
      rmsR: Math.min(1, Math.sqrt(sumR / this.meterBufR.length) * 3.1),
      peakL: Math.min(1, peakL),
      peakR: Math.min(1, peakR),
      delayPulseL: Math.min(1, Math.sqrt(dSumL / this.delayBufL.length) * 4.5),
      delayPulseR: Math.min(1, Math.sqrt(dSumR / this.delayBufR.length) * 4.5),
    };
  }

  public async startRecording(onStarted?: () => void): Promise<boolean> {
    await this.ensureStarted();
    if (!this.recorderNode || !this.workletReady) return false;
    this.recLeftChunks = [];
    this.recRightChunks = [];
    this.recSampleCount = 0;
    this.isRecording = true;
    this.recStartCallback = onStarted ?? null;
    this.recorderNode.port.postMessage({ type: 'start' });
    this.recStartCallback?.();
    return true;
  }

  public stopRecording(): Promise<WavEncodeResult | null> {
    if (!this.recorderNode || !this.isRecording) return Promise.resolve(null);
    this.isRecording = false;
    return new Promise((resolve) => {
      this.recStopResolve = resolve;
      this.recorderNode!.port.postMessage({ type: 'stop' });
    });
  }

  private handleRecorderMessage(msg: { type: string; left?: Float32Array; right?: Float32Array }): void {
    if (!msg) return;
    if (msg.type === 'chunk' && msg.left && msg.right) {
      this.recLeftChunks.push(msg.left);
      this.recRightChunks.push(msg.right);
      this.recSampleCount += msg.left.length;
    } else if (msg.type === 'stopped') {
      const resolve = this.recStopResolve;
      this.recStopResolve = null;
      if (resolve) {
        const wav = encodeStereoWav(this.recLeftChunks, this.recRightChunks, this.sampleRate, 24);
        this.recLeftChunks = [];
        this.recRightChunks = [];
        resolve(wav);
      }
    }
  }
}

export const audioEngine = new AudioEngine();
