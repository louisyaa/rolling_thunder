import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AssetRegistry, probeAssetExists } from '../assets/AssetProbe';
import { STORAGE_KEYS, type WeatherPreset } from '../types';

const TARGET_CARRIER_LENGTH_M = 333.0;
const PROCEDURAL_DECK_HEIGHT = 20.0;
const CARRIER_GLB_URL = '/models/carrier.glb';

function readBoolStorage(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeBoolStorage(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

export interface CarrierCallbacks {
  onDeckHeightChange?: (deckHeight: number) => void;
}

/**
 * Manages the Nimitz-class aircraft carrier.
 * Automatically detects /models/carrier.glb, scales to 333m along Z,
 * aligns waterline at y = 0, raycasts downward to detect exact flight-deck
 * height for jets/crew/camera, and supports live [K] 180° flipping.
 * Includes warm island & deck-edge floodlights that illuminate the wet deck in STORM.
 */
export class Carrier {
  public readonly group = new THREE.Group();

  private readonly registry: AssetRegistry;
  private readonly callbacks: CarrierCallbacks;

  private readonly proceduralGroup = new THREE.Group();
  private readonly glbFlipPivot = new THREE.Group();
  private readonly deckLightsGroup = new THREE.Group();

  private readonly floodLights: THREE.PointLight[] = [];
  private readonly floodLampMeshes: THREE.Mesh[] = [];
  private readonly bridgeWindowMeshes: THREE.Mesh[] = [];
  private readonly deckEdgeLights: THREE.Mesh[] = [];

  private proceduralDeckMaterial: THREE.MeshStandardMaterial | null = null;
  private radarSpinner: THREE.Object3D | null = null;
  private glbCarrierRoot: THREE.Group | null = null;

  private deckHeight = PROCEDURAL_DECK_HEIGHT;
  private carrierFlipped: boolean;
  private usingGlb = false;

  constructor(registry: AssetRegistry, callbacks: CarrierCallbacks = {}) {
    this.registry = registry;
    this.callbacks = callbacks;
    this.carrierFlipped = readBoolStorage(STORAGE_KEYS.FLIP_CARRIER);

    this.group.add(this.proceduralGroup);
    this.group.add(this.glbFlipPivot);
    this.group.add(this.deckLightsGroup);

    this.buildProceduralNimitz();
    this.buildDeckFloodlights();
    this.syncDeckLightsHeight();

    // Probe and seamlessly swap to /models/carrier.glb if dropped in
    void this.tryLoadExternalGlb();
  }

  public getDeckHeight(): number {
    return this.deckHeight;
  }

  public isCarrierFlipped(): boolean {
    return this.carrierFlipped;
  }

  public isUsingGlb(): boolean {
    return this.usingGlb;
  }

  public toggleFlip(): boolean {
    this.carrierFlipped = !this.carrierFlipped;
    writeBoolStorage(STORAGE_KEYS.FLIP_CARRIER, this.carrierFlipped);

    if (this.usingGlb && this.glbCarrierRoot) {
      this.glbFlipPivot.rotation.y = this.carrierFlipped ? Math.PI : 0;
      this.glbFlipPivot.updateMatrixWorld(true);
      this.detectGlbDeckHeight();
    } else {
      this.proceduralGroup.rotation.y = this.carrierFlipped ? Math.PI : 0;
    }

    return this.carrierFlipped;
  }

  public setWeather(preset: WeatherPreset): void {
    const isStorm = preset === 'STORM';
    const isDawn = preset === 'DAWN';
    const isGolden = preset === 'GOLDEN';

    // Wet rain-slicked flight deck reflections during STORM
    if (this.proceduralDeckMaterial) {
      this.proceduralDeckMaterial.roughness = isStorm ? 0.28 : isDawn ? 0.68 : 0.84;
      this.proceduralDeckMaterial.metalness = isStorm ? 0.22 : 0.08;
      this.proceduralDeckMaterial.needsUpdate = true;
    }

    // Warm deck floodlights illuminate wet flight deck & parked jets in STORM / DAWN
    const floodIntensity = isStorm ? 680 : isDawn ? 260 : isGolden ? 140 : 28;
    const lampEmissive = isStorm ? 2.6 : isDawn ? 1.5 : isGolden ? 0.9 : 0.22;

    for (const light of this.floodLights) {
      light.intensity = floodIntensity;
    }
    for (const mesh of this.floodLampMeshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = lampEmissive;
    }
    for (const win of this.bridgeWindowMeshes) {
      const mat = win.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = isStorm ? 1.65 : isDawn ? 1.15 : 0.25;
    }
    for (const edge of this.deckEdgeLights) {
      const mat = edge.material as THREE.MeshBasicMaterial;
      mat.opacity = isStorm ? 1.0 : isDawn ? 0.82 : isGolden ? 0.6 : 0.25;
    }
  }

  public update(delta: number, elapsed: number): void {
    if (this.radarSpinner) {
      this.radarSpinner.rotation.y += delta * 1.45;
    }
    // Subtle pulsing on bridge/mast aviation obstruction beacons
    const beaconPulse = 0.55 + Math.sin(elapsed * 3.8) * 0.45;
    for (let i = 0; i < this.deckEdgeLights.length; i++) {
      if (i % 5 === 0) {
        const mat = this.deckEdgeLights[i].material as THREE.MeshBasicMaterial;
        mat.opacity = Math.max(0.25, mat.opacity * (0.82 + beaconPulse * 0.18));
      }
    }
  }

  private async tryLoadExternalGlb(): Promise<void> {
    const exists = await probeAssetExists(CARRIER_GLB_URL);
    if (!exists) {
      this.registry.setStatus('carrier.glb', 'FALLBACK');
      return;
    }

    const loader = new GLTFLoader();
    try {
      const gltf = await loader.loadAsync(CARRIER_GLB_URL);
      const normalized = this.normalizeGlbCarrier(gltf.scene);

      this.glbCarrierRoot = normalized;
      this.glbFlipPivot.clear();
      this.glbFlipPivot.add(normalized);
      this.glbFlipPivot.rotation.y = this.carrierFlipped ? Math.PI : 0;
      this.glbFlipPivot.updateMatrixWorld(true);

      this.proceduralGroup.visible = false;
      this.usingGlb = true;
      this.detectGlbDeckHeight();
      this.registry.setStatus('carrier.glb', 'LOADED');
    } catch (err) {
      console.warn('[Carrier] Failed to parse /models/carrier.glb, keeping procedural Nimitz:', err);
      this.proceduralGroup.visible = true;
      this.usingGlb = false;
      this.registry.setStatus('carrier.glb', 'FALLBACK');
    }
  }

  /**
   * Aligns longest horizontal axis along Z, scales uniformly to 333m length,
   * centers X/Z, and positions the waterline smoothly at y = 0.
   */
  private normalizeGlbCarrier(rawScene: THREE.Group): THREE.Group {
    const wrapper = new THREE.Group();
    wrapper.add(rawScene);

    rawScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    wrapper.updateMatrixWorld(true);
    const box0 = new THREE.Box3().setFromObject(rawScene);
    const size0 = new THREE.Vector3();
    box0.getSize(size0);

    if (size0.x > size0.z) {
      rawScene.rotation.y += Math.PI / 2;
      wrapper.updateMatrixWorld(true);
    }

    const box1 = new THREE.Box3().setFromObject(rawScene);
    const size1 = new THREE.Vector3();
    box1.getSize(size1);

    const scale = TARGET_CARRIER_LENGTH_M / Math.max(size1.z, 0.001);
    rawScene.scale.multiplyScalar(scale);
    wrapper.updateMatrixWorld(true);

    const box2 = new THREE.Box3().setFromObject(rawScene);
    const size2 = new THREE.Vector3();
    const center2 = new THREE.Vector3();
    box2.getSize(size2);
    box2.getCenter(center2);

    // Center X/Z
    rawScene.position.x -= center2.x;
    rawScene.position.z -= center2.z;

    // Place waterline smoothly at y = 0 (~11.3m Nimitz draft for full-height hull+island,
    // or proportional 32% draft for hull-only models)
    const draftMeters = size2.y > 42 ? 11.3 : Math.min(11.3, size2.y * 0.34);
    rawScene.position.y -= box2.min.y + draftMeters;
    wrapper.updateMatrixWorld(true);

    return wrapper;
  }

  /**
   * Casts a downward grid of rays near the center flight deck to detect the
   * exact flight-deck elevation (filtering out island/mast hits cleanly).
   */
  private detectGlbDeckHeight(): void {
    if (!this.glbCarrierRoot) return;

    this.group.updateMatrixWorld(true);
    const raycaster = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0);
    const hits: number[] = [];

    const sampleXs = [-14, -8, -2, 4, 10];
    const sampleZs = [-70, -40, -10, 20, 50];

    for (const sx of sampleXs) {
      for (const sz of sampleZs) {
        const origin = new THREE.Vector3(sx, 160, sz);
        // Transform sample ray into carrier local space -> world space
        origin.applyMatrix4(this.group.matrixWorld);
        raycaster.set(origin, down);

        const intersects = raycaster.intersectObject(this.glbCarrierRoot, true);
        if (intersects.length > 0) {
          // Convert hit back to carrier local Y
          const localHit = this.group.worldToLocal(intersects[0].point.clone());
          if (localHit.y > 2.5 && localHit.y < 42) {
            hits.push(localHit.y);
          }
        }
      }
    }

    if (hits.length === 0) {
      this.setDeckHeight(PROCEDURAL_DECK_HEIGHT);
      return;
    }

    // Find the flattest dominant elevation cluster (flight deck plane)
    hits.sort((a, b) => a - b);
    let bestCluster: number[] = [];
    for (let i = 0; i < hits.length; i++) {
      const cluster = hits.filter((h) => Math.abs(h - hits[i]) <= 1.25);
      if (cluster.length > bestCluster.length) {
        bestCluster = cluster;
      }
    }

    const medianY = bestCluster[Math.floor(bestCluster.length / 2)];
    this.setDeckHeight(Number(medianY.toFixed(2)));
  }

  private setDeckHeight(height: number): void {
    this.deckHeight = height;
    this.syncDeckLightsHeight();
    this.callbacks.onDeckHeightChange?.(height);
  }

  private syncDeckLightsHeight(): void {
    this.deckLightsGroup.position.y = this.deckHeight;
  }

  /**
   * Warm amber/sodium flight-deck floodlights mounted on the island and deck edges
   * so the wet flight deck and parked jets glow clearly during STORM and DAWN.
   */
  private buildDeckFloodlights(): void {
    const floodPositions: [number, number, number][] = [
      // Island floodlight bank illuminating Cat 1 & forward spotting area
      [22.5, 16.5, -18],
      [22.5, 18.0, 14],
      [22.0, 16.0, 48],
      // Bow catapult work floodlights
      [19.5, 6.5, -96],
      [-18.5, 6.5, -88],
      // Aft landing deck warm wash
      [18.0, 8.5, 96],
    ];

    const lampGeo = new THREE.BoxGeometry(1.4, 0.55, 0.8);

    for (const [x, y, z] of floodPositions) {
      const light = new THREE.PointLight(0xffbe76, 120, 145, 1.55);
      light.position.set(x, y, z);
      this.deckLightsGroup.add(light);
      this.floodLights.push(light);

      const lampMat = new THREE.MeshStandardMaterial({
        color: 0xffe4bd,
        emissive: 0xffb35c,
        emissiveIntensity: 0.4,
        roughness: 0.3,
      });
      const lamp = new THREE.Mesh(lampGeo, lampMat);
      lamp.position.set(x, y + 0.35, z);
      this.deckLightsGroup.add(lamp);
      this.floodLampMeshes.push(lamp);
    }

    // Perimeter deck-edge marker lights (warm amber & red foul-line edge glow)
    const edgeGeo = new THREE.SphereGeometry(0.24, 6, 6);
    for (let z = -152; z <= 152; z += 18) {
      for (const side of [-1, 1]) {
        const halfW = z < -105 ? 21 : side < 0 && z > -65 && z < 120 ? 37 : 31;
        const mat = new THREE.MeshBasicMaterial({
          color: side < 0 ? 0xff4c3b : 0xffb84d,
          transparent: true,
          opacity: 0.55,
        });
        const orb = new THREE.Mesh(edgeGeo, mat);
        orb.position.set(side * halfW, 0.25, z);
        this.deckLightsGroup.add(orb);
        this.deckEdgeLights.push(orb);
      }
    }
  }

  /**
   * Detailed procedural Nimitz-class aircraft carrier (333m length, flight deck y = 20m).
   */
  private buildProceduralNimitz(): void {
    const hullGrayMat = new THREE.MeshStandardMaterial({
      color: 0x596573,
      roughness: 0.72,
      metalness: 0.24,
    });
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x323b45,
      roughness: 0.65,
      metalness: 0.4,
    });
    const waterlineRedMat = new THREE.MeshStandardMaterial({
      color: 0x6b2626,
      roughness: 0.8,
      metalness: 0.1,
    });
    const islandMat = new THREE.MeshStandardMaterial({
      color: 0x697685,
      roughness: 0.68,
      metalness: 0.22,
    });

    // Lower anti-fouling red hull below waterline (y = -11.5 to +1.5)
    const keelHull = new THREE.Mesh(new THREE.BoxGeometry(40.5, 13.0, 304), waterlineRedMat);
    keelHull.position.set(0, -5.0, 4);
    this.proceduralGroup.add(keelHull);

    // Main Haze Gray steel hull (y = 1.5 to 18.8)
    const mainHull = new THREE.Mesh(new THREE.BoxGeometry(43.0, 17.3, 314), hullGrayMat);
    mainHull.position.set(0, 10.15, 2);
    mainHull.castShadow = true;
    mainHull.receiveShadow = true;
    this.proceduralGroup.add(mainHull);

    // Flared bow wedge pointing -Z (extending to -166.5)
    const bowShape = new THREE.Shape();
    bowShape.moveTo(-21.5, 0);
    bowShape.lineTo(21.5, 0);
    bowShape.lineTo(14.5, 28);
    bowShape.lineTo(-14.5, 28);
    bowShape.closePath();

    const bowGeo = new THREE.ExtrudeGeometry(bowShape, { depth: 18.5, bevelEnabled: false });
    const bowMesh = new THREE.Mesh(bowGeo, hullGrayMat);
    bowMesh.rotation.x = -Math.PI / 2;
    bowMesh.position.set(0, 0.3, -142);
    bowMesh.castShadow = true;
    this.proceduralGroup.add(bowMesh);

    // Flight deck top surface (333m long, authentic Nimitz angled-deck footprint)
    const deckTexture = this.createFlightDeckTexture();
    this.proceduralDeckMaterial = new THREE.MeshStandardMaterial({
      map: deckTexture,
      roughness: 0.84,
      metalness: 0.08,
    });

    // Construct polygonal flight deck slab extruded downward from y = 20.0
    const deckShape = new THREE.Shape();
    // Shape X = carrier X, Shape Y = -carrier Z (rotated -PI/2 around X)
    deckShape.moveTo(-20.5, 166.5); // Port bow corner (z = -166.5)
    deckShape.lineTo(20.5, 166.5); // Starboard bow corner
    deckShape.lineTo(31.5, 100); // Starboard sponson flare
    deckShape.lineTo(33.5, -135); // Starboard aft
    deckShape.lineTo(27.0, -166.5); // Starboard stern
    deckShape.lineTo(-27.0, -166.5); // Port stern
    deckShape.lineTo(-39.5, -92); // Port angled deck aft overhang
    deckShape.lineTo(-39.5, 58); // Port angled deck waist catapult corner
    deckShape.lineTo(-25.5, 118); // Taper back to bow
    deckShape.closePath();

    const deckGeo = new THREE.ExtrudeGeometry(deckShape, {
      depth: 1.6,
      bevelEnabled: false,
    });

    // Normalize UVs cleanly across the 80m x 333m deck footprint
    const posAttr = deckGeo.attributes['position'];
    const uvAttr = deckGeo.attributes['uv'];
    for (let i = 0; i < posAttr.count; i++) {
      const px = posAttr.getX(i);
      const py = posAttr.getY(i);
      const u = (px + 40) / 80;
      const v = (py + 166.5) / 333.0;
      uvAttr.setXY(i, u, v);
    }
    uvAttr.needsUpdate = true;

    const deckSlab = new THREE.Mesh(deckGeo, this.proceduralDeckMaterial);
    deckSlab.rotation.x = -Math.PI / 2;
    deckSlab.position.y = PROCEDURAL_DECK_HEIGHT - 1.6;
    deckSlab.receiveShadow = true;
    deckSlab.castShadow = true;
    this.proceduralGroup.add(deckSlab);

    // Side sponsons / hangar bay recesses
    for (const z of [-68, -14, 72]) {
      const elevator = new THREE.Mesh(new THREE.BoxGeometry(11.5, 1.1, 22), darkSteelMat);
      elevator.position.set(34.5, PROCEDURAL_DECK_HEIGHT - 0.65, z);
      elevator.receiveShadow = true;
      this.proceduralGroup.add(elevator);
    }

    // Raised Jet Blast Deflector (JBD) behind Catapult 1 hero F/A-18
    const jbdGroup = new THREE.Group();
    const jbdPanel = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.35, 4.2), darkSteelMat);
    jbdPanel.rotation.x = THREE.MathUtils.degToRad(48);
    jbdPanel.position.set(7.4, PROCEDURAL_DECK_HEIGHT + 1.55, -87.5);
    jbdPanel.castShadow = true;
    jbdPanel.receiveShadow = true;
    jbdGroup.add(jbdPanel);

    for (const px of [4.6, 7.4, 10.2]) {
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 2.8, 8), hullGrayMat);
      strut.position.set(px, PROCEDURAL_DECK_HEIGHT + 1.1, -86.6);
      strut.rotation.x = -0.5;
      jbdGroup.add(strut);
    }
    this.proceduralGroup.add(jbdGroup);

    // Starboard Island Superstructure (x = +27.2, z = +18)
    const island = new THREE.Group();
    island.position.set(27.2, PROCEDURAL_DECK_HEIGHT, 18);

    const islandBase = new THREE.Mesh(new THREE.BoxGeometry(9.8, 12.5, 34.0), islandMat);
    islandBase.position.y = 6.25;
    islandBase.castShadow = true;
    islandBase.receiveShadow = true;
    island.add(islandBase);

    const bridgeLevel = new THREE.Mesh(new THREE.BoxGeometry(11.4, 6.2, 22.0), islandMat);
    bridgeLevel.position.set(-0.6, 15.6, -2.5);
    bridgeLevel.castShadow = true;
    bridgeLevel.receiveShadow = true;
    island.add(bridgeLevel);

    const priFly = new THREE.Mesh(new THREE.BoxGeometry(9.6, 4.8, 14.0), islandMat);
    priFly.position.set(-1.1, 21.1, -3.5);
    priFly.castShadow = true;
    island.add(priFly);

    // Glowing bridge & Pri-Fly glass strips
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0x1a2634,
      emissive: 0xffae52,
      emissiveIntensity: 0.35,
      roughness: 0.18,
      metalness: 0.7,
    });
    const bridgeWin = new THREE.Mesh(new THREE.BoxGeometry(11.65, 1.45, 19.5), windowMat);
    bridgeWin.position.set(-0.6, 16.4, -2.5);
    island.add(bridgeWin);
    this.bridgeWindowMeshes.push(bridgeWin);

    const priFlyWin = new THREE.Mesh(new THREE.BoxGeometry(9.85, 1.35, 11.8), windowMat.clone());
    priFlyWin.position.set(-1.1, 21.5, -3.5);
    island.add(priFlyWin);
    this.bridgeWindowMeshes.push(priFlyWin);

    // Main mast & radar tower
    const mastLower = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 2.2, 16.5, 8), darkSteelMat);
    mastLower.position.set(0.2, 31.2, -2.0);
    mastLower.castShadow = true;
    island.add(mastLower);

    const mastUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.9, 12.0, 8), darkSteelMat);
    mastUpper.position.set(0.2, 44.5, -2.0);
    island.add(mastUpper);

    // Radar yardarm
    const yardarm = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.45, 0.45), darkSteelMat);
    yardarm.position.set(0.2, 37.5, -2.0);
    island.add(yardarm);

    // Rotating air-search radar bar
    const spinner = new THREE.Group();
    spinner.position.set(0.2, 34.5, 6.2);
    const radarDish = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.8, 0.55), islandMat);
    spinner.add(radarDish);
    island.add(spinner);
    this.radarSpinner = spinner;

    // Secondary aft radar tower
    const aftTower = new THREE.Mesh(new THREE.BoxGeometry(4.4, 14.5, 5.2), darkSteelMat);
    aftTower.position.set(0.5, 19.5, 10.5);
    aftTower.castShadow = true;
    island.add(aftTower);

    // Masthead red obstruction light
    const mastLight = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xff2b2b })
    );
    mastLight.position.set(0.2, 50.8, -2.0);
    island.add(mastLight);

    // Painted hull number "76" board on island face
    const numTex = this.createIslandNumberTexture('76');
    const numBoard = new THREE.Mesh(
      new THREE.PlaneGeometry(7.2, 7.2),
      new THREE.MeshStandardMaterial({ map: numTex, roughness: 0.7, transparent: true })
    );
    numBoard.rotation.y = -Math.PI / 2;
    numBoard.position.set(-4.98, 9.2, -7.5);
    island.add(numBoard);

    this.proceduralGroup.add(island);
  }

  private createIslandNumberTexture(hullNumber: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 256, 256);
      ctx.fillStyle = '#e7edf2';
      ctx.strokeStyle = '#182028';
      ctx.lineWidth = 10;
      ctx.font = 'bold 170px Impact, Arial Black, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeText(hullNumber, 128, 134);
      ctx.fillText(hullNumber, 128, 134);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Generates a crisp procedural Nimitz non-skid flight deck texture with
   * catapult tracks, angled runway stripes, foul lines, arresting wires, and bow number.
   */
  private createFlightDeckTexture(): THREE.CanvasTexture {
    const w = 1024;
    const h = 2048;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    if (ctx) {
      // Base weathered dark non-skid deck coating
      ctx.fillStyle = '#2d333b';
      ctx.fillRect(0, 0, w, h);

      // Subtle asphalt surface grain & tire/weathering variation
      for (let i = 0; i < 6000; i++) {
        const x = Math.random() * w;
        const y = Math.random() * h;
        const shade = 38 + Math.floor(Math.random() * 24);
        ctx.fillStyle = `rgba(${shade}, ${shade + 4}, ${shade + 9}, 0.25)`;
        ctx.fillRect(x, y, 3 + Math.random() * 8, 3 + Math.random() * 14);
      }

      // Helper: map carrier X [-40..40] and Z [-166.5..166.5] (bow = -166.5 -> canvas y = 0)
      const toX = (cx: number) => ((cx + 40) / 80) * w;
      const toY = (cz: number) => ((cz + 166.5) / 333.0) * h;

      // Rubber tire skid zone along angled landing deck
      ctx.save();
      ctx.translate(toX(-11), toY(55));
      ctx.rotate(THREE.MathUtils.degToRad(-9));
      const skidGrad = ctx.createLinearGradient(0, -340, 0, 320);
      skidGrad.addColorStop(0, 'rgba(12, 14, 18, 0.0)');
      skidGrad.addColorStop(0.45, 'rgba(12, 14, 18, 0.42)');
      skidGrad.addColorStop(0.85, 'rgba(12, 14, 18, 0.26)');
      skidGrad.addColorStop(1, 'rgba(12, 14, 18, 0.0)');
      ctx.fillStyle = skidGrad;
      ctx.fillRect(-105, -340, 210, 660);

      // Angled landing area white edge lines & dashed centerline
      ctx.strokeStyle = 'rgba(235, 240, 244, 0.85)';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(-125, -520);
      ctx.lineTo(-125, 420);
      ctx.moveTo(125, -520);
      ctx.lineTo(125, 420);
      ctx.stroke();

      // Red/white foul line along starboard side of landing area
      ctx.strokeStyle = '#d93d32';
      ctx.lineWidth = 5;
      ctx.setLineDash([28, 18]);
      ctx.beginPath();
      ctx.moveTo(148, -500);
      ctx.lineTo(148, 410);
      ctx.stroke();

      // Dashed white/yellow centerline
      ctx.strokeStyle = '#f2c94c';
      ctx.lineWidth = 8;
      ctx.setLineDash([34, 24]);
      ctx.beginPath();
      ctx.moveTo(0, -510);
      ctx.lineTo(0, 410);
      ctx.stroke();
      ctx.setLineDash([]);

      // 4 Arresting cables across the landing zone
      ctx.strokeStyle = '#181d22';
      ctx.lineWidth = 5;
      for (const wireY of [120, 175, 230, 285]) {
        ctx.beginPath();
        ctx.moveTo(-118, wireY);
        ctx.lineTo(118, wireY);
        ctx.stroke();
      }
      ctx.restore();

      // Bow Catapults 1 & 2 shuttle tracks
      const drawCatapult = (cx: number, zStart: number, zEnd: number) => {
        ctx.strokeStyle = '#191f26';
        ctx.lineWidth = 9;
        ctx.beginPath();
        ctx.moveTo(toX(cx), toY(zStart));
        ctx.lineTo(toX(cx), toY(zEnd));
        ctx.stroke();

        ctx.strokeStyle = 'rgba(242, 201, 76, 0.72)';
        ctx.lineWidth = 3;
        ctx.setLineDash([14, 14]);
        ctx.beginPath();
        ctx.moveTo(toX(cx) - 10, toY(zStart));
        ctx.lineTo(toX(cx) - 10, toY(zEnd));
        ctx.moveTo(toX(cx) + 10, toY(zStart));
        ctx.lineTo(toX(cx) + 10, toY(zEnd));
        ctx.stroke();
        ctx.setLineDash([]);
      };

      drawCatapult(7.4, -158, -88); // Catapult 1 (hero jet)
      drawCatapult(-7.4, -158, -88); // Catapult 2

      // Bow hull number "76"
      ctx.fillStyle = 'rgba(232, 238, 245, 0.88)';
      ctx.font = 'bold 92px Impact, Arial Black, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('76', toX(0), toY(-148));

      // Yellow deck perimeter safety line
      ctx.strokeStyle = 'rgba(236, 192, 62, 0.65)';
      ctx.lineWidth = 6;
      ctx.strokeRect(toX(-29), toY(-158), toX(29) - toX(-29), toY(156) - toY(-158));
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return texture;
  }
}
