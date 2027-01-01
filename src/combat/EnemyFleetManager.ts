import * as THREE from 'three';
import type { FlightPhase, RadarShipBlip, ShipClass, ShipDamageWeapon } from '../types';

export interface HarpoonTrackRef {
  readonly slotIndex: number;
  readonly active: boolean;
  readonly friendly: boolean;
  readonly kind: 'AIM-9X' | 'AIM-120' | 'HARPOON' | 'ENEMY' | 'SAM' | 'ALLIED_SAM';
  readonly pos: THREE.Vector3;
  readonly vel: THREE.Vector3;
  readonly dir: THREE.Vector3;
  readonly targetShipId: number | null;
}

export interface EnemyFleetCallbacks {
  onLaunchSam: (
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3,
    kind: 'LR_SAM' | 'MR_SAM'
  ) => void;
  onFireCiwsTracer: (
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    atPlayer: boolean
  ) => void;
  onHarpoonIntercepted: (slotIndex: number, pos: THREE.Vector3) => void;
  onShipDamaged: (hitPos: THREE.Vector3, isMajor: boolean) => void;
  onShipSunk: (
    pos: THREE.Vector3,
    shipName: string,
    shipClass: ShipClass,
    weaponKind: ShipDamageWeapon
  ) => void;
  onShipSecondaryBlast: (pos: THREE.Vector3) => void;
  onEmitSmoke: (
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    dark: boolean,
    sizeStart?: number,
    sizeEnd?: number,
    life?: number
  ) => void;
  onCarrierLaunchBandits?: (
    origin: THREE.Vector3,
    forwardDir: THREE.Vector3,
    count: number
  ) => void;
  onConvoyRespawned?: () => void;
}

export interface ShipEntity {
  id: number;
  shipClass: ShipClass;
  code: 'CV' | 'DDG' | 'FFG' | 'CRG';
  name: string;
  priority: 1 | 2 | 3;
  threatTag: string;
  active: boolean;
  sinking: boolean;
  crippled: boolean;
  hp: number;
  maxHp: number;
  halfLength: number;
  halfBeam: number;
  hitHeight: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  headingRad: number;
  formForwardM: number;
  formRightM: number;
  phaseSeed: number;
  // DDG / FFG / CV SAM launcher
  hasSam: boolean;
  samMaxRangeM: number;
  samCooldownMin: number;
  samCooldownMax: number;
  samLockDuration: number;
  samLocking: boolean;
  samLockTimer: number;
  samCooldown: number;
  vlsLocalOffset: THREE.Vector3;
  // Phalanx CIWS point-defense
  hasCiws: boolean;
  baseInterceptChance: number;
  ciwsLocalOffset: THREE.Vector3;
  ciwsTurretPivot: THREE.Group | null;
  ciwsTargetType: 'NONE' | 'HARPOON' | 'PLAYER';
  ciwsTargetMissileIdx: number;
  ciwsTrackTime: number;
  ciwsReacquireTimer: number;
  ciwsInterceptRolled: boolean;
  ciwsWillIntercept: boolean;
  ciwsInterceptRangeM: number;
  ciwsFireAccum: number;
  ciwsBurstTimer: number;
  ciwsBurstCooldown: number;
  ciwsFiring: boolean;
  // Hostile CV dynamic bandit spawner
  carrierSpawnTimer: number;
  // Damage & sinking
  smokeAccum: number;
  sinkTimer: number;
  sinkDuration: number;
  sinkRollTargetRad: number;
  sinkPitchTargetRad: number;
  secondaryBlastStage: number;
  // Scene nodes
  root: THREE.Group;
  radarMesh: THREE.Mesh | null;
  wakeMesh: THREE.Mesh;
  wakeMat: THREE.ShaderMaterial;
  fireGroup: THREE.Group;
  fireMat: THREE.ShaderMaterial;
  fireLocalOffset: THREE.Vector3;
}

const MAX_SHIPS = 5;
const CV_SPAWN_MAX_RANGE_M = 24000;
const CV_SAM_MAX_RANGE_M = 12000;
const CONVOY_ORBIT_RADIUS = 18200; // Stays inside 16–21 km (~8.5–11.5 NM) band around CVN-76
const CONVOY_RESPAWN_DELAY_S = 25.0;
const MIN_PLAYER_SPAWN_CLEARANCE_M = 14000;
const CONVOY_SPEED_MPS = 8.23; // ~16 kts
const CONVOY_START_BEARING_RAD = THREE.MathUtils.degToRad(15); // ~015° NNE of CVN-76
const CIWS_HARPOON_RANGE_M = 1600;
const CIWS_PLAYER_RANGE_M = 2400;
const CIWS_REACQUIRE_DELAY_S = 0.85;
const CIWS_MUZZLE_VEL = 1150;
const DDG_SAM_MAX_RANGE_M = 19000;
const FFG_SAM_MAX_RANGE_M = 11000;
const FLEET_SAM_STAGGER_S = 8.0;
const MAX_ACTIVE_NAVAL_SAMS = 2;
const SAM_MIN_ALT_M = 40;
const GRAVITY = 9.81;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

interface ColoredGeoPart {
  geo: THREE.BufferGeometry;
  color: number;
}

/**
 * Pure-JS vertex-colored geometry merger (zero WASM, zero external util imports).
 * Converts all parts to non-indexed, ensures normals, applies solid per-vertex RGB,
 * and disposes temporary source geometries.
 */
function mergeColoredGeometries(parts: ColoredGeoPart[]): THREE.BufferGeometry {
  const prepared: Array<{ geo: THREE.BufferGeometry; r: number; g: number; b: number }> = [];
  let totalVerts = 0;
  const tmpColor = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geo;
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.attributes['normal']) {
      g.computeVertexNormals();
    }
    const pos = g.attributes['position'];
    if (pos) {
      totalVerts += pos.count;
      tmpColor.setHex(parts[i].color);
      prepared.push({ geo: g, r: tmpColor.r, g: tmpColor.g, b: tmpColor.b });
    }
    if (g !== src) {
      src.dispose();
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    const g = item.geo;
    const pos = g.attributes['position'] as THREE.BufferAttribute;
    const norm = g.attributes['normal'] as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, offset);
    normals.set(norm.array as Float32Array, offset);
    const vertCount = pos.count;
    for (let v = 0; v < vertCount; v++) {
      const ci = offset + v * 3;
      colors[ci + 0] = item.r;
      colors[ci + 1] = item.g;
      colors[ci + 2] = item.b;
    }
    offset += vertCount * 3;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Pure-JS, 100% WASM-free, zero-PointLight, zero-GC Enemy Naval Flotilla Manager (Phase 4).
 * - 1x Guided-Missile Destroyer (DDG, 155m, 200 HP, SAMs + Phalanx CIWS)
 * - 1x Escort Frigate (FFG, 115m, 120 HP, Phalanx CIWS)
 * - 2x Cargo / Supply Freighters (140m, 100 HP each, colored container stacks, unarmed)
 *
 * `group` holds ship hulls, masts, CIWS turrets & nav lights (reflected cleanly in ocean).
 * `vfxGroup` holds scrolling wake trails & deck fire glow quads (excluded from 256px Water reflections).
 */
export class EnemyFleetManager {
  public readonly group = new THREE.Group();
  public readonly vfxGroup = new THREE.Group();

  private readonly callbacks: EnemyFleetCallbacks;
  private readonly ships: ShipEntity[] = [];
  private readonly blips: RadarShipBlip[] = [];

  // Shared materials
  private readonly hullMat: THREE.MeshStandardMaterial;
  private readonly ciwsDomeMat: THREE.MeshStandardMaterial;
  private readonly thermalHotMat: THREE.MeshStandardMaterial;
  private readonly fireGeo: THREE.BufferGeometry;

  // Single pooled nav-light THREE.Points for all 4 ships (1 draw call)
  private readonly navPositions: Float32Array;
  private readonly navColors: Float32Array;
  private readonly navAlphas: Float32Array;
  private readonly navSizes: Float32Array;
  private readonly navGeo: THREE.BufferGeometry;
  private readonly navPoints: THREE.Points;

  // Fleet state (default OFF in Free Flight; toggled via [N] or UI button)
  private fleetEnabled = false;
  private autoRespawnConvoy = true;
  private samCadenceScale = 1.0;
  private convoyOrbitRadius = CONVOY_ORBIT_RADIUS;
  private convoyAngleRad = -Math.PI * 0.5 + CONVOY_START_BEARING_RAD;
  private aliveCount = 0;
  private shipsSunkCount = 0;
  private convoyRespawnTimer = 0;
  private playerLaunchGraceTimer = 0;
  private fleetSamStaggerTimer = 0;
  private rwrLockedByShip = false;
  private ciwsActive = false;
  private ciwsNearestDistM = 99999;

  // Scratch math objects (zero per-frame heap allocations)
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpWorldOff = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private prewarmSavedShipVis: boolean[] = [];
  private prewarmSavedWakeVis: boolean[] = [];
  private prewarmSavedFireVis: boolean[] = [];

  constructor(callbacks: EnemyFleetCallbacks) {
    this.callbacks = callbacks;
    this.group.name = 'enemy-naval-fleet';
    this.vfxGroup.name = 'enemy-naval-fleet-vfx';

    this.hullMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.34,
    });
    this.ciwsDomeMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.3,
    });
    this.thermalHotMat = new THREE.MeshStandardMaterial({
      color: 0x262c33,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.65,
      metalness: 0.25,
    });
    this.fireGeo = new THREE.PlaneGeometry(14, 18);

    // Pre-allocate hostile fleet pool (0: DDG, 1: FFG, 2-3: CARGO, 4: CV Ski-Jump Carrier)
    this.ships.push(this.createShipEntity(0, 'DDG', 'DDG', 'DESTROYER', 200, 82.5, 10.6, 26.5, 520, -180, true, 0.6));
    this.ships.push(this.createShipEntity(1, 'FFG', 'FFG', 'FRIGATE', 120, 55.0, 7.4, 19.5, -460, 420, true, 0.4));
    this.ships.push(this.createShipEntity(2, 'CARGO', 'CRG', 'CARGO FREIGHTER', 100, 72.5, 12.2, 23.0, 80, -420, false, 0.0));
    this.ships.push(this.createShipEntity(3, 'CARGO', 'CRG', 'SUPPLY FREIGHTER', 100, 72.5, 12.2, 23.0, -220, 110, false, 0.0));
    this.ships.push(this.createShipEntity(4, 'CV', 'CV', 'HOSTILE CARRIER', 550, 130.0, 29.0, 34.0, 0, 0, true, 0.72));

    for (let i = 0; i < MAX_SHIPS; i++) {
      const sh = this.ships[i];
      this.blips.push({
        id: sh.id,
        active: false,
        sinking: false,
        shipClass: sh.shipClass,
        code: sh.code,
        name: sh.name,
        priority: sh.priority,
        threatTag: sh.threatTag,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vz: 0,
        headingDeg: 0,
        hp: sh.maxHp,
        maxHp: sh.maxHp,
        crippled: false,
        locked: false,
        ciwsFiring: false,
        samLocking: false,
      });
    }

    // 1 single draw call for ALL 4 ships' nav lights (Port Red, Stbd Green, Masthead White)
    const navVerts = MAX_SHIPS * 3;
    this.navPositions = new Float32Array(navVerts * 3);
    this.navColors = new Float32Array(navVerts * 3);
    this.navAlphas = new Float32Array(navVerts);
    this.navSizes = new Float32Array(navVerts);

    for (let i = 0; i < MAX_SHIPS; i++) {
      const base = i * 3;
      // Port Red
      this.navColors[(base + 0) * 3 + 0] = 1.0;
      this.navColors[(base + 0) * 3 + 1] = 0.14;
      this.navColors[(base + 0) * 3 + 2] = 0.12;
      // Starboard Green
      this.navColors[(base + 1) * 3 + 0] = 0.16;
      this.navColors[(base + 1) * 3 + 1] = 1.0;
      this.navColors[(base + 1) * 3 + 2] = 0.34;
      // Masthead White
      this.navColors[(base + 2) * 3 + 0] = 1.0;
      this.navColors[(base + 2) * 3 + 1] = 0.96;
      this.navColors[(base + 2) * 3 + 2] = 0.88;
    }

    this.navGeo = new THREE.BufferGeometry();
    this.navGeo.setAttribute('position', new THREE.BufferAttribute(this.navPositions, 3));
    this.navGeo.setAttribute('aColor', new THREE.BufferAttribute(this.navColors, 3));
    this.navGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.navAlphas, 1));
    this.navGeo.setAttribute('aSize', new THREE.BufferAttribute(this.navSizes, 1));

    const navMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aAlpha;
        attribute float aSize;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (620.0 / max(-mvPos.z, 4.0)), 3.0, 22.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.01) discard;
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float glow = pow(1.0 - d, 1.75);
          gl_FragColor = vec4(vColor * (1.25 + glow * 0.55), glow * vAlpha);
        }
      `,
    });

    this.navPoints = new THREE.Points(this.navGeo, navMat);
    this.navPoints.frustumCulled = false;
    this.navPoints.renderOrder = 14;
    this.navPoints.visible = false;
    this.group.add(this.navPoints);
  }

  public isFleetEnabled(): boolean {
    return this.fleetEnabled;
  }

  public getShips(): readonly ShipEntity[] {
    return this.ships;
  }

  public getShipById(id: number | null): ShipEntity | null {
    if (id === null || id < 0 || id >= this.ships.length) return null;
    const s = this.ships[id];
    return s.active && !s.sinking ? s : null;
  }

  public getRadarBlips(): readonly RadarShipBlip[] {
    return this.blips;
  }

  public getAliveCount(): number {
    return this.aliveCount;
  }

  public getShipsSunkCount(): number {
    return this.shipsSunkCount;
  }

  public getRespawnCountdown(): number {
    return this.fleetEnabled && this.aliveCount === 0 ? Math.max(0, this.convoyRespawnTimer) : 0;
  }

  public setFlirThermalBoost(active: boolean): void {
    if (active) {
      this.hullMat.emissive.setHex(0x6e7884);
      this.hullMat.emissiveIntensity = 0.42;
      this.ciwsDomeMat.emissive.setHex(0x9aa4b0);
      this.ciwsDomeMat.emissiveIntensity = 0.55;
      this.thermalHotMat.emissive.setHex(0xffffff);
      this.thermalHotMat.emissiveIntensity = 1.95;
    } else {
      this.hullMat.emissive.setHex(0x000000);
      this.hullMat.emissiveIntensity = 0;
      this.ciwsDomeMat.emissive.setHex(0x000000);
      this.ciwsDomeMat.emissiveIntensity = 0;
      this.thermalHotMat.emissive.setHex(0x000000);
      this.thermalHotMat.emissiveIntensity = 0;
    }
  }

  public isRwrLockedByShip(): boolean {
    return this.rwrLockedByShip;
  }

  public isCiwsActive(): boolean {
    return this.ciwsActive;
  }

  public getNearestCiwsDistM(): number {
    return this.ciwsNearestDistM;
  }

  public notifyPlayerLaunched(): void {
    this.playerLaunchGraceTimer = 8.0;
  }

  public clearThreatLocks(): void {
    this.rwrLockedByShip = false;
    this.ciwsActive = false;
    this.ciwsNearestDistM = 99999;
    this.playerLaunchGraceTimer = 0;
    this.fleetSamStaggerTimer = 0;
    for (let i = 0; i < this.ships.length; i++) {
      const s = this.ships[i];
      s.samLocking = false;
      s.samLockTimer = 0;
      s.samCooldown = s.shipClass === 'DDG' ? 6.0 : 9.0;
      s.ciwsTargetType = 'NONE';
      s.ciwsTargetMissileIdx = -1;
      s.ciwsTrackTime = 0;
      s.ciwsReacquireTimer = 0;
      s.ciwsInterceptRolled = false;
      s.ciwsFiring = false;
      s.ciwsBurstTimer = 0;
      s.ciwsBurstCooldown = 1.2;
      s.ciwsFireAccum = 0;
    }
  }

  public setPrewarmState(prewarm: boolean): void {
    if (prewarm) {
      this.prewarmSavedShipVis = this.ships.map((s) => s.root.visible);
      this.prewarmSavedWakeVis = this.ships.map((s) => s.wakeMesh.visible);
      this.prewarmSavedFireVis = this.ships.map((s) => s.fireGroup.visible);
      for (let i = 0; i < this.ships.length; i++) {
        this.ships[i].root.visible = true;
        this.ships[i].wakeMesh.visible = true;
        this.ships[i].fireGroup.visible = true;
      }
      this.navPoints.visible = true;
    } else {
      for (let i = 0; i < this.ships.length; i++) {
        const s = this.ships[i];
        s.root.visible = this.prewarmSavedShipVis[i] ?? s.active;
        s.wakeMesh.visible = this.prewarmSavedWakeVis[i] ?? (s.active && !s.sinking);
        s.fireGroup.visible = this.prewarmSavedFireVis[i] ?? (s.active && (s.crippled || s.sinking));
      }
      this.navPoints.visible = this.fleetEnabled && this.hasVisibleShip();
    }
  }

  public startMissionConvoy(
    carrierPos: THREE.Vector3,
    bearingDeg: number,
    distanceM: number,
    classes: ShipClass[] = ['DDG', 'FFG', 'CARGO', 'CARGO'],
    samCadenceScale = 1.0
  ): void {
    this.fleetEnabled = true;
    this.autoRespawnConvoy = false;
    this.samCadenceScale = samCadenceScale;
    this.convoyRespawnTimer = 0;
    this.convoyOrbitRadius = distanceM;
    this.clearThreatLocks();
    const fixedAngleRad = (bearingDeg - 90) * DEG_TO_RAD;
    this.spawnConvoy(carrierPos, undefined, fixedAngleRad, classes);
  }

  public stopFleetSilent(): void {
    this.fleetEnabled = false;
    this.autoRespawnConvoy = true;
    this.samCadenceScale = 1.0;
    this.convoyOrbitRadius = CONVOY_ORBIT_RADIUS;
    this.convoyRespawnTimer = 0;
    this.clearThreatLocks();
    for (let i = 0; i < this.ships.length; i++) {
      const s = this.ships[i];
      s.active = false;
      s.sinking = false;
      s.crippled = false;
      s.root.visible = false;
      s.wakeMesh.visible = false;
      s.fireGroup.visible = false;
      this.blips[i].active = false;
      const nb = i * 3;
      this.navAlphas[nb + 0] = 0;
      this.navAlphas[nb + 1] = 0;
      this.navAlphas[nb + 2] = 0;
    }
    this.aliveCount = 0;
    this.navPoints.visible = false;
    (this.navGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
  }

  public toggleFleet(carrierPos: THREE.Vector3, playerPos?: THREE.Vector3): boolean {
    if (!this.fleetEnabled) {
      this.fleetEnabled = true;
      this.autoRespawnConvoy = true;
      this.samCadenceScale = 1.0;
      this.convoyOrbitRadius = CONVOY_ORBIT_RADIUS;
      this.convoyRespawnTimer = 0;
      this.clearThreatLocks();
      this.spawnConvoy(carrierPos, playerPos);
      return true;
    }

    this.stopFleetSilent();
    return false;
  }

  private pickSafeConvoyAngle(carrierPos: THREE.Vector3, playerPos?: THREE.Vector3): number {
    const defaultAngle = -Math.PI * 0.5 + CONVOY_START_BEARING_RAD;
    if (!playerPos) return defaultAngle;

    let bestIdealAngle = defaultAngle;
    let bestIdealScore = Infinity;
    let bestFallbackAngle = defaultAngle;
    let bestFallbackDist = -1;

    for (let i = 0; i < 36; i++) {
      const ang = defaultAngle + (i * Math.PI * 2) / 36;
      const cx = carrierPos.x + Math.cos(ang) * this.convoyOrbitRadius;
      const cz = carrierPos.z + Math.sin(ang) * this.convoyOrbitRadius;
      const dPlayer = Math.hypot(cx - playerPos.x, cz - playerPos.z);

      if (dPlayer >= 16000 && dPlayer <= 21000) {
        const score = Math.abs(dPlayer - 18500);
        if (score < bestIdealScore) {
          bestIdealScore = score;
          bestIdealAngle = ang;
        }
      }
      if (dPlayer >= MIN_PLAYER_SPAWN_CLEARANCE_M && dPlayer > bestFallbackDist) {
        bestFallbackDist = dPlayer;
        bestFallbackAngle = ang;
      } else if (bestFallbackDist < MIN_PLAYER_SPAWN_CLEARANCE_M && dPlayer > bestFallbackDist) {
        bestFallbackDist = dPlayer;
        bestFallbackAngle = ang;
      }
    }

    return bestIdealScore < Infinity ? bestIdealAngle : bestFallbackAngle;
  }

  public spawnConvoy(
    carrierPos: THREE.Vector3,
    playerPos?: THREE.Vector3,
    fixedAngleRad?: number,
    classes?: ShipClass[]
  ): void {
    this.convoyAngleRad =
      fixedAngleRad !== undefined
        ? fixedAngleRad
        : this.pickSafeConvoyAngle(carrierPos, playerPos);
    const cx = carrierPos.x + Math.cos(this.convoyAngleRad) * this.convoyOrbitRadius;
    const cz = carrierPos.z + Math.sin(this.convoyAngleRad) * this.convoyOrbitRadius;

    // Tangent direction around CVN-76 (counter-clockwise / heading roughly WNW-W-SW)
    const tangX = -Math.sin(this.convoyAngleRad);
    const tangZ = Math.cos(this.convoyAngleRad);
    // Right perpendicular vector: (fwdX, fwdZ) x (0,1,0) -> (-fwdZ, fwdX)
    const rightX = -tangZ;
    const rightZ = tangX;
    const headingRad = Math.atan2(-tangX, -tangZ);

    // Count how many of each class should be activated
    const remaining = new Map<ShipClass, number>();
    const activeClasses = classes ?? ['DDG', 'FFG', 'CARGO', 'CARGO'];
    for (const c of activeClasses) {
      remaining.set(c, (remaining.get(c) ?? 0) + 1);
    }

    for (let i = 0; i < this.ships.length; i++) {
      const s = this.ships[i];
      const want = remaining.get(s.shipClass) ?? 0;
      if (want <= 0) {
        s.active = false;
        s.sinking = false;
        s.crippled = false;
        s.root.visible = false;
        s.wakeMesh.visible = false;
        s.fireGroup.visible = false;
        this.blips[i].active = false;
        const nb = i * 3;
        this.navAlphas[nb + 0] = 0;
        this.navAlphas[nb + 1] = 0;
        this.navAlphas[nb + 2] = 0;
        continue;
      }
      remaining.set(s.shipClass, want - 1);

      s.active = true;
      s.sinking = false;
      s.crippled = false;
      s.hp = s.maxHp;
      s.sinkTimer = 0;
      s.secondaryBlastStage = 0;
      s.smokeAccum = 0;
      s.samLocking = false;
      s.samLockTimer = 0;
      s.samCooldown = (s.shipClass === 'DDG' ? 6.0 : 9.0) * this.samCadenceScale;
      s.carrierSpawnTimer = s.shipClass === 'CV' ? 24.0 : 0;
      s.ciwsTargetType = 'NONE';
      s.ciwsTargetMissileIdx = -1;
      s.ciwsTrackTime = 0;
      s.ciwsReacquireTimer = 0;
      s.ciwsInterceptRolled = false;
      s.ciwsFiring = false;
      s.ciwsBurstTimer = 0;
      s.ciwsBurstCooldown = 0.8;
      s.ciwsFireAccum = 0;

      s.headingRad = headingRad;
      s.pos.set(
        cx + tangX * s.formForwardM + rightX * s.formRightM,
        0,
        cz + tangZ * s.formForwardM + rightZ * s.formRightM
      );
      s.vel.set(tangX * CONVOY_SPEED_MPS, 0, tangZ * CONVOY_SPEED_MPS);

      s.root.visible = true;
      s.root.position.copy(s.pos);
      s.root.rotation.set(0, s.headingRad, 0);
      s.wakeMesh.visible = true;
      s.fireGroup.visible = false;
    }

    this.aliveCount = this.ships.length;
    this.navPoints.visible = true;
  }

  /**
   * Tests a world-space segment against each alive non-sinking ship's oriented bounding box.
   * Zero heap allocations.
   */
  public checkHullHit(
    prevPos: THREE.Vector3,
    curPos: THREE.Vector3,
    padM: number,
    outHitPos: THREE.Vector3
  ): ShipEntity | null {
    if (!this.fleetEnabled || this.aliveCount === 0) return null;

    for (let i = 0; i < this.ships.length; i++) {
      const s = this.ships[i];
      if (!s.active || s.sinking) continue;

      const minY = -2.0;
      const maxY = s.hitHeight + padM;
      if (Math.min(prevPos.y, curPos.y) > maxY || Math.max(prevPos.y, curPos.y) < minY) {
        continue;
      }

      // Transform segment into ship local frame (rotation Y by -headingRad)
      const cosH = Math.cos(-s.headingRad);
      const sinH = Math.sin(-s.headingRad);

      const d0x = prevPos.x - s.pos.x;
      const d0z = prevPos.z - s.pos.z;
      const l0x = d0x * cosH + d0z * sinH;
      const l0z = -d0x * sinH + d0z * cosH;
      const l0y = prevPos.y - s.pos.y;

      const d1x = curPos.x - s.pos.x;
      const d1z = curPos.z - s.pos.z;
      const l1x = d1x * cosH + d1z * sinH;
      const l1z = -d1x * sinH + d1z * cosH;
      const l1y = curPos.y - s.pos.y;

      const hx = s.halfBeam + padM;
      const hz = s.halfLength + padM;

      // Slab intersection in local AABB
      let tMin = 0.0;
      let tMax = 1.0;

      const dx = l1x - l0x;
      if (Math.abs(dx) < 1e-6) {
        if (l0x < -hx || l0x > hx) continue;
      } else {
        const inv = 1.0 / dx;
        let t1 = (-hx - l0x) * inv;
        let t2 = (hx - l0x) * inv;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) continue;
      }

      const dy = l1y - l0y;
      if (Math.abs(dy) < 1e-6) {
        if (l0y < minY || l0y > maxY) continue;
      } else {
        const inv = 1.0 / dy;
        let t1 = (minY - l0y) * inv;
        let t2 = (maxY - l0y) * inv;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) continue;
      }

      const dz = l1z - l0z;
      if (Math.abs(dz) < 1e-6) {
        if (l0z < -hz || l0z > hz) continue;
      } else {
        const inv = 1.0 / dz;
        let t1 = (-hz - l0z) * inv;
        let t2 = (hz - l0z) * inv;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) continue;
      }

      outHitPos.set(
        prevPos.x + (curPos.x - prevPos.x) * tMin,
        Math.max(2.0, prevPos.y + (curPos.y - prevPos.y) * tMin),
        prevPos.z + (curPos.z - prevPos.z) * tMin
      );
      return s;
    }

    return null;
  }

  /**
   * Computes shortest horizontal distance from world XZ point (wx, wz) to a ship's hull edge.
   * Returns 0 if directly inside hull footprint.
   */
  public computeHullEdgeDistanceXZ(ship: ShipEntity, wx: number, wz: number): number {
    const cosH = Math.cos(-ship.headingRad);
    const sinH = Math.sin(-ship.headingRad);
    const dx = wx - ship.pos.x;
    const dz = wz - ship.pos.z;
    const lx = dx * cosH + dz * sinH;
    const lz = -dx * sinH + dz * cosH;
    const ox = Math.max(0, Math.abs(lx) - ship.halfBeam);
    const oz = Math.max(0, Math.abs(lz) - ship.halfLength);
    return Math.hypot(ox, oz);
  }

  public applyDamage(
    shipId: number,
    damage: number,
    hitPos: THREE.Vector3,
    isMajor = true,
    weaponKind: ShipDamageWeapon = 'HARPOON'
  ): boolean {
    const s = this.getShipById(shipId);
    if (!s) return false;

    s.hp = Math.max(0, s.hp - damage);
    this.callbacks.onShipDamaged(hitPos, isMajor);

    if (s.hp > 0 && s.hp <= s.maxHp * 0.5 && !s.crippled) {
      s.crippled = true;
      s.samLocking = false;
      s.samLockTimer = 0;
    }

    if (s.hp <= 0 && !s.sinking) {
      s.sinking = true;
      s.crippled = true;
      s.sinkTimer = 0;
      s.secondaryBlastStage = 0;
      s.samLocking = false;
      s.samLockTimer = 0;
      s.ciwsFiring = false;
      s.ciwsTargetType = 'NONE';
      s.ciwsTargetMissileIdx = -1;
      const sideSign = Math.random() < 0.5 ? -1 : 1;
      s.sinkRollTargetRad = sideSign * (35 + Math.random() * 20) * DEG_TO_RAD;
      s.sinkPitchTargetRad = (Math.random() < 0.5 ? 1 : -1) * (6 + Math.random() * 6) * DEG_TO_RAD;
      this.shipsSunkCount += 1;
      this.recountAlive();
      this.callbacks.onShipSunk(s.pos, s.name, s.shipClass, weaponKind);

      if (this.aliveCount === 0 && this.fleetEnabled && this.autoRespawnConvoy) {
        this.convoyRespawnTimer = CONVOY_RESPAWN_DELAY_S;
      }
      return true;
    }

    return false;
  }

  public update(
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerPhase: FlightPhase,
    playerOnDeck: boolean,
    carrierPos: THREE.Vector3,
    cameraPos: THREE.Vector3,
    activeNavalSamCount: number,
    darkFactor: number,
    lockedShipId: number | null,
    missiles: readonly HarpoonTrackRef[]
  ): void {
    if (this.playerLaunchGraceTimer > 0) {
      this.playerLaunchGraceTimer = Math.max(0, this.playerLaunchGraceTimer - dt);
    }
    if (this.fleetSamStaggerTimer > 0) {
      this.fleetSamStaggerTimer = Math.max(0, this.fleetSamStaggerTimer - dt);
    }

    if (!this.fleetEnabled) {
      this.rwrLockedByShip = false;
      this.ciwsActive = false;
      this.ciwsNearestDistM = 99999;
      this.navPoints.visible = false;
      return;
    }

    // Respawn a fresh convoy 25s after sinking all 4 ships (guaranteed >=14km from player)
    if (this.aliveCount === 0 && this.convoyRespawnTimer > 0) {
      this.convoyRespawnTimer = Math.max(0, this.convoyRespawnTimer - dt);
      if (this.convoyRespawnTimer <= 0 && !this.hasVisibleShip()) {
        this.spawnConvoy(carrierPos, playerPos);
        this.callbacks.onConvoyRespawned?.();
      }
    }

    // Advance formation orbit smoothly at ~16 kts around CVN-76
    const angSpeed = CONVOY_SPEED_MPS / this.convoyOrbitRadius;
    this.convoyAngleRad += angSpeed * dt;
    const cx = carrierPos.x + Math.cos(this.convoyAngleRad) * this.convoyOrbitRadius;
    const cz = carrierPos.z + Math.sin(this.convoyAngleRad) * this.convoyOrbitRadius;
    const tangX = -Math.sin(this.convoyAngleRad);
    const tangZ = Math.cos(this.convoyAngleRad);
    const rightX = -tangZ;
    const rightZ = tangX;
    const convoyHeadingRad = Math.atan2(-tangX, -tangZ);

    const engagePlayer = playerPhase === 'AIRBORNE' && !playerOnDeck;
    let anySamLock = false;
    let anyCiwsFiring = false;
    let nearestCiwsDist = 99999;
    let anyVisible = false;

    for (let i = 0; i < this.ships.length; i++) {
      const s = this.ships[i];
      const nb = i * 3;
      const blip = this.blips[i];

      if (!s.active) {
        s.ciwsFiring = false;
        s.samLocking = false;
        s.root.visible = false;
        s.wakeMesh.visible = false;
        s.fireGroup.visible = false;
        this.navAlphas[nb + 0] = 0;
        this.navAlphas[nb + 1] = 0;
        this.navAlphas[nb + 2] = 0;
        blip.active = false;
        continue;
      }

      anyVisible = true;
      s.ciwsFiring = false;

      if (s.sinking) {
        s.sinkTimer += dt;
        const p = THREE.MathUtils.clamp(s.sinkTimer / s.sinkDuration, 0, 1);
        const roll = s.sinkRollTargetRad * (p * p * (3 - 2 * p));
        const pitch = s.sinkPitchTargetRad * p;
        const sinkY = -36.0 * p * p;

        s.pos.y = sinkY;
        s.root.position.copy(s.pos);
        s.root.rotation.set(pitch, s.headingRad, roll);

        // Staggered secondary hull explosions
        if (s.secondaryBlastStage === 0 && s.sinkTimer >= 0.65) {
          s.secondaryBlastStage = 1;
          this.tmpVecA.set(s.pos.x + (Math.random() - 0.5) * 20, 4.5, s.pos.z + (Math.random() - 0.5) * 20);
          this.callbacks.onShipSecondaryBlast(this.tmpVecA);
        } else if (s.secondaryBlastStage === 1 && s.sinkTimer >= 1.55) {
          s.secondaryBlastStage = 2;
          this.tmpVecA.set(s.pos.x + (Math.random() - 0.5) * 28, 3.0, s.pos.z + (Math.random() - 0.5) * 28);
          this.callbacks.onShipSecondaryBlast(this.tmpVecA);
        }

        // Fade wake & deck fire glow as ship plunges beneath waves (keep wake anchored astern)
        const sinkWakeOff =
          s.halfLength + (s.shipClass === 'CV' ? 170 : s.shipClass === 'FFG' ? 78 : 96);
        s.wakeMesh.position.set(
          s.pos.x + Math.sin(s.headingRad) * sinkWakeOff,
          0.14,
          s.pos.z + Math.cos(s.headingRad) * sinkWakeOff
        );
        s.wakeMesh.rotation.set(-Math.PI / 2, 0, s.headingRad);
        s.wakeMat.uniforms['uTime'].value = elapsed;
        s.wakeMat.uniforms['uBrightness'].value = Math.max(0, (1 - p * 1.4) * 0.65);

        if (sinkY > -14) {
          s.fireGroup.visible = true;
          this.tmpWorldOff.copy(s.fireLocalOffset).applyEuler(s.root.rotation).add(s.pos);
          s.fireGroup.position.copy(this.tmpWorldOff);
          s.fireMat.uniforms['uTime'].value = elapsed;
          s.fireMat.uniforms['uIntensity'].value = Math.max(0, (1 - p * 1.35) * 1.15);

          s.smokeAccum += dt * 7.5;
          if (s.smokeAccum >= 1) {
            s.smokeAccum -= 1;
            this.tmpVecA.set(s.pos.x + (Math.random() - 0.5) * 22, Math.max(1.5, sinkY + 9), s.pos.z + (Math.random() - 0.5) * 22);
            this.tmpVecB.set((Math.random() - 0.5) * 6, 12 + Math.random() * 8, (Math.random() - 0.5) * 6);
            this.callbacks.onEmitSmoke(this.tmpVecA, this.tmpVecB, true, 5.5, 24.0, 2.8);
          }
        } else {
          s.fireGroup.visible = false;
        }

        const lightFade = Math.max(0, 1 - p * 2.2);
        this.navAlphas[nb + 0] = lightFade * 0.8;
        this.navAlphas[nb + 1] = lightFade * 0.8;
        this.navAlphas[nb + 2] = lightFade * 0.9;

        if (s.sinkTimer >= s.sinkDuration) {
          s.active = false;
          s.root.visible = false;
          s.wakeMesh.visible = false;
          s.fireGroup.visible = false;
          blip.active = false;
        } else {
          blip.active = true;
          blip.sinking = true;
          blip.x = s.pos.x;
          blip.y = s.pos.y;
          blip.z = s.pos.z;
          blip.hp = 0;
          blip.locked = false;
          blip.ciwsFiring = false;
          blip.samLocking = false;
        }
        continue;
      }

      // Advance alive ship along formation arc
      s.headingRad = convoyHeadingRad;
      s.pos.set(
        cx + tangX * s.formForwardM + rightX * s.formRightM,
        Math.sin(elapsed * 0.62 + s.phaseSeed) * 0.36,
        cz + tangZ * s.formForwardM + rightZ * s.formRightM
      );
      s.vel.set(tangX * CONVOY_SPEED_MPS, 0, tangZ * CONVOY_SPEED_MPS);

      const wavePitch = Math.sin(elapsed * 0.58 + s.phaseSeed) * 0.008;
      const waveRoll = Math.cos(elapsed * 0.44 + s.phaseSeed * 1.7) * 0.014;
      s.root.position.copy(s.pos);
      s.root.rotation.set(wavePitch, s.headingRad, waveRoll);

      // Rotate search radar bar on DDG / FFG
      if (s.radarMesh) {
        s.radarMesh.rotation.y += dt * (s.shipClass === 'DDG' ? 1.85 : 2.35);
      }

      // Update stern wake foam trail (anchored behind ship in vfxGroup)
      const wakeOffsetDist =
        s.halfLength + (s.shipClass === 'CV' ? 170 : s.shipClass === 'FFG' ? 78 : 96);
      const sternX = Math.sin(s.headingRad) * wakeOffsetDist;
      const sternZ = Math.cos(s.headingRad) * wakeOffsetDist;
      s.wakeMesh.visible = true;
      s.wakeMesh.position.set(s.pos.x + sternX, 0.14, s.pos.z + sternZ);
      s.wakeMesh.rotation.set(-Math.PI / 2, 0, s.headingRad);
      s.wakeMat.uniforms['uTime'].value = elapsed;
      const wakeBase = 0.24 + (1.0 - darkFactor) * 0.48;
      s.wakeMat.uniforms['uBrightness'].value = wakeBase;

      // Crippled damage smoke & glowing deck fire (zero PointLights!)
      if (s.crippled) {
        s.fireGroup.visible = true;
        this.tmpWorldOff.copy(s.fireLocalOffset).applyEuler(s.root.rotation).add(s.pos);
        s.fireGroup.position.copy(this.tmpWorldOff);
        s.fireMat.uniforms['uTime'].value = elapsed + s.phaseSeed;
        s.fireMat.uniforms['uIntensity'].value = 0.92 + 0.18 * Math.sin(elapsed * 14 + s.phaseSeed);

        s.smokeAccum += dt * 7.0;
        if (s.smokeAccum >= 1) {
          s.smokeAccum -= 1;
          this.tmpVecA.set(
            this.tmpWorldOff.x + (Math.random() - 0.5) * 6,
            this.tmpWorldOff.y + 4,
            this.tmpWorldOff.z + (Math.random() - 0.5) * 6
          );
          this.tmpVecB.set((Math.random() - 0.5) * 4, 14 + Math.random() * 8, (Math.random() - 0.5) * 4);
          this.callbacks.onEmitSmoke(this.tmpVecA, this.tmpVecB, true, 4.2, 20.0, 2.5);
        }
      } else {
        s.fireGroup.visible = false;
      }

      const distToPlayer = s.pos.distanceTo(playerPos);

      // DDG (19km, 16-22s) & FFG (11km, 20-26s) SAM launchers — disabled when crippled below 50% HP
      if (s.hasSam && !s.crippled) {
        if (s.samCooldown > 0) {
          s.samCooldown = Math.max(0, s.samCooldown - dt);
        }
        if (
          engagePlayer &&
          this.playerLaunchGraceTimer <= 0 &&
          this.fleetSamStaggerTimer <= 0 &&
          s.samCooldown <= 0 &&
          activeNavalSamCount < MAX_ACTIVE_NAVAL_SAMS &&
          distToPlayer <= s.samMaxRangeM &&
          playerPos.y > SAM_MIN_ALT_M
        ) {
          s.samLocking = true;
          s.samLockTimer += dt;
          anySamLock = true;
          if (s.samLockTimer >= s.samLockDuration) {
            s.samLockTimer = 0;
            s.samLocking = false;
            s.samCooldown =
              (s.samCooldownMin + Math.random() * (s.samCooldownMax - s.samCooldownMin)) *
              this.samCadenceScale;
            this.fleetSamStaggerTimer = FLEET_SAM_STAGGER_S;
            activeNavalSamCount += 1;
            const samKind = s.shipClass === 'DDG' ? 'LR_SAM' : 'MR_SAM';
            this.tmpVecA.copy(s.vlsLocalOffset).applyEuler(s.root.rotation).add(s.pos);
            this.tmpDir.subVectors(playerPos, this.tmpVecA);
            this.tmpDir.y = Math.max(this.tmpDir.y, Math.hypot(this.tmpDir.x, this.tmpDir.z) * 0.58);
            this.tmpDir.normalize();
            this.tmpVecB.copy(this.tmpDir).multiplyScalar(205);
            this.callbacks.onLaunchSam(this.tmpVecA, this.tmpVecB, this.tmpDir, samKind);
          }
        } else {
          s.samLocking = false;
          s.samLockTimer = Math.max(0, s.samLockTimer - dt * 1.4);
        }
      } else {
        s.samLocking = false;
        s.samLockTimer = 0;
      }

      // Hostile Aircraft Carrier (CV) dynamic ski-jump bandit spawner (45–55s healthy, 90s <50% HP)
      if (
        s.shipClass === 'CV' &&
        !s.sinking &&
        s.hp > 0 &&
        distToPlayer <= CV_SPAWN_MAX_RANGE_M &&
        this.callbacks.onCarrierLaunchBandits
      ) {
        s.carrierSpawnTimer -= dt;
        if (s.carrierSpawnTimer <= 0) {
          s.carrierSpawnTimer = s.crippled ? 90.0 : 45.0 + Math.random() * 10.0;
          const count = s.crippled ? 1 : Math.random() < 0.55 ? 2 : 1;
          this.tmpVecA.set(0, 23.5, -124.0).applyEuler(s.root.rotation).add(s.pos);
          this.tmpDir.set(-Math.sin(s.headingRad), 0.24, -Math.cos(s.headingRad)).normalize();
          this.callbacks.onCarrierLaunchBandits(this.tmpVecA, this.tmpDir, count);
        }
      }

      // Phalanx CIWS Point-Defense (DDG & FFG): single-target lock + 0.85s re-acquisition delay
      if (s.hasCiws) {
        if (s.ciwsReacquireTimer > 0) {
          s.ciwsReacquireTimer = Math.max(0, s.ciwsReacquireTimer - dt);
        }

        // Validate current tracked Harpoon slot
        let trackedHarpoon: HarpoonTrackRef | null = null;
        if (s.ciwsTargetType === 'HARPOON' && s.ciwsTargetMissileIdx >= 0) {
          const m = missiles[s.ciwsTargetMissileIdx];
          if (m && m.active && m.friendly && m.kind === 'HARPOON') {
            const dM = m.pos.distanceTo(s.pos);
            if (dM <= CIWS_HARPOON_RANGE_M + 100) {
              trackedHarpoon = m;
            }
          }
          if (!trackedHarpoon) {
            // Engaged missile hit, intercepted, or flew out of envelope -> 0.85s re-acquisition delay
            s.ciwsTargetType = 'NONE';
            s.ciwsTargetMissileIdx = -1;
            s.ciwsTrackTime = 0;
            s.ciwsInterceptRolled = false;
            s.ciwsReacquireTimer = CIWS_REACQUIRE_DELAY_S;
          }
        }

        // Acquire closest incoming Harpoon if free and re-acquisition delay expired
        if (!trackedHarpoon && s.ciwsReacquireTimer <= 0) {
          let bestIdx = -1;
          let bestDist = CIWS_HARPOON_RANGE_M;
          for (let mi = 0; mi < missiles.length; mi++) {
            const m = missiles[mi];
            if (!m.active || !m.friendly || m.kind !== 'HARPOON') continue;
            const d = m.pos.distanceTo(s.pos);
            if (d > bestDist) continue;
            this.tmpVecC.subVectors(s.pos, m.pos).divideScalar(Math.max(d, 1));
            if (m.dir.dot(this.tmpVecC) > 0.15 || m.targetShipId === s.id) {
              bestDist = d;
              bestIdx = m.slotIndex;
            }
          }
          if (bestIdx >= 0) {
            s.ciwsTargetType = 'HARPOON';
            s.ciwsTargetMissileIdx = bestIdx;
            s.ciwsTrackTime = 0;
            s.ciwsInterceptRolled = true;
            const effProb = s.crippled ? s.baseInterceptChance * 0.5 : s.baseInterceptChance;
            s.ciwsWillIntercept = Math.random() < effProb;
            s.ciwsInterceptRangeM = 220 + Math.random() * 460;
            trackedHarpoon = missiles[bestIdx];
          }
        }

        if (trackedHarpoon) {
          // Priority 1: Engage incoming sea-skimming Harpoon with dense Phalanx tracer stream
          this.tmpVecA.copy(s.ciwsLocalOffset).applyEuler(s.root.rotation).add(s.pos);
          const dM = this.tmpVecA.distanceTo(trackedHarpoon.pos);
          const tof = THREE.MathUtils.clamp(dM / CIWS_MUZZLE_VEL, 0.05, 1.8);
          this.tmpVecB.set(
            trackedHarpoon.pos.x + trackedHarpoon.vel.x * tof,
            trackedHarpoon.pos.y + trackedHarpoon.vel.y * tof + 0.5 * GRAVITY * tof * tof,
            trackedHarpoon.pos.z + trackedHarpoon.vel.z * tof
          );
          this.tmpDir.subVectors(this.tmpVecB, this.tmpVecA).normalize();
          this.slewCiwsTurret(s, this.tmpDir);

          s.ciwsFiring = true;
          anyCiwsFiring = true;
          const camDist = cameraPos.distanceTo(s.pos);
          if (camDist < nearestCiwsDist) nearestCiwsDist = camDist;

          s.ciwsFireAccum += dt * (s.crippled ? 16.0 : 28.0);
          while (s.ciwsFireAccum >= 1) {
            s.ciwsFireAccum -= 1;
            this.callbacks.onFireCiwsTracer(this.tmpVecA, this.tmpDir, false);
          }

          s.ciwsTrackTime += dt;
          if (
            s.ciwsWillIntercept &&
            s.ciwsTrackTime >= 1.1 &&
            dM <= s.ciwsInterceptRangeM
          ) {
            this.callbacks.onHarpoonIntercepted(trackedHarpoon.slotIndex, trackedHarpoon.pos);
            s.ciwsTargetType = 'NONE';
            s.ciwsTargetMissileIdx = -1;
            s.ciwsTrackTime = 0;
            s.ciwsInterceptRolled = false;
            s.ciwsReacquireTimer = s.shipClass === 'CV' ? 0.55 : CIWS_REACQUIRE_DELAY_S;
          }
        } else if (
          s.ciwsReacquireTimer <= 0 &&
          engagePlayer &&
          this.playerLaunchGraceTimer <= 0 &&
          distToPlayer <= CIWS_PLAYER_RANGE_M
        ) {
          // Priority 2: Engage close-range player jet with bursts
          if (s.ciwsBurstTimer > 0) {
            s.ciwsBurstTimer -= dt;
            this.tmpVecA.copy(s.ciwsLocalOffset).applyEuler(s.root.rotation).add(s.pos);
            const tof = THREE.MathUtils.clamp(distToPlayer / CIWS_MUZZLE_VEL, 0.05, 2.2);
            this.tmpVecB.set(
              playerPos.x + playerVel.x * tof,
              playerPos.y + playerVel.y * tof + 0.5 * GRAVITY * tof * tof,
              playerPos.z + playerVel.z * tof
            );
            this.tmpDir.subVectors(this.tmpVecB, this.tmpVecA).normalize();
            this.slewCiwsTurret(s, this.tmpDir);

            s.ciwsFiring = true;
            anyCiwsFiring = true;
            const camDist = cameraPos.distanceTo(s.pos);
            if (camDist < nearestCiwsDist) nearestCiwsDist = camDist;

            s.ciwsFireAccum += dt * (s.crippled ? 10.0 : 16.0);
            while (s.ciwsFireAccum >= 1) {
              s.ciwsFireAccum -= 1;
              this.callbacks.onFireCiwsTracer(this.tmpVecA, this.tmpDir, true);
            }
            if (s.ciwsBurstTimer <= 0) {
              s.ciwsBurstCooldown = s.crippled ? 2.4 : 1.45;
              s.ciwsFireAccum = 0;
            }
          } else {
            s.ciwsBurstCooldown -= dt;
            if (s.ciwsBurstCooldown <= 0) {
              s.ciwsBurstTimer = 0.95;
              s.ciwsFireAccum = 0;
            }
          }
        } else {
          s.ciwsBurstTimer = 0;
          s.ciwsFireAccum = 0;
        }
      }

      // Sync pooled nav lights (port red, stbd green, masthead white) visible in NIGHT / N-STORM
      const navAlpha = 0.5 + darkFactor * 0.5;
      const navSize = 4.2 + darkFactor * 4.8;
      const mastH =
        s.shipClass === 'CV'
          ? 44.0
          : s.shipClass === 'DDG'
            ? 25.0
            : s.shipClass === 'FFG'
              ? 21.0
              : 25.5;
      const mastZ = s.shipClass === 'CV' ? 10.0 : s.shipClass === 'CARGO' ? 48.0 : -8.0;
      const bridgeZ = s.shipClass === 'CV' ? 12.0 : s.shipClass === 'CARGO' ? 48.0 : -14.0;
      const sideX = s.halfBeam * 0.96;
      const sideY = s.shipClass === 'CV' ? 20.0 : s.shipClass === 'CARGO' ? 16.0 : 12.5;

      // Port Red
      this.tmpWorldOff.set(-sideX, sideY, bridgeZ).applyEuler(s.root.rotation).add(s.pos);
      this.navPositions[(nb + 0) * 3 + 0] = this.tmpWorldOff.x;
      this.navPositions[(nb + 0) * 3 + 1] = this.tmpWorldOff.y;
      this.navPositions[(nb + 0) * 3 + 2] = this.tmpWorldOff.z;
      this.navAlphas[nb + 0] = navAlpha;
      this.navSizes[nb + 0] = navSize;

      // Starboard Green
      this.tmpWorldOff.set(sideX, sideY, bridgeZ).applyEuler(s.root.rotation).add(s.pos);
      this.navPositions[(nb + 1) * 3 + 0] = this.tmpWorldOff.x;
      this.navPositions[(nb + 1) * 3 + 1] = this.tmpWorldOff.y;
      this.navPositions[(nb + 1) * 3 + 2] = this.tmpWorldOff.z;
      this.navAlphas[nb + 1] = navAlpha;
      this.navSizes[nb + 1] = navSize;

      // Masthead White
      this.tmpWorldOff.set(0, mastH, mastZ).applyEuler(s.root.rotation).add(s.pos);
      this.navPositions[(nb + 2) * 3 + 0] = this.tmpWorldOff.x;
      this.navPositions[(nb + 2) * 3 + 1] = this.tmpWorldOff.y;
      this.navPositions[(nb + 2) * 3 + 2] = this.tmpWorldOff.z;
      this.navAlphas[nb + 2] = Math.min(1, navAlpha + 0.12);
      this.navSizes[nb + 2] = navSize * 1.18;

      // Sync pre-allocated radar blip struct in-place
      blip.active = true;
      blip.sinking = false;
      blip.x = s.pos.x;
      blip.y = s.pos.y + 8.0;
      blip.z = s.pos.z;
      blip.vx = s.vel.x;
      blip.vz = s.vel.z;
      blip.headingDeg = (((-s.headingRad * RAD_TO_DEG) % 360) + 360) % 360;
      blip.hp = s.hp;
      blip.maxHp = s.maxHp;
      blip.crippled = s.crippled;
      blip.locked = lockedShipId === s.id;
      blip.ciwsFiring = s.ciwsFiring;
      blip.samLocking = s.samLocking;
    }

    this.rwrLockedByShip = anySamLock;
    this.ciwsActive = anyCiwsFiring;
    this.ciwsNearestDistM = anyCiwsFiring ? nearestCiwsDist : 99999;
    this.navPoints.visible = anyVisible;

    if (anyVisible) {
      (this.navGeo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
      (this.navGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
      (this.navGeo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public dispose(): void {
    this.hullMat.dispose();
    this.ciwsDomeMat.dispose();
    this.thermalHotMat.dispose();
    this.fireGeo.dispose();
    this.navGeo.dispose();
    (this.navPoints.material as THREE.Material).dispose();
    for (let i = 0; i < this.ships.length; i++) {
      const s = this.ships[i];
      s.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
        }
      });
      s.wakeMesh.geometry.dispose();
      s.wakeMat.dispose();
      s.fireMat.dispose();
    }
  }

  private hasVisibleShip(): boolean {
    for (let i = 0; i < this.ships.length; i++) {
      if (this.ships[i].active) return true;
    }
    return false;
  }

  private recountAlive(): void {
    let n = 0;
    for (let i = 0; i < this.ships.length; i++) {
      if (this.ships[i].active && !this.ships[i].sinking) n++;
    }
    this.aliveCount = n;
  }

  private slewCiwsTurret(s: ShipEntity, worldDir: THREE.Vector3): void {
    if (!s.ciwsTurretPivot) return;
    const worldYaw = Math.atan2(-worldDir.x, -worldDir.z);
    s.ciwsTurretPivot.rotation.y = worldYaw - s.headingRad;
  }

  private createShipEntity(
    id: number,
    shipClass: ShipClass,
    code: 'CV' | 'DDG' | 'FFG' | 'CRG',
    name: string,
    maxHp: number,
    halfLength: number,
    halfBeam: number,
    hitHeight: number,
    formForwardM: number,
    formRightM: number,
    hasCiws: boolean,
    baseInterceptChance: number
  ): ShipEntity {
    const root = new THREE.Group();
    root.name = `ship-${id}-${code.toLowerCase()}`;
    root.visible = false;

    const priority: 1 | 2 | 3 =
      shipClass === 'CV' || shipClass === 'DDG' ? 1 : shipClass === 'FFG' ? 2 : 3;
    const threatTag =
      shipClass === 'CV'
        ? 'TRÄGER · SAM+CIWS'
        : shipClass === 'DDG'
          ? 'SAM+CIWS'
          : shipClass === 'FFG'
            ? 'SAM/CIWS'
            : 'UNARMED';
    const hasSam = shipClass === 'CV' || shipClass === 'DDG' || shipClass === 'FFG';
    const samMaxRangeM =
      shipClass === 'CV'
        ? CV_SAM_MAX_RANGE_M
        : shipClass === 'DDG'
          ? DDG_SAM_MAX_RANGE_M
          : FFG_SAM_MAX_RANGE_M;
    const samCooldownMin = shipClass === 'CV' ? 15.0 : shipClass === 'DDG' ? 16.0 : 20.0;
    const samCooldownMax = shipClass === 'CV' ? 21.0 : shipClass === 'DDG' ? 22.0 : 26.0;
    const samLockDuration = shipClass === 'CV' ? 2.1 : shipClass === 'DDG' ? 2.2 : 2.6;

    let radarMesh: THREE.Mesh | null = null;
    let ciwsTurretPivot: THREE.Group | null = null;
    const ciwsLocalOffset = new THREE.Vector3(
      shipClass === 'CV' ? 25.0 : 0,
      shipClass === 'CV' ? 21.5 : shipClass === 'DDG' ? 15.2 : 11.4,
      shipClass === 'CV' ? -48.0 : shipClass === 'DDG' ? 26 : 16
    );
    const vlsLocalOffset = new THREE.Vector3(
      shipClass === 'CV' ? 24.0 : 0,
      shipClass === 'CV' ? 19.5 : shipClass === 'DDG' ? 8.4 : 6.4,
      shipClass === 'CV' ? 22.0 : shipClass === 'DDG' ? -44 : -26
    );
    const fireLocalOffset = new THREE.Vector3(
      0,
      shipClass === 'CV' ? 21.0 : shipClass === 'CARGO' ? 14.5 : 13.0,
      shipClass === 'CV' ? -18.0 : shipClass === 'CARGO' ? 6.0 : -4.0
    );

    if (shipClass === 'CV') {
      const hullMesh = new THREE.Mesh(this.buildCarrierHull(), this.hullMat);
      hullMesh.castShadow = false;
      hullMesh.receiveShadow = false;
      root.add(hullMesh);

      radarMesh = new THREE.Mesh(this.buildRadarBar(14.0, 1.8), this.ciwsDomeMat);
      radarMesh.position.set(22.5, 45.2, 10.0);
      root.add(radarMesh);

      ciwsTurretPivot = this.buildCiwsTurret();
      ciwsTurretPivot.position.copy(ciwsLocalOffset);
      root.add(ciwsTurretPivot);
    } else if (shipClass === 'DDG') {
      const hullMesh = new THREE.Mesh(this.buildDestroyerHull(), this.hullMat);
      hullMesh.castShadow = false;
      hullMesh.receiveShadow = false;
      root.add(hullMesh);

      radarMesh = new THREE.Mesh(this.buildRadarBar(12.0, 1.45), this.ciwsDomeMat);
      radarMesh.position.set(0, 27.2, -10);
      root.add(radarMesh);

      ciwsTurretPivot = this.buildCiwsTurret();
      ciwsTurretPivot.position.copy(ciwsLocalOffset);
      root.add(ciwsTurretPivot);
    } else if (shipClass === 'FFG') {
      const hullMesh = new THREE.Mesh(this.buildFrigateHull(), this.hullMat);
      hullMesh.castShadow = false;
      hullMesh.receiveShadow = false;
      root.add(hullMesh);

      radarMesh = new THREE.Mesh(this.buildRadarBar(7.4, 0.95), this.ciwsDomeMat);
      radarMesh.position.set(0, 19.8, -6);
      root.add(radarMesh);

      ciwsTurretPivot = this.buildCiwsTurret();
      ciwsTurretPivot.position.copy(ciwsLocalOffset);
      root.add(ciwsTurretPivot);
    } else {
      const hullMesh = new THREE.Mesh(this.buildCargoHull(id % 2 === 1), this.hullMat);
      hullMesh.castShadow = false;
      hullMesh.receiveShadow = false;
      root.add(hullMesh);
    }

    // 1 merged thermal hot-spot mesh per ship (funnels/stacks/vents) for crisp FLIR signatures
    const thermalMesh = new THREE.Mesh(this.buildThermalParts(shipClass), this.thermalHotMat);
    thermalMesh.castShadow = false;
    thermalMesh.receiveShadow = false;
    root.add(thermalMesh);

    this.group.add(root);

    // Subtle stern wake foam trail (in vfxGroup, excluded from 256px Water reflection pass)
    const wakeMat = this.createWakeMaterial();
    const wakeLen = shipClass === 'CV' ? 360 : shipClass === 'FFG' ? 160 : 210;
    const wakeW = shipClass === 'CV' ? 62 : halfBeam * 2.5;
    const wakeGeo = new THREE.PlaneGeometry(wakeW, wakeLen, 1, 1);
    const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
    wakeMesh.rotation.x = -Math.PI / 2;
    wakeMesh.position.y = 0.14;
    wakeMesh.renderOrder = 2;
    wakeMesh.visible = false;
    this.vfxGroup.add(wakeMesh);

    // Crossed emissive deck fire glow quads (in vfxGroup, zero PointLights!)
    const fireMat = this.createFireGlowMaterial();
    const fireGroup = new THREE.Group();
    const f1 = new THREE.Mesh(this.fireGeo, fireMat);
    f1.renderOrder = 15;
    const f2 = new THREE.Mesh(this.fireGeo, fireMat);
    f2.rotation.y = Math.PI * 0.5;
    f2.renderOrder = 15;
    fireGroup.add(f1, f2);
    fireGroup.visible = false;
    this.vfxGroup.add(fireGroup);

    // Silence unused scratch warnings
    void this.tmpQuat;
    void this.tmpEuler;

    return {
      id,
      shipClass,
      code,
      name,
      priority,
      threatTag,
      active: false,
      sinking: false,
      crippled: false,
      hp: maxHp,
      maxHp,
      halfLength,
      halfBeam,
      hitHeight,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      headingRad: 0,
      formForwardM,
      formRightM,
      phaseSeed: id * 1.9,
      hasSam,
      samMaxRangeM,
      samCooldownMin,
      samCooldownMax,
      samLockDuration,
      samLocking: false,
      samLockTimer: 0,
      samCooldown: 6.0,
      vlsLocalOffset,
      hasCiws,
      baseInterceptChance,
      ciwsLocalOffset,
      ciwsTurretPivot,
      ciwsTargetType: 'NONE',
      ciwsTargetMissileIdx: -1,
      ciwsTrackTime: 0,
      ciwsReacquireTimer: 0,
      ciwsInterceptRolled: false,
      ciwsWillIntercept: false,
      ciwsInterceptRangeM: 450,
      ciwsFireAccum: 0,
      ciwsBurstTimer: 0,
      ciwsBurstCooldown: 1.0,
      ciwsFiring: false,
      carrierSpawnTimer: 0,
      smokeAccum: 0,
      sinkTimer: 0,
      sinkDuration: shipClass === 'CV' ? 16.0 : 12.0,
      sinkRollTargetRad: 0.72,
      sinkPitchTargetRad: 0.14,
      secondaryBlastStage: 0,
      root,
      radarMesh,
      wakeMesh,
      wakeMat,
      fireGroup,
      fireMat,
      fireLocalOffset,
    };
  }

  private buildThermalParts(shipClass: ShipClass): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];
    if (shipClass === 'CV') {
      const funnel = new THREE.BoxGeometry(8.5, 4.2, 16.0);
      funnel.translate(22.5, 34.5, 16.0);
      parts.push({ geo: funnel, color: 0xffffff });
      const deckStrip = new THREE.BoxGeometry(12.0, 0.8, 120.0);
      deckStrip.translate(-4.0, 19.8, -10.0);
      parts.push({ geo: deckStrip, color: 0xffffff });
    } else if (shipClass === 'DDG') {
      for (const fz of [-2, 14]) {
        const cap = new THREE.BoxGeometry(5.8, 1.8, 7.2);
        cap.translate(0, 19.6, fz);
        parts.push({ geo: cap, color: 0xffffff });
      }
      const fwdVent = new THREE.BoxGeometry(6.8, 1.2, 6.2);
      fwdVent.translate(0, 7.6, -44);
      parts.push({ geo: fwdVent, color: 0xffffff });
    } else if (shipClass === 'FFG') {
      const funnel = new THREE.BoxGeometry(4.4, 1.6, 5.4);
      funnel.translate(0, 13.8, 4);
      parts.push({ geo: funnel, color: 0xffffff });
      const aftVent = new THREE.BoxGeometry(4.8, 1.0, 4.2);
      aftVent.translate(0, 10.6, 16);
      parts.push({ geo: aftVent, color: 0xffffff });
    } else {
      const stack = new THREE.BoxGeometry(6.4, 3.6, 7.6);
      stack.translate(0, 24.6, 54);
      parts.push({ geo: stack, color: 0xffffff });
      const boiler = new THREE.BoxGeometry(10.0, 2.2, 8.0);
      boiler.translate(0, 19.6, 48);
      parts.push({ geo: boiler, color: 0xffffff });
    }
    return mergeColoredGeometries(parts);
  }

  private buildCarrierHull(): THREE.BufferGeometry {
    const HULL_GRAY = 0x3b444f;
    const HULL_DARK = 0x262d36;
    const DECK_DARK = 0x1d2229;
    const ISLAND_GRAY = 0x4b5563;
    const MARK_WHITE = 0xdbe4ee;
    const MARK_AMBER = 0xf0a528;
    const JET_DARK = 0x2c3540;
    const parts: ColoredGeoPart[] = [];

    const lowerHull = new THREE.BoxGeometry(42.0, 15.0, 242.0);
    lowerHull.translate(0, 7.5, 4.0);
    parts.push({ geo: lowerHull, color: HULL_DARK });

    const flightDeck = new THREE.BoxGeometry(56.0, 4.2, 260.0);
    flightDeck.translate(0, 17.1, 0);
    parts.push({ geo: flightDeck, color: DECK_DARK });

    const angledDeck = new THREE.BoxGeometry(20.0, 0.35, 165.0);
    angledDeck.rotateY(7 * DEG_TO_RAD);
    angledDeck.translate(-9.5, 19.3, 28.0);
    parts.push({ geo: angledDeck, color: 0x232931 });

    // Bow ski-jump ramp curved upward at -Z
    const skiRamp = new THREE.BoxGeometry(24.0, 3.2, 46.0);
    skiRamp.rotateX(11.5 * DEG_TO_RAD);
    skiRamp.translate(0, 21.8, -108.0);
    parts.push({ geo: skiRamp, color: HULL_GRAY });

    const centerLine = new THREE.BoxGeometry(1.1, 0.16, 150.0);
    centerLine.rotateY(7 * DEG_TO_RAD);
    centerLine.translate(-9.5, 19.52, 28.0);
    parts.push({ geo: centerLine, color: MARK_WHITE });

    const rampLineL = new THREE.BoxGeometry(0.9, 0.18, 44.0);
    rampLineL.rotateX(11.5 * DEG_TO_RAD);
    rampLineL.translate(-9.5, 23.48, -108.0);
    parts.push({ geo: rampLineL, color: MARK_AMBER });

    const rampLineR = new THREE.BoxGeometry(0.9, 0.18, 44.0);
    rampLineR.rotateX(11.5 * DEG_TO_RAD);
    rampLineR.translate(9.5, 23.48, -108.0);
    parts.push({ geo: rampLineR, color: MARK_AMBER });

    const islandBase = new THREE.BoxGeometry(12.0, 14.0, 44.0);
    islandBase.translate(22.5, 26.2, 12.0);
    parts.push({ geo: islandBase, color: ISLAND_GRAY });

    const bridge = new THREE.BoxGeometry(13.5, 5.2, 22.0);
    bridge.translate(22.5, 35.8, 4.0);
    parts.push({ geo: bridge, color: HULL_GRAY });

    const mast = new THREE.BoxGeometry(2.6, 11.5, 2.6);
    mast.translate(22.5, 40.2, 10.0);
    parts.push({ geo: mast, color: HULL_DARK });

    for (const [jx, jz] of [
      [15.0, 74.0],
      [15.0, 96.0],
      [6.0, 110.0],
      [-14.0, 94.0],
    ]) {
      const fus = new THREE.BoxGeometry(2.4, 1.4, 14.0);
      fus.translate(jx, 20.1, jz);
      parts.push({ geo: fus, color: JET_DARK });
      const wng = new THREE.BoxGeometry(10.5, 0.35, 4.2);
      wng.translate(jx, 20.0, jz + 1.0);
      parts.push({ geo: wng, color: JET_DARK });
    }

    const aftCiws = new THREE.BoxGeometry(4.2, 3.2, 4.2);
    aftCiws.translate(-26.0, 18.2, 102.0);
    parts.push({ geo: aftCiws, color: HULL_GRAY });

    return mergeColoredGeometries(parts);
  }

  private buildDestroyerHull(): THREE.BufferGeometry {
    const HULL_GRAY = 0x3e4752;
    const DECK_DARK = 0x282e36;
    const BOOT_DARK = 0x181d24;
    const SUPER_GRAY = 0x525c68;
    const WINDOW_DARK = 0x11171e;
    const PAD_MARK = 0xd6b842;

    const parts: ColoredGeoPart[] = [];

    // 165m dark-gunmetal stealth hull
    const boot = new THREE.BoxGeometry(20.2, 4.2, 136);
    boot.translate(0, -1.2, 6);
    parts.push({ geo: boot, color: BOOT_DARK });

    const mainHull = new THREE.BoxGeometry(21.2, 6.2, 130);
    mainHull.translate(0, 3.4, 8);
    parts.push({ geo: mainHull, color: HULL_GRAY });

    // Pointed flared stealth bow (-Z)
    const bow = new THREE.ConeGeometry(10.6, 36, 4);
    bow.rotateY(Math.PI * 0.25);
    bow.rotateX(-Math.PI / 2);
    bow.scale(1.0, 0.56, 1.0);
    bow.translate(0, 3.8, -72);
    parts.push({ geo: bow, color: HULL_GRAY });

    // Main weather deck
    const deck = new THREE.BoxGeometry(19.8, 0.5, 126);
    deck.translate(0, 6.6, 8);
    parts.push({ geo: deck, color: DECK_DARK });

    // Aft helipad markings
    const pad = new THREE.CylinderGeometry(7.6, 7.6, 0.22, 16);
    pad.translate(0, 6.9, 60);
    parts.push({ geo: pad, color: PAD_MARK });
    const padIn = new THREE.CylinderGeometry(6.6, 6.6, 0.28, 16);
    padIn.translate(0, 6.92, 60);
    parts.push({ geo: padIn, color: DECK_DARK });

    // Forward 5-inch Mk 45 turret + barrel
    const turret = new THREE.BoxGeometry(4.4, 3.0, 5.2);
    turret.translate(0, 8.2, -55);
    parts.push({ geo: turret, color: SUPER_GRAY });
    const barrel = new THREE.CylinderGeometry(0.3, 0.36, 8.4, 6);
    barrel.rotateX(Math.PI / 2);
    barrel.translate(0, 8.5, -60.5);
    parts.push({ geo: barrel, color: BOOT_DARK });

    // Prominent raised forward VLS cell block
    const vls = new THREE.BoxGeometry(8.6, 1.6, 9.6);
    vls.translate(0, 7.4, -44);
    parts.push({ geo: vls, color: DECK_DARK });

    // Forward stealth bridge superstructure
    const superFwd = new THREE.BoxGeometry(15.6, 8.2, 36);
    superFwd.translate(0, 10.6, -15);
    parts.push({ geo: superFwd, color: SUPER_GRAY });

    const bridge = new THREE.BoxGeometry(12.2, 4.6, 15);
    bridge.translate(0, 16.6, -17);
    parts.push({ geo: bridge, color: SUPER_GRAY });

    const winBand = new THREE.BoxGeometry(12.4, 1.2, 4.4);
    winBand.translate(0, 17.3, -22.6);
    parts.push({ geo: winBand, color: WINDOW_DARK });

    // Twin prominent masts (tall forward stealth mast + aft sensor mast)
    const foreMast = new THREE.CylinderGeometry(1.15, 3.0, 10.6, 6);
    foreMast.translate(0, 21.6, -10);
    parts.push({ geo: foreMast, color: SUPER_GRAY });

    const aftMast = new THREE.CylinderGeometry(0.85, 2.1, 8.2, 6);
    aftMast.translate(0, 19.6, 18);
    parts.push({ geo: aftMast, color: SUPER_GRAY });

    // Twin angled exhaust stacks & aft hangar deckhouse
    const hangar = new THREE.BoxGeometry(14.6, 7.2, 28);
    hangar.translate(0, 10.2, 22);
    parts.push({ geo: hangar, color: SUPER_GRAY });

    for (const fz of [-2, 14]) {
      const stack = new THREE.BoxGeometry(6.6, 5.4, 8.0);
      stack.translate(0, 16.2, fz);
      parts.push({ geo: stack, color: HULL_GRAY });
      const soot = new THREE.BoxGeometry(5.2, 0.8, 6.4);
      soot.translate(0, 19.0, fz);
      parts.push({ geo: soot, color: BOOT_DARK });
    }

    return mergeColoredGeometries(parts);
  }

  private buildFrigateHull(): THREE.BufferGeometry {
    const HULL_GRAY = 0x596573;
    const DECK_DARK = 0x353e48;
    const BOOT_DARK = 0x1e252d;
    const SUPER_GRAY = 0x6c7886;
    const WINDOW_DARK = 0x141b22;

    const parts: ColoredGeoPart[] = [];

    // Noticeably sleeker 110m single-mast escort frigate
    const boot = new THREE.BoxGeometry(14.0, 3.2, 90);
    boot.translate(0, -1.0, 4);
    parts.push({ geo: boot, color: BOOT_DARK });

    const hull = new THREE.BoxGeometry(14.8, 4.8, 86);
    hull.translate(0, 2.5, 5);
    parts.push({ geo: hull, color: HULL_GRAY });

    const bow = new THREE.ConeGeometry(7.4, 24, 4);
    bow.rotateY(Math.PI * 0.25);
    bow.rotateX(-Math.PI / 2);
    bow.scale(1.0, 0.56, 1.0);
    bow.translate(0, 2.8, -48);
    parts.push({ geo: bow, color: HULL_GRAY });

    const deck = new THREE.BoxGeometry(13.8, 0.45, 82);
    deck.translate(0, 5.0, 5);
    parts.push({ geo: deck, color: DECK_DARK });

    // Forward gun turret & compact VLS deck
    const turret = new THREE.BoxGeometry(3.2, 2.1, 3.6);
    turret.translate(0, 6.2, -34);
    parts.push({ geo: turret, color: SUPER_GRAY });
    const barrel = new THREE.CylinderGeometry(0.2, 0.26, 5.8, 6);
    barrel.rotateX(Math.PI / 2);
    barrel.translate(0, 6.4, -38.5);
    parts.push({ geo: barrel, color: BOOT_DARK });

    const vls = new THREE.BoxGeometry(5.8, 1.0, 6.0);
    vls.translate(0, 5.6, -26);
    parts.push({ geo: vls, color: DECK_DARK });

    // Single-mast compact superstructure
    const superBox = new THREE.BoxGeometry(11.0, 5.6, 26);
    superBox.translate(0, 8.0, -9);
    parts.push({ geo: superBox, color: SUPER_GRAY });

    const bridge = new THREE.BoxGeometry(9.0, 3.2, 10);
    bridge.translate(0, 12.2, -11);
    parts.push({ geo: bridge, color: SUPER_GRAY });

    const win = new THREE.BoxGeometry(9.2, 0.85, 3.2);
    win.translate(0, 12.8, -14.8);
    parts.push({ geo: win, color: WINDOW_DARK });

    const mast = new THREE.CylinderGeometry(0.78, 2.0, 7.6, 6);
    mast.translate(0, 16.0, -6);
    parts.push({ geo: mast, color: SUPER_GRAY });

    const funnel = new THREE.BoxGeometry(4.6, 3.6, 5.6);
    funnel.translate(0, 11.4, 4);
    parts.push({ geo: funnel, color: HULL_GRAY });

    const hangar = new THREE.BoxGeometry(10.2, 5.0, 17);
    hangar.translate(0, 7.6, 16);
    parts.push({ geo: hangar, color: SUPER_GRAY });

    return mergeColoredGeometries(parts);
  }

  private buildCargoHull(altPalette: boolean): THREE.BufferGeometry {
    const HULL_LOWER = 0x6b2820; // rust-oxide anti-fouling red
    const HULL_UPPER = altPalette ? 0x263440 : 0x2e3e4d;
    const DECK_GRAY = 0x454e56;
    const BRIDGE_WHITE = 0xf0f4f8;
    const WINDOW_DARK = 0x161d24;
    const FUNNEL_COL = altPalette ? 0xe07b22 : 0xc42d2d;
    const CRANE_YELLOW = 0xeab308;

    const parts: ColoredGeoPart[] = [];

    // Wide boxy merchant hull (145m long, 24.4m beam)
    const lower = new THREE.BoxGeometry(23.8, 4.4, 128);
    lower.translate(0, -1.0, 2);
    parts.push({ geo: lower, color: HULL_LOWER });

    const upper = new THREE.BoxGeometry(24.4, 7.8, 132);
    upper.translate(0, 4.5, 0);
    parts.push({ geo: upper, color: HULL_UPPER });

    // Blunt merchant bow (-Z)
    const bow = new THREE.ConeGeometry(12.2, 24, 4);
    bow.rotateY(Math.PI * 0.25);
    bow.rotateX(-Math.PI / 2);
    bow.scale(1.0, 0.72, 1.0);
    bow.translate(0, 4.3, -72);
    parts.push({ geo: bow, color: HULL_UPPER });

    // Main deck
    const deck = new THREE.BoxGeometry(23.6, 0.5, 128);
    deck.translate(0, 8.5, 0);
    parts.push({ geo: deck, color: DECK_GRAY });

    // Tall crisp white aft bridge accommodation tower
    const bridgeBase = new THREE.BoxGeometry(21.0, 12.6, 16.0);
    bridgeBase.translate(0, 14.9, 50);
    parts.push({ geo: bridgeBase, color: BRIDGE_WHITE });

    const bridgeWings = new THREE.BoxGeometry(23.8, 3.2, 6.5);
    bridgeWings.translate(0, 20.6, 46);
    parts.push({ geo: bridgeWings, color: BRIDGE_WHITE });

    const win = new THREE.BoxGeometry(22.8, 1.3, 2.4);
    win.translate(0, 20.8, 43.0);
    parts.push({ geo: win, color: WINDOW_DARK });

    const funnel = new THREE.BoxGeometry(6.2, 6.8, 7.4);
    funnel.translate(0, 24.0, 54);
    parts.push({ geo: funnel, color: FUNNEL_COL });

    // Tall, brightly colored high-contrast ISO shipping container stacks (red/orange/blue/yellow)
    const palette = altPalette
      ? [0x1e6bb8, 0xeab308, 0xd93829, 0xe87a1e]
      : [0xd93829, 0xe87a1e, 0x1e6bb8, 0xeab308];

    const zRows = [-44, -27, -10, 7, 24];
    for (let r = 0; r < zRows.length; r++) {
      const z = zRows[r];
      const tiers = altPalette ? (r % 2 === 0 ? 4 : 3) : (r % 3 === 1 ? 4 : 3);
      for (const lane of [-6.8, 0, 6.8]) {
        const col = palette[(r * 3 + (lane < 0 ? 0 : lane > 0 ? 2 : 1)) % palette.length];
        const h = tiers * 2.9;
        const stack = new THREE.BoxGeometry(6.1, h, 14.2);
        stack.translate(lane, 8.7 + h * 0.5, z);
        parts.push({ geo: stack, color: col });
      }
    }

    // Two yellow cargo deck cranes
    for (const cz of [-18, 15]) {
      const post = new THREE.CylinderGeometry(0.95, 1.15, 11.5, 6);
      post.translate(0, 14.2, cz);
      parts.push({ geo: post, color: CRANE_YELLOW });
      const boom = new THREE.BoxGeometry(1.15, 1.05, 16.0);
      boom.rotateX(-0.35);
      boom.translate(0, 20.6, cz - 5.8);
      parts.push({ geo: boom, color: CRANE_YELLOW });
    }

    return mergeColoredGeometries(parts);
  }

  private buildRadarBar(width: number, height: number): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [
      { geo: new THREE.BoxGeometry(width, height, 0.85), color: 0xd0d8e0 },
      { geo: new THREE.CylinderGeometry(0.45, 0.55, 1.2, 6), color: 0x5c6775 },
    ];
    return mergeColoredGeometries(parts);
  }

  private buildCiwsTurret(): THREE.Group {
    const g = new THREE.Group();
    const domeGeo = new THREE.CylinderGeometry(1.1, 1.2, 2.2, 8);
    domeGeo.translate(0, 1.1, 0);
    const capGeo = new THREE.SphereGeometry(1.1, 8, 6);
    capGeo.translate(0, 2.2, 0);
    const gunGeo = new THREE.BoxGeometry(0.48, 0.48, 3.2);
    gunGeo.translate(0, 1.2, -1.6);

    const mesh = new THREE.Mesh(
      mergeColoredGeometries([
        { geo: domeGeo, color: 0xe6ecf2 },
        { geo: capGeo, color: 0xe6ecf2 },
        { geo: gunGeo, color: 0x1d232b },
      ]),
      this.ciwsDomeMat
    );
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    g.add(mesh);
    return g;
  }

  private createWakeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uBrightness: { value: 0.65 },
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
        uniform float uBrightness;
        varying vec2 vUv;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        void main() {
          float along = 1.0 - vUv.y;
          float halfWidth = mix(0.22, 0.48, along);
          float dist = abs(vUv.x - 0.5);
          float edge = 1.0 - smoothstep(halfWidth * 0.45, halfWidth, dist);
          float fade = smoothstep(0.0, 0.08, along) * (1.0 - smoothstep(0.22, 1.0, along));
          float n = 0.55 + 0.45 * sin(vUv.y * 38.0 + uTime * 2.2 + hash(floor(vUv * 12.0)) * 3.0);
          float twin = exp(-pow((abs(dist - 0.12) / 0.085), 2.0));
          float alpha = edge * fade * (0.35 + twin * 0.4) * n * 0.46 * uBrightness;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(vec3(0.76, 0.87, 0.96), alpha);
        }
      `,
    });
  }

  private createFireGlowMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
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
          vec2 p = vUv - vec2(0.5, 0.18);
          p.x *= 1.6;
          float d = length(p);
          float flick = 0.82 + 0.18 * sin(uTime * 19.0 + vUv.y * 12.0);
          float flame = smoothstep(0.56, 0.0, d) * smoothstep(0.0, 0.15, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
          float alpha = flame * flick * uIntensity * 0.88;
          if (alpha < 0.01) discard;
          vec3 col = mix(vec3(1.0, 0.25, 0.04), vec3(1.0, 0.84, 0.34), flame);
          gl_FragColor = vec4(col * 1.45, alpha);
        }
      `,
    });
  }
}
