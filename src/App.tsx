import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Brain,
  CheckCircle2,
  Cpu,
  FileBox,
  FolderOpen,
  Layers,
  Moon,
  Printer,
  RotateCcw,
  Send,
  Sliders,
  Sparkles,
  Sun,
  Upload,
} from 'lucide-react';
import { FILAMENTS, FilamentSpec, PRINTERS, PrinterSpec } from './data/printers';
import {
  createDemoModel,
  MeshAnalysis,
  parseModelArrayBuffer,
  parseModelFile,
} from './engine/meshAnalyzer';
import { generateRecommendations, PrintPresetRecommendation } from './engine/aiAdvisor';
import {
  applyPrintFeedback,
  FEEDBACK_OPTIONS,
  loadCalibration,
  PrinterCalibrationWeights,
  PrintFeedbackType,
  resetCalibration,
} from './engine/calibrationMemory';
import { PrinterOnboarding } from './components/PrinterOnboarding';
import { ModelViewer3D, ViewerVisualMode } from './components/ModelViewer3D';
import { PresetCard } from './components/PresetCard';
import { ZeroApiArchitectureModal } from './components/ZeroApiArchitectureModal';
import { CustomPrinterModal } from './components/CustomPrinterModal';
import { LocalAiCopilot } from './components/LocalAiCopilot';

interface RecentProject {
  id: string;
  name: string;
  sizeKb: number;
  modifiedAt: number;
}

interface OrcaStatus {
  connected: boolean;
  orcaDirDetected: boolean;
  orcaVersion?: string | null;
  detectedMachine?: string | null;
  processDir?: string;
  executablePath?: string | null;
  recentProjects?: RecentProject[];
}

interface ToastState {
  type: 'success' | 'error';
  title: string;
  detail: string;
}

const STORAGE_PRINTER_KEY = 'orcasense_selected_printer_id';
const STORAGE_CUSTOM_PRINTERS_KEY = 'orcasense_custom_printers_v1';

export const App: React.FC = () => {
  const [customPrinters, setCustomPrinters] = useState<PrinterSpec[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_CUSTOM_PRINTERS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const allPrinters = useMemo(() => [...PRINTERS, ...customPrinters], [customPrinters]);

  const [selectedPrinter, setSelectedPrinter] = useState<PrinterSpec | null>(() => {
    const saved = localStorage.getItem(STORAGE_PRINTER_KEY);
    if (!saved) return null;
    return allPrinters.find((p) => p.id === saved) || null;
  });

  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => !localStorage.getItem(STORAGE_PRINTER_KEY));
  const [filament, setFilament] = useState<FilamentSpec>(FILAMENTS[1]); // Hyper PLA default
  const [nozzle, setNozzle] = useState<number>(0.4);
  const [analysis, setAnalysis] = useState<MeshAnalysis | null>(null);
  const [activeRecentId, setActiveRecentId] = useState<string | null>(null);
  const [visualMode, setVisualMode] = useState<ViewerVisualMode>('overhang');
  const [slicePercent, setSlicePercent] = useState<number>(100);
  const [cameraPreset, setCameraPreset] = useState<'iso' | 'front' | 'top'>('iso');
  const [cameraTrigger, setCameraTrigger] = useState<number>(0);

  const [dragging, setDragging] = useState<boolean>(false);
  const [loadingModel, setLoadingModel] = useState<boolean>(false);
  const [installingMode, setInstallingMode] = useState<string | null>(null);
  const [orcaStatus, setOrcaStatus] = useState<OrcaStatus>({ connected: false, orcaDirDetected: false });
  const [liveUpdateBanner, setLiveUpdateBanner] = useState<{ id: string; name: string } | null>(null);
  const [ollamaInfo, setOllamaInfo] = useState<{ available: boolean; models: string[] }>({
    available: false,
    models: [],
  });
  const [toast, setToast] = useState<ToastState | null>(null);
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system');
  const [archModalOpen, setArchModalOpen] = useState<boolean>(false);
  const [customModalOpen, setCustomModalOpen] = useState<boolean>(false);
  const [calibration, setCalibration] = useState<PrinterCalibrationWeights>(() =>
    loadCalibration(localStorage.getItem(STORAGE_PRINTER_KEY) || 'creality-ender3-v3-ke')
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((next: ToastState) => {
    setToast(next);
    window.setTimeout(() => {
      setToast((prev) => (prev === next ? null : prev));
    }, 5500);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (selectedPrinter) {
      setCalibration(loadCalibration(selectedPrinter.id));
    }
  }, [selectedPrinter]);

  // Fetch OrcaSlicer bridge status & optional local Ollama status
  const refreshOrcaStatus = useCallback(() => {
    fetch('/api/orca/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setOrcaStatus(data);
      })
      .catch(() => setOrcaStatus({ connected: false, orcaDirDetected: false }));
  }, []);

  useEffect(() => {
    refreshOrcaStatus();
    fetch('/api/ai/ollama-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setOllamaInfo(data);
      })
      .catch(() => {});
  }, [refreshOrcaStatus]);

  // Live SSE Watcher for OrcaSlicer project updates!
  useEffect(() => {
    if (!orcaStatus.connected) return;
    const es = new EventSource('/api/orca/watch-events');
    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'orca_project_updated' && msg.project) {
          setLiveUpdateBanner({ id: msg.project.id, name: msg.project.name });
          refreshOrcaStatus();
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [orcaStatus.connected, refreshOrcaStatus]);

  const handleSelectPrinter = (printer: PrinterSpec) => {
    setSelectedPrinter(printer);
    localStorage.setItem(STORAGE_PRINTER_KEY, printer.id);
    setShowOnboarding(false);
    if (analysis) {
      setAnalysis({
        ...analysis,
        fitsOnBed:
          analysis.dimensions.x <= printer.buildVolume.x &&
          analysis.dimensions.y <= printer.buildVolume.y &&
          analysis.dimensions.z <= printer.buildVolume.z,
      });
    }
  };

  const handleAddCustomPrinter = (printer: PrinterSpec) => {
    const next = [...customPrinters, printer];
    setCustomPrinters(next);
    localStorage.setItem(STORAGE_CUSTOM_PRINTERS_KEY, JSON.stringify(next));
    handleSelectPrinter(printer);
    showToast({
      type: 'success',
      title: 'Özel Yazıcı Eklendi',
      detail: `${printer.brand} ${printer.model} profili kaydedildi ve aktif edildi.`,
    });
  };

  const handleFile = useCallback(
    async (file: File) => {
      if (!selectedPrinter) return;
      setLoadingModel(true);
      setActiveRecentId(null);
      try {
        const result = await parseModelFile(file, selectedPrinter.buildVolume);
        setAnalysis(result);
        setSlicePercent(100);
        showToast({
          type: 'success',
          title: `${result.fileFormat} Model Analiz Edildi`,
          detail: `${result.fileName} (${result.triangleCount.toLocaleString('tr-TR')} üçgen) ${result.analysisTimeMs} ms içinde incelendi.`,
        });
      } catch (err) {
        showToast({
          type: 'error',
          title: 'Model Yüklenemedi',
          detail: err instanceof Error ? err.message : 'Dosya okunurken hata oluştu.',
        });
      } finally {
        setLoadingModel(false);
      }
    },
    [selectedPrinter, showToast]
  );

  const handleLoadRecentOrcaProject = async (proj: { id: string; name: string }) => {
    if (!selectedPrinter) return;
    setLoadingModel(true);
    setActiveRecentId(proj.id);
    setLiveUpdateBanner(null);
    try {
      const resp = await fetch(`/api/orca/recent-file/${encodeURIComponent(proj.id)}`);
      if (!resp.ok) throw new Error('OrcaSlicer proje dosyası okunamadı.');
      const buffer = await resp.arrayBuffer();
      const result = await parseModelArrayBuffer(buffer, proj.name, selectedPrinter.buildVolume);
      setAnalysis(result);
      setSlicePercent(100);
      showToast({
        type: 'success',
        title: 'OrcaSlicer Projesi Yüklendi',
        detail: `${proj.name} doğrudan OrcaSlicer geçmişinizden alındı ve 3 profil hesaplandı.`,
      });
    } catch (err) {
      showToast({
        type: 'error',
        title: 'Proje Yüklenemedi',
        detail: err instanceof Error ? err.message : 'Dosya okuma hatası.',
      });
    } finally {
      setLoadingModel(false);
    }
  };

  const handleLoadDemo = (type: 'sculpture' | 'mechanical' | 'bridge') => {
    if (!selectedPrinter) return;
    setActiveRecentId(null);
    const demo = createDemoModel(type, selectedPrinter.buildVolume);
    setAnalysis(demo);
    setSlicePercent(100);
    showToast({
      type: 'success',
      title: 'Örnek 3D Model Hazır',
      detail: `${demo.fileName} analiz edildi (${demo.analysisTimeMs} ms) — 3 AI profili oluşturuldu.`,
    });
  };

  const advisorBundle = useMemo(() => {
    if (!selectedPrinter || !analysis) return null;
    return generateRecommendations(selectedPrinter, filament, analysis, nozzle, calibration);
  }, [selectedPrinter, filament, analysis, nozzle, calibration]);

  const handleDownloadJson = (preset: PrintPresetRecommendation) => {
    const blob = new Blob([JSON.stringify(preset.orcaJson, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${preset.orcaProfileName}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast({
      type: 'success',
      title: 'Profil İndirildi',
      detail: `${preset.orcaProfileName}.json indirildi.`,
    });
  };

  const handleInstallToOrca = async (preset: PrintPresetRecommendation) => {
    if (!orcaStatus.connected) {
      handleDownloadJson(preset);
      return;
    }
    setInstallingMode(preset.mode);
    try {
      const resp = await fetch('/api/orca/install-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profileName: preset.orcaProfileName,
          profileJson: preset.orcaJson,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Kayıt başarısız.');
      showToast({
        type: 'success',
        title: 'OrcaSlicer Profili Eklendi',
        detail: `"${data.profileName}" doğrudan OrcaSlicer kullanıcı profillerinize kaydedildi.`,
      });
    } catch (err) {
      showToast({
        type: 'error',
        title: 'OrcaSlicer Köprü Hatası',
        detail: err instanceof Error ? err.message : 'Profil yazılamadı.',
      });
    } finally {
      setInstallingMode(null);
    }
  };

  const handleInstallAllThree = async () => {
    if (!advisorBundle || !orcaStatus.connected) return;
    setInstallingMode('all');
    try {
      const resp = await fetch('/api/orca/install-bundle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profiles: advisorBundle.presets.map((p) => ({
            profileName: p.orcaProfileName,
            profileJson: p.orcaJson,
          })),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Toplu kayıt başarısız.');
      showToast({
        type: 'success',
        title: '3 Profil Birden OrcaSlicer’a Eklendi',
        detail: `Yavaş, Orta ve Hızlı profillerinin tamamı OrcaSlicer kullanıcı klasörüne yazıldı.`,
      });
    } catch (err) {
      showToast({
        type: 'error',
        title: 'Toplu Kayıt Hatası',
        detail: err instanceof Error ? err.message : 'Yazılamadı.',
      });
    } finally {
      setInstallingMode(null);
    }
  };

  const handleFeedback = (type: PrintFeedbackType) => {
    if (!selectedPrinter) return;
    const updated = applyPrintFeedback(calibration, type);
    setCalibration(updated);
    showToast({
      type: 'success',
      title: 'Yerel AI Kalibrasyonu Güncellendi',
      detail: `${selectedPrinter.model} için öğrenildi: ${updated.lastFeedbackLabel}`,
    });
  };

  const handleResetCalibration = () => {
    if (!selectedPrinter) return;
    setCalibration(resetCalibration(selectedPrinter.id));
    showToast({
      type: 'success',
      title: 'Kalibrasyon Sıfırlandı',
      detail: `${selectedPrinter.model} fabrika fizik ağırlıklarına döndürüldü.`,
    });
  };

  const handleOpenOrcaFolder = async () => {
    await fetch('/api/orca/open-folder', { method: 'POST' }).catch(() => {});
  };

  const cycleTheme = () => {
    const prefersDark =
      typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    setTheme((prev) => {
      if (prev === 'system') return prefersDark ? 'light' : 'dark';
      return prev === 'dark' ? 'light' : 'dark';
    });
  };

  const categoryLabels: Record<string, string> = {
    figurine: 'Detaylı / Figür',
    mechanical: 'Mekanik / Fonksiyonel',
    architectural: 'Dikey / Mimari',
    general: 'Genel Amaçlı',
  };

  const currentSliceMm = analysis ? ((slicePercent / 100) * analysis.dimensions.z).toFixed(1) : '0';
  const currentSliceLayer =
    analysis && advisorBundle
      ? Math.max(1, Math.round(((slicePercent / 100) * analysis.dimensions.z) / advisorBundle.presets[1].keyMetrics.layerHeight))
      : 1;

  return (
    <div>
      {/* Sticky Frosted Apple Top Bar */}
      <header className="apple-nav">
        <div className="apple-nav-inner">
          <div className="brand-mark">
            <div className="brand-icon" aria-hidden="true">
              <Layers size={18} />
            </div>
            <div>
              <div className="brand-title">OrcaFlow</div>
              <span className="brand-sub">Yerel 3D Baskı Yapay Zekası · 0 ₺ API</span>
            </div>
          </div>

          <div className="nav-actions">
            {selectedPrinter && !showOnboarding && (
              <button
                type="button"
                className="apple-btn apple-btn-secondary apple-btn-sm"
                onClick={() => setShowOnboarding(true)}
                title="Yazıcıyı Değiştir"
              >
                <Printer size={14} aria-hidden="true" />
                <span>
                  {selectedPrinter.brand} {selectedPrinter.model}
                </span>
              </button>
            )}

            <button
              type="button"
              className="apple-btn apple-btn-secondary apple-btn-sm"
              onClick={() => setArchModalOpen(true)}
            >
              <Brain size={14} style={{ color: 'var(--apple-purple)' }} aria-hidden="true" />
              <span>API’sız AI Mimarisi</span>
            </button>

            <span
              className={`apple-pill ${orcaStatus.orcaDirDetected ? 'online' : 'offline'}`}
              title={orcaStatus.processDir || 'Yerel OrcaSlicer köprü durumu'}
            >
              {orcaStatus.orcaDirDetected ? (
                <>
                  <span className="pulse-dot" aria-hidden="true" />
                  <span>{orcaStatus.orcaVersion ? `${orcaStatus.orcaVersion} Bağlı` : 'OrcaSlicer Bağlı'}</span>
                </>
              ) : (
                <>
                  <Cpu size={13} aria-hidden="true" />
                  <span>Çevrimdışı Mod</span>
                </>
              )}
            </span>

            {orcaStatus.orcaDirDetected && (
              <button
                type="button"
                className="apple-btn apple-btn-ghost apple-btn-sm"
                onClick={handleOpenOrcaFolder}
                title="OrcaSlicer Profil Klasörünü Aç"
              >
                <FolderOpen size={15} aria-hidden="true" />
                <span>Profiller</span>
              </button>
            )}

            <button
              type="button"
              className="apple-btn apple-btn-ghost apple-btn-sm"
              onClick={cycleTheme}
              aria-label="Tema Değiştir"
              title={`Tema: ${theme === 'system' ? 'Sistem' : theme === 'dark' ? 'Koyu' : 'Açık'}`}
            >
              {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
          </div>
        </div>
      </header>

      {showOnboarding || !selectedPrinter ? (
        <PrinterOnboarding
          printers={allPrinters}
          initialPrinterId={selectedPrinter?.id}
          detectedMachineName={orcaStatus.detectedMachine}
          onSelectPrinter={handleSelectPrinter}
          onOpenCustomModal={() => setCustomModalOpen(true)}
        />
      ) : (
        <main className="page-container">
          <input
            ref={fileInputRef}
            type="file"
            accept=".stl,.obj,.3mf"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFile(file);
              e.target.value = '';
            }}
          />

          {/* Live OrcaSlicer Watcher Banner */}
          {liveUpdateBanner && (
            <div className="live-watch-banner" role="status">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Sparkles size={18} style={{ color: 'var(--apple-blue)' }} aria-hidden="true" />
                <span>
                  <strong>OrcaSlicer’da yeni proje algılandı:</strong> {liveUpdateBanner.name}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="apple-btn apple-btn-primary apple-btn-sm"
                  onClick={() => handleLoadRecentOrcaProject(liveUpdateBanner)}
                >
                  Hemen Analiz Et
                </button>
                <button
                  type="button"
                  className="apple-btn apple-btn-ghost apple-btn-sm"
                  onClick={() => setLiveUpdateBanner(null)}
                >
                  Kapat
                </button>
              </div>
            </div>
          )}

          {/* Real OrcaSlicer Recent .3MF Projects Quick-Import Strip */}
          {orcaStatus.recentProjects && orcaStatus.recentProjects.length > 0 && (
            <section className="apple-card orca-recent-strip" aria-label="OrcaSlicer son projeleri">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
                <FileBox size={16} style={{ color: 'var(--apple-blue)' }} aria-hidden="true" />
                <span style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--text-secondary)' }}>
                  OrcaSlicer Son Projeler:
                </span>
              </div>
              {orcaStatus.recentProjects.map((proj) => (
                <button
                  key={proj.id}
                  type="button"
                  className={`recent-chip ${activeRecentId === proj.id ? 'active' : ''}`}
                  onClick={() => handleLoadRecentOrcaProject(proj)}
                  title={`${proj.name} (${proj.sizeKb} KB) — Tek tıkla 3D analiz et`}
                >
                  <span>{proj.name}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{proj.sizeKb} KB</span>
                </button>
              ))}
            </section>
          )}

          {/* Top Grid: 3D Studio Viewport + Geometry & Neural Inspector */}
          <section className="workspace-top">
            <div className="apple-card viewer-card">
              <div className="viewer-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Box size={17} style={{ color: 'var(--apple-blue)' }} aria-hidden="true" />
                  <div>
                    <div style={{ fontWeight: 650, fontSize: 15 }}>
                      {analysis ? analysis.fileName : '3D Model Yükle (.3MF / .STL / .OBJ)'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      {selectedPrinter.model} Tabla ({selectedPrinter.buildVolume.x}×{selectedPrinter.buildVolume.y}×
                      {selectedPrinter.buildVolume.z} mm)
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {analysis && (
                    <div className="segmented-control" style={{ width: 'auto', display: 'flex' }}>
                      {(
                        [
                          ['overhang', 'Sarkma'],
                          ['studio', 'Stüdyo'],
                          ['wireframe', 'Kafes'],
                        ] as [ViewerVisualMode, string][]
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          className={`segmented-btn ${visualMode === mode ? 'active' : ''}`}
                          onClick={() => setVisualMode(mode)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    className="apple-btn apple-btn-secondary apple-btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} aria-hidden="true" />
                    <span>{analysis ? 'Yeni Dosya' : 'Dosya Seç'}</span>
                  </button>
                  {analysis && (
                    <button
                      type="button"
                      className="apple-btn apple-btn-ghost apple-btn-sm"
                      onClick={() => {
                        setAnalysis(null);
                        setActiveRecentId(null);
                      }}
                      title="Modeli kapat ve demo/yükleme ekranına dön"
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Temizle</span>
                    </button>
                  )}
                </div>
              </div>

              <div
                className="viewer-canvas-wrap"
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) handleFile(file);
                }}
              >
                {analysis ? (
                  <>
                    <ModelViewer3D
                      geometry={analysis.geometry}
                      buildVolume={selectedPrinter.buildVolume}
                      modelHeightMm={analysis.dimensions.z}
                      visualMode={visualMode}
                      slicePercent={slicePercent}
                      cameraPreset={cameraPreset}
                      cameraTrigger={cameraTrigger}
                    />

                    {/* Quick Camera Angle Controls */}
                    <div className="viewer-controls-right">
                      {(['iso', 'front', 'top'] as const).map((cam) => (
                        <button
                          key={cam}
                          type="button"
                          className="apple-btn apple-btn-secondary apple-btn-sm"
                          style={{
                            padding: '5px 10px',
                            fontSize: 11.5,
                            background: 'var(--bg-glass)',
                            backdropFilter: 'blur(14px)',
                          }}
                          onClick={() => {
                            setCameraPreset(cam);
                            setCameraTrigger((n) => n + 1);
                          }}
                        >
                          {cam === 'iso' ? '3D' : cam === 'front' ? 'Ön' : 'Üst'}
                        </button>
                      ))}
                    </div>

                    {/* Interactive Layer Slice Plane Slider */}
                    <div className="viewer-slice-bar">
                      <div className="slice-slider-group">
                        <Sliders size={14} style={{ color: 'var(--apple-blue)', flexShrink: 0 }} aria-hidden="true" />
                        <span style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>Katman Kesiti</span>
                        <input
                          type="range"
                          min={2}
                          max={100}
                          value={slicePercent}
                          onChange={(e) => setSlicePercent(Number(e.target.value))}
                          aria-label="Z ekseni katman kesit önizleme"
                        />
                        <span style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                          {slicePercent >= 100 ? 'Tam Model' : `${currentSliceMm} mm · #${currentSliceLayer}`}
                        </span>
                      </div>

                      {visualMode === 'overhang' && (
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', display: 'flex', gap: 10 }}>
                          <span>
                            <strong style={{ color: 'var(--apple-green)' }}>●</strong> Taban
                          </span>
                          <span>
                            <strong style={{ color: 'var(--apple-orange)' }}>●</strong> 45°+
                          </span>
                          <span>
                            <strong style={{ color: 'var(--apple-red)' }}>●</strong> 55°+ Kritik
                          </span>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div
                    className={`dropzone-empty ${dragging ? 'dragging' : ''}`}
                    onClick={() => fileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
                    }}
                  >
                    <div className="brand-icon" style={{ width: 54, height: 54, borderRadius: 16, marginBottom: 14 }}>
                      <Upload size={24} />
                    </div>
                    <h2 style={{ margin: '0 0 6px', fontSize: 21, fontWeight: 700, letterSpacing: '-0.025em' }}>
                      {loadingModel ? '3D Geometri Analiz Ediliyor...' : '3D Modelinizi Buraya Bırakın'}
                    </h2>
                    <p style={{ margin: '0 0 20px', fontSize: 14, color: 'var(--text-secondary)', maxWidth: 420 }}>
                      <strong>.3MF</strong>, <strong>.STL</strong> veya <strong>.OBJ</strong> yükleyin — ya da yukarıdaki
                      OrcaSlicer Son Projelerinizden birine tıklayın.
                    </p>
                    <div
                      style={{ display: 'flex', gap: 9, flexWrap: 'wrap', justifyContent: 'center' }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="apple-btn apple-btn-primary apple-btn-sm"
                        onClick={() => handleLoadDemo('sculpture')}
                      >
                        <Sparkles size={14} aria-hidden="true" />
                        <span>Heykel Testi</span>
                      </button>
                      <button
                        type="button"
                        className="apple-btn apple-btn-secondary apple-btn-sm"
                        onClick={() => handleLoadDemo('mechanical')}
                      >
                        <Box size={14} aria-hidden="true" />
                        <span>Mekanik Parça</span>
                      </button>
                      <button
                        type="button"
                        className="apple-btn apple-btn-secondary apple-btn-sm"
                        onClick={() => handleLoadDemo('bridge')}
                      >
                        <Layers size={14} aria-hidden="true" />
                        <span>Köprü & Stabilite</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Filament, Nozzle, Geometry & Live Neural Telemetry */}
            <aside className="apple-card inspector-card">
              <div>
                <div className="section-label">Filament Türü</div>
                <div className="segmented-control" role="radiogroup" aria-label="Filament türü">
                  {FILAMENTS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      role="radio"
                      aria-checked={filament.id === f.id}
                      className={`segmented-btn ${filament.id === f.id ? 'active' : ''}`}
                      onClick={() => setFilament(f)}
                    >
                      {f.type}
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 6 }}>
                  Nozul {filament.nozzleTempC}°C · Tabla {filament.bedTempC}°C · Fan %{filament.fanSpeedPercent} · Geri
                  Çekme{' '}
                  {(
                    (selectedPrinter.extruder === 'Bowden Standard'
                      ? filament.retractionMm + 3.2
                      : filament.retractionMm) + calibration.retractionDeltaMm
                  ).toFixed(2)}{' '}
                  mm
                </div>
              </div>

              <div>
                <div className="section-label">Nozul Çapı</div>
                <div className="segmented-control" style={{ maxWidth: 280 }}>
                  {[0.2, 0.4, 0.6].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`segmented-btn ${nozzle === n ? 'active' : ''}`}
                      onClick={() => setNozzle(n)}
                    >
                      {n} mm
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <div className="section-label" style={{ margin: 0 }}>
                    3D Geometri Taraması
                  </div>
                  {analysis && <span className="apple-pill blue">{categoryLabels[analysis.modelCategory]}</span>}
                </div>

                {analysis && advisorBundle ? (
                  <>
                    {!analysis.fitsOnBed && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '10px 12px',
                          borderRadius: 12,
                          marginBottom: 10,
                          background: 'color-mix(in oklab, var(--apple-red) 12%, transparent)',
                          color: 'var(--apple-red)',
                          fontSize: 12.5,
                          fontWeight: 550,
                        }}
                      >
                        <AlertTriangle size={16} aria-hidden="true" />
                        <span>Model {selectedPrinter.model} baskı alanını aşıyor!</span>
                      </div>
                    )}

                    <div className="metrics-grid" style={{ marginBottom: 12 }}>
                      <div className="metric-tile">
                        <div className="metric-label">Boyutlar (X × Y × Z)</div>
                        <div className="metric-value">
                          {analysis.dimensions.x} × {analysis.dimensions.y} × {analysis.dimensions.z}
                        </div>
                        <div className="metric-sub">mm · Hacim {analysis.volumeCm3} cm³</div>
                      </div>

                      <div className="metric-tile">
                        <div className="metric-label">Sarkma / Köprü</div>
                        <div className="metric-value">%{analysis.overhangPercent45}</div>
                        <div className="metric-sub">
                          55°+: %{analysis.overhangPercent55} · {analysis.hasBridges ? 'Köprü Var' : 'Köprü Yok'}
                        </div>
                      </div>

                      <div className="metric-tile">
                        <div className="metric-label">Stabilite & Temas</div>
                        <div className="metric-value">{analysis.stabilityScore} / 100</div>
                        <div className="metric-sub">
                          Temas %{Math.round(analysis.bedContactRatio * 100)} · Yükseklik {analysis.aspectRatio}x
                        </div>
                      </div>

                      <div className="metric-tile">
                        <div className="metric-label">Detay & İnce Duvar</div>
                        <div className="metric-value">{analysis.detailScore} / 100</div>
                        <div className="metric-sub">
                          İnce Duvar Riski {analysis.thinWallRisk} · {analysis.triangleCount.toLocaleString('tr-TR')}Δ
                        </div>
                      </div>
                    </div>

                    {/* Local Neural MLP Live Telemetry */}
                    <div className="neural-strip">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                        <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <Brain size={14} style={{ color: 'var(--apple-purple)' }} />
                          Yerel Sinir Ağı (MLP 12→8→4)
                        </strong>
                        <span style={{ color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                          {advisorBundle.neural.inferenceMs} ms · 0 ₺
                        </span>
                      </div>
                      <div className="neural-bars">
                        {[
                          ['Yüzey Hassasiyeti', advisorBundle.neural.surfaceSensitivity],
                          ['Hız Payı', advisorBundle.neural.speedHeadroom],
                          ['Destek Güveni', advisorBundle.neural.supportConfidence],
                          ['Yapışma Riski', advisorBundle.neural.adhesionRisk],
                        ].map(([label, val]) => (
                          <div key={String(label)} style={{ fontSize: 11.5 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                              <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
                              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                                %{Math.round(Number(val) * 100)}
                              </strong>
                            </div>
                            <div className="score-track" style={{ background: 'var(--bg-surface)' }}>
                              <div
                                className="score-fill purple"
                                style={{ width: `${Math.round(Number(val) * 100)}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <div
                    style={{
                      padding: '24px 16px',
                      borderRadius: 14,
                      background: 'var(--bg-elevated)',
                      textAlign: 'center',
                      fontSize: 13.5,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Bir model yüklediğinizde tüm üçgen yüzeyler yerel sinir ağından geçirilip sarkma, stabilite ve akış
                    sınırları hesaplanacak.
                  </div>
                )}
              </div>
            </aside>
          </section>

          {/* 3 AI Recommendations Section */}
          {advisorBundle && (
            <section aria-label="AI Baskı Profilleri">
              <div className="presets-header">
                <div>
                  <div className="section-label">
                    {selectedPrinter.brand} {selectedPrinter.model} · {filament.name} · {nozzle} mm Nozul
                  </div>
                  <h2 className="presets-title">Yapay Zeka Baskı Profilleri</h2>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="apple-pill">
                    <Sparkles size={13} aria-hidden="true" />
                    <span>%100 Yerel Hesaplandı · Akış Limiti {advisorBundle.effectiveMvs} mm³/s</span>
                  </span>
                  {orcaStatus.connected && (
                    <button
                      type="button"
                      className="apple-btn apple-btn-primary apple-btn-sm"
                      disabled={installingMode === 'all'}
                      onClick={handleInstallAllThree}
                    >
                      <Send size={14} aria-hidden="true" />
                      <span>
                        {installingMode === 'all' ? 'Ekleniyor...' : '3 Profili Birden OrcaSlicer’a Ekle'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              <div className="presets-grid">
                {advisorBundle.presets.map((preset) => (
                  <PresetCard
                    key={preset.mode}
                    preset={preset}
                    orcaConnected={orcaStatus.connected}
                    installing={installingMode === preset.mode || installingMode === 'all'}
                    onInstallToOrca={handleInstallToOrca}
                    onDownloadJson={handleDownloadJson}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Bottom Section: Self-Learning Calibration + Interactive Local AI Copilot */}
          <section className="intelligence-grid">
            <div className="apple-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div>
                  <div className="section-label">Kendi Kendine Öğrenen Yerel AI</div>
                  <h3 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>
                    {selectedPrinter.model} Baskı Geri Bildirimi
                  </h3>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
                    Aldığınız baskı sonucunu işaretleyin; yerel AI yazıcınızın gerçek davranışını öğrenip tüm profilleri
                    otomatik kalibre etsin.
                  </p>
                </div>
                {calibration.feedbackCount > 0 && (
                  <button
                    type="button"
                    className="apple-btn apple-btn-ghost apple-btn-sm"
                    onClick={handleResetCalibration}
                    title="Fabrika ağırlıklarına sıfırla"
                  >
                    <RotateCcw size={14} /> Sıfırla
                  </button>
                )}
              </div>

              <div className="metrics-grid">
                <div className="metric-tile">
                  <div className="metric-label">Öğrenilen Hız / İvme</div>
                  <div className="metric-value">
                    %{Math.round(calibration.speedScale * 100)} / %{Math.round(calibration.accelScale * 100)}
                  </div>
                  <div className="metric-sub">{calibration.feedbackCount} baskı kaydı</div>
                </div>
                <div className="metric-tile">
                  <div className="metric-label">Akış Güvenliği / Retraction</div>
                  <div className="metric-value">
                    %{Math.round(calibration.flowSafetyScale * 100)} /{' '}
                    {calibration.retractionDeltaMm >= 0 ? '+' : ''}
                    {calibration.retractionDeltaMm} mm
                  </div>
                  <div className="metric-sub">{calibration.lastFeedbackLabel}</div>
                </div>
              </div>

              <div className="feedback-pills">
                {FEEDBACK_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="feedback-chip"
                    onClick={() => handleFeedback(opt.id)}
                  >
                    <strong style={{ fontSize: 13 }}>{opt.label}</strong>
                    <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{opt.effect}</span>
                  </button>
                ))}
              </div>
            </div>

            <LocalAiCopilot
              context={{
                printer: selectedPrinter,
                filament,
                analysis,
                advisor: advisorBundle,
                calibration,
              }}
              ollamaAvailable={ollamaInfo.available}
              ollamaModel={ollamaInfo.models[0]}
            />
          </section>
        </main>
      )}

      {/* Native <dialog> Modals */}
      <ZeroApiArchitectureModal
        open={archModalOpen}
        onClose={() => setArchModalOpen(false)}
        neural={advisorBundle?.neural || null}
        calibration={calibration}
        ollamaAvailable={ollamaInfo.available}
        ollamaModels={ollamaInfo.models}
        orcaDetected={orcaStatus.orcaDirDetected}
      />

      <CustomPrinterModal
        open={customModalOpen}
        onClose={() => setCustomModalOpen(false)}
        onAddPrinter={handleAddCustomPrinter}
      />

      {/* Apple Toast Feedback */}
      {toast && (
        <div className="apple-toast" role="status" aria-live="polite">
          {toast.type === 'success' ? (
            <CheckCircle2 size={20} style={{ color: 'var(--apple-green)', flexShrink: 0, marginTop: 2 }} />
          ) : (
            <AlertTriangle size={20} style={{ color: 'var(--apple-red)', flexShrink: 0, marginTop: 2 }} />
          )}
          <div>
            <div style={{ fontWeight: 650, fontSize: 14 }}>{toast.title}</div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>{toast.detail}</div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
