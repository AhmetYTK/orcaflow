import { FILAMENTS, PRINTERS } from '../src/data/printers.ts';
import { generateRecommendations } from '../src/engine/aiAdvisor.ts';
import { applyPrintFeedback, DEFAULT_WEIGHTS, FEEDBACK_OPTIONS, loadCalibration } from '../src/engine/calibrationMemory.ts';
import { askLocalCopilot } from '../src/engine/localCopilot.ts';
import { analyzeGeometry } from '../src/engine/meshAnalyzer.ts';
import { buildConfigured3MF, mergeProjectSettingsConfig } from '../src/engine/projectExporter.ts';
import type { SlicerTarget } from '../src/engine/slicerProfiles.ts';
import type { MeshAnalysis } from '../src/engine/meshAnalyzer.ts';
import JSZip from 'jszip';
import * as THREE from 'three';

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

              // Physical printer & nozzle safety bounds (red-team regression guards)
              const initH = Number(pr.orcaJson.initial_layer_print_height);
              assert(initH <= nozzle * 0.76, `Initial layer ${initH} exceeds 75% of ${nozzle}mm nozzle on ${printer.id}`);
              assert(pr.keyMetrics.outerWallSpeed <= printer.maxSpeedMmS, `Outer speed exceeds printer max on ${printer.id}`);
              assert(pr.keyMetrics.infillSpeed <= printer.maxSpeedMmS, `Infill speed exceeds printer max on ${printer.id}`);
              assert(Number(pr.orcaJson.travel_speed) <= printer.maxSpeedMmS, `Travel speed exceeds printer max on ${printer.id}`);
              assert(pr.keyMetrics.defaultAccel <= printer.maxAccelMmS2, `Accel exceeds printer max on ${printer.id}`);

              if (nozzle <= 0.25) {
                assert(bundle.effectiveMvs <= 4.9, `0.2mm nozzle MVS too high (${bundle.effectiveMvs}) on ${printer.id}`);
                assert(pr.keyMetrics.infillSpeed <= 160, `0.2mm nozzle infill speed too high (${pr.keyMetrics.infillSpeed})`);
                assert(Number(pr.orcaJson.elefant_foot_compensation) <= 0.08, `0.2mm elephant foot comp too large`);
                assert(String(pr.orcaJson.inherits).includes('0.2 nozzle'), `0.2mm inherits missing nozzle tag`);
              }

              if (filament.type === 'TPU') {
                assert(bundle.effectiveMvs <= 4.9, `TPU MVS unsafe (${bundle.effectiveMvs}) on ${printer.id}`);
                assert(pr.keyMetrics.infillSpeed <= 55, `TPU infill speed unsafe (${pr.keyMetrics.infillSpeed}) on ${printer.id}`);
                assert(pr.keyMetrics.defaultAccel <= 3000, `TPU accel unsafe (${pr.keyMetrics.defaultAccel}) on ${printer.id}`);
                assert(pr.keyMetrics.initialLayerSpeed <= 25, `TPU initial layer speed unsafe (${pr.keyMetrics.initialLayerSpeed})`);
                assert(Number(pr.orcaJson.travel_speed) <= 250, `TPU travel speed unsafe`);
                if (target === 'orca' && printer.extruder === 'Bowden Standard') {
                  const ret = Number((pr.orcaJson.retraction_length as string[])[0]);
                  assert(ret <= 1.5, `Bowden TPU retraction too high (${ret}mm) on ${printer.id}`);
                }
              }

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

  // 3. Self-Learning Calibration Feedback + NaN Corruption Guard Test
  let cal = DEFAULT_WEIGHTS('bambulab-a2l');
  for (const fb of FEEDBACK_OPTIONS) {
    cal = applyPrintFeedback(cal, fb.id);
    assert(cal.speedScale >= 0.72 && cal.speedScale <= 1.12, `Speed scale out of clamp`);
    assert(cal.accelScale >= 0.62 && cal.accelScale <= 1.1, `Accel scale out of clamp`);
    assert(cal.flowSafetyScale >= 0.72 && cal.flowSafetyScale <= 1.08, `Flow scale out of clamp`);
  }
  memStore.set('orcasense_calibration_v2_corrupt-test', '{"speedScale":"NaN","accelScale":999,"brimBias":-5}');
  const recoveredCal = loadCalibration('corrupt-test');
  assert(Number.isFinite(recoveredCal.speedScale) && recoveredCal.speedScale === 1.0, `Corrupt speedScale not recovered`);
  assert(recoveredCal.accelScale <= 1.1 && recoveredCal.brimBias === 0, `Corrupt bounds not clamped`);
  console.log(`✓ [3/6] Kendi kendine öğrenen kalibrasyon (${FEEDBACK_OPTIONS.length} geri bildirim + NaN koruma) doğrulandı.`);

  // 4. Local Copilot Dual-Slicer Q&A + Turkish Locale & "analiz vs iz" Regression Test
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
    'Nasıl analiz ediyor?',
    'Sıcaklık ve fan kaç olmalı?',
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
    if (q === 'Nasıl analiz ediyor?') {
      assert(res.text.includes('4 katmanda analiz'), `"Nasıl analiz ediyor?" hijacked! Got: ${res.text.slice(0, 80)}`);
    }
    if (q === 'İpliklenme var') {
      assert(res.text.includes('geri çekme') && res.text.includes('Bambu Studio'), `"İpliklenme" Turkish locale mismatch!`);
    }
    if (q.includes('Sıcaklık')) {
      assert(res.text.includes(`${hyperPla.nozzleTempC}°C`) && res.text.includes('Fan'), `Thermal intent missed!`);
    }
  }
  console.log(`✓ [4/6] Yerel Baskı Asistanı (${queries.length} Türkçe + locale + analiz/iz regresyonu) doğrulandı.`);

  // 5. Geometry Edge Cases: Inverted Winding, NaN Vertices, Delta Circular Bed, Tiny Pin & Flat Plate No-Brim
  const v3ke = PRINTERS.find((p) => p.id === 'creality-ender3-v3-ke')!;
  const flsun = PRINTERS.find((p) => p.id === 'flsun-t1-pro')!;

  // 5a. Inverted-winding cube (flip every triangle inside-out)
  const invCube = new THREE.BoxGeometry(40, 40, 20).toNonIndexed();
  const invArr = invCube.attributes.position.array as Float32Array;
  for (let i = 0; i < invArr.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      const t = invArr[i + 3 + k];
      invArr[i + 3 + k] = invArr[i + 6 + k];
      invArr[i + 6 + k] = t;
    }
  }
  const invRes = analyzeGeometry(invCube, 'inverted_cube.stl', v3ke.buildVolume, 'STL');
  assert(invRes.bedContactRatio >= 0.9 && invRes.overhangPercent45 === 0, `Inverted winding cube failed: contact=${invRes.bedContactRatio}, ov=${invRes.overhangPercent45}`);

  // 5b. Flat wide PLA plate on Bedslinger must NOT force Brim!
  const flatPlate = new THREE.BoxGeometry(160, 160, 3).toNonIndexed();
  const flatRes = analyzeGeometry(flatPlate, 'flat_plate.stl', v3ke.buildVolume, 'STL');
  const flatBundle = generateRecommendations(v3ke, FILAMENTS[0], flatRes, 0.4, undefined, 'orca');
  assert(flatBundle.neural.adhesionRisk < 0.5 && flatBundle.presets[1].keyMetrics.brimType === 'Gerekmiyor', `Flat PLA plate falsely triggered Brim on Bedslinger (risk=${flatBundle.neural.adhesionRisk})`);

  // 5c. NaN vertex resilience
  const nanGeom = new THREE.BoxGeometry(20, 20, 20).toNonIndexed();
  const origPos = nanGeom.attributes.position.array as Float32Array;
  const withNan = new Float32Array(origPos.length + 9);
  withNan.set(origPos, 0);
  withNan[origPos.length] = Number.NaN;
  const badGeom = new THREE.BufferGeometry();
  badGeom.setAttribute('position', new THREE.BufferAttribute(withNan, 3));
  const nanRes = analyzeGeometry(badGeom, 'nan_test.stl', v3ke.buildVolume, 'STL');
  assert(Number.isFinite(nanRes.volumeCm3) && nanRes.volumeCm3 > 7.5 && nanRes.volumeCm3 < 8.5, `NaN triangle poisoned analysis`);

  // 5d. Delta circular bed fit check + Tiny 1x1x4 pin volume accuracy
  const wideBox = new THREE.BoxGeometry(220, 220, 40).toNonIndexed();
  const deltaOversize = analyzeGeometry(wideBox, 'delta_test.stl', flsun.buildVolume, 'STL', { isDelta: true });
  assert(!deltaOversize.fitsOnBed, `220x220 box (diag 311mm) should NOT fit on 260mm Delta bed!`);
  const tinyPin = new THREE.BoxGeometry(1, 1, 4).toNonIndexed();
  const pinRes = analyzeGeometry(tinyPin, 'pin.stl', v3ke.buildVolume, 'STL');
  assert(pinRes.volumeCm3 < 0.02, `Tiny 1x1x4 pin volume inflated: ${pinRes.volumeCm3} cm3`);
  console.log(`✓ [5/6] 3D Geometri uç senaryoları (ters normal, NaN köşe, Delta dairesel tabla, 1mm pin, düz plaka Brim yok) geçti.`);

  // 6. Configured .3MF Export Round-Trip + Stale G-code Stripping + Mixed AMS + Delta Origin
  const boxGeom = new THREE.BoxGeometry(40, 40, 20).toNonIndexed();
  const mockMeshWithGeom: MeshAnalysis = {
    ...(ARCHETYPES[2] as unknown as MeshAnalysis),
    fileFormat: 'STL',
    geometry: boxGeom,
  };
  for (const target of ['orca', 'bambu'] as SlicerTarget[]) {
    const b = generateRecommendations(a2l, hyperPla, mockMeshWithGeom, 0.6, cal, target);
    const { fileName, bytes } = await buildConfigured3MF(mockMeshWithGeom, b.presets[1], a2l, hyperPla, target, 0.6);
    assert(fileName.endsWith('.3mf') && bytes.byteLength > 500, `Invalid 3MF output for ${target}`);
    const unzipped = await JSZip.loadAsync(bytes);
    assert(Boolean(unzipped.file('3D/3dmodel.model')), `Missing 3D/3dmodel.model in exported ${target} 3MF`);
    const cfgRaw = await unzipped.file('Metadata/project_settings.config')!.async('string');
    const cfg = JSON.parse(cfgRaw);
    assert(cfg.from === 'project', `project_settings.config from must be "project"`);
    assert(cfg.type === undefined && cfg.inherits === undefined, `project_settings.config must not have type/inherits`);
    assert(Array.isArray(cfg.nozzle_diameter) && cfg.nozzle_diameter[0] === '0.6', `nozzle_diameter not synced to 0.6`);
    assert(Array.isArray(cfg.fan_max_speed) && cfg.fan_max_speed[0] === String(hyperPla.fanSpeedPercent), `fan_max_speed missing`);
    assert(Array.isArray(cfg.nozzle_temperature) && cfg.nozzle_temperature[0] === String(hyperPla.nozzleTempC), `Bad nozzle_temperature array`);
    assert(Array.isArray(cfg.filament_max_volumetric_speed), `Missing MVS array in project_settings.config`);
    assert(cfg.layer_height === String(b.presets[1].keyMetrics.layerHeight), `Layer height mismatch in 3MF`);

    // Mixed-material AMS preservation test (slot 0 PLA updated, slot 1 TPU preserved!)
    const mixedCfg = mergeProjectSettingsConfig(
      { filament_type: ['PLA', 'TPU'], nozzle_temperature: ['205', '230'] },
      b.presets[1],
      hyperPla,
      target,
      0.6
    );
    assert(
      Array.isArray(mixedCfg.nozzle_temperature) &&
        mixedCfg.nozzle_temperature[0] === String(hyperPla.nozzleTempC) &&
        mixedCfg.nozzle_temperature[1] === '230',
      `Mixed-material AMS slot 1 (TPU) was clobbered!`
    );
  }

  // Stale G-code & lowercase config stripping on existing .3MF
  const dirtyZip = new JSZip();
  dirtyZip.file('3D/3dmodel.model', '<model/>');
  dirtyZip.file('metadata/project_settings.config', JSON.stringify({ layer_height: '0.20', nozzle_temperature: ['200'] }));
  dirtyZip.file('Metadata/plate_1.gcode', 'G28\nG1 X10 Y10');
  dirtyZip.file('Metadata/slice_info.config', '<config/>');
  const dirtyBuf = await dirtyZip.generateAsync({ type: 'arraybuffer' });
  const existing3mfMesh: MeshAnalysis = { ...mockMeshWithGeom, fileFormat: '3MF', rawBuffer: dirtyBuf };
  const bOrca = generateRecommendations(flsun, hyperPla, existing3mfMesh, 0.4, cal, 'orca');
  const cleaned3mf = await buildConfigured3MF(existing3mfMesh, bOrca.presets[1], flsun, hyperPla, 'orca', 0.4);
  const cleanedZip = await JSZip.loadAsync(cleaned3mf.bytes);
  assert(!cleanedZip.file('Metadata/plate_1.gcode'), `Stale plate_1.gcode was NOT stripped!`);
  assert(!cleanedZip.file('Metadata/slice_info.config'), `Stale slice_info.config was NOT stripped!`);
  assert(!cleanedZip.file('metadata/project_settings.config'), `Duplicate lowercase config remained!`);
  assert(Boolean(cleanedZip.file('Metadata/project_settings.config')), `Updated Metadata/project_settings.config missing!`);

  // Delta STL->3MF origin centering + XML control char sanitization
  const deltaMesh: MeshAnalysis = { ...mockMeshWithGeom, fileName: 'Test\x01Bad<Name>.stl' };
  const delta3mf = await buildConfigured3MF(deltaMesh, bOrca.presets[1], flsun, hyperPla, 'orca', 0.4);
  const deltaXml = await (await JSZip.loadAsync(delta3mf.bytes)).file('3D/3dmodel.model')!.async('string');
  assert(deltaXml.includes('transform="1 0 0 0 1 0 0 0 1 0 0 0"'), `Delta STL-to-3MF not centered at (0,0,0)!`);
  assert(!/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(deltaXml), `XML control char leaked into 3dmodel.model!`);

  console.log(`✓ [6/6] Ayarlı .3MF (stale G-code temizliği, 0.6mm nozul, karma AMS, Delta merkezleme) geçti.\n`);
}

runTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
