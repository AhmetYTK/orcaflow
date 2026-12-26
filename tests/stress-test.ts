import { FILAMENTS, PRINTERS } from '../src/data/printers.ts';
import { generateRecommendations } from '../src/engine/aiAdvisor.ts';
import { applyPrintFeedback, DEFAULT_WEIGHTS, FEEDBACK_OPTIONS } from '../src/engine/calibrationMemory.ts';
import { askLocalCopilot } from '../src/engine/localCopilot.ts';
import type { SlicerTarget } from '../src/engine/slicerProfiles.ts';
import type { MeshAnalysis } from '../src/engine/meshAnalyzer.ts';

// Mock localStorage for Node environment
const memStore = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => {
    memStore.set(k, v);
  },
  removeItem: (k: string) => {
    memStore.delete(k);
  },
  clear: () => memStore.clear(),
  key: () => null,
  length: 0,
};

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

const ARCHETYPES: Omit<MeshAnalysis, 'geometry'>[] = [
  {
    fileName: 'Ortak_Boru_V4.3mf',
    fileFormat: '3MF',
    partCount: 1,
    plates: [{ id: 1, name: 'Tabla 1', partCount: 1 }],
    activePlateId: 1,
    triangleCount: 17408,
    dimensions: { x: 13.9, y: 13.9, z: 60.0 },
    volumeCm3: 1.29,
    surfaceAreaCm2: 34.2,
    horizontalSkinAreaMm2: 297,
    bedContactAreaMm2: 148.5,
    bedPerimeterMm: 43.7,
    bedContactRatio: 0.77,
    overhangPercent45: 0,
    overhangPercent55: 0,
    supportShadowVolumeCm3: 0,
    bridgeAreaMm2: 0,
    hasBridges: false,
    thinWallRisk: 93,
    stabilityScore: 42,
    centerOfMassZRatio: 0.51,
    aspectRatio: 4.32,
    detailScore: 100,
    avgSegmentLengthMm: 4.0,
    layerSamples: [],
    modelCategory: 'figurine',
    fitsOnBed: true,
    analysisTimeMs: 4.2,
  },
  {
    fileName: 'Organik_Heykel.stl',
    fileFormat: 'STL',
    partCount: 1,
    plates: [{ id: 1, name: 'Tabla 1', partCount: 1 }],
    activePlateId: 1,
    triangleCount: 24500,
    dimensions: { x: 68, y: 68, z: 74 },
    volumeCm3: 48.5,
    surfaceAreaCm2: 186.4,
    horizontalSkinAreaMm2: 2600,
    bedContactAreaMm2: 1520,
    bedPerimeterMm: 140,
    bedContactRatio: 0.33,
    overhangPercent45: 24.5,
    overhangPercent55: 11.2,
    supportShadowVolumeCm3: 32.0,
    bridgeAreaMm2: 26,
    hasBridges: true,
    thinWallRisk: 38,
    stabilityScore: 84,
    centerOfMassZRatio: 0.49,
    aspectRatio: 1.09,
    detailScore: 82,
    avgSegmentLengthMm: 5.5,
    layerSamples: [],
    modelCategory: 'figurine',
    fitsOnBed: true,
    analysisTimeMs: 8.1,
  },
  {
    fileName: 'Mekanik_Rulman_Govdesi.stl',
    fileFormat: 'STL',
    partCount: 1,
    plates: [{ id: 1, name: 'Tabla 1', partCount: 1 }],
    activePlateId: 1,
    triangleCount: 2840,
    dimensions: { x: 96, y: 68, z: 52 },
    volumeCm3: 92.4,
    surfaceAreaCm2: 210.0,
    horizontalSkinAreaMm2: 8240,
    bedContactAreaMm2: 4120,
    bedPerimeterMm: 290,
    bedContactRatio: 0.63,
    overhangPercent45: 1.2,
    overhangPercent55: 0.0,
    supportShadowVolumeCm3: 0.4,
    bridgeAreaMm2: 0,
    hasBridges: false,
    thinWallRisk: 18,
    stabilityScore: 96,
    centerOfMassZRatio: 0.42,
    aspectRatio: 0.76,
    detailScore: 28,
    avgSegmentLengthMm: 14.0,
    layerSamples: [],
    modelCategory: 'mechanical',
    fitsOnBed: true,
    analysisTimeMs: 2.3,
  },
  {
    fileName: 'Kopru_ve_Stabilite_Kulesi.3mf',
    fileFormat: '3MF',
    partCount: 1,
    plates: [{ id: 1, name: 'Tabla 1', partCount: 1 }],
    activePlateId: 1,
    triangleCount: 5120,
    dimensions: { x: 74, y: 20, z: 112 },
    volumeCm3: 31.8,
    surfaceAreaCm2: 164.0,
    horizontalSkinAreaMm2: 1850,
    bedContactAreaMm2: 480,
    bedPerimeterMm: 128,
    bedContactRatio: 0.32,
    overhangPercent45: 14.0,
    overhangPercent55: 7.5,
    supportShadowVolumeCm3: 48.0,
    bridgeAreaMm2: 420,
    hasBridges: true,
    thinWallRisk: 52,
    stabilityScore: 34,
    centerOfMassZRatio: 0.61,
    aspectRatio: 5.6,
    detailScore: 44,
    avgSegmentLengthMm: 11.0,
    layerSamples: [],
    modelCategory: 'architectural',
    fitsOnBed: true,
    analysisTimeMs: 3.0,
  },
];

async function runTests() {
  console.log(`\n=== OrcaFlow Çift Dilimleyici (OrcaSlicer + Bambu Studio) Stres Testi ===`);
  console.log(`Toplam Yazıcı: ${PRINTERS.length} | Filament: ${FILAMENTS.length} | Dilimleyici: 2 (Orca + Bambu)`);

  // 1. Validate Printer Database Integrity
  const ids = new Set<string>();
  for (const p of PRINTERS) {
    assert(!ids.has(p.id), `Duplicate printer id: ${p.id}`);
    ids.add(p.id);
    assert(p.buildVolume.x >= 100 && p.buildVolume.y >= 100 && p.buildVolume.z >= 100, `Invalid volume: ${p.id}`);
    assert(p.maxSpeedMmS >= 80 && p.maxAccelMmS2 >= 500, `Invalid kinematics limits: ${p.id}`);
    assert(p.maxVolumetricFlowHyperPla >= p.maxVolumetricFlowStdPla, `Hyper MVS < Std MVS: ${p.id}`);
  }
  assert(PRINTERS.some((p) => p.id === 'bambulab-a2l'), 'Bambu Lab A2L missing!');
  console.log(`✓ [1/5] ${PRINTERS.length} yazıcı (Bambu Lab A2L dahil) doğrulandı.`);

  // 2. Dual-Slicer Matrix Stress Test: All Printers x Filaments x Nozzles x Archetypes x 2 Slicers
  const nozzles = [0.2, 0.4, 0.6];
  const targets: SlicerTarget[] = ['orca', 'bambu'];
  let totalCombos = 0;

  for (const target of targets) {
    for (const printer of PRINTERS) {
      for (const filament of FILAMENTS) {
        for (const nozzle of nozzles) {
          for (const arch of ARCHETYPES) {
            totalCombos++;
            const bundle = generateRecommendations(
              printer,
              filament,
              arch as unknown as MeshAnalysis,
              nozzle,
              undefined,
              target
            );
            const [slow, med, fast] = bundle.presets;

            // Neural outputs in [0, 1]
            for (const v of [
              bundle.neural.surfaceSensitivity,
              bundle.neural.speedHeadroom,
              bundle.neural.supportConfidence,
              bundle.neural.adhesionRisk,
            ]) {
              assert(Number.isFinite(v) && v >= 0 && v <= 1, `Neural output out of range: ${v}`);
            }

            // Overhang physics invariants
            if (arch.overhangPercent45 === 0 && !arch.hasBridges) {
              assert(!med.keyMetrics.supportEnabled, `Zero-overhang triggered support on ${printer.id}/${target}`);
            }
            if (arch.overhangPercent55 >= 7) {
              assert(med.keyMetrics.supportEnabled, `High-overhang missed support on ${printer.id}/${target}`);
            }

            // Schema & physics validation per slicer target
            for (const pr of bundle.presets) {
              assert(Number.isFinite(pr.estimatedMinutes) && pr.estimatedMinutes >= 5, `Bad minutes`);
              assert(Number.isFinite(pr.estimatedWeightGrams) && pr.estimatedWeightGrams > 0, `Bad weight`);
              assert(pr.keyMetrics.flowUtilizationPercent <= 100, `Flow > 100% on ${printer.id}`);
              assert(pr.orcaJson.type === 'process' && pr.orcaJson.from === 'User', `Invalid header`);
              assert(typeof pr.orcaJson.layer_height === 'string', `layer_height must be string`);

              if (target === 'bambu') {
                assert(pr.orcaJson.retraction_length === undefined, `Bambu process JSON must not include retraction_length`);
                assert(pr.orcaJson.print_extruder_variant === undefined, `Bambu process JSON must not include print_extruder_variant`);
                assert(pr.orcaJson.is_custom_defined === '0', `Bambu process JSON missing is_custom_defined`);
                assert(Array.isArray(pr.orcaJson.compatible_printers), `Bambu process JSON missing compatible_printers`);
                assert(pr.orcaJson.sparse_infill_pattern !== 'crosshatch', `Bambu JSON must not use crosshatch`);
                if (printer.brand === 'Bambu Lab') {
                  assert(String(pr.orcaJson.inherits).includes('@BBL'), `Bambu printer inherits must reference @BBL`);
                }
              } else {
                assert(Array.isArray(pr.orcaJson.retraction_length), `Orca JSON missing retraction_length`);
                assert(Array.isArray(pr.orcaJson.print_extruder_variant), `Orca JSON missing print_extruder_variant`);
              }
            }

            // Monotonic ordering: slow >= medium >= fast minutes, fast >= medium >= slow wall speeds
            assert(
              slow.estimatedMinutes >= med.estimatedMinutes && med.estimatedMinutes >= fast.estimatedMinutes,
              `Non-monotonic times on ${printer.id}/${target}/${filament.id}/${nozzle}`
            );
            assert(
              fast.keyMetrics.outerWallSpeed >= med.keyMetrics.outerWallSpeed &&
                med.keyMetrics.outerWallSpeed >= slow.keyMetrics.outerWallSpeed,
              `Non-monotonic outer wall speed on ${printer.id}/${target}/${filament.id}/${nozzle}`
            );
          }
        }
      }
    }
  }
  console.log(`✓ [2/5] ${totalCombos.toLocaleString('tr-TR')} çift dilimleyici (Orca + Bambu) AI & şema kombinasyonu 0 hata ile geçti.`);

  // 3. Self-Learning Calibration Feedback Test
  let cal = DEFAULT_WEIGHTS('bambulab-a2l');
  for (const fb of FEEDBACK_OPTIONS) {
    cal = applyPrintFeedback(cal, fb.id);
    assert(cal.speedScale >= 0.72 && cal.speedScale <= 1.12, `Speed scale out of clamp`);
    assert(cal.accelScale >= 0.62 && cal.accelScale <= 1.1, `Accel scale out of clamp`);
    assert(cal.flowSafetyScale >= 0.72 && cal.flowSafetyScale <= 1.08, `Flow scale out of clamp`);
  }
  console.log(`✓ [3/5] Kendi kendine öğrenen kalibrasyon (${FEEDBACK_OPTIONS.length} geri bildirim) doğrulandı.`);

  // 4. Local Copilot Dual-Slicer Q&A Test
  const a2l = PRINTERS.find((p) => p.id === 'bambulab-a2l')!;
  const hyperPla = FILAMENTS.find((f) => f.id === 'pla-hyper')!;
  const sampleBundle = generateRecommendations(a2l, hyperPla, ARCHETYPES[1] as unknown as MeshAnalysis, 0.4, cal, 'bambu');
  const queries = [
    'Neden destek açtın?',
    'Hızlı modda akış yeter mi?',
    'OrcaSlicer vs Bambu Studio farkı?',
    'Köşelerde iz oluyor',
    'Tabladan kalkıyor',
    'İpliklenme var',
    'API olmadan nasıl çalışıyor?',
  ];
  for (const q of queries) {
    const res = await askLocalCopilot(
      q,
      {
        printer: a2l,
        filament: hyperPla,
        analysis: ARCHETYPES[1] as unknown as MeshAnalysis,
        advisor: sampleBundle,
        calibration: cal,
        slicerTarget: 'bambu',
      },
      false
    );
    assert(res.text.length > 60, `Copilot answer too short for: ${q}`);
    if (q.includes('fark')) {
      assert(res.text.includes('Bambu Studio') && res.text.includes('OrcaSlicer'), 'Dual-slicer diff answer missing context');
    }
  }
  console.log(`✓ [4/5] Yerel Baskı Asistanı (${queries.length} Türkçe + Bambu Studio senaryosu) doğrulandı.`);

  console.log(`✓ [5/5] Temel AI & şema doğrulaması tamamlandı.\n`);
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
