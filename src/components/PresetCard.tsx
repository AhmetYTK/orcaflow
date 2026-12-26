import React from 'react';
import {
  CheckCircle2,
  Code2,
  Download,
  ExternalLink,
  Flame,
  Gauge,
  Send,
  Sparkles,
  Zap,
} from 'lucide-react';
import { PrintPresetRecommendation } from '../engine/aiAdvisor';
import { SLICERS, SlicerTarget } from '../engine/slicerProfiles';

interface Props {
  preset: PrintPresetRecommendation;
  slicerTarget: SlicerTarget;
  slicerReadyOnDisk: boolean;
  bridgeConnected: boolean;
  installing: boolean;
  exporting3mf: boolean;
  onOpenConfigured3MF: (preset: PrintPresetRecommendation) => void;
  onDownloadConfigured3MF: (preset: PrintPresetRecommendation) => void;
  onInstallToSlicer: (preset: PrintPresetRecommendation) => void;
  onDownloadJson: (preset: PrintPresetRecommendation) => void;
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} dk`;
  return `${h} sa ${m} dk`;
}

export const PresetCard: React.FC<Props> = ({
  preset,
  slicerTarget,
  slicerReadyOnDisk,
  bridgeConnected,
  installing,
  exporting3mf,
  onOpenConfigured3MF,
  onDownloadConfigured3MF,
  onInstallToSlicer,
  onDownloadJson,
}) => {
  const isFeatured = preset.mode === 'medium';
  const ModeIcon =
    preset.mode === 'slow' ? Sparkles : preset.mode === 'medium' ? Gauge : Flame;
  const slicerLabel = SLICERS[slicerTarget].label;
  const locativeLabel = slicerTarget === 'bambu' ? 'Bambu Studio’da' : 'OrcaSlicer’da';

  return (
    <article className={`preset-card ${isFeatured ? 'featured' : ''}`}>
      <div>
        <div className="preset-badge-row">
          <span className={`preset-badge ${preset.accentColor}`}>
            <ModeIcon size={13} aria-hidden="true" />
            {preset.badge}
          </span>
          {preset.timeSavedPercent > 0 && (
            <span className="apple-pill online" style={{ fontSize: 11.5, padding: '3px 9px' }}>
              <Zap size={11} aria-hidden="true" />-%{preset.timeSavedPercent} Süre
            </span>
          )}
        </div>
        <h3 style={{ margin: '10px 0 4px', fontSize: 20, fontWeight: 700, letterSpacing: '-0.025em' }}>
          {preset.title}
        </h3>
        <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)' }}>
          {preset.subtitle}
        </p>
      </div>

      <div className="preset-time-row">
        <div>
          <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', textTransform: 'uppercase', fontWeight: 650 }}>
            Tahmini Süre
          </div>
          <div className="preset-time-main">{formatDuration(preset.estimatedMinutes)}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', textTransform: 'uppercase', fontWeight: 650 }}>
            Filament
          </div>
          <div className="preset-weight">~{preset.estimatedWeightGrams} g</div>
        </div>
      </div>

      {/* Hotend Volumetric Flow Utilization Gauge */}
      <div className="flow-gauge">
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
          <span style={{ color: 'var(--text-secondary)' }}>Hotend Akış Kullanımı</span>
          <strong>
            {preset.keyMetrics.maxVolumetricFlowUsed} / {preset.keyMetrics.maxVolumetricFlowLimit} mm³/s (
            %{preset.keyMetrics.flowUtilizationPercent})
          </strong>
        </div>
        <div className="score-track" style={{ background: 'var(--bg-surface)' }}>
          <div
            className={`score-fill ${preset.accentColor}`}
            style={{ width: `${Math.min(100, preset.keyMetrics.flowUtilizationPercent)}%` }}
          />
        </div>
      </div>

      <div className="score-bars">
        <div className="score-row">
          <span style={{ color: 'var(--text-secondary)' }}>Kalite</span>
          <div className="score-track">
            <div className={`score-fill ${preset.accentColor}`} style={{ width: `${preset.qualityScore}%` }} />
          </div>
          <strong style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{preset.qualityScore}</strong>
        </div>
        <div className="score-row">
          <span style={{ color: 'var(--text-secondary)' }}>Hız</span>
          <div className="score-track">
            <div className={`score-fill ${preset.accentColor}`} style={{ width: `${preset.speedScore}%` }} />
          </div>
          <strong style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{preset.speedScore}</strong>
        </div>
        <div className="score-row">
          <span style={{ color: 'var(--text-secondary)' }}>Dayanım</span>
          <div className="score-track">
            <div className={`score-fill ${preset.accentColor}`} style={{ width: `${preset.strengthScore}%` }} />
          </div>
          <strong style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{preset.strengthScore}</strong>
        </div>
      </div>

      <div className="param-list">
        <div className="param-item">
          <span className="param-key">Katman / Duvar</span>
          <span className="param-val">
            {preset.keyMetrics.layerHeight} mm · {preset.keyMetrics.wallGenerator}
          </span>
        </div>
        <div className="param-item">
          <span className="param-key">Dış / İç Hız</span>
          <span className="param-val">
            {preset.keyMetrics.outerWallSpeed} / {preset.keyMetrics.innerWallSpeed} mm/s
          </span>
        </div>
        <div className="param-item">
          <span className="param-key">İvme (Genel / Dış)</span>
          <span className="param-val">
            {preset.keyMetrics.defaultAccel} / {preset.keyMetrics.outerWallAccel}
          </span>
        </div>
        <div className="param-item">
          <span className="param-key">Dolgu & Duvar</span>
          <span className="param-val">
            %{preset.keyMetrics.infillDensity} {preset.keyMetrics.infillPattern} · {preset.keyMetrics.wallLoops}W
          </span>
        </div>
        <div className="param-item">
          <span className="param-key">Destek (Support)</span>
          <span className="param-val">{preset.keyMetrics.supportType}</span>
        </div>
        <div className="param-item">
          <span className="param-key">Tabla Yapışma</span>
          <span className="param-val">{preset.keyMetrics.brimType}</span>
        </div>
      </div>

      <div>
        <div className="section-label">Yerel AI Karar Özeti</div>
        <ul className="ai-reasons">
          {preset.aiReasons.map((reason, idx) => (
            <li key={idx}>
              <CheckCircle2
                size={14}
                style={{ flexShrink: 0, marginTop: 2, color: 'var(--apple-blue)' }}
                aria-hidden="true"
              />
              <span>{reason}</span>
            </li>
          ))}
        </ul>
      </div>

      <details className="json-details">
        <summary>
          <Code2 size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} aria-hidden="true" />
          {slicerLabel} JSON Parametrelerini İncele
        </summary>
        <pre className="json-preview">{JSON.stringify(preset.orcaJson, null, 2)}</pre>
      </details>

      <div className="preset-actions">
        {/* Primary Zero-Restart Action: Embed AI settings into .3MF & open directly! */}
        <button
          type="button"
          className={`apple-btn ${isFeatured ? 'apple-btn-primary' : slicerTarget === 'bambu' ? 'apple-btn-success' : 'apple-btn-accent'}`}
          disabled={exporting3mf || installing}
          onClick={() => (bridgeConnected ? onOpenConfigured3MF(preset) : onDownloadConfigured3MF(preset))}
          title="Dilimleyiciyi kapatıp açmadan tüm AI ayarlarını doğrudan .3MF projesine gömer"
        >
          {bridgeConnected ? <ExternalLink size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
          <span>
            {exporting3mf
              ? 'Ayarlı .3MF Hazırlanıyor...'
              : bridgeConnected
              ? `${locativeLabel} Ayarlı Aç (.3mf)`
              : `Ayarlı .3MF İndir`}
          </span>
        </button>

        {/* Secondary Compact Row: Download .3MF + Save/Download Profile .json */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <button
            type="button"
            className="apple-btn apple-btn-secondary apple-btn-sm"
            disabled={exporting3mf}
            onClick={() => onDownloadConfigured3MF(preset)}
            title="Ayarları içine gömülü .3MF dosyasını indir — açık dilimleyiciye sürükleyip bırakın"
          >
            <Download size={13} aria-hidden="true" />
            <span>.3MF İndir</span>
          </button>

          <button
            type="button"
            className="apple-btn apple-btn-secondary apple-btn-sm"
            disabled={installing}
            onClick={() => (slicerReadyOnDisk ? onInstallToSlicer(preset) : onDownloadJson(preset))}
            title={
              slicerReadyOnDisk
                ? `Kalıcı kullanıcı profili olarak ${slicerLabel} klasörüne ekle`
                : `${slicerLabel} profilini .json olarak indir`
            }
          >
            <Send size={13} aria-hidden="true" />
            <span>{installing ? 'Yazılıyor...' : slicerReadyOnDisk ? 'Profile Ekle' : '.JSON İndir'}</span>
          </button>
        </div>
      </div>
    </article>
  );
};
