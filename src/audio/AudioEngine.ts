import { AmbienceType, BUILTIN_PROPS, PropDefinition } from './propCatalog';
import {
  EAR_CANAL_X,
  PINNA_ZONE_DSP,
  PinnaZone,
  inferPinnaZoneFrom3D,
} from './pinnaZones';
import { WavEncodeResult, encodeStereoWav } from './wavEncoder';
import { Ku100HrirTable, loadKu100HrirTable } from './Ku100HrirLoader';
import { GranularVoicePlayer } from './GranularTexturePlayer';

export type SpatialEngineMode = 'ku100_hrir' | 'webaudio_hrtf';
export type TextureSynthMode = 'granular' | 'loop';
export type RoomPresetId = 'anechoic' | 'booth' | 'study' | 'stairway' | 'hall';

export const ROOM_PRESETS: Array<{ id: RoomPresetId; label: string; note: string }> = [
  { id: 'anechoic', label: '消声暗室', note: '纯干声无反射' },
  { id: 'booth', label: '录音棚', note: '紧凑吸音控制室' },
  { id: 'study', label: '静谧书房', note: '温暖居家小空间' },
  { id: 'stairway', label: '瓷砖回廊', note: '通透清亮反射' },
  { id: 'hall', label: '木质厅堂', note: '宽阔柔和尾音' },
];

export interface SpatialFrame {
  x: number;           // 3D 右手坐标系米制 X（-X 左耳，+X 右耳）
  y: number;           // 3D 右手坐标系米制 Y（+Y 头顶，-Y 颈侧）
  z: number;           // 3D 右手坐标系米制 Z（-Z 额前人脸，+Z 后脑）
  speed: number;       // 3D 移动速度（米 / 秒，或归一化标定）
  active: boolean;     // 是否处于按住/悬停激活态
  zone?: PinnaZone;    // 若由 3D 射线明确命中硅胶耳分区则直传
  earSide?: -1 | 1;
  contactDepth?: number; // 0..1 表面贴合深度
}

export interface EngineEffectsState {
  spatialEngine: SpatialEngineMode;
  textureMode: TextureSynthMode;
  roomPreset: RoomPresetId;
  roomMix: number;            // 0..0.85
  masterVolume: number;       // 0..1.2
  proximityStrength: number;  // 0..1
  inEarStrength: number;      // 0..1 入耳直耦深度
  pinnaZoneStrength: number;  // 0..1 L1 硅胶耳 5 分区声学塑形强度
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
  x: number;
  y: number;
  z: number;
  color: string;
  intensity: number;
  kind: 'impulse' | 'grain' | 'brush';
}

export interface ListenerSpaceEval {
  hrtfX: number;
  hrtfY: number;
  hrtfZ: number;
  minEarDistMeters: number;
  proxFactor: number;
  inEarDepth: number;
  contactDepth: number;
  zone: PinnaZone;
  earSide: -1 | 1;
  azimuthDeg: number;
  elevationDeg: number;
}

export const DEFAULT_EFFECTS: EngineEffectsState = {
  spatialEngine: 'ku100_hrir',
  textureMode: 'granular',
  roomPreset: 'booth',
  roomMix: 0.22,
  masterVolume: 0.82,
  proximityStrength: 0.85,
  inEarStrength: 0.95,
  pinnaZoneStrength: 1.0,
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

/**
 * 预生成柔和双曲正切软饱和曲线，供硅胶结构传导层模拟固体摩擦的温润低频谐波。
 */
function createSoftSaturationCurve(amount = 1.6): Float32Array<ArrayBuffer> {
  const n = 512;
  const buf = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buf);
  const denom = Math.tanh(amount);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * amount) / denom;
  }
  return curve;
}

const STRUCT_CURVE = createSoftSaturationCurve(1.6);

/**
 * 基于真实 3D 米制坐标计算耳距、方位角、俯仰角、L1 耳廓分区与防穿模 HRTF 坐标。
 * 坐标系与 Three.js 1:1 统一：+X 右耳、+Y 头顶、-Z 额前、+Z 后脑。
 */
export function evaluate3DListenerSpace(frame: {
  x: number;
  y: number;
  z: number;
  zone?: PinnaZone;
  earSide?: -1 | 1;
  contactDepth?: number;
}): ListenerSpaceEval {
  const { x, y, z } = frame;
  const dL = Math.hypot(x + EAR_CANAL_X, y, z);
  const dR = Math.hypot(x - EAR_CANAL_X, y, z);
  const minEarDistMeters = Math.min(dL, dR);

  const inferred = inferPinnaZoneFrom3D(x, y, z);
  const zone: PinnaZone = frame.zone ?? inferred.zone;
  const earSide: -1 | 1 = frame.earSide ?? (dL <= dR ? -1 : 1);
  const contactDepth =
    frame.zone !== undefined && frame.zone !== 'air'
      ? Math.max(0, Math.min(1, frame.contactDepth ?? 1.0))
      : inferred.contactDepth;

  const inEarDepth =
    zone === 'canal'
      ? Math.max(0.88, contactDepth)
      : zone === 'tragus'
      ? Math.max(inferred.inEarDepth, 0.36 * contactDepth)
      : zone === 'concha'
      ? Math.max(inferred.inEarDepth, 0.48 * contactDepth)
      : inferred.inEarDepth;

  // 仅对送入远场 HRTF PannerNode 的坐标做头颅椭球外表面夹紧，避免穿入 (0,0,0) 相位突变
  let hrtfX = x;
  let hrtfY = y;
  let hrtfZ = z;
  const rx = 0.092;
  const ry = 0.112;
  const rz = 0.106;
  const ellip =
    (hrtfX * hrtfX) / (rx * rx) +
    (hrtfY * hrtfY) / (ry * ry) +
    (hrtfZ * hrtfZ) / (rz * rz);
  if (ellip < 1.0 && ellip > 1e-6) {
    const scale = 1.0 / Math.sqrt(ellip);
    hrtfX *= scale;
    hrtfY *= scale;
    hrtfZ *= scale;
  } else if (ellip <= 1e-6) {
    hrtfZ = -rz;
  }

  const proxFactor = Math.max(
    inEarDepth,
    contactDepth * 0.85,
    Math.max(0, Math.min(1, (0.14 - minEarDistMeters) / 0.12))
  );
  const azimuthDeg = (Math.atan2(x, -z) * 180) / Math.PI;
  const elevationDeg = (Math.atan2(y, Math.max(1e-4, Math.hypot(x, z))) * 180) / Math.PI;

  return {
    hrtfX,
    hrtfY,
    hrtfZ,
    minEarDistMeters,
    proxFactor,
    inEarDepth,
    contactDepth,
    zone,
    earSide,
    azimuthDeg,
    elevationDeg,
  };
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
  rawLoopGate: GainNode;
  granularGate: GainNode;
  granularPlayer: GranularVoicePlayer | null;
  filter: BiquadFilterNode;
  proxLow: BiquadFilterNode;
  proxAir: BiquadFilterNode;
  // Path A: 耳外远场 3D 双耳通路（KU100 实测近场 FIR ⇄ 标准 Web Audio HRTF）
  panner: PannerNode;
  ku100Node: AudioWorkletNode | null;
  ku100ModeGain: GainNode;
  webHrtfModeGain: GainNode;
  hrtfOutBus: GainNode;
  hrtfGain: GainNode;
  voiceDelaySend: GainNode;
  voiceRoomSend: GainNode;
  // Path B: 近场 L1 硅胶耳气导 + 结构传导双层直耦通路
  airHP: BiquadFilterNode;
  airLP: BiquadFilterNode;
  cavityPeak: BiquadFilterNode;
  pinnaNotch: BiquadFilterNode;
  tympanicShelf: BiquadFilterNode;
  airLayerGain: GainNode;

  structBP: BiquadFilterNode;
  structDrive: WaveShaperNode;
  structLayerGain: GainNode;

  directBus: GainNode;
  inEarGainL: GainNode;
  inEarGainR: GainNode;
  inEarMerger: ChannelMergerNode;

  loopSource: AudioBufferSourceNode | null;
  lastX: number;
  lastY: number;
  lastZ: number;
  accumDist: number;
  lastMoveTime: number;
  lastGrainTime: number;
  lastTriggerTime: number;
  sliceCursor: number;
  volumeScale: number;
  currentProx: number;
  currentInEar: number;
  currentZone: PinnaZone;
  isLive: boolean;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private isInitializing = false;
  private ready = false;
  private bufferCache = new Map<string, AudioBuffer>();
  private loadingPromises = new Map<string, Promise<AudioBuffer | null>>();

  private propDryBus: GainNode | null = null;
  private propDelayBus: GainNode | null = null;
  private roomSendBus: GainNode | null = null;
  private roomConvolver: ConvolverNode | null = null;
  private roomWetGain: GainNode | null = null;
  private currentRoomLoaded: RoomPresetId = 'anechoic';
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
  private currentAmbienceType: AmbienceType = 'off';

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
  private hrirWorkletReady = false;
  private ku100Table: Ku100HrirTable | null = null;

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
    return 44 + this.recSampleCount * 6;
  }

  public get recordingActive(): boolean {
    return this.isRecording;
  }

  public get workletSupported(): boolean {
    return this.workletReady;
  }

  public get ku100HrirReady(): boolean {
    return this.hrirWorkletReady && this.ku100Table !== null;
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
      while (this.isInitializing) {
        await new Promise((r) => setTimeout(r, 25));
      }
      return;
    }
    this.isInitializing = true;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({ sampleRate: 48000, latencyHint: 'interactive' });
      this.ctx = ctx;

      // Listener 朝向 -Z（额前人脸），头顶朝 +Y，右耳朝 +X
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

        try {
          await ctx.audioWorklet.addModule(resolvePublicAssetUrl('/worklets/ku100-hrir-worklet.js'));
          this.hrirWorkletReady = true;
          void this.initKu100HrirTable();
        } catch (err) {
          console.warn('[AsimR] KU100 NF-HRIR Worklet 初始化失败，回退标准 Web HRTF：', err);
          this.hrirWorkletReady = false;
        }
      }

      await ctx.resume();
      this.ready = true;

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

    // Stereo Ping-Pong Delay 回路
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

    const ambienceGain = ctx.createGain();
    ambienceGain.gain.value = 0.0;

    const preCupBus = ctx.createGain();
    dryGain.connect(preCupBus);
    delayWetGain.connect(preCupBus);
    ambienceGain.connect(preCupBus);

    // 真实房间双耳脉冲响应卷积（Aachen AIR BRIR, normalize=false 保持等响度切换）
    const roomSendBus = ctx.createGain();
    roomSendBus.gain.value = 1.0;
    const roomSplit = ctx.createChannelSplitter(2);
    const roomMerge = ctx.createChannelMerger(2);
    const xDelayL = ctx.createDelay(0.01);
    const xDelayR = ctx.createDelay(0.01);
    xDelayL.delayTime.value = 0.00035;
    xDelayR.delayTime.value = 0.00035;
    const xGainL = ctx.createGain();
    const xGainR = ctx.createGain();
    xGainL.gain.value = 0.18;
    xGainR.gain.value = 0.18;
    roomSendBus.connect(roomSplit);
    roomSplit.connect(roomMerge, 0, 0);
    roomSplit.connect(roomMerge, 1, 1);
    roomSplit.connect(xDelayL, 0);
    xDelayL.connect(xGainL);
    xGainL.connect(roomMerge, 0, 1);
    roomSplit.connect(xDelayR, 1);
    xDelayR.connect(xGainR);
    xGainR.connect(roomMerge, 0, 0);

    const roomConvolver = ctx.createConvolver();
    roomConvolver.normalize = false;
    const roomWetGain = ctx.createGain();
    roomWetGain.gain.value = 0.0;
    roomMerge.connect(roomConvolver);
    roomConvolver.connect(roomWetGain);
    roomWetGain.connect(preCupBus);

    // 独立左右耳捂耳通道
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
    this.roomSendBus = roomSendBus;
    this.roomConvolver = roomConvolver;
    this.roomWetGain = roomWetGain;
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

  private async initKu100HrirTable(): Promise<void> {
    const table = await loadKu100HrirTable(resolvePublicAssetUrl);
    if (!table || !this.ctx) return;
    this.ku100Table = table;
    const now = this.ctx.currentTime;
    for (const v of this.voices.values()) {
      if (v.ku100Node) {
        this.pushTableToWorklet(v.ku100Node, table);
        const useKu100 = this.effects.spatialEngine === 'ku100_hrir';
        v.ku100ModeGain.gain.setTargetAtTime(useKu100 ? 1.0 : 0.0, now, 0.025);
        v.webHrtfModeGain.gain.setTargetAtTime(useKu100 ? 0.0 : 1.0, now, 0.025);
      }
    }
  }

  private pushTableToWorklet(node: AudioWorkletNode, table: Ku100HrirTable): void {
    const dirsCopy = table.dirs.slice(0);
    const irCopy = table.irData.slice(0);
    node.port.postMessage(
      {
        type: 'table',
        taps: table.taps,
        radii: table.radii,
        dirCount: table.dirCount,
        dirs: dirsCopy,
        irData: irCopy,
      },
      [dirsCopy.buffer, irCopy.buffer]
    );
  }

  private async preloadAllBuiltin(): Promise<void> {
    await new Promise((r) => setTimeout(r, 1500));
    const urls = new Set<string>();
    for (const p of BUILTIN_PROPS) {
      if (p.loopUrl) urls.add(p.loopUrl);
      if (p.sliceUrls) p.sliceUrls.forEach((u) => urls.add(u));
    }
    urls.add('/audio/ambience_rain_loop.wav');
    urls.add('/audio/ambience_campfire_loop.wav');
    urls.add('/acoustics/brir_booth.wav');
    urls.add('/acoustics/brir_study.wav');
    urls.add('/acoustics/brir_stairway.wav');
    urls.add('/acoustics/brir_hall.wav');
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
      description: `本地导入文件（${decoded.duration.toFixed(1)}s · ${decoded.sampleRate}Hz）。`,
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

    this.applyCupChain(this.cupLeftChain, next.cupLeft, now);
    this.applyCupChain(this.cupRightChain, next.cupRight, now);

    // 平滑切换 KU100 实测近场 FIR ⇄ 标准 Web Audio HRTF 与颗粒重构 ⇄ 原始循环
    for (const v of this.voices.values()) {
      const useKu100 = next.spatialEngine === 'ku100_hrir' && v.ku100Node !== null && this.ku100Table !== null;
      v.ku100ModeGain.gain.setTargetAtTime(useKu100 ? 1.0 : 0.0, now, 0.025);
      v.webHrtfModeGain.gain.setTargetAtTime(useKu100 ? 0.0 : 1.0, now, 0.025);

      const useGranular = next.textureMode === 'granular' && v.granularPlayer !== null;
      v.granularGate.gain.setTargetAtTime(useGranular ? 1.0 : 0.0, now, 0.03);
      v.rawLoopGate.gain.setTargetAtTime(useGranular ? 0.0 : 1.0, now, 0.03);
      v.granularPlayer?.setEnabled(next.textureMode === 'granular');
    }

    const ambTarget =
      next.ambienceType === 'off'
        ? 0
        : next.ambienceType === 'preamp'
        ? next.ambienceVolume * 0.22
        : next.ambienceVolume * 0.65;
    this.ambienceGain?.gain.setTargetAtTime(ambTarget, now, 0.08);
    void this.updateAmbienceSource();
    void this.updateRoomConvolver(next.roomPreset, next.roomMix);
  }

  private async updateRoomConvolver(preset: RoomPresetId, mix: number): Promise<void> {
    if (!this.ctx || !this.roomConvolver || !this.roomWetGain) return;
    if (preset === 'anechoic' || mix <= 0.001) {
      this.currentRoomLoaded = preset;
      this.roomWetGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.045);
      return;
    }
    if (this.currentRoomLoaded === preset && this.roomConvolver.buffer) {
      this.roomWetGain.gain.setTargetAtTime(mix, this.ctx.currentTime, 0.045);
      return;
    }
    const buf = await this.loadBuffer(`/acoustics/brir_${preset}.wav`);
    if (!buf || !this.ctx || !this.roomConvolver || !this.roomWetGain) return;
    if (this.effects.roomPreset !== preset) return;
    this.roomWetGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
    this.roomConvolver.buffer = buf;
    this.currentRoomLoaded = preset;
    this.roomWetGain.gain.setTargetAtTime(this.effects.roomMix, this.ctx.currentTime, 0.065);
  }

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
        // ignore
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

  public async ensureVoice(
    voiceId: string,
    propId: string,
    isLive = false,
    volumeScale = 1.0
  ): Promise<VoiceChannel | null> {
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

    const useGranularInit = this.effects.textureMode === 'granular';
    const rawLoopGate = ctx.createGain();
    rawLoopGate.gain.value = useGranularInit ? 0.0 : 1.0;
    const granularGate = ctx.createGain();
    granularGate.gain.value = useGranularInit ? 1.0 : 0.0;
    rawLoopGate.connect(loopGain);
    granularGate.connect(loopGain);

    const isRhythmicProp = prop.id === 'cat_purr' || prop.id === 'soft_breath';
    const granularPlayer = prop.loopUrl
      ? new GranularVoicePlayer(ctx, granularGate, isRhythmicProp)
      : null;
    if (granularPlayer) {
      granularPlayer.setEnabled(useGranularInit);
    }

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

    // Path A: 耳外远场 3D 双耳通路（KU100 实测近场 FIR ⇄ 标准 Web Audio HRTF 并行无缝切换）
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

    let ku100Node: AudioWorkletNode | null = null;
    if (this.hrirWorkletReady) {
      try {
        ku100Node = new AudioWorkletNode(ctx, 'ku100-hrir-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 1,
          channelCountMode: 'explicit',
        });
        if (this.ku100Table) {
          this.pushTableToWorklet(ku100Node, this.ku100Table);
        }
      } catch (err) {
        console.warn('[AsimR] 创建 KU100 HRIR 节点失败：', err);
        ku100Node = null;
      }
    }

    const useKu100Init =
      this.effects.spatialEngine === 'ku100_hrir' &&
      ku100Node !== null &&
      this.ku100Table !== null;

    const ku100ModeGain = ctx.createGain();
    ku100ModeGain.gain.value = useKu100Init ? 1.0 : 0.0;
    const webHrtfModeGain = ctx.createGain();
    webHrtfModeGain.gain.value = useKu100Init ? 0.0 : 1.0;
    const hrtfOutBus = ctx.createGain();
    hrtfOutBus.gain.value = 1.0;

    const hrtfGain = ctx.createGain();
    hrtfGain.gain.value = 1.0;

    const voiceDelaySend = ctx.createGain();
    voiceDelaySend.gain.value = 1.0;

    const voiceRoomSend = ctx.createGain();
    voiceRoomSend.gain.value = 0.65;

    // Path B: 近场 L1 硅胶耳「气导 + 硅胶结构传导」双层直耦通路
    const airHP = ctx.createBiquadFilter();
    airHP.type = 'highpass';
    airHP.frequency.value = 25;
    airHP.Q.value = 0.7;

    const airLP = ctx.createBiquadFilter();
    airLP.type = 'lowpass';
    airLP.frequency.value = 18000;
    airLP.Q.value = 0.8;

    const cavityPeak = ctx.createBiquadFilter();
    cavityPeak.type = 'peaking';
    cavityPeak.frequency.value = 2600;
    cavityPeak.Q.value = 1.6;
    cavityPeak.gain.value = 0;

    const pinnaNotch = ctx.createBiquadFilter();
    pinnaNotch.type = 'notch';
    pinnaNotch.frequency.value = 7600;
    pinnaNotch.Q.value = 3.0;
    pinnaNotch.gain.value = 0;

    const tympanicShelf = ctx.createBiquadFilter();
    tympanicShelf.type = 'lowshelf';
    tympanicShelf.frequency.value = 115;
    tympanicShelf.gain.value = 0;

    const airLayerGain = ctx.createGain();
    airLayerGain.gain.value = 1.0;

    // 硅胶结构传导层：165Hz 固体传导带通 + 温和软饱和
    const structBP = ctx.createBiquadFilter();
    structBP.type = 'bandpass';
    structBP.frequency.value = 165;
    structBP.Q.value = 1.15;

    const structDrive = ctx.createWaveShaper();
    structDrive.curve = STRUCT_CURVE;
    structDrive.oversample = 'none';

    const structLayerGain = ctx.createGain();
    structLayerGain.gain.value = 0.0;

    const directBus = ctx.createGain();
    directBus.gain.value = 1.0;

    const inEarGainL = ctx.createGain();
    inEarGainL.gain.value = 0;
    const inEarGainR = ctx.createGain();
    inEarGainR.gain.value = 0;
    const inEarMerger = ctx.createChannelMerger(2);

    // 基础前级链路
    loopGain.connect(filter);
    filter.connect(inputGain);
    inputGain.connect(proxLow);
    proxLow.connect(proxAir);

    // 连接 Path A（标准 Web HRTF 与 KU100 实测近场 FIR 并行汇入 hrtfOutBus）
    proxAir.connect(panner);
    panner.connect(webHrtfModeGain);
    webHrtfModeGain.connect(hrtfOutBus);
    if (ku100Node) {
      proxAir.connect(ku100Node);
      ku100Node.connect(ku100ModeGain);
      ku100ModeGain.connect(hrtfOutBus);
    }
    hrtfOutBus.connect(hrtfGain);
    hrtfGain.connect(dryBus);
    hrtfGain.connect(voiceDelaySend);
    voiceDelaySend.connect(delayBus);
    if (this.roomSendBus) {
      hrtfGain.connect(voiceRoomSend);
      voiceRoomSend.connect(this.roomSendBus);
    }

    // 连接 Path B 气导层
    proxAir.connect(airHP);
    airHP.connect(airLP);
    airLP.connect(cavityPeak);
    cavityPeak.connect(pinnaNotch);
    pinnaNotch.connect(tympanicShelf);
    tympanicShelf.connect(airLayerGain);
    airLayerGain.connect(directBus);

    // 连接 Path B 结构传导层
    proxAir.connect(structBP);
    structBP.connect(structDrive);
    structDrive.connect(structLayerGain);
    structLayerGain.connect(directBus);

    // 单侧高隔离输出合并
    directBus.connect(inEarGainL);
    directBus.connect(inEarGainR);
    inEarGainL.connect(inEarMerger, 0, 0);
    inEarGainR.connect(inEarMerger, 0, 1);
    inEarMerger.connect(dryBus);

    const voice: VoiceChannel = {
      id: voiceId,
      prop,
      inputGain,
      loopGain,
      rawLoopGate,
      granularGate,
      granularPlayer,
      filter,
      proxLow,
      proxAir,
      panner,
      ku100Node,
      ku100ModeGain,
      webHrtfModeGain,
      hrtfOutBus,
      hrtfGain,
      voiceDelaySend,
      voiceRoomSend,
      airHP,
      airLP,
      cavityPeak,
      pinnaNotch,
      tympanicShelf,
      airLayerGain,
      structBP,
      structDrive,
      structLayerGain,
      directBus,
      inEarGainL,
      inEarGainR,
      inEarMerger,
      loopSource: null,
      lastX: 0,
      lastY: 0,
      lastZ: -0.2,
      accumDist: 0,
      lastMoveTime: 0,
      lastGrainTime: 0,
      lastTriggerTime: 0,
      sliceCursor: 0,
      volumeScale,
      currentProx: 0,
      currentInEar: 0,
      currentZone: 'air',
      isLive,
    };

    this.voices.set(voiceId, voice);

    if (prop.loopUrl) {
      const buf = await this.loadBuffer(prop.loopUrl);
      if (buf && this.voices.get(voiceId) === voice && this.ctx) {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.start(0, Math.random() * Math.max(0.1, buf.duration - 0.1));
        src.connect(rawLoopGate);
        voice.loopSource = src;
        if (voice.granularPlayer) {
          voice.granularPlayer.setBuffer(buf, isRhythmicProp);
        }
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
      if (v.granularPlayer) {
        v.granularPlayer.dispose();
      }
      v.rawLoopGate.disconnect();
      v.granularGate.disconnect();
      v.loopGain.disconnect();
      v.filter.disconnect();
      v.inputGain.disconnect();
      v.proxLow.disconnect();
      v.proxAir.disconnect();
      v.panner.disconnect();
      if (v.ku100Node) v.ku100Node.disconnect();
      v.ku100ModeGain.disconnect();
      v.webHrtfModeGain.disconnect();
      v.hrtfOutBus.disconnect();
      v.hrtfGain.disconnect();
      v.voiceDelaySend.disconnect();
      v.voiceRoomSend.disconnect();
      v.airHP.disconnect();
      v.airLP.disconnect();
      v.cavityPeak.disconnect();
      v.pinnaNotch.disconnect();
      v.tympanicShelf.disconnect();
      v.airLayerGain.disconnect();
      v.structBP.disconnect();
      v.structDrive.disconnect();
      v.structLayerGain.disconnect();
      v.directBus.disconnect();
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
    v.granularPlayer?.deactivate();
  }

  private applySpatialRouting(
    v: VoiceChannel,
    frame: SpatialFrame,
    now: number
  ): { proxAmp: number; inEarApplied: number; evalSpace: ListenerSpaceEval } {
    const ev = evaluate3DListenerSpace(frame);
    v.panner.positionX.setTargetAtTime(ev.hrtfX, now, 0.014);
    v.panner.positionY.setTargetAtTime(ev.hrtfY, now, 0.014);
    v.panner.positionZ.setTargetAtTime(ev.hrtfZ, now, 0.014);
    if (v.ku100Node) {
      v.ku100Node.port.postMessage({ type: 'pos', x: ev.hrtfX, y: ev.hrtfY, z: ev.hrtfZ });
    }

    const useKu100 =
      this.effects.spatialEngine === 'ku100_hrir' &&
      v.ku100Node !== null &&
      this.ku100Table !== null;
    v.ku100ModeGain.gain.setTargetAtTime(useKu100 ? 1.0 : 0.0, now, 0.025);
    v.webHrtfModeGain.gain.setTargetAtTime(useKu100 ? 0.0 : 1.0, now, 0.025);

    v.currentProx = ev.proxFactor;
    v.currentZone = ev.zone;
    const proxAmp = ev.proxFactor * this.effects.proximityStrength;

    const zd = PINNA_ZONE_DSP[ev.zone];
    const zoneStrength = this.effects.pinnaZoneStrength;
    const inEarStr = this.effects.inEarStrength;

    // 混合直耦权重：在耳道深处主要受 inEarStrength 控制，其余耳廓分区受 contactBlend * pinnaZoneStrength 驱动
    const canalWeight = ev.inEarDepth * inEarStr;
    const pinnaContactWeight =
      ev.zone === 'air' ? 0 : ev.contactDepth * zd.contactBlend * zoneStrength;
    const d = Math.max(canalWeight, pinnaContactWeight * Math.max(0.35, inEarStr));
    v.currentInEar = canalWeight;

    // 抑制远场低频串耳，把贴膜低频交给 Path B 纯单侧输出；实测 KU100 近场已含低频绕射故自由场低频补偿收敛至 0.35
    const freeFieldProxScale = useKu100 && ev.minEarDistMeters >= 0.2 ? 0.35 : 1.0;
    v.proxLow.gain.setTargetAtTime(proxAmp * 6.5 * freeFieldProxScale * (1 - d * 0.85), now, 0.025);
    v.proxAir.gain.setTargetAtTime(proxAmp * 5.2 * (1 - d * 0.45), now, 0.025);

    // 等功率交叉淡化：耳外 HRTF ⇄ 近场耳廓/耳道直耦
    const hrtfWeight = Math.cos(d * Math.PI * 0.5);
    const directWeight = Math.sin(d * Math.PI * 0.5);
    v.hrtfGain.gain.setTargetAtTime(hrtfWeight, now, 0.02);

    // 入耳 / 贴耳回声自动闪避
    const duckFactor = ev.zone === 'air' ? canalWeight * 0.95 : Math.max(canalWeight * 0.95, zd.delayDuck * ev.contactDepth * inEarStr);
    v.voiceDelaySend.gain.setTargetAtTime(Math.max(0.05, 1 - duckFactor), now, 0.028);

    // 真实房间反射近场干湿物理：越贴耳越干（避免贴耳刮擦染上远场混响）
    const roomSendLevel = (1 - d * 0.94) * Math.min(1.25, 0.45 + ev.minEarDistMeters * 2.2);
    v.voiceRoomSend.gain.setTargetAtTime(roomSendLevel, now, 0.032);

    // L1 气导 + 硅胶结构传导双层滤波插值
    const activeZ = ev.zone === 'air' ? 0 : zoneStrength * Math.max(0.4, ev.contactDepth);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

    const airHpFreq = lerp(30, zd.airHp, activeZ);
    let airLpFreq = lerp(18000, zd.airLp, activeZ);
    let tympGainDb = lerp(ev.inEarDepth * 8.5 * inEarStr, zd.tympanicDb, activeZ);

    // 耳屏 (tragus) 特殊气门动态调制：按刮时低通在 580Hz–4800Hz 间呼吸开合 + 鼓膜气压泵动
    if (ev.zone === 'tragus' && activeZ > 0.1) {
      const motionNorm = Math.min(1, frame.speed / 0.45);
      const lfo = 0.5 + 0.5 * Math.sin(now * (5.2 + motionNorm * 6.5));
      const valve = lfo * (0.45 + 0.55 * motionNorm);
      airLpFreq = lerp(580, 4800, 1 - valve * 0.85);
      tympGainDb += valve * 4.5 * activeZ;
    }

    const peakFreq = lerp(2400, zd.peakHz, activeZ);
    const peakQ = lerp(0.8, zd.peakQ, activeZ);
    const peakDb = lerp(ev.inEarDepth * 3.5 * inEarStr, zd.peakDb, activeZ);

    const notchFreq = lerp(7000, zd.notchHz, activeZ);
    const notchQ = lerp(1.0, zd.notchQ, activeZ);
    const notchDb = lerp(0, zd.notchDb, activeZ);

    const airG = lerp(1.0, zd.airGain, activeZ);
    const structG = lerp(ev.inEarDepth * 0.35 * inEarStr, zd.structGain, activeZ);

    v.airHP.frequency.setTargetAtTime(airHpFreq, now, 0.028);
    v.airLP.frequency.setTargetAtTime(airLpFreq, now, 0.026);
    v.cavityPeak.frequency.setTargetAtTime(peakFreq, now, 0.028);
    v.cavityPeak.Q.setTargetAtTime(peakQ, now, 0.028);
    v.cavityPeak.gain.setTargetAtTime(peakDb, now, 0.028);
    v.pinnaNotch.frequency.setTargetAtTime(notchFreq, now, 0.03);
    v.pinnaNotch.Q.setTargetAtTime(notchQ, now, 0.03);
    v.pinnaNotch.gain.setTargetAtTime(notchDb, now, 0.03);
    v.tympanicShelf.gain.setTargetAtTime(tympGainDb, now, 0.028);

    v.airLayerGain.gain.setTargetAtTime(airG, now, 0.028);
    v.structLayerGain.gain.setTargetAtTime(structG, now, 0.028);

    // 单侧胶囊隔离度（耳道深处达 >42dB，外耳廓保留温和头影骨导感）
    const bleed = lerp(0.035, zd.contraBleed, Math.max(activeZ, canalWeight));
    const ipsiGain = directWeight * 1.15;
    const contraGain = directWeight * bleed * (1 - canalWeight * 0.5);
    if (ev.earSide < 0) {
      v.inEarGainL.gain.setTargetAtTime(ipsiGain, now, 0.02);
      v.inEarGainR.gain.setTargetAtTime(contraGain, now, 0.02);
    } else {
      v.inEarGainL.gain.setTargetAtTime(contraGain, now, 0.02);
      v.inEarGainR.gain.setTargetAtTime(ipsiGain, now, 0.02);
    }

    return { proxAmp, inEarApplied: d, evalSpace: ev };
  }

  public updateVoice(voiceId: string, frame: SpatialFrame): void {
    const v = this.voices.get(voiceId);
    if (!v || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const { proxAmp } = this.applySpatialRouting(v, frame, now);

    const movedMeters = Math.hypot(
      frame.x - v.lastX,
      frame.y - v.lastY,
      frame.z - v.lastZ
    );
    v.lastX = frame.x;
    v.lastY = frame.y;
    v.lastZ = frame.z;

    if (!frame.active) {
      v.loopGain.gain.setTargetAtTime(0, now, 0.06);
      v.granularPlayer?.deactivate();
      v.accumDist = 0;
      return;
    }

    // 标定到与原归一化坐标系相同的手感速度（1 单位 ≈ 0.32m）
    const speedNorm = Math.max(0, frame.speed / 0.32);
    if (speedNorm > 0.05) {
      v.lastMoveTime = now;
    }
    const idleMs = (now - v.lastMoveTime) * 1000;
    const movingBoost = idleMs < 95 ? Math.min(1.0, speedNorm / 1.55) : 0;

    const mode = v.prop.mode;

    if (mode === 'continuous_friction') {
      const holdFloor = v.prop.holdFloor ? v.prop.holdFloor + proxAmp * 0.45 : 0.0;
      const targetGain = Math.min(
        1.0,
        Math.max(holdFloor, Math.pow(movingBoost, 0.72) * (0.85 + proxAmp * 0.35))
      );
      const targetFreq = Math.min(
        16000,
        v.prop.filterBaseHz + movingBoost * v.prop.filterSpeedHz + proxAmp * 850
      );
      v.loopGain.gain.setTargetAtTime(targetGain, now, targetGain > 0.05 ? 0.024 : 0.055);
      v.filter.frequency.setTargetAtTime(targetFreq, now, 0.028);
      const rate = 0.94 + movingBoost * 0.14 + proxAmp * 0.03;
      if (v.loopSource) {
        v.loopSource.playbackRate.setTargetAtTime(rate, now, 0.05);
      }
      if (v.granularPlayer) {
        v.granularPlayer.update({
          active: targetGain > 0.02,
          movingBoost,
          proxAmp,
          playbackRate: rate,
        });
      }
      if (movingBoost > 0.24 && now - v.lastGrainTime > 0.14) {
        v.lastGrainTime = now;
        this.emitRipple(frame.x, frame.y, frame.z, v.prop.color, movingBoost * 0.7, 'brush');
      }
    } else if (mode === 'hybrid_earpick') {
      const scrapeFloor = proxAmp * 0.12;
      const targetGain = Math.min(
        0.85,
        Math.max(scrapeFloor, movingBoost * (0.65 + proxAmp * 0.45))
      );
      v.loopGain.gain.setTargetAtTime(targetGain, now, 0.026);
      v.filter.frequency.setTargetAtTime(
        Math.max(1200, v.prop.filterBaseHz + (1 - movingBoost) * 600),
        now,
        0.03
      );
      if (v.granularPlayer) {
        v.granularPlayer.update({
          active: targetGain > 0.02,
          movingBoost,
          proxAmp,
          playbackRate: 0.96 + movingBoost * 0.08,
        });
      }
      v.accumDist += movedMeters;
      const stepMeters = (v.prop.triggerDistance ?? 0.13) * 0.28;
      if (v.accumDist >= stepMeters && now - v.lastTriggerTime > 0.095) {
        v.accumDist = 0;
        this.triggerSliceOnVoice(v, frame.x, frame.y, frame.z, 0.48 + movingBoost * 0.42);
      }
    } else if (mode === 'distance_tap') {
      v.loopGain.gain.setTargetAtTime(0, now, 0.04);
      v.accumDist += movedMeters;
      const stepMeters = (v.prop.triggerDistance ?? 0.16) * 0.28;
      if (v.accumDist >= stepMeters && now - v.lastTriggerTime > 0.11) {
        v.accumDist = 0;
        this.triggerSliceOnVoice(v, frame.x, frame.y, frame.z, 0.56 + movingBoost * 0.4);
      }
    } else if (mode === 'granular_liquid') {
      const wetBase = 0.22 + proxAmp * 0.55;
      const targetGain = Math.min(1.0, wetBase + movingBoost * 0.48);
      v.loopGain.gain.setTargetAtTime(targetGain, now, 0.04);
      const targetFreq = Math.min(
        14500,
        v.prop.filterBaseHz + proxAmp * 2600 + movingBoost * v.prop.filterSpeedHz
      );
      v.filter.frequency.setTargetAtTime(targetFreq, now, 0.035);
      if (v.granularPlayer) {
        v.granularPlayer.update({
          active: targetGain > 0.02,
          movingBoost,
          proxAmp,
          playbackRate: 0.95 + movingBoost * 0.10 + proxAmp * 0.03,
        });
      }

      const grainInterval = v.prop.grainFast
        ? Math.max(0.085, 0.36 - proxAmp * 0.21 - movingBoost * 0.1)
        : Math.max(0.18, 0.58 - proxAmp * 0.26 - movingBoost * 0.16);
      if (now - v.lastGrainTime > grainInterval) {
        v.lastGrainTime = now;
        this.triggerSliceOnVoice(
          v,
          frame.x,
          frame.y,
          frame.z,
          0.24 + proxAmp * 0.42 + movingBoost * 0.28,
          'grain'
        );
      }
    } else if (mode === 'impulse_snip') {
      v.loopGain.gain.setTargetAtTime(0, now, 0.03);
      v.accumDist += movedMeters;
      const stepMeters = (v.prop.triggerDistance ?? 0.24) * 0.28;
      if (v.accumDist >= stepMeters && now - v.lastTriggerTime > 0.2) {
        v.accumDist = 0;
        this.triggerSliceOnVoice(v, frame.x, frame.y, frame.z, 0.72 + movingBoost * 0.25);
      }
    } else if (mode === 'resonance_fork') {
      v.loopGain.gain.setTargetAtTime(0, now, 0.03);
    }
  }

  public async triggerVoiceImpulse(
    voiceId: string,
    propId: string,
    frame: SpatialFrame
  ): Promise<void> {
    const v = await this.ensureVoice(voiceId, propId, voiceId === 'live', 1.0);
    if (!v || !this.ctx) return;
    const slices = v.prop.sliceUrls;
    if (slices && slices.length > 0) {
      const nextUrl = slices[v.sliceCursor % slices.length];
      if (!this.bufferCache.has(nextUrl)) {
        await this.loadBuffer(nextUrl);
      }
    }
    const now = this.ctx.currentTime;
    this.applySpatialRouting(v, frame, now);
    this.triggerSliceOnVoice(v, frame.x, frame.y, frame.z, 0.92, 'impulse');
  }

  private triggerSliceOnVoice(
    v: VoiceChannel,
    x: number,
    y: number,
    z: number,
    gain = 0.85,
    rippleKind: 'impulse' | 'grain' = 'impulse'
  ): void {
    const ctx = this.ctx;
    const slices = v.prop.sliceUrls;
    if (!ctx || !slices || slices.length === 0) return;

    const url = slices[v.sliceCursor % slices.length];
    v.sliceCursor =
      (v.sliceCursor + 1 + Math.floor(Math.random() * Math.max(1, slices.length - 1))) %
      slices.length;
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

    this.emitRipple(x, y, z, v.prop.color, Math.min(1, gain), rippleKind);
  }

  private emitRipple(
    x: number,
    y: number,
    z: number,
    color: string,
    intensity: number,
    kind: 'impulse' | 'grain' | 'brush'
  ): void {
    if (this.onRipple) {
      this.onRipple({ x, y, z, color, intensity, kind });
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

  private handleRecorderMessage(msg: {
    type: string;
    left?: Float32Array;
    right?: Float32Array;
  }): void {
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
