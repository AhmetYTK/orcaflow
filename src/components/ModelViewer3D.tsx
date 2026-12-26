import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ViewerVisualMode = 'overhang' | 'studio' | 'wireframe';

interface Props {
  geometry: THREE.BufferGeometry;
  buildVolume: { x: number; y: number; z: number };
  modelHeightMm: number;
  visualMode: ViewerVisualMode;
  slicePercent: number; // 1..100
  cameraPreset: 'iso' | 'front' | 'top';
  cameraTrigger: number;
}

export const ModelViewer3D: React.FC<Props> = ({
  geometry,
  buildVolume,
  modelHeightMm,
  visualMode,
  slicePercent,
  cameraPreset,
  cameraTrigger,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const clipPlaneRef = useRef<THREE.Plane>(new THREE.Plane(new THREE.Vector3(0, -1, 0), 10000));
  const sliceRingRef = useRef<THREE.Mesh | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const fitDistRef = useRef<number>(220);
  const targetYRef = useRef<number>(30);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 390;

    const scene = new THREE.Scene();

    const fov = 38;
    const camera = new THREE.PerspectiveCamera(fov, width / height, 0.5, 4000);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.localClippingEnabled = true;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    controlsRef.current = controls;

    // Balanced Apple Studio 4-point lighting (ensures zero dark/black faces on complex multi-part plates)
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.15);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
    keyLight.position.set(180, 280, 200);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.7);
    fillLight.position.set(-200, 140, -160);
    scene.add(fillLight);

    const backLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
    backLight.position.set(0, 120, -240);
    scene.add(backLight);

    // Subtle translucent build plate surface + accurate rectangular build volume grid
    const plateSurfaceGeo = new THREE.PlaneGeometry(buildVolume.x, buildVolume.y);
    const plateSurfaceMat = new THREE.MeshBasicMaterial({
      color: 0x161922,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const plateSurface = new THREE.Mesh(plateSurfaceGeo, plateSurfaceMat);
    plateSurface.rotation.x = -Math.PI / 2;
    plateSurface.position.y = -0.35;
    scene.add(plateSurface);

    // Exact rectangular grid lines matching buildVolume.x and buildVolume.y (every 20 mm)
    const gridPoints: number[] = [];
    const halfX = buildVolume.x / 2;
    const halfY = buildVolume.y / 2;
    for (let x = -halfX; x <= halfX + 0.01; x += 20) {
      gridPoints.push(x, -0.15, -halfY, x, -0.15, halfY);
    }
    for (let z = -halfY; z <= halfY + 0.01; z += 20) {
      gridPoints.push(-halfX, -0.15, z, halfX, -0.15, z);
    }
    const rectGridGeo = new THREE.BufferGeometry();
    rectGridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPoints, 3));
    const rectGridMat = new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.25 });
    scene.add(new THREE.LineSegments(rectGridGeo, rectGridMat));

    const plateGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(buildVolume.x, 1, buildVolume.y));
    const plateMat = new THREE.LineBasicMaterial({ color: 0x4f86f7, transparent: true, opacity: 0.55 });
    const plateOutline = new THREE.LineSegments(plateGeo, plateMat);
    plateOutline.position.y = -0.5;
    scene.add(plateOutline);

    // Clipping plane (slices along Three.js Y axis = 3D printing Z height)
    const clipHeight = (Math.max(1, slicePercent) / 100) * modelHeightMm + 0.5;
    clipPlaneRef.current.constant = slicePercent >= 100 ? 10000 : clipHeight;

    const material = new THREE.MeshStandardMaterial({
      color: visualMode === 'overhang' ? 0xffffff : 0xd4d8e0,
      vertexColors: visualMode === 'overhang',
      wireframe: visualMode === 'wireframe',
      roughness: visualMode === 'studio' ? 0.34 : 0.48,
      metalness: visualMode === 'studio' ? 0.14 : 0.04,
      side: THREE.DoubleSide,
      clippingPlanes: [clipPlaneRef.current],
    });

    // Convert Z-up slicer coordinates (x, y, z) -> Three.js Y-up (x, z, -y)
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    scene.add(mesh);

    // Compute exact bounding box for smart auto-framing (handles tiny pipes & full 220x220 multi-part plates!)
    geometry.computeBoundingBox();
    const bbox = geometry.boundingBox;
    const size = new THREE.Vector3(60, 60, 60);
    if (bbox) bbox.getSize(size);

    const laserW = Math.min(buildVolume.x, Math.max(size.x * 1.15, 30));
    const laserD = Math.min(buildVolume.y, Math.max(size.y * 1.15, 30));
    const laserGeo = new THREE.PlaneGeometry(laserW, laserD);
    const laserMat = new THREE.MeshBasicMaterial({
      color: 0x4f86f7,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const laserMesh = new THREE.Mesh(laserGeo, laserMat);
    laserMesh.rotation.x = -Math.PI / 2;
    laserMesh.position.y = clipHeight;
    laserMesh.visible = slicePercent < 100;
    scene.add(laserMesh);
    sliceRingRef.current = laserMesh;

    // FOV-aware bounding sphere framing
    const boundingRadius = Math.max(22, Math.hypot(size.x, size.y, size.z) * 0.5);
    const halfFovRad = ((fov * Math.PI) / 180) * 0.5;
    const fitDist = (boundingRadius / Math.sin(halfFovRad)) * 1.18;
    const targetY = Math.max(5, size.z * 0.42);
    fitDistRef.current = fitDist;
    targetYRef.current = targetY;

    controls.target.set(0, targetY, 0);
    camera.position.set(fitDist * 0.62, targetY + fitDist * 0.52, fitDist * 0.66);
    controls.update();
    setReady(true);

    let frameId = 0;
    const animate = () => {
      frameId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    let resizeRaf = 0;
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        if (!container) return;
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        }
      });
    });
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(frameId);
      cancelAnimationFrame(resizeRaf);
      resizeObserver.disconnect();
      controls.dispose();
      material.dispose();
      plateSurfaceGeo.dispose();
      plateSurfaceMat.dispose();
      rectGridGeo.dispose();
      rectGridMat.dispose();
      plateGeo.dispose();
      plateMat.dispose();
      laserGeo.dispose();
      laserMat.dispose();
      renderer.dispose();
    };
  }, [geometry, buildVolume.x, buildVolume.y, visualMode, modelHeightMm]);

  useEffect(() => {
    const clipHeight = (Math.max(1, slicePercent) / 100) * modelHeightMm;
    clipPlaneRef.current.constant = slicePercent >= 100 ? 10000 : clipHeight;
    if (sliceRingRef.current) {
      sliceRingRef.current.position.y = clipHeight;
      sliceRingRef.current.visible = slicePercent < 100;
    }
  }, [slicePercent, modelHeightMm]);

  useEffect(() => {
    if (!ready || !cameraRef.current || !controlsRef.current) return;
    const d = fitDistRef.current;
    const targetY = targetYRef.current;
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    ctrl.target.set(0, targetY, 0);

    if (cameraPreset === 'iso') {
      cam.position.set(d * 0.62, targetY + d * 0.52, d * 0.66);
    } else if (cameraPreset === 'front') {
      cam.position.set(0, targetY + d * 0.08, d * 1.05);
    } else if (cameraPreset === 'top') {
      cam.position.set(0, targetY + d * 1.15, 0.01);
    }
    ctrl.update();
  }, [cameraPreset, cameraTrigger, ready]);

  return (
    <div
      ref={mountRef}
      style={{ width: '100%', height: '100%', minHeight: 390, cursor: 'grab' }}
      aria-label="Etkileşimli 3D Stüdyo Önizleme"
    />
  );
};
