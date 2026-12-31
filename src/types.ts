export type WeatherPreset = 'NOON' | 'GOLDEN' | 'DAWN' | 'STORM' | 'NIGHT' | 'N-STORM';

export type SeaState = 'CALM' | 'MOD' | 'ROUGH';

export type CameraMode = 'COCKPIT' | 'CHASE' | 'ORBIT' | 'TOWER';

export type FlightPhase =
  | 'DECK_READY'
  | 'CAT_LAUNCH'
  | 'AIRBORNE'
  | 'TRAPPED'
  | 'CRASHED';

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
  crashReason: 'WATER' | 'DECK' | null;
  bolterTimer: number;
  carrierDistanceNm: number;
  carrierBearingDeg: number;
  pitchInput: number;
  rollInput: number;
  yawInput: number;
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
}

export const STORAGE_KEYS = {
  FLIP_JET: 'rolling_thunder_flip_jet_v2',
} as const;
