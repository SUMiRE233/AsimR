import { EAR_CANAL_X, EAR_CANAL_Y, EAR_CANAL_Z, OUTER_EAR_X, PinnaZone } from '../audio/pinnaZones';
import { BUILTIN_PROPS } from '../audio/propCatalog';
import { MotionLoopLayer, MotionPoint } from './MotionLooper';

export type AutoSessionProgramId = 'ear_salon' | 'spa_oil' | 'sleep_drift';
export type AutoSessionIntensity = 'gentle' | 'balanced' | 'deep';

export type BehaviorState =
  | 'FAR_APPROACH'
  | 'HELIX_BEHIND_SWEEP'
  | 'CONCHA_TRAGUS_MASSAGE'
  | 'CANAL_DEEP_PICK'
  | 'CROSS_HEAD_BRIDGE'
  | 'BREATHE_REST';

export interface AutoSessionProgram {
  id: AutoSessionProgramId;
  label: string;
  subtitle: string;
  propIds: string[];
}

export const AUTO_SESSION_PROGRAMS: AutoSessionProgram[] = [
  {
    id: 'ear_salon',
    label: '匠人耳搔',
    subtitle: '梵天 · 棉签 · 竹耳勺 · 魔术贴 · 木敲',
    propIds: ['feather_bonten', 'cotton_swab', 'bamboo_earpick', 'velcro_scratch', 'wood_tap'],
  },
  {
    id: 'spa_oil',
    label: '水沐头疗',
    subtitle: '泡沫 · 精油 · 芦荟胶 · 揉捏 · 气泡',
    propIds: ['shampoo_foam', 'essential_oil', 'aloe_gel', 'ear_massage', 'fizz_bubbles'],
  },
  {
    id: 'sleep_drift',
    label: '助眠轻抚',
    subtitle: '化妆刷 · 猫呼噜 · 吹气 · 揉捏 · 音叉',
    propIds: ['velvet_brush', 'cat_purr', 'soft_breath', 'ear_massage', 'tuning_fork'],
  },
];

const STATE_LABELS: Record<BehaviorState, string> = {
  FAR_APPROACH: '空间接近',
  HELIX_BEHIND_SWEEP: '耳轮耳背拂扫',
  CONCHA_TRAGUS_MASSAGE: '耳甲耳屏轻揉',
  CANAL_DEEP_PICK: '耳道轻探',
  CROSS_HEAD_BRIDGE: '换耳环绕',
  BREATHE_REST: '轻缓停顿',
};

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AutoDirectorFrame {
  propId: string;
  propName: string;
  propColor: string;
  switchedProp: boolean;
  triggerImpulse: boolean;
  x: number;
  y: number;
  z: number;
  speed: number;
  active: boolean;
  zone?: PinnaZone;
  earSide: -1 | 1;
  contactDepth?: number;
  state: BehaviorState;
  statusText: string;
  trailLayer: MotionLoopLayer | null;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function evalSpline(pts: Vec3[], uRaw: number): Vec3 {
  if (pts.length === 0) return { x: 0, y: 0, z: 0.25 };
  if (pts.length === 1) return pts[0];
  const u = Math.max(0, Math.min(1, uRaw));
  const segCount = pts.length - 1;
  const scaled = u * segCount;
  const i = Math.min(segCount - 1, Math.floor(scaled));
  const t = scaled - i;
  const p0 = pts[Math.max(0, i - 1)];
  const p1 = pts[i];
  const p2 = pts[Math.min(pts.length - 1, i + 1)];
  const p3 = pts[Math.min(pts.length - 1, i + 2)];
  return {
    x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
    y: catmullRom(p0.y, p1.y, p2.y, p3.y, t),
    z: catmullRom(p0.z, p1.z, p2.z, p3.z, t),
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 纯前端程序化 ASMR 演奏导演：行为状态机 + C1 Catmull-Rom 3D 样条 + 3D Ornstein-Uhlenbeck 手部微颤。
 * 零 LLM / 零 API，可长时间运行而不机械重复。
 */
export class AutoSessionDirector {
  private running = false;
  private programId: AutoSessionProgramId = 'ear_salon';
  private intensity: AutoSessionIntensity = 'balanced';
  private rng = mulberry32(20261230);

  private earSide: -1 | 1 = -1;
  private state: BehaviorState = 'FAR_APPROACH';
  private stateElapsedSec = 0;
  private stateDurationSec = 4.2;
  private phrasesOnProp = 0;
  private targetPhrasesForProp = 3;
  private propIndex = 0;

  private waypoints: Vec3[] = [];
  private currentPropId = 'feather_bonten';
  private pendingPropSwitch = false;
  private lastImpulseU = -1;
  private lastPos: Vec3 = { x: -0.26, y: 0.06, z: 0.14 };

  // 3D Ornstein-Uhlenbeck 随机过程状态（自然手部微颤）
  private ou: Vec3 = { x: 0, y: 0, z: 0 };
  private trail: MotionPoint[] = [];
  private trailAccumSec = 0;

  public get isRunning(): boolean {
    return this.running;
  }

  public start(
    programId: AutoSessionProgramId,
    intensity: AutoSessionIntensity,
    seed?: number
  ): void {
    this.programId = programId;
    this.intensity = intensity;
    if (seed !== undefined) this.rng = mulberry32(seed);
    this.running = true;
    this.earSide = this.rng() < 0.5 ? -1 : 1;
    this.propIndex = 0;
    this.phrasesOnProp = 0;
    this.targetPhrasesForProp = 2 + Math.floor(this.rng() * 2);
    this.trail = [];
    this.ou = { x: 0, y: 0, z: 0 };

    const prog = this.getProgram();
    this.currentPropId = prog.propIds[0];
    this.pendingPropSwitch = true;
    this.enterState('FAR_APPROACH');
  }

  public stop(): void {
    this.running = false;
    this.trail = [];
  }

  public configure(programId: AutoSessionProgramId, intensity: AutoSessionIntensity): void {
    const progChanged = programId !== this.programId;
    this.programId = programId;
    this.intensity = intensity;
    if (progChanged && this.running) {
      this.propIndex = 0;
      this.phrasesOnProp = 0;
      this.currentPropId = this.getProgram().propIds[0];
      this.pendingPropSwitch = true;
      this.enterState('FAR_APPROACH');
    }
  }

  private getProgram(): AutoSessionProgram {
    return AUTO_SESSION_PROGRAMS.find((p) => p.id === this.programId) ?? AUTO_SESSION_PROGRAMS[0];
  }

  private randRange(a: number, b: number): number {
    return a + (b - a) * this.rng();
  }

  private gauss(): number {
    const u1 = Math.max(1e-6, this.rng());
    const u2 = this.rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  private speedScale(): number {
    return this.intensity === 'gentle' ? 0.78 : this.intensity === 'deep' ? 1.18 : 1.0;
  }

  private chooseNextState(): BehaviorState {
    const canalProb = this.intensity === 'deep' ? 0.34 : this.intensity === 'gentle' ? 0.14 : 0.24;
    if (this.state === 'FAR_APPROACH') {
      return this.rng() < 0.65 ? 'HELIX_BEHIND_SWEEP' : 'CONCHA_TRAGUS_MASSAGE';
    }
    if (this.state === 'HELIX_BEHIND_SWEEP') {
      const r = this.rng();
      if (r < 0.45) return 'CONCHA_TRAGUS_MASSAGE';
      if (r < 0.45 + canalProb) return 'CANAL_DEEP_PICK';
      return 'CROSS_HEAD_BRIDGE';
    }
    if (this.state === 'CONCHA_TRAGUS_MASSAGE') {
      const r = this.rng();
      if (r < canalProb + 0.18) return 'CANAL_DEEP_PICK';
      if (r < 0.72) return 'HELIX_BEHIND_SWEEP';
      return 'BREATHE_REST';
    }
    if (this.state === 'CANAL_DEEP_PICK') {
      return this.rng() < 0.55 ? 'BREATHE_REST' : 'CROSS_HEAD_BRIDGE';
    }
    if (this.state === 'CROSS_HEAD_BRIDGE') {
      return this.rng() < 0.6 ? 'HELIX_BEHIND_SWEEP' : 'CONCHA_TRAGUS_MASSAGE';
    }
    // BREATHE_REST
    if (this.phrasesOnProp >= this.targetPhrasesForProp) {
      const prog = this.getProgram();
      this.propIndex = (this.propIndex + 1) % prog.propIds.length;
      this.currentPropId = prog.propIds[this.propIndex];
      this.pendingPropSwitch = true;
      this.phrasesOnProp = 0;
      this.targetPhrasesForProp = 2 + Math.floor(this.rng() * 2);
      this.earSide = (this.earSide * -1) as -1 | 1;
      return 'FAR_APPROACH';
    }
    return this.rng() < 0.5 ? 'CROSS_HEAD_BRIDGE' : 'HELIX_BEHIND_SWEEP';
  }

  private enterState(next: BehaviorState): void {
    this.state = next;
    this.stateElapsedSec = 0;
    this.lastImpulseU = -1;
    const s = this.earSide;
    const sp = this.speedScale();
    const ox = s * (OUTER_EAR_X + 0.008);
    const cx = s * (EAR_CANAL_X + 0.004);

    if (next === 'FAR_APPROACH') {
      this.stateDurationSec = this.randRange(4.4, 6.2) / sp;
      this.waypoints = [
        { x: s * this.randRange(0.26, 0.34), y: this.randRange(0.05, 0.14), z: this.randRange(0.18, 0.28) },
        { x: s * this.randRange(0.20, 0.26), y: this.randRange(-0.02, 0.08), z: this.randRange(0.02, 0.12) },
        { x: s * this.randRange(0.15, 0.19), y: this.randRange(-0.01, 0.05), z: this.randRange(-0.03, 0.05) },
        { x: ox + s * 0.018, y: EAR_CANAL_Y + this.randRange(-0.015, 0.018), z: EAR_CANAL_Z + this.randRange(-0.01, 0.015) },
      ];
    } else if (next === 'HELIX_BEHIND_SWEEP') {
      this.phrasesOnProp++;
      this.stateDurationSec = this.randRange(5.6, 8.2) / sp;
      this.waypoints = [
        { x: ox, y: EAR_CANAL_Y + 0.026, z: -0.008 },
        { x: ox + s * 0.004, y: EAR_CANAL_Y + 0.032, z: 0.012 },
        { x: ox - s * 0.004, y: EAR_CANAL_Y + 0.006, z: 0.024 },
        { x: ox - s * 0.003, y: EAR_CANAL_Y - 0.024, z: 0.012 },
        { x: ox, y: EAR_CANAL_Y - 0.028, z: -0.004 },
        { x: ox + s * 0.003, y: EAR_CANAL_Y + 0.016, z: -0.012 },
      ];
    } else if (next === 'CONCHA_TRAGUS_MASSAGE') {
      this.phrasesOnProp++;
      this.stateDurationSec = this.randRange(5.0, 7.6) / sp;
      this.waypoints = [
        { x: cx + s * 0.010, y: EAR_CANAL_Y + 0.009, z: 0.005 },
        { x: cx + s * 0.012, y: EAR_CANAL_Y - 0.002, z: -0.013 },
        { x: cx + s * 0.008, y: EAR_CANAL_Y - 0.012, z: 0.003 },
        { x: cx + s * 0.012, y: EAR_CANAL_Y + 0.004, z: 0.011 },
        { x: cx + s * 0.009, y: EAR_CANAL_Y + 0.002, z: -0.011 },
      ];
    } else if (next === 'CANAL_DEEP_PICK') {
      this.phrasesOnProp++;
      this.stateDurationSec = this.randRange(4.8, 7.2) / sp;
      this.waypoints = [
        { x: cx + s * 0.010, y: EAR_CANAL_Y, z: 0.002 },
        { x: cx, y: EAR_CANAL_Y + 0.003, z: -0.002 },
        { x: cx - s * 0.002, y: EAR_CANAL_Y - 0.002, z: 0.002 },
        { x: cx + s * 0.004, y: EAR_CANAL_Y + 0.001, z: 0.003 },
        { x: cx, y: EAR_CANAL_Y - 0.002, z: -0.001 },
        { x: cx + s * 0.016, y: EAR_CANAL_Y + 0.004, z: 0.004 },
      ];
    } else if (next === 'CROSS_HEAD_BRIDGE') {
      const targetSide = (this.earSide * -1) as -1 | 1;
      this.earSide = targetSide;
      this.stateDurationSec = this.randRange(3.6, 5.2) / sp;
      const goOverCrown = this.rng() < 0.55;
      this.waypoints = [
        { x: s * 0.14, y: goOverCrown ? 0.06 : -0.01, z: goOverCrown ? 0.04 : 0.16 },
        { x: s * 0.05, y: goOverCrown ? 0.16 : 0.02, z: goOverCrown ? 0.02 : 0.24 },
        { x: targetSide * 0.05, y: goOverCrown ? 0.16 : 0.01, z: goOverCrown ? 0.03 : 0.23 },
        { x: targetSide * 0.14, y: 0.04, z: goOverCrown ? 0.02 : 0.14 },
        { x: targetSide * (OUTER_EAR_X + 0.012), y: EAR_CANAL_Y, z: EAR_CANAL_Z },
      ];
    } else {
      // BREATHE_REST
      this.stateDurationSec = this.randRange(1.2, 2.3);
      this.waypoints = [
        { ...this.lastPos },
        {
          x: this.lastPos.x + s * 0.04,
          y: this.lastPos.y + 0.012,
          z: this.lastPos.z + 0.03,
        },
      ];
    }
  }

  private zoneForState(): { zone?: PinnaZone; contactDepth?: number } {
    switch (this.state) {
      case 'HELIX_BEHIND_SWEEP': {
        const u = this.stateElapsedSec / Math.max(0.1, this.stateDurationSec);
        if (u > 0.3 && u < 0.62) return { zone: 'behind', contactDepth: 0.9 };
        if (u >= 0.62 && u < 0.85) return { zone: 'lobe', contactDepth: 0.86 };
        return { zone: 'helix', contactDepth: 0.88 };
      }
      case 'CONCHA_TRAGUS_MASSAGE': {
        const u = this.stateElapsedSec / Math.max(0.1, this.stateDurationSec);
        return (u > 0.22 && u < 0.45) || u > 0.78
          ? { zone: 'tragus', contactDepth: 0.94 }
          : { zone: 'concha', contactDepth: 0.92 };
      }
      case 'CANAL_DEEP_PICK':
        return { zone: 'canal', contactDepth: 0.98 };
      default:
        return { zone: undefined, contactDepth: undefined };
    }
  }

  public step(dtSec: number): AutoDirectorFrame | null {
    if (!this.running) return null;
    const dt = Math.min(0.06, Math.max(0.001, dtSec));
    this.stateElapsedSec += dt;

    if (this.stateElapsedSec >= this.stateDurationSec) {
      this.enterState(this.chooseNextState());
    }

    const u = Math.max(0, Math.min(1, this.stateElapsedSec / Math.max(0.1, this.stateDurationSec)));
    const base = evalSpline(this.waypoints, u);

    // 3D Ornstein-Uhlenbeck 相关随机手部微颤
    const theta = 3.2;
    const sigma = this.state === 'CANAL_DEEP_PICK' ? 0.0022 : 0.0046;
    const sqDt = Math.sqrt(dt);
    this.ou.x += -theta * this.ou.x * dt + sigma * sqDt * this.gauss();
    this.ou.y += -theta * this.ou.y * dt + sigma * sqDt * this.gauss();
    this.ou.z += -theta * this.ou.z * dt + sigma * sqDt * this.gauss();

    const pos: Vec3 = {
      x: base.x + this.ou.x,
      y: base.y + this.ou.y,
      z: base.z + this.ou.z,
    };
    const dist = Math.hypot(
      pos.x - this.lastPos.x,
      pos.y - this.lastPos.y,
      pos.z - this.lastPos.z
    );
    const speed = Math.min(1.6, dist / dt);
    this.lastPos = pos;

    const prop = BUILTIN_PROPS.find((p) => p.id === this.currentPropId) ?? BUILTIN_PROPS[0];
    const switchedProp = this.pendingPropSwitch;
    this.pendingPropSwitch = false;

    const isDiscrete =
      prop.mode === 'distance_tap' ||
      prop.mode === 'resonance_fork' ||
      prop.mode === 'impulse_snip';
    let triggerImpulse = false;
    if (isDiscrete && this.state !== 'BREATHE_REST') {
      const gap = prop.mode === 'resonance_fork' ? 0.45 : 0.24;
      if (this.lastImpulseU < 0 || u - this.lastImpulseU >= gap) {
        this.lastImpulseU = u;
        triggerImpulse = true;
      }
    }

    const active = this.state !== 'BREATHE_REST';
    const zInfo = this.zoneForState();

    // 维护滑动 3D 预览丝带
    this.trailAccumSec += dt;
    if (this.trailAccumSec >= 0.055) {
      this.trailAccumSec = 0;
      this.trail.push({
        t: this.trail.length * 55,
        x: pos.x,
        y: pos.y,
        z: pos.z,
        speed,
        active,
        zone: zInfo.zone,
        earSide: this.earSide,
        contactDepth: zInfo.contactDepth,
      });
      if (this.trail.length > 88) {
        this.trail.shift();
      }
    }

    const currentPt: MotionPoint = {
      t: 0,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      speed,
      active,
      zone: zInfo.zone,
      earSide: this.earSide,
      contactDepth: zInfo.contactDepth,
    };
    const trailLayer: MotionLoopLayer | null =
      this.trail.length >= 2
        ? {
            id: 'auto_session_trail',
            label: '自动演奏轨迹',
            propId: prop.id,
            propName: prop.name,
            color: prop.color,
            durationMs: 1000,
            points: this.trail,
            volume: 1.0,
            playing: true,
            cursorMs: 0,
            currentPoint: currentPt,
          }
        : null;

    const sideLabel = this.earSide < 0 ? '左耳' : '右耳';
    return {
      propId: prop.id,
      propName: prop.name,
      propColor: prop.color,
      switchedProp,
      triggerImpulse,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      speed,
      active,
      zone: zInfo.zone,
      earSide: this.earSide,
      contactDepth: zInfo.contactDepth,
      state: this.state,
      statusText: `${sideLabel} · ${STATE_LABELS[this.state]} · ${prop.name}`,
      trailLayer,
    };
  }
}
