import { FilamentSpec, PrinterSpec } from '../data/printers';
import { MeshAnalysis } from './meshAnalyzer';
import { NeuralInferenceOutput, runLocalNeuralInference } from './localNeuralEngine';
import { DEFAULT_WEIGHTS, PrinterCalibrationWeights } from './calibrationMemory';
import {
  buildSlicerProcessJson,
  resolveInfillPattern,
  resolveSlicerInherits,
  SlicerTarget,
} from './slicerProfiles';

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
  slicerTarget: SlicerTarget;
}

export interface AdvisorBundle {
  neural: NeuralInferenceOutput;
  presets: PrintPresetRecommendation[];
  effectiveMvs: number;
  calibrationActive: boolean;
  slicerTarget: SlicerTarget;
}

function clamp(val: number, min: number, max: number): number {
  const lo = Math.min(min, max);
  return Math.max(lo, Math.min(max, val));
}

function roundTo5(val: number, maxCap = Infinity): number {
  const rounded = Math.max(10, Math.round(val / 5) * 5);
  return Math.min(Math.floor(maxCap), rounded);
}

function roundTo100(val: number, maxCap = Infinity): number {
  const rounded = Math.max(400, Math.round(val / 100) * 100);
  return Math.min(Math.floor(maxCap), rounded);
}

/**
 * Computes real trapezoidal acceleration-limited average speed over a segment of length segLenMm.
 * Prevents unrealistic time estimates on detailed/curved/small parts where the nozzle never reaches cruise speed.
 */
function calcEffectiveKinematicSpeed(
  targetSpeedMmS: number,
  accelMmS2: number,
  segLenMm: number,
  volumetricCapMmS: number
): number {
  const v = Math.min(targetSpeedMmS, volumetricCapMmS);
  if (v <= 10) return Math.max(8, v);
  const a = Math.max(400, accelMmS2);
  const d = Math.max(1.2, segLenMm);
  // Klipper / Bambu Lookahead + Square Corner Velocity maintains smooth cornering speed
  const vj = Math.min(v * 0.48, Math.max(10, Math.sqrt(a) * 0.22));
  const dRamp = (v * v - vj * vj) / a;

  if (d >= dRamp) {
    const tRamp = (2 * (v - vj)) / a;
    const tCruise = (d - dRamp) / v;
    return Math.max(10, d / (tRamp + tCruise));
  }
  const vPeak = Math.sqrt(vj * vj + a * d);
  const tTri = (2 * (vPeak - vj)) / a;
  return Math.max(10, d / Math.max(0.001, tTri));
}

function sampleLayerProfileAtZ(
  samples: MeshAnalysis['layerSamples'],
  zMm: number,
  heightMm: number
): { perimeterMm: number; areaMm2: number; islands: number } {
  if (!samples || samples.length === 0 || zMm < 0 || zMm > heightMm) {
    return { perimeterMm: 0, areaMm2: 0, islands: 0 };
  }
  const fIdx = (zMm / Math.max(0.1, heightMm)) * samples.length - 0.5;
  const i0 = clamp(Math.floor(fIdx), 0, samples.length - 1);
  const i1 = clamp(i0 + 1, 0, samples.length - 1);
  const t = clamp(fIdx - i0, 0, 1);
  const s0 = samples[i0];
  const s1 = samples[i1];
  return {
    perimeterMm: s0.perimeterMm + (s1.perimeterMm - s0.perimeterMm) * t,
    areaMm2: s0.areaMm2 + (s1.areaMm2 - s0.areaMm2) * t,
    islands: Math.round(s0.islandEstimate + (s1.islandEstimate - s0.islandEstimate) * t),
  };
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
  calibration?: PrinterCalibrationWeights,
  slicerTarget: SlicerTarget = 'orca'
): AdvisorBundle {
  const cal = calibration || DEFAULT_WEIGHTS(printer.id);
  const neural = runLocalNeuralInference(printer, filament, analysis);
  const isBedslinger =
    printer.kinematics.startsWith('Bedslinger') || printer.kinematics.startsWith('CoreXZ');
  const isBowden = printer.extruder === 'Bowden Standard';

  const isTpu = filament.type === 'TPU';
  const rawMvs =
    filament.type === 'Hyper PLA'
      ? printer.maxVolumetricFlowHyperPla
      : printer.maxVolumetricFlowStdPla * filament.flowMultiplier;

  // Nozzle orifice physics: 0.2 mm nozzle generates ~8x higher back-pressure than 0.4 mm!
  const nozzleFlowScale =
    nozzleDiameter <= 0.25 ? 0.24 : nozzleDiameter >= 0.55 ? 1.18 : 1.0;
  const nozzleAdjustedMvs =
    nozzleDiameter <= 0.25
      ? Math.min(4.5, rawMvs * nozzleFlowScale)
      : rawMvs * nozzleFlowScale;
  const tpuCappedMvs = isTpu ? Math.min(4.5, nozzleAdjustedMvs) : nozzleAdjustedMvs;
  const effectiveMvs = Math.max(
    nozzleDiameter <= 0.25 ? 1.5 : 3.0,
    Number((tpuCappedMvs * cal.flowSafetyScale).toFixed(1))
  );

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
      topShells = clamp(Math.ceil(0.9 / layerHeight), 5, 10);
      bottomShells = clamp(Math.ceil(0.8 / layerHeight), 4, 10);
      infillDensity = isMechanical ? 25 : 15;
      infillPattern = 'gyroid';
      wallGenerator = 'arachne';
    } else if (mode === 'medium') {
      layerHeight = Number(((isDetailed ? 0.16 : 0.2) * nozzleScale).toFixed(2));
      lineWidth = nozzleDiameter * 1.05;
      mvsFactor = 0.8 + neural.speedHeadroom * 0.08;
      wallLoops = isMechanical ? 3 : 3;
      topShells = clamp(Math.ceil(0.8 / layerHeight), 4, 9);
      bottomShells = clamp(Math.ceil(0.7 / layerHeight), 4, 9);
      infillDensity = isMechanical ? 20 : 15;
      infillPattern = 'gyroid';
      wallGenerator = needsArachne ? 'arachne' : 'classic';
    } else {
      layerHeight = Number(((isDetailed ? 0.2 : 0.24) * nozzleScale).toFixed(2));
      lineWidth = nozzleDiameter * 1.12;
      mvsFactor = clamp(0.93 + neural.speedHeadroom * 0.05, 0.9, 0.98);
      wallLoops = isMechanical ? 3 : 2;
      topShells = clamp(Math.ceil(0.65 / layerHeight), 3, 7);
      bottomShells = clamp(Math.ceil(0.6 / layerHeight), 3, 7);
      infillDensity = isMechanical ? 15 : 10;
      infillPattern = resolveInfillPattern('fast', slicerTarget);
      wallGenerator = analysis.thinWallRisk > 65 ? 'arachne' : 'classic';
    }

    const mvsBudget = effectiveMvs * mvsFactor;
    const flowCapSpeed = calcFlowLimitedSpeed(layerHeight, lineWidth, mvsBudget);
    const nozzleSpeedCap = nozzleDiameter <= 0.25 ? 160 : Infinity;
    const tpuSpeedCap = isTpu ? 55 : Infinity;
    const printerCap = Math.min(
      printer.maxSpeedMmS,
      printer.maxSpeedMmS * filament.maxSpeedCapFactor * cal.speedScale,
      nozzleSpeedCap,
      tpuSpeedCap
    );
    const maxAccelPhysical = isTpu
      ? Math.min(printer.maxAccelMmS2, 3000)
      : printer.maxAccelMmS2;
    const maxOuterAccelPhysical = isTpu
      ? Math.min(printer.maxAccelMmS2 * 0.75, 1800)
      : printer.maxAccelMmS2 * 0.75;

    const tallDampening = isTall && isBedslinger ? 0.82 : 1.0;
    const accelMult = cal.accelScale * tallDampening;

    let outerWallSpeed: number;
    let innerWallSpeed: number;
    let infillSpeed: number;
    let defaultAccel: number;
    let outerWallAccel: number;
    let travelSpeed: number;

    if (mode === 'slow') {
      outerWallSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed * 0.62, printerCap * 0.55, isTpu ? 30 : 95) * tallDampening, 15, Math.min(110, printerCap)),
        printerCap
      );
      innerWallSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed * 0.82, printerCap * 0.72, isTpu ? 35 : 150) * tallDampening, 20, Math.min(180, printerCap)),
        printerCap
      );
      infillSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed, printerCap * 0.8, isTpu ? 40 : 180) * tallDampening, 25, Math.min(220, printerCap)),
        printerCap
      );
      defaultAccel = roundTo100(clamp(maxAccelPhysical * 0.36 * accelMult, 500, Math.min(4500, maxAccelPhysical)), maxAccelPhysical);
      outerWallAccel = roundTo100(clamp(maxAccelPhysical * 0.22 * accelMult, 400, Math.min(2400, maxOuterAccelPhysical)), maxOuterAccelPhysical);
      const travelCap = isTpu ? Math.min(printer.maxSpeedMmS, 200) : Math.min(printer.maxSpeedMmS, 420);
      travelSpeed = roundTo5(clamp(printer.maxSpeedMmS * 0.68, 80, travelCap), travelCap);
    } else if (mode === 'medium') {
      outerWallSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed * 0.78, printerCap * 0.75, isTpu ? 40 : 175) * tallDampening, 20, Math.min(195, printerCap)),
        printerCap
      );
      innerWallSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed * 0.96, printerCap * 0.88, isTpu ? 45 : 280) * tallDampening, 25, Math.min(310, printerCap)),
        printerCap
      );
      infillSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed, printerCap * 0.92, isTpu ? 50 : 330) * tallDampening, 30, Math.min(360, printerCap)),
        printerCap
      );
      defaultAccel = roundTo100(clamp(maxAccelPhysical * 0.62 * accelMult, 700, Math.min(10000, maxAccelPhysical)), maxAccelPhysical);
      outerWallAccel = roundTo100(clamp(maxAccelPhysical * 0.34 * accelMult, 500, Math.min(4200, maxOuterAccelPhysical)), maxOuterAccelPhysical);
      const travelCap = isTpu ? Math.min(printer.maxSpeedMmS, 230) : Math.min(printer.maxSpeedMmS, 560);
      travelSpeed = roundTo5(clamp(printer.maxSpeedMmS * 0.86, 100, travelCap), travelCap);
    } else {
      outerWallSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed * 0.92, printerCap * 0.88, isTpu ? 45 : printerCap) * tallDampening, 25, printerCap),
        printerCap
      );
      innerWallSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed, printerCap * 0.95, isTpu ? 50 : printerCap) * tallDampening, 30, printerCap),
        printerCap
      );
      infillSpeed = roundTo5(
        clamp(Math.min(flowCapSpeed * 1.04, printerCap * 0.98, isTpu ? 55 : printerCap) * tallDampening, 35, printerCap),
        printerCap
      );
      defaultAccel = roundTo100(clamp(maxAccelPhysical * 0.95 * accelMult, 800, maxAccelPhysical), maxAccelPhysical);
      outerWallAccel = roundTo100(clamp(maxAccelPhysical * 0.64 * accelMult, 600, maxOuterAccelPhysical), maxOuterAccelPhysical);
      const travelCap = isTpu ? Math.min(printer.maxSpeedMmS, 250) : Math.min(printer.maxSpeedMmS, 900);
      travelSpeed = roundTo5(clamp(printer.maxSpeedMmS, 120, travelCap), travelCap);
    }

    const overhangSpeed50 = Math.min(outerWallSpeed, mode === 'slow' ? 25 : mode === 'medium' ? 35 : 45);
    const bridgeSpeed = Math.min(outerWallSpeed, mode === 'slow' ? 28 : mode === 'medium' ? 38 : 48);
    const initialLayerSpeed = isTpu
      ? mode === 'slow' ? 18 : mode === 'medium' ? 22 : 25
      : Math.min(outerWallSpeed, mode === 'slow' ? 28 : mode === 'medium' ? 42 : 55);
    const supportType = 'tree(auto)';
    const brimType = needsBrim ? 'outer_only' : 'no_brim';
    const baseRetract = isBowden
      ? isTpu
        ? 1.0
        : filament.retractionMm + 3.2
      : filament.retractionMm;
    const retractionLen = Number(
      clamp(baseRetract + cal.retractionDeltaMm, 0.2, isBowden && isTpu ? 1.5 : 8.0).toFixed(2)
    );

    // =========================================================================
    // Real Layer-by-Layer Filament Weight (g) & Trapezoidal Kinematic Time (min)
    // =========================================================================
    const initialLayerH = Number(
      Math.min(nozzleDiameter * 0.75, Math.max(nozzleDiameter * 0.5, layerHeight)).toFixed(2)
    );
    const innerLineW = Number((lineWidth * 1.05).toFixed(2));
    const topSurfaceSpeed = Math.min(outerWallSpeed, 120);
    const innerWallAccel = Math.round(defaultAccel * 0.85);
    const heightMm = Math.max(initialLayerH, analysis.dimensions.z);
    const numLayers =
      heightMm <= initialLayerH * 1.15
        ? 1
        : Math.max(1, Math.round((heightMm - initialLayerH) / layerHeight) + 1);

    const flowCapOuter = mvsBudget / (layerHeight * lineWidth);
    const flowCapInner = mvsBudget / (layerHeight * innerLineW);
    const flowCapFirst = mvsBudget / (initialLayerH * lineWidth);

    const segOuter = Math.max(14, analysis.avgSegmentLengthMm || 18.0);
    const segInfill = infillPattern === 'gyroid' ? 14 : Math.max(22, segOuter * 1.25);

    const effOuterV = calcEffectiveKinematicSpeed(outerWallSpeed, outerWallAccel, segOuter, flowCapOuter);
    const effInnerV = calcEffectiveKinematicSpeed(innerWallSpeed, innerWallAccel, segOuter * 1.2, flowCapInner);
    const effSkinV = calcEffectiveKinematicSpeed(topSurfaceSpeed, defaultAccel, segInfill, flowCapOuter);
    const effInfillV = calcEffectiveKinematicSpeed(infillSpeed, defaultAccel, segInfill, flowCapInner);
    const effFirstV = calcEffectiveKinematicSpeed(initialLayerSpeed, 600, segOuter, flowCapFirst);
    const effSupportV = calcEffectiveKinematicSpeed(Math.min(infillSpeed * 0.72, 160), defaultAccel, 10.0, flowCapInner);

    // Minimum layer time cooling slowdown (OrcaSlicer/Bambu slow_down_layer_time)
    const filamentCoolingBonus = filament.type === 'PLA' || filament.type === 'Hyper PLA' ? 0 : 2;
    const minLayerTimeSec = (mode === 'slow' ? 7 : mode === 'medium' ? 5 : 3.5) + filamentCoolingBonus;
    const overhangSlowFactor = 1 + (analysis.overhangPercent45 / 100) * 0.45;

    // Support column plastic & extrusion length distributed across layers
    const supportVolMm3 = needsSupport
      ? Math.max(0, (analysis.supportShadowVolumeCm3 || 0) * 1000 * 0.085)
      : 0;
    const supportPathTotalMm = supportVolMm3 / Math.max(0.02, layerHeight * lineWidth);
    const supportLenPerLayer = supportPathTotalMm / Math.max(1, numLayers * 0.72);

    // Brim & purge plastic
    const brimPerimMm = analysis.bedPerimeterMm || 2 * Math.sqrt(Math.PI * Math.max(10, analysis.bedContactAreaMm2));
    const brimWidthMm = needsBrim ? 5.0 : 0;
    const brimAreaMm2 = needsBrim ? brimPerimMm * brimWidthMm * 0.92 : 0;
    const brimVolMm3 = brimAreaMm2 * initialLayerH;
    const purgeVolMm3 = 350; // ~0.43g prime line + skirt/wipe

    // Exact horizontal skin budget derived directly from mesh upward/downward flat surfaces
    const skinLayersAvg = (topShells + bottomShells) * 0.5;
    const totalExpectedSkinVolMm3 =
      (analysis.horizontalSkinAreaMm2 || analysis.bedContactAreaMm2 * 2) * skinLayersAvg * layerHeight;

    const hasRealSamples = Array.isArray(analysis.layerSamples) && analysis.layerSamples.length > 0;
    const plateDiagMm = Math.hypot(analysis.dimensions.x, analysis.dimensions.y);
    const avgTravelHopMm = clamp(plateDiagMm * 0.28, 12, 95);
    const effTravelV = calcEffectiveKinematicSpeed(travelSpeed, defaultAccel, avgTravelHopMm, 999);

    let totalWallMm3 = 0;
    let totalCoreAvailMm3 = 0;
    let totalPrintSeconds = 0;

    if (hasRealSamples) {
      const layerCache: {
        lh: number;
        outerArea: number;
        innerArea: number;
        remAfterWalls: number;
        islands: number;
        isCapZone: boolean;
      }[] = [];

      const botThickMm = bottomShells * layerHeight;
      const topThickMm = topShells * layerHeight;
      let capZoneCoreMm3 = 0;

      for (let L = 0; L < numLayers; L++) {
        const lh = L === 0 ? initialLayerH : layerHeight;
        const z = L === 0 ? initialLayerH * 0.5 : initialLayerH + (L - 0.5) * layerHeight;
        const cur = sampleLayerProfileAtZ(analysis.layerSamples, z, heightMm);
        const A = cur.areaMm2;
        const P = cur.perimeterMm;
        const islands = Math.max(1, cur.islands || analysis.partCount || 1);

        const outerArea = Math.min(A, P * lineWidth);
        const remAfterOuter = Math.max(0, A - outerArea);
        const innerArea = Math.min(remAfterOuter, P * Math.max(0, wallLoops - 1) * innerLineW * 0.94);
        const remAfterWalls = Math.max(0, A - outerArea - innerArea);
        const isCapZone = z <= botThickMm || z >= heightMm - topThickMm;

        totalWallMm3 += (outerArea + innerArea) * lh;
        totalCoreAvailMm3 += remAfterWalls * lh;
        if (isCapZone) capZoneCoreMm3 += remAfterWalls * lh;

        layerCache.push({ lh, outerArea, innerArea, remAfterWalls, islands, isCapZone });
      }

      const actualSkinVolMm3 = Math.min(totalCoreAvailMm3, Math.max(capZoneCoreMm3, totalExpectedSkinVolMm3));
      const extraSkinRatio =
        totalCoreAvailMm3 > capZoneCoreMm3
          ? clamp((actualSkinVolMm3 - capZoneCoreMm3) / (totalCoreAvailMm3 - capZoneCoreMm3), 0, 0.45)
          : 0;

      let totalSkinMm3 = 0;
      let totalInfillMm3 = 0;

      for (let L = 0; L < numLayers; L++) {
        const row = layerCache[L];
        if (row.outerArea + row.innerArea + row.remAfterWalls <= 0.05) continue;

        const skinArea = row.isCapZone ? row.remAfterWalls : row.remAfterWalls * extraSkinRatio;
        const infillArea = Math.max(0, row.remAfterWalls - skinArea) * (infillDensity / 100);

        totalSkinMm3 += skinArea * row.lh;
        totalInfillMm3 += infillArea * row.lh;

        const outerLen = row.outerArea / lineWidth;
        const innerLen = row.innerArea / innerLineW;
        const skinLen = skinArea / lineWidth;
        const infillLen = infillArea / innerLineW;
        const supLen = L > 0 && L < numLayers * 0.85 ? supportLenPerLayer : 0;

        let tExtrude: number;
        if (L === 0) {
          const brimLen = brimAreaMm2 / lineWidth;
          tExtrude = (outerLen + innerLen + skinLen + infillLen + brimLen) / effFirstV;
        } else {
          tExtrude =
            (outerLen / effOuterV) * overhangSlowFactor +
            innerLen / effInnerV +
            skinLen / effSkinV +
            infillLen / effInfillV +
            supLen / effSupportV;
        }

        const hops = row.islands * 1.6 + (infillLen > 1 ? 1.0 : 0) + (supLen > 1 ? 1.5 : 0);
        const tTravel = hops * (avgTravelHopMm / effTravelV + 0.16) + 0.16;
        const tRawLayer = tExtrude + tTravel;

        const totalLayerPath = outerLen + innerLen + skinLen + infillLen + supLen;
        const tMaxSlowdown = totalLayerPath / 20 + tTravel;
        const tLayer =
          L === 0
            ? tRawLayer
            : Math.max(tRawLayer, Math.min(minLayerTimeSec, tMaxSlowdown));

        totalPrintSeconds += tLayer;
      }

      totalWallMm3 += totalSkinMm3 + totalInfillMm3;
    } else {
      const shellThicknessMm = wallLoops * lineWidth;
      const wallVolCm3 = Math.min(
        analysis.volumeCm3,
        analysis.surfaceAreaCm2 * (shellThicknessMm / 10) * 0.86
      );
      const skinVolCm3 = Math.min(
        Math.max(0, analysis.volumeCm3 - wallVolCm3),
        totalExpectedSkinVolMm3 / 1000
      );
      const infillVolCm3 = Math.max(0, analysis.volumeCm3 - wallVolCm3 - skinVolCm3) * (infillDensity / 100);
      totalWallMm3 = (wallVolCm3 + skinVolCm3 + infillVolCm3) * 1000;

      const totalPathMm = (totalWallMm3 + supportVolMm3 + brimVolMm3) / (layerHeight * lineWidth);
      const avgEffV = effOuterV * 0.35 + effInnerV * 0.35 + effInfillV * 0.3;
      const rawSec = totalPathMm / avgEffV + numLayers * 1.1;
      const minCoolSec = Math.min(numLayers * minLayerTimeSec, totalPathMm / 20 + numLayers * 0.7);
      totalPrintSeconds = Math.max(rawSec, minCoolSec);
    }

    // Cap part plastic volume at solid mesh volume (prevents thin-sheet rounding inflation)
    const maxSolidMm3 = analysis.volumeCm3 > 0 ? analysis.volumeCm3 * 1000 * 1.04 : Infinity;
    const cappedPartMm3 = Math.min(totalWallMm3, maxSolidMm3);
    const totalPlasticCm3 = (cappedPartMm3 + supportVolMm3 + brimVolMm3 + purgeVolMm3) / 1000;
    const estimatedWeightGrams = Number(Math.max(0.5, totalPlasticCm3 * filament.densityGCm3 * 1.03).toFixed(1));

    const startupSeconds = printer.brand === 'Bambu Lab' ? 330 : 270;
    const estimatedMinutes = Math.max(5, Math.round((totalPrintSeconds + startupSeconds) / 60));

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
        slicerTarget === 'bambu'
          ? `Bambu Studio uyumlu Adaptive Cubic (%${infillDensity}) hızlı dolgu seçilerek yüksek hızda çarpışma riski ortadan kaldırıldı.`
          : `Crosshatch (%${infillDensity}) çaprazsız hızlı dolgu ile nozul sürtme riski olmadan maksimum hıza çıkıldı.`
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

    if (isTpu && isBowden) {
      reasons.push(
        `Uyarı: ${printer.model} Bowden ekstrüderli olduğu için TPU baskıda tıkanma riskine karşı geri çekme ${retractionLen} mm ve hızlar güvenli tavanla sınırlandı.`
      );
    }

    if (cal.feedbackCount > 0) {
      reasons.push(`Kendi kendine öğrenen yazıcı kalibrasyonu aktif: ${cal.lastFeedbackLabel}.`);
    }

    const cleanModel = analysis.fileName.replace(/\.[^/.]+$/, '').slice(0, 24);
    const modeLabelTr = mode === 'slow' ? 'Yavas_Kalite' : mode === 'medium' ? 'Orta_Dengeli' : 'Hizli_Max';
    const slicerPrefix = slicerTarget === 'bambu' ? 'OrcaFlow Bambu' : 'OrcaFlow';
    const orcaProfileName = `${slicerPrefix} ${modeLabelTr} (${cleanModel}) @${printer.shortName}`;

    const orcaJson = buildSlicerProcessJson(
      {
        profileName: orcaProfileName,
        inherits: resolveSlicerInherits(printer, mode, slicerTarget, nozzleDiameter),
        nozzleDiameter,
        layerHeight,
        initialLayerHeight: initialLayerH,
        lineWidth,
        wallLoops,
        wallGenerator,
        topShells,
        bottomShells,
        infillDensity,
        infillPattern,
        outerWallSpeed,
        innerWallSpeed,
        infillSpeed,
        initialLayerSpeed,
        travelSpeed,
        bridgeSpeed,
        overhangSpeed50,
        defaultAccel,
        outerWallAccel,
        needsSupport,
        supportType,
        severeOverhang,
        brimType,
        needsBrim,
        mode,
        retractionLen,
        extruderVariant: printer.extruder,
      },
      slicerTarget
    );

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
      slicerTarget,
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
    slicerTarget,
  };
}
