import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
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
  RoomPresetId,
  evaluate3DListenerSpace,
  resolvePublicAssetUrl,
} from '../audio/AudioEngine';
import {
  EAR_CANAL_X,
  EAR_CANAL_Y,
  EAR_CANAL_Z,
  OUTER_EAR_X,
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
  roomPreset?: RoomPresetId;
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

const STAND_FLOOR_Y = -0.2131;

const ROOM_STAGE_MOOD: Record<
  RoomPresetId,
  { bg: string; keyHex: number; fillHex: number; rimHex: number; hemiSky: number; envInt: number }
> = {
  anechoic: {
    bg: 'radial-gradient(circle at 50% 50%, #14161b 0%, #0b0d10 58%, #060709 100%)',
    keyHex: 0xf4eee8,
    fillHex: 0xdce4ee,
    rimHex: 0xc8d0dc,
    hemiSky: 0xe6e8ec,
    envInt: 0.62,
  },
  booth: {
    bg: 'radial-gradient(circle at 50% 50%, #1a1815 0%, #0f1013 58%, #090a0c 100%)',
    keyHex: 0xffebd6,
    fillHex: 0xebf1f7,
    rimHex: 0xffe0be,
    hemiSky: 0xf2efe9,
    envInt: 0.72,
  },
  study: {
    bg: 'radial-gradient(circle at 50% 50%, #1b1a16 0%, #10110f 58%, #090a09 100%)',
    keyHex: 0xffe4bc,
    fillHex: 0xe3e8de,
    rimHex: 0xe8c996,
    hemiSky: 0xedeade,
    envInt: 0.76,
  },
  stairway: {
    bg: 'radial-gradient(circle at 50% 50%, #151c22 0%, #0d1116 58%, #070a0d 100%)',
    keyHex: 0xe6f0fa,
    fillHex: 0xcbe0f2,
    rimHex: 0x9ec6de,
    hemiSky: 0xdceaf6,
    envInt: 0.84,
  },
  hall: {
    bg: 'radial-gradient(circle at 50% 50%, #201812 0%, #120f0d 58%, #090706 100%)',
    keyHex: 0xffd9a8,
    fillHex: 0xeadfce,
    rimHex: 0xe8a968,
    hemiSky: 0xf0e2cf,
    envInt: 0.78,
  },
};

const CAMERA_PRESETS: Record<
  CameraPresetId,
  { label: string; pos: [number, number, number]; target: [number, number, number] }
> = {
  // 脑后上方俯斜：左耳(-X)在画面左侧、右耳(+X)在画面右侧，与佩戴耳机直觉 100% 一致
  overview: { label: '全景俯斜', pos: [0, 0.24, 0.66], target: [0, -0.06, 0] },
  left_ear: { label: '左耳特写', pos: [-0.34, 0.015, 0.02], target: [-EAR_CANAL_X, EAR_CANAL_Y, EAR_CANAL_Z] },
  right_ear: { label: '右耳特写', pos: [0.34, 0.015, 0.02], target: [EAR_CANAL_X, EAR_CANAL_Y, EAR_CANAL_Z] },
  back: { label: '耳背/后脑', pos: [0, 0.03, 0.62], target: [0, -0.05, 0.0] },
};

interface EarOverlayRig {
  group: THREE.Group;
  haloMesh: THREE.Mesh;
  delayRing: THREE.Mesh;
  cupShield: THREE.Mesh;
}

/**
 * 构建双耳非侵入式声学状态指示环（RMS 暖琥珀光晕、Delay 回声环、Q/E 捂耳声学罩）。
 * 注意：按当前阶段设计不添加鼠标球体、波纹涟漪或模型表面高亮。
 */
function buildEarOverlay(side: -1 | 1): EarOverlayRig {
  const group = new THREE.Group();
  group.position.set(side * (OUTER_EAR_X + 0.004), EAR_CANAL_Y, EAR_CANAL_Z);

  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xdfa35c,
    transparent: true,
    opacity: 0.0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const haloMesh = new THREE.Mesh(new THREE.RingGeometry(0.019, 0.031, 48), haloMat);
  haloMesh.rotation.y = Math.PI / 2;
  haloMesh.position.set(side * 0.012, 0, 0);
  group.add(haloMesh);

  const delayMat = new THREE.MeshBasicMaterial({
    color: 0x7ab6bf,
    transparent: true,
    opacity: 0.0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const delayRing = new THREE.Mesh(new THREE.RingGeometry(0.031, 0.0345, 56), delayMat);
  delayRing.rotation.y = Math.PI / 2;
  delayRing.position.set(side * 0.016, 0, 0);
  group.add(delayRing);

  const cupGeo = new THREE.SphereGeometry(0.046, 32, 22, 0, Math.PI * 2, 0, Math.PI * 0.56);
  cupGeo.rotateZ(side < 0 ? Math.PI / 2 : -Math.PI / 2);
  const cupMat = new THREE.MeshStandardMaterial({
    color: 0xdfa35c,
    transparent: true,
    opacity: 0.28,
    roughness: 0.42,
    metalness: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const cupShield = new THREE.Mesh(cupGeo, cupMat);
  cupShield.position.set(side * -0.008, 0, 0);
  cupShield.visible = false;
  group.add(cupShield);

  return { group, haloMesh, delayRing, cupShield };
}

export const Ku100Stage3D: React.FC<Ku100Stage3DProps> = ({
  audioReady,
  selectedProp,
  hoverMode,
  cupLeft,
  cupRight,
  delayEnabled,
  roomPreset = 'booth',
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
  const moodLightsRef = useRef<{
    scene: THREE.Scene;
    hemi: THREE.HemisphereLight;
    key: THREE.DirectionalLight;
    fill: THREE.DirectionalLight;
    rim: THREE.DirectionalLight;
  } | null>(null);

  const [modelLoaded, setModelLoaded] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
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

    let disposed = false;
    const scene = new THREE.Scene();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.02, 10);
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
    renderer.toneMappingExposure = 1.12;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // 棚拍级 IBL 环境反射（RoomEnvironment）让 Nextel 哑光漆面与 CNC 阳极氧化底座质感更真实
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    if ('environmentIntensity' in scene) {
      (scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = 0.72;
    }

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.16;
    controls.maxDistance = 1.15;
    controls.target.set(...CAMERA_PRESETS.overview.target);
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    controls.enableRotate = true;
    controls.update();
    controlsRef.current = controls;

    // 三点式柔光暗夜声学棚布光（正反双侧均衡补光，确保红铭牌与背部双旋钮都层次分明）
    const hemi = new THREE.HemisphereLight(0xf2efe9, 0x221e1a, 0.95);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffebd6, 2.45);
    keyLight.position.set(0.45, 0.62, 0.48);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.radius = 4;
    keyLight.shadow.camera.near = 0.1;
    keyLight.shadow.camera.far = 2.0;
    keyLight.shadow.camera.left = -0.25;
    keyLight.shadow.camera.right = 0.25;
    keyLight.shadow.camera.top = 0.25;
    keyLight.shadow.camera.bottom = -0.25;
    scene.add(keyLight);

    const frontFill = new THREE.DirectionalLight(0xebf1f7, 1.85);
    frontFill.position.set(-0.32, 0.28, -0.62);
    scene.add(frontFill);

    const rimLight = new THREE.DirectionalLight(0xffe0be, 1.15);
    rimLight.position.set(0.42, 0.26, -0.32);
    scene.add(rimLight);

    moodLightsRef.current = { scene, hemi, key: keyLight, fill: frontFill, rim: rimLight };

    // 地面参考圆环与柔和阴影承接圆盘
    const shadowFloor = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 64),
      new THREE.ShadowMaterial({ opacity: 0.38 })
    );
    shadowFloor.rotation.x = -Math.PI / 2;
    shadowFloor.position.y = STAND_FLOOR_Y - 0.0005;
    shadowFloor.receiveShadow = true;
    scene.add(shadowFloor);

    const makeRing = (radius: number, opacity: number, color = 0xfff5e8) => {
      const geo = new THREE.RingGeometry(radius - 0.001, radius + 0.001, 96);
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(geo, mat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = STAND_FLOOR_Y - 0.001;
      return ring;
    };
    scene.add(makeRing(0.18, 0.12, 0xdfa35c));
    scene.add(makeRing(0.28, 0.065));
    scene.add(makeRing(0.38, 0.045));

    // 左右耳非侵入式状态光环与捂耳罩
    const earL = buildEarOverlay(-1);
    const earR = buildEarOverlay(1);
    scene.add(earL.group);
    scene.add(earR.group);

    // 射线拾取目标：加载后的高精度 Neumann KU 100 GLB 网格
    const pickTargets: THREE.Object3D[] = [];
    const loader = new GLTFLoader();
    const glbUrl = resolvePublicAssetUrl('/models/ku100.glb');

    loader.load(
      glbUrl,
      (gltf) => {
        if (disposed) return;
        const root = gltf.scene;
        // Blender glTF 导出 (+Y Up) 会把 -Y 前脸映射到 +Z，绕 Y 旋转 180° 使前脸严格朝向 Web Audio -Z、右耳朝 +X、后脑旋钮朝 +Z
        root.rotation.y = Math.PI;
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            const mat = mesh.material as THREE.MeshStandardMaterial;
            if (mat && mat.map) {
              mat.map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
            }
            pickTargets.push(mesh);
          }
        });
        scene.add(root);
        setModelLoaded(true);
        setModelError(null);
      },
      undefined,
      (err) => {
        if (disposed) return;
        console.error('Failed to load KU100 GLB:', err);
        setModelError('3D 模型加载失败');
      }
    );

    // 3D Motion Looper 空间轨迹丝带与幽灵球池（3 条用户循环 + 1 条自动演奏实时轨迹）
    const looperMeshes = [0, 1, 2, 3].map(() => {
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
        new THREE.SphereGeometry(0.0075, 16, 12),
        new THREE.MeshBasicMaterial({ color: 0xdfa35c })
      );
      dot.visible = false;
      scene.add(dot);
      return { line, lineGeo, lineMat, dot, lastLayerId: '' };
    });

    // 指针射线投射状态（无鼠标视觉球、无涟漪、无模型高亮）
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

      if (pickTargets.length > 0) {
        const hits = raycaster.intersectObjects(pickTargets, false);
        if (hits.length > 0) {
          const pt = hits[0].point;
          return {
            x: pt.x,
            y: pt.y,
            z: pt.z,
          };
        }
      }

      // 未命中模型时，投射到随镜头朝向旋转的过目标点空间平面
      camera.getWorldDirection(camDir);
      dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), controls.target);
      if (raycaster.ray.intersectPlane(dragPlane, hitPoint)) {
        const clamp = (v: number, lim: number) => Math.max(-lim, Math.min(lim, v));
        return {
          x: clamp(hitPoint.x, 0.36),
          y: clamp(hitPoint.y, 0.28),
          z: clamp(hitPoint.z, 0.36),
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

    let rafId = 0;
    let lastHudTs = 0;

    const animate = (ts: number) => {
      controls.update();

      const st = liveStateRef.current;
      const m = metersRef.current;

      // 保持队列不堆积（鼠标涟漪视觉已按需移除）
      if (ripplesRef.current.length > 0) {
        ripplesRef.current.length = 0;
      }

      // 更新捂耳声学罩与双耳柔和声压/Delay 指示环
      earL.cupShield.visible = st.cupLeft;
      earR.cupShield.visible = st.cupRight;

      const updateHalo = (ear: EarOverlayRig, rms: number, dPulse: number) => {
        const hMat = ear.haloMesh.material as THREE.MeshBasicMaterial;
        hMat.opacity = Math.min(0.68, rms * 0.78);
        const s = 0.85 + rms * 1.05;
        ear.haloMesh.scale.set(s, s, s);

        const dMat = ear.delayRing.material as THREE.MeshBasicMaterial;
        dMat.opacity = st.delayEnabled ? Math.min(0.75, dPulse * 0.85) : 0;
        const ds = 0.92 + dPulse * 0.78;
        ear.delayRing.scale.set(ds, ds, ds);
      };
      updateHalo(earL, m.rmsL, m.delayPulseL);
      updateHalo(earR, m.rmsR, m.delayPulseR);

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
        const isLiveTrail = layer.id === 'auto_session_trail';
        if (slot.lastLayerId !== layer.id || isLiveTrail) {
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
        slot.lineMat.opacity = layer.playing ? (isLiveTrail ? 0.52 : 0.42) : 0.14;
        slot.dot.visible = true;
        slot.dot.position.set(
          layer.currentPoint.x,
          layer.currentPoint.y,
          layer.currentPoint.z
        );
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
      disposed = true;
      cancelAnimationFrame(rafId);
      window.clearInterval(decayTimer);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      controls.dispose();
      envTarget.dispose();
      roomEnv.dispose();
      pmrem.dispose();
      renderer.dispose();
      moodLightsRef.current = null;
      container.innerHTML = '';
    };
  }, [layersRef, metersRef, ripplesRef]);

  // 切换真实房间 BRIR 时同步微调 3D 舞台色温与环境光氛围
  useEffect(() => {
    const ml = moodLightsRef.current;
    if (!ml) return;
    const mood = ROOM_STAGE_MOOD[roomPreset] ?? ROOM_STAGE_MOOD.booth;
    const tweenColor = (c: THREE.Color, hex: number) => {
      const tgt = new THREE.Color(hex);
      gsap.to(c, { r: tgt.r, g: tgt.g, b: tgt.b, duration: 0.65, ease: 'power2.out' });
    };
    tweenColor(ml.key.color, mood.keyHex);
    tweenColor(ml.fill.color, mood.fillHex);
    tweenColor(ml.rim.color, mood.rimHex);
    tweenColor(ml.hemi.color, mood.hemiSky);
    if ('environmentIntensity' in ml.scene) {
      gsap.to(ml.scene as THREE.Scene & { environmentIntensity: number }, {
        environmentIntensity: mood.envInt,
        duration: 0.65,
        ease: 'power2.out',
      });
    }
  }, [roomPreset]);

  const zMeta = PINNA_ZONE_META[hud.zone];
  const zoneLabel =
    hud.zone === 'air'
      ? '自由空间'
      : `${hud.earSide < 0 ? '左耳' : '右耳'} · ${zMeta.label}`;

  return (
    <main
      className="stage-wrap"
      style={{ background: (ROOM_STAGE_MOOD[roomPreset] ?? ROOM_STAGE_MOOD.booth).bg }}
    >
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

      {/* 模型加载极简提示 */}
      {!modelLoaded && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            color: 'var(--text-muted)',
            fontSize: 12,
            letterSpacing: '0.06em',
            zIndex: 4,
          }}
        >
          {modelError ?? '载入 KU 100 棚拍模型中…'}
        </div>
      )}

      {/* Three.js 3D WebGL 交互舞台 */}
      <div
        ref={containerRef}
        className="stage-interactive"
        style={{
          cursor: interactionMode === 'orbit' ? 'grab' : 'default',
        }}
      />

      {/* 底部轻提示条 */}
      {!audioReady ? (
        <div className="stage-start-banner">
          <span>左键刮擦 3D KU 100 与硅胶耳分区 · 右键旋转视角 · 滚轮缩放</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void onStartAudio()}>
            开启双耳声场
          </button>
        </div>
      ) : (
        <div className="stage-hint-foot">
          {hud.zone !== 'air'
            ? `${zMeta.label}：${zMeta.acousticNote}`
            : '左键拖拽定位/刮擦 · 右键拖动旋转 KU 100 · 点底部「左耳/右耳特写」微距刮擦耳廓'}
        </div>
      )}
    </main>
  );
};
