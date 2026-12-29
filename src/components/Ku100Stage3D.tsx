import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import gsap from 'gsap';
import {
  Camera,
  Ear,
  EarOff,
  Hand,
  MousePointer2,
  Orbit,
} from 'lucide-react';
import {
  MeterSnapshot,
  RippleEvent,
  evaluate3DListenerSpace,
} from '../audio/AudioEngine';
import {
  PINNA_ZONE_META,
  PinnaZone,
} from '../audio/pinnaZones';
import { PropDefinition } from '../audio/propCatalog';
import { MotionLoopLayer } from '../looper/MotionLooper';

export interface Pointer3DFrame {
  x: number;
  y: number;
  z: number;
  speed: number;
  active: boolean;
  zone?: PinnaZone;
  earSide?: -1 | 1;
  contactDepth?: number;
}

interface Ku100Stage3DProps {
  audioReady: boolean;
  selectedProp: PropDefinition;
  hoverMode: boolean;
  cupLeft: boolean;
  cupRight: boolean;
  delayEnabled: boolean;
  layersRef: React.MutableRefObject<MotionLoopLayer[]>;
  metersRef: React.MutableRefObject<MeterSnapshot>;
  ripplesRef: React.MutableRefObject<RippleEvent[]>;
  onStartAudio: () => Promise<void>;
  onToggleHoverMode: () => void;
  onToggleCupLeft: () => void;
  onToggleCupRight: () => void;
  onPointerFrame: (frame: Pointer3DFrame) => void;
  onPointerClickImpulse: (frame: Pointer3DFrame) => void;
}

type CameraPresetId = 'overview' | 'left_ear' | 'right_ear' | 'back';

const CAMERA_PRESETS: Record<
  CameraPresetId,
  { label: string; pos: [number, number, number]; target: [number, number, number] }
> = {
  // 脑后上方俯斜：左耳(-X)在画面左侧、右耳(+X)在画面右侧，与佩戴耳机直觉 100% 一致
  overview: { label: '全景俯斜', pos: [0, 0.34, 0.44], target: [0, 0, -0.01] },
  left_ear: { label: '左耳特写', pos: [-0.28, 0.025, 0.035], target: [-0.095, 0, 0] },
  right_ear: { label: '右耳特写', pos: [0.28, 0.025, 0.035], target: [0.095, 0, 0] },
  back: { label: '耳背/后脑', pos: [0, 0.09, 0.46], target: [0, 0, 0.02] },
};

/**
 * 构建高精度程序化 KU100 头颅声学障板模型（右手坐标系：+X 右耳 / +Y 头顶 / -Z 额前人脸）。
 */
function buildKu100HeadGroup(): THREE.Group {
  const headGroup = new THREE.Group();

  const shellMat = new THREE.MeshStandardMaterial({
    color: 0x22262e,
    roughness: 0.46,
    metalness: 0.32,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0xc59a5c,
    roughness: 0.28,
    metalness: 0.85,
  });
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x16191f,
    roughness: 0.58,
    metalness: 0.5,
  });

  // 高细分形变颅骨 + 额头 + 鼻梁（朝 -Z）+ 轻微下颌收窄
  const geo = new THREE.SphereGeometry(1, 64, 48);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let vx = pos.getX(i);
    let vy = pos.getY(i);
    let vz = pos.getZ(i);

    // 基础头颅椭球尺寸（米）
    let x = vx * 0.088;
    let y = vy * 0.112;
    let z = vz * 0.104;

    // 颞部/太阳穴微扁平
    if (Math.abs(vx) > 0.65 && vy > -0.2 && vy < 0.45) {
      x *= 0.96;
    }
    // 后脑略圆润突出（+Z）
    if (vz > 0.25 && vy > -0.3) {
      z += Math.pow(vz - 0.25, 1.5) * 0.022 * (1 - Math.abs(vy) * 0.45);
    }
    // 下颌收窄（下方且偏前 -Z）
    if (vy < -0.2) {
      const jawT = Math.min(1, (-vy - 0.2) / 0.8);
      x *= 1 - jawT * 0.22;
      if (vz < 0) z *= 1 - jawT * 0.12;
    }
    // 眉弓轻微隆起（-Z）
    if (vz < -0.5 && vy > 0.12 && vy < 0.42 && Math.abs(vx) < 0.68) {
      z -= 0.006 * Math.sin(((vy - 0.12) / 0.3) * Math.PI);
    }
    // 鼻梁与鼻尖方向指示（-Z）
    if (vz < -0.7 && vy > -0.32 && vy < 0.2 && Math.abs(vx) < 0.22) {
      const nxW = 1 - Math.abs(vx) / 0.22;
      const nyW = Math.sin(((vy + 0.32) / 0.52) * Math.PI);
      const bump = nxW * nxW * nyW * (vy < 0 ? 0.024 : 0.015);
      z -= bump;
    }

    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  const cranium = new THREE.Mesh(geo, shellMat);
  cranium.castShadow = true;
  cranium.receiveShadow = true;
  cranium.userData = { isHead: true };
  headGroup.add(cranium);

  // 额顶与中轴精密蚀刻接缝环（提升 3D 旋转时的朝向辨识度）
  const seamGeo = new THREE.TorusGeometry(0.089, 0.0009, 8, 96);
  const seamMat = new THREE.MeshBasicMaterial({
    color: 0xdfa35c,
    transparent: true,
    opacity: 0.22,
  });
  const seam = new THREE.Mesh(seamGeo, seamMat);
  seam.rotation.y = Math.PI / 2;
  seam.scale.set(1.16, 1.24, 1);
  headGroup.add(seam);

  // 颈部金属立柱与黄铜卡环
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.052, 0.078, 36), baseMat);
  neck.position.y = -0.125;
  neck.castShadow = true;
  neck.receiveShadow = true;
  headGroup.add(neck);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.047, 0.0028, 12, 48), trimMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = -0.106;
  headGroup.add(collar);

  // 底部圆盘声学底座
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.125, 0.018, 48), baseMat);
  plinth.position.y = -0.168;
  plinth.receiveShadow = true;
  headGroup.add(plinth);

  const plinthRing = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.0016, 10, 64), trimMat);
  plinthRing.rotation.x = Math.PI / 2;
  plinthRing.position.y = -0.159;
  headGroup.add(plinthRing);

  return headGroup;
}

interface EarAssembly {
  group: THREE.Group;
  zoneMeshes: Record<Exclude<PinnaZone, 'air'>, THREE.Mesh[]>;
  materials: Record<Exclude<PinnaZone, 'air'>, THREE.MeshStandardMaterial>;
  haloMesh: THREE.Mesh;
  delayRing: THREE.Mesh;
  cupShield: THREE.Mesh;
  pickables: THREE.Object3D[];
}

/**
 * 构建带 6 个独立解剖分区（helix / behind / concha / tragus / lobe / canal）的 3D 医疗硅胶耳廓。
 * side = -1 左耳 (-X)，side = +1 右耳 (+X)。
 */
function buildSiliconeEar(side: -1 | 1): EarAssembly {
  const group = new THREE.Group();
  group.position.set(side * 0.085, 0.0, 0.0);

  const makeSkinMat = (hex: number) =>
    new THREE.MeshStandardMaterial({
      color: hex,
      roughness: 0.62,
      metalness: 0.04,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
    });

  const materials: Record<Exclude<PinnaZone, 'air'>, THREE.MeshStandardMaterial> = {
    helix: makeSkinMat(0xc39c86),
    behind: makeSkinMat(0xa6806c),
    concha: makeSkinMat(0x9a7360),
    tragus: makeSkinMat(0xc8a28b),
    lobe: makeSkinMat(0xbe957f),
    canal: new THREE.MeshStandardMaterial({
      color: 0xdca760,
      roughness: 0.25,
      metalness: 0.85,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
    }),
  };

  const zoneMeshes: Record<Exclude<PinnaZone, 'air'>, THREE.Mesh[]> = {
    helix: [],
    behind: [],
    concha: [],
    tragus: [],
    lobe: [],
    canal: [],
  };
  const pickables: THREE.Object3D[] = [];

  const registerPart = (mesh: THREE.Mesh, zone: Exclude<PinnaZone, 'air'>) => {
    mesh.userData = { earSide: side, zone };
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    zoneMeshes[zone].push(mesh);
    pickables.push(mesh);
  };

  // 1. 耳背沟与耳廓背板 (behind)：位于耳廓后侧 (+Z) 与头颅衔接
  const behindGeo = new THREE.SphereGeometry(0.025, 28, 22);
  behindGeo.scale(0.32, 1.38, 0.92);
  const behindMesh = new THREE.Mesh(behindGeo, materials.behind);
  behindMesh.position.set(side * 0.008, 0.004, 0.011);
  behindMesh.rotation.y = side * -0.32;
  registerPart(behindMesh, 'behind');

  // 2. 耳轮外沿 (helix)：3D 样条曲线卷边外轮 + 对耳轮脊（两端加圆球封口）
  const helixPts = [
    new THREE.Vector3(side * 0.012, 0.009, -0.013),
    new THREE.Vector3(side * 0.016, 0.027, -0.01),
    new THREE.Vector3(side * 0.019, 0.036, 0.004),
    new THREE.Vector3(side * 0.021, 0.025, 0.021),
    new THREE.Vector3(side * 0.019, 0.004, 0.024),
    new THREE.Vector3(side * 0.015, -0.018, 0.017),
  ];
  const helixCurve = new THREE.CatmullRomCurve3(helixPts);
  const helixTube = new THREE.Mesh(
    new THREE.TubeGeometry(helixCurve, 44, 0.0068, 16, false),
    materials.helix
  );
  registerPart(helixTube, 'helix');
  for (const endPt of [helixPts[0], helixPts[helixPts.length - 1]]) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.0068, 14, 12), materials.helix);
    cap.position.copy(endPt);
    registerPart(cap, 'helix');
  }

  // 对耳轮软骨内脊（两端圆滑收口）
  const antiPts = [
    new THREE.Vector3(side * 0.0145, 0.022, 0.002),
    new THREE.Vector3(side * 0.017, 0.011, 0.011),
    new THREE.Vector3(side * 0.0145, -0.009, 0.009),
  ];
  const antiTube = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(antiPts), 24, 0.0046, 12, false),
    materials.helix
  );
  registerPart(antiTube, 'helix');
  for (const endPt of [antiPts[0], antiPts[antiPts.length - 1]]) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.0046, 12, 10), materials.helix);
    cap.position.copy(endPt);
    registerPart(cap, 'helix');
  }

  // 3. 耳甲腔 (concha)：光滑碗状凹腔底盘，稍微外置盖住背板前侧面使全碗底稳定可拾取
  const conchaGeo = new THREE.SphereGeometry(0.0175, 28, 22);
  conchaGeo.scale(0.32, 1.24, 0.96);
  const conchaMesh = new THREE.Mesh(conchaGeo, materials.concha);
  conchaMesh.position.set(side * 0.0124, 0.0025, 0.003);
  registerPart(conchaMesh, 'concha');

  // 4. 耳屏 (tragus)：耳道前方 (-Z) 小软骨瓣
  const tragusGeo = new THREE.SphereGeometry(0.009, 20, 16);
  tragusGeo.scale(0.62, 1.12, 0.82);
  const tragusMesh = new THREE.Mesh(tragusGeo, materials.tragus);
  tragusMesh.position.set(side * 0.0155, -0.002, -0.0135);
  registerPart(tragusMesh, 'tragus');

  // 5. 耳垂 (lobe)：下方饱满软硅胶肉垫
  const lobeGeo = new THREE.SphereGeometry(0.0142, 24, 20);
  lobeGeo.scale(0.55, 0.98, 1.04);
  const lobeMesh = new THREE.Mesh(lobeGeo, materials.lobe);
  lobeMesh.position.set(side * 0.012, -0.029, 0.004);
  registerPart(lobeMesh, 'lobe');

  // 6. 耳道孔 (canal) + 拉丝黄铜拾音振膜胶囊（向外偏移消除与 concha 共面 Z-fighting）
  const canalWall = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0086, 0.0072, 0.010, 28),
    new THREE.MeshStandardMaterial({ color: 0x1a1310, roughness: 0.92, metalness: 0.08 })
  );
  canalWall.rotation.z = Math.PI / 2;
  canalWall.position.set(side * 0.0142, -0.0005, -0.001);
  canalWall.userData = { earSide: side, zone: 'canal' };
  group.add(canalWall);
  pickables.push(canalWall);

  const capsule = new THREE.Mesh(new THREE.CylinderGeometry(0.0058, 0.0058, 0.0035, 28), materials.canal);
  capsule.rotation.z = Math.PI / 2;
  capsule.position.set(side * 0.0185, -0.0005, -0.001);
  registerPart(capsule, 'canal');

  // 隐形宽容耳道热区球（收紧半径到 0.0088m，保留外围耳甲腔 concha 拾取面积）
  const hitCanal = new THREE.Mesh(
    new THREE.SphereGeometry(0.0088, 16, 12),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitCanal.position.set(side * 0.0185, -0.0005, -0.001);
  hitCanal.userData = { earSide: side, zone: 'canal' };
  group.add(hitCanal);
  pickables.push(hitCanal);

  // 实时双耳 RMS 暖琥珀光晕 & Ping-Pong Delay 回声脉冲环
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xdfa35c,
    transparent: true,
    opacity: 0.0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const haloMesh = new THREE.Mesh(new THREE.RingGeometry(0.018, 0.032, 40), haloMat);
  haloMesh.rotation.y = Math.PI / 2;
  haloMesh.position.set(side * 0.028, 0, 0);
  group.add(haloMesh);

  const delayMat = new THREE.MeshBasicMaterial({
    color: 0x7ab6bf,
    transparent: true,
    opacity: 0.0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const delayRing = new THREE.Mesh(new THREE.RingGeometry(0.03, 0.034, 48), delayMat);
  delayRing.rotation.y = Math.PI / 2;
  delayRing.position.set(side * 0.032, 0, 0);
  group.add(delayRing);

  // 3D 捂耳半透明声学罩（Q / E）
  const cupGeo = new THREE.SphereGeometry(0.048, 28, 20, 0, Math.PI * 2, 0, Math.PI * 0.56);
  cupGeo.rotateZ(side < 0 ? Math.PI / 2 : -Math.PI / 2);
  const cupMat = new THREE.MeshStandardMaterial({
    color: 0xdfa35c,
    transparent: true,
    opacity: 0.28,
    roughness: 0.4,
    metalness: 0.15,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const cupShield = new THREE.Mesh(cupGeo, cupMat);
  cupShield.position.set(side * 0.008, 0, 0);
  cupShield.visible = false;
  group.add(cupShield);

  return { group, zoneMeshes, materials, haloMesh, delayRing, cupShield, pickables };
}

export const Ku100Stage3D: React.FC<Ku100Stage3DProps> = ({
  audioReady,
  selectedProp,
  hoverMode,
  cupLeft,
  cupRight,
  delayEnabled,
  layersRef,
  metersRef,
  ripplesRef,
  onStartAudio,
  onToggleHoverMode,
  onToggleCupLeft,
  onToggleCupRight,
  onPointerFrame,
  onPointerClickImpulse,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);

  const [interactionMode, setInteractionMode] = useState<'prop' | 'orbit'>('prop');
  const [activePreset, setActivePreset] = useState<CameraPresetId>('overview');
  const [hud, setHud] = useState({
    az: 0,
    elev: 0,
    distCm: 22,
    inEarPct: 0,
    zone: 'air' as PinnaZone,
    earSide: 1 as -1 | 1,
  });

  const liveStateRef = useRef({
    selectedProp,
    hoverMode,
    cupLeft,
    cupRight,
    delayEnabled,
    interactionMode,
  });
  liveStateRef.current = {
    selectedProp,
    hoverMode,
    cupLeft,
    cupRight,
    delayEnabled,
    interactionMode,
  };

  const cbRef = useRef({ onStartAudio, onPointerFrame, onPointerClickImpulse });
  cbRef.current = { onStartAudio, onPointerFrame, onPointerClickImpulse };

  const moveCameraToPreset = (preset: CameraPresetId) => {
    setActivePreset(preset);
    const cam = cameraRef.current;
    const controls = controlsRef.current;
    const cfg = CAMERA_PRESETS[preset];
    if (!cam || !controls) return;
    gsap.killTweensOf(cam.position);
    gsap.killTweensOf(controls.target);
    gsap.to(cam.position, {
      x: cfg.pos[0],
      y: cfg.pos[1],
      z: cfg.pos[2],
      duration: 0.72,
      ease: 'power3.out',
    });
    gsap.to(controls.target, {
      x: cfg.target[0],
      y: cfg.target[1],
      z: cfg.target[2],
      duration: 0.72,
      ease: 'power3.out',
    });
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.innerHTML = '';

    const scene = new THREE.Scene();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(38, width / height, 0.02, 10);
    camera.position.set(...CAMERA_PRESETS.overview.pos);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.14;
    controls.maxDistance = 1.1;
    controls.target.set(...CAMERA_PRESETS.overview.target);
    // 左键留给道具刮擦，右键/中键旋转，滚轮缩放
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    controls.enableRotate = true;
    controls.update();
    controlsRef.current = controls;

    // 暗夜声学工作室布光（暖钨丝主光 + 冷钛侧轮廓光 + 柔和半球光）
    const hemi = new THREE.HemisphereLight(0xdce6f2, 0x1d1814, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe1be, 2.2);
    keyLight.position.set(0.35, 0.55, 0.35);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.1;
    keyLight.shadow.camera.far = 2.0;
    scene.add(keyLight);

    const rimLightL = new THREE.DirectionalLight(0x7ab6bf, 1.05);
    rimLightL.position.set(-0.5, 0.25, -0.3);
    scene.add(rimLightL);

    const rimLightR = new THREE.DirectionalLight(0xdfa35c, 0.85);
    rimLightR.position.set(0.45, 0.15, -0.25);
    scene.add(rimLightR);

    // 地面参考圆环（0.18m / 0.30m）与方位刻度
    const makeRing = (radius: number, opacity: number, color = 0xfff5e8) => {
      const geo = new THREE.RingGeometry(radius - 0.0012, radius + 0.0012, 96);
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(geo, mat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = -0.176;
      return ring;
    };
    scene.add(makeRing(0.18, 0.12, 0xdfa35c));
    scene.add(makeRing(0.28, 0.07));
    scene.add(makeRing(0.38, 0.05));

    // KU100 假人头 + 双侧硅胶耳廓
    const headGroup = buildKu100HeadGroup();
    scene.add(headGroup);

    const earL = buildSiliconeEar(-1);
    const earR = buildSiliconeEar(1);
    scene.add(earL.group);
    scene.add(earR.group);

    // 射线拾取对象：耳廓优先，头颅兜底
    const pickTargets: THREE.Object3D[] = [
      ...earL.pickables,
      ...earR.pickables,
      ...headGroup.children.filter((c) => c.userData.isHead),
    ];

    // 3D 手持道具探头球体与外光晕
    const propProbe = new THREE.Mesh(
      new THREE.SphereGeometry(0.011, 24, 18),
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(liveStateRef.current.selectedProp.color),
        emissive: new THREE.Color(liveStateRef.current.selectedProp.color),
        emissiveIntensity: 0.55,
        roughness: 0.25,
        metalness: 0.15,
      })
    );
    propProbe.visible = false;
    scene.add(propProbe);

    // 3D Motion Looper 空间轨迹丝带与幽灵球池（最多 3 条）
    const looperMeshes = [0, 1, 2].map(() => {
      const lineGeo = new THREE.BufferGeometry();
      const lineMat = new THREE.LineBasicMaterial({
        color: 0xdfa35c,
        transparent: true,
        opacity: 0.45,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      line.visible = false;
      scene.add(line);

      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.0085, 16, 12),
        new THREE.MeshBasicMaterial({ color: 0xdfa35c })
      );
      dot.visible = false;
      scene.add(dot);
      return { line, lineGeo, lineMat, dot, lastLayerId: '' };
    });

    // 3D 声波涟漪池
    const ripplePool: Array<{
      mesh: THREE.Mesh;
      mat: THREE.MeshBasicMaterial;
      age: number;
      maxAge: number;
      grow: number;
      active: boolean;
    }> = [];
    const sharedRippleGeo = new THREE.RingGeometry(0.008, 0.0115, 32);
    for (let i = 0; i < 20; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xdfa35c,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(sharedRippleGeo, mat);
      mesh.visible = false;
      scene.add(mesh);
      ripplePool.push({ mesh, mat, age: 0, maxAge: 0.7, grow: 0.06, active: false });
    }
    let rippleCursor = 0;

    // 指针射线投射状态
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const dragPlane = new THREE.Plane();
    const camDir = new THREE.Vector3();
    const hitPoint = new THREE.Vector3();

    const pointerState = {
      x: 0.22,
      y: 0,
      z: -0.08,
      lastX: 0.22,
      lastY: 0,
      lastZ: -0.08,
      lastTime: performance.now(),
      speed: 0,
      down: false,
      inside: false,
      zone: 'air' as PinnaZone,
      earSide: 1 as -1 | 1,
      contactDepth: 0,
    };

    const resolvePointer3D = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      const hits = raycaster.intersectObjects(pickTargets, false);
      if (hits.length > 0) {
        const first = hits[0];
        const pt = first.point;
        const ud = first.object.userData as { earSide?: -1 | 1; zone?: PinnaZone; isHead?: boolean };
        if (ud.zone && ud.earSide) {
          return {
            x: pt.x,
            y: pt.y,
            z: pt.z,
            zone: ud.zone,
            earSide: ud.earSide,
            contactDepth: 1.0,
          };
        }
        return {
          x: pt.x,
          y: pt.y,
          z: pt.z,
          zone: undefined,
          earSide: undefined,
          contactDepth: undefined,
        };
      }

      // 未命中模型时，投射到随镜头朝向旋转的过原点空间平面（侧视上下=真高度Y，俯视上下=真前后Z）
      camera.getWorldDirection(camDir);
      dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), controls.target);
      if (raycaster.ray.intersectPlane(dragPlane, hitPoint)) {
        const clamp = (v: number, lim: number) => Math.max(-lim, Math.min(lim, v));
        return {
          x: clamp(hitPoint.x, 0.36),
          y: clamp(hitPoint.y, 0.28),
          z: clamp(hitPoint.z, 0.36),
          zone: undefined,
          earSide: undefined,
          contactDepth: undefined,
        };
      }
      return null;
    };

    const emitPointerToEngine = (active: boolean) => {
      cbRef.current.onPointerFrame({
        x: pointerState.x,
        y: pointerState.y,
        z: pointerState.z,
        speed: pointerState.speed,
        active,
        zone: pointerState.zone === 'air' ? undefined : pointerState.zone,
        earSide: pointerState.earSide,
        contactDepth: pointerState.contactDepth,
      });
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 0 && liveStateRef.current.interactionMode === 'prop') {
        controls.enabled = false;
        renderer.domElement.setPointerCapture(e.pointerId);
        void cbRef.current.onStartAudio();
        const res = resolvePointer3D(e.clientX, e.clientY);
        if (res) {
          pointerState.x = res.x;
          pointerState.y = res.y;
          pointerState.z = res.z;
          pointerState.lastX = res.x;
          pointerState.lastY = res.y;
          pointerState.lastZ = res.z;
          pointerState.speed = 0.08;
          pointerState.down = true;
          pointerState.inside = true;
          pointerState.lastTime = performance.now();
          const ev = evaluate3DListenerSpace(res);
          pointerState.zone = ev.zone;
          pointerState.earSide = ev.earSide;
          pointerState.contactDepth = ev.contactDepth;
          cbRef.current.onPointerClickImpulse({
            x: res.x,
            y: res.y,
            z: res.z,
            speed: 0.25,
            active: true,
            zone: ev.zone === 'air' ? undefined : ev.zone,
            earSide: ev.earSide,
            contactDepth: ev.contactDepth,
          });
          emitPointerToEngine(true);
        }
      } else {
        controls.enabled = true;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const res = resolvePointer3D(e.clientX, e.clientY);
      if (!res) return;
      const now = performance.now();
      const dt = Math.max(0.008, (now - pointerState.lastTime) / 1000);
      const dist = Math.hypot(
        res.x - pointerState.lastX,
        res.y - pointerState.lastY,
        res.z - pointerState.lastZ
      );
      pointerState.speed = Math.min(2.2, dist / dt);
      pointerState.x = res.x;
      pointerState.y = res.y;
      pointerState.z = res.z;
      pointerState.lastX = res.x;
      pointerState.lastY = res.y;
      pointerState.lastZ = res.z;
      pointerState.lastTime = now;
      pointerState.inside = true;

      const ev = evaluate3DListenerSpace(res);
      pointerState.zone = ev.zone;
      pointerState.earSide = ev.earSide;
      pointerState.contactDepth = ev.contactDepth;

      const engaged =
        liveStateRef.current.interactionMode === 'prop' &&
        (pointerState.down || liveStateRef.current.hoverMode);
      emitPointerToEngine(engaged);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (pointerState.down) {
        pointerState.down = false;
        controls.enabled = true;
        try {
          renderer.domElement.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        if (!liveStateRef.current.hoverMode) {
          emitPointerToEngine(false);
        }
      }
    };

    const onPointerLeave = () => {
      pointerState.inside = false;
      if (!pointerState.down && liveStateRef.current.hoverMode) {
        emitPointerToEngine(false);
      }
    };

    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);

    const resizeObserver = new ResizeObserver(() => {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    // 停驻速度衰减定时器
    const decayTimer = window.setInterval(() => {
      const dt = performance.now() - pointerState.lastTime;
      const engaged =
        liveStateRef.current.interactionMode === 'prop' &&
        (pointerState.down || (liveStateRef.current.hoverMode && pointerState.inside));
      if (engaged && dt > 65) {
        pointerState.speed *= 0.45;
        if (pointerState.speed < 0.01) pointerState.speed = 0;
        emitPointerToEngine(true);
      }
    }, 45);

    // 60fps 主渲染循环
    let rafId = 0;
    let lastTs = performance.now();
    let lastHudTs = 0;

    const animate = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      controls.update();

      const st = liveStateRef.current;
      const m = metersRef.current;

      // 更新 3D 捂耳声学罩与双耳光晕
      earL.cupShield.visible = st.cupLeft;
      earR.cupShield.visible = st.cupRight;

      const updateHalo = (ear: EarAssembly, rms: number, dPulse: number) => {
        const hMat = ear.haloMesh.material as THREE.MeshBasicMaterial;
        hMat.opacity = Math.min(0.75, rms * 0.85);
        const s = 0.8 + rms * 1.15;
        ear.haloMesh.scale.set(s, s, s);

        const dMat = ear.delayRing.material as THREE.MeshBasicMaterial;
        dMat.opacity = st.delayEnabled ? Math.min(0.85, dPulse * 0.95) : 0;
        const ds = 0.9 + dPulse * 0.85;
        ear.delayRing.scale.set(ds, ds, ds);
      };
      updateHalo(earL, m.rmsL, m.delayPulseL);
      updateHalo(earR, m.rmsR, m.delayPulseR);

      // 更新 3D 道具探头球体与硅胶耳分区高亮
      const engaged =
        st.interactionMode === 'prop' && (pointerState.down || (st.hoverMode && pointerState.inside));
      propProbe.visible = pointerState.inside || pointerState.down;
      propProbe.position.set(pointerState.x, pointerState.y, pointerState.z);
      const pMat = propProbe.material as THREE.MeshStandardMaterial;
      pMat.color.set(st.selectedProp.color);
      pMat.emissive.set(st.selectedProp.color);
      pMat.emissiveIntensity = engaged ? 0.95 : 0.35;
      const probeScale = engaged ? 1.15 : 0.78;
      propProbe.scale.set(probeScale, probeScale, probeScale);

      // 高亮当前命中的 L1 解剖分区（柔和回落）
      const activeZone = pointerState.inside || pointerState.down ? pointerState.zone : 'air';
      const activeSide = pointerState.earSide;
      const zoneKeys: Array<Exclude<PinnaZone, 'air'>> = [
        'helix',
        'behind',
        'concha',
        'tragus',
        'lobe',
        'canal',
      ];
      for (const sideObj of [
        { side: -1, ear: earL },
        { side: 1, ear: earR },
      ]) {
        for (const zk of zoneKeys) {
          const mat = sideObj.ear.materials[zk];
          const isHit = activeZone === zk && activeSide === sideObj.side;
          const targetIntensity = isHit ? (engaged ? 0.55 : 0.28) : 0;
          mat.emissive.set(PINNA_ZONE_META[zk].color);
          mat.emissiveIntensity += (targetIntensity - mat.emissiveIntensity) * 0.2;
        }
      }

      // 更新 3D Motion Looper 空间丝带与幽灵球
      const layers = layersRef.current;
      for (let i = 0; i < looperMeshes.length; i++) {
        const slot = looperMeshes[i];
        const layer = layers[i];
        if (!layer || layer.points.length < 2) {
          slot.line.visible = false;
          slot.dot.visible = false;
          slot.lastLayerId = '';
          continue;
        }
        if (slot.lastLayerId !== layer.id) {
          const arr = new Float32Array(layer.points.length * 3);
          for (let j = 0; j < layer.points.length; j++) {
            arr[j * 3] = layer.points[j].x;
            arr[j * 3 + 1] = layer.points[j].y;
            arr[j * 3 + 2] = layer.points[j].z;
          }
          slot.lineGeo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
          slot.lineGeo.computeBoundingSphere();
          slot.lineMat.color.set(layer.color);
          (slot.dot.material as THREE.MeshBasicMaterial).color.set(layer.color);
          slot.lastLayerId = layer.id;
        }
        slot.line.visible = true;
        slot.lineMat.opacity = layer.playing ? 0.42 : 0.14;
        slot.dot.visible = true;
        slot.dot.position.set(
          layer.currentPoint.x,
          layer.currentPoint.y,
          layer.currentPoint.z
        );
      }

      // 消费音频引擎推送的 3D 声波涟漪事件
      while (ripplesRef.current.length > 0) {
        const ev = ripplesRef.current.shift()!;
        const r = ripplePool[rippleCursor % ripplePool.length];
        rippleCursor++;
        r.active = true;
        r.age = 0;
        r.maxAge = ev.kind === 'impulse' ? 0.72 : ev.kind === 'grain' ? 0.4 : 0.52;
        r.grow = ev.kind === 'impulse' ? 5.2 : 2.8;
        r.mesh.position.set(ev.x, ev.y, ev.z);
        r.mesh.scale.set(1, 1, 1);
        r.mat.color.set(ev.color);
        r.mat.opacity = 0.75 * Math.max(0.35, ev.intensity);
        r.mesh.visible = true;
      }

      for (const r of ripplePool) {
        if (!r.active) continue;
        r.age += dt;
        const p = r.age / r.maxAge;
        if (p >= 1) {
          r.active = false;
          r.mesh.visible = false;
          continue;
        }
        r.mesh.lookAt(camera.position);
        const s = 1 + p * r.grow;
        r.mesh.scale.set(s, s, s);
        r.mat.opacity = (1 - p) * (1 - p) * 0.7;
      }

      renderer.render(scene, camera);

      if (ts - lastHudTs > 90) {
        lastHudTs = ts;
        const ev = evaluate3DListenerSpace({
          x: pointerState.x,
          y: pointerState.y,
          z: pointerState.z,
          zone: pointerState.zone === 'air' ? undefined : pointerState.zone,
          earSide: pointerState.earSide,
          contactDepth: pointerState.contactDepth,
        });
        setHud({
          az: Math.round(ev.azimuthDeg),
          elev: Math.round(ev.elevationDeg),
          distCm: Math.round(ev.minEarDistMeters * 100),
          inEarPct: Math.round(ev.inEarDepth * 100),
          zone: ev.zone,
          earSide: ev.earSide,
        });
      }

      rafId = requestAnimationFrame(animate);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      window.clearInterval(decayTimer);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      controls.dispose();
      renderer.dispose();
      container.innerHTML = '';
    };
  }, [layersRef, metersRef, ripplesRef]);

  const zMeta = PINNA_ZONE_META[hud.zone];
  const zoneLabel =
    hud.zone === 'air'
      ? '自由空间'
      : `${hud.earSide < 0 ? '左耳' : '右耳'} · ${zMeta.label}`;

  return (
    <main className="stage-wrap">
      {/* 顶部 3D 坐标与 L1 解剖分区遥测 */}
      <div className="stage-hud-top">
        <div className="hud-readout tabular">
          <span>
            方位 <strong>{hud.az >= 0 ? `+${hud.az}` : hud.az}°</strong>
          </span>
          <span>
            俯仰 <strong>{hud.elev >= 0 ? `+${hud.elev}` : hud.elev}°</strong>
          </span>
          <span>
            耳距 <strong>{hud.distCm} cm</strong>
          </span>
          <span>
            入耳{' '}
            <strong style={{ color: hud.inEarPct > 15 ? 'var(--amber)' : undefined }}>
              {hud.inEarPct}%
            </strong>
          </span>
          <span
            className="zone-pill"
            style={{
              borderColor: hud.zone === 'air' ? 'var(--line-subtle)' : zMeta.color,
              color: hud.zone === 'air' ? 'var(--text-secondary)' : zMeta.color,
            }}
            title={zMeta.acousticNote}
          >
            {zoneLabel}
          </span>
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className={`btn btn-sm ${interactionMode === 'orbit' ? 'btn-active' : ''}`}
            onClick={() => setInteractionMode((m) => (m === 'prop' ? 'orbit' : 'prop'))}
            title="默认左键刮擦道具、右键旋转；触控板可切换为左键旋转视角"
          >
            {interactionMode === 'orbit' ? <Orbit size={13} /> : <Hand size={13} />}
            {interactionMode === 'orbit' ? '旋转视角中' : '道具操作中'}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${hoverMode ? 'btn-active' : ''}`}
            onClick={onToggleHoverMode}
            title="开启后无需按住鼠标，悬停移动即可实时发声"
          >
            <MousePointer2 size={13} />
            {hoverMode ? '悬停发声中' : '按住发声'}
          </button>
        </div>
      </div>

      {/* 4 枚一键 3D 镜头预设胶囊 */}
      <div className="camera-preset-bar" role="group" aria-label="3D 镜头视角预设">
        <Camera size={12} color="var(--text-muted)" />
        {(Object.keys(CAMERA_PRESETS) as CameraPresetId[]).map((pid) => (
          <button
            key={pid}
            type="button"
            className={`filter-chip ${activePreset === pid ? 'active' : ''}`}
            onClick={() => moveCameraToPreset(pid)}
          >
            {CAMERA_PRESETS[pid].label}
          </button>
        ))}
      </div>

      {/* 左右耳廓独立捂耳快捷按钮 */}
      <button
        type="button"
        className={`stage-ear-btn left ${cupLeft ? 'cupped' : ''}`}
        onClick={onToggleCupLeft}
        title="独立捂住左耳（快捷键 Q）"
      >
        {cupLeft ? <EarOff size={18} /> : <Ear size={18} />}
        <span className="ear-btn-label">{cupLeft ? '捂左耳' : '左耳 L'}</span>
        <span className="ear-btn-key">Q</span>
      </button>

      <button
        type="button"
        className={`stage-ear-btn right ${cupRight ? 'cupped' : ''}`}
        onClick={onToggleCupRight}
        title="独立捂住右耳（快捷键 E）"
      >
        {cupRight ? <EarOff size={18} /> : <Ear size={18} />}
        <span className="ear-btn-label">{cupRight ? '捂右耳' : '右耳 R'}</span>
        <span className="ear-btn-key">E</span>
      </button>

      {/* Three.js 3D WebGL 交互舞台 */}
      <div
        ref={containerRef}
        className="stage-interactive"
        style={{
          cursor: interactionMode === 'orbit' ? 'grab' : 'crosshair',
        }}
      />

      {/* 底部轻提示条 */}
      {!audioReady ? (
        <div className="stage-start-banner">
          <span>左键刮擦 3D KU100 与硅胶耳分区 · 右键旋转视角 · 滚轮缩放</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void onStartAudio()}>
            开启双耳声场
          </button>
        </div>
      ) : (
        <div className="stage-hint-foot">
          {hud.zone !== 'air'
            ? `${zMeta.label}：${zMeta.acousticNote}`
            : '左键拖拽定位/刮擦 · 右键拖动旋转 KU100 · 点底部「左耳/右耳特写」微距刮擦耳廓'}
        </div>
      )}
    </main>
  );
};
