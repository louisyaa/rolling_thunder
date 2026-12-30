export type WeatherPreset = 'NOON' | 'GOLDEN' | 'DAWN' | 'STORM';

export type SeaState = 'CALM' | 'MOD' | 'ROUGH';

export type CameraMode = 'CAT1' | 'ORBIT' | 'ISLAND' | 'LOWPASS';

export type DropInAssetKey =
  | 'fa18.glb'
  | 'carrier.glb'
  | 'crew.glb'
  | 'rain_loop.mp3'
  | 'thunder.mp3';

export type AssetStatus = 'CHECKING' | 'LOADED' | 'FALLBACK';

export type DropInAssetStatusMap = Record<DropInAssetKey, AssetStatus>;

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
  carrierFlipped: boolean;
  assets: DropInAssetStatusMap;
  audio: AudioStateSnapshot;
}

export const STORAGE_KEYS = {
  FLIP_JET: 'rolling_thunder_flip_jet',
  FLIP_CARRIER: 'rolling_thunder_flip_carrier',
} as const;
