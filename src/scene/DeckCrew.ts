import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { AssetRegistry } from '../assets/AssetProbe';
import { formatShortError, loadDropInGlb } from '../assets/GlbLoader';

export type CrewRole =
  | 'SHOOTER'
  | 'DIRECTOR'
  | 'CATAPULT'
  | 'PLANE_CAPTAIN'
  | 'FUEL'
  | 'ORDNANCE'
  | 'HANDLER'
  | 'SAFETY';

interface CrewPlacement {
  x: number;
  z: number;
  yawDeg: number;
  role: CrewRole;
  pose: 'SHOOTER' | 'MARSHAL' | 'IDLE' | 'INSPECT';
}

const ROLE_COLORS: Record<CrewRole, number> = {
  SHOOTER: 0xf4c430, // Yellow — Catapult Shooter
  DIRECTOR: 0xf4c430, // Yellow — Aircraft Handling Officer / Director
  CATAPULT: 0x2ea043, // Green — Catapult & Arresting Gear
  PLANE_CAPTAIN: 0x7c4d2b, // Brown — Plane Captain
  FUEL: 0x8b46b8, // Purple — Aviation Fuel ("Grapes")
  ORDNANCE: 0xd93832, // Red — Aviation Ordnance
  HANDLER: 0x2d6fd6, // Blue — Plane Handler / Chocks
  SAFETY: 0xe6edf5, // White — Safety / Final Checker
};

/**
 * Flight deck crew coordinates carefully placed with full safety clearance
 * around all parked F/A-18s, Catapult 1 JBD, and island superstructure.
 */
const CREW_PLACEMENTS: CrewPlacement[] = [
  { x: -2.6, z: -106.5, yawDeg: 85, role: 'SHOOTER', pose: 'SHOOTER' },
  { x: 16.8, z: -103.5, yawDeg: -88, role: 'CATAPULT', pose: 'INSPECT' },
  { x: -1.8, z: -94.0, yawDeg: 52, role: 'SAFETY', pose: 'IDLE' },
  { x: 14.5, z: -132.0, yawDeg: -145, role: 'DIRECTOR', pose: 'MARSHAL' },
  { x: -14.8, z: -112.0, yawDeg: 75, role: 'CATAPULT', pose: 'IDLE' },
  { x: 13.4, z: -61.0, yawDeg: 92, role: 'PLANE_CAPTAIN', pose: 'INSPECT' },
  { x: 13.2, z: -37.0, yawDeg: 88, role: 'HANDLER', pose: 'IDLE' },
  { x: -13.2, z: -68.0, yawDeg: -96, role: 'PLANE_CAPTAIN', pose: 'IDLE' },
  { x: -14.6, z: -14.0, yawDeg: -72, role: 'FUEL', pose: 'INSPECT' },
  { x: 16.4, z: 4.0, yawDeg: -110, role: 'FUEL', pose: 'IDLE' },
  { x: 15.6, z: 34.0, yawDeg: -85, role: 'SAFETY', pose: 'IDLE' },
  { x: 8.8, z: 81.5, yawDeg: 78, role: 'ORDNANCE', pose: 'INSPECT' },
  { x: 8.4, z: 108.0, yawDeg: 68, role: 'ORDNANCE', pose: 'IDLE' },
  { x: -9.5, z: 54.0, yawDeg: 18, role: 'DIRECTOR', pose: 'MARSHAL' },
];

interface ProceduralCrewRig {
  root: THREE.Group;
  leftArm: THREE.Object3D;
  rightArm: THREE.Object3D;
  torso: THREE.Object3D;
  pose: CrewPlacement['pose'];
  phase: number;
}

const TARGET_CREW_HEIGHT_M = 1.78;
const CREW_GLB_URL = '/models/crew.glb';

/**
 * Manages animated flight-deck crew on the carrier.
 * Automatically detects /models/crew.glb, clones via SkeletonUtils.clone,
 * scales to 1.78m height, grounds at min.y = 0, plays embedded animations via
 * AnimationMixer, and applies subtle role-color accents/badges.
 * Falls back cleanly to articulated procedural crew with soft contact shadows.
 */
export class DeckCrew {
  public readonly group = new THREE.Group();

  private readonly registry: AssetRegistry;
  private readonly mixers: THREE.AnimationMixer[] = [];
  private readonly proceduralRigs: ProceduralCrewRig[] = [];
  private readonly wandMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly badgeMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly contactShadowTexture: THREE.CanvasTexture;

  private deckHeight = 20.0;

  constructor(registry: AssetRegistry) {
    this.registry = registry;
    this.group.position.y = this.deckHeight;
    this.contactShadowTexture = this.createContactShadowTexture();

    this.buildProceduralCrew();
    void this.tryLoadExternalGlb();
  }

  public setDeckHeight(y: number): void {
    this.deckHeight = y;
    this.group.position.y = y;
  }

  public update(delta: number, elapsed: number, darkFactor: number): void {
    // Update embedded GLB animation mixers if external crew.glb is active
    for (const mixer of this.mixers) {
      mixer.update(delta);
    }

    // Update procedural flight deck crew motions
    for (const rig of this.proceduralRigs) {
      const t = elapsed + rig.phase;
      if (rig.pose === 'SHOOTER') {
        // Classic US Navy catapult shooter stance + forward launch sweep
        const sweep = Math.sin(t * 2.1);
        rig.rightArm.rotation.x = -1.35 + sweep * 0.45;
        rig.rightArm.rotation.z = -0.25;
        rig.leftArm.rotation.x = -0.65 + Math.cos(t * 1.4) * 0.15;
        rig.torso.rotation.x = 0.24;
      } else if (rig.pose === 'MARSHAL') {
        // Overhead marshaling wands beckoning aircraft
        const wave = Math.sin(t * 3.4);
        rig.leftArm.rotation.x = -2.35 + wave * 0.35;
        rig.leftArm.rotation.z = 0.42 + wave * 0.18;
        rig.rightArm.rotation.x = -2.35 - wave * 0.35;
        rig.rightArm.rotation.z = -0.42 - wave * 0.18;
      } else if (rig.pose === 'INSPECT') {
        rig.rightArm.rotation.x = -0.55 + Math.sin(t * 1.5) * 0.18;
        rig.leftArm.rotation.x = -0.15 + Math.cos(t * 1.1) * 0.08;
        rig.torso.rotation.y = Math.sin(t * 0.8) * 0.18;
      } else {
        // Natural standing idle sway
        rig.leftArm.rotation.x = Math.sin(t * 1.2) * 0.08;
        rig.rightArm.rotation.x = -Math.sin(t * 1.2) * 0.08;
        rig.torso.rotation.y = Math.sin(t * 0.65) * 0.12;
      }
    }

    // Brighten marshaling wands & role badges during STORM / DAWN
    const wandGlow = 0.55 + darkFactor * 1.95;
    for (const mat of this.wandMaterials) {
      mat.emissiveIntensity = wandGlow;
    }

    const badgeGlow = 0.22 + darkFactor * 0.95;
    for (const mat of this.badgeMaterials) {
      mat.emissiveIntensity = badgeGlow;
    }
  }

  private async tryLoadExternalGlb(): Promise<void> {
    const result = await loadDropInGlb(CREW_GLB_URL);
    if (result.status === 'missing') {
      this.registry.setStatus('crew.glb', 'FALLBACK');
      return;
    }
    if (result.status === 'error') {
      this.registry.setStatus('crew.glb', 'FALLBACK', result.reason);
      return;
    }

    try {
      const { gltf } = result;
      const { scale, offset } = this.computeGlbNormalization(gltf.scene);

      this.clearCrew();

      // Choose best embedded clip (prefer idle/walk if multiple clips exist)
      const preferredClip = this.pickAnimationClip(gltf.animations);

      CREW_PLACEMENTS.forEach((spot, index) => {
        const holder = new THREE.Group();
        holder.position.set(spot.x, 0, spot.z);
        holder.rotation.y = THREE.MathUtils.degToRad(spot.yawDeg);

        const cloned = SkeletonUtils.clone(gltf.scene);
        cloned.scale.multiplyScalar(scale);
        cloned.position.add(offset);

        const roleHex = ROLE_COLORS[spot.role];
        this.applyRoleAccentToGlb(cloned, roleHex);
        holder.add(cloned);

        // Glowing tactical role collar/shoulder beacon + soft contact shadow
        holder.add(this.createRoleBadgeRing(roleHex));
        holder.add(this.createContactShadow());

        if (preferredClip) {
          const mixer = new THREE.AnimationMixer(cloned);
          const action = mixer.clipAction(preferredClip);
          action.play();
          mixer.setTime((index * 0.73) % Math.max(preferredClip.duration, 0.5));
          this.mixers.push(mixer);
        }

        this.group.add(holder);
      });

      this.registry.setStatus('crew.glb', 'LOADED');
    } catch (err) {
      const reason = `Normalize: ${formatShortError(err)}`;
      console.error('[DeckCrew] Failed while normalizing /models/crew.glb:', err);
      this.registry.setStatus('crew.glb', 'FALLBACK', reason);
    }
  }

  private computeGlbNormalization(sceneRoot: THREE.Group): {
    scale: number;
    offset: THREE.Vector3;
  } {
    sceneRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(sceneRoot);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const scale = TARGET_CREW_HEIGHT_M / Math.max(size.y, 0.001);
    const offset = new THREE.Vector3(-center.x * scale, -box.min.y * scale, -center.z * scale);
    return { scale, offset };
  }

  private pickAnimationClip(clips: THREE.AnimationClip[]): THREE.AnimationClip | null {
    if (clips.length === 0) return null;
    const match = clips.find((c) => /idle|walk|stand|signal/i.test(c.name));
    return match ?? clips[0];
  }

  /**
   * Gently tints upper-body/vest materials on a cloned GLB crew member and
   * ensures shadow casting without destroying albedo detail.
   */
  private applyRoleAccentToGlb(root: THREE.Object3D, roleHex: number): void {
    const roleColor = new THREE.Color(roleHex);

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      const clonedMaterials = materials.map((mat) => {
        if (mat instanceof THREE.MeshStandardMaterial) {
          const clone = mat.clone();
          // Subtle role-color tint on vest/shirt/jacket meshes, or light tint overall
          const isVestLike = /vest|shirt|torso|jacket|helmet|top|coat|body/i.test(
            `${obj.name} ${mat.name}`
          );
          clone.color.lerp(roleColor, isVestLike ? 0.34 : 0.14);
          return clone;
        }
        return mat;
      });

      obj.material = Array.isArray(obj.material) ? clonedMaterials : clonedMaterials[0];
    });
  }

  private createRoleBadgeRing(roleHex: number): THREE.Mesh {
    const mat = new THREE.MeshStandardMaterial({
      color: roleHex,
      emissive: roleHex,
      emissiveIntensity: 0.45,
      roughness: 0.35,
    });
    this.badgeMaterials.push(mat);

    const badge = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.028, 6, 16), mat);
    badge.rotation.x = Math.PI / 2;
    badge.position.y = 1.44;
    return badge;
  }

  private buildProceduralCrew(): void {
    this.clearCrew();

    const pantsMat = new THREE.MeshStandardMaterial({
      color: 0x1d2530,
      roughness: 0.85,
    });
    const bootMat = new THREE.MeshStandardMaterial({
      color: 0x121417,
      roughness: 0.9,
    });
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xc99c7c,
      roughness: 0.72,
    });
    const goggleMat = new THREE.MeshStandardMaterial({
      color: 0x162230,
      roughness: 0.2,
      metalness: 0.7,
    });

    CREW_PLACEMENTS.forEach((spot, index) => {
      const roleHex = ROLE_COLORS[spot.role];
      const vestMat = new THREE.MeshStandardMaterial({
        color: roleHex,
        emissive: roleHex,
        emissiveIntensity: 0.08,
        roughness: 0.62,
      });
      this.badgeMaterials.push(vestMat);

      const figure = new THREE.Group();
      figure.position.set(spot.x, 0, spot.z);
      figure.rotation.y = THREE.MathUtils.degToRad(spot.yawDeg);

      // Soft contact shadow directly on the deck
      figure.add(this.createContactShadow());

      // Legs & boots grounded cleanly at y = 0
      for (const side of [-0.11, 0.11]) {
        const boot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.24), bootMat);
        boot.position.set(side, 0.06, 0.03);
        boot.castShadow = true;
        figure.add(boot);

        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.055, 0.76, 8), pantsMat);
        leg.position.set(side, 0.48, 0);
        leg.castShadow = true;
        figure.add(leg);
      }

      // Articulated upper torso pivot
      const torso = new THREE.Group();
      torso.position.set(0, 0.88, 0);

      const chest = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.52, 0.22), vestMat);
      chest.position.y = 0.26;
      chest.castShadow = true;
      torso.add(chest);

      // Reflective safety strip on float coat
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.395, 0.06, 0.23),
        new THREE.MeshStandardMaterial({
          color: 0xf4f7fa,
          emissive: 0xd9e6f2,
          emissiveIntensity: 0.2,
          roughness: 0.4,
        })
      );
      stripe.position.y = 0.3;
      torso.add(stripe);

      // Head + cranial flight-deck helmet + goggles
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 10, 10), skinMat);
      head.position.y = 0.65;
      torso.add(head);

      const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.132, 10, 10), vestMat);
      helmet.scale.set(1.04, 0.86, 1.08);
      helmet.position.set(0, 0.69, -0.01);
      helmet.castShadow = true;
      torso.add(helmet);

      const goggles = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.065, 0.08), goggleMat);
      goggles.position.set(0, 0.68, 0.1);
      torso.add(goggles);

      // Articulated left & right arms
      const buildArm = (side: -1 | 1, withWand: boolean): THREE.Group => {
        const shoulder = new THREE.Group();
        shoulder.position.set(side * 0.24, 0.47, 0);

        const armMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.042, 0.52, 7), vestMat);
        armMesh.position.y = -0.24;
        armMesh.castShadow = true;
        shoulder.add(armMesh);

        if (withWand) {
          const wandMat = new THREE.MeshStandardMaterial({
            color: 0xff6b2b,
            emissive: 0xff5a1f,
            emissiveIntensity: 0.8,
            roughness: 0.3,
          });
          this.wandMaterials.push(wandMat);
          const wand = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 6), wandMat);
          wand.position.set(0, -0.62, 0.05);
          shoulder.add(wand);
        }

        return shoulder;
      };

      const hasWands = spot.pose === 'SHOOTER' || spot.pose === 'MARSHAL';
      const leftArm = buildArm(-1, hasWands);
      const rightArm = buildArm(1, hasWands);
      torso.add(leftArm);
      torso.add(rightArm);

      figure.add(torso);
      this.group.add(figure);

      this.proceduralRigs.push({
        root: figure,
        leftArm,
        rightArm,
        torso,
        pose: spot.pose,
        phase: index * 1.17,
      });
    });
  }

  private createContactShadow(): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTexture,
      transparent: true,
      depthWrite: false,
    });
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), mat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.035;
    return shadow;
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
      grad.addColorStop(0, 'rgba(3, 6, 10, 0.62)');
      grad.addColorStop(0.55, 'rgba(3, 6, 10, 0.28)');
      grad.addColorStop(1, 'rgba(3, 6, 10, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 64, 64);
    }
    return new THREE.CanvasTexture(canvas);
  }

  private clearCrew(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    this.mixers.length = 0;
    this.proceduralRigs.length = 0;
    this.wandMaterials.length = 0;
    this.badgeMaterials.length = 0;
  }
}
