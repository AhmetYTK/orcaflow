import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import JSZip from 'jszip';

export type ModelCategory = 'figurine' | 'mechanical' | 'architectural' | 'general';

export interface MeshAnalysis {
  fileName: string;
  fileFormat: 'STL' | 'OBJ' | '3MF' | 'DEMO';
  triangleCount: number;
  dimensions: { x: number; y: number; z: number }; // mm (Z is height in 3D printing)
  volumeCm3: number;
  surfaceAreaCm2: number;
  bedContactAreaMm2: number;
  bedContactRatio: number; // 0..1
  overhangPercent45: number; // % of non-bed surface area > 45 deg overhang
  overhangPercent55: number; // % of non-bed surface area > 55 deg overhang
  bridgeAreaMm2: number;
  hasBridges: boolean;
  thinWallRisk: number; // 0..100
  stabilityScore: number; // 0..100 (100 = rock solid, lower = prone to tipping)
  centerOfMassZRatio: number; // 0..1 (higher = top heavy)
  aspectRatio: number; // height / min(width, depth)
  detailScore: number; // 0..100
  modelCategory: ModelCategory;
  fitsOnBed: boolean;
  analysisTimeMs: number;
  geometry: THREE.BufferGeometry;
}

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
 * Analyzes a Three.js BufferGeometry in 3D printing coordinate space (Z-up).
 * Computes volume, area, overhangs, bridges, center-of-mass stability, thin-wall risk, and detail density.
 */
export function analyzeGeometry(
  rawGeometry: THREE.BufferGeometry,
  fileName: string,
  buildVolume: { x: number; y: number; z: number },
  fileFormat: MeshAnalysis['fileFormat'] = 'STL'
): MeshAnalysis {
  const t0 = performance.now();
  const geom = rawGeometry.index ? rawGeometry.toNonIndexed() : rawGeometry.clone();
  geom.computeVertexNormals();
  geom.computeBoundingBox();

  const bbox = geom.boundingBox!;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bbox.getSize(size);
  bbox.getCenter(center);

  // Center on X=0, Y=0 and seat flat on build plate Z=0
  geom.translate(-center.x, -center.y, -bbox.min.z);
  geom.computeBoundingBox();

  const pos = geom.attributes.position;
  const triCount = Math.floor(pos.count / 3);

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
  let overhang45AreaMm2 = 0;
  let overhang55AreaMm2 = 0;
  let bridgeAreaMm2 = 0;
  let smallEdgeCount = 0;
  let veryThinFeatureCount = 0;

  const sin45 = Math.sin((45 * Math.PI) / 180);
  const sin55 = Math.sin((55 * Math.PI) / 180);
  const sin82 = Math.sin((82 * Math.PI) / 180);

  const colors = new Float32Array(pos.count * 3);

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

    // Triangle area & normal
    cb.subVectors(vC, vB);
    ab.subVectors(vA, vB);
    cross.crossVectors(cb, ab);
    const doubleArea = cross.length();
    const area = doubleArea * 0.5;
    if (area <= 1e-8) continue;

    normal.copy(cross).divideScalar(doubleArea);
    totalAreaMm2 += area;

    const e1 = vA.distanceTo(vB);
    const e2 = vB.distanceTo(vC);
    const e3 = vC.distanceTo(vA);
    const avgEdge = (e1 + e2 + e3) / 3;
    if (avgEdge < 1.25) smallEdgeCount++;
    if (Math.min(e1, e2, e3) < 0.75) veryThinFeatureCount++;

    const avgZ = (vA.z + vB.z + vC.z) / 3;
    const isOnBed = vA.z < 0.35 && vB.z < 0.35 && vC.z < 0.35 && normal.z < -0.82;

    // Default Apple Space Silver color for overhang heatmap
    let r = 0.76, g = 0.79, b = 0.85;

    if (isOnBed) {
      bedContactAreaMm2 += area;
      r = 0.2; g = 0.78; b = 0.35; // Apple Green base contact indicator
    } else {
      nonBedAreaMm2 += area;
      if (normal.z < -sin82 && avgZ > 1.2) {
        bridgeAreaMm2 += area;
        overhang55AreaMm2 += area;
        overhang45AreaMm2 += area;
        // Bridge / extreme ceiling: Apple Purple-Red
        r = 0.98; g = 0.22; b = 0.35;
      } else if (normal.z < -sin55) {
        overhang55AreaMm2 += area;
        overhang45AreaMm2 += area;
        // Severe overhang: Apple Red
        r = 1.0; g = 0.27; b = 0.23;
      } else if (normal.z < -sin45) {
        overhang45AreaMm2 += area;
        // Moderate overhang: Apple Orange
        r = 1.0; g = 0.62; b = 0.04;
      }
    }

    for (let k = 0; k < 3; k++) {
      colors[(idx + k) * 3] = r;
      colors[(idx + k) * 3 + 1] = g;
      colors[(idx + k) * 3 + 2] = b;
    }
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const absVolMm3 = Math.max(100, Math.abs(signedVolumeMm3));
  const volumeCm3 = absVolMm3 / 1000;
  const surfaceAreaCm2 = totalAreaMm2 / 100;
  const footprintArea = Math.max(1, size.x * size.y);
  const bedContactRatio = Math.min(1, bedContactAreaMm2 / footprintArea);

  const overhangPercent45 = nonBedAreaMm2 > 0 ? (overhang45AreaMm2 / nonBedAreaMm2) * 100 : 0;
  const overhangPercent55 = nonBedAreaMm2 > 0 ? (overhang55AreaMm2 / nonBedAreaMm2) * 100 : 0;
  const hasBridges = bridgeAreaMm2 > 14;

  const minBase = Math.max(1, Math.min(size.x, size.y));
  const aspectRatio = size.z / minBase;

  // Center of Mass Z ratio (0.5 = uniform, >0.58 = top-heavy!)
  const comZ = Math.abs(signedVolumeMm3) > 1 ? Math.abs(weightedZSum / signedVolumeMm3) : size.z * 0.5;
  const centerOfMassZRatio = Math.min(0.95, Math.max(0.1, comZ / Math.max(1, size.z)));

  // Stability score (0-100)
  const rawStability =
    100 -
    Math.max(0, (aspectRatio - 1.1) * 18) -
    Math.max(0, (0.35 - bedContactRatio) * 85) -
    Math.max(0, (centerOfMassZRatio - 0.52) * 65);
  const stabilityScore = Math.round(Math.min(100, Math.max(12, rawStability)));

  // Thin-wall risk (surface-to-volume ratio + micro-edge density)
  const svRatio = totalAreaMm2 / Math.max(1, absVolMm3); // high means thin shell/walls
  const microRatio = triCount > 0 ? veryThinFeatureCount / triCount : 0;
  const thinWallRisk = Math.round(Math.min(100, Math.max(5, svRatio * 38 + microRatio * 45)));

  // Detail score
  const triDensity = triCount / Math.max(1, surfaceAreaCm2);
  const smallEdgeRatio = triCount > 0 ? smallEdgeCount / triCount : 0;
  const detailScore = Math.round(Math.min(100, Math.max(10, triDensity * 0.42 + smallEdgeRatio * 68)));

  let modelCategory: ModelCategory = 'general';
  if (detailScore >= 60 || (overhangPercent45 > 12 && triCount > 12000)) {
    modelCategory = 'figurine';
  } else if (aspectRatio > 2.1 && overhangPercent45 < 9) {
    modelCategory = 'architectural';
  } else if (detailScore < 48 && bedContactRatio > 0.3) {
    modelCategory = 'mechanical';
  }

  const fitsOnBed =
    size.x <= buildVolume.x && size.y <= buildVolume.y && size.z <= buildVolume.z;

  const analysisTimeMs = Number((performance.now() - t0).toFixed(1));

  return {
    fileName,
    fileFormat,
    triangleCount: triCount,
    dimensions: {
      x: Number(size.x.toFixed(1)),
      y: Number(size.y.toFixed(1)),
      z: Number(size.z.toFixed(1)),
    },
    volumeCm3: Number(volumeCm3.toFixed(2)),
    surfaceAreaCm2: Number(surfaceAreaCm2.toFixed(1)),
    bedContactAreaMm2: Number(bedContactAreaMm2.toFixed(1)),
    bedContactRatio: Number(bedContactRatio.toFixed(2)),
    overhangPercent45: Number(overhangPercent45.toFixed(1)),
    overhangPercent55: Number(overhangPercent55.toFixed(1)),
    bridgeAreaMm2: Number(bridgeAreaMm2.toFixed(1)),
    hasBridges,
    thinWallRisk,
    stabilityScore,
    centerOfMassZRatio: Number(centerOfMassZRatio.toFixed(2)),
    aspectRatio: Number(aspectRatio.toFixed(2)),
    detailScore,
    modelCategory,
    fitsOnBed,
    analysisTimeMs,
    geometry: geom,
  };
}

/**
 * Parses a standard or OrcaSlicer/Bambu Studio .3MF archive (ZIP containing XML .model files)
 * completely offline in the browser!
 */
export async function parse3MFBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  buildVolume: { x: number; y: number; z: number }
): Promise<MeshAnalysis> {
  const zip = await JSZip.loadAsync(buffer);
  const modelFiles = Object.keys(zip.files).filter(
    (name) => name.toLowerCase().endsWith('.model') && !zip.files[name].dir
  );

  if (modelFiles.length === 0) {
    throw new Error('Bu .3MF arşivinin içinde 3D mesh (.model) bulunamadı.');
  }

  const parser = new DOMParser();
  const geometries: THREE.BufferGeometry[] = [];

  for (const modelPath of modelFiles) {
    const xmlText = await zip.files[modelPath].async('string');
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const meshes = Array.from(doc.getElementsByTagName('mesh'));

    for (const meshEl of meshes) {
      const vertexEls = Array.from(meshEl.getElementsByTagName('vertex'));
      const triEls = Array.from(meshEl.getElementsByTagName('triangle'));
      if (vertexEls.length === 0 || triEls.length === 0) continue;

      const verts = new Float32Array(vertexEls.length * 3);
      for (let i = 0; i < vertexEls.length; i++) {
        verts[i * 3] = parseFloat(vertexEls[i].getAttribute('x') || '0');
        verts[i * 3 + 1] = parseFloat(vertexEls[i].getAttribute('y') || '0');
        verts[i * 3 + 2] = parseFloat(vertexEls[i].getAttribute('z') || '0');
      }

      const positions = new Float32Array(triEls.length * 9);
      let p = 0;
      for (let i = 0; i < triEls.length; i++) {
        const v1 = parseInt(triEls[i].getAttribute('v1') || '0', 10) * 3;
        const v2 = parseInt(triEls[i].getAttribute('v2') || '0', 10) * 3;
        const v3 = parseInt(triEls[i].getAttribute('v3') || '0', 10) * 3;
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

      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometries.push(g);
    }
  }

  if (geometries.length === 0) {
    throw new Error('3MF dosyasındaki 3D nesneler okunamadı.');
  }

  const merged = geometries.length === 1 ? geometries[0] : mergeBufferGeometriesSimple(geometries);
  return analyzeGeometry(merged, fileName, buildVolume, '3MF');
}

export async function parseModelArrayBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  buildVolume: { x: number; y: number; z: number }
): Promise<MeshAnalysis> {
  const ext = fileName.split('.').pop()?.toLowerCase();

  if (ext === '3mf') {
    return parse3MFBuffer(buffer, fileName, buildVolume);
  }

  if (ext === 'stl') {
    const loader = new STLLoader();
    const geometry = loader.parse(buffer);
    return analyzeGeometry(geometry, fileName, buildVolume, 'STL');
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
    return analyzeGeometry(merged, fileName, buildVolume, 'OBJ');
  }

  throw new Error('Desteklenmeyen format. Lütfen .3MF, .STL veya .OBJ dosyası yükleyin.');
}

export async function parseModelFile(
  file: File,
  buildVolume: { x: number; y: number; z: number }
): Promise<MeshAnalysis> {
  const buffer = await file.arrayBuffer();
  return parseModelArrayBuffer(buffer, file.name, buildVolume);
}

/**
 * Built-in procedural 3D test models so users can test every AI capability immediately.
 */
export function createDemoModel(
  type: 'sculpture' | 'mechanical' | 'bridge',
  buildVolume: { x: number; y: number; z: number }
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
    return analyzeGeometry(merged, 'Mekanik_Rulman_Govdesi_Demo.stl', buildVolume, 'DEMO');
  }

  if (type === 'bridge') {
    // Tall architectural arch with bridge span + narrow footprint (triggers Brim + Bridge rules!)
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
    return analyzeGeometry(merged, 'Kopru_ve_Stabilite_Testi_Demo.stl', buildVolume, 'DEMO');
  }

  // Organic TorusKnot sculpture (high detail + real 45°/55° overhangs)
  const knot = new THREE.TorusKnotGeometry(24, 7.2, 128, 24, 2, 3);
  knot.rotateX(Math.PI / 2);
  knot.translate(0, 0, 36);

  const stand = new THREE.CylinderGeometry(22, 26, 6, 48);
  stand.rotateX(Math.PI / 2);
  stand.translate(0, 0, 3);

  const merged = mergeBufferGeometriesSimple([knot.toNonIndexed(), stand.toNonIndexed()]);
  return analyzeGeometry(merged, 'Organik_Heykel_Test_Demo.stl', buildVolume, 'DEMO');
}
