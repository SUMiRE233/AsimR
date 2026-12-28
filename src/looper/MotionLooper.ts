export interface MotionPoint {
  t: number; // ms since loop start
  nx: number;
  ny: number;
  elevation: number;
  speed: number;
  active: boolean;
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

export function sampleLoopAt(points: MotionPoint[], cursorMs: number, durationMs: number): MotionPoint {
  if (points.length === 0) {
    return { t: 0, nx: 0, ny: -0.6, elevation: 0, speed: 0, active: false };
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
    nx: a.nx + (b.nx - a.nx) * alpha,
    ny: a.ny + (b.ny - a.ny) * alpha,
    elevation: a.elevation + (b.elevation - a.elevation) * alpha,
    speed: a.speed + (b.speed - a.speed) * alpha,
    active: alpha < 0.5 ? a.active : b.active,
  };
}

/**
 * 3 套高人气实录 ASMR 双耳演示配方，点击底部「演示预设」即可依次轮换体验。
 */
export function buildDemoLayers(presetIndex = 0): {
  recipe: DemoPresetRecipe;
  layers: MotionLoopLayer[];
} {
  const idx = ((presetIndex % DEMO_RECIPES.length) + DEMO_RECIPES.length) % DEMO_RECIPES.length;
  const recipe = DEMO_RECIPES[idx];

  if (idx === 1) {
    // 配方 2：深夜头疗 SPA（洗发水泡沫环绕揉洗 + 精油耳沐双耳推拿）
    const foamPts: MotionPoint[] = [];
    const foamDur = 8000;
    for (let i = 0; i <= 180; i++) {
      const u = i / 180;
      const ang = u * Math.PI * 2;
      foamPts.push({
        t: u * foamDur,
        nx: Math.cos(ang) * 0.44,
        ny: Math.sin(ang) * 0.34,
        elevation: 0.25 + Math.sin(ang * 2) * 0.15,
        speed: 0.65 + 0.35 * Math.sin(ang * 3),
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
        nx: Math.sin(ang) * 0.42,
        ny: Math.sin(ang * 2) * 0.18,
        elevation: -0.05,
        speed: 0.48 + 0.38 * Math.abs(Math.cos(ang)),
        active: true,
      });
    }

    return {
      recipe,
      layers: [
        {
          id: 'demo_foam',
          label: '轨道 1 · 泡沫环绕',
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
          label: '轨道 2 · 精油推拿',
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
    // 配方 3：呼噜伴眠屋（猫咪贴耳呼噜左耳微鼾驻留 + 耳廓揉捏右耳慢按）
    const catPts: MotionPoint[] = [];
    const catDur = 7600;
    for (let i = 0; i <= 150; i++) {
      const u = i / 150;
      const ang = u * Math.PI * 2;
      catPts.push({
        t: u * catDur,
        nx: -0.36 + Math.sin(ang) * 0.05,
        ny: 0.04 + Math.cos(ang) * 0.07,
        elevation: -0.08,
        speed: 0.08,
        active: true,
      });
    }

    const masPts: MotionPoint[] = [];
    const masDur = 6200;
    for (let i = 0; i <= 140; i++) {
      const u = i / 140;
      const ang = u * Math.PI * 2;
      masPts.push({
        t: u * masDur,
        nx: 0.35 + Math.cos(ang) * 0.09,
        ny: Math.sin(ang) * 0.16,
        elevation: 0.02,
        speed: 0.55 + 0.35 * Math.abs(Math.sin(ang)),
        active: true,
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

  // 配方 1（默认）：日式耳搔馆（梵天绒球 8 字交替拂扫 + 医用棉签近耳柔探）
  const bontenPts: MotionPoint[] = [];
  const bontenDur = 7200;
  for (let i = 0; i <= 180; i++) {
    const u = i / 180;
    const ang = u * Math.PI * 2;
    bontenPts.push({
      t: u * bontenDur,
      nx: Math.sin(ang) * 0.5,
      ny: Math.sin(ang * 2) * 0.15 + Math.cos(ang) * 0.08,
      elevation: 0.08 * Math.sin(ang * 2),
      speed: 0.58 + 0.62 * Math.abs(Math.cos(ang)),
      active: true,
    });
  }

  const swabPts: MotionPoint[] = [];
  const swabDur = 5800;
  for (let i = 0; i <= 140; i++) {
    const u = i / 140;
    const ang = u * Math.PI * 2 - Math.PI * 0.5;
    const side = Math.sin(ang);
    const nx = Math.sign(side || 1) * (0.29 + Math.abs(side) * 0.17);
    const active = Math.abs(nx) > 0.27;
    swabPts.push({
      t: u * swabDur,
      nx,
      ny: Math.cos(ang) * 0.24,
      elevation: 0,
      speed: active ? 0.62 : 0.15,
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
