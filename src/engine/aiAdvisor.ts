import { FilamentSpec, PrinterSpec } from '../data/printers';
import { MeshAnalysis } from './meshAnalyzer';
import { NeuralInferenceOutput, runLocalNeuralInference } from './localNeuralEngine';
import { DEFAULT_WEIGHTS, PrinterCalibrationWeights } from './calibrationMemory';

export type PresetMode = 'slow' | 'medium' | 'fast';

export interface PrintPresetRecommendation {
  mode: PresetMode;
  title: string;
  subtitle: string;
  badge: string;
  accentColor: 'blue' | 'green' | 'orange';
  estimatedMinutes: number;
  timeSavedPercent: number; // relative to slow
  estimatedWeightGrams: number;
  qualityScore: number;
  speedScore: number;
  strengthScore: number;
  summary: string;
  aiReasons: string[];
  keyMetrics: {
    layerHeight: number;
    outerWallSpeed: number;
    innerWallSpeed: number;
    infillSpeed: number;
    initialLayerSpeed: number;
    defaultAccel: number;
    outerWallAccel: number;
    infillDensity: number;
    infillPattern: string;
    wallLoops: number;
    wallGenerator: 'arachne' | 'classic';
    supportEnabled: boolean;
    supportType: string;
    brimType: string;
    maxVolumetricFlowUsed: number;
    maxVolumetricFlowLimit: number;
    flowUtilizationPercent: number;
  };
  orcaProfileName: string;
  orcaJson: Record<string, unknown>;
}

export interface AdvisorBundle {
  neural: NeuralInferenceOutput;
  presets: PrintPresetRecommendation[];
  effectiveMvs: number;
  calibrationActive: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function roundTo5(val: number): number {
  return Math.max(15, Math.round(val / 5) * 5);
}

function roundTo100(val: number): number {
  return Math.max(500, Math.round(val / 100) * 100);
}

/**
 * OrcaSense Local AI Advisor (Zero Paid APIs).
 * Combines:
 * 1) 3D Mesh Computational Geometry
 * 2) Local Neural MLP Inference (surface sensitivity, speed headroom, support confidence, adhesion risk)
 * 3) Volumetric Flow & Kinematics Physics
 * 4) Self-Learning Per-Printer Calibration Weights
 */
export function generateRecommendations(
  printer: PrinterSpec,
  filament: FilamentSpec,
  analysis: MeshAnalysis,
  nozzleDiameter = 0.4,
  calibration?: PrinterCalibrationWeights
): AdvisorBundle {
  const cal = calibration || DEFAULT_WEIGHTS(printer.id);
  const neural = runLocalNeuralInference(printer, filament, analysis);
  const isBedslinger =
    printer.kinematics.startsWith('Bedslinger') || printer.kinematics.startsWith('CoreXZ');
  const isBowden = printer.extruder === 'Bowden Standard';

  const rawMvs =
    filament.type === 'Hyper PLA'
      ? printer.maxVolumetricFlowHyperPla
      : printer.maxVolumetricFlowStdPla * filament.flowMultiplier;

  const effectiveMvs = Math.max(4, Number((rawMvs * cal.flowSafetyScale).toFixed(1)));

  // Neural + Physics decision gates (adjusted by self-learning calibration biases!)
  const supportScore = neural.supportConfidence + cal.supportBias;
  const needsSupport =
    supportScore >= 0.52 || analysis.overhangPercent55 >= 2.2 || analysis.overhangPercent45 >= 11;
  const severeOverhang = analysis.overhangPercent55 >= 5.5 || analysis.hasBridges;

  const adhesionScore = neural.adhesionRisk + cal.brimBias;
  const needsBrim =
    adhesionScore >= 0.5 ||
    analysis.bedContactRatio < 0.22 ||
    analysis.stabilityScore < 62 ||
    filament.type === 'ABS';

  const isDetailed = neural.surfaceSensitivity >= 0.56 || analysis.modelCategory === 'figurine';
  const isMechanical = analysis.modelCategory === 'mechanical';
  const isTall = analysis.aspectRatio > 1.75;
  const needsArachne = isDetailed || analysis.thinWallRisk >= 52;

  const calcFlowLimitedSpeed = (layerH: number, lineW: number, mvsBudget: number) =>
    mvsBudget / (layerH * lineW);

  const modes: PresetMode[] = ['slow', 'medium', 'fast'];

  const rawPresets = modes.map((mode) => {
    const reasons: string[] = [];

    let layerHeight = 0.2;
    let lineWidth = nozzleDiameter * 1.05;
    let mvsFactor = 0.8;
    let wallLoops = 3;
    let topShells = 4;
    let bottomShells = 4;
    let infillDensity = 15;
    let infillPattern = 'gyroid';
    let wallGenerator: 'arachne' | 'classic' = 'classic';

    const nozzleScale = nozzleDiameter / 0.4;

    if (mode === 'slow') {
      layerHeight = Number(((isDetailed ? 0.12 : 0.16) * nozzleScale).toFixed(2));
      lineWidth = nozzleDiameter * 1.0;
      mvsFactor = 0.54;
      wallLoops = isMechanical ? 4 : 3;
      topShells = 5;
      bottomShells = 5;
      infillDensity = isMechanical ? 25 : 15;
      infillPattern = 'gyroid';
      wallGenerator = 'arachne';
    } else if (mode === 'medium') {
      layerHeight = Number(((isDetailed ? 0.16 : 0.2) * nozzleScale).toFixed(2));
      lineWidth = nozzleDiameter * 1.05;
      mvsFactor = 0.8 + neural.speedHeadroom * 0.08;
      wallLoops = isMechanical ? 3 : 3;
      topShells = 4;
      bottomShells = 4;
      infillDensity = isMechanical ? 20 : 15;
      infillPattern = 'gyroid';
      wallGenerator = needsArachne ? 'arachne' : 'classic';
    } else {
      layerHeight = Number(((isDetailed ? 0.2 : 0.24) * nozzleScale).toFixed(2));
      lineWidth = nozzleDiameter * 1.12;
      mvsFactor = clamp(0.93 + neural.speedHeadroom * 0.05, 0.9, 0.98);
      wallLoops = isMechanical ? 3 : 2;
      topShells = 3;
      bottomShells = 3;
      infillDensity = isMechanical ? 15 : 10;
      infillPattern = 'crosshatch';
      wallGenerator = analysis.thinWallRisk > 65 ? 'arachne' : 'classic';
    }

    const mvsBudget = effectiveMvs * mvsFactor;
    const flowCapSpeed = calcFlowLimitedSpeed(layerHeight, lineWidth, mvsBudget);
    const printerCap = printer.maxSpeedMmS * filament.maxSpeedCapFactor * cal.speedScale;

    const tallDampening = isTall && isBedslinger ? 0.82 : 1.0;
    const accelMult = cal.accelScale * tallDampening;

    let outerWallSpeed: number;
    let innerWallSpeed: number;
    let infillSpeed: number;
    let defaultAccel: number;
    let outerWallAccel: number;
    let travelSpeed: number;

    if (mode === 'slow') {
      outerWallSpeed = roundTo5(clamp(Math.min(flowCapSpeed * 0.62, printerCap * 0.28, 95) * tallDampening, 20, 110));
      innerWallSpeed = roundTo5(clamp(Math.min(flowCapSpeed * 0.82, printerCap * 0.42, 150) * tallDampening, 30, 180));
      infillSpeed = roundTo5(clamp(Math.min(flowCapSpeed, printerCap * 0.5, 180) * tallDampening, 35, 220));
      defaultAccel = roundTo100(clamp(printer.maxAccelMmS2 * 0.36 * accelMult, 600, 4500));
      outerWallAccel = roundTo100(clamp(printer.maxAccelMmS2 * 0.22 * accelMult, 500, 2400));
      travelSpeed = roundTo5(clamp(printer.maxSpeedMmS * 0.68, 120, 420));
    } else if (mode === 'medium') {
      outerWallSpeed = roundTo5(clamp(Math.min(flowCapSpeed * 0.78, printerCap * 0.46, 175) * tallDampening, 35, 195));
      innerWallSpeed = roundTo5(clamp(Math.min(flowCapSpeed * 0.96, printerCap * 0.68, 280) * tallDampening, 45, 310));
      infillSpeed = roundTo5(clamp(Math.min(flowCapSpeed, printerCap * 0.76, 330) * tallDampening, 50, 360));
      defaultAccel = roundTo100(clamp(printer.maxAccelMmS2 * 0.62 * accelMult, 900, 10000));
      outerWallAccel = roundTo100(clamp(printer.maxAccelMmS2 * 0.34 * accelMult, 700, 4200));
      travelSpeed = roundTo5(clamp(printer.maxSpeedMmS * 0.86, 150, 560));
    } else {
      outerWallSpeed = roundTo5(clamp(Math.min(flowCapSpeed * 0.92, printerCap * 0.78) * tallDampening, 45, printerCap));
      innerWallSpeed = roundTo5(clamp(Math.min(flowCapSpeed, printerCap * 0.92) * tallDampening, 55, printerCap));
      infillSpeed = roundTo5(clamp(Math.min(flowCapSpeed * 1.04, printerCap * 0.98) * tallDampening, 65, printerCap));
      defaultAccel = roundTo100(clamp(printer.maxAccelMmS2 * 0.95 * accelMult, 1200, printer.maxAccelMmS2));
      outerWallAccel = roundTo100(clamp(printer.maxAccelMmS2 * 0.64 * accelMult, 900, printer.maxAccelMmS2 * 0.75));
      travelSpeed = roundTo5(clamp(printer.maxSpeedMmS, 180, 900));
    }

    const overhangSpeed50 = mode === 'slow' ? 25 : mode === 'medium' ? 35 : 45;
    const bridgeSpeed = mode === 'slow' ? 28 : mode === 'medium' ? 38 : 48;
    const initialLayerSpeed = mode === 'slow' ? 28 : mode === 'medium' ? 42 : 55;
    const supportType = 'tree(auto)';
    const brimType = needsBrim ? 'outer_only' : 'no_brim';
    const baseRetract = isBowden ? filament.retractionMm + 3.2 : filament.retractionMm;
    const retractionLen = Number(Math.max(0.2, baseRetract + cal.retractionDeltaMm).toFixed(2));

    // Print time & filament mass physics model
    const shellThicknessMm = wallLoops * lineWidth;
    const shellVolCm3 = Math.min(
      analysis.volumeCm3 * 0.86,
      analysis.surfaceAreaCm2 * (shellThicknessMm / 10) * 0.88
    );
    const interiorVolCm3 = Math.max(0, analysis.volumeCm3 - shellVolCm3);
    const infillVolCm3 = interiorVolCm3 * (infillDensity / 100);
    const supportVolCm3 = needsSupport
      ? analysis.volumeCm3 * (Math.max(analysis.overhangPercent55, 4) / 100) * 0.34
      : 0;
    const totalPlasticCm3 = shellVolCm3 + infillVolCm3 + supportVolCm3;
    const estimatedWeightGrams = Number((totalPlasticCm3 * filament.densityGCm3).toFixed(1));

    const avgEffectiveSpeed = outerWallSpeed * 0.35 + innerWallSpeed * 0.35 + infillSpeed * 0.3;
    const avgFlowMm3S = Math.min(
      mvsBudget,
      avgEffectiveSpeed * layerHeight * lineWidth * (mode === 'fast' ? 0.7 : mode === 'medium' ? 0.62 : 0.54)
    );
    const extrusionSeconds = (totalPlasticCm3 * 1000) / Math.max(1.2, avgFlowMm3S);
    const numLayers = Math.max(1, Math.ceil(analysis.dimensions.z / layerHeight));
    const overheadSeconds = numLayers * (mode === 'fast' ? 0.62 : mode === 'medium' ? 0.88 : 1.25) + 180;
    const estimatedMinutes = Math.max(5, Math.round((extrusionSeconds + overheadSeconds) / 60));

    // Context-rich Turkish AI explanations
    if (mode === 'slow') {
      reasons.push(
        `${layerHeight} mm ince katman + ${outerWallSpeed} mm/s dış duvar ve ${outerWallAccel} mm/s² ivme ile katman çizgileri ve köşe titreşimi (VFA) minimuma çekildi.`
      );
      reasons.push(
        `Arachne değişken duvar üreteci aktif (yüzey hassasiyeti %${Math.round(neural.surfaceSensitivity * 100)}, ince duvar riski ${analysis.thinWallRisk}/100).`
      );
    } else if (mode === 'medium') {
      reasons.push(
        `Dış duvar ${outerWallSpeed} mm/s ile kaliteli tutulurken iç duvar (${innerWallSpeed} mm/s) ve dolgu (${infillSpeed} mm/s) hızlandırıldı.`
      );
      reasons.push(
        `${printer.model} + ${filament.type} için ${effectiveMvs} mm³/s akış tavanının %${Math.round(mvsFactor * 100)}'i güvenli kullanıldı.`
      );
    } else {
      reasons.push(
        `${printer.model} fiziksel sınırına (${mvsBudget.toFixed(1)}/${effectiveMvs} mm³/s akış, ${defaultAccel} mm/s² ivme) optimize edildi; ${layerHeight} mm katman ve ${lineWidth.toFixed(2)} mm hat ile geçiş sayısı azaltıldı.`
      );
      reasons.push(
        `Crosshatch (%${infillDensity}) çaprazsız hızlı dolgu ile nozul sürtme riski olmadan maksimum hıza çıkıldı.`
      );
    }

    if (needsSupport) {
      reasons.push(
        `Sinir ağı destek güveni %${Math.round(clamp(supportScore, 0, 1) * 100)} (45°+ sarkma %${analysis.overhangPercent45}${analysis.hasBridges ? ', köprü mevcut' : ''}) — Organik Ağaç Destek (Tree Auto) açıldı.`
      );
    } else {
      reasons.push(
        `Desteksiz baskıya uygun (55°+ sarkma %${analysis.overhangPercent55}) — destek kapatılarak yüzey temizliği ve zaman korundu.`
      );
    }

    if (needsBrim) {
      reasons.push(
        `Stabilite skoru ${analysis.stabilityScore}/100 (temas %${Math.round(analysis.bedContactRatio * 100)}) — devrilme/kalkma önlemi olarak 5 mm Dış Brim eklendi.`
      );
    }

    if (filament.type === 'ABS' && !printer.enclosed) {
      reasons.push(
        `Uyarı: ${printer.model} açık kasa olduğu için ABS/ASA baskıda hava akımından koruyun (Dış Brim otomatik açıldı).`
      );
    }

    if (cal.feedbackCount > 0) {
      reasons.push(`Kendi kendine öğrenen yazıcı kalibrasyonu aktif: ${cal.lastFeedbackLabel}.`);
    }

    const cleanModel = analysis.fileName.replace(/\.[^/.]+$/, '').slice(0, 26);
    const modeLabelTr = mode === 'slow' ? 'Yavas_Kalite' : mode === 'medium' ? 'Orta_Dengeli' : 'Hizli_Max';
    const orcaProfileName = `OrcaFlow ${modeLabelTr} (${cleanModel}) @${printer.shortName}`;

    const orcaJson: Record<string, unknown> = {
      type: 'process',
      from: 'User',
      name: orcaProfileName,
      print_settings_id: orcaProfileName,
      inherits: printer.orcaInherits[mode],
      version: '2.3.2.75',
      layer_height: String(layerHeight),
      initial_layer_print_height: String(Math.max(0.2, layerHeight)),
      line_width: String(Number(lineWidth.toFixed(2))),
      outer_wall_line_width: String(Number(lineWidth.toFixed(2))),
      inner_wall_line_width: String(Number((lineWidth * 1.05).toFixed(2))),
      wall_loops: String(wallLoops),
      wall_generator: wallGenerator,
      top_shell_layers: String(topShells),
      bottom_shell_layers: String(bottomShells),
      sparse_infill_density: `${infillDensity}%`,
      sparse_infill_pattern: infillPattern,
      outer_wall_speed: String(outerWallSpeed),
      inner_wall_speed: String(innerWallSpeed),
      sparse_infill_speed: String(infillSpeed),
      internal_solid_infill_speed: String(innerWallSpeed),
      top_surface_speed: String(Math.min(outerWallSpeed, 120)),
      initial_layer_speed: String(initialLayerSpeed),
      initial_layer_infill_speed: String(Math.round(initialLayerSpeed * 1.5)),
      travel_speed: String(travelSpeed),
      bridge_speed: String(bridgeSpeed),
      overhang_3_4_speed: String(overhangSpeed50),
      default_acceleration: String(defaultAccel),
      outer_wall_acceleration: String(outerWallAccel),
      inner_wall_acceleration: String(Math.round(defaultAccel * 0.85)),
      initial_layer_acceleration: '600',
      enable_support: needsSupport ? '1' : '0',
      support_type: supportType,
      support_threshold_angle: severeOverhang ? '42' : '45',
      brim_type: brimType,
      brim_width: needsBrim ? '5' : '0',
      seam_position: mode === 'slow' ? 'back' : 'aligned',
      reduce_crossing_wall: mode === 'fast' ? '0' : '1',
      elefant_foot_compensation: '0.15',
      retraction_length: [String(retractionLen)],
      print_extruder_id: ['1'],
      print_extruder_variant: [printer.extruder],
    };

    const meta =
      mode === 'slow'
        ? {
            title: 'Yavaş · Maksimum Kalite',
            subtitle: 'Pürüzsüz yüzey, ince katmanlar ve keskin detaylar',
            badge: 'Kalite Odaklı',
            accentColor: 'blue' as const,
            qualityScore: isDetailed ? 98 : 96,
            speedScore: 42,
            strengthScore: isMechanical ? 94 : 89,
            summary: 'Görsel parçalar, figürler ve kusursuz yüzey isteyen baskılar için.',
          }
        : mode === 'medium'
        ? {
            title: 'Orta · Akıllı Denge',
            subtitle: 'Kaliteyi bozmadan optimize edilmiş hızlanma',
            badge: 'AI Önerilen',
            accentColor: 'green' as const,
            qualityScore: 91,
            speedScore: 78,
            strengthScore: 87,
            summary: 'Dış yüzeyi koruyup iç yapıyı hızlandıran en verimli günlük profil.',
          }
        : {
            title: 'Hızlı · Maksimum Performans',
            subtitle: `${printer.model} fiziksel akış ve ivme sınırında baskı`,
            badge: 'Maksimum Hız',
            accentColor: 'orange' as const,
            qualityScore: 75,
            speedScore: 98,
            strengthScore: 76,
            summary: 'Hızlı prototipler ve acil baskılar için yazıcının tam potansiyeli.',
          };

    return {
      mode,
      ...meta,
      estimatedMinutes,
      timeSavedPercent: 0,
      estimatedWeightGrams,
      aiReasons: reasons,
      keyMetrics: {
        layerHeight,
        outerWallSpeed,
        innerWallSpeed,
        infillSpeed,
        initialLayerSpeed,
        defaultAccel,
        outerWallAccel,
        infillDensity,
        infillPattern,
        wallLoops,
        wallGenerator,
        supportEnabled: needsSupport,
        supportType: needsSupport ? 'Ağaç (Otomatik)' : 'Kapalı',
        brimType: needsBrim ? 'Dış Brim (5 mm)' : 'Gerekmiyor',
        maxVolumetricFlowUsed: Number(mvsBudget.toFixed(1)),
        maxVolumetricFlowLimit: effectiveMvs,
        flowUtilizationPercent: Math.round((mvsBudget / effectiveMvs) * 100),
      },
      orcaProfileName,
      orcaJson,
    };
  });

  const slowMinutes = rawPresets[0].estimatedMinutes;
  const presets = rawPresets.map((p) => ({
    ...p,
    timeSavedPercent:
      p.mode === 'slow' ? 0 : Math.max(0, Math.round(((slowMinutes - p.estimatedMinutes) / slowMinutes) * 100)),
  }));

  return {
    neural,
    presets,
    effectiveMvs,
    calibrationActive: cal.feedbackCount > 0,
  };
}
