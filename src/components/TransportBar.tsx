import React from 'react';
import {
  Circle,
  Download,
  Pause,
  Play,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { MAX_LOOPER_LAYERS, MotionLoopLayer } from '../looper/MotionLooper';
import { WavEncodeResult, formatBytes, formatDuration } from '../audio/wavEncoder';

interface TransportBarProps {
  meterL: number;
  meterR: number;
  layers: MotionLoopLayer[];
  loopArmState: 'idle' | 'armed' | 'recording';
  isRecordingWav: boolean;
  recDurationSec: number;
  recByteEst: number;
  lastWav: WavEncodeResult | null;
  lastWavName: string;
  muted: boolean;
  onToggleArmLoop: () => void;
  onLoadDemoPreset: () => void;
  onToggleLayerPlay: (id: string) => void;
  onDeleteLayer: (id: string) => void;
  onToggleWavRecord: () => void;
  onToggleMute: () => void;
}

export const TransportBar: React.FC<TransportBarProps> = ({
  meterL,
  meterR,
  layers,
  loopArmState,
  isRecordingWav,
  recDurationSec,
  recByteEst,
  lastWav,
  lastWavName,
  muted,
  onToggleArmLoop,
  onLoadDemoPreset,
  onToggleLayerPlay,
  onDeleteLayer,
  onToggleWavRecord,
  onToggleMute,
}) => {
  const dbText = (rms: number) => {
    if (rms < 0.005) return '-∞';
    const db = Math.max(-60, 20 * Math.log10(rms));
    return `${db.toFixed(0)}dB`;
  };

  return (
    <footer className="transport-bar">
      {/* 双耳 L/R 实时电平表 */}
      <div className="meter-block">
        <div className="meter-row">
          <span className="tabular">L</span>
          <div className="meter-track">
            <div className="meter-fill" style={{ width: `${Math.min(100, meterL * 100)}%` }} />
          </div>
          <span className="tabular" style={{ textAlign: 'right' }}>{dbText(meterL)}</span>
        </div>
        <div className="meter-row">
          <span className="tabular">R</span>
          <div className="meter-track">
            <div className="meter-fill" style={{ width: `${Math.min(100, meterR * 100)}%` }} />
          </div>
          <span className="tabular" style={{ textAlign: 'right' }}>{dbText(meterR)}</span>
        </div>
      </div>

      {/* Motion Looper 多轨管理 */}
      <div className="looper-strip">
        <button
          type="button"
          className={`btn ${
            loopArmState === 'recording'
              ? 'btn-danger-active'
              : loopArmState === 'armed'
              ? 'btn-active'
              : ''
          }`}
          disabled={loopArmState === 'idle' && layers.length >= MAX_LOOPER_LAYERS}
          onClick={onToggleArmLoop}
          title="快捷键 Space：录制当前道具轨迹并自动循环"
        >
          <Circle
            size={12}
            fill={loopArmState === 'recording' ? 'currentColor' : 'none'}
          />
          {loopArmState === 'recording'
            ? '结束成环 (Space)'
            : loopArmState === 'armed'
            ? '落笔开始录制...'
            : `录轨迹 (${layers.length}/${MAX_LOOPER_LAYERS})`}
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onLoadDemoPreset}
          title="轮换体验 3 套双耳实录配方：日式耳搔馆 / 深夜头疗 SPA / 呼噜伴眠屋"
        >
          <Sparkles size={13} color="var(--amber)" />
          演示预设
        </button>

        {layers.map((layer) => (
          <div key={layer.id} className="looper-pill">
            <span className="looper-swatch" style={{ background: layer.color }} />
            <span style={{ color: 'var(--text-primary)' }}>{layer.propName}</span>
            <span className="tabular" style={{ color: 'var(--text-muted)', fontSize: 10 }}>
              {(layer.durationMs / 1000).toFixed(1)}s
            </span>
            <button
              type="button"
              className="looper-mini-btn"
              onClick={() => onToggleLayerPlay(layer.id)}
              title={layer.playing ? '暂停此轨迹' : '播放此轨迹'}
            >
              {layer.playing ? <Pause size={12} /> : <Play size={12} />}
            </button>
            <button
              type="button"
              className="looper-mini-btn"
              onClick={() => onDeleteLayer(layer.id)}
              title="删除此轨迹"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>

      {/* 无损 WAV 内录与一键静音 */}
      <div className="recorder-group">
        {lastWav && !isRecordingWav && (
          <div className="wav-drawer">
            <span className="tabular" style={{ color: 'var(--sage)' }}>
              {formatDuration(lastWav.durationSec)} · 24bit
            </span>
            <audio
              controls
              src={lastWav.url}
              style={{ height: 24, width: 128 }}
              preload="metadata"
            />
            <a
              className="btn btn-sm btn-active"
              href={lastWav.url}
              download={lastWavName}
              style={{ textDecoration: 'none' }}
            >
              <Download size={12} />
              导出 WAV
            </a>
          </div>
        )}

        <button
          type="button"
          className={`btn ${isRecordingWav ? 'btn-danger-active' : 'btn-primary'}`}
          onClick={onToggleWavRecord}
        >
          {isRecordingWav ? (
            <>
              <Square size={11} fill="currentColor" />
              <span className="tabular">
                停止 {formatDuration(recDurationSec)} · {formatBytes(recByteEst)}
              </span>
            </>
          ) : (
            <>
              <Circle size={11} fill="currentColor" />
              无损 WAV 内录
            </>
          )}
        </button>

        <button
          type="button"
          className={`btn ${muted ? 'btn-danger-active' : ''}`}
          onClick={onToggleMute}
          title="一键静音保护"
        >
          {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
      </div>
    </footer>
  );
};
