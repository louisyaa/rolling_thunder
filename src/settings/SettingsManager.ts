import { STORAGE_KEYS } from '../types';

export type ControlMode = 'MOUSE_AIM' | 'CLASSIC_WASD';
export type GEffectsLevel = 'ON' | 'REDUCED' | 'OFF';
export type UnitSystem = 'MILITARY' | 'METRIC';
export type SmokeQuality = 'FULL' | 'PERFORMANCE';

export type KeyAction =
  | 'fireWeapon'
  | 'cycleWeapon'
  | 'aimLock'
  | 'flares'
  | 'freeLook'
  | 'cycleCamera'
  | 'aclsAutoland'
  | 'gear'
  | 'tailhook'
  | 'flaps'
  | 'airbrake'
  | 'throttleUp'
  | 'throttleDown'
  | 'throttleIdle'
  | 'squadronCommand'
  | 'pitchUp'
  | 'pitchDown'
  | 'rollLeft'
  | 'rollRight'
  | 'yawLeft'
  | 'yawRight';

export interface SettingsState {
  // Tab 1: STEUERUNG
  controlMode: ControlMode;
  mouseSensitivity: number; // 0.4 .. 2.0
  invertPitch: boolean;
  gEffects: GEffectsLevel;
  units: UnitSystem;
  // Tab 2: TASTEN (QWERTZ-safe tokens: 'key:<lower>' or event.code)
  keybinds: Record<KeyAction, string>;
  // Tab 3: HUD & VISIERE
  hudBaseColor: string;
  ccipColor: string;
  lockColor: string;
  enemyColor: string;
  hudOpacity: number; // 0.50 .. 1.00
  hudContrastOutline: boolean;
  // Tab 4: AUDIO & GRAFIK
  volMaster: number; // 0.0 .. 1.0
  volEngine: number;
  volCombat: number;
  volAvionics: number;
  volUi: number;
  fovDeg: number; // 60 .. 90
  smokeQuality: SmokeQuality;
  showPerfHud: boolean;
}

export interface HudColorSwatch {
  id: string;
  label: string;
  hex: string;
}

export const HUD_COLOR_SWATCHES: readonly HudColorSwatch[] = [
  { id: 'green', label: 'PHOSPHOR', hex: '#39ff7a' },
  { id: 'amber', label: 'AMBER', hex: '#f0a528' },
  { id: 'cyan', label: 'CYAN ICE', hex: '#38e8ff' },
  { id: 'white', label: 'BONE', hex: '#f8fafc' },
  { id: 'red', label: 'COMBAT RED', hex: '#ff4242' },
  { id: 'magenta', label: 'MAGENTA', hex: '#ff4fd8' },
];

export interface KeyActionDef {
  action: KeyAction;
  label: string;
  group: 'COMBAT' | 'FLIGHT';
}

export const KEY_ACTION_DEFS: readonly KeyActionDef[] = [
  // Combat & Camera column
  { action: 'fireWeapon', label: 'Feuern / Katapult-Start', group: 'COMBAT' },
  { action: 'cycleWeapon', label: 'Waffe wechseln', group: 'COMBAT' },
  { action: 'aimLock', label: 'Ziel-Lock / Unlock', group: 'COMBAT' },
  { action: 'flares', label: 'Flares / Chaff', group: 'COMBAT' },
  { action: 'freeLook', label: 'Freie Sicht (halten)', group: 'COMBAT' },
  { action: 'cycleCamera', label: 'Kamera wechseln', group: 'COMBAT' },
  { action: 'squadronCommand', label: 'Staffel-Befehl', group: 'COMBAT' },
  { action: 'aclsAutoland', label: 'ACLS Autoland', group: 'COMBAT' },
  { action: 'gear', label: 'Fahrwerk', group: 'COMBAT' },
  { action: 'tailhook', label: 'Fanghaken', group: 'COMBAT' },
  { action: 'flaps', label: 'Klappen', group: 'COMBAT' },
  // Flight & Throttle column
  { action: 'airbrake', label: 'Luftbremse', group: 'FLIGHT' },
  { action: 'throttleUp', label: 'Schub erhöhen', group: 'FLIGHT' },
  { action: 'throttleDown', label: 'Schub verringern', group: 'FLIGHT' },
  { action: 'throttleIdle', label: 'Schub IDLE (0%)', group: 'FLIGHT' },
  { action: 'pitchDown', label: 'Pitch Runter (Nase tief)', group: 'FLIGHT' },
  { action: 'pitchUp', label: 'Pitch Hoch (Ziehen)', group: 'FLIGHT' },
  { action: 'rollLeft', label: 'Rollen Links', group: 'FLIGHT' },
  { action: 'rollRight', label: 'Rollen Rechts', group: 'FLIGHT' },
  { action: 'yawLeft', label: 'Gieren Links (Ruder)', group: 'FLIGHT' },
  { action: 'yawRight', label: 'Gieren Rechts (Ruder)', group: 'FLIGHT' },
];

export const DEFAULT_KEYBINDS: Readonly<Record<KeyAction, string>> = {
  fireWeapon: 'Space',
  cycleWeapon: 'Tab',
  aimLock: 'key:t',
  flares: 'key:x',
  freeLook: 'key:c',
  cycleCamera: 'key:v',
  aclsAutoland: 'key:p',
  gear: 'key:g',
  tailhook: 'key:h',
  flaps: 'key:f',
  airbrake: 'key:b',
  throttleUp: 'ShiftLeft',
  throttleDown: 'ControlLeft',
  throttleIdle: 'Backspace',
  squadronCommand: 'key:y',
  pitchUp: 'key:s',
  pitchDown: 'key:w',
  rollLeft: 'key:a',
  rollRight: 'key:d',
  yawLeft: 'key:q',
  yawRight: 'key:e',
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const KEY_ACTIONS = KEY_ACTION_DEFS.map((d) => d.action);

function clamp(v: number, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function sanitizeHex(val: unknown, fallback: string): string {
  return typeof val === 'string' && HEX_COLOR_RE.test(val) ? val.toLowerCase() : fallback;
}

function createDefaultState(): SettingsState {
  return {
    controlMode: 'MOUSE_AIM',
    mouseSensitivity: 1.0,
    invertPitch: false,
    gEffects: 'ON',
    units: 'MILITARY',
    keybinds: { ...DEFAULT_KEYBINDS },
    hudBaseColor: '#39ff7a',
    ccipColor: '#39ff7a',
    lockColor: '#f0a528',
    enemyColor: '#ff4242',
    hudOpacity: 0.92,
    hudContrastOutline: true,
    volMaster: 0.9,
    volEngine: 0.85,
    volCombat: 0.9,
    volAvionics: 0.85,
    volUi: 0.8,
    fovDeg: 72,
    smokeQuality: 'FULL',
    showPerfHud: false,
  };
}

type SettingsListener = (state: Readonly<SettingsState>) => void;

/**
 * Centralized, strongly-typed persistent SettingsManager for Rolling Thunder (Phase 6A).
 * Stores all preferences & QWERTZ-safe keybinds in localStorage under
 * `rolling_thunder_settings_v1` with live subscriber updates (zero reload needed).
 */
export class SettingsManager {
  private state: SettingsState;
  private readonly listeners = new Set<SettingsListener>();

  constructor() {
    this.state = this.loadFromStorage();
  }

  public getSnapshot(): Readonly<SettingsState> {
    return this.state;
  }

  public subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    try {
      listener(this.state);
    } catch {
      // Isolate subscriber errors so initialization and other listeners continue cleanly
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  public update(partial: Partial<Omit<SettingsState, 'keybinds'>>): void {
    const s = this.state;
    if (partial.controlMode === 'MOUSE_AIM' || partial.controlMode === 'CLASSIC_WASD') {
      s.controlMode = partial.controlMode;
    }
    if (partial.mouseSensitivity !== undefined) {
      s.mouseSensitivity = Math.round(clamp(partial.mouseSensitivity, 0.4, 2.0, s.mouseSensitivity) * 10) / 10;
    }
    if (partial.invertPitch !== undefined) {
      s.invertPitch = Boolean(partial.invertPitch);
    }
    if (partial.gEffects === 'ON' || partial.gEffects === 'REDUCED' || partial.gEffects === 'OFF') {
      s.gEffects = partial.gEffects;
    }
    if (partial.units === 'MILITARY' || partial.units === 'METRIC') {
      s.units = partial.units;
    }
    if (partial.hudBaseColor !== undefined) {
      s.hudBaseColor = sanitizeHex(partial.hudBaseColor, s.hudBaseColor);
    }
    if (partial.ccipColor !== undefined) {
      s.ccipColor = sanitizeHex(partial.ccipColor, s.ccipColor);
    }
    if (partial.lockColor !== undefined) {
      s.lockColor = sanitizeHex(partial.lockColor, s.lockColor);
    }
    if (partial.enemyColor !== undefined) {
      s.enemyColor = sanitizeHex(partial.enemyColor, s.enemyColor);
    }
    if (partial.hudOpacity !== undefined) {
      s.hudOpacity = Math.round(clamp(partial.hudOpacity, 0.5, 1.0, s.hudOpacity) * 100) / 100;
    }
    if (partial.hudContrastOutline !== undefined) {
      s.hudContrastOutline = Boolean(partial.hudContrastOutline);
    }
    if (partial.volMaster !== undefined) {
      s.volMaster = clamp(partial.volMaster, 0, 1, s.volMaster);
    }
    if (partial.volEngine !== undefined) {
      s.volEngine = clamp(partial.volEngine, 0, 1, s.volEngine);
    }
    if (partial.volCombat !== undefined) {
      s.volCombat = clamp(partial.volCombat, 0, 1, s.volCombat);
    }
    if (partial.volAvionics !== undefined) {
      s.volAvionics = clamp(partial.volAvionics, 0, 1, s.volAvionics);
    }
    if (partial.volUi !== undefined) {
      s.volUi = clamp(partial.volUi, 0, 1, s.volUi);
    }
    if (partial.fovDeg !== undefined) {
      s.fovDeg = Math.round(clamp(partial.fovDeg, 60, 90, s.fovDeg));
    }
    if (partial.smokeQuality === 'FULL' || partial.smokeQuality === 'PERFORMANCE') {
      s.smokeQuality = partial.smokeQuality;
    }
    if (partial.showPerfHud !== undefined) {
      s.showPerfHud = Boolean(partial.showPerfHud);
    }

    this.saveToStorage();
    this.emit();
  }

  /**
   * Rebinds `action` to `token`. If another action already holds `token`, the two keys
   * are automatically swapped so zero duplicate conflicts exist.
   */
  public rebindKey(
    action: KeyAction,
    token: string
  ): { swappedWith: KeyAction | null; label: string } {
    const normalized = SettingsManager.normalizeToken(token);
    const prevToken = this.state.keybinds[action];
    let swappedWith: KeyAction | null = null;

    if (prevToken !== normalized) {
      for (let i = 0; i < KEY_ACTIONS.length; i++) {
        const other = KEY_ACTIONS[i];
        if (other !== action && this.state.keybinds[other] === normalized) {
          this.state.keybinds[other] = prevToken;
          swappedWith = other;
          break;
        }
      }
      this.state.keybinds[action] = normalized;
      this.saveToStorage();
      this.emit();
    }

    return {
      swappedWith,
      label: SettingsManager.formatTokenLabel(normalized),
    };
  }

  public resetToDefaults(): void {
    this.state = createDefaultState();
    this.saveToStorage();
    this.emit();
  }

  public matchesEvent(action: KeyAction, event: KeyboardEvent): boolean {
    const token = SettingsManager.eventToToken(event);
    if (!token) return false;
    return this.state.keybinds[action] === token;
  }

  public matchesToken(action: KeyAction, token: string): boolean {
    return this.state.keybinds[action] === token;
  }

  public isTokenBoundAnywhere(token: string): boolean {
    const norm = SettingsManager.normalizeToken(token);
    for (let i = 0; i < KEY_ACTIONS.length; i++) {
      if (this.state.keybinds[KEY_ACTIONS[i]] === norm) return true;
    }
    return false;
  }

  public getKeyLabel(action: KeyAction): string {
    return SettingsManager.formatTokenLabel(this.state.keybinds[action]);
  }

  public static normalizeToken(token: string): string {
    if (token === 'ShiftRight') return 'ShiftLeft';
    if (token === 'ControlRight') return 'ControlLeft';
    return token;
  }

  /**
   * Converts a KeyboardEvent into a QWERTZ-safe canonical token.
   * - Printable character keys use `'key:<lowercase>'` (matches German printed keys like Y/Z!)
   * - Special / non-printable keys use `event.code` (Space, Tab, ShiftLeft, ControlLeft, Arrow*, etc.)
   */
  public static eventToToken(event: KeyboardEvent): string | null {
    const code = event.code;
    if (
      code === 'Escape' ||
      code === 'MetaLeft' ||
      code === 'MetaRight' ||
      code === 'CapsLock' ||
      code === 'NumLock' ||
      code === 'ScrollLock' ||
      event.key === 'Dead' ||
      event.key === 'Unidentified'
    ) {
      return null;
    }

    if (code === 'ShiftLeft' || code === 'ShiftRight') return 'ShiftLeft';
    if (code === 'ControlLeft' || code === 'ControlRight') return 'ControlLeft';
    if (
      code === 'Space' ||
      code === 'Tab' ||
      code === 'Backspace' ||
      code === 'Enter' ||
      code === 'NumpadEnter' ||
      code === 'AltLeft' ||
      code === 'AltRight' ||
      code.startsWith('Arrow') ||
      code.startsWith('Numpad') ||
      code.startsWith('Digit') ||
      /^F([1-9]|1[0-2])$/.test(code)
    ) {
      return code;
    }

    if (event.key.length === 1) {
      return `key:${event.key.toLowerCase()}`;
    }

    return code || null;
  }

  public static formatTokenLabel(token: string): string {
    switch (token) {
      case 'Space':
        return 'SPACE';
      case 'Tab':
        return 'TAB';
      case 'Backspace':
        return 'BACKSPACE';
      case 'Enter':
      case 'NumpadEnter':
        return 'ENTER';
      case 'ShiftLeft':
      case 'ShiftRight':
        return 'SHIFT';
      case 'ControlLeft':
      case 'ControlRight':
        return 'STRG';
      case 'AltLeft':
      case 'AltRight':
        return 'ALT';
      case 'ArrowUp':
        return '↑';
      case 'ArrowDown':
        return '↓';
      case 'ArrowLeft':
        return '←';
      case 'ArrowRight':
        return '→';
      case 'NumpadAdd':
        return 'NUM +';
      case 'NumpadSubtract':
        return 'NUM -';
      default:
        if (token.startsWith('key:')) {
          const ch = token.slice(4);
          return ch === ' ' ? 'SPACE' : ch.toUpperCase();
        }
        if (token.startsWith('Digit')) return token.slice(5);
        if (token.startsWith('Numpad')) return `NUM ${token.slice(6)}`;
        if (token.startsWith('Key')) return token.slice(3).toUpperCase();
        return token.toUpperCase();
    }
  }

  public static hexToRgb(hex: string): { r: number; g: number; b: number } {
    const clean = HEX_COLOR_RE.test(hex) ? hex.slice(1) : '39ff7a';
    const num = parseInt(clean, 16);
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255,
    };
  }

  public static getActionLabel(action: KeyAction): string {
    for (let i = 0; i < KEY_ACTION_DEFS.length; i++) {
      if (KEY_ACTION_DEFS[i].action === action) return KEY_ACTION_DEFS[i].label;
    }
    return action;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        // Isolate subscriber errors so all other systems keep updating live
      }
    }
  }

  private loadFromStorage(): SettingsState {
    const base = createDefaultState();
    try {
      const raw = window.localStorage.getItem(STORAGE_KEYS.SETTINGS);
      if (!raw) return base;
      const parsed = JSON.parse(raw) as Partial<SettingsState> & {
        keybinds?: Record<string, unknown>;
        colors?: Record<string, unknown>;
        audio?: Record<string, unknown>;
      };
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base;

      if (parsed.controlMode === 'MOUSE_AIM' || parsed.controlMode === 'CLASSIC_WASD') {
        base.controlMode = parsed.controlMode;
      }
      if (typeof parsed.mouseSensitivity === 'number') {
        base.mouseSensitivity = Math.round(clamp(parsed.mouseSensitivity, 0.4, 2.0, 1.0) * 10) / 10;
      }
      if (typeof parsed.invertPitch === 'boolean') base.invertPitch = parsed.invertPitch;
      if (parsed.gEffects === 'ON' || parsed.gEffects === 'REDUCED' || parsed.gEffects === 'OFF') {
        base.gEffects = parsed.gEffects;
      }
      if (parsed.units === 'MILITARY' || parsed.units === 'METRIC') base.units = parsed.units;

      const legacyColors =
        parsed.colors && typeof parsed.colors === 'object' && !Array.isArray(parsed.colors)
          ? parsed.colors
          : undefined;
      base.hudBaseColor = sanitizeHex(parsed.hudBaseColor ?? legacyColors?.hudBaseColor, base.hudBaseColor);
      base.ccipColor = sanitizeHex(parsed.ccipColor ?? legacyColors?.ccipColor, base.ccipColor);
      base.lockColor = sanitizeHex(parsed.lockColor ?? legacyColors?.lockColor, base.lockColor);
      base.enemyColor = sanitizeHex(parsed.enemyColor ?? legacyColors?.enemyColor, base.enemyColor);

      if (typeof parsed.hudOpacity === 'number') {
        base.hudOpacity = Math.round(clamp(parsed.hudOpacity, 0.5, 1.0, 0.92) * 100) / 100;
      }
      if (typeof parsed.hudContrastOutline === 'boolean') {
        base.hudContrastOutline = parsed.hudContrastOutline;
      }

      const legacyAudio =
        parsed.audio && typeof parsed.audio === 'object' && !Array.isArray(parsed.audio)
          ? parsed.audio
          : undefined;
      if (typeof parsed.volMaster === 'number') base.volMaster = clamp(parsed.volMaster, 0, 1, base.volMaster);
      else if (typeof legacyAudio?.master === 'number') base.volMaster = clamp(legacyAudio.master, 0, 1, base.volMaster);
      if (typeof parsed.volEngine === 'number') base.volEngine = clamp(parsed.volEngine, 0, 1, base.volEngine);
      else if (typeof legacyAudio?.engine === 'number') base.volEngine = clamp(legacyAudio.engine, 0, 1, base.volEngine);
      if (typeof parsed.volCombat === 'number') base.volCombat = clamp(parsed.volCombat, 0, 1, base.volCombat);
      else if (typeof legacyAudio?.combat === 'number') base.volCombat = clamp(legacyAudio.combat, 0, 1, base.volCombat);
      if (typeof parsed.volAvionics === 'number') base.volAvionics = clamp(parsed.volAvionics, 0, 1, base.volAvionics);
      else if (typeof legacyAudio?.avionics === 'number') base.volAvionics = clamp(legacyAudio.avionics, 0, 1, base.volAvionics);
      if (typeof parsed.volUi === 'number') base.volUi = clamp(parsed.volUi, 0, 1, base.volUi);
      else if (typeof legacyAudio?.ui === 'number') base.volUi = clamp(legacyAudio.ui, 0, 1, base.volUi);

      if (typeof parsed.fovDeg === 'number') base.fovDeg = Math.round(clamp(parsed.fovDeg, 60, 90, 72));
      if (parsed.smokeQuality === 'FULL' || parsed.smokeQuality === 'PERFORMANCE') {
        base.smokeQuality = parsed.smokeQuality;
      }
      if (typeof parsed.showPerfHud === 'boolean') base.showPerfHud = parsed.showPerfHud;

      if (parsed.keybinds && typeof parsed.keybinds === 'object' && !Array.isArray(parsed.keybinds)) {
        const used = new Set<string>();
        const candidate: Record<KeyAction, string> = { ...DEFAULT_KEYBINDS };
        for (let i = 0; i < KEY_ACTIONS.length; i++) {
          const action = KEY_ACTIONS[i];
          const val = parsed.keybinds[action];
          if (typeof val === 'string' && val.length > 0 && val.length <= 24) {
            const norm = SettingsManager.normalizeToken(val);
            if (!used.has(norm)) {
              candidate[action] = norm;
              used.add(norm);
              continue;
            }
          }
          candidate[action] = '';
        }
        // Fill any missing/colliding slots from defaults not already taken
        for (let i = 0; i < KEY_ACTIONS.length; i++) {
          const action = KEY_ACTIONS[i];
          if (!candidate[action]) {
            const def = DEFAULT_KEYBINDS[action];
            if (!used.has(def)) {
              candidate[action] = def;
              used.add(def);
            } else {
              // Pick first free default token
              for (let j = 0; j < KEY_ACTIONS.length; j++) {
                const fallbackTok = DEFAULT_KEYBINDS[KEY_ACTIONS[j]];
                if (!used.has(fallbackTok)) {
                  candidate[action] = fallbackTok;
                  used.add(fallbackTok);
                  break;
                }
              }
            }
          }
        }
        base.keybinds = candidate;
      }
    } catch {
      // Ignore storage access / parse errors and use clean defaults
    }
    return base;
  }

  private saveToStorage(): void {
    try {
      window.localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(this.state));
    } catch {
      // Ignore quota / privacy mode errors
    }
  }
}
