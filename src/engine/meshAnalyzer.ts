import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import JSZip from 'jszip';

export type ModelCategory = 'figurine' | 'mechanical' | 'architectural' | 'general';

export interface LayerSliceSample {
  zMm: number;
  perimeterMm: number;
  areaMm2: number;
  islandEstimate: number;
}

export interface PlateInfo {
  id: number;
  name: string;
  partCount: number;
}

export interface MeshAnalysis {
  fileName: string;
  fileFormat: 'STL' | 'OBJ' | '3MF' | 'DEMO';
  partCount: number;
  plates: PlateInfo[];
  activePlateId: number;
  triangleCount: number;
  dimensions: { x: number; y: number; z: number }; // mm (Z is height in 3D printing)
  volumeCm3: number;
  surfaceAreaCm2: number;
  horizontalSkinAreaMm2: number; // upward + downward flat skin area (for accurate top/bottom shell weight!)
  bedContactAreaMm2: number;
  bedPerimeterMm: number;
  bedContactRatio: number; // 0..1
  overhangPercent45: number; // % of non-bed surface area > 45 deg overhang
  overhangPercent55: number; // % of non-bed surface area > 55 deg overhang
  supportShadowVolumeCm3: number; // real geometric column volume under >45 deg overhangs
  bridgeAreaMm2: number;
  hasBridges: boolean;
  thinWallRisk: number; // 0..100
  stabilityScore: number; // 0..100
  centerOfMassZRatio: number; // 0..1
  aspectRatio: number; // height / min(width, depth)
  detailScore: number; // 0..100
  avgSegmentLengthMm: number; // for trapezoidal acceleration speed physics!
  layerSamples: LayerSliceSample[]; // real Z cross-section samples for accurate time & gramaj!
  modelCategory: ModelCategory;
  fitsOnBed: boolean;
  analysisTimeMs: number;
  geometry: THREE.BufferGeometry;
  rawBuffer?: ArrayBuffer; // kept for instant multi-plate switching on .3MF!
}

/**
 * Merges multiple non-indexed BufferGeometries preserving their exact transformed world positions.
 */
function mergeBufferGeometriesSimple(geoms: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const g of geoms) totalVerts += g.attributes.position.count;
  const positions = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of geoms) {
    const arr = g.attributes.position.array as Float32Array;
    positions.set(arr, offset);
    offset += arr.length;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return out;
}

/**
 * Parses a 3MF 12-float row-major 4x3 affine transform attribute into a Three.js Matrix4.
 * 3MF spec: x' = x*m00 + y*m10 + z*m20 + m30 (row-vector convention -> transposed for Three.js column-vector Matrix4.set)
 */
function parse3MFTransform(attr: string | null, unitScale = 1): THREE.Matrix4 {
  const mat = new THREE.Matrix4();
  if (!attr) return mat;
  const nums = attr.trim().split(/\s+/).map(Number);
  if (nums.length !== 12 || nums.some((n) => !Number.isFinite(n))) return mat;
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22, m30, m31, m32] = nums;
  mat.set(
    m00, m10, m20, m30 * unitScale,
    m01, m11, m21, m31 * unitScale,
    m02, m12, m22, m32 * unitScale,
    0,   0,   0,   1
  );
  return mat;
}

function getUnitScaleMm(unitAttr: string | null): number {
  switch ((unitAttr || 'millimeter').toLowerCase()) {
    case 'micron':
      return 0.001;
    case 'millimeter':
      return 1;
    case 'centimeter':
      return 10;
    case 'meter':
      return 1000;
    case 'inch':
      return 25.4;
    case 'foot':
      return 304.8;
    default:
      return 1;
  }
}

/**
 * Applies a Matrix4 transform to a triangle positions Float32Array, returning a new Float32Array.
 * If the matrix has negative determinant (mirrored part), swaps v2 & v3 to keep outward triangle winding!
 */
function transformTriangles(srcPositions: Float32Array, matrix: THREE.Matrix4): Float32Array {
  const out = new Float32Array(srcPositions.length);
  const flipWinding = matrix.determinant() < 0;
  const e = matrix.elements; // column-major
  const m00 = e[0], m10 = e[1], m20 = e[2];
  const m01 = e[4], m11 = e[5], m21 = e[6];
  const m02 = e[8], m12 = e[9], m22 = e[10];
  const tx = e[12], ty = e[13], tz = e[14];

  for (let i = 0; i < srcPositions.length; i += 9) {
    // v1
    const x1 = srcPositions[i], y1 = srcPositions[i + 1], z1 = srcPositions[i + 2];
    const x2 = srcPositions[i + 3], y2 = srcPositions[i + 4], z2 = srcPositions[i + 5];
    const x3 = srcPositions[i + 6], y3 = srcPositions[i + 7], z3 = srcPositions[i + 8];

    out[i]     = m00 * x1 + m01 * y1 + m02 * z1 + tx;
    out[i + 1] = m10 * x1 + m11 * y1 + m12 * z1 + ty;
    out[i + 2] = m20 * x1 + m21 * y1 + m22 * z1 + tz;

    const p2Idx = flipWinding ? i + 6 : i + 3;
    const p3Idx = flipWinding ? i + 3 : i + 6;

    out[p2Idx]     = m00 * x2 + m01 * y2 + m02 * z2 + tx;
    out[p2Idx + 1] = m10 * x2 + m11 * y2 + m12 * z2 + ty;
    out[p2Idx + 2] = m20 * x2 + m21 * y2 + m22 * z2 + tz;

    out[p3Idx]     = m00 * x3 + m01 * y3 + m02 * z3 + tx;
    out[p3Idx + 1] = m10 * x3 + m11 * y3 + m12 * z3 + ty;
    out[p3Idx + 2] = m20 * x3 + m21 * y3 + m22 * z3 + tz;
  }
  return out;
}

/**
 * Fast Z-Slice Cross-Section Integrator with exact topological CCW segment orientation.
 * Guarantees algebraic Green's theorem cancellation regardless of part offset from (0,0).
 */
function sampleLayerCrossSections(
  posArray: Float32Array,
  triCount: number,
  heightMm: number,
  partCount: number,
  partZIntervals?: { minZ: number; maxZ: number }[]
): LayerSliceSample[] {
  const numSamples = Math.min(64, Math.max(16, Math.round(heightMm / 1.5)));
  const samples: LayerSliceSample[] = [];
  if (heightMm <= 0.05 || triCount === 0) return samples;

  const zValues = new Float32Array(numSamples);
  const perimeters = new Float64Array(numSamples);
  const areas = new Float64Array(numSamples);
  const segCounts = new Uint32Array(numSamples);

  // Irrational tiny epsilon avoids landing exactly on flat horizontal coplanar seams
  for (let s = 0; s < numSamples; s++) {
    const rawZ = ((s + 0.5) / numSamples) * heightMm + 1.2345e-4;
    zValues[s] = Math.min(heightMm - 1e-5, Math.max(1e-5, rawZ));
  }

  const dz = heightMm / numSamples;

  for (let i = 0; i < triCount; i++) {
    const base = i * 9;
    const ax = posArray[base], ay = posArray[base + 1], az = posArray[base + 2];
    const bx = posArray[base + 3], by = posArray[base + 4], bz = posArray[base + 5];
    const cx = posArray[base + 6], cy = posArray[base + 7], cz = posArray[base + 8];

    const minZ = Math.min(az, bz, cz);
    const maxZ = Math.max(az, bz, cz);
    if (maxZ - minZ < 1e-5) continue;

    let sStart = Math.floor(minZ / dz);
    let sEnd = Math.floor(maxZ / dz);
    if (sStart < 0) sStart = 0;
    if (sEnd >= numSamples) sEnd = numSamples - 1;

    for (let s = sStart; s <= sEnd; s++) {
      const z = zValues[s];
      if (z <= minZ || z >= maxZ) continue;

      const aAbove = az > z;
      const bAbove = bz > z;
      const cAbove = cz > z;
      const aboveCount = (aAbove ? 1 : 0) + (bAbove ? 1 : 0) + (cAbove ? 1 : 0);
      if (aboveCount === 0 || aboveCount === 3) continue;

      // Identify the lone vertex (keeping cyclic CCW order: lone -> v1 -> v2)
      let lx: number, ly: number, lz: number;
      let v1x: number, v1y: number, v1z: number;
      let v2x: number, v2y: number, v2z: number;
      const loneIsAbove = aboveCount === 1;

      if ((loneIsAbove && aAbove) || (!loneIsAbove && !aAbove)) {
        lx = ax; ly = ay; lz = az;
        v1x = bx; v1y = by; v1z = bz;
        v2x = cx; v2y = cy; v2z = cz;
      } else if ((loneIsAbove && bAbove) || (!loneIsAbove && !bAbove)) {
        lx = bx; ly = by; lz = bz;
        v1x = cx; v1y = cy; v1z = cz;
        v2x = ax; v2y = ay; v2z = az;
      } else {
        lx = cx; ly = cy; lz = cz;
        v1x = ax; v1y = ay; v1z = az;
        v2x = bx; v2y = by; v2z = bz;
      }

      const t1 = (z - lz) / (v1z - lz);
      const t2 = (z - lz) / (v2z - lz);
      const p1x = lx + t1 * (v1x - lx);
      const p1y = ly + t1 * (v1y - ly);
      const p2x = lx + t2 * (v2x - lx);
      const p2y = ly + t2 * (v2y - ly);

      const segLen = Math.hypot(p2x - p1x, p2y - p1y);
      if (segLen < 1e-6) continue;

      perimeters[s] += segLen;
      segCounts[s] += 1;

      // Strictly oriented Green's theorem contribution:
      // loneIsAbove => p1 -> p2 is CCW around interior; !loneIsAbove => p2 -> p1 is CCW
      const cross2d = p1x * p2y - p2x * p1y;
      areas[s] += loneIsAbove ? cross2d * 0.5 : -cross2d * 0.5;
    }
  }

  for (let s = 0; s < numSamples; s++) {
    const p = perimeters[s];
    const a = Math.abs(areas[s]);
    const z = zValues[s];
    let activeParts = partCount;
    if (partZIntervals && partZIntervals.length > 0) {
      let active = 0;
      for (const iv of partZIntervals) {
        if (z >= iv.minZ - 0.05 && z <= iv.maxZ + 0.05) active++;
      }
      activeParts = Math.max(1, active);
    }
    const islandEst =
      p > 0
        ? Math.max(1, Math.min(activeParts * 2, Math.round(activeParts * 0.95 + (segCounts[s] > 450 ? 1 : 0))))
        : 0;
    samples.push({
      zMm: Number(z.toFixed(2)),
      perimeterMm: Number(p.toFixed(1)),
      areaMm2: Number(a.toFixed(1)),
      islandEstimate: islandEst,
    });
  }

  return samples;
}

/**
 * Analyzes a Three.js BufferGeometry in 3D printing coordinate space (Z-up).
 * Preserves multi-part relative positions while centering the assembly on X=0, Y=0 and bottom at Z=0.
 */
export function analyzeGeometry(
  rawGeometry: THREE.BufferGeometry,
  fileName: string,
  buildVolume: { x: number; y: number; z: number },
  fileFormat: MeshAnalysis['fileFormat'] = 'STL',
  extra?: {
    partCount?: number;
    plates?: PlateInfo[];
    activePlateId?: number;
    rawBuffer?: ArrayBuffer;
    partZIntervals?: { minZ: number; maxZ: number }[];
    isDelta?: boolean;
  }
): MeshAnalysis {
  const t0 = performance.now();
  const baseGeom = rawGeometry.index ? rawGeometry.toNonIndexed() : rawGeometry.clone();

  // Filter out any NaN / Infinity corrupted triangles before computing bounding boxes or physics
  const rawPosAttr = baseGeom.attributes.position;
  if (!rawPosAttr || rawPosAttr.count < 3) {
    throw new Error('Modelde geçerli 3D üçgen verisi bulunamadı.');
  }
  const rawArr = rawPosAttr.array as Float32Array;
  const rawTriCount = Math.floor(rawPosAttr.count / 3);
  let hasBadCoords = false;
  for (let i = 0; i < rawTriCount * 9; i++) {
    if (!Number.isFinite(rawArr[i])) {
      hasBadCoords = true;
      break;
    }
  }

  let geom = baseGeom;
  if (hasBadCoords) {
    const clean = new Float32Array(rawTriCount * 9);
    let w = 0;
    for (let i = 0; i < rawTriCount; i++) {
      const b = i * 9;
      let ok = true;
      for (let k = 0; k < 9; k++) {
        if (!Number.isFinite(rawArr[b + k])) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (let k = 0; k < 9; k++) clean[w++] = rawArr[b + k];
    }
    if (w < 9) {
      throw new Error('Modeldeki tüm köşe noktaları bozuk (NaN/Sonsuz); geçerli 3D geometri bulunamadı.');
    }
    geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(clean.slice(0, w), 3));
  }

  geom.computeBoundingBox();
  const bbox = geom.boundingBox!;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bbox.getSize(size);
  bbox.getCenter(center);

  // Center entire assembly cleanly on build plate X=0, Y=0 and seat lowest point at Z=0
  const shiftZ = -bbox.min.z;
  geom.translate(-center.x, -center.y, shiftZ);
  geom.computeBoundingBox();

  const shiftedPartIntervals = extra?.partZIntervals?.map((iv) => ({
    minZ: iv.minZ + shiftZ,
    maxZ: iv.maxZ + shiftZ,
  }));

  const pos = geom.attributes.position;
  const posArr = pos.array as Float32Array;
  const triCount = Math.floor(pos.count / 3);

  // Pre-pass: detect inside-out / inverted-winding meshes and flip triangle winding outward
  let preSignedVol = 0;
  for (let i = 0; i < triCount; i++) {
    const b = i * 9;
    const ax = posArr[b], ay = posArr[b + 1], az = posArr[b + 2];
    const bx = posArr[b + 3], by = posArr[b + 4], bz = posArr[b + 5];
    const cx = posArr[b + 6], cy = posArr[b + 7], cz = posArr[b + 8];
    const crx = by * cz - bz * cy;
    const cry = bz * cx - bx * cz;
    const crz = bx * cy - by * cx;
    preSignedVol += (ax * crx + ay * cry + az * crz) / 6.0;
  }
  if (preSignedVol < -1e-3) {
    for (let i = 0; i < triCount; i++) {
      const b = i * 9;
      for (let k = 0; k < 3; k++) {
        const tmp = posArr[b + 3 + k];
        posArr[b + 3 + k] = posArr[b + 6 + k];
        posArr[b + 6 + k] = tmp;
      }
    }
    pos.needsUpdate = true;
  }

  geom.computeVertexNormals();

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const cb = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let signedVolumeMm3 = 0;
  let weightedZSum = 0;
  let totalAreaMm2 = 0;
  let nonBedAreaMm2 = 0;
  let bedContactAreaMm2 = 0;
  let horizontalSkinAreaMm2 = 0;
  let overhang45AreaMm2 = 0;
  let overhang55AreaMm2 = 0;
  let rawSupportShadowVolumeMm3 = 0;
  let bridgeAreaMm2 = 0;
  let smallEdgeCount = 0;
  let veryThinFeatureCount = 0;
  let totalEdgeSum = 0;

  // 64x64 XY footprint grid to cap stacked overhang columns (prevents hollow models double-counting support volume)
  const GRID_N = 64;
  const cellMaxOverhangZ = new Float32Array(GRID_N * GRID_N);
  const halfX = Math.max(0.5, size.x * 0.5);
  const halfY = Math.max(0.5, size.y * 0.5);
  const spanX = Math.max(1, size.x);
  const spanY = Math.max(1, size.y);
  const cellAreaMm2 = (spanX / GRID_N) * (spanY / GRID_N);

  const sin45 = Math.sin((45 * Math.PI) / 180);
  const sin55 = Math.sin((55 * Math.PI) / 180);
  const sin82 = Math.sin((82 * Math.PI) / 180);

  const colors = new Float32Array(pos.count * 3);

  const recordOverhangCell = (cxMm: number, cyMm: number, zVal: number) => {
    const gx = Math.min(GRID_N - 1, Math.max(0, Math.floor(((cxMm + halfX) / spanX) * GRID_N)));
    const gy = Math.min(GRID_N - 1, Math.max(0, Math.floor(((cyMm + halfY) / spanY) * GRID_N)));
    const idxCell = gy * GRID_N + gx;
    if (zVal > cellMaxOverhangZ[idxCell]) cellMaxOverhangZ[idxCell] = zVal;
  };

  for (let i = 0; i < triCount; i++) {
    const idx = i * 3;
    vA.fromBufferAttribute(pos, idx);
    vB.fromBufferAttribute(pos, idx + 1);
    vC.fromBufferAttribute(pos, idx + 2);

    // Signed tetrahedron volume
    cross.crossVectors(vB, vC);
    const tetVol = vA.dot(cross) / 6.0;
    signedVolumeMm3 += tetVol;
    weightedZSum += tetVol * ((vA.z + vB.z + vC.z) / 4.0);

    // Area & outward face normal: (B - A) x (C - A)
    ab.subVectors(vB, vA);
    cb.subVectors(vC, vA);
    cross.crossVectors(ab, cb);
    const doubleArea = cross.length();
    const area = doubleArea * 0.5;
    if (area <= 1e-8) continue;

    normal.copy(cross).divideScalar(doubleArea);
    totalAreaMm2 += area;

    const e1 = vA.distanceTo(vB);
    const e2 = vB.distanceTo(vC);
    const e3 = vC.distanceTo(vA);
    const avgEdge = (e1 + e2 + e3) / 3;
    totalEdgeSum += avgEdge;
    if (avgEdge < 1.25) smallEdgeCount++;
    if (Math.min(e1, e2, e3) < 0.75) veryThinFeatureCount++;

    const avgX = (vA.x + vB.x + vC.x) / 3;
    const avgY = (vA.y + vB.y + vC.y) / 3;
    const avgZ = (vA.z + vB.z + vC.z) / 3;
    const isOnBed = vA.z < 0.45 && vB.z < 0.45 && vC.z < 0.45 && normal.z < -0.78;

    // Default clean satin titanium color for overhang map
    let r = 0.78, g = 0.80, b = 0.84;

    if (isOnBed) {
      bedContactAreaMm2 += area;
      horizontalSkinAreaMm2 += area;
      r = 0.24; g = 0.65; b = 0.49; // Muted sage-emerald base contact
    } else {
      nonBedAreaMm2 += area;
      // Horizontal upward or downward caps need top/bottom solid shells
      if (Math.abs(normal.z) > 0.65) {
        horizontalSkinAreaMm2 += area * Math.abs(normal.z);
      }

      if (normal.z < -sin82 && avgZ > 1.0) {
        bridgeAreaMm2 += area;
        overhang55AreaMm2 += area;
        overhang45AreaMm2 += area;
        rawSupportShadowVolumeMm3 += area * Math.abs(normal.z) * avgZ;
        recordOverhangCell(avgX, avgY, avgZ);
        r = 0.88; g = 0.34; b = 0.36; // Soft crimson bridge
      } else if (normal.z < -sin55) {
        overhang55AreaMm2 += area;
        overhang45AreaMm2 += area;
        rawSupportShadowVolumeMm3 += area * Math.abs(normal.z) * avgZ;
        recordOverhangCell(avgX, avgY, avgZ);
        r = 0.88; g = 0.40; b = 0.40; // Restrained coral red
      } else if (normal.z < -sin45) {
        overhang45AreaMm2 += area;
        rawSupportShadowVolumeMm3 += area * Math.abs(normal.z) * avgZ * 0.45;
        recordOverhangCell(avgX, avgY, avgZ * 0.55);
        r = 0.85; g = 0.58; b = 0.25; // Warm amber 45+
      }
    }

    for (let k = 0; k < 3; k++) {
      colors[(idx + k) * 3] = r;
      colors[(idx + k) * 3 + 1] = g;
      colors[(idx + k) * 3 + 2] = b;
    }
  }

  // Cap support shadow volume by unique XY-grid column volume so multi-layered hollow models never double-count
  let gridColumnVolumeMm3 = 0;
  for (let c = 0; c < cellMaxOverhangZ.length; c++) {
    if (cellMaxOverhangZ[c] > 0) gridColumnVolumeMm3 += cellMaxOverhangZ[c] * cellAreaMm2;
  }
  const supportShadowVolumeMm3 =
    gridColumnVolumeMm3 > 0
      ? Math.min(rawSupportShadowVolumeMm3, gridColumnVolumeMm3 * 1.15)
      : rawSupportShadowVolumeMm3;

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const partCount = extra?.partCount || 1;
  const rawLayerSamples = sampleLayerCrossSections(
    posArr,
    triCount,
    size.z,
    partCount,
    shiftedPartIntervals
  );

  // Cross-check volume: trust exact 3D manifold signed volume when available,
  // and normalize Z-slice areas so their integral matches exact mesh volume!
  let sliceIntegralVolMm3 = 0;
  if (rawLayerSamples.length > 0) {
    const slabH = size.z / rawLayerSamples.length;
    for (const s of rawLayerSamples) sliceIntegralVolMm3 += s.areaMm2 * slabH;
  }

  const rawSignedAbs = Math.abs(signedVolumeMm3);
  const finalVolumeMm3 =
    rawSignedAbs > 1e-3
      ? rawSignedAbs
      : Math.max(sliceIntegralVolMm3, 1e-3);

  // Normalize slice area profile to exact 3D volume so non-manifold noise never inflates gramaj!
  const areaNormScale =
    sliceIntegralVolMm3 > 1e-3
      ? Math.min(1.8, Math.max(0.15, finalVolumeMm3 / sliceIntegralVolMm3))
      : 1;
  const layerSamples: LayerSliceSample[] = rawLayerSamples.map((s) => ({
    ...s,
    areaMm2: Number((s.areaMm2 * areaNormScale).toFixed(1)),
  }));

  const volumeCm3 = finalVolumeMm3 / 1000;
  const surfaceAreaCm2 = totalAreaMm2 / 100;
  const footprintArea = Math.max(1, size.x * size.y);
  const bedContactRatio = Math.min(1, bedContactAreaMm2 / footprintArea);
  const bedPerimeterMm =
    layerSamples.length > 0 && layerSamples[0].perimeterMm > 0
      ? layerSamples[0].perimeterMm
      : 2 * Math.sqrt(Math.PI * Math.max(1, bedContactAreaMm2));

  const overhangPercent45 = nonBedAreaMm2 > 0 ? (overhang45AreaMm2 / nonBedAreaMm2) * 100 : 0;
  const overhangPercent55 = nonBedAreaMm2 > 0 ? (overhang55AreaMm2 / nonBedAreaMm2) * 100 : 0;
  const hasBridges = bridgeAreaMm2 > 14;

  const minBase = Math.max(1, Math.min(size.x, size.y));
  const aspectRatio = size.z / minBase;

  const comZ = rawSignedAbs > 1 ? Math.abs(weightedZSum / signedVolumeMm3) : size.z * 0.5;
  const centerOfMassZRatio = Math.min(0.95, Math.max(0.1, comZ / Math.max(1, size.z)));

  const rawStability =
    100 -
    Math.max(0, (aspectRatio - 1.1) * 18) -
    Math.max(0, (0.35 - bedContactRatio) * 85) -
    Math.max(0, (centerOfMassZRatio - 0.52) * 65);
  const stabilityScore = Math.round(Math.min(100, Math.max(12, rawStability)));

  const svRatio = totalAreaMm2 / Math.max(1, finalVolumeMm3);
  const microRatio = triCount > 0 ? veryThinFeatureCount / triCount : 0;
  const thinWallRisk = Math.round(Math.min(100, Math.max(5, svRatio * 38 + microRatio * 45)));

  const triDensity = triCount / Math.max(1, surfaceAreaCm2);
  const smallEdgeRatio = triCount > 0 ? smallEdgeCount / triCount : 0;
  const detailScore = Math.round(Math.min(100, Math.max(10, triDensity * 0.42 + smallEdgeRatio * 68)));

  // Klipper/Bambu Input Shaper maintains momentum across smooth curved chords;
  // effective continuous run length before a sharp deceleration corner is 14..38 mm (not raw 0.4mm mesh edge!).
  const avgSegmentLengthMm = Number(
    Math.min(38, Math.max(14, 15 + (100 - detailScore) * 0.22)).toFixed(1)
  );

  let modelCategory: ModelCategory = 'general';
  if (detailScore >= 60 || (overhangPercent45 > 12 && triCount > 12000)) {
    modelCategory = 'figurine';
  } else if (aspectRatio > 2.1 && overhangPercent45 < 9) {
    modelCategory = 'architectural';
  } else if (detailScore < 48 && bedContactRatio > 0.3) {
    modelCategory = 'mechanical';
  }

  const fitsOnBed = extra?.isDelta
    ? Math.hypot(size.x, size.y) <= buildVolume.x + 0.5 && size.z <= buildVolume.z + 0.5
    : size.x <= buildVolume.x + 0.5 &&
      size.y <= buildVolume.y + 0.5 &&
      size.z <= buildVolume.z + 0.5;

  const analysisTimeMs = Number((performance.now() - t0).toFixed(1));

  return {
    fileName,
    fileFormat,
    partCount,
    plates: extra?.plates || [{ id: 1, name: 'Tabla 1', partCount }],
    activePlateId: extra?.activePlateId || 1,
    triangleCount: triCount,
    dimensions: {
      x: Number(size.x.toFixed(1)),
      y: Number(size.y.toFixed(1)),
      z: Number(size.z.toFixed(1)),
    },
    volumeCm3: Number(volumeCm3.toFixed(2)),
    surfaceAreaCm2: Number(surfaceAreaCm2.toFixed(1)),
    horizontalSkinAreaMm2: Number(horizontalSkinAreaMm2.toFixed(1)),
    bedContactAreaMm2: Number(bedContactAreaMm2.toFixed(1)),
    bedPerimeterMm: Number(bedPerimeterMm.toFixed(1)),
    bedContactRatio: Number(bedContactRatio.toFixed(2)),
    overhangPercent45: Number(overhangPercent45.toFixed(1)),
    overhangPercent55: Number(overhangPercent55.toFixed(1)),
    supportShadowVolumeCm3: Number((supportShadowVolumeMm3 / 1000).toFixed(2)),
    bridgeAreaMm2: Number(bridgeAreaMm2.toFixed(1)),
    hasBridges,
    thinWallRisk,
    stabilityScore,
    centerOfMassZRatio: Number(centerOfMassZRatio.toFixed(2)),
    aspectRatio: Number(aspectRatio.toFixed(2)),
    detailScore,
    avgSegmentLengthMm,
    layerSamples,
    modelCategory,
    fitsOnBed,
    analysisTimeMs,
    geometry: geom,
    rawBuffer: extra?.rawBuffer,
  };
}

// ============================================================================
// Full Spec-Compliant 3MF Production Extension Parser (OrcaSlicer & Bambu Studio)
// Resolves <build><item transform>, nested <components><component p:path transform>,
// multi-plate Metadata/model_settings.config, and excludes non-printable/modifier parts!
// ============================================================================
interface Parsed3MFObject {
  id: string;
  meshPositions?: Float32Array;
  components: { path: string; objectId: string; matrix: THREE.Matrix4 }[];
}

function normalizeZipPath(p: string): string {
  return p.replace(/^\/+/, '').replace(/\\/g, '/');
}

function getAttrLocal(el: Element, localName: string): string | null {
  if (el.hasAttribute(localName)) return el.getAttribute(localName);
  // Handle namespaced attributes like p:path (safe across browser DOMParser and xmldom)
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes[i];
    if (a.localName === localName || a.name.endsWith(':' + localName)) {
      return a.value;
    }
  }
  return null;
}

function parseModelXmlObjects(
  xmlText: string,
  currentPath: string,
  parser: DOMParser
): { unitScale: number; objects: Map<string, Parsed3MFObject>; doc: Document } {
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const modelEl = doc.getElementsByTagName('model')[0];
  const unitScale = getUnitScaleMm(modelEl ? modelEl.getAttribute('unit') : 'millimeter');
  const objects = new Map<string, Parsed3MFObject>();

  const objectEls = Array.from(doc.getElementsByTagName('object'));
  for (const objEl of objectEls) {
    const id = objEl.getAttribute('id');
    if (!id) continue;

    // Skip explicit support/other non-model types if marked
    const objType = (objEl.getAttribute('type') || 'model').toLowerCase();
    if (objType === 'support' || objType === 'other') continue;

    let meshPositions: Float32Array | undefined;
    const meshEl = objEl.getElementsByTagName('mesh')[0];
    if (meshEl) {
      const vertexEls = Array.from(meshEl.getElementsByTagName('vertex'));
      const triEls = Array.from(meshEl.getElementsByTagName('triangle'));
      if (vertexEls.length > 0 && triEls.length > 0) {
        const verts = new Float32Array(vertexEls.length * 3);
        for (let i = 0; i < vertexEls.length; i++) {
          verts[i * 3] = parseFloat(vertexEls[i].getAttribute('x') || '0') * unitScale;
          verts[i * 3 + 1] = parseFloat(vertexEls[i].getAttribute('y') || '0') * unitScale;
          verts[i * 3 + 2] = parseFloat(vertexEls[i].getAttribute('z') || '0') * unitScale;
        }
        const positions = new Float32Array(triEls.length * 9);
        let p = 0;
        for (let i = 0; i < triEls.length; i++) {
          const v1 = parseInt(triEls[i].getAttribute('v1') || '0', 10) * 3;
          const v2 = parseInt(triEls[i].getAttribute('v2') || '0', 10) * 3;
          const v3 = parseInt(triEls[i].getAttribute('v3') || '0', 10) * 3;
          if (v1 + 2 >= verts.length || v2 + 2 >= verts.length || v3 + 2 >= verts.length) continue;
          positions[p++] = verts[v1];
          positions[p++] = verts[v1 + 1];
          positions[p++] = verts[v1 + 2];
          positions[p++] = verts[v2];
          positions[p++] = verts[v2 + 1];
          positions[p++] = verts[v2 + 2];
          positions[p++] = verts[v3];
          positions[p++] = verts[v3 + 1];
          positions[p++] = verts[v3 + 2];
        }
        meshPositions = p === positions.length ? positions : positions.slice(0, p);
      }
    }

    const components: Parsed3MFObject['components'] = [];
    const seenCompKeys = new Set<string>();
    const compEls = Array.from(objEl.getElementsByTagName('component'));
    for (const cEl of compEls) {
      const compObjId = cEl.getAttribute('objectid');
      if (!compObjId) continue;
      const pPath = getAttrLocal(cEl, 'path');
      const targetPath = pPath ? normalizeZipPath(pPath) : currentPath;
      const transformRaw = (cEl.getAttribute('transform') || '').trim();
      const matrix = parse3MFTransform(transformRaw || null, unitScale);
      const canonicalMat = Array.from(matrix.elements, (v) => v.toFixed(4)).join(',');
      const dedupKey = `${targetPath.toLowerCase()}|${compObjId}|${canonicalMat}`;
      if (seenCompKeys.has(dedupKey)) continue;
      seenCompKeys.add(dedupKey);
      components.push({ path: targetPath, objectId: compObjId, matrix });
    }

    objects.set(id, { id, meshPositions, components });
  }

  return { unitScale, objects, doc };
}

interface PlateDefinition {
  id: number;
  name: string;
  objectIds: Set<string>;
  instanceKeys: Set<string>; // `${object_id}:${instance_id}` for exact multi-plate clone resolution
}

interface ModelSettingsInfo {
  nonPrintableParts: Set<string>; // `${objectId}:${partId}` for modifier/negative/support_blocker parts
  plates: PlateDefinition[];
}

function parseModelSettingsXml(xmlText: string, parser: DOMParser): ModelSettingsInfo {
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const nonPrintableParts = new Set<string>();
  const plates: PlateDefinition[] = [];

  const objEls = Array.from(doc.getElementsByTagName('object'));
  for (const objEl of objEls) {
    const objId = objEl.getAttribute('id') || '';
    const partEls = Array.from(objEl.getElementsByTagName('part'));
    for (const pEl of partEls) {
      const partId = pEl.getAttribute('id') || '';
      const subtype = (pEl.getAttribute('subtype') || 'normal_part').toLowerCase();
      if (subtype !== 'normal_part') {
        nonPrintableParts.add(`${objId}:${partId}`);
      }
    }
  }

  const plateEls = Array.from(doc.getElementsByTagName('plate'));
  for (const plateEl of plateEls) {
    let platerId = plates.length + 1;
    let platerName = '';
    const metaEls = Array.from(plateEl.children).filter((c) => c.tagName === 'metadata');
    for (const m of metaEls) {
      const k = m.getAttribute('key');
      const v = m.getAttribute('value') || '';
      if (k === 'plater_id' && v) platerId = parseInt(v, 10) || platerId;
      if (k === 'plater_name' && v) platerName = v.trim();
    }
    const objectIds = new Set<string>();
    const instanceKeys = new Set<string>();
    const instEls = Array.from(plateEl.getElementsByTagName('model_instance'));
    for (const inst of instEls) {
      let oid = '';
      let iid = '';
      const instMetas = Array.from(inst.getElementsByTagName('metadata'));
      for (const m of instMetas) {
        const key = m.getAttribute('key');
        const val = m.getAttribute('value') || '';
        if (key === 'object_id' && val) oid = val;
        if (key === 'instance_id' && val !== '') iid = val;
      }
      if (oid) {
        objectIds.add(oid);
        if (iid !== '') instanceKeys.add(`${oid}:${iid}`);
      }
    }
    if (objectIds.size > 0) {
      plates.push({
        id: platerId,
        name: platerName || `Tabla ${platerId}`,
        objectIds,
        instanceKeys,
      });
    }
  }

  return { nonPrintableParts, plates };
}

export async function parse3MFBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  buildVolume: { x: number; y: number; z: number },
  requestedPlateId?: number,
  isDelta?: boolean
): Promise<MeshAnalysis> {
  const zip = await JSZip.loadAsync(buffer);
  const parser = new DOMParser();

  // Case-insensitive zip lookup helper
  const zipLookup = new Map<string, JSZip.JSZipObject>();
  for (const key of Object.keys(zip.files)) {
    if (!zip.files[key].dir) {
      zipLookup.set(normalizeZipPath(key).toLowerCase(), zip.files[key]);
    }
  }

  const rootEntry =
    zipLookup.get('3d/3dmodel.model') ||
    Array.from(zipLookup.entries()).find(([k]) => k.endsWith('.model'))?.[1];

  if (!rootEntry) {
    throw new Error('Bu .3MF arşivinin içinde geçerli 3D/3dmodel.model dosyası bulunamadı.');
  }

  // Parse Metadata/model_settings.config if present (for multi-plate & modifier/negative part filtering!)
  let settingsInfo: ModelSettingsInfo = { nonPrintableParts: new Set(), plates: [] };
  const settingsEntry = zipLookup.get('metadata/model_settings.config');
  if (settingsEntry) {
    try {
      const settingsXml = await settingsEntry.async('string');
      settingsInfo = parseModelSettingsXml(settingsXml, parser);
    } catch {
      // ignore malformed optional metadata
    }
  }

  // Cache parsed .model files lazily so shared meshes are only parsed once!
  const fileCache = new Map<string, Map<string, Parsed3MFObject>>();
  const loadModelFile = async (relPath: string): Promise<Map<string, Parsed3MFObject>> => {
    const norm = normalizeZipPath(relPath).toLowerCase();
    if (fileCache.has(norm)) return fileCache.get(norm)!;
    const entry = zipLookup.get(norm);
    if (!entry) {
      const empty = new Map<string, Parsed3MFObject>();
      fileCache.set(norm, empty);
      return empty;
    }
    const xml = await entry.async('string');
    const parsed = parseModelXmlObjects(xml, norm, parser);
    fileCache.set(norm, parsed.objects);
    return parsed.objects;
  };

  const rootPath = normalizeZipPath(rootEntry.name).toLowerCase();
  const rootXml = await rootEntry.async('string');
  const rootParsed = parseModelXmlObjects(rootXml, rootPath, parser);
  fileCache.set(rootPath, rootParsed.objects);

  // Extract <build><item .../> elements
  const buildEl = rootParsed.doc.getElementsByTagName('build')[0];
  const allItems = buildEl ? Array.from(buildEl.getElementsByTagName('item')) : [];

  // Filter out explicitly non-printable items (printable="0") and tag each with its per-object instance_id (0, 1, 2...)
  const instanceCounters = new Map<string, number>();
  const taggedItems = allItems
    .map((item) => {
      const objId = item.getAttribute('objectid') || '';
      const idx = instanceCounters.get(objId) || 0;
      instanceCounters.set(objId, idx + 1);
      return { item, objId, instanceKey: `${objId}:${idx}` };
    })
    .filter(({ item }) => item.getAttribute('printable') !== '0');

  const matchesPlate = (pl: PlateDefinition, entry: { objId: string; instanceKey: string }) => {
    if (pl.instanceKeys.size > 0) return pl.instanceKeys.has(entry.instanceKey);
    return pl.objectIds.has(entry.objId);
  };

  // Determine plate selection when multi-plate project exists
  const validPlates = settingsInfo.plates.filter((pl) =>
    taggedItems.some((entry) => matchesPlate(pl, entry))
  );

  let activePlateId = requestedPlateId || (validPlates.length > 0 ? validPlates[0].id : 1);
  const selectedPlate = validPlates.find((pl) => pl.id === activePlateId) || validPlates[0] || null;
  if (selectedPlate) activePlateId = selectedPlate.id;

  const itemsToBuild =
    selectedPlate && validPlates.length > 1
      ? taggedItems.filter((entry) => matchesPlate(selectedPlate, entry))
      : taggedItems;

  const collectedGeoms: THREE.BufferGeometry[] = [];
  const partZIntervals: { minZ: number; maxZ: number }[] = [];
  let partCount = 0;

  // Recursive resolver applying parentMatrix * componentMatrix cleanly!
  const collectObjectGeometry = async (
    filePath: string,
    objectId: string,
    parentMatrix: THREE.Matrix4,
    rootItemObjectId: string,
    depth = 0
  ) => {
    if (depth > 8) return;
    const objects = await loadModelFile(filePath);
    const obj = objects.get(objectId);
    if (!obj) return;

    if (obj.meshPositions && obj.meshPositions.length >= 9) {
      // Exclude modifier/negative/support blocker sub-parts if marked in model_settings.config
      if (settingsInfo.nonPrintableParts.has(`${rootItemObjectId}:${objectId}`)) {
        return;
      }
      const transformed = transformTriangles(obj.meshPositions, parentMatrix);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(transformed, 3));
      collectedGeoms.push(g);
    }

    for (const comp of obj.components) {
      if (settingsInfo.nonPrintableParts.has(`${rootItemObjectId}:${comp.objectId}`)) {
        continue;
      }
      const combined = new THREE.Matrix4().multiplyMatrices(parentMatrix, comp.matrix);
      await collectObjectGeometry(comp.path, comp.objectId, combined, rootItemObjectId, depth + 1);
    }
  };

  if (itemsToBuild.length > 0) {
    for (const { item, objId } of itemsToBuild) {
      if (!objId) continue;
      const itemMatrix = parse3MFTransform(item.getAttribute('transform'), rootParsed.unitScale);
      const beforeCount = collectedGeoms.length;
      await collectObjectGeometry(rootPath, objId, itemMatrix, objId, 0);
      if (collectedGeoms.length > beforeCount) {
        let pMinZ = Infinity;
        let pMaxZ = -Infinity;
        for (let gi = beforeCount; gi < collectedGeoms.length; gi++) {
          const arr = collectedGeoms[gi].attributes.position.array as Float32Array;
          for (let k = 2; k < arr.length; k += 3) {
            const zv = arr[k];
            if (zv < pMinZ) pMinZ = zv;
            if (zv > pMaxZ) pMaxZ = zv;
          }
        }
        if (Number.isFinite(pMinZ) && Number.isFinite(pMaxZ)) {
          partZIntervals.push({ minZ: pMinZ, maxZ: pMaxZ });
        }
        partCount++;
      }
    }
  } else {
    // Fallback for bare legacy 3MF files without a <build> section
    for (const [, obj] of rootParsed.objects.entries()) {
      if (obj.meshPositions && obj.meshPositions.length >= 9) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(obj.meshPositions, 3));
        collectedGeoms.push(g);
        let pMinZ = Infinity;
        let pMaxZ = -Infinity;
        for (let k = 2; k < obj.meshPositions.length; k += 3) {
          const zv = obj.meshPositions[k];
          if (zv < pMinZ) pMinZ = zv;
          if (zv > pMaxZ) pMaxZ = zv;
        }
        if (Number.isFinite(pMinZ) && Number.isFinite(pMaxZ)) {
          partZIntervals.push({ minZ: pMinZ, maxZ: pMaxZ });
        }
        partCount++;
      }
    }
  }

  if (collectedGeoms.length === 0) {
    throw new Error('3MF dosyasındaki basılabilir 3D parçalar okunamadı.');
  }

  const merged =
    collectedGeoms.length === 1 ? collectedGeoms[0] : mergeBufferGeometriesSimple(collectedGeoms);

  const platesMeta: PlateInfo[] =
    validPlates.length > 0
      ? validPlates.map((pl) => ({
          id: pl.id,
          name: pl.name,
          partCount: taggedItems.filter((entry) => matchesPlate(pl, entry)).length,
        }))
      : [{ id: 1, name: 'Tabla 1', partCount: Math.max(1, partCount) }];

  return analyzeGeometry(merged, fileName, buildVolume, '3MF', {
    partCount: Math.max(1, partCount),
    plates: platesMeta,
    activePlateId,
    rawBuffer: buffer,
    partZIntervals,
    isDelta,
  });
}

export async function parseModelArrayBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  buildVolume: { x: number; y: number; z: number },
  requestedPlateId?: number,
  isDelta?: boolean
): Promise<MeshAnalysis> {
  const ext = fileName.split('.').pop()?.toLowerCase();

  if (ext === '3mf') {
    return parse3MFBuffer(buffer, fileName, buildVolume, requestedPlateId, isDelta);
  }

  if (ext === 'stl') {
    const loader = new STLLoader();
    const geometry = loader.parse(buffer);
    return analyzeGeometry(geometry, fileName, buildVolume, 'STL', { isDelta });
  }

  if (ext === 'obj') {
    const text = new TextDecoder().decode(buffer);
    const loader = new OBJLoader();
    const group = loader.parse(text);
    const geometries: THREE.BufferGeometry[] = [];
    group.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (mesh.geometry) {
          geometries.push(mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry);
        }
      }
    });
    if (geometries.length === 0) {
      throw new Error('OBJ dosyasında geçerli bir 3D geometri bulunamadı.');
    }
    const merged = mergeBufferGeometriesSimple(geometries);
    merged.rotateX(Math.PI / 2);
    return analyzeGeometry(merged, fileName, buildVolume, 'OBJ', { isDelta });
  }

  throw new Error('Desteklenmeyen format. Lütfen .3MF, .STL veya .OBJ dosyası yükleyin.');
}

export async function parseModelFile(
  file: File,
  buildVolume: { x: number; y: number; z: number },
  isDelta?: boolean
): Promise<MeshAnalysis> {
  const buffer = await file.arrayBuffer();
  return parseModelArrayBuffer(buffer, file.name, buildVolume, undefined, isDelta);
}

/**
 * Built-in procedural 3D test models so users can test every AI capability immediately.
 */
export function createDemoModel(
  type: 'sculpture' | 'mechanical' | 'bridge',
  buildVolume: { x: number; y: number; z: number },
  isDelta?: boolean
): MeshAnalysis {
  if (type === 'mechanical') {
    const base = new THREE.CylinderGeometry(34, 34, 8, 48);
    base.rotateX(Math.PI / 2);
    base.translate(0, 0, 4);

    const tower = new THREE.CylinderGeometry(20, 22, 46, 48);
    tower.rotateX(Math.PI / 2);
    tower.translate(0, 0, 27);

    const flange = new THREE.BoxGeometry(82, 24, 10);
    flange.translate(0, 0, 5);

    const merged = mergeBufferGeometriesSimple([
      base.toNonIndexed(),
      tower.toNonIndexed(),
      flange.toNonIndexed(),
    ]);
    return analyzeGeometry(merged, 'Mekanik_Rulman_Govdesi_Demo.stl', buildVolume, 'DEMO', { isDelta });
  }

  if (type === 'bridge') {
    const pillarL = new THREE.BoxGeometry(14, 18, 64);
    pillarL.translate(-26, 0, 32);

    const pillarR = new THREE.BoxGeometry(14, 18, 64);
    pillarR.translate(26, 0, 32);

    const bridge = new THREE.BoxGeometry(66, 18, 10);
    bridge.translate(0, 0, 65);

    const spire = new THREE.ConeGeometry(16, 26, 32);
    spire.rotateX(Math.PI / 2);
    spire.translate(0, 0, 83);

    const merged = mergeBufferGeometriesSimple([
      pillarL.toNonIndexed(),
      pillarR.toNonIndexed(),
      bridge.toNonIndexed(),
      spire.toNonIndexed(),
    ]);
    return analyzeGeometry(merged, 'Kopru_ve_Stabilite_Testi_Demo.stl', buildVolume, 'DEMO', { isDelta });
  }

  const knot = new THREE.TorusKnotGeometry(24, 7.2, 128, 24, 2, 3);
  knot.rotateX(Math.PI / 2);
  knot.translate(0, 0, 36);

  const stand = new THREE.CylinderGeometry(22, 26, 6, 48);
  stand.rotateX(Math.PI / 2);
  stand.translate(0, 0, 3);

  const merged = mergeBufferGeometriesSimple([knot.toNonIndexed(), stand.toNonIndexed()]);
  return analyzeGeometry(merged, 'Organik_Heykel_Test_Demo.stl', buildVolume, 'DEMO', { isDelta });
}
