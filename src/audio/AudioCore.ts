/**
 * Unified shared Web Audio context & hardened AudioParam utilities for Rolling Thunder.
 * Ensures:
 * - Single shared AudioContext & single master GainNode (initialized at 0.0 before connect)
 *   shared across JetAudio and StormAudio
 * - Bulletproof autoplay unlock on the very first pointerdown, keydown, or wheel event
 *   anywhere on window (capture: true), keeping listeners armed until ctx.state === 'running'
 * - Single source of truth for master mute/unmute & unlock state across all audio systems
 * - Zero NaN/Infinity/negative-frequency/negative-time RangeErrors on any AudioParam
 * - Clean Vite HMR & page teardown with zero leaked listeners or zombie AudioContexts
 */

export function safeFinite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function safeGain(value: number, maxGain = 2.0): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(maxGain, value);
}

/** Strictly positive gain (> 0) safe for Web Audio exponentialRampToValueAtTime. */
export function safeExpGain(value: number, maxGain = 2.0): number {
  if (!Number.isFinite(value) || value <= 0.0001) return 0.0001;
  return Math.min(maxGain, value);
}

/** Clamps frequency strictly within valid audible & Nyquist bounds [12 Hz .. 0.48 * sampleRate]. */
export function safeFreq(value: number, ctx?: AudioContext | null): number {
  const maxHz = Math.min(22000, (ctx?.sampleRate ?? 48000) * 0.48);
  if (!Number.isFinite(value)) return 440;
  return Math.max(12, Math.min(maxHz, value));
}

export function safeQ(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.max(0.0001, Math.min(30, value));
}

export function safePlaybackRate(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.max(0.25, Math.min(4.0, value));
}

export function safeTime(ctx: AudioContext, offsetSec = 0): number {
  const base = Number.isFinite(ctx.currentTime) && ctx.currentTime >= 0 ? ctx.currentTime : 0;
  const off = Number.isFinite(offsetSec) && offsetSec > 0 ? offsetSec : 0;
  return base + off;
}

export function safeSetValue(
  param: AudioParam | null | undefined,
  value: number,
  time: number
): void {
  if (!param || !Number.isFinite(value) || !Number.isFinite(time) || time < 0) return;
  try {
    param.setValueAtTime(value, time);
  } catch {
    // Guard against browser-specific AudioParam range edge cases
  }
}

export function safeSetTarget(
  param: AudioParam | null | undefined,
  target: number,
  startTime: number,
  timeConstant: number
): void {
  if (
    !param ||
    !Number.isFinite(target) ||
    !Number.isFinite(startTime) ||
    startTime < 0 ||
    !Number.isFinite(timeConstant) ||
    timeConstant <= 0
  ) {
    return;
  }
  try {
    param.setTargetAtTime(target, startTime, timeConstant);
  } catch {
    // Guard against AudioParam exceptions
  }
}

export function safeLinearRamp(
  param: AudioParam | null | undefined,
  value: number,
  endTime: number
): void {
  if (!param || !Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) return;
  try {
    param.linearRampToValueAtTime(value, endTime);
  } catch {
    // Guard against AudioParam exceptions
  }
}

export function safeExpRamp(
  param: AudioParam | null | undefined,
  value: number,
  endTime: number
): void {
  if (!param || !Number.isFinite(endTime) || endTime < 0) return;
  const posVal = safeExpGain(value, 22000);
  try {
    param.exponentialRampToValueAtTime(posVal, endTime);
  } catch {
    // Guard against AudioParam exceptions
  }
}

export type AudioBusName = 'master' | 'engine' | 'combat' | 'avionics' | 'ui';

export interface AudioCoreState {
  unlocked: boolean;
  muted: boolean;
}

type StateListener = (state: AudioCoreState) => void;
type RunningListener = (ctx: AudioContext, masterBus: GainNode) => void;

export class AudioCore {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineBus: GainNode | null = null;
  private combatBus: GainNode | null = null;
  private avionicsBus: GainNode | null = null;
  private uiBus: GainNode | null = null;

  private readonly busVolumes: Record<AudioBusName, number> = {
    master: 0.9,
    engine: 0.85,
    combat: 0.9,
    avionics: 0.85,
    ui: 0.8,
  };

  private unlocked = false;
  private muted = false;
  private disposed = false;
  private unlockListenersAttached = false;
  private unlockedAtMs = 0;
  private masterFadeStarted = false;

  private readonly stateListeners = new Set<StateListener>();
  private readonly runningListeners = new Set<RunningListener>();

  constructor() {
    this.attachUnlockListeners();
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public getMasterBus(): GainNode | null {
    return this.masterGain;
  }

  public getEngineBus(): GainNode | null {
    return this.engineBus;
  }

  public getCombatBus(): GainNode | null {
    return this.combatBus;
  }

  public getAvionicsBus(): GainNode | null {
    return this.avionicsBus;
  }

  public getUiBus(): GainNode | null {
    return this.uiBus;
  }

  public getBusVolume(bus: AudioBusName): number {
    return this.busVolumes[bus];
  }

  public setBusVolume(bus: AudioBusName, volume01: number): void {
    const clean = safeGain(volume01, 1.0);
    this.busVolumes[bus] = clean;
    const ctx = this.ctx;
    if (this.disposed || !ctx || ctx.state !== 'running') return;
    const now = safeTime(ctx);
    if (bus === 'master') {
      this.applyMasterGain();
    } else if (bus === 'engine' && this.engineBus) {
      safeSetTarget(this.engineBus.gain, clean, now, 0.03);
    } else if (bus === 'combat' && this.combatBus) {
      safeSetTarget(this.combatBus.gain, clean, now, 0.03);
    } else if (bus === 'avionics' && this.avionicsBus) {
      safeSetTarget(this.avionicsBus.gain, clean, now, 0.03);
    } else if (bus === 'ui' && this.uiBus) {
      safeSetTarget(this.uiBus.gain, clean, now, 0.03);
    }
  }

  public isUnlocked(): boolean {
    return !this.disposed && this.unlocked && this.ctx?.state === 'running';
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public isRunning(): boolean {
    return !this.disposed && this.ctx !== null && this.ctx.state === 'running';
  }

  public getState(): AudioCoreState {
    return {
      unlocked: this.isUnlocked(),
      muted: this.muted,
    };
  }

  /**
   * Registers a subsystem callback invoked as soon as the shared AudioContext is
   * created and confirmed in `running` state (or immediately if already running).
   */
  public onRunning(listener: RunningListener): () => void {
    this.runningListeners.add(listener);
    if (this.isRunning() && this.ctx && this.masterGain) {
      listener(this.ctx, this.masterGain);
    }
    return () => {
      this.runningListeners.delete(listener);
    };
  }

  public subscribe(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.getState());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  /**
   * Attempts to create & resume the single shared AudioContext inside a user gesture.
   * Keeps capture listeners armed until `ctx.state === 'running'` is confirmed.
   */
  public async unlock(): Promise<boolean> {
    if (this.disposed) return false;

    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return false;

      try {
        const ctx = new AudioCtor();
        const master = ctx.createGain();
        // Strictly 0.0 before connecting to destination -> zero startup pop
        master.gain.value = 0.0;
        master.connect(ctx.destination);

        const engineBus = ctx.createGain();
        engineBus.gain.value = this.busVolumes.engine;
        engineBus.connect(master);

        const combatBus = ctx.createGain();
        combatBus.gain.value = this.busVolumes.combat;
        combatBus.connect(master);

        const avionicsBus = ctx.createGain();
        avionicsBus.gain.value = this.busVolumes.avionics;
        avionicsBus.connect(master);

        const uiBus = ctx.createGain();
        uiBus.gain.value = this.busVolumes.ui;
        uiBus.connect(master);

        this.ctx = ctx;
        this.masterGain = master;
        this.engineBus = engineBus;
        this.combatBus = combatBus;
        this.avionicsBus = avionicsBus;
        this.uiBus = uiBus;
        ctx.addEventListener('statechange', this.handleStateChange);
      } catch {
        return false;
      }
    }

    const ctx = this.ctx;
    if (!ctx || this.disposed) return false;

    if (ctx.state !== 'running') {
      try {
        // Call resume() immediately inside the user gesture stack
        await ctx.resume();
      } catch {
        return false;
      }
    }

    if (this.disposed) return false;

    if (ctx.state === 'running') {
      this.confirmRunning();
      return true;
    }

    return false;
  }

  /**
   * Handles clicks on the HUD audio button:
   * - If audio was locked (or unlocked by the pointerdown phase of this exact click),
   *   keep audio unmuted so clicking "CLICK FOR AUDIO" never accidentally mutes!
   * - Otherwise toggles master mute cleanly.
   */
  public handleAudioButtonClick(): boolean {
    const justUnlockedThisClick =
      !this.muted && this.unlocked && performance.now() - this.unlockedAtMs < 450;

    if (!this.isUnlocked() && !this.muted) {
      void this.unlock();
      return this.muted;
    }
    if (justUnlockedThisClick) {
      return this.muted;
    }
    return this.toggleMute();
  }

  /**
   * Toggles the single master mute state for ALL audio subsystems (JetAudio + StormAudio).
   */
  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (!this.muted) {
      void this.unlock();
    }
    this.applyMasterGain();
    this.emitState();
    return this.muted;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachUnlockListeners();
    this.stateListeners.clear();
    this.runningListeners.clear();

    const ctx = this.ctx;
    const master = this.masterGain;
    const subBuses = [this.engineBus, this.combatBus, this.avionicsBus, this.uiBus];
    this.ctx = null;
    this.masterGain = null;
    this.engineBus = null;
    this.combatBus = null;
    this.avionicsBus = null;
    this.uiBus = null;
    this.unlocked = false;

    for (let i = 0; i < subBuses.length; i++) {
      const b = subBuses[i];
      if (!b) continue;
      try {
        if (ctx) {
          const now = safeTime(ctx);
          b.gain.cancelScheduledValues(now);
          safeSetValue(b.gain, 0.0, now);
        }
        b.disconnect();
      } catch {
        // Ignore teardown errors
      }
    }

    if (master && ctx) {
      try {
        const now = safeTime(ctx);
        master.gain.cancelScheduledValues(now);
        safeSetValue(master.gain, 0.0, now);
        master.disconnect();
      } catch {
        // Ignore teardown errors
      }
    }

    if (ctx) {
      ctx.removeEventListener('statechange', this.handleStateChange);
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => {
          // Ignore close errors
        });
      }
    }
  }

  private confirmRunning(): void {
    if (this.disposed || !this.ctx || !this.masterGain || this.ctx.state !== 'running') {
      return;
    }

    const newlyUnlocked = !this.unlocked;
    if (newlyUnlocked) {
      this.unlocked = true;
      this.unlockedAtMs = performance.now();
    }

    // Only remove capture unlock listeners once ctx.state === 'running' is confirmed!
    this.detachUnlockListeners();

    // Notify subsystems first so their graphs initialize at 0.0 before master opens
    if (newlyUnlocked) {
      for (const listener of this.runningListeners) {
        listener(this.ctx, this.masterGain);
      }
    }

    this.applyMasterGain();

    if (newlyUnlocked) {
      this.emitState();
    }
  }

  private applyMasterGain(): void {
    if (this.disposed || !this.ctx || !this.masterGain || this.ctx.state !== 'running') {
      return;
    }
    const now = safeTime(this.ctx);
    const target = this.muted ? 0.0 : safeGain(this.busVolumes.master, 1.0);

    if (!this.masterFadeStarted) {
      this.masterFadeStarted = true;
      this.masterGain.gain.cancelScheduledValues(now);
      safeSetValue(this.masterGain.gain, 0.0, now);
      if (target > 0) {
        // Smooth 0.15s fade-in on initial unlock -> zero startup pop
        safeLinearRamp(this.masterGain.gain, target, now + 0.15);
      }
    } else {
      safeSetTarget(this.masterGain.gain, target, now, 0.05);
    }
  }

  private handleStateChange = (): void => {
    if (this.disposed || !this.ctx) return;

    if (this.ctx.state === 'running') {
      this.confirmRunning();
    } else if (this.ctx.state === 'suspended') {
      // Browser suspended audio (e.g. background tab / audio route change): re-arm capture unlock
      if (this.unlocked) {
        this.unlocked = false;
        this.attachUnlockListeners();
        this.emitState();
      }
    }
  };

  private handleUserGesture = (): void => {
    if (this.disposed) return;
    void this.unlock();
  };

  private attachUnlockListeners(): void {
    if (this.unlockListenersAttached || this.disposed) return;
    this.unlockListenersAttached = true;
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('pointerdown', this.handleUserGesture, opts);
    window.addEventListener('keydown', this.handleUserGesture, opts);
    window.addEventListener('wheel', this.handleUserGesture, opts);
  }

  private detachUnlockListeners(): void {
    if (!this.unlockListenersAttached) return;
    this.unlockListenersAttached = false;
    window.removeEventListener('pointerdown', this.handleUserGesture, true);
    window.removeEventListener('keydown', this.handleUserGesture, true);
    window.removeEventListener('wheel', this.handleUserGesture, true);
  }

  private emitState(): void {
    const snap = this.getState();
    for (const listener of this.stateListeners) {
      listener(snap);
    }
  }
}
