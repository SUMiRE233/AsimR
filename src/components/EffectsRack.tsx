import React from 'react';
import { Ear, EarOff, Volume2 } from 'lucide-react';
import { EngineEffectsState, ROOM_PRESETS } from '../audio/AudioEngine';
import { AMBIENCE_OPTIONS } from '../audio/propCatalog';

interface EffectsRackProps {
  effects: EngineEffectsState;
  onChangeEffects: (patch: Partial<EngineEffectsState>) => void;
}

export const EffectsRack: React.FC<EffectsRackProps> = ({
  effects,
  onChangeEffects,
}) => {
  return (
    <aside className="side-panel right">
      <div className="panel-header">
        <span className="panel-title">人头麦声学链 · DSP</span>
        <span className="tabular" style={{ fontSize: 10, color: 'var(--sage)' }}>
          {effects.spatialEngine === 'ku100_hrir' ? 'KU100 FIR · 48kHz' : 'Web HRTF · 48kHz'}
        </span>
      </div>

      <div className="panel-scroll">
        {/* 双耳空间引擎 A/B */}
        <section className="rack-section">
          <div className="rack-header">
            <span className="rack-title">双耳空间引擎</span>
            <span className="rack-sub">Spatial Core</span>
          </div>
          <div className="segmented-grid">
            <button
              type="button"
              className={`seg-btn ${effects.spatialEngine === 'ku100_hrir' ? 'active' : ''}`}
              onClick={() => onChangeEffects({ spatialEngine: 'ku100_hrir' })}
            >
              KU100 实测近场
            </button>
            <button
              type="button"
              className={`seg-btn ${effects.spatialEngine === 'webaudio_hrtf' ? 'active' : ''}`}
              onClick={() => onChangeEffects({ spatialEngine: 'webaudio_hrtf' })}
            >
              标准 Web HRTF
            </button>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.42 }}>
            0.25–1.5m 消声室 KU100 实测 FIR 卷积 + L1 贴耳/耳道直耦混合，可实时 A/B 对比。
          </div>

          <div className="rack-header" style={{ marginTop: 4 }}>
            <span className="rack-title" style={{ fontSize: 11 }}>音源纹理合成</span>
            <span className="rack-sub">Texture Synth</span>
          </div>
          <div className="segmented-grid">
            <button
              type="button"
              className={`seg-btn ${effects.textureMode === 'granular' ? 'active' : ''}`}
              onClick={() => onChangeEffects({ textureMode: 'granular' })}
            >
              无限颗粒重构
            </button>
            <button
              type="button"
              className={`seg-btn ${effects.textureMode === 'loop' ? 'active' : ''}`}
              onClick={() => onChangeEffects({ textureMode: 'loop' })}
            >
              原始采样循环
            </button>
          </div>
        </section>

        {/* 近讲与 L1 硅胶耳廓分区声学 */}
        <section className="rack-section">
          <div className="rack-header">
            <span className="rack-title">近讲与耳廓声学</span>
            <span className="rack-sub">Pinna L1</span>
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>L1 耳廓分区塑形 (Pinna)</span>
              <span className="slider-val tabular">
                {Math.round(effects.pinnaZoneStrength * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={1}
              step={0.01}
              value={effects.pinnaZoneStrength}
              onChange={(e) =>
                onChangeEffects({ pinnaZoneStrength: parseFloat(e.target.value) })
              }
            />
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>入耳直耦深度 (In-Ear)</span>
              <span className="slider-val tabular">
                {Math.round(effects.inEarStrength * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={1}
              step={0.01}
              value={effects.inEarStrength}
              onChange={(e) =>
                onChangeEffects({ inEarStrength: parseFloat(e.target.value) })
              }
            />
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>贴耳低频温热增强</span>
              <span className="slider-val tabular">
                {Math.round(effects.proximityStrength * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={1}
              step={0.01}
              value={effects.proximityStrength}
              onChange={(e) =>
                onChangeEffects({ proximityStrength: parseFloat(e.target.value) })
              }
            />
          </div>

          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.42 }}>
            高度已由 3D 坐标实时决定：旋转至侧视或耳特写，直接上下拖即可贴耳刮擦耳轮、耳背、耳甲腔、耳屏、耳垂与耳道。
          </div>
        </section>

        {/* 真实房间声场 (RWTH Aachen AIR BRIR) */}
        <section className="rack-section">
          <div className="rack-header">
            <span className="rack-title">真实房间声场</span>
            <span className="rack-sub">Measured BRIR</span>
          </div>

          <div className="segmented-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
            {ROOM_PRESETS.map((rm) => (
              <button
                key={rm.id}
                type="button"
                className={`seg-btn ${effects.roomPreset === rm.id ? 'active' : ''}`}
                onClick={() => onChangeEffects({ roomPreset: rm.id })}
                title={rm.note}
              >
                {rm.label}
              </button>
            ))}
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>空间反射湿度 (Room Wet)</span>
              <span className="slider-val tabular">
                {Math.round(effects.roomMix * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={0.85}
              step={0.01}
              value={effects.roomMix}
              onChange={(e) =>
                onChangeEffects({ roomMix: parseFloat(e.target.value) })
              }
            />
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.42 }}>
            实测亚琛工大 AIR 人头麦脉冲响应（已剥离直达声尖峰），贴耳刮擦自动压干。
          </div>
        </section>

        {/* 双耳 Ping-Pong Delay */}
        <section className="rack-section">
          <div className="rack-header">
            <div>
              <div className="rack-title">双耳乒乓延迟</div>
              <div className="rack-sub">Ping-Pong Delay</div>
            </div>
            <button
              type="button"
              className={`btn btn-sm ${effects.delayEnabled ? 'btn-active' : ''}`}
              onClick={() => onChangeEffects({ delayEnabled: !effects.delayEnabled })}
            >
              {effects.delayEnabled ? '已开启' : '已旁通'}
            </button>
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>延迟时间 (Time)</span>
              <span className="slider-val tabular">{Math.round(effects.delayTimeMs)} ms</span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={80}
              max={650}
              step={5}
              value={effects.delayTimeMs}
              onChange={(e) =>
                onChangeEffects({ delayTimeMs: parseFloat(e.target.value) })
              }
            />
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>交叉反馈 (Feedback)</span>
              <span className="slider-val tabular">
                {Math.round(effects.delayFeedback * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={0.72}
              step={0.01}
              value={effects.delayFeedback}
              onChange={(e) =>
                onChangeEffects({ delayFeedback: parseFloat(e.target.value) })
              }
            />
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>湿声比例 (Mix)</span>
              <span className="slider-val tabular">
                {Math.round(effects.delayMix * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={0.75}
              step={0.01}
              value={effects.delayMix}
              onChange={(e) =>
                onChangeEffects({ delayMix: parseFloat(e.target.value) })
              }
            />
          </div>
        </section>

        {/* 捂耳耳压效应 */}
        <section className="rack-section">
          <div className="rack-header">
            <span className="rack-title">捂耳耳压效应</span>
            <span className="rack-sub">Ear Cupping</span>
          </div>
          <div className="segmented-grid">
            <button
              type="button"
              className={`btn ${effects.cupLeft ? 'btn-active' : ''}`}
              onClick={() => onChangeEffects({ cupLeft: !effects.cupLeft })}
            >
              {effects.cupLeft ? <EarOff size={14} /> : <Ear size={14} />}
              左耳 (Q)
            </button>
            <button
              type="button"
              className={`btn ${effects.cupRight ? 'btn-active' : ''}`}
              onClick={() => onChangeEffects({ cupRight: !effects.cupRight })}
            >
              {effects.cupRight ? <EarOff size={14} /> : <Ear size={14} />}
              右耳 (E)
            </button>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            独立对单侧声道施加 380Hz 低通闷响与 145Hz 腔体耳压峰，模拟手掌轻罩耳廓。
          </div>
        </section>

        {/* 底噪与环境铺底 */}
        <section className="rack-section">
          <div className="rack-header">
            <span className="rack-title">底噪与环境铺底</span>
            <span className="rack-sub">Ambience</span>
          </div>

          <div className="segmented-grid">
            {AMBIENCE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`seg-btn ${effects.ambienceType === opt.id ? 'active' : ''}`}
                onClick={() => onChangeEffects({ ambienceType: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="slider-row">
            <div className="slider-label-row">
              <span>铺底电平</span>
              <span className="slider-val tabular">
                {Math.round(effects.ambienceVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={0.85}
              step={0.01}
              value={effects.ambienceVolume}
              onChange={(e) =>
                onChangeEffects({ ambienceVolume: parseFloat(e.target.value) })
              }
            />
          </div>
        </section>

        {/* 主输出与护耳限幅 */}
        <section className="rack-section">
          <div className="rack-header">
            <span className="rack-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Volume2 size={14} color="var(--amber)" />
              主输出监听
            </span>
            <span className="rack-sub">Limiter -2dB</span>
          </div>
          <div className="slider-row">
            <div className="slider-label-row">
              <span>总音量 (Master)</span>
              <span className="slider-val tabular">
                {Math.round(effects.masterVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="asim-slider"
              min={0}
              max={1.2}
              step={0.01}
              value={effects.masterVolume}
              onChange={(e) =>
                onChangeEffects({ masterVolume: parseFloat(e.target.value) })
              }
            />
          </div>
        </section>
      </div>
    </aside>
  );
};
