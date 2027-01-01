export type WeatherPreset = 'NOON' | 'GOLDEN' | 'DAWN' | 'STORM' | 'NIGHT' | 'N-CLOUD' | 'N-STORM';

export type SeaState = 'CALM' | 'MOD' | 'ROUGH';

export type CameraMode = 'COCKPIT' | 'CHASE' | 'ORBIT' | 'TOWER' | 'TGP';

export type TgpZoomIndex = 0 | 1 | 2 | 3;
export type TgpFlirMode = 'WHOT' | 'BHOT';
export type TgpTrackMode = 'POINT' | 'FREE_SLEW' | 'AREA' | 'SNOWPLOW';

export interface TgpHudState {
  zoomIndex: TgpZoomIndex;
  zoomLabel: string;
  fovDeg: number;
  flirMode: TgpFlirMode;
  trackMode: TgpTrackMode;
  podHeadingDeg: number;
  podElevDeg: number;
  targetKind: 'NONE' | 'SHIP' | 'BANDIT';
  targetClassLabel: string;
  targetThreatLabel: string;
  targetPriority: 0 | 1 | 2 | 3;
  targetRangeNm: number;
  targetHpPct: number;
  targetCrippled: boolean;
  laserCode: string;
}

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
  attitudeHold: boolean;
  aclsInRange: boolean;
  aclsGearHookOk: boolean;
  aclsSpeedOk: boolean;
  aclsAltOk: boolean;
  aclsCorridorOk: boolean;
  aclsReady: boolean;
  aclsEngaged: boolean;
  deckServiceActive: boolean;
  deckServiceTimer: number;
  deckServiceDuration: number;
}

export type TrainingStartMode = 'CAT1' | 'AIRBORNE';

export interface TrainingConfig {
  startMode: TrainingStartMode;
  gunAmmo: number;        // 0 | 578 (default 578)
  aim9xAmmo: number;      // 0..8 (default 4)
  aim120Ammo: number;     // 0..8 (default 4)
  harpoonAmmo: number;    // 0..6 (default 4)
  mk83Ammo: number;       // 0..12 (default 8)
  zuniAmmo: number;       // 0 | 8 | 16 | 32 (default 16)
  flares: number;         // 48 | 96 | 144 (default 96)
  infiniteAmmo: boolean;  // default false
}

export type WeaponMode = 'GUN' | 'AIM-9X' | 'AIM-120' | 'HARPOON' | 'MK-83' | 'ZUNI';

export type ShipClass = 'DDG' | 'FFG' | 'CARGO';

export type EnemyMissileKind = 'LR_SAM' | 'MR_SAM' | 'BVR_AAM' | 'IR_AAM';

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

export interface RadarShipBlip {
  id: number;
  active: boolean;
  sinking: boolean;
  shipClass: ShipClass;
  code: 'DDG' | 'FFG' | 'CRG';
  name: string;
  priority: 1 | 2 | 3;
  threatTag: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  headingDeg: number;
  hp: number;
  maxHp: number;
  crippled: boolean;
  locked: boolean;
  ciwsFiring: boolean;
  samLocking: boolean;
}

export interface RadarMissileBlip {
  active: boolean;
  friendly: boolean;
  isHarpoon: boolean;
  enemyKind: EnemyMissileKind | null;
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
  harpoonAmmo: number;
  maxHarpoonAmmo: number;
  mk83Ammo: number;
  maxMk83Ammo: number;
  zuniAmmo: number;
  maxZuniAmmo: number;
  flares: number;
  maxFlares: number;
  flareCooldown: number;
  splashCount: number;
  waveNumber: number;
  aliveBandits: number;
  combatEnabled: boolean;
  fleetEnabled: boolean;
  aliveShips: number;
  shipsSunkCount: number;
  fleetRespawnTimer: number;
  infiniteAmmo: boolean;
  waveBannerText: string | null;
  waveBannerTimer: number;
  navalNoticeText: string | null;
  navalNoticeTimer: number;
  navalNoticeKind: 'INFO' | 'INTERCEPT' | 'SUNK' | 'ALERT' | 'SUCCESS';
  ciwsActive: boolean;
  ciwsNearestDistM: number;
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
  lockedShipId: number | null;
  lockedShipClass: ShipClass | null;
  lockedShipCode: 'DDG' | 'FFG' | 'CRG' | null;
  lockedShipName: string | null;
  lockedShipPos: Vec3Like;
  lockedShipDistanceM: number;
  lockedShipDistanceNm: number;
  lockedShipInRange: boolean;
  shipShootCue: boolean;
  lockedShipHpPct: number;
  lockedShipCrippled: boolean;
  lockedShipThreatLabel: string | null;
  lockedShipPriority: 0 | 1 | 2 | 3;
  ccipValid: boolean;
  ccipImpactPos: Vec3Like;
  ccipTimeOfFlight: number;
  ccipRangeM: number;
  zuniCcipValid: boolean;
  zuniCcipImpactPos: Vec3Like;
  zuniCcipTimeOfFlight: number;
  zuniCcipRangeM: number;
  irSeekerActive: boolean;
  irSeekerLocked: boolean;
  irGimbalLimited: boolean;
  irSeekerWorldDir: Vec3Like;
  eegsValid: boolean;
  eegsLeadPos: Vec3Like;
  missileWarning: boolean;
  nearestThreatDistM: number;
  nearestThreatPos: Vec3Like;
  nearestThreatIsSam: boolean;
  nearestThreatKind: EnemyMissileKind | null;
  playerBreakingHard: boolean;
  rwrLockedByEnemy: boolean;
  lockFeedbackText: string | null;
  lockFeedbackTimer: number;
  lockFeedbackKind: 'LOCK' | 'DROP' | 'NONE';
  bandits: readonly RadarBanditBlip[];
  ships: readonly RadarShipBlip[];
  missiles: readonly RadarMissileBlip[];
}

export type WingmanOrder = 'FORM_UP' | 'ENGAGE';

export interface AlliedContactBlip {
  id: 'DDG' | 'VIPER2';
  label: string;
  kind: 'SHIP' | 'AIRCRAFT';
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  headingDeg: number;
  altitudeFt: number;
}

export interface AlliedHudSnapshot {
  ddgActive: boolean;
  ddgEngaging: boolean;
  wingmanActive: boolean;
  wingmanOrder: WingmanOrder;
  wingmanTargetBanditId: number | null;
  radioText: string | null;
  radioTimer: number;
  contacts: readonly AlliedContactBlip[];
}

export type MissionArchetype =
  | 'FLEET_STRIKE'
  | 'CAP_SUPERIORITY'
  | 'COMBINED_ARMS'
  | 'NIGHT_STORM_STRIKE';

export type MissionStatus = 'INACTIVE' | 'ACTIVE' | 'RTB' | 'DEBRIEF';

export type MissionGrade = 'S' | 'A' | 'B' | 'C';

export interface GeneratedMission {
  id: number;
  codeName: string;
  archetype: MissionArchetype;
  archetypeLabel: string;
  briefingText: string;
  weather: WeatherPreset;
  seaState: SeaState;
  convoyBearingDeg: number;
  convoyDistanceKm: number;
  hasFleet: boolean;
  hvtOnly: boolean;
  totalTargetShips: number;
  banditWaves: number;
  wave1Count: number;
  wave2Count: number;
  totalTargetBandits: number;
  recommendedWeapons: string;
}

export interface MissionDebrief {
  codeName: string;
  archetypeLabel: string;
  elapsedSeconds: number;
  shipsDestroyed: number;
  banditsDestroyed: number;
  totalTargetsDestroyed: number;
  damageTakenPct: number;
  trappedWire: number;
  rearmsCount: number;
  grade: MissionGrade;
}

export interface MissionSnapshot {
  status: MissionStatus;
  activeMission: GeneratedMission | null;
  previewMissions: readonly GeneratedMission[];
  selectedArchetype: MissionArchetype;
  elapsedSeconds: number;
  shipsRemaining: number;
  shipsDestroyed: number;
  ddgSunk: boolean;
  cargoSunkCount: number;
  banditsRemaining: number;
  banditsDestroyed: number;
  currentWave: number;
  totalWaves: number;
  objectivesComplete: boolean;
  objectivePrimaryLine: string;
  objectiveDetailLine: string;
  damageTakenPct: number;
  debrief: MissionDebrief | null;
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
    fleetEnabled: boolean;
    aliveShips: number;
    shipsSunkCount: number;
  };
  tgp?: {
    zoomIndex: TgpZoomIndex;
    zoomLabel: string;
    flirMode: TgpFlirMode;
  };
  mission?: MissionSnapshot;
  wingmanOrder?: WingmanOrder;
  menuOpen?: boolean;
  sessionStarted?: boolean;
  trainingConfig?: TrainingConfig;
  sortieElapsedSec?: number;
  fatalThreatKind?: EnemyMissileKind | null;
}

export const STORAGE_KEYS = {
  FLIP_JET: 'rolling_thunder_flip_jet_v2',
} as const;
