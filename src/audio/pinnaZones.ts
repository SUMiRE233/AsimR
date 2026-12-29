export type PinnaZone =
  | 'air'
  | 'helix'
  | 'behind'
  | 'concha'
  | 'tragus'
  | 'lobe'
  | 'canal';

export interface PinnaZoneMeta {
  id: PinnaZone;
  label: string;
  enLabel: string;
  acousticNote: string;
  color: string;
}

export interface PinnaZoneDsp {
  airHp: number;
  airLp: number;
  peakHz: number;
  peakQ: number;
  peakDb: number;
  notchHz: number;
  notchQ: number;
  notchDb: number;
  airGain: number;
  structGain: number;
  tympanicDb: number;
  contraBleed: number;
  delayDuck: number;
  contactBlend: number;
}

export const EAR_CANAL_X = 0.0832;
export const EAR_CANAL_Y = 0.0;
export const EAR_CANAL_Z = 0.0;
export const OUTER_EAR_X = 0.095;

export const PINNA_ZONE_META: Record<PinnaZone, PinnaZoneMeta> = {
  air: {
    id: 'air',
    label: '自由空间',
    enLabel: 'Free Field',
    acousticNote: 'HRTF 3D 环绕',
    color: '#9c968d',
  },
  helix: {
    id: 'helix',
    label: '耳轮外沿',
    enLabel: 'Helix',
    acousticNote: '气导明亮 · 边缘凹陷',
    color: '#e8c499',
  },
  behind: {
    id: 'behind',
    label: '耳背沟',
    enLabel: 'Behind Pinna',
    acousticNote: '硅胶背板阻隔 · 结构传导',
    color: '#c98863',
  },
  concha: {
    id: 'concha',
    label: '耳甲腔',
    enLabel: 'Concha Bowl',
    acousticNote: '3.6kHz 碗腔空腔谐振',
    color: '#dfa35c',
  },
  tragus: {
    id: 'tragus',
    label: '耳屏',
    enLabel: 'Tragus',
    acousticNote: '气门开合 · 鼓膜泵动',
    color: '#e6b27a',
  },
  lobe: {
    id: 'lobe',
    label: '耳垂',
    enLabel: 'Earlobe',
    acousticNote: '软硅胶黏滞低中频',
    color: '#d9a48c',
  },
  canal: {
    id: 'canal',
    label: '耳道深处',
    enLabel: 'Ear Canal',
    acousticNote: '直耦贴膜 · 极高隔离',
    color: '#f0c888',
  },
};

export const PINNA_ZONE_DSP: Record<PinnaZone, PinnaZoneDsp> = {
  air: {
    airHp: 25,
    airLp: 18500,
    peakHz: 2400,
    peakQ: 0.7,
    peakDb: 0,
    notchHz: 7000,
    notchQ: 1.0,
    notchDb: 0,
    airGain: 1.0,
    structGain: 0.0,
    tympanicDb: 0,
    contraBleed: 0.06,
    delayDuck: 0,
    contactBlend: 0,
  },
  helix: {
    airHp: 240,
    airLp: 15500,
    peakHz: 4600,
    peakQ: 1.1,
    peakDb: 2.5,
    notchHz: 7600,
    notchQ: 4.5,
    notchDb: -9,
    airGain: 1.0,
    structGain: 0.12,
    tympanicDb: 0.5,
    contraBleed: 0.055,
    delayDuck: 0.45,
    contactBlend: 0.72,
  },
  behind: {
    airHp: 65,
    airLp: 1750,
    peakHz: 210,
    peakQ: 1.2,
    peakDb: 5.5,
    notchHz: 6000,
    notchQ: 1.0,
    notchDb: 0,
    airGain: 0.42,
    structGain: 1.18,
    tympanicDb: 4.0,
    contraBleed: 0.032,
    delayDuck: 0.72,
    contactBlend: 0.88,
  },
  concha: {
    airHp: 120,
    airLp: 11800,
    peakHz: 3650,
    peakQ: 2.2,
    peakDb: 5.8,
    notchHz: 8800,
    notchQ: 3.0,
    notchDb: -5,
    airGain: 1.05,
    structGain: 0.38,
    tympanicDb: 2.5,
    contraBleed: 0.022,
    delayDuck: 0.76,
    contactBlend: 0.86,
  },
  tragus: {
    airHp: 70,
    airLp: 2600,
    peakHz: 1600,
    peakQ: 1.6,
    peakDb: 3.0,
    notchHz: 6000,
    notchQ: 1.0,
    notchDb: 0,
    airGain: 0.78,
    structGain: 0.82,
    tympanicDb: 7.0,
    contraBleed: 0.014,
    delayDuck: 0.86,
    contactBlend: 0.94,
  },
  lobe: {
    airHp: 80,
    airLp: 3400,
    peakHz: 380,
    peakQ: 1.0,
    peakDb: 3.8,
    notchHz: 5200,
    notchQ: 2.0,
    notchDb: -6,
    airGain: 0.68,
    structGain: 0.72,
    tympanicDb: 2.2,
    contraBleed: 0.038,
    delayDuck: 0.65,
    contactBlend: 0.8,
  },
  canal: {
    airHp: 50,
    airLp: 6600,
    peakHz: 1950,
    peakQ: 1.65,
    peakDb: 4.2,
    notchHz: 6000,
    notchQ: 1.0,
    notchDb: 0,
    airGain: 1.05,
    structGain: 0.55,
    tympanicDb: 8.5,
    contraBleed: 0.006,
    delayDuck: 0.95,
    contactBlend: 1.0,
  },
};

/**
 * 基于真实 3D 米制坐标 (x, y, z) 推断当前所在硅胶耳解剖分区与接触深度。
 * 右手坐标系：+X 右耳、+Y 头顶、-Z 额前人脸、+Z 后脑。
 * 供 Motion Looper 回放或未直接射线命中 ear mesh 时使用。
 */
export function inferPinnaZoneFrom3D(
  x: number,
  y: number,
  z: number
): {
  zone: PinnaZone;
  earSide: -1 | 1;
  contactDepth: number;
  inEarDepth: number;
} {
  const earSide: -1 | 1 = x < 0 ? -1 : 1;
  const dx = Math.abs(x) - EAR_CANAL_X;
  const dy = y - EAR_CANAL_Y;
  const dz = z - EAR_CANAL_Z;
  const dist = Math.hypot(dx, dy, dz);

  // 超出耳廓接触包络范围则归为自由空间 air（基于实测 KU 100 GLB 双耳宽度 190mm 校准）
  if (dist > 0.064 || Math.abs(x) < 0.064) {
    return { zone: 'air', earSide, contactDepth: 0, inEarDepth: 0 };
  }

  // 越靠近耳廓接触深度越高（平滑过渡避免边界突变）
  const rawContact = Math.max(0, Math.min(1, (0.064 - dist) / 0.040));
  const contactDepth = rawContact * rawContact * (3 - 2 * rawContact);

  // 耳道深处判断
  const rawInEar = Math.max(0, Math.min(1, (0.024 - dist) / 0.017));
  const inEarDepth = rawInEar * rawInEar * (3 - 2 * rawInEar);

  if (dist < 0.018) {
    return { zone: 'canal', earSide, contactDepth: 1.0, inEarDepth };
  }
  if (dy < -0.021 && Math.abs(dz) < 0.026) {
    return { zone: 'lobe', earSide, contactDepth, inEarDepth: inEarDepth * 0.3 };
  }
  if (dz > 0.013 && Math.abs(dy) < 0.036) {
    return { zone: 'behind', earSide, contactDepth, inEarDepth: inEarDepth * 0.2 };
  }
  if (dz < -0.008 && Math.abs(dy) < 0.019 && dist < 0.036) {
    return { zone: 'tragus', earSide, contactDepth, inEarDepth: Math.max(inEarDepth, 0.35 * contactDepth) };
  }
  if (dy > 0.018 || dz > 0.008 || dist > 0.033) {
    return { zone: 'helix', earSide, contactDepth, inEarDepth: inEarDepth * 0.25 };
  }
  return { zone: 'concha', earSide, contactDepth, inEarDepth: Math.max(inEarDepth, 0.45 * contactDepth) };
}
