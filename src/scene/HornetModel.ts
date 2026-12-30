import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AssetRegistry, probeAssetExists } from '../assets/AssetProbe';
import { STORAGE_KEYS } from '../types';

export interface JetPlacement {
  id: string;
  x: number;
  z: number;
  yawDeg: number;
  isCatapultHero?: boolean;
}

/**
 * Curated deck spotting coordinates (carrier bow = -Z, starboard = +X, port = -X).
 * Kept strictly clear of the starboard island (x ~ +25, z ~ +18) and deck crew positions.
 */
export const DECK_JET_PLACEMENTS: JetPlacement[] = [
  // Hero jet spotted on Bow Catapult 1, ready for launch
  { id: 'cat1-hero', x: 7.4, z: -102, yawDeg: 0, isCatapultHero: true },
  // Starboard bow parked jets (angled neatly along deck edge)
  { id: 'park-stbd-1', x: 24.5, z: -64, yawDeg: 138 },
  { id: 'park-stbd-2', x: 25.5, z: -38, yawDeg: 142 },
  // Port forward / waist parked jets (clear of Cat 2 & angled landing strip)
  { id: 'park-port-1', x: -24.5, z: -72, yawDeg: -135 },
  { id: 'park-port-2', x: -30.0, z: -10, yawDeg: -118 },
  // Aft starboard / fantail parked jets behind the island
  { id: 'park-aft-1', x: 21.5, z: 78, yawDeg: 152 },
  { id: 'park-aft-2', x: 18.5, z: 112, yawDeg: 162 },
];

const TARGET_HORNET_LENGTH_M = 18.3;
const HORNET_GLB_URL = '/models/fa18.glb';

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
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Manages the F/A-18E/F Super Hornet air wing on the carrier deck.
 * Automatically detects and loads /models/fa18.glb (normalized to 18.3m,
 * longest horizontal axis along Z, tires flush at y = 0, centered X/Z),
 * or falls back cleanly to a detailed procedural Super Hornet.
 */
export class HornetFleet {
  public readonly group = new THREE.Group();

  private readonly registry: AssetRegistry;
  private readonly placements: JetPlacement[];
  private readonly flipPivots: THREE.Group[] = [];
  private readonly strobeLights: THREE.Mesh[] = [];
  private readonly afterburnerGlows: THREE.Mesh[] = [];

  private usingGlb = false;
  private jetFlipped: boolean;
  private deckHeight = 20.0;

  constructor(registry: AssetRegistry, placements: JetPlacement[] = DECK_JET_PLACEMENTS) {
    this.registry = registry;
    this.placements = placements;
    this.jetFlipped = readBoolStorage(STORAGE_KEYS.FLIP_JET);
    this.group.position.y = this.deckHeight;

    // Build procedural fallback immediately so the deck is populated on frame 1
    this.populateWithBuilder(() => this.createProceduralHornet(), false);

    // Probe and seamlessly upgrade if /models/fa18.glb exists
    void this.tryLoadExternalGlb();
  }

  public setDeckHeight(y: number): void {
    this.deckHeight = y;
    this.group.position.y = y;
  }

  public isJetFlipped(): boolean {
    return this.jetFlipped;
  }

  public isUsingGlb(): boolean {
    return this.usingGlb;
  }

  public toggleFlip(): boolean {
    this.jetFlipped = !this.jetFlipped;
    writeBoolStorage(STORAGE_KEYS.FLIP_JET, this.jetFlipped);
    this.applyFlipRotation();
    return this.jetFlipped;
  }

  public update(elapsed: number, darkFactor: number): void {
    // Realistic anti-collision red strobe pulse on aircraft tails
    const cycle = elapsed % 1.45;
    const pulse =
      (cycle > 0.0 && cycle < 0.09) || (cycle > 0.17 && cycle < 0.25) ? 1.0 : 0.08;

    for (let i = 0; i < this.strobeLights.length; i++) {
      const mat = this.strobeLights[i].material as THREE.MeshBasicMaterial;
      const offsetPulse = i === 0 ? pulse : ((elapsed + i * 0.37) % 1.8 < 0.1 ? 0.9 : 0.06);
      mat.opacity = THREE.MathUtils.clamp(offsetPulse * (0.55 + darkFactor * 0.45), 0.05, 1.0);
    }

    // Subtle idle heat shimmer / exhaust glow on Cat 1 hero Hornet
    for (const mesh of this.afterburnerGlows) {
      const mat = mesh.material as THREE.MeshBasicMaterial;
      const flicker = 0.78 + Math.sin(elapsed * 24.0) * 0.12 + Math.sin(elapsed * 41.0) * 0.1;
      mat.opacity = (0.34 + darkFactor * 0.36) * flicker;
    }
  }

  private async tryLoadExternalGlb(): Promise<void> {
    const exists = await probeAssetExists(HORNET_GLB_URL);
    if (!exists) {
      this.registry.setStatus('fa18.glb', 'FALLBACK');
      return;
    }

    const loader = new GLTFLoader();
    try {
      const gltf = await loader.loadAsync(HORNET_GLB_URL);
      const normalizedTemplate = this.normalizeGlbModel(gltf.scene);
      this.usingGlb = true;
      this.populateWithBuilder(() => normalizedTemplate.clone(true), true);
      this.registry.setStatus('fa18.glb', 'LOADED');
    } catch (err) {
      console.warn('[HornetModel] Failed to parse /models/fa18.glb, using procedural fallback:', err);
      this.usingGlb = false;
      this.registry.setStatus('fa18.glb', 'FALLBACK');
    }
  }

  /**
   * Auto-Normalizes an arbitrary downloaded F/A-18 GLB:
   * - Aligns longest horizontal axis along Z
   * - Scales uniformly to 18.3m length
   * - Shifts min.y to 0 so tires sit flush on the deck
   * - Centers X and Z around 0
   */
  private normalizeGlbModel(rawScene: THREE.Group): THREE.Group {
    const wrapper = new THREE.Group();
    const inner = rawScene;
    wrapper.add(inner);

    inner.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    wrapper.updateMatrixWorld(true);
    const initialBox = new THREE.Box3().setFromObject(inner);
    const initialSize = new THREE.Vector3();
    initialBox.getSize(initialSize);

    // Align longest horizontal axis along Z
    if (initialSize.x > initialSize.z) {
      inner.rotation.y += Math.PI / 2;
      wrapper.updateMatrixWorld(true);
    }

    const alignedBox = new THREE.Box3().setFromObject(inner);
    const alignedSize = new THREE.Vector3();
    alignedBox.getSize(alignedSize);

    const currentLength = Math.max(alignedSize.z, 0.001);
    const scale = TARGET_HORNET_LENGTH_M / currentLength;
    inner.scale.multiplyScalar(scale);
    wrapper.updateMatrixWorld(true);

    const scaledBox = new THREE.Box3().setFromObject(inner);
    const center = new THREE.Vector3();
    scaledBox.getCenter(center);

    // Ground min.y to 0 and center X/Z
    inner.position.x -= center.x;
    inner.position.z -= center.z;
    inner.position.y -= scaledBox.min.y;
    wrapper.updateMatrixWorld(true);

    return wrapper;
  }

  private populateWithBuilder(buildInstance: () => THREE.Object3D, isGlb: boolean): void {
    this.clearCurrentJets();

    for (const spot of this.placements) {
      const spotGroup = new THREE.Group();
      spotGroup.name = spot.id;
      spotGroup.position.set(spot.x, 0, spot.z);
      spotGroup.rotation.y = THREE.MathUtils.degToRad(spot.yawDeg);

      const flipPivot = new THREE.Group();
      const model = buildInstance();
      flipPivot.add(model);

      // Add subtle nav/strobe markers and contact shadow pad
      const shadowPad = this.createContactShadow();
      spotGroup.add(shadowPad);

      if (spot.isCatapultHero) {
        const exhaustGlow = this.createExhaustGlowPair();
        flipPivot.add(exhaustGlow);
      }

      const strobe = this.createStrobeMarker();
      flipPivot.add(strobe);

      spotGroup.add(flipPivot);
      this.group.add(spotGroup);
      this.flipPivots.push(flipPivot);
    }

    if (isGlb) {
      this.applyFlipRotation();
    } else {
      // Procedural model faces -Z by default; still allow [J] preview if user presses it
      this.applyFlipRotation();
    }
  }

  private applyFlipRotation(): void {
    const yaw = this.jetFlipped ? Math.PI : 0;
    for (const pivot of this.flipPivots) {
      pivot.rotation.y = yaw;
    }
  }

  private clearCurrentJets(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    this.flipPivots.length = 0;
    this.strobeLights.length = 0;
    this.afterburnerGlows.length = 0;
  }

  private createContactShadow(): THREE.Mesh {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(64, 64, 10, 64, 64, 60);
      grad.addColorStop(0, 'rgba(4, 7, 12, 0.52)');
      grad.addColorStop(0.6, 'rgba(4, 7, 12, 0.22)');
      grad.addColorStop(1, 'rgba(4, 7, 12, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    }
    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(14.5, 19.5), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.04;
    return mesh;
  }

  private createStrobeMarker(): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xff3b2f,
      transparent: true,
      opacity: 0.85,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), mat);
    mesh.position.set(1.55, 4.45, 7.2);
    this.strobeLights.push(mesh);
    return mesh;
  }

  private createExhaustGlowPair(): THREE.Group {
    const pair = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({
      color: 0xff8a33,
      transparent: true,
      opacity: 0.45,
    });
    for (const side of [-0.66, 0.66]) {
      const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.24, 0.6, 12), mat.clone());
      glow.rotation.x = Math.PI / 2;
      glow.position.set(side, 1.85, 8.95);
      this.afterburnerGlows.push(glow);
      pair.add(glow);
    }
    return pair;
  }

  /**
   * Detailed procedural F/A-18E/F Super Hornet (18.3m length, 13.6m wingspan).
   * Nose faces -Z, landing gear tires sit flush at y = 0.
   */
  private createProceduralHornet(): THREE.Group {
    const jet = new THREE.Group();

    const bodyUpperMat = new THREE.MeshStandardMaterial({
      color: 0x6f7b87,
      roughness: 0.52,
      metalness: 0.28,
    });
    const bodyLowerMat = new THREE.MeshStandardMaterial({
      color: 0x8994a0,
      roughness: 0.56,
      metalness: 0.22,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x262c33,
      roughness: 0.38,
      metalness: 0.72,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0x162433,
      roughness: 0.12,
      metalness: 0.85,
    });
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x15181c,
      roughness: 0.88,
      metalness: 0.05,
    });
    const strutMat = new THREE.MeshStandardMaterial({
      color: 0xd4dae0,
      roughness: 0.35,
      metalness: 0.6,
    });
    const accentStripeMat = new THREE.MeshStandardMaterial({
      color: 0x3b444e,
      roughness: 0.55,
      metalness: 0.25,
    });

    const wheelRadiusMain = 0.42;
    const wheelRadiusNose = 0.3;
    const bellyY = 1.65;

    // Main center fuselage spine
    const fuselage = new THREE.Mesh(new THREE.BoxGeometry(2.15, 1.35, 11.4), bodyUpperMat);
    fuselage.position.set(0, bellyY + 0.42, 0.9);
    fuselage.castShadow = true;
    fuselage.receiveShadow = true;
    jet.add(fuselage);

    // Tapered forward fuselage
    const fwdFuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 1.05, 5.2, 10), bodyUpperMat);
    fwdFuselage.rotation.x = Math.PI / 2;
    fwdFuselage.scale.set(1.02, 1.0, 0.76);
    fwdFuselage.position.set(0, bellyY + 0.24, -5.85);
    fwdFuselage.castShadow = true;
    jet.add(fwdFuselage);

    // Sharp nose radome cone (-Z tip at -9.15)
    const noseCone = new THREE.Mesh(new THREE.ConeGeometry(0.62, 2.55, 12), accentStripeMat);
    noseCone.rotation.x = -Math.PI / 2;
    noseCone.position.set(0, bellyY + 0.16, -9.15 + 1.275);
    noseCone.castShadow = true;
    jet.add(noseCone);

    // Twin side engine nacelles / intakes (Super Hornet rhomboid intakes)
    for (const side of [-1, 1]) {
      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.12, 9.2), bodyLowerMat);
      intake.position.set(side * 1.18, bellyY + 0.22, 2.4);
      intake.castShadow = true;
      intake.receiveShadow = true;
      jet.add(intake);

      const intakeOpening = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.88, 0.25), darkMetalMat);
      intakeOpening.position.set(side * 1.2, bellyY + 0.22, -2.22);
      jet.add(intakeOpening);

      // Exhaust nozzle (aft tip at +9.15)
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.54, 1.55, 14), darkMetalMat);
      nozzle.rotation.x = Math.PI / 2;
      nozzle.position.set(side * 0.66, bellyY + 0.22, 8.38);
      nozzle.castShadow = true;
      jet.add(nozzle);
    }

    // Bubble cockpit canopy + coaming
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.68, 16, 12), canopyMat);
    canopy.scale.set(0.92, 0.78, 3.05);
    canopy.position.set(0, bellyY + 1.02, -4.1);
    canopy.castShadow = true;
    jet.add(canopy);

    // Leading-Edge Extensions (LEX)
    const lexShape = new THREE.Shape();
    lexShape.moveTo(0, 0);
    lexShape.lineTo(1.15, -0.4);
    lexShape.lineTo(1.65, -4.6);
    lexShape.lineTo(0, -4.8);
    lexShape.closePath();

    const lexGeo = new THREE.ExtrudeGeometry(lexShape, { depth: 0.14, bevelEnabled: false });
    for (const side of [-1, 1]) {
      const lex = new THREE.Mesh(lexGeo, bodyUpperMat);
      lex.rotation.x = Math.PI / 2;
      lex.scale.x = side;
      lex.position.set(side * 0.75, bellyY + 0.62, -5.0);
      lex.castShadow = true;
      jet.add(lex);
    }

    // Swept Main Wings (13.6m span)
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0);
    wingShape.lineTo(5.6, 1.75);
    wingShape.lineTo(5.6, 3.05);
    wingShape.lineTo(0, 3.85);
    wingShape.closePath();

    const wingGeo = new THREE.ExtrudeGeometry(wingShape, { depth: 0.18, bevelEnabled: false });
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(wingGeo, bodyUpperMat);
      wing.rotation.x = Math.PI / 2;
      wing.scale.x = side;
      wing.position.set(side * 1.25, bellyY + 0.54, -0.5);
      wing.castShadow = true;
      wing.receiveShadow = true;
      jet.add(wing);

      // Wingtip missile launch rail
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 2.35), darkMetalMat);
      rail.position.set(side * 6.85, bellyY + 0.48, 1.9);
      jet.add(rail);

      // Wingtip navigation light (port = red, starboard = green)
      const navLight = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 6, 6),
        new THREE.MeshBasicMaterial({ color: side < 0 ? 0xff2f2f : 0x2cff66 })
      );
      navLight.position.set(side * 6.88, bellyY + 0.52, 0.85);
      jet.add(navLight);
    }

    // Twin outward-canted vertical stabilizers (signature F/A-18 silhouette)
    const tailShape = new THREE.Shape();
    tailShape.moveTo(0, 0);
    tailShape.lineTo(1.15, 2.85);
    tailShape.lineTo(2.35, 2.85);
    tailShape.lineTo(2.85, 0);
    tailShape.closePath();

    const tailGeo = new THREE.ExtrudeGeometry(tailShape, { depth: 0.12, bevelEnabled: false });
    for (const side of [-1, 1]) {
      const vTail = new THREE.Mesh(tailGeo, bodyUpperMat);
      vTail.rotation.y = Math.PI / 2;
      vTail.rotation.z = -side * THREE.MathUtils.degToRad(21);
      vTail.position.set(side * 1.05, bellyY + 0.85, 7.6);
      vTail.castShadow = true;
      jet.add(vTail);
    }

    // Twin horizontal stabilators
    const stabShape = new THREE.Shape();
    stabShape.moveTo(0, 0);
    stabShape.lineTo(2.7, 1.15);
    stabShape.lineTo(2.7, 1.95);
    stabShape.lineTo(0, 2.2);
    stabShape.closePath();
    const stabGeo = new THREE.ExtrudeGeometry(stabShape, { depth: 0.12, bevelEnabled: false });
    for (const side of [-1, 1]) {
      const stab = new THREE.Mesh(stabGeo, bodyLowerMat);
      stab.rotation.x = Math.PI / 2;
      stab.scale.x = side;
      stab.position.set(side * 1.35, bellyY + 0.35, 5.7);
      stab.castShadow = true;
      jet.add(stab);
    }

    // Tricycle landing gear — bottom of all tires sits cleanly at y = 0
    // Nose gear strut & dual tires
    const noseStrut = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, bellyY - wheelRadiusNose, 8),
      strutMat
    );
    noseStrut.position.set(0, wheelRadiusNose + (bellyY - wheelRadiusNose) * 0.5, -5.65);
    jet.add(noseStrut);

    for (const offset of [-0.18, 0.18]) {
      const noseTire = new THREE.Mesh(
        new THREE.CylinderGeometry(wheelRadiusNose, wheelRadiusNose, 0.16, 14),
        tireMat
      );
      noseTire.rotation.z = Math.PI / 2;
      noseTire.position.set(offset, wheelRadiusNose, -5.65);
      noseTire.castShadow = true;
      jet.add(noseTire);
    }

    // Main gear struts & tires
    for (const side of [-1, 1]) {
      const mainStrut = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.09, bellyY - wheelRadiusMain + 0.2, 8),
        strutMat
      );
      mainStrut.position.set(side * 1.72, wheelRadiusMain + (bellyY - wheelRadiusMain) * 0.5, 1.85);
      mainStrut.rotation.z = side * 0.14;
      jet.add(mainStrut);

      const mainTire = new THREE.Mesh(
        new THREE.CylinderGeometry(wheelRadiusMain, wheelRadiusMain, 0.28, 16),
        tireMat
      );
      mainTire.rotation.z = Math.PI / 2;
      mainTire.position.set(side * 1.85, wheelRadiusMain, 1.85);
      mainTire.castShadow = true;
      jet.add(mainTire);
    }

    return jet;
  }
}
