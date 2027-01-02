import { AssetRegistry, probeAssetExists } from '../assets/AssetProbe';
import type { AudioStateSnapshot, WeatherPreset } from '../types';
import {
  type AudioCore,
  safeFinite,
  safeFreq,
  safeGain,
  safeLinearRamp,
  safePlaybackRate,
  safeQ,
  safeSetTarget,
  safeSetValue,
  safeTime,
} from './AudioCore';

const RAIN_MP3_URL = '/audio/rain_loop.mp3';
const THUNDER_MP3_URL = '/audio/thunder.mp3';

/**
 * Manages storm rain ambience and thunder playback using the shared AudioCore context.
 * Automatically detects and decodes /audio/rain_loop.mp3 and /audio/thunder.mp3:
 * - Zero startup pops: all GainNodes initialize at 0.0 and ramp smoothly only after
 *   ctx.state === 'running' and weather state has been initialized
 * - Zero wrong-mode leakage: rain loop NEVER starts or fades in during NOON / GOLDEN /
 *   DAWN / NIGHT; rainGain stays locked at 0.0 outside STORM / N-STORM
 * - Realistically delayed (0.5s–2.2s), distance-scaled playback with pitch variance (0.88–1.08)
 *   for thunder.mp3 after every lightning strike (with procedural fallback if MP3s are absent)
 */
export class StormAudio {
  private readonly registry: AssetRegistry;
  private readonly audioCore: AudioCore;
  private readonly stateListeners = new Set<(state: AudioStateSnapshot) => void>();

  private busGain: GainNode | null = null;
  private rainGain: GainNode | null = null;

  private rainRawBytes: ArrayBuffer | null = null;
  private thunderRawBytes: ArrayBuffer | null = null;
  private rainBuffer: AudioBuffer | null = null;
  private thunderBuffer: AudioBuffer | null = null;
  private rainDecoding = false;
  private thunderDecoding = false;

  private rainSourceNode: AudioBufferSourceNode | null = null;
  private fallbackRainSource: AudioBufferSourceNode | null = null;
  private pendingTimeouts = new Set<number>();

  private weather: WeatherPreset = 'NOON';
  private hasWeatherInit = false;
  private busFadeStarted = false;
  private disposed = false;

  private readonly unsubRunning: () => void;
  private readonly unsubCoreState: () => void;

  constructor(registry: AssetRegistry, audioCore: AudioCore) {
    this.registry = registry;
    this.audioCore = audioCore;

    this.unsubRunning = this.audioCore.onRunning((ctx, masterBus) => {
      this.handleContextRunning(ctx, masterBus);
    });
    this.unsubCoreState = this.audioCore.subscribe(() => {
      this.handleCoreStateChange();
    });

    void this.probeAndFetchAudioFiles();
  }

  private isStormWeather(): boolean {
    return this.weather === 'STORM' || this.weather === 'N-STORM';
  }

  public getSnapshot(): AudioStateSnapshot {
    const core = this.audioCore.getState();
    return {
      muted: core.muted,
      unlocked: core.unlocked,
      active: core.unlocked && !core.muted && this.isStormWeather(),
      rainSource: this.registry.getStatus('rain_loop.mp3'),
      thunderSource: this.registry.getStatus('thunder.mp3'),
    };
  }

  public subscribe(listener: (state: AudioStateSnapshot) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public setWeather(preset: WeatherPreset): void {
    if (this.disposed) return;
    this.weather = preset;
    this.hasWeatherInit = true;

    if (!this.isStormWeather()) {
      // Immediately cancel any scheduled thunder when leaving STORM / N-STORM
      this.clearPendingThunderTimeouts();
    } else if (this.audioCore.isRunning()) {
      this.ensureRainLoopRunning();
    }

    this.updateBusAndRainGains();
    this.emitState();
  }

  /**
   * Called by Atmosphere on every lightning flash.
   * Schedules thunder with realistic 0.5s–2.2s speed-of-sound delay,
   * distance-scaled gain/filtering, and subtle pitch variance (0.88–1.08).
   */
  public triggerLightning(distanceNormalized: number): void {
    if (
      this.disposed ||
      !this.isStormWeather() ||
      this.audioCore.isMuted() ||
      !this.audioCore.isRunning()
    ) {
      return;
    }

    const clampedDist = Math.max(0, Math.min(1, safeFinite(distanceNormalized, 0.5)));
    const delaySec = 0.5 + clampedDist * 1.7; // 0.5s to 2.2s
    const delayMs = Math.round(delaySec * 1000);

    const timerId = window.setTimeout(() => {
      this.pendingTimeouts.delete(timerId);
      if (
        this.disposed ||
        !this.isStormWeather() ||
        this.audioCore.isMuted() ||
        !this.audioCore.isRunning()
      ) {
        return;
      }
      this.playThunderNow(clampedDist);
    }, delayMs);

    this.pendingTimeouts.add(timerId);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.unsubRunning();
    this.unsubCoreState();
    this.stateListeners.clear();
    this.clearPendingThunderTimeouts();

    this.stopRainLoops();

    const ctx = this.audioCore.getContext();
    if (this.rainGain) {
      try {
        if (ctx) {
          const now = safeTime(ctx);
          this.rainGain.gain.cancelScheduledValues(now);
          safeSetValue(this.rainGain.gain, 0.0, now);
        }
        this.rainGain.disconnect();
      } catch {
        // Ignore teardown errors
      }
      this.rainGain = null;
    }

    if (this.busGain) {
      try {
        if (ctx) {
          const now = safeTime(ctx);
          this.busGain.gain.cancelScheduledValues(now);
          safeSetValue(this.busGain.gain, 0.0, now);
        }
        this.busGain.disconnect();
      } catch {
        // Ignore teardown errors
      }
      this.busGain = null;
    }
  }

  private handleContextRunning(ctx: AudioContext, masterBus: GainNode): void {
    if (this.disposed) return;

    if (!this.busGain) {
      // Strictly initialize all GainNodes at 0.0 BEFORE connecting to destination bus
      const bus = ctx.createGain();
      bus.gain.value = 0.0;
      bus.connect(this.audioCore.getEngineBus() ?? masterBus);

      const rain = ctx.createGain();
      rain.gain.value = 0.0;
      rain.connect(bus);

      this.busGain = bus;
      this.rainGain = rain;
    }

    void this.decodeLoadedAudioBuffers().then(() => {
      if (this.disposed || !this.audioCore.isRunning()) return;
      if (this.isStormWeather()) {
        this.ensureRainLoopRunning();
      }
      this.updateBusAndRainGains();
      this.emitState();
    });

    if (this.isStormWeather()) {
      this.ensureRainLoopRunning();
    }
    this.updateBusAndRainGains();
    this.emitState();
  }

  private handleCoreStateChange(): void {
    if (this.disposed) return;
    if (this.audioCore.isMuted()) {
      this.clearPendingThunderTimeouts();
    }
    this.updateBusAndRainGains();
    this.emitState();
  }

  private clearPendingThunderTimeouts(): void {
    for (const id of this.pendingTimeouts) {
      window.clearTimeout(id);
    }
    this.pendingTimeouts.clear();
  }

  private stopRainLoops(): void {
    if (this.rainSourceNode) {
      try {
        this.rainSourceNode.stop();
        this.rainSourceNode.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.rainSourceNode = null;
    }
    if (this.fallbackRainSource) {
      try {
        this.fallbackRainSource.stop();
        this.fallbackRainSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.fallbackRainSource = null;
    }
  }

  private async probeAndFetchAudioFiles(): Promise<void> {
    const [hasRain, hasThunder] = await Promise.all([
      probeAssetExists(RAIN_MP3_URL),
      probeAssetExists(THUNDER_MP3_URL),
    ]);
    if (this.disposed) return;

    if (hasRain) {
      try {
        const res = await fetch(RAIN_MP3_URL, { cache: 'no-store' });
        if (this.disposed) return;
        if (res.ok) {
          this.rainRawBytes = await res.arrayBuffer();
          this.registry.setStatus('rain_loop.mp3', 'LOADED');
        } else {
          this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
        }
      } catch {
        if (!this.disposed) this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
      }
    } else {
      this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
    }

    if (this.disposed) return;

    if (hasThunder) {
      try {
        const res = await fetch(THUNDER_MP3_URL, { cache: 'no-store' });
        if (this.disposed) return;
        if (res.ok) {
          this.thunderRawBytes = await res.arrayBuffer();
          this.registry.setStatus('thunder.mp3', 'LOADED');
        } else {
          this.registry.setStatus('thunder.mp3', 'FALLBACK');
        }
      } catch {
        if (!this.disposed) this.registry.setStatus('thunder.mp3', 'FALLBACK');
      }
    } else {
      this.registry.setStatus('thunder.mp3', 'FALLBACK');
    }

    if (this.disposed) return;

    if (this.audioCore.isRunning()) {
      await this.decodeLoadedAudioBuffers();
      if (this.disposed || !this.audioCore.isRunning()) return;
      if (this.isStormWeather()) {
        this.ensureRainLoopRunning();
      }
      this.updateBusAndRainGains();
    }
    this.emitState();
  }

  private async decodeLoadedAudioBuffers(): Promise<void> {
    const ctx = this.audioCore.getContext();
    if (this.disposed || !ctx || ctx.state === 'closed') return;

    const tasks: Promise<void>[] = [];

    if (this.rainRawBytes && !this.rainBuffer && !this.rainDecoding) {
      this.rainDecoding = true;
      const bytes = this.rainRawBytes.slice(0);
      tasks.push(
        ctx
          .decodeAudioData(bytes)
          .then((decoded) => {
            if (!this.disposed) {
              this.rainBuffer = decoded;
            }
          })
          .catch((err) => {
            if (!this.disposed) {
              console.warn('[StormAudio] Failed to decode rain_loop.mp3, using procedural rain:', err);
              this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
            }
          })
          .finally(() => {
            this.rainDecoding = false;
          })
      );
    }

    if (this.thunderRawBytes && !this.thunderBuffer && !this.thunderDecoding) {
      this.thunderDecoding = true;
      const bytes = this.thunderRawBytes.slice(0);
      tasks.push(
        ctx
          .decodeAudioData(bytes)
          .then((decoded) => {
            if (!this.disposed) {
              this.thunderBuffer = decoded;
            }
          })
          .catch((err) => {
            if (!this.disposed) {
              console.warn('[StormAudio] Failed to decode thunder.mp3, using procedural thunder:', err);
              this.registry.setStatus('thunder.mp3', 'FALLBACK');
            }
          })
          .finally(() => {
            this.thunderDecoding = false;
          })
      );
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  private ensureRainLoopRunning(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !ctx ||
      ctx.state !== 'running' ||
      !this.rainGain ||
      !this.isStormWeather()
    ) {
      return;
    }

    // If real rain_loop.mp3 is decoded, prefer it and stop any fallback loop
    if (this.rainBuffer) {
      if (this.fallbackRainSource) {
        try {
          this.fallbackRainSource.stop();
          this.fallbackRainSource.disconnect();
        } catch {
          // Ignore
        }
        this.fallbackRainSource = null;
      }

      if (!this.rainSourceNode) {
        const src = ctx.createBufferSource();
        src.buffer = this.rainBuffer;
        src.loop = true;
        src.connect(this.rainGain);
        src.start(safeTime(ctx));
        this.rainSourceNode = src;
      }
      return;
    }

    // Procedural stereo filtered pink/brown noise storm rain loop fallback
    if (!this.fallbackRainSource) {
      const sampleRate = Math.max(8000, Math.floor(safeFinite(ctx.sampleRate, 48000)));
      const length = sampleRate * 4;
      const buffer = ctx.createBuffer(2, length, sampleRate);

      for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + white * 0.029;
          b1 = 0.985 * b1 + white * 0.032;
          b2 = 0.95 * b2 + white * 0.048;
          data[i] = (b0 + b1 + b2 + white * 0.08) * 0.7;
        }
      }

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = safeFreq(1150, ctx);
      bandpass.Q.value = safeQ(0.55);

      src.connect(bandpass);
      bandpass.connect(this.rainGain);
      src.start(safeTime(ctx));
      this.fallbackRainSource = src;
    }
  }

  private playThunderNow(distanceNorm: number): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !ctx ||
      ctx.state !== 'running' ||
      !this.busGain ||
      !this.isStormWeather() ||
      this.audioCore.isMuted()
    ) {
      return;
    }

    const now = safeTime(ctx);
    const dist = Math.max(0, Math.min(1, safeFinite(distanceNorm, 0.5)));
    const pitchVariance = safePlaybackRate(0.88 + Math.random() * 0.2); // 0.88–1.08
    const volume = safeGain(0.92 - dist * 0.56, 1.0); // Closer = louder, distant = softer
    const cutoffHz = safeFreq(4400 - dist * 3500, ctx); // Distant thunder loses high frequencies

    const distanceFilter = ctx.createBiquadFilter();
    distanceFilter.type = 'lowpass';
    distanceFilter.frequency.value = cutoffHz;
    safeSetValue(distanceFilter.frequency, cutoffHz, now);

    // Initialize at 0.0 before connecting + 8ms soft attack -> zero startup click
    const envGain = ctx.createGain();
    envGain.gain.value = 0.0;
    safeSetValue(envGain.gain, 0.0, now);
    safeLinearRamp(envGain.gain, volume, now + 0.008);

    distanceFilter.connect(envGain);
    envGain.connect(this.busGain);

    if (this.thunderBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.thunderBuffer;
      src.playbackRate.value = pitchVariance;
      src.connect(distanceFilter);
      src.onended = () => {
        try {
          src.disconnect();
          distanceFilter.disconnect();
          envGain.disconnect();
        } catch {
          // Ignore
        }
      };
      src.start(now);
      return;
    }

    // Procedural fallback thunder crack + rolling sub-bass rumble
    const duration = 3.8;
    const sampleRate = Math.max(8000, Math.floor(safeFinite(ctx.sampleRate, 48000)));
    const buf = ctx.createBuffer(1, Math.floor(sampleRate * duration), sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;

    for (let i = 0; i < data.length; i++) {
      const t = i / sampleRate;
      const white = Math.random() * 2 - 1;
      last = (last + 0.045 * white) / 1.045;

      const crack = Math.exp(-t * 6.5) * white * 0.65;
      const rumble =
        Math.exp(-t * 0.85) *
        (0.65 + 0.35 * Math.sin(t * 7.2) * Math.cos(t * 3.1)) *
        last *
        4.2;
      data[i] = Math.max(-1, Math.min(1, crack + rumble));
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = pitchVariance;
    src.connect(distanceFilter);
    src.onended = () => {
      try {
        src.disconnect();
        distanceFilter.disconnect();
        envGain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
  }

  private updateBusAndRainGains(): void {
    const ctx = this.audioCore.getContext();
    if (this.disposed || !ctx || ctx.state !== 'running' || !this.busGain || !this.rainGain) {
      return;
    }

    const now = safeTime(ctx);
    const muted = this.audioCore.isMuted();

    // Only open StormAudio bus once weather has been explicitly initialized
    const targetBus = !muted && this.hasWeatherInit ? 0.85 : 0.0;
    if (!this.busFadeStarted && targetBus > 0) {
      this.busFadeStarted = true;
      this.busGain.gain.cancelScheduledValues(now);
      safeSetValue(this.busGain.gain, 0.0, now);
      safeLinearRamp(this.busGain.gain, targetBus, now + 0.16);
    } else {
      safeSetTarget(this.busGain.gain, targetBus, now, 0.06);
    }

    // Rain gain stays strictly 0.0 in NOON / GOLDEN / DAWN / NIGHT
    const shouldRain = this.hasWeatherInit && this.isStormWeather() && !muted;
    const targetRainGain = shouldRain ? (this.weather === 'N-STORM' ? 0.54 : 0.46) : 0.0;

    if (!shouldRain) {
      safeSetTarget(this.rainGain.gain, 0.0, now, 0.22);
    } else {
      this.ensureRainLoopRunning();
      safeSetTarget(this.rainGain.gain, targetRainGain, now, 0.55);
    }
  }

  private emitState(): void {
    const snap = this.getSnapshot();
    for (const listener of this.stateListeners) {
      listener(snap);
    }
  }
}
