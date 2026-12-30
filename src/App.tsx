import { useCallback, useEffect, useRef, useState } from 'react';
import { Headphones, Mic } from 'lucide-react';
import {
  DEFAULT_EFFECTS,
  EngineEffectsState,
  MeterSnapshot,
  RippleEvent,
  audioEngine,
} from './audio/AudioEngine';
import { BUILTIN_PROPS, PropDefinition } from './audio/propCatalog';
import { WavEncodeResult, makeRecordingFilename } from './audio/wavEncoder';
import {
  MAX_LOOPER_LAYERS,
  MotionLoopLayer,
  MotionPoint,
  buildDemoLayers,
  sampleLoopAt,
} from './looper/MotionLooper';
import {
  AutoSessionDirector,
  AutoSessionIntensity,
  AutoSessionProgramId,
} from './looper/AutoSessionDirector';
import { Ku100Stage3D, Pointer3DFrame } from './components/Ku100Stage3D';
import { EffectsRack } from './components/EffectsRack';
import { PropDock } from './components/PropDock';
import { TransportBar } from './components/TransportBar';

const LIVE_VOICE_ID = 'live';
const AUTO_VOICE_ID = 'auto_director';

export function App() {
  const [audioReady, setAudioReady] = useState(false);
  const [propsList, setPropsList] = useState<PropDefinition[]>(BUILTIN_PROPS);
  const [selectedPropId, setSelectedPropId] = useState<string>(BUILTIN_PROPS[0].id);
  const [effects, setEffects] = useState<EngineEffectsState>(DEFAULT_EFFECTS);
  const [hoverMode, setHoverMode] = useState<boolean>(false);

  const [layers, setLayers] = useState<MotionLoopLayer[]>([]);
  const [loopArmState, setLoopArmState] = useState<'idle' | 'armed' | 'recording'>('idle');
  const [autoRunning, setAutoRunning] = useState<boolean>(false);
  const [autoProgram, setAutoProgram] = useState<AutoSessionProgramId>('ear_salon');
  const [autoIntensity, setAutoIntensity] = useState<AutoSessionIntensity>('balanced');
  const [autoStatusText, setAutoStatusText] = useState<string>('');
  const [meterDisplay, setMeterDisplay] = useState({ l: 0, r: 0 });

  const [isRecordingWav, setIsRecordingWav] = useState(false);
  const [recDurationSec, setRecDurationSec] = useState(0);
  const [recByteEst, setRecByteEst] = useState(0);
  const [lastWav, setLastWav] = useState<WavEncodeResult | null>(null);
  const [lastWavName, setLastWavName] = useState<string>('asimr-binaural.wav');
  const [toast, setToast] = useState<string | null>(null);

  const layersRef = useRef<MotionLoopLayer[]>([]);
  const renderLayersRef = useRef<MotionLoopLayer[]>([]);
  const directorRef = useRef<AutoSessionDirector | null>(null);
  if (!directorRef.current) {
    directorRef.current = new AutoSessionDirector();
  }
  const lastAutoStatusRef = useRef<string>('');
  const metersRef = useRef<MeterSnapshot>({
    rmsL: 0,
    rmsR: 0,
    peakL: 0,
    peakR: 0,
    delayPulseL: 0,
    delayPulseR: 0,
  });
  const ripplesRef = useRef<RippleEvent[]>([]);

  const recPointsRef = useRef<MotionPoint[]>([]);
  const recStartTsRef = useRef<number>(0);
  const demoIndexRef = useRef<number>(0);
  const loopArmRef = useRef<'idle' | 'armed' | 'recording'>('idle');
  const selectedPropRef = useRef<PropDefinition>(BUILTIN_PROPS[0]);
  const audioReadyRef = useRef<boolean>(false);

  const selectedProp = propsList.find((p) => p.id === selectedPropId) ?? propsList[0];
  selectedPropRef.current = selectedProp;
  loopArmRef.current = loopArmState;
  audioReadyRef.current = audioReady;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  useEffect(() => {
    audioEngine.setRippleListener((ev) => {
      ripplesRef.current.push(ev);
      if (ripplesRef.current.length > 48) {
        ripplesRef.current.shift();
      }
    });
    return () => audioEngine.setRippleListener(null);
  }, []);

  useEffect(() => {
    audioEngine.applyEffects(effects);
  }, [effects]);

  const handleStartAudio = useCallback(async () => {
    if (!audioEngine.isReady) {
      await audioEngine.ensureStarted();
      setAudioReady(true);
      await audioEngine.ensureVoice(LIVE_VOICE_ID, selectedPropRef.current.id, true, 1.0);
    } else {
      await audioEngine.ensureStarted();
      setAudioReady(true);
    }
  }, []);

  const handleSelectProp = useCallback(async (propId: string) => {
    setSelectedPropId(propId);
    if (audioReadyRef.current) {
      await audioEngine.ensureVoice(LIVE_VOICE_ID, propId, true, 1.0);
    }
  }, []);

  const handleChangeEffects = useCallback((patch: Partial<EngineEffectsState>) => {
    setEffects((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleImportCustomAudio = useCallback(
    async (file: File, mode: 'continuous_friction' | 'distance_tap') => {
      const prop = await audioEngine.registerCustomAudioFile(file, mode);
      setAudioReady(true);
      setPropsList((prev) => [...prev, prop]);
      setSelectedPropId(prop.id);
      await audioEngine.ensureVoice(LIVE_VOICE_ID, prop.id, true, 1.0);
      showToast(`已导入自定义道具：${prop.name}`);
    },
    [showToast]
  );

  const finishLoopRecording = useCallback(() => {
    const pts = recPointsRef.current;
    recPointsRef.current = [];
    if (pts.length < 4) {
      setLoopArmState('idle');
      showToast('轨迹太短，请拖拽 0.4 秒以上再结束成环');
      return;
    }
    const rawDur = pts[pts.length - 1].t;
    const dur = Math.max(800, rawDur);
    const prop = selectedPropRef.current;
    const layer: MotionLoopLayer = {
      id: `loop_${Date.now()}`,
      label: `轨道 ${layersRef.current.length + 1}`,
      propId: prop.id,
      propName: prop.name,
      color: prop.color,
      durationMs: dur,
      points: pts,
      volume: 0.85,
      playing: true,
      cursorMs: 0,
      currentPoint: pts[0],
    };

    const next = [...layersRef.current, layer].slice(0, MAX_LOOPER_LAYERS);
    layersRef.current = next;
    setLayers(next);
    setLoopArmState('idle');
    void audioEngine.ensureVoice(layer.id, layer.propId, false, layer.volume);
    showToast(`已锁定 3D 轨迹循环：${prop.name} (${(dur / 1000).toFixed(1)}s)`);
  }, [showToast]);

  const handleToggleArmLoop = useCallback(async () => {
    if (!audioReadyRef.current) {
      await handleStartAudio();
    }
    if (loopArmRef.current === 'recording') {
      finishLoopRecording();
    } else if (loopArmRef.current === 'armed') {
      setLoopArmState('idle');
      recPointsRef.current = [];
    } else {
      if (layersRef.current.length >= MAX_LOOPER_LAYERS) {
        showToast(`最多叠加 ${MAX_LOOPER_LAYERS} 条循环轨迹，请先删除一条`);
        return;
      }
      recPointsRef.current = [];
      setLoopArmState('armed');
    }
  }, [finishLoopRecording, handleStartAudio, showToast]);

  const handleLoadDemoPreset = useCallback(async () => {
    try {
      for (const old of layersRef.current) {
        audioEngine.destroyVoice(old.id);
      }
      const { recipe, layers: demo } = buildDemoLayers(demoIndexRef.current);
      demoIndexRef.current += 1;
      layersRef.current = demo;
      setLayers(demo);

      await handleStartAudio();
      await Promise.all(
        demo.map((layer) => audioEngine.ensureVoice(layer.id, layer.propId, false, layer.volume))
      );
      showToast(`已切换配方：${recipe.title}（${recipe.subtitle}）`);
    } catch (err) {
      console.error('[AsimR] 载入演示预设失败：', err);
      showToast('载入演示预设时音频引擎初始化异常');
    }
  }, [handleStartAudio, showToast]);

  const handleToggleLayerPlay = useCallback((id: string) => {
    const next = layersRef.current.map((l) => {
      if (l.id !== id) return l;
      const playing = !l.playing;
      if (!playing) audioEngine.silenceVoice(id);
      return { ...l, playing };
    });
    layersRef.current = next;
    setLayers(next);
  }, []);

  const handleDeleteLayer = useCallback((id: string) => {
    audioEngine.destroyVoice(id);
    const next = layersRef.current.filter((l) => l.id !== id);
    layersRef.current = next;
    setLayers(next);
  }, []);

  const handleToggleAutoSession = useCallback(async () => {
    const dir = directorRef.current!;
    if (dir.isRunning) {
      dir.stop();
      audioEngine.destroyVoice(AUTO_VOICE_ID);
      setAutoRunning(false);
      setAutoStatusText('');
      lastAutoStatusRef.current = '';
      renderLayersRef.current = [...layersRef.current];
      return;
    }
    await handleStartAudio();
    dir.start(autoProgram, autoIntensity);
    setAutoRunning(true);
    showToast('已开启程序化 ASMR 自动演奏');
  }, [autoIntensity, autoProgram, handleStartAudio, showToast]);

  const handleChangeAutoProgram = useCallback(
    (id: AutoSessionProgramId) => {
      setAutoProgram(id);
      directorRef.current?.configure(id, autoIntensity);
    },
    [autoIntensity]
  );

  const handleChangeAutoIntensity = useCallback(
    (val: AutoSessionIntensity) => {
      setAutoIntensity(val);
      directorRef.current?.configure(autoProgram, val);
    },
    [autoProgram]
  );

  // 主 60fps 调度循环：驱动多轨 3D Motion Looper + 读取双耳电平
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let lastUiMeterTs = 0;

    const tick = (ts: number) => {
      const dt = Math.min(64, Math.max(0, ts - lastTs));
      lastTs = ts;

      if (audioEngine.isReady) {
        const autoFrame = directorRef.current?.step(dt / 1000) ?? null;
        if (autoFrame) {
          if (autoFrame.switchedProp) {
            void audioEngine.ensureVoice(AUTO_VOICE_ID, autoFrame.propId, false, 0.9);
          }
          if (autoFrame.triggerImpulse) {
            void audioEngine.triggerVoiceImpulse(AUTO_VOICE_ID, autoFrame.propId, {
              x: autoFrame.x,
              y: autoFrame.y,
              z: autoFrame.z,
              speed: autoFrame.speed,
              active: autoFrame.active,
              zone: autoFrame.zone,
              earSide: autoFrame.earSide,
              contactDepth: autoFrame.contactDepth,
            });
          } else {
            audioEngine.updateVoice(AUTO_VOICE_ID, {
              x: autoFrame.x,
              y: autoFrame.y,
              z: autoFrame.z,
              speed: autoFrame.speed,
              active: autoFrame.active,
              zone: autoFrame.zone,
              earSide: autoFrame.earSide,
              contactDepth: autoFrame.contactDepth,
            });
          }
          if (autoFrame.statusText !== lastAutoStatusRef.current) {
            lastAutoStatusRef.current = autoFrame.statusText;
            setAutoStatusText(autoFrame.statusText);
          }
          renderLayersRef.current = autoFrame.trailLayer
            ? [...layersRef.current, autoFrame.trailLayer]
            : [...layersRef.current];
        } else {
          renderLayersRef.current = layersRef.current;
        }

        for (const layer of layersRef.current) {
          if (!layer.playing) continue;
          layer.cursorMs = (layer.cursorMs + dt) % layer.durationMs;
          const pt = sampleLoopAt(layer.points, layer.cursorMs, layer.durationMs);
          layer.currentPoint = pt;
          audioEngine.updateVoice(layer.id, {
            x: pt.x,
            y: pt.y,
            z: pt.z,
            speed: pt.speed,
            active: pt.active,
            zone: pt.zone,
            earSide: pt.earSide,
            contactDepth: pt.contactDepth,
          });
        }

        const m = audioEngine.getMeters();
        metersRef.current = m;
        if (ts - lastUiMeterTs > 60) {
          lastUiMeterTs = ts;
          setMeterDisplay({ l: m.rmsL, r: m.rmsR });
          if (audioEngine.recordingActive) {
            setRecDurationSec(audioEngine.recordedDurationSec);
            setRecByteEst(audioEngine.recordedByteEstimate);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handlePointerFrame = useCallback(
    (frame: Pointer3DFrame) => {
      if (!audioReadyRef.current) return;
      audioEngine.updateVoice(LIVE_VOICE_ID, frame);

      if (loopArmRef.current === 'armed' && frame.active) {
        recStartTsRef.current = performance.now();
        recPointsRef.current = [
          {
            t: 0,
            x: frame.x,
            y: frame.y,
            z: frame.z,
            speed: frame.speed,
            active: frame.active,
            zone: frame.zone,
            earSide: frame.earSide,
            contactDepth: frame.contactDepth,
          },
        ];
        setLoopArmState('recording');
      } else if (loopArmRef.current === 'recording') {
        const t = performance.now() - recStartTsRef.current;
        recPointsRef.current.push({
          t,
          x: frame.x,
          y: frame.y,
          z: frame.z,
          speed: frame.speed,
          active: frame.active,
          zone: frame.zone,
          earSide: frame.earSide,
          contactDepth: frame.contactDepth,
        });
        if (t >= 18000) {
          finishLoopRecording();
        }
      }
    },
    [finishLoopRecording]
  );

  const handlePointerClickImpulse = useCallback(
    (frame: Pointer3DFrame) => {
      if (!audioEngine.isReady) {
        void handleStartAudio();
      }
      const p = selectedPropRef.current;
      if (
        p.mode === 'distance_tap' ||
        p.mode === 'impulse_snip' ||
        p.mode === 'resonance_fork' ||
        p.mode === 'hybrid_earpick'
      ) {
        void audioEngine.triggerVoiceImpulse(LIVE_VOICE_ID, p.id, frame);
      }
    },
    [handleStartAudio]
  );

  const handleToggleWavRecord = useCallback(async () => {
    if (audioEngine.recordingActive) {
      const wav = await audioEngine.stopRecording();
      setIsRecordingWav(false);
      if (wav) {
        if (lastWav) URL.revokeObjectURL(lastWav.url);
        const name = makeRecordingFilename();
        setLastWav(wav);
        setLastWavName(name);
        showToast(`无损 WAV 已封装：${wav.durationSec.toFixed(1)}s · 48kHz / 24-bit`);
      }
    } else {
      await handleStartAudio();
      const ok = await audioEngine.startRecording();
      if (!ok) {
        showToast('当前环境不支持 AudioWorklet 无损内录');
        return;
      }
      setRecDurationSec(0);
      setRecByteEst(44);
      setIsRecordingWav(true);
    }
  }, [handleStartAudio, lastWav, showToast]);

  // 快捷键：Q 左耳捂耳 / E 右耳捂耳 / Space 录轨迹 / M 静音
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'KeyQ') {
        setEffects((prev) => ({ ...prev, cupLeft: !prev.cupLeft }));
      } else if (e.code === 'KeyE') {
        setEffects((prev) => ({ ...prev, cupRight: !prev.cupRight }));
      } else if (e.code === 'KeyM') {
        setEffects((prev) => ({ ...prev, muted: !prev.muted }));
      } else if (e.code === 'Space') {
        e.preventDefault();
        void handleToggleArmLoop();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleArmLoop]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Mic size={14} />
          </div>
          <span className="brand-title">AsimR</span>
          <span className="brand-sub">3D Binaural Studio</span>
        </div>

        <div className="topbar-center">
          <div className="status-pill">
            <span className={`status-dot ${isRecordingWav ? 'rec' : audioReady ? 'live' : ''}`} />
            <span className="tabular">
              {isRecordingWav
                ? 'REC · 48kHz / 24-bit WAV'
                : audioReady
                ? `ENGINE LIVE · ${effects.spatialEngine === 'ku100_hrir' ? 'KU100 NF-HRIR' : 'Web HRTF'} / L1`
                : 'STANDBY · 点击舞台激活'}
            </span>
          </div>
          {toast && <div style={{ fontSize: 12, color: 'var(--amber)' }}>{toast}</div>}
        </div>

        <div className="topbar-actions">
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11,
              color: 'var(--text-muted)',
            }}
          >
            <Headphones size={13} />
            建议佩戴立体声耳机
          </span>
        </div>
      </header>

      <div className="workspace-grid">
        <PropDock
          propsList={propsList}
          selectedPropId={selectedProp.id}
          onSelectProp={(id) => void handleSelectProp(id)}
          onImportCustomAudio={handleImportCustomAudio}
        />

        <Ku100Stage3D
          audioReady={audioReady}
          selectedProp={selectedProp}
          hoverMode={hoverMode}
          cupLeft={effects.cupLeft}
          cupRight={effects.cupRight}
          delayEnabled={effects.delayEnabled}
          roomPreset={effects.roomPreset}
          layersRef={renderLayersRef}
          metersRef={metersRef}
          ripplesRef={ripplesRef}
          onStartAudio={handleStartAudio}
          onToggleHoverMode={() => setHoverMode((v) => !v)}
          onToggleCupLeft={() => setEffects((prev) => ({ ...prev, cupLeft: !prev.cupLeft }))}
          onToggleCupRight={() => setEffects((prev) => ({ ...prev, cupRight: !prev.cupRight }))}
          onPointerFrame={handlePointerFrame}
          onPointerClickImpulse={handlePointerClickImpulse}
        />

        <EffectsRack effects={effects} onChangeEffects={handleChangeEffects} />
      </div>

      <TransportBar
        meterL={meterDisplay.l}
        meterR={meterDisplay.r}
        layers={layers}
        loopArmState={loopArmState}
        autoRunning={autoRunning}
        autoProgram={autoProgram}
        autoIntensity={autoIntensity}
        autoStatusText={autoStatusText}
        isRecordingWav={isRecordingWav}
        recDurationSec={recDurationSec}
        recByteEst={recByteEst}
        lastWav={lastWav}
        lastWavName={lastWavName}
        muted={effects.muted}
        onToggleAutoSession={() => void handleToggleAutoSession()}
        onChangeAutoProgram={handleChangeAutoProgram}
        onChangeAutoIntensity={handleChangeAutoIntensity}
        onToggleArmLoop={() => void handleToggleArmLoop()}
        onLoadDemoPreset={() => void handleLoadDemoPreset()}
        onToggleLayerPlay={handleToggleLayerPlay}
        onDeleteLayer={handleDeleteLayer}
        onToggleWavRecord={() => void handleToggleWavRecord()}
        onToggleMute={() => setEffects((prev) => ({ ...prev, muted: !prev.muted }))}
      />
    </div>
  );
}

export default App;
