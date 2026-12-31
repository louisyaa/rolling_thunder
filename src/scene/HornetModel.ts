import * as THREE from 'three';
import { AssetRegistry } from '../assets/AssetProbe';
import { formatShortError, loadDropInGlb } from '../assets/GlbLoader';
import { STORAGE_KEYS } from '../types';

export interface JetPlacement {
  id: string;
  x: number;
  z: number;
  yawDeg: number;
  isCatapultHero?: boolean;
}

/**
 * Authentic CVN-76 deck spotting coordinates (bow = -Z, starboard = +X, port = -X).
 * Hero F/A-18 is centered precisely on Bow Catapult 1 (x = 7.4) directly ahead of
 * the raised Cat 1 JBD (z = -90.2); 5 parked Hornets line starboard/aft parking lanes
 * cleanly away from the island, elevators, landing strip, and deck crew.
 */
export const DECK_JET_PLACEMENTS: JetPlacement[] = [
  // Hero jet spotted on Bow Catapult 1, pointed straight down the bow track (-Z)
  { id: 'cat1-hero', x: 7.4, z: -103.5, yawDeg: 0, isCatapultHero: true },
  // Starboard forward parking line (ahead of island)
  { id: 'park-stbd-1', x: 24.5, z: -66.0, yawDeg: 138 },
  { id: 'park-stbd-2', x: 24.5, z: -38.0, yawDeg: 142 },
  // Starboard aft / fantail parking line (behind island)
  { id: 'park-aft-1', x: 22.0, z: 68.0, yawDeg: 148 },
  { id: 'park-aft-2', x: 21.0, z: 104.0, yawDeg: 152 },
  { id: 'park-aft-3', x: 18.0, z: 136.0, yawDeg: 160 },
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
    // Ignore storage errors
  }
}

/**
 * Manages the F/A-18E/F Super Hornet air wing on the carrier deck.
 * Automatically detects and loads /models/fa18.glb (normalized to 18.3m,
 * longest horizontal axis along Z, tail-vs-nose mathematically detected so
 * nose points -Z down Cat 1, tires flush at y = 0, centered X/Z).
 * No idle afterburner glow sprites are attached in Phase 1.
 */
export class HornetFleet {
  public readonly group = new THREE.Group();

  private readonly registry: AssetRegistry;
  private readonly placements: JetPlacement[];
  private readonly flipPivots: THREE.Group[] = [];
  private readonly contactShadowMaterial: THREE.MeshBasicMaterial;
  private readonly contactShadowGeo = new THREE.PlaneGeometry(14.5, 19.5);

  private usingGlb = false;
  private jetFlipped: boolean;
  private deckHeight = 20.0;

  constructor(registry: AssetRegistry, placements: JetPlacement[] = DECK_JET_PLACEMENTS) {
    this.registry = registry;
    this.placements = placements;
    this.jetFlipped = readBoolStorage(STORAGE_KEYS.FLIP_JET);
    this.group.position.y = this.deckHeight;
    this.contactShadowMaterial = this.createSharedContactShadowMaterial();

    // Build procedural fallback immediately so deck is populated on frame 1
    this.populateWithBuilder(() => this.createProceduralHornet());

    // Probe and seamlessly upgrade to optimized /models/fa18.glb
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

  public update(_elapsed: number, _darkFactor: number): void {
    // Reserved for Phase 2 engine spool / afterburner effects
  }

  private async tryLoadExternalGlb(): Promise<void> {
    const result = await loadDropInGlb(HORNET_GLB_URL);
    if (result.status === 'missing') {
      this.registry.setStatus('fa18.glb', 'FALLBACK');
      return;
    }
    if (result.status === 'error') {
      this.usingGlb = false;
      this.registry.setStatus('fa18.glb', 'FALLBACK', result.reason);
      return;
    }

    try {
      const normalizedTemplate = this.normalizeGlbModel(result.gltf.scene);
      this.usingGlb = true;
      this.populateWithBuilder(() => normalizedTemplate.clone(true));
      this.registry.setStatus('fa18.glb', 'LOADED');
    } catch (err) {
      const reason = `Normalize: ${formatShortError(err)}`;
      console.error('[HornetModel] Failed while normalizing /models/fa18.glb:', err);
      this.usingGlb = false;
      this.registry.setStatus('fa18.glb', 'FALLBACK', reason);
    }
  }

  /**
   * Auto-Normalizes an arbitrary downloaded F/A-18 GLB:
   * - Aligns longest horizontal axis along Z
   * - Scales uniformly to 18.3m length
   * - Mathematically detects vertical tail fins (+Z rear) vs pointed nose (-Z forward)
   *   so the nose points straight down Catapult 1 (-Z) automatically
   * - Shifts min.y to 0 so tires sit flush on the deck and centers X/Z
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
    if (initialBox.isEmpty()) {
      throw new Error('GLB contains no renderable geometry');
    }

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
    if (!Number.isFinite(currentLength)) {
      throw new Error('Non-finite bounding box');
    }
    const scale = TARGET_HORNET_LENGTH_M / currentLength;
    inner.scale.multiplyScalar(scale);
    wrapper.updateMatrixWorld(true);

    // Center X/Z and ground min.y to 0
    const centerAndGround = () => {
      wrapper.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(inner);
      const center = new THREE.Vector3();
      box.getCenter(center);
      inner.position.x -= center.x;
      inner.position.z -= center.z;
      inner.position.y -= box.min.y;
      wrapper.updateMatrixWorld(true);
    };
    centerAndGround();

    // Detect tail vs nose along Z: fighter vertical stabilizers rise noticeably higher
    // at the tail (~4.9m) than the radome nose cone (~2.0-2.9m). Ensure tails sit at +Z
    // so nose automatically faces -Z (bow launch direction).
    let negZMaxY = -Infinity;
    let posZMaxY = -Infinity;
    const v = new THREE.Vector3();
    inner.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const pos = obj.geometry.attributes['position'];
      if (!pos) return;
      const stride = Math.max(1, Math.floor(pos.count / 2500));
      for (let i = 0; i < pos.count; i += stride) {
        v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
        if (v.z < -5.2 && v.y > negZMaxY) negZMaxY = v.y;
        if (v.z > 5.2 && v.y > posZMaxY) posZMaxY = v.y;
      }
    });

    if (negZMaxY > posZMaxY + 0.4) {
      inner.rotation.y += Math.PI;
      centerAndGround();
    }

    return wrapper;
  }

  private populateWithBuilder(buildInstance: () => THREE.Object3D): void {
    this.clearCurrentJets();

    for (const spot of this.placements) {
      const spotGroup = new THREE.Group();
      spotGroup.name = spot.id;
      spotGroup.position.set(spot.x, 0, spot.z);
      spotGroup.rotation.y = THREE.MathUtils.degToRad(spot.yawDeg);

      const flipPivot = new THREE.Group();
      const model = buildInstance();
      flipPivot.add(model);

      // Soft shared contact shadow flush on the non-skid deck
      const shadowPad = new THREE.Mesh(this.contactShadowGeo, this.contactShadowMaterial);
      shadowPad.rotation.x = -Math.PI / 2;
      shadowPad.position.y = 0.04;
      spotGroup.add(shadowPad);

      spotGroup.add(flipPivot);
      this.group.add(spotGroup);
      this.flipPivots.push(flipPivot);
    }

    this.applyFlipRotation();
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
  }

  private createSharedContactShadowMaterial(): THREE.MeshBasicMaterial {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(64, 64, 10, 64, 64, 60);
      grad.addColorStop(0, 'rgba(4, 7, 12, 0.56)');
      grad.addColorStop(0.6, 'rgba(4, 7, 12, 0.24)');
      grad.addColorStop(1, 'rgba(4, 7, 12, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    }
    const tex = new THREE.CanvasTexture(canvas);
    return new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
    });
  }

  /**
   * Detailed procedural F/A-18E/F Super Hornet fallback (18.3m length, 13.6m wingspan).
   * Nose faces -Z, landing gear tires sit flush at y = 0.
   */
  private createProceduralHornet(): THREE.Group {
    const jet = new THREE.Group();

    const bodyUpperMat = new THREE.MeshStandardMaterial({
      color: 0x6f7b87,
      roughness: 0.56,
      metalness: 0.24,
    });
    const bodyLowerMat = new THREE.MeshStandardMaterial({
      color: 0x8994a0,
      roughness: 0.6,
      metalness: 0.2,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x262c33,
      roughness: 0.42,
      metalness: 0.7,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      color: 0x162433,
      roughness: 0.14,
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
      roughness: 0.58,
      metalness: 0.22,
    });

    const wheelRadiusMain = 0.42;
    const wheelRadiusNose = 0.3;
    const bellyY = 1.65;

    const fuselage = new THREE.Mesh(new THREE.BoxGeometry(2.15, 1.35, 11.4), bodyUpperMat);
    fuselage.position.set(0, bellyY + 0.42, 0.9);
    fuselage.castShadow = true;
    fuselage.receiveShadow = true;
    jet.add(fuselage);

    const fwdFuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 1.05, 5.2, 10), bodyUpperMat);
    fwdFuselage.rotation.x = Math.PI / 2;
    fwdFuselage.scale.set(1.02, 1.0, 0.76);
    fwdFuselage.position.set(0, bellyY + 0.24, -5.85);
    fwdFuselage.castShadow = true;
    jet.add(fwdFuselage);

    const noseCone = new THREE.Mesh(new THREE.ConeGeometry(0.62, 2.55, 12), accentStripeMat);
    noseCone.rotation.x = -Math.PI / 2;
    noseCone.position.set(0, bellyY + 0.16, -9.15 + 1.275);
    noseCone.castShadow = true;
    jet.add(noseCone);

    for (const side of [-1, 1]) {
      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.12, 9.2), bodyLowerMat);
      intake.position.set(side * 1.18, bellyY + 0.22, 2.4);
      intake.castShadow = true;
      intake.receiveShadow = true;
      jet.add(intake);

      const intakeOpening = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.88, 0.25), darkMetalMat);
      intakeOpening.position.set(side * 1.2, bellyY + 0.22, -2.22);
      jet.add(intakeOpening);

      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.54, 1.55, 14), darkMetalMat);
      nozzle.rotation.x = Math.PI / 2;
      nozzle.position.set(side * 0.66, bellyY + 0.22, 8.38);
      nozzle.castShadow = true;
      jet.add(nozzle);
    }

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.68, 16, 12), canopyMat);
    canopy.scale.set(0.92, 0.78, 3.05);
    canopy.position.set(0, bellyY + 1.02, -4.1);
    canopy.castShadow = true;
    jet.add(canopy);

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

      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 2.35), darkMetalMat);
      rail.position.set(side * 6.85, bellyY + 0.48, 1.9);
      jet.add(rail);
    }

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

    // Tricycle landing gear — bottom of all tires flush at y = 0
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
