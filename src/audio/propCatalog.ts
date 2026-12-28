export type PropCategory = 'brush' | 'scrape' | 'liquid' | 'impulse' | 'custom';

export type PropPhysicsMode =
  | 'continuous_friction' // 化妆刷 / 梵天 / 棉签 / 揉捏 / 吹气 / 猫呼噜：移速或持续贴耳驱动
  | 'hybrid_earpick'      // 竹耳勺 / 魔术贴：连续微刮擦 + 移动距离触发清脆切片
  | 'distance_tap'        // 胡桃木 / 机械键盘 / 碎冰琉璃：点击或移动累积距离触发切片池
  | 'granular_liquid'     // 碳酸气泡 / 芦荟胶 / 精油 / 洗发泡沫：距离越近密度与湿润度越高
  | 'impulse_snip'        // 剪刀：点击或快速扫过触发单次切片
  | 'resonance_fork';     // 音叉：点击敲响长余振 + 近耳嗡鸣

export interface PropDefinition {
  id: string;
  name: string;
  enName: string;
  category: PropCategory;
  mode: PropPhysicsMode;
  color: string;
  description: string;
  badge?: string;        // 例如 '实录 ASMR'
  holdFloor?: number;    // 按住/停驻时的持续基底音量系数（用于呼噜/吹气/揉捏）
  grainFast?: boolean;   // 高密度细腻气泡颗粒（碳酸/洗发水泡沫）
  icon:
    | 'brush'
    | 'feather'
    | 'massage'
    | 'earpick'
    | 'swab'
    | 'velcro'
    | 'wood'
    | 'keyboard'
    | 'fizz'
    | 'aloe'
    | 'oil'
    | 'foam'
    | 'scissors'
    | 'ice'
    | 'fork'
    | 'breath'
    | 'cat'
    | 'custom';
  loopUrl?: string;
  sliceUrls?: string[];
  baseGain: number;
  pitchJitter: number; // 随机微扰比例，例如 0.08 表示 ±8%
  filterBaseHz: number;
  filterSpeedHz: number;
  filterQ: number;
  filterType: BiquadFilterType;
  triggerDistance?: number; // 归一化舞台坐标下的触发间距
  isCustom?: boolean;
}

export const CATEGORY_LABELS: Record<PropCategory, string> = {
  brush: '刷擦按摩',
  scrape: '耳搔敲击',
  liquid: '精油泡沫',
  impulse: '脉冲呼噜',
  custom: '自定义',
};

export const BUILTIN_PROPS: PropDefinition[] = [
  // ---- 刷擦按摩 (brush) ----
  {
    id: 'feather_bonten',
    name: '梵天绒球',
    enName: 'Bonten Fluff',
    category: 'brush',
    mode: 'continuous_friction',
    color: '#e8c499',
    badge: '实录 ASMR',
    description: '专录梵天掏耳，蓬松高频绒毛扫过耳廓。',
    icon: 'feather',
    loopUrl: '/audio/feather_bonten_loop.wav',
    baseGain: 0.92,
    pitchJitter: 0.025,
    filterBaseHz: 1850,
    filterSpeedHz: 5200,
    filterQ: 0.8,
    filterType: 'lowpass',
  },
  {
    id: 'velvet_brush',
    name: '化妆刷',
    enName: 'Velvet Brush',
    category: 'brush',
    mode: 'continuous_friction',
    color: '#dfa35c',
    description: '绵密刷毛扫耳，移速越高刷擦越明朗。',
    icon: 'brush',
    loopUrl: '/audio/brush_velvet_loop.wav',
    baseGain: 0.92,
    pitchJitter: 0.02,
    filterBaseHz: 950,
    filterSpeedHz: 3800,
    filterQ: 0.75,
    filterType: 'lowpass',
  },
  {
    id: 'ear_massage',
    name: '耳廓揉捏',
    enName: 'Ear Acupressure',
    category: 'brush',
    mode: 'continuous_friction',
    color: '#d49a74',
    badge: '实录 ASMR',
    holdFloor: 0.14,
    description: '专录耳廓耳垂慢按揉捏，近耳包裹感极强。',
    icon: 'massage',
    loopUrl: '/audio/ear_massage_loop.wav',
    baseGain: 0.92,
    pitchJitter: 0.02,
    filterBaseHz: 1100,
    filterSpeedHz: 3600,
    filterQ: 0.72,
    filterType: 'lowpass',
  },

  // ---- 耳搔敲击 (scrape) ----
  {
    id: 'cotton_swab',
    name: '医用棉签',
    enName: 'Cotton Swab',
    category: 'scrape',
    mode: 'continuous_friction',
    color: '#d8d0c4',
    badge: '实录 ASMR',
    description: '专录棉签与棉球掏耳，绵柔贴耳道微摩擦。',
    icon: 'swab',
    loopUrl: '/audio/cotton_swab_loop.wav',
    baseGain: 0.94,
    pitchJitter: 0.025,
    filterBaseHz: 1500,
    filterSpeedHz: 4800,
    filterQ: 0.75,
    filterType: 'lowpass',
  },
  {
    id: 'velcro_scratch',
    name: '魔术贴耳搔',
    enName: 'Velcro Scratch',
    category: 'scrape',
    mode: 'hybrid_earpick',
    color: '#c98863',
    badge: '实录 ASMR',
    description: '高人气重度魔术贴刮耳，颗粒感直击颅顶。',
    icon: 'velcro',
    loopUrl: '/audio/velcro_scrape_loop.wav',
    sliceUrls: [
      '/audio/velcro_tick_01.wav',
      '/audio/velcro_tick_02.wav',
      '/audio/velcro_tick_03.wav',
      '/audio/velcro_tick_04.wav',
      '/audio/velcro_tick_05.wav',
    ],
    baseGain: 0.86,
    pitchJitter: 0.06,
    filterBaseHz: 1900,
    filterSpeedHz: 4000,
    filterQ: 0.8,
    filterType: 'lowpass',
    triggerDistance: 0.14,
  },
  {
    id: 'bamboo_earpick',
    name: '竹制耳勺',
    enName: 'Bamboo Ear-Pick',
    category: 'scrape',
    mode: 'hybrid_earpick',
    color: '#c9a96e',
    description: '贴耳道细微刮擦并交织清脆竹尖轻触。',
    icon: 'earpick',
    loopUrl: '/audio/bamboo_scrape_loop.wav',
    sliceUrls: [
      '/audio/bamboo_pick_01.wav',
      '/audio/bamboo_pick_02.wav',
      '/audio/bamboo_pick_03.wav',
      '/audio/bamboo_pick_04.wav',
    ],
    baseGain: 0.82,
    pitchJitter: 0.085,
    filterBaseHz: 2200,
    filterSpeedHz: 3400,
    filterQ: 0.9,
    filterType: 'highpass',
    triggerDistance: 0.13,
  },
  {
    id: 'wood_tap',
    name: '胡桃木敲击',
    enName: 'Wood & Nail Tap',
    category: 'scrape',
    mode: 'distance_tap',
    color: '#b8825a',
    description: '点击或拖拽错落敲击，自带 ±8.5% 音高微扰。',
    icon: 'wood',
    sliceUrls: [
      '/audio/wood_tap_01.wav',
      '/audio/wood_tap_02.wav',
      '/audio/wood_tap_03.wav',
      '/audio/wood_tap_04.wav',
      '/audio/wood_tap_05.wav',
      '/audio/wood_tap_06.wav',
    ],
    baseGain: 0.94,
    pitchJitter: 0.085,
    filterBaseHz: 5200,
    filterSpeedHz: 2600,
    filterQ: 0.7,
    filterType: 'lowpass',
    triggerDistance: 0.16,
  },
  {
    id: 'mech_keyboard',
    name: '近场轴体打字',
    enName: 'Close-Mic Typing',
    category: 'scrape',
    mode: 'distance_tap',
    color: '#95a5b5',
    badge: '48kHz 实录',
    description: '近距离机械键帽连击，滑动即成错落敲字声。',
    icon: 'keyboard',
    sliceUrls: [
      '/audio/key_tap_01.wav',
      '/audio/key_tap_02.wav',
      '/audio/key_tap_03.wav',
      '/audio/key_tap_04.wav',
      '/audio/key_tap_05.wav',
      '/audio/key_tap_06.wav',
      '/audio/key_tap_07.wav',
      '/audio/key_tap_08.wav',
    ],
    baseGain: 0.92,
    pitchJitter: 0.06,
    filterBaseHz: 7800,
    filterSpeedHz: 2600,
    filterQ: 0.65,
    filterType: 'lowpass',
    triggerDistance: 0.11,
  },

  // ---- 精油泡沫 (liquid) ----
  {
    id: 'shampoo_foam',
    name: '洗发水泡沫',
    enName: 'Shampoo Lather',
    category: 'liquid',
    mode: 'granular_liquid',
    color: '#a3c1cb',
    badge: '实录 ASMR',
    grainFast: true,
    description: '日式头疗绵密揉泡实录，贴耳泡沫感爆棚。',
    icon: 'foam',
    loopUrl: '/audio/shampoo_foam_loop.wav',
    sliceUrls: [
      '/audio/bubble_pop_01.wav',
      '/audio/bubble_pop_02.wav',
      '/audio/bubble_pop_03.wav',
      '/audio/bubble_pop_04.wav',
      '/audio/bubble_pop_05.wav',
    ],
    baseGain: 0.88,
    pitchJitter: 0.12,
    filterBaseHz: 2100,
    filterSpeedHz: 4200,
    filterQ: 0.72,
    filterType: 'lowpass',
  },
  {
    id: 'essential_oil',
    name: '精油耳沐',
    enName: 'Essential Oil',
    category: 'liquid',
    mode: 'granular_liquid',
    color: '#d4b87e',
    badge: '实录 ASMR',
    description: '温润精油涂抹推拿实录，油润水声包裹耳廓。',
    icon: 'oil',
    loopUrl: '/audio/essential_oil_loop.wav',
    sliceUrls: [
      '/audio/bubble_pop_01.wav',
      '/audio/bubble_pop_02.wav',
      '/audio/bubble_pop_03.wav',
    ],
    baseGain: 0.9,
    pitchJitter: 0.08,
    filterBaseHz: 1550,
    filterSpeedHz: 3400,
    filterQ: 0.75,
    filterType: 'lowpass',
  },
  {
    id: 'fizz_bubbles',
    name: '碳酸气泡',
    enName: 'Effervescent Fizz',
    category: 'liquid',
    mode: 'granular_liquid',
    color: '#7ab6bf',
    badge: '实录 ASMR',
    grainFast: true,
    description: '专录近耳碳酸嘶嘶冒泡，越贴耳密度骤增。',
    icon: 'fizz',
    loopUrl: '/audio/fizz_bubbles_loop.wav',
    sliceUrls: [
      '/audio/bubble_pop_01.wav',
      '/audio/bubble_pop_02.wav',
      '/audio/bubble_pop_03.wav',
      '/audio/bubble_pop_04.wav',
      '/audio/bubble_pop_05.wav',
    ],
    baseGain: 0.84,
    pitchJitter: 0.14,
    filterBaseHz: 2600,
    filterSpeedHz: 4200,
    filterQ: 0.7,
    filterType: 'lowpass',
  },
  {
    id: 'aloe_gel',
    name: '芦荟胶耳沐',
    enName: 'Aloe Gel Massage',
    category: 'liquid',
    mode: 'granular_liquid',
    color: '#88b097',
    description: '粘稠湿润水声揉搓，越贴耳越饱满温润。',
    icon: 'aloe',
    loopUrl: '/audio/aloe_gel_loop.wav',
    sliceUrls: [
      '/audio/bubble_pop_01.wav',
      '/audio/bubble_pop_02.wav',
      '/audio/bubble_pop_03.wav',
    ],
    baseGain: 0.88,
    pitchJitter: 0.09,
    filterBaseHz: 1400,
    filterSpeedHz: 2800,
    filterQ: 0.85,
    filterType: 'lowpass',
  },

  // ---- 脉冲呼噜 (impulse) ----
  {
    id: 'barber_scissors',
    name: '理发剪刀',
    enName: 'Barber Scissors',
    category: 'impulse',
    mode: 'impulse_snip',
    color: '#c7cfd6',
    badge: '实录 ASMR',
    description: '融合专录近耳剪刀 8 组切片，点击咔嚓连发。',
    icon: 'scissors',
    sliceUrls: [
      '/audio/scissor_snip_01.wav',
      '/audio/scissor_snip_02.wav',
      '/audio/scissor_snip_03.wav',
      '/audio/scissor_snip_04.wav',
      '/audio/scissor_snip_05.wav',
      '/audio/scissor_snip_06.wav',
      '/audio/scissor_snip_07.wav',
      '/audio/scissor_snip_08.wav',
    ],
    baseGain: 0.96,
    pitchJitter: 0.06,
    filterBaseHz: 8500,
    filterSpeedHz: 2200,
    filterQ: 0.65,
    filterType: 'lowpass',
    triggerDistance: 0.22,
  },
  {
    id: 'ice_glass',
    name: '碎冰琉璃',
    enName: 'Ice & Glass',
    category: 'impulse',
    mode: 'distance_tap',
    color: '#9fd0db',
    badge: '48kHz 实录',
    description: '冰块轻碰玻璃清脆叮当，高频通透冰凉。',
    icon: 'ice',
    sliceUrls: [
      '/audio/ice_clink_01.wav',
      '/audio/ice_clink_02.wav',
      '/audio/ice_clink_03.wav',
      '/audio/ice_clink_04.wav',
      '/audio/ice_clink_05.wav',
    ],
    baseGain: 0.92,
    pitchJitter: 0.07,
    filterBaseHz: 9500,
    filterSpeedHz: 2400,
    filterQ: 0.65,
    filterType: 'lowpass',
    triggerDistance: 0.18,
  },
  {
    id: 'cat_purr',
    name: '猫咪贴耳呼噜',
    enName: 'Cat Purring',
    category: 'impulse',
    mode: 'continuous_friction',
    color: '#e0b090',
    badge: '实录 ASMR',
    holdFloor: 0.52,
    description: '专录近耳呼噜次低频振动，停在耳畔持续安神。',
    icon: 'cat',
    loopUrl: '/audio/cat_purr_loop.wav',
    baseGain: 0.98,
    pitchJitter: 0.015,
    filterBaseHz: 680,
    filterSpeedHz: 1800,
    filterQ: 0.65,
    filterType: 'lowpass',
  },
  {
    id: 'tuning_fork',
    name: '432Hz 音叉',
    enName: '432Hz Tuning Fork',
    category: 'impulse',
    mode: 'resonance_fork',
    color: '#d4b483',
    description: '点击敲响纯净泛音，靠近耳道产生立体嗡鸣。',
    icon: 'fork',
    sliceUrls: ['/audio/tuning_fork_432.wav'],
    baseGain: 0.66,
    pitchJitter: 0.004,
    filterBaseHz: 6000,
    filterSpeedHz: 1200,
    filterQ: 0.7,
    filterType: 'lowpass',
  },
  {
    id: 'soft_breath',
    name: '轻柔吹气',
    enName: 'Soft Breath',
    category: 'impulse',
    mode: 'continuous_friction',
    color: '#d9b5a0',
    holdFloor: 0.34,
    description: '贴耳轻呼温热气流，联动近讲效应低频增强。',
    icon: 'breath',
    loopUrl: '/audio/soft_breath_loop.wav',
    baseGain: 0.96,
    pitchJitter: 0.025,
    filterBaseHz: 820,
    filterSpeedHz: 1900,
    filterQ: 0.65,
    filterType: 'lowpass',
  },
];

export type AmbienceType = 'off' | 'preamp' | 'rain' | 'campfire';

export interface AmbienceOption {
  id: AmbienceType;
  label: string;
  enLabel: string;
  url?: string;
}

export const AMBIENCE_OPTIONS: AmbienceOption[] = [
  { id: 'off', label: '纯净静音', enLabel: 'Off' },
  { id: 'preamp', label: '3Dio 模拟底噪', enLabel: 'Preamp Floor' },
  { id: 'rain', label: '窗外细雨', enLabel: 'Light Rain', url: '/audio/ambience_rain_loop.wav' },
  { id: 'campfire', label: '深夜篝火', enLabel: 'Campfire', url: '/audio/ambience_campfire_loop.wav' },
];
