export type PrintFeedbackType =
  | 'perfect'
  | 'ghosting'
  | 'underextrusion'
  | 'warping'
  | 'stringing'
  | 'overhang_droop';

export interface PrinterCalibrationWeights {
  printerId: string;
  speedScale: number; // 0.72 .. 1.12
  accelScale: number; // 0.65 .. 1.10
  flowSafetyScale: number; // 0.75 .. 1.08
  brimBias: number; // 0 .. 0.35 (higher triggers brim earlier)
  supportBias: number; // -0.05 .. 0.25 (higher triggers support earlier)
  retractionDeltaMm: number; // -0.2 .. +0.6
  feedbackCount: number;
  lastFeedbackLabel: string;
  updatedAt: number;
}

const STORAGE_PREFIX = 'orcasense_calibration_v2_';

export const DEFAULT_WEIGHTS = (printerId: string): PrinterCalibrationWeights => ({
  printerId,
  speedScale: 1.0,
  accelScale: 1.0,
  flowSafetyScale: 1.0,
  brimBias: 0,
  supportBias: 0,
  retractionDeltaMm: 0,
  feedbackCount: 0,
  lastFeedbackLabel: 'Fabrika fizik kalibrasyonu aktif',
  updatedAt: Date.now(),
});

function clamp(v: number, min: number, max: number, fallback = min): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

export function loadCalibration(printerId: string): PrinterCalibrationWeights {
  const defaults = DEFAULT_WEIGHTS(printerId);
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + printerId);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    return {
      printerId,
      speedScale: clamp(Number(parsed.speedScale), 0.72, 1.12, defaults.speedScale),
      accelScale: clamp(Number(parsed.accelScale), 0.62, 1.1, defaults.accelScale),
      flowSafetyScale: clamp(Number(parsed.flowSafetyScale), 0.72, 1.08, defaults.flowSafetyScale),
      brimBias: clamp(Number(parsed.brimBias), 0, 0.36, defaults.brimBias),
      supportBias: clamp(Number(parsed.supportBias), -0.05, 0.25, defaults.supportBias),
      retractionDeltaMm: clamp(Number(parsed.retractionDeltaMm), -0.2, 0.6, defaults.retractionDeltaMm),
      feedbackCount: Math.max(0, Math.floor(clamp(Number(parsed.feedbackCount), 0, 10000, 0))),
      lastFeedbackLabel:
        typeof parsed.lastFeedbackLabel === 'string' && parsed.lastFeedbackLabel.trim()
          ? parsed.lastFeedbackLabel.slice(0, 120)
          : defaults.lastFeedbackLabel,
      updatedAt: clamp(Number(parsed.updatedAt), 0, Number.MAX_SAFE_INTEGER, defaults.updatedAt),
    };
  } catch {
    return defaults;
  }
}

export function saveCalibration(weights: PrinterCalibrationWeights): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + weights.printerId, JSON.stringify(weights));
  } catch {
    // ignore quota issues
  }
}

export function resetCalibration(printerId: string): PrinterCalibrationWeights {
  const fresh = DEFAULT_WEIGHTS(printerId);
  saveCalibration(fresh);
  return fresh;
}

export const FEEDBACK_OPTIONS: {
  id: PrintFeedbackType;
  label: string;
  effect: string;
}[] = [
  {
    id: 'perfect',
    label: 'Kusursuz Çıktı',
    effect: 'Hız ve akış güvenini +3% artırır',
  },
  {
    id: 'ghosting',
    label: 'Köşe İzi / Titreşim',
    effect: 'Dış duvar ivmesini -12% yumuşatır',
  },
  {
    id: 'underextrusion',
    label: 'Eksik Akış / Boşluk',
    effect: 'Maksimum akış sınırını -10% güvenli çeker',
  },
  {
    id: 'warping',
    label: 'Tabladan Kalktı',
    effect: 'Brim hassasiyetini ve ilk katman güvenliğini artırır',
  },
  {
    id: 'stringing',
    label: 'İpliklenme (Stringing)',
    effect: 'Geri çekme ve geçiş (travel) optimizasyonu ekler',
  },
  {
    id: 'overhang_droop',
    label: 'Sarkma Bozuldu',
    effect: 'Destek eşiğini düşürür, sarkma hızını yavaşlatır',
  },
];

export function applyPrintFeedback(
  current: PrinterCalibrationWeights,
  feedback: PrintFeedbackType
): PrinterCalibrationWeights {
  const next: PrinterCalibrationWeights = {
    ...current,
    feedbackCount: current.feedbackCount + 1,
    updatedAt: Date.now(),
  };

  switch (feedback) {
    case 'perfect':
      next.speedScale = clamp(Number((current.speedScale + 0.03).toFixed(2)), 0.72, 1.12);
      next.flowSafetyScale = clamp(Number((current.flowSafetyScale + 0.02).toFixed(2)), 0.75, 1.08);
      next.lastFeedbackLabel = 'Kusursuz baskı öğrenildi (+%3 hız güveni)';
      break;
    case 'ghosting':
      next.accelScale = clamp(Number((current.accelScale - 0.12).toFixed(2)), 0.62, 1.1);
      next.speedScale = clamp(Number((current.speedScale - 0.05).toFixed(2)), 0.72, 1.12);
      next.lastFeedbackLabel = 'Titreşim azaltma öğrenildi (-%12 ivme)';
      break;
    case 'underextrusion':
      next.flowSafetyScale = clamp(Number((current.flowSafetyScale - 0.1).toFixed(2)), 0.72, 1.08);
      next.speedScale = clamp(Number((current.speedScale - 0.06).toFixed(2)), 0.72, 1.12);
      next.lastFeedbackLabel = 'Akış koruması öğrenildi (-%10 MVS limiti)';
      break;
    case 'warping':
      next.brimBias = clamp(Number((current.brimBias + 0.12).toFixed(2)), 0, 0.36);
      next.lastFeedbackLabel = 'Tabla tutunma koruması güçlendirildi (+Brim)';
      break;
    case 'stringing':
      next.retractionDeltaMm = clamp(Number((current.retractionDeltaMm + 0.15).toFixed(2)), -0.2, 0.6);
      next.lastFeedbackLabel = 'İpliklenme önleme öğrenildi (+0.15 mm retraction)';
      break;
    case 'overhang_droop':
      next.supportBias = clamp(Number((current.supportBias + 0.08).toFixed(2)), -0.05, 0.25);
      next.speedScale = clamp(Number((current.speedScale - 0.04).toFixed(2)), 0.72, 1.12);
      next.lastFeedbackLabel = 'Sarkma koruması öğrenildi (daha erken destek)';
      break;
  }

  saveCalibration(next);
  return next;
}
