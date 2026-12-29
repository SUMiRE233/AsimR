import React, { useEffect, useRef, useState } from 'react';
import { Ear, EarOff, Hand, MousePointer2 } from 'lucide-react';
import {
  LEFT_EAR_POS,
  MeterSnapshot,
  RIGHT_EAR_POS,
  RippleEvent,
  stageToListenerMeters,
} from '../audio/AudioEngine';
import { PropDefinition } from '../audio/propCatalog';
import { MotionLoopLayer } from '../looper/MotionLooper';

interface DummyHeadStageProps {
  audioReady: boolean;
  selectedProp: PropDefinition;
  elevation: number;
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
  onPointerFrame: (nx: number, ny: number, speed: number, active: boolean) => void;
  onPointerClickImpulse: (nx: number, ny: number) => void;
  onWheelElevation: (deltaY: number) => void;
}

interface RenderRipple {
  nx: number;
  ny: number;
  color: string;
  radius: number;
  maxRadius: number;
  alpha: number;
  kind: 'impulse' | 'grain' | 'brush';
}

export const DummyHeadStage: React.FC<DummyHeadStageProps> = ({
  audioReady,
  selectedProp,
  elevation,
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
  onWheelElevation,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const cursorRef = useRef({
    nx: 0.36,
    ny: -0.26,
    lastNx: 0.36,
    lastNy: -0.26,
    lastTime: performance.now(),
    down: false,
    inside: false,
    speed: 0,
  });

  const [hud, setHud] = useState({
    az: 45,
    distCm: 21,
    proxPct: 0,
    inEarPct: 0,
  });

  const liveRipplesRef = useRef<RenderRipple[]>([]);
  const trailRef = useRef<Array<{ nx: number; ny: number; alpha: number }>>([]);
  const propsRef = useRef({ selectedProp, cupLeft, cupRight, delayEnabled, hoverMode, elevation });
  propsRef.current = { selectedProp, cupLeft, cupRight, delayEnabled, hoverMode, elevation };

  const getStageUnit = (w: number, h: number) => {
    const svgSize = Math.min(Math.min(w, h) * 0.9, 660);
    return Math.max(120, svgSize * 0.468);
  };

  const toNorm = (clientX: number, clientY: number) => {
    const el = wrapRef.current;
    if (!el) return { nx: 0, ny: 0 };
    const rect = el.getBoundingClientRect();
    const scale = getStageUnit(rect.width, rect.height);
    const nx = (clientX - (rect.left + rect.width / 2)) / scale;
    const ny = (clientY - (rect.top + rect.height / 2)) / scale;
    return {
      nx: Math.max(-1.15, Math.min(1.15, nx)),
      ny: Math.max(-1.15, Math.min(1.15, ny)),
    };
  };

  useEffect(() => {
    let rafId = 0;
    let lastHudUpdate = 0;

    const render = (ts: number) => {
      const canvas = canvasRef.current;
      const el = wrapRef.current;
      if (canvas && el) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = el.clientWidth;
        const h = el.clientHeight;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          const cx = w * 0.5;
          const cy = h * 0.5;
          const unit = getStageUnit(w, h);
          const toPx = (nx: number, ny: number) => ({ x: cx + nx * unit, y: cy + ny * unit });

          const meter = metersRef.current;
          const st = propsRef.current;

          // 消费音频引擎推送的新涟漪事件
          while (ripplesRef.current.length > 0) {
            const ev = ripplesRef.current.shift()!;
            liveRipplesRef.current.push({
              nx: ev.nx,
              ny: ev.ny,
              color: ev.color,
              radius: ev.kind === 'impulse' ? 8 : 4,
              maxRadius: ev.kind === 'impulse' ? 88 * (0.6 + ev.intensity * 0.5) : ev.kind === 'grain' ? 32 : 52,
              alpha: 0.72 * Math.max(0.35, ev.intensity),
              kind: ev.kind,
            });
          }

          // 1. 双耳实时能量暖琥珀光晕 & Ping-Pong 回声残影
          const earL = toPx(LEFT_EAR_POS.nx, LEFT_EAR_POS.ny);
          const earR = toPx(RIGHT_EAR_POS.nx, RIGHT_EAR_POS.ny);

          const drawEarHalo = (px: { x: number; y: number }, rms: number, delayPulse: number, cupped: boolean) => {
            const r = 34 + rms * 46;
            const grad = ctx.createRadialGradient(px.x, px.y, 4, px.x, px.y, r);
            if (cupped) {
              grad.addColorStop(0, `rgba(223, 163, 92, ${0.14 + rms * 0.25})`);
              grad.addColorStop(1, 'rgba(223, 163, 92, 0)');
            } else {
              grad.addColorStop(0, `rgba(223, 163, 92, ${0.12 + rms * 0.42})`);
              grad.addColorStop(0.55, `rgba(223, 163, 92, ${0.04 + rms * 0.14})`);
              grad.addColorStop(1, 'rgba(223, 163, 92, 0)');
            }
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(px.x, px.y, r, 0, Math.PI * 2);
            ctx.fill();

            // Ping-Pong Delay 可视化因果环
            if (st.delayEnabled && delayPulse > 0.04) {
              ctx.strokeStyle = `rgba(122, 182, 191, ${Math.min(0.85, delayPulse * 0.85)})`;
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(px.x, px.y, 24 + delayPulse * 28, 0, Math.PI * 2);
              ctx.stroke();
            }
          };

          drawEarHalo(earL, meter.rmsL, meter.delayPulseL, st.cupLeft);
          drawEarHalo(earR, meter.rmsR, meter.delayPulseR, st.cupRight);

          // 2. 渲染 Motion Looper 轨迹丝带与幽灵道具
          for (const layer of layersRef.current) {
            if (layer.points.length < 2) continue;
            ctx.save();
            ctx.strokeStyle = layer.color;
            ctx.globalAlpha = layer.playing ? 0.34 : 0.12;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            for (let i = 0; i < layer.points.length; i += 2) {
              const pt = toPx(layer.points[i].nx, layer.points[i].ny);
              if (i === 0) ctx.moveTo(pt.x, pt.y);
              else ctx.lineTo(pt.x, pt.y);
            }
            ctx.stroke();

            const cur = toPx(layer.currentPoint.nx, layer.currentPoint.ny);
            ctx.globalAlpha = layer.playing ? 0.92 : 0.38;
            ctx.fillStyle = layer.color;
            ctx.beginPath();
            ctx.arc(cur.x, cur.y, layer.playing ? 7.5 : 5, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = '#0d0f12';
            ctx.lineWidth = 2;
            ctx.stroke();

            ctx.font = '10px "JetBrains Mono", monospace';
            ctx.fillStyle = 'rgba(238, 231, 220, 0.82)';
            ctx.fillText(layer.propName, cur.x + 11, cur.y + 3);
            ctx.restore();
          }

          // 3. 声波涟漪扩散
          const nextRipples: RenderRipple[] = [];
          for (const r of liveRipplesRef.current) {
            r.radius += r.kind === 'impulse' ? 2.4 : r.kind === 'grain' ? 1.1 : 1.45;
            r.alpha *= r.kind === 'impulse' ? 0.945 : 0.92;
            if (r.alpha > 0.02 && r.radius < r.maxRadius) {
              const pt = toPx(r.nx, r.ny);
              ctx.save();
              ctx.strokeStyle = r.color;
              ctx.globalAlpha = r.alpha;
              ctx.lineWidth = r.kind === 'impulse' ? 1.6 : 1.1;
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, r.radius, 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
              nextRipples.push(r);
            }
          }
          liveRipplesRef.current = nextRipples;

          // 4. 手持道具拖拽拖尾
          const nextTrail: Array<{ nx: number; ny: number; alpha: number }> = [];
          for (const tr of trailRef.current) {
            tr.alpha *= 0.89;
            if (tr.alpha > 0.03) nextTrail.push(tr);
          }
          trailRef.current = nextTrail;

          if (trailRef.current.length > 1) {
            for (let i = 1; i < trailRef.current.length; i++) {
              const a = toPx(trailRef.current[i - 1].nx, trailRef.current[i - 1].ny);
              const b = toPx(trailRef.current[i].nx, trailRef.current[i].ny);
              ctx.save();
              ctx.strokeStyle = st.selectedProp.color;
              ctx.globalAlpha = trailRef.current[i].alpha * 0.48;
              ctx.lineWidth = 2.4 * trailRef.current[i].alpha;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(a.x, a.y);
              ctx.lineTo(b.x, b.y);
              ctx.stroke();
              ctx.restore();
            }
          }

          // 5. 当前手持道具光标、入耳聚焦锁环与到双耳声学连线
          const cur = cursorRef.current;
          const curPx = toPx(cur.nx, cur.ny);
          const coords = stageToListenerMeters(cur.nx, cur.ny, st.elevation);
          const isEngaged = cur.down || (st.hoverMode && cur.inside);

          // 当光标探入耳道直耦区时，在该侧黄铜振膜处绘制双层收束锁定环
          if ((cur.inside || isEngaged) && coords.inEarDepth > 0.08) {
            const targetEar = coords.earSide < 0 ? earL : earR;
            const d = coords.inEarDepth;
            ctx.save();
            ctx.strokeStyle = `rgba(223, 163, 92, ${0.28 + d * 0.62})`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(targetEar.x, targetEar.y, 14 + (1 - d) * 18, 0, Math.PI * 2);
            ctx.stroke();

            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = `rgba(240, 200, 136, ${0.2 + d * 0.55})`;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(targetEar.x, targetEar.y, 22 + (1 - d) * 26, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          if (cur.inside || isEngaged) {
            ctx.save();
            ctx.setLineDash([4, 5]);
            ctx.strokeStyle = st.selectedProp.color;
            ctx.globalAlpha = isEngaged ? 0.36 : 0.16;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(curPx.x, curPx.y);
            ctx.lineTo(earL.x, earL.y);
            ctx.moveTo(curPx.x, curPx.y);
            ctx.lineTo(earR.x, earR.y);
            ctx.stroke();
            ctx.restore();

            // 光标外圈反映近讲温热感
            ctx.save();
            const haloR = 14 + coords.proxFactor * 22 + (isEngaged ? 6 : 0);
            const g = ctx.createRadialGradient(curPx.x, curPx.y, 2, curPx.x, curPx.y, haloR);
            g.addColorStop(0, `${st.selectedProp.color}55`);
            g.addColorStop(1, `${st.selectedProp.color}00`);
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(curPx.x, curPx.y, haloR, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = isEngaged ? st.selectedProp.color : 'rgba(238,231,220,0.85)';
            ctx.beginPath();
            ctx.arc(curPx.x, curPx.y, isEngaged ? 8.5 : 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#0d0f12';
            ctx.lineWidth = 2;
            ctx.stroke();

            ctx.font = '500 11px "PingFang SC", "Microsoft YaHei UI", sans-serif';
            ctx.fillStyle = 'rgba(238, 231, 220, 0.9)';
            ctx.fillText(st.selectedProp.name, curPx.x + 14, curPx.y - 8);
            ctx.restore();
          }

          if (ts - lastHudUpdate > 90) {
            lastHudUpdate = ts;
            setHud({
              az: Math.round(coords.azimuthDeg),
              distCm: Math.round(coords.minEarDistMeters * 100),
              proxPct: Math.round(coords.proxFactor * 100),
              inEarPct: Math.round(coords.inEarDepth * 100),
            });
          }
        }
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [layersRef, metersRef, ripplesRef]);

  // 手指/鼠标未移动时衰减速度，保证刷擦类道具松停后自然收尾
  useEffect(() => {
    const timer = window.setInterval(() => {
      const c = cursorRef.current;
      const now = performance.now();
      const dt = now - c.lastTime;
      const active = c.down || (propsRef.current.hoverMode && c.inside);
      if (active && dt > 65) {
        c.speed *= 0.45;
        if (c.speed < 0.02) c.speed = 0;
        onPointerFrame(c.nx, c.ny, c.speed, active);
      }
    }, 45);
    return () => window.clearInterval(timer);
  }, [onPointerFrame]);

  const handleMove = (clientX: number, clientY: number) => {
    const { nx, ny } = toNorm(clientX, clientY);
    const now = performance.now();
    const c = cursorRef.current;
    const dt = Math.max(0.008, (now - c.lastTime) / 1000);
    const dist = Math.hypot(nx - c.lastNx, ny - c.lastNy);
    c.speed = Math.min(4.5, dist / dt);
    c.nx = nx;
    c.ny = ny;
    c.lastNx = nx;
    c.lastNy = ny;
    c.lastTime = now;
    c.inside = true;

    const active = c.down || hoverMode;
    if (active) {
      trailRef.current.push({ nx, ny, alpha: 0.95 });
      if (trailRef.current.length > 36) trailRef.current.shift();
    }
    onPointerFrame(nx, ny, c.speed, active);
  };

  return (
    <main className="stage-wrap">
      {/* 顶部声场方位 HUD */}
      <div className="stage-hud-top">
        <div className="hud-readout tabular">
          <span>
            方位 <strong>{hud.az >= 0 ? `+${hud.az}` : hud.az}°</strong>
          </span>
          <span>
            耳距 <strong>{hud.distCm} cm</strong>
          </span>
          <span>
            近讲 <strong style={{ color: hud.proxPct > 35 ? 'var(--amber)' : undefined }}>{hud.proxPct}%</strong>
          </span>
          <span>
            入耳{' '}
            <strong style={{ color: hud.inEarPct > 15 ? 'var(--amber)' : undefined }}>
              {hud.inEarPct}%
            </strong>
          </span>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${hoverMode ? 'btn-active' : ''}`}
            onClick={onToggleHoverMode}
            title="开启后无需按住鼠标，悬停移动即可实时发声"
          >
            {hoverMode ? <MousePointer2 size={13} /> : <Hand size={13} />}
            {hoverMode ? '悬停发声中' : '按住拖拽模式'}
          </button>
        </div>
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

      {/* 拟物交互舞台 */}
      <div
        ref={wrapRef}
        className="stage-interactive"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          void onStartAudio();
          const { nx, ny } = toNorm(e.clientX, e.clientY);
          const c = cursorRef.current;
          c.down = true;
          c.inside = true;
          c.nx = nx;
          c.ny = ny;
          c.lastNx = nx;
          c.lastNy = ny;
          c.lastTime = performance.now();
          onPointerClickImpulse(nx, ny);
          onPointerFrame(nx, ny, 0.2, true);
        }}
        onPointerMove={(e) => handleMove(e.clientX, e.clientY)}
        onPointerUp={() => {
          const c = cursorRef.current;
          c.down = false;
          if (!hoverMode) {
            onPointerFrame(c.nx, c.ny, 0, false);
          }
        }}
        onPointerLeave={() => {
          const c = cursorRef.current;
          c.inside = false;
          if (!c.down) {
            onPointerFrame(c.nx, c.ny, 0, false);
          }
        }}
        onWheel={(e) => {
          e.preventDefault();
          onWheelElevation(e.deltaY);
        }}
      >
        {/* 精密拟物 KU100 / 3Dio 双耳人头麦 SVG */}
        <div className="stage-svg-layer">
          <svg
            viewBox="-340 -340 680 680"
            style={{ width: 'min(90%, 660px)', height: 'min(90%, 660px)', overflow: 'visible' }}
            aria-label="俯视双耳人头麦克风模型"
          >
            <defs>
              <radialGradient id="headShellGrad" cx="46%" cy="38%" r="65%">
                <stop offset="0%" stopColor="#2c313b" />
                <stop offset="55%" stopColor="#1c2027" />
                <stop offset="100%" stopColor="#111318" />
              </radialGradient>
              <radialGradient id="earSiliconeL" cx="62%" cy="48%" r="68%">
                <stop offset="0%" stopColor="#c4a693" />
                <stop offset="68%" stopColor="#9b7e6d" />
                <stop offset="100%" stopColor="#6f584b" />
              </radialGradient>
              <radialGradient id="earSiliconeR" cx="38%" cy="48%" r="68%">
                <stop offset="0%" stopColor="#c4a693" />
                <stop offset="68%" stopColor="#9b7e6d" />
                <stop offset="100%" stopColor="#6f584b" />
              </radialGradient>
              <radialGradient id="brassCapsule" cx="45%" cy="40%" r="60%">
                <stop offset="0%" stopColor="#f0c888" />
                <stop offset="70%" stopColor="#b37f40" />
                <stop offset="100%" stopColor="#6b4a24" />
              </radialGradient>
              <filter id="headShadow" x="-30%" y="-30%" width="160%" height="160%">
                <feDropShadow dx="0" dy="18" stdDeviation="24" floodColor="#000000" floodOpacity="0.62" />
              </filter>
            </defs>

            {/* 声学刻度环（对齐额前/脑后/近讲 8cm 半径） */}
            <circle cx="0" cy="0" r="286" fill="none" stroke="rgba(255,245,232,0.06)" strokeWidth="1" />
            <circle cx="0" cy="0" r="218" fill="none" stroke="rgba(255,245,232,0.05)" strokeWidth="1" strokeDasharray="3 7" />
            <circle cx="0" cy="0" r="154" fill="none" stroke="rgba(223,163,92,0.14)" strokeWidth="1" strokeDasharray="2 5" />
            <line x1="0" y1="-296" x2="0" y2="296" stroke="rgba(255,245,232,0.04)" strokeWidth="1" />
            <line x1="-296" y1="0" x2="296" y2="0" stroke="rgba(255,245,232,0.04)" strokeWidth="1" />

            {/* 方位文字标尺 */}
            <text x="0" y="-298" textAnchor="middle" fill="#6d685f" fontSize="11" letterSpacing="3">
              FRONT · 额前
            </text>
            <text x="0" y="310" textAnchor="middle" fill="#6d685f" fontSize="11" letterSpacing="3">
              BACK · 脑后
            </text>
            <text x="-304" y="4" textAnchor="end" fill="#9c968d" fontSize="11" fontFamily="monospace">
              L -90°
            </text>
            <text x="304" y="4" textAnchor="start" fill="#9c968d" fontSize="11" fontFamily="monospace">
              R +90°
            </text>

            {/* 3Dio 风格精密底座横梁与支架影 */}
            <rect x="-112" y="-12" width="224" height="24" rx="12" fill="#181b21" stroke="rgba(255,245,232,0.1)" />

            {/* 左硅胶耳廓 */}
            <g transform="translate(-96, 0)" filter="url(#headShadow)">
              <path
                d="M 8 -46 C -22 -48, -38 -28, -36 0 C -34 26, -24 44, -6 46 C 4 47, 10 38, 12 26 L 12 -28 C 12 -38, 14 -45, 8 -46 Z"
                fill="url(#earSiliconeL)"
                stroke="rgba(255,232,212,0.22)"
                strokeWidth="1.2"
              />
              {/* 耳轮与耳甲腔解剖层次 */}
              <path
                d="M -4 -31 C -20 -31, -24 -12, -23 2 C -22 18, -16 30, -4 31"
                fill="none"
                stroke="#584439"
                strokeWidth="3.5"
                strokeLinecap="round"
                opacity="0.7"
              />
              <ellipse cx="-6" cy="1" rx="8.5" ry="13" fill="#2c221d" />
              {/* 黄铜拾音振膜胶囊 */}
              <circle cx="-5" cy="0" r="5.4" fill="url(#brassCapsule)" />
              <circle cx="-5" cy="0" r="1.8" fill="#241a0d" opacity="0.65" />
              {/* 捂耳罩激活视觉 */}
              {cupLeft && (
                <path
                  d="M -46 -38 C -56 -12, -56 12, -46 38 L -28 38 C -36 14, -36 -14, -28 -38 Z"
                  fill="rgba(223,163,92,0.26)"
                  stroke="#dfa35c"
                  strokeWidth="1.6"
                />
              )}
            </g>

            {/* 右硅胶耳廓 */}
            <g transform="translate(96, 0)" filter="url(#headShadow)">
              <path
                d="M -8 -46 C 22 -48, 38 -28, 36 0 C 34 26, 24 44, 6 46 C -4 47, -10 38, -12 26 L -12 -28 C -12 -38, -14 -45, -8 -46 Z"
                fill="url(#earSiliconeR)"
                stroke="rgba(255,232,212,0.22)"
                strokeWidth="1.2"
              />
              <path
                d="M 4 -31 C 20 -31, 24 -12, 23 2 C 22 18, 16 30, 4 31"
                fill="none"
                stroke="#584439"
                strokeWidth="3.5"
                strokeLinecap="round"
                opacity="0.7"
              />
              <ellipse cx="6" cy="1" rx="8.5" ry="13" fill="#2c221d" />
              <circle cx="5" cy="0" r="5.4" fill="url(#brassCapsule)" />
              <circle cx="5" cy="0" r="1.8" fill="#241a0d" opacity="0.65" />
              {cupRight && (
                <path
                  d="M 46 -38 C 56 -12, 56 12, 46 38 L 28 38 C 36 14, 36 -14, 28 -38 Z"
                  fill="rgba(223,163,92,0.26)"
                  stroke="#dfa35c"
                  strokeWidth="1.6"
                />
              )}
            </g>

            {/* KU100 俯视声学障板假人头颅机身 */}
            <g filter="url(#headShadow)">
              {/* 微微突出的鼻尖方向指示 */}
              <path
                d="M -16 -96 C -8 -122, 8 -122, 16 -96 Z"
                fill="#1d2129"
                stroke="rgba(255,245,232,0.12)"
                strokeWidth="1"
              />
              <ellipse
                cx="0"
                cy="0"
                rx="94"
                ry="108"
                fill="url(#headShellGrad)"
                stroke="rgba(255,245,232,0.16)"
                strokeWidth="1.4"
              />
              {/* 顶部钛金属接缝线与精密铭牌 */}
              <ellipse cx="0" cy="-2" rx="68" ry="80" fill="none" stroke="rgba(255,245,232,0.06)" strokeWidth="1" />
              <line x1="-88" y1="0" x2="88" y2="0" stroke="rgba(255,245,232,0.06)" strokeWidth="1" />
              <circle cx="0" cy="-2" r="4" fill="#13161b" stroke="rgba(223,163,92,0.35)" strokeWidth="1" />
              <text
                x="0"
                y="46"
                textAnchor="middle"
                fill="rgba(238,231,220,0.28)"
                fontSize="10"
                letterSpacing="2.8"
                fontFamily="monospace"
              >
                ASIMR · KU-3D
              </text>
              <text
                x="0"
                y="60"
                textAnchor="middle"
                fill="rgba(223,163,92,0.38)"
                fontSize="8.5"
                letterSpacing="1.8"
                fontFamily="monospace"
              >
                48KHZ / HRTF
              </text>
            </g>
          </svg>
        </div>

        {/* 60fps 声波涟漪与轨迹动态层 */}
        <canvas ref={canvasRef} className="stage-canvas" />
      </div>

      {/* 底部轻提示条 */}
      {!audioReady && (
        <div className="stage-start-banner">
          <span>请佩戴耳机 · 在人头麦周围拖拽道具或点右侧开启实时声场</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void onStartAudio()}>
            开启双耳声场
          </button>
        </div>
      )}
    </main>
  );
};
