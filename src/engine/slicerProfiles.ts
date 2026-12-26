import { PrinterSpec } from '../data/printers';

export type SlicerTarget = 'orca' | 'bambu';

export interface SlicerMeta {
  id: SlicerTarget;
  label: string;
  shortLabel: string;
  versionTag: string;
  accentVar: string;
  tagline: string;
}

export const SLICERS: Record<SlicerTarget, SlicerMeta> = {
  orca: {
    id: 'orca',
    label: 'OrcaSlicer',
    shortLabel: 'OrcaSlicer',
    versionTag: '2.3.2.75',
    accentVar: 'var(--apple-blue)',
    tagline: 'Tüm 69 yazıcı · Crosshatch & gelişmiş kalibrasyon',
  },
  bambu: {
    id: 'bambu',
    label: 'Bambu Studio',
    shortLabel: 'Bambu Studio',
    versionTag: '1.10.0.89',
    accentVar: 'var(--apple-green)',
    tagline: 'Bambu Lab ekosistemi · AMS & Cloud uyumlu şema',
  },
};

/**
 * Resolves exact Bambu Studio parent `inherits` process preset names.
 * Bambu Studio strictly validates parent process names against its built-in Bambu profiles.
 */
export function resolveSlicerInherits(
  printer: PrinterSpec,
  mode: 'slow' | 'medium' | 'fast',
  target: SlicerTarget,
  nozzleDiameter = 0.4
): string {
  const is02 = nozzleDiameter <= 0.25;
  const is06 = nozzleDiameter >= 0.55;

  if (target === 'orca') {
    const base = printer.orcaInherits[mode];
    if (!is02 && !is06) return base;
    const atIdx = base.indexOf('@');
    const suffix = atIdx >= 0 ? base.slice(atIdx) : `@${printer.shortName}`;
    const prefix = is02
      ? mode === 'slow'
        ? '0.08mm Extra Fine'
        : mode === 'medium'
        ? '0.10mm Standard'
        : '0.14mm Optimal'
      : mode === 'slow'
      ? '0.18mm Standard'
      : mode === 'medium'
      ? '0.24mm Standard'
      : '0.36mm Draft';
    return `${prefix} ${suffix} ${nozzleDiameter} nozzle`;
  }

  // Bambu Studio native process base names (nozzle-aware!)
  const prefix = is02
    ? mode === 'slow'
      ? '0.08mm Extra Fine'
      : mode === 'medium'
      ? '0.10mm Standard'
      : '0.14mm Optimal'
    : is06
    ? mode === 'slow'
      ? '0.18mm Standard'
      : mode === 'medium'
      ? '0.24mm Standard'
      : '0.36mm Draft'
    : mode === 'slow'
    ? '0.12mm Fine'
    : mode === 'medium'
    ? '0.16mm Optimal'
    : '0.24mm Draft';

  const nozzleSuffix = is02 || is06 ? ` ${nozzleDiameter} nozzle` : '';

  if (printer.brand === 'Bambu Lab') {
    if (printer.id === 'bambulab-a1-mini') return `${prefix} @BBL A1M${nozzleSuffix}`;
    if (printer.id === 'bambulab-a1' || printer.id === 'bambulab-a2l') return `${prefix} @BBL A1${nozzleSuffix}`;
    if (printer.id === 'bambulab-h2d') return `${prefix} @BBL H2D${nozzleSuffix}`;
    // P1P, P1S, X1C, X1E all share @BBL X1C process profiles in Bambu Studio
    return `${prefix} @BBL X1C${nozzleSuffix}`;
  }

  // Fallback for non-Bambu printers when exporting Bambu Studio compatible JSON
  return `${prefix} @BBL X1C${nozzleSuffix}`;
}

/**
 * Maps infill patterns safely to what each slicer natively supports without schema warnings.
 */
export function resolveInfillPattern(
  mode: 'slow' | 'medium' | 'fast',
  target: SlicerTarget
): string {
  if (mode === 'fast') {
    // OrcaSlicer natively excels with crosshatch; Bambu Studio uses adaptivecubic reliably across all builds
    return target === 'bambu' ? 'adaptivecubic' : 'crosshatch';
  }
  return 'gyroid';
}

export interface RawProcessParams {
  profileName: string;
  inherits: string;
  nozzleDiameter: number;
  layerHeight: number;
  initialLayerHeight: number;
  lineWidth: number;
  wallLoops: number;
  wallGenerator: 'arachne' | 'classic';
  topShells: number;
  bottomShells: number;
  infillDensity: number;
  infillPattern: string;
  outerWallSpeed: number;
  innerWallSpeed: number;
  infillSpeed: number;
  initialLayerSpeed: number;
  travelSpeed: number;
  bridgeSpeed: number;
  overhangSpeed50: number;
  defaultAccel: number;
  outerWallAccel: number;
  needsSupport: boolean;
  supportType: string;
  severeOverhang: boolean;
  brimType: string;
  needsBrim: boolean;
  mode: 'slow' | 'medium' | 'fast';
  retractionLen: number;
  extruderVariant: string;
}

/**
 * Builds a clean, schema-validated process JSON for either OrcaSlicer or Bambu Studio.
 * Critically strips Orca-only / extruder-only keys (like retraction_length & print_extruder_variant)
 * when targeting Bambu Studio to prevent import warnings!
 */
export function buildSlicerProcessJson(
  params: RawProcessParams,
  target: SlicerTarget
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    type: 'process',
    from: 'User',
    name: params.profileName,
    print_settings_id: params.profileName,
    inherits: params.inherits,
    version: SLICERS[target].versionTag,
    layer_height: String(params.layerHeight),
    initial_layer_print_height: String(params.initialLayerHeight),
    line_width: String(Number(params.lineWidth.toFixed(2))),
    outer_wall_line_width: String(Number(params.lineWidth.toFixed(2))),
    inner_wall_line_width: String(Number((params.lineWidth * 1.05).toFixed(2))),
    wall_loops: String(params.wallLoops),
    wall_generator: params.wallGenerator,
    top_shell_layers: String(params.topShells),
    bottom_shell_layers: String(params.bottomShells),
    sparse_infill_density: `${params.infillDensity}%`,
    sparse_infill_pattern: params.infillPattern,
    outer_wall_speed: String(params.outerWallSpeed),
    inner_wall_speed: String(params.innerWallSpeed),
    sparse_infill_speed: String(params.infillSpeed),
    internal_solid_infill_speed: String(params.innerWallSpeed),
    top_surface_speed: String(Math.min(params.outerWallSpeed, 120)),
    initial_layer_speed: String(params.initialLayerSpeed),
    initial_layer_infill_speed: String(Math.round(params.initialLayerSpeed * 1.5)),
    travel_speed: String(params.travelSpeed),
    bridge_speed: String(params.bridgeSpeed),
    overhang_3_4_speed: String(params.overhangSpeed50),
    default_acceleration: String(params.defaultAccel),
    outer_wall_acceleration: String(params.outerWallAccel),
    inner_wall_acceleration: String(Math.round(params.defaultAccel * 0.85)),
    initial_layer_acceleration: '600',
    enable_support: params.needsSupport ? '1' : '0',
    support_type: params.supportType,
    support_threshold_angle: params.severeOverhang ? '42' : '45',
    brim_type: params.brimType,
    brim_width: params.needsBrim ? '5' : '0',
    seam_position: params.mode === 'slow' ? 'back' : 'aligned',
    reduce_crossing_wall: params.mode === 'fast' ? '0' : '1',
    elefant_foot_compensation: String(Number(Math.min(0.15, params.nozzleDiameter * 0.3).toFixed(2))),
  };

  if (target === 'bambu') {
    // Bambu Studio standard user-override fields (no retraction_length / print_extruder_variant in process!)
    return {
      ...base,
      is_custom_defined: '0',
      compatible_printers: [],
    };
  }

  // OrcaSlicer extended fields
  return {
    ...base,
    retraction_length: [String(params.retractionLen)],
    print_extruder_id: ['1'],
    print_extruder_variant: [params.extruderVariant],
  };
}
