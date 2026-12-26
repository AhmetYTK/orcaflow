import JSZip from 'jszip';
import { FilamentSpec, PrinterSpec } from '../data/printers';
import { MeshAnalysis } from './meshAnalyzer';
import { PrintPresetRecommendation } from './aiAdvisor';
import { SlicerTarget } from './slicerProfiles';

/**
 * Merges OrcaFlow AI process & filament parameters into an OrcaSlicer / Bambu Studio
 * Metadata/project_settings.config object using exact native types:
 * - Process parameters => strings
 * - Filament parameters => string arrays (preserving multi-extruder length if present!)
 * - from => "project" (no "type" or "inherits" keys in project_settings.config)
 */
export function mergeProjectSettingsConfig(
  existingConfig: Record<string, unknown> | null,
  preset: PrintPresetRecommendation,
  filament: FilamentSpec,
  slicerTarget: SlicerTarget,
  nozzleDiameter = 0.4
): Record<string, unknown> {
  const merged: Record<string, unknown> = existingConfig ? { ...existingConfig } : {};

  // Keys from preset.orcaJson that belong strictly in Metadata/project_settings.config
  const processKeys = [
    'layer_height',
    'initial_layer_print_height',
    'line_width',
    'outer_wall_line_width',
    'inner_wall_line_width',
    'wall_loops',
    'wall_generator',
    'top_shell_layers',
    'bottom_shell_layers',
    'sparse_infill_density',
    'sparse_infill_pattern',
    'outer_wall_speed',
    'inner_wall_speed',
    'sparse_infill_speed',
    'internal_solid_infill_speed',
    'top_surface_speed',
    'initial_layer_speed',
    'initial_layer_infill_speed',
    'travel_speed',
    'bridge_speed',
    'overhang_3_4_speed',
    'default_acceleration',
    'outer_wall_acceleration',
    'inner_wall_acceleration',
    'initial_layer_acceleration',
    'enable_support',
    'support_type',
    'support_threshold_angle',
    'brim_type',
    'brim_width',
    'seam_position',
    'reduce_crossing_wall',
    'elefant_foot_compensation',
  ];

  for (const key of processKeys) {
    const val = preset.orcaJson[key];
    if (val !== undefined && val !== null) {
      merged[key] = String(val);
    }
  }

  merged.from = 'project';
  merged.print_settings_id = preset.orcaProfileName;
  merged.version = slicerTarget === 'bambu' ? '1.10.0.89' : '2.3.2.75';

  // Sync nozzle_diameter array cleanly
  const nozzleStr = String(nozzleDiameter);
  merged.nozzle_diameter =
    Array.isArray(merged.nozzle_diameter) && merged.nozzle_diameter.length > 0
      ? merged.nozzle_diameter.map(() => nozzleStr)
      : [nozzleStr];

  // Detect mixed-material AMS multi-extruder projects (e.g. ["TPU", "PLA"]) so secondary material slots aren't clobbered
  const existingTypes = Array.isArray(merged.filament_type) ? merged.filament_type.map(String) : null;
  const hasMixedMaterials =
    existingTypes !== null && existingTypes.length > 1 && new Set(existingTypes).size > 1;
  const targetSlicerFilamentType =
    filament.type === 'Hyper PLA' ? 'PLA' : filament.type === 'PLA-CF' ? 'PLA-CF' : filament.type;

  const setFilamentArray = (key: string, value: string) => {
    const cur = merged[key];
    if (Array.isArray(cur) && cur.length > 0) {
      if (hasMixedMaterials && existingTypes) {
        merged[key] = cur.map((oldVal, idx) =>
          idx === 0 || existingTypes[idx] === targetSlicerFilamentType ? value : String(oldVal)
        );
      } else {
        merged[key] = cur.map(() => value);
      }
    } else {
      merged[key] = [value];
    }
  };

  setFilamentArray('filament_type', targetSlicerFilamentType);
  setFilamentArray('filament_density', String(filament.densityGCm3));
  setFilamentArray('nozzle_temperature', String(filament.nozzleTempC));
  setFilamentArray('nozzle_temperature_initial_layer', String(filament.nozzleTempC));
  setFilamentArray('hot_plate_temp', String(filament.bedTempC));
  setFilamentArray('hot_plate_temp_initial_layer', String(filament.bedTempC));
  setFilamentArray('textured_plate_temp', String(filament.bedTempC));
  setFilamentArray('textured_plate_temp_initial_layer', String(filament.bedTempC));
  setFilamentArray('cool_plate_temp', String(filament.bedTempC));
  setFilamentArray('cool_plate_temp_initial_layer', String(filament.bedTempC));
  setFilamentArray('eng_plate_temp', String(filament.bedTempC));
  setFilamentArray('eng_plate_temp_initial_layer', String(filament.bedTempC));
  setFilamentArray('fan_min_speed', String(Math.max(0, Math.round(filament.fanSpeedPercent * 0.7))));
  setFilamentArray('fan_max_speed', String(filament.fanSpeedPercent));
  setFilamentArray('filament_max_volumetric_speed', String(preset.keyMetrics.maxVolumetricFlowLimit));

  if (slicerTarget === 'orca' && Array.isArray(preset.orcaJson.retraction_length)) {
    setFilamentArray('retraction_length', String(preset.orcaJson.retraction_length[0]));
  }

  // Clean keys that shouldn't live in project_settings.config
  delete merged.type;
  delete merged.inherits;
  delete merged.name;
  delete merged.compatible_printers;
  delete merged.is_custom_defined;

  return merged;
}

/**
 * Generates a clean 3MF XML model from a Three.js BufferGeometry with vertex deduplication.
 * Used when the source model was an .STL, .OBJ, or Demo model (not originally a .3MF).
 */
function build3DModelXmlFromGeometry(
  analysis: MeshAnalysis,
  printer: PrinterSpec
): string {
  const pos = analysis.geometry.attributes.position;
  const arr = pos.array as Float32Array;
  const triCount = Math.floor(pos.count / 3);

  const vertMap = new Map<string, number>();
  const vertLines: string[] = [];
  const triLines: string[] = [];

  const getVertIndex = (x: number, y: number, z: number): number => {
    const rx = x.toFixed(4);
    const ry = y.toFixed(4);
    const rz = z.toFixed(4);
    const key = `${rx}|${ry}|${rz}`;
    const existing = vertMap.get(key);
    if (existing !== undefined) return existing;
    const idx = vertLines.length;
    vertMap.set(key, idx);
    vertLines.push(`     <vertex x="${rx}" y="${ry}" z="${rz}"/>`);
    return idx;
  };

  for (let i = 0; i < triCount; i++) {
    const b = i * 9;
    if (
      !Number.isFinite(arr[b]) || !Number.isFinite(arr[b + 1]) || !Number.isFinite(arr[b + 2]) ||
      !Number.isFinite(arr[b + 3]) || !Number.isFinite(arr[b + 4]) || !Number.isFinite(arr[b + 5]) ||
      !Number.isFinite(arr[b + 6]) || !Number.isFinite(arr[b + 7]) || !Number.isFinite(arr[b + 8])
    ) {
      continue;
    }
    const v1 = getVertIndex(arr[b], arr[b + 1], arr[b + 2]);
    const v2 = getVertIndex(arr[b + 3], arr[b + 4], arr[b + 5]);
    const v3 = getVertIndex(arr[b + 6], arr[b + 7], arr[b + 8]);
    if (v1 === v2 || v2 === v3 || v3 === v1) continue;
    triLines.push(`     <triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`);
  }

  // Delta beds are centered at origin (0,0); Cartesian/CoreXY/Bedslinger beds are centered at (X/2, Y/2)
  const isDelta = printer.kinematics.startsWith('Delta');
  const cx = isDelta ? '0' : (printer.buildVolume.x / 2).toFixed(2);
  const cy = isDelta ? '0' : (printer.buildVolume.y / 2).toFixed(2);
  const safeTitle = analysis.fileName.replace(/[<>&"'\x00-\x1F\x7F]/g, '').trim() || 'Model';

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">`,
    ` <metadata name="Application">OrcaFlow by Arakesit Studios</metadata>`,
    ` <metadata name="Title">${safeTitle}</metadata>`,
    ` <resources>`,
    `  <object id="1" type="model">`,
    `   <mesh>`,
    `    <vertices>`,
    ...vertLines,
    `    </vertices>`,
    `    <triangles>`,
    ...triLines,
    `    </triangles>`,
    `   </mesh>`,
    `  </object>`,
    ` </resources>`,
    ` <build>`,
    `  <item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${cx} ${cy} 0" printable="1"/>`,
    ` </build>`,
    `</model>`,
  ].join('\n');
}

export function buildConfigured3MFFileName(
  analysis: MeshAnalysis,
  preset: PrintPresetRecommendation
): string {
  const base = analysis.fileName
    .replace(/\.[^/.]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .trim()
    .slice(0, 42);
  const modeTag =
    preset.mode === 'slow' ? 'Yavas' : preset.mode === 'medium' ? 'Orta' : 'Hizli';
  const slicerTag = preset.slicerTarget === 'bambu' ? 'Bambu' : 'Orca';
  return `OrcaFlow_${slicerTag}_${modeTag}_${base || 'Model'}.3mf`;
}

/**
 * Produces a ready-to-slice .3MF binary with AI settings embedded directly in Metadata/project_settings.config.
 * Opening or dropping this .3MF into OrcaSlicer or Bambu Studio applies ALL settings instantly with ZERO restart!
 */
export async function buildConfigured3MF(
  analysis: MeshAnalysis,
  preset: PrintPresetRecommendation,
  printer: PrinterSpec,
  filament: FilamentSpec,
  slicerTarget: SlicerTarget,
  nozzleDiameter = 0.4
): Promise<{ fileName: string; bytes: Uint8Array }> {
  const fileName = buildConfigured3MFFileName(analysis, preset);

  if (analysis.fileFormat === '3MF' && analysis.rawBuffer) {
    // Preserve original multi-part .3MF archive verbatim, stripping stale G-code & updating Metadata/project_settings.config!
    const zip = await JSZip.loadAsync(analysis.rawBuffer);
    let existingCfg: Record<string, unknown> | null = null;

    // Case-insensitive lookup for project_settings.config + strip stale sliced gcode/slice_info
    let existingCfgKey: string | null = null;
    for (const key of Object.keys(zip.files)) {
      const norm = key.replace(/^\/+/, '').replace(/\\/g, '/');
      if (norm.toLowerCase() === 'metadata/project_settings.config') {
        existingCfgKey = key;
      } else if (/^metadata\/(plate_\d+\.gcode(\.md5)?|slice_info\.config)$/i.test(norm)) {
        zip.remove(key);
      }
    }

    if (existingCfgKey) {
      try {
        existingCfg = JSON.parse(await zip.files[existingCfgKey].async('string'));
      } catch {
        existingCfg = null;
      }
      if (existingCfgKey !== 'Metadata/project_settings.config') {
        zip.remove(existingCfgKey);
      }
    }

    const updatedCfg = mergeProjectSettingsConfig(
      existingCfg,
      preset,
      filament,
      slicerTarget,
      nozzleDiameter
    );
    zip.file('Metadata/project_settings.config', JSON.stringify(updatedCfg, null, 4));

    const bytes = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    return { fileName, bytes };
  }

  // Build fresh spec-compliant .3MF archive for STL / OBJ / DEMO models
  const zip = new JSZip();

  zip.file(
    '[Content_Types].xml',
    [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`,
      ` <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`,
      ` <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>`,
      ` <Default Extension="config" ContentType="application/octet-stream"/>`,
      `</Types>`,
    ].join('\n')
  );

  zip.file(
    '_rels/.rels',
    [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`,
      ` <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>`,
      `</Relationships>`,
    ].join('\n')
  );

  zip.file('3D/3dmodel.model', build3DModelXmlFromGeometry(analysis, printer));

  const projectCfg = mergeProjectSettingsConfig(null, preset, filament, slicerTarget, nozzleDiameter);
  zip.file('Metadata/project_settings.config', JSON.stringify(projectCfg, null, 4));

  const bytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  return { fileName, bytes };
}
