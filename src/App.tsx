import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Brain,
  CheckCircle2,
  Cpu,
  Download,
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
import { buildConfigured3MF } from './engine/projectExporter';
import { SLICERS, SlicerTarget } from './engine/slicerProfiles';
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

interface SingleSlicerBridgeStatus {
  target: SlicerTarget;
  installed: boolean;
  dirDetected: boolean;
  processDir?: string;
  activeAccountFolder?: string;
  cloudUserId?: string | null;
  executablePath?: string | null;
  version?: string | null;
  detectedMachine?: string | null;
  existingProfiles?: string[];
  recentProjects?: RecentProject[];
}

interface BridgeState {
  connected: boolean;
  slicers: Record<SlicerTarget, SingleSlicerBridgeStatus>;
}

interface ToastState {
  type: 'success' | 'error';
  title: string;
  detail: string;
}

const STORAGE_PRINTER_KEY = 'orcasense_selected_printer_id';
const STORAGE_CUSTOM_PRINTERS_KEY = 'orcasense_custom_printers_v1';
const STORAGE_SLICER_KEY = 'orcaflow_slicer_target_v1';
const STORAGE_PALETTE_KEY = 'orcaflow_palette_v1';

type PaletteId = 'graphite' | 'linear' | 'nord';

const PALETTES: { id: PaletteId; label: string; swatch: string }[] = [
  { id: 'graphite', label: 'Apple Graphite (Varsayılan)', swatch: '#4f86f7' },
  { id: 'linear', label: 'Linear Midnight', swatch: '#5e6ad2' },
  { id: 'nord', label: 'Nord Frost (Göz Dostu)', swatch: '#7aa2c7' },
];

const EMPTY_BRIDGE: BridgeState = {
  connected: false,
  slicers: {
    orca: { target: 'orca', installed: false, dirDetected: false, recentProjects: [] },
    bambu: { target: 'bambu', installed: false, dirDetected: false, recentProjects: [] },
  },
};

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

  const [slicerTarget, setSlicerTarget] = useState<SlicerTarget>(() => {
    const saved = localStorage.getItem(STORAGE_SLICER_KEY);
    return saved === 'bambu' ? 'bambu' : 'orca';
  });

  const [selectedPrinter, setSelectedPrinter] = useState<PrinterSpec | null>(() => {
    const saved = localStorage.getItem(STORAGE_PRINTER_KEY);
    if (!saved) return null;
    return allPrinters.find((p) => p.id === saved) || null;
  });

  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => !localStorage.getItem(STORAGE_PRINTER_KEY));
  const [filament, setFilament] = useState<FilamentSpec>(FILAMENTS[1]); // Hyper PLA default
  const [nozzle, setNozzle] = useState<number>(0.4);
  const [analysis, setAnalysis] = useState<MeshAnalysis | null>(null);
  const [activeRecentKey, setActiveRecentKey] = useState<string | null>(null);
  const [visualMode, setVisualMode] = useState<ViewerVisualMode>('overhang');
  const [slicePercent, setSlicePercent] = useState<number>(100);
  const [cameraPreset, setCameraPreset] = useState<'iso' | 'front' | 'top'>('iso');
  const [cameraTrigger, setCameraTrigger] = useState<number>(0);

  const [dragging, setDragging] = useState<boolean>(false);
  const [loadingModel, setLoadingModel] = useState<boolean>(false);
  const [installingMode, setInstallingMode] = useState<string | null>(null);
  const [exporting3mfMode, setExporting3mfMode] = useState<string | null>(null);
  const [bridgeState, setBridgeState] = useState<BridgeState>(EMPTY_BRIDGE);
  const [liveUpdateBanner, setLiveUpdateBanner] = useState<{
    slicer: SlicerTarget;
    id: string;
    name: string;
  } | null>(null);
  const [ollamaInfo, setOllamaInfo] = useState<{ available: boolean; models: string[] }>({
    available: false,
    models: [],
  });
  const [toast, setToast] = useState<ToastState | null>(null);
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system');
  const [palette, setPalette] = useState<PaletteId>(() => {
    const saved = localStorage.getItem(STORAGE_PALETTE_KEY);
    return saved === 'linear' || saved === 'nord' ? saved : 'graphite';
  });
  const [archModalOpen, setArchModalOpen] = useState<boolean>(false);
  const [customModalOpen, setCustomModalOpen] = useState<boolean>(false);
  const [calibration, setCalibration] = useState<PrinterCalibrationWeights>(() =>
    loadCalibration(localStorage.getItem(STORAGE_PRINTER_KEY) || 'creality-ender3-v3-ke')
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadRequestIdRef = useRef<number>(0);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const activeSlicerInfo = bridgeState.slicers[slicerTarget];
  const activeSlicerMeta = SLICERS[slicerTarget];
  const activeSlicerReadyOnDisk = bridgeState.connected && activeSlicerInfo.dirDetected;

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
    const root = document.documentElement;
    localStorage.setItem(STORAGE_PALETTE_KEY, palette);
    if (palette === 'graphite') root.removeAttribute('data-palette');
    else root.setAttribute('data-palette', palette);
  }, [palette]);

  useEffect(() => {
    localStorage.setItem(STORAGE_SLICER_KEY, slicerTarget);
  }, [slicerTarget]);

  useEffect(() => {
    if (selectedPrinter) {
      setCalibration(loadCalibration(selectedPrinter.id));
    }
  }, [selectedPrinter]);

  // Fetch Dual-Slicer bridge status & optional local Ollama status
  const refreshBridgeStatus = useCallback(() => {
    fetch('/api/slicers/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && data.slicers) {
          setBridgeState(data);
        }
      })
      .catch(() => setBridgeState(EMPTY_BRIDGE));
  }, []);

  useEffect(() => {
    refreshBridgeStatus();
    fetch('/api/ai/ollama-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setOllamaInfo(data);
      })
      .catch(() => {});
  }, [refreshBridgeStatus]);

  // Live Dual SSE Watcher for both OrcaSlicer.conf and BambuStudio.conf
  useEffect(() => {
    if (!bridgeState.connected) return;
    const es = new EventSource('/api/slicers/watch-events');
    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'slicer_project_updated' && msg.project) {
          setLiveUpdateBanner({
            slicer: msg.slicer === 'bambu' ? 'bambu' : 'orca',
            id: msg.project.id,
            name: msg.project.name,
          });
          refreshBridgeStatus();
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [bridgeState.connected, refreshBridgeStatus]);

  const handleSwitchSlicer = (next: SlicerTarget) => {
    if (next === slicerTarget) return;
    setSlicerTarget(next);
    showToast({
      type: 'success',
      title: `${SLICERS[next].label} Modu Aktif`,
      detail:
        next === 'bambu'
          ? 'Profiller Bambu Studio şemasına (uyumlu @BBL mirası + adaptivecubic dolgu) göre güncellendi.'
          : 'Profiller OrcaSlicer şemasına (tüm 69 yazıcı + crosshatch dolgu) göre güncellendi.',
    });
  };

  const handleSelectPrinter = (printer: PrinterSpec) => {
    setSelectedPrinter(printer);
    localStorage.setItem(STORAGE_PRINTER_KEY, printer.id);
    setShowOnboarding(false);
    if (analysis) {
      const isDelta = printer.kinematics.startsWith('Delta');
      setAnalysis({
        ...analysis,
        fitsOnBed: isDelta
          ? Math.hypot(analysis.dimensions.x, analysis.dimensions.y) <= printer.buildVolume.x + 0.5 &&
            analysis.dimensions.z <= printer.buildVolume.z + 0.5
          : analysis.dimensions.x <= printer.buildVolume.x + 0.5 &&
            analysis.dimensions.y <= printer.buildVolume.y + 0.5 &&
            analysis.dimensions.z <= printer.buildVolume.z + 0.5,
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
      fetchAbortRef.current?.abort();
      const reqId = ++loadRequestIdRef.current;
      setLoadingModel(true);
      setActiveRecentKey(null);
      try {
        const result = await parseModelFile(
          file,
          selectedPrinter.buildVolume,
          selectedPrinter.kinematics.startsWith('Delta')
        );
        if (reqId !== loadRequestIdRef.current) return;
        setAnalysis(result);
        setSlicePercent(100);
        showToast({
          type: 'success',
          title: `${result.fileFormat} Model Analiz Edildi`,
          detail: `${result.fileName} (${result.triangleCount.toLocaleString('tr-TR')} üçgen) ${result.analysisTimeMs} ms içinde incelendi.`,
        });
      } catch (err) {
        if (reqId !== loadRequestIdRef.current) return;
        showToast({
          type: 'error',
          title: 'Model Yüklenemedi',
          detail: err instanceof Error ? err.message : 'Dosya okunurken hata oluştu.',
        });
      } finally {
        if (reqId === loadRequestIdRef.current) setLoadingModel(false);
      }
    },
    [selectedPrinter, showToast]
  );

  const handleLoadRecentProject = async (sourceSlicer: SlicerTarget, proj: { id: string; name: string }) => {
    if (!selectedPrinter) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const reqId = ++loadRequestIdRef.current;
    setLoadingModel(true);
    setActiveRecentKey(`${sourceSlicer}:${proj.id}`);
    setLiveUpdateBanner(null);
    try {
      const resp = await fetch(`/api/slicer/${sourceSlicer}/recent-file/${encodeURIComponent(proj.id)}`, {
        signal: controller.signal,
      });
      if (!resp.ok) throw new Error('Proje dosyası okunamadı.');
      const buffer = await resp.arrayBuffer();
      if (reqId !== loadRequestIdRef.current) return;
      const result = await parseModelArrayBuffer(
        buffer,
        proj.name,
        selectedPrinter.buildVolume,
        undefined,
        selectedPrinter.kinematics.startsWith('Delta')
      );
      if (reqId !== loadRequestIdRef.current) return;
      setAnalysis(result);
      setSlicePercent(100);
      showToast({
        type: 'success',
        title: `${SLICERS[sourceSlicer].label} Projesi Yüklendi`,
        detail: `${proj.name} analiz edildi — ${activeSlicerMeta.label} için 3 profil hazırlandı.`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (reqId !== loadRequestIdRef.current) return;
      showToast({
        type: 'error',
        title: 'Proje Yüklenemedi',
        detail: err instanceof Error ? err.message : 'Dosya okuma hatası.',
      });
    } finally {
      if (reqId === loadRequestIdRef.current) setLoadingModel(false);
    }
  };

  const handleSwitchPlate = async (plateId: number) => {
    if (!selectedPrinter || !analysis?.rawBuffer || plateId === analysis.activePlateId) return;
    const reqId = ++loadRequestIdRef.current;
    setLoadingModel(true);
    try {
      const next = await parseModelArrayBuffer(
        analysis.rawBuffer,
        analysis.fileName,
        selectedPrinter.buildVolume,
        plateId,
        selectedPrinter.kinematics.startsWith('Delta')
      );
      if (reqId !== loadRequestIdRef.current) return;
      setAnalysis(next);
      setSlicePercent(100);
    } catch (err) {
      if (reqId !== loadRequestIdRef.current) return;
      showToast({
        type: 'error',
        title: 'Tabla Değiştirilemedi',
        detail: err instanceof Error ? err.message : 'Tabla okunurken hata oluştu.',
      });
    } finally {
      if (reqId === loadRequestIdRef.current) setLoadingModel(false);
    }
  };

  const handleLoadDemo = (type: 'sculpture' | 'mechanical' | 'bridge') => {
    if (!selectedPrinter) return;
    fetchAbortRef.current?.abort();
    loadRequestIdRef.current++;
    setLoadingModel(false);
    setActiveRecentKey(null);
    const demo = createDemoModel(
      type,
      selectedPrinter.buildVolume,
      selectedPrinter.kinematics.startsWith('Delta')
    );
    setAnalysis(demo);
    setSlicePercent(100);
    showToast({
      type: 'success',
      title: 'Örnek 3D Model Hazır',
      detail: `${demo.fileName} analiz edildi (${demo.analysisTimeMs} ms) — ${activeSlicerMeta.label} profilleri oluşturuldu.`,
    });
  };

  const advisorBundle = useMemo(() => {
    if (!selectedPrinter || !analysis) return null;
    return generateRecommendations(selectedPrinter, filament, analysis, nozzle, calibration, slicerTarget);
  }, [selectedPrinter, filament, analysis, nozzle, calibration, slicerTarget]);

  const handleDownloadConfigured3MF = async (preset: PrintPresetRecommendation) => {
    if (!analysis || !selectedPrinter) return;
    setExporting3mfMode(preset.mode);
    try {
      const { fileName, bytes } = await buildConfigured3MF(
        analysis,
        preset,
        selectedPrinter,
        filament,
        slicerTarget,
        nozzle
      );
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'model/3mf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      showToast({
        type: 'success',
        title: 'Ayarlı .3MF İndirildi (Aç-Kapa Yok)',
        detail: `${fileName} hazır. Açık ${activeSlicerMeta.label} penceresine sürükleyip bırakarak anında dilimleyebilirsiniz.`,
      });
    } catch (err) {
      showToast({
        type: 'error',
        title: '3MF Oluşturulamadı',
        detail: err instanceof Error ? err.message : 'Dosya paketlenemedi.',
      });
    } finally {
      setExporting3mfMode(null);
    }
  };

  const handleOpenConfigured3MF = async (preset: PrintPresetRecommendation) => {
    if (!analysis || !selectedPrinter) return;
    if (!bridgeState.connected) {
      await handleDownloadConfigured3MF(preset);
      return;
    }
    setExporting3mfMode(preset.mode);
    try {
      const { fileName, bytes } = await buildConfigured3MF(
        analysis,
        preset,
        selectedPrinter,
        filament,
        slicerTarget,
        nozzle
      );
      // Fast chunked Uint8Array -> base64 conversion
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const base64Data = btoa(binary);

      const resp = await fetch(`/api/slicer/${slicerTarget}/open-3mf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName, base64Data }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Açılamadı.');
      showToast({
        type: 'success',
        title: `${activeSlicerMeta.label}’da Ayarlı Açıldı`,
        detail: data.message,
      });
    } catch (err) {
      showToast({
        type: 'error',
        title: 'Doğrudan Açılamadı',
        detail: err instanceof Error ? err.message : 'Lütfen .3MF İndir butonunu deneyin.',
      });
    } finally {
      setExporting3mfMode(null);
    }
  };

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
      title: `${activeSlicerMeta.label} Profili İndirildi`,
      detail: `${preset.orcaProfileName}.json indirildi. ${activeSlicerMeta.label} > Dosya > İçe Aktar ile yükleyebilirsiniz.`,
    });
  };

  const handleInstallToSlicer = async (preset: PrintPresetRecommendation) => {
    if (!activeSlicerReadyOnDisk) {
      handleDownloadJson(preset);
      return;
    }
    setInstallingMode(preset.mode);
    try {
      const resp = await fetch(`/api/slicer/${slicerTarget}/install-profile`, {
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
        title: `${activeSlicerMeta.label} Profili Eklendi`,
        detail: `"${data.profileName}" doğrudan ${activeSlicerMeta.label} (${data.accountFolder}) klasörüne kaydedildi.`,
      });
    } catch (err) {
      showToast({
        type: 'error',
        title: `${activeSlicerMeta.label} Köprü Hatası`,
        detail: err instanceof Error ? err.message : 'Profil yazılamadı.',
      });
    } finally {
      setInstallingMode(null);
    }
  };

  const handleInstallAllThree = async () => {
    if (!advisorBundle) return;
    if (!activeSlicerReadyOnDisk) {
      for (const p of advisorBundle.presets) handleDownloadJson(p);
      return;
    }
    setInstallingMode('all');
    try {
      const resp = await fetch(`/api/slicer/${slicerTarget}/install-bundle`, {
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
      const dative = slicerTarget === 'bambu' ? 'Bambu Studio’ya' : 'OrcaSlicer’a';
      showToast({
        type: 'success',
        title: `3 Profil Birden ${dative} Eklendi`,
        detail: `Yavaş, Orta ve Hızlı profilleri ${activeSlicerMeta.label} (${data.accountFolder}) klasörüne yazıldı.`,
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

  const handleOpenSlicerFolder = async () => {
    await fetch(`/api/slicer/${slicerTarget}/open-folder`, { method: 'POST' }).catch(() => {});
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
      ? Math.max(
          1,
          Math.round(((slicePercent / 100) * analysis.dimensions.z) / advisorBundle.presets[1].keyMetrics.layerHeight)
        )
      : 1;

  // Choose recent projects: prefer active slicer's projects, fallback to the other slicer if available
  const activeRecentProjects = activeSlicerInfo.recentProjects || [];
  const fallbackSlicer: SlicerTarget = slicerTarget === 'bambu' ? 'orca' : 'bambu';
  const fallbackRecentProjects = bridgeState.slicers[fallbackSlicer].recentProjects || [];
  const displayedRecentSource: SlicerTarget =
    activeRecentProjects.length > 0 ? slicerTarget : fallbackRecentProjects.length > 0 ? fallbackSlicer : slicerTarget;
  const displayedRecentList =
    activeRecentProjects.length > 0 ? activeRecentProjects : fallbackRecentProjects;

  const detectedMachineForOnboarding =
    bridgeState.slicers[slicerTarget].detectedMachine ||
    bridgeState.slicers.orca.detectedMachine ||
    bridgeState.slicers.bambu.detectedMachine;

  const isNonBambuInBambuMode =
    slicerTarget === 'bambu' && selectedPrinter && selectedPrinter.brand !== 'Bambu Lab';

  return (
    <div>
      {/* Sticky Frosted Apple Top Bar */}
      <header className="apple-nav">
        <div className="apple-nav-inner">
          <div className="brand-mark">
            <img
              src="/orcaflow-logo.png"
              alt="OrcaFlow Logo"
              style={{
                width: 36,
                height: 36,
                borderRadius: 9,
                objectFit: 'cover',
              }}
            />
            <div>
              <div className="brand-title">OrcaFlow</div>
              <span className="brand-sub">by Arakesit Studios</span>
            </div>
          </div>

          {/* Dual-Slicer Apple Segmented Switcher */}
          <div className="slicer-switcher" role="tablist" aria-label="Hedef 3D Dilimleyici">
            {(['orca', 'bambu'] as SlicerTarget[]).map((t) => {
              const active = slicerTarget === t;
              const info = bridgeState.slicers[t];
              return (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`slicer-tab ${active ? `active ${t}` : ''}`}
                  onClick={() => handleSwitchSlicer(t)}
                  title={SLICERS[t].tagline}
                >
                  <span>{SLICERS[t].label}</span>
                  {info.dirDetected && (
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: active ? '#ffffff' : 'var(--apple-green)',
                      }}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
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
              <span>AI Motoru</span>
            </button>

            <span
              className={`apple-pill ${activeSlicerReadyOnDisk ? 'online' : 'offline'}`}
              title={activeSlicerInfo.processDir || `${activeSlicerMeta.label} köprü durumu`}
            >
              {activeSlicerReadyOnDisk ? (
                <>
                  <span className="pulse-dot" aria-hidden="true" />
                  <span>
                    {activeSlicerInfo.version
                      ? `${activeSlicerInfo.version} Bağlı`
                      : `${activeSlicerMeta.label} Bağlı`}
                  </span>
                </>
              ) : (
                <>
                  <Cpu size={13} aria-hidden="true" />
                  <span>{activeSlicerMeta.label} · JSON Modu</span>
                </>
              )}
            </span>

            {activeSlicerReadyOnDisk && (
              <button
                type="button"
                className="apple-btn apple-btn-ghost apple-btn-sm"
                onClick={handleOpenSlicerFolder}
                title={`${activeSlicerMeta.label} Profil Klasörünü Aç`}
              >
                <FolderOpen size={15} aria-hidden="true" />
                <span>Profiller</span>
              </button>
            )}

            <div className="palette-picker" role="radiogroup" aria-label="Renk teması">
              {PALETTES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={palette === p.id}
                  aria-label={p.label}
                  title={p.label}
                  className={`palette-dot ${palette === p.id ? 'active' : ''}`}
                  style={{ backgroundColor: p.swatch }}
                  onClick={() => setPalette(p.id)}
                />
              ))}
            </div>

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
          detectedMachineName={detectedMachineForOnboarding}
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

          {/* Live Dual-Slicer Watcher Banner */}
          {liveUpdateBanner && (
            <div className="live-watch-banner" role="status">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Sparkles size={18} style={{ color: 'var(--apple-blue)' }} aria-hidden="true" />
                <span>
                  <strong>{SLICERS[liveUpdateBanner.slicer].label}’da yeni proje algılandı:</strong>{' '}
                  {liveUpdateBanner.name}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="apple-btn apple-btn-primary apple-btn-sm"
                  onClick={() => handleLoadRecentProject(liveUpdateBanner.slicer, liveUpdateBanner)}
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

          {/* Non-Bambu Printer in Bambu Studio Mode Advisory Banner */}
          {isNonBambuInBambuMode && (
            <div className="compat-banner" role="note">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <AlertTriangle size={17} style={{ color: 'var(--apple-orange)', flexShrink: 0 }} aria-hidden="true" />
                <span>
                  <strong>Bambu Studio Modu:</strong> Bambu Studio resmi olarak Bambu Lab yazıcılarına odaklanır.{' '}
                  <strong>{selectedPrinter.brand} {selectedPrinter.model}</strong> için en yüksek yerel uyumluluk{' '}
                  <strong>OrcaSlicer</strong> modundadır (yine de Bambu Studio uyumlu JSON indirebilirsiniz).
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="apple-btn apple-btn-primary apple-btn-sm"
                  onClick={() => handleSwitchSlicer('orca')}
                >
                  OrcaSlicer’a Geç
                </button>
                <button
                  type="button"
                  className="apple-btn apple-btn-secondary apple-btn-sm"
                  onClick={() => setShowOnboarding(true)}
                >
                  Bambu Lab Yazıcı Seç
                </button>
              </div>
            </div>
          )}

          {/* Recent .3MF Projects Quick-Import Strip */}
          {displayedRecentList.length > 0 && (
            <section className="apple-card orca-recent-strip" aria-label="Dilimleyici son projeleri">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
                <FileBox size={16} style={{ color: activeSlicerMeta.accentVar }} aria-hidden="true" />
                <span style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--text-secondary)' }}>
                  {SLICERS[displayedRecentSource].label} Son Projeler:
                </span>
              </div>
              {displayedRecentList.map((proj) => {
                const key = `${displayedRecentSource}:${proj.id}`;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`recent-chip ${activeRecentKey === key ? 'active' : ''}`}
                    onClick={() => handleLoadRecentProject(displayedRecentSource, proj)}
                    title={`${proj.name} (${proj.sizeKb} KB) — Tek tıkla 3D analiz et`}
                  >
                    <span>{proj.name}</span>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{proj.sizeKb} KB</span>
                  </button>
                );
              })}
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
                      {analysis && analysis.partCount > 1 ? ` · ${analysis.partCount} Parça` : ''}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {analysis && analysis.plates.length > 1 && (
                    <div className="segmented-control" style={{ width: 'auto', display: 'flex' }} role="tablist" aria-label="3MF Tablaları">
                      {analysis.plates.map((pl) => (
                        <button
                          key={pl.id}
                          type="button"
                          role="tab"
                          aria-selected={analysis.activePlateId === pl.id}
                          className={`segmented-btn ${analysis.activePlateId === pl.id ? 'active' : ''}`}
                          onClick={() => handleSwitchPlate(pl.id)}
                          title={`${pl.name} (${pl.partCount} parça)`}
                        >
                          Tabla {pl.id} ({pl.partCount})
                        </button>
                      ))}
                    </div>
                  )}

                  {analysis && (
                    <div className="segmented-control" style={{ width: 'auto', display: 'flex' }} role="group" aria-label="3D Görüntüleme Modu">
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
                          aria-pressed={visualMode === mode}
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
                        setActiveRecentKey(null);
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

                    <div className="viewer-controls-right" role="group" aria-label="Kamera Açısı">
                      {(['iso', 'front', 'top'] as const).map((cam) => (
                        <button
                          key={cam}
                          type="button"
                          aria-pressed={cameraPreset === cam}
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
                  >
                    <div className="brand-icon" style={{ width: 54, height: 54, borderRadius: 16, marginBottom: 14 }}>
                      <Upload size={24} />
                    </div>
                    <h2 style={{ margin: '0 0 6px', fontSize: 21, fontWeight: 700, letterSpacing: '-0.025em' }}>
                      {loadingModel ? '3D Geometri Analiz Ediliyor...' : '3D Modelinizi Buraya Bırakın'}
                    </h2>
                    <p style={{ margin: '0 0 20px', fontSize: 14, color: 'var(--text-secondary)', maxWidth: 420 }}>
                      <strong>.3MF</strong>, <strong>.STL</strong> veya <strong>.OBJ</strong> yükleyin —{' '}
                      <strong>{activeSlicerMeta.label}</strong> için Yavaş / Orta / Hızlı profilleri anında hesaplayalım.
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
                  {Math.min(
                    selectedPrinter.extruder === 'Bowden Standard' && filament.type === 'TPU' ? 1.5 : 8.0,
                    Math.max(
                      0.2,
                      (selectedPrinter.extruder === 'Bowden Standard'
                        ? filament.type === 'TPU'
                          ? 1.0
                          : filament.retractionMm + 3.2
                        : filament.retractionMm) + calibration.retractionDeltaMm
                    )
                  ).toFixed(2)}{' '}
                  mm
                </div>
              </div>

              <div>
                <div className="section-label">Nozul Çapı</div>
                <div className="segmented-control" style={{ maxWidth: 280 }} role="radiogroup" aria-label="Nozul çapı">
                  {[0.2, 0.4, 0.6].map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="radio"
                      aria-checked={nozzle === n}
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

                    <div className="neural-strip">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                        <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <Brain size={14} style={{ color: 'var(--apple-purple)' }} />
                          Yerel Sinir Ağı (MLP 12→8→4)
                        </strong>
                        <span style={{ color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                          {advisorBundle.neural.inferenceMs} ms · Yerel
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
                    {activeSlicerMeta.label} Şeması · {selectedPrinter.brand} {selectedPrinter.model} · {filament.name} ·{' '}
                    {nozzle} mm Nozul
                  </div>
                  <h2 className="presets-title">{activeSlicerMeta.label} Baskı Profilleri</h2>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="apple-pill">
                    <Sparkles size={13} aria-hidden="true" />
                    <span>Akış Limiti {advisorBundle.effectiveMvs} mm³/s</span>
                  </span>

                  <button
                    type="button"
                    className={`apple-btn ${slicerTarget === 'bambu' ? 'apple-btn-success' : 'apple-btn-primary'} apple-btn-sm`}
                    disabled={installingMode === 'all'}
                    onClick={handleInstallAllThree}
                  >
                    {activeSlicerReadyOnDisk ? <Send size={14} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
                    <span>
                      {installingMode === 'all'
                        ? 'Ekleniyor...'
                        : activeSlicerReadyOnDisk
                        ? `3 Profili Birden ${slicerTarget === 'bambu' ? 'Bambu Studio’ya' : 'OrcaSlicer’a'} Ekle`
                        : `3 ${activeSlicerMeta.label} Profilini İndir`}
                    </span>
                  </button>
                </div>
              </div>

              <div className="presets-grid">
                {advisorBundle.presets.map((preset) => (
                  <PresetCard
                    key={preset.mode}
                    preset={preset}
                    slicerTarget={slicerTarget}
                    slicerReadyOnDisk={activeSlicerReadyOnDisk}
                    bridgeConnected={bridgeState.connected}
                    installing={installingMode === preset.mode || installingMode === 'all'}
                    exporting3mf={exporting3mfMode === preset.mode}
                    onOpenConfigured3MF={handleOpenConfigured3MF}
                    onDownloadConfigured3MF={handleDownloadConfigured3MF}
                    onInstallToSlicer={handleInstallToSlicer}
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
                    Aldığınız baskı sonucunu işaretleyin; yerel AI yazıcınızın gerçek davranışını öğrenip hem OrcaSlicer
                    hem Bambu Studio profillerini otomatik kalibre etsin.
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
                slicerTarget,
              }}
              ollamaAvailable={ollamaInfo.available}
              ollamaModel={ollamaInfo.models[0]}
            />
          </section>

          <footer className="studio-footer">
            <span>OrcaFlow</span>
            <span aria-hidden="true">·</span>
            <span>
              <strong>Arakesit Studios</strong>
            </span>
          </footer>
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
        orcaDetected={bridgeState.slicers.orca.dirDetected}
        bambuDetected={bridgeState.slicers.bambu.dirDetected}
        bambuCloudUserId={bridgeState.slicers.bambu.cloudUserId}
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
