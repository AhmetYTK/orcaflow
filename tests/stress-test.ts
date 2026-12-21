import { FILAMENTS, PRINTERS } from '../src/data/printers.ts';
import { generateRecommendations } from '../src/engine/aiAdvisor.ts';
import { applyPrintFeedback, DEFAULT_WEIGHTS, FEEDBACK_OPTIONS } from '../src/engine/calibrationMemory.ts';
import { askLocalCopilot } from '../src/engine/localCopilot.ts';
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

// 4 realistic 3D geometry archetypes (no Three.js WebGL needed for pure physics/AI matrix test)
const ARCHETYPES: Omit<MeshAnalysis, 'geometry'>[] = [
  {
    fileName: 'Ortak_Boru_V4.3mf',
    fileFormat: '3MF',
    triangleCount: 17408,
    dimensions: { x: 13.9, y: 13.9, z: 60.0 },
    volumeCm3: 1.29,
    surfaceAreaCm2: 34.2,
    bedContactAreaMm2: 148.5,
    bedContactRatio: 0.77,
    overhangPercent45: 0,
    overhangPercent55: 0,
    bridgeAreaMm2: 0,
    hasBridges: false,
    thinWallRisk: 93,
    stabilityScore: 42,
    centerOfMassZRatio: 0.51,
    aspectRatio: 4.32,
    detailScore: 100,
    modelCategory: 'figurine',
    fitsOnBed: true,
    analysisTimeMs: 4.2,
  },
  {
    fileName: 'Organik_Heykel.stl',
    fileFormat: 'STL',
    triangleCount: 24500,
    dimensions: { x: 68, y: 68, z: 74 },
    volumeCm3: 48.5,
    surfaceAreaCm2: 186.4,
    bedContactAreaMm2: 1520,
    bedContactRatio: 0.33,
    overhangPercent45: 24.5,
    overhangPercent55: 11.2,
    bridgeAreaMm2: 26,
    hasBridges: true,
    thinWallRisk: 38,
    stabilityScore: 84,
    centerOfMassZRatio: 0.49,
    aspectRatio: 1.09,
    detailScore: 82,
    modelCategory: 'figurine',
    fitsOnBed: true,
    analysisTimeMs: 8.1,
  },
  {
    fileName: 'Mekanik_Rulman_Govdesi.stl',
    fileFormat: 'STL',
    triangleCount: 2840,
    dimensions: { x: 96, y: 68, z: 52 },
    volumeCm3: 92.4,
    surfaceAreaCm2: 210.0,
    bedContactAreaMm2: 4120,
    bedContactRatio: 0.63,
    overhangPercent45: 1.2,
    overhangPercent55: 0.0,
    bridgeAreaMm2: 0,
    hasBridges: false,
    thinWallRisk: 18,
    stabilityScore: 96,
    centerOfMassZRatio: 0.42,
    aspectRatio: 0.76,
    detailScore: 28,
    modelCategory: 'mechanical',
    fitsOnBed: true,
    analysisTimeMs: 2.3,
  },
  {
    fileName: 'Kopru_ve_Stabilite_Kulesi.3mf',
    fileFormat: '3MF',
    triangleCount: 5120,
    dimensions: { x: 74, y: 20, z: 112 },
    volumeCm3: 31.8,
    surfaceAreaCm2: 164.0,
    bedContactAreaMm2: 480,
    bedContactRatio: 0.32,
    overhangPercent45: 14.0,
    overhangPercent55: 7.5,
    bridgeAreaMm2: 420,
    hasBridges: true,
    thinWallRisk: 52,
    stabilityScore: 34,
    centerOfMassZRatio: 0.61,
    aspectRatio: 5.6,
    detailScore: 44,
    modelCategory: 'architectural',
    fitsOnBed: true,
    analysisTimeMs: 3.0,
  },
];

async function runTests() {
  console.log(`\n=== OrcaFlow Kapsamlı Stres Testi Başlatılıyor ===`);
  console.log(`Toplam Yazıcı: ${PRINTERS.length} | Filament: ${FILAMENTS.length} | Geometri Arketipi: ${ARCHETYPES.length}`);

  // 1. Validate Printer Database Integrity
  const ids = new Set<string>();
  for (const p of PRINTERS) {
    assert(!ids.has(p.id), `Duplicate printer id: ${p.id}`);
    ids.add(p.id);
    assert(p.buildVolume.x >= 100 && p.buildVolume.y >= 100 && p.buildVolume.z >= 100, `Invalid volume: ${p.id}`);
    assert(p.maxSpeedMmS >= 80 && p.maxAccelMmS2 >= 500, `Invalid kinematics limits: ${p.id}`);
    assert(p.maxVolumetricFlowHyperPla >= p.maxVolumetricFlowStdPla, `Hyper MVS < Std MVS: ${p.id}`);
  }
  console.log(`✓ [1/5] ${PRINTERS.length} yazıcının tamamı benzersiz ID ve geçerli fizik sınırlarına sahip.`);

  // 2. Matrix Stress Test: All Printers x Filaments x Nozzles x Archetypes
  const nozzles = [0.2, 0.4, 0.6];
  let totalCombos = 0;
  let violations = 0;

  for (const printer of PRINTERS) {
    for (const filament of FILAMENTS) {
      for (const nozzle of nozzles) {
        for (const arch of ARCHETYPES) {
          totalCombos++;
          const bundle = generateRecommendations(
            printer,
            filament,
            arch as unknown as MeshAnalysis,
            nozzle
          );
          const [slow, med, fast] = bundle.presets;

          // Validate neural outputs in [0,1]
          for (const v of [
            bundle.neural.surfaceSensitivity,
            bundle.neural.speedHeadroom,
            bundle.neural.supportConfidence,
            bundle.neural.adhesionRisk,
          ]) {
            assert(Number.isFinite(v) && v >= 0 && v <= 1, `Neural output out of range: ${v}`);
          }

          // Zero overhang model MUST NOT trigger support!
          if (arch.overhangPercent45 === 0 && !arch.hasBridges) {
            if (med.keyMetrics.supportEnabled) {
              violations++;
              throw new Error(
                `Zero-overhang model triggered support on ${printer.id} (${filament.type}): conf=${bundle.neural.supportConfidence}`
              );
            }
          }

          // Heavy overhang model MUST trigger support!
          if (arch.overhangPercent55 >= 7) {
            assert(
              med.keyMetrics.supportEnabled,
              `High-overhang model missed support on ${printer.id} (${filament.type})`
            );
          }

          // Validate numeric sanity & monotonic ordering
          for (const pr of bundle.presets) {
            assert(Number.isFinite(pr.estimatedMinutes) && pr.estimatedMinutes >= 5, `Bad minutes on ${printer.id}`);
            assert(Number.isFinite(pr.estimatedWeightGrams) && pr.estimatedWeightGrams > 0, `Bad weight on ${printer.id}`);
            assert(pr.keyMetrics.flowUtilizationPercent <= 100, `Flow > 100% on ${printer.id}: ${pr.keyMetrics.flowUtilizationPercent}`);
            assert(pr.orcaJson.type === 'process' && pr.orcaJson.from === 'User', `Invalid OrcaSlicer JSON header`);
            assert(typeof pr.orcaJson.layer_height === 'string', `OrcaSlicer layer_height must be string`);
          }

          // Fast must not be slower than Slow!
          assert(
            slow.estimatedMinutes >= med.estimatedMinutes && med.estimatedMinutes >= fast.estimatedMinutes,
            `Non-monotonic times on ${printer.id}/${filament.id}/${nozzle}: ${slow.estimatedMinutes} / ${med.estimatedMinutes} / ${fast.estimatedMinutes}`
          );
          assert(
            fast.keyMetrics.outerWallSpeed >= med.keyMetrics.outerWallSpeed &&
              med.keyMetrics.outerWallSpeed >= slow.keyMetrics.outerWallSpeed,
            `Non-monotonic outer wall speed on ${printer.id}/${filament.id}/${nozzle}: ${slow.keyMetrics.outerWallSpeed} / ${med.keyMetrics.outerWallSpeed} / ${fast.keyMetrics.outerWallSpeed}`
          );
        }
      }
    }
  }
  console.log(`✓ [2/5] ${totalCombos.toLocaleString('tr-TR')} tam AI + Fizik + OrcaSlicer JSON kombinasyonu 0 hata ile geçti (${violations} ihlal).`);

  // 3. Self-Learning Calibration Feedback Test
  let cal = DEFAULT_WEIGHTS('creality-ender3-v3-ke');
  for (const fb of FEEDBACK_OPTIONS) {
    cal = applyPrintFeedback(cal, fb.id);
    assert(cal.speedScale >= 0.72 && cal.speedScale <= 1.12, `Speed scale out of clamp: ${cal.speedScale}`);
    assert(cal.accelScale >= 0.62 && cal.accelScale <= 1.1, `Accel scale out of clamp: ${cal.accelScale}`);
    assert(cal.flowSafetyScale >= 0.72 && cal.flowSafetyScale <= 1.08, `Flow scale out of clamp: ${cal.flowSafetyScale}`);
  }
  assert(cal.feedbackCount === FEEDBACK_OPTIONS.length, 'Feedback count mismatch');
  console.log(`✓ [3/5] Kendi kendine öğrenen kalibrasyon (${FEEDBACK_OPTIONS.length} geri bildirim türü) doğrulandı.`);

  // 4. Local Copilot Offline Q&A Test
  const v3ke = PRINTERS.find((p) => p.id === 'creality-ender3-v3-ke')!;
  const hyperPla = FILAMENTS.find((f) => f.id === 'pla-hyper')!;
  const sampleBundle = generateRecommendations(v3ke, hyperPla, ARCHETYPES[1] as unknown as MeshAnalysis, 0.4, cal);
  const queries = [
    'Neden destek açtın?',
    'Hızlı modda akış yeter mi?',
    'Köşelerde iz oluyor',
    'Tabladan kalkıyor',
    'İpliklenme var',
    'API olmadan nasıl çalışıyor?',
    'Özet ver',
  ];
  for (const q of queries) {
    const res = await askLocalCopilot(
      q,
      { printer: v3ke, filament: hyperPla, analysis: ARCHETYPES[1] as unknown as MeshAnalysis, advisor: sampleBundle, calibration: cal },
      false
    );
    assert(res.text.length > 60, `Copilot answer too short for: ${q}`);
    if (q.includes('akış')) {
      assert(!res.text.includes('üstten **Hyper PLA**'), 'Suggested Hyper PLA when already selected!');
    }
  }
  console.log(`✓ [4/5] Yerel Baskı Asistanı (${queries.length} Türkçe senaryo) doğrulandı.`);

  // 5. Live OrcaSlicer Bridge API Test
  const statusResp = await fetch('http://localhost:3456/api/orca/status');
  assert(statusResp.ok, 'Bridge /api/orca/status failed');
  const statusData = await statusResp.json();
  assert(statusData.connected === true && statusData.orcaDirDetected === true, 'OrcaSlicer dir not detected');
  assert(Array.isArray(statusData.recentProjects) && statusData.recentProjects.length > 0, 'No recent .3mf projects');

  // Verify downloading actual recent .3mf files via bridge
  for (const proj of statusData.recentProjects.slice(0, 3)) {
    const fResp = await fetch(`http://localhost:3456/api/orca/recent-file/${encodeURIComponent(proj.id)}`);
    assert(fResp.ok, `Recent project stream failed for ${proj.name}`);
    const buf = await fResp.arrayBuffer();
    assert(buf.byteLength > 1000, `Empty .3mf stream for ${proj.name}`);
  }

  // Verify invalid ID returns 404 safely (path traversal / whitelist check)
  const badResp = await fetch('http://localhost:3456/api/orca/recent-file/..%2F..%2Fetc');
  assert(badResp.status === 404, `Expected 404 for invalid recent id, got ${badResp.status}`);

  const ollamaResp = await fetch('http://localhost:3456/api/ai/ollama-status');
  assert(ollamaResp.ok, 'Bridge /api/ai/ollama-status failed');

  console.log(`✓ [5/5] Canlı OrcaSlicer Köprü API'si (${statusData.recentProjects.length} gerçek .3mf + güvenlik 404 testi) doğrulandı.`);
  console.log(`\n=== TÜM TESTLER BAŞARILI! ===\n`);
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
