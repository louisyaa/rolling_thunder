import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { AssetRegistry } from '../assets/AssetProbe';
import { AudioCore } from '../audio/AudioCore';
import { JetAudio } from '../audio/JetAudio';
import { StormAudio } from '../audio/StormAudio';
import { CareerManager } from '../career/CareerManager';
import { AlliedForcesManager } from '../combat/AlliedForcesManager';
import { EnemyFleetManager } from '../combat/EnemyFleetManager';
import { EnemyManager } from '../combat/EnemyManager';
import { WeaponsSystem } from '../combat/WeaponsSystem';
import { Cockpit } from '../flight/Cockpit';
import { FlightPhysics } from '../flight/FlightPhysics';
import { MissionManager } from '../missions/MissionManager';
import { Atmosphere } from '../scene/Atmosphere';
import { CAT1_START_Z, CAT1_X, Carrier } from '../scene/Carrier';
import { DeckCrew } from '../scene/DeckCrew';
import { HornetFleet } from '../scene/HornetModel';
import { Ocean } from '../scene/Ocean';
import { SettingsManager, type ControlMode } from '../settings/SettingsManager';
import type {
  CameraMode,
  CareerSnapshot,
  DestructionReason,
  EnemyMissileKind,
  HornetSkinId,
  LoadoutRackId,
  MissionArchetype,
  MissionDifficulty,
  MissionSnapshot,
  SeaState,
  TelemetrySnapshot,
  TgpFlirMode,
  TgpHudState,
  TgpZoomIndex,
  TrainingConfig,
  WeatherPreset,
  WingmanOrder,
} from '../types';
import { FlightHud, type FreeLookHudContext } from '../ui/FlightHud';

const WEATHER_ORDER: WeatherPreset[] = ['NOON', 'GOLDEN', 'DAWN', 'STORM', 'NIGHT', 'N-CLOUD', 'N-STORM'];
const SEA_ORDER: SeaState[] = ['CALM', 'MOD', 'ROUGH'];
const DEFAULT_TRAINING_CONFIG: TrainingConfig = {
  startMode: 'CAT1',
  gunAmmo: 578,
  aim9xAmmo: 4,
  aim120Ammo: 4,
  harpoonAmmo: 4,
  mk83Ammo: 8,
  zuniAmmo: 16,
  flares: 96,
  infiniteAmmo: false,
};
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TGP_ZOOM_LEVELS = [
  { label: 'WIDE 1X', fov: 42.0, slewScale: 1.0 },
  { label: 'MED 4X', fov: 11.0, slewScale: 0.28 },
  { label: 'NAR 10X', fov: 4.5, slewScale: 0.11 },
  { label: 'EXP 22X', fov: 2.0, slewScale: 0.045 },
] as const;
const TGP_POD_LOCAL_OFFSET = new THREE.Vector3(-0.75, 1.35, -2.1);

/**
 * Core direct-rendering Three.js engine for Rolling Thunder (Phase 2 Flight Ops).
 * Preserves Phase 1 visuals, HDRI lighting, Three.js Water, and zero post-processing
 * while driving the controllable F/A-18E Super Hornet, retractable landing gear,
 * US Navy exterior lighting, 3D Prandtl-Glauert Mach 1 vapor cone, 3D Cockpit,
 * collimated green HUD + JHMCS helmet cueing, 360° mouse free-look,
 * mouse-wheel proportional throttle, 4 seamless camera modes, and unified Web Audio.
 */
export class Engine {
  /** World-space aim vector aligned with the pilot's active camera / JHMCS sight (Phase 3 weapons hook) */
  public readonly aimDirectionWorld = new THREE.Vector3(0, 0, -1);
  /** True when Cockpit [1] pilot head-look is turned > 14° off-boresight (JHMCS active) */
  public isOffBoresight = false;
  /** Persistent Phase 6A SettingsManager shared across all subsystems & Overlay UI */
  public readonly settings = new SettingsManager();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly registry: AssetRegistry;
  private readonly audioCore: AudioCore;
  private readonly atmosphere: Atmosphere;
  private readonly ocean: Ocean;
  private readonly carrierMotionGroup = new THREE.Group();
  private readonly carrier: Carrier;
  private readonly hornetFleet: HornetFleet;
  private readonly deckCrew: DeckCrew;
  private readonly stormAudio: StormAudio;
  private readonly jetAudio: JetAudio;
  private readonly flightPhysics: FlightPhysics;
  private readonly cockpit: Cockpit;
  private readonly flightHud: FlightHud;
  private readonly enemyManager: EnemyManager;
  private readonly enemyFleetManager: EnemyFleetManager;
  private readonly alliedForces: AlliedForcesManager;
  private readonly missionManager: MissionManager;
  private readonly careerManager: CareerManager;
  private readonly weaponsSystem: WeaponsSystem;
  private launchingMission = false;
  private lastTimerTickSec = -1;
  private openControlsHandler: (() => void) | null = null;
  private settingsModalOpen = false;
  private prevControlMode: ControlMode = 'MOUSE_AIM';

  private readonly unsubRegistry: () => void;
  private readonly unsubStormAudio: () => void;
  private readonly unsubAudioCore: () => void;
  private readonly unsubSettings: () => void;
  private readonly telemetryListeners = new Set<(snap: TelemetrySnapshot) => void>();
  private readonly clock = new THREE.Clock();
  private readonly resizeObserver: ResizeObserver | null = null;
  private readonly canvasElement: HTMLCanvasElement;

  private cameraMode: CameraMode = 'COCKPIT';
  private animationFrameId = 0;
  private elapsed = 0;
  private fpsAccumTime = 0;
  private fpsFrameCount = 0;
  private currentFps = 60;
  private currentFrameMs = 16.6;
  private lastTelemetryEmit = 0;
  private viewportW = 1;
  private viewportH = 1;

  // Smooth Chase / Orbit tracking state
  private readonly chaseCamPos = new THREE.Vector3();
  private readonly chaseLookAt = new THREE.Vector3();
  private chaseInitialized = false;
  private readonly prevPlayerPos = new THREE.Vector3();
  private hasPrevPlayerPos = false;

  // Supersonic Mach-cone boundary crossing state (Chase [2] & Pri-Fly Tower [4])
  private prevChaseAheadOfMachCone = false;
  private prevTowerAheadOfMachCone = false;
  private machConeBoomCooldown = 0;

  // 360° Mouse Free-Look & Pointer-Lock state (Cockpit [1] & Chase [2])
  private lookYawTarget = 0;
  private lookPitchTarget = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private isDraggingLook = false;
  private dragExceededThreshold = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragLastX = 0;
  private dragLastY = 0;
  private isPointerLocked = false;
  private offBoresightDeg = 0;

  // Scratch vectors & quaternions (zero per-frame heap allocations)
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpLookTarget = new THREE.Vector3();
  private readonly tmpOrbitOffset = new THREE.Vector3();
  private readonly tmpOrbitCenter = new THREE.Vector3();
  private readonly tmpDelta = new THREE.Vector3();
  private readonly tmpCarrierPos = new THREE.Vector3();
  private readonly tmpNosePos = new THREE.Vector3();
  private readonly tmpRightEnginePos = new THREE.Vector3();
  private readonly tmpToCam = new THREE.Vector3();
  private readonly tmpVelDir = new THREE.Vector3();
  private readonly destructionOrigin = new THREE.Vector3();
  private playerDestroyed = false;
  private preCrashCameraMode: CameraMode | null = null;
  private destructionElapsed = 0;
  private destructionSlowMoTimer = 0;
  private impactFlashTimeoutId: number | null = null;
  private sortieElapsedSec = 0;
  private lastFatalThreatKind: EnemyMissileKind | null = null;
  private menuOpen = true;
  private sessionStarted = false;
  private trainingConfig: TrainingConfig = { ...DEFAULT_TRAINING_CONFIG };
  private readonly tmpHeroJetPos = new THREE.Vector3();
  private readonly tmpHeroCamPos = new THREE.Vector3();
  private readonly tmpHeroLookAt = new THREE.Vector3();
  private readonly tmpHeroRight = new THREE.Vector3();
  private readonly tmpHeroFwd = new THREE.Vector3();
  private readonly tmpHeroUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpOrbitEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpOrbitQuat = new THREE.Quaternion();
  private readonly tmpOrbitYawQuat = new THREE.Quaternion();
  // Hybrid Mouse-Aim Instructor + Free-Look state (zero per-frame heap allocations)
  private readonly mouseAimDirWorld = new THREE.Vector3(0, 0, -1);
  private mouseAimInitialized = false;
  private hasMousePos = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private cursorViewportX = 0;
  private cursorViewportY = 0;
  private cursorInsideCanvas = false;
  private isRmbFreeLook = false;
  private isKeyFreeLook = false;
  private freeLookKeyCode: string | null = null;
  private readonly tmpAimCamRight = new THREE.Vector3();
  private readonly tmpAimCamUp = new THREE.Vector3();
  private readonly tmpAimQuat = new THREE.Quaternion();
  private readonly tmpAimClampAxis = new THREE.Vector3();

  private readonly hudLookCtx: FreeLookHudContext = {
    offBoresightDeg: 0,
    isOffBoresight: false,
    lookHeadingDeg: 0,
    pointerLocked: false,
    chaseFreeLookActive: false,
    weather: 'NOON',
    lightningFlash: 0,
    mouseAimActive: false,
    mouseAimDirWorld: this.mouseAimDirWorld,
    freeLookHeld: false,
  };

  // AN/AAQ-28 LITENING II/III FLIR Targeting Pod state (reuses main camera — zero 2nd render pass!)
  private tgpZoomIndex: TgpZoomIndex = 0;
  private tgpFlirMode: TgpFlirMode = 'WHOT';
  private tgpYawWorld = 0;
  private tgpPitchWorld = -0.14;
  private tgpManualSlew = false;
  private prevTgpTargetKey = -999;
  private readonly tgpPodPos = new THREE.Vector3();
  private readonly tgpLookDir = new THREE.Vector3(0, 0, -1);
  private readonly tgpHudState: TgpHudState = {
    zoomIndex: 0,
    zoomLabel: 'WIDE 1X',
    fovDeg: 42,
    flirMode: 'WHOT',
    trackMode: 'SNOWPLOW',
    podHeadingDeg: 0,
    podElevDeg: -8,
    targetKind: 'NONE',
    targetClassLabel: '',
    targetThreatLabel: '',
    targetPriority: 0,
    targetRangeNm: 0,
    targetHpPct: 0,
    targetCrippled: false,
    laserCode: '1688',
  };

  constructor(canvas: HTMLCanvasElement, hudRoot: HTMLElement) {
    this.canvasElement = canvas;

    // Direct WebGLRenderer — no UnrealBloomPass, no EffectComposer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

    this.viewportW = Math.max(canvas.clientWidth || window.innerWidth || 1, 1);
    this.viewportH = Math.max(canvas.clientHeight || window.innerHeight || 1, 1);
    this.renderer.setSize(this.viewportW, this.viewportH, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.85;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Always enabled so switching [1] COCKPIT <-> external views never recompiles shaders
    this.renderer.localClippingEnabled = true;

    this.scene = new THREE.Scene();
    // Immediate visible sky-blue fallback before HDRIs finish streaming
    this.scene.background = new THREE.Color(0x3a6494);

    this.camera = new THREE.PerspectiveCamera(64, this.viewportW / this.viewportH, 0.08, 48000);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxDistance = 820;
    this.controls.minDistance = 8;
    this.controls.maxPolarAngle = Math.PI * 0.492;

    this.registry = new AssetRegistry();
    this.audioCore = new AudioCore();
    this.stormAudio = new StormAudio(this.registry, this.audioCore);
    this.jetAudio = new JetAudio(this.audioCore);

    this.atmosphere = new Atmosphere(this.scene, this.renderer, {
      onLightningStrike: (distanceNorm) => {
        this.stormAudio.triggerLightning(distanceNorm);
      },
    });

    this.ocean = new Ocean(this.atmosphere.getSunDirection());
    this.scene.add(this.ocean.group);

    const maxAnisotropy = Math.max(1, this.renderer.capabilities.getMaxAnisotropy() || 1);
    this.carrier = new Carrier(this.registry, maxAnisotropy, {
      onDeckHeightChange: (deckHeight) => {
        this.handleDeckHeightChange(deckHeight);
      },
    });

    this.careerManager = new CareerManager();

    this.hornetFleet = new HornetFleet(this.registry, undefined, {
      onPlayerModelUpgraded: () => this.prewarmShaders(),
      onAlliedTemplateReady: () => {
        this.hornetFleet.resetAlliedExteriorPool();
        this.alliedForces?.rebuildWingmanMeshes(() =>
          this.hornetFleet.createAlliedHornetExterior()
        );
        this.hornetFleet.applySkin(this.careerManager.getSnapshot().activeSkin);
        this.prewarmShaders();
      },
    });
    this.hornetFleet.applySkin(this.careerManager.getSnapshot().activeSkin);
    this.deckCrew = new DeckCrew(this.registry);

    // Group carrier + parked jets + crew so ocean swell pitches/rolls them in perfect sync
    this.carrierMotionGroup.add(this.carrier.group);
    this.carrierMotionGroup.add(this.hornetFleet.group);
    this.carrierMotionGroup.add(this.deckCrew.group);
    this.scene.add(this.carrierMotionGroup);

    // Controllable Player Hero F/A-18 lives directly in world scene
    this.scene.add(this.hornetFleet.playerGroup);

    // Phase 2 Flight Physics, 3D F/A-18E Cockpit, and Collimated Green Flight HUD
    this.flightPhysics = new FlightPhysics(this.carrier, {
      onCatapultLaunch: () => {
        this.jetAudio.playCatapultLaunch();
        this.weaponsSystem.disarmTriggerUntilRelease();
        this.enemyManager.notifyPlayerLaunched();
        this.enemyFleetManager.notifyPlayerLaunched();
      },
      onMechanicalToggle: (kind) => {
        this.jetAudio.playMechanicalClunk(kind);
      },
      onWireTrap: (wireNumber) => {
        this.jetAudio.playWireTrap();
        const preHp = this.flightPhysics.getPlayerHealth();
        const preFire = this.flightPhysics.isEngineOnFire();
        this.careerManager.recordWireTrap(preHp);
        const serviceSec = this.weaponsSystem.computeDeckServiceSeconds(preHp, preFire);
        const mResult = this.missionManager.handleWireTrap(wireNumber);
        if (mResult === 'READY_DEBRIEF') {
          this.finalizeActiveMission(true, wireNumber);
          this.hornetFleet.setEngineFire(false);
          this.weaponsSystem.replenishAll();
          this.weaponsSystem.syncPlayerHealth(100, false);
        } else {
          this.flightPhysics.startDeckService(serviceSec);
          this.hornetFleet.setEngineFire(false);
        }
        this.emitTelemetryNow();
      },
      onDeckServiceComplete: () => {
        this.hornetFleet.setEngineFire(false);
        this.weaponsSystem.replenishAll();
        this.weaponsSystem.syncPlayerHealth(100, false);
        this.flightPhysics.resetToCat1();
        this.weaponsSystem.setNavalNotice(
          'REARM & REPAIR COMPLETE — CAT 1 READY',
          'SUCCESS',
          3.6
        );
        this.emitTelemetryNow();
      },
      onRequestRestart: () => {
        this.restartSortie();
      },
      onCrash: (reason) => {
        this.triggerPlayerDestruction(reason, this.flightPhysics.position);
      },
      onReset: () => {
        if (!this.launchingMission && this.missionManager.isMissionActive()) {
          this.missionManager.recordAirframeLoss();
        }
        this.playerDestroyed = false;
        this.destructionSlowMoTimer = 0;
        this.sortieElapsedSec = 0;
        this.lastFatalThreatKind = null;
        if (this.impactFlashTimeoutId !== null) {
          window.clearTimeout(this.impactFlashTimeoutId);
          this.impactFlashTimeoutId = null;
        }
        this.canvasElement.classList.remove('is-destroyed-fx', 'is-impact-flash');
        this.hornetFleet.playerGroup.visible = true;
        this.hornetFleet.setEngineFire(false);
        this.jetAudio?.reset();
        this.weaponsSystem.resetOnCat1();
        this.enemyManager.clearThreatLocks();
        this.enemyFleetManager.clearThreatLocks();
        this.alliedForces.resetForSortie(this.tmpCarrierPos);
        this.chaseInitialized = false;
        this.hasPrevPlayerPos = false;
        this.prevChaseAheadOfMachCone = false;
        this.prevTowerAheadOfMachCone = false;
        this.recenterFreeLook(true);
        const restoreMode = this.preCrashCameraMode ?? this.cameraMode;
        this.preCrashCameraMode = null;
        this.setCameraMode(restoreMode);
      },
    }, this.settings);
    this.scene.add(this.flightPhysics.effectsGroup);

    // Phase 3 Air-to-Air Combat: Supersonic AI Bandits & GC-Pooled Weapons/VFX
    this.enemyManager = new EnemyManager({
      onSonicBoom: (banditPos, listenerPos, intensity) => {
        this.jetAudio.triggerSonicBoom(banditPos, listenerPos, intensity);
      },
      onLaunchEnemyMissile: (origin, vel, dir, kind) => {
        this.weaponsSystem.spawnEnemyMissile(origin, vel, dir, kind);
      },
      onFireEnemyCannon: (origin, dir, banditVel) => {
        this.weaponsSystem.spawnEnemyTracer(origin, dir, banditVel);
      },
      onBanditDamaged: (hitPos, vel) => {
        this.weaponsSystem.spawnHitSparks(hitPos, vel);
      },
      onBanditDestroyed: (pos) => {
        this.weaponsSystem.spawnExplosion(pos, 1.0);
        this.jetAudio.playExplosion(pos, this.camera.position, 1.0);
        if (!this.playerDestroyed) {
          this.jetAudio.playKillConfirm();
        }
        this.missionManager.recordBanditDestroyed();
        this.careerManager.recordBanditKill();
      },
      onEmitSmoke: (pos, vel, dark) => {
        this.weaponsSystem.emitSmokePuff(pos, vel, dark);
      },
    });
    this.scene.add(this.enemyManager.group);

    // Phase 4/5B Naval Strike: Hostile Flotilla (CV / DDG / FFG / 2× Cargo) with Phalanx CIWS
    this.enemyFleetManager = new EnemyFleetManager({
      onLaunchSam: (origin, vel, dir, kind) => {
        this.weaponsSystem.spawnEnemyMissile(origin, vel, dir, kind);
      },
      onFireCiwsTracer: (origin, dir, atPlayer) => {
        this.weaponsSystem.spawnCiwsTracer(origin, dir, atPlayer);
      },
      onHarpoonIntercepted: (slotIndex) => {
        this.weaponsSystem.interceptHarpoon(slotIndex);
      },
      onShipDamaged: (hitPos, isMajor) => {
        if (isMajor) {
          this.weaponsSystem.spawnHitSparks(hitPos, this.tmpCarrierPos);
        }
      },
      onShipSunk: (pos, shipName, shipClass, weaponKind) => {
        this.weaponsSystem.spawnShipSinkingBlast(pos, shipName);
        this.jetAudio.playNavalExplosion(pos, this.camera.position, 1.5, true);
        if (!this.playerDestroyed) {
          this.jetAudio.playKillConfirm();
        }
        if (shipClass === 'CV') {
          this.weaponsSystem.setNavalNotice(
            'FEINDTRÄGER VERSENKT — LUFTNACHSCHUB GESTOPPT!',
            'SUCCESS',
            5.2
          );
        }
        this.missionManager.recordShipSunk(shipClass);
        this.careerManager.recordShipSunk(shipClass, weaponKind);
      },
      onShipSecondaryBlast: (pos) => {
        this.weaponsSystem.spawnExplosion(pos, 1.15);
        this.jetAudio.playNavalExplosion(pos, this.camera.position, 1.15, false);
      },
      onEmitSmoke: (pos, vel, dark, sizeStart, sizeEnd, life) => {
        this.weaponsSystem.emitSmokePuff(pos, vel, dark, sizeStart, sizeEnd, life);
      },
      onCarrierLaunchBandits: (origin, forwardDir, count) => {
        const launched = this.enemyManager.spawnCarrierBandit(origin, forwardDir, count);
        if (launched > 0) {
          this.weaponsSystem.setNavalNotice(
            `FEINDTRÄGER STARTET ${launched}× ABFANGJÄGER!`,
            'ALERT',
            4.0
          );
        }
      },
      onConvoyRespawned: () => {
        this.weaponsSystem.setNavalNotice('NEW ENEMY CONVOY INBOUND — 10 NM', 'INFO', 3.8);
      },
    });
    this.scene.add(this.enemyFleetManager.group);
    this.scene.add(this.enemyFleetManager.vfxGroup);

    // Phase 5B Allied Carrier Strike Group (USS BARRY DDG-52) & 4–8 Jet F/A-18E Squadron
    this.alliedForces = new AlliedForcesManager(
      {
        onFireAlliedMissile: (origin, vel, dir, targetBanditId, kind, targetShipId) => {
          this.weaponsSystem.spawnAlliedMissile(
            origin,
            vel,
            dir,
            targetBanditId,
            kind,
            targetShipId ?? null
          );
        },
        onFireAlliedTracer: (origin, dir, shooterVel, speedMps, damage) => {
          this.weaponsSystem.spawnAlliedTracer(origin, dir, shooterVel, speedMps, damage);
        },
      },
      () => this.hornetFleet.createAlliedHornetExterior()
    );
    this.scene.add(this.alliedForces.group);
    this.scene.add(this.alliedForces.vfxGroup);

    // Phase 5 Procedural Mission Generator & Tracker
    this.missionManager = new MissionManager();

    this.weaponsSystem = new WeaponsSystem({
      onGunShake: (amt) => {
        this.flightPhysics.applyExternalShake(amt);
      },
      onMissileLaunch: (kind) => {
        this.jetAudio.playMissileLaunch(kind);
        this.flightPhysics.applyExternalShake(kind === 'HARPOON' ? 0.36 : 0.32);
      },
      onBombDrop: () => {
        this.jetAudio.playBombRelease();
        this.flightPhysics.applyExternalShake(0.24);
      },
      onZuniLaunch: () => {
        this.jetAudio.playZuniLaunch();
        this.flightPhysics.applyExternalShake(0.16);
      },
      onFlarePop: () => {
        this.jetAudio.playFlarePop();
      },
      onWeaponSwitch: () => {
        this.jetAudio.playWeaponSelectClick();
      },
      onBulletWhiz: () => {
        this.jetAudio.playBulletWhiz();
      },
      onPlayerMissileHit: (damage, impactPos) => {
        const outcome = this.flightPhysics.applyMissileHit(damage);
        if (outcome === 'DAMAGED') {
          this.missionManager.recordDamage(damage);
          const hp = this.flightPhysics.getPlayerHealth();
          const onFire = this.flightPhysics.isEngineOnFire();
          this.weaponsSystem.syncPlayerHealth(hp, onFire, 0.85);
          this.weaponsSystem.spawnHitBurst(impactPos, this.flightPhysics.velocity);
          this.hornetFleet.setEngineFire(onFire);
          this.jetAudio.playDamageImpact();
          this.jetAudio.playMasterCautionChime();
          this.emitTelemetryNow();
        } else if (outcome === 'DESTROYED') {
          this.missionManager.recordDamage(damage);
          this.lastFatalThreatKind = this.weaponsSystem.getSnapshot().nearestThreatKind;
          this.triggerPlayerDestruction('MISSILE', impactPos);
        }
      },
      onPlayerGunHit: (damage, impactPos) => {
        const outcome = this.flightPhysics.applyGunHit(damage);
        if (outcome === 'DESTROYED') {
          this.missionManager.recordDamage(damage);
          this.triggerPlayerDestruction('GUNFIRE', impactPos);
        } else if (outcome === 'IGNITED') {
          this.missionManager.recordDamage(damage);
          const hp = this.flightPhysics.getPlayerHealth();
          const onFire = this.flightPhysics.isEngineOnFire();
          this.weaponsSystem.syncPlayerHealth(hp, onFire, 0.85);
          this.weaponsSystem.spawnHitBurst(impactPos, this.flightPhysics.velocity);
          this.hornetFleet.setEngineFire(onFire);
          this.jetAudio.playDamageImpact();
          this.jetAudio.playMasterCautionChime();
          this.emitTelemetryNow();
        } else if (outcome === 'DAMAGED') {
          this.missionManager.recordDamage(damage);
          const hp = this.flightPhysics.getPlayerHealth();
          const onFire = this.flightPhysics.isEngineOnFire();
          this.weaponsSystem.syncPlayerHealth(hp, onFire, 0.32);
          this.weaponsSystem.spawnHitSparks(impactPos, this.flightPhysics.velocity);
          this.jetAudio.playGunHitOnPlayer();
          this.emitTelemetryNow();
        }
      },
      onPlayerMidairCollision: (impactPos) => {
        this.triggerPlayerDestruction('COLLISION', impactPos);
      },
      onNavalExplosion: (pos, intensity, isWaterGeyser) => {
        this.jetAudio.playNavalExplosion(pos, this.camera.position, intensity, isWaterGeyser);
      },
      onToggleOrSpawnWave: () => {
        this.toggleBandits();
      },
      onToggleFleet: () => {
        this.toggleFleet();
      },
      onTargetLocked: () => {
        if (this.cameraMode === 'TGP') {
          this.tgpManualSlew = false;
        }
      },
      onTargetUnlocked: () => {
        if (this.cameraMode === 'TGP') {
          // Hold current gimbal yaw/elevation smoothly — never snap or jerk away!
          this.tgpManualSlew = true;
        }
      },
    }, this.settings);
    this.scene.add(this.weaponsSystem.group);

    this.cockpit = new Cockpit();
    this.scene.add(this.cockpit.group);

    // Exclude heavy combat VFX, naval wake/fire VFX, allied wake/AB VFX, rain curtains, night starfield, overcast deck, 3D cockpit, deck steam & high-AoA vapor from the 256px Water reflection pass
    this.ocean.setReflectionExcludedObjects([
      this.weaponsSystem.group,
      this.enemyFleetManager.vfxGroup,
      this.alliedForces.vfxGroup,
      this.atmosphere.getRainGroup(),
      this.atmosphere.getNightSkyGroup(),
      this.atmosphere.getOvercastDeckGroup(),
      this.cockpit.group,
      this.flightPhysics.effectsGroup,
      this.hornetFleet.getHighAoaVaporGroup(),
    ]);

    this.flightHud = new FlightHud(
      hudRoot,
      {
        onToggleInvertPitch: () => this.toggleInvertPitch(),
        onResetCat1: () => this.restartSortie(),
        onOpenControls: () => this.openControlsModal(),
      },
      this.settings
    );
    this.flightHud.resize(this.viewportW, this.viewportH);
    this.flightHud.setMenuHidden(true);

    // Initial deck height sync, randomized weather/sea, and configured training loadout
    this.handleDeckHeightChange(this.carrier.getDeckHeight());
    this.rollRandomWeather();
    this.weaponsSystem.applyTrainingConfig(this.trainingConfig);
    this.flightPhysics.setInputEnabled(false);
    this.weaponsSystem.setInputEnabled(false);

    // Sync initial aircraft & cockpit placement on Catapult 1 before setting initial camera
    this.flightPhysics.update(0.016, this.carrierMotionGroup);
    this.syncPlayerTransform();
    this.cockpit.syncTransform(this.flightPhysics.position, this.flightPhysics.quaternion);
    this.setCameraMode('COCKPIT');

    if (this.menuOpen) {
      this.hornetFleet.setPlayerCockpitView(false);
      this.hornetFleet.playerGroup.visible = true;
      this.cockpit.setVisible(false);
      this.deckCrew.group.visible = false;
    }

    // Boot in peaceful FREE FLIGHT mode (0 bandits; toggle via [K] or top-left UI button)
    this.tmpCarrierPos.set(0, this.carrier.getDeckHeight() + 2, 0);

    // Pre-warm Mach vapor cone, afterburner plumes, rain curtains, combat VFX & night sky shaders once
    this.prewarmShaders();

    // Bind 360° mouse free-look, pointer-lock, double-click recenter & wheel throttle
    this.bindMouseControls();

    // Subscribe to asset/audio/settings updates to refresh HUD, audio buses & FOV live
    this.unsubRegistry = this.registry.subscribe(() => this.emitTelemetryNow());
    this.unsubStormAudio = this.stormAudio.subscribe(() => this.emitTelemetryNow());
    this.unsubAudioCore = this.audioCore.subscribe(() => this.emitTelemetryNow());
    this.prevControlMode = this.settings.getSnapshot().controlMode;
    this.unsubSettings = this.settings.subscribe((s) => {
      this.audioCore.setBusVolume('master', s.volMaster);
      this.audioCore.setBusVolume('engine', s.volEngine);
      this.audioCore.setBusVolume('combat', s.volCombat);
      this.audioCore.setBusVolume('avionics', s.volAvionics);
      this.audioCore.setBusVolume('ui', s.volUi);
      if (s.controlMode !== this.prevControlMode) {
        this.prevControlMode = s.controlMode;
        this.mouseAimInitialized = false;
        this.hasMousePos = false;
      }
      if (!this.menuOpen && !this.playerDestroyed) {
        if (this.cameraMode === 'COCKPIT') {
          this.camera.fov = s.fovDeg;
          this.camera.updateProjectionMatrix();
        } else if (this.cameraMode === 'CHASE') {
          this.camera.fov = Math.max(48, s.fovDeg - 8);
          this.camera.updateProjectionMatrix();
        }
      }
    });

    window.addEventListener('resize', this.handleResize);
    if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(canvas.parentElement);
    }

    // Start render loop immediately (never block frame 1 on async asset loads)
    this.startLoop();
  }

  public getTelemetrySnapshot(): TelemetrySnapshot {
    const c = this.weaponsSystem.getSnapshot();
    return {
      fps: this.currentFps,
      frameTimeMs: this.currentFrameMs,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      weather: this.atmosphere.getPreset(),
      seaState: this.ocean.getSeaState(),
      cameraMode: this.cameraMode,
      deckHeight: this.carrier.getDeckHeight(),
      jetFlipped: this.hornetFleet.isJetFlipped(),
      assets: this.registry.getSnapshot(),
      assetErrors: this.registry.getErrors(),
      audio: this.stormAudio.getSnapshot(),
      flight: this.flightPhysics.getSnapshot(),
      combat: {
        weaponMode: c.weaponMode,
        splashCount: c.splashCount,
        waveNumber: c.waveNumber,
        aliveBandits: c.aliveBandits,
        combatEnabled: c.combatEnabled,
        fleetEnabled: c.fleetEnabled,
        aliveShips: c.aliveShips,
        shipsSunkCount: c.shipsSunkCount,
      },
      tgp: {
        zoomIndex: this.tgpZoomIndex,
        zoomLabel: TGP_ZOOM_LEVELS[this.tgpZoomIndex].label,
        flirMode: this.tgpFlirMode,
      },
      mission: this.missionManager.getSnapshot(),
      wingmanOrder: this.alliedForces.getWingmanOrder(),
      alliedCount: this.alliedForces.getSnapshot().squadronCount,
      career: this.careerManager.getSnapshot(),
      activeSkin: this.hornetFleet.getCurrentSkin(),
      activeRack: this.careerManager.getSnapshot().activeRack,
      menuOpen: this.menuOpen,
      sessionStarted: this.sessionStarted,
      trainingConfig: this.trainingConfig,
      sortieElapsedSec: this.sortieElapsedSec,
      fatalThreatKind: this.lastFatalThreatKind,
      missionFailReason: this.missionManager.getSnapshot().failReason,
    };
  }

  public playUiHover(): void {
    this.jetAudio.playUiHover();
  }

  public playUiConfirm(): void {
    this.jetAudio.playUiConfirm();
  }

  public isMenuOpen(): boolean {
    return this.menuOpen;
  }

  public isSessionStarted(): boolean {
    return this.sessionStarted;
  }

  public getTrainingConfig(): TrainingConfig {
    return { ...this.trainingConfig };
  }

  public rollRandomWeather(): { weather: WeatherPreset; seaState: SeaState } {
    const weather = WEATHER_ORDER[Math.floor(Math.random() * WEATHER_ORDER.length)];
    let seaPool: SeaState[];
    if (weather === 'STORM' || weather === 'N-STORM') {
      seaPool = ['MOD', 'ROUGH'];
    } else if (weather === 'N-CLOUD') {
      seaPool = ['MOD', 'ROUGH'];
    } else {
      seaPool = SEA_ORDER;
    }
    const seaState = seaPool[Math.floor(Math.random() * seaPool.length)];
    this.setWeather(weather);
    this.setSeaState(seaState);
    this.emitTelemetryNow();
    return { weather, seaState };
  }

  public openMainMenu(): void {
    this.menuOpen = true;
    this.isRmbFreeLook = false;
    this.isKeyFreeLook = false;
    this.freeLookKeyCode = null;
    this.hasMousePos = false;
    this.mouseAimInitialized = false;
    this.weaponsSystem.setMouseTrigger(false);
    this.exitPointerLockSafe();
    this.flightPhysics.setInputEnabled(false);
    this.weaponsSystem.setInputEnabled(false);
    this.flightHud.setMenuHidden(true);
    this.hornetFleet.setPlayerCockpitView(false);
    this.hornetFleet.playerGroup.visible = !this.playerDestroyed;
    this.cockpit.setVisible(false);
    this.deckCrew.group.visible = false;
    this.weaponsSystem.group.visible = false;
    this.flightPhysics.effectsGroup.visible = false;
    if (!this.sessionStarted || this.playerDestroyed || this.flightPhysics.getSnapshot().onDeck) {
      this.weaponsSystem.clearTransientVfx();
    }
    this.applyTgpVisualState(false);
    this.jetAudio.silenceCombatTones();
    this.emitTelemetryNow();
  }

  public resumeFromMainMenu(): void {
    if (!this.sessionStarted || this.playerDestroyed) return;
    this.menuOpen = false;
    this.settingsModalOpen = false;
    this.isRmbFreeLook = false;
    this.isKeyFreeLook = false;
    this.freeLookKeyCode = null;
    this.hasMousePos = false;
    this.mouseAimInitialized = false;
    this.weaponsSystem.setMouseTrigger(false);
    this.deckCrew.group.visible = true;
    this.weaponsSystem.group.visible = true;
    this.flightPhysics.effectsGroup.visible = true;
    this.flightPhysics.setInputEnabled(true);
    this.weaponsSystem.setInputEnabled(true);
    this.flightHud.setMenuHidden(false);
    this.setCameraMode(this.cameraMode);
    this.emitTelemetryNow();
  }

  public startTrainingGround(cfg: TrainingConfig): void {
    this.trainingConfig = { ...cfg };
    this.missionManager.abortToFreeFlight();
    this.enemyFleetManager.stopFleetSilent();
    this.enemyManager.stopAllSilent();
    this.alliedForces.setSquadronCount(1, this.tmpCarrierPos);
    this.weaponsSystem.setFleetMode(false);
    this.weaponsSystem.setCombatMode(false);

    this.playerDestroyed = false;
    this.destructionSlowMoTimer = 0;
    this.sortieElapsedSec = 0;
    this.lastFatalThreatKind = null;
    if (this.impactFlashTimeoutId !== null) {
      window.clearTimeout(this.impactFlashTimeoutId);
      this.impactFlashTimeoutId = null;
    }
    this.canvasElement.classList.remove('is-destroyed-fx', 'is-impact-flash');
    this.hornetFleet.playerGroup.visible = true;
    this.hornetFleet.setEngineFire(false);

    this.sessionStarted = true;
    this.menuOpen = false;
    this.settingsModalOpen = false;
    this.isRmbFreeLook = false;
    this.isKeyFreeLook = false;
    this.freeLookKeyCode = null;
    this.hasMousePos = false;
    this.mouseAimInitialized = false;
    this.weaponsSystem.setMouseTrigger(false);
    this.deckCrew.group.visible = true;
    this.weaponsSystem.group.visible = true;
    this.flightPhysics.effectsGroup.visible = true;
    this.weaponsSystem.applyTrainingConfig(this.trainingConfig);
    if (this.trainingConfig.startMode === 'AIRBORNE') {
      this.flightPhysics.spawnAirborneOverCarrier();
    } else {
      this.flightPhysics.resetToCat1();
    }
    this.setCameraMode('COCKPIT');
    this.flightPhysics.setInputEnabled(true);
    this.weaponsSystem.setInputEnabled(true);
    this.flightHud.setMenuHidden(false);
    this.emitTelemetryNow();
  }

  public restartSortie(): void {
    if (this.missionManager.getSnapshot().status === 'FAILED') {
      this.restartCurrentMission();
      return;
    }
    this.playerDestroyed = false;
    this.destructionSlowMoTimer = 0;
    this.sortieElapsedSec = 0;
    this.lastFatalThreatKind = null;
    if (this.impactFlashTimeoutId !== null) {
      window.clearTimeout(this.impactFlashTimeoutId);
      this.impactFlashTimeoutId = null;
    }
    this.canvasElement.classList.remove('is-destroyed-fx', 'is-impact-flash');
    this.menuOpen = false;
    this.settingsModalOpen = false;
    this.isRmbFreeLook = false;
    this.isKeyFreeLook = false;
    this.freeLookKeyCode = null;
    this.hasMousePos = false;
    this.mouseAimInitialized = false;
    this.weaponsSystem.setMouseTrigger(false);
    this.deckCrew.group.visible = true;
    this.weaponsSystem.group.visible = true;
    this.flightPhysics.effectsGroup.visible = true;
    this.flightPhysics.setInputEnabled(true);
    this.weaponsSystem.setInputEnabled(true);
    this.flightHud.setMenuHidden(false);

    if (this.missionManager.isMissionActive()) {
      this.flightPhysics.resetToCat1();
    } else {
      this.weaponsSystem.applyTrainingConfig(this.trainingConfig);
      if (this.trainingConfig.startMode === 'AIRBORNE') {
        this.flightPhysics.spawnAirborneOverCarrier();
      } else {
        this.flightPhysics.resetToCat1();
      }
    }
    this.setCameraMode('COCKPIT');
    this.emitTelemetryNow();
  }

  public toggleAclsAutoland(): void {
    const res = this.flightPhysics.toggleAclsAutoland();
    this.jetAudio.playWeaponSelectClick();
    this.weaponsSystem.setNavalNotice(res.message, res.engaged ? 'SUCCESS' : 'INFO', 2.4);
    this.emitTelemetryNow();
  }

  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public cycleQuickCamera(): CameraMode {
    const next: CameraMode =
      this.cameraMode === 'COCKPIT'
        ? 'CHASE'
        : this.cameraMode === 'CHASE'
          ? 'TGP'
          : 'COCKPIT';
    this.setCameraMode(next);
    return next;
  }

  public cycleWingmanOrder(): WingmanOrder {
    const order = this.alliedForces.cycleWingmanOrder(this.enemyManager.getAliveCount() > 0);
    this.emitTelemetryNow();
    return order;
  }

  public registerControlsOpener(handler: () => void): void {
    this.openControlsHandler = handler;
  }

  public openControlsModal(): void {
    this.openControlsHandler?.();
  }

  public setSettingsModalOpen(open: boolean): void {
    this.settingsModalOpen = open;
    this.isDraggingLook = false;
    this.dragExceededThreshold = false;
    this.isRmbFreeLook = false;
    this.isKeyFreeLook = false;
    this.freeLookKeyCode = null;
    this.hasMousePos = false;
    this.weaponsSystem.setMouseTrigger(false);
    if (open) {
      this.exitPointerLockSafe();
      this.controls.enabled = false;
      this.flightPhysics.setInputEnabled(false);
      this.weaponsSystem.setInputEnabled(false);
    } else {
      this.mouseAimInitialized = false;
      if (
        !this.menuOpen &&
        !this.playerDestroyed &&
        this.missionManager.getSnapshot().status !== 'FAILED'
      ) {
        this.controls.enabled = this.cameraMode === 'ORBIT';
        this.flightPhysics.setInputEnabled(true);
        this.weaponsSystem.setInputEnabled(true);
      }
    }
  }

  public getCareerSnapshot(): CareerSnapshot {
    return this.careerManager.getSnapshot();
  }

  public setActiveSkin(skin: HornetSkinId): boolean {
    const ok = this.careerManager.setActiveSkin(skin);
    if (ok) {
      this.hornetFleet.applySkin(skin);
      this.emitTelemetryNow();
    }
    return ok;
  }

  public setActiveRack(rack: LoadoutRackId): boolean {
    const ok = this.careerManager.setActiveRack(rack);
    if (ok) {
      this.emitTelemetryNow();
    }
    return ok;
  }

  public getMissionSnapshot(): MissionSnapshot {
    return this.missionManager.getSnapshot();
  }

  public setMissionDifficulty(diff: MissionDifficulty): MissionSnapshot {
    const snap = this.missionManager.setDifficulty(diff);
    this.emitTelemetryNow();
    return snap;
  }

  public generateNewMissions(): MissionSnapshot {
    const snap = this.missionManager.generateNewSet();
    this.emitTelemetryNow();
    return snap;
  }

  public selectMissionArchetype(archetype: MissionArchetype): void {
    this.missionManager.selectArchetype(archetype);
    this.emitTelemetryNow();
  }

  private finalizeActiveMission(trappedOnCarrier: boolean, wireNumber: number): void {
    const mSnap = this.missionManager.getSnapshot();
    const m = mSnap.activeMission;
    if (!m) return;
    const timeFrac = m.timeLimitSec > 0 ? mSnap.remainingSeconds / m.timeLimitSec : 0;
    const grade =
      mSnap.damageTakenPct === 0 && timeFrac >= 0.35
        ? 'S'
        : mSnap.damageTakenPct <= 50 && timeFrac >= 0.15
          ? 'A'
          : mSnap.damageTakenPct <= 100
            ? 'B'
            : 'C';
    const careerRes = this.careerManager.recordMissionCompletion({
      difficulty: m.difficulty,
      grade,
      banditsDestroyed: mSnap.banditsDestroyed,
      shipsDestroyed: mSnap.shipsDestroyed,
      carrierSunk: mSnap.carrierSunk,
      weather: m.weather,
      damageTakenPct: mSnap.damageTakenPct,
      trappedOnCarrier,
    });
    this.missionManager.completeMission(trappedOnCarrier, wireNumber, careerRes);
    this.emitTelemetryNow();
  }

  public completeMissionQuick(): void {
    if (this.missionManager.getSnapshot().status !== 'RTB') return;
    this.finalizeActiveMission(false, 0);
  }

  private applyLaunchedMissionState(m: NonNullable<MissionSnapshot['activeMission']>): void {
    this.deckCrew.group.visible = true;
    this.playerDestroyed = false;
    this.destructionSlowMoTimer = 0;
    this.sortieElapsedSec = 0;
    this.lastFatalThreatKind = null;
    this.lastTimerTickSec = -1;
    if (this.impactFlashTimeoutId !== null) {
      window.clearTimeout(this.impactFlashTimeoutId);
      this.impactFlashTimeoutId = null;
    }
    this.canvasElement.classList.remove('is-destroyed-fx', 'is-impact-flash');
    this.hornetFleet.playerGroup.visible = true;
    this.hornetFleet.setEngineFire(false);

    this.sessionStarted = true;
    this.menuOpen = false;
    this.settingsModalOpen = false;
    this.isRmbFreeLook = false;
    this.isKeyFreeLook = false;
    this.freeLookKeyCode = null;
    this.hasMousePos = false;
    this.mouseAimInitialized = false;
    this.weaponsSystem.setMouseTrigger(false);
    this.weaponsSystem.group.visible = true;
    this.flightPhysics.effectsGroup.visible = true;
    this.flightPhysics.setInputEnabled(true);
    this.weaponsSystem.setInputEnabled(true);
    this.flightHud.setMenuHidden(false);

    this.setWeather(m.weather);
    this.setSeaState(m.seaState);

    this.launchingMission = true;
    this.flightPhysics.resetToCat1();
    this.launchingMission = false;

    this.weaponsSystem.applyMissionLoadout(m.baseLoadout);
    this.weaponsSystem.resetOnCat1();
    this.setCameraMode('COCKPIT');

    this.tmpCarrierPos
      .set(0, this.carrier.getDeckHeight() + 2, 0)
      .applyMatrix4(this.carrierMotionGroup.matrixWorld);

    this.enemyFleetManager.stopFleetSilent();
    this.enemyManager.stopAllSilent();

    if (m.hasFleet) {
      this.enemyFleetManager.startMissionConvoy(
        this.tmpCarrierPos,
        m.convoyBearingDeg,
        m.convoyDistanceKm * 1000,
        m.shipClasses,
        m.samCadenceScale
      );
      this.weaponsSystem.setFleetMode(true);
    } else {
      this.weaponsSystem.setFleetMode(false);
    }

    if (m.banditWaves > 0) {
      this.enemyManager.startMissionWaves(
        m.banditWaves,
        m.wave1Count,
        m.wave2Count,
        this.tmpCarrierPos,
        m.banditAggroScale
      );
      this.weaponsSystem.setCombatMode(true);
    } else if (m.hasCarrier) {
      this.enemyManager.ensureMissionAirspaceActive(m.banditAggroScale);
      this.weaponsSystem.setCombatMode(true);
    } else {
      this.weaponsSystem.setCombatMode(false);
    }

    this.alliedForces.setSquadronCount(m.wingmanCount, this.tmpCarrierPos);
    this.weaponsSystem.setNavalNotice(
      `${m.codeName} — ${m.archetypeLabel} (${m.difficulty})`,
      'INFO',
      4.2
    );
    this.emitTelemetryNow();
  }

  public launchMission(archetype?: MissionArchetype): void {
    const m = this.missionManager.launchMission(archetype);
    this.applyLaunchedMissionState(m);
  }

  public restartCurrentMission(): void {
    const m = this.missionManager.restartCurrentMission();
    if (m) {
      this.applyLaunchedMissionState(m);
    } else {
      this.restartSortie();
    }
  }

  public launchNextMission(): void {
    const nextArch = this.missionManager.getNextArchetype();
    this.missionManager.generateNewSet();
    this.launchMission(nextArch);
  }

  public returnToFreeFlight(): void {
    this.missionManager.abortToFreeFlight();
    this.weaponsSystem.setMissionFiniteLoadout(false);
    this.enemyFleetManager.stopFleetSilent();
    this.enemyManager.stopAllSilent();
    this.alliedForces.setSquadronCount(1, this.tmpCarrierPos);
    this.weaponsSystem.setFleetMode(false);
    this.weaponsSystem.setCombatMode(false);

    this.launchingMission = true;
    this.flightPhysics.resetToCat1();
    this.launchingMission = false;

    this.weaponsSystem.setNavalNotice('FREE FLIGHT — SANDBOX ACTIVE', 'INFO', 3.0);
    this.emitTelemetryNow();
  }

  public cycleTgpZoom(): TgpZoomIndex {
    this.tgpZoomIndex = ((this.tgpZoomIndex + 1) % TGP_ZOOM_LEVELS.length) as TgpZoomIndex;
    this.emitTelemetryNow();
    return this.tgpZoomIndex;
  }

  public toggleTgpFlirMode(): TgpFlirMode {
    this.tgpFlirMode = this.tgpFlirMode === 'WHOT' ? 'BHOT' : 'WHOT';
    if (this.cameraMode === 'TGP' && !this.playerDestroyed) {
      this.applyTgpVisualState(true);
    }
    this.emitTelemetryNow();
    return this.tgpFlirMode;
  }

  private applyTgpVisualState(active: boolean): void {
    this.flightPhysics.setTgpMode(active);
    this.atmosphere.setFlirMode(active);
    this.enemyFleetManager.setFlirThermalBoost(active);
    this.enemyManager.setFlirThermalBoost(active);
    this.alliedForces.setFlirThermalBoost(active);
    if (!active) {
      this.canvasElement.style.filter = '';
    } else if (this.tgpFlirMode === 'WHOT') {
      this.canvasElement.style.filter = 'grayscale(1) contrast(1.42) brightness(1.06)';
    } else {
      this.canvasElement.style.filter = 'grayscale(1) invert(1) contrast(1.38) brightness(0.98)';
    }
  }

  public subscribeTelemetry(listener: (snap: TelemetrySnapshot) => void): () => void {
    this.telemetryListeners.add(listener);
    listener(this.getTelemetrySnapshot());
    return () => {
      this.telemetryListeners.delete(listener);
    };
  }

  public setWeather(preset: WeatherPreset): void {
    this.atmosphere.setPreset(preset);
    this.ocean.setWeather(preset, this.atmosphere.getSunDirection());
    this.carrier.setWeather(preset);
    this.stormAudio.setWeather(preset);
    this.emitTelemetryNow();
  }

  public cycleWeather(): WeatherPreset {
    const idx = WEATHER_ORDER.indexOf(this.atmosphere.getPreset());
    const next = WEATHER_ORDER[(idx + 1) % WEATHER_ORDER.length];
    this.setWeather(next);
    return next;
  }

  public setSeaState(seaState: SeaState): void {
    this.ocean.setSeaState(seaState);
    this.emitTelemetryNow();
  }

  public cycleSeaState(): SeaState {
    const idx = SEA_ORDER.indexOf(this.ocean.getSeaState());
    const next = SEA_ORDER[(idx + 1) % SEA_ORDER.length];
    this.setSeaState(next);
    return next;
  }

  public setCameraMode(mode: CameraMode): void {
    if (this.playerDestroyed) {
      this.cameraMode = mode;
      this.preCrashCameraMode = mode;
      this.cockpit.setVisible(false);
      this.hornetFleet.playerGroup.visible = false;
      this.controls.enabled = false;
      this.applyTgpVisualState(false);
      this.emitTelemetryNow();
      return;
    }

    this.cameraMode = mode;
    this.prevChaseAheadOfMachCone = false;
    this.prevTowerAheadOfMachCone = false;
    this.recenterFreeLook(true);

    if (mode !== 'COCKPIT' && mode !== 'CHASE' && this.isPointerLocked) {
      this.exitPointerLockSafe();
    }

    const isCockpit = mode === 'COCKPIT';
    const isTgp = mode === 'TGP';
    this.cockpit.setVisible(isCockpit);
    this.hornetFleet.playerGroup.visible = !isTgp;
    this.hornetFleet.setPlayerCockpitView(isCockpit);
    this.applyTgpVisualState(isTgp);

    if (mode === 'COCKPIT') {
      this.controls.enabled = false;
      this.camera.near = 0.08;
      this.camera.fov = this.settings.getSnapshot().fovDeg;
      this.camera.updateProjectionMatrix();
      this.mouseAimInitialized = false;
      this.hasMousePos = false;
    } else if (mode === 'CHASE') {
      this.controls.enabled = false;
      this.camera.near = 0.5;
      this.camera.fov = Math.max(48, this.settings.getSnapshot().fovDeg - 8);
      this.camera.updateProjectionMatrix();
      this.chaseInitialized = false;
      this.mouseAimInitialized = false;
      this.hasMousePos = false;
    } else if (mode === 'ORBIT') {
      this.controls.enabled = true;
      this.controls.enableRotate = true;
      this.controls.enablePan = true;
      this.controls.minDistance = 9;
      this.controls.maxDistance = 820;
      this.camera.near = 0.5;
      this.camera.fov = 52;
      this.camera.updateProjectionMatrix();
      this.snapOrbitCameraToPlayer();
    } else if (mode === 'TOWER') {
      this.controls.enabled = false;
      this.camera.near = 0.5;
      this.camera.fov = 48;
      this.camera.updateProjectionMatrix();
    } else if (mode === 'TGP') {
      this.controls.enabled = false;
      this.camera.near = 1.5;
      this.camera.fov = TGP_ZOOM_LEVELS[this.tgpZoomIndex].fov;
      this.camera.updateProjectionMatrix();
      const cs = this.weaponsSystem.getSnapshot();
      const hasLock = cs.lockedShipId !== null || cs.lockedBanditId !== null;
      this.tgpManualSlew = !hasLock;
      this.prevTgpTargetKey = -999;
      this.flightPhysics.getForwardVector(this.tmpFwd);
      this.tgpYawWorld = Math.atan2(this.tmpFwd.x, -this.tmpFwd.z);
      this.tgpPitchWorld = this.flightPhysics.getSnapshot().onDeck ? -0.04 : -0.14;
    }

    this.emitTelemetryNow();
  }

  /**
   * Smoothly glides Cockpit [1] or Chase [2] free-look straight back to forward center,
   * or re-slaves the LITENING [5] TGP pod back to its locked target / snowplow.
   */
  public recenterFreeLook(instant = false): void {
    if (this.cameraMode === 'TGP') {
      const cs = this.weaponsSystem.getSnapshot();
      const hasLock = cs.lockedShipId !== null || cs.lockedBanditId !== null;
      if (hasLock) {
        this.tgpManualSlew = false;
        this.prevTgpTargetKey = -999;
      } else {
        this.flightPhysics.getForwardVector(this.tmpFwd);
        this.tgpYawWorld = Math.atan2(this.tmpFwd.x, -this.tmpFwd.z);
        this.tgpPitchWorld = this.flightPhysics.getSnapshot().onDeck ? -0.04 : -0.14;
        this.tgpManualSlew = true;
      }
      return;
    }
    // Wrap lookYaw into [-PI, PI] before recentering so full 360° orbits take the shortest path back
    const wrapped = ((((this.lookYaw + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
    this.lookYaw = instant ? 0 : wrapped;
    this.lookYawTarget = 0;
    this.lookPitchTarget = 0;
    if (instant) {
      this.lookPitch = 0;
    }
  }

  /**
   * Toggles Pointer-Lock continuous head-look ([P]) in Cockpit [1] and Chase [2] views.
   */
  public togglePointerLock(): void {
    if (this.menuOpen || this.settingsModalOpen || this.playerDestroyed) {
      return;
    }
    if (this.cameraMode !== 'COCKPIT' && this.cameraMode !== 'CHASE') {
      return;
    }
    if (document.pointerLockElement === this.canvasElement) {
      this.exitPointerLockSafe();
    } else {
      try {
        const res = this.canvasElement.requestPointerLock?.() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            // Pointer lock may be blocked in certain sandboxed iframes; click-drag still works seamlessly
          });
        }
      } catch {
        // Ignore pointer lock rejection
      }
    }
  }

  public toggleFlipJet(): boolean {
    const flipped = this.hornetFleet.toggleFlip();
    this.emitTelemetryNow();
    return flipped;
  }

  public toggleAudioMute(): boolean {
    const muted = this.audioCore.toggleMute();
    this.emitTelemetryNow();
    return muted;
  }

  public handleAudioButtonClick(): boolean {
    const muted = this.audioCore.handleAudioButtonClick();
    this.emitTelemetryNow();
    return muted;
  }

  public toggleInvertPitch(): boolean {
    const inv = this.flightPhysics.toggleInvertPitch();
    this.emitTelemetryNow();
    return inv;
  }

  public resetToCat1(): void {
    this.flightPhysics.resetToCat1();
    this.emitTelemetryNow();
  }

  public toggleBandits(): boolean {
    if (this.missionManager.isMissionActive()) {
      this.weaponsSystem.setNavalNotice(
        'MISSION ACTIVE — USE [J] TO ABORT TO FREE FLIGHT',
        'INFO',
        2.8
      );
      return this.enemyManager.isCombatEnabled();
    }
    this.tmpCarrierPos
      .set(0, this.carrier.getDeckHeight() + 2, 0)
      .applyMatrix4(this.carrierMotionGroup.matrixWorld);
    const enabled = this.enemyManager.toggleCombat(this.tmpCarrierPos);
    this.weaponsSystem.setCombatMode(enabled);
    this.emitTelemetryNow();
    return enabled;
  }

  public toggleFleet(): boolean {
    if (this.missionManager.isMissionActive()) {
      this.weaponsSystem.setNavalNotice(
        'MISSION ACTIVE — USE [J] TO ABORT TO FREE FLIGHT',
        'INFO',
        2.8
      );
      return this.enemyFleetManager.isFleetEnabled();
    }
    this.tmpCarrierPos
      .set(0, this.carrier.getDeckHeight() + 2, 0)
      .applyMatrix4(this.carrierMotionGroup.matrixWorld);
    const enabled = this.enemyFleetManager.toggleFleet(
      this.tmpCarrierPos,
      this.flightPhysics.position
    );
    this.weaponsSystem.setFleetMode(enabled);
    this.emitTelemetryNow();
    return enabled;
  }

  /**
   * Unified destruction trigger for ALL fatal events:
   * - 'MISSILE' (2nd enemy missile hit, 0% HP)
   * - 'OCEAN' (water impact, with towering 2-stage white water-column splash burst)
   * - 'DECK' (hard/gear-up carrier deck crash)
   * - 'ISLAND' (carrier island superstructure impact)
   * - 'COLLISION' (mid-air bandit collision)
   */
  public triggerPlayerDestruction(
    reason: DestructionReason,
    impactPos?: THREE.Vector3
  ): void {
    if (this.playerDestroyed) return;
    if (this.missionManager.isMissionActive()) {
      this.missionManager.failMission(reason);
    }
    this.playerDestroyed = true;
    this.destructionElapsed = 0;
    this.destructionSlowMoTimer = 2.4;
    this.destructionOrigin.copy(impactPos ?? this.flightPhysics.position);
    this.canvasElement.classList.add('is-destroyed-fx', 'is-impact-flash');
    if (this.impactFlashTimeoutId !== null) {
      window.clearTimeout(this.impactFlashTimeoutId);
    }
    this.impactFlashTimeoutId = window.setTimeout(() => {
      this.canvasElement.classList.remove('is-impact-flash');
      this.impactFlashTimeoutId = null;
    }, 140);

    this.flightPhysics.enterDestroyedState(reason);
    this.preCrashCameraMode = this.cameraMode;

    // Hide intact airframe & 3D cockpit, exit pointer lock & clear FLIR filter cleanly
    this.applyTgpVisualState(false);
    this.hornetFleet.playerGroup.visible = false;
    this.hornetFleet.setEngineFire(false);
    this.cockpit.setVisible(false);
    this.exitPointerLockSafe();

    // Clear threat locks & spawn massive fireball + shockwave + 28 tumbling wreckage chunks
    this.enemyManager.clearThreatLocks();
    this.enemyFleetManager.clearThreatLocks();
    this.weaponsSystem.setPlayerDestroyed(true);
    this.weaponsSystem.spawnPlayerWreckageExplosion(
      this.destructionOrigin,
      this.flightPhysics.velocity,
      reason === 'OCEAN'
    );

    this.jetAudio.silenceCombatTones();
    this.jetAudio.playExplosion(this.destructionOrigin, this.camera.position, 1.45);
    this.jetAudio.playCrash(reason === 'OCEAN');
    this.jetAudio.playDestructionFailSting();

    if (this.cameraMode !== 'TOWER') {
      this.controls.enabled = false;
      this.camera.near = 0.5;
      this.camera.fov = 56;
      this.camera.updateProjectionMatrix();
    }

    this.emitTelemetryNow();
  }

  public triggerLightningTest(): void {
    if (this.atmosphere.isStormy()) {
      this.atmosphere.triggerLightningStrike();
    }
  }

  public dispose(): void {
    if (this.impactFlashTimeoutId !== null) {
      window.clearTimeout(this.impactFlashTimeoutId);
      this.impactFlashTimeoutId = null;
    }
    window.cancelAnimationFrame(this.animationFrameId);
    window.removeEventListener('resize', this.handleResize);
    this.unbindMouseControls();
    this.exitPointerLockSafe();
    this.applyTgpVisualState(false);
    this.resizeObserver?.disconnect();
    this.controls.dispose();
    this.flightPhysics.dispose();
    this.weaponsSystem.dispose();
    this.alliedForces.dispose();
    this.enemyFleetManager.dispose();
    this.enemyManager.dispose();
    this.cockpit.dispose();
    this.flightHud.dispose();
    this.atmosphere.dispose();
    this.unsubRegistry();
    this.unsubStormAudio();
    this.unsubAudioCore();
    this.unsubSettings();
    this.stormAudio.dispose();
    this.jetAudio.dispose();
    this.audioCore.dispose();
    this.renderer.dispose();
  }

  private exitPointerLockSafe(): void {
    if (document.pointerLockElement === this.canvasElement) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore
      }
    }
    this.isPointerLocked = false;
  }

  private bindMouseControls(): void {
    this.canvasElement.addEventListener('pointerdown', this.handleCanvasPointerDown);
    this.canvasElement.addEventListener('pointerleave', this.handleCanvasPointerLeave);
    window.addEventListener('pointermove', this.handleWindowPointerMove);
    window.addEventListener('pointerup', this.handleWindowPointerUp);
    window.addEventListener('pointercancel', this.handleWindowPointerUp);
    window.addEventListener('keydown', this.handleFreeLookKeyDown);
    window.addEventListener('keyup', this.handleFreeLookKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    this.canvasElement.addEventListener('dblclick', this.handleCanvasDblClick);
    this.canvasElement.addEventListener('contextmenu', this.handleCanvasContextMenu);
    this.canvasElement.addEventListener('wheel', this.handleCanvasWheel, { passive: false });
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
  }

  private unbindMouseControls(): void {
    this.canvasElement.removeEventListener('pointerdown', this.handleCanvasPointerDown);
    this.canvasElement.removeEventListener('pointerleave', this.handleCanvasPointerLeave);
    window.removeEventListener('pointermove', this.handleWindowPointerMove);
    window.removeEventListener('pointerup', this.handleWindowPointerUp);
    window.removeEventListener('pointercancel', this.handleWindowPointerUp);
    window.removeEventListener('keydown', this.handleFreeLookKeyDown);
    window.removeEventListener('keyup', this.handleFreeLookKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.canvasElement.removeEventListener('dblclick', this.handleCanvasDblClick);
    this.canvasElement.removeEventListener('contextmenu', this.handleCanvasContextMenu);
    this.canvasElement.removeEventListener('wheel', this.handleCanvasWheel);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
  }

  private handleFreeLookKeyDown = (event: KeyboardEvent): void => {
    if (this.menuOpen || this.settingsModalOpen || this.playerDestroyed) return;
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
    if (this.settings.matchesEvent('freeLook', event)) {
      this.isKeyFreeLook = true;
      this.freeLookKeyCode = event.code;
      this.weaponsSystem.setMouseTrigger(false);
    }
  };

  private handleFreeLookKeyUp = (event: KeyboardEvent): void => {
    if (
      this.isKeyFreeLook &&
      (event.code === this.freeLookKeyCode || this.settings.matchesEvent('freeLook', event))
    ) {
      this.isKeyFreeLook = false;
      this.freeLookKeyCode = null;
      if (this.settings.getSnapshot().controlMode === 'MOUSE_AIM') {
        this.recenterFreeLook(false);
      }
    }
  };

  private handleWindowBlur = (): void => {
    this.isDraggingLook = false;
    this.dragExceededThreshold = false;
    this.isRmbFreeLook = false;
    this.isKeyFreeLook = false;
    this.freeLookKeyCode = null;
    this.hasMousePos = false;
    this.cursorInsideCanvas = false;
    this.weaponsSystem.setMouseTrigger(false);
  };

  private handleCanvasPointerLeave = (): void => {
    this.cursorInsideCanvas = false;
    this.hasMousePos = false;
  };

  private applyLookDelta(dx: number, dy: number): void {
    const sensScale = this.settings.getSnapshot().mouseSensitivity;
    const sens = 0.0042 * sensScale;
    this.lookYawTarget += dx * sens;

    if (this.cameraMode === 'COCKPIT') {
      // Realistic pilot head look: ±165° yaw, -35°..+85° pitch
      this.lookPitchTarget -= dy * sens;
      this.lookYawTarget = THREE.MathUtils.clamp(
        this.lookYawTarget,
        -165 * DEG_TO_RAD,
        165 * DEG_TO_RAD
      );
      this.lookPitchTarget = THREE.MathUtils.clamp(
        this.lookPitchTarget,
        -35 * DEG_TO_RAD,
        85 * DEG_TO_RAD
      );
    } else if (this.cameraMode === 'CHASE') {
      // Full 360° horizontal orbit around F/A-18E; base elevation +13.5° + pitch spans -45°..+80°
      this.lookPitchTarget += dy * sens;
      this.lookPitchTarget = THREE.MathUtils.clamp(
        this.lookPitchTarget,
        -58.5 * DEG_TO_RAD,
        66.5 * DEG_TO_RAD
      );
    } else if (this.cameraMode === 'TGP') {
      const cs = this.weaponsSystem.getSnapshot();
      if (cs.lockedShipId !== null || cs.lockedBanditId !== null) {
        return; // Keep POINT TRACK rock-steady until unlocked via [T]
      }
      const scale = TGP_ZOOM_LEVELS[this.tgpZoomIndex].slewScale;
      const tgpSens = 0.0036 * scale * sensScale;
      this.tgpManualSlew = true;
      this.tgpYawWorld += dx * tgpSens;
      this.tgpPitchWorld = THREE.MathUtils.clamp(
        this.tgpPitchWorld - dy * tgpSens,
        -82 * DEG_TO_RAD,
        35 * DEG_TO_RAD
      );
    }
  }

  private applyMouseAimDelta(dx: number, dy: number): void {
    const s = this.settings.getSnapshot();
    const sens = 0.0024 * s.mouseSensitivity;
    this.tmpAimCamRight.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    this.tmpAimCamUp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();

    this.tmpAimQuat.setFromAxisAngle(this.tmpAimCamUp, -dx * sens);
    this.mouseAimDirWorld.applyQuaternion(this.tmpAimQuat);

    const pitchSign = s.invertPitch ? -1 : 1;
    this.tmpAimQuat.setFromAxisAngle(this.tmpAimCamRight, -dy * sens * pitchSign);
    this.mouseAimDirWorld.applyQuaternion(this.tmpAimQuat).normalize();

    // Clamp aiming cursor within 52° cone of aircraft nose
    this.flightPhysics.getForwardVector(this.tmpFwd);
    const maxAngle = 52 * DEG_TO_RAD;
    const dot = THREE.MathUtils.clamp(this.tmpFwd.dot(this.mouseAimDirWorld), -1, 1);
    if (dot < Math.cos(maxAngle)) {
      this.tmpAimClampAxis.crossVectors(this.tmpFwd, this.mouseAimDirWorld);
      if (this.tmpAimClampAxis.lengthSq() > 1e-6) {
        this.tmpAimClampAxis.normalize();
        this.tmpAimQuat.setFromAxisAngle(this.tmpAimClampAxis, maxAngle);
        this.mouseAimDirWorld.copy(this.tmpFwd).applyQuaternion(this.tmpAimQuat).normalize();
      }
    }
  }

  private handleCanvasPointerDown = (event: PointerEvent): void => {
    if (
      this.menuOpen ||
      this.settingsModalOpen ||
      this.playerDestroyed ||
      Boolean((event.target as HTMLElement | null)?.closest?.('.rt-settings-backdrop'))
    ) {
      return;
    }
    if (
      this.cameraMode !== 'COCKPIT' &&
      this.cameraMode !== 'CHASE' &&
      this.cameraMode !== 'TGP'
    ) {
      return;
    }

    // Middle mouse button: instant smooth recenter / TGP re-slave
    if (event.button === 1) {
      event.preventDefault();
      this.recenterFreeLook();
      return;
    }

    const isMouseAimMode =
      this.settings.getSnapshot().controlMode === 'MOUSE_AIM' &&
      (this.cameraMode === 'COCKPIT' || this.cameraMode === 'CHASE');
    if (isMouseAimMode) {
      if (event.button === 2) {
        this.isRmbFreeLook = true;
        this.dragLastX = event.clientX;
        this.dragLastY = event.clientY;
        this.weaponsSystem.setMouseTrigger(false);
        return;
      }
      if (event.button === 0 && !this.isRmbFreeLook && !this.isKeyFreeLook) {
        this.weaponsSystem.setMouseTrigger(true);
        return;
      }
    }

    // Left (0) or Right (2) mouse button starts click-and-drag free-look / TGP slew
    if (event.button === 0 || event.button === 2) {
      this.isDraggingLook = true;
      this.dragExceededThreshold = false;
      this.dragStartX = event.clientX;
      this.dragStartY = event.clientY;
      this.dragLastX = event.clientX;
      this.dragLastY = event.clientY;
    }
  };

  private handleWindowPointerMove = (event: PointerEvent): void => {
    if (
      this.menuOpen ||
      this.settingsModalOpen ||
      this.playerDestroyed ||
      Boolean((event.target as HTMLElement | null)?.closest?.('.rt-settings-backdrop'))
    ) {
      return;
    }
    if (
      this.cameraMode !== 'COCKPIT' &&
      this.cameraMode !== 'CHASE' &&
      this.cameraMode !== 'TGP'
    ) {
      return;
    }

    this.cursorInsideCanvas = event.target === this.canvasElement;
    this.cursorViewportX = event.clientX;
    this.cursorViewportY = event.clientY;

    const locked = this.isPointerLocked && document.pointerLockElement === this.canvasElement;
    const isMouseAimMode =
      this.settings.getSnapshot().controlMode === 'MOUSE_AIM' &&
      (this.cameraMode === 'COCKPIT' || this.cameraMode === 'CHASE');

    if (isMouseAimMode) {
      let dx = 0;
      let dy = 0;
      if (locked) {
        dx = event.movementX;
        dy = event.movementY;
      } else if (this.hasMousePos) {
        dx = THREE.MathUtils.clamp(event.clientX - this.lastMouseX, -65, 65);
        dy = THREE.MathUtils.clamp(event.clientY - this.lastMouseY, -65, 65);
        this.lastMouseX = event.clientX;
        this.lastMouseY = event.clientY;
      } else {
        this.lastMouseX = event.clientX;
        this.lastMouseY = event.clientY;
        this.hasMousePos = true;
        return;
      }

      if (this.isRmbFreeLook || this.isKeyFreeLook) {
        this.applyLookDelta(dx, dy);
      } else if (this.mouseAimInitialized) {
        this.applyMouseAimDelta(dx, dy);
      } else if (locked) {
        this.applyLookDelta(dx, dy);
      }
      return;
    }

    if (locked) {
      this.applyLookDelta(event.movementX, event.movementY);
      return;
    }

    if (this.isKeyFreeLook && (this.cameraMode === 'COCKPIT' || this.cameraMode === 'CHASE')) {
      if (this.hasMousePos) {
        const dx = THREE.MathUtils.clamp(event.clientX - this.lastMouseX, -65, 65);
        const dy = THREE.MathUtils.clamp(event.clientY - this.lastMouseY, -65, 65);
        this.lastMouseX = event.clientX;
        this.lastMouseY = event.clientY;
        this.applyLookDelta(dx, dy);
      } else {
        this.lastMouseX = event.clientX;
        this.lastMouseY = event.clientY;
        this.hasMousePos = true;
      }
      return;
    }

    if (!this.isDraggingLook) return;

    if (!this.dragExceededThreshold) {
      const dist = Math.hypot(event.clientX - this.dragStartX, event.clientY - this.dragStartY);
      if (dist < 3) {
        return; // Ignore micro-drags < 3px so normal clicks unlock audio cleanly
      }
      this.dragExceededThreshold = true;
      this.dragLastX = event.clientX;
      this.dragLastY = event.clientY;
      return;
    }

    const dx = event.clientX - this.dragLastX;
    const dy = event.clientY - this.dragLastY;
    this.dragLastX = event.clientX;
    this.dragLastY = event.clientY;
    this.applyLookDelta(dx, dy);
  };

  private handleWindowPointerUp = (event: PointerEvent): void => {
    if (event.button === 0 || event.type === 'pointercancel') {
      this.weaponsSystem.setMouseTrigger(false);
    }
    if (this.isRmbFreeLook && (event.button === 2 || event.type === 'pointercancel')) {
      this.isRmbFreeLook = false;
      if (this.settings.getSnapshot().controlMode === 'MOUSE_AIM') {
        this.recenterFreeLook(false);
      }
    }
    this.isDraggingLook = false;
    this.dragExceededThreshold = false;
  };

  private handleCanvasDblClick = (): void => {
    if (this.menuOpen || this.settingsModalOpen || this.playerDestroyed) return;
    if (
      this.cameraMode === 'COCKPIT' ||
      this.cameraMode === 'CHASE' ||
      this.cameraMode === 'TGP'
    ) {
      this.recenterFreeLook();
    }
  };

  private handleCanvasContextMenu = (event: MouseEvent): void => {
    if (this.menuOpen || this.settingsModalOpen || this.playerDestroyed) return;
    if (
      this.cameraMode === 'COCKPIT' ||
      this.cameraMode === 'CHASE' ||
      this.cameraMode === 'TGP'
    ) {
      event.preventDefault();
    }
  };

  private handleCanvasWheel = (event: WheelEvent): void => {
    if (this.menuOpen || this.settingsModalOpen || this.playerDestroyed) return;
    if (
      this.cameraMode !== 'COCKPIT' &&
      this.cameraMode !== 'CHASE' &&
      this.cameraMode !== 'TGP'
    ) {
      return;
    }
    event.preventDefault();
    if (Math.abs(event.deltaY) < 0.5) return;
    const dir = event.deltaY < 0 ? 1 : -1; // Wheel up = +5% throttle, down = -5%
    this.flightPhysics.adjustThrottleByStep(dir * 0.05);
  };

  private handlePointerLockChange = (): void => {
    this.isPointerLocked = document.pointerLockElement === this.canvasElement;
  };

  private prewarmShaders(): void {
    const prevCockpitVis = this.cockpit.group.visible;
    this.cockpit.setVisible(true);
    this.hornetFleet.setPrewarmState(true);
    this.atmosphere.setPrewarmState(true);
    this.enemyManager.setPrewarmState(true);
    this.enemyFleetManager.setPrewarmState(true);
    this.alliedForces.setPrewarmState(true);
    this.weaponsSystem.setPrewarmState(true);
    this.scene.updateMatrixWorld(true);
    this.renderer.compile(this.scene, this.camera);
    this.weaponsSystem.setPrewarmState(false);
    this.alliedForces.setPrewarmState(false);
    this.enemyFleetManager.setPrewarmState(false);
    this.enemyManager.setPrewarmState(false);
    this.atmosphere.setPrewarmState(false);
    this.hornetFleet.setPrewarmState(false);
    this.cockpit.setVisible(prevCockpitVis);
  }

  private snapOrbitCameraToPlayer(): void {
    const p = this.flightPhysics.position;
    this.flightPhysics.getForwardVector(this.tmpFwd);
    this.flightPhysics.getRightVector(this.tmpRight);

    // Rear-starboard quarter shot overlooking player Hornet & bow deck
    this.camera.position
      .copy(p)
      .addScaledVector(this.tmpFwd, -24.5)
      .addScaledVector(this.tmpRight, 14.5);
    this.camera.position.y += 7.2;
    this.controls.target.set(p.x, p.y + 2.2, p.z);
    this.prevPlayerPos.copy(p);
    this.hasPrevPlayerPos = true;
    this.controls.update();
  }

  private syncPlayerTransform(): void {
    this.hornetFleet.playerGroup.position.copy(this.flightPhysics.position);
    this.hornetFleet.playerGroup.quaternion.copy(this.flightPhysics.quaternion);
    this.hornetFleet.updateCockpitClipPlane();
  }

  private handleDeckHeightChange(deckHeight: number): void {
    if (!this.hornetFleet || !this.deckCrew || !this.carrier) {
      return;
    }
    this.hornetFleet.setDeckHeight(deckHeight);
    this.deckCrew.setDeckHeight(deckHeight);
    this.emitTelemetryNow();
  }

  private handleResize = (): void => {
    const parent = this.canvasElement.parentElement;
    this.viewportW = Math.max(parent?.clientWidth || window.innerWidth || 1, 1);
    this.viewportH = Math.max(parent?.clientHeight || window.innerHeight || 1, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.camera.aspect = this.viewportW / this.viewportH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.viewportW, this.viewportH, false);
    this.flightHud.resize(this.viewportW, this.viewportH);
  };

  private updateActiveCamera(delta: number, flight: TelemetrySnapshot['flight']): void {
    const playerPos = this.flightPhysics.position;

    if (this.playerDestroyed && this.cameraMode !== 'TOWER') {
      this.destructionElapsed += delta;
      const t = Math.min(1, this.destructionElapsed / 5.5);
      const radius = THREE.MathUtils.lerp(28, 58, t);
      const angle = 0.65 + this.destructionElapsed * 0.18;
      const height = Math.max(4.5, THREE.MathUtils.lerp(Math.max(7, this.destructionOrigin.y + 8), this.destructionOrigin.y + 18, t));
      const shake = this.flightPhysics.getCameraShakeIntensity() * 0.14;
      this.camera.position.set(
        this.destructionOrigin.x + Math.cos(angle) * radius + Math.sin(this.elapsed * 53) * shake,
        Math.max(4.5, height + Math.cos(this.elapsed * 61) * shake),
        this.destructionOrigin.z + Math.sin(angle) * radius
      );
      this.tmpLookTarget.set(
        this.destructionOrigin.x,
        Math.max(2.0, this.destructionOrigin.y + 3.0),
        this.destructionOrigin.z
      );
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.tmpLookTarget);
      this.camera.updateMatrixWorld(true);
      return;
    }

    // Smoothly damp free-look yaw & pitch for buttery head / orbit motion
    const lookSmooth = 1 - Math.exp(-delta * 16.0);
    this.lookYaw += (this.lookYawTarget - this.lookYaw) * lookSmooth;
    this.lookPitch += (this.lookPitchTarget - this.lookPitch) * lookSmooth;

    if (this.cameraMode === 'COCKPIT') {
      // Locked into pilot seat with ±165° / -35°..+85° head free-look, rumble & G-pushback
      const baseFov = this.settings.getSnapshot().fovDeg;
      const targetFov =
        baseFov +
        (flight.afterburner ? 3.5 : 0) +
        (flight.phase === 'CAT_LAUNCH' ? flight.catProgress * 5.0 : 0);
      if (Math.abs(this.camera.fov - targetFov) > 0.04) {
        this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, delta * 6.5);
        this.camera.updateProjectionMatrix();
      }
      this.cockpit.computeCameraTransform(
        this.camera.position,
        this.camera.quaternion,
        this.flightPhysics.getCameraGOffset(),
        this.flightPhysics.getCameraShakeIntensity(),
        this.elapsed,
        this.lookYaw,
        this.lookPitch,
        this.flightPhysics.getCameraHeadOffsetX(),
        this.flightPhysics.getCameraHeadOffsetY(),
        this.flightPhysics.getCameraHeadRollRad()
      );
      this.camera.updateMatrixWorld(true);
      return;
    }

    if (this.cameraMode === 'CHASE') {
      this.flightPhysics.getForwardVector(this.tmpFwd);
      this.flightPhysics.getUpVector(this.tmpUp);
      this.flightPhysics.getRightVector(this.tmpRight);

      // Dynamic G-lag pull-back & FOV boost under afterburner / catapult launch
      const abExtra = flight.afterburner ? 2.6 : 0;
      const catExtra = flight.phase === 'CAT_LAUNCH' ? flight.catProgress * 3.8 : 0;
      const trailDist = 17.5 + abExtra + catExtra;
      const lookMag = Math.hypot(this.lookYaw, this.lookPitch);
      const orbitBlend = THREE.MathUtils.clamp(lookMag / 0.14, 0, 1);

      // Orbit center on the Hornet fuselage; blends from forward lead to airframe center during 360° orbit
      this.tmpOrbitCenter
        .copy(playerPos)
        .addScaledVector(this.tmpUp, 2.1);

      // Compute full 360° spherical orbit offset relative to aircraft heading
      // Base elevation when lookPitch=0 sits slightly above the tail (~13.5°)
      const elevRad = THREE.MathUtils.clamp(
        0.235 + this.lookPitch,
        -45 * DEG_TO_RAD,
        80 * DEG_TO_RAD
      );
      const horizDist = Math.cos(elevRad) * trailDist;
      const vertOffset = Math.sin(elevRad) * trailDist;

      // Rotate offset around aircraft local Y by -lookYaw, then transform into aircraft world frame
      this.tmpOrbitEuler.set(0, -this.lookYaw, 0, 'YXZ');
      this.tmpOrbitYawQuat.setFromEuler(this.tmpOrbitEuler);
      this.tmpOrbitQuat.copy(this.flightPhysics.quaternion).multiply(this.tmpOrbitYawQuat);
      this.tmpOrbitOffset.set(0, vertOffset, horizDist).applyQuaternion(this.tmpOrbitQuat);

      // Blend subtle G-lag when centered behind jet, tapering cleanly off during 360° inspection
      const lateralLag = -flight.rollInput * 1.45 * (1 - orbitBlend);
      const pitchLag = -flight.pitchInput * 0.95 * (1 - orbitBlend);

      this.tmpTargetPos
        .copy(this.tmpOrbitCenter)
        .add(this.tmpOrbitOffset)
        .addScaledVector(this.tmpUp, pitchLag)
        .addScaledVector(this.tmpRight, lateralLag);

      if (this.tmpTargetPos.y < 2.2) {
        this.tmpTargetPos.y = 2.2;
      }

      // Look ahead when flying forward, look squarely at the F/A-18E when orbiting 360°
      this.tmpLookTarget
        .copy(this.tmpOrbitCenter)
        .addScaledVector(this.tmpFwd, 12.0 * (1 - orbitBlend));

      if (!this.chaseInitialized) {
        this.chaseCamPos.copy(this.tmpTargetPos);
        this.chaseLookAt.copy(this.tmpLookTarget);
        this.chaseInitialized = true;
      } else {
        const posAlpha = 1 - Math.exp(-delta * (orbitBlend > 0.1 ? 14.0 : 8.2));
        const lookAlpha = 1 - Math.exp(-delta * 13.5);
        this.chaseCamPos.lerp(this.tmpTargetPos, posAlpha);
        this.chaseLookAt.lerp(this.tmpLookTarget, lookAlpha);
      }

      // Subtle chase rumble during high-G catapult stroke / afterburner
      const shake = this.flightPhysics.getCameraShakeIntensity() * 0.06;
      this.camera.position.set(
        this.chaseCamPos.x + Math.sin(this.elapsed * 59) * shake,
        Math.max(2.0, this.chaseCamPos.y + Math.cos(this.elapsed * 67) * shake),
        this.chaseCamPos.z
      );

      // Keep horizon gently stabilized while banking smoothly with aircraft
      this.camera.up.set(0, 1, 0).lerp(this.tmpUp, 0.35 * (1 - orbitBlend)).normalize();
      this.camera.lookAt(this.chaseLookAt);

      const baseChaseFov = Math.max(48, this.settings.getSnapshot().fovDeg - 8);
      const targetFov =
        baseChaseFov +
        (flight.afterburner ? 8.5 : 0) +
        (flight.phase === 'CAT_LAUNCH' ? flight.catProgress * 6.5 : 0);
      if (Math.abs(this.camera.fov - targetFov) > 0.05) {
        this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, delta * 5.0);
        this.camera.updateProjectionMatrix();
      }
      this.camera.updateMatrixWorld(true);
      return;
    }

    if (this.cameraMode === 'ORBIT') {
      // Shift OrbitControls smoothly with player jet so user can orbit both on deck & in flight
      if (this.hasPrevPlayerPos) {
        this.tmpDelta.subVectors(playerPos, this.prevPlayerPos);
        this.camera.position.add(this.tmpDelta);
        this.controls.target.add(this.tmpDelta);
      }
      this.prevPlayerPos.copy(playerPos);
      this.hasPrevPlayerPos = true;

      this.camera.up.set(0, 1, 0);
      if (this.camera.position.y < 3.2) {
        this.camera.position.y = 3.2;
      }
      this.controls.update();
      return;
    }

    if (this.cameraMode === 'TOWER') {
      // Pri-Fly Island Bridge Wing vantage (heaving with CVN-76) tracking player Hornet
      const deckY = this.carrier.getDeckHeight();
      this.tmpTargetPos
        .set(21.5, deckY + 21.8, 10.5)
        .applyMatrix4(this.carrierMotionGroup.matrixWorld);
      this.camera.position.copy(this.tmpTargetPos);
      this.camera.up.set(0, 1, 0);

      this.tmpLookTarget.set(playerPos.x, playerPos.y + 2.2, playerPos.z);
      this.camera.lookAt(this.tmpLookTarget);

      // Gentle telephoto zoom as the jet flies further from CVN-76
      const dist = this.camera.position.distanceTo(playerPos);
      const targetFov = THREE.MathUtils.clamp(52 - (dist - 120) * 0.04, 18, 52);
      if (Math.abs(this.camera.fov - targetFov) > 0.05) {
        this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, delta * 4.0);
        this.camera.updateProjectionMatrix();
      }
      this.camera.updateMatrixWorld(true);
      return;
    }

    if (this.cameraMode === 'TGP') {
      this.tgpPodPos
        .copy(TGP_POD_LOCAL_OFFSET)
        .applyQuaternion(this.flightPhysics.quaternion)
        .add(playerPos);

      const c = this.weaponsSystem.getSnapshot();
      let trackKind: 'NONE' | 'SHIP' | 'BANDIT' = 'NONE';
      let tx = 0;
      let ty = 0;
      let tz = 0;
      let targetKey = -1;

      if (
        (c.weaponMode === 'AIM-9X' || c.weaponMode === 'AIM-120') &&
        c.lockedBanditId !== null
      ) {
        trackKind = 'BANDIT';
        targetKey = 200 + c.lockedBanditId;
        tx = c.lockedPos.x;
        ty = c.lockedPos.y;
        tz = c.lockedPos.z;
      } else if (c.lockedShipId !== null) {
        trackKind = 'SHIP';
        targetKey = 100 + c.lockedShipId;
        tx = c.lockedShipPos.x;
        ty = c.lockedShipPos.y;
        tz = c.lockedShipPos.z;
      } else if (c.lockedBanditId !== null) {
        trackKind = 'BANDIT';
        targetKey = 200 + c.lockedBanditId;
        tx = c.lockedPos.x;
        ty = c.lockedPos.y;
        tz = c.lockedPos.z;
      }

      if (targetKey !== this.prevTgpTargetKey) {
        const instantSnap = this.prevTgpTargetKey === -999;
        this.prevTgpTargetKey = targetKey;
        if (targetKey >= 0) {
          this.tgpManualSlew = false;
        } else {
          // Hold current gimbal yaw/elevation cleanly when target unlocks/destroys
          this.tgpManualSlew = true;
        }
        if (instantSnap && trackKind !== 'NONE') {
          this.tmpDelta.set(tx - this.tgpPodPos.x, ty - this.tgpPodPos.y, tz - this.tgpPodPos.z);
          const horiz = Math.hypot(this.tmpDelta.x, this.tmpDelta.z);
          this.tgpYawWorld = Math.atan2(this.tmpDelta.x, -this.tmpDelta.z);
          this.tgpPitchWorld = THREE.MathUtils.clamp(
            Math.atan2(this.tmpDelta.y, Math.max(horiz, 1)),
            -82 * DEG_TO_RAD,
            35 * DEG_TO_RAD
          );
        }
      }

      const slewAlpha = 1 - Math.exp(-delta * 18);
      if (!this.tgpManualSlew && trackKind !== 'NONE') {
        this.tmpDelta.set(tx - this.tgpPodPos.x, ty - this.tgpPodPos.y, tz - this.tgpPodPos.z);
        const horiz = Math.hypot(this.tmpDelta.x, this.tmpDelta.z);
        const desiredYaw = Math.atan2(this.tmpDelta.x, -this.tmpDelta.z);
        const desiredPitch = THREE.MathUtils.clamp(
          Math.atan2(this.tmpDelta.y, Math.max(horiz, 1)),
          -82 * DEG_TO_RAD,
          35 * DEG_TO_RAD
        );
        let dYaw = desiredYaw - this.tgpYawWorld;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        this.tgpYawWorld += dYaw * slewAlpha;
        this.tgpPitchWorld += (desiredPitch - this.tgpPitchWorld) * slewAlpha;
      } else if (!this.tgpManualSlew) {
        // Snowplow forward along aircraft heading, pitched gently down onto horizon/sea
        this.flightPhysics.getForwardVector(this.tmpFwd);
        const desiredYaw = Math.atan2(this.tmpFwd.x, -this.tmpFwd.z);
        const desiredPitch = flight.onDeck ? -2 * DEG_TO_RAD : -10 * DEG_TO_RAD;
        let dYaw = desiredYaw - this.tgpYawWorld;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        this.tgpYawWorld += dYaw * (1 - Math.exp(-delta * 6));
        this.tgpPitchWorld += (desiredPitch - this.tgpPitchWorld) * (1 - Math.exp(-delta * 6));
      }

      const cosP = Math.cos(this.tgpPitchWorld);
      this.tgpLookDir
        .set(
          cosP * Math.sin(this.tgpYawWorld),
          Math.sin(this.tgpPitchWorld),
          -cosP * Math.cos(this.tgpYawWorld)
        )
        .normalize();

      this.camera.position.copy(this.tgpPodPos);
      this.camera.up.set(0, 1, 0);
      this.tmpLookTarget.copy(this.tgpPodPos).addScaledVector(this.tgpLookDir, 1000);
      this.camera.lookAt(this.tmpLookTarget);

      const targetFov = TGP_ZOOM_LEVELS[this.tgpZoomIndex].fov;
      if (Math.abs(this.camera.fov - targetFov) > 0.01) {
        this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, delta * 14);
        this.camera.updateProjectionMatrix();
      }
      this.camera.updateMatrixWorld(true);
      return;
    }
  }

  private startLoop(): void {
    const tick = () => {
      this.animationFrameId = window.requestAnimationFrame(tick);

      const rawDelta = this.clock.getDelta();
      const delta = Math.min(rawDelta, 0.05);
      this.elapsed += delta;

      let simDelta = delta;
      if (this.playerDestroyed) {
        if (this.destructionSlowMoTimer > 0) {
          this.destructionSlowMoTimer = Math.max(0, this.destructionSlowMoTimer - delta);
          simDelta = delta * 0.28;
        } else {
          simDelta = delta * 0.65;
        }
      }

      // 1. Update carrier ocean swell motion first so deck transforms are fresh for flight physics
      const motion = this.ocean.sampleCarrierMotion(this.elapsed);
      this.carrierMotionGroup.position.y = motion.heave;
      this.carrierMotionGroup.rotation.x = motion.pitchRad;
      this.carrierMotionGroup.rotation.z = motion.rollRad;
      this.carrierMotionGroup.updateMatrixWorld(true);

      const weather = this.atmosphere.getPreset();
      const darkFactor =
        weather === 'N-STORM'
          ? 1.0
          : weather === 'N-CLOUD'
            ? 0.96
            : weather === 'NIGHT'
              ? 0.92
              : weather === 'STORM'
                ? 0.85
                : weather === 'DAWN'
                  ? 0.65
                  : weather === 'GOLDEN'
                    ? 0.35
                    : 0.0;

      // While Main Menu or Übungsplatz is open, frame the complete exterior F/A-18E
      // in a sleek telephoto hero shot toward the right ~58% of the viewport with CVN-76 island behind it.
      if (this.menuOpen) {
        this.carrier.update(delta, this.elapsed);
        this.hornetFleet.update(this.elapsed, darkFactor, weather);
        this.deckCrew.group.visible = false;
        this.hornetFleet.playerGroup.visible = !this.playerDestroyed;
        if (this.hornetFleet.isInCockpitView()) {
          this.hornetFleet.setPlayerCockpitView(false);
        }
        this.cockpit.setVisible(false);

        const flightNow = this.flightPhysics.getSnapshot();
        if (!this.sessionStarted || flightNow.phase === 'DECK_READY') {
          const deckY = this.carrier.getDeckHeight();
          this.hornetFleet.playerGroup.position
            .set(CAT1_X, deckY, CAT1_START_Z)
            .applyMatrix4(this.carrierMotionGroup.matrixWorld);
          this.hornetFleet.playerGroup.quaternion.setFromRotationMatrix(
            this.carrierMotionGroup.matrixWorld
          );
          this.hornetFleet.updateCockpitClipPlane();
        } else {
          this.syncPlayerTransform();
        }

        const drift = Math.sin(this.elapsed * 0.12);
        const orbit = Math.cos(this.elapsed * 0.085);
        const bob = Math.sin(this.elapsed * 0.18) * 0.24;

        if (!this.sessionStarted || flightNow.onDeck) {
          const deckY = this.carrier.getDeckHeight();
          this.tmpHeroJetPos
            .set(CAT1_X, deckY + 2.35, CAT1_START_Z)
            .applyMatrix4(this.carrierMotionGroup.matrixWorld);
          this.tmpHeroCamPos
            .set(
              CAT1_X - 10.2 - drift * 1.6,
              deckY + 2.75 + bob,
              CAT1_START_Z - 23.3 + orbit * 1.3
            )
            .applyMatrix4(this.carrierMotionGroup.matrixWorld);
          this.tmpHeroFwd.subVectors(this.tmpHeroJetPos, this.tmpHeroCamPos).normalize();
          this.tmpHeroRight.crossVectors(this.tmpHeroFwd, this.tmpHeroUp).normalize();
          // Shift look target left so the F/A-18E sits gracefully in the right ~58% of the screen
          // while the CVN-76 Island ("76") & radar mast rise cleanly on the right background
          this.tmpHeroLookAt.copy(this.tmpHeroJetPos).addScaledVector(this.tmpHeroRight, -3.85);
          this.camera.near = 0.5;
          this.camera.fov = 37;
        } else if (!this.playerDestroyed) {
          this.flightPhysics.getForwardVector(this.tmpFwd);
          this.flightPhysics.getRightVector(this.tmpRight);
          this.tmpHeroJetPos.copy(this.flightPhysics.position);
          this.tmpHeroCamPos
            .copy(this.tmpHeroJetPos)
            .addScaledVector(this.tmpFwd, 21.5 + orbit * 1.5)
            .addScaledVector(this.tmpRight, -10.4 - drift * 1.3)
            .addScaledVector(this.tmpHeroUp, 2.2 + bob);
          this.tmpHeroFwd.subVectors(this.tmpHeroJetPos, this.tmpHeroCamPos).normalize();
          this.tmpHeroRight.crossVectors(this.tmpHeroFwd, this.tmpHeroUp).normalize();
          this.tmpHeroLookAt.copy(this.tmpHeroJetPos).addScaledVector(this.tmpHeroRight, -3.95);
          this.camera.near = 0.5;
          this.camera.fov = 38;
        }

        this.camera.position.copy(this.tmpHeroCamPos);
        this.camera.up.set(0, 1, 0);
        this.camera.lookAt(this.tmpHeroLookAt);
        this.camera.updateProjectionMatrix();
        this.camera.updateMatrixWorld(true);

        this.atmosphere.update(delta, this.elapsed, this.camera.position);
        const lFlash = this.atmosphere.getLightningFlashEnergy();
        this.hornetFleet.updatePlayerEffects(
          delta,
          this.elapsed,
          flightNow.throttle,
          flightNow.afterburner,
          flightNow.hookDown,
          flightNow.gearProgress,
          this.flightPhysics.getDeckClearanceMeters(),
          flightNow.transonicFactor,
          weather,
          lFlash
        );
        this.ocean.recenter(this.camera.position.x, this.camera.position.z);
        this.ocean.update(delta, this.elapsed, this.atmosphere.getSunDirection(), lFlash);
        this.renderer.render(this.scene, this.camera);
        this.updatePerfTelemetry(rawDelta);
        return;
      }

      // 2. Hybrid Mouse-Aim FBW context & non-locked trackpad edge-turn nudge
      const activeSettings = this.settings.getSnapshot();
      const preFlight = this.flightPhysics.getSnapshot();
      const freeLookHeld = this.isRmbFreeLook || this.isKeyFreeLook;
      const canMouseAim =
        activeSettings.controlMode === 'MOUSE_AIM' &&
        (this.cameraMode === 'COCKPIT' || this.cameraMode === 'CHASE') &&
        !this.menuOpen &&
        !this.settingsModalOpen &&
        !this.playerDestroyed &&
        !freeLookHeld &&
        preFlight.phase === 'AIRBORNE' &&
        !preFlight.onDeck &&
        !preFlight.aclsEngaged;
      if (!canMouseAim || !this.mouseAimInitialized || this.flightPhysics.isManualStickOverride()) {
        this.flightPhysics.getForwardVector(this.mouseAimDirWorld);
        this.mouseAimInitialized = canMouseAim;
      } else if (this.hasMousePos && this.cursorInsideCanvas && !this.isPointerLocked) {
        const edgeX = 42;
        const edgeY = 36;
        let edgeDx = 0;
        let edgeDy = 0;
        if (this.cursorViewportX < edgeX) {
          edgeDx = -((edgeX - this.cursorViewportX) / edgeX);
        } else if (this.cursorViewportX > this.viewportW - edgeX) {
          edgeDx = (this.cursorViewportX - (this.viewportW - edgeX)) / edgeX;
        }
        if (this.cursorViewportY < edgeY) {
          edgeDy = -((edgeY - this.cursorViewportY) / edgeY);
        } else if (this.cursorViewportY > this.viewportH - edgeY) {
          edgeDy = (this.cursorViewportY - (this.viewportH - edgeY)) / edgeY;
        }
        if (edgeDx !== 0 || edgeDy !== 0) {
          const nudgeScale = 340 * simDelta;
          this.applyMouseAimDelta(edgeDx * nudgeScale, edgeDy * nudgeScale);
        }
      }
      this.flightPhysics.setMouseAimContext(canMouseAim, this.mouseAimDirWorld);

      // 2b. Step F/A-18E flight dynamics, catapult stroke, hydraulic gear, deck collision & arresting wires
      this.flightPhysics.update(simDelta, this.carrierMotionGroup);
      this.syncPlayerTransform();
      const flight = this.flightPhysics.getSnapshot();
      if (!this.playerDestroyed && flight.phase !== 'DECK_READY') {
        this.sortieElapsedSec += simDelta;
      }

      // 3. Update carrier radar, deck crew, parked Hornet lights & lock cockpit transform BEFORE camera
      this.carrier.update(simDelta, this.elapsed);
      this.hornetFleet.update(this.elapsed, darkFactor, weather);
      this.deckCrew.group.visible = true;
      this.deckCrew.update(simDelta, this.elapsed, darkFactor);
      this.cockpit.syncTransform(this.flightPhysics.position, this.flightPhysics.quaternion);

      // 4. Update active camera mode (Cockpit / Chase / Orbit / Pri-Fly Tower / TGP)
      this.updateActiveCamera(simDelta, flight);
      this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();

      // 5. Update atmosphere rain/lightning centered on camera (tilted by airspeed) & sample live flash
      this.atmosphere.update(simDelta, this.elapsed, this.camera.position, this.flightPhysics.velocity);
      const lightningFlash = this.atmosphere.getLightningFlashEnergy();

      // 6. Infinite Ocean (20km x 20km recentered on player XZ) + Player Hornet effects (AB, gear, lights, Mach cone, LEX vapor)
      this.ocean.recenter(this.flightPhysics.position.x, this.flightPhysics.position.z);
      this.ocean.update(simDelta, this.elapsed, this.atmosphere.getSunDirection(), lightningFlash);
      this.hornetFleet.updatePlayerEffects(
        simDelta,
        this.elapsed,
        flight.throttle,
        flight.afterburner,
        flight.hookDown,
        flight.gearProgress,
        this.flightPhysics.getDeckClearanceMeters(),
        flight.transonicFactor,
        weather,
        lightningFlash,
        flight.vaporIntensity,
        flight.aoaDeg
      );

      // 7. Compute aiming-ready world ray & off-boresight angle for JHMCS / AIM-9X
      this.camera.getWorldDirection(this.aimDirectionWorld).normalize();
      this.flightPhysics.getForwardVector(this.tmpFwd);
      this.offBoresightDeg =
        Math.acos(THREE.MathUtils.clamp(this.aimDirectionWorld.dot(this.tmpFwd), -1, 1)) *
        RAD_TO_DEG;
      this.isOffBoresight = this.cameraMode === 'COCKPIT' && this.offBoresightDeg > 14.0;

      // 7b. Carrier world center + Phase 3 Supersonic AI Bandits, Phase 4 Fleet, Phase 5 Allies & Weapons/VFX
      this.tmpCarrierPos
        .set(0, this.carrier.getDeckHeight() + 2, 0)
        .applyMatrix4(this.carrierMotionGroup.matrixWorld);

      this.enemyManager.update(
        simDelta,
        this.elapsed,
        this.flightPhysics.position,
        this.flightPhysics.velocity,
        flight.phase,
        flight.onDeck,
        this.tmpCarrierPos,
        this.camera.position,
        this.weaponsSystem.getActiveBanditMissileCount(),
        darkFactor,
        this.weaponsSystem.getLockedBanditId()
      );
      this.enemyFleetManager.update(
        simDelta,
        this.elapsed,
        this.flightPhysics.position,
        this.flightPhysics.velocity,
        flight.phase,
        flight.onDeck,
        this.tmpCarrierPos,
        this.camera.position,
        this.weaponsSystem.getActiveNavalSamCount(),
        darkFactor,
        this.weaponsSystem.getSnapshot().lockedShipId,
        this.weaponsSystem.getMissileSlots()
      );
      this.alliedForces.update(
        simDelta,
        this.elapsed,
        this.tmpCarrierPos,
        this.flightPhysics.position,
        this.flightPhysics.velocity,
        this.tmpFwd,
        this.flightPhysics.quaternion,
        flight.phase,
        this.enemyManager,
        this.enemyFleetManager,
        this.weaponsSystem.getLockedBanditId(),
        this.weaponsSystem.getSnapshot().lockedShipId,
        darkFactor
      );
      this.weaponsSystem.update(
        simDelta,
        this.elapsed,
        flight.phase,
        this.flightPhysics.position,
        this.flightPhysics.quaternion,
        this.tmpFwd,
        this.flightPhysics.velocity,
        this.aimDirectionWorld,
        this.camera.position,
        this.enemyManager,
        this.enemyFleetManager,
        this.hornetFleet.getRightEngineWorldPos(this.tmpRightEnginePos),
        this.carrier.getDeckHeight(),
        flight.gLoad,
        flight.rollDeg,
        this.camera,
        this.cameraMode,
        this.viewportW,
        this.viewportH
      );
      const missionEvent = this.missionManager.update(
        simDelta,
        this.enemyFleetManager.getAliveCount(),
        this.enemyManager.getAliveCount(),
        this.enemyManager.getWaveNumber()
      );
      if (missionEvent === 'COMPLETED_OBJECTIVES') {
        this.weaponsSystem.setNavalNotice(
          'EINSATZZIELE ERFÜLLT — CVN-76 LANDUNG (+150 XP) ODER [ENTER]',
          'SUCCESS',
          5.5
        );
        this.emitTelemetryNow();
      } else if (missionEvent === 'TIME_EXPIRED') {
        this.exitPointerLockSafe();
        this.jetAudio.playDestructionFailSting();
        this.flightPhysics.setInputEnabled(false);
        this.weaponsSystem.setInputEnabled(false);
        this.canvasElement.classList.add('is-destroyed-fx');
        this.emitTelemetryNow();
      } else {
        const mNow = this.missionManager.getSnapshot();
        if (mNow.status === 'ACTIVE' && mNow.remainingSeconds > 0 && mNow.remainingSeconds < 30) {
          const sec = Math.ceil(mNow.remainingSeconds);
          if (sec !== this.lastTimerTickSec) {
            this.lastTimerTickSec = sec;
            this.jetAudio.playTimerWarnTick();
          }
        } else {
          this.lastTimerTickSec = -1;
        }
      }
      const combat = this.weaponsSystem.getSnapshot();
      const allies = this.alliedForces.getSnapshot();

      // 7c. Update 3D Cockpit avionics/HOTAS/MFDs with latest combat & allied snapshots
      this.cockpit.updateAvionics(
        delta,
        this.elapsed,
        this.flightPhysics.position,
        flight,
        darkFactor,
        combat,
        allies
      );

      // 8. Physical Supersonic Mach-Cone Acoustics (Cockpit silence, Chase 360° cone crossing, Pri-Fly flyby boom)
      if (this.machConeBoomCooldown > 0) {
        this.machConeBoomCooldown = Math.max(0, this.machConeBoomCooldown - delta);
      }

      const camDistToJet = this.camera.position.distanceTo(this.flightPhysics.position);
      let aheadOfMachCone = false;

      if (flight.phase !== 'CRASHED' && flight.machNumber >= 1.0) {
        if (this.cameraMode === 'COCKPIT' && flight.justBrokeMach1) {
          this.jetAudio.playCockpitTransonicThump();
        }

        const speedSq = this.flightPhysics.velocity.lengthSq();
        if (speedSq > 2500) {
          this.tmpVelDir.copy(this.flightPhysics.velocity).normalize();
        } else {
          this.tmpVelDir.copy(this.tmpFwd);
        }
        this.tmpNosePos
          .copy(this.flightPhysics.position)
          .addScaledVector(this.tmpFwd, 7.5);
        this.tmpToCam.subVectors(this.camera.position, this.tmpNosePos);
        if (this.tmpToCam.lengthSq() > 1e-4) {
          this.tmpToCam.normalize();
          const dotTail = THREE.MathUtils.clamp(-this.tmpToCam.dot(this.tmpVelDir), -1, 1);
          const angleFromTail = Math.acos(dotTail);
          const machHalfAngle = Math.asin(1.0 / Math.max(1.0001, flight.machNumber));
          aheadOfMachCone = angleFromTail > machHalfAngle;
        }

        if (this.cameraMode === 'CHASE') {
          if (
            this.prevChaseAheadOfMachCone &&
            !aheadOfMachCone &&
            this.machConeBoomCooldown <= 0
          ) {
            this.jetAudio.triggerSonicBoom(this.flightPhysics.position, this.camera.position, 0.95);
            this.machConeBoomCooldown = 0.55;
          }
          this.prevChaseAheadOfMachCone = aheadOfMachCone;
          this.prevTowerAheadOfMachCone = false;
        } else if (this.cameraMode === 'TOWER') {
          if (
            this.prevTowerAheadOfMachCone &&
            !aheadOfMachCone &&
            camDistToJet < 2800 &&
            this.machConeBoomCooldown <= 0
          ) {
            this.jetAudio.triggerSonicBoom(this.flightPhysics.position, this.camera.position, 0.65);
            this.machConeBoomCooldown = 1.6;
          }
          this.prevTowerAheadOfMachCone = aheadOfMachCone;
          this.prevChaseAheadOfMachCone = false;
        } else {
          this.prevChaseAheadOfMachCone = false;
          this.prevTowerAheadOfMachCone = false;
        }
      } else {
        this.prevChaseAheadOfMachCone = false;
        this.prevTowerAheadOfMachCone = false;
      }

      const gScale =
        activeSettings.gEffects === 'OFF'
          ? 0.0
          : activeSettings.gEffects === 'REDUCED'
            ? 0.45
            : 1.0;
      this.jetAudio.update(delta, flight, this.cameraMode, camDistToJet, aheadOfMachCone, gScale);
      this.jetAudio.updateCombatAudio(delta, combat, flight, this.cameraMode);

      // 9. Direct Three.js render pass — zero post-processing or bloom blowouts
      this.renderer.render(this.scene, this.camera);

      // 10. Render crisp 2D Phosphor-Green Collimated HUD + Off-Boresight JHMCS + TGP FLIR Symbology
      const glassRect =
        this.cameraMode === 'COCKPIT' && !this.playerDestroyed
          ? this.cockpit.projectHudGlassRect(this.camera, this.viewportW, this.viewportH)
          : null;

      const lookHeadingDeg =
        (((Math.atan2(this.aimDirectionWorld.x, -this.aimDirectionWorld.z) * RAD_TO_DEG) % 360) +
          360) %
        360;

      this.hudLookCtx.offBoresightDeg = this.offBoresightDeg;
      this.hudLookCtx.isOffBoresight = this.isOffBoresight;
      this.hudLookCtx.lookHeadingDeg = lookHeadingDeg;
      this.hudLookCtx.pointerLocked = this.isPointerLocked;
      this.hudLookCtx.chaseFreeLookActive =
        this.cameraMode === 'CHASE' && Math.hypot(this.lookYaw, this.lookPitch) > 0.08;
      this.hudLookCtx.weather = weather;
      this.hudLookCtx.lightningFlash = lightningFlash;
      this.hudLookCtx.mouseAimActive = flight.mouseAimActive && !freeLookHeld;
      this.hudLookCtx.freeLookHeld = freeLookHeld;

      let activeTgpHud: TgpHudState | undefined;
      if (this.cameraMode === 'TGP') {
        const th = this.tgpHudState;
        const zl = TGP_ZOOM_LEVELS[this.tgpZoomIndex];
        th.zoomIndex = this.tgpZoomIndex;
        th.zoomLabel = zl.label;
        th.fovDeg = this.camera.fov;
        th.flirMode = this.tgpFlirMode;
        th.podHeadingDeg = (((this.tgpYawWorld * RAD_TO_DEG) % 360) + 360) % 360;
        th.podElevDeg = this.tgpPitchWorld * RAD_TO_DEG;

        const preferBandit =
          (combat.weaponMode === 'AIM-9X' || combat.weaponMode === 'AIM-120') &&
          combat.lockedBanditId !== null;
        if (preferBandit || (combat.lockedShipId === null && combat.lockedBanditId !== null)) {
          th.targetKind = 'BANDIT';
          th.targetClassLabel = 'HOSTILE FIGHTER';
          th.targetThreatLabel = 'AIR-TO-AIR';
          th.targetPriority = 1;
          th.targetRangeNm = combat.lockedDistanceNm;
          let bHpPct = 100;
          const bId = combat.lockedBanditId;
          for (let i = 0; i < combat.bandits.length; i++) {
            const bl = combat.bandits[i];
            if (bl.id === bId) {
              bHpPct = Math.round((bl.hp / Math.max(1, bl.maxHp)) * 100);
              break;
            }
          }
          th.targetHpPct = bHpPct;
          th.targetCrippled = bHpPct <= 50;
          th.trackMode = 'POINT';
        } else if (combat.lockedShipId !== null) {
          th.targetKind = 'SHIP';
          th.targetClassLabel =
            combat.lockedShipClass === 'CV'
              ? 'CV AIRCRAFT CARRIER'
              : combat.lockedShipClass === 'DDG'
                ? 'DDG DESTROYER'
                : combat.lockedShipClass === 'FFG'
                  ? 'FFG FRIGATE'
                  : 'CARGO FREIGHTER';
          th.targetThreatLabel =
            combat.lockedShipClass === 'CV'
              ? 'TRÄGER · SAM+CIWS'
              : combat.lockedShipClass === 'DDG'
                ? 'SAM + CIWS'
                : combat.lockedShipClass === 'FFG'
                  ? 'SAM / CIWS'
                  : 'UNARMED';
          th.targetPriority = combat.lockedShipPriority;
          th.targetRangeNm = combat.lockedShipDistanceNm;
          th.targetHpPct = combat.lockedShipHpPct;
          th.targetCrippled = combat.lockedShipCrippled;
          th.trackMode = 'POINT';
        } else {
          th.targetKind = 'NONE';
          th.targetClassLabel = '';
          th.targetThreatLabel = '';
          th.targetPriority = 0;
          th.targetRangeNm = 0;
          th.targetHpPct = 0;
          th.targetCrippled = false;
          th.trackMode = 'FREE_SLEW';
        }
        activeTgpHud = th;
      }

      this.flightHud.render(
        this.camera,
        this.cameraMode,
        flight,
        this.flightPhysics.position,
        this.tmpFwd,
        this.flightPhysics.velocity,
        this.tmpCarrierPos,
        glassRect,
        this.elapsed,
        this.flightPhysics.getLaunchBlockedTimer(),
        this.hudLookCtx,
        combat,
        activeTgpHud,
        allies
      );

      // 11. Track smoothed FPS & emit telemetry ~4 times per second
      this.updatePerfTelemetry(rawDelta);
    };

    this.clock.start();
    tick();
  }

  private updatePerfTelemetry(rawDelta: number): void {
    this.fpsAccumTime += rawDelta;
    this.fpsFrameCount += 1;
    if (this.fpsAccumTime >= 0.35) {
      this.currentFps = Math.round(this.fpsFrameCount / Math.max(this.fpsAccumTime, 0.001));
      this.currentFrameMs = Number(((this.fpsAccumTime / this.fpsFrameCount) * 1000).toFixed(1));
      this.fpsAccumTime = 0;
      this.fpsFrameCount = 0;
    }
    if (this.elapsed - this.lastTelemetryEmit >= 0.25) {
      this.lastTelemetryEmit = this.elapsed;
      this.emitTelemetryNow();
    }
  }

  private emitTelemetryNow(): void {
    const snap = this.getTelemetrySnapshot();
    for (const listener of this.telemetryListeners) {
      listener(snap);
    }
  }
}
