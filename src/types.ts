export type WeatherPreset = 'NOON' | 'GOLDEN' | 'DAWN' | 'STORM';

export type SeaState = 'CALM' | 'MOD' | 'ROUGH';

export type CameraMode = 'CAT1' | 'ORBIT' | 'ISLAND' | 'LOWPASS';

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
}

export const STORAGE_KEYS = {
  FLIP_JET: 'rolling_thunder_flip_jet_v2',
} as const;
