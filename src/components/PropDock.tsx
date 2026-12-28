import React, { useRef, useState } from 'react';
import {
  Activity,
  Brush,
  Cat,
  Droplet,
  Droplets,
  Feather,
  Hand,
  Hammer,
  HeartHandshake,
  Keyboard,
  Music2,
  Scissors,
  Snowflake,
  Sparkles,
  Upload,
  Waves,
  Wind,
} from 'lucide-react';
import { CATEGORY_LABELS, PropCategory, PropDefinition } from '../audio/propCatalog';

interface PropDockProps {
  propsList: PropDefinition[];
  selectedPropId: string;
  onSelectProp: (propId: string) => void;
  onImportCustomAudio: (file: File, mode: 'continuous_friction' | 'distance_tap') => Promise<void>;
}

const ORDER: PropCategory[] = ['brush', 'scrape', 'liquid', 'impulse', 'custom'];

function renderPropIcon(icon: PropDefinition['icon']) {
  const size = 15;
  const stroke = 1.75;
  switch (icon) {
    case 'brush':
      return <Brush size={size} strokeWidth={stroke} />;
    case 'feather':
      return <Feather size={size} strokeWidth={stroke} />;
    case 'massage':
      return <HeartHandshake size={size} strokeWidth={stroke} />;
    case 'earpick':
      return <Hand size={size} strokeWidth={stroke} />;
    case 'swab':
      return <Sparkles size={size} strokeWidth={stroke} />;
    case 'velcro':
      return <Activity size={size} strokeWidth={stroke} />;
    case 'wood':
      return <Hammer size={size} strokeWidth={stroke} />;
    case 'keyboard':
      return <Keyboard size={size} strokeWidth={stroke} />;
    case 'fizz':
      return <Sparkles size={size} strokeWidth={stroke} />;
    case 'aloe':
      return <Droplets size={size} strokeWidth={stroke} />;
    case 'oil':
      return <Droplet size={size} strokeWidth={stroke} />;
    case 'foam':
      return <Waves size={size} strokeWidth={stroke} />;
    case 'scissors':
      return <Scissors size={size} strokeWidth={stroke} />;
    case 'ice':
      return <Snowflake size={size} strokeWidth={stroke} />;
    case 'fork':
      return <Music2 size={size} strokeWidth={stroke} />;
    case 'breath':
      return <Wind size={size} strokeWidth={stroke} />;
    case 'cat':
      return <Cat size={size} strokeWidth={stroke} />;
    default:
      return <Waves size={size} strokeWidth={stroke} />;
  }
}

export const PropDock: React.FC<PropDockProps> = ({
  propsList,
  selectedPropId,
  onSelectProp,
  onImportCustomAudio,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importMode, setImportMode] = useState<'continuous_friction' | 'distance_tap'>('continuous_friction');
  const [activeFilter, setActiveFilter] = useState<'all' | PropCategory>('all');
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importNote, setImportNote] = useState<string | null>(null);

  const hasCustom = propsList.some((p) => p.category === 'custom');
  const visibleCats = activeFilter === 'all' ? ORDER : [activeFilter];

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    setImporting(true);
    setImportNote(null);
    try {
      await onImportCustomAudio(file, importMode);
      setImportNote(`已挂载：${file.name}`);
    } catch {
      setImportNote('解码失败，请确认音频格式');
    } finally {
      setImporting(false);
    }
  };

  return (
    <aside className="side-panel">
      <div className="panel-header">
        <span className="panel-title">虚拟道具坞 · Props</span>
        <span className="tabular" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {propsList.length} 款
        </span>
      </div>

      {/* 分类筛选胶囊栏 */}
      <div className="prop-filter-bar" role="tablist" aria-label="道具分类筛选">
        <button
          type="button"
          className={`filter-chip ${activeFilter === 'all' ? 'active' : ''}`}
          onClick={() => setActiveFilter('all')}
        >
          全部 ({propsList.length})
        </button>
        {(['brush', 'scrape', 'liquid', 'impulse'] as PropCategory[]).map((cat) => (
          <button
            key={cat}
            type="button"
            className={`filter-chip ${activeFilter === cat ? 'active' : ''}`}
            onClick={() => setActiveFilter(cat)}
          >
            {CATEGORY_LABELS[cat]}
          </button>
        ))}
        {hasCustom && (
          <button
            type="button"
            className={`filter-chip ${activeFilter === 'custom' ? 'active' : ''}`}
            onClick={() => setActiveFilter('custom')}
          >
            {CATEGORY_LABELS.custom}
          </button>
        )}
      </div>

      <div className="panel-scroll">
        {visibleCats.map((cat) => {
          const items = propsList.filter((p) => p.category === cat);
          if (items.length === 0) return null;
          return (
            <section key={cat}>
              <div className="prop-group-label">{CATEGORY_LABELS[cat]}</div>
              <div className="prop-list">
                {items.map((prop) => {
                  const selected = prop.id === selectedPropId;
                  return (
                    <button
                      key={prop.id}
                      type="button"
                      className={`prop-card ${selected ? 'selected' : ''}`}
                      onClick={() => onSelectProp(prop.id)}
                      style={{ '--prop-accent': prop.color } as React.CSSProperties}
                    >
                      <div className="prop-icon-box">{renderPropIcon(prop.icon)}</div>
                      <div style={{ minWidth: 0 }}>
                        <div className="prop-name-row">
                          <span className="prop-name">{prop.name}</span>
                          {prop.badge ? (
                            <span
                              className={`prop-badge ${
                                prop.badge.includes('ASMR') ? 'asmr' : ''
                              }`}
                            >
                              {prop.badge}
                            </span>
                          ) : (
                            <span className="prop-en">{prop.enName}</span>
                          )}
                        </div>
                        <div className="prop-desc">{prop.description}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}

        <section
          className={`custom-dropzone ${dragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void handleFiles(e.dataTransfer.files);
          }}
        >
          <div className="dropzone-title">
            <Upload size={14} color="var(--amber)" />
            <span>导入自定义音源</span>
          </div>
          <div className="dropzone-hint">
            拖入本地 WAV / FLAC / OGG / MP3，可无缝挂载后续 AI 生成或录播切片素材。
          </div>
          <div className="segmented-grid">
            <button
              type="button"
              className={`seg-btn ${importMode === 'continuous_friction' ? 'active' : ''}`}
              onClick={() => setImportMode('continuous_friction')}
            >
              连续摩擦循环
            </button>
            <button
              type="button"
              className={`seg-btn ${importMode === 'distance_tap' ? 'active' : ''}`}
              onClick={() => setImportMode('distance_tap')}
            >
              瞬态点击切片
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.wav,.flac,.ogg,.mp3"
            style={{ display: 'none' }}
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
          >
            {importing ? '正在解码...' : '选择音频文件'}
          </button>
          {importNote && (
            <div style={{ fontSize: 11, color: 'var(--sage)' }}>{importNote}</div>
          )}
        </section>
      </div>
    </aside>
  );
};
