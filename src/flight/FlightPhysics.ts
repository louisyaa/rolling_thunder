import * as THREE from 'three';
import {
  ANGLED_DECK_ORIGIN_X,
  ANGLED_DECK_ORIGIN_Z,
  ANGLED_DECK_YAW_RAD,
  ARRESTING_WIRE_LOCAL_Z,
  CARRIER_DECK_HEIGHT,
  CAT1_SHUTTLE_START_Z,
  CAT1_START_Z,
  CAT1_X,
  type Carrier,
} from '../scene/Carrier';
import { SettingsManager, type KeyAction } from '../settings/SettingsManager';
import type { DestructionReason, FlightPhase, FlightStateSnapshot } from '../types';

export interface FlightEventCallbacks {
  onCatapultLaunch?: () => void;
  onMechanicalToggle?: (kind: 'gear' | 'flaps' | 'hook' | 'brake', active: boolean) => void;
  onWireTrap?: (wireNumber: number) => void;
  onBolter?: () => void;
  onCrash?: (reason: DestructionReason) => void;
  onReset?: () => void;
  onAclsStateChange?: (engaged: boolean, reason?: string) => void;
  onDeckServiceComplete?: () => void;
  onRequestRestart?: () => void;
}

interface PuffParticle {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  sizeStart: number;
  sizeEnd: number;
}

// Physical constants — F/A-18E Super Hornet
const MASS_KG = 21300;
const WING_AREA_M2 = 46.45;
const GRAVITY = 9.81;
const ASPECT_RATIO = 3.55;
const OSWALD_E = 0.76;
const THRUST_IDLE_N = 8500;
const THRUST_MIL_N = 116000; // Twin F414 MIL
const THRUST_AB_N = 208000; // Twin F414 Full Afterburner

const MAX_PLAYER_HEALTH = 100;
const HIT_INVULN_DURATION_S = 0.6;
const GUN_HIT_GRACE_S = 0.12;
const DAMAGED_THRUST_FACTOR = 0.74;
const DAMAGED_ROLL_TORQUE_RAD = 2.5 * (Math.PI / 180);

const CAT_DURATION_SEC = 2.3;
const CAT_STROKE_M = 64.5; // Cat 1 start (-103.5) -> bow edge (-168.0)

const MPS_TO_KTS = 1.943844;
const M_TO_FT = 3.28084;
const M_TO_NM = 1 / 1852;
const MPS_TO_FPM = 196.8504;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

const LOCAL_FWD = new THREE.Vector3(0, 0, -1);
const LOCAL_UP = new THREE.Vector3(0, 1, 0);
const LOCAL_RIGHT = new THREE.Vector3(1, 0, 0);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Complete F/A-18E Super Hornet flight dynamics, Catapult 1 steam launch state machine,
 * deck collision, 4-wire arresting hook recovery, steam trail particles, and water splash.
 */
export class FlightPhysics {
  public readonly position = new THREE.Vector3(CAT1_X, CARRIER_DECK_HEIGHT, CAT1_START_Z);
  public readonly velocity = new THREE.Vector3();
  public readonly quaternion = new THREE.Quaternion();
  public readonly effectsGroup = new THREE.Group();

  private readonly carrier: Carrier;
  private readonly callbacks: FlightEventCallbacks;
  private readonly settings: SettingsManager;
  private readonly unsubSettings: () => void;

  // Input state (QWERTZ-safe code -> canonical token map, zero per-frame allocs)
  private readonly heldCodeToToken = new Map<string, string>();
  private invertPitch = false;
  private gEffectsScale = 1.0;
  private smoothPitchInput = 0;
  private smoothRollInput = 0;
  private smoothYawInput = 0;

  // Hybrid Mouse-Aim FBW Instructor + Instant WASD Override
  private mouseAimRequested = false;
  private mouseAimActive = false;
  private mouseAimOverride = false;
  private readonly mouseAimDirWorld = new THREE.Vector3(0, 0, -1);

  // Realistic Twin F414 spool & rotational inertia state
  private spooledDry = 0.0; // 0 .. 0.84
  private spooledAb = 0.0; // 0 .. 1.0
  private prevAbLit = false;
  private abIgnitionKick = 0.0;
  private angVelPitch = 0.0;
  private angVelRoll = 0.0;
  private angVelYaw = 0.0;

  // High-AoA buffet, LEX/wingtip vapor, G-tunnel & cockpit head inertia
  private buffetIntensity = 0.0;
  private vaporIntensity = 0.0;
  private highGDuration = 0.0;
  private gTunnelFactor = 0.0;
  private cameraHeadOffsetX = 0.0;
  private cameraHeadOffsetY = 0.0;
  private cameraHeadRollRad = 0.0;

  // Flight state machine
  private phase: FlightPhase = 'DECK_READY';
  private throttle = 0.0;
  private milDetentHold = 0;
  private milDetentCleared = false;
  private rpm = 0.16; // Idle N2 core speed
  private fuelPct = 86.0;
  private gearDown = true;
  private gearProgress = 1.0; // 0 = retracted, 1 = down & locked (1.8s hydraulic transit)
  private flapsDown = true;
  private hookDown = false;
  private airbrake = false;
  private onDeck = true;
  private stallWarning = false;

  // Catapult / Trap / Crash sub-state
  private catTimer = 0;
  private catProgress = 0;
  private launchBlockedTimer = 0;
  private trappedWire: number | null = null;
  private trapSpeedMps = 0;
  private trapLocalPos = new THREE.Vector3();
  private trapLocalYaw = 0;
  private trapElapsed = 0;
  private crashReason: DestructionReason | null = null;
  private playerHealth = MAX_PLAYER_HEALTH;
  private hitInvulnTimer = 0;
  private gunHitGraceTimer = 0;
  private engineFire = false;
  private repairBannerTimer = 0;
  private bolterTimer = 0;
  private prevAngledHookZ: number | null = null;

  // Smoothed aerodynamic telemetry
  private aoaDeg = 0;
  private gLoad = 1.0;
  private pitchDeg = 0;
  private rollDeg = 0;
  private headingDeg = 0;
  private airspeedKts = 0;
  private mach = 0;
  private prevMach = 0;
  private transonicFactor = 0;
  private justBrokeMach1 = false;
  private machBreakCooldown = 0;
  private altitudeFt = CARRIER_DECK_HEIGHT * M_TO_FT;
  private radarAltFt = 0;
  private verticalSpeedFpm = 0;
  private carrierDistanceNm = 0;
  private carrierBearingDeg = 0;
  private deckClearanceM = 0;

  // Camera feedback signals
  private cameraGOffset = 0;
  private cameraShakeIntensity = 0;
  private externalShake = 0;
  private tgpModeActive = false;
  private attitudeHoldEngaged = false;
  private inputEnabled = true;

  // ACLS Mode I carrier autoland & dynamic deck rearm/repair timer
  private aclsInRange = false;
  private aclsGearHookOk = false;
  private aclsSpeedOk = false;
  private aclsAltOk = false;
  private aclsCorridorOk = false;
  private aclsReady = false;
  private aclsEngaged = false;
  private deckServiceActive = false;
  private deckServiceTimer = 0;
  private deckServiceDuration = 0;

  // Particle pools (1 draw call each: catapult steam + ocean splash)
  private readonly steamPool: PuffParticle[] = [];
  private readonly steamPositions: Float32Array;
  private readonly steamAlphas: Float32Array;
  private readonly steamSizes: Float32Array;
  private readonly steamGeo: THREE.BufferGeometry;
  private steamEmitAccum = 0;

  private readonly splashPool: PuffParticle[] = [];
  private readonly splashPositions: Float32Array;
  private readonly splashAlphas: Float32Array;
  private readonly splashSizes: Float32Array;
  private readonly splashGeo: THREE.BufferGeometry;

  // Scratch math objects (zero per-frame heap allocations)
  private readonly tmpInvMat4 = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpQuat2 = new THREE.Quaternion();
  private readonly tmpAclsQuat = new THREE.Quaternion();
  private readonly tmpAclsEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpWire3World = new THREE.Vector3();
  private readonly tmpCarrotWorld = new THREE.Vector3();
  private readonly tmpAclsToCarrot = new THREE.Vector3();
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpPuffPos = new THREE.Vector3();
  private readonly tmpPuffVel = new THREE.Vector3();
  private readonly liveSnapshot: FlightStateSnapshot = {
    phase: 'DECK_READY',
    airspeedKts: 0,
    mach: 0,
    machNumber: 0,
    transonicFactor: 0,
    justBrokeMach1: false,
    altitudeFt: CARRIER_DECK_HEIGHT * M_TO_FT,
    radarAltFt: 0,
    headingDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    aoaDeg: 0,
    gLoad: 1.0,
    verticalSpeedFpm: 0,
    throttle: 0,
    rpm: 0.16,
    afterburner: false,
    fuelPct: 86.0,
    gearDown: true,
    gearProgress: 1.0,
    gearTransit: false,
    flapsDown: true,
    hookDown: false,
    airbrake: false,
    invertPitch: false,
    stallWarning: false,
    onDeck: true,
    catProgress: 0,
    trappedWire: null,
    crashReason: null,
    playerHealth: MAX_PLAYER_HEALTH,
    maxHealth: MAX_PLAYER_HEALTH,
    engineFire: false,
    repairBannerTimer: 0,
    bolterTimer: 0,
    carrierDistanceNm: 0,
    carrierBearingDeg: 0,
    pitchInput: 0,
    rollInput: 0,
    yawInput: 0,
    attitudeHold: false,
    aclsInRange: false,
    aclsGearHookOk: false,
    aclsSpeedOk: false,
    aclsAltOk: false,
    aclsCorridorOk: false,
    aclsReady: false,
    aclsEngaged: false,
    deckServiceActive: false,
    deckServiceTimer: 0,
    deckServiceDuration: 0,
    buffetIntensity: 0,
    vaporIntensity: 0,
    gTunnelFactor: 0,
    spooledThrust: 0,
    mouseAimActive: false,
    mouseAimOverride: false,
    abIgnitionKick: 0,
  };

  constructor(
    carrier: Carrier,
    callbacks: FlightEventCallbacks = {},
    settings?: SettingsManager
  ) {
    this.carrier = carrier;
    this.callbacks = callbacks;
    this.settings = settings ?? new SettingsManager();
    this.unsubSettings = this.settings.subscribe((s) => {
      this.invertPitch = s.invertPitch;
      this.gEffectsScale = s.gEffects === 'OFF' ? 0.0 : s.gEffects === 'REDUCED' ? 0.45 : 1.0;
    });

    // Initialize steam particle pool (180 soft billowing puffs, 1 draw call)
    const steamCount = 180;
    this.steamPositions = new Float32Array(steamCount * 3);
    this.steamAlphas = new Float32Array(steamCount);
    this.steamSizes = new Float32Array(steamCount);
    for (let i = 0; i < steamCount; i++) {
      this.steamPool.push({
        active: false,
        age: 0,
        life: 1,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        sizeStart: 2,
        sizeEnd: 10,
      });
    }
    this.steamGeo = this.createParticlePoints(
      this.steamPositions,
      this.steamAlphas,
      this.steamSizes,
      0xedf4fc,
      0.52
    );

    // Initialize ocean splash pool (160 water spray plumes, 1 draw call)
    const splashCount = 160;
    this.splashPositions = new Float32Array(splashCount * 3);
    this.splashAlphas = new Float32Array(splashCount);
    this.splashSizes = new Float32Array(splashCount);
    for (let i = 0; i < splashCount; i++) {
      this.splashPool.push({
        active: false,
        age: 0,
        life: 1,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        sizeStart: 4,
        sizeEnd: 18,
      });
    }
    this.splashGeo = this.createParticlePoints(
      this.splashPositions,
      this.splashAlphas,
      this.splashSizes,
      0xf2f8ff,
      0.78
    );

    this.bindInput();
  }

  public dispose(): void {
    this.unsubSettings();
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('pointerdown', this.handlePointerSync);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.steamGeo.dispose();
    this.splashGeo.dispose();
  }

  public setMouseAimContext(active: boolean, aimDirWorld: THREE.Vector3): void {
    this.mouseAimRequested = active;
    if (active) {
      this.mouseAimDirWorld.copy(aimDirWorld).normalize();
    }
  }

  public isManualStickOverride(): boolean {
    return this.mouseAimOverride;
  }

  public getPhase(): FlightPhase {
    return this.phase;
  }

  public getDeckClearanceMeters(): number {
    return this.deckClearanceM;
  }

  public getCameraGOffset(): number {
    return this.cameraGOffset * this.gEffectsScale;
  }

  public getCameraHeadOffsetX(): number {
    return this.cameraHeadOffsetX * this.gEffectsScale;
  }

  public getCameraHeadOffsetY(): number {
    return this.cameraHeadOffsetY * this.gEffectsScale;
  }

  public getCameraHeadRollRad(): number {
    return this.cameraHeadRollRad * this.gEffectsScale;
  }

  public getCameraShakeIntensity(): number {
    return this.cameraShakeIntensity;
  }

  public getLaunchBlockedTimer(): number {
    return this.launchBlockedTimer;
  }

  public applyExternalShake(amount: number): void {
    this.externalShake = Math.min(1.6, Math.max(this.externalShake, amount));
  }

  public getPlayerHealth(): number {
    return this.playerHealth;
  }

  public isEngineOnFire(): boolean {
    return this.engineFire;
  }

  public applyMissileHit(damage = 50): 'IGNORED' | 'DAMAGED' | 'DESTROYED' {
    if (this.phase !== 'AIRBORNE' || this.hitInvulnTimer > 0) {
      return 'IGNORED';
    }
    this.hitInvulnTimer = HIT_INVULN_DURATION_S;
    this.playerHealth = Math.max(0, this.playerHealth - damage);
    if (this.playerHealth > 0) {
      this.engineFire = this.playerHealth <= 50;
      this.applyExternalShake(1.35);
      return 'DAMAGED';
    }
    this.engineFire = false;
    return 'DESTROYED';
  }

  public applyGunHit(damage = 10): 'IGNORED' | 'DAMAGED' | 'IGNITED' | 'DESTROYED' {
    if (this.phase !== 'AIRBORNE' || this.gunHitGraceTimer > 0) {
      return 'IGNORED';
    }
    this.gunHitGraceTimer = GUN_HIT_GRACE_S;
    const wasOnFire = this.engineFire;
    this.playerHealth = Math.max(0, this.playerHealth - damage);
    if (this.playerHealth <= 0) {
      this.engineFire = false;
      return 'DESTROYED';
    }
    if (this.playerHealth <= 50 && !wasOnFire) {
      this.engineFire = true;
      this.applyExternalShake(1.25);
      return 'IGNITED';
    }
    this.applyExternalShake(0.68);
    return 'DAMAGED';
  }

  public enterDestroyedState(reason: DestructionReason): void {
    if (this.phase === 'CRASHED') return;
    this.phase = 'CRASHED';
    this.crashReason = reason;
    this.playerHealth = 0;
    this.engineFire = false;
    this.throttle = 0;
    this.stallWarning = false;
    this.cameraShakeIntensity = 1.45;
    this.externalShake = 1.45;

    if (reason === 'MISSILE' || reason === 'GUNFIRE' || reason === 'COLLISION') {
      this.velocity.multiplyScalar(0.35);
    } else {
      this.velocity.multiplyScalar(0.12);
    }

    if (reason === 'OCEAN') {
      this.position.y = Math.max(0.5, this.position.y);
      this.spawnOceanSplash(this.position.x, this.position.z, true);
    }
  }

  public triggerCombatCrash(): void {
    this.triggerCrash('MISSILE');
  }

  public getForwardVector(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(LOCAL_FWD).applyQuaternion(this.quaternion).normalize();
  }

  public getUpVector(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(LOCAL_UP).applyQuaternion(this.quaternion).normalize();
  }

  public getRightVector(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(LOCAL_RIGHT).applyQuaternion(this.quaternion).normalize();
  }

  public isInvertPitch(): boolean {
    return this.invertPitch;
  }

  public setInputEnabled(enabled: boolean): void {
    this.inputEnabled = enabled;
    if (!enabled) {
      this.heldCodeToToken.clear();
      this.smoothPitchInput = 0;
      this.smoothRollInput = 0;
      this.smoothYawInput = 0;
      this.mouseAimActive = false;
      this.mouseAimOverride = false;
    }
  }

  public setTgpMode(active: boolean): void {
    this.tgpModeActive = active;
    if (!active) {
      this.attitudeHoldEngaged = false;
    }
  }

  public toggleInvertPitch(): boolean {
    const next = !this.invertPitch;
    this.settings.update({ invertPitch: next });
    return this.invertPitch;
  }

  public toggleGear(): void {
    if (this.phase === 'DECK_READY' || this.phase === 'CAT_LAUNCH' || this.phase === 'TRAPPED') {
      return; // Safety weight-on-wheels interlock on deck/catapult
    }
    if (this.onDeck) return;
    this.gearDown = !this.gearDown;
    if (!this.gearDown && this.aclsEngaged) {
      this.disengageAcls('GEAR RAISED');
    }
    this.callbacks.onMechanicalToggle?.('gear', this.gearDown);
  }

  public toggleFlaps(): void {
    this.flapsDown = !this.flapsDown;
    this.callbacks.onMechanicalToggle?.('flaps', this.flapsDown);
  }

  public toggleHook(): void {
    if (this.phase === 'TRAPPED') return;
    this.hookDown = !this.hookDown;
    if (!this.hookDown && this.aclsEngaged) {
      this.disengageAcls('HOOK RAISED');
    }
    this.callbacks.onMechanicalToggle?.('hook', this.hookDown);
  }

  public toggleAirbrake(): void {
    this.airbrake = !this.airbrake;
    this.callbacks.onMechanicalToggle?.('brake', this.airbrake);
  }

  public toggleAclsAutoland(): { engaged: boolean; message: string } {
    if (this.aclsEngaged) {
      this.disengageAcls('MANUAL WAVE-OFF');
      return { engaged: false, message: 'ACLS DISENGAGED' };
    }
    if (this.phase !== 'AIRBORNE' || this.onDeck) {
      return { engaged: false, message: 'ACLS UNAVAILABLE ON DECK' };
    }
    if (!this.aclsReady) {
      return { engaged: false, message: 'ACLS CHECKLIST INCOMPLETE' };
    }
    this.aclsEngaged = true;
    this.flapsDown = true;
    this.airbrake = false;
    this.callbacks.onAclsStateChange?.(true);
    return { engaged: true, message: 'ACLS MODE I ENGAGED' };
  }

  private disengageAcls(reason: string): void {
    if (!this.aclsEngaged) return;
    this.aclsEngaged = false;
    this.callbacks.onAclsStateChange?.(false, reason);
  }

  public startDeckService(durationSec: number): void {
    this.deckServiceDuration = Math.max(3.0, Math.min(30.0, durationSec));
    this.deckServiceTimer = this.deckServiceDuration;
    this.deckServiceActive = true;
  }

  public setThrottlePreset(level: 'IDLE' | 'MIL' | 'AB'): void {
    if (this.phase === 'CRASHED') return;
    this.throttle = level === 'IDLE' ? 0.0 : level === 'MIL' ? 0.84 : 1.0;
    this.milDetentHold = 0;
    this.milDetentCleared = this.throttle > 0.84;
    if (level === 'AB' && this.aclsEngaged) {
      this.disengageAcls('FULL AB WAVE-OFF');
    }
  }

  /**
   * Adjusts throttle smoothly by a fixed fractional step (e.g. ±0.05 for mouse wheel).
   */
  public adjustThrottleByStep(deltaStep: number): void {
    if (this.phase === 'CRASHED' || this.phase === 'CAT_LAUNCH' || this.phase === 'TRAPPED') {
      return;
    }
    const next = Math.round((this.throttle + deltaStep) * 100) / 100;
    this.throttle = THREE.MathUtils.clamp(next, 0, 1);
    this.milDetentHold = 0;
    this.milDetentCleared = this.throttle > 0.84;
    if (this.throttle >= 0.94 && this.aclsEngaged) {
      this.disengageAcls('AB WAVE-OFF');
    }
  }

  public triggerLaunch(): boolean {
    if (this.phase !== 'DECK_READY') return false;
    if (this.throttle < 0.85) {
      this.launchBlockedTimer = 2.2;
      return false;
    }
    this.phase = 'CAT_LAUNCH';
    this.catTimer = 0;
    this.catProgress = 0;
    this.launchBlockedTimer = 0;
    this.airbrake = false;
    this.callbacks.onCatapultLaunch?.();
    return true;
  }

  public resetToCat1(): void {
    this.phase = 'DECK_READY';
    this.throttle = 0.0;
    this.milDetentHold = 0;
    this.milDetentCleared = false;
    this.rpm = 0.16;
    this.fuelPct = 86.0;
    this.gearDown = true;
    this.gearProgress = 1.0;
    this.flapsDown = true;
    this.hookDown = false;
    this.airbrake = false;
    this.onDeck = true;
    this.stallWarning = false;
    this.catTimer = 0;
    this.catProgress = 0;
    this.launchBlockedTimer = 0;
    this.trappedWire = null;
    this.trapSpeedMps = 0;
    this.trapElapsed = 0;
    this.crashReason = null;
    this.playerHealth = MAX_PLAYER_HEALTH;
    this.hitInvulnTimer = 0;
    this.gunHitGraceTimer = 0;
    this.engineFire = false;
    this.repairBannerTimer = 0;
    this.bolterTimer = 0;
    this.prevAngledHookZ = null;
    this.aclsEngaged = false;
    this.deckServiceActive = false;
    this.deckServiceTimer = 0;
    this.deckServiceDuration = 0;
    this.velocity.set(0, 0, 0);
    this.aoaDeg = 0;
    this.gLoad = 1.0;
    this.mach = 0;
    this.prevMach = 0;
    this.transonicFactor = 0;
    this.justBrokeMach1 = false;
    this.machBreakCooldown = 0;
    this.cameraGOffset = 0;
    this.cameraHeadOffsetX = 0;
    this.cameraHeadOffsetY = 0;
    this.cameraHeadRollRad = 0;
    this.cameraShakeIntensity = 0;
    this.externalShake = 0;
    this.spooledDry = 0;
    this.spooledAb = 0;
    this.prevAbLit = false;
    this.abIgnitionKick = 0;
    this.angVelPitch = 0;
    this.angVelRoll = 0;
    this.angVelYaw = 0;
    this.buffetIntensity = 0;
    this.vaporIntensity = 0;
    this.highGDuration = 0;
    this.gTunnelFactor = 0;
    this.mouseAimActive = false;
    this.mouseAimOverride = false;
    this.attitudeHoldEngaged = false;
    this.carrier.setCat1ShuttleZ(CAT1_SHUTTLE_START_Z);
    this.clearParticles(this.splashPool, this.splashAlphas, this.splashGeo);
    this.callbacks.onReset?.();
  }

  /**
   * Spawns the F/A-18E airborne cleanly at +1,000 m directly above CVN-76 at 320 kts.
   */
  public spawnAirborneOverCarrier(): void {
    this.phase = 'AIRBORNE';
    this.onDeck = false;
    this.position.set(0, 1000, 0);
    this.quaternion.identity();
    this.velocity.set(0, 0, -320 / MPS_TO_KTS);
    this.throttle = 0.72;
    this.spooledDry = 0.72;
    this.spooledAb = 0;
    this.prevAbLit = false;
    this.abIgnitionKick = 0;
    this.milDetentHold = 0;
    this.milDetentCleared = false;
    this.rpm = 0.84;
    this.fuelPct = 86.0;
    this.gearDown = false;
    this.gearProgress = 0.0;
    this.flapsDown = false;
    this.hookDown = false;
    this.airbrake = false;
    this.stallWarning = false;
    this.catTimer = 0;
    this.catProgress = 1.0;
    this.launchBlockedTimer = 0;
    this.trappedWire = null;
    this.trapSpeedMps = 0;
    this.trapElapsed = 0;
    this.crashReason = null;
    this.playerHealth = MAX_PLAYER_HEALTH;
    this.hitInvulnTimer = 0;
    this.gunHitGraceTimer = 0;
    this.engineFire = false;
    this.repairBannerTimer = 0;
    this.bolterTimer = 0;
    this.prevAngledHookZ = null;
    this.aclsEngaged = false;
    this.deckServiceActive = false;
    this.deckServiceTimer = 0;
    this.deckServiceDuration = 0;
    this.aoaDeg = 1.5;
    this.gLoad = 1.0;
    this.airspeedKts = 320;
    this.mach = (320 / MPS_TO_KTS) / 336.3;
    this.prevMach = this.mach;
    this.transonicFactor = 0;
    this.justBrokeMach1 = false;
    this.machBreakCooldown = 0;
    this.cameraGOffset = 0;
    this.cameraHeadOffsetX = 0;
    this.cameraHeadOffsetY = 0;
    this.cameraHeadRollRad = 0;
    this.cameraShakeIntensity = 0;
    this.externalShake = 0;
    this.angVelPitch = 0;
    this.angVelRoll = 0;
    this.angVelYaw = 0;
    this.buffetIntensity = 0;
    this.vaporIntensity = 0;
    this.highGDuration = 0;
    this.gTunnelFactor = 0;
    this.mouseAimActive = false;
    this.mouseAimOverride = false;
    this.attitudeHoldEngaged = false;
    this.heldCodeToToken.clear();
    this.smoothPitchInput = 0;
    this.smoothRollInput = 0;
    this.smoothYawInput = 0;
    this.carrier.setCat1ShuttleZ(CAT1_SHUTTLE_START_Z);
    this.clearParticles(this.splashPool, this.splashAlphas, this.splashGeo);
    this.callbacks.onReset?.();
  }

  public getSnapshot(): FlightStateSnapshot {
    const s = this.liveSnapshot;
    s.phase = this.phase;
    s.airspeedKts = this.airspeedKts;
    s.mach = this.mach;
    s.machNumber = this.mach;
    s.transonicFactor = this.transonicFactor;
    s.justBrokeMach1 = this.justBrokeMach1;
    s.altitudeFt = this.altitudeFt;
    s.radarAltFt = this.radarAltFt;
    s.headingDeg = this.headingDeg;
    s.pitchDeg = this.pitchDeg;
    s.rollDeg = this.rollDeg;
    s.aoaDeg = this.aoaDeg;
    s.gLoad = this.gLoad;
    s.verticalSpeedFpm = this.verticalSpeedFpm;
    s.throttle = this.throttle;
    s.rpm = this.rpm;
    s.afterburner = this.throttle >= 0.85 && this.phase !== 'CRASHED';
    s.fuelPct = this.fuelPct;
    s.gearDown = this.gearDown;
    s.gearProgress = this.gearProgress;
    s.gearTransit = this.gearProgress > 0.01 && this.gearProgress < 0.99;
    s.flapsDown = this.flapsDown;
    s.hookDown = this.hookDown;
    s.airbrake = this.airbrake;
    s.invertPitch = this.invertPitch;
    s.stallWarning = this.stallWarning;
    s.onDeck = this.onDeck;
    s.catProgress = this.catProgress;
    s.trappedWire = this.trappedWire;
    s.crashReason = this.crashReason;
    s.playerHealth = this.playerHealth;
    s.maxHealth = MAX_PLAYER_HEALTH;
    s.engineFire = this.engineFire;
    s.repairBannerTimer = this.repairBannerTimer;
    s.bolterTimer = this.bolterTimer;
    s.carrierDistanceNm = this.carrierDistanceNm;
    s.carrierBearingDeg = this.carrierBearingDeg;
    s.pitchInput = this.smoothPitchInput;
    s.rollInput = this.smoothRollInput;
    s.yawInput = this.smoothYawInput;
    s.attitudeHold = this.attitudeHoldEngaged;
    s.aclsInRange = this.aclsInRange;
    s.aclsGearHookOk = this.aclsGearHookOk;
    s.aclsSpeedOk = this.aclsSpeedOk;
    s.aclsAltOk = this.aclsAltOk;
    s.aclsCorridorOk = this.aclsCorridorOk;
    s.aclsReady = this.aclsReady;
    s.aclsEngaged = this.aclsEngaged;
    s.deckServiceActive = this.deckServiceActive;
    s.deckServiceTimer = this.deckServiceTimer;
    s.deckServiceDuration = this.deckServiceDuration;
    s.buffetIntensity = this.buffetIntensity;
    s.vaporIntensity = this.vaporIntensity;
    s.gTunnelFactor = this.gTunnelFactor;
    s.spooledThrust = THREE.MathUtils.clamp((this.spooledDry / 0.84) * 0.56 + this.spooledAb * 0.44, 0, 1);
    s.mouseAimActive = this.mouseAimActive;
    s.mouseAimOverride = this.mouseAimOverride;
    s.abIgnitionKick = this.abIgnitionKick;
    return s;
  }

  /**
   * Advances catapult launch / F/A-18E flight physics / deck landing / particle trails.
   */
  public update(delta: number, carrierMotionGroup: THREE.Group): void {
    const dt = Math.min(Math.max(delta, 0.001), 0.05);
    carrierMotionGroup.updateMatrixWorld(true);
    const carrierMatrix = carrierMotionGroup.matrixWorld;
    this.tmpInvMat4.copy(carrierMatrix).invert();

    // Update throttle & stick filtering from held keys
    this.updateContinuousInputs(dt);

    // Smooth 1.8s hydraulic landing gear retraction / extension
    if (this.phase !== 'AIRBORNE') {
      this.attitudeHoldEngaged = false;
    }
    const gearTarget = this.gearDown ? 1.0 : 0.0;
    const gearStep = dt / 1.8;
    if (this.gearProgress < gearTarget) {
      this.gearProgress = Math.min(gearTarget, this.gearProgress + gearStep);
    } else if (this.gearProgress > gearTarget) {
      this.gearProgress = Math.max(gearTarget, this.gearProgress - gearStep);
    }

    // Realistic Twin F414-GE-400 engine spool dynamics (~0.75s dry lag + punchy AB ignition surge)
    if (this.phase === 'CRASHED') {
      this.spooledDry = 0;
      this.spooledAb = 0;
      this.prevAbLit = false;
      this.abIgnitionKick = 0;
      this.rpm += (0 - this.rpm) * Math.min(1, dt * 3.0);
    } else {
      const targetDry = Math.min(0.84, this.throttle);
      const dryRate =
        targetDry > this.spooledDry ? (this.spooledDry < 0.45 ? 1.35 : 1.75) : 1.25;
      this.spooledDry += (targetDry - this.spooledDry) * (1 - Math.exp(-dt * dryRate));

      const abCommanded = this.throttle >= 0.85 && this.spooledDry >= 0.72;
      const abTarget = abCommanded ? THREE.MathUtils.clamp((this.throttle - 0.85) / 0.15, 0.2, 1.0) : 0.0;
      this.spooledAb += (abTarget - this.spooledAb) * (1 - Math.exp(-dt * (abCommanded ? 3.8 : 4.6)));

      if (abCommanded && !this.prevAbLit && this.phase === 'AIRBORNE') {
        this.abIgnitionKick = 1.0;
      } else if (abCommanded && !this.prevAbLit) {
        this.abIgnitionKick = 0.65;
      }
      this.prevAbLit = abCommanded;
      if (this.abIgnitionKick > 0) {
        this.abIgnitionKick = Math.max(0, this.abIgnitionKick - dt * 2.4);
      }

      const targetRpm = 0.16 + (this.spooledDry / 0.84) * 0.76 + this.spooledAb * 0.08;
      this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * 6.0);
    }

    // Fuel consumption (burn slightly faster in AB)
    if (this.phase !== 'CRASHED') {
      const burnPerSec = this.throttle >= 0.85 ? 0.085 : 0.012 + this.throttle * 0.025;
      this.fuelPct = Math.max(5.0, this.fuelPct - burnPerSec * dt);
    }

    if (this.launchBlockedTimer > 0) {
      this.launchBlockedTimer = Math.max(0, this.launchBlockedTimer - dt);
    }
    if (this.bolterTimer > 0) {
      this.bolterTimer = Math.max(0, this.bolterTimer - dt);
    }
    if (this.machBreakCooldown > 0) {
      this.machBreakCooldown = Math.max(0, this.machBreakCooldown - dt);
    }
    if (this.externalShake > 0) {
      this.externalShake = Math.max(0, this.externalShake - dt * 2.8);
    }
    if (this.hitInvulnTimer > 0) {
      this.hitInvulnTimer = Math.max(0, this.hitInvulnTimer - dt);
    }
    if (this.gunHitGraceTimer > 0) {
      this.gunHitGraceTimer = Math.max(0, this.gunHitGraceTimer - dt);
    }
    if (this.repairBannerTimer > 0) {
      this.repairBannerTimer = Math.max(0, this.repairBannerTimer - dt);
    }

    // State machine step
    if (this.phase === 'DECK_READY') {
      this.stepDeckReady(dt, carrierMatrix);
    } else if (this.phase === 'CAT_LAUNCH') {
      this.stepCatLaunch(dt, carrierMatrix);
    } else if (this.phase === 'AIRBORNE') {
      this.stepAirborne(dt, carrierMatrix);
    } else if (this.phase === 'TRAPPED') {
      this.stepTrapped(dt, carrierMatrix);
    } else if (this.phase === 'CRASHED') {
      this.stepCrashed(dt);
    }

    // Update telemetry & camera shake/G feedback
    this.computeTelemetry(carrierMatrix);
    this.updateParticlePool(dt, this.steamPool, this.steamPositions, this.steamAlphas, this.steamSizes, this.steamGeo, false);
    this.updateParticlePool(dt, this.splashPool, this.splashPositions, this.splashAlphas, this.splashSizes, this.splashGeo, true);
  }

  private isActionHeld(action: KeyAction): boolean {
    for (const token of this.heldCodeToToken.values()) {
      if (this.settings.matchesToken(action, token)) return true;
    }
    return false;
  }

  private hasFallbackCode(code: string): boolean {
    return this.heldCodeToToken.has(code) && !this.settings.isTokenBoundAnywhere(code);
  }

  private updateContinuousInputs(dt: number): void {
    const throttleUp =
      this.isActionHeld('throttleUp') ||
      this.hasFallbackCode('Equal') ||
      this.hasFallbackCode('NumpadAdd');
    const throttleDown =
      this.isActionHeld('throttleDown') ||
      this.hasFallbackCode('Minus') ||
      this.hasFallbackCode('NumpadSubtract');

    const THROTTLE_RATE = 0.42; // Smooth ~2.4s 0% -> 100% proportional ramp
    const MIL_DETENT = 0.84;
    const MIL_PAUSE_SEC = 0.25;

    if (this.phase !== 'CRASHED' && this.phase !== 'CAT_LAUNCH' && this.phase !== 'TRAPPED') {
      if (throttleUp && !throttleDown) {
        if (this.throttle < MIL_DETENT) {
          const next = this.throttle + dt * THROTTLE_RATE;
          if (next >= MIL_DETENT) {
            // Land cleanly on 84% MIL detent first
            this.throttle = MIL_DETENT;
            this.milDetentHold = 0;
            this.milDetentCleared = false;
          } else {
            this.throttle = next;
          }
        } else if (this.throttle <= MIL_DETENT + 1e-4 && !this.milDetentCleared) {
          // Subtle 0.25s MIL Power detent pause before lighting Afterburner (85-100%)
          this.throttle = MIL_DETENT;
          this.milDetentHold += dt;
          if (this.milDetentHold >= MIL_PAUSE_SEC) {
            this.milDetentCleared = true;
          }
        } else {
          this.throttle = Math.min(1.0, this.throttle + dt * THROTTLE_RATE);
        }
      } else if (throttleDown && !throttleUp) {
        this.throttle = Math.max(0.0, this.throttle - dt * THROTTLE_RATE);
        if (this.throttle <= MIL_DETENT) {
          this.milDetentHold = 0;
          this.milDetentCleared = false;
        }
      } else if (this.throttle <= MIL_DETENT + 1e-4) {
        // Re-arm MIL detent whenever throttle-up key is released at or below MIL
        this.milDetentHold = 0;
        this.milDetentCleared = false;
      }
    }

    const pullKey = this.isActionHeld('pitchUp') || this.hasFallbackCode('ArrowDown');
    const pushKey = this.isActionHeld('pitchDown') || this.hasFallbackCode('ArrowUp');
    const rawPitch = (pullKey ? 1 : 0) - (pushKey ? 1 : 0);
    const pitchCmd = this.invertPitch ? -rawPitch : rawPitch;

    const rollLeft = this.isActionHeld('rollLeft') || this.hasFallbackCode('ArrowLeft');
    const rollRight = this.isActionHeld('rollRight') || this.hasFallbackCode('ArrowRight');
    const rollCmd = (rollRight ? 1 : 0) - (rollLeft ? 1 : 0);

    const yawLeft = this.isActionHeld('yawLeft');
    const yawRight = this.isActionHeld('yawRight');
    const yawCmd = (yawRight ? 1 : 0) - (yawLeft ? 1 : 0);

    const hasManualKey = pullKey || pushKey || rollLeft || rollRight || yawLeft || yawRight;
    this.mouseAimOverride = hasManualKey;
    this.mouseAimActive =
      this.mouseAimRequested &&
      !hasManualKey &&
      this.phase === 'AIRBORNE' &&
      !this.onDeck &&
      !this.aclsEngaged;

    const filterRate = Math.min(1, dt * 11.0);
    this.smoothPitchInput += (pitchCmd - this.smoothPitchInput) * filterRate;
    this.smoothRollInput += (rollCmd - this.smoothRollInput) * filterRate;
    this.smoothYawInput += (yawCmd - this.smoothYawInput) * filterRate;
  }

  private stepDeckReady(dt: number, carrierMatrix: THREE.Matrix4): void {
    const deckY = this.carrier.getDeckHeight();
    this.tmpVecA.set(CAT1_X, deckY, CAT1_START_Z).applyMatrix4(carrierMatrix);
    this.position.copy(this.tmpVecA);
    this.quaternion.setFromRotationMatrix(carrierMatrix);
    this.velocity.set(0, 0, 0);
    this.onDeck = true;
    this.stallWarning = false;
    this.aoaDeg = 0;
    this.gLoad = 1.0;
    this.carrier.setCat1ShuttleZ(CAT1_SHUTTLE_START_Z);

    // Subtle cockpit engine rumble when spooled up on Cat 1 (stronger in full afterburner)
    const abBoost = this.throttle >= 0.85 ? 0.52 : this.throttle * 0.14;
    this.cameraShakeIntensity += (abBoost - this.cameraShakeIntensity) * Math.min(1, dt * 8);
    this.cameraGOffset += (0 - this.cameraGOffset) * Math.min(1, dt * 6);

    // Subtle steam wisps rising from the Cat 1 slot as the jet spools up
    this.steamEmitAccum += dt * (this.throttle >= 0.7 ? 16 : 6);
    while (this.steamEmitAccum >= 1) {
      this.steamEmitAccum -= 1;
      const zSlot = CAT1_SHUTTLE_START_Z - Math.random() * 12;
      this.tmpVecB.set(CAT1_X + (Math.random() - 0.5) * 1.1, deckY + 0.25, zSlot).applyMatrix4(carrierMatrix);
      this.tmpPuffVel.set(
        (Math.random() - 0.5) * 1.8,
        1.4 + Math.random() * 1.4,
        3.5 + this.throttle * 5.0
      );
      this.spawnPuff(
        this.steamPool,
        this.tmpVecB,
        this.tmpPuffVel,
        1.1,
        5.5,
        1.1 + Math.random() * 0.8
      );
    }
  }

  private stepCatLaunch(dt: number, carrierMatrix: THREE.Matrix4): void {
    const deckY = this.carrier.getDeckHeight();
    this.catTimer += dt;
    const u = Math.min(1.0, this.catTimer / CAT_DURATION_SEC);
    this.catProgress = u;

    // Realistic 2.3s steam catapult stroke: 0 -> 155 KTS (80 m/s) over 64.5m bow track
    const dist = CAT_STROKE_M * (0.28 * u * u + 0.72 * Math.pow(u, 3.2));
    const speedMps = (CAT_STROKE_M / CAT_DURATION_SEC) * (0.56 * u + 2.304 * Math.pow(u, 2.2));
    const accelMps2 =
      (CAT_STROKE_M / (CAT_DURATION_SEC * CAT_DURATION_SEC)) * (0.56 + 5.0688 * Math.pow(u, 1.2));

    const localZ = CAT1_START_Z - dist;
    this.tmpVecA.set(CAT1_X, deckY, localZ).applyMatrix4(carrierMatrix);
    this.position.copy(this.tmpVecA);

    // Move Cat 1 shuttle right under the Hornet's nose gear down the track
    this.carrier.setCat1ShuttleZ(CAT1_SHUTTLE_START_Z - dist);

    // Carrier-aligned orientation with smooth automatic catapult nose-up trim rotation at bow edge
    this.quaternion.setFromRotationMatrix(carrierMatrix);
    if (u > 0.86) {
      const rotT = (u - 0.86) / 0.14;
      this.tmpQuat.setFromAxisAngle(LOCAL_RIGHT, rotT * 5.5 * DEG_TO_RAD);
      this.quaternion.multiply(this.tmpQuat);
    }

    // World velocity along carrier bow (-Z)
    this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion).normalize();
    this.velocity.copy(this.tmpFwd).multiplyScalar(speedMps);

    this.onDeck = true;
    this.stallWarning = false;
    this.aoaDeg = u > 0.86 ? ((u - 0.86) / 0.14) * 5.5 : 0;
    this.gLoad = Math.hypot(1.0, accelMps2 / GRAVITY);

    // Visceral catapult G-pushback + deck-track rumble vibration
    const targetGOffset = Math.min(0.14, (accelMps2 / GRAVITY) * 0.03);
    this.cameraGOffset += (targetGOffset - this.cameraGOffset) * Math.min(1, dt * 10);
    this.cameraShakeIntensity = 0.72 + u * 0.45;

    // Dense white catapult steam trail particles erupting along the Cat 1 track
    this.steamEmitAccum += dt * 78;
    while (this.steamEmitAccum >= 1) {
      this.steamEmitAccum -= 1;
      const trailZ = Math.min(CAT1_SHUTTLE_START_Z, localZ - 4.0 + Math.random() * 14.0);
      this.tmpVecB
        .set(CAT1_X + (Math.random() - 0.5) * 1.8, deckY + 0.3, trailZ)
        .applyMatrix4(carrierMatrix);
      this.tmpPuffVel.set(
        (Math.random() - 0.5) * 3.8,
        1.8 + Math.random() * 2.8,
        6.0 + Math.random() * 8.0
      );
      this.spawnPuff(
        this.steamPool,
        this.tmpVecB,
        this.tmpPuffVel,
        1.8,
        9.5,
        1.4 + Math.random() * 1.1
      );
    }

    // Liftoff cleanly over the bow at 2.3s (~155 KTS)
    if (u >= 1.0) {
      this.phase = 'AIRBORNE';
      this.onDeck = false;
      this.catProgress = 1.0;

      // Clean positive bow-exit velocity vector (155 KTS + gentle positive climb)
      this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion).normalize();
      this.tmpUp.copy(LOCAL_UP).applyQuaternion(this.quaternion).normalize();
      this.velocity
        .copy(this.tmpFwd)
        .multiplyScalar(79.8)
        .addScaledVector(this.tmpUp, 4.2);
    }
  }

  private stepAirborne(dt: number, carrierMatrix: THREE.Matrix4): void {
    const deckY = this.carrier.getDeckHeight();
    const speed = this.velocity.length();
    const altitudeM = Math.max(0, this.position.y);
    const airDensity = 1.225 * Math.exp(-altitudeM / 8500);
    const qDyn = 0.5 * airDensity * speed * speed;

    // Aircraft basis vectors
    this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion).normalize();
    this.tmpUp.copy(LOCAL_UP).applyQuaternion(this.quaternion).normalize();
    this.tmpRight.copy(LOCAL_RIGHT).applyQuaternion(this.quaternion).normalize();

    // Local airflow velocity
    this.tmpQuat.copy(this.quaternion).invert();
    this.tmpVecA.copy(this.velocity).applyQuaternion(this.tmpQuat);
    const vFwd = -this.tmpVecA.z;
    const vUp = this.tmpVecA.y;
    const vSide = this.tmpVecA.x;

    // Angle of attack (positive when nose is above velocity vector)
    const aoaRad = speed > 4.0 ? Math.atan2(-vUp, Math.max(Math.abs(vFwd), 2.0)) : 0;
    const aoaDegRaw = THREE.MathUtils.clamp(aoaRad * RAD_TO_DEG, -35, 45);
    this.aoaDeg += (aoaDegRaw - this.aoaDeg) * Math.min(1, dt * 12);

    // Control surface authority scales with airspeed & peaks cleanly at Corner Speed (330–410 kts)
    const speedKts = speed * MPS_TO_KTS;
    const authority = THREE.MathUtils.clamp((speedKts - 48) / 108, 0.14, 1.0);
    // High-speed DFCS G-limiter tapers raw pitch rate past ~395 kts so max turn rate lives at corner speed
    const highSpeedDamp = speedKts > 395 ? THREE.MathUtils.clamp(395 / speedKts, 0.42, 1.0) : 1.0;
    const aoaRollDamp = aoaDegRaw > 24 ? THREE.MathUtils.clamp(1.0 - (aoaDegRaw - 24) / 28, 0.42, 1.0) : 1.0;

    // ACLS Mode I carrier autoland disengage check (any manual stick, AB, or raising gear/hook)
    let aclsActiveThisStep = this.aclsEngaged && !this.onDeck;
    if (aclsActiveThisStep) {
      const manualOverride =
        Math.abs(this.smoothPitchInput) >= 0.08 ||
        Math.abs(this.smoothRollInput) >= 0.08 ||
        this.throttle >= 0.94 ||
        !this.gearDown ||
        !this.hookDown;
      if (manualOverride) {
        this.disengageAcls('MANUAL WAVE-OFF');
        aclsActiveThisStep = false;
      } else {
        const sinA = Math.sin(ANGLED_DECK_YAW_RAD);
        const cosA = Math.cos(ANGLED_DECK_YAW_RAD);
        this.tmpWire3World
          .set(
            ANGLED_DECK_ORIGIN_X + ARRESTING_WIRE_LOCAL_Z[2] * sinA,
            deckY,
            ANGLED_DECK_ORIGIN_Z + ARRESTING_WIRE_LOCAL_Z[2] * cosA
          )
          .applyMatrix4(carrierMatrix);
        const relX = this.position.x - this.tmpWire3World.x;
        const relZ = this.position.z - this.tmpWire3World.z;
        const aftDistM = relX * sinA + relZ * cosA;
        if (aftDistM < -90) {
          this.disengageAcls('OVERSHOOT / BOLTER');
          aclsActiveThisStep = false;
        }
      }
    }

    if (this.onDeck) {
      // Rolling on carrier deck (bolter rollout / takeoff roll / braking)
      const yawRate = -this.smoothYawInput * 0.45 * THREE.MathUtils.clamp(speed / 25, 0, 1);
      if (Math.abs(yawRate) > 1e-4) {
        this.tmpQuat.setFromAxisAngle(LOCAL_UP, yawRate * dt);
        this.quaternion.multiply(this.tmpQuat);
      }

      // Allow liftoff rotation when pulling back above 112 KTS
      if (this.smoothPitchInput > 0.15 && speedKts > 112) {
        this.tmpQuat.setFromAxisAngle(LOCAL_RIGHT, this.smoothPitchInput * 0.75 * dt);
        this.quaternion.multiply(this.tmpQuat);
        this.velocity.y = Math.max(this.velocity.y, 4.5);
        this.onDeck = false;
      }
      this.angVelPitch *= 0.8;
      this.angVelRoll *= 0.8;
      this.angVelYaw *= 0.8;
    } else if (aclsActiveThisStep) {
      // Smooth ACLS Mode I 3.5° glideslope & centerline guidance directly into Wire #3 (~136 kts)
      this.stallWarning = false;
      this.attitudeHoldEngaged = true;
      const sinA = Math.sin(ANGLED_DECK_YAW_RAD);
      const cosA = Math.cos(ANGLED_DECK_YAW_RAD);
      const relX = this.position.x - this.tmpWire3World.x;
      const relZ = this.position.z - this.tmpWire3World.z;
      const aftDistM = relX * sinA + relZ * cosA;
      const dToTd = Math.max(0, aftDistM - 4.5);
      const carrotDist = Math.max(0, dToTd - THREE.MathUtils.clamp(dToTd * 0.36, 75, 420));
      const carrotLocalZ = 30.5 + carrotDist;
      const glideslopeTan = Math.tan(3.5 * DEG_TO_RAD);
      const carrotY = deckY + (dToTd <= 35 ? -0.35 : carrotDist * glideslopeTan);

      this.tmpCarrotWorld
        .set(
          ANGLED_DECK_ORIGIN_X + carrotLocalZ * sinA,
          carrotY,
          ANGLED_DECK_ORIGIN_Z + carrotLocalZ * cosA
        )
        .applyMatrix4(carrierMatrix);

      this.tmpAclsToCarrot.subVectors(this.tmpCarrotWorld, this.position);
      const hDist = Math.hypot(this.tmpAclsToCarrot.x, this.tmpAclsToCarrot.z);
      const desYaw = Math.atan2(-this.tmpAclsToCarrot.x, -this.tmpAclsToCarrot.z);
      const curYaw = Math.atan2(-this.tmpFwd.x, -this.tmpFwd.z);
      let yawErr = desYaw - curYaw;
      while (yawErr > Math.PI) yawErr -= Math.PI * 2;
      while (yawErr < -Math.PI) yawErr += Math.PI * 2;

      const gammaDes = THREE.MathUtils.clamp(
        Math.atan2(this.tmpAclsToCarrot.y, Math.max(hDist, 10)),
        -6.5 * DEG_TO_RAD,
        2.5 * DEG_TO_RAD
      );
      const desRoll = dToTd < 160 ? 0 : THREE.MathUtils.clamp(yawErr * 1.4, -22 * DEG_TO_RAD, 22 * DEG_TO_RAD);
      const desPitch = gammaDes + 6.2 * DEG_TO_RAD;

      this.tmpAclsEuler.set(desPitch, desYaw, desRoll, 'YXZ');
      this.tmpAclsQuat.setFromEuler(this.tmpAclsEuler);
      this.quaternion.slerp(this.tmpAclsQuat, 1 - Math.exp(-dt * 3.8));
      this.quaternion.normalize();

      // Autothrottle targeting ~136 kts (70 m/s) on-speed approach
      const targetSpd = 70.0;
      const spdErr = targetSpd - speed;
      this.throttle = THREE.MathUtils.clamp(0.42 + spdErr * 0.028, 0.16, 0.78);
      this.airbrake = speed > 82;
      this.angVelPitch *= 0.85;
      this.angVelRoll *= 0.85;
      this.angVelYaw *= 0.85;
    } else {
      // Natural stall check (high-AoA F/A-18E nose-pointing allows up to ~31° before warning)
      const stallSpeedKts = this.flapsDown ? 102 : 114;
      const isStalling = speedKts < stallSpeedKts || aoaDegRaw > 31.0;
      this.stallWarning = isStalling;

      let cmdPitch = this.smoothPitchInput;
      let cmdRoll = this.smoothRollInput;
      let cmdYaw = this.smoothYawInput;
      let usingInstructor = false;

      // Critically-damped Hybrid Mouse-Aim F/A-18E Fly-by-Wire Instructor
      if (this.mouseAimActive && !this.mouseAimOverride && !this.tgpModeActive && speed > 38) {
        usingInstructor = true;
        const localFwd = THREE.MathUtils.clamp(this.mouseAimDirWorld.dot(this.tmpFwd), -1, 1);
        const localRight = this.mouseAimDirWorld.dot(this.tmpRight);
        const localUp = this.mouseAimDirWorld.dot(this.tmpUp);
        const errDeg = Math.acos(localFwd) * RAD_TO_DEG;

        const horizRight = this.tmpVecB.crossVectors(this.tmpFwd, WORLD_UP);
        let curRollRad = 0;
        let worldLatErr = localRight;
        let worldVertErr = localUp;
        if (horizRight.lengthSq() > 1e-4 && Math.abs(this.tmpFwd.y) < 0.94) {
          horizRight.normalize();
          const horizUp = this.tmpVecC.crossVectors(horizRight, this.tmpFwd).normalize();
          curRollRad = Math.atan2(-this.tmpRight.dot(horizUp), this.tmpRight.dot(horizRight));
          worldLatErr = this.mouseAimDirWorld.dot(horizRight);
          worldVertErr = this.mouseAimDirWorld.dot(horizUp);
        }

        const turnBlend = THREE.MathUtils.smoothstep(errDeg, 7.0, 14.0);
        // Fine aim (<8°): wings gently level; Turn (>12°): bank smoothly into the lift vector
        const fineBank = THREE.MathUtils.clamp(worldLatErr * 1.8, -0.32, 0.32);
        const maxTurnBank = worldVertErr < -0.18 ? 115 * DEG_TO_RAD : 84 * DEG_TO_RAD;
        const turnBank = THREE.MathUtils.clamp(
          Math.atan2(worldLatErr, Math.max(0.18, worldVertErr + 0.28)),
          -maxTurnBank,
          maxTurnBank
        );
        const desiredBank = THREE.MathUtils.lerp(fineBank, turnBank, turnBlend);

        let rollErr = desiredBank - curRollRad;
        while (rollErr > Math.PI) rollErr -= Math.PI * 2;
        while (rollErr < -Math.PI) rollErr += Math.PI * 2;

        cmdRoll = THREE.MathUtils.clamp(rollErr * 2.15 - this.angVelRoll * 0.36, -1, 1);

        const pitchErrRad = Math.atan2(localUp, Math.max(0.15, localFwd));
        const rollAlign = THREE.MathUtils.lerp(
          1.0,
          THREE.MathUtils.clamp(Math.cos(rollErr * 0.65), 0.28, 1.0),
          turnBlend
        );
        cmdPitch = THREE.MathUtils.clamp(
          pitchErrRad * 3.1 * rollAlign - this.angVelPitch * 0.34,
          -1,
          1
        );

        const yawErrRad = Math.atan2(localRight, Math.max(0.25, localFwd));
        cmdYaw = THREE.MathUtils.clamp(
          yawErrRad * (1.85 - 1.15 * turnBlend) - this.angVelYaw * 0.28,
          -0.85,
          0.85
        );
      }

      // Crisp F/A-18E DFCS target angular rates (plus ~2.5°/s roll torque on Hit 1)
      const damageRoll = this.engineFire ? DAMAGED_ROLL_TORQUE_RAD : 0;
      const targetPitchRate = cmdPitch * 1.24 * authority * highSpeedDamp;
      const targetRollRate = cmdRoll * 2.55 * authority * aoaRollDamp + damageRoll;
      const targetYawRate = cmdYaw * 0.66 * authority;

      // Authentic 22-ton rotational inertia (crisp initial bite, weighty mass settle)
      this.angVelPitch += (targetPitchRate - this.angVelPitch) * (1 - Math.exp(-dt * 5.6));
      this.angVelRoll += (targetRollRate - this.angVelRoll) * (1 - Math.exp(-dt * 7.2));
      this.angVelYaw += (targetYawRate - this.angVelYaw) * (1 - Math.exp(-dt * 4.6));

      let autoPitchRate = 0;
      let autoRollRate = 0;
      const manualStick =
        Math.abs(this.smoothPitchInput) >= 0.05 || Math.abs(this.smoothRollInput) >= 0.05;

      if (this.tgpModeActive && !this.onDeck && !manualStick && speed > 55 && !isStalling) {
        this.attitudeHoldEngaged = true;
        const pitchRad = Math.asin(THREE.MathUtils.clamp(this.tmpFwd.y, -1, 1));
        const horizRight = this.tmpVecB.crossVectors(this.tmpFwd, WORLD_UP);
        let rollRad = 0;
        if (horizRight.lengthSq() > 1e-5) {
          horizRight.normalize();
          const horizUp = this.tmpVecC.crossVectors(horizRight, this.tmpFwd).normalize();
          rollRad = Math.atan2(-this.tmpRight.dot(horizUp), this.tmpRight.dot(horizRight));
        }
        autoRollRate = THREE.MathUtils.clamp(-rollRad * 1.85, -0.78, 0.78);
        autoPitchRate = THREE.MathUtils.clamp(-pitchRad * 1.65, -0.45, 0.45);
      } else {
        this.attitudeHoldEngaged = false;
        if (isStalling && speedKts < stallSpeedKts - 6) {
          // Gentle aerodynamic nose-drop recovery toward airflow (no glitch spin flips)
          autoPitchRate -= 0.34 * THREE.MathUtils.clamp((stallSpeedKts - speedKts) / 40, 0, 1);
        } else if (!usingInstructor && Math.abs(this.smoothPitchInput) < 0.05 && speed > 45) {
          // Real F/A-18E 1G FBW Auto-Trim: holds smooth 1G level flight hands-off
          const bankCos = THREE.MathUtils.clamp(this.tmpUp.y, 0.2, 1.0);
          const clReq = (MASS_KG * GRAVITY * bankCos) / Math.max(qDyn * WING_AREA_M2, 24000);
          const targetAoARad = THREE.MathUtils.clamp(
            (clReq - (0.14 + (this.flapsDown ? 0.36 : 0.0))) / 4.7,
            -0.03,
            0.22
          );
          autoPitchRate += THREE.MathUtils.clamp(
            (targetAoARad - aoaRad) * 1.55 - this.angVelPitch * 0.25,
            -0.38,
            0.38
          );
        }
      }

      // Weathercock yaw alignment damps sideslip automatically
      const sideslipRate = speed > 15 ? THREE.MathUtils.clamp((vSide / speed) * 1.7, -0.52, 0.52) : 0;

      // Apply local rotations (quaternion-based — zero gimbal lock!)
      this.tmpQuat.setFromAxisAngle(LOCAL_RIGHT, (this.angVelPitch + autoPitchRate) * dt);
      this.quaternion.multiply(this.tmpQuat);

      this.tmpQuat.setFromAxisAngle(LOCAL_FWD, (this.angVelRoll + autoRollRate) * dt);
      this.quaternion.multiply(this.tmpQuat);

      this.tmpQuat.setFromAxisAngle(LOCAL_UP, (-this.angVelYaw - sideslipRate) * dt);
      this.quaternion.multiply(this.tmpQuat);

      this.quaternion.normalize();
    }

    // Recompute basis after rotation
    this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion).normalize();
    this.tmpUp.copy(LOCAL_UP).applyQuaternion(this.quaternion).normalize();
    this.tmpRight.copy(LOCAL_RIGHT).applyQuaternion(this.quaternion).normalize();

    // Twin F414-GE-400 Spooled Thrust (dry spool lag + punchy AB ignition surge)
    const dryFrac = THREE.MathUtils.clamp(this.spooledDry / 0.84, 0, 1);
    let thrustN =
      THREE.MathUtils.lerp(THRUST_IDLE_N, THRUST_MIL_N, dryFrac) +
      this.spooledAb * (THRUST_AB_N - THRUST_MIL_N);
    if (this.abIgnitionKick > 0.01) {
      thrustN *= 1.0 + this.abIgnitionKick * 0.08;
    }
    // High-altitude air-breathing thrust lapse
    thrustN *= Math.pow(airDensity / 1.225, 0.65);
    // Single-engine limping on Hit 1 (right engine fire caps effective thrust to 74%)
    if (this.engineFire) {
      thrustN *= DAMAGED_THRUST_FACTOR;
    }

    // F/A-18E High-AoA Lift Curve with trademark LEX-vortex plateau up to 32°–38° AoA
    const cl0 = 0.14 + (this.flapsDown ? 0.36 : 0.0);
    const clMax = this.flapsDown ? 2.05 : 1.65;
    const lexKneeRad = 24.0 * DEG_TO_RAD;
    const absAoa = Math.abs(aoaRad);
    const signAoa = aoaRad >= 0 ? 1 : -1;
    let cl: number;
    if (absAoa <= lexKneeRad) {
      cl = cl0 + 4.7 * aoaRad;
    } else {
      const peakCl = cl0 + signAoa * 4.7 * lexKneeRad;
      const excessDeg = (absAoa - lexKneeRad) * RAD_TO_DEG;
      // Smooth vortex plateau holding 78%–95% lift through 38° AoA, gradual mush beyond
      const plateau =
        excessDeg <= 14.0
          ? 1.0 - (excessDeg / 14.0) * 0.14
          : Math.max(0.36, 0.86 - ((excessDeg - 14.0) / 18.0) * 0.44);
      cl = peakCl * plateau;
    }
    cl = THREE.MathUtils.clamp(cl, -1.15, clMax);

    // Lift direction perpendicular to velocity in the aircraft's vertical lift plane
    const liftMag = qDyn * WING_AREA_M2 * cl;
    if (speed > 2.0) {
      this.tmpVecB.copy(this.velocity).divideScalar(speed); // velDir
      this.tmpVecC.crossVectors(this.tmpRight, this.tmpVecB);
      if (this.tmpVecC.lengthSq() > 1e-6) {
        this.tmpVecC.normalize();
      } else {
        this.tmpVecC.copy(this.tmpUp);
      }
    } else {
      this.tmpVecB.copy(this.tmpFwd);
      this.tmpVecC.copy(this.tmpUp);
    }

    // Parasitic + Induced + High-AoA Vortex Separation + Transonic Wave Drag
    const speedOfSound = Math.max(295, 340.29 - 0.004 * altitudeM);
    const curMach = speed / speedOfSound;
    const transonicWaveDrag =
      curMach > 0.88 ? 0.022 * Math.exp(-Math.pow((curMach - 1.01) / 0.13, 2)) : 0;
    const supersonicWaveDrag =
      curMach > 1.0 ? 0.011 * Math.min(1.0, (curMach - 1.0) / 0.18) : 0;
    const cd0 =
      0.0185 +
      0.032 * this.gearProgress +
      (this.flapsDown ? 0.045 : 0) +
      (this.airbrake ? 0.095 : 0) +
      transonicWaveDrag +
      supersonicWaveDrag;
    const cdi = (cl * cl) / (Math.PI * ASPECT_RATIO * OSWALD_E);
    const excessAoaRad = Math.max(0, absAoa - 14.0 * DEG_TO_RAD);
    const cdVortex = excessAoaRad > 0 ? 0.38 * Math.pow(Math.sin(excessAoaRad), 1.65) : 0;
    const dragMag = qDyn * WING_AREA_M2 * (cd0 + cdi + cdVortex);

    // Side-force keel damping (prevents sideways skidding)
    const sideForceMag = -0.5 * airDensity * speed * WING_AREA_M2 * 0.95 * vSide;

    // Sum total forces
    const force = this.tmpVecA;
    force.set(0, -MASS_KG * GRAVITY, 0); // Gravity
    force.addScaledVector(this.tmpFwd, thrustN); // Thrust
    force.addScaledVector(this.tmpVecC, liftMag); // Lift
    force.addScaledVector(this.tmpVecB, -dragMag); // Drag
    force.addScaledVector(this.tmpRight, sideForceMag); // Keel side force

    // Wheel friction & braking while rolling on deck
    if (this.onDeck) {
      const brakingDecel = this.airbrake || this.throttle < 0.06 ? 11.5 : 2.2;
      if (speed > 0.2) {
        force.addScaledVector(this.tmpVecB, -MASS_KG * brakingDecel);
      }
    }

    // Compute realistic normal G-load (aero forces projected onto aircraft Up)
    const aeroUpForce =
      liftMag * this.tmpVecC.dot(this.tmpUp) +
      thrustN * this.tmpFwd.dot(this.tmpUp) -
      dragMag * this.tmpVecB.dot(this.tmpUp);
    const rawG = this.onDeck ? 1.0 : aeroUpForce / (MASS_KG * GRAVITY);
    this.gLoad += (THREE.MathUtils.clamp(rawG, -3.5, 9.0) - this.gLoad) * Math.min(1, dt * 8);

    // High-AoA / High-G aerodynamic buffeting, LEX/wingtip vapor condensation & G-tunnel vignette
    if (this.onDeck) {
      this.buffetIntensity *= Math.exp(-dt * 8);
      this.vaporIntensity *= Math.exp(-dt * 8);
      this.highGDuration = 0;
      this.gTunnelFactor *= Math.exp(-dt * 6);
    } else {
      const aoaBuffet = THREE.MathUtils.smoothstep(Math.abs(this.aoaDeg), 16.5, 32.0);
      const gBuffet = THREE.MathUtils.smoothstep(Math.abs(this.gLoad), 5.3, 8.2);
      const speedBuffetScale = THREE.MathUtils.smoothstep(speedKts, 95, 220);
      const targetBuffet = Math.max(aoaBuffet, gBuffet) * speedBuffetScale;
      this.buffetIntensity += (targetBuffet - this.buffetIntensity) * Math.min(1, dt * 10);

      const aoaVapor = THREE.MathUtils.smoothstep(this.aoaDeg, 14.0, 26.0);
      const gVapor = THREE.MathUtils.smoothstep(this.gLoad, 4.5, 7.6);
      const speedVaporScale = THREE.MathUtils.smoothstep(speedKts, 120, 260);
      const targetVapor = Math.max(aoaVapor, gVapor) * speedVaporScale;
      this.vaporIntensity += (targetVapor - this.vaporIntensity) * Math.min(1, dt * 6.5);

      if (this.gLoad > 6.5) {
        this.highGDuration += dt;
        if (this.highGDuration > 1.5) {
          const ramp = THREE.MathUtils.clamp((this.highGDuration - 1.5) / 2.2, 0, 1);
          const gExcess = THREE.MathUtils.clamp((this.gLoad - 6.2) / 2.3, 0.35, 1.0);
          const targetTunnel = ramp * gExcess * 0.85;
          this.gTunnelFactor += (targetTunnel - this.gTunnelFactor) * Math.min(1, dt * 3.5);
        }
      } else {
        this.highGDuration = Math.max(0, this.highGDuration - dt * 2.5);
        if (this.gLoad <= 6.2) {
          this.gTunnelFactor += (0 - this.gTunnelFactor) * Math.min(1, dt * 4.5);
        }
      }
    }

    // Semi-implicit Euler integration
    this.velocity.addScaledVector(force, dt / MASS_KG);

    // Realistic top-speed ceiling (~Mach 1.35 clean at sea level, ~Mach 1.72 at high altitude)
    const maxSpeedMps = speedOfSound * (1.35 + Math.min(0.37, altitudeM / 15000));
    if (this.velocity.lengthSq() > maxSpeedMps * maxSpeedMps) {
      this.velocity.setLength(maxSpeedMps);
    }

    // Gentle ACLS glidepath velocity tracking so Wire #3 touchdown is crisp & safe (~4.2 m/s sink)
    if (aclsActiveThisStep && !this.onDeck) {
      const carrotLen = this.tmpAclsToCarrot.length();
      if (carrotLen > 1e-3) {
        const targetSpd = 70.0;
        this.tmpVecC.copy(this.tmpAclsToCarrot).divideScalar(carrotLen).multiplyScalar(targetSpd);
        const blend = 1 - Math.exp(-dt * 2.6);
        this.velocity.lerp(this.tmpVecC, blend);
        if (this.velocity.y < -6.2) {
          this.velocity.y = -6.2;
        }
      }
    }

    this.position.addScaledVector(this.velocity, dt);

    // Subtle cockpit head inertia (AB surge pushback, bank sway, vertical G sink, roll lag)
    const abPushZ =
      (this.spooledAb > 0.05 ? 0.032 * this.spooledAb : 0.0) +
      this.abIgnitionKick * 0.036 -
      (this.airbrake && !this.onDeck ? 0.018 : 0.0);
    this.cameraGOffset += (abPushZ - this.cameraGOffset) * Math.min(1, dt * 5.2);
    const targetHeadX = THREE.MathUtils.clamp(-this.angVelRoll * 0.018, -0.028, 0.028);
    const targetHeadY = this.onDeck
      ? 0
      : THREE.MathUtils.clamp(-(this.gLoad - 1.0) * 0.0042, -0.026, 0.012);
    const targetHeadRoll = THREE.MathUtils.clamp(this.angVelRoll * 0.015, -0.032, 0.032);
    this.cameraHeadOffsetX += (targetHeadX - this.cameraHeadOffsetX) * Math.min(1, dt * 7.0);
    this.cameraHeadOffsetY += (targetHeadY - this.cameraHeadOffsetY) * Math.min(1, dt * 6.0);
    this.cameraHeadRollRad += (targetHeadRoll - this.cameraHeadRollRad) * Math.min(1, dt * 6.5);

    // Camera feedback: AB rumble + stall buffet + high-AoA buffet + transonic Mach buffet + engine fire vib
    const abShake = this.spooledAb > 0.1 ? 0.22 * this.spooledAb : 0.0;
    const stallShake = this.stallWarning && !this.onDeck ? 0.65 : 0.0;
    const aoaBuffetShake = !this.onDeck ? this.buffetIntensity * 0.52 * this.gEffectsScale : 0.0;
    const deckRollShake = this.onDeck && speed > 5 ? 0.28 : 0.0;
    const transonicBuffet =
      !this.onDeck && curMach > 0.96 && curMach < 1.04
        ? Math.exp(-Math.pow((curMach - 1.0) / 0.022, 2)) * 0.46
        : 0.0;
    const damageVib = this.engineFire ? 0.24 : 0.0;
    const targetShake = Math.max(
      abShake,
      stallShake,
      aoaBuffetShake,
      deckRollShake,
      transonicBuffet,
      damageVib,
      this.externalShake
    );
    if (this.externalShake > this.cameraShakeIntensity) {
      this.cameraShakeIntensity = this.externalShake;
    } else {
      this.cameraShakeIntensity += (targetShake - this.cameraShakeIntensity) * Math.min(1, dt * 8);
    }

    // --- Carrier Deck Collision, Arresting Wires & Ocean Splashdown ---
    this.checkCarrierAndOceanCollision(dt, carrierMatrix, deckY);
  }

  private checkCarrierAndOceanCollision(
    dt: number,
    carrierMatrix: THREE.Matrix4,
    deckY: number
  ): void {
    // Transform aircraft position into carrier-local coordinates
    const localPos = this.tmpVecA.copy(this.position).applyMatrix4(this.tmpInvMat4);
    const overDeck = this.carrier.isPointOnDeck(localPos.x, localPos.z);

    // Island superstructure collision
    if (this.carrier.isInsideIsland(localPos.x, localPos.y, localPos.z)) {
      this.triggerCrash('ISLAND');
      return;
    }

    if (overDeck && localPos.y <= deckY + 0.32 && localPos.y >= deckY - 5.2) {
      const sinkRate = -this.velocity.y;
      if (!this.onDeck) {
        // Evaluate carrier touchdown safety envelope (require gear locked down >= 85%)
        const safeAttitude =
          Math.abs(this.rollDeg) < 26 && this.pitchDeg > -8 && this.pitchDeg < 25;
        if (this.gearProgress < 0.85 || !safeAttitude || sinkRate > 15.0) {
          this.triggerCrash('DECK');
          return;
        }
        this.onDeck = true;
        this.stallWarning = false;
        this.prevAngledHookZ = null;
      }

      // Snap tires flush onto the carrier deck surface (following carrier heave/pitch/roll!)
      localPos.y = deckY;
      this.position.copy(localPos).applyMatrix4(carrierMatrix);
      if (this.velocity.y < 0) {
        this.velocity.y = 0;
      }

      // Level wings & pitch gently to carrier deck plane while rolling on deck
      this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion);
      this.tmpFwd.y = 0;
      if (this.tmpFwd.lengthSq() > 1e-5) {
        this.tmpFwd.normalize();
        const headingYaw = Math.atan2(-this.tmpFwd.x, -this.tmpFwd.z);
        this.tmpQuat.setFromRotationMatrix(carrierMatrix);
        this.tmpQuat2.setFromAxisAngle(LOCAL_UP, headingYaw);
        this.tmpQuat.multiply(this.tmpQuat2);
        this.quaternion.slerp(this.tmpQuat, Math.min(1, dt * 10));
      }

      // Arresting Wire Catch Check on the angled landing strip
      if (this.hookDown && this.velocity.length() > 10.0) {
        const caughtWire = this.checkArrestingWireCatch(localPos);
        if (caughtWire !== null) {
          this.enterTrappedState(caughtWire, localPos);
          return;
        }
      }
      return;
    }

    // Left the carrier deck while rolling (bolter / takeoff off angled deck!)
    if (this.onDeck && (!overDeck || localPos.y > deckY + 0.5)) {
      this.onDeck = false;
      this.prevAngledHookZ = null;
      if (this.hookDown && this.velocity.length() > 38) {
        this.bolterTimer = 3.0;
        this.aclsEngaged = false;
        this.callbacks.onBolter?.();
      }
    }

    // Ocean impact check
    if (this.position.y <= 0.75) {
      this.position.y = 0.75;
      this.triggerCrash('OCEAN');
    }
  }

  /**
   * Projects the aircraft's tailhook into the CVN-76 angled landing strip frame
   * (centered at (-14.5, 66), canted +9.1° port) and detects snagging wires 1–4.
   */
  private checkArrestingWireCatch(carrierLocalPos: THREE.Vector3): number | null {
    // Tailhook tip trails ~6.2m behind CG along aircraft +Z
    this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion);
    const hookLocalX = carrierLocalPos.x - this.tmpFwd.x * 6.2;
    const hookLocalZ = carrierLocalPos.z - this.tmpFwd.z * 6.2;

    const dx = hookLocalX - ANGLED_DECK_ORIGIN_X;
    const dz = hookLocalZ - ANGLED_DECK_ORIGIN_Z;
    const cosA = Math.cos(ANGLED_DECK_YAW_RAD);
    const sinA = Math.sin(ANGLED_DECK_YAW_RAD);

    // Inverse of carrier angledGroup rotation.y(+ANGLED_DECK_YAW_RAD)
    const angledX = dx * cosA - dz * sinA;
    const angledZ = dx * sinA + dz * cosA;

    const prevZ = this.prevAngledHookZ;
    this.prevAngledHookZ = angledZ;

    // Must be inside the 28.5m wire span across the angled landing runway
    if (Math.abs(angledX) > 15.2) return null;

    // Check crossing or direct touchdown on Wire 1 (50), Wire 2 (38), Wire 3 (26), Wire 4 (14)
    for (let i = 0; i < ARRESTING_WIRE_LOCAL_Z.length; i++) {
      const wz = ARRESTING_WIRE_LOCAL_Z[i];
      const crossed =
        prevZ !== null && ((prevZ >= wz && angledZ <= wz) || (prevZ <= wz && angledZ >= wz));
      const directHit = Math.abs(angledZ - wz) <= 5.5;
      if (crossed || directHit) {
        return i + 1;
      }
    }
    return null;
  }

  private enterTrappedState(wireNumber: number, carrierLocalPos: THREE.Vector3): void {
    this.phase = 'TRAPPED';
    this.trappedWire = wireNumber;
    this.trapSpeedMps = Math.max(this.velocity.length(), 48);
    this.trapLocalPos.copy(carrierLocalPos);
    this.trapLocalPos.y = this.carrier.getDeckHeight();
    this.trapElapsed = 0;
    this.onDeck = true;
    this.stallWarning = false;
    this.aclsEngaged = false;
    this.throttle = 0.0;
    this.hitInvulnTimer = 0;
    this.gunHitGraceTimer = 0;
    this.fuelPct = Math.max(this.fuelPct, 86.0);

    // Store carrier-local yaw along the jet's landing track
    this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion);
    this.trapLocalYaw = Math.atan2(-this.tmpFwd.x, -this.tmpFwd.z);

    this.callbacks.onWireTrap?.(wireNumber);
  }

  private stepTrapped(dt: number, carrierMatrix: THREE.Matrix4): void {
    this.trapElapsed += dt;
    const deckY = this.carrier.getDeckHeight();

    // Realistic high-G arresting wire cable runout (~2.1s to full dead stop)
    const decelRate = 34.0; // ~3.5G arrest deceleration
    if (this.trapSpeedMps > 0.05) {
      const prevSpeed = this.trapSpeedMps;
      this.trapSpeedMps = Math.max(0, this.trapSpeedMps - decelRate * dt);
      const stepDist = ((prevSpeed + this.trapSpeedMps) * 0.5) * dt;
      const fwdX = -Math.sin(this.trapLocalYaw);
      const fwdZ = -Math.cos(this.trapLocalYaw);
      this.trapLocalPos.x += fwdX * stepDist;
      this.trapLocalPos.z += fwdZ * stepDist;

      // Keep safely within angled deck polygon during runout
      this.trapLocalPos.z = Math.max(this.trapLocalPos.z, -38);
      this.gLoad = 1.0 + (decelRate / GRAVITY) * 0.6;
      this.cameraGOffset = -0.09; // Forward harness tug during wire arrest!
      this.cameraShakeIntensity = 0.55;
    } else {
      // Gentle elastic cable settle after full stop
      this.trapSpeedMps = 0;
      this.gLoad = 1.0;
      this.cameraGOffset += (0 - this.cameraGOffset) * Math.min(1, dt * 6);
      this.cameraShakeIntensity += (0 - this.cameraShakeIntensity) * Math.min(1, dt * 8);
    }

    this.trapLocalPos.y = deckY;
    this.position.copy(this.trapLocalPos).applyMatrix4(carrierMatrix);

    this.quaternion.setFromRotationMatrix(carrierMatrix);
    this.tmpQuat.setFromAxisAngle(LOCAL_UP, this.trapLocalYaw);
    this.quaternion.multiply(this.tmpQuat);

    this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion).normalize();
    this.velocity.copy(this.tmpFwd).multiplyScalar(this.trapSpeedMps);

    // Dynamic carrier deck rearm & repair countdown
    if (this.deckServiceActive) {
      this.deckServiceTimer = Math.max(0, this.deckServiceTimer - dt);
      if (this.deckServiceTimer <= 0) {
        this.deckServiceActive = false;
        this.playerHealth = MAX_PLAYER_HEALTH;
        this.engineFire = false;
        this.fuelPct = 86.0;
        this.repairBannerTimer = 4.0;
        this.callbacks.onDeckServiceComplete?.();
      }
    }
  }

  private triggerCrash(reason: DestructionReason): void {
    if (this.phase === 'CRASHED') return;
    this.enterDestroyedState(reason);
    this.callbacks.onCrash?.(reason);
  }

  private stepCrashed(dt: number): void {
    this.velocity.multiplyScalar(Math.exp(-dt * 4.0));
    this.cameraShakeIntensity *= Math.exp(-dt * 4.5);
    this.cameraGOffset *= Math.exp(-dt * 5.0);
    this.gLoad = 1.0;
  }

  private computeTelemetry(carrierMatrix: THREE.Matrix4): void {
    const deckY = this.carrier.getDeckHeight();
    this.tmpFwd.copy(LOCAL_FWD).applyQuaternion(this.quaternion).normalize();
    this.tmpUp.copy(LOCAL_UP).applyQuaternion(this.quaternion).normalize();
    this.tmpRight.copy(LOCAL_RIGHT).applyQuaternion(this.quaternion).normalize();

    const speedMps = this.velocity.length();
    this.airspeedKts = speedMps * MPS_TO_KTS;
    const speedOfSound = Math.max(295, 340.29 - 0.004 * Math.max(0, this.position.y));
    this.prevMach = this.mach;
    this.mach = speedMps / speedOfSound;

    // Rising-edge Mach 1 break event (with 2.0s hysteresis cooldown)
    if (
      this.phase === 'AIRBORNE' &&
      this.prevMach < 1.0 &&
      this.mach >= 1.0 &&
      this.machBreakCooldown <= 0
    ) {
      this.justBrokeMach1 = true;
      this.machBreakCooldown = 2.0;
    } else {
      this.justBrokeMach1 = false;
    }

    // Smooth Prandtl-Glauert transonic condensation factor peaking sharply at Mach 0.98–1.01
    if (this.phase === 'AIRBORNE' && this.mach > 0.935 && this.mach < 1.068) {
      if (this.mach <= 0.995) {
        const t = (this.mach - 0.935) / 0.06;
        this.transonicFactor = t * t * (3 - 2 * t);
      } else {
        const t = (1.068 - this.mach) / 0.073;
        this.transonicFactor = t * t * (3 - 2 * t);
      }
    } else {
      this.transonicFactor = 0;
    }

    this.altitudeFt = Math.max(0, this.position.y * M_TO_FT);
    this.verticalSpeedFpm = this.velocity.y * MPS_TO_FPM;

    // Deck clearance & radar altitude
    const localPos = this.tmpVecA.copy(this.position).applyMatrix4(this.tmpInvMat4);
    const overDeck = this.carrier.isPointOnDeck(localPos.x, localPos.z);
    this.deckClearanceM = overDeck ? localPos.y - deckY : 999;
    const aglMeters = overDeck ? Math.max(0, localPos.y - deckY) : Math.max(0, this.position.y);
    this.radarAltFt = aglMeters * M_TO_FT;

    // Compass heading (000° = -Z bow, 090° = +X starboard, 180° = +Z stern, 270° = -X port)
    this.headingDeg = (((Math.atan2(this.tmpFwd.x, -this.tmpFwd.z) * RAD_TO_DEG) % 360) + 360) % 360;

    // Pitch (-90°..+90°)
    this.pitchDeg = Math.asin(THREE.MathUtils.clamp(this.tmpFwd.y, -1, 1)) * RAD_TO_DEG;

    // True bank/roll angle (-180°..+180°, right bank positive)
    const horizRight = this.tmpVecB.crossVectors(this.tmpFwd, WORLD_UP);
    if (horizRight.lengthSq() > 1e-5) {
      horizRight.normalize();
      const horizUp = this.tmpVecC.crossVectors(horizRight, this.tmpFwd).normalize();
      this.rollDeg =
        Math.atan2(-this.tmpRight.dot(horizUp), this.tmpRight.dot(horizRight)) * RAD_TO_DEG;
    }

    // Carrier TACAN range (NM) & true magnetic bearing from player to CVN-76
    const carrierOrigin = this.tmpVecB.set(0, deckY, 0).applyMatrix4(carrierMatrix);
    const toCarrierX = carrierOrigin.x - this.position.x;
    const toCarrierZ = carrierOrigin.z - this.position.z;
    const distMeters = Math.hypot(toCarrierX, toCarrierZ);
    this.carrierDistanceNm = distMeters * M_TO_NM;
    this.carrierBearingDeg =
      (((Math.atan2(toCarrierX, -toCarrierZ) * RAD_TO_DEG) % 360) + 360) % 360;

    // ACLS Mode I approach checklist (<= 4.0 NM from CVN-76)
    this.aclsInRange =
      (this.phase === 'AIRBORNE' && !this.onDeck && this.carrierDistanceNm <= 4.0) ||
      this.aclsEngaged;
    if (this.aclsInRange) {
      const sinA = Math.sin(ANGLED_DECK_YAW_RAD);
      const cosA = Math.cos(ANGLED_DECK_YAW_RAD);
      this.tmpWire3World
        .set(
          ANGLED_DECK_ORIGIN_X + ARRESTING_WIRE_LOCAL_Z[2] * sinA,
          deckY,
          ANGLED_DECK_ORIGIN_Z + ARRESTING_WIRE_LOCAL_Z[2] * cosA
        )
        .applyMatrix4(carrierMatrix);
      const relX = this.position.x - this.tmpWire3World.x;
      const relZ = this.position.z - this.tmpWire3World.z;
      const aftDistM = relX * sinA + relZ * cosA;
      const crossTrackM = relX * cosA - relZ * sinA;
      const aftFromSternM = aftDistM - 75.0;
      const corridorAngleDeg = Math.abs(Math.atan2(crossTrackM, Math.max(aftDistM, 1))) * RAD_TO_DEG;
      const hdgErrDeg = Math.abs((((this.headingDeg - 350.9) + 540) % 360) - 180);

      this.aclsGearHookOk = this.gearDown && this.gearProgress >= 0.95 && this.hookDown;
      this.aclsSpeedOk = this.airspeedKts < 220;
      this.aclsAltOk = this.altitudeFt >= 150 && this.altitudeFt <= 2500;
      this.aclsCorridorOk =
        aftFromSternM >= 0.5 * 1852 &&
        aftFromSternM <= 3.8 * 1852 &&
        corridorAngleDeg <= 38.0 &&
        hdgErrDeg <= 55.0;
      this.aclsReady =
        this.phase === 'AIRBORNE' &&
        !this.onDeck &&
        this.aclsGearHookOk &&
        this.aclsSpeedOk &&
        this.aclsAltOk &&
        this.aclsCorridorOk;
    } else {
      this.aclsGearHookOk = false;
      this.aclsSpeedOk = false;
      this.aclsAltOk = false;
      this.aclsCorridorOk = false;
      this.aclsReady = false;
    }
  }

  private spawnOceanSplash(worldX: number, worldZ: number, catastrophic = false): void {
    if (catastrophic) {
      // Stage 1: Towering central white water-column geyser
      for (let i = 0; i < 55; i++) {
        const angle = Math.random() * Math.PI * 2;
        const radialSpeed = 1.5 + Math.random() * 7.0;
        const upSpeed = 28 + Math.random() * 36;
        this.tmpPuffPos.set(
          worldX + (Math.random() - 0.5) * 6,
          0.6 + Math.random() * 2.5,
          worldZ + (Math.random() - 0.5) * 6
        );
        this.tmpPuffVel.set(
          Math.cos(angle) * radialSpeed,
          upSpeed,
          Math.sin(angle) * radialSpeed
        );
        this.spawnPuff(
          this.splashPool,
          this.tmpPuffPos,
          this.tmpPuffVel,
          5.0 + Math.random() * 3.0,
          20 + Math.random() * 10,
          2.0 + Math.random() * 1.4
        );
      }

      // Stage 2: Wide foaming radial crown spray
      for (let i = 0; i < 95; i++) {
        const angle = Math.random() * Math.PI * 2;
        const radialSpeed = 10 + Math.random() * 32;
        const upSpeed = 10 + Math.random() * 18;
        this.tmpPuffPos.set(
          worldX + (Math.random() - 0.5) * 10,
          0.6 + Math.random() * 1.5,
          worldZ + (Math.random() - 0.5) * 10
        );
        this.tmpPuffVel.set(
          Math.cos(angle) * radialSpeed,
          upSpeed,
          Math.sin(angle) * radialSpeed
        );
        this.spawnPuff(
          this.splashPool,
          this.tmpPuffPos,
          this.tmpPuffVel,
          4.0 + Math.random() * 3.0,
          16 + Math.random() * 10,
          1.7 + Math.random() * 1.2
        );
      }
      return;
    }

    for (let i = 0; i < 95; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radialSpeed = 5 + Math.random() * 28;
      const upSpeed = 12 + Math.random() * 34;
      this.tmpPuffPos.set(
        worldX + (Math.random() - 0.5) * 8,
        0.6 + Math.random() * 1.5,
        worldZ + (Math.random() - 0.5) * 8
      );
      this.tmpPuffVel.set(
        Math.cos(angle) * radialSpeed,
        upSpeed,
        Math.sin(angle) * radialSpeed
      );
      this.spawnPuff(
        this.splashPool,
        this.tmpPuffPos,
        this.tmpPuffVel,
        3.5 + Math.random() * 3.0,
        16 + Math.random() * 14,
        1.6 + Math.random() * 1.6
      );
    }
  }

  private spawnPuff(
    pool: PuffParticle[],
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    sizeStart: number,
    sizeEnd: number,
    life: number
  ): void {
    // Pick first inactive particle or oldest active particle
    let chosen: PuffParticle | null = null;
    let oldestAge = -1;
    for (const p of pool) {
      if (!p.active) {
        chosen = p;
        break;
      }
      if (p.age > oldestAge) {
        oldestAge = p.age;
        chosen = p;
      }
    }
    if (!chosen) return;

    chosen.active = true;
    chosen.age = 0;
    chosen.life = life;
    chosen.pos.copy(pos);
    chosen.vel.copy(vel);
    chosen.sizeStart = sizeStart;
    chosen.sizeEnd = sizeEnd;
  }

  private updateParticlePool(
    dt: number,
    pool: PuffParticle[],
    positions: Float32Array,
    alphas: Float32Array,
    sizes: Float32Array,
    geo: THREE.BufferGeometry,
    applyGravity: boolean
  ): void {
    let dirty = false;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (!p.active) {
        if (alphas[i] !== 0) {
          alphas[i] = 0;
          sizes[i] = 0;
          dirty = true;
        }
        continue;
      }
      dirty = true;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        alphas[i] = 0;
        sizes[i] = 0;
        continue;
      }
      if (applyGravity) {
        p.vel.y -= 18.0 * dt;
      } else {
        // Billowing steam slows gently and drifts upward
        p.vel.multiplyScalar(Math.exp(-dt * 1.2));
        p.vel.y += 0.45 * dt;
      }
      p.pos.addScaledVector(p.vel, dt);
      if (applyGravity && p.pos.y < 0.2) {
        p.pos.y = 0.2;
        p.vel.y = 0;
      }

      const t = p.age / p.life;
      positions[i * 3 + 0] = p.pos.x;
      positions[i * 3 + 1] = p.pos.y;
      positions[i * 3 + 2] = p.pos.z;
      sizes[i] = THREE.MathUtils.lerp(p.sizeStart, p.sizeEnd, Math.sqrt(t));
      alphas[i] = Math.sin(Math.min(1, t * 5.0) * (Math.PI * 0.5)) * (1.0 - t) * (1.0 - t);
    }

    if (dirty) {
      (geo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private clearParticles(
    pool: PuffParticle[],
    alphas: Float32Array,
    geo: THREE.BufferGeometry
  ): void {
    for (let i = 0; i < pool.length; i++) {
      pool[i].active = false;
      alphas[i] = 0;
    }
    (geo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
  }

  private createParticlePoints(
    positions: Float32Array,
    alphas: Float32Array,
    sizes: Float32Array,
    colorHex: number,
    opacity: number
  ): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color(colorHex) },
        uOpacity: { value: opacity },
      },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute float aSize;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (340.0 / max(-mvPos.z, 2.0)), 0.0, 220.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.005) discard;
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float soft = pow(1.0 - d, 1.85);
          gl_FragColor = vec4(uColor, soft * vAlpha * uOpacity);
        }
      `,
    });

    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 15;
    this.effectsGroup.add(pts);
    return geo;
  }

  private bindInput(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('pointerdown', this.handlePointerSync, { passive: true });
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private handleWindowBlur = (): void => {
    this.heldCodeToToken.clear();
  };

  private handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.heldCodeToToken.clear();
    }
  };

  /**
   * Reconciles browser modifier flags (shiftKey / ctrlKey) on every keyboard & pointer event.
   * Prevents stuck Shift/Control keys when browser/OS shortcuts swallow a keyup event.
   */
  private syncModifiers(shiftKey: boolean, ctrlKey: boolean, activeCode?: string): void {
    if (!shiftKey && activeCode !== 'ShiftLeft' && activeCode !== 'ShiftRight') {
      this.heldCodeToToken.delete('ShiftLeft');
      this.heldCodeToToken.delete('ShiftRight');
    }
    if (!ctrlKey && activeCode !== 'ControlLeft' && activeCode !== 'ControlRight') {
      this.heldCodeToToken.delete('ControlLeft');
      this.heldCodeToToken.delete('ControlRight');
    }
  }

  private handlePointerSync = (event: PointerEvent): void => {
    this.syncModifiers(event.shiftKey, event.ctrlKey);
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

    // Reconcile modifier states before updating heldCodeToToken
    this.syncModifiers(event.shiftKey, event.ctrlKey, event.code);

    if (
      event.code === 'Space' ||
      event.code === 'Backspace' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown' ||
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight' ||
      (!event.metaKey &&
        !event.altKey &&
        (event.code === 'Equal' ||
          event.code === 'Minus' ||
          event.code === 'NumpadAdd' ||
          event.code === 'NumpadSubtract'))
    ) {
      event.preventDefault();
    }

    const token = SettingsManager.eventToToken(event);
    if (token) {
      this.heldCodeToToken.set(event.code, token);
    }

    if (event.repeat) return;

    // Allow Shift/Ctrl throttle keys, ignore OS shortcut combos (Cmd/Alt)
    if (event.metaKey || event.altKey) return;

    if (this.settings.matchesEvent('fireWeapon', event)) {
      event.preventDefault();
      this.triggerLaunch();
      return;
    }
    if (this.settings.matchesEvent('throttleIdle', event)) {
      if (!event.ctrlKey || this.settings.matchesEvent('throttleIdle', event)) {
        event.preventDefault();
        this.setThrottlePreset('IDLE');
      }
      return;
    }

    // Don't fire tactical letter hotkeys while Ctrl is held as a modifier unless bound directly
    if (event.ctrlKey && !this.settings.matchesEvent('throttleDown', event)) return;

    if (this.settings.matchesEvent('airbrake', event)) {
      this.toggleAirbrake();
      return;
    }
    if (this.settings.matchesEvent('gear', event)) {
      this.toggleGear();
      return;
    }
    if (this.settings.matchesEvent('flaps', event)) {
      this.toggleFlaps();
      return;
    }
    if (this.settings.matchesEvent('tailhook', event)) {
      this.toggleHook();
      return;
    }

    if (event.ctrlKey) return;
    switch (event.key.toLowerCase()) {
      case 'i':
        if (!this.tgpModeActive) this.toggleInvertPitch();
        break;
      case 'r':
        if (this.callbacks.onRequestRestart) {
          this.callbacks.onRequestRestart();
        } else {
          this.resetToCat1();
        }
        break;
      default:
        break;
    }
  };

  private handleKeyUp = (event: KeyboardEvent): void => {
    this.heldCodeToToken.delete(event.code);
    // Explicitly clear both left/right Shift/Ctrl when browser reports modifier released
    this.syncModifiers(event.shiftKey, event.ctrlKey);
  };
}
