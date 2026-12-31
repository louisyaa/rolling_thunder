import * as THREE from 'three';
import type {
  CombatHudSnapshot,
  FlightPhase,
  RadarMissileBlip,
  WeaponMode,
} from '../types';
import type { EnemyManager } from './EnemyManager';

export interface WeaponsSystemCallbacks {
  onGunShake: (intensity: number) => void;
  onMissileLaunch: (kind: 'AIM-9X' | 'AIM-120') => void;
  onFlarePop: () => void;
  onWeaponSwitch: (mode: WeaponMode) => void;
  onPlayerMissileHit: (damage: number, impactPos: THREE.Vector3) => void;
  onPlayerGunHit: (damage: number, impactPos: THREE.Vector3) => void;
  onBulletWhiz: () => void;
  onPlayerMidairCollision: (impactPos: THREE.Vector3) => void;
  onToggleOrSpawnWave: () => void;
}

interface TracerSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
}

interface EnemyTracerSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  whizzed: boolean;
}

interface MissileSlot {
  active: boolean;
  friendly: boolean;
  kind: 'AIM-9X' | 'AIM-120' | 'ENEMY';
  age: number;
  maxLife: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
  maxSpeed: number;
  maxG: number;
  targetBanditId: number | null;
  spoofed: boolean;
  spoofFlareIdx: number;
  checkedFlareMask: number;
  smokeAccum: number;
}

interface FlareSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  smokeAccum: number;
}

interface SmokeParticle {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  sizeStart: number;
  sizeEnd: number;
  alphaMax: number;
  r: number;
  g: number;
  b: number;
}

interface SparkParticle {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  size: number;
}

interface ExplosionSlot {
  active: boolean;
  age: number;
  life: number;
  scale: number;
  pos: THREE.Vector3;
  fireball: THREE.Mesh;
  fireMat: THREE.ShaderMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
}

interface DebrisSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  rotVel: THREE.Vector3;
  scale: THREE.Vector3;
  smokes: boolean;
  smokeAccum: number;
}

const WEAPON_ORDER: WeaponMode[] = ['GUN', 'AIM-9X', 'AIM-120'];
const MAX_GUN_AMMO = 578;
const MAX_AIM9X_AMMO = 4;
const MAX_AIM120_AMMO = 4;
const MAX_FLARES = 36;

const MAX_TRACERS = 96;
const MAX_ENEMY_TRACERS = 96;
const MAX_MISSILES = 12;
const MAX_FLARE_POOL = 30;
const MAX_SMOKE = 220;
const MAX_SPARKS = 180;
const MAX_EXPLOSIONS = 6;
const MAX_DEBRIS = 28;

const MISSILE_COOLDOWN_S = 0.75;
const FLARE_COOLDOWN_COMBAT_S = 0.6;
const FLARE_COOLDOWN_FREE_S = 1.2;

const VULCAN_MUZZLE_VEL = 1050;
const ENEMY_CANNON_MUZZLE_VEL = 980;
const GRAVITY = 9.81;
const M_TO_NM = 1 / 1852;
const MPS_TO_KTS = 1.943844;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

const MUZZLE_OFFSET_LOCAL = new THREE.Vector3(0, 2.38, -7.85);
const LOCAL_Z_AXIS = new THREE.Vector3(0, 0, -1);

/**
 * Pure-JS, 100% WASM-free, strictly GC-pooled Air-to-Air Weapons, Countermeasures & VFX system:
 * - M61A2 20mm Vulcan Cannon (578 rds or ∞ in Combat Mode, instanced tracers, muzzle flash, EEGS lead pipper)
 * - AIM-9X Sidewinder (4 missiles or ∞ in Combat Mode, JHMCS off-boresight ±70°/6km IR lock, Mach 2.8 / 35G ProNav)
 * - AIM-120 AMRAAM (4 missiles or ∞ in Combat Mode, radar lock ±35°/18km, Mach 3.8 lofted ProNav)
 * - Flares & Chaff ([C], 36 total or ∞ in Combat Mode in 6-flare bursts, golden-white burning cores & missile spoofing)
 * - Pooled 3D fireball + shockwave ring explosions, tumbling wreckage debris, shared smoke pool & hit sparks
 */
export class WeaponsSystem {
  public readonly group = new THREE.Group();

  private readonly callbacks: WeaponsSystemCallbacks;

  // Inventory & combat state
  private weaponMode: WeaponMode = 'GUN';
  private gunAmmo = MAX_GUN_AMMO;
  private aim9xAmmo = MAX_AIM9X_AMMO;
  private aim120Ammo = MAX_AIM120_AMMO;
  private flares = MAX_FLARES;
  private infiniteAmmo = false;
  private playerHp = 100;
  private engineFireActive = false;
  private engineFireSmokeAccum = 0;
  private playerDestroyed = false;
  private damageFlashTimer = 0;

  // Input / trigger gating
  private lastPlayerPhase: FlightPhase = 'DECK_READY';
  private triggerHeld = false;
  private triggerBlockedFromLaunch = false;
  private pendingSingleShot = false;
  private pendingTargetCycle = false;
  private pendingFlareBurst = false;

  private gunFireAccum = 0;
  private gunTracerCounter = 0;
  private missileFireCooldown = 0;
  private stationToggle9x = 0;
  private stationToggle120 = 0;
  private flareCooldown = 0;
  private flareBurstRemaining = 0;
  private flareBurstTimer = 0;
  private flareSideToggle = 0;

  // Target lock & seeker state
  private lockedBanditId: number | null = null;
  private irSeekerLocked = false;
  private irGimbalLimited = false;
  private activeEnemyMissileCount = 0;

  // Pre-allocated pools
  private readonly tracers: TracerSlot[] = [];
  private readonly tracerInst: THREE.InstancedMesh;

  private readonly enemyTracers: EnemyTracerSlot[] = [];
  private readonly enemyTracerInst: THREE.InstancedMesh;

  private readonly missiles: MissileSlot[] = [];
  private readonly missileInst: THREE.InstancedMesh;
  private readonly missileGlowInst: THREE.InstancedMesh;
  private readonly missileBlips: RadarMissileBlip[] = [];

  private readonly flareSlots: FlareSlot[] = [];
  private readonly flareInst: THREE.InstancedMesh;
  private readonly flarePositions: Float32Array;
  private readonly flareAlphas: Float32Array;
  private readonly flareSizes: Float32Array;
  private readonly flareGlowGeo: THREE.BufferGeometry;
  private readonly flareGlowPoints: THREE.Points;

  private readonly smokePool: SmokeParticle[] = [];
  private readonly smokePositions: Float32Array;
  private readonly smokeColors: Float32Array;
  private readonly smokeAlphas: Float32Array;
  private readonly smokeSizes: Float32Array;
  private readonly smokeGeo: THREE.BufferGeometry;
  private readonly smokePoints: THREE.Points;

  private readonly sparkPool: SparkParticle[] = [];
  private readonly sparkPositions: Float32Array;
  private readonly sparkAlphas: Float32Array;
  private readonly sparkSizes: Float32Array;
  private readonly sparkGeo: THREE.BufferGeometry;
  private readonly sparkPoints: THREE.Points;

  private readonly explosions: ExplosionSlot[] = [];

  private readonly debrisSlots: DebrisSlot[] = [];
  private readonly debrisInst: THREE.InstancedMesh;

  // Muzzle flash rig (zero dynamic lights — emissive core + additive sprite only)
  private readonly muzzleFlashGroup = new THREE.Group();
  private readonly muzzleFlashMat: THREE.SpriteMaterial;
  private readonly muzzleCoreMat: THREE.MeshBasicMaterial;
  private readonly targetCandidates: number[] = [];
  private prewarmSavedState = {
    tracerCount: 0,
    enemyTracerCount: 0,
    missileCount: 0,
    flareCount: 0,
    debrisCount: 0,
    smokeRange: 0,
    sparkRange: 0,
    flareGlowRange: 0,
  };

  // Scratch math (zero per-frame heap allocations)
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpDebrisQuat = new THREE.Quaternion();
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpLos = new THREE.Vector3();
  private readonly tmpOmega = new THREE.Vector3();
  private readonly tmpLatAcc = new THREE.Vector3();
  private readonly tmpMuzzlePos = new THREE.Vector3();
  private readonly tmpHitPt = new THREE.Vector3();
  private readonly colorFriendlyGlow = new THREE.Color(0xffb84d);
  private readonly colorEnemyGlow = new THREE.Color(0xff3824);
  private readonly colorDebrisChar = new THREE.Color(0x232830);
  private readonly colorDebrisSlate = new THREE.Color(0x4a5562);
  private readonly colorDebrisHot = new THREE.Color(0xc8521c);

  // Reusable HUD snapshot (mutated in-place every frame)
  private readonly snapshot: CombatHudSnapshot = {
    weaponMode: 'GUN',
    gunAmmo: MAX_GUN_AMMO,
    maxGunAmmo: MAX_GUN_AMMO,
    aim9xAmmo: MAX_AIM9X_AMMO,
    maxAim9xAmmo: MAX_AIM9X_AMMO,
    aim120Ammo: MAX_AIM120_AMMO,
    maxAim120Ammo: MAX_AIM120_AMMO,
    flares: MAX_FLARES,
    maxFlares: MAX_FLARES,
    flareCooldown: 0,
    splashCount: 0,
    waveNumber: 1,
    aliveBandits: 0,
    combatEnabled: false,
    infiniteAmmo: false,
    waveBannerText: null,
    waveBannerTimer: 0,
    playerHp: 100,
    maxHp: 100,
    engineFire: false,
    damageFlashTimer: 0,
    vulcanFiring: false,
    lockedBanditId: null,
    lockedPos: { x: 0, y: 0, z: 0 },
    lockedVel: { x: 0, y: 0, z: 0 },
    lockedDistanceM: 0,
    lockedDistanceNm: 0,
    lockedClosureKts: 0,
    lockedOffBoresightDeg: 0,
    lockedInRange: false,
    shootCue: false,
    irSeekerActive: false,
    irSeekerLocked: false,
    irGimbalLimited: false,
    irSeekerWorldDir: { x: 0, y: 0, z: -1 },
    eegsValid: false,
    eegsLeadPos: { x: 0, y: 0, z: 0 },
    missileWarning: false,
    nearestThreatDistM: 99999,
    nearestThreatPos: { x: 0, y: 0, z: 0 },
    rwrLockedByEnemy: false,
    bandits: [],
    missiles: [],
  };

  constructor(callbacks: WeaponsSystemCallbacks) {
    this.callbacks = callbacks;
    this.group.name = 'weapons-and-vfx';

    // 1. M61A2 Vulcan Tracers (InstancedMesh, 1 draw call)
    const tracerGeo = new THREE.BoxGeometry(0.16, 0.16, 7.2);
    const tracerMat = new THREE.MeshBasicMaterial({
      color: 0xffd268,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.tracerInst = new THREE.InstancedMesh(tracerGeo, tracerMat, MAX_TRACERS);
    this.tracerInst.count = 0;
    this.tracerInst.frustumCulled = false;
    this.tracerInst.castShadow = false;
    this.tracerInst.receiveShadow = false;
    this.tracerInst.renderOrder = 15;
    this.group.add(this.tracerInst);
    for (let i = 0; i < MAX_TRACERS; i++) {
      this.tracers.push({
        active: false,
        age: 0,
        life: 2.2,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
      });
    }

    // 1b. Enemy 30mm Cannon Tracers (vivid crimson-red InstancedMesh, 1 draw call)
    const enemyTracerGeo = new THREE.BoxGeometry(0.22, 0.22, 8.8);
    const enemyTracerMat = new THREE.MeshBasicMaterial({
      color: 0xff2e1f,
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.enemyTracerInst = new THREE.InstancedMesh(
      enemyTracerGeo,
      enemyTracerMat,
      MAX_ENEMY_TRACERS
    );
    this.enemyTracerInst.count = 0;
    this.enemyTracerInst.frustumCulled = false;
    this.enemyTracerInst.castShadow = false;
    this.enemyTracerInst.receiveShadow = false;
    this.enemyTracerInst.renderOrder = 15;
    this.group.add(this.enemyTracerInst);
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      this.enemyTracers.push({
        active: false,
        age: 0,
        life: 2.4,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        whizzed: false,
      });
    }

    // 2. Missiles (InstancedMesh body + InstancedMesh rocket motor glow, 2 draw calls)
    const mslBodyGeo = new THREE.CylinderGeometry(0.12, 0.16, 3.6, 8);
    mslBodyGeo.rotateX(Math.PI / 2);
    const mslBodyMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.35,
      metalness: 0.45,
    });
    this.missileInst = new THREE.InstancedMesh(mslBodyGeo, mslBodyMat, MAX_MISSILES);
    this.missileInst.count = 0;
    this.missileInst.frustumCulled = false;
    this.missileInst.castShadow = false;
    this.missileInst.receiveShadow = false;
    this.group.add(this.missileInst);

    const mslGlowGeo = new THREE.ConeGeometry(0.32, 3.2, 8);
    mslGlowGeo.rotateX(Math.PI / 2);
    mslGlowGeo.translate(0, 0, 3.1);
    const mslGlowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.missileGlowInst = new THREE.InstancedMesh(mslGlowGeo, mslGlowMat, MAX_MISSILES);
    this.missileGlowInst.count = 0;
    this.missileGlowInst.frustumCulled = false;
    this.missileGlowInst.castShadow = false;
    this.missileGlowInst.receiveShadow = false;
    this.missileGlowInst.renderOrder = 14;
    // Pre-allocate instanceColor at startup so USE_INSTANCING_COLOR never recompiles on first shot
    for (let i = 0; i < MAX_MISSILES; i++) {
      this.missileGlowInst.setColorAt(i, this.colorFriendlyGlow);
    }
    if (this.missileGlowInst.instanceColor) {
      this.missileGlowInst.instanceColor.needsUpdate = true;
    }
    this.group.add(this.missileGlowInst);

    for (let i = 0; i < MAX_MISSILES; i++) {
      this.missiles.push({
        active: false,
        friendly: true,
        kind: 'AIM-9X',
        age: 0,
        maxLife: 16,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        dir: new THREE.Vector3(0, 0, -1),
        speed: 300,
        maxSpeed: 952,
        maxG: 35,
        targetBanditId: null,
        spoofed: false,
        spoofFlareIdx: -1,
        checkedFlareMask: 0,
        smokeAccum: 0,
      });
      this.missileBlips.push({
        active: false,
        friendly: true,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      });
    }
    this.snapshot.missiles = this.missileBlips;

    // 3. Flares & Chaff (InstancedMesh cores + additive corona Points)
    const flareGeo = new THREE.SphereGeometry(0.45, 8, 6);
    const flareMat = new THREE.MeshBasicMaterial({
      color: 0xfff5cc,
    });
    this.flareInst = new THREE.InstancedMesh(flareGeo, flareMat, MAX_FLARE_POOL);
    this.flareInst.count = 0;
    this.flareInst.frustumCulled = false;
    this.flareInst.castShadow = false;
    this.flareInst.receiveShadow = false;
    this.group.add(this.flareInst);

    this.flarePositions = new Float32Array(MAX_FLARE_POOL * 3);
    this.flareAlphas = new Float32Array(MAX_FLARE_POOL);
    this.flareSizes = new Float32Array(MAX_FLARE_POOL);
    this.flareGlowGeo = new THREE.BufferGeometry();
    this.flareGlowGeo.setAttribute('position', new THREE.BufferAttribute(this.flarePositions, 3));
    this.flareGlowGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.flareAlphas, 1));
    this.flareGlowGeo.setAttribute('aSize', new THREE.BufferAttribute(this.flareSizes, 1));
    this.flareGlowGeo.setDrawRange(0, 0);
    const flareGlowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute float aSize;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (420.0 / max(-mvPos.z, 2.0)), 2.0, 38.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.01) discard;
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float glow = pow(1.0 - d, 1.8);
          vec3 col = mix(vec3(1.0, 0.72, 0.25), vec3(1.0, 0.98, 0.85), glow);
          gl_FragColor = vec4(col * 1.35, glow * vAlpha);
        }
      `,
    });
    this.flareGlowPoints = new THREE.Points(this.flareGlowGeo, flareGlowMat);
    this.flareGlowPoints.frustumCulled = false;
    this.flareGlowPoints.renderOrder = 15;
    this.group.add(this.flareGlowPoints);

    for (let i = 0; i < MAX_FLARE_POOL; i++) {
      this.flareSlots.push({
        active: false,
        age: 0,
        life: 3.5,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        smokeAccum: 0,
      });
    }

    // 4. Shared Smoke Pool (supports BOTH white missile/flare smoke & dark explosion/damage smoke)
    this.smokePositions = new Float32Array(MAX_SMOKE * 3);
    this.smokeColors = new Float32Array(MAX_SMOKE * 3);
    this.smokeAlphas = new Float32Array(MAX_SMOKE);
    this.smokeSizes = new Float32Array(MAX_SMOKE);
    this.smokeGeo = new THREE.BufferGeometry();
    this.smokeGeo.setAttribute('position', new THREE.BufferAttribute(this.smokePositions, 3));
    this.smokeGeo.setAttribute('aColor', new THREE.BufferAttribute(this.smokeColors, 3));
    this.smokeGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.smokeAlphas, 1));
    this.smokeGeo.setAttribute('aSize', new THREE.BufferAttribute(this.smokeSizes, 1));
    this.smokeGeo.setDrawRange(0, 0);
    const smokeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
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
          gl_PointSize = clamp(aSize * (300.0 / max(-mvPos.z, 2.0)), 0.0, 64.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.008) discard;
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float soft = pow(1.0 - d, 1.65);
          gl_FragColor = vec4(vColor, soft * vAlpha);
        }
      `,
    });
    this.smokePoints = new THREE.Points(this.smokeGeo, smokeMat);
    this.smokePoints.frustumCulled = false;
    this.smokePoints.renderOrder = 12;
    this.group.add(this.smokePoints);
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokePool.push({
        active: false,
        age: 0,
        life: 1.15,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        sizeStart: 0.85,
        sizeEnd: 5.2,
        alphaMax: 0.42,
        r: 0.9,
        g: 0.92,
        b: 0.95,
      });
    }

    // 5. Shared Additive Spark Pool (cannon hit sparks & explosion embers)
    this.sparkPositions = new Float32Array(MAX_SPARKS * 3);
    this.sparkAlphas = new Float32Array(MAX_SPARKS);
    this.sparkSizes = new Float32Array(MAX_SPARKS);
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.sparkGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.sparkAlphas, 1));
    this.sparkGeo.setAttribute('aSize', new THREE.BufferAttribute(this.sparkSizes, 1));
    this.sparkGeo.setDrawRange(0, 0);
    const sparkMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute float aSize;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (340.0 / max(-mvPos.z, 2.0)), 1.5, 18.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.01) discard;
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float glow = pow(1.0 - d, 1.7);
          gl_FragColor = vec4(1.0, 0.72, 0.28, glow * vAlpha);
        }
      `,
    });
    this.sparkPoints = new THREE.Points(this.sparkGeo, sparkMat);
    this.sparkPoints.frustumCulled = false;
    this.sparkPoints.renderOrder = 16;
    this.group.add(this.sparkPoints);
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkPool.push({
        active: false,
        age: 0,
        life: 0.45,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        size: 1.8,
      });
    }

    // 6. Pooled 3D Explosions (fireball sphere + camera-facing shockwave ring)
    const fireballGeo = new THREE.SphereGeometry(1.0, 14, 10);
    const ringGeo = new THREE.RingGeometry(0.74, 1.0, 28);
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const fireMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          uAgeNorm: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          void main() {
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vNormalView = normalize(normalMatrix * normal);
            vViewDir = normalize(-mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uAgeNorm;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          void main() {
            float ndotv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
            vec3 hot = vec3(1.0, 0.96, 0.72);
            vec3 mid = vec3(1.0, 0.46, 0.08);
            vec3 dark = vec3(0.28, 0.07, 0.03);
            vec3 col = mix(hot, mid, smoothstep(0.05, 0.42, uAgeNorm));
            col = mix(col, dark, smoothstep(0.45, 0.95, uAgeNorm));
            float fade = (1.0 - smoothstep(0.35, 1.0, uAgeNorm)) * smoothstep(0.0, 0.14, ndotv);
            if (fade < 0.01) discard;
            gl_FragColor = vec4(col * 1.45, fade);
          }
        `,
      });
      const fireball = new THREE.Mesh(fireballGeo, fireMat);
      fireball.visible = false;
      fireball.castShadow = false;
      fireball.receiveShadow = false;
      fireball.renderOrder = 16;
      this.group.add(fireball);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffe0a8,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.visible = false;
      ring.castShadow = false;
      ring.receiveShadow = false;
      ring.renderOrder = 17;
      this.group.add(ring);

      this.explosions.push({
        active: false,
        age: 0,
        life: 1.55,
        scale: 1.0,
        pos: new THREE.Vector3(),
        fireball,
        fireMat,
        ring,
        ringMat,
      });
    }

    // 6b. Pooled charred wreckage debris InstancedMesh (1 draw call, pre-allocated instanceColor)
    const debrisGeo = new THREE.DodecahedronGeometry(0.62, 0);
    const debrisMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.42,
    });
    this.debrisInst = new THREE.InstancedMesh(debrisGeo, debrisMat, MAX_DEBRIS);
    this.debrisInst.count = 0;
    this.debrisInst.frustumCulled = false;
    this.debrisInst.castShadow = false;
    this.debrisInst.receiveShadow = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisInst.setColorAt(
        i,
        i < 8 ? this.colorDebrisHot : i % 2 === 0 ? this.colorDebrisChar : this.colorDebrisSlate
      );
      this.debrisSlots.push({
        active: false,
        age: 0,
        life: 6.0,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
        scale: new THREE.Vector3(1, 0.35, 1.4),
        smokes: i < 8,
        smokeAccum: 0,
      });
    }
    if (this.debrisInst.instanceColor) {
      this.debrisInst.instanceColor.needsUpdate = true;
    }
    this.group.add(this.debrisInst);

    // 7. M61A2 Vulcan muzzle flash near F/A-18 nose top-center (ZERO PointLights!)
    this.muzzleFlashMat = new THREE.SpriteMaterial({
      map: this.createGlowTexture(),
      color: 0xffd275,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const muzzleSprite = new THREE.Sprite(this.muzzleFlashMat);
    muzzleSprite.scale.set(2.2, 2.2, 1);
    this.muzzleFlashGroup.add(muzzleSprite);

    this.muzzleCoreMat = new THREE.MeshBasicMaterial({
      color: 0xfff0b0,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const muzzleCore = new THREE.Mesh(new THREE.SphereGeometry(0.32, 6, 5), this.muzzleCoreMat);
    muzzleCore.castShadow = false;
    muzzleCore.receiveShadow = false;
    this.muzzleFlashGroup.add(muzzleCore);
    this.muzzleFlashGroup.visible = false;
    this.group.add(this.muzzleFlashGroup);

    this.bindInput();
  }

  public getSnapshot(): CombatHudSnapshot {
    return this.snapshot;
  }

  public getActiveEnemyMissileCount(): number {
    return this.activeEnemyMissileCount;
  }

  public getLockedBanditId(): number | null {
    return this.lockedBanditId;
  }

  public setPrewarmState(prewarm: boolean): void {
    const s = this.prewarmSavedState;
    if (prewarm) {
      s.tracerCount = this.tracerInst.count;
      s.enemyTracerCount = this.enemyTracerInst.count;
      s.missileCount = this.missileInst.count;
      s.flareCount = this.flareInst.count;
      s.debrisCount = this.debrisInst.count;
      s.smokeRange = this.smokeGeo.drawRange.count;
      s.sparkRange = this.sparkGeo.drawRange.count;
      s.flareGlowRange = this.flareGlowGeo.drawRange.count;

      this.tmpVecA.set(0, -9999, 0);
      this.tmpQuat.identity();
      this.tmpScale.setScalar(0.001);
      this.tmpMat4.compose(this.tmpVecA, this.tmpQuat, this.tmpScale);

      this.tracerInst.setMatrixAt(0, this.tmpMat4);
      this.tracerInst.count = 1;
      this.tracerInst.instanceMatrix.needsUpdate = true;

      this.enemyTracerInst.setMatrixAt(0, this.tmpMat4);
      this.enemyTracerInst.count = 1;
      this.enemyTracerInst.instanceMatrix.needsUpdate = true;

      this.missileInst.setMatrixAt(0, this.tmpMat4);
      this.missileInst.count = 1;
      this.missileInst.instanceMatrix.needsUpdate = true;

      this.missileGlowInst.setMatrixAt(0, this.tmpMat4);
      this.missileGlowInst.count = 1;
      this.missileGlowInst.instanceMatrix.needsUpdate = true;

      this.flareInst.setMatrixAt(0, this.tmpMat4);
      this.flareInst.count = 1;
      this.flareInst.instanceMatrix.needsUpdate = true;

      this.debrisInst.setMatrixAt(0, this.tmpMat4);
      this.debrisInst.count = 1;
      this.debrisInst.instanceMatrix.needsUpdate = true;

      this.smokePositions[0] = 0;
      this.smokePositions[1] = -9999;
      this.smokePositions[2] = 0;
      this.smokeAlphas[0] = 0.01;
      this.smokeSizes[0] = 1.0;
      this.smokeGeo.setDrawRange(0, 1);

      this.sparkPositions[0] = 0;
      this.sparkPositions[1] = -9999;
      this.sparkPositions[2] = 0;
      this.sparkAlphas[0] = 0.01;
      this.sparkSizes[0] = 1.0;
      this.sparkGeo.setDrawRange(0, 1);

      this.flarePositions[0] = 0;
      this.flarePositions[1] = -9999;
      this.flarePositions[2] = 0;
      this.flareAlphas[0] = 0.01;
      this.flareSizes[0] = 1.0;
      this.flareGlowGeo.setDrawRange(0, 1);

      if (this.explosions[0]) {
        this.explosions[0].fireball.visible = true;
        this.explosions[0].ring.visible = true;
      }
      this.muzzleFlashGroup.position.set(0, -9999, 0);
      this.muzzleFlashGroup.visible = true;
    } else {
      this.tracerInst.count = s.tracerCount;
      this.enemyTracerInst.count = s.enemyTracerCount;
      this.missileInst.count = s.missileCount;
      this.missileGlowInst.count = s.missileCount;
      this.flareInst.count = s.flareCount;
      this.debrisInst.count = s.debrisCount;
      this.smokeGeo.setDrawRange(0, s.smokeRange);
      this.sparkGeo.setDrawRange(0, s.sparkRange);
      this.flareGlowGeo.setDrawRange(0, s.flareGlowRange);
      if (this.explosions[0] && !this.explosions[0].active) {
        this.explosions[0].fireball.visible = false;
        this.explosions[0].ring.visible = false;
      }
      this.muzzleFlashGroup.visible = false;
    }
  }

  public disarmTriggerUntilRelease(): void {
    this.triggerHeld = false;
    this.triggerBlockedFromLaunch = true;
    this.pendingSingleShot = false;
  }

  public replenishAll(): void {
    this.gunAmmo = MAX_GUN_AMMO;
    this.aim9xAmmo = MAX_AIM9X_AMMO;
    this.aim120Ammo = MAX_AIM120_AMMO;
    this.flares = MAX_FLARES;
    this.playerHp = 100;
    this.engineFireActive = false;
    this.engineFireSmokeAccum = 0;
  }

  public syncPlayerHealth(hp: number, engineFire: boolean, flashDuration = 0): void {
    this.playerHp = hp;
    this.engineFireActive = engineFire;
    if (flashDuration > 0) {
      this.damageFlashTimer = Math.max(this.damageFlashTimer, flashDuration);
    }
  }

  public setPlayerDestroyed(destroyed: boolean): void {
    this.playerDestroyed = destroyed;
    if (destroyed) {
      this.engineFireActive = false;
      this.engineFireSmokeAccum = 0;
      this.playerHp = 0;
      this.triggerHeld = false;
      this.muzzleFlashGroup.visible = false;
      this.snapshot.missileWarning = false;
      this.snapshot.rwrLockedByEnemy = false;
      this.damageFlashTimer = 0.95;
    }
  }

  public spawnHitBurst(pos: THREE.Vector3, vel: THREE.Vector3): void {
    this.spawnExplosion(pos, 0.52);
    this.spawnHitSparks(pos, vel);
    for (let i = 0; i < 10; i++) {
      const sp = this.allocateSparkSlot();
      if (!sp) break;
      sp.active = true;
      sp.age = 0;
      sp.life = 0.3 + Math.random() * 0.3;
      sp.pos.copy(pos);
      sp.vel.set(
        vel.x * 0.28 + (Math.random() - 0.5) * 180,
        vel.y * 0.28 + (Math.random() - 0.4) * 160,
        vel.z * 0.28 + (Math.random() - 0.5) * 180
      );
      sp.size = 1.8 + Math.random() * 2.2;
    }
  }

  public spawnPlayerWreckageExplosion(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    isOcean: boolean
  ): void {
    // Primary massive fireball + expanding shockwave ring
    this.spawnExplosion(pos, 1.45);

    // Offset secondary fireball for layered volume
    this.tmpVecA.copy(pos).addScaledVector(vel, 0.04);
    this.tmpVecA.y += 2.2;
    this.spawnExplosion(this.tmpVecA, 0.95);

    // Dark billowing fuel-slick smoke ring rising above ocean crash site
    if (isOcean) {
      for (let i = 0; i < 10; i++) {
        const ang = (i / 10) * Math.PI * 2;
        this.tmpVecA.set(pos.x + Math.cos(ang) * 7.5, 2.0, pos.z + Math.sin(ang) * 7.5);
        this.tmpVecB.set(Math.cos(ang) * 8, 9 + Math.random() * 8, Math.sin(ang) * 8);
        this.emitSmokePuff(this.tmpVecA, this.tmpVecB, true, 4.2, 16.0, 2.4);
      }
    }

    // Burst all 28 charred tumbling wreckage chunks outward
    const extraUpKick = isOcean ? 12 : 6;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debrisSlots[i];
      const ang = Math.random() * Math.PI * 2;
      const radial = 16 + Math.random() * 42;
      d.active = true;
      d.age = 0;
      d.life = 5.5 + Math.random() * 3.0;
      d.pos.set(
        pos.x + (Math.random() - 0.5) * 4.5,
        Math.max(1.2, pos.y + (Math.random() - 0.3) * 3.5),
        pos.z + (Math.random() - 0.5) * 4.5
      );
      d.vel.set(
        vel.x * 0.35 + Math.cos(ang) * radial,
        vel.y * 0.35 + 10 + Math.random() * 34 + extraUpKick,
        vel.z * 0.35 + Math.sin(ang) * radial
      );
      d.rot.set(
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2,
        Math.random() * Math.PI * 2
      );
      d.rotVel.set(
        (Math.random() > 0.5 ? 1 : -1) * (3 + Math.random() * 6),
        (Math.random() > 0.5 ? 1 : -1) * (3 + Math.random() * 6),
        (Math.random() > 0.5 ? 1 : -1) * (3 + Math.random() * 6)
      );
      // Varied plate/spar/slab wreckage silhouettes
      const kind = i % 3;
      if (kind === 0) {
        d.scale.set(1.4 + Math.random() * 1.4, 0.2 + Math.random() * 0.16, 0.8 + Math.random() * 1.1);
      } else if (kind === 1) {
        d.scale.set(0.45 + Math.random() * 0.45, 0.4 + Math.random() * 0.4, 1.5 + Math.random() * 1.6);
      } else {
        d.scale.set(0.75 + Math.random() * 0.8, 0.55 + Math.random() * 0.65, 0.75 + Math.random() * 0.9);
      }
      d.smokes = i < 8;
      d.smokeAccum = 0;
    }
  }

  public resetOnCat1(): void {
    this.replenishAll();
    this.playerDestroyed = false;
    this.damageFlashTimer = 0;
    this.gunFireAccum = 0;
    this.gunTracerCounter = 0;
    this.missileFireCooldown = 0;
    this.flareCooldown = 0;
    this.flareBurstRemaining = 0;
    this.flareBurstTimer = 0;
    this.lockedBanditId = null;
    this.irSeekerLocked = false;
    this.irGimbalLimited = false;
    this.activeEnemyMissileCount = 0;
    this.triggerHeld = false;
    this.triggerBlockedFromLaunch = false;
    this.pendingSingleShot = false;
    this.pendingTargetCycle = false;
    this.pendingFlareBurst = false;
    this.muzzleFlashGroup.visible = false;

    for (let i = 0; i < MAX_TRACERS; i++) this.tracers[i].active = false;
    for (let i = 0; i < MAX_MISSILES; i++) {
      this.missiles[i].active = false;
      this.missileBlips[i].active = false;
    }
    for (let i = 0; i < MAX_FLARE_POOL; i++) {
      this.flareSlots[i].active = false;
      this.flareAlphas[i] = 0;
    }
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokePool[i].active = false;
      this.smokeAlphas[i] = 0;
    }
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkPool[i].active = false;
      this.sparkAlphas[i] = 0;
    }
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      this.explosions[i].active = false;
      this.explosions[i].fireball.visible = false;
      this.explosions[i].ring.visible = false;
    }
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisSlots[i].active = false;
      this.debrisSlots[i].smokeAccum = 0;
    }
    this.clearEnemyTracers();
    this.tracerInst.count = 0;
    this.missileInst.count = 0;
    this.missileGlowInst.count = 0;
    this.flareInst.count = 0;
    this.debrisInst.count = 0;
    this.flareGlowGeo.setDrawRange(0, 0);
    this.smokeGeo.setDrawRange(0, 0);
    this.sparkGeo.setDrawRange(0, 0);
  }

  public clearEnemyTracers(): void {
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      this.enemyTracers[i].active = false;
      this.enemyTracers[i].whizzed = false;
    }
    this.enemyTracerInst.count = 0;
  }

  public clearEnemyMissiles(): void {
    for (let i = 0; i < MAX_MISSILES; i++) {
      if (this.missiles[i].active && !this.missiles[i].friendly) {
        this.missiles[i].active = false;
        this.missileBlips[i].active = false;
      }
    }
    this.activeEnemyMissileCount = 0;
  }

  public setCombatMode(enabled: boolean): void {
    this.infiniteAmmo = enabled;
    this.snapshot.combatEnabled = enabled;
    this.snapshot.infiniteAmmo = enabled;
    if (enabled) {
      this.replenishAll();
    } else {
      this.clearEnemyMissiles();
      this.clearEnemyTracers();
      this.lockedBanditId = null;
      this.irSeekerLocked = false;
      this.irGimbalLimited = false;
      this.snapshot.lockedBanditId = null;
      this.snapshot.irSeekerLocked = false;
      this.snapshot.irGimbalLimited = false;
      this.snapshot.missileWarning = false;
      this.snapshot.nearestThreatDistM = 99999;
      this.snapshot.rwrLockedByEnemy = false;
      this.snapshot.shootCue = false;
      this.snapshot.eegsValid = false;
    }
  }

  public spawnEnemyMissile(
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3
  ): void {
    const slot = this.allocateMissileSlot();
    if (!slot) return;
    slot.active = true;
    slot.friendly = false;
    slot.kind = 'ENEMY';
    slot.age = 0;
    slot.maxLife = 18;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(vel);
    slot.dir.copy(dir).normalize();
    slot.speed = Math.max(vel.length(), 300);
    slot.maxSpeed = 815; // Mach 2.4
    slot.maxG = 18;
    slot.targetBanditId = null;
    slot.spoofed = false;
    slot.spoofFlareIdx = -1;
    slot.checkedFlareMask = 0;
    slot.smokeAccum = 0;
  }

  public spawnHitSparks(pos: THREE.Vector3, vel: THREE.Vector3): void {
    for (let i = 0; i < 10; i++) {
      const sp = this.allocateSparkSlot();
      if (!sp) break;
      sp.active = true;
      sp.age = 0;
      sp.life = 0.22 + Math.random() * 0.24;
      sp.pos.copy(pos);
      sp.vel.set(
        vel.x * 0.3 + (Math.random() - 0.5) * 140,
        vel.y * 0.3 + (Math.random() - 0.5) * 140,
        vel.z * 0.3 + (Math.random() - 0.5) * 140
      );
      sp.size = 1.4 + Math.random() * 1.8;
    }
    this.emitSmokePuff(pos, vel, true);
  }

  public spawnExplosion(pos: THREE.Vector3, scale = 1.0): void {
    let slot: ExplosionSlot | null = null;
    let oldest = -1;
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const e = this.explosions[i];
      if (!e.active) {
        slot = e;
        break;
      }
      if (e.age > oldest) {
        oldest = e.age;
        slot = e;
      }
    }
    if (slot) {
      slot.active = true;
      slot.age = 0;
      slot.life = 1.55;
      slot.scale = scale;
      slot.pos.copy(pos);
      slot.fireball.position.copy(pos);
      slot.fireball.visible = true;
      slot.ring.position.copy(pos);
      slot.ring.visible = true;
    }

    // Compact dark debris smoke plume burst (14 puffs)
    for (let i = 0; i < 14; i++) {
      this.tmpVecA.set(
        (Math.random() - 0.5) * 90 * scale,
        (Math.random() - 0.3) * 80 * scale,
        (Math.random() - 0.5) * 90 * scale
      );
      this.emitSmokePuff(pos, this.tmpVecA, true, 3.6 * scale, 13.0 * scale, 1.65);
    }

    // Bright fiery spark burst (20 sparks)
    for (let i = 0; i < 20; i++) {
      const sp = this.allocateSparkSlot();
      if (!sp) break;
      sp.active = true;
      sp.age = 0;
      sp.life = 0.4 + Math.random() * 0.45;
      sp.pos.copy(pos);
      sp.vel.set(
        (Math.random() - 0.5) * 230 * scale,
        (Math.random() - 0.4) * 200 * scale,
        (Math.random() - 0.5) * 230 * scale
      );
      sp.size = 2.0 + Math.random() * 2.2;
    }
  }

  public emitSmokePuff(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    dark: boolean,
    sizeStart?: number,
    sizeEnd?: number,
    life?: number
  ): void {
    let chosen: SmokeParticle | null = null;
    let oldest = -1;
    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this.smokePool[i];
      if (!p.active) {
        chosen = p;
        break;
      }
      if (p.age > oldest) {
        oldest = p.age;
        chosen = p;
      }
    }
    if (!chosen) return;
    chosen.active = true;
    chosen.age = 0;
    chosen.life = life ?? (dark ? 1.55 : 1.15);
    chosen.pos.copy(pos);
    chosen.vel.set(
      vel.x * 0.08 + (Math.random() - 0.5) * 5,
      vel.y * 0.08 + (Math.random() - 0.3) * 5,
      vel.z * 0.08 + (Math.random() - 0.5) * 5
    );
    chosen.sizeStart = sizeStart ?? (dark ? 2.0 : 0.85);
    chosen.sizeEnd = sizeEnd ?? (dark ? 9.5 : 5.2);
    chosen.alphaMax = dark ? 0.54 : 0.4;
    if (dark) {
      chosen.r = 0.14;
      chosen.g = 0.14;
      chosen.b = 0.16;
    } else {
      chosen.r = 0.92;
      chosen.g = 0.94;
      chosen.b = 0.98;
    }
  }

  public update(
    dt: number,
    elapsed: number,
    playerPhase: FlightPhase,
    playerPos: THREE.Vector3,
    playerQuat: THREE.Quaternion,
    playerFwd: THREE.Vector3,
    playerVel: THREE.Vector3,
    aimDirWorld: THREE.Vector3,
    cameraPos: THREE.Vector3,
    enemyManager: EnemyManager,
    rightEngineWorldPos: THREE.Vector3,
    carrierDeckY: number
  ): void {
    this.lastPlayerPhase = playerPhase;
    const isAirborne = playerPhase === 'AIRBORNE';
    const inf = enemyManager.isCombatEnabled();
    this.infiniteAmmo = inf;

    if (this.missileFireCooldown > 0) this.missileFireCooldown = Math.max(0, this.missileFireCooldown - dt);
    if (this.flareCooldown > 0) this.flareCooldown = Math.max(0, this.flareCooldown - dt);
    if (this.damageFlashTimer > 0) this.damageFlashTimer = Math.max(0, this.damageFlashTimer - dt);

    // 1. Handle [T] target cycling
    if (this.pendingTargetCycle) {
      this.pendingTargetCycle = false;
      this.cycleTarget(playerPos, enemyManager);
    }

    // 2. Target Lock & Off-Boresight AIM-9X JHMCS Seeker
    this.updateLockAndSeeker(playerPos, playerFwd, aimDirWorld, enemyManager);

    // 3. Muzzle world position
    this.tmpMuzzlePos.copy(MUZZLE_OFFSET_LOCAL).applyQuaternion(playerQuat).add(playerPos);

    // 4. Firing logic (Vulcan continuous, Missiles single-shot with 0.75s cooldown)
    let vulcanFiring = false;
    if (isAirborne && this.weaponMode === 'GUN' && this.triggerHeld && (inf || this.gunAmmo > 0)) {
      vulcanFiring = true;
      this.gunFireAccum += dt * 60.0; // 60 rds/s ammo -> 20 visual tracers/s
      while (this.gunFireAccum >= 1 && (inf || this.gunAmmo > 0)) {
        this.gunFireAccum -= 1;
        if (!inf) {
          this.gunAmmo -= 1;
        }
        this.gunTracerCounter += 1;
        if (this.gunTracerCounter % 3 === 0) {
          this.spawnTracer(this.tmpMuzzlePos, playerFwd, playerVel);
        }
      }
      this.muzzleFlashGroup.visible = true;
      this.muzzleFlashGroup.position.copy(this.tmpMuzzlePos);
      const flick = 0.72 + 0.55 * Math.abs(Math.sin(elapsed * 95));
      this.muzzleFlashMat.opacity = 0.65 + 0.35 * flick;
      this.muzzleCoreMat.opacity = 0.75 + 0.25 * flick;
      this.callbacks.onGunShake(0.18);
    } else {
      this.gunFireAccum = 0;
      this.muzzleFlashGroup.visible = false;
    }

    if (this.pendingSingleShot) {
      this.pendingSingleShot = false;
      if (isAirborne && this.missileFireCooldown <= 0) {
        if (this.weaponMode === 'AIM-9X' && (inf || this.aim9xAmmo > 0)) {
          this.firePlayerMissile('AIM-9X', playerPos, playerQuat, playerFwd, playerVel, aimDirWorld, inf);
        } else if (this.weaponMode === 'AIM-120' && (inf || this.aim120Ammo > 0)) {
          this.firePlayerMissile('AIM-120', playerPos, playerQuat, playerFwd, playerVel, aimDirWorld, inf);
        }
      }
    }

    // 5. Flares & Chaff ([C] 6-flare burst; 0.6s cooldown in Combat Mode)
    if (this.pendingFlareBurst) {
      this.pendingFlareBurst = false;
      if (isAirborne && (inf || this.flares > 0) && this.flareCooldown <= 0 && this.flareBurstRemaining === 0) {
        this.flareBurstRemaining = inf ? 6 : Math.min(6, this.flares);
        this.flareBurstTimer = 0;
        this.flareCooldown = inf ? FLARE_COOLDOWN_COMBAT_S : FLARE_COOLDOWN_FREE_S;
      }
    }
    if (this.flareBurstRemaining > 0 && isAirborne) {
      this.flareBurstTimer -= dt;
      if (this.flareBurstTimer <= 0 && (inf || this.flares > 0)) {
        this.flareBurstTimer = 0.06;
        this.flareBurstRemaining -= 1;
        if (!inf) {
          this.flares -= 1;
        }
        this.spawnFlare(playerPos, playerQuat, playerVel);
        this.callbacks.onFlarePop();
      }
    }

    // 6. Step tracers, flares, missiles, Hit 1 engine fire smoke/embers, mid-air collision, explosions, debris, smoke & sparks
    this.updateTracers(dt, enemyManager);
    this.updateEnemyTracers(dt, playerPos, playerPhase);
    this.updateFlares(dt);
    this.updateMissiles(dt, playerPos, playerVel, playerPhase, enemyManager);

    // Hit 1 persistent right-engine dark smoke + occasional ember sparks (~20 Hz, zero-alloc)
    if (this.engineFireActive && isAirborne && !this.playerDestroyed) {
      this.engineFireSmokeAccum += dt * 20.0;
      while (this.engineFireSmokeAccum >= 1) {
        this.engineFireSmokeAccum -= 1;
        this.tmpVecA.copy(playerVel).multiplyScalar(0.15).addScaledVector(playerFwd, -18);
        this.tmpVecA.y += 2.4;
        this.emitSmokePuff(rightEngineWorldPos, this.tmpVecA, true, 1.25, 7.6, 1.45);
        if (Math.random() < 0.4) {
          const sp = this.allocateSparkSlot();
          if (sp) {
            sp.active = true;
            sp.age = 0;
            sp.life = 0.28 + Math.random() * 0.27;
            sp.pos.copy(rightEngineWorldPos);
            sp.vel
              .copy(playerVel)
              .multiplyScalar(0.25)
              .addScaledVector(playerFwd, -(28 + Math.random() * 22));
            sp.vel.x += (Math.random() - 0.5) * 14;
            sp.vel.y += (Math.random() - 0.5) * 14;
            sp.vel.z += (Math.random() - 0.5) * 14;
            sp.size = 1.6 + Math.random() * 1.2;
          }
        }
      }
    }

    // Mid-air bandit collision check (zero-alloc)
    if (isAirborne && !this.playerDestroyed) {
      const bandits = enemyManager.getBandits();
      for (let i = 0; i < bandits.length; i++) {
        const b = bandits[i];
        if (!b.active) continue;
        if (playerPos.distanceToSquared(b.pos) <= 13.5 * 13.5) {
          this.tmpHitPt.copy(playerPos).lerp(b.pos, 0.5);
          enemyManager.applyDamage(b.id, 999, b.pos);
          this.callbacks.onPlayerMidairCollision(this.tmpHitPt);
          break;
        }
      }
    }

    this.updateExplosions(dt, cameraPos);
    this.updateDebris(dt, carrierDeckY);
    this.updateSmokePool(dt);
    this.updateSparkPool(dt);

    // 7. Compute EEGS lead-computing gun pipper when bandit locked <= 1.8 km
    const locked = enemyManager.getBanditById(this.lockedBanditId);
    let eegsValid = false;
    if (this.weaponMode === 'GUN' && locked) {
      const dist = locked.pos.distanceTo(this.tmpMuzzlePos);
      if (dist <= 1800) {
        let t = dist / VULCAN_MUZZLE_VEL;
        for (let iter = 0; iter < 2; iter++) {
          this.tmpVecA.set(
            locked.pos.x + (locked.vel.x - playerVel.x) * t,
            locked.pos.y + (locked.vel.y - playerVel.y) * t + 0.5 * GRAVITY * t * t,
            locked.pos.z + (locked.vel.z - playerVel.z) * t
          );
          t = THREE.MathUtils.clamp(this.tmpVecA.distanceTo(this.tmpMuzzlePos) / VULCAN_MUZZLE_VEL, 0.02, 2.4);
        }
        this.snapshot.eegsLeadPos.x = this.tmpVecA.x;
        this.snapshot.eegsLeadPos.y = this.tmpVecA.y;
        this.snapshot.eegsLeadPos.z = this.tmpVecA.z;
        eegsValid = true;
      }
    }

    // 8. Populate reusable CombatHudSnapshot in-place
    const s = this.snapshot;
    s.weaponMode = this.weaponMode;
    s.gunAmmo = this.gunAmmo;
    s.aim9xAmmo = this.aim9xAmmo;
    s.aim120Ammo = this.aim120Ammo;
    s.flares = this.flares;
    s.flareCooldown = this.flareCooldown;
    s.splashCount = enemyManager.getSplashCount();
    s.waveNumber = enemyManager.getWaveNumber();
    s.aliveBandits = enemyManager.getAliveCount();
    s.combatEnabled = enemyManager.isCombatEnabled();
    s.infiniteAmmo = this.infiniteAmmo;
    s.waveBannerText = enemyManager.getWaveBannerText();
    s.waveBannerTimer = enemyManager.getWaveBannerTimer();
    s.playerHp = this.playerHp;
    s.maxHp = 100;
    s.engineFire = this.engineFireActive;
    s.damageFlashTimer = this.damageFlashTimer;
    s.vulcanFiring = vulcanFiring;
    s.lockedBanditId = locked ? locked.id : null;
    s.irSeekerActive = this.weaponMode === 'AIM-9X' && (inf || this.aim9xAmmo > 0);
    s.irSeekerLocked = this.irSeekerLocked;
    s.irGimbalLimited = this.irGimbalLimited;
    s.irSeekerWorldDir.x = aimDirWorld.x;
    s.irSeekerWorldDir.y = aimDirWorld.y;
    s.irSeekerWorldDir.z = aimDirWorld.z;
    s.eegsValid = eegsValid;
    s.rwrLockedByEnemy = enemyManager.isRwrLockedByEnemy();
    s.bandits = enemyManager.getRadarBlips();

    if (locked) {
      this.tmpVecA.subVectors(locked.pos, playerPos);
      const distM = this.tmpVecA.length();
      this.tmpDir.copy(this.tmpVecA).divideScalar(Math.max(distM, 1));
      const relClosureMps = this.tmpVecB.subVectors(playerVel, locked.vel).dot(this.tmpDir);
      const offBore = Math.acos(THREE.MathUtils.clamp(playerFwd.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;

      s.lockedPos.x = locked.pos.x;
      s.lockedPos.y = locked.pos.y;
      s.lockedPos.z = locked.pos.z;
      s.lockedVel.x = locked.vel.x;
      s.lockedVel.y = locked.vel.y;
      s.lockedVel.z = locked.vel.z;
      s.lockedDistanceM = distM;
      s.lockedDistanceNm = distM * M_TO_NM;
      s.lockedClosureKts = relClosureMps * MPS_TO_KTS;
      s.lockedOffBoresightDeg = offBore;

      if (this.weaponMode === 'GUN') {
        s.lockedInRange = distM <= 1800;
        s.shootCue = distM <= 1400 && (inf || this.gunAmmo > 0);
      } else if (this.weaponMode === 'AIM-9X') {
        s.lockedInRange = distM <= 6000 && offBore <= 70;
        s.shootCue = this.irSeekerLocked && (inf || this.aim9xAmmo > 0);
      } else {
        s.lockedInRange = distM <= 18000 && offBore <= 35;
        s.shootCue = s.lockedInRange && (inf || this.aim120Ammo > 0);
      }
    } else {
      s.lockedDistanceM = 0;
      s.lockedDistanceNm = 0;
      s.lockedClosureKts = 0;
      s.lockedOffBoresightDeg = 0;
      s.lockedInRange = false;
      s.shootCue = false;
    }
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('visibilitychange', this.handleVisibility);

    this.tracerInst.geometry.dispose();
    (this.tracerInst.material as THREE.Material).dispose();
    this.enemyTracerInst.geometry.dispose();
    (this.enemyTracerInst.material as THREE.Material).dispose();
    this.missileInst.geometry.dispose();
    (this.missileInst.material as THREE.Material).dispose();
    this.missileGlowInst.geometry.dispose();
    (this.missileGlowInst.material as THREE.Material).dispose();
    this.flareInst.geometry.dispose();
    (this.flareInst.material as THREE.Material).dispose();
    this.debrisInst.geometry.dispose();
    (this.debrisInst.material as THREE.Material).dispose();
    this.flareGlowGeo.dispose();
    (this.flareGlowPoints.material as THREE.Material).dispose();
    this.smokeGeo.dispose();
    (this.smokePoints.material as THREE.Material).dispose();
    this.sparkGeo.dispose();
    (this.sparkPoints.material as THREE.Material).dispose();
    this.muzzleFlashMat.map?.dispose();
    this.muzzleFlashMat.dispose();
    this.muzzleCoreMat.dispose();
    for (let i = 0; i < this.explosions.length; i++) {
      this.explosions[i].fireMat.dispose();
      this.explosions[i].ringMat.dispose();
    }
  }

  private cycleTarget(playerPos: THREE.Vector3, enemyManager: EnemyManager): void {
    const bandits = enemyManager.getBandits();
    const candidates = this.targetCandidates;
    candidates.length = 0;
    for (let i = 0; i < bandits.length; i++) {
      if (bandits[i].active && bandits[i].pos.distanceTo(playerPos) <= 22000) {
        candidates.push(bandits[i].id);
      }
    }
    if (candidates.length === 0) {
      this.lockedBanditId = null;
      return;
    }
    const idx = this.lockedBanditId !== null ? candidates.indexOf(this.lockedBanditId) : -1;
    this.lockedBanditId = candidates[(idx + 1) % candidates.length];
  }

  private updateLockAndSeeker(
    playerPos: THREE.Vector3,
    playerFwd: THREE.Vector3,
    aimDirWorld: THREE.Vector3,
    enemyManager: EnemyManager
  ): void {
    const bandits = enemyManager.getBandits();
    const cur = enemyManager.getBanditById(this.lockedBanditId);
    if (!cur) {
      this.lockedBanditId = null;
    }

    if (this.weaponMode === 'AIM-9X') {
      const aimOffBore = Math.acos(THREE.MathUtils.clamp(aimDirWorld.dot(playerFwd), -1, 1)) * RAD_TO_DEG;
      this.irGimbalLimited = aimOffBore > 70.0;

      let bestId: number | null = null;
      let bestAng = 11.5;
      for (let i = 0; i < bandits.length; i++) {
        const b = bandits[i];
        if (!b.active) continue;
        const dist = b.pos.distanceTo(playerPos);
        if (dist > 6000) continue;
        this.tmpDir.subVectors(b.pos, playerPos).divideScalar(Math.max(dist, 1));
        const offNose = Math.acos(THREE.MathUtils.clamp(playerFwd.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
        if (offNose > 70.0) continue;
        const offAim = Math.acos(THREE.MathUtils.clamp(aimDirWorld.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
        if (offAim <= 11.5) {
          // Slightly prefer current locked target if still inside seeker circle
          const score = b.id === this.lockedBanditId ? offAim - 2.0 : offAim;
          if (score < bestAng) {
            bestAng = score;
            bestId = b.id;
          }
        }
      }

      if (bestId !== null) {
        this.irSeekerLocked = true;
        this.lockedBanditId = bestId;
      } else {
        this.irSeekerLocked = false;
        if (this.lockedBanditId === null) {
          this.autoAcquireClosest(playerPos, playerFwd, enemyManager, 60.0, 12000);
        }
      }
      return;
    }

    this.irSeekerLocked = false;
    this.irGimbalLimited = false;

    if (this.weaponMode === 'AIM-120') {
      if (cur && cur.pos.distanceTo(playerPos) <= 18000) {
        return;
      }
      this.autoAcquireClosest(playerPos, playerFwd, enemyManager, 35.0, 18000);
    } else {
      // GUN mode: auto-track closest bandit within 45° / 4 km if none locked
      if (cur && cur.pos.distanceTo(playerPos) <= 4500) {
        return;
      }
      this.autoAcquireClosest(playerPos, playerFwd, enemyManager, 45.0, 4000);
    }
  }

  private autoAcquireClosest(
    playerPos: THREE.Vector3,
    playerFwd: THREE.Vector3,
    enemyManager: EnemyManager,
    maxConeDeg: number,
    maxRangeM: number
  ): void {
    const bandits = enemyManager.getBandits();
    let bestId: number | null = null;
    let bestDist = maxRangeM;
    for (let i = 0; i < bandits.length; i++) {
      const b = bandits[i];
      if (!b.active) continue;
      const dist = b.pos.distanceTo(playerPos);
      if (dist > bestDist) continue;
      this.tmpDir.subVectors(b.pos, playerPos).divideScalar(Math.max(dist, 1));
      const offNose = Math.acos(THREE.MathUtils.clamp(playerFwd.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
      if (offNose <= maxConeDeg) {
        bestDist = dist;
        bestId = b.id;
      }
    }
    this.lockedBanditId = bestId;
  }

  private spawnTracer(
    origin: THREE.Vector3,
    fwd: THREE.Vector3,
    aircraftVel: THREE.Vector3
  ): void {
    let slot: TracerSlot | null = null;
    for (let i = 0; i < MAX_TRACERS; i++) {
      if (!this.tracers[i].active) {
        slot = this.tracers[i];
        break;
      }
    }
    if (!slot) return;

    const spread = 0.0056; // ±0.32°
    this.tmpDir
      .copy(fwd)
      .add(
        this.tmpVecA.set(
          (Math.random() - 0.5) * spread,
          (Math.random() - 0.5) * spread,
          (Math.random() - 0.5) * spread
        )
      )
      .normalize();

    slot.active = true;
    slot.age = 0;
    slot.life = 2.2;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(aircraftVel).addScaledVector(this.tmpDir, VULCAN_MUZZLE_VEL);
  }

  private firePlayerMissile(
    kind: 'AIM-9X' | 'AIM-120',
    playerPos: THREE.Vector3,
    playerQuat: THREE.Quaternion,
    playerFwd: THREE.Vector3,
    playerVel: THREE.Vector3,
    aimDirWorld: THREE.Vector3,
    infiniteAmmo: boolean
  ): void {
    const slot = this.allocateMissileSlot();
    if (!slot) return;

    if (kind === 'AIM-9X') {
      if (!infiniteAmmo) {
        this.aim9xAmmo -= 1;
      }
      const side = this.stationToggle9x % 2 === 0 ? -1 : 1;
      this.stationToggle9x += 1;
      this.tmpVecA.set(side * 6.85, 2.1, 1.4).applyQuaternion(playerQuat).add(playerPos);
      slot.dir.copy(this.irSeekerLocked ? aimDirWorld : playerFwd).normalize();
      slot.maxSpeed = 952; // Mach 2.8
      slot.maxG = 35;
      slot.maxLife = 16;
      slot.targetBanditId = this.irSeekerLocked ? this.lockedBanditId : null;
    } else {
      if (!infiniteAmmo) {
        this.aim120Ammo -= 1;
      }
      const side = this.stationToggle120 % 2 === 0 ? -1 : 1;
      this.stationToggle120 += 1;
      this.tmpVecA.set(side * 2.3, 1.45, 0.8).applyQuaternion(playerQuat).add(playerPos);
      slot.dir.copy(playerFwd).normalize();
      slot.maxSpeed = 1292; // Mach 3.8
      slot.maxG = 30;
      slot.maxLife = 28;
      slot.targetBanditId = this.lockedBanditId;
    }

    slot.active = true;
    slot.friendly = true;
    slot.kind = kind;
    slot.age = 0;
    slot.pos.copy(this.tmpVecA);
    slot.prevPos.copy(this.tmpVecA);
    slot.speed = Math.max(playerVel.length() + 55, 280);
    slot.vel.copy(playerVel).addScaledVector(slot.dir, 55);
    slot.spoofed = false;
    slot.spoofFlareIdx = -1;
    slot.checkedFlareMask = 0;
    slot.smokeAccum = 0;

    this.missileFireCooldown = MISSILE_COOLDOWN_S;
    this.callbacks.onMissileLaunch(kind);
  }

  private spawnFlare(
    playerPos: THREE.Vector3,
    playerQuat: THREE.Quaternion,
    playerVel: THREE.Vector3
  ): void {
    let slot: FlareSlot | null = null;
    let oldest = -1;
    for (let i = 0; i < MAX_FLARE_POOL; i++) {
      const f = this.flareSlots[i];
      if (!f.active) {
        slot = f;
        break;
      }
      if (f.age > oldest) {
        oldest = f.age;
        slot = f;
      }
    }
    if (!slot) return;

    const side = this.flareSideToggle % 2 === 0 ? -1 : 1;
    this.flareSideToggle += 1;

    this.tmpVecA.set(side * 0.85, 1.32, 4.6).applyQuaternion(playerQuat).add(playerPos);
    this.tmpVecB.set(side * (16 + Math.random() * 8), -14 - Math.random() * 6, 8).applyQuaternion(playerQuat);

    slot.active = true;
    slot.age = 0;
    slot.life = 3.5;
    slot.pos.copy(this.tmpVecA);
    slot.vel.copy(playerVel).multiplyScalar(0.88).add(this.tmpVecB);
    slot.smokeAccum = 0;
  }

  private updateTracers(dt: number, enemyManager: EnemyManager): void {
    const bandits = enemyManager.getBandits();
    let count = 0;
    this.tmpScale.set(1, 1, 1);

    for (let i = 0; i < MAX_TRACERS; i++) {
      const t = this.tracers[i];
      if (!t.active) continue;
      t.age += dt;
      if (t.age >= t.life || t.pos.y <= 0.5) {
        t.active = false;
        continue;
      }
      t.prevPos.copy(t.pos);
      t.vel.y -= GRAVITY * dt;
      t.pos.addScaledVector(t.vel, dt);

      // Ray-segment hit test against active bandits (15m radius for crisp gunnery)
      let hit = false;
      for (let j = 0; j < bandits.length; j++) {
        const b = bandits[j];
        if (!b.active) continue;
        const dSq = this.pointToSegmentDistSq(b.pos, t.prevPos, t.pos, this.tmpHitPt);
        if (dSq <= 15.0 * 15.0) {
          enemyManager.applyDamage(b.id, 18, this.tmpHitPt);
          t.active = false;
          hit = true;
          break;
        }
      }
      if (hit) continue;

      this.tmpDir.copy(t.vel).normalize();
      this.tmpQuat.setFromUnitVectors(LOCAL_Z_AXIS, this.tmpDir);
      this.tmpMat4.compose(t.pos, this.tmpQuat, this.tmpScale);
      this.tracerInst.setMatrixAt(count, this.tmpMat4);
      count++;
    }

    this.tracerInst.count = count;
    if (count > 0) {
      this.tracerInst.instanceMatrix.needsUpdate = true;
    }
  }

  public spawnEnemyTracer(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    banditVel: THREE.Vector3
  ): void {
    let slot: EnemyTracerSlot | null = null;
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      if (!this.enemyTracers[i].active) {
        slot = this.enemyTracers[i];
        break;
      }
    }
    if (!slot) {
      let oldest = -1;
      for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
        if (this.enemyTracers[i].age > oldest) {
          oldest = this.enemyTracers[i].age;
          slot = this.enemyTracers[i];
        }
      }
    }
    if (!slot) return;

    // Orthonormal basis around normalized aim direction for realistic ~1.6-2.4° spread cone
    this.tmpDir.copy(dir).normalize();
    if (Math.abs(this.tmpDir.y) < 0.9) {
      this.tmpVecA.set(0, 1, 0);
    } else {
      this.tmpVecA.set(1, 0, 0);
    }
    this.tmpVecB.crossVectors(this.tmpDir, this.tmpVecA).normalize();
    this.tmpVecA.crossVectors(this.tmpVecB, this.tmpDir).normalize();

    const spreadAngle = (0.4 + Math.random() * 1.9) * DEG_TO_RAD;
    const roll = Math.random() * Math.PI * 2;
    const tanSpread = Math.tan(spreadAngle);
    this.tmpDir
      .addScaledVector(this.tmpVecB, Math.cos(roll) * tanSpread)
      .addScaledVector(this.tmpVecA, Math.sin(roll) * tanSpread)
      .normalize();

    slot.active = true;
    slot.age = 0;
    slot.life = 2.4;
    slot.whizzed = false;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(banditVel).addScaledVector(this.tmpDir, ENEMY_CANNON_MUZZLE_VEL);
  }

  private updateEnemyTracers(
    dt: number,
    playerPos: THREE.Vector3,
    playerPhase: FlightPhase
  ): void {
    const canHitPlayer = playerPhase === 'AIRBORNE' && !this.playerDestroyed;
    let count = 0;
    this.tmpScale.set(1, 1, 1);

    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      const t = this.enemyTracers[i];
      if (!t.active) continue;
      t.age += dt;
      if (t.age >= t.life || t.pos.y <= 0.5) {
        t.active = false;
        continue;
      }
      t.prevPos.copy(t.pos);
      t.vel.y -= GRAVITY * dt;
      t.pos.addScaledVector(t.vel, dt);

      if (canHitPlayer) {
        const dSq = this.pointToSegmentDistSq(playerPos, t.prevPos, t.pos, this.tmpHitPt);
        if (dSq <= 9.5 * 9.5) {
          t.active = false;
          this.callbacks.onPlayerGunHit(10, this.tmpHitPt);
          continue;
        }
        if (!t.whizzed && dSq <= 18.0 * 18.0) {
          t.whizzed = true;
          this.callbacks.onBulletWhiz();
        }
      }

      this.tmpDir.copy(t.vel).normalize();
      this.tmpQuat.setFromUnitVectors(LOCAL_Z_AXIS, this.tmpDir);
      this.tmpMat4.compose(t.pos, this.tmpQuat, this.tmpScale);
      this.enemyTracerInst.setMatrixAt(count, this.tmpMat4);
      count++;
    }

    this.enemyTracerInst.count = count;
    if (count > 0) {
      this.enemyTracerInst.instanceMatrix.needsUpdate = true;
    }
  }

  private updateFlares(dt: number): void {
    let count = 0;
    let dirtyGlow = false;
    this.tmpQuat.identity();

    for (let i = 0; i < MAX_FLARE_POOL; i++) {
      const f = this.flareSlots[i];
      if (!f.active) {
        if (this.flareAlphas[i] !== 0) {
          this.flareAlphas[i] = 0;
          dirtyGlow = true;
        }
        continue;
      }
      f.age += dt;
      if (f.age >= f.life || f.pos.y <= 0.5) {
        f.active = false;
        this.flareAlphas[i] = 0;
        dirtyGlow = true;
        continue;
      }

      // Strong air drag + gentle gravity drift
      f.vel.multiplyScalar(Math.exp(-dt * 1.15));
      f.vel.y -= GRAVITY * 0.65 * dt;
      f.pos.addScaledVector(f.vel, dt);

      f.smokeAccum += dt * 22;
      if (f.smokeAccum >= 1) {
        f.smokeAccum = Math.min(f.smokeAccum - 1, 0.99);
        this.emitSmokePuff(f.pos, f.vel, false, 0.9, 4.6, 1.05);
      }

      const burnAlpha = Math.sin(Math.min(1, f.age * 10) * Math.PI * 0.5) * (1 - f.age / f.life);
      this.tmpScale.setScalar(0.85 + 0.35 * burnAlpha);
      this.tmpMat4.compose(f.pos, this.tmpQuat, this.tmpScale);
      this.flareInst.setMatrixAt(count, this.tmpMat4);

      this.flarePositions[count * 3 + 0] = f.pos.x;
      this.flarePositions[count * 3 + 1] = f.pos.y;
      this.flarePositions[count * 3 + 2] = f.pos.z;
      this.flareAlphas[count] = Math.max(0, burnAlpha);
      this.flareSizes[count] = 6.2 * (0.65 + 0.45 * burnAlpha);
      count++;
      dirtyGlow = true;
    }

    this.flareInst.count = count;
    this.flareGlowGeo.setDrawRange(0, count);
    if (count > 0) this.flareInst.instanceMatrix.needsUpdate = true;
    if (dirtyGlow && count > 0) {
      (this.flareGlowGeo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
      (this.flareGlowGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
      (this.flareGlowGeo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private updateMissiles(
    dt: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerPhase: FlightPhase,
    enemyManager: EnemyManager
  ): void {
    const bandits = enemyManager.getBandits();
    let count = 0;
    let enemyActiveCount = 0;
    let nearestThreatDist = 99999;
    let hasThreat = false;
    this.tmpScale.set(1, 1, 1);

    for (let i = 0; i < MAX_MISSILES; i++) {
      const m = this.missiles[i];
      const blip = this.missileBlips[i];
      if (!m.active) {
        blip.active = false;
        continue;
      }

      m.age += dt;
      if (m.age >= m.maxLife || m.pos.y <= 0.5) {
        m.active = false;
        blip.active = false;
        continue;
      }

      m.prevPos.copy(m.pos);
      const accel = m.kind === 'AIM-120' ? 420 : m.kind === 'AIM-9X' ? 380 : 280;
      m.speed = Math.min(m.maxSpeed, m.speed + accel * dt);

      if (m.friendly) {
        const tgt = enemyManager.getBanditById(m.targetBanditId);
        if (tgt) {
          const dist = tgt.pos.distanceTo(m.pos);
          if (dist < 2500) {
            enemyManager.notifyIncomingThreat(tgt.id, m.pos);
          }
          // AIM-120 lofted arc during mid-course (> 4.5 km, age < 5.5s)
          this.tmpVecA.copy(tgt.pos);
          if (m.kind === 'AIM-120' && dist > 4500 && m.age < 5.5) {
            this.tmpVecA.y += Math.min(1400, (dist - 4000) * 0.2);
          }
          this.steerProNav(m, this.tmpVecA, tgt.vel, m.kind === 'AIM-9X' ? 4.2 : 4.0, dt);
        }

        // Move & check proximity fuse against any active bandit
        m.vel.copy(m.dir).multiplyScalar(m.speed);
        m.pos.addScaledVector(m.vel, dt);

        let detonated = false;
        for (let j = 0; j < bandits.length; j++) {
          const b = bandits[j];
          if (!b.active) continue;
          const dSq = this.pointToSegmentDistSq(b.pos, m.prevPos, m.pos, this.tmpHitPt);
          if (dSq <= 22.0 * 22.0) {
            enemyManager.applyDamage(b.id, 120, this.tmpHitPt);
            m.active = false;
            blip.active = false;
            detonated = true;
            break;
          }
        }
        if (detonated) continue;
      } else {
        // Enemy incoming missile
        if (!m.spoofed) {
          const distToPlayer = m.pos.distanceTo(playerPos);
          if (distToPlayer < 2800) {
            // Check active burning flares for decoy spoofing
            for (let fIdx = 0; fIdx < MAX_FLARE_POOL; fIdx++) {
              if (fIdx >= 31) break;
              const bit = 1 << fIdx;
              if ((m.checkedFlareMask & bit) !== 0) continue;
              const fl = this.flareSlots[fIdx];
              if (!fl.active || fl.age > 2.8) continue;
              const dPlayerFlare = fl.pos.distanceTo(playerPos);
              if (dPlayerFlare > 260) continue;
              this.tmpDir.subVectors(fl.pos, m.pos).normalize();
              const offNose = Math.acos(THREE.MathUtils.clamp(m.dir.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
              if (offNose < 50) {
                m.checkedFlareMask |= bit;
                if (Math.random() < 0.34) {
                  m.spoofed = true;
                  m.spoofFlareIdx = fIdx;
                  break;
                }
              }
            }
          }
        }

        if (m.spoofed) {
          const fl = this.flareSlots[m.spoofFlareIdx];
          if (fl && fl.active) {
            this.steerProNav(m, fl.pos, fl.vel, 3.8, dt);
          }
          m.vel.copy(m.dir).multiplyScalar(m.speed);
          m.pos.addScaledVector(m.vel, dt);
          if (fl && fl.active && m.pos.distanceTo(fl.pos) < 26) {
            this.spawnExplosion(m.pos, 0.45);
            m.active = false;
            blip.active = false;
            continue;
          }
        } else {
          this.steerProNav(m, playerPos, playerVel, 3.8, dt);
          m.vel.copy(m.dir).multiplyScalar(m.speed);
          m.pos.addScaledVector(m.vel, dt);

          const distToPlayer = m.pos.distanceTo(playerPos);
          if (distToPlayer < nearestThreatDist) {
            nearestThreatDist = distToPlayer;
            this.snapshot.nearestThreatPos.x = m.pos.x;
            this.snapshot.nearestThreatPos.y = m.pos.y;
            this.snapshot.nearestThreatPos.z = m.pos.z;
            hasThreat = true;
          }
          enemyActiveCount++;

          if (playerPhase === 'AIRBORNE' && !this.playerDestroyed) {
            const dSq = this.pointToSegmentDistSq(playerPos, m.prevPos, m.pos, this.tmpHitPt);
            if (dSq <= 24.0 * 24.0) {
              this.callbacks.onPlayerMissileHit(50, this.tmpHitPt);
              m.active = false;
              blip.active = false;
              continue;
            }
          }
        }
      }

      // Smoke trail puffs (~25 Hz, ~40ms spacing)
      m.smokeAccum += dt * 25;
      if (m.smokeAccum >= 1) {
        m.smokeAccum = Math.min(m.smokeAccum - 1, 0.99);
        this.emitSmokePuff(m.pos, m.vel, false, 0.85, 5.2, 1.15);
      }

      this.tmpQuat.setFromUnitVectors(LOCAL_Z_AXIS, m.dir);
      this.tmpMat4.compose(m.pos, this.tmpQuat, this.tmpScale);
      this.missileInst.setMatrixAt(count, this.tmpMat4);
      this.missileGlowInst.setMatrixAt(count, this.tmpMat4);
      this.missileGlowInst.setColorAt(
        count,
        m.friendly ? this.colorFriendlyGlow : this.colorEnemyGlow
      );
      count++;

      blip.active = true;
      blip.friendly = m.friendly;
      blip.x = m.pos.x;
      blip.y = m.pos.y;
      blip.z = m.pos.z;
      blip.vx = m.vel.x;
      blip.vy = m.vel.y;
      blip.vz = m.vel.z;
    }

    this.activeEnemyMissileCount = enemyActiveCount;
    this.snapshot.missileWarning = hasThreat && playerPhase === 'AIRBORNE';
    this.snapshot.nearestThreatDistM = hasThreat ? nearestThreatDist : 99999;

    this.missileInst.count = count;
    this.missileGlowInst.count = count;
    if (count > 0) {
      this.missileInst.instanceMatrix.needsUpdate = true;
      this.missileGlowInst.instanceMatrix.needsUpdate = true;
      if (this.missileGlowInst.instanceColor) {
        this.missileGlowInst.instanceColor.needsUpdate = true;
      }
    }
  }

  private steerProNav(
    m: MissileSlot,
    tgtPos: THREE.Vector3,
    tgtVel: THREE.Vector3,
    navGain: number,
    dt: number
  ): void {
    this.tmpLos.subVectors(tgtPos, m.pos);
    const dist = this.tmpLos.length();
    if (dist < 1e-2) return;
    this.tmpLos.divideScalar(dist);

    this.tmpVecB.subVectors(tgtVel, m.vel);
    this.tmpOmega.crossVectors(this.tmpLos, this.tmpVecB).divideScalar(Math.max(dist, 20));
    const closingSpeed = Math.max(80, -this.tmpVecB.dot(this.tmpLos));
    this.tmpLatAcc.crossVectors(this.tmpOmega, m.dir).multiplyScalar(navGain * closingSpeed);

    // Clamp lateral acceleration to missile G limit
    const maxAcc = m.maxG * GRAVITY;
    if (this.tmpLatAcc.lengthSq() > maxAcc * maxAcc) {
      this.tmpLatAcc.setLength(maxAcc);
    }

    this.tmpVecC.copy(m.dir).multiplyScalar(m.speed).addScaledVector(this.tmpLatAcc, dt);
    if (this.tmpVecC.lengthSq() > 1e-4) {
      m.dir.copy(this.tmpVecC).normalize();
    }
  }

  private updateExplosions(dt: number, cameraPos: THREE.Vector3): void {
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const e = this.explosions[i];
      if (!e.active) continue;
      e.age += dt;
      if (e.age >= e.life) {
        e.active = false;
        e.fireball.visible = false;
        e.ring.visible = false;
        continue;
      }
      const t = e.age / e.life;
      e.fireMat.uniforms['uAgeNorm'].value = t;
      const fireScale = THREE.MathUtils.lerp(3.0, 38.0, Math.pow(t, 0.45)) * e.scale;
      e.fireball.scale.setScalar(fireScale);

      if (e.age < 0.62) {
        const rt = e.age / 0.62;
        e.ring.visible = true;
        e.ring.lookAt(cameraPos);
        e.ring.scale.setScalar(THREE.MathUtils.lerp(4.0, 92.0, Math.pow(rt, 0.65)) * e.scale);
        e.ringMat.opacity = (1 - rt) * 0.85;
      } else {
        e.ring.visible = false;
      }
    }
  }

  private updateDebris(dt: number, carrierDeckY: number): void {
    let activeCount = 0;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debrisSlots[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.life) {
        d.active = false;
        continue;
      }

      // Gravity + mild air drag
      d.vel.y -= 18.0 * dt;
      d.vel.multiplyScalar(Math.exp(-dt * 0.28));
      d.pos.addScaledVector(d.vel, dt);

      // Gentle splash/stop at ocean surface (and light bounce off carrier deck footprint)
      if (d.pos.y < 0.45) {
        d.pos.y = 0.45;
        d.vel.y = Math.abs(d.vel.y) * 0.22;
        d.vel.x *= 0.65;
        d.vel.z *= 0.65;
        d.rotVel.multiplyScalar(0.75);
      } else if (
        Math.abs(d.pos.x) < 34 &&
        Math.abs(d.pos.z) < 166 &&
        d.pos.y < carrierDeckY + 0.45 &&
        d.pos.y > carrierDeckY - 1.5 &&
        d.vel.y < 0
      ) {
        d.pos.y = carrierDeckY + 0.45;
        d.vel.y = Math.abs(d.vel.y) * 0.35;
        d.vel.x *= 0.72;
        d.vel.z *= 0.72;
        d.rotVel.multiplyScalar(0.78);
      }

      d.rot.x += d.rotVel.x * dt;
      d.rot.y += d.rotVel.y * dt;
      d.rot.z += d.rotVel.z * dt;

      if (d.smokes && d.age < 3.8) {
        d.smokeAccum += dt * 7.5;
        if (d.smokeAccum >= 1) {
          d.smokeAccum -= 1;
          this.emitSmokePuff(d.pos, d.vel, true, 1.35, 6.2, 1.35);
        }
      }

      this.tmpDebrisQuat.setFromEuler(d.rot);
      this.tmpMat4.compose(d.pos, this.tmpDebrisQuat, d.scale);
      this.debrisInst.setMatrixAt(activeCount, this.tmpMat4);
      activeCount++;
    }

    this.debrisInst.count = activeCount;
    if (activeCount > 0) {
      this.debrisInst.instanceMatrix.needsUpdate = true;
    }
  }

  private updateSmokePool(dt: number): void {
    let activeCount = 0;
    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this.smokePool[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      p.vel.multiplyScalar(Math.exp(-dt * 1.4));
      p.vel.y += 1.4 * dt;
      p.pos.addScaledVector(p.vel, dt);

      const t = p.age / p.life;
      this.smokePositions[activeCount * 3 + 0] = p.pos.x;
      this.smokePositions[activeCount * 3 + 1] = p.pos.y;
      this.smokePositions[activeCount * 3 + 2] = p.pos.z;
      this.smokeColors[activeCount * 3 + 0] = p.r;
      this.smokeColors[activeCount * 3 + 1] = p.g;
      this.smokeColors[activeCount * 3 + 2] = p.b;
      this.smokeSizes[activeCount] = THREE.MathUtils.lerp(p.sizeStart, p.sizeEnd, Math.sqrt(t));
      this.smokeAlphas[activeCount] = Math.sin(Math.min(1, t * 6) * Math.PI * 0.5) * (1 - t) * p.alphaMax;
      activeCount++;
    }

    this.smokeGeo.setDrawRange(0, activeCount);
    if (activeCount > 0) {
      (this.smokeGeo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
      (this.smokeGeo.attributes['aColor'] as THREE.BufferAttribute).needsUpdate = true;
      (this.smokeGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
      (this.smokeGeo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private updateSparkPool(dt: number): void {
    let activeCount = 0;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const sp = this.sparkPool[i];
      if (!sp.active) continue;
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.active = false;
        continue;
      }
      sp.vel.y -= GRAVITY * 1.4 * dt;
      sp.pos.addScaledVector(sp.vel, dt);
      const t = sp.age / sp.life;
      this.sparkPositions[activeCount * 3 + 0] = sp.pos.x;
      this.sparkPositions[activeCount * 3 + 1] = sp.pos.y;
      this.sparkPositions[activeCount * 3 + 2] = sp.pos.z;
      this.sparkAlphas[activeCount] = (1 - t) * (1 - t);
      this.sparkSizes[activeCount] = sp.size * (1 - t * 0.5);
      activeCount++;
    }

    this.sparkGeo.setDrawRange(0, activeCount);
    if (activeCount > 0) {
      (this.sparkGeo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
      (this.sparkGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
      (this.sparkGeo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private allocateMissileSlot(): MissileSlot | null {
    for (let i = 0; i < MAX_MISSILES; i++) {
      if (!this.missiles[i].active) return this.missiles[i];
    }
    return null;
  }

  private allocateSparkSlot(): SparkParticle | null {
    for (let i = 0; i < MAX_SPARKS; i++) {
      if (!this.sparkPool[i].active) return this.sparkPool[i];
    }
    return null;
  }

  private pointToSegmentDistSq(
    p: THREE.Vector3,
    a: THREE.Vector3,
    b: THREE.Vector3,
    outClosest: THREE.Vector3
  ): number {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const lenSq = abx * abx + aby * aby + abz * abz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq;
      t = THREE.MathUtils.clamp(t, 0, 1);
    }
    outClosest.set(a.x + abx * t, a.y + aby * t, a.z + abz * t);
    const dx = p.x - outClosest.x;
    const dy = p.y - outClosest.y;
    const dz = p.z - outClosest.z;
    return dx * dx + dy * dy + dz * dz;
  }

  private createGlowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(32, 32, 1, 32, 32, 30);
      grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
      grad.addColorStop(0.28, 'rgba(255, 214, 120, 0.85)');
      grad.addColorStop(0.62, 'rgba(255, 130, 35, 0.3)');
      grad.addColorStop(1.0, 'rgba(255, 90, 10, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private bindInput(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  private handleBlur = (): void => {
    this.triggerHeld = false;
    this.triggerBlockedFromLaunch = false;
  };

  private handleVisibility = (): void => {
    if (document.hidden) {
      this.triggerHeld = false;
      this.triggerBlockedFromLaunch = false;
    }
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }
    if (event.metaKey || event.altKey || event.ctrlKey) return;

    if (event.code === 'Tab' || event.code === 'KeyU') {
      event.preventDefault();
      if (!event.repeat) {
        const idx = WEAPON_ORDER.indexOf(this.weaponMode);
        this.weaponMode = WEAPON_ORDER[(idx + 1) % WEAPON_ORDER.length];
        this.callbacks.onWeaponSwitch(this.weaponMode);
      }
      return;
    }

    if (event.code === 'Space') {
      if (this.lastPlayerPhase === 'AIRBORNE' && !this.triggerBlockedFromLaunch) {
        this.triggerHeld = true;
        if (!event.repeat) {
          this.pendingSingleShot = true;
        }
      }
      return;
    }

    if (event.repeat) return;

    switch (event.code) {
      case 'KeyT':
        this.pendingTargetCycle = true;
        break;
      case 'KeyC':
        this.pendingFlareBurst = true;
        break;
      case 'KeyK':
        this.callbacks.onToggleOrSpawnWave();
        break;
      default:
        break;
    }
  };

  private handleKeyUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space') {
      this.triggerHeld = false;
      this.triggerBlockedFromLaunch = false;
    }
  };
}
