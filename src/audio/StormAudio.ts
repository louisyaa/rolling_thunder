import { AssetRegistry, probeAssetExists } from '../assets/AssetProbe';
import type { AudioStateSnapshot, WeatherPreset } from '../types';

const RAIN_MP3_URL = '/audio/rain_loop.mp3';
const THUNDER_MP3_URL = '/audio/thunder.mp3';

/**
 * Manages storm rain ambience and thunder playback.
 * Automatically detects and decodes /audio/rain_loop.mp3 and /audio/thunder.mp3:
 * - Seamless loop with smooth fade-in/out for rain_loop.mp3
 * - Realistically delayed (0.5s–2.2s), distance-scaled playback with pitch
 *   variance (0.88–1.08) for thunder.mp3 after every lightning strike
 * Falls back cleanly to procedural Web Audio rain & thunder synthesis when MP3s are absent.
 */
export class StormAudio {
  private readonly registry: AssetRegistry;
  private readonly stateListeners = new Set<(state: AudioStateSnapshot) => void>();

  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rainGain: GainNode | null = null;

  private rainRawBytes: ArrayBuffer | null = null;
  private thunderRawBytes: ArrayBuffer | null = null;
  private rainBuffer: AudioBuffer | null = null;
  private thunderBuffer: AudioBuffer | null = null;

  private rainSourceNode: AudioBufferSourceNode | null = null;
  private fallbackRainSource: AudioBufferSourceNode | null = null;
  private pendingTimeouts = new Set<number>();

  private weather: WeatherPreset = 'NOON';
  private muted = false;
  private unlocked = false;
  private decodingStarted = false;

  constructor(registry: AssetRegistry) {
    this.registry = registry;
    this.installUnlockListeners();
    void this.probeAndFetchAudioFiles();
  }

  public getSnapshot(): AudioStateSnapshot {
    return {
      muted: this.muted,
      unlocked: this.unlocked,
      active: this.unlocked && !this.muted && this.weather === 'STORM',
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
    this.weather = preset;
    this.updateRainGain();
    this.emitState();
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (!this.muted) {
      void this.unlockAudio();
    }
    this.updateMasterAndRainGains();
    this.emitState();
    return this.muted;
  }

  /**
   * Called by Atmosphere on every lightning flash.
   * Schedules thunder with realistic 0.5s–2.2s speed-of-sound delay,
   * distance-scaled gain/filtering, and subtle pitch variance (0.88–1.08).
   */
  public triggerLightning(distanceNormalized: number): void {
    if (this.weather !== 'STORM' || this.muted || !this.unlocked || !this.audioCtx) {
      return;
    }

    const clampedDist = Math.max(0, Math.min(1, distanceNormalized));
    const delaySec = 0.5 + clampedDist * 1.7; // 0.5s to 2.2s
    const delayMs = Math.round(delaySec * 1000);

    const timerId = window.setTimeout(() => {
      this.pendingTimeouts.delete(timerId);
      if (this.weather !== 'STORM' || this.muted || !this.unlocked || !this.audioCtx) {
        return;
      }
      this.playThunderNow(clampedDist);
    }, delayMs);

    this.pendingTimeouts.add(timerId);
  }

  public dispose(): void {
    for (const id of this.pendingTimeouts) {
      window.clearTimeout(id);
    }
    this.pendingTimeouts.clear();
    if (this.rainSourceNode) {
      try {
        this.rainSourceNode.stop();
      } catch {
        // Ignore already stopped
      }
    }
    if (this.fallbackRainSource) {
      try {
        this.fallbackRainSource.stop();
      } catch {
        // Ignore already stopped
      }
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
    }
  }

  private installUnlockListeners(): void {
    const onFirstGesture = () => {
      void this.unlockAudio();
    };
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('keydown', onFirstGesture, { passive: true });
  }

  private async unlockAudio(): Promise<void> {
    if (!this.audioCtx) {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;

      this.audioCtx = new AudioCtor();
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.85;
      this.masterGain.connect(this.audioCtx.destination);

      this.rainGain = this.audioCtx.createGain();
      this.rainGain.gain.value = 0;
      this.rainGain.connect(this.masterGain);
    }

    if (this.audioCtx.state === 'suspended') {
      try {
        await this.audioCtx.resume();
      } catch {
        return;
      }
    }

    if (!this.unlocked && this.audioCtx.state === 'running') {
      this.unlocked = true;
      await this.decodeLoadedAudioBuffers();
      this.ensureRainLoopRunning();
      this.updateMasterAndRainGains();
      this.emitState();
    }
  }

  private async probeAndFetchAudioFiles(): Promise<void> {
    const [hasRain, hasThunder] = await Promise.all([
      probeAssetExists(RAIN_MP3_URL),
      probeAssetExists(THUNDER_MP3_URL),
    ]);

    if (hasRain) {
      try {
        const res = await fetch(RAIN_MP3_URL, { cache: 'no-store' });
        if (res.ok) {
          this.rainRawBytes = await res.arrayBuffer();
          this.registry.setStatus('rain_loop.mp3', 'LOADED');
        } else {
          this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
        }
      } catch {
        this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
      }
    } else {
      this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
    }

    if (hasThunder) {
      try {
        const res = await fetch(THUNDER_MP3_URL, { cache: 'no-store' });
        if (res.ok) {
          this.thunderRawBytes = await res.arrayBuffer();
          this.registry.setStatus('thunder.mp3', 'LOADED');
        } else {
          this.registry.setStatus('thunder.mp3', 'FALLBACK');
        }
      } catch {
        this.registry.setStatus('thunder.mp3', 'FALLBACK');
      }
    } else {
      this.registry.setStatus('thunder.mp3', 'FALLBACK');
    }

    if (this.unlocked) {
      await this.decodeLoadedAudioBuffers();
      this.ensureRainLoopRunning();
    }
    this.emitState();
  }

  private async decodeLoadedAudioBuffers(): Promise<void> {
    if (!this.audioCtx || this.decodingStarted) return;
    this.decodingStarted = true;

    if (this.rainRawBytes && !this.rainBuffer) {
      try {
        this.rainBuffer = await this.audioCtx.decodeAudioData(this.rainRawBytes.slice(0));
      } catch (err) {
        console.warn('[StormAudio] Failed to decode rain_loop.mp3, using procedural rain:', err);
        this.registry.setStatus('rain_loop.mp3', 'FALLBACK');
      }
    }

    if (this.thunderRawBytes && !this.thunderBuffer) {
      try {
        this.thunderBuffer = await this.audioCtx.decodeAudioData(this.thunderRawBytes.slice(0));
      } catch (err) {
        console.warn('[StormAudio] Failed to decode thunder.mp3, using procedural thunder:', err);
        this.registry.setStatus('thunder.mp3', 'FALLBACK');
      }
    }

    this.decodingStarted = false;
  }

  private ensureRainLoopRunning(): void {
    if (!this.audioCtx || !this.rainGain) return;

    // If real rain_loop.mp3 is decoded, prefer it and stop any fallback loop
    if (this.rainBuffer) {
      if (this.fallbackRainSource) {
        try {
          this.fallbackRainSource.stop();
        } catch {
          // Ignore
        }
        this.fallbackRainSource = null;
      }

      if (!this.rainSourceNode) {
        const src = this.audioCtx.createBufferSource();
        src.buffer = this.rainBuffer;
        src.loop = true;
        src.connect(this.rainGain);
        src.start(0);
        this.rainSourceNode = src;
      }
      return;
    }

    // Procedural stereo filtered pink/brown noise storm rain loop fallback
    if (!this.fallbackRainSource) {
      const sampleRate = this.audioCtx.sampleRate;
      const length = sampleRate * 4;
      const buffer = this.audioCtx.createBuffer(2, length, sampleRate);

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

      const src = this.audioCtx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const bandpass = this.audioCtx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 1150;
      bandpass.Q.value = 0.55;

      src.connect(bandpass);
      bandpass.connect(this.rainGain);
      src.start(0);
      this.fallbackRainSource = src;
    }
  }

  private playThunderNow(distanceNorm: number): void {
    if (!this.audioCtx || !this.masterGain) return;

    const now = this.audioCtx.currentTime;
    const pitchVariance = 0.88 + Math.random() * 0.2; // 0.88–1.08
    const volume = 0.92 - distanceNorm * 0.56; // Closer = louder, distant = softer
    const cutoffHz = 4400 - distanceNorm * 3500; // Distant thunder loses high frequencies

    const distanceFilter = this.audioCtx.createBiquadFilter();
    distanceFilter.type = 'lowpass';
    distanceFilter.frequency.setValueAtTime(cutoffHz, now);

    const envGain = this.audioCtx.createGain();
    envGain.gain.setValueAtTime(volume, now);
    distanceFilter.connect(envGain);
    envGain.connect(this.masterGain);

    if (this.thunderBuffer) {
      const src = this.audioCtx.createBufferSource();
      src.buffer = this.thunderBuffer;
      src.playbackRate.value = pitchVariance;
      src.connect(distanceFilter);
      src.start(now);
      return;
    }

    // Procedural fallback thunder crack + rolling sub-bass rumble
    const duration = 3.8;
    const sampleRate = this.audioCtx.sampleRate;
    const buf = this.audioCtx.createBuffer(1, Math.floor(sampleRate * duration), sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;

    for (let i = 0; i < data.length; i++) {
      const t = i / sampleRate;
      const white = Math.random() * 2 - 1;
      last = (last + 0.045 * white) / 1.045;

      // Sharp initial crack + secondary rolling swells
      const crack = Math.exp(-t * 6.5) * white * 0.65;
      const rumble =
        Math.exp(-t * 0.85) *
        (0.65 + 0.35 * Math.sin(t * 7.2) * Math.cos(t * 3.1)) *
        last *
        4.2;
      data[i] = Math.max(-1, Math.min(1, crack + rumble));
    }

    const src = this.audioCtx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = pitchVariance;
    src.connect(distanceFilter);
    src.start(now);
  }

  private updateMasterAndRainGains(): void {
    if (!this.audioCtx || !this.masterGain) return;
    const now = this.audioCtx.currentTime;
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.85, now, 0.08);
    this.updateRainGain();
  }

  private updateRainGain(): void {
    if (!this.audioCtx || !this.rainGain) return;
    const now = this.audioCtx.currentTime;
    const targetRainGain = this.weather === 'STORM' && !this.muted ? 0.46 : 0.0;
    this.rainGain.gain.setTargetAtTime(targetRainGain, now, 0.65);
  }

  private emitState(): void {
    const snap = this.getSnapshot();
    for (const listener of this.stateListeners) {
      listener(snap);
    }
  }
}
