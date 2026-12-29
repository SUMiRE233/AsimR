import { PinnaZone } from '../audio/pinnaZones';

export interface MotionPoint {
  t: number; // ms since loop start
  x: number; // 3D 米制坐标：+X 右耳 / +Y 头顶 / -Z 额前人脸 / +Z 后脑
  y: number;
  z: number;
  speed: number;
  active: boolean;
  zone?: PinnaZone;
  earSide?: -1 | 1;
  contactDepth?: number;
}

export interface MotionLoopLayer {
  id: string;
  label: string;
  propId: string;
  propName: string;
  color: string;
  durationMs: number;
  points: MotionPoint[];
  volume: number; // 0..1.2
  playing: boolean;
  cursorMs: number;
  currentPoint: MotionPoint;
}

export const MAX_LOOPER_LAYERS = 3;

export interface DemoPresetRecipe {
  id: string;
  title: string;
  subtitle: string;
}

export const DEMO_RECIPES: DemoPresetRecipe[] = [
  { id: 'ear_salon', title: '日式耳搔馆', subtitle: '梵天绒球 + 医用棉签' },
  { id: 'head_spa', title: '深夜头疗 SPA', subtitle: '洗发水泡沫 + 精油耳沐' },
  { id: 'cat_nap', title: '呼噜伴眠屋', subtitle: '猫咪贴耳呼噜 + 耳廓揉捏' },
];

export function sampleLoopAt(
  points: MotionPoint[],
  cursorMs: number,
  durationMs: number
): MotionPoint {
  if (points.length === 0) {
    return { t: 0, x: 0, y: 0, z: -0.2, speed: 0, active: false };
  }
  if (points.length === 1 || durationMs <= 0) {
    return points[0];
  }
  const t = ((cursorMs % durationMs) + durationMs) % durationMs;

  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  const a = points[lo];
  const b = points[Math.min(points.length - 1, lo + 1)];
  if (a === b || b.t <= a.t) return a;

  const alpha = (t - a.t) / (b.t - a.t);
  return {
    t,
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    z: a.z + (b.z - a.z) * alpha,
    speed: a.speed + (b.speed - a.speed) * alpha,
    active: alpha < 0.5 ? a.active : b.active,
    zone: alpha < 0.5 ? a.zone : b.zone,
    earSide: alpha < 0.5 ? a.earSide : b.earSide,
    contactDepth:
      a.contactDepth !== undefined && b.contactDepth !== undefined
        ? a.contactDepth + (b.contactDepth - a.contactDepth) * alpha
        : undefined,
  };
}

/**
 * 3 套真正的 3D 立体双耳演示配方（米制坐标，含头顶 +Y 环绕、耳背 +Z 揉搓与耳道贴膜）。
 */
export function buildDemoLayers(presetIndex = 0): {
  recipe: DemoPresetRecipe;
  layers: MotionLoopLayer[];
} {
  const idx = ((presetIndex % DEMO_RECIPES.length) + DEMO_RECIPES.length) % DEMO_RECIPES.length;
  const recipe = DEMO_RECIPES[idx];

  if (idx === 1) {
    // 配方 2：深夜头疗 SPA（洗发水泡沫跨头顶 3D 弧线揉洗 + 精油耳沐贴耳背/耳垂推拿）
    const foamPts: MotionPoint[] = [];
    const foamDur = 8000;
    for (let i = 0; i <= 180; i++) {
      const u = i / 180;
      const ang = u * Math.PI * 2;
      foamPts.push({
        t: u * foamDur,
        x: Math.cos(ang) * 0.14,
        y: 0.085 + Math.sin(ang * 2) * 0.055,
        z: Math.sin(ang) * 0.13,
        speed: 0.24 + 0.14 * Math.sin(ang * 3),
        active: true,
      });
    }

    const oilPts: MotionPoint[] = [];
    const oilDur = 6400;
    for (let i = 0; i <= 150; i++) {
      const u = i / 150;
      const ang = u * Math.PI * 2;
      oilPts.push({
        t: u * oilDur,
        x: Math.sin(ang) * 0.135,
        y: -0.02 + Math.cos(ang * 2) * 0.032,
        z: 0.025 + Math.sin(ang * 2) * 0.045,
        speed: 0.18 + 0.12 * Math.abs(Math.cos(ang)),
        active: true,
      });
    }

    return {
      recipe,
      layers: [
        {
          id: 'demo_foam',
          label: '轨道 1 · 泡沫头疗',
          propId: 'shampoo_foam',
          propName: '洗发水泡沫',
          color: '#a3c1cb',
          durationMs: foamDur,
          points: foamPts,
          volume: 0.8,
          playing: true,
          cursorMs: 0,
          currentPoint: foamPts[0],
        },
        {
          id: 'demo_oil',
          label: '轨道 2 · 精油耳沐',
          propId: 'essential_oil',
          propName: '精油耳沐',
          color: '#d4b87e',
          durationMs: oilDur,
          points: oilPts,
          volume: 0.72,
          playing: true,
          cursorMs: 1600,
          currentPoint: sampleLoopAt(oilPts, 1600, oilDur),
        },
      ],
    };
  }

  if (idx === 2) {
    // 配方 3：呼噜伴眠屋（猫咪左耳贴膜呼噜 + 耳廓揉捏右耳背/耳垂立体慢按）
    const catPts: MotionPoint[] = [];
    const catDur = 7600;
    for (let i = 0; i <= 150; i++) {
      const u = i / 150;
      const ang = u * Math.PI * 2;
      catPts.push({
        t: u * catDur,
        x: -0.105 + Math.sin(ang) * 0.012,
        y: -0.008 + Math.cos(ang) * 0.018,
        z: 0.012 + Math.sin(ang * 2) * 0.016,
        speed: 0.03,
        active: true,
        zone: 'canal',
        earSide: -1,
        contactDepth: 0.92,
      });
    }

    const masPts: MotionPoint[] = [];
    const masDur = 6200;
    for (let i = 0; i <= 140; i++) {
      const u = i / 140;
      const ang = u * Math.PI * 2;
      const isBehind = Math.sin(ang) > 0;
      masPts.push({
        t: u * masDur,
        x: 0.108 + Math.cos(ang) * 0.015,
        y: Math.sin(ang * 2) * 0.028,
        z: Math.sin(ang) * 0.028,
        speed: 0.18 + 0.12 * Math.abs(Math.sin(ang)),
        active: true,
        zone: isBehind ? 'behind' : 'lobe',
        earSide: 1,
        contactDepth: 0.88,
      });
    }

    return {
      recipe,
      layers: [
        {
          id: 'demo_cat',
          label: '轨道 1 · 左耳呼噜',
          propId: 'cat_purr',
          propName: '猫咪贴耳呼噜',
          color: '#e0b090',
          durationMs: catDur,
          points: catPts,
          volume: 0.85,
          playing: true,
          cursorMs: 0,
          currentPoint: catPts[0],
        },
        {
          id: 'demo_massage',
          label: '轨道 2 · 右耳慢按',
          propId: 'ear_massage',
          propName: '耳廓揉捏',
          color: '#d49a74',
          durationMs: masDur,
          points: masPts,
          volume: 0.78,
          playing: true,
          cursorMs: 900,
          currentPoint: sampleLoopAt(masPts, 900, masDur),
        },
      ],
    };
  }

  // 配方 1（默认）：日式耳搔馆（梵天绒球 3D 双耳交替拂扫 + 医用棉签精准探入左右耳道）
  const bontenPts: MotionPoint[] = [];
  const bontenDur = 7200;
  for (let i = 0; i <= 180; i++) {
    const u = i / 180;
    const ang = u * Math.PI * 2;
    bontenPts.push({
      t: u * bontenDur,
      x: Math.sin(ang) * 0.165,
      y: Math.sin(ang * 2) * 0.055,
      z: Math.cos(ang) * 0.065 + 0.02,
      speed: 0.24 + 0.18 * Math.abs(Math.cos(ang)),
      active: true,
    });
  }

  const swabPts: MotionPoint[] = [];
  const swabDur = 5800;
  for (let i = 0; i <= 140; i++) {
    const u = i / 140;
    const ang = u * Math.PI * 2 - Math.PI * 0.5;
    const side = Math.sin(ang);
    const x = Math.sign(side || 1) * (0.098 + Math.abs(side) * 0.032);
    const active = Math.abs(x) > 0.09;
    swabPts.push({
      t: u * swabDur,
      x,
      y: Math.sin(ang * 2) * 0.018,
      z: Math.cos(ang) * 0.055,
      speed: active ? 0.2 : 0.04,
      active,
    });
  }

  return {
    recipe,
    layers: [
      {
        id: 'demo_bonten',
        label: '轨道 1 · 梵天扫耳',
        propId: 'feather_bonten',
        propName: '梵天绒球',
        color: '#e8c499',
        durationMs: bontenDur,
        points: bontenPts,
        volume: 0.85,
        playing: true,
        cursorMs: 0,
        currentPoint: bontenPts[0],
      },
      {
        id: 'demo_swab',
        label: '轨道 2 · 棉签轻探',
        propId: 'cotton_swab',
        propName: '医用棉签',
        color: '#d8d0c4',
        durationMs: swabDur,
        points: swabPts,
        volume: 0.78,
        playing: true,
        cursorMs: 1450,
        currentPoint: sampleLoopAt(swabPts, 1450, swabDur),
      },
    ],
  };
}
