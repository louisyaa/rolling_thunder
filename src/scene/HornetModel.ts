import * as THREE from 'three';
import { AssetRegistry } from '../assets/AssetProbe';
import { formatShortError, loadDropInGlb } from '../assets/GlbLoader';
import { STORAGE_KEYS, type HornetSkinId, type WeatherPreset } from '../types';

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

interface AfterburnerRig {
  group: THREE.Group;
  leftPlume: THREE.Group;
  rightPlume: THREE.Group;
  plumeMaterials: THREE.ShaderMaterial[];
  coreMaterials: THREE.MeshBasicMaterial[];
  glowLight: THREE.PointLight;
}

interface RightEngineFireRig {
  group: THREE.Group;
  innerCone: THREE.Mesh;
  outerCone: THREE.Mesh;
  coreSprite: THREE.Sprite;
  fireMaterials: THREE.ShaderMaterial[];
  spriteMat: THREE.SpriteMaterial;
}

interface GearNodeRig {
  nose: THREE.Object3D | null;
  mainL: THREE.Object3D | null;
  mainR: THREE.Object3D | null;
}

export interface HornetFleetOptions {
  onPlayerModelUpgraded?: () => void;
  onAlliedTemplateReady?: () => void;
}

interface ExteriorLightsRig {
  group: THREE.Group;
  navSteadyMaterials: THREE.Material[];
  redBeaconMaterials: THREE.Material[];
  whiteStrobeMaterials: THREE.Material[];
  slimeMaterial: THREE.MeshBasicMaterial;
  noseSlimeMeshes: THREE.Object3D[];
  landingLightGroup: THREE.Group;
  landingLensMat: THREE.MeshBasicMaterial;
  landingBeamMat: THREE.ShaderMaterial;
  landingSpotLight: THREE.SpotLight;
  landingSpotTarget: THREE.Object3D;
}

interface ParkedLightEntry {
  phase: number;
  redBeaconMat: THREE.MeshBasicMaterial;
  redSpriteMat: THREE.SpriteMaterial;
}

interface VaporConeRig {
  group: THREE.Group;
  coneMat: THREE.ShaderMaterial;
  discMat: THREE.ShaderMaterial;
}

interface HighAoaVaporRig {
  group: THREE.Group;
  lexMat: THREE.ShaderMaterial;
  tipMat: THREE.ShaderMaterial;
  lexLeft: THREE.Mesh;
  lexRight: THREE.Mesh;
  tipLeft: THREE.Mesh;
  tipRight: THREE.Mesh;
}

const GLB_NOZZLE_OFFSET = { x: 0.38, y: 2.01, z: 7.95, radius: 0.31 };
const PROC_NOZZLE_OFFSET = { x: 0.66, y: 1.87, z: 8.85, radius: 0.37 };
const LIGHTNING_VAPOR_TINT = new THREE.Color(0xe6f4ff);
const COCKPIT_HIDE_MAT_NAMES = new Set([
  'Material.013',
  'Material.006',
  'Material.008',
  'Material.011',
  'Material.012',
]);

/**
 * Manages the F/A-18E/F Super Hornet air wing on the carrier deck AND the controllable
 * Player Hero F/A-18 (Cat 1).
 * Features:
 * - Normalized 18.3m /models/fa18.glb with separated GEAR_NOSE, GEAR_MAIN_L, GEAR_MAIN_R pivots
 * - Twin blue/orange Mach-diamond afterburner plumes inside rear tailpipes (>= 85% throttle)
 * - Authentic US Navy exterior lighting: red/green/white nav lights, 1.1 Hz vertical tail red
 *   anti-collision beacons, double-blink dorsal/ventral white strobes, lime-green "slime"
 *   formation strips, and retractable nose gear landing/taxi headlight cone
 * - Procedural translucent 3D Prandtl-Glauert Mach 1 condensation vapor cone (Mach 0.94–1.06)
 * - Persistent local clipping plane on player-only cloned materials so [1] COCKPIT shows
 *   the real wings, LERX, dorsal spine, twin tails, lights, and Mach cone with zero clipping
 */
export class HornetFleet {
  /** Parked deck Hornets (attached to carrierMotionGroup so they pitch/roll with the ship) */
  public readonly group = new THREE.Group();
  /** Controllable Hero Player F/A-18 (attached directly to scene so it launches & flies freely) */
  public readonly playerGroup = new THREE.Group();

  private readonly registry: AssetRegistry;
  private readonly placements: JetPlacement[];
  private readonly options: HornetFleetOptions;
  private readonly flipPivots: THREE.Group[] = [];
  private readonly contactShadowMaterial: THREE.MeshBasicMaterial;
  private readonly playerShadowMaterial: THREE.MeshBasicMaterial;
  private readonly contactShadowGeo = new THREE.PlaneGeometry(14.5, 19.5);
  private readonly glowSpriteTexture: THREE.CanvasTexture;

  private readonly playerFlipPivot = new THREE.Group();
  private readonly playerModelHolder = new THREE.Group();
  private readonly playerShadowPad: THREE.Mesh;
  private readonly tailhookPivot = new THREE.Group();
  private readonly afterburner: AfterburnerRig;
  private readonly rightEngineFire: RightEngineFireRig;
  private engineFireActive = false;
  private readonly exteriorLights: ExteriorLightsRig;
  private readonly vaporCone: VaporConeRig;
  private readonly highAoaVapor: HighAoaVaporRig;
  private playerGearNodes: GearNodeRig = { nose: null, mainL: null, mainR: null };

  // Cockpit clipping plane & player-only material/visibility tracking
  private inCockpitView = false;
  private readonly cockpitClipPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 2.6);
  private readonly cockpitClipLocalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 2.6);
  private readonly cockpitOpenLocalPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 25.0);
  private readonly playerCockpitHiddenMeshes: THREE.Object3D[] = [];
  private readonly playerClonedMaterials: THREE.Material[] = [];
  private readonly prewarmSavedVisibility: Array<{ obj: THREE.Object3D; visible: boolean }> = [];
  private prewarmSavedSlimeVis = false;
  private prewarmSavedStrobeVis: boolean[] = [];

  // Parked deck Hornets night lighting
  private readonly parkedNavMaterials: THREE.Material[] = [];
  private readonly parkedSlimeMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly parkedBeacons: ParkedLightEntry[] = [];

  private usingGlb = false;
  private glbTemplate: THREE.Group | null = null;
  private currentSkin: HornetSkinId = 'vfa27';
  private readonly playerSkinEntries: Array<{
    mat: THREE.MeshStandardMaterial;
    uSkinId: { value: number };
    origRoughness: number;
    origMetalness: number;
  }> = [];
  private readonly alliedSharedMats = new Map<string, THREE.MeshStandardMaterial>();
  private readonly alliedSkinEntries: Array<{
    mat: THREE.MeshStandardMaterial;
    uSkinId: { value: number };
    origRoughness: number;
    origMetalness: number;
  }> = [];
  private jetFlipped: boolean;
  private deckHeight = 20.0;
  private currentHookAngle = 0;
  private lastGearProgress = 1.0;

  constructor(
    registry: AssetRegistry,
    placements: JetPlacement[] = DECK_JET_PLACEMENTS,
    options: HornetFleetOptions = {}
  ) {
    this.registry = registry;
    this.placements = placements;
    this.options = options;
    this.jetFlipped = readBoolStorage(STORAGE_KEYS.FLIP_JET);
    this.group.position.y = this.deckHeight;

    this.contactShadowMaterial = this.createSharedContactShadowMaterial();
    this.playerShadowMaterial = this.contactShadowMaterial.clone();
    this.glowSpriteTexture = this.createGlowSpriteTexture();

    // Assemble standalone Player F/A-18 rig
    this.playerGroup.name = 'player-fa18';
    this.playerShadowPad = new THREE.Mesh(this.contactShadowGeo, this.playerShadowMaterial);
    this.playerShadowPad.rotation.x = -Math.PI / 2;
    this.playerShadowPad.position.y = 0.04;
    this.playerGroup.add(this.playerShadowPad);

    this.playerFlipPivot.add(this.playerModelHolder);

    // Twin afterburner plumes + right-engine fire rig + animated tailhook + US Navy exterior lighting + Mach 1 vapor cone
    this.afterburner = this.buildAfterburnerRig();
    this.playerFlipPivot.add(this.afterburner.group);

    this.rightEngineFire = this.buildRightEngineFireRig();
    this.playerFlipPivot.add(this.rightEngineFire.group);

    this.buildTailhookRig();
    this.playerFlipPivot.add(this.tailhookPivot);

    this.exteriorLights = this.buildPlayerExteriorLights();
    this.playerFlipPivot.add(this.exteriorLights.group);
    // Attach the nose gear SpotLight & target directly to playerFlipPivot so it lights the deck in [1] COCKPIT too
    this.playerFlipPivot.add(this.exteriorLights.landingSpotLight);
    this.playerFlipPivot.add(this.exteriorLights.landingSpotTarget);

    this.vaporCone = this.buildMachVaporCone();
    this.playerFlipPivot.add(this.vaporCone.group);

    this.highAoaVapor = this.buildHighAoaVaporRig();
    this.playerFlipPivot.add(this.highAoaVapor.group);

    this.playerGroup.add(this.playerFlipPivot);

    // Build procedural fallback immediately so deck + player jet are populated on frame 1
    this.populateWithBuilder(() => this.createProceduralHornet());

    // Probe and seamlessly upgrade to optimized /models/fa18.glb
    void this.tryLoadExternalGlb();
  }

  /** Exposed so Ocean.ts strictly excludes pooled high-AoA vapor cones from the 256px Water reflection pass */
  public getHighAoaVaporGroup(): THREE.Group {
    return this.highAoaVapor.group;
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

  /**
   * Switches the player airframe between [1] COCKPIT (clipped forward of hz = -3.30 / cz = +1.05
   * so real wings, LERX, dorsal spine, twin tails, lights, afterburners & Mach cone remain visible
   * with zero overlap/clipping) and external views (clipping plane moved ahead of nose, zero shader recompile).
   */
  public setPlayerCockpitView(inCockpit: boolean): void {
    this.inCockpitView = inCockpit;
    this.playerModelHolder.visible = true;
    this.exteriorLights.group.visible = true;
    this.applyPlayerCockpitVisibility();
    this.updateCockpitClipPlane();
  }

  public isInCockpitView(): boolean {
    return this.inCockpitView;
  }

  public getCurrentSkin(): HornetSkinId {
    return this.currentSkin;
  }

  public resetAlliedExteriorPool(): void {
    for (const mat of this.alliedSharedMats.values()) {
      mat.dispose();
    }
    this.alliedSharedMats.clear();
    this.alliedSkinEntries.length = 0;
  }

  private getSkinIndex(skinId: HornetSkinId): number {
    if (skinId === 'vfa103') return 1;
    if (skinId === 'night_ops') return 2;
    if (skinId === 'arctic') return 3;
    if (skinId === 'blue_angels') return 4;
    return 0;
  }

  private bakeAirframePositionAttribute(root: THREE.Object3D): void {
    root.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const toRoot = new THREE.Matrix4();
    const tmp = new THREE.Vector3();

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.name === 'PROCEDURAL_CANOPY') return;
      const pName = obj.parent?.name ?? '';
      if (pName === 'GEAR_NOSE' || pName === 'GEAR_MAIN_L' || pName === 'GEAR_MAIN_R') return;
      const posAttr = obj.geometry.attributes['position'];
      if (!posAttr) return;
      if (obj.geometry.attributes['aAirPos']) return;

      toRoot.multiplyMatrices(invRoot, obj.matrixWorld);
      const arr = new Float32Array(posAttr.count * 3);
      for (let i = 0; i < posAttr.count; i++) {
        tmp.fromBufferAttribute(posAttr, i).applyMatrix4(toRoot);
        arr[i * 3 + 0] = tmp.x;
        arr[i * 3 + 1] = tmp.y;
        arr[i * 3 + 2] = tmp.z;
      }
      obj.geometry.setAttribute('aAirPos', new THREE.BufferAttribute(arr, 3));
    });
  }

  private attachLiveryShader(mat: THREE.MeshStandardMaterial): { value: number } {
    const uSkinId = { value: this.getSkinIndex(this.currentSkin) };
    const uHasMap = { value: mat.map ? 1.0 : 0.0 };
    mat.customProgramCacheKey = () => 'fa18-livery-v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms['uSkinId'] = uSkinId;
      shader.uniforms['uHasMap'] = uHasMap;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute vec3 aAirPos;
varying vec3 vAirPos;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vAirPos = aAirPos;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uSkinId;
uniform float uHasMap;
varying vec3 vAirPos;`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
if (uSkinId > 0.5) {
  float luma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float detail = mix(1.0, clamp(luma / 0.46, 0.68, 1.24), uHasMap);
  float absX = abs(vAirPos.x);
  float y = vAirPos.y;
  float z = vAirPos.z;
  float nozzleMask = smoothstep(7.2, 7.85, z) * (1.0 - smoothstep(2.05, 2.38, y)) * (1.0 - smoothstep(1.15, 1.5, absX));
  vec3 painted = diffuseColor.rgb;

  if (uSkinId < 1.5) {
    // VFA-103 JOLLY ROGERS: US Navy Gull Grey + Gloss-Black Twin Tails + Gold Cap + White Chevron
    painted = vec3(0.60, 0.64, 0.69);
    float antiGlare = step(-7.8, z) * step(z, -4.3) * step(absX, 0.56) * step(1.88, y);
    painted = mix(painted, vec3(0.055, 0.06, 0.07), antiGlare);
    float tailMask = smoothstep(2.0, 2.35, z) * smoothstep(2.58, 2.75, y) * smoothstep(0.65, 0.85, absX);
    vec3 tailCol = vec3(0.032, 0.036, 0.044);
    float finCap = smoothstep(4.24, 4.30, y);
    tailCol = mix(tailCol, vec3(0.95, 0.68, 0.12), finCap);
    float diagBand = 1.0 - smoothstep(0.11, 0.15, abs((y - 3.45) - (z - 4.8) * 0.34));
    float bandWindow = step(3.5, z) * step(z, 6.2) * step(2.95, y) * step(y, 4.08);
    tailCol = mix(tailCol, vec3(0.94, 0.96, 0.98), diagBand * bandWindow);
    painted = mix(painted, tailCol, tailMask);
  } else if (uSkinId < 2.5) {
    // NIGHT OPS STEALTH: Matte Obsidian Charcoal + Graphite Radome + Subdued Amber Spine Accent
    float upper = smoothstep(1.55, 2.0, y);
    painted = mix(vec3(0.07, 0.082, 0.105), vec3(0.115, 0.132, 0.162), upper);
    float radome = 1.0 - smoothstep(-7.15, -6.75, z);
    painted = mix(painted, vec3(0.20, 0.23, 0.27), radome);
    float spineStripe = step(absX, 0.16) * step(y, 4.35) * step(2.6, y) * step(2.4, z) * step(z, 6.1);
    float finAccent = smoothstep(4.32, 4.38, y) * smoothstep(2.2, 2.5, z);
    painted = mix(painted, vec3(0.84, 0.56, 0.14), max(spineStripe * 0.8, finAccent));
  } else if (uSkinId < 3.5) {
    // AGGRESSOR ARCTIC: Razor-Sharp 3-Tone Geometric Splinter Camo
    vec3 cWhite = vec3(0.83, 0.87, 0.92);
    vec3 cSlate = vec3(0.39, 0.50, 0.61);
    vec3 cNavy = vec3(0.15, 0.22, 0.30);
    float p1 = step(0.0, sin(z * 0.52 + absX * 0.68 + 0.4));
    float p2 = step(0.0, cos(z * 0.38 - absX * 0.85 + y * 0.35 + 1.1));
    float p3 = step(0.25, fract((z * 0.18 + absX * 0.22 + y * 0.11)));
    painted = mix(cWhite, cSlate, p1);
    painted = mix(painted, cNavy, p2 * p3);
    float radome = 1.0 - smoothstep(-7.35, -7.05, z);
    painted = mix(painted, cNavy, radome);
  } else {
    // BLUE ANGELS: Rich Glossy Cobalt Navy Blue + Crisp Gold Stripes & Wingtips
    painted = vec3(0.032, 0.145, 0.43);
    vec3 cGold = vec3(0.96, 0.74, 0.12);
    float sideStripe = (1.0 - smoothstep(0.10, 0.14, abs(y - 1.98))) * smoothstep(0.55, 0.72, absX) * step(-7.3, z) * step(z, 6.4);
    float noseCollar = smoothstep(-7.88, -7.80, z) * (1.0 - smoothstep(-7.56, -7.48, z));
    float wingTip = smoothstep(5.80, 5.92, absX) * step(-1.8, z) * step(z, 3.8);
    float tailCap = smoothstep(4.24, 4.30, y) * smoothstep(2.1, 2.4, z);
    float tailChev = (1.0 - smoothstep(0.08, 0.12, abs((y - 3.35) - (z - 4.8) * 0.42))) * step(3.6, z) * step(z, 6.1) * step(2.85, y) * step(y, 4.1);
    float goldMask = max(max(sideStripe, noseCollar), max(wingTip, max(tailCap, tailChev)));
    painted = mix(painted, cGold, goldMask);
  }

  diffuseColor.rgb = mix(painted * detail, diffuseColor.rgb, nozzleMask);
}`
        );
    };
    return uSkinId;
  }

  /**
   * Builds a lightweight exterior-only F/A-18E clone reusing the exact same GLB (or procedural)
   * airframe geometry & shared materials as the player jet. Landing gear and interior cockpit meshes
   * are stripped and ZERO PointLights are created so 4–8 wingmen stay locked at 60 FPS.
   */
  public createAlliedHornetExterior(): THREE.Group {
    const model = this.glbTemplate
      ? this.glbTemplate.clone(true)
      : this.createProceduralHornet();

    // Remove retracted landing gear struts on airborne wingmen
    const toRemove: THREE.Object3D[] = [];
    model.traverse((obj) => {
      if (
        obj.name === 'GEAR_NOSE' ||
        obj.name === 'GEAR_MAIN_L' ||
        obj.name === 'GEAR_MAIN_R'
      ) {
        toRemove.push(obj);
      } else if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        const isInterior = mats.some((m) => m && COCKPIT_HIDE_MAT_NAMES.has(m.name));
        if (isInterior && obj.name !== 'PROCEDURAL_CANOPY') {
          toRemove.push(obj);
          return;
        }
        obj.castShadow = false;
        obj.receiveShadow = false;

        const mapShared = (m: THREE.Material): THREE.Material => {
          if (!(m instanceof THREE.MeshStandardMaterial)) return m;
          const key = m.name || `__anon_${m.color.getHexString()}`;
          let shared = this.alliedSharedMats.get(key);
          if (!shared) {
            shared = m.clone();
            shared.clippingPlanes = [];
            shared.clipShadows = false;
            this.alliedSharedMats.set(key, shared);
            const skip =
              COCKPIT_HIDE_MAT_NAMES.has(shared.name) ||
              shared.name === 'Material.013' ||
              shared.name === 'Meshpart1__0' ||
              shared.name === 'PROCEDURAL_CANOPY';
            if (!skip) {
              const uSkinId = this.attachLiveryShader(shared);
              this.alliedSkinEntries.push({
                mat: shared,
                uSkinId,
                origRoughness: shared.roughness,
                origMetalness: shared.metalness,
              });
            }
          }
          return shared;
        };

        if (Array.isArray(obj.material)) {
          obj.material = obj.material.map(mapShared);
        } else if (obj.material) {
          obj.material = mapShared(obj.material);
        }
      }
    });

    for (let i = 0; i < toRemove.length; i++) {
      toRemove[i].parent?.remove(toRemove[i]);
    }

    // Center vertically around fuselage centerline for clean airborne banking
    model.position.y -= 1.85;
    this.applySkinToList(this.alliedSkinEntries, this.currentSkin);
    return model;
  }

  /**
   * Swaps the active F/A-18E squadron skin immediately on both the player jet and all wingmen
   * (zero shader recompiles, zero FPS cost).
   */
  public applySkin(skinId: HornetSkinId): void {
    this.currentSkin = skinId;
    this.applySkinToList(this.playerSkinEntries, skinId);
    this.applySkinToList(this.alliedSkinEntries, skinId);
  }

  private applySkinToList(
    entries: Array<{
      mat: THREE.MeshStandardMaterial;
      uSkinId: { value: number };
      origRoughness: number;
      origMetalness: number;
    }>,
    skinId: HornetSkinId
  ): void {
    const idx = this.getSkinIndex(skinId);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      e.uSkinId.value = idx;
      if (skinId === 'vfa27') {
        e.mat.roughness = e.origRoughness;
        e.mat.metalness = e.origMetalness;
      } else if (skinId === 'vfa103') {
        e.mat.roughness = 0.42;
        e.mat.metalness = 0.25;
      } else if (skinId === 'night_ops') {
        e.mat.roughness = 0.78;
        e.mat.metalness = 0.16;
      } else if (skinId === 'arctic') {
        e.mat.roughness = 0.56;
        e.mat.metalness = 0.2;
      } else {
        // blue_angels
        e.mat.roughness = 0.22;
        e.mat.metalness = 0.46;
      }
    }
  }

  private applyPlayerCockpitVisibility(): void {
    for (let i = 0; i < this.playerCockpitHiddenMeshes.length; i++) {
      this.playerCockpitHiddenMeshes[i].visible = !this.inCockpitView;
    }
    for (let i = 0; i < this.exteriorLights.noseSlimeMeshes.length; i++) {
      this.exteriorLights.noseSlimeMeshes[i].visible = !this.inCockpitView;
    }
  }

  /**
   * Updates the player-only world-space clipping plane (zero heap allocations).
   */
  public updateCockpitClipPlane(): void {
    this.playerGroup.updateMatrixWorld(true);
    const localPlane = this.inCockpitView
      ? this.cockpitClipLocalPlane
      : this.cockpitOpenLocalPlane;
    this.cockpitClipPlane.copy(localPlane).applyMatrix4(this.playerGroup.matrixWorld);
  }

  public setEngineFire(active: boolean): void {
    this.engineFireActive = active;
    this.rightEngineFire.group.visible = active;
    this.afterburner.rightPlume.visible = !active;
  }

  public getRightEngineWorldPos(out: THREE.Vector3): THREE.Vector3 {
    const cfg = this.usingGlb ? GLB_NOZZLE_OFFSET : PROC_NOZZLE_OFFSET;
    this.playerFlipPivot.updateMatrixWorld(true);
    return out.set(cfg.x, cfg.y, cfg.z + 0.55).applyMatrix4(this.playerFlipPivot.matrixWorld);
  }

  /**
   * Temporarily makes afterburner, right-engine fire, Mach vapor cone, tailhook, landing beam, slime & strobe meshes
   * visible during startup renderer.compile() so first-use activation never causes a shader hitch.
   */
  public setPrewarmState(prewarm: boolean): void {
    if (prewarm) {
      this.prewarmSavedVisibility.length = 0;
      const targets: THREE.Object3D[] = [
        this.playerModelHolder,
        this.afterburner.group,
        this.rightEngineFire.group,
        this.vaporCone.group,
        this.highAoaVapor.group,
        this.tailhookPivot,
        this.exteriorLights.group,
        this.exteriorLights.landingLightGroup,
        this.playerShadowPad,
        ...this.playerCockpitHiddenMeshes,
        ...this.exteriorLights.noseSlimeMeshes,
      ];
      for (let i = 0; i < targets.length; i++) {
        const obj = targets[i];
        this.prewarmSavedVisibility.push({ obj, visible: obj.visible });
        obj.visible = true;
      }
      this.prewarmSavedSlimeVis = this.exteriorLights.slimeMaterial.visible;
      this.exteriorLights.slimeMaterial.visible = true;
      this.prewarmSavedStrobeVis.length = 0;
      for (let i = 0; i < this.exteriorLights.whiteStrobeMaterials.length; i++) {
        const m = this.exteriorLights.whiteStrobeMaterials[i];
        this.prewarmSavedStrobeVis.push(m.visible);
        m.visible = true;
      }
    } else {
      for (let i = 0; i < this.prewarmSavedVisibility.length; i++) {
        const entry = this.prewarmSavedVisibility[i];
        entry.obj.visible = entry.visible;
      }
      this.prewarmSavedVisibility.length = 0;
      this.exteriorLights.slimeMaterial.visible = this.prewarmSavedSlimeVis;
      for (let i = 0; i < this.prewarmSavedStrobeVis.length; i++) {
        this.exteriorLights.whiteStrobeMaterials[i].visible = this.prewarmSavedStrobeVis[i];
      }
      this.prewarmSavedStrobeVis.length = 0;
    }
  }

  /**
   * Animates parked deck Hornets' steady nav lights, lime-green slime formation strips,
   * and staggered red tail anti-collision beacons for atmospheric NIGHT / N-STORM / DAWN ops.
   */
  public update(elapsed: number, darkFactor: number, weather: WeatherPreset = 'NOON'): void {
    const isNight = weather === 'NIGHT' || weather === 'N-CLOUD' || weather === 'N-STORM';
    const isSlimeOn = weather === 'DAWN' || isNight;
    const navOpacity = isNight ? 0.96 : weather === 'STORM' || weather === 'DAWN' ? 0.65 : 0.16;

    for (const mat of this.parkedNavMaterials) {
      mat.opacity = navOpacity;
    }
    const slimeOpacity = isNight ? 0.88 : isSlimeOn ? 0.58 : weather === 'STORM' ? 0.25 : 0.0;
    for (const mat of this.parkedSlimeMaterials) {
      mat.opacity = slimeOpacity;
      mat.visible = slimeOpacity > 0.02;
    }

    for (const b of this.parkedBeacons) {
      const cycle = (elapsed * 0.95 + b.phase) % 1.0;
      const pulse =
        cycle < 0.08 ? 1.0 : cycle < 0.22 ? Math.exp(-(cycle - 0.08) * 18.0) : 0.04;
      const strength = pulse * (isNight ? 1.0 : 0.45 + darkFactor * 0.45);
      b.redBeaconMat.opacity = Math.min(1, 0.12 + strength * 0.88);
      b.redSpriteMat.opacity = Math.min(1, strength * (isNight ? 0.92 : 0.55));
    }
  }

  /**
   * Animates the player jet's twin afterburner plumes, right-engine fire glow, 1.8s hydraulic retractable landing gear,
   * tailhook, authentic US Navy exterior lighting (nav, strobes, slime, nose gear headlight),
   * and 3D Prandtl-Glauert Mach 1 condensation vapor cone.
   */
  public updatePlayerEffects(
    delta: number,
    elapsed: number,
    throttle: number,
    afterburner: boolean,
    hookDown: boolean,
    gearProgress: number,
    deckClearanceM: number,
    transonicFactor: number,
    weather: WeatherPreset,
    lightningFlash: number,
    vaporIntensity = 0,
    aoaDeg = 0
  ): void {
    if (!this.playerGroup.visible) {
      this.afterburner.glowLight.intensity = 0;
      this.exteriorLights.landingSpotLight.intensity = 0;
      this.highAoaVapor.group.visible = false;
      return;
    }

    // Contact shadow fades out cleanly as jet lifts off the carrier deck
    const shadowAlpha =
      deckClearanceM >= -0.5 && deckClearanceM < 8.5
        ? THREE.MathUtils.clamp(1.0 - deckClearanceM / 8.5, 0, 1)
        : 0;
    this.playerShadowPad.visible = shadowAlpha > 0.01;
    this.playerShadowMaterial.opacity = shadowAlpha;

    // Smooth hydraulic landing gear articulation on GEAR_NOSE, GEAR_MAIN_L, GEAR_MAIN_R
    this.lastGearProgress = gearProgress;
    this.applyPlayerGearPose(gearProgress);

    // Smooth tailhook articulation (+X rotation swings +Z hook tip downward)
    const targetHookAngle = hookDown ? 0.68 : 0.0;
    this.currentHookAngle += (targetHookAngle - this.currentHookAngle) * Math.min(1, delta * 7.5);
    this.tailhookPivot.rotation.x = this.currentHookAngle;
    this.tailhookPivot.visible = this.currentHookAngle > 0.02;

    // Twin afterburner plumes strictly at >= 85% throttle (right plume suppressed during right-engine fire)
    const abActive = afterburner && throttle >= 0.85;
    this.afterburner.group.visible = abActive;
    this.afterburner.rightPlume.visible = !this.engineFireActive;
    if (abActive) {
      const abNorm = THREE.MathUtils.clamp((throttle - 0.85) / 0.15, 0.15, 1.0);
      const flickerL =
        0.92 +
        Math.sin(elapsed * 58.0) * 0.06 +
        Math.sin(elapsed * 113.0 + 1.3) * 0.04;
      const flickerR =
        0.92 +
        Math.sin(elapsed * 61.0 + 0.9) * 0.06 +
        Math.sin(elapsed * 107.0 + 2.7) * 0.04;

      const baseLen = THREE.MathUtils.lerp(2.4, 5.4, abNorm);
      const baseRad = THREE.MathUtils.lerp(0.84, 1.08, abNorm);

      this.afterburner.leftPlume.scale.set(baseRad, baseRad, baseLen * flickerL);
      this.afterburner.rightPlume.scale.set(baseRad, baseRad, baseLen * flickerR);

      for (const mat of this.afterburner.plumeMaterials) {
        mat.uniforms['uTime'].value = elapsed;
        mat.uniforms['uIntensity'].value = THREE.MathUtils.lerp(0.65, 1.0, abNorm);
      }
      for (const mat of this.afterburner.coreMaterials) {
        mat.opacity = THREE.MathUtils.lerp(0.7, 0.98, abNorm);
      }
      this.afterburner.glowLight.intensity =
        THREE.MathUtils.lerp(12, 28, abNorm) *
        (this.engineFireActive ? 0.55 : 1.0) *
        (0.9 + 0.1 * Math.sin(elapsed * 49.0));
    } else {
      this.afterburner.glowLight.intensity = 0;
    }

    // Persistent damaged right-engine fire glow core (zero PointLight)
    this.rightEngineFire.group.visible = this.engineFireActive;
    if (this.engineFireActive) {
      const f1 = 0.86 + Math.sin(elapsed * 37.0) * 0.14 + Math.sin(elapsed * 83.0) * 0.08;
      const f2 = 0.82 + Math.cos(elapsed * 29.0 + 0.7) * 0.18 + Math.sin(elapsed * 67.0) * 0.09;
      this.rightEngineFire.innerCone.scale.set(0.92 + f1 * 0.14, 0.92 + f1 * 0.14, f1 * 1.18);
      this.rightEngineFire.outerCone.scale.set(0.94 + f2 * 0.2, 0.94 + f2 * 0.2, f2 * 1.28);
      for (let i = 0; i < this.rightEngineFire.fireMaterials.length; i++) {
        this.rightEngineFire.fireMaterials[i].uniforms['uTime'].value = elapsed;
      }
      this.rightEngineFire.spriteMat.opacity = 0.72 + 0.26 * Math.abs(Math.sin(elapsed * 31.0));
      const sScale = 1.9 + 0.6 * f1;
      this.rightEngineFire.coreSprite.scale.set(sScale, sScale, 1);
    }

    // Authentic US Navy Exterior Lighting (Nav, 1.1Hz Red Tail Beacons, Double-Blink White Strobes, Slime, Nose Gear Headlight)
    this.updatePlayerExteriorLights(elapsed, gearProgress, weather);

    // 3D Prandtl-Glauert Mach 1 Condensation / Vapor Cone (Mach 0.94–1.06)
    this.updateMachVaporCone(elapsed, transonicFactor, weather, lightningFlash);

    // Pooled High-AoA / High-G LEX & Wingtip Vapor Condensation Cones/Streaks (zero PointLights, zero GC)
    this.updateHighAoaVapor(elapsed, vaporIntensity, aoaDeg, weather, lightningFlash);
  }

  /**
   * Drives the separated 3D landing gear nodes (GEAR_NOSE, GEAR_MAIN_L, GEAR_MAIN_R):
   * - gearProgress = 1.0: fully down & locked
   * - 0.04..0.99: nose gear swings aft/up (rotation.x), main gear fold inward/upward (rotation.z + .x)
   * - < 0.04: hidden cleanly inside wheel wells so zero wheel geometry pokes through underside
   */
  private applyPlayerGearPose(gearProgress: number): void {
    const clamped = THREE.MathUtils.clamp(gearProgress, 0, 1);
    const visible = clamped >= 0.04;
    // Smooth ease-in-out curve for realistic hydraulic damping at locks
    const smooth = clamped * clamped * (3 - 2 * clamped);
    const retract = 1.0 - smooth;

    const { nose, mainL, mainR } = this.playerGearNodes;
    if (nose) {
      nose.visible = visible;
      if (visible) {
        // Nose gear rotates aft & upward into forward fuselage bay
        nose.rotation.set(-retract * 1.52, 0, 0);
      }
    }
    if (mainL) {
      mainL.visible = visible;
      if (visible) {
        // Port main gear folds inward (+Z) & slightly aft/up (-X) into port wheel well
        mainL.rotation.set(-retract * 0.3, 0, retract * 2.06);
      }
    }
    if (mainR) {
      mainR.visible = visible;
      if (visible) {
        // Starboard main gear folds inward (-Z) & slightly aft/up (-X) into starboard wheel well
        mainR.rotation.set(-retract * 0.3, 0, -retract * 2.06);
      }
    }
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
      this.glbTemplate = normalizedTemplate;
      this.usingGlb = true;
      this.populateWithBuilder(() => normalizedTemplate.clone(true));
      this.applySkin(this.currentSkin);
      this.registry.setStatus('fa18.glb', 'LOADED');
      this.options.onPlayerModelUpgraded?.();
      this.options.onAlliedTemplateReady?.();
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

    this.bakeAirframePositionAttribute(wrapper);
    return wrapper;
  }

  private populateWithBuilder(buildInstance: () => THREE.Object3D): void {
    this.clearCurrentJets();

    // 1. Populate controllable Hero Player F/A-18
    for (let i = 0; i < this.playerClonedMaterials.length; i++) {
      this.playerClonedMaterials[i].dispose();
    }
    this.playerClonedMaterials.length = 0;
    this.playerCockpitHiddenMeshes.length = 0;
    this.playerSkinEntries.length = 0;

    while (this.playerModelHolder.children.length > 0) {
      this.playerModelHolder.remove(this.playerModelHolder.children[0]);
    }
    const playerModel = buildInstance();

    const skipSkinName = (name: string) =>
      COCKPIT_HIDE_MAT_NAMES.has(name) ||
      name === 'Material.013' ||
      name === 'Meshpart1__0' ||
      name === 'PROCEDURAL_CANOPY';

    const trackPlayerSkin = (mat: THREE.Material) => {
      if (mat instanceof THREE.MeshStandardMaterial && !skipSkinName(mat.name)) {
        const uSkinId = this.attachLiveryShader(mat);
        this.playerSkinEntries.push({
          mat,
          uSkinId,
          origRoughness: mat.roughness,
          origMetalness: mat.metalness,
        });
      }
    };

    // Clone materials strictly for the player jet (parked deck Hornets remain unclipped & shared)
    playerModel.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;

      let hideInCockpit = obj.name === 'PROCEDURAL_CANOPY';
      if (Array.isArray(obj.material)) {
        const clonedArr = obj.material.map((m) => {
          if (COCKPIT_HIDE_MAT_NAMES.has(m.name)) {
            hideInCockpit = true;
          }
          const cloned = m.clone();
          cloned.clippingPlanes = [this.cockpitClipPlane];
          cloned.clipShadows = false;
          this.playerClonedMaterials.push(cloned);
          if (!hideInCockpit) trackPlayerSkin(cloned);
          return cloned;
        });
        obj.material = clonedArr;
      } else if (obj.material) {
        if (COCKPIT_HIDE_MAT_NAMES.has(obj.material.name)) {
          hideInCockpit = true;
        }
        const cloned = obj.material.clone();
        cloned.clippingPlanes = [this.cockpitClipPlane];
        cloned.clipShadows = false;
        this.playerClonedMaterials.push(cloned);
        if (!hideInCockpit) trackPlayerSkin(cloned);
        obj.material = cloned;
      }

      if (hideInCockpit) {
        this.playerCockpitHiddenMeshes.push(obj);
      }
    });

    this.playerModelHolder.add(playerModel);
    this.applySkin(this.currentSkin);
    this.playerGearNodes = {
      nose: playerModel.getObjectByName('GEAR_NOSE') ?? null,
      mainL: playerModel.getObjectByName('GEAR_MAIN_L') ?? null,
      mainR: playerModel.getObjectByName('GEAR_MAIN_R') ?? null,
    };

    // Mount nose gear landing/taxi light directly onto GEAR_NOSE strut so it retracts physically with [G]
    if (this.playerGearNodes.nose) {
      this.exteriorLights.landingLightGroup.position.set(0, -0.78, -0.18);
      this.playerGearNodes.nose.add(this.exteriorLights.landingLightGroup);
    } else {
      this.exteriorLights.landingLightGroup.position.set(0, 0.7, -4.14);
      this.playerFlipPivot.add(this.exteriorLights.landingLightGroup);
    }

    this.applyPlayerGearPose(this.lastGearProgress);
    this.applyPlayerCockpitVisibility();
    this.flipPivots.push(this.playerFlipPivot);
    this.positionAfterburnersForActiveModel();
    this.updateCockpitClipPlane();

    // 2. Populate parked deck Hornets (skipping the catapult hero slot)
    let parkedIdx = 0;
    for (const spot of this.placements) {
      if (spot.isCatapultHero) continue;

      const spotGroup = new THREE.Group();
      spotGroup.name = spot.id;
      spotGroup.position.set(spot.x, 0, spot.z);
      spotGroup.rotation.y = THREE.MathUtils.degToRad(spot.yawDeg);

      const flipPivot = new THREE.Group();
      const model = buildInstance();
      flipPivot.add(model);
      this.addParkedHornetLights(flipPivot, parkedIdx);
      parkedIdx += 1;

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

  private positionAfterburnersForActiveModel(): void {
    const cfg = this.usingGlb ? GLB_NOZZLE_OFFSET : PROC_NOZZLE_OFFSET;
    this.afterburner.leftPlume.position.set(-cfg.x, cfg.y, cfg.z);
    this.afterburner.rightPlume.position.set(cfg.x, cfg.y, cfg.z);
    this.rightEngineFire.group.position.set(cfg.x, cfg.y, cfg.z);
    this.afterburner.glowLight.position.set(0, cfg.y, cfg.z + 1.45);
  }

  private buildAfterburnerRig(): AfterburnerRig {
    const group = new THREE.Group();
    group.visible = false;

    const plumeMaterials: THREE.ShaderMaterial[] = [];
    const coreMaterials: THREE.MeshBasicMaterial[] = [];

    const createPlumeMesh = (): THREE.Group => {
      const nozzleGroup = new THREE.Group();

      // Glowing turbine core disc nestled directly inside the exhaust tailpipe bore
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffc875,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      coreMaterials.push(coreMat);
      const coreDisc = new THREE.Mesh(new THREE.CircleGeometry(0.27, 16), coreMat);
      coreDisc.position.z = 0.04;
      nozzleGroup.add(coreDisc);

      // Outer blue-to-orange supersonic exhaust cone with animated Mach shock diamonds
      // Cylinder starts at z = 0 (inside tailpipe) and extends to z = +1.0 (scaled in Z)
      const outerGeo = new THREE.CylinderGeometry(0.05, 0.29, 1.0, 18, 12, true);
      outerGeo.rotateX(Math.PI / 2);
      outerGeo.translate(0, 0, 0.5);

      const outerMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 1.0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vNormalView = normalize(normalMatrix * normal);
            vViewDir = normalize(-mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uIntensity;
          varying vec2 vUv;
          varying vec3 vNormalView;
          varying vec3 vViewDir;

          void main() {
            // vUv.y = 0 at nozzle exit (z=0), 1 at plume tip (z=1)
            float along = vUv.y;
            float fresnel = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 0.65);

            // Mach shock diamonds oscillating cleanly down the plume
            float diamondWave = pow(max(0.0, cos(along * 22.0 - uTime * 28.0)), 4.0);
            float diamonds = diamondWave * smoothstep(0.95, 0.08, along);

            // Blue-white ionized throat -> bright orange/amber core -> violet/blue tail
            vec3 throatBlue = vec3(0.42, 0.72, 1.0);
            vec3 hotOrange = vec3(1.0, 0.56, 0.16);
            vec3 diamondWhite = vec3(0.92, 0.96, 1.0);
            vec3 tailTip = vec3(0.95, 0.34, 0.08);

            vec3 col = mix(throatBlue, hotOrange, smoothstep(0.05, 0.42, along));
            col = mix(col, tailTip, smoothstep(0.55, 1.0, along));
            col = mix(col, diamondWhite, diamonds * 0.68);

            float fadeStart = smoothstep(0.0, 0.06, along);
            float fadeEnd = pow(max(0.0, 1.0 - along), 1.35);
            float alpha = fadeStart * fadeEnd * fresnel * (0.68 + diamonds * 0.42) * uIntensity;
            if (alpha < 0.01) discard;

            gl_FragColor = vec4(col * (1.25 + diamonds * 0.65), alpha);
          }
        `,
      });
      plumeMaterials.push(outerMat);
      const outerMesh = new THREE.Mesh(outerGeo, outerMat);
      nozzleGroup.add(outerMesh);

      // Tight inner high-energy blue-white supersonic core cone
      const innerGeo = new THREE.CylinderGeometry(0.02, 0.17, 0.68, 14, 6, true);
      innerGeo.rotateX(Math.PI / 2);
      innerGeo.translate(0, 0, 0.34);

      const innerMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: 1.0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uIntensity;
          varying vec2 vUv;
          void main() {
            float along = vUv.y;
            float pulse = 0.85 + 0.15 * sin(along * 28.0 - uTime * 36.0);
            vec3 col = mix(vec3(0.85, 0.94, 1.0), vec3(0.38, 0.68, 1.0), along);
            float alpha = smoothstep(0.0, 0.05, along) * pow(1.0 - along, 1.1) * 0.82 * pulse * uIntensity;
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(col * 1.4, alpha);
          }
        `,
      });
      plumeMaterials.push(innerMat);
      const innerMesh = new THREE.Mesh(innerGeo, innerMat);
      nozzleGroup.add(innerMesh);

      return nozzleGroup;
    };

    const leftPlume = createPlumeMesh();
    const rightPlume = createPlumeMesh();
    group.add(leftPlume);
    group.add(rightPlume);

    const glowLight = new THREE.PointLight(0xff8c3b, 0, 26, 1.8);
    group.add(glowLight);

    return {
      group,
      leftPlume,
      rightPlume,
      plumeMaterials,
      coreMaterials,
      glowLight,
    };
  }

  /**
   * Lightweight additive emissive flame core & turbulent orange-red sheath at the right tailpipe.
   * Intentionally uses ZERO THREE.PointLight instances to guarantee zero shader recompiles & steady 60 FPS.
   */
  private buildRightEngineFireRig(): RightEngineFireRig {
    const group = new THREE.Group();
    group.name = 'right-engine-fire';
    group.visible = false;

    const fireMaterials: THREE.ShaderMaterial[] = [];

    const makeFlameCone = (
      tipR: number,
      baseR: number,
      length: number,
      inner: boolean
    ): THREE.Mesh => {
      const geo = new THREE.CylinderGeometry(tipR, baseR, length, 12, 6, true);
      geo.rotateX(Math.PI / 2);
      geo.translate(0, 0, length * 0.5);

      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
          uInner: { value: inner ? 1.0 : 0.0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uInner;
          varying vec2 vUv;
          void main() {
            float along = vUv.y;
            float wave = 0.72 + 0.28 * sin(along * 18.0 - uTime * 28.0 + vUv.x * 12.56);
            float flicker = 0.8 + 0.2 * sin(along * 9.0 - uTime * 41.0);
            vec3 hotCore = vec3(1.0, 0.88, 0.42);
            vec3 midOrange = vec3(1.0, 0.42, 0.08);
            vec3 deepRed = vec3(0.75, 0.12, 0.02);
            vec3 col = mix(
              mix(midOrange, hotCore, uInner * smoothstep(0.65, 0.0, along)),
              deepRed,
              smoothstep(0.28, 1.0, along)
            );
            float fade = smoothstep(0.0, 0.08, along) * pow(max(0.0, 1.0 - along), uInner > 0.5 ? 1.25 : 1.1);
            float alpha = fade * wave * flicker * (uInner > 0.5 ? 0.92 : 0.72);
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(col * (uInner > 0.5 ? 1.35 : 1.1), alpha);
          }
        `,
      });
      fireMaterials.push(mat);
      return new THREE.Mesh(geo, mat);
    };

    const innerCone = makeFlameCone(0.06, 0.28, 1.85, true);
    const outerCone = makeFlameCone(0.14, 0.44, 3.0, false);
    group.add(outerCone);
    group.add(innerCone);

    const spriteMat = new THREE.SpriteMaterial({
      map: this.glowSpriteTexture,
      color: 0xff5a18,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coreSprite = new THREE.Sprite(spriteMat);
    coreSprite.position.set(0, 0, 0.22);
    coreSprite.scale.set(2.2, 2.2, 1);
    group.add(coreSprite);

    return {
      group,
      innerCone,
      outerCone,
      coreSprite,
      fireMaterials,
      spriteMat,
    };
  }

  private buildTailhookRig(): void {
    this.tailhookPivot.position.set(0, 1.42, 6.0);
    this.tailhookPivot.visible = false;

    const hookMat = new THREE.MeshStandardMaterial({
      color: 0x262c34,
      roughness: 0.45,
      metalness: 0.7,
    });
    const stripeMat = new THREE.MeshStandardMaterial({
      color: 0xe8edf2,
      roughness: 0.55,
      metalness: 0.2,
    });

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 2.25, 8), hookMat);
    shaft.rotation.x = Math.PI / 2;
    shaft.position.set(0, 0, 1.12);
    this.tailhookPivot.add(shaft);

    const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.35, 8), stripeMat);
    stripe.rotation.x = Math.PI / 2;
    stripe.position.set(0, 0, 1.65);
    this.tailhookPivot.add(stripe);

    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 0.28), hookMat);
    shoe.position.set(0, -0.08, 2.24);
    this.tailhookPivot.add(shoe);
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
    this.parkedNavMaterials.length = 0;
    this.parkedSlimeMaterials.length = 0;
    this.parkedBeacons.length = 0;
  }

  private createGlowSpriteTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(32, 32, 1, 32, 32, 30);
      grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
      grad.addColorStop(0.22, 'rgba(255, 255, 255, 0.85)');
      grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.28)');
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Builds authentic US Navy F/A-18E exterior lighting:
   * - Steady Wingtip Nav Lights (Port Red, Starboard Green, Aft White)
   * - Twin Vertical Tail Red Anti-Collision Beacons (~1.1 Hz crisp pulse)
   * - Dorsal & Ventral High-Intensity White Double-Blink Strobes (70ms x2 / 1.6s)
   * - Iconic Pale Lime-Green "Slime Lights" formation strips (nose, wingtips, twin tails)
   * - Retractable Nose Gear Landing / Taxi Headlight (lens + volumetric beam + SpotLight)
   */
  private buildPlayerExteriorLights(): ExteriorLightsRig {
    const group = new THREE.Group();
    group.name = 'fa18-exterior-lights';

    const navSteadyMaterials: THREE.Material[] = [];
    const redBeaconMaterials: THREE.Material[] = [];
    const whiteStrobeMaterials: THREE.Material[] = [];

    const bulbGeo = new THREE.SphereGeometry(0.075, 10, 8);
    const smallBulbGeo = new THREE.SphereGeometry(0.06, 8, 8);

    const addEmitter = (
      x: number,
      y: number,
      z: number,
      colorHex: number,
      spriteScale: number,
      bucket: THREE.Material[],
      useSmallBulb = false
    ) => {
      const bulbMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.9,
      });
      const bulb = new THREE.Mesh(useSmallBulb ? smallBulbGeo : bulbGeo, bulbMat);
      bulb.position.set(x, y, z);
      group.add(bulb);
      bucket.push(bulbMat);

      const spriteMat = new THREE.SpriteMaterial({
        map: this.glowSpriteTexture,
        color: colorHex,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.position.set(x, y, z);
      sprite.scale.set(spriteScale, spriteScale, 1);
      group.add(sprite);
      bucket.push(spriteMat);
    };

    // 1. Steady Wingtip Navigation Lights (Port Red, Starboard Green, Aft White)
    addEmitter(-6.59, 2.16, 2.25, 0xff2828, 1.35, navSteadyMaterials);
    addEmitter(6.59, 2.16, 2.25, 0x26ff62, 1.35, navSteadyMaterials);
    addEmitter(0.0, 2.42, 8.05, 0xf2f8ff, 1.15, navSteadyMaterials, true);

    // 2. Twin Vertical Tail Red Anti-Collision Beacons (~1.1 Hz)
    addEmitter(-1.76, 4.92, 6.12, 0xff1e24, 1.85, redBeaconMaterials);
    addEmitter(1.76, 4.92, 6.12, 0xff1e24, 1.85, redBeaconMaterials);

    // 3. Dorsal & Ventral High-Intensity White Double-Blink Strobes
    addEmitter(0.0, 3.42, -0.35, 0xf4fbff, 2.35, whiteStrobeMaterials);
    addEmitter(0.0, 1.12, -0.6, 0xf4fbff, 2.15, whiteStrobeMaterials);

    // 4. Iconic US Navy F/A-18 Pale Lime-Green "Slime Lights" (Formation Strips)
    const slimeMaterial = new THREE.MeshBasicMaterial({
      color: 0x7bff9c,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    const noseSlimeGeo = new THREE.BoxGeometry(0.025, 0.068, 1.12);
    const wingSlimeGeo = new THREE.BoxGeometry(0.065, 0.032, 0.88);
    const tailSlimeGeo = new THREE.BoxGeometry(0.025, 0.095, 0.86);

    const noseSlimeMeshes: THREE.Object3D[] = [];
    for (const side of [-1, 1] as const) {
      const noseStrip = new THREE.Mesh(noseSlimeGeo, slimeMaterial);
      noseStrip.position.set(side * 0.54, 1.98, -6.15);
      group.add(noseStrip);
      noseSlimeMeshes.push(noseStrip);

      const wingStrip = new THREE.Mesh(wingSlimeGeo, slimeMaterial);
      wingStrip.position.set(side * 6.48, 2.26, 2.65);
      group.add(wingStrip);

      const tailStrip = new THREE.Mesh(tailSlimeGeo, slimeMaterial);
      tailStrip.position.set(side * 1.54, 3.85, 5.85);
      tailStrip.rotation.z = side * -0.34;
      group.add(tailStrip);
    }

    // 5. Retractable Nose Gear Landing / Taxi Light (mounted onto GEAR_NOSE in populateWithBuilder)
    const landingLightGroup = new THREE.Group();
    landingLightGroup.name = 'fa18-nose-landing-light';

    const landingLensMat = new THREE.MeshBasicMaterial({
      color: 0xfff5dc,
      transparent: true,
      opacity: 0.95,
    });
    const lensMesh = new THREE.Mesh(new THREE.CircleGeometry(0.11, 12), landingLensMat);
    lensMesh.rotation.y = Math.PI; // Face forward (-Z)
    landingLightGroup.add(lensMesh);

    const lensCorona = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowSpriteTexture,
        color: 0xfff0cc,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    lensCorona.position.set(0, 0, -0.05);
    lensCorona.scale.set(1.15, 1.15, 1);
    landingLightGroup.add(lensCorona);

    // Subtle volumetric forward headlight cone extending toward -Z and grazing the deck
    const beamGeo = new THREE.ConeGeometry(3.4, 24.0, 18, 1, true);
    beamGeo.translate(0, -12.0, 0); // Apex at (0,0,0), wide base at (0,-24,0)
    beamGeo.rotateX(Math.PI / 2); // Wide base now at (0,0,-24) forward!

    const landingBeamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(0xfff1cf) },
        uOpacity: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          // vUv.y = 1.0 at apex, 0.0 at far end of cone
          float distFade = pow(vUv.y, 1.65) * smoothstep(1.0, 0.93, vUv.y);
          float edgeSoft = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.35);
          float alpha = distFade * edgeSoft * uOpacity;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
    const beamMesh = new THREE.Mesh(beamGeo, landingBeamMat);
    beamMesh.rotation.x = -0.1; // Slight downward aim onto carrier flight deck
    beamMesh.renderOrder = 12;
    landingLightGroup.add(beamMesh);

    // Single lightweight SpotLight illuminating carrier deck directly ahead when gear down at night
    // (parented to playerFlipPivot in constructor so it illuminates the deck in [1] COCKPIT as well)
    const landingSpotTarget = new THREE.Object3D();
    landingSpotTarget.position.set(0, -1.65, -28.0);

    const landingSpotLight = new THREE.SpotLight(0xfff2d2, 0, 98, Math.PI / 5.2, 0.65, 1.35);
    landingSpotLight.position.set(0, 0.72, -4.25);
    landingSpotLight.target = landingSpotTarget;
    landingSpotLight.castShadow = false;

    return {
      group,
      navSteadyMaterials,
      redBeaconMaterials,
      whiteStrobeMaterials,
      slimeMaterial,
      noseSlimeMeshes,
      landingLightGroup,
      landingLensMat,
      landingBeamMat,
      landingSpotLight,
      landingSpotTarget,
    };
  }

  private updatePlayerExteriorLights(
    elapsed: number,
    gearProgress: number,
    weather: WeatherPreset
  ): void {
    const isNight = weather === 'NIGHT' || weather === 'N-CLOUD' || weather === 'N-STORM';
    const isLowLight = isNight || weather === 'DAWN' || weather === 'STORM';
    const nightBoost = isNight ? 1.0 : weather === 'DAWN' || weather === 'STORM' ? 0.78 : 0.34;

    // 1. Steady Wingtip Navigation Lights (Port Red, Starboard Green, Aft White)
    for (const mat of this.exteriorLights.navSteadyMaterials) {
      mat.opacity = nightBoost;
    }

    // 2. Twin Vertical Tail Red Anti-Collision Beacons (~1.1 Hz realistic sharp flash + decay)
    const beaconCycle = (elapsed * 1.1) % 1.0;
    const beaconPulse =
      beaconCycle < 0.08
        ? 1.0
        : beaconCycle < 0.24
          ? Math.exp(-(beaconCycle - 0.08) * 18.0)
          : 0.04;
    const beaconAlpha = THREE.MathUtils.clamp(beaconPulse * (isLowLight ? 1.0 : 0.65), 0.03, 1.0);
    for (const mat of this.exteriorLights.redBeaconMaterials) {
      mat.opacity = beaconAlpha;
    }

    // 3. Dorsal/Ventral White Double-Blink Anti-Collision Strobes (two 70ms flashes every 1.6s)
    const strobeT = elapsed % 1.6;
    let strobePulse = 0.0;
    if (strobeT < 0.07) {
      strobePulse = 1.0;
    } else if (strobeT < 0.13) {
      strobePulse = Math.exp(-(strobeT - 0.07) * 32.0);
    } else if (strobeT >= 0.16 && strobeT < 0.23) {
      strobePulse = 1.0;
    } else if (strobeT >= 0.23 && strobeT < 0.3) {
      strobePulse = Math.exp(-(strobeT - 0.23) * 28.0);
    }
    const strobeAlpha = THREE.MathUtils.clamp(strobePulse * (isLowLight ? 1.0 : 0.72), 0.0, 1.0);
    for (const mat of this.exteriorLights.whiteStrobeMaterials) {
      mat.opacity = strobeAlpha;
      mat.visible = strobeAlpha > 0.01;
    }

    // 4. Lime-Green "Slime Lights" formation strips (ON in DAWN, NIGHT, N-CLOUD, N-STORM)
    const slimeAlpha =
      weather === 'N-STORM' || weather === 'N-CLOUD'
        ? 0.98
        : weather === 'NIGHT'
          ? 0.92
          : weather === 'DAWN'
            ? 0.62
            : weather === 'STORM'
              ? 0.26
              : 0.0;
    this.exteriorLights.slimeMaterial.opacity = slimeAlpha;
    this.exteriorLights.slimeMaterial.visible = slimeAlpha > 0.01;

    // 5. Nose Gear Landing / Taxi Light (ON when gear locked down > 0.85; OFF cleanly when retracting)
    const gearLockedDown = gearProgress > 0.85;
    const gearRamp = gearLockedDown ? THREE.MathUtils.clamp((gearProgress - 0.85) / 0.12, 0, 1) : 0;
    const showLandingLight = gearLockedDown && (isLowLight || weather === 'GOLDEN');

    this.exteriorLights.landingLightGroup.visible = !this.inCockpitView && showLandingLight;
    if (showLandingLight) {
      const spotStrength =
        weather === 'N-STORM' || weather === 'N-CLOUD'
          ? 68
          : weather === 'NIGHT'
            ? 56
            : weather === 'DAWN'
              ? 34
              : weather === 'STORM'
                ? 24
                : 0;
      const beamAlpha =
        weather === 'N-STORM' || weather === 'N-CLOUD'
          ? 0.26
          : weather === 'NIGHT'
            ? 0.2
            : weather === 'DAWN'
              ? 0.13
              : weather === 'STORM'
                ? 0.12
                : 0.04;
      this.exteriorLights.landingSpotLight.intensity = spotStrength * gearRamp;
      this.exteriorLights.landingBeamMat.uniforms['uOpacity'].value = beamAlpha * gearRamp;
      this.exteriorLights.landingLensMat.opacity = 0.95 * gearRamp;
    } else {
      this.exteriorLights.landingSpotLight.intensity = 0;
      this.exteriorLights.landingBeamMat.uniforms['uOpacity'].value = 0;
    }
  }

  /**
   * Attaches ultra-lightweight steady nav lights, slime strips, and staggered red tail beacons
   * to each parked deck Hornet (zero dynamic Three.js lights so 60 FPS stays locked).
   */
  private addParkedHornetLights(parent: THREE.Group, spotIndex: number): void {
    const bulbGeo = new THREE.SphereGeometry(0.06, 6, 6);

    const addSteady = (x: number, y: number, z: number, colorHex: number, scale: number) => {
      const sMat = new THREE.SpriteMaterial({
        map: this.glowSpriteTexture,
        color: colorHex,
        transparent: true,
        opacity: 0.2,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(sMat);
      sprite.position.set(x, y, z);
      sprite.scale.set(scale, scale, 1);
      parent.add(sprite);
      this.parkedNavMaterials.push(sMat);
    };

    // Wingtip Red / Green + Aft White
    addSteady(-6.59, 2.16, 2.25, 0xff2828, 1.05);
    addSteady(6.59, 2.16, 2.25, 0x26ff62, 1.05);
    addSteady(0.0, 2.42, 8.05, 0xeef6ff, 0.85);

    // Subtle lime-green slime formation strips on nose sides
    const slimeMat = new THREE.MeshBasicMaterial({
      color: 0x7bff9c,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    const noseStripGeo = new THREE.BoxGeometry(0.025, 0.064, 1.05);
    for (const side of [-1, 1] as const) {
      const strip = new THREE.Mesh(noseStripGeo, slimeMat);
      strip.position.set(side * 0.54, 1.98, -6.15);
      parent.add(strip);
    }
    this.parkedSlimeMaterials.push(slimeMat);

    // Staggered red anti-collision tail beacon on port vertical fin
    const redBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xff2228,
      transparent: true,
      opacity: 0.2,
    });
    const redSpriteMat = new THREE.SpriteMaterial({
      map: this.glowSpriteTexture,
      color: 0xff2228,
      transparent: true,
      opacity: 0.2,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const bulb = new THREE.Mesh(bulbGeo, redBeaconMat);
    bulb.position.set(-1.76, 4.92, 6.12);
    parent.add(bulb);
    const halo = new THREE.Sprite(redSpriteMat);
    halo.position.set(-1.76, 4.92, 6.12);
    halo.scale.set(1.35, 1.35, 1);
    parent.add(halo);

    this.parkedBeacons.push({
      phase: (spotIndex * 0.23) % 1.0,
      redBeaconMat,
      redSpriteMat,
    });
  }

  /**
   * Builds the procedural 3D Prandtl-Glauert condensation / vapor cone around the
   * F/A-18E's mid-aft fuselage & wing root (feathered swirling vapor cloud + wing-root Mach disc).
   */
  private buildMachVaporCone(): VaporConeRig {
    const group = new THREE.Group();
    group.name = 'fa18-mach-vapor-cone';
    group.position.set(0, 2.08, 1.35);
    group.visible = false;

    const vaporVertexShader = /* glsl */ `
      uniform float uTime;
      uniform float uFactor;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      void main() {
        vUv = uv;
        // Subtle supersonic aerodynamic flutter rippling along the condensation skirt
        vec3 pos = position;
        float skirt = 1.0 - uv.y;
        float ripple = sin(uv.x * 31.4159 + uTime * 22.0) * 0.08 + cos(uv.y * 14.0 - uTime * 30.0) * 0.06;
        pos.xy *= 1.0 + ripple * skirt * uFactor;

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `;

    const vaporFragmentShader = /* glsl */ `
      uniform float uTime;
      uniform float uFactor;
      uniform vec3 uColor;
      uniform float uDensity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.55;
        for (int i = 0; i < 3; i++) {
          v += amp * noise2(p);
          p *= 2.08;
          amp *= 0.5;
        }
        return v;
      }

      void main() {
        // vUv.y = 1.0 at forward apex (-Z), 0.0 at wide aft feathered skirt (+Z)
        // Seamless wrap around circumference using sin/cos of angle
        float ang = vUv.x * 6.2831853;
        vec2 flowUv1 = vec2(cos(ang) * 1.8 + sin(ang) * 0.9, vUv.y * 4.2 + uTime * 5.8);
        vec2 flowUv2 = vec2(sin(ang) * 2.4 - cos(ang) * 1.1, vUv.y * 6.5 + uTime * 8.4);
        float cloud = fbm(flowUv1) * 0.62 + fbm(flowUv2) * 0.38;

        // Soft feathered leading nose edge & wide wispy trailing skirt
        float leadFade = smoothstep(1.0, 0.72, vUv.y);
        float trailFade = smoothstep(0.0, 0.38 + cloud * 0.16, vUv.y);

        // Soft silhouette Fresnel so the cone looks volumetric rather than a hard geometric shell
        float ndotv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
        float softSilhouette = smoothstep(0.06, 0.48, ndotv);

        float vapor = leadFade * trailFade * softSilhouette * smoothstep(0.24, 0.82, cloud + 0.18);
        float alpha = clamp(vapor * uFactor * uDensity, 0.0, 0.82);
        if (alpha < 0.006) discard;

        // Slight cool blue scattering at thinner trailing edges, pure bright white at shock core
        vec3 col = mix(uColor * vec3(0.86, 0.93, 1.04), uColor * 1.12, smoothstep(0.35, 0.85, vapor));
        gl_FragColor = vec4(col, alpha);
      }
    `;

    // 1. Primary Prandtl-Glauert Vapor Cone (narrow apex at -Z, feathered skirt at +Z)
    const coneGeo = new THREE.CylinderGeometry(0.7, 5.75, 5.2, 36, 12, true);
    coneGeo.rotateX(-Math.PI / 2);

    const coneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uFactor: { value: 0 },
        uColor: { value: new THREE.Color(0xf2f7ff) },
        uDensity: { value: 0.72 },
      },
      vertexShader: vaporVertexShader,
      fragmentShader: vaporFragmentShader,
    });
    const coneMesh = new THREE.Mesh(coneGeo, coneMat);
    coneMesh.renderOrder = 14;
    group.add(coneMesh);

    // 2. Iconic F/A-18 Wing-Root Mach Shock Disc Collar
    const discGeo = new THREE.CylinderGeometry(1.75, 5.3, 1.45, 36, 6, true);
    discGeo.rotateX(-Math.PI / 2);

    const discMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uFactor: { value: 0 },
        uColor: { value: new THREE.Color(0xf5f9ff) },
        uDensity: { value: 0.84 },
      },
      vertexShader: vaporVertexShader,
      fragmentShader: vaporFragmentShader,
    });
    const discMesh = new THREE.Mesh(discGeo, discMat);
    discMesh.position.z = 0.2;
    discMesh.renderOrder = 15;
    group.add(discMesh);

    return { group, coneMat, discMat };
  }

  private updateMachVaporCone(
    elapsed: number,
    transonicFactor: number,
    weather: WeatherPreset,
    lightningFlash: number
  ): void {
    const active = transonicFactor > 0.01;
    this.vaporCone.group.visible = active;
    if (!active) return;

    // Breathing dynamic transonic shock condensation pulse
    const pulse = 0.92 + 0.08 * Math.sin(elapsed * 29.0);
    const factor = THREE.MathUtils.clamp(transonicFactor * pulse, 0, 1);

    // Subtle expansion of vapor cone as shockwave peaks right at Mach 0.99–1.01
    const radScale = 0.82 + factor * 0.26;
    const lenScale = 0.78 + factor * 0.34;
    this.vaporCone.group.scale.set(radScale, radScale, lenScale);

    // React cleanly to day / golden / dawn / storm / night lighting + lightning flashes
    const tint = this.vaporCone.coneMat.uniforms['uColor'].value as THREE.Color;
    if (weather === 'NOON') {
      tint.setHex(0xf4f9ff);
    } else if (weather === 'GOLDEN') {
      tint.setHex(0xffe0c4);
    } else if (weather === 'DAWN') {
      tint.setHex(0xdec7c4);
    } else if (weather === 'STORM') {
      tint.setHex(0xb2c4da);
    } else if (weather === 'NIGHT') {
      tint.setHex(0x698db8);
    } else {
      // N-STORM: dark moody silver-blue flaring ice-white during lightning strikes
      tint.setHex(0x405875);
    }

    if (lightningFlash > 0.02) {
      tint.lerp(LIGHTNING_VAPOR_TINT, Math.min(0.92, lightningFlash * 0.85));
    }

    (this.vaporCone.discMat.uniforms['uColor'].value as THREE.Color).copy(tint);
    this.vaporCone.coneMat.uniforms['uTime'].value = elapsed;
    this.vaporCone.coneMat.uniforms['uFactor'].value = factor;
    this.vaporCone.discMat.uniforms['uTime'].value = elapsed * 1.25;
    this.vaporCone.discMat.uniforms['uFactor'].value = Math.pow(factor, 1.15);
  }

  /**
   * Builds pooled F/A-18E High-AoA / High-G Leading-Edge Extension (LEX) vortex sheets
   * and wingtip condensation ribbons. Zero PointLights, zero per-frame allocations,
   * strictly excluded from the 256px Water.js reflection pass.
   */
  private buildHighAoaVaporRig(): HighAoaVaporRig {
    const group = new THREE.Group();
    group.name = 'fa18-high-aoa-vapor';
    group.visible = false;

    const vert = /* glsl */ `
      uniform float uTime;
      uniform float uFactor;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      void main() {
        vUv = uv;
        vec3 pos = position;
        float trail = 1.0 - uv.y;
        // Subtle vortex corkscrew ripple toward trailing edge
        float wave = sin(uv.y * 18.0 + uTime * 24.0 + uv.x * 6.28318) * 0.06 * trail * uFactor;
        pos.xy += wave;
        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `;

    const frag = /* glsl */ `
      uniform float uTime;
      uniform float uFactor;
      uniform vec3 uColor;
      uniform float uDensity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        float ang = vUv.x * 6.2831853;
        vec2 uv1 = vec2(cos(ang) * 1.6, vUv.y * 4.5 + uTime * 8.5);
        vec2 uv2 = vec2(sin(ang) * 2.2, vUv.y * 7.5 + uTime * 12.2);
        float wisp = noise2(uv1) * 0.6 + noise2(uv2) * 0.4;

        float leadFade = smoothstep(1.0, 0.80, vUv.y);
        float tailFade = smoothstep(0.0, 0.52, vUv.y);
        float ndotv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
        float fresnelSoft = smoothstep(0.05, 0.55, ndotv);

        float alpha = leadFade * tailFade * fresnelSoft * smoothstep(0.22, 0.85, wisp + 0.14) * uFactor * uDensity;
        if (alpha < 0.006) discard;
        gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 0.58));
      }
    `;

    const lexMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uFactor: { value: 0 },
        uColor: { value: new THREE.Color(0xf2f7ff) },
        uDensity: { value: 0.42 },
      },
      vertexShader: vert,
      fragmentShader: frag,
    });

    const tipMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uFactor: { value: 0 },
        uColor: { value: new THREE.Color(0xf4f9ff) },
        uDensity: { value: 0.48 },
      },
      vertexShader: vert,
      fragmentShader: frag,
    });

    // Translate open cylinders so apex (top cap) sits at local z = 0 and widens along +Z (aft)
    const lexGeo = new THREE.CylinderGeometry(0.14, 1.38, 9.2, 16, 6, true);
    lexGeo.rotateX(-Math.PI / 2);
    lexGeo.translate(0, 0, 4.6);

    const lexLeft = new THREE.Mesh(lexGeo, lexMat);
    lexLeft.position.set(-1.48, 2.42, -3.2);
    lexLeft.renderOrder = 14;
    group.add(lexLeft);

    const lexRight = new THREE.Mesh(lexGeo, lexMat);
    lexRight.position.set(1.48, 2.42, -3.2);
    lexRight.renderOrder = 14;
    group.add(lexRight);

    const tipGeo = new THREE.CylinderGeometry(0.045, 0.30, 11.5, 10, 5, true);
    tipGeo.rotateX(-Math.PI / 2);
    tipGeo.translate(0, 0, 5.75);

    const tipLeft = new THREE.Mesh(tipGeo, tipMat);
    tipLeft.position.set(-6.64, 2.18, 2.85);
    tipLeft.renderOrder = 14;
    group.add(tipLeft);

    const tipRight = new THREE.Mesh(tipGeo, tipMat);
    tipRight.position.set(6.64, 2.18, 2.85);
    tipRight.renderOrder = 14;
    group.add(tipRight);

    return { group, lexMat, tipMat, lexLeft, lexRight, tipLeft, tipRight };
  }

  private updateHighAoaVapor(
    elapsed: number,
    vaporIntensity: number,
    aoaDeg: number,
    weather: WeatherPreset,
    lightningFlash: number
  ): void {
    const active = vaporIntensity > 0.01;
    this.highAoaVapor.group.visible = active;
    if (!active) return;

    const factor = THREE.MathUtils.clamp(vaporIntensity, 0, 1);
    const tint = this.highAoaVapor.lexMat.uniforms['uColor'].value as THREE.Color;
    if (weather === 'NOON') {
      tint.setHex(0xf4f9ff);
    } else if (weather === 'GOLDEN') {
      tint.setHex(0xffe0c4);
    } else if (weather === 'DAWN') {
      tint.setHex(0xdec7c4);
    } else if (weather === 'STORM') {
      tint.setHex(0xb2c4da);
    } else if (weather === 'NIGHT') {
      tint.setHex(0x698db8);
    } else {
      tint.setHex(0x405875);
    }
    if (lightningFlash > 0.02) {
      tint.lerp(LIGHTNING_VAPOR_TINT, Math.min(0.92, lightningFlash * 0.85));
    }
    (this.highAoaVapor.tipMat.uniforms['uColor'].value as THREE.Color).copy(tint);

    this.highAoaVapor.lexMat.uniforms['uTime'].value = elapsed;
    this.highAoaVapor.lexMat.uniforms['uFactor'].value = factor;
    this.highAoaVapor.tipMat.uniforms['uTime'].value = elapsed * 1.18;
    this.highAoaVapor.tipMat.uniforms['uFactor'].value = Math.min(1, factor * 1.05);

    const lenScale = 0.65 + factor * 0.55;
    const radScale = 0.78 + factor * 0.34;
    const pitchTrail = THREE.MathUtils.clamp(-aoaDeg * 0.0085, -0.22, 0.08);

    this.highAoaVapor.lexLeft.scale.set(radScale, radScale, lenScale);
    this.highAoaVapor.lexRight.scale.set(radScale, radScale, lenScale);
    this.highAoaVapor.lexLeft.rotation.set(pitchTrail, 0.07, 0);
    this.highAoaVapor.lexRight.rotation.set(pitchTrail, -0.07, 0);

    const tipLen = 0.62 + factor * 0.65;
    this.highAoaVapor.tipLeft.scale.set(1, 1, tipLen);
    this.highAoaVapor.tipRight.scale.set(1, 1, tipLen);
    this.highAoaVapor.tipLeft.rotation.set(pitchTrail * 0.7, 0.015, 0);
    this.highAoaVapor.tipRight.rotation.set(pitchTrail * 0.7, -0.015, 0);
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
    canopy.name = 'PROCEDURAL_CANOPY';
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

    // Tricycle landing gear grouped under GEAR_NOSE, GEAR_MAIN_L, GEAR_MAIN_R hinges
    const gearNose = new THREE.Group();
    gearNose.name = 'GEAR_NOSE';
    gearNose.position.set(0, bellyY, -5.65);

    const noseStrut = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, bellyY - wheelRadiusNose, 8),
      strutMat
    );
    noseStrut.position.set(0, -(bellyY - wheelRadiusNose) * 0.5, 0);
    gearNose.add(noseStrut);

    for (const offset of [-0.18, 0.18]) {
      const noseTire = new THREE.Mesh(
        new THREE.CylinderGeometry(wheelRadiusNose, wheelRadiusNose, 0.16, 14),
        tireMat
      );
      noseTire.rotation.z = Math.PI / 2;
      noseTire.position.set(offset, wheelRadiusNose - bellyY, 0);
      noseTire.castShadow = true;
      gearNose.add(noseTire);
    }
    jet.add(gearNose);

    for (const side of [-1, 1] as const) {
      const mainGear = new THREE.Group();
      mainGear.name = side < 0 ? 'GEAR_MAIN_L' : 'GEAR_MAIN_R';
      mainGear.position.set(side * 1.1, bellyY, 1.85);

      const mainStrut = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.09, bellyY - wheelRadiusMain + 0.2, 8),
        strutMat
      );
      mainStrut.position.set(side * 0.62, -(bellyY - wheelRadiusMain) * 0.5, 0);
      mainStrut.rotation.z = side * 0.14;
      mainGear.add(mainStrut);

      const mainTire = new THREE.Mesh(
        new THREE.CylinderGeometry(wheelRadiusMain, wheelRadiusMain, 0.28, 16),
        tireMat
      );
      mainTire.rotation.z = Math.PI / 2;
      mainTire.position.set(side * 0.75, wheelRadiusMain - bellyY, 0);
      mainTire.castShadow = true;
      mainGear.add(mainTire);
      jet.add(mainGear);
    }

    this.bakeAirframePositionAttribute(jet);
    return jet;
  }
}
