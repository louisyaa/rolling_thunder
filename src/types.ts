export type WeatherPreset = 'NOON' | 'GOLDEN' | 'DAWN' | 'STORM' | 'NIGHT' | 'N-STORM';

export type SeaState = 'CALM' | 'MOD' | 'ROUGH';

export type CameraMode = 'COCKPIT' | 'CHASE' | 'ORBIT' | 'TOWER';

export type FlightPhase =
  | 'DECK_READY'
  | 'CAT_LAUNCH'
  | 'AIRBORNE'
  | 'TRAPPED'
  | 'CRASHED';

export type DestructionReason = 'MISSILE' | 'GUNFIRE' | 'OCEAN' | 'DECK' | 'ISLAND' | 'COLLISION';

export interface FlightStateSnapshot {
  phase: FlightPhase;
  airspeedKts: number;
  mach: number;
  machNumber: number;
  transonicFactor: number;
  justBrokeMach1: boolean;
  altitudeFt: number;
  radarAltFt: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  aoaDeg: number;
  gLoad: number;
  verticalSpeedFpm: number;
  throttle: number;
  rpm: number;
  afterburner: boolean;
  fuelPct: number;
  gearDown: boolean;
  gearProgress: number;
  gearTransit: boolean;
  flapsDown: boolean;
  hookDown: boolean;
  airbrake: boolean;
  invertPitch: boolean;
  stallWarning: boolean;
  onDeck: boolean;
  catProgress: number;
  trappedWire: number | null;
  crashReason: DestructionReason | null;
  playerHealth: number;
  maxHealth: number;
  engineFire: boolean;
  repairBannerTimer: number;
  bolterTimer: number;
  carrierDistanceNm: number;
  carrierBearingDeg: number;
  pitchInput: number;
  rollInput: number;
  yawInput: number;
}

export type WeaponMode = 'GUN' | 'AIM-9X' | 'AIM-120';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface RadarBanditBlip {
  id: number;
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  headingDeg: number;
  altitudeFt: number;
  speedMps: number;
  hp: number;
  maxHp: number;
  locked: boolean;
  isFiring: boolean;
}

export interface RadarMissileBlip {
  active: boolean;
  friendly: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface CombatHudSnapshot {
  weaponMode: WeaponMode;
  gunAmmo: number;
  maxGunAmmo: number;
  aim9xAmmo: number;
  maxAim9xAmmo: number;
  aim120Ammo: number;
  maxAim120Ammo: number;
  flares: number;
  maxFlares: number;
  flareCooldown: number;
  splashCount: number;
  waveNumber: number;
  aliveBandits: number;
  combatEnabled: boolean;
  infiniteAmmo: boolean;
  waveBannerText: string | null;
  waveBannerTimer: number;
  playerHp: number;
  maxHp: number;
  engineFire: boolean;
  damageFlashTimer: number;
  vulcanFiring: boolean;
  lockedBanditId: number | null;
  lockedPos: Vec3Like;
  lockedVel: Vec3Like;
  lockedDistanceM: number;
  lockedDistanceNm: number;
  lockedClosureKts: number;
  lockedOffBoresightDeg: number;
  lockedInRange: boolean;
  shootCue: boolean;
  irSeekerActive: boolean;
  irSeekerLocked: boolean;
  irGimbalLimited: boolean;
  irSeekerWorldDir: Vec3Like;
  eegsValid: boolean;
  eegsLeadPos: Vec3Like;
  missileWarning: boolean;
  nearestThreatDistM: number;
  nearestThreatPos: Vec3Like;
  rwrLockedByEnemy: boolean;
  bandits: readonly RadarBanditBlip[];
  missiles: readonly RadarMissileBlip[];
}

export type DropInAssetKey =
  | 'CVN-76 STUDIO'
  | 'fa18.glb'
  | 'crew.glb'
  | 'rain_loop.mp3'
  | 'thunder.mp3';

export type AssetStatus = 'CHECKING' | 'LOADED' | 'FALLBACK';

export type DropInAssetStatusMap = Record<DropInAssetKey, AssetStatus>;

export type DropInAssetErrorMap = Partial<Record<DropInAssetKey, string>>;

export interface AudioStateSnapshot {
  muted: boolean;
  unlocked: boolean;
  active: boolean;
  rainSource: AssetStatus;
  thunderSource: AssetStatus;
}

export interface TelemetrySnapshot {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  weather: WeatherPreset;
  seaState: SeaState;
  cameraMode: CameraMode;
  deckHeight: number;
  jetFlipped: boolean;
  assets: DropInAssetStatusMap;
  assetErrors: DropInAssetErrorMap;
  audio: AudioStateSnapshot;
  flight: FlightStateSnapshot;
  combat?: {
    weaponMode: WeaponMode;
    splashCount: number;
    waveNumber: number;
    aliveBandits: number;
    combatEnabled: boolean;
  };
}

export const STORAGE_KEYS = {
  FLIP_JET: 'rolling_thunder_flip_jet_v2',
} as const;
