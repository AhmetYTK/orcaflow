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
  const clipPlaneRef = useRef<THREE.Plane>(new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000));
  const sliceRingRef = useRef<THREE.Mesh | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelRadiusRef = useRef<number>(80);
  const [ready, setReady] = useState(false);

  // Initialize Three.js scene whenever geometry, buildVolume, or visualMode changes
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 390;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(38, width / height, 0.5, 2500);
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

    // Apple Studio 3-point lighting
    const hemi = new THREE.HemisphereLight(0xffffff, 0x3b4252, 1.2);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
    keyLight.position.set(150, 240, 170);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x7fb4ff, 0.65);
    rimLight.position.set(-180, 110, -140);
    scene.add(rimLight);

    // Printer Build Plate Grid
    const plateSize = Math.max(buildVolume.x, buildVolume.y);
    const grid = new THREE.GridHelper(plateSize, Math.round(plateSize / 20), 0x0071e3, 0x8e8e93);
    (grid.material as THREE.Material).opacity = 0.26;
    (grid.material as THREE.Material).transparent = true;
    scene.add(grid);

    // Build Volume Outline (base + subtle height bounding box)
    const plateGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(buildVolume.x, 1, buildVolume.y));
    const plateMat = new THREE.LineBasicMaterial({ color: 0x0071e3, transparent: true, opacity: 0.5 });
    const plateOutline = new THREE.LineSegments(plateGeo, plateMat);
    plateOutline.position.y = -0.5;
    scene.add(plateOutline);

    // Clipping plane (slices along Three.js Y axis, which corresponds to 3D printing Z height!)
    const clipHeight = (Math.max(1, slicePercent) / 100) * modelHeightMm + 0.5;
    clipPlaneRef.current.constant = slicePercent >= 100 ? 10000 : clipHeight;

    const material = new THREE.MeshPhysicalMaterial({
      color: visualMode === 'overhang' ? 0xffffff : 0xd5dae2,
      vertexColors: visualMode === 'overhang',
      wireframe: visualMode === 'wireframe',
      roughness: visualMode === 'studio' ? 0.28 : 0.42,
      metalness: visualMode === 'studio' ? 0.18 : 0.06,
      clearcoat: 0.35,
      clearcoatRoughness: 0.25,
      side: THREE.DoubleSide,
      clippingPlanes: [clipPlaneRef.current],
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    scene.add(mesh);

    // Laser Slice Plane Indicator (visible only when slicePercent < 100)
    geometry.computeBoundingBox();
    const bbox = geometry.boundingBox;
    const size = new THREE.Vector3(60, 60, 60);
    if (bbox) bbox.getSize(size);

    const laserGeo = new THREE.PlaneGeometry(size.x * 1.25, size.y * 1.25);
    const laserMat = new THREE.MeshBasicMaterial({
      color: 0x0a84ff,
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

    const modelRadius = Math.max(size.x, size.y, size.z, 35);
    modelRadiusRef.current = modelRadius;
    controls.target.set(0, size.z * 0.44, 0);
    camera.position.set(modelRadius * 1.48, modelRadius * 1.12, modelRadius * 1.52);
    controls.update();
    setReady(true);

    let frameId = 0;
    const animate = () => {
      frameId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      controls.dispose();
      material.dispose();
      plateGeo.dispose();
      plateMat.dispose();
      laserGeo.dispose();
      laserMat.dispose();
      renderer.dispose();
    };
  }, [geometry, buildVolume.x, buildVolume.y, visualMode, modelHeightMm]);

  // Smoothly update Z-clipping plane without recreating the scene!
  useEffect(() => {
    const clipHeight = (Math.max(1, slicePercent) / 100) * modelHeightMm;
    clipPlaneRef.current.constant = slicePercent >= 100 ? 10000 : clipHeight;
    if (sliceRingRef.current) {
      sliceRingRef.current.position.y = clipHeight;
      sliceRingRef.current.visible = slicePercent < 100;
    }
  }, [slicePercent, modelHeightMm]);

  // Handle Camera Presets
  useEffect(() => {
    if (!ready || !cameraRef.current || !controlsRef.current) return;
    const r = modelRadiusRef.current;
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    const targetY = modelHeightMm * 0.44;
    ctrl.target.set(0, targetY, 0);

    if (cameraPreset === 'iso') {
      cam.position.set(r * 1.48, r * 1.12, r * 1.52);
    } else if (cameraPreset === 'front') {
      cam.position.set(0, targetY + r * 0.15, r * 2.15);
    } else if (cameraPreset === 'top') {
      cam.position.set(0, r * 2.35, 0.01);
    }
    ctrl.update();
  }, [cameraPreset, cameraTrigger, ready, modelHeightMm]);

  return (
    <div
      ref={mountRef}
      style={{ width: '100%', height: '100%', minHeight: 390, cursor: 'grab' }}
      aria-label="Etkileşimli 3D Stüdyo Önizleme"
    />
  );
};
