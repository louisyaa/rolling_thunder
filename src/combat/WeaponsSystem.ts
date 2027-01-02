import * as THREE from 'three';
import { SettingsManager } from '../settings/SettingsManager';
import type {
  CameraMode,
  CombatHudSnapshot,
  EnemyMissileKind,
  FlightPhase,
  MissionLoadoutCounts,
  RadarMissileBlip,
  TrainingConfig,
  WeaponMode,
} from '../types';
import type { EnemyFleetManager, HarpoonTrackRef } from './EnemyFleetManager';
import type { EnemyManager } from './EnemyManager';

export interface WeaponsSystemCallbacks {
  onGunShake: (intensity: number) => void;
  onMissileLaunch: (kind: 'AIM-9X' | 'AIM-120' | 'HARPOON') => void;
  onBombDrop: () => void;
  onZuniLaunch: () => void;
  onFlarePop: () => void;
  onWeaponSwitch: (mode: WeaponMode) => void;
  onPlayerMissileHit: (damage: number, impactPos: THREE.Vector3) => void;
  onPlayerGunHit: (damage: number, impactPos: THREE.Vector3) => void;
  onBulletWhiz: () => void;
  onPlayerMidairCollision: (impactPos: THREE.Vector3) => void;
  onNavalExplosion: (pos: THREE.Vector3, intensity: number, isWaterGeyser: boolean) => void;
  onToggleOrSpawnWave: () => void;
  onToggleFleet: () => void;
  onTargetLocked?: () => void;
  onTargetUnlocked?: () => void;
}

interface TracerSlot {
  active: boolean;
  isPlayer: boolean;
  age: number;
  life: number;
  damage: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
}

interface ZuniSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  dir: THREE.Vector3;
  smokeAccum: number;
}

interface EnemyTracerSlot {
  active: boolean;
  isCiws: boolean;
  canHitPlayer: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  whizzed: boolean;
}

interface MissileSlot extends HarpoonTrackRef {
  slotIndex: number;
  active: boolean;
  friendly: boolean;
  kind: 'AIM-9X' | 'AIM-120' | 'HARPOON' | 'ENEMY' | 'SAM' | 'ALLIED_SAM';
  enemyKind: EnemyMissileKind | null;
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
  targetShipId: number | null;
  spoofed: boolean;
  spoofFlareIdx: number;
  checkedFlareMask: number;
  smokeAccum: number;
  isAllied?: boolean;
}

interface BombSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  tumbleRate: THREE.Vector3;
}

interface WaterGeyserSlot {
  active: boolean;
  age: number;
  life: number;
  scale: number;
  pos: THREE.Vector3;
  column: THREE.Mesh;
  columnMat: THREE.ShaderMaterial;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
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
  buoyancy: number;
  rot: number;
  rotSpeed: number;
  r: number;
  g: number;
  b: number;
}

interface FirePuffParticle {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  sizeStart: number;
  sizeEnd: number;
  rot: number;
  rotSpeed: number;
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
  flash: THREE.Mesh;
  flashMat: THREE.MeshBasicMaterial;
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

const WEAPON_ORDER: WeaponMode[] = ['GUN', 'AIM-9X', 'AIM-120', 'HARPOON', 'MK-83', 'ZUNI'];
const MAX_GUN_AMMO = 578;
const MAX_AIM9X_AMMO = 4;
const MAX_AIM120_AMMO = 4;
const MAX_HARPOON_AMMO = 4;
const MAX_MK83_AMMO = 8;
const MAX_ZUNI_AMMO = 16;
const MAX_FLARES = 96;

const MAX_TRACERS = 192;
const MAX_ENEMY_TRACERS = 180;
const MAX_MISSILES = 44;
const MAX_BOMBS = 12;
const MAX_ZUNIS = 40;
const MAX_GEYSERS = 8;
const MAX_FLARE_POOL = 30;
const MAX_SMOKE = 2800;
const MAX_FIRE_PUFFS = 280;
const MAX_SPARKS = 360;
const MAX_EXPLOSIONS = 14;
const MAX_DEBRIS = 32;

const ZUNI_SPEED_ADD = 720.0;
const ZUNI_RIPPLE_INTERVAL_S = 0.14;
const ZUNI_DISPERSION_RAD = 0.5 * (Math.PI / 180);
const ZUNI_DIRECT_SHIP_DMG = 34;
const ZUNI_DIRECT_BANDIT_DMG = 45;
const ZUNI_SPLASH_SHIP_DMG = 14;
const ZUNI_SPLASH_RADIUS_M = 18.0;
const VULCAN_SHIP_DMG = 1.5;

const MISSILE_COOLDOWN_S = 0.75;
const HARPOON_COOLDOWN_S = 0.6;
const BOMB_COOLDOWN_S = 0.35;
const FLARE_COOLDOWN_COMBAT_S = 0.6;
const FLARE_COOLDOWN_FREE_S = 1.2;
const CM_EFFECTIVE_RANGE_M = 3704; // Exact 2.0 NM countermeasure window

const VULCAN_MUZZLE_VEL = 1050;
const ENEMY_CANNON_MUZZLE_VEL = 980;
const CIWS_MUZZLE_VEL = 1150;
const GRAVITY = 9.81;
const M_TO_NM = 1 / 1852;
const MPS_TO_KTS = 1.943844;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

const MUZZLE_OFFSET_LOCAL = new THREE.Vector3(0, 2.38, -7.85);
const LOCAL_Z_AXIS = new THREE.Vector3(0, 0, -1);

/**
 * Pure-JS, 100% WASM-free, strictly GC-pooled Air-to-Air Weapons, Countermeasures & VFX system:
 * - M61A2 20mm Vulcan Cannon (578 rds or ∞, instanced tracers, muzzle flash, EEGS lead pipper, ship strafing)
 * - AIM-9X Sidewinder (JHMCS off-boresight ±70°/6km IR lock, Mach 2.8 / 35G ProNav)
 * - AIM-120 AMRAAM (radar lock ±35°/18km, Mach 3.8 lofted ProNav)
 * - AGM-84 Harpoon (sea-skimming anti-ship missile)
 * - MK-83 1000 lb Iron Bombs (CCIP dive bombing)
 * - LAU-10 ZUNI 127mm Rockets (ripple fire, ballistic CCIP, ship direct & splash damage)
 * - Flares & Chaff ([C], 96 default / configurable in 6-flare bursts)
 * - Pooled 3D fireball + shockwave ring explosions, tumbling wreckage debris, shared smoke pool & hit sparks
 */
export class WeaponsSystem {
  public readonly group = new THREE.Group();

  private readonly callbacks: WeaponsSystemCallbacks;
  private readonly settings: SettingsManager;
  private readonly unsubSettings: () => void;
  private smokeLifeScale = 1.0;
  private smokeRateScale = 1.0;
  private mouseTriggerHeld = false;
  private heldFireCode: string | null = null;

  // Configurable loadout caps (Übungsplatz / Mission defaults)
  private maxGunAmmo = MAX_GUN_AMMO;
  private maxAim9xAmmo = MAX_AIM9X_AMMO;
  private maxAim120Ammo = MAX_AIM120_AMMO;
  private maxHarpoonAmmo = MAX_HARPOON_AMMO;
  private maxMk83Ammo = MAX_MK83_AMMO;
  private maxZuniAmmo = MAX_ZUNI_AMMO;
  private maxFlares = MAX_FLARES;
  private trainingInfiniteAmmo = false;
  private inputEnabled = true;

  // Inventory & combat state
  private weaponMode: WeaponMode = 'GUN';
  private gunAmmo = MAX_GUN_AMMO;
  private aim9xAmmo = MAX_AIM9X_AMMO;
  private aim120Ammo = MAX_AIM120_AMMO;
  private harpoonAmmo = MAX_HARPOON_AMMO;
  private mk83Ammo = MAX_MK83_AMMO;
  private zuniAmmo = MAX_ZUNI_AMMO;
  private flares = MAX_FLARES;
  private infiniteAmmo = false;
  private missionFiniteLoadout = false;
  private playerHp = 100;
  private engineFireActive = false;
  private engineFireSmokeAccum = 0;
  private playerDestroyed = false;
  private damageFlashTimer = 0;

  // Player kinematic evasion state (zero per-frame allocations)
  private prevPlayerRollDeg = 0;
  private readonly prevPlayerVel = new THREE.Vector3();
  private hasPrevPlayerKinematics = false;
  private readonly playerWorldAccel = new THREE.Vector3();
  private playerRollRateDegS = 0;
  private playerBreakingHard = false;
  private playerModEvading = false;
  private evadeGraceTimer = 0;
  private nearestThreatIsSam = false;
  private nearestThreatKind: EnemyMissileKind | null = null;

  // Naval tactical notice banner
  private navalNoticeText: string | null = null;
  private navalNoticeTimer = 0;
  private navalNoticeKind: 'INFO' | 'INTERCEPT' | 'SUNK' | 'ALERT' | 'SUCCESS' = 'INFO';

  // Target aim-to-lock cue feedback
  private lockFeedbackText: string | null = null;
  private lockFeedbackTimer = 0;
  private lockFeedbackKind: 'LOCK' | 'DROP' | 'NONE' = 'NONE';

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
  private bombCooldown = 0;
  private zuniRippleTimer = 0;
  private stationToggle9x = 0;
  private stationToggle120 = 0;
  private stationToggleHarpoon = 0;
  private stationToggleBomb = 0;
  private stationToggleZuni = 0;
  private flareCooldown = 0;
  private flareBurstRemaining = 0;
  private flareBurstTimer = 0;
  private flareSideToggle = 0;

  // Target lock & seeker state
  private lockedBanditId: number | null = null;
  private lockedShipId: number | null = null;
  private irSeekerLocked = false;
  private irGimbalLimited = false;
  private activeEnemyMissileCount = 0;
  private activeNavalSamCount = 0;
  private activeBanditMissileCount = 0;

  // Pre-allocated pools
  private readonly tracers: TracerSlot[] = [];
  private readonly tracerInst: THREE.InstancedMesh;

  private readonly enemyTracers: EnemyTracerSlot[] = [];
  private readonly enemyTracerInst: THREE.InstancedMesh;

  private readonly missiles: MissileSlot[] = [];
  private readonly missileInst: THREE.InstancedMesh;
  private readonly missileGlowInst: THREE.InstancedMesh;
  private readonly missileBlips: RadarMissileBlip[] = [];

  private readonly bombs: BombSlot[] = [];
  private readonly bombInst: THREE.InstancedMesh;

  private readonly zunis: ZuniSlot[] = [];
  private readonly zuniBodyInst: THREE.InstancedMesh;
  private readonly zuniGlowInst: THREE.InstancedMesh;

  private readonly geysers: WaterGeyserSlot[] = [];

  private readonly flareSlots: FlareSlot[] = [];
  private readonly flareInst: THREE.InstancedMesh;
  private readonly flarePositions: Float32Array;
  private readonly flareAlphas: Float32Array;
  private readonly flareSizes: Float32Array;
  private readonly flareGlowGeo: THREE.BufferGeometry;
  private readonly flareGlowPoints: THREE.Points;

  private readonly cloudSpriteTex: THREE.CanvasTexture;
  private readonly glowSpriteTex: THREE.CanvasTexture;

  private readonly smokePool: SmokeParticle[] = [];
  private smokeWriteCursor = 0;
  private readonly smokeInstPos: Float32Array;
  private readonly smokeInstCol: Float32Array;
  private readonly smokeInstParams: Float32Array;
  private readonly smokeInstGeo: THREE.InstancedBufferGeometry;
  private readonly smokeInstMesh: THREE.Mesh;

  private readonly firePuffPool: FirePuffParticle[] = [];
  private firePuffWriteCursor = 0;
  private readonly fireInstPos: Float32Array;
  private readonly fireInstParams: Float32Array;
  private readonly fireInstGeo: THREE.InstancedBufferGeometry;
  private readonly fireInstMesh: THREE.Mesh;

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
  private prewarmSavedState = {
    tracerCount: 0,
    enemyTracerCount: 0,
    missileCount: 0,
    bombCount: 0,
    zuniCount: 0,
    flareCount: 0,
    debrisCount: 0,
    smokeRange: 0,
    fireRange: 0,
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
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpCamLocal = new THREE.Vector3();
  private readonly tmpInvCamQuat = new THREE.Quaternion();
  private readonly colorFriendlyGlow = new THREE.Color(0xffb84d);
  private readonly colorAlliedSamGlow = new THREE.Color(0x5ce8ff);
  private readonly colorHarpoonGlow = new THREE.Color(0xff9e2c);
  private readonly colorEnemyGlow = new THREE.Color(0xff3824);
  private readonly colorSamGlow = new THREE.Color(0xff5a24);
  private readonly colorLrSamGlow = new THREE.Color(0xffc878);
  private readonly colorMrSamGlow = new THREE.Color(0xffe4a8);
  private readonly colorBvrAamGlow = new THREE.Color(0xfff2a6);
  private readonly colorIrAamGlow = new THREE.Color(0xff5c38);
  private readonly colorEnemyTracer = new THREE.Color(0xff2e1f);
  private readonly colorCiwsTracer = new THREE.Color(0xffd26a);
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
    harpoonAmmo: MAX_HARPOON_AMMO,
    maxHarpoonAmmo: MAX_HARPOON_AMMO,
    mk83Ammo: MAX_MK83_AMMO,
    maxMk83Ammo: MAX_MK83_AMMO,
    zuniAmmo: MAX_ZUNI_AMMO,
    maxZuniAmmo: MAX_ZUNI_AMMO,
    flares: MAX_FLARES,
    maxFlares: MAX_FLARES,
    flareCooldown: 0,
    splashCount: 0,
    waveNumber: 1,
    aliveBandits: 0,
    combatEnabled: false,
    fleetEnabled: false,
    aliveShips: 0,
    shipsSunkCount: 0,
    fleetRespawnTimer: 0,
    infiniteAmmo: false,
    waveBannerText: null,
    waveBannerTimer: 0,
    navalNoticeText: null,
    navalNoticeTimer: 0,
    navalNoticeKind: 'INFO',
    ciwsActive: false,
    ciwsNearestDistM: 99999,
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
    lockedShipId: null,
    lockedShipClass: null,
    lockedShipCode: null,
    lockedShipName: null,
    lockedShipPos: { x: 0, y: 0, z: 0 },
    lockedShipDistanceM: 0,
    lockedShipDistanceNm: 0,
    lockedShipInRange: false,
    shipShootCue: false,
    lockedShipHpPct: 100,
    lockedShipCrippled: false,
    lockedShipThreatLabel: null,
    lockedShipPriority: 0,
    ccipValid: false,
    ccipImpactPos: { x: 0, y: 0, z: 0 },
    ccipTimeOfFlight: 0,
    ccipRangeM: 0,
    zuniCcipValid: false,
    zuniCcipImpactPos: { x: 0, y: 0, z: 0 },
    zuniCcipTimeOfFlight: 0,
    zuniCcipRangeM: 0,
    irSeekerActive: false,
    irSeekerLocked: false,
    irGimbalLimited: false,
    irSeekerWorldDir: { x: 0, y: 0, z: -1 },
    eegsValid: false,
    eegsLeadPos: { x: 0, y: 0, z: 0 },
    missileWarning: false,
    nearestThreatDistM: 99999,
    nearestThreatPos: { x: 0, y: 0, z: 0 },
    nearestThreatIsSam: false,
    nearestThreatKind: null,
    playerBreakingHard: false,
    rwrLockedByEnemy: false,
    lockFeedbackText: null,
    lockFeedbackTimer: 0,
    lockFeedbackKind: 'NONE',
    bandits: [],
    ships: [],
    missiles: [],
  };

  constructor(callbacks: WeaponsSystemCallbacks, settings?: SettingsManager) {
    this.callbacks = callbacks;
    this.settings = settings ?? new SettingsManager();
    this.unsubSettings = this.settings.subscribe((s) => {
      this.smokeLifeScale = s.smokeQuality === 'PERFORMANCE' ? 0.5 : 1.0;
      this.smokeRateScale = s.smokeQuality === 'PERFORMANCE' ? 0.6 : 1.0;
    });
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
        isPlayer: true,
        age: 0,
        life: 2.2,
        damage: 18,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
      });
    }

    // 1b. Enemy 30mm Cannon & Phalanx CIWS Tracers (shared InstancedMesh with instanceColor, 1 draw call)
    const enemyTracerGeo = new THREE.BoxGeometry(0.22, 0.22, 8.8);
    const enemyTracerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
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
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      this.enemyTracerInst.setColorAt(i, this.colorEnemyTracer);
    }
    if (this.enemyTracerInst.instanceColor) {
      this.enemyTracerInst.instanceColor.needsUpdate = true;
    }
    this.group.add(this.enemyTracerInst);
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      this.enemyTracers.push({
        active: false,
        isCiws: false,
        canHitPlayer: true,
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
        slotIndex: i,
        active: false,
        friendly: true,
        kind: 'AIM-9X',
        enemyKind: null,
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
        targetShipId: null,
        spoofed: false,
        spoofFlareIdx: -1,
        checkedFlareMask: 0,
        smokeAccum: 0,
      });
      this.missileBlips.push({
        active: false,
        friendly: true,
        isHarpoon: false,
        enemyKind: null,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      });
    }
    this.snapshot.missiles = this.missileBlips;

    // 2b. MK-83 1000 lb Free-Fall Iron Bombs (InstancedMesh, 1 draw call, pure-JS geometry)
    const bombGeo = this.buildMk83Geometry();
    const bombMat = new THREE.MeshStandardMaterial({
      color: 0x3f4a34,
      roughness: 0.72,
      metalness: 0.28,
    });
    this.bombInst = new THREE.InstancedMesh(bombGeo, bombMat, MAX_BOMBS);
    this.bombInst.count = 0;
    this.bombInst.frustumCulled = false;
    this.bombInst.castShadow = false;
    this.bombInst.receiveShadow = false;
    this.group.add(this.bombInst);
    for (let i = 0; i < MAX_BOMBS; i++) {
      this.bombs.push({
        active: false,
        age: 0,
        life: 32,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        tumbleRate: new THREE.Vector3(),
      });
    }

    // 2b2. LAU-10 ZUNI 127mm Unguided Rockets (InstancedMesh body + additive motor flame, 2 draw calls)
    const zuniBodyGeo = new THREE.CylinderGeometry(0.085, 0.095, 2.55, 8);
    zuniBodyGeo.rotateX(Math.PI / 2);
    const zuniBodyMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.42,
      metalness: 0.45,
    });
    this.zuniBodyInst = new THREE.InstancedMesh(zuniBodyGeo, zuniBodyMat, MAX_ZUNIS);
    this.zuniBodyInst.count = 0;
    this.zuniBodyInst.frustumCulled = false;
    this.zuniBodyInst.castShadow = false;
    this.zuniBodyInst.receiveShadow = false;
    this.group.add(this.zuniBodyInst);

    const zuniGlowGeo = new THREE.ConeGeometry(0.24, 2.8, 8);
    zuniGlowGeo.rotateX(Math.PI / 2);
    zuniGlowGeo.translate(0, 0, 2.55);
    const zuniGlowMat = new THREE.MeshBasicMaterial({
      color: 0xffc45e,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.zuniGlowInst = new THREE.InstancedMesh(zuniGlowGeo, zuniGlowMat, MAX_ZUNIS);
    this.zuniGlowInst.count = 0;
    this.zuniGlowInst.frustumCulled = false;
    this.zuniGlowInst.castShadow = false;
    this.zuniGlowInst.receiveShadow = false;
    this.zuniGlowInst.renderOrder = 14;
    this.group.add(this.zuniGlowInst);

    for (let i = 0; i < MAX_ZUNIS; i++) {
      this.zunis.push({
        active: false,
        age: 0,
        life: 11.0,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        dir: new THREE.Vector3(0, 0, -1),
        smokeAccum: 0,
      });
    }

    // 2c. Pooled Water-Geyser Ocean Impact Plumes (for MK-83 splash & ship sinking)
    const geyserColGeo = new THREE.CylinderGeometry(4.5, 13.0, 1.0, 14, 1, true);
    geyserColGeo.translate(0, 0.5, 0);
    const geyserRingGeo = new THREE.RingGeometry(0.55, 1.0, 28);
    geyserRingGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_GEYSERS; i++) {
      const columnMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uAgeNorm: { value: 0 },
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
          uniform float uAgeNorm;
          varying vec2 vUv;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          void main() {
            float ndotv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
            float topFade = 1.0 - smoothstep(0.65, 1.0, vUv.y);
            float baseFade = smoothstep(0.0, 0.08, vUv.y);
            float lifeFade = 1.0 - smoothstep(0.28, 1.0, uAgeNorm);
            float streak = 0.72 + 0.28 * sin(vUv.x * 28.0 + uAgeNorm * 9.0);
            float alpha = topFade * baseFade * lifeFade * streak * smoothstep(0.0, 0.24, ndotv) * 0.85;
            if (alpha < 0.01) discard;
            vec3 col = mix(vec3(0.76, 0.88, 0.96), vec3(0.98, 0.99, 1.0), vUv.y);
            gl_FragColor = vec4(col, alpha);
          }
        `,
      });
      const column = new THREE.Mesh(geyserColGeo, columnMat);
      column.visible = false;
      column.renderOrder = 14;
      this.group.add(column);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xe6f4ff,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(geyserRingGeo, ringMat);
      ring.visible = false;
      ring.renderOrder = 13;
      this.group.add(ring);

      this.geysers.push({
        active: false,
        age: 0,
        life: 2.8,
        scale: 1.0,
        pos: new THREE.Vector3(),
        column,
        columnMat,
        ring,
        ringMat,
      });
    }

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

    // 4. Shared Billboarded Instanced Smoke Pool (2800 soft cloud puffs, 1 draw call, excluded from Water reflection!)
    this.cloudSpriteTex = this.createCloudSpriteTexture();
    this.glowSpriteTex = this.createGlowTexture();

    const baseQuad = new THREE.PlaneGeometry(1, 1);
    this.smokeInstPos = new Float32Array(MAX_SMOKE * 3);
    this.smokeInstCol = new Float32Array(MAX_SMOKE * 3);
    this.smokeInstParams = new Float32Array(MAX_SMOKE * 3); // (sizeM, alpha, rotRad)
    this.smokeInstGeo = new THREE.InstancedBufferGeometry();
    this.smokeInstGeo.index = baseQuad.index;
    this.smokeInstGeo.setAttribute('position', baseQuad.attributes['position']);
    this.smokeInstGeo.setAttribute('uv', baseQuad.attributes['uv']);
    this.smokeInstGeo.setAttribute('aInstPos', new THREE.InstancedBufferAttribute(this.smokeInstPos, 3));
    this.smokeInstGeo.setAttribute('aInstCol', new THREE.InstancedBufferAttribute(this.smokeInstCol, 3));
    this.smokeInstGeo.setAttribute('aInstParams', new THREE.InstancedBufferAttribute(this.smokeInstParams, 3));
    this.smokeInstGeo.instanceCount = 0;

    const smokeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCloudTex: { value: this.cloudSpriteTex },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aInstPos;
        attribute vec3 aInstCol;
        attribute vec3 aInstParams;
        varying vec2 vUv;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vColor = aInstCol;
          vAlpha = aInstParams.y;
          float sz = aInstParams.x;
          float c = cos(aInstParams.z);
          float s = sin(aInstParams.z);
          vec2 local = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * sz;
          vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 worldPos = aInstPos + camRight * local.x + camUp * local.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uCloudTex;
        varying vec2 vUv;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.006) discard;
          vec4 tex = texture2D(uCloudTex, vUv);
          float a = tex.a * vAlpha;
          if (a < 0.006) discard;
          gl_FragColor = vec4(vColor * (0.86 + 0.14 * tex.r), a);
        }
      `,
    });
    this.smokeInstMesh = new THREE.Mesh(this.smokeInstGeo, smokeMat);
    this.smokeInstMesh.frustumCulled = false;
    this.smokeInstMesh.renderOrder = 12;
    this.smokeInstMesh.visible = false;
    this.group.add(this.smokeInstMesh);
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokePool.push({
        active: false,
        age: 0,
        life: 1.5,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        sizeStart: 1.0,
        sizeEnd: 5.0,
        alphaMax: 0.45,
        buoyancy: 0.25,
        rot: 0,
        rotSpeed: 0,
        r: 0.9,
        g: 0.92,
        b: 0.95,
      });
    }

    // 4b. Billowing Blackbody Fireball Cloud Pool (280 puffs, 1 draw call, zero PointLights)
    this.fireInstPos = new Float32Array(MAX_FIRE_PUFFS * 3);
    this.fireInstParams = new Float32Array(MAX_FIRE_PUFFS * 3); // (sizeM, ageNorm, rotRad)
    this.fireInstGeo = new THREE.InstancedBufferGeometry();
    this.fireInstGeo.index = baseQuad.index;
    this.fireInstGeo.setAttribute('position', baseQuad.attributes['position']);
    this.fireInstGeo.setAttribute('uv', baseQuad.attributes['uv']);
    this.fireInstGeo.setAttribute('aInstPos', new THREE.InstancedBufferAttribute(this.fireInstPos, 3));
    this.fireInstGeo.setAttribute('aInstParams', new THREE.InstancedBufferAttribute(this.fireInstParams, 3));
    this.fireInstGeo.instanceCount = 0;

    const firePuffMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCloudTex: { value: this.cloudSpriteTex },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aInstPos;
        attribute vec3 aInstParams;
        varying vec2 vUv;
        varying float vAge;
        void main() {
          vUv = uv;
          vAge = aInstParams.y;
          float sz = aInstParams.x;
          float c = cos(aInstParams.z);
          float s = sin(aInstParams.z);
          vec2 local = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * sz;
          vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 worldPos = aInstPos + camRight * local.x + camUp * local.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uCloudTex;
        varying vec2 vUv;
        varying float vAge;
        void main() {
          vec4 tex = texture2D(uCloudTex, vUv);
          float mask = tex.a;
          if (mask < 0.02) discard;
          // Blackbody cooling ramp: #fff6cc -> #ff8c1a -> #b82a0a -> charred soot
          vec3 cHot = vec3(1.0, 0.96, 0.80);
          vec3 cOrg = vec3(1.0, 0.55, 0.10);
          vec3 cRed = vec3(0.72, 0.16, 0.04);
          vec3 cSoot = vec3(0.11, 0.10, 0.09);
          float heat = clamp(vAge * 1.15 + (1.0 - tex.r) * 0.28, 0.0, 1.0);
          vec3 col = mix(cHot, cOrg, smoothstep(0.0, 0.24, heat));
          col = mix(col, cRed, smoothstep(0.24, 0.58, heat));
          col = mix(col, cSoot, smoothstep(0.58, 0.94, heat));
          float alpha = mask * smoothstep(0.0, 0.05, vAge) * (1.0 - smoothstep(0.55, 1.0, vAge)) * 0.92;
          if (alpha < 0.01) discard;
          float boost = mix(1.85, 1.0, smoothstep(0.0, 0.55, vAge));
          gl_FragColor = vec4(col * boost, alpha);
        }
      `,
    });
    this.fireInstMesh = new THREE.Mesh(this.fireInstGeo, firePuffMat);
    this.fireInstMesh.frustumCulled = false;
    this.fireInstMesh.renderOrder = 15;
    this.fireInstMesh.visible = false;
    this.group.add(this.fireInstMesh);
    for (let i = 0; i < MAX_FIRE_PUFFS; i++) {
      this.firePuffPool.push({
        active: false,
        age: 0,
        life: 1.5,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        sizeStart: 4,
        sizeEnd: 18,
        rot: 0,
        rotSpeed: 0,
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
          gl_PointSize = clamp(aSize * (360.0 / max(-mvPos.z, 2.0)), 1.5, 22.0);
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
          gl_FragColor = vec4(1.0, 0.78, 0.34, glow * vAlpha);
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

    // 6. Pooled Layer-1 Core Detonation Flash & Shockwave Ring (no smooth sphere blobs!)
    const flashGeo = new THREE.PlaneGeometry(1.0, 1.0);
    const ringGeo = new THREE.RingGeometry(0.76, 1.0, 32);
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      const flashMat = new THREE.MeshBasicMaterial({
        map: this.glowSpriteTex,
        color: 0xfff4c2,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const flash = new THREE.Mesh(flashGeo, flashMat);
      flash.visible = false;
      flash.castShadow = false;
      flash.receiveShadow = false;
      flash.renderOrder = 17;
      this.group.add(flash);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xf4ece0,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.visible = false;
      ring.castShadow = false;
      ring.receiveShadow = false;
      ring.renderOrder = 16;
      this.group.add(ring);

      this.explosions.push({
        active: false,
        age: 0,
        life: 0.55,
        scale: 1.0,
        pos: new THREE.Vector3(),
        flash,
        flashMat,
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
        i < 10 ? this.colorDebrisHot : i % 2 === 0 ? this.colorDebrisChar : this.colorDebrisSlate
      );
      this.debrisSlots.push({
        active: false,
        age: 0,
        life: 6.5,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
        scale: new THREE.Vector3(1, 0.35, 1.4),
        smokes: i < 10,
        smokeAccum: 0,
      });
    }
    if (this.debrisInst.instanceColor) {
      this.debrisInst.instanceColor.needsUpdate = true;
    }
    this.group.add(this.debrisInst);

    // 7. M61A2 Vulcan muzzle flash near F/A-18 nose top-center (ZERO PointLights!)
    this.muzzleFlashMat = new THREE.SpriteMaterial({
      map: this.glowSpriteTex,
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

  public getActiveNavalSamCount(): number {
    return this.activeNavalSamCount;
  }

  public getActiveBanditMissileCount(): number {
    return this.activeBanditMissileCount;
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
      s.bombCount = this.bombInst.count;
      s.zuniCount = this.zuniBodyInst.count;
      s.flareCount = this.flareInst.count;
      s.debrisCount = this.debrisInst.count;
      s.smokeRange = this.smokeInstGeo.instanceCount;
      s.fireRange = this.fireInstGeo.instanceCount;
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

      this.bombInst.setMatrixAt(0, this.tmpMat4);
      this.bombInst.count = 1;
      this.bombInst.instanceMatrix.needsUpdate = true;

      this.zuniBodyInst.setMatrixAt(0, this.tmpMat4);
      this.zuniBodyInst.count = 1;
      this.zuniBodyInst.instanceMatrix.needsUpdate = true;

      this.zuniGlowInst.setMatrixAt(0, this.tmpMat4);
      this.zuniGlowInst.count = 1;
      this.zuniGlowInst.instanceMatrix.needsUpdate = true;

      this.flareInst.setMatrixAt(0, this.tmpMat4);
      this.flareInst.count = 1;
      this.flareInst.instanceMatrix.needsUpdate = true;

      this.debrisInst.setMatrixAt(0, this.tmpMat4);
      this.debrisInst.count = 1;
      this.debrisInst.instanceMatrix.needsUpdate = true;

      this.smokeInstPos[0] = 0;
      this.smokeInstPos[1] = -9999;
      this.smokeInstPos[2] = 0;
      this.smokeInstCol[0] = 0.9;
      this.smokeInstCol[1] = 0.9;
      this.smokeInstCol[2] = 0.95;
      this.smokeInstParams[0] = 1.0;
      this.smokeInstParams[1] = 0.01;
      this.smokeInstParams[2] = 0.0;
      this.smokeInstGeo.instanceCount = 1;
      this.smokeInstMesh.visible = true;
      (this.smokeInstGeo.attributes['aInstPos'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      (this.smokeInstGeo.attributes['aInstCol'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      (this.smokeInstGeo.attributes['aInstParams'] as THREE.InstancedBufferAttribute).needsUpdate = true;

      this.fireInstPos[0] = 0;
      this.fireInstPos[1] = -9999;
      this.fireInstPos[2] = 0;
      this.fireInstParams[0] = 1.0;
      this.fireInstParams[1] = 0.1;
      this.fireInstParams[2] = 0.0;
      this.fireInstGeo.instanceCount = 1;
      this.fireInstMesh.visible = true;
      (this.fireInstGeo.attributes['aInstPos'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      (this.fireInstGeo.attributes['aInstParams'] as THREE.InstancedBufferAttribute).needsUpdate = true;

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
        this.explosions[0].flash.visible = true;
        this.explosions[0].ring.visible = true;
      }
      if (this.geysers[0]) {
        this.geysers[0].column.visible = true;
        this.geysers[0].ring.visible = true;
      }
      this.muzzleFlashGroup.position.set(0, -9999, 0);
      this.muzzleFlashGroup.visible = true;
    } else {
      this.tracerInst.count = s.tracerCount;
      this.enemyTracerInst.count = s.enemyTracerCount;
      this.missileInst.count = s.missileCount;
      this.missileGlowInst.count = s.missileCount;
      this.bombInst.count = s.bombCount;
      this.zuniBodyInst.count = s.zuniCount;
      this.zuniGlowInst.count = s.zuniCount;
      this.flareInst.count = s.flareCount;
      this.debrisInst.count = s.debrisCount;
      this.smokeInstGeo.instanceCount = s.smokeRange;
      this.smokeInstMesh.visible = s.smokeRange > 0;
      if (s.smokeRange === 0) {
        this.smokeInstParams[1] = 0;
        (this.smokeInstGeo.attributes['aInstParams'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      }
      this.fireInstGeo.instanceCount = s.fireRange;
      this.fireInstMesh.visible = s.fireRange > 0;
      if (s.fireRange === 0) {
        this.fireInstParams[1] = 1;
        (this.fireInstGeo.attributes['aInstParams'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      }
      this.sparkGeo.setDrawRange(0, s.sparkRange);
      this.flareGlowGeo.setDrawRange(0, s.flareGlowRange);
      if (this.explosions[0] && !this.explosions[0].active) {
        this.explosions[0].flash.visible = false;
        this.explosions[0].ring.visible = false;
      }
      if (this.geysers[0] && !this.geysers[0].active) {
        this.geysers[0].column.visible = false;
        this.geysers[0].ring.visible = false;
      }
      this.muzzleFlashGroup.visible = false;
    }
  }

  public setInputEnabled(enabled: boolean): void {
    this.inputEnabled = enabled;
    if (!enabled) {
      this.triggerHeld = false;
      this.mouseTriggerHeld = false;
      this.heldFireCode = null;
      this.pendingSingleShot = false;
      this.pendingTargetCycle = false;
      this.pendingFlareBurst = false;
    }
  }

  public setMouseTrigger(held: boolean): void {
    if (!held) {
      this.mouseTriggerHeld = false;
      return;
    }
    if (!this.inputEnabled || this.lastPlayerPhase !== 'AIRBORNE' || this.triggerBlockedFromLaunch) {
      return;
    }
    if (!this.mouseTriggerHeld) {
      this.pendingSingleShot = true;
    }
    this.mouseTriggerHeld = true;
  }

  public applyTrainingConfig(cfg: TrainingConfig): void {
    this.maxGunAmmo = cfg.gunAmmo;
    this.maxAim9xAmmo = cfg.aim9xAmmo;
    this.maxAim120Ammo = cfg.aim120Ammo;
    this.maxHarpoonAmmo = cfg.harpoonAmmo;
    this.maxMk83Ammo = cfg.mk83Ammo;
    this.maxZuniAmmo = cfg.zuniAmmo;
    this.maxFlares = cfg.flares;
    this.trainingInfiniteAmmo = cfg.infiniteAmmo;
    this.missionFiniteLoadout = false;
    this.infiniteAmmo = cfg.infiniteAmmo;
    this.resetOnCat1();
  }

  public computeDeckServiceSeconds(playerHp: number, engineFire: boolean): number {
    if (this.infiniteAmmo && playerHp >= 99.9 && !engineFire) {
      return 3.0;
    }
    let sec = 3.0;
    if (!this.infiniteAmmo) {
      sec += Math.max(0, this.maxHarpoonAmmo - this.harpoonAmmo) * 1.5;
      sec += Math.max(0, this.maxAim9xAmmo - this.aim9xAmmo) * 0.7;
      sec += Math.max(0, this.maxAim120Ammo - this.aim120Ammo) * 0.7;
      sec += Math.max(0, this.maxMk83Ammo - this.mk83Ammo) * 0.5;
      sec += Math.max(0, this.maxZuniAmmo - this.zuniAmmo) * 0.15;
      if (this.flares < this.maxFlares || this.gunAmmo < this.maxGunAmmo) {
        sec += 1.0;
      }
    }
    if (playerHp <= 50 || engineFire) {
      sec += 15.0;
    } else if (playerHp < 100) {
      sec += 8.0;
    }
    return Math.min(30.0, sec);
  }

  public disarmTriggerUntilRelease(): void {
    this.triggerHeld = false;
    this.triggerBlockedFromLaunch = true;
    this.pendingSingleShot = false;
  }

  public replenishAll(): void {
    this.gunAmmo = this.maxGunAmmo;
    this.aim9xAmmo = this.maxAim9xAmmo;
    this.aim120Ammo = this.maxAim120Ammo;
    this.harpoonAmmo = this.maxHarpoonAmmo;
    this.mk83Ammo = this.maxMk83Ammo;
    this.zuniAmmo = this.maxZuniAmmo;
    this.flares = this.maxFlares;
    this.playerHp = 100;
    this.engineFireActive = false;
    this.engineFireSmokeAccum = 0;
  }

  private replenishAirToAir(): void {
    this.gunAmmo = this.maxGunAmmo;
    this.aim9xAmmo = this.maxAim9xAmmo;
    this.aim120Ammo = this.maxAim120Ammo;
    this.flares = this.maxFlares;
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
    this.bombCooldown = 0;
    this.zuniRippleTimer = 0;
    this.flareCooldown = 0;
    this.flareBurstRemaining = 0;
    this.flareBurstTimer = 0;
    this.lockedBanditId = null;
    this.lockedShipId = null;
    this.navalNoticeText = null;
    this.navalNoticeTimer = 0;
    this.lockFeedbackText = null;
    this.lockFeedbackTimer = 0;
    this.lockFeedbackKind = 'NONE';
    this.hasPrevPlayerKinematics = false;
    this.playerRollRateDegS = 0;
    this.playerBreakingHard = false;
    this.playerModEvading = false;
    this.evadeGraceTimer = 0;
    this.nearestThreatIsSam = false;
    this.nearestThreatKind = null;
    this.irSeekerLocked = false;
    this.irGimbalLimited = false;
    this.activeEnemyMissileCount = 0;
    this.activeNavalSamCount = 0;
    this.activeBanditMissileCount = 0;
    this.triggerHeld = false;
    this.mouseTriggerHeld = false;
    this.heldFireCode = null;
    this.triggerBlockedFromLaunch = false;
    this.pendingSingleShot = false;
    this.pendingTargetCycle = false;
    this.pendingFlareBurst = false;
    this.muzzleFlashGroup.visible = false;

    for (let i = 0; i < MAX_TRACERS; i++) this.tracers[i].active = false;
    for (let i = 0; i < MAX_MISSILES; i++) {
      this.missiles[i].active = false;
      this.missiles[i].enemyKind = null;
      this.missileBlips[i].active = false;
      this.missileBlips[i].enemyKind = null;
    }
    for (let i = 0; i < MAX_BOMBS; i++) this.bombs[i].active = false;
    for (let i = 0; i < MAX_ZUNIS; i++) this.zunis[i].active = false;
    for (let i = 0; i < MAX_GEYSERS; i++) {
      this.geysers[i].active = false;
      this.geysers[i].column.visible = false;
      this.geysers[i].ring.visible = false;
    }
    for (let i = 0; i < MAX_FLARE_POOL; i++) {
      this.flareSlots[i].active = false;
      this.flareAlphas[i] = 0;
    }
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokePool[i].active = false;
      this.smokeInstParams[i * 3 + 1] = 0;
    }
    for (let i = 0; i < MAX_FIRE_PUFFS; i++) {
      this.firePuffPool[i].active = false;
      this.fireInstParams[i * 3 + 1] = 1;
    }
    this.smokeWriteCursor = 0;
    this.firePuffWriteCursor = 0;
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkPool[i].active = false;
      this.sparkAlphas[i] = 0;
    }
    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      this.explosions[i].active = false;
      this.explosions[i].flash.visible = false;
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
    this.bombInst.count = 0;
    this.zuniBodyInst.count = 0;
    this.zuniGlowInst.count = 0;
    this.flareInst.count = 0;
    this.debrisInst.count = 0;
    this.flareGlowGeo.setDrawRange(0, 0);
    this.smokeInstGeo.instanceCount = 0;
    this.fireInstGeo.instanceCount = 0;
    this.smokeInstMesh.visible = false;
    this.fireInstMesh.visible = false;
    this.sparkGeo.setDrawRange(0, 0);
  }

  /**
   * Immediately clears all lingering smoke, fire puffs, sparks, explosions, geysers & debris
   * (e.g. when opening the Main Menu hero camera so the sky stays crystal clear).
   */
  public clearTransientVfx(): void {
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smokePool[i].active = false;
      this.smokeInstParams[i * 3 + 1] = 0;
    }
    for (let i = 0; i < MAX_FIRE_PUFFS; i++) {
      this.firePuffPool[i].active = false;
      this.fireInstParams[i * 3 + 1] = 1;
    }
    this.smokeWriteCursor = 0;
    this.firePuffWriteCursor = 0;
    this.smokeInstGeo.instanceCount = 0;
    this.fireInstGeo.instanceCount = 0;
    this.smokeInstMesh.visible = false;
    this.fireInstMesh.visible = false;

    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparkPool[i].active = false;
      this.sparkAlphas[i] = 0;
    }
    this.sparkGeo.setDrawRange(0, 0);

    for (let i = 0; i < MAX_EXPLOSIONS; i++) {
      this.explosions[i].active = false;
      this.explosions[i].flash.visible = false;
      this.explosions[i].ring.visible = false;
    }
    for (let i = 0; i < MAX_GEYSERS; i++) {
      this.geysers[i].active = false;
      this.geysers[i].column.visible = false;
      this.geysers[i].ring.visible = false;
    }
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisSlots[i].active = false;
      this.debrisSlots[i].smokeAccum = 0;
    }
    this.debrisInst.count = 0;
  }

  public clearEnemyTracers(filter?: 'BANDIT' | 'CIWS'): void {
    let remaining = 0;
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      const t = this.enemyTracers[i];
      if (!t.active) continue;
      if (!filter || (filter === 'BANDIT' && !t.isCiws) || (filter === 'CIWS' && t.isCiws)) {
        t.active = false;
        t.whizzed = false;
      } else {
        remaining++;
      }
    }
    if (remaining === 0) {
      this.enemyTracerInst.count = 0;
    }
  }

  public clearEnemyMissiles(filter?: 'ENEMY' | 'SAM'): void {
    let samActive = 0;
    let banditActive = 0;
    for (let i = 0; i < MAX_MISSILES; i++) {
      const m = this.missiles[i];
      if (!m.active || m.friendly) continue;
      if (!filter || m.kind === filter) {
        m.active = false;
        m.enemyKind = null;
        this.missileBlips[i].active = false;
        this.missileBlips[i].enemyKind = null;
      } else if (m.kind === 'SAM') {
        samActive++;
      } else {
        banditActive++;
      }
    }
    this.activeNavalSamCount = samActive;
    this.activeBanditMissileCount = banditActive;
    this.activeEnemyMissileCount = samActive + banditActive;
  }

  public setCombatMode(enabled: boolean): void {
    const inf = !this.missionFiniteLoadout && enabled;
    this.infiniteAmmo = inf;
    this.snapshot.combatEnabled = enabled;
    this.snapshot.infiniteAmmo = inf;
    if (inf) {
      this.replenishAirToAir();
    } else if (!enabled) {
      this.clearEnemyMissiles('ENEMY');
      this.clearEnemyTracers('BANDIT');
      this.lockedBanditId = null;
      this.irSeekerLocked = false;
      this.irGimbalLimited = false;
      this.snapshot.lockedBanditId = null;
      this.snapshot.irSeekerLocked = false;
      this.snapshot.irGimbalLimited = false;
      this.snapshot.rwrLockedByEnemy = false;
      this.snapshot.shootCue = false;
      this.snapshot.eegsValid = false;
      if (this.activeEnemyMissileCount === 0) {
        this.snapshot.missileWarning = false;
        this.snapshot.nearestThreatDistM = 99999;
      }
    }
  }

  public setFleetMode(enabled: boolean): void {
    this.snapshot.fleetEnabled = enabled;
    if (enabled) {
      this.setNavalNotice('ENEMY FLOTILLA SPOTTED — DDG · FFG · 2× CARGO', 'INFO', 4.0);
    } else {
      this.clearEnemyMissiles('SAM');
      this.clearEnemyTracers('CIWS');
      this.lockedShipId = null;
      this.snapshot.lockedShipId = null;
      this.snapshot.shipShootCue = false;
      this.snapshot.ciwsActive = false;
      this.snapshot.ciwsNearestDistM = 99999;
      this.setNavalNotice('NAVAL FLEET OFF — SEA LANES CLEAR', 'INFO', 3.0);
      if (this.activeEnemyMissileCount === 0) {
        this.snapshot.missileWarning = false;
        this.snapshot.nearestThreatDistM = 99999;
      }
    }
  }

  public setMissionFiniteLoadout(finite: boolean): void {
    this.missionFiniteLoadout = finite;
    if (finite) {
      this.infiniteAmmo = false;
      this.snapshot.infiniteAmmo = false;
    }
  }

  public applyMissionLoadout(counts: MissionLoadoutCounts): void {
    this.missionFiniteLoadout = true;
    this.infiniteAmmo = false;
    this.maxGunAmmo = Math.max(0, counts.gun);
    this.maxAim9xAmmo = Math.max(0, counts.aim9x);
    this.maxAim120Ammo = Math.max(0, counts.aim120);
    this.maxHarpoonAmmo = Math.max(0, counts.harpoon);
    this.maxMk83Ammo = Math.max(0, counts.mk83);
    this.maxZuniAmmo = Math.max(0, counts.zuni);
    this.maxFlares = Math.max(0, counts.flares);
    this.gunAmmo = this.maxGunAmmo;
    this.aim9xAmmo = this.maxAim9xAmmo;
    this.aim120Ammo = this.maxAim120Ammo;
    this.harpoonAmmo = this.maxHarpoonAmmo;
    this.mk83Ammo = this.maxMk83Ammo;
    this.zuniAmmo = this.maxZuniAmmo;
    this.flares = this.maxFlares;
    this.snapshot.infiniteAmmo = false;
    this.snapshot.gunAmmo = this.gunAmmo;
    this.snapshot.maxGunAmmo = this.maxGunAmmo;
    this.snapshot.aim9xAmmo = this.aim9xAmmo;
    this.snapshot.maxAim9xAmmo = this.maxAim9xAmmo;
    this.snapshot.aim120Ammo = this.aim120Ammo;
    this.snapshot.maxAim120Ammo = this.maxAim120Ammo;
    this.snapshot.harpoonAmmo = this.harpoonAmmo;
    this.snapshot.maxHarpoonAmmo = this.maxHarpoonAmmo;
    this.snapshot.mk83Ammo = this.mk83Ammo;
    this.snapshot.maxMk83Ammo = this.maxMk83Ammo;
    this.snapshot.zuniAmmo = this.zuniAmmo;
    this.snapshot.maxZuniAmmo = this.maxZuniAmmo;
    this.snapshot.flares = this.flares;
    this.snapshot.maxFlares = this.maxFlares;
  }

  public setNavalNotice(
    text: string,
    kind: 'INFO' | 'INTERCEPT' | 'SUNK' | 'ALERT' | 'SUCCESS',
    duration = 3.2
  ): void {
    this.navalNoticeText = text;
    this.navalNoticeKind = kind;
    this.navalNoticeTimer = duration;
  }

  public spawnAlliedMissile(
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3,
    targetBanditId: number | null,
    kind: 'AIM-120' | 'AIM-9X' | 'ALLIED_SAM' | 'HARPOON',
    targetShipId: number | null = null
  ): void {
    const slot = this.allocateMissileSlot();
    if (!slot) return;
    slot.active = true;
    slot.friendly = true;
    slot.isAllied = true;
    slot.kind = kind;
    slot.enemyKind = null;
    slot.age = 0;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(vel);
    slot.dir.copy(dir).normalize();
    slot.targetBanditId = targetBanditId;
    slot.targetShipId = targetShipId;
    slot.spoofed = false;
    slot.spoofFlareIdx = -1;
    slot.checkedFlareMask = 0;
    slot.smokeAccum = 0;

    if (kind === 'ALLIED_SAM') {
      slot.maxLife = 18;
      slot.speed = Math.max(vel.length(), 180);
      slot.maxSpeed = 880;
      slot.maxG = 28;
    } else if (kind === 'HARPOON') {
      slot.maxLife = 52;
      slot.speed = Math.max(vel.length(), 240);
      slot.maxSpeed = 290;
      slot.maxG = 14;
    } else if (kind === 'AIM-120') {
      slot.maxLife = 24;
      slot.speed = Math.max(vel.length(), 300);
      slot.maxSpeed = 1220;
      slot.maxG = 28;
    } else {
      slot.maxLife = 15;
      slot.speed = Math.max(vel.length(), 280);
      slot.maxSpeed = 940;
      slot.maxG = 32;
    }
  }

  public spawnAlliedTracer(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    shooterVel: THREE.Vector3,
    speedMps = 1120,
    damage = 12
  ): void {
    let slot: TracerSlot | null = null;
    for (let i = 0; i < MAX_TRACERS; i++) {
      if (!this.tracers[i].active) {
        slot = this.tracers[i];
        break;
      }
    }
    if (!slot) return;
    slot.active = true;
    slot.isPlayer = false;
    slot.age = 0;
    slot.life = 2.1;
    slot.damage = damage;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    this.tmpDir.copy(dir).normalize();
    slot.vel.copy(shooterVel).addScaledVector(this.tmpDir, speedMps);
  }

  public getMissileSlots(): readonly HarpoonTrackRef[] {
    return this.missiles;
  }

  public interceptHarpoon(slotIndex: number): void {
    if (slotIndex < 0 || slotIndex >= this.missiles.length) return;
    const m = this.missiles[slotIndex];
    if (!m.active || !m.friendly || m.kind !== 'HARPOON') return;
    m.active = false;
    this.missileBlips[slotIndex].active = false;
    this.spawnExplosion(m.pos, 0.42);
    for (let i = 0; i < 6; i++) {
      this.tmpVecA.set(
        (Math.random() - 0.5) * 45,
        (Math.random() - 0.2) * 35,
        (Math.random() - 0.5) * 45
      );
      this.emitSmokePuff(m.pos, this.tmpVecA, false, 2.0, 9.0, 1.35);
    }
    this.setNavalNotice('HARPOON INTERCEPTED (CIWS)', 'INTERCEPT', 3.2);
  }

  public spawnShipSinkingBlast(pos: THREE.Vector3, shipName: string): void {
    this.spawnExplosion(pos, 2.2);
    this.spawnWaterGeyser(pos, 1.35);
    this.setNavalNotice(`SUNK: ${shipName}`, 'SUNK', 4.4);
  }

  public spawnWaterGeyser(pos: THREE.Vector3, scale = 1.0): void {
    let slot: WaterGeyserSlot | null = null;
    let oldest = -1;
    for (let i = 0; i < MAX_GEYSERS; i++) {
      const g = this.geysers[i];
      if (!g.active) {
        slot = g;
        break;
      }
      if (g.age > oldest) {
        oldest = g.age;
        slot = g;
      }
    }
    if (slot) {
      slot.active = true;
      slot.age = 0;
      slot.life = 3.0;
      slot.scale = scale;
      slot.pos.set(pos.x, 0.2, pos.z);
      slot.column.position.set(pos.x, 0.1, pos.z);
      slot.column.visible = true;
      slot.ring.position.set(pos.x, 0.3, pos.z);
      slot.ring.visible = true;
    }

    // Towering white ocean spray puffs shooting upward
    for (let i = 0; i < 20; i++) {
      this.tmpVecA.set(
        pos.x + (Math.random() - 0.5) * 18 * scale,
        1.5,
        pos.z + (Math.random() - 0.5) * 18 * scale
      );
      this.tmpVecB.set(
        (Math.random() - 0.5) * 26 * scale,
        36 + Math.random() * 68 * scale,
        (Math.random() - 0.5) * 26 * scale
      );
      this.emitSmokePuff(
        this.tmpVecA,
        this.tmpVecB,
        false,
        4.8 * scale,
        19.5 * scale,
        3.0 + Math.random() * 1.4,
        0.58,
        -1.2
      );
    }
  }

  public spawnEnemyMissile(
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3,
    kind: EnemyMissileKind = 'BVR_AAM'
  ): void {
    const slot = this.allocateMissileSlot();
    if (!slot) return;
    slot.active = true;
    slot.friendly = false;
    slot.enemyKind = kind;
    slot.age = 0;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(vel);
    slot.dir.copy(dir).normalize();
    slot.targetBanditId = null;
    slot.targetShipId = null;
    slot.spoofed = false;
    slot.spoofFlareIdx = -1;
    slot.checkedFlareMask = 0;
    slot.smokeAccum = 0;

    if (kind === 'LR_SAM') {
      slot.kind = 'SAM';
      slot.maxLife = 32;
      slot.speed = Math.max(vel.length(), 220);
      slot.maxSpeed = 700;
      slot.maxG = 16;
      this.setNavalNotice('LR-SAM LAUNCH — HOLD FLARES UNTIL < 2.0 NM', 'ALERT', 3.2);
    } else if (kind === 'MR_SAM') {
      slot.kind = 'SAM';
      slot.maxLife = 24;
      slot.speed = Math.max(vel.length(), 200);
      slot.maxSpeed = 520;
      slot.maxG = 21;
      this.setNavalNotice('MR-SAM LAUNCH — HOLD FLARES UNTIL < 2.0 NM', 'ALERT', 3.2);
    } else if (kind === 'IR_AAM') {
      slot.kind = 'ENEMY';
      slot.maxLife = 13;
      slot.speed = Math.max(vel.length(), 260);
      slot.maxSpeed = 440;
      slot.maxG = 26;
    } else {
      // BVR_AAM
      slot.kind = 'ENEMY';
      slot.maxLife = 24;
      slot.speed = Math.max(vel.length(), 300);
      slot.maxSpeed = 620;
      slot.maxG = 19;
    }
  }

  public spawnEnemySam(
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3,
    kind: 'LR_SAM' | 'MR_SAM' = 'LR_SAM'
  ): void {
    this.spawnEnemyMissile(origin, vel, dir, kind);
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

  public spawnVulcanHullSparks(pos: THREE.Vector3, vel: THREE.Vector3): void {
    for (let i = 0; i < 4; i++) {
      const sp = this.allocateSparkSlot();
      if (!sp) break;
      sp.active = true;
      sp.age = 0;
      sp.life = 0.14 + Math.random() * 0.16;
      sp.pos.copy(pos);
      sp.vel.set(
        vel.x * 0.2 + (Math.random() - 0.5) * 90,
        Math.abs(Math.random() * 65) + 12,
        vel.z * 0.2 + (Math.random() - 0.5) * 90
      );
      sp.size = 1.1 + Math.random() * 1.1;
    }
  }

  public spawnExplosion(pos: THREE.Vector3, scale = 1.0): void {
    // Layer 1: Core detonation flash & shockwave ring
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
      slot.life = 0.52;
      slot.scale = scale;
      slot.pos.copy(pos);
      slot.flash.position.copy(pos);
      slot.flash.visible = true;
      slot.ring.position.copy(pos);
      slot.ring.visible = true;
    }

    // Layer 2: Turbulent billowing blackbody fireball cluster
    const fireCount = Math.min(22, Math.round(10 + 7 * scale));
    for (let i = 0; i < fireCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const spread = (Math.random() * 0.8 + 0.2) * 5.2 * scale;
      this.tmpVecA.set(
        pos.x + Math.cos(theta) * spread,
        pos.y + (Math.random() - 0.35) * 4.5 * scale,
        pos.z + Math.sin(theta) * spread
      );
      this.tmpVecB.set(
        (Math.random() - 0.5) * 18 * scale,
        (6 + Math.random() * 20) * scale,
        (Math.random() - 0.5) * 18 * scale
      );
      this.emitFirePuff(
        this.tmpVecA,
        this.tmpVecB,
        (4.5 + Math.random() * 3.5) * scale,
        (16.0 + Math.random() * 14.0) * scale,
        0.95 + Math.random() * 1.15
      );
    }

    // Layer 3: Rising thick dark smoke column (persists 6-9s)
    const smokeCount = Math.min(26, Math.round(12 + 8 * scale));
    for (let i = 0; i < smokeCount; i++) {
      this.tmpVecA.set(
        (Math.random() - 0.5) * 75 * scale,
        (8 + Math.random() * 48) * scale,
        (Math.random() - 0.5) * 75 * scale
      );
      this.emitSmokePuff(
        pos,
        this.tmpVecA,
        true,
        (4.0 + Math.random() * 1.6) * scale,
        (19.0 + Math.random() * 8.0) * scale,
        6.2 + Math.random() * 2.4,
        0.68,
        3.4
      );
    }

    // Layer 4: High-velocity fiery sparks & tumbling wreckage debris
    const sparkCount = Math.min(44, Math.round(18 + 16 * scale));
    for (let i = 0; i < sparkCount; i++) {
      const sp = this.allocateSparkSlot();
      if (!sp) break;
      sp.active = true;
      sp.age = 0;
      sp.life = 0.45 + Math.random() * 0.65;
      sp.pos.copy(pos);
      sp.vel.set(
        (Math.random() - 0.5) * 260 * scale,
        (Math.random() - 0.25) * 220 * scale,
        (Math.random() - 0.5) * 260 * scale
      );
      sp.size = 2.0 + Math.random() * 2.6;
    }

    if (scale >= 0.9) {
      const debrisToSpawn = Math.min(8, Math.round(scale * 3.5));
      let spawned = 0;
      for (let i = 0; i < MAX_DEBRIS && spawned < debrisToSpawn; i++) {
        const d = this.debrisSlots[i];
        if (d.active) continue;
        d.active = true;
        d.age = 0;
        d.life = 3.8 + Math.random() * 2.5;
        d.pos.copy(pos);
        d.vel.set(
          (Math.random() - 0.5) * 95 * scale,
          (25 + Math.random() * 55) * scale,
          (Math.random() - 0.5) * 95 * scale
        );
        d.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
        d.rotVel.set(
          (Math.random() - 0.5) * 10,
          (Math.random() - 0.5) * 10,
          (Math.random() - 0.5) * 10
        );
        d.scale.set(
          (0.6 + Math.random() * 1.1) * scale,
          (0.2 + Math.random() * 0.4) * scale,
          (0.8 + Math.random() * 1.5) * scale
        );
        spawned++;
      }
    }
  }

  public emitFirePuff(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    sizeStart: number,
    sizeEnd: number,
    life: number
  ): void {
    const chosen = this.firePuffPool[this.firePuffWriteCursor];
    this.firePuffWriteCursor = (this.firePuffWriteCursor + 1) % MAX_FIRE_PUFFS;
    chosen.active = true;
    chosen.age = 0;
    chosen.life = life;
    chosen.pos.copy(pos);
    chosen.vel.copy(vel);
    chosen.sizeStart = sizeStart;
    chosen.sizeEnd = sizeEnd;
    chosen.rot = Math.random() * Math.PI * 2;
    chosen.rotSpeed = (Math.random() - 0.5) * 1.8;
  }

  public emitSmokePuff(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    dark: boolean,
    sizeStart?: number,
    sizeEnd?: number,
    life?: number,
    alphaMax?: number,
    buoyancy?: number
  ): void {
    const chosen = this.smokePool[this.smokeWriteCursor];
    this.smokeWriteCursor = (this.smokeWriteCursor + 1) % MAX_SMOKE;
    chosen.active = true;
    chosen.age = 0;
    chosen.life = life ?? (dark ? 6.0 : 12.0);
    chosen.pos.copy(pos);
    chosen.vel.set(
      vel.x * 0.045 + (Math.random() - 0.5) * 4.0,
      vel.y * 0.045 + (Math.random() - 0.3) * 3.5,
      vel.z * 0.045 + (Math.random() - 0.5) * 4.0
    );
    chosen.sizeStart = sizeStart ?? (dark ? 2.4 : 1.0);
    chosen.sizeEnd = sizeEnd ?? (dark ? 14.0 : 6.0);
    chosen.alphaMax = alphaMax ?? (dark ? 0.62 : 0.46);
    chosen.buoyancy = buoyancy ?? (dark ? 2.6 : 0.25);
    chosen.rot = Math.random() * Math.PI * 2;
    chosen.rotSpeed = (Math.random() - 0.5) * 0.45;
    if (dark) {
      const shade = 0.1 + Math.random() * 0.08;
      chosen.r = shade;
      chosen.g = shade;
      chosen.b = shade + 0.02;
    } else {
      const shade = 0.9 + Math.random() * 0.08;
      chosen.r = shade;
      chosen.g = shade + 0.01;
      chosen.b = Math.min(1, shade + 0.03);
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
    fleetManager: EnemyFleetManager,
    rightEngineWorldPos: THREE.Vector3,
    carrierDeckY: number,
    playerGLoad: number,
    playerRollDeg: number,
    camera: THREE.PerspectiveCamera,
    cameraMode: CameraMode,
    viewportW: number,
    viewportH: number
  ): void {
    this.lastPlayerPhase = playerPhase;
    const tgpActive = cameraMode === 'TGP';
    const isAirborne = playerPhase === 'AIRBORNE';
    const inf = !this.missionFiniteLoadout && this.trainingInfiniteAmmo;
    this.infiniteAmmo = inf;

    // Track evasive break-turn intensity (zero per-frame heap allocations)
    if (this.hasPrevPlayerKinematics) {
      let dRoll = playerRollDeg - this.prevPlayerRollDeg;
      if (dRoll > 180) dRoll -= 360;
      else if (dRoll < -180) dRoll += 360;
      this.playerRollRateDegS = Math.abs(dRoll) / Math.max(dt, 0.004);
      this.playerWorldAccel.subVectors(playerVel, this.prevPlayerVel).divideScalar(Math.max(dt, 0.004));
    } else {
      this.playerRollRateDegS = 0;
      this.playerWorldAccel.set(0, 0, 0);
      this.hasPrevPlayerKinematics = true;
    }
    this.prevPlayerRollDeg = playerRollDeg;
    this.prevPlayerVel.copy(playerVel);

    const absG = Math.abs(playerGLoad);
    const hardNow =
      absG >= 2.1 ||
      this.playerRollRateDegS >= 42 ||
      (Math.abs(playerRollDeg) >= 40 && absG >= 1.75);
    const modNow =
      absG >= 1.65 || this.playerRollRateDegS >= 24 || Math.abs(playerRollDeg) >= 26;
    if (hardNow) {
      this.evadeGraceTimer = 1.15;
    } else {
      this.evadeGraceTimer = Math.max(0, this.evadeGraceTimer - dt);
    }
    this.playerBreakingHard = hardNow || this.evadeGraceTimer > 0;
    this.playerModEvading = this.playerBreakingHard || modNow;

    if (this.missileFireCooldown > 0) this.missileFireCooldown = Math.max(0, this.missileFireCooldown - dt);
    if (this.bombCooldown > 0) this.bombCooldown = Math.max(0, this.bombCooldown - dt);
    if (this.flareCooldown > 0) this.flareCooldown = Math.max(0, this.flareCooldown - dt);
    if (this.damageFlashTimer > 0) this.damageFlashTimer = Math.max(0, this.damageFlashTimer - dt);
    if (this.navalNoticeTimer > 0) {
      this.navalNoticeTimer = Math.max(0, this.navalNoticeTimer - dt);
      if (this.navalNoticeTimer === 0) {
        this.navalNoticeText = null;
      }
    }
    if (this.lockFeedbackTimer > 0) {
      this.lockFeedbackTimer = Math.max(0, this.lockFeedbackTimer - dt);
      if (this.lockFeedbackTimer === 0) {
        this.lockFeedbackText = null;
        this.lockFeedbackKind = 'NONE';
      }
    }

    // 1. Validate existing locks FIRST (cleanly auto-drop if target destroyed or out of range)
    this.updateLockAndSeeker(playerPos, playerFwd, aimDirWorld, enemyManager, tgpActive);
    this.updateShipLock(playerPos, fleetManager, tgpActive);

    // 2. War-Thunder-style [T] Aim-to-Lock / Toggle Unlock (never randomly snaps off-reticle!)
    if (this.pendingTargetCycle) {
      this.pendingTargetCycle = false;
      this.handleTargetAimToggle(
        playerPos,
        playerFwd,
        aimDirWorld,
        enemyManager,
        fleetManager,
        camera,
        cameraMode,
        viewportW,
        viewportH
      );
      // Refresh seeker state immediately when acquiring a bandit in AIM-9X mode
      this.updateLockAndSeeker(playerPos, playerFwd, aimDirWorld, enemyManager, tgpActive);
    }

    // 3. Muzzle world position
    this.tmpMuzzlePos.copy(MUZZLE_OFFSET_LOCAL).applyQuaternion(playerQuat).add(playerPos);

    // 4. Firing logic (Vulcan continuous, Missiles/Harpoon/MK-83 single-shot with distinct cooldowns)
    let vulcanFiring = false;
    const anyTriggerHeld = this.triggerHeld || this.mouseTriggerHeld;
    if (isAirborne && this.weaponMode === 'GUN' && anyTriggerHeld && (inf || this.gunAmmo > 0)) {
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
      if (isAirborne) {
        if (this.weaponMode === 'AIM-9X' && this.missileFireCooldown <= 0 && (inf || this.aim9xAmmo > 0)) {
          this.firePlayerMissile('AIM-9X', playerPos, playerQuat, playerFwd, playerVel, aimDirWorld, inf);
        } else if (this.weaponMode === 'AIM-120' && this.missileFireCooldown <= 0 && (inf || this.aim120Ammo > 0)) {
          this.firePlayerMissile('AIM-120', playerPos, playerQuat, playerFwd, playerVel, aimDirWorld, inf);
        } else if (this.weaponMode === 'HARPOON' && this.missileFireCooldown <= 0 && (inf || this.harpoonAmmo > 0)) {
          this.fireHarpoon(playerPos, playerQuat, playerFwd, playerVel);
        } else if (this.weaponMode === 'MK-83' && this.bombCooldown <= 0 && (inf || this.mk83Ammo > 0)) {
          this.fireMk83Bomb(playerPos, playerQuat, playerFwd, playerVel);
        }
      }
    }

    // LAU-10 ZUNI 127mm Rocket ripple firing (0.14s intervals while holding fire)
    if (isAirborne && this.weaponMode === 'ZUNI' && anyTriggerHeld && (inf || this.zuniAmmo > 0)) {
      this.zuniRippleTimer -= dt;
      while (this.zuniRippleTimer <= 0 && (inf || this.zuniAmmo > 0)) {
        this.zuniRippleTimer += ZUNI_RIPPLE_INTERVAL_S;
        this.fireZuniRocket(playerPos, playerQuat, playerFwd, playerVel, inf);
      }
    } else {
      this.zuniRippleTimer = 0;
    }

    // 5. Flares & Chaff ([C] 6-flare burst; realistic < 1.5 NM + break-turn coaching)
    if (this.pendingFlareBurst) {
      this.pendingFlareBurst = false;
      if (isAirborne && (inf || this.flares > 0) && this.flareCooldown <= 0 && this.flareBurstRemaining === 0) {
        if (this.snapshot.missileWarning) {
          if (this.snapshot.nearestThreatDistM > CM_EFFECTIVE_RANGE_M) {
            this.setNavalNotice('CM TOO EARLY (> 2.0 NM)', 'ALERT', 2.4);
          } else if (!this.playerBreakingHard && !this.playerModEvading) {
            this.setNavalNotice('BREAK TURN! FLYING STRAIGHT', 'ALERT', 2.4);
          }
        }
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

    // 6. Step tracers, flares, missiles, bombs, Zuni rockets, engine fire smoke, collisions, explosions, geysers, debris, smoke & sparks
    this.updateTracers(dt, enemyManager, fleetManager);
    this.updateEnemyTracers(dt, playerPos, playerPhase);
    this.updateFlares(dt);
    this.updateMissiles(dt, playerPos, playerVel, playerPhase, enemyManager, fleetManager);
    this.updateBombs(dt, fleetManager);
    this.updateZunis(dt, enemyManager, fleetManager);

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

    // Mid-air bandit collision & warship superstructure collision check (zero-alloc)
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
      if (!this.playerDestroyed && fleetManager.isFleetEnabled()) {
        const hitShip = fleetManager.checkHullHit(playerPos, playerPos, 2.5, this.tmpHitPt);
        if (hitShip) {
          fleetManager.applyDamage(hitShip.id, 85, this.tmpHitPt, true);
          this.callbacks.onPlayerMidairCollision(this.tmpHitPt);
        }
      }
    }

    this.updateExplosions(dt, cameraPos);
    this.updateFirePuffs(dt);
    this.updateWaterGeysers(dt);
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

    // 7b. Compute real-time analytical CCIP impact point for MK-83 (y(t) = 0, zero GC allocations)
    let ccipValid = false;
    if (this.weaponMode === 'MK-83' && isAirborne) {
      const py = Math.max(0.5, playerPos.y - 0.5);
      const vy = playerVel.y;
      const disc = vy * vy + 2.0 * GRAVITY * py;
      const tImpact = (vy + Math.sqrt(disc)) / GRAVITY;
      const ix = playerPos.x + playerVel.x * tImpact;
      const iz = playerPos.z + playerVel.z * tImpact;
      this.snapshot.ccipTimeOfFlight = tImpact;
      this.snapshot.ccipImpactPos.x = ix;
      this.snapshot.ccipImpactPos.y = 0.2;
      this.snapshot.ccipImpactPos.z = iz;
      this.snapshot.ccipRangeM = Math.hypot(ix - playerPos.x, iz - playerPos.z);
      ccipValid = true;
    }

    // 7c. Compute real-time analytical CCIP pipper for LAU-10 ZUNI 127mm rockets
    let zuniCcipValid = false;
    if (this.weaponMode === 'ZUNI' && isAirborne) {
      const py = Math.max(0.5, playerPos.y - 0.5);
      const v0x = playerVel.x + playerFwd.x * ZUNI_SPEED_ADD;
      const v0y = playerVel.y + playerFwd.y * ZUNI_SPEED_ADD;
      const v0z = playerVel.z + playerFwd.z * ZUNI_SPEED_ADD;
      const disc = v0y * v0y + 2.0 * GRAVITY * py;
      const tImpact = (v0y + Math.sqrt(Math.max(0, disc))) / GRAVITY;
      const tEff = tImpact > 0.05 && tImpact <= 10.0 ? tImpact : 2.8;
      const ix = playerPos.x + v0x * tEff;
      const iy = tImpact > 0.05 && tImpact <= 10.0 ? 0.2 : Math.max(0.2, py + v0y * tEff - 0.5 * GRAVITY * tEff * tEff);
      const iz = playerPos.z + v0z * tEff;
      this.snapshot.zuniCcipTimeOfFlight = tEff;
      this.snapshot.zuniCcipImpactPos.x = ix;
      this.snapshot.zuniCcipImpactPos.y = iy;
      this.snapshot.zuniCcipImpactPos.z = iz;
      this.snapshot.zuniCcipRangeM = Math.hypot(ix - playerPos.x, iy - playerPos.y, iz - playerPos.z);
      zuniCcipValid = true;
    }

    // 8. Populate reusable CombatHudSnapshot in-place
    const s = this.snapshot;
    s.weaponMode = this.weaponMode;
    s.gunAmmo = this.gunAmmo;
    s.maxGunAmmo = this.maxGunAmmo;
    s.aim9xAmmo = this.aim9xAmmo;
    s.maxAim9xAmmo = this.maxAim9xAmmo;
    s.aim120Ammo = this.aim120Ammo;
    s.maxAim120Ammo = this.maxAim120Ammo;
    s.harpoonAmmo = this.harpoonAmmo;
    s.maxHarpoonAmmo = this.maxHarpoonAmmo;
    s.mk83Ammo = this.mk83Ammo;
    s.maxMk83Ammo = this.maxMk83Ammo;
    s.zuniAmmo = this.zuniAmmo;
    s.maxZuniAmmo = this.maxZuniAmmo;
    s.flares = this.flares;
    s.maxFlares = this.maxFlares;
    s.flareCooldown = this.flareCooldown;
    s.splashCount = enemyManager.getSplashCount();
    s.waveNumber = enemyManager.getWaveNumber();
    s.aliveBandits = enemyManager.getAliveCount();
    s.combatEnabled = enemyManager.isCombatEnabled();
    s.fleetEnabled = fleetManager.isFleetEnabled();
    s.aliveShips = fleetManager.getAliveCount();
    s.shipsSunkCount = fleetManager.getShipsSunkCount();
    s.fleetRespawnTimer = fleetManager.getRespawnCountdown();
    s.infiniteAmmo = this.infiniteAmmo;
    s.waveBannerText = enemyManager.getWaveBannerText();
    s.waveBannerTimer = enemyManager.getWaveBannerTimer();
    s.navalNoticeText = this.navalNoticeText;
    s.navalNoticeTimer = this.navalNoticeTimer;
    s.navalNoticeKind = this.navalNoticeKind;
    s.ciwsActive = fleetManager.isCiwsActive();
    s.ciwsNearestDistM = fleetManager.getNearestCiwsDistM();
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
    s.ccipValid = ccipValid;
    s.zuniCcipValid = zuniCcipValid;
    s.nearestThreatIsSam = this.nearestThreatIsSam;
    s.nearestThreatKind = this.nearestThreatKind;
    s.playerBreakingHard = this.playerBreakingHard;
    s.rwrLockedByEnemy = enemyManager.isRwrLockedByEnemy() || fleetManager.isRwrLockedByShip();
    s.lockFeedbackText = this.lockFeedbackText;
    s.lockFeedbackTimer = this.lockFeedbackTimer;
    s.lockFeedbackKind = this.lockFeedbackKind;
    s.bandits = enemyManager.getRadarBlips();
    s.ships = fleetManager.getRadarBlips();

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
      } else if (this.weaponMode === 'AIM-120') {
        s.lockedInRange = distM <= (tgpActive ? 24000 : 18000) && offBore <= (tgpActive ? 70 : 35);
        s.shootCue = s.lockedInRange && (inf || this.aim120Ammo > 0);
      } else {
        s.lockedInRange = false;
        s.shootCue = false;
      }
    } else {
      s.lockedDistanceM = 0;
      s.lockedDistanceNm = 0;
      s.lockedClosureKts = 0;
      s.lockedOffBoresightDeg = 0;
      s.lockedInRange = false;
      s.shootCue = false;
    }

    const lockedShip = fleetManager.getShipById(this.lockedShipId);
    if (lockedShip && (this.weaponMode === 'HARPOON' || this.weaponMode === 'MK-83' || tgpActive)) {
      this.tmpVecA.subVectors(lockedShip.pos, playerPos);
      const sDistM = this.tmpVecA.length();
      this.tmpDir.copy(this.tmpVecA).divideScalar(Math.max(sDistM, 1));
      const sOffBore = Math.acos(THREE.MathUtils.clamp(playerFwd.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
      s.lockedShipId = lockedShip.id;
      s.lockedShipClass = lockedShip.shipClass;
      s.lockedShipCode = lockedShip.code;
      s.lockedShipName = lockedShip.name;
      s.lockedShipPos.x = lockedShip.pos.x;
      s.lockedShipPos.y = lockedShip.pos.y + 8.0;
      s.lockedShipPos.z = lockedShip.pos.z;
      s.lockedShipDistanceM = sDistM;
      s.lockedShipDistanceNm = sDistM * M_TO_NM;
      s.lockedShipInRange = sDistM <= 24000 && sOffBore <= (tgpActive ? 75.0 : 35.0);
      s.shipShootCue =
        this.weaponMode === 'HARPOON' && s.lockedShipInRange && (inf || this.harpoonAmmo > 0);
      s.lockedShipHpPct = Math.round((lockedShip.hp / Math.max(1, lockedShip.maxHp)) * 100);
      s.lockedShipCrippled = lockedShip.crippled;
      s.lockedShipThreatLabel = lockedShip.threatTag;
      s.lockedShipPriority = lockedShip.priority;
    } else {
      s.lockedShipId = null;
      s.lockedShipClass = null;
      s.lockedShipCode = null;
      s.lockedShipName = null;
      s.lockedShipDistanceM = 0;
      s.lockedShipDistanceNm = 0;
      s.lockedShipInRange = false;
      s.shipShootCue = false;
      s.lockedShipHpPct = 0;
      s.lockedShipCrippled = false;
      s.lockedShipThreatLabel = null;
      s.lockedShipPriority = 0;
    }
  }

  public dispose(): void {
    this.unsubSettings();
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
    this.bombInst.geometry.dispose();
    (this.bombInst.material as THREE.Material).dispose();
    this.zuniBodyInst.geometry.dispose();
    (this.zuniBodyInst.material as THREE.Material).dispose();
    this.zuniGlowInst.geometry.dispose();
    (this.zuniGlowInst.material as THREE.Material).dispose();
    this.flareInst.geometry.dispose();
    (this.flareInst.material as THREE.Material).dispose();
    this.debrisInst.geometry.dispose();
    (this.debrisInst.material as THREE.Material).dispose();
    this.flareGlowGeo.dispose();
    (this.flareGlowPoints.material as THREE.Material).dispose();
    this.smokeInstGeo.dispose();
    (this.smokeInstMesh.material as THREE.Material).dispose();
    this.fireInstGeo.dispose();
    (this.fireInstMesh.material as THREE.Material).dispose();
    this.sparkGeo.dispose();
    (this.sparkPoints.material as THREE.Material).dispose();
    this.cloudSpriteTex.dispose();
    this.glowSpriteTex.dispose();
    this.muzzleFlashMat.dispose();
    this.muzzleCoreMat.dispose();
    for (let i = 0; i < this.explosions.length; i++) {
      this.explosions[i].flashMat.dispose();
      this.explosions[i].ringMat.dispose();
    }
    for (let i = 0; i < this.geysers.length; i++) {
      this.geysers[i].columnMat.dispose();
      this.geysers[i].ringMat.dispose();
    }
    if (this.geysers[0]) {
      this.geysers[0].column.geometry.dispose();
      this.geysers[0].ring.geometry.dispose();
    }
  }

  private handleTargetAimToggle(
    playerPos: THREE.Vector3,
    playerFwd: THREE.Vector3,
    aimDirWorld: THREE.Vector3,
    enemyManager: EnemyManager,
    fleetManager: EnemyFleetManager,
    camera: THREE.PerspectiveCamera,
    cameraMode: CameraMode,
    viewportW: number,
    viewportH: number
  ): void {
    // 1. Unlock-First toggle behavior: if ANY target is locked, immediately drop it
    if (this.lockedBanditId !== null || this.lockedShipId !== null) {
      this.lockedBanditId = null;
      this.lockedShipId = null;
      this.irSeekerLocked = false;
      this.lockFeedbackText = 'LOCK DROPPED';
      this.lockFeedbackKind = 'DROP';
      this.lockFeedbackTimer = 1.65;
      this.callbacks.onTargetUnlocked?.();
      return;
    }

    // 2. [5] TGP mode: screen-space acquisition around center crosshair (11% viewport height)
    if (cameraMode === 'TGP') {
      this.tmpInvCamQuat.copy(camera.quaternion).invert();
      const maxRadiusPx = viewportH * 0.11;
      const pxPerRad = (viewportH * 0.5) / Math.tan(camera.fov * 0.5 * DEG_TO_RAD);

      let bestKind: 'NONE' | 'SHIP' | 'BANDIT' = 'NONE';
      let bestId = -1;
      let bestCode = '';
      let bestDistPx = Infinity;

      // Check hostile ships
      if (fleetManager.isFleetEnabled()) {
        const ships = fleetManager.getShips();
        for (let i = 0; i < ships.length; i++) {
          const sh = ships[i];
          if (!sh.active || sh.sinking) continue;
          const dist = sh.pos.distanceTo(playerPos);
          if (dist > 32000) continue;

          this.tmpVecA.set(sh.pos.x, sh.pos.y + 8.0, sh.pos.z);
          this.tmpCamLocal
            .copy(this.tmpVecA)
            .sub(camera.position)
            .applyQuaternion(this.tmpInvCamQuat);
          if (this.tmpCamLocal.z >= -1.0) continue;

          this.tmpProj.copy(this.tmpVecA).project(camera);
          const distPx = Math.hypot(
            this.tmpProj.x * 0.5 * viewportW,
            this.tmpProj.y * 0.5 * viewportH
          );
          const hullPad = (sh.halfLength / Math.max(dist, 60)) * pxPerRad * 0.85;
          const effRadius = Math.max(maxRadiusPx, Math.min(viewportH * 0.28, hullPad));
          if (distPx <= effRadius && distPx < bestDistPx) {
            bestDistPx = distPx;
            bestKind = 'SHIP';
            bestId = sh.id;
            bestCode = sh.code;
          }
        }
      }

      // Check hostile bandits
      const bandits = enemyManager.getBandits();
      for (let i = 0; i < bandits.length; i++) {
        const b = bandits[i];
        if (!b.active) continue;
        const dist = b.pos.distanceTo(playerPos);
        if (dist > 32000) continue;

        this.tmpCamLocal
          .copy(b.pos)
          .sub(camera.position)
          .applyQuaternion(this.tmpInvCamQuat);
        if (this.tmpCamLocal.z >= -1.0) continue;

        this.tmpProj.copy(b.pos).project(camera);
        const distPx = Math.hypot(
          this.tmpProj.x * 0.5 * viewportW,
          this.tmpProj.y * 0.5 * viewportH
        );
        if (distPx <= maxRadiusPx && distPx < bestDistPx) {
          bestDistPx = distPx;
          bestKind = 'BANDIT';
          bestId = b.id;
        }
      }

      if (bestKind === 'SHIP') {
        this.lockedShipId = bestId;
        this.lockedBanditId = null;
        this.lockFeedbackText = `POINT TRACK · ${bestCode}`;
        this.lockFeedbackKind = 'LOCK';
        this.lockFeedbackTimer = 1.5;
        this.callbacks.onTargetLocked?.();
        return;
      }
      if (bestKind === 'BANDIT') {
        this.lockedBanditId = bestId;
        this.lockedShipId = null;
        this.lockFeedbackText = 'POINT TRACK · BANDIT';
        this.lockFeedbackKind = 'LOCK';
        this.lockFeedbackTimer = 1.5;
        this.callbacks.onTargetLocked?.();
        return;
      }

      this.lockFeedbackText = 'NO TARGET IN RETICLE';
      this.lockFeedbackKind = 'NONE';
      this.lockFeedbackTimer = 1.65;
      return;
    }

    // 3. [1] COCKPIT / [2] CHASE / external views: 14° angular cone around active sight / JHMCS
    const maxConeDeg = 14.0;
    const coneAxis = cameraMode === 'COCKPIT' ? aimDirWorld : playerFwd;

    if (this.weaponMode === 'HARPOON' || this.weaponMode === 'MK-83' || this.weaponMode === 'ZUNI') {
      if (!fleetManager.isFleetEnabled()) {
        this.lockFeedbackText = 'NO TARGET IN RETICLE';
        this.lockFeedbackKind = 'NONE';
        this.lockFeedbackTimer = 1.65;
        return;
      }
      const maxRangeM = this.weaponMode === 'HARPOON' ? 28000 : 24000;
      const ships = fleetManager.getShips();
      let bestId = -1;
      let bestCode = '';
      let bestAng = maxConeDeg;
      for (let i = 0; i < ships.length; i++) {
        const sh = ships[i];
        if (!sh.active || sh.sinking) continue;
        this.tmpVecA.set(sh.pos.x, sh.pos.y + 8.0, sh.pos.z).sub(playerPos);
        const dist = this.tmpVecA.length();
        if (dist > maxRangeM) continue;
        this.tmpDir.copy(this.tmpVecA).divideScalar(Math.max(dist, 1));
        const ang =
          Math.acos(THREE.MathUtils.clamp(coneAxis.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
        if (ang <= bestAng) {
          bestAng = ang;
          bestId = sh.id;
          bestCode = sh.code;
        }
      }
      if (bestId >= 0) {
        this.lockedShipId = bestId;
        this.lockedBanditId = null;
        this.lockFeedbackText = `LOCKED · ${bestCode}`;
        this.lockFeedbackKind = 'LOCK';
        this.lockFeedbackTimer = 1.25;
        this.callbacks.onTargetLocked?.();
      } else {
        this.lockFeedbackText = 'NO TARGET IN RETICLE';
        this.lockFeedbackKind = 'NONE';
        this.lockFeedbackTimer = 1.65;
      }
      return;
    }

    // Air-to-air domain: AIM-9X / AIM-120 / GUN
    const maxRangeM = this.weaponMode === 'AIM-120' ? 24000 : 12000;
    const bandits = enemyManager.getBandits();
    let bestId = -1;
    let bestAng = maxConeDeg;
    for (let i = 0; i < bandits.length; i++) {
      const b = bandits[i];
      if (!b.active) continue;
      this.tmpVecA.subVectors(b.pos, playerPos);
      const dist = this.tmpVecA.length();
      if (dist > maxRangeM) continue;
      this.tmpDir.copy(this.tmpVecA).divideScalar(Math.max(dist, 1));
      if (this.weaponMode === 'AIM-9X') {
        const offNose =
          Math.acos(THREE.MathUtils.clamp(playerFwd.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
        if (offNose > 70.0) continue;
      }
      const ang =
        Math.acos(THREE.MathUtils.clamp(coneAxis.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
      if (ang <= bestAng) {
        bestAng = ang;
        bestId = b.id;
      }
    }

    if (bestId >= 0) {
      this.lockedBanditId = bestId;
      this.lockedShipId = null;
      this.lockFeedbackText = 'LOCKED · BANDIT';
      this.lockFeedbackKind = 'LOCK';
      this.lockFeedbackTimer = 1.25;
      this.callbacks.onTargetLocked?.();
    } else {
      this.lockFeedbackText = 'NO TARGET IN RETICLE';
      this.lockFeedbackKind = 'NONE';
      this.lockFeedbackTimer = 1.65;
    }
  }

  private updateShipLock(
    playerPos: THREE.Vector3,
    fleetManager: EnemyFleetManager,
    tgpActive: boolean
  ): void {
    if (!fleetManager.isFleetEnabled()) {
      if (this.lockedShipId !== null) {
        this.lockedShipId = null;
        this.callbacks.onTargetUnlocked?.();
      }
      return;
    }
    if (this.lockedShipId === null) return;
    const maxRange = tgpActive ? 32000 : 28000;
    const cur = fleetManager.getShipById(this.lockedShipId);
    if (!cur || cur.pos.distanceTo(playerPos) > maxRange) {
      this.lockedShipId = null;
      this.callbacks.onTargetUnlocked?.();
    }
  }

  private updateLockAndSeeker(
    playerPos: THREE.Vector3,
    playerFwd: THREE.Vector3,
    aimDirWorld: THREE.Vector3,
    enemyManager: EnemyManager,
    tgpActive: boolean
  ): void {
    const cur = enemyManager.getBanditById(this.lockedBanditId);
    const maxRange = tgpActive ? 32000 : 24000;
    if (this.lockedBanditId !== null && (!cur || cur.pos.distanceTo(playerPos) > maxRange)) {
      this.lockedBanditId = null;
      this.irSeekerLocked = false;
      this.callbacks.onTargetUnlocked?.();
    }

    if (this.weaponMode === 'AIM-9X') {
      const aimOffBore =
        Math.acos(THREE.MathUtils.clamp(aimDirWorld.dot(playerFwd), -1, 1)) * RAD_TO_DEG;
      this.irGimbalLimited = aimOffBore > 70.0;

      const locked = enemyManager.getBanditById(this.lockedBanditId);
      if (locked) {
        const dist = locked.pos.distanceTo(playerPos);
        this.tmpDir.subVectors(locked.pos, playerPos).divideScalar(Math.max(dist, 1));
        const offNose =
          Math.acos(THREE.MathUtils.clamp(playerFwd.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
        this.irSeekerLocked = dist <= 6000 && offNose <= 70.0;
      } else {
        this.irSeekerLocked = false;
      }
      return;
    }

    this.irSeekerLocked = false;
    this.irGimbalLimited = false;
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
    slot.isPlayer = true;
    slot.age = 0;
    slot.life = 2.2;
    slot.damage = 18;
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
    slot.enemyKind = null;
    slot.age = 0;
    slot.pos.copy(this.tmpVecA);
    slot.prevPos.copy(this.tmpVecA);
    slot.speed = Math.max(playerVel.length() + 55, 280);
    slot.vel.copy(playerVel).addScaledVector(slot.dir, 55);
    slot.spoofed = false;
    slot.spoofFlareIdx = -1;
    slot.checkedFlareMask = 0;
    slot.smokeAccum = 0;
    slot.targetShipId = null;

    this.missileFireCooldown = MISSILE_COOLDOWN_S;
    this.callbacks.onMissileLaunch(kind);
  }

  private fireHarpoon(
    playerPos: THREE.Vector3,
    playerQuat: THREE.Quaternion,
    playerFwd: THREE.Vector3,
    playerVel: THREE.Vector3
  ): void {
    const slot = this.allocateMissileSlot();
    if (!slot || (!this.infiniteAmmo && this.harpoonAmmo <= 0)) return;

    if (!this.infiniteAmmo) {
      this.harpoonAmmo = Math.max(0, this.harpoonAmmo - 1);
    }
    const side = this.stationToggleHarpoon % 2 === 0 ? -1 : 1;
    this.stationToggleHarpoon += 1;
    this.tmpVecA.set(side * 3.1, 1.35, 0.5).applyQuaternion(playerQuat).add(playerPos);

    slot.active = true;
    slot.friendly = true;
    slot.kind = 'HARPOON';
    slot.enemyKind = null;
    slot.age = 0;
    slot.maxLife = 95;
    slot.pos.copy(this.tmpVecA);
    slot.prevPos.copy(this.tmpVecA);
    slot.dir.copy(playerFwd).normalize();
    slot.speed = Math.max(playerVel.length(), 220);
    slot.maxSpeed = 290; // Mach 0.85 sea-skimming cruise
    slot.maxG = 10;
    slot.vel.copy(playerVel);
    slot.targetBanditId = null;
    slot.targetShipId = this.lockedShipId;
    slot.spoofed = false;
    slot.spoofFlareIdx = -1;
    slot.checkedFlareMask = 0;
    slot.smokeAccum = 0;

    this.missileFireCooldown = HARPOON_COOLDOWN_S;
    this.callbacks.onMissileLaunch('HARPOON');
  }

  private fireMk83Bomb(
    playerPos: THREE.Vector3,
    playerQuat: THREE.Quaternion,
    playerFwd: THREE.Vector3,
    playerVel: THREE.Vector3
  ): void {
    if (this.mk83Ammo <= 0) return;
    let slot: BombSlot | null = null;
    for (let i = 0; i < MAX_BOMBS; i++) {
      if (!this.bombs[i].active) {
        slot = this.bombs[i];
        break;
      }
    }
    if (!slot) return;

    if (!this.infiniteAmmo) {
      this.mk83Ammo = Math.max(0, this.mk83Ammo - 1);
    }
    const side = this.stationToggleBomb % 2 === 0 ? -1 : 1;
    this.stationToggleBomb += 1;
    this.tmpVecA.set(side * 1.85, -0.5, 0.2).applyQuaternion(playerQuat).add(playerPos);

    slot.active = true;
    slot.age = 0;
    slot.life = 32;
    slot.pos.copy(this.tmpVecA);
    slot.prevPos.copy(this.tmpVecA);
    slot.vel.copy(playerVel);
    slot.rot.set(Math.asin(THREE.MathUtils.clamp(playerFwd.y, -1, 1)), Math.atan2(-playerFwd.x, -playerFwd.z), 0);
    slot.tumbleRate.set(-0.35 + (Math.random() - 0.5) * 0.2, (Math.random() - 0.5) * 0.35, side * 0.45);

    this.bombCooldown = BOMB_COOLDOWN_S;
    this.callbacks.onBombDrop();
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

  private fireZuniRocket(
    playerPos: THREE.Vector3,
    playerQuat: THREE.Quaternion,
    playerFwd: THREE.Vector3,
    playerVel: THREE.Vector3,
    infiniteAmmo: boolean
  ): void {
    let slot: ZuniSlot | null = null;
    for (let i = 0; i < MAX_ZUNIS; i++) {
      if (!this.zunis[i].active) {
        slot = this.zunis[i];
        break;
      }
    }
    if (!slot) return;

    if (!infiniteAmmo) {
      this.zuniAmmo = Math.max(0, this.zuniAmmo - 1);
    }

    const side = this.stationToggleZuni % 2 === 0 ? -1 : 1;
    this.stationToggleZuni += 1;
    this.tmpVecA.set(side * 3.85, 1.35, 1.1).applyQuaternion(playerQuat).add(playerPos);

    // Random ~0.5° dispersion cone around player forward vector (zero heap allocations)
    this.tmpDir.copy(playerFwd).normalize();
    if (Math.abs(this.tmpDir.y) < 0.9) {
      this.tmpVecB.set(0, 1, 0);
    } else {
      this.tmpVecB.set(1, 0, 0);
    }
    this.tmpVecC.crossVectors(this.tmpDir, this.tmpVecB).normalize();
    this.tmpVecB.crossVectors(this.tmpVecC, this.tmpDir).normalize();
    const ang = Math.random() * Math.PI * 2;
    const rad = Math.tan(Math.random() * ZUNI_DISPERSION_RAD);
    this.tmpDir
      .addScaledVector(this.tmpVecC, Math.cos(ang) * rad)
      .addScaledVector(this.tmpVecB, Math.sin(ang) * rad)
      .normalize();

    slot.active = true;
    slot.age = 0;
    slot.life = 11.0;
    slot.pos.copy(this.tmpVecA);
    slot.prevPos.copy(this.tmpVecA);
    slot.vel.copy(playerVel).addScaledVector(this.tmpDir, ZUNI_SPEED_ADD);
    slot.dir.copy(slot.vel).normalize();
    slot.smokeAccum = 0;

    this.callbacks.onZuniLaunch();
  }

  private updateTracers(
    dt: number,
    enemyManager: EnemyManager,
    fleetManager: EnemyFleetManager
  ): void {
    const bandits = enemyManager.getBandits();
    const fleetOn = fleetManager.isFleetEnabled();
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
          enemyManager.applyDamage(b.id, t.damage, this.tmpHitPt);
          t.active = false;
          hit = true;
          break;
        }
      }
      if (hit) continue;

      // M61A2 Vulcan 20mm ship hull strafing damage (1.5 HP/hit + subtle metallic sparks)
      if (t.isPlayer && fleetOn) {
        const hitShip = fleetManager.checkHullHit(t.prevPos, t.pos, 1.4, this.tmpHitPt);
        if (hitShip) {
          fleetManager.applyDamage(
            hitShip.id,
            t.isPlayer ? VULCAN_SHIP_DMG : 1.0,
            this.tmpHitPt,
            false,
            t.isPlayer ? 'GUN' : 'ALLY'
          );
          this.spawnVulcanHullSparks(this.tmpHitPt, hitShip.vel);
          t.active = false;
          continue;
        }
      }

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
    const slot = this.allocateEnemyTracerSlot();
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
    slot.isCiws = false;
    slot.canHitPlayer = true;
    slot.age = 0;
    slot.life = 2.4;
    slot.whizzed = false;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(banditVel).addScaledVector(this.tmpDir, ENEMY_CANNON_MUZZLE_VEL);
  }

  public spawnCiwsTracer(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    atPlayer: boolean
  ): void {
    const slot = this.allocateEnemyTracerSlot();
    if (!slot) return;

    this.tmpDir.copy(dir).normalize();
    if (Math.abs(this.tmpDir.y) < 0.9) {
      this.tmpVecA.set(0, 1, 0);
    } else {
      this.tmpVecA.set(1, 0, 0);
    }
    this.tmpVecB.crossVectors(this.tmpDir, this.tmpVecA).normalize();
    this.tmpVecA.crossVectors(this.tmpVecB, this.tmpDir).normalize();

    const spreadAngle = (0.3 + Math.random() * 1.25) * DEG_TO_RAD;
    const roll = Math.random() * Math.PI * 2;
    const tanSpread = Math.tan(spreadAngle);
    this.tmpDir
      .addScaledVector(this.tmpVecB, Math.cos(roll) * tanSpread)
      .addScaledVector(this.tmpVecA, Math.sin(roll) * tanSpread)
      .normalize();

    slot.active = true;
    slot.isCiws = true;
    slot.canHitPlayer = atPlayer;
    slot.age = 0;
    slot.life = 2.1;
    slot.whizzed = false;
    slot.pos.copy(origin);
    slot.prevPos.copy(origin);
    slot.vel.copy(this.tmpDir).multiplyScalar(CIWS_MUZZLE_VEL);
  }

  private allocateEnemyTracerSlot(): EnemyTracerSlot | null {
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      if (!this.enemyTracers[i].active) return this.enemyTracers[i];
    }
    let oldestSlot: EnemyTracerSlot | null = null;
    let oldest = -1;
    for (let i = 0; i < MAX_ENEMY_TRACERS; i++) {
      if (this.enemyTracers[i].age > oldest) {
        oldest = this.enemyTracers[i].age;
        oldestSlot = this.enemyTracers[i];
      }
    }
    return oldestSlot;
  }

  private updateEnemyTracers(
    dt: number,
    playerPos: THREE.Vector3,
    playerPhase: FlightPhase
  ): void {
    const canHitPlayerGlobal = playerPhase === 'AIRBORNE' && !this.playerDestroyed;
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

      if (canHitPlayerGlobal && t.canHitPlayer) {
        const dSq = this.pointToSegmentDistSq(playerPos, t.prevPos, t.pos, this.tmpHitPt);
        if (dSq <= 9.5 * 9.5) {
          t.active = false;
          this.callbacks.onPlayerGunHit(t.isCiws ? 6 : 10, this.tmpHitPt);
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
      this.enemyTracerInst.setColorAt(
        count,
        t.isCiws ? this.colorCiwsTracer : this.colorEnemyTracer
      );
      count++;
    }

    this.enemyTracerInst.count = count;
    if (count > 0) {
      this.enemyTracerInst.instanceMatrix.needsUpdate = true;
      if (this.enemyTracerInst.instanceColor) {
        this.enemyTracerInst.instanceColor.needsUpdate = true;
      }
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
    enemyManager: EnemyManager,
    fleetManager: EnemyFleetManager
  ): void {
    const bandits = enemyManager.getBandits();
    const ships = fleetManager.getShips();
    let count = 0;
    let navalSamCount = 0;
    let banditMissileCount = 0;
    let nearestThreatDist = 99999;
    let nearestIsSam = false;
    let nearestKind: EnemyMissileKind | null = null;
    let hasThreat = false;

    for (let i = 0; i < MAX_MISSILES; i++) {
      const m = this.missiles[i];
      const blip = this.missileBlips[i];
      if (!m.active) {
        blip.active = false;
        continue;
      }

      m.age += dt;
      if (m.age >= m.maxLife || (m.kind !== 'HARPOON' && m.pos.y <= 0.5)) {
        m.active = false;
        blip.active = false;
        continue;
      }

      m.prevPos.copy(m.pos);

      if (m.kind === 'HARPOON') {
        // AGM-84D Harpoon: wing-drop -> sea-skimming cruise (~14m, Mach 0.85) -> terminal pop-up -> hull slam!
        const accel = m.age < 1.2 ? 95 : 55;
        m.speed = Math.min(m.maxSpeed, m.speed + accel * dt);

        let tgtShip = fleetManager.getShipById(m.targetShipId);
        if (!tgtShip && fleetManager.isFleetEnabled() && m.age >= 0.65) {
          // If fired unlocked, opportunistically acquire closest alive ship within ±25° forward cone
          let bestD = 24000;
          for (let si = 0; si < ships.length; si++) {
            const sh = ships[si];
            if (!sh.active || sh.sinking) continue;
            const d = sh.pos.distanceTo(m.pos);
            if (d > bestD) continue;
            this.tmpDir.subVectors(sh.pos, m.pos).divideScalar(Math.max(d, 1));
            if (m.dir.dot(this.tmpDir) > 0.906) {
              bestD = d;
              tgtShip = sh;
              m.targetShipId = sh.id;
            }
          }
        }

        if (m.age < 0.65) {
          // Brief wing-drop off pylon
          m.dir.y = THREE.MathUtils.lerp(m.dir.y, -0.18, Math.min(1, dt * 4.5));
          m.dir.normalize();
        } else if (tgtShip) {
          const dx = tgtShip.pos.x - m.pos.x;
          const dz = tgtShip.pos.z - m.pos.z;
          const horizDist = Math.hypot(dx, dz);

          let targetY = 14.0;
          if (horizDist <= 220) {
            // Terminal dive slam into ship hull
            targetY = 5.5;
          } else if (horizDist <= 480) {
            // Short terminal pop-up maneuver
            targetY = 36.0;
          } else if (m.pos.y > horizDist * 0.42) {
            // High-altitude close release: steer directly downward toward target ship
            targetY = 8.0;
          }

          this.tmpVecA.set(tgtShip.pos.x, targetY, tgtShip.pos.z);
          this.tmpDir.subVectors(this.tmpVecA, m.pos).normalize();
          const maxTurn = (m.maxG * GRAVITY / Math.max(m.speed, 120)) * dt * 1.35;
          const ang = Math.acos(THREE.MathUtils.clamp(m.dir.dot(this.tmpDir), -1, 1));
          if (ang > 1e-4) {
            this.tmpVecB.crossVectors(m.dir, this.tmpDir);
            if (this.tmpVecB.lengthSq() > 1e-6) {
              this.tmpVecB.normalize();
              m.dir.applyAxisAngle(this.tmpVecB, Math.min(ang, maxTurn)).normalize();
            }
          }
        } else {
          // No ship target: hold level sea-skimming altitude at 14m
          const altErr = THREE.MathUtils.clamp((14.0 - m.pos.y) * 0.04, -0.25, 0.25);
          m.dir.y = THREE.MathUtils.lerp(m.dir.y, altErr, Math.min(1, dt * 3.0));
          m.dir.normalize();
        }

        m.vel.copy(m.dir).multiplyScalar(m.speed);
        m.pos.addScaledVector(m.vel, dt);

        // Enforce sea-skim floor so Harpoons never splash into waves prematurely
        if (m.pos.y < 6.0) {
          m.pos.y = 6.0;
          if (m.dir.y < 0) {
            m.dir.y = 0.04;
            m.dir.normalize();
          }
        }

        const hitShip = fleetManager.checkHullHit(m.prevPos, m.pos, 3.5, this.tmpHitPt);
        if (hitShip) {
          fleetManager.applyDamage(
            hitShip.id,
            m.isAllied ? 55 : 120,
            this.tmpHitPt,
            true,
            m.isAllied ? 'ALLY' : 'HARPOON'
          );
          this.spawnExplosion(this.tmpHitPt, 1.4);
          this.callbacks.onNavalExplosion(this.tmpHitPt, 1.25, false);
          m.active = false;
          blip.active = false;
          continue;
        }
      } else {
        const accel =
          m.kind === 'AIM-120'
            ? 420
            : m.kind === 'AIM-9X'
              ? 380
              : m.kind === 'ALLIED_SAM'
                ? 360
                : m.enemyKind === 'LR_SAM'
                  ? 290
                  : m.enemyKind === 'MR_SAM'
                    ? 250
                    : m.enemyKind === 'IR_AAM'
                      ? 260
                      : 310;
        m.speed = Math.min(m.maxSpeed, m.speed + accel * dt);

        if (m.friendly) {
          const tgt = enemyManager.getBanditById(m.targetBanditId);
          if (m.kind === 'ALLIED_SAM' && m.age < 0.6) {
            // Vertical VLS launch climb out of Aegis deck cell
            m.dir.set(0, 1, 0);
          } else if (tgt) {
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
              enemyManager.applyDamage(b.id, m.isAllied ? 55 : 120, this.tmpHitPt);
              m.active = false;
              blip.active = false;
              detonated = true;
              break;
            }
          }
          if (detonated) continue;
        } else {
          // Enemy incoming missile (LR_SAM / MR_SAM / BVR_AAM / IR_AAM)
          const distToPlayer = m.pos.distanceTo(playerPos);

          // Low-altitude evasion spoofs naval SAM radar locks ONLY (LR_SAM / MR_SAM < 40m altitude)
          if (
            (m.enemyKind === 'LR_SAM' || m.enemyKind === 'MR_SAM') &&
            !m.spoofed &&
            playerPos.y <= 40.0 &&
            distToPlayer > 320
          ) {
            m.spoofed = true;
            m.spoofFlareIdx = -1;
            this.setNavalNotice('SEA-SKIM LOCK BROKEN', 'SUCCESS', 2.8);
          }

          if (!m.spoofed && distToPlayer < 19500) {
            // Lateral acceleration perpendicular to missile LOS
            this.tmpLos.subVectors(playerPos, m.pos).divideScalar(Math.max(distToPlayer, 1));
            const accDotLos = this.playerWorldAccel.dot(this.tmpLos);
            this.tmpLatAcc.copy(this.playerWorldAccel).addScaledVector(this.tmpLos, -accDotLos);
            const latAccelPerp = this.tmpLatAcc.length();

            const isIr = m.enemyKind === 'IR_AAM';
            // Per-flare spoof chance (across a 6-flare burst: P_burst = 1 - (1 - pFlare)^6)
            let pFlare: number;
            if (distToPlayer > CM_EFFECTIVE_RANGE_M) {
              // Too early (> 2.0 NM): ~6% burst spoof chance
              pFlare = 0.0103;
            } else if (this.playerBreakingHard || latAccelPerp >= 10.5) {
              // Inside <= 2.0 NM + hard break turn: ~96.5% IR / ~93.4% radar
              pFlare = isIr ? 0.43 : 0.365;
            } else if (this.playerModEvading || latAccelPerp >= 6.5) {
              // Inside <= 2.0 NM + moderate turn: ~81% IR / ~73% radar
              pFlare = isIr ? 0.24 : 0.195;
            } else {
              // Inside <= 2.0 NM while flying straight & level: ~32% IR / ~23% radar
              pFlare = isIr ? 0.062 : 0.0425;
            }

            // Check active burning flares/chaff for decoy spoofing
            for (let fIdx = 0; fIdx < MAX_FLARE_POOL; fIdx++) {
              if (fIdx >= 31) break;
              const bit = 1 << fIdx;
              if ((m.checkedFlareMask & bit) !== 0) continue;
              const fl = this.flareSlots[fIdx];
              if (!fl.active || fl.age > 2.8) continue;
              const dPlayerFlare = fl.pos.distanceTo(playerPos);
              if (dPlayerFlare > 360) continue;
              this.tmpDir.subVectors(fl.pos, m.pos).normalize();
              const offNose = Math.acos(THREE.MathUtils.clamp(m.dir.dot(this.tmpDir), -1, 1)) * RAD_TO_DEG;
              if (offNose < 65) {
                m.checkedFlareMask |= bit;
                if (Math.random() < pFlare) {
                  m.spoofed = true;
                  m.spoofFlareIdx = fIdx;
                  this.setNavalNotice('MISSILE DEFEATED', 'SUCCESS', 2.8);
                  break;
                }
              }
            }
          }

          if (m.spoofed) {
            const fl = m.spoofFlareIdx >= 0 ? this.flareSlots[m.spoofFlareIdx] : null;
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

            const dNow = m.pos.distanceTo(playerPos);
            if (dNow < nearestThreatDist) {
              nearestThreatDist = dNow;
              nearestIsSam = m.kind === 'SAM';
              nearestKind = m.enemyKind;
              this.snapshot.nearestThreatPos.x = m.pos.x;
              this.snapshot.nearestThreatPos.y = m.pos.y;
              this.snapshot.nearestThreatPos.z = m.pos.z;
              hasThreat = true;
            }
            if (m.kind === 'SAM') {
              navalSamCount++;
            } else {
              banditMissileCount++;
            }

            if (playerPhase === 'AIRBORNE' && !this.playerDestroyed) {
              const dSq = this.pointToSegmentDistSq(playerPos, m.prevPos, m.pos, this.tmpHitPt);
              if (dSq <= 20.0 * 20.0) {
                this.callbacks.onPlayerMissileHit(50, this.tmpHitPt);
                m.active = false;
                blip.active = false;
                continue;
              }
            }
          }
        }
      }

      // Smoke trail puffs differentiated by missile class (VOLL: 16–20s persistent, LEISTUNG: 50%)
      let smokeRate = 18;
      let smokeStart = 0.95;
      let smokeEnd = 5.4;
      let smokeLife = 18.0;
      if (m.kind === 'HARPOON') {
        smokeRate = 16;
        smokeStart = 1.15;
        smokeEnd = 6.4;
        smokeLife = 20.0;
      } else if (m.enemyKind === 'LR_SAM') {
        smokeRate = 20;
        smokeStart = 1.25;
        smokeEnd = 7.6;
        smokeLife = 20.0;
      } else if (m.enemyKind === 'MR_SAM') {
        smokeRate = 18;
        smokeStart = 1.0;
        smokeEnd = 5.8;
        smokeLife = 18.0;
      } else if (m.enemyKind === 'BVR_AAM') {
        smokeRate = 18;
        smokeStart = 0.9;
        smokeEnd = 5.2;
        smokeLife = 18.0;
      } else if (m.enemyKind === 'IR_AAM') {
        smokeRate = 16;
        smokeStart = 0.72;
        smokeEnd = 4.0;
        smokeLife = 16.0;
      }
      m.smokeAccum += dt * smokeRate * this.smokeRateScale;
      if (m.smokeAccum >= 1) {
        m.smokeAccum = Math.min(m.smokeAccum - 1, 0.99);
        this.emitSmokePuff(
          m.pos,
          m.vel,
          false,
          smokeStart,
          smokeEnd,
          smokeLife * this.smokeLifeScale,
          0.48,
          0.16
        );
      }

      if (m.kind === 'HARPOON') {
        this.tmpScale.set(1.35, 1.35, 1.35);
      } else if (m.enemyKind === 'LR_SAM') {
        this.tmpScale.set(1.22, 1.22, 1.22);
      } else if (m.enemyKind === 'MR_SAM') {
        this.tmpScale.set(1.05, 1.05, 1.05);
      } else if (m.enemyKind === 'IR_AAM') {
        this.tmpScale.set(0.86, 0.86, 0.86);
      } else {
        this.tmpScale.set(1, 1, 1);
      }
      this.tmpQuat.setFromUnitVectors(LOCAL_Z_AXIS, m.dir);
      this.tmpMat4.compose(m.pos, this.tmpQuat, this.tmpScale);
      this.missileInst.setMatrixAt(count, this.tmpMat4);
      this.missileGlowInst.setMatrixAt(count, this.tmpMat4);
      this.missileGlowInst.setColorAt(
        count,
        m.kind === 'HARPOON'
          ? this.colorHarpoonGlow
          : m.kind === 'ALLIED_SAM'
            ? this.colorAlliedSamGlow
            : m.friendly
              ? this.colorFriendlyGlow
              : m.enemyKind === 'LR_SAM'
                ? this.colorLrSamGlow
                : m.enemyKind === 'MR_SAM'
                  ? this.colorMrSamGlow
                  : m.enemyKind === 'BVR_AAM'
                    ? this.colorBvrAamGlow
                    : m.enemyKind === 'IR_AAM'
                      ? this.colorIrAamGlow
                      : m.kind === 'SAM'
                        ? this.colorSamGlow
                        : this.colorEnemyGlow
      );
      count++;

      blip.active = true;
      blip.friendly = m.friendly;
      blip.isHarpoon = m.kind === 'HARPOON';
      blip.enemyKind = m.friendly ? null : m.enemyKind;
      blip.x = m.pos.x;
      blip.y = m.pos.y;
      blip.z = m.pos.z;
      blip.vx = m.vel.x;
      blip.vy = m.vel.y;
      blip.vz = m.vel.z;
    }

    this.activeNavalSamCount = navalSamCount;
    this.activeBanditMissileCount = banditMissileCount;
    this.activeEnemyMissileCount = navalSamCount + banditMissileCount;
    this.nearestThreatIsSam = hasThreat && nearestIsSam;
    this.nearestThreatKind = hasThreat ? nearestKind : null;
    this.snapshot.missileWarning = hasThreat && playerPhase === 'AIRBORNE';
    this.snapshot.nearestThreatDistM = hasThreat ? nearestThreatDist : 99999;
    this.snapshot.nearestThreatIsSam = this.nearestThreatIsSam;
    this.snapshot.nearestThreatKind = this.nearestThreatKind;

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

  private updateBombs(dt: number, fleetManager: EnemyFleetManager): void {
    const ships = fleetManager.getShips();
    let activeCount = 0;
    this.tmpScale.set(1, 1, 1);

    for (let i = 0; i < MAX_BOMBS; i++) {
      const b = this.bombs[i];
      if (!b.active) continue;
      b.age += dt;
      if (b.age >= b.life) {
        b.active = false;
        continue;
      }

      b.prevPos.copy(b.pos);
      // Exact constant-gravity ballistic step matching analytical CCIP solution
      b.pos.x += b.vel.x * dt;
      b.pos.y += b.vel.y * dt - 0.5 * GRAVITY * dt * dt;
      b.pos.z += b.vel.z * dt;
      b.vel.y -= GRAVITY * dt;

      // Subtle tumbling rotation toward ballistic trajectory
      b.rot.x += b.tumbleRate.x * dt;
      b.rot.y += b.tumbleRate.y * dt;
      b.rot.z += b.tumbleRate.z * dt;

      // Direct hull OBB hit -> 90 damage
      const hitShip = fleetManager.checkHullHit(b.prevPos, b.pos, 2.5, this.tmpHitPt);
      if (hitShip) {
        fleetManager.applyDamage(hitShip.id, 90, this.tmpHitPt, true, 'MK-83');
        this.spawnExplosion(this.tmpHitPt, 1.55);
        this.callbacks.onNavalExplosion(this.tmpHitPt, 1.35, false);
        b.active = false;
        continue;
      }

      // Ocean surface impact -> massive tall white water geyser + 40 splash dmg within 28m of hull edge
      if (b.pos.y <= 0.2) {
        const dy = b.prevPos.y - b.pos.y;
        const frac = Math.abs(dy) > 1e-4 ? THREE.MathUtils.clamp((b.prevPos.y - 0.2) / dy, 0, 1) : 1;
        const ix = b.prevPos.x + (b.pos.x - b.prevPos.x) * frac;
        const iz = b.prevPos.z + (b.pos.z - b.prevPos.z) * frac;
        this.tmpHitPt.set(ix, 0.2, iz);

        this.spawnWaterGeyser(this.tmpHitPt, 1.0);
        this.callbacks.onNavalExplosion(this.tmpHitPt, 1.15, true);

        if (fleetManager.isFleetEnabled()) {
          for (let si = 0; si < ships.length; si++) {
            const sh = ships[si];
            if (!sh.active || sh.sinking) continue;
            if (fleetManager.computeHullEdgeDistanceXZ(sh, ix, iz) <= 28.0) {
              fleetManager.applyDamage(sh.id, 40, this.tmpHitPt, true, 'MK-83');
            }
          }
        }
        b.active = false;
        continue;
      }

      this.tmpDebrisQuat.setFromEuler(b.rot);
      this.tmpMat4.compose(b.pos, this.tmpDebrisQuat, this.tmpScale);
      this.bombInst.setMatrixAt(activeCount, this.tmpMat4);
      activeCount++;
    }

    this.bombInst.count = activeCount;
    if (activeCount > 0) {
      this.bombInst.instanceMatrix.needsUpdate = true;
    }
  }

  private updateZunis(
    dt: number,
    enemyManager: EnemyManager,
    fleetManager: EnemyFleetManager
  ): void {
    const bandits = enemyManager.getBandits();
    const ships = fleetManager.getShips();
    const fleetOn = fleetManager.isFleetEnabled();
    let activeCount = 0;
    this.tmpScale.set(1, 1, 1);

    for (let i = 0; i < MAX_ZUNIS; i++) {
      const z = this.zunis[i];
      if (!z.active) continue;
      z.age += dt;
      if (z.age >= z.life) {
        z.active = false;
        continue;
      }

      z.prevPos.copy(z.pos);
      z.pos.x += z.vel.x * dt;
      z.pos.y += z.vel.y * dt - 0.5 * GRAVITY * dt * dt;
      z.pos.z += z.vel.z * dt;
      z.vel.y -= GRAVITY * dt;
      if (z.vel.lengthSq() > 1e-4) {
        z.dir.copy(z.vel).normalize();
      }

      // Bold white solid-rocket smoke trail persisting ~15s (scaled by smokeQuality)
      if (z.age < 1.8) {
        z.smokeAccum += dt * 24.0 * this.smokeRateScale;
        if (z.smokeAccum >= 1) {
          z.smokeAccum = Math.min(z.smokeAccum - 1, 0.99);
          this.emitSmokePuff(z.pos, z.vel, false, 1.25, 4.2, 15.0 * this.smokeLifeScale, 0.55, 0.18);
        }
      }

      // 1. Direct ship hull OBB hit -> 34 damage
      if (fleetOn) {
        const hitShip = fleetManager.checkHullHit(z.prevPos, z.pos, 2.2, this.tmpHitPt);
        if (hitShip) {
          fleetManager.applyDamage(hitShip.id, ZUNI_DIRECT_SHIP_DMG, this.tmpHitPt, true, 'ZUNI');
          this.spawnExplosion(this.tmpHitPt, 0.78);
          this.callbacks.onNavalExplosion(this.tmpHitPt, 0.78, false);
          z.active = false;
          continue;
        }
      }

      // 2. Direct bandit hit -> 45 damage
      let hitBandit = false;
      for (let j = 0; j < bandits.length; j++) {
        const b = bandits[j];
        if (!b.active) continue;
        const dSq = this.pointToSegmentDistSq(b.pos, z.prevPos, z.pos, this.tmpHitPt);
        if (dSq <= 16.0 * 16.0) {
          enemyManager.applyDamage(b.id, ZUNI_DIRECT_BANDIT_DMG, this.tmpHitPt);
          this.spawnExplosion(this.tmpHitPt, 0.72);
          this.callbacks.onNavalExplosion(this.tmpHitPt, 0.65, false);
          z.active = false;
          hitBandit = true;
          break;
        }
      }
      if (hitBandit) continue;

      // 3. Ocean miss -> water geyser + 14 splash damage within 18m of a ship hull OBB
      if (z.pos.y <= 0.3) {
        const dy = z.prevPos.y - z.pos.y;
        const t = dy > 1e-4 ? THREE.MathUtils.clamp((z.prevPos.y - 0.2) / dy, 0, 1) : 1;
        this.tmpHitPt.lerpVectors(z.prevPos, z.pos, t);
        this.tmpHitPt.y = 0.2;
        this.spawnWaterGeyser(this.tmpHitPt, 0.65);
        this.callbacks.onNavalExplosion(this.tmpHitPt, 0.55, true);

        if (fleetOn) {
          for (let j = 0; j < ships.length; j++) {
            const sh = ships[j];
            if (!sh.active || sh.sinking) continue;
            const dx = this.tmpHitPt.x - sh.pos.x;
            const dz = this.tmpHitPt.z - sh.pos.z;
            const sinH = Math.sin(sh.headingRad);
            const cosH = Math.cos(sh.headingRad);
            const localX = dx * cosH + dz * sinH;
            const localZ = -dx * sinH + dz * cosH;
            const cx = THREE.MathUtils.clamp(localX, -sh.halfBeam, sh.halfBeam);
            const cz = THREE.MathUtils.clamp(localZ, -sh.halfLength, sh.halfLength);
            if (Math.hypot(localX - cx, localZ - cz) <= ZUNI_SPLASH_RADIUS_M) {
              fleetManager.applyDamage(sh.id, ZUNI_SPLASH_SHIP_DMG, this.tmpHitPt, false, 'ZUNI');
            }
          }
        }
        z.active = false;
        continue;
      }

      this.tmpQuat.setFromUnitVectors(LOCAL_Z_AXIS, z.dir);
      this.tmpMat4.compose(z.pos, this.tmpQuat, this.tmpScale);
      this.zuniBodyInst.setMatrixAt(activeCount, this.tmpMat4);
      this.zuniGlowInst.setMatrixAt(activeCount, this.tmpMat4);
      activeCount++;
    }

    this.zuniBodyInst.count = activeCount;
    this.zuniGlowInst.count = activeCount;
    if (activeCount > 0) {
      this.zuniBodyInst.instanceMatrix.needsUpdate = true;
      this.zuniGlowInst.instanceMatrix.needsUpdate = true;
    }
  }

  private updateWaterGeysers(dt: number): void {
    for (let i = 0; i < MAX_GEYSERS; i++) {
      const g = this.geysers[i];
      if (!g.active) continue;
      g.age += dt;
      if (g.age >= g.life) {
        g.active = false;
        g.column.visible = false;
        g.ring.visible = false;
        continue;
      }
      const t = g.age / g.life;
      g.columnMat.uniforms['uAgeNorm'].value = t;

      // Rapidly shoots up to ~62m tall white geyser then settles back
      const heightCurve = t < 0.22 ? Math.sin((t / 0.22) * Math.PI * 0.5) : 1.0 - (t - 0.22) * 0.48;
      const colH = Math.max(4.0, 62.0 * heightCurve * g.scale);
      const colW = THREE.MathUtils.lerp(0.65, 1.55, Math.sqrt(t)) * g.scale;
      g.column.scale.set(colW, colH, colW);

      const rt = Math.min(1, t * 1.45);
      const ringScale = THREE.MathUtils.lerp(6.0, 58.0, Math.pow(rt, 0.55)) * g.scale;
      g.ring.scale.set(ringScale, 1, ringScale);
      g.ringMat.opacity = (1 - rt) * 0.78;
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
        e.flash.visible = false;
        e.ring.visible = false;
        continue;
      }

      if (e.age < 0.22) {
        const ft = e.age / 0.22;
        e.flash.visible = true;
        e.flash.lookAt(cameraPos);
        const fSize = THREE.MathUtils.lerp(8.0, 62.0, Math.pow(ft, 0.45)) * e.scale;
        e.flash.scale.setScalar(fSize);
        const peak = e.age < 0.025 ? e.age / 0.025 : 1.0 - (e.age - 0.025) / 0.195;
        e.flashMat.opacity = Math.max(0, peak) * 0.98;
      } else {
        e.flash.visible = false;
      }

      if (e.age < 0.48) {
        const rt = e.age / 0.48;
        e.ring.visible = true;
        e.ring.lookAt(cameraPos);
        e.ring.scale.setScalar(THREE.MathUtils.lerp(4.0, 108.0, Math.pow(rt, 0.6)) * e.scale);
        e.ringMat.opacity = (1 - rt) * (1 - rt) * 0.75;
      } else {
        e.ring.visible = false;
      }
    }
  }

  private updateFirePuffs(dt: number): void {
    let activeCount = 0;
    for (let i = 0; i < MAX_FIRE_PUFFS; i++) {
      const p = this.firePuffPool[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      p.vel.multiplyScalar(Math.exp(-dt * 2.1));
      p.vel.y += 6.2 * dt;
      p.pos.addScaledVector(p.vel, dt);
      p.rot += p.rotSpeed * dt;

      const t = p.age / p.life;
      this.fireInstPos[activeCount * 3 + 0] = p.pos.x;
      this.fireInstPos[activeCount * 3 + 1] = p.pos.y;
      this.fireInstPos[activeCount * 3 + 2] = p.pos.z;
      this.fireInstParams[activeCount * 3 + 0] = THREE.MathUtils.lerp(
        p.sizeStart,
        p.sizeEnd,
        Math.pow(t, 0.52)
      );
      this.fireInstParams[activeCount * 3 + 1] = t;
      this.fireInstParams[activeCount * 3 + 2] = p.rot;
      activeCount++;
    }

    this.fireInstGeo.instanceCount = activeCount;
    this.fireInstMesh.visible = activeCount > 0;
    if (activeCount > 0) {
      (this.fireInstGeo.attributes['aInstPos'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      (this.fireInstGeo.attributes['aInstParams'] as THREE.InstancedBufferAttribute).needsUpdate = true;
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
    const drag = Math.exp(-dt * 1.15);
    const windX = 2.6;
    const windZ = 1.3;
    let activeCount = 0;

    for (let i = 0; i < MAX_SMOKE; i++) {
      const p = this.smokePool[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }

      p.vel.multiplyScalar(drag);
      p.vel.y += p.buoyancy * dt;
      p.pos.x += (p.vel.x + windX) * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += (p.vel.z + windZ) * dt;
      p.rot += p.rotSpeed * dt;

      const t = p.age / p.life;
      const grow = Math.pow(t, 0.56);
      const fadeIn = Math.min(1, t * 10.0);
      const fadeOut = Math.pow(1 - t, 1.35);

      this.smokeInstPos[activeCount * 3 + 0] = p.pos.x;
      this.smokeInstPos[activeCount * 3 + 1] = p.pos.y;
      this.smokeInstPos[activeCount * 3 + 2] = p.pos.z;
      this.smokeInstCol[activeCount * 3 + 0] = p.r;
      this.smokeInstCol[activeCount * 3 + 1] = p.g;
      this.smokeInstCol[activeCount * 3 + 2] = p.b;
      this.smokeInstParams[activeCount * 3 + 0] = THREE.MathUtils.lerp(p.sizeStart, p.sizeEnd, grow);
      this.smokeInstParams[activeCount * 3 + 1] = fadeIn * fadeOut * p.alphaMax;
      this.smokeInstParams[activeCount * 3 + 2] = p.rot;
      activeCount++;
    }

    this.smokeInstGeo.instanceCount = activeCount;
    this.smokeInstMesh.visible = activeCount > 0;
    if (activeCount > 0) {
      (this.smokeInstGeo.attributes['aInstPos'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      (this.smokeInstGeo.attributes['aInstCol'] as THREE.InstancedBufferAttribute).needsUpdate = true;
      (this.smokeInstGeo.attributes['aInstParams'] as THREE.InstancedBufferAttribute).needsUpdate = true;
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
      if (!this.missiles[i].active) {
        this.missiles[i].isAllied = false;
        return this.missiles[i];
      }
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

  private createCloudSpriteTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, size, size);
      // Soft multi-lobe organic cloud puffs with edge fade to 0 alpha
      const lobes: ReadonlyArray<[number, number, number, number]> = [
        [64, 64, 48, 0.58],
        [44, 58, 34, 0.44],
        [84, 56, 32, 0.42],
        [56, 44, 30, 0.38],
        [74, 80, 31, 0.4],
        [46, 80, 26, 0.32],
        [86, 74, 24, 0.3],
        [64, 60, 26, 0.48],
      ];
      for (const [cx, cy, r, a] of lobes) {
        const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
        g.addColorStop(0.0, `rgba(255, 255, 255, ${a})`);
        g.addColorStop(0.45, `rgba(232, 236, 242, ${a * 0.62})`);
        g.addColorStop(0.8, `rgba(210, 216, 224, ${a * 0.22})`);
        g.addColorStop(1.0, 'rgba(200, 206, 214, 0.0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // Subtle radial mask so no lobe ever kisses the quad border
      ctx.globalCompositeOperation = 'destination-in';
      const mask = ctx.createRadialGradient(64, 64, 18, 64, 64, 62);
      mask.addColorStop(0.0, 'rgba(255,255,255,1.0)');
      mask.addColorStop(0.72, 'rgba(255,255,255,0.85)');
      mask.addColorStop(1.0, 'rgba(255,255,255,0.0)');
      ctx.fillStyle = mask;
      ctx.fillRect(0, 0, size, size);
      ctx.globalCompositeOperation = 'source-over';
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    return tex;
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

  private buildMk83Geometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.CylinderGeometry(0.18, 0.2, 2.2, 8);
    body.rotateX(Math.PI / 2);
    parts.push(body);

    const nose = new THREE.ConeGeometry(0.18, 0.72, 8);
    nose.rotateX(-Math.PI / 2);
    nose.translate(0, 0, -1.46);
    parts.push(nose);

    const tail = new THREE.CylinderGeometry(0.2, 0.08, 0.45, 8);
    tail.rotateX(Math.PI / 2);
    tail.translate(0, 0, 1.32);
    parts.push(tail);

    const finH = new THREE.BoxGeometry(0.68, 0.04, 0.42);
    finH.translate(0, 0, 1.38);
    parts.push(finH);

    const finV = new THREE.BoxGeometry(0.04, 0.68, 0.42);
    finV.translate(0, 0, 1.38);
    parts.push(finV);

    const nonIdx: THREE.BufferGeometry[] = [];
    let totalVerts = 0;
    for (let i = 0; i < parts.length; i++) {
      const src = parts[i];
      const g = src.index ? src.toNonIndexed() : src;
      if (!g.attributes['normal']) g.computeVertexNormals();
      totalVerts += g.attributes['position'].count;
      nonIdx.push(g);
      if (g !== src) src.dispose();
    }
    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    let offset = 0;
    for (let i = 0; i < nonIdx.length; i++) {
      const g = nonIdx[i];
      const p = g.attributes['position'] as THREE.BufferAttribute;
      const n = g.attributes['normal'] as THREE.BufferAttribute;
      positions.set(p.array as Float32Array, offset);
      normals.set(n.array as Float32Array, offset);
      offset += p.count * 3;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    merged.computeBoundingSphere();
    return merged;
  }

  private bindInput(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  private handleBlur = (): void => {
    this.triggerHeld = false;
    this.mouseTriggerHeld = false;
    this.heldFireCode = null;
    this.triggerBlockedFromLaunch = false;
  };

  private handleVisibility = (): void => {
    if (document.hidden) {
      this.triggerHeld = false;
      this.mouseTriggerHeld = false;
      this.heldFireCode = null;
      this.triggerBlockedFromLaunch = false;
    }
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.inputEnabled) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable ||
        Boolean(target.closest?.('.rt-settings-backdrop')))
    ) {
      return;
    }
    if (event.metaKey || event.altKey || event.ctrlKey) return;

    const k = event.key.toLowerCase();
    const isCycleAlias = k === 'u' && !this.settings.isTokenBoundAnywhere('key:u');
    if (this.settings.matchesEvent('cycleWeapon', event) || isCycleAlias) {
      event.preventDefault();
      if (!event.repeat) {
        const idx = WEAPON_ORDER.indexOf(this.weaponMode);
        this.weaponMode = WEAPON_ORDER[(idx + 1) % WEAPON_ORDER.length];
        this.callbacks.onWeaponSwitch(this.weaponMode);
      }
      return;
    }

    if (this.settings.matchesEvent('fireWeapon', event)) {
      if (this.lastPlayerPhase === 'AIRBORNE' && !this.triggerBlockedFromLaunch) {
        this.triggerHeld = true;
        this.heldFireCode = event.code;
        if (!event.repeat) {
          this.pendingSingleShot = true;
        }
      }
      return;
    }

    if (event.repeat) return;

    if (this.settings.matchesEvent('aimLock', event)) {
      this.pendingTargetCycle = true;
      return;
    }
    if (this.settings.matchesEvent('flares', event)) {
      this.pendingFlareBurst = true;
      return;
    }

    switch (k) {
      case 'k':
        this.callbacks.onToggleOrSpawnWave();
        break;
      case 'n':
        this.callbacks.onToggleFleet();
        break;
      default:
        break;
    }
  };

  private handleKeyUp = (event: KeyboardEvent): void => {
    if (
      event.code === this.heldFireCode ||
      this.settings.matchesEvent('fireWeapon', event)
    ) {
      this.triggerHeld = false;
      this.heldFireCode = null;
      this.triggerBlockedFromLaunch = false;
    }
  };
}
