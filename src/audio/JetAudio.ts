import type * as THREE from 'three';
import type { CameraMode, CombatHudSnapshot, FlightStateSnapshot } from '../types';
import {
  type AudioCore,
  safeExpGain,
  safeExpRamp,
  safeFinite,
  safeFreq,
  safeGain,
  safeLinearRamp,
  safeQ,
  safeSetTarget,
  safeSetValue,
  safeTime,
} from './AudioCore';

/**
 * Pure Web Audio API F/A-18E Twin-F414 Jet Engine & Supersonic Carrier Ops Audio Synthesizer.
 * Shares the unified AudioCore context & master mute state with StormAudio:
 * - Zero startup pops or blasts: ALL GainNodes initialize strictly at 0.0 before connecting
 *   and fade in smoothly (~0.16s) ONLY after ctx.state === 'running' AND at least one valid
 *   flight telemetry frame has calibrated all filters/oscillators to quiet deck IDLE
 * - Continuous twin-turbine compressor whine + deep low-pass jet exhaust roar
 *   smoothly modulated by RPM, airspeed, and camera vantage
 * - Distinct low-frequency Afterburner rumble & combustion crackle above 85% throttle
 * - Supersonic Cockpit silence (>= Mach 1.0): rapidly attenuates external exhaust roar to
 *   near-silence, leaving a quiet deeply muffled structural airframe/cockpit hum
 * - Chase Mach-Cone acoustics (>= Mach 1.0): mutes external jet audio ahead of the physical
 *   Mach cone and restores roar with a crisp sonic boom when crossing back into the wake
 * - Reusable double-crack N-wave sonic boom synthesizer (`triggerSonicBoom`) with distance
 *   attenuation & speed-of-sound propagation delay (for flybys & Phase 3 AI jets)
 * - Full AudioParam NaN / Infinity / negative-frequency / negative-time guards
 */
export class JetAudio {
  private readonly audioCore: AudioCore;
  private readonly unsubRunning: () => void;

  private busGain: GainNode | null = null;
  private combatBusGain: GainNode | null = null;
  private avionicsBusGain: GainNode | null = null;
  private canopyFilter: BiquadFilterNode | null = null;

  // Phase 6A high-AoA airflow/buffet rumble & subtle pilot anti-G straining breath
  private buffetSource: AudioBufferSourceNode | null = null;
  private buffetFilter: BiquadFilterNode | null = null;
  private buffetLfo: OscillatorNode | null = null;
  private buffetLfoGain: GainNode | null = null;
  private buffetGain: GainNode | null = null;

  private gBreathSource: AudioBufferSourceNode | null = null;
  private gBreathFilter: BiquadFilterNode | null = null;
  private gBreathGain: GainNode | null = null;
  private gBreathPhase = 0;

  // Continuous external engine synthesis nodes
  private turbineOsc1: OscillatorNode | null = null;
  private turbineOsc2: OscillatorNode | null = null;
  private turbineFilter: BiquadFilterNode | null = null;
  private turbineGain: GainNode | null = null;

  private roarSource: AudioBufferSourceNode | null = null;
  private roarFilter: BiquadFilterNode | null = null;
  private roarGain: GainNode | null = null;

  private abSource: AudioBufferSourceNode | null = null;
  private abFilter: BiquadFilterNode | null = null;
  private abLfo: OscillatorNode | null = null;
  private abLfoGain: GainNode | null = null;
  private abGain: GainNode | null = null;

  // Quiet internal structural cockpit hum (persists cleanly during supersonic cockpit silence)
  private cockpitHumOsc1: OscillatorNode | null = null;
  private cockpitHumOsc2: OscillatorNode | null = null;
  private cockpitHumNoise: AudioBufferSourceNode | null = null;
  private cockpitHumFilter: BiquadFilterNode | null = null;
  private cockpitHumGain: GainNode | null = null;

  // Phase 3 M61A2 Vulcan 20mm rotary cannon "BRRRT" synthesis nodes
  private vulcanOsc1: OscillatorNode | null = null;
  private vulcanOsc2: OscillatorNode | null = null;
  private vulcanSubOsc: OscillatorNode | null = null;
  private vulcanNoise: AudioBufferSourceNode | null = null;
  private vulcanFilter: BiquadFilterNode | null = null;
  private vulcanLfo: OscillatorNode | null = null;
  private vulcanLfoGain: GainNode | null = null;
  private vulcanGain: GainNode | null = null;

  // Phase 3 AIM-9X Sidewinder IR seeker tone (low raspy growl -> steady high lock tone)
  private seekerOsc1: OscillatorNode | null = null;
  private seekerOsc2: OscillatorNode | null = null;
  private seekerLfo: OscillatorNode | null = null;
  private seekerLfoGain: GainNode | null = null;
  private seekerFilter: BiquadFilterNode | null = null;
  private seekerGain: GainNode | null = null;

  // Phase 4 Phalanx CIWS rapid 20mm rotary buzz (distance-attenuated)
  private ciwsOsc1: OscillatorNode | null = null;
  private ciwsOsc2: OscillatorNode | null = null;
  private ciwsNoise: AudioBufferSourceNode | null = null;
  private ciwsFilter: BiquadFilterNode | null = null;
  private ciwsDistLp: BiquadFilterNode | null = null;
  private ciwsLfo: OscillatorNode | null = null;
  private ciwsLfoGain: GainNode | null = null;
  private ciwsGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private brownNoiseBuffer: AudioBuffer | null = null;
  private satCurve: Float32Array<ArrayBuffer> | null = null;

  private graphBuilt = false;
  private telemetryCalibrated = false;
  private busFadeStarted = false;
  private disposed = false;

  private stallBeepCooldown = 0.75;
  private rwrBeepCooldown = 0.5;
  private startupGraceSec = 0.6;
  private prevAim120Locked = false;
  private prevHarpoonLocked = false;
  private aim120PulseTimer = 0;
  private harpoonPulseTimer = 0;
  private lastMissileLaunchMs = 0;
  private lastZuniLaunchMs = 0;
  private lastKillConfirmMs = 0;
  private lastUiHoverMs = 0;
  private lastUiConfirmMs = 0;
  private lastBombDropMs = 0;
  private lastFlarePopMs = 0;
  private lastExplosionMs = 0;
  private lastDamageImpactMs = 0;
  private lastCautionChimeMs = 0;
  private lastBulletWhizMs = 0;
  private lastGunHitMs = 0;
  private activeExplosionNodes = 0;

  constructor(audioCore: AudioCore) {
    this.audioCore = audioCore;
    this.unsubRunning = this.audioCore.onRunning((ctx, masterBus) => {
      this.handleContextRunning(ctx, masterBus);
    });
  }

  /**
   * Resets transient acoustic timers & smoothly drops AB/warning state on startup or [R] Cat 1 reset.
   */
  public reset(): void {
    this.stallBeepCooldown = 0.75;
    this.rwrBeepCooldown = 0.5;
    this.startupGraceSec = 0.45;
    this.activeExplosionNodes = 0;
    this.prevAim120Locked = false;
    this.prevHarpoonLocked = false;
    this.aim120PulseTimer = 0;
    this.harpoonPulseTimer = 0;
    this.gBreathPhase = 0;
    this.silenceCombatTones();

    const ctx = this.audioCore.getContext();
    if (!this.disposed && this.graphBuilt && ctx && ctx.state === 'running') {
      const now = safeTime(ctx);
      safeSetTarget(this.abGain?.gain, 0.0, now, 0.04);
      safeSetTarget(this.abLfoGain?.gain, 0.0, now, 0.04);
      safeSetTarget(this.ciwsGain?.gain, 0.0, now, 0.02);
      safeSetTarget(this.buffetGain?.gain, 0.0, now, 0.04);
      safeSetTarget(this.gBreathGain?.gain, 0.0, now, 0.04);
    }
  }

  /**
   * Immediately mutes Vulcan, IR seeker, and lock-tone state (menus, pause, destruction).
   */
  public silenceCombatTones(): void {
    this.prevAim120Locked = false;
    this.prevHarpoonLocked = false;
    this.aim120PulseTimer = 0;
    this.harpoonPulseTimer = 0;
    const ctx = this.audioCore.getContext();
    if (!this.disposed && this.graphBuilt && ctx && ctx.state === 'running') {
      const now = safeTime(ctx);
      safeSetTarget(this.vulcanGain?.gain, 0.0, now, 0.018);
      safeSetTarget(this.seekerGain?.gain, 0.0, now, 0.02);
    }
  }

  /**
   * Modulates continuous turbine whine, deep jet roar, afterburner crackle,
   * canopy acoustic attenuation, supersonic Mach-cone silence, and stall warning beeps.
   */
  public update(
    delta: number,
    flight: FlightStateSnapshot,
    cameraMode: CameraMode,
    cameraDistanceToJetM: number,
    aheadOfMachCone = false,
    gEffectsScale = 1.0
  ): void {
    if (this.disposed || !this.graphBuilt || !this.busGain) {
      return;
    }

    const ctx = this.audioCore.getContext();
    if (!ctx || ctx.state !== 'running' || !this.turbineOsc1 || !this.turbineOsc2) {
      return;
    }

    const dt = Math.max(0, Math.min(0.1, safeFinite(delta, 0.016)));
    if (this.startupGraceSec > 0) {
      this.startupGraceSec = Math.max(0, this.startupGraceSec - dt);
    }

    const now = safeTime(ctx);
    const isAlive = flight.phase !== 'CRASHED';
    const rpm = isAlive ? Math.max(0, Math.min(1.1, safeFinite(flight.rpm, 0.16))) : 0;
    const airspeedKts = Math.max(0, safeFinite(flight.airspeedKts, 0));
    const throttle = Math.max(0, Math.min(1.0, safeFinite(flight.throttle, 0)));
    const machNum = Math.max(0, safeFinite(flight.machNumber, 0));
    const camDist = Math.max(1, safeFinite(cameraDistanceToJetM, 25));

    const ktsNorm = Math.min(1.8, airspeedKts / 450);
    const isSupersonic = isAlive && flight.phase === 'AIRBORNE' && machNum >= 1.0;

    // Distance, canopy, and supersonic Mach-cone acoustic attenuation
    let distAtten = 1.0;
    let canopyCutoff = 16000;
    let gainTau = 0.075;

    if (cameraMode === 'COCKPIT' || cameraMode === 'TGP') {
      if (isSupersonic) {
        // Above Mach 1.0, external exhaust sound waves can no longer catch up to the cockpit:
        // rapidly (~0.18s) cut external exhaust/AB roar to near-silence
        distAtten = 0.028;
        canopyCutoff = 320;
        gainTau = 0.055;
      } else {
        // Realistic sealed cockpit acoustic muffling (warm bass, smooth whine)
        distAtten = 0.72;
        canopyCutoff = 2600;
        gainTau = 0.08;
      }
    } else if (cameraMode === 'CHASE') {
      if (isSupersonic && aheadOfMachCone) {
        // Camera orbited physically ahead of the Mach shock cone -> total external silence
        distAtten = 0.0;
        canopyCutoff = 450;
        gainTau = 0.04;
      } else {
        distAtten = 0.98;
        canopyCutoff = 12000;
        gainTau = 0.055;
      }
    } else {
      // ORBIT / PRI-FLY TOWER distance rolloff (also silent ahead of supersonic shock cone)
      if (isSupersonic && aheadOfMachCone) {
        distAtten = 0.0;
        canopyCutoff = 400;
        gainTau = 0.045;
      } else {
        distAtten = Math.max(0.06, Math.min(1.0, 42 / Math.max(24, camDist)));
        canopyCutoff = Math.max(900, 11000 * distAtten);
      }
    }

    const baseWhineHz = safeFreq(440 + rpm * 1550 + ktsNorm * 140, ctx);
    const whineHz2 = safeFreq(baseWhineHz * 1.018, ctx);
    const whineFilterHz = safeFreq(baseWhineHz * 1.2, ctx);
    const whineVol = safeGain(isAlive ? (0.025 + rpm * 0.065) * distAtten : 0);

    const roarCutoff = safeFreq(
      135 + rpm * 1250 + ktsNorm * 580 + (flight.afterburner ? 520 : 0),
      ctx
    );
    const roarVol = safeGain(
      isAlive ? (0.08 + Math.pow(rpm, 1.35) * 0.34 + ktsNorm * 0.09) * distAtten : 0
    );

    const abActive = isAlive && flight.afterburner && throttle >= 0.85;
    const abFrac = abActive ? Math.max(0.25, (throttle - 0.85) / 0.15) : 0;
    const abKick = Math.max(0, Math.min(1, safeFinite(flight.abIgnitionKick, 0)));
    const abVol = safeGain(abActive ? (0.28 + abFrac * 0.34 + abKick * 0.24) * distAtten : 0);
    const abCutoff = safeFreq(110 + abFrac * 145 + abKick * 120, ctx);
    const abLfoHz = Math.max(4, Math.min(60, 22 + abFrac * 14 + abKick * 8));
    const abLfoDepth = abActive ? 48 + abKick * 34 : 0;

    const inCockpit = (cameraMode === 'COCKPIT' || cameraMode === 'TGP') && isAlive;
    const humVol = safeGain(
      inCockpit ? (isSupersonic ? 0.052 + rpm * 0.022 : 0.018 + rpm * 0.018) : 0
    );
    const humHz1 = safeFreq(74 + rpm * 22, ctx);
    const humHz2 = safeFreq(112 + rpm * 34, ctx);
    const humFilterHz = safeFreq(isSupersonic ? 135 : 175, ctx);

    // High-AoA / high-G aerodynamic buffet rumble + subtle high-speed airflow rush
    const buffetRaw =
      isAlive && flight.phase === 'AIRBORNE' && !flight.onDeck
        ? Math.max(0, Math.min(1, safeFinite(flight.buffetIntensity, 0)))
        : 0;
    const windBase =
      inCockpit && flight.phase === 'AIRBORNE' && !flight.onDeck
        ? Math.max(0, Math.min(0.045, ((airspeedKts - 300) / 360) * 0.045))
        : 0;
    const buffetViewScale = inCockpit ? 0.26 : cameraMode === 'CHASE' ? 0.14 : 0.04 * distAtten;
    const buffetVol = safeGain(buffetRaw * buffetViewScale + windBase, 0.38);
    const buffetFreq = safeFreq(78 + buffetRaw * 76 + (windBase > 0 ? ktsNorm * 42 : 0), ctx);
    const buffetLfoHz = 11 + buffetRaw * 7;
    const buffetLfoDepth = buffetRaw * 32;

    // Subtle pilot anti-G straining / breath cue when sustained >6.5G tunnel builds
    const gTunnel =
      isAlive && flight.phase === 'AIRBORNE' && !flight.onDeck
        ? Math.max(0, Math.min(1, safeFinite(flight.gTunnelFactor, 0)))
        : 0;
    const gScale = Math.max(0, Math.min(1, safeFinite(gEffectsScale, 1.0)));
    let gBreathVol = 0;
    if (
      gTunnel > 0.12 &&
      gScale > 0.05 &&
      (cameraMode === 'COCKPIT' || cameraMode === 'CHASE')
    ) {
      this.gBreathPhase = (this.gBreathPhase + dt * 0.55) % 1.0;
      const cadence = 0.25 + 0.75 * Math.pow(Math.sin(this.gBreathPhase * Math.PI), 2);
      gBreathVol = safeGain((0.018 + gTunnel * 0.072) * cadence * gScale, 0.14);
    } else {
      this.gBreathPhase = 0;
    }

    // On first valid telemetry frame (while busGain is still 0.0!), snap parameters directly
    // to true carrier-deck IDLE state so there is zero frequency sweep or blast on fade-in!
    if (!this.telemetryCalibrated) {
      this.telemetryCalibrated = true;

      safeSetValue(this.canopyFilter?.frequency, safeFreq(canopyCutoff, ctx), now);
      safeSetValue(this.turbineOsc1.frequency, baseWhineHz, now);
      safeSetValue(this.turbineOsc2.frequency, whineHz2, now);
      safeSetValue(this.turbineFilter?.frequency, whineFilterHz, now);
      safeSetValue(this.turbineGain?.gain, whineVol, now);

      safeSetValue(this.roarFilter?.frequency, roarCutoff, now);
      safeSetValue(this.roarGain?.gain, roarVol, now);

      safeSetValue(this.abFilter?.frequency, abCutoff, now);
      safeSetValue(this.abLfo?.frequency, abLfoHz, now);
      safeSetValue(this.abLfoGain?.gain, abLfoDepth, now);
      safeSetValue(this.abGain?.gain, abVol, now);

      safeSetValue(this.cockpitHumOsc1?.frequency, humHz1, now);
      safeSetValue(this.cockpitHumOsc2?.frequency, humHz2, now);
      safeSetValue(this.cockpitHumFilter?.frequency, humFilterHz, now);
      safeSetValue(this.cockpitHumGain?.gain, humVol, now);

      safeSetValue(this.buffetFilter?.frequency, buffetFreq, now);
      safeSetValue(this.buffetLfo?.frequency, buffetLfoHz, now);
      safeSetValue(this.buffetLfoGain?.gain, buffetLfoDepth, now);
      safeSetValue(this.buffetGain?.gain, buffetVol, now);
      safeSetValue(this.gBreathGain?.gain, gBreathVol, now);
    } else {
      safeSetTarget(this.canopyFilter?.frequency, safeFreq(canopyCutoff, ctx), now, gainTau);

      // 1. Twin-F414 Compressor Turbine Whine
      safeSetTarget(this.turbineOsc1.frequency, baseWhineHz, now, 0.06);
      safeSetTarget(this.turbineOsc2.frequency, whineHz2, now, 0.06);
      safeSetTarget(this.turbineFilter?.frequency, whineFilterHz, now, 0.08);
      safeSetTarget(this.turbineGain?.gain, whineVol, now, gainTau);

      // 2. Deep Low-Pass Jet Exhaust Roar
      safeSetTarget(this.roarFilter?.frequency, roarCutoff, now, 0.07);
      safeSetTarget(this.roarGain?.gain, roarVol, now, gainTau);

      // 3. Distinct Low-Frequency Afterburner Rumble / Crackle (>= 85% throttle)
      safeSetTarget(this.abFilter?.frequency, abCutoff, now, 0.06);
      safeSetTarget(this.abLfo?.frequency, abLfoHz, now, 0.08);
      safeSetTarget(this.abLfoGain?.gain, abLfoDepth, now, 0.06);
      safeSetTarget(this.abGain?.gain, abVol, now, gainTau);

      // 4. Subtle Internal Structural Airframe / Cockpit Hum
      safeSetTarget(this.cockpitHumOsc1?.frequency, humHz1, now, 0.1);
      safeSetTarget(this.cockpitHumOsc2?.frequency, humHz2, now, 0.1);
      safeSetTarget(this.cockpitHumFilter?.frequency, humFilterHz, now, 0.08);
      safeSetTarget(this.cockpitHumGain?.gain, humVol, now, 0.07);

      // 5. High-AoA Airflow / Buffet Rumble + Anti-G Breath Cue
      safeSetTarget(this.buffetFilter?.frequency, buffetFreq, now, 0.055);
      safeSetTarget(this.buffetLfo?.frequency, buffetLfoHz, now, 0.08);
      safeSetTarget(this.buffetLfoGain?.gain, buffetLfoDepth, now, 0.06);
      safeSetTarget(this.buffetGain?.gain, buffetVol, now, 0.06);
      safeSetTarget(this.gBreathGain?.gain, gBreathVol, now, 0.08);
    }

    // Smoothly fade JetAudio bus in (~0.16s) ONLY after valid telemetry calibrated the graph!
    if (!this.busFadeStarted) {
      this.busFadeStarted = true;
      this.busGain.gain.cancelScheduledValues(now);
      safeSetValue(this.busGain.gain, 0.0, now);
      safeLinearRamp(this.busGain.gain, 0.72, now + 0.16);
    }

    // 5. Periodic F/A-18 Stall Warning Tone (suppressed during startup / reset grace window)
    if (this.stallBeepCooldown > 0) {
      this.stallBeepCooldown = Math.max(0, this.stallBeepCooldown - dt);
    }
    if (
      this.startupGraceSec <= 0 &&
      flight.stallWarning &&
      flight.phase === 'AIRBORNE' &&
      !flight.onDeck &&
      isAlive &&
      !this.audioCore.isMuted() &&
      this.stallBeepCooldown <= 0
    ) {
      this.playStallBeep();
      this.stallBeepCooldown = 0.42;
    }
  }

  /**
   * Brief deeply muffled structural airframe thump felt inside the F/A-18E cockpit
   * at the instant of punching past Mach 1.0 into supersonic quiet.
   */
  public playCockpitTransonicThump(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      this.startupGraceSec > 0 ||
      !this.graphBuilt ||
      !this.busGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted()
    ) {
      return;
    }

    const now = safeTime(ctx);
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    gain.gain.value = 0.0;

    osc.type = 'sine';
    safeSetValue(osc.frequency, safeFreq(72, ctx), now);
    safeExpRamp(osc.frequency, safeFreq(24, ctx), now + 0.24);

    filter.type = 'lowpass';
    filter.frequency.value = safeFreq(150, ctx);

    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.42, now + 0.012);
    safeExpRamp(gain.gain, 0.001, now + 0.28);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.busGain);
    osc.onended = () => {
      try {
        osc.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.3);
  }

  /**
   * Reusable authentic double-crack N-wave Sonic Boom synthesizer (for Chase Mach-cone crossings,
   * Pri-Fly tower supersonic flybys, and Phase 3 AI/enemy supersonic aircraft).
   * Synthesizes two ultra-sharp pressure cracks (~95ms apart) + rolling low-frequency thunder tail
   * with physical distance attenuation and speed-of-sound propagation delay.
   */
  public triggerSonicBoom(
    sourceWorldPos: THREE.Vector3,
    listenerWorldPos: THREE.Vector3,
    intensity = 1.0
  ): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      this.startupGraceSec > 0 ||
      !this.graphBuilt ||
      !this.busGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }

    const dist = safeFinite(sourceWorldPos.distanceTo(listenerWorldPos), 99999);
    if (dist > 12000) return;

    const cleanIntensity = Math.max(0, Math.min(1.5, safeFinite(intensity, 1.0)));
    const distAtten = Math.min(1.0, 240 / Math.max(240, dist));
    const eff = safeGain(cleanIntensity * distAtten, 1.25);
    if (eff < 0.025) return;

    const delaySec = dist < 45 ? 0 : Math.min(4.5, (dist - 45) / 340.29);
    const t0 = safeTime(ctx, delaySec);
    const dest = this.busGain;

    const scheduleCrack = (
      startTime: number,
      crackGain: number,
      subStartHz: number,
      brightHz: number
    ) => {
      if (!this.noiseBuffer) return;

      const nSrc = ctx.createBufferSource();
      nSrc.buffer = this.noiseBuffer;
      nSrc.loop = true;

      const nFilter = ctx.createBiquadFilter();
      nFilter.type = 'lowpass';
      const fStart = safeFreq(brightHz, ctx);
      nFilter.frequency.value = fStart;
      safeSetValue(nFilter.frequency, fStart, startTime);
      safeExpRamp(nFilter.frequency, safeFreq(160, ctx), startTime + 0.14);

      const nGain = ctx.createGain();
      nGain.gain.value = 0.0;
      safeSetValue(nGain.gain, 0.0, startTime);
      safeLinearRamp(nGain.gain, safeGain(0.88 * crackGain, 1.2), startTime + 0.004);
      safeExpRamp(nGain.gain, safeExpGain(0.0008), startTime + 0.16);

      nSrc.connect(nFilter);
      nFilter.connect(nGain);
      nGain.connect(dest);
      nSrc.onended = () => {
        try {
          nSrc.disconnect();
          nFilter.disconnect();
          nGain.disconnect();
        } catch {
          // Ignore
        }
      };
      nSrc.start(startTime);
      nSrc.stop(startTime + 0.18);

      const subOsc = ctx.createOscillator();
      subOsc.type = 'triangle';
      safeSetValue(subOsc.frequency, safeFreq(subStartHz, ctx), startTime);
      safeExpRamp(subOsc.frequency, safeFreq(22, ctx), startTime + 0.22);

      const subGain = ctx.createGain();
      subGain.gain.value = 0.0;
      safeSetValue(subGain.gain, 0.0, startTime);
      safeLinearRamp(subGain.gain, safeGain(0.82 * crackGain, 1.2), startTime + 0.005);
      safeExpRamp(subGain.gain, safeExpGain(0.0008), startTime + 0.25);

      subOsc.connect(subGain);
      subGain.connect(dest);
      subOsc.onended = () => {
        try {
          subOsc.disconnect();
          subGain.disconnect();
        } catch {
          // Ignore
        }
      };
      subOsc.start(startTime);
      subOsc.stop(startTime + 0.27);
    };

    const airBright = Math.max(650, 3200 * distAtten);

    // Double-crack N-wave (bow shock + tail shock ~95ms apart)
    scheduleCrack(t0, eff, 98, airBright);
    scheduleCrack(t0 + 0.095, eff * 0.88, 82, airBright * 0.85);

    // Rolling low-frequency atmospheric thunder tail following the double crack
    const tailSrc = ctx.createBufferSource();
    tailSrc.buffer = this.noiseBuffer;
    tailSrc.loop = true;

    const tailFilter = ctx.createBiquadFilter();
    tailFilter.type = 'lowpass';
    tailFilter.Q.value = safeQ(1.1);
    const tailStartHz = safeFreq(Math.max(180, 320 * distAtten), ctx);
    tailFilter.frequency.value = tailStartHz;
    safeSetValue(tailFilter.frequency, tailStartHz, t0 + 0.05);
    safeExpRamp(tailFilter.frequency, safeFreq(48, ctx), t0 + 1.85);

    const tailGain = ctx.createGain();
    tailGain.gain.value = 0.0;
    safeSetValue(tailGain.gain, 0.0, t0 + 0.04);
    safeLinearRamp(tailGain.gain, safeGain(0.46 * eff, 1.0), t0 + 0.14);
    safeExpRamp(tailGain.gain, safeExpGain(0.0008), t0 + 1.9);

    tailSrc.connect(tailFilter);
    tailFilter.connect(tailGain);
    tailGain.connect(dest);
    tailSrc.onended = () => {
      try {
        tailSrc.disconnect();
        tailFilter.disconnect();
        tailGain.disconnect();
      } catch {
        // Ignore
      }
    };
    tailSrc.start(t0 + 0.04);
    tailSrc.stop(t0 + 1.95);
  }

  /**
   * Pressurized steam catapult launch whoosh + heavy shuttle release thump (~2.3s).
   */
  public playCatapultLaunch(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.busGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const now = safeTime(ctx);
    const dest = this.busGain;

    // 1. Heavy hydraulic holdback-bar release thump (pop-free 4ms attack)
    const thumpOsc = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thumpGain.gain.value = 0.0;
    thumpOsc.type = 'triangle';
    safeSetValue(thumpOsc.frequency, safeFreq(92, ctx), now);
    safeExpRamp(thumpOsc.frequency, safeFreq(28, ctx), now + 0.32);
    safeSetValue(thumpGain.gain, 0.0, now);
    safeLinearRamp(thumpGain.gain, 0.65, now + 0.004);
    safeExpRamp(thumpGain.gain, 0.001, now + 0.38);
    thumpOsc.connect(thumpGain);
    thumpGain.connect(dest);
    thumpOsc.onended = () => {
      try {
        thumpOsc.disconnect();
        thumpGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thumpOsc.start(now);
    thumpOsc.stop(now + 0.4);

    // 2. High-pressure steam catapult stroke whoosh sweeping over 2.3s
    const steamSrc = ctx.createBufferSource();
    steamSrc.buffer = this.noiseBuffer;
    steamSrc.loop = true;

    const steamBand = ctx.createBiquadFilter();
    steamBand.type = 'bandpass';
    steamBand.Q.value = safeQ(0.9);
    steamBand.frequency.value = safeFreq(340, ctx);
    safeSetValue(steamBand.frequency, safeFreq(340, ctx), now);
    safeExpRamp(steamBand.frequency, safeFreq(1650, ctx), now + 1.45);
    safeExpRamp(steamBand.frequency, safeFreq(480, ctx), now + 2.45);

    const steamGain = ctx.createGain();
    steamGain.gain.value = 0.0;
    safeSetValue(steamGain.gain, 0.0, now);
    safeLinearRamp(steamGain.gain, 0.42, now + 0.14);
    safeSetValue(steamGain.gain, 0.38, now + 1.9);
    safeExpRamp(steamGain.gain, 0.001, now + 2.55);

    steamSrc.connect(steamBand);
    steamBand.connect(steamGain);
    steamGain.connect(dest);
    steamSrc.onended = () => {
      try {
        steamSrc.disconnect();
        steamBand.disconnect();
        steamGain.disconnect();
      } catch {
        // Ignore
      }
    };
    steamSrc.start(now);
    steamSrc.stop(now + 2.6);
  }

  /**
   * Authentic mechanical clunk + brief hydraulic servo for gear, flaps, tailhook, or airbrake.
   */
  public playMechanicalClunk(kind: 'gear' | 'flaps' | 'hook' | 'brake'): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.busGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted()
    ) {
      return;
    }
    const now = safeTime(ctx);
    const dest = this.busGain;

    const clunkFreq = kind === 'gear' ? 110 : kind === 'hook' ? 145 : kind === 'brake' ? 185 : 220;
    const clunkOsc = ctx.createOscillator();
    const clunkGain = ctx.createGain();
    clunkGain.gain.value = 0.0;
    clunkOsc.type = 'triangle';
    safeSetValue(clunkOsc.frequency, safeFreq(clunkFreq, ctx), now);
    safeExpRamp(clunkOsc.frequency, safeFreq(36, ctx), now + 0.11);
    safeSetValue(clunkGain.gain, 0.0, now);
    safeLinearRamp(clunkGain.gain, 0.32, now + 0.004);
    safeExpRamp(clunkGain.gain, 0.001, now + 0.13);
    clunkOsc.connect(clunkGain);
    clunkGain.connect(dest);
    clunkOsc.onended = () => {
      try {
        clunkOsc.disconnect();
        clunkGain.disconnect();
      } catch {
        // Ignore
      }
    };
    clunkOsc.start(now);
    clunkOsc.stop(now + 0.15);

    // Subtle hydraulic actuator whir
    const servoOsc = ctx.createOscillator();
    const servoGain = ctx.createGain();
    servoGain.gain.value = 0.0;
    servoOsc.type = 'sawtooth';
    safeSetValue(servoOsc.frequency, safeFreq(280, ctx), now + 0.04);
    safeLinearRamp(servoOsc.frequency, safeFreq(kind === 'gear' ? 360 : 320, ctx), now + 0.34);

    const servoFilter = ctx.createBiquadFilter();
    servoFilter.type = 'bandpass';
    servoFilter.frequency.value = safeFreq(620, ctx);
    servoFilter.Q.value = safeQ(3.0);

    safeSetValue(servoGain.gain, 0.0, now + 0.04);
    safeLinearRamp(servoGain.gain, 0.055, now + 0.09);
    safeExpRamp(servoGain.gain, 0.001, now + 0.38);

    servoOsc.connect(servoFilter);
    servoFilter.connect(servoGain);
    servoGain.connect(dest);
    servoOsc.onended = () => {
      try {
        servoOsc.disconnect();
        servoFilter.disconnect();
        servoGain.disconnect();
      } catch {
        // Ignore
      }
    };
    servoOsc.start(now + 0.04);
    servoOsc.stop(now + 0.4);
  }

  /**
   * Heavy carrier landing touchdown thud + arresting wire cable runout tension zip.
   */
  public playWireTrap(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.busGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const now = safeTime(ctx);
    const dest = this.busGain;

    // 1. Slamming tire/deck impact thud
    const thud = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thudGain.gain.value = 0.0;
    thud.type = 'sine';
    safeSetValue(thud.frequency, safeFreq(105, ctx), now);
    safeExpRamp(thud.frequency, safeFreq(24, ctx), now + 0.28);
    safeSetValue(thudGain.gain, 0.0, now);
    safeLinearRamp(thudGain.gain, 0.75, now + 0.004);
    safeExpRamp(thudGain.gain, 0.001, now + 0.32);
    thud.connect(thudGain);
    thudGain.connect(dest);
    thud.onended = () => {
      try {
        thud.disconnect();
        thudGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thud.start(now);
    thud.stop(now + 0.34);

    // 2. Steel arresting wire tension spool-out screech/zip over ~1.8s
    const wireSrc = ctx.createBufferSource();
    wireSrc.buffer = this.noiseBuffer;
    wireSrc.loop = true;

    const wireFilter = ctx.createBiquadFilter();
    wireFilter.type = 'bandpass';
    wireFilter.Q.value = safeQ(4.2);
    wireFilter.frequency.value = safeFreq(980, ctx);
    safeSetValue(wireFilter.frequency, safeFreq(980, ctx), now + 0.04);
    safeExpRamp(wireFilter.frequency, safeFreq(220, ctx), now + 1.85);

    const wireGain = ctx.createGain();
    wireGain.gain.value = 0.0;
    safeSetValue(wireGain.gain, 0.0, now + 0.04);
    safeLinearRamp(wireGain.gain, 0.28, now + 0.14);
    safeExpRamp(wireGain.gain, 0.001, now + 1.9);

    wireSrc.connect(wireFilter);
    wireFilter.connect(wireGain);
    wireGain.connect(dest);
    wireSrc.onended = () => {
      try {
        wireSrc.disconnect();
        wireFilter.disconnect();
        wireGain.disconnect();
      } catch {
        // Ignore
      }
    };
    wireSrc.start(now + 0.04);
    wireSrc.stop(now + 1.95);
  }

  /**
   * Ocean splashdown burst or deck crash impact sound.
   */
  public playCrash(isWater: boolean): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const now = safeTime(ctx);
    const dest = this.combatBusGain;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const startHz = safeFreq(isWater ? 1900 : 880, ctx);
    filter.frequency.value = startHz;
    safeSetValue(filter.frequency, startHz, now);
    safeExpRamp(filter.frequency, safeFreq(140, ctx), now + (isWater ? 1.8 : 1.1));

    const gain = ctx.createGain();
    gain.gain.value = 0.0;
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.65, now + 0.005);
    safeExpRamp(gain.gain, 0.001, now + (isWater ? 1.95 : 1.2));

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + 2.0);
  }

  /**
   * Modulates M61A2 Vulcan "BRRRT" cannon gate, AIM-9X IR seeker tone (growl -> lock),
   * AIM-120 radar lock chirp/pulse, HARPOON naval lock chime, and RWR warning chirps.
   * Works in ALL active flight views (COCKPIT, CHASE, TGP).
   */
  public updateCombatAudio(
    delta: number,
    combat: CombatHudSnapshot,
    flight: FlightStateSnapshot,
    cameraMode: CameraMode = 'COCKPIT'
  ): void {
    if (this.disposed || !this.graphBuilt || !this.busGain) {
      return;
    }
    const ctx = this.audioCore.getContext();
    if (!ctx || ctx.state !== 'running') {
      return;
    }

    const dt = Math.max(0, Math.min(0.1, safeFinite(delta, 0.016)));
    const now = safeTime(ctx);
    const muted = this.audioCore.isMuted();
    const isAirborne = flight.phase === 'AIRBORNE' && !flight.onDeck;
    const isChase = cameraMode === 'CHASE';

    // 1. M61A2 Vulcan 20mm rotary cannon "BRRRT" gate
    const vulcanActive = !muted && isAirborne && combat.vulcanFiring;
    safeSetTarget(
      this.vulcanGain?.gain,
      vulcanActive ? 0.36 : 0.0,
      now,
      vulcanActive ? 0.008 : 0.032
    );

    // 1b. Phalanx CIWS rapid rotary buzz (distance-attenuated)
    const ciwsDist = safeFinite(combat.ciwsNearestDistM, 99999);
    const ciwsHeard = !muted && combat.ciwsActive && ciwsDist < 3600;
    if (ciwsHeard) {
      const df = Math.max(0, Math.min(1, 1 - ciwsDist / 3600));
      const gain = safeGain(0.04 + 0.3 * df * df, 0.4);
      const cutoff = safeFreq(650 + 3550 * df, ctx);
      safeSetTarget(this.ciwsDistLp?.frequency, cutoff, now, 0.04);
      safeSetTarget(this.ciwsGain?.gain, gain, now, 0.015);
    } else {
      safeSetTarget(this.ciwsGain?.gain, 0.0, now, 0.035);
    }

    // 2. AIM-9X Sidewinder IR seeker tone (clearly audible in COCKPIT, CHASE, and TGP)
    const seekerActive =
      !muted &&
      isAirborne &&
      combat.weaponMode === 'AIM-9X' &&
      (combat.infiniteAmmo || combat.aim9xAmmo > 0);
    if (seekerActive) {
      if (combat.irSeekerLocked) {
        safeSetTarget(this.seekerOsc1?.frequency, safeFreq(1580, ctx), now, 0.018);
        safeSetTarget(this.seekerOsc2?.frequency, safeFreq(1585, ctx), now, 0.018);
        safeSetTarget(this.seekerLfoGain?.gain, 0.0, now, 0.015);
        safeSetTarget(this.seekerFilter?.frequency, safeFreq(1720, ctx), now, 0.02);
        safeSetTarget(this.seekerGain?.gain, isChase ? 0.19 : 0.155, now, 0.02);
      } else {
        safeSetTarget(this.seekerOsc1?.frequency, safeFreq(470, ctx), now, 0.028);
        safeSetTarget(this.seekerOsc2?.frequency, safeFreq(506, ctx), now, 0.028);
        safeSetTarget(this.seekerLfo?.frequency, 36, now, 0.028);
        safeSetTarget(this.seekerLfoGain?.gain, 68, now, 0.022);
        safeSetTarget(this.seekerFilter?.frequency, safeFreq(840, ctx), now, 0.028);
        safeSetTarget(this.seekerGain?.gain, isChase ? 0.14 : 0.11, now, 0.03);
      }
    } else {
      safeSetTarget(this.seekerGain?.gain, 0.0, now, 0.025);
    }

    // 2b. AIM-120 AMRAAM radar lock chirp & steady confirmation pulse
    const aim120Locked =
      !muted &&
      isAirborne &&
      combat.weaponMode === 'AIM-120' &&
      combat.lockedBanditId !== null &&
      combat.lockedInRange &&
      (combat.infiniteAmmo || combat.aim120Ammo > 0);
    if (aim120Locked) {
      if (!this.prevAim120Locked) {
        this.playLockTone(1120, 1480, 0.09, isChase ? 0.13 : 0.105);
        this.aim120PulseTimer = 0.68;
      } else {
        this.aim120PulseTimer -= dt;
        if (this.aim120PulseTimer <= 0) {
          this.playLockTone(1240, 1240, 0.045, isChase ? 0.075 : 0.06);
          this.aim120PulseTimer = 0.68;
        }
      }
    } else {
      this.aim120PulseTimer = 0;
    }
    this.prevAim120Locked = aim120Locked;

    // 2c. AGM-84 HARPOON naval lock chime & periodic ready pip
    const harpoonLocked =
      !muted &&
      isAirborne &&
      combat.weaponMode === 'HARPOON' &&
      combat.lockedShipId !== null &&
      combat.lockedShipInRange &&
      (combat.infiniteAmmo || combat.harpoonAmmo > 0);
    if (harpoonLocked) {
      if (!this.prevHarpoonLocked) {
        this.playLockTone(860, 1320, 0.14, isChase ? 0.13 : 0.105);
        this.harpoonPulseTimer = 1.15;
      } else {
        this.harpoonPulseTimer -= dt;
        if (this.harpoonPulseTimer <= 0) {
          this.playLockTone(980, 980, 0.05, isChase ? 0.072 : 0.058);
          this.harpoonPulseTimer = 1.15;
        }
      }
    } else {
      this.harpoonPulseTimer = 0;
    }
    this.prevHarpoonLocked = harpoonLocked;

    // 3. RWR Lock & Accelerating Incoming Missile Warning Chirp
    if (this.rwrBeepCooldown > 0) {
      this.rwrBeepCooldown = Math.max(0, this.rwrBeepCooldown - dt);
    }
    if (!muted && isAirborne && this.rwrBeepCooldown <= 0) {
      if (combat.missileWarning) {
        this.playRwrChirp(true);
        const distNorm = Math.max(0, Math.min(1, safeFinite(combat.nearestThreatDistM, 5500) / 5500));
        this.rwrBeepCooldown = 0.085 + distNorm * 0.335;
      } else if (combat.rwrLockedByEnemy) {
        this.playRwrChirp(false);
        this.rwrBeepCooldown = 0.78;
      }
    }
  }

  private playLockTone(f1: number, f2: number, dur: number, peakGain: number): void {
    const ctx = this.audioCore.getContext();
    if (!ctx || ctx.state !== 'running' || !this.avionicsBusGain) return;
    const now = safeTime(ctx);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    gain.gain.value = 0.0;
    safeSetValue(osc.frequency, safeFreq(f1, ctx), now);
    if (f2 !== f1) {
      safeSetValue(osc.frequency, safeFreq(f2, ctx), now + dur * 0.45);
    }
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, safeGain(peakGain, 0.25), now + 0.005);
    safeSetValue(gain.gain, safeGain(peakGain * 0.9, 0.25), now + dur * 0.78);
    safeExpRamp(gain.gain, safeExpGain(0.001), now + dur);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = safeFreq((f1 + f2) * 0.5, ctx);
    bp.Q.value = safeQ(2.2);

    osc.connect(bp);
    bp.connect(gain);
    gain.connect(this.avionicsBusGain);
    osc.onended = () => {
      try {
        osc.disconnect();
        bp.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /**
   * Rocket motor ignition crack + bandpass noise whoosh for AIM-9X / AIM-120 / AGM-84 HARPOON launch.
   */
  public playMissileLaunch(kind: 'AIM-9X' | 'AIM-120' | 'HARPOON'): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastMissileLaunchMs < 100) return;
    this.lastMissileLaunchMs = nowMs;

    const now = safeTime(ctx);
    const dest = this.combatBusGain;
    const isAmraam = kind === 'AIM-120';
    const isHarpoon = kind === 'HARPOON';

    // 1. Sub ignition thump
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thumpGain.gain.value = 0.0;
    thump.type = 'triangle';
    safeSetValue(thump.frequency, safeFreq(isHarpoon ? 86 : isAmraam ? 118 : 142, ctx), now);
    safeExpRamp(
      thump.frequency,
      safeFreq(isHarpoon ? 22 : 28, ctx),
      now + (isHarpoon ? 0.48 : isAmraam ? 0.32 : 0.24)
    );
    safeSetValue(thumpGain.gain, 0.0, now);
    safeLinearRamp(thumpGain.gain, isHarpoon ? 0.72 : isAmraam ? 0.62 : 0.48, now + 0.006);
    safeExpRamp(thumpGain.gain, safeExpGain(0.001), now + (isHarpoon ? 0.52 : 0.36));
    thump.connect(thumpGain);
    thumpGain.connect(dest);
    thump.onended = () => {
      try {
        thump.disconnect();
        thumpGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thump.start(now);
    thump.stop(now + (isHarpoon ? 0.55 : 0.38));

    // 2. Bandpass noise rocket/booster roar
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = safeQ(isHarpoon ? 0.78 : 0.95);
    const fStart = safeFreq(isHarpoon ? 1400 : isAmraam ? 2100 : 2500, ctx);
    filter.frequency.value = fStart;
    safeSetValue(filter.frequency, fStart, now);
    safeExpRamp(
      filter.frequency,
      safeFreq(isHarpoon ? 240 : 340, ctx),
      now + (isHarpoon ? 1.65 : 1.15)
    );

    const gain = ctx.createGain();
    gain.gain.value = 0.0;
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, isHarpoon ? 0.58 : isAmraam ? 0.48 : 0.4, now + (isHarpoon ? 0.04 : 0.025));
    safeExpRamp(gain.gain, safeExpGain(0.001), now + (isHarpoon ? 1.7 : 1.18));

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + (isHarpoon ? 1.74 : 1.22));
  }

  /**
   * Punchy solid-rocket ignition whoosh-roar for LAU-10 ZUNI 127mm rockets (60ms debounce for ripple fire).
   */
  public playZuniLaunch(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastZuniLaunchMs < 60) return;
    this.lastZuniLaunchMs = nowMs;

    const now = safeTime(ctx);
    const dest = this.combatBusGain;

    // 1. Crisp ignition punch
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thumpGain.gain.value = 0.0;
    thump.type = 'triangle';
    safeSetValue(thump.frequency, safeFreq(160, ctx), now);
    safeExpRamp(thump.frequency, safeFreq(42, ctx), now + 0.14);
    safeSetValue(thumpGain.gain, 0.0, now);
    safeLinearRamp(thumpGain.gain, 0.36, now + 0.005);
    safeExpRamp(thumpGain.gain, safeExpGain(0.001), now + 0.16);
    thump.connect(thumpGain);
    thumpGain.connect(dest);
    thump.onended = () => {
      try {
        thump.disconnect();
        thumpGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thump.start(now);
    thump.stop(now + 0.18);

    // 2. Bandpass noise solid-rocket whoosh
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = safeQ(1.1);
    safeSetValue(filter.frequency, safeFreq(2400, ctx), now);
    safeExpRamp(filter.frequency, safeFreq(480, ctx), now + 0.42);

    const gain = ctx.createGain();
    gain.gain.value = 0.0;
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.38, now + 0.015);
    safeExpRamp(gain.gain, safeExpGain(0.001), now + 0.44);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + 0.46);
  }

  /**
   * Low-pitched heavy pylon ejector-rack clunk + brief descending aerodynamic bomb whistle for MK-83 release.
   */
  public playBombRelease(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastBombDropMs < 110) return;
    this.lastBombDropMs = nowMs;

    const now = safeTime(ctx);
    const dest = this.combatBusGain;

    // 1. Heavy BRU-32 ejector-rack clunk (165 -> 36 Hz)
    const thud = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thud.type = 'triangle';
    thudGain.gain.value = 0.0;
    safeSetValue(thud.frequency, safeFreq(165, ctx), now);
    safeExpRamp(thud.frequency, safeFreq(36, ctx), now + 0.14);
    safeSetValue(thudGain.gain, 0.0, now);
    safeLinearRamp(thudGain.gain, 0.52, now + 0.004);
    safeExpRamp(thudGain.gain, safeExpGain(0.001), now + 0.17);
    thud.connect(thudGain);
    thudGain.connect(dest);
    thud.onended = () => {
      try {
        thud.disconnect();
        thudGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thud.start(now);
    thud.stop(now + 0.19);

    // 1b. Crisp metallic hook release snap
    const snap = ctx.createOscillator();
    const snapGain = ctx.createGain();
    snap.type = 'square';
    snapGain.gain.value = 0.0;
    safeSetValue(snap.frequency, safeFreq(640, ctx), now + 0.012);
    safeExpRamp(snap.frequency, safeFreq(190, ctx), now + 0.055);
    const snapLp = ctx.createBiquadFilter();
    snapLp.type = 'lowpass';
    snapLp.frequency.value = safeFreq(1400, ctx);
    safeSetValue(snapGain.gain, 0.0, now + 0.012);
    safeLinearRamp(snapGain.gain, 0.14, now + 0.015);
    safeExpRamp(snapGain.gain, safeExpGain(0.001), now + 0.065);
    snap.connect(snapLp);
    snapLp.connect(snapGain);
    snapGain.connect(dest);
    snap.onended = () => {
      try {
        snap.disconnect();
        snapLp.disconnect();
        snapGain.disconnect();
      } catch {
        // Ignore
      }
    };
    snap.start(now + 0.012);
    snap.stop(now + 0.08);

    // 2. Descending aerodynamic release rush / whistle (980 -> 340 Hz)
    const whistle = ctx.createBufferSource();
    whistle.buffer = this.noiseBuffer;
    whistle.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = safeQ(4.8);
    bp.frequency.value = safeFreq(980, ctx);
    safeSetValue(bp.frequency, safeFreq(980, ctx), now + 0.04);
    safeExpRamp(bp.frequency, safeFreq(340, ctx), now + 0.72);

    const wGain = ctx.createGain();
    wGain.gain.value = 0.0;
    safeSetValue(wGain.gain, 0.0, now + 0.04);
    safeLinearRamp(wGain.gain, 0.16, now + 0.09);
    safeExpRamp(wGain.gain, safeExpGain(0.001), now + 0.76);

    whistle.connect(bp);
    bp.connect(wGain);
    wGain.connect(dest);
    whistle.onended = () => {
      try {
        whistle.disconnect();
        bp.disconnect();
        wGain.disconnect();
      } catch {
        // Ignore
      }
    };
    whistle.start(now + 0.04);
    whistle.stop(now + 0.8);
  }

  /**
   * Distant/close heavy naval detonation boom with optional ocean water-geyser cascade layer.
   */
  /**
   * Unified speed-of-sound explosion acoustic model:
   * - Exact propagation delay: d / 343.0 m/s
   * - Hard cutoff at 9,500 m (silently skips distant hits)
   * - 3-tier distance lowpass muffling & gain fade
   */
  private computeExplosionAcoustics(
    distM: number
  ): { delaySec: number; lpHz: number; gain: number; crackGain: number } | null {
    if (!Number.isFinite(distM) || distM > 9500) return null;
    const delaySec = Math.max(0, distM) / 343.0;
    let lpHz: number;
    let gain: number;
    let crackGain: number;
    if (distM < 300) {
      const t = Math.max(0, distM) / 300;
      lpHz = 4900 + (4200 - 4900) * t;
      gain = 1.0 + (0.85 - 1.0) * t;
      crackGain = 0.85 + (0.45 - 0.85) * t;
    } else if (distM < 3000) {
      const t = (distM - 300) / 2700;
      lpHz = 1800 + (900 - 1800) * t;
      gain = 0.76 + (0.28 - 0.76) * Math.pow(t, 0.85);
      crackGain = 0.28 * (1 - t);
    } else {
      const t = (distM - 3000) / 6500;
      lpHz = 500 + (220 - 500) * t;
      gain = 0.26 * (1 - Math.pow(t, 1.15));
      crackGain = 0;
    }
    if (gain <= 0.004) return null;
    return { delaySec, lpHz, gain, crackGain };
  }

  public playNavalExplosion(
    sourceWorldPos: THREE.Vector3,
    listenerWorldPos: THREE.Vector3,
    intensity = 1.2,
    isWaterGeyser = false
  ): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }

    const dist = safeFinite(sourceWorldPos.distanceTo(listenerWorldPos), 99999);
    const ac = this.computeExplosionAcoustics(dist);
    if (!ac) return;

    if (this.activeExplosionNodes >= 10) return;
    const nowMs = performance.now();
    if (this.activeExplosionNodes >= 5 && nowMs - this.lastExplosionMs < 35) return;
    this.lastExplosionMs = nowMs;

    const cleanIntensity = Math.max(0, Math.min(1.6, safeFinite(intensity, 1.2)));
    const eff = safeGain(cleanIntensity * ac.gain, 1.35);
    if (eff < 0.008) return;

    const t0 = safeTime(ctx, ac.delaySec);
    const dest = this.combatBusGain;
    this.activeExplosionNodes += 1;

    // Layer 1: Sub-bass pressure wave (78 -> 20 Hz) through soft saturation waveshaper
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    subGain.gain.value = 0.0;
    safeSetValue(sub.frequency, safeFreq(78, ctx), t0);
    safeExpRamp(sub.frequency, safeFreq(20, ctx), t0 + 0.85);
    safeSetValue(subGain.gain, 0.0, t0);
    safeLinearRamp(subGain.gain, safeGain(0.95 * eff, 1.3), t0 + 0.008);
    safeExpRamp(subGain.gain, safeExpGain(0.001), t0 + 0.96);
    if (this.satCurve) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = this.satCurve;
      shaper.oversample = '2x';
      sub.connect(shaper);
      shaper.connect(subGain);
      subGain.connect(dest);
      sub.onended = () => {
        try {
          sub.disconnect();
          shaper.disconnect();
          subGain.disconnect();
        } catch {
          // Ignore
        }
      };
    } else {
      sub.connect(subGain);
      subGain.connect(dest);
      sub.onended = () => {
        try {
          sub.disconnect();
          subGain.disconnect();
        } catch {
          // Ignore
        }
      };
    }
    sub.start(t0);
    sub.stop(t0 + 1.0);

    // Layer 2: Close-range shock crack (< 600 m)
    if (dist < 600 && ac.crackGain > 0.02) {
      const crackSrc = ctx.createBufferSource();
      crackSrc.buffer = this.noiseBuffer;
      crackSrc.loop = true;

      const crackBp = ctx.createBiquadFilter();
      crackBp.type = 'bandpass';
      crackBp.Q.value = safeQ(0.9);
      crackBp.frequency.value = safeFreq(2200, ctx);
      safeSetValue(crackBp.frequency, safeFreq(2200, ctx), t0);
      safeExpRamp(crackBp.frequency, safeFreq(620, ctx), t0 + 0.16);

      const crackGain = ctx.createGain();
      crackGain.gain.value = 0.0;
      safeSetValue(crackGain.gain, 0.0, t0);
      safeLinearRamp(crackGain.gain, safeGain(ac.crackGain * eff * 0.68, 1.0), t0 + 0.002);
      safeExpRamp(crackGain.gain, safeExpGain(0.001), t0 + 0.18);

      crackSrc.connect(crackBp);
      crackBp.connect(crackGain);
      crackGain.connect(dest);
      crackSrc.onended = () => {
        try {
          crackSrc.disconnect();
          crackBp.disconnect();
          crackGain.disconnect();
        } catch {
          // Ignore
        }
      };
      crackSrc.start(t0);
      crackSrc.stop(t0 + 0.2);
    }

    // Layer 3a: Deep rolling brown-noise ocean blast roar (3.6s)
    const brownSrc = ctx.createBufferSource();
    brownSrc.buffer = this.brownNoiseBuffer ?? this.noiseBuffer;
    brownSrc.loop = true;

    const brownLp = ctx.createBiquadFilter();
    brownLp.type = 'lowpass';
    const startHz = safeFreq(ac.lpHz, ctx);
    brownLp.frequency.value = startHz;
    safeSetValue(brownLp.frequency, startHz, t0);
    safeExpRamp(brownLp.frequency, safeFreq(Math.max(45, ac.lpHz * 0.14), ctx), t0 + 3.5);

    const brownGain = ctx.createGain();
    brownGain.gain.value = 0.0;
    safeSetValue(brownGain.gain, 0.0, t0);
    safeLinearRamp(brownGain.gain, safeGain(0.86 * eff, 1.25), t0 + 0.02);
    safeExpRamp(brownGain.gain, safeExpGain(0.001), t0 + 3.6);

    brownSrc.connect(brownLp);
    brownLp.connect(brownGain);
    brownGain.connect(dest);
    brownSrc.onended = () => {
      this.activeExplosionNodes = Math.max(0, this.activeExplosionNodes - 1);
      try {
        brownSrc.disconnect();
        brownLp.disconnect();
        brownGain.disconnect();
      } catch {
        // Ignore
      }
    };
    brownSrc.start(t0);
    brownSrc.stop(t0 + 3.65);

    // Layer 3b: Pink/white mid-body crackle (2.4s)
    const midSrc = ctx.createBufferSource();
    midSrc.buffer = this.noiseBuffer;
    midSrc.loop = true;

    const midLp = ctx.createBiquadFilter();
    midLp.type = 'lowpass';
    const midStartHz = safeFreq(Math.max(120, ac.lpHz * 0.85), ctx);
    midLp.frequency.value = midStartHz;
    safeSetValue(midLp.frequency, midStartHz, t0);
    safeExpRamp(midLp.frequency, safeFreq(90, ctx), t0 + 2.35);

    const midGain = ctx.createGain();
    midGain.gain.value = 0.0;
    safeSetValue(midGain.gain, 0.0, t0);
    safeLinearRamp(midGain.gain, safeGain(0.52 * eff, 1.0), t0 + 0.012);
    safeExpRamp(midGain.gain, safeExpGain(0.001), t0 + 2.4);

    midSrc.connect(midLp);
    midLp.connect(midGain);
    midGain.connect(dest);
    midSrc.onended = () => {
      try {
        midSrc.disconnect();
        midLp.disconnect();
        midGain.disconnect();
      } catch {
        // Ignore
      }
    };
    midSrc.start(t0);
    midSrc.stop(t0 + 2.45);

    // Layer 4: Rushing water-geyser cascade OR subtle metallic hull crunch
    if (isWaterGeyser) {
      const wSrc = ctx.createBufferSource();
      wSrc.buffer = this.noiseBuffer;
      wSrc.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = safeQ(1.0);
      bp.frequency.value = safeFreq(2100, ctx);
      safeSetValue(bp.frequency, safeFreq(2100, ctx), t0 + 0.06);
      safeExpRamp(bp.frequency, safeFreq(240, ctx), t0 + 2.2);

      const wGain = ctx.createGain();
      wGain.gain.value = 0.0;
      safeSetValue(wGain.gain, 0.0, t0 + 0.06);
      safeLinearRamp(wGain.gain, safeGain(0.46 * eff, 0.9), t0 + 0.14);
      safeExpRamp(wGain.gain, safeExpGain(0.001), t0 + 2.26);

      wSrc.connect(bp);
      bp.connect(wGain);
      wGain.connect(dest);
      wSrc.onended = () => {
        try {
          wSrc.disconnect();
          bp.disconnect();
          wGain.disconnect();
        } catch {
          // Ignore
        }
      };
      wSrc.start(t0 + 0.06);
      wSrc.stop(t0 + 2.3);
    } else if (dist < 3200) {
      const hullOsc = ctx.createOscillator();
      hullOsc.type = 'sawtooth';
      safeSetValue(hullOsc.frequency, safeFreq(420, ctx), t0 + 0.03);
      safeExpRamp(hullOsc.frequency, safeFreq(140, ctx), t0 + 0.36);

      const hullBp = ctx.createBiquadFilter();
      hullBp.type = 'bandpass';
      hullBp.Q.value = safeQ(2.4);
      hullBp.frequency.value = safeFreq(620, ctx);

      const hullGain = ctx.createGain();
      hullGain.gain.value = 0.0;
      safeSetValue(hullGain.gain, 0.0, t0 + 0.03);
      safeLinearRamp(hullGain.gain, safeGain(0.16 * eff, 0.45), t0 + 0.045);
      safeExpRamp(hullGain.gain, safeExpGain(0.001), t0 + 0.38);

      hullOsc.connect(hullBp);
      hullBp.connect(hullGain);
      hullGain.connect(dest);
      hullOsc.onended = () => {
        try {
          hullOsc.disconnect();
          hullBp.disconnect();
          hullGain.disconnect();
        } catch {
          // Ignore
        }
      };
      hullOsc.start(t0 + 0.03);
      hullOsc.stop(t0 + 0.4);
    }
  }

  /**
   * Crisp pyrotechnic ejection pop + high-frequency burning flare hiss.
   */
  public playFlarePop(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastFlarePopMs < 55) return;
    this.lastFlarePopMs = nowMs;

    const now = safeTime(ctx);
    const dest = this.combatBusGain;

    const popOsc = ctx.createOscillator();
    const popGain = ctx.createGain();
    popGain.gain.value = 0.0;
    popOsc.type = 'triangle';
    safeSetValue(popOsc.frequency, safeFreq(225, ctx), now);
    safeExpRamp(popOsc.frequency, safeFreq(54, ctx), now + 0.065);
    safeSetValue(popGain.gain, 0.0, now);
    safeLinearRamp(popGain.gain, 0.28, now + 0.004);
    safeExpRamp(popGain.gain, safeExpGain(0.001), now + 0.078);
    popOsc.connect(popGain);
    popGain.connect(dest);
    popOsc.onended = () => {
      try {
        popOsc.disconnect();
        popGain.disconnect();
      } catch {
        // Ignore
      }
    };
    popOsc.start(now);
    popOsc.stop(now + 0.09);

    const hiss = ctx.createBufferSource();
    hiss.buffer = this.noiseBuffer;
    hiss.loop = true;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = safeFreq(1900, ctx);

    const hGain = ctx.createGain();
    hGain.gain.value = 0.0;
    safeSetValue(hGain.gain, 0.0, now);
    safeLinearRamp(hGain.gain, 0.14, now + 0.006);
    safeExpRamp(hGain.gain, safeExpGain(0.001), now + 0.14);

    hiss.connect(hp);
    hp.connect(hGain);
    hGain.connect(dest);
    hiss.onended = () => {
      try {
        hiss.disconnect();
        hp.disconnect();
        hGain.disconnect();
      } catch {
        // Ignore
      }
    };
    hiss.start(now);
    hiss.stop(now + 0.16);
  }

  /**
   * Distant/close air-to-air explosion boom with physical distance attenuation
   * and speed-of-sound propagation delay.
   */
  public playExplosion(
    sourceWorldPos: THREE.Vector3,
    listenerWorldPos: THREE.Vector3,
    intensity = 1.0
  ): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }

    const dist = safeFinite(sourceWorldPos.distanceTo(listenerWorldPos), 99999);
    const ac = this.computeExplosionAcoustics(dist);
    if (!ac) return;

    const cleanIntensity = Math.max(0, Math.min(1.5, safeFinite(intensity, 1.0)));
    if (this.activeExplosionNodes >= 10) return;
    const nowMs = performance.now();
    if (cleanIntensity < 1.2 && this.activeExplosionNodes >= 5 && nowMs - this.lastExplosionMs < 35) return;
    this.lastExplosionMs = nowMs;

    const eff = safeGain(cleanIntensity * ac.gain, 1.3);
    if (eff < 0.008) return;

    const t0 = safeTime(ctx, ac.delaySec);
    const dest = this.combatBusGain;
    this.activeExplosionNodes += 1;

    // 1. Sub-bass detonation drop (96 -> 20 Hz)
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    subGain.gain.value = 0.0;
    sub.type = 'sine';
    safeSetValue(sub.frequency, safeFreq(96, ctx), t0);
    safeExpRamp(sub.frequency, safeFreq(20, ctx), t0 + 0.52);
    safeSetValue(subGain.gain, 0.0, t0);
    safeLinearRamp(subGain.gain, safeGain(0.88 * eff, 1.25), t0 + 0.006);
    safeExpRamp(subGain.gain, safeExpGain(0.001), t0 + 0.58);
    sub.connect(subGain);
    subGain.connect(dest);
    sub.onended = () => {
      try {
        sub.disconnect();
        subGain.disconnect();
      } catch {
        // Ignore
      }
    };
    sub.start(t0);
    sub.stop(t0 + 0.62);

    // 2. Distance-muffled blast roar cracking down over 1.7s
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const startHz = safeFreq(ac.lpHz, ctx);
    filter.frequency.value = startHz;
    safeSetValue(filter.frequency, startHz, t0);
    safeExpRamp(filter.frequency, safeFreq(Math.max(55, ac.lpHz * 0.16), ctx), t0 + 1.68);

    const nGain = ctx.createGain();
    nGain.gain.value = 0.0;
    safeSetValue(nGain.gain, 0.0, t0);
    safeLinearRamp(nGain.gain, safeGain(0.76 * eff, 1.2), t0 + 0.01);
    safeExpRamp(nGain.gain, safeExpGain(0.001), t0 + 1.72);

    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(dest);
    src.onended = () => {
      this.activeExplosionNodes = Math.max(0, this.activeExplosionNodes - 1);
      try {
        src.disconnect();
        filter.disconnect();
        nGain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(t0);
    src.stop(t0 + 1.76);
  }

  /**
   * Short, understated tactical kill confirmation cue (~110ms double-tick chime, zero UI popup).
   */
  public playKillConfirm(): void {
    const ctx = this.audioCore.getContext();
    const uiDest = this.audioCore.getUiBus() ?? this.audioCore.getMasterBus();
    if (
      this.disposed ||
      !uiDest ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted()
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastKillConfirmMs < 120) return;
    this.lastKillConfirmMs = nowMs;

    const now = safeTime(ctx);
    const dest = uiDest;
    const notes: { freq: number; offset: number; dur: number; peak: number }[] = [
      { freq: 880.0, offset: 0.0, dur: 0.038, peak: 0.085 },
      { freq: 1174.66, offset: 0.056, dur: 0.052, peak: 0.095 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = safeFreq(n.freq, ctx);
      const t0 = now + n.offset;
      gain.gain.value = 0.0;
      safeSetValue(gain.gain, 0.0, t0);
      safeLinearRamp(gain.gain, n.peak, t0 + 0.003);
      safeExpRamp(gain.gain, safeExpGain(0.0005), t0 + n.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      };
      osc.start(t0);
      osc.stop(t0 + n.dur + 0.01);
    }
  }

  /**
   * GTA-style deep cinematic bass drop & dark muted brass/pad swell on player destruction.
   */
  public playDestructionFailSting(): void {
    const ctx = this.audioCore.getContext();
    const master = this.audioCore.getUiBus() ?? this.audioCore.getMasterBus();
    if (this.disposed || !ctx || !master || ctx.state !== 'running' || this.audioCore.isMuted()) {
      return;
    }

    const now = safeTime(ctx);

    // 0. Crisp high-impact transient snap (65 ms)
    const snapOsc = ctx.createOscillator();
    const snapGain = ctx.createGain();
    snapOsc.type = 'triangle';
    safeSetValue(snapOsc.frequency, safeFreq(190, ctx), now);
    safeExpRamp(snapOsc.frequency, safeFreq(52, ctx), now + 0.065);
    snapGain.gain.value = 0.0;
    safeSetValue(snapGain.gain, 0.0, now);
    safeLinearRamp(snapGain.gain, 0.36, now + 0.004);
    safeExpRamp(snapGain.gain, safeExpGain(0.001), now + 0.075);
    snapOsc.connect(snapGain);
    snapGain.connect(master);
    snapOsc.onended = () => {
      try {
        snapOsc.disconnect();
        snapGain.disconnect();
      } catch {
        // Ignore
      }
    };
    snapOsc.start(now);
    snapOsc.stop(now + 0.09);

    if (this.noiseBuffer) {
      const impSrc = ctx.createBufferSource();
      impSrc.buffer = this.noiseBuffer;
      const impBp = ctx.createBiquadFilter();
      impBp.type = 'bandpass';
      impBp.Q.value = safeQ(0.9);
      safeSetValue(impBp.frequency, safeFreq(1400, ctx), now);
      safeExpRamp(impBp.frequency, safeFreq(220, ctx), now + 0.065);
      const impGain = ctx.createGain();
      impGain.gain.value = 0.0;
      safeSetValue(impGain.gain, 0.0, now);
      safeLinearRamp(impGain.gain, 0.28, now + 0.003);
      safeExpRamp(impGain.gain, safeExpGain(0.0008), now + 0.08);
      impSrc.connect(impBp);
      impBp.connect(impGain);
      impGain.connect(master);
      impSrc.onended = () => {
        try {
          impSrc.disconnect();
          impBp.disconnect();
          impGain.disconnect();
        } catch {
          // Ignore
        }
      };
      impSrc.start(now);
      impSrc.stop(now + 0.095);

      // 3. Brief fading radio-static squelch tail (*kssshh...*, +0.35s -> +1.95s)
      const radSrc = ctx.createBufferSource();
      radSrc.buffer = this.noiseBuffer;
      radSrc.loop = true;
      const radBp = ctx.createBiquadFilter();
      radBp.type = 'bandpass';
      radBp.Q.value = safeQ(1.6);
      radBp.frequency.value = safeFreq(1850, ctx);
      const radGain = ctx.createGain();
      radGain.gain.value = 0.0;
      safeSetValue(radGain.gain, 0.0, now + 0.35);
      safeLinearRamp(radGain.gain, 0.075, now + 0.44);
      safeExpRamp(radGain.gain, safeExpGain(0.0005), now + 1.95);
      radSrc.connect(radBp);
      radBp.connect(radGain);
      radGain.connect(master);
      radSrc.onended = () => {
        try {
          radSrc.disconnect();
          radBp.disconnect();
          radGain.disconnect();
        } catch {
          // Ignore
        }
      };
      radSrc.start(now + 0.35);
      radSrc.stop(now + 2.0);
    }

    // 1. Deep sub-bass drop (72 -> 30 Hz over 2.1s)
    const sub = ctx.createOscillator();
    const subLp = ctx.createBiquadFilter();
    const subGain = ctx.createGain();
    sub.type = 'triangle';
    subLp.type = 'lowpass';
    subLp.frequency.value = safeFreq(170, ctx);
    safeSetValue(sub.frequency, safeFreq(72, ctx), now);
    safeExpRamp(sub.frequency, safeFreq(30, ctx), now + 2.1);
    subGain.gain.value = 0.0;
    safeSetValue(subGain.gain, 0.0, now);
    safeLinearRamp(subGain.gain, 0.45, now + 0.025);
    safeExpRamp(subGain.gain, safeExpGain(0.001), now + 2.35);
    sub.connect(subLp);
    subLp.connect(subGain);
    subGain.connect(master);
    sub.onended = () => {
      try {
        sub.disconnect();
        subLp.disconnect();
        subGain.disconnect();
      } catch {
        // Ignore
      }
    };
    sub.start(now);
    sub.stop(now + 2.4);

    // 2. Dark muted minor-second brass/pad chord (110 + 116.5 Hz)
    const padLp = ctx.createBiquadFilter();
    padLp.type = 'lowpass';
    padLp.frequency.value = safeFreq(420, ctx);
    safeSetValue(padLp.frequency, safeFreq(420, ctx), now);
    safeExpRamp(padLp.frequency, safeFreq(140, ctx), now + 2.4);

    const padGain = ctx.createGain();
    padGain.gain.value = 0.0;
    safeSetValue(padGain.gain, 0.0, now);
    safeLinearRamp(padGain.gain, 0.14, now + 0.25);
    safeExpRamp(padGain.gain, safeExpGain(0.0005), now + 2.6);

    padLp.connect(padGain);
    padGain.connect(master);

    const freqs = [110.0, 116.54];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = safeFreq(freqs[i], ctx);
      osc.connect(padLp);
      osc.onended = () => {
        try {
          osc.disconnect();
          if (i === freqs.length - 1) {
            padLp.disconnect();
            padGain.disconnect();
          }
        } catch {
          // Ignore
        }
      };
      osc.start(now);
      osc.stop(now + 2.65);
    }
  }

  /**
   * Subtle ~18ms military UI hover tick routed to master bus (plays cleanly on Main Menu).
   */
  public playUiHover(): void {
    const ctx = this.audioCore.getContext();
    const master = this.audioCore.getUiBus() ?? this.audioCore.getMasterBus();
    if (this.disposed || !ctx || !master || ctx.state !== 'running' || this.audioCore.isMuted()) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastUiHoverMs < 40) return;
    this.lastUiHoverMs = nowMs;

    const now = safeTime(ctx);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = safeFreq(1650, ctx);
    gain.gain.value = 0.0;
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.058, now + 0.002);
    safeExpRamp(gain.gain, safeExpGain(0.0004), now + 0.018);
    osc.connect(gain);
    gain.connect(master);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.024);
  }

  /**
   * Subtle ~35ms tactical countdown warning tick triggered once per second under 0:30 remaining.
   */
  public playTimerWarnTick(): void {
    const ctx = this.audioCore.getContext();
    const master = this.audioCore.getAvionicsBus() ?? this.audioCore.getMasterBus();
    if (this.disposed || !ctx || !master || ctx.state !== 'running' || this.audioCore.isMuted()) {
      return;
    }
    const now = safeTime(ctx);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = safeFreq(880, ctx);
    gain.gain.value = 0.0;
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.055, now + 0.003);
    safeExpRamp(gain.gain, safeExpGain(0.0004), now + 0.036);
    osc.connect(gain);
    gain.connect(master);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.042);
  }

  /**
   * Subtle ~45ms military UI confirm thud + crisp relay click routed to master bus.
   */
  public playUiConfirm(): void {
    const ctx = this.audioCore.getContext();
    const master = this.audioCore.getUiBus() ?? this.audioCore.getMasterBus();
    if (this.disposed || !ctx || !master || ctx.state !== 'running' || this.audioCore.isMuted()) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastUiConfirmMs < 60) return;
    this.lastUiConfirmMs = nowMs;

    const now = safeTime(ctx);

    // Mechanical low-mid thud (210 -> 95 Hz)
    const thud = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thud.type = 'triangle';
    safeSetValue(thud.frequency, safeFreq(210, ctx), now);
    safeExpRamp(thud.frequency, safeFreq(95, ctx), now + 0.045);
    thudGain.gain.value = 0.0;
    safeSetValue(thudGain.gain, 0.0, now);
    safeLinearRamp(thudGain.gain, 0.085, now + 0.003);
    safeExpRamp(thudGain.gain, safeExpGain(0.0004), now + 0.048);
    thud.connect(thudGain);
    thudGain.connect(master);
    thud.onended = () => {
      try {
        thud.disconnect();
        thudGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thud.start(now);
    thud.stop(now + 0.055);

    // Crisp 14ms relay click
    const clk = ctx.createOscillator();
    const clkGain = ctx.createGain();
    clk.type = 'sine';
    clk.frequency.value = safeFreq(1180, ctx);
    clkGain.gain.value = 0.0;
    safeSetValue(clkGain.gain, 0.0, now);
    safeLinearRamp(clkGain.gain, 0.045, now + 0.002);
    safeExpRamp(clkGain.gain, safeExpGain(0.0004), now + 0.015);
    clk.connect(clkGain);
    clkGain.connect(master);
    clk.onended = () => {
      try {
        clk.disconnect();
        clkGain.disconnect();
      } catch {
        // Ignore
      }
    };
    clk.start(now);
    clk.stop(now + 0.02);
  }

  /**
   * Subtle 28ms tactical HOTAS weapon-select click.
   */
  public playWeaponSelectClick(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.avionicsBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted()
    ) {
      return;
    }
    const now = safeTime(ctx);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0;
    osc.type = 'sine';
    safeSetValue(osc.frequency, safeFreq(1180, ctx), now);
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.065, now + 0.003);
    safeExpRamp(gain.gain, safeExpGain(0.001), now + 0.028);
    osc.connect(gain);
    gain.connect(this.avionicsBusGain);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.036);
  }

  /**
   * Heavy metallic hull thud + aluminum airframe crunch/shrapnel burst for missile Hit 1 (50% HP).
   */
  public playDamageImpact(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastDamageImpactMs < 250) return;
    this.lastDamageImpactMs = nowMs;

    const now = safeTime(ctx);
    const dest = this.combatBusGain;

    // 1. Deep punchy hull impact thud (140 -> 28 Hz)
    const thud = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thudGain.gain.value = 0.0;
    thud.type = 'triangle';
    safeSetValue(thud.frequency, safeFreq(140, ctx), now);
    safeExpRamp(thud.frequency, safeFreq(28, ctx), now + 0.34);
    safeSetValue(thudGain.gain, 0.0, now);
    safeLinearRamp(thudGain.gain, 0.85, now + 0.005);
    safeExpRamp(thudGain.gain, safeExpGain(0.001), now + 0.36);
    thud.connect(thudGain);
    thudGain.connect(dest);
    thud.onended = () => {
      try {
        thud.disconnect();
        thudGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thud.start(now);
    thud.stop(now + 0.38);

    // 2. Dissonant metallic airframe clang partials (510 Hz & 790 Hz)
    const freqs = [510, 790];
    for (let i = 0; i < freqs.length; i++) {
      const mOsc = ctx.createOscillator();
      const mFilter = ctx.createBiquadFilter();
      const mGain = ctx.createGain();
      mOsc.type = 'sawtooth';
      mFilter.type = 'bandpass';
      mFilter.frequency.value = safeFreq(freqs[i], ctx);
      mFilter.Q.value = safeQ(3.4);
      mGain.gain.value = 0.0;
      safeSetValue(mOsc.frequency, safeFreq(freqs[i], ctx), now);
      safeExpRamp(mOsc.frequency, safeFreq(freqs[i] * 0.72, ctx), now + 0.22);
      safeSetValue(mGain.gain, 0.0, now);
      safeLinearRamp(mGain.gain, i === 0 ? 0.24 : 0.16, now + 0.004);
      safeExpRamp(mGain.gain, safeExpGain(0.001), now + 0.24);
      mOsc.connect(mFilter);
      mFilter.connect(mGain);
      mGain.connect(dest);
      mOsc.onended = () => {
        try {
          mOsc.disconnect();
          mFilter.disconnect();
          mGain.disconnect();
        } catch {
          // Ignore
        }
      };
      mOsc.start(now);
      mOsc.stop(now + 0.26);
    }

    // 3. Crisp shrapnel crunch noise burst (1600 -> 280 Hz)
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = safeFreq(1600, ctx);
    safeSetValue(lp.frequency, safeFreq(1600, ctx), now);
    safeExpRamp(lp.frequency, safeFreq(280, ctx), now + 0.28);
    const nGain = ctx.createGain();
    nGain.gain.value = 0.0;
    safeSetValue(nGain.gain, 0.0, now);
    safeLinearRamp(nGain.gain, 0.56, now + 0.004);
    safeExpRamp(nGain.gain, safeExpGain(0.001), now + 0.3);
    src.connect(lp);
    lp.connect(nGain);
    nGain.connect(dest);
    src.onended = () => {
      try {
        src.disconnect();
        lp.disconnect();
        nGain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + 0.32);
  }

  /**
   * Authentic brief F/A-18E dual-tone cockpit Master Caution alert ("deedle-deedle").
   */
  public playMasterCautionChime(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.avionicsBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted()
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastCautionChimeMs < 2200) return;
    this.lastCautionChimeMs = nowMs;

    const now = safeTime(ctx, 0.08);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    gain.gain.value = 0.0;

    // 880 -> 1175 -> 880 -> 1175 Hz over ~0.42s
    safeSetValue(osc.frequency, safeFreq(880, ctx), now);
    safeSetValue(osc.frequency, safeFreq(1175, ctx), now + 0.095);
    safeSetValue(osc.frequency, safeFreq(880, ctx), now + 0.21);
    safeSetValue(osc.frequency, safeFreq(1175, ctx), now + 0.305);

    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.11, now + 0.008);
    safeSetValue(gain.gain, 0.11, now + 0.185);
    safeLinearRamp(gain.gain, 0.02, now + 0.2);
    safeLinearRamp(gain.gain, 0.11, now + 0.218);
    safeSetValue(gain.gain, 0.11, now + 0.39);
    safeExpRamp(gain.gain, safeExpGain(0.001), now + 0.43);

    osc.connect(gain);
    gain.connect(this.avionicsBusGain);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.45);
  }

  /**
   * Crisp supersonic ballistic bullet whiz / Doppler snap when an enemy 30mm tracer passes within 18m.
   */
  public playBulletWhiz(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastBulletWhizMs < 85) return;
    this.lastBulletWhizMs = nowMs;

    const now = safeTime(ctx);
    const dest = this.combatBusGain;

    // 1. Air-rip bandpass noise snap (3800 -> 950 Hz)
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = safeQ(2.4);
    bp.frequency.value = safeFreq(3800, ctx);
    safeSetValue(bp.frequency, safeFreq(3800, ctx), now);
    safeExpRamp(bp.frequency, safeFreq(950, ctx), now + 0.072);

    const nGain = ctx.createGain();
    nGain.gain.value = 0.0;
    safeSetValue(nGain.gain, 0.0, now);
    safeLinearRamp(nGain.gain, 0.22, now + 0.008);
    safeExpRamp(nGain.gain, safeExpGain(0.001), now + 0.078);

    src.connect(bp);
    bp.connect(nGain);
    nGain.connect(dest);
    src.onended = () => {
      try {
        src.disconnect();
        bp.disconnect();
        nGain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + 0.09);

    // 2. Crisp Doppler zip oscillator (1650 -> 420 Hz)
    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'triangle';
    oGain.gain.value = 0.0;
    safeSetValue(osc.frequency, safeFreq(1650, ctx), now);
    safeExpRamp(osc.frequency, safeFreq(420, ctx), now + 0.065);
    safeSetValue(oGain.gain, 0.0, now);
    safeLinearRamp(oGain.gain, 0.14, now + 0.006);
    safeExpRamp(oGain.gain, safeExpGain(0.001), now + 0.07);
    osc.connect(oGain);
    oGain.connect(dest);
    osc.onended = () => {
      try {
        osc.disconnect();
        oGain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.08);
  }

  /**
   * Sharp metallic hull hit ping + punchy impact thud when an enemy 30mm round strikes the player jet.
   */
  public playGunHitOnPlayer(): void {
    const ctx = this.audioCore.getContext();
    if (
      this.disposed ||
      !this.graphBuilt ||
      !this.combatBusGain ||
      !ctx ||
      ctx.state !== 'running' ||
      this.audioCore.isMuted() ||
      !this.noiseBuffer
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastGunHitMs < 95) return;
    this.lastGunHitMs = nowMs;

    const now = safeTime(ctx);
    const dest = this.combatBusGain;

    // 1. Metallic hull ping (920 -> 640 Hz)
    const ping = ctx.createOscillator();
    const bp = ctx.createBiquadFilter();
    const pGain = ctx.createGain();
    ping.type = 'sawtooth';
    bp.type = 'bandpass';
    bp.frequency.value = safeFreq(920, ctx);
    bp.Q.value = safeQ(4.0);
    pGain.gain.value = 0.0;
    safeSetValue(ping.frequency, safeFreq(920, ctx), now);
    safeExpRamp(ping.frequency, safeFreq(640, ctx), now + 0.09);
    safeSetValue(pGain.gain, 0.0, now);
    safeLinearRamp(pGain.gain, 0.24, now + 0.004);
    safeExpRamp(pGain.gain, safeExpGain(0.001), now + 0.098);
    ping.connect(bp);
    bp.connect(pGain);
    pGain.connect(dest);
    ping.onended = () => {
      try {
        ping.disconnect();
        bp.disconnect();
        pGain.disconnect();
      } catch {
        // Ignore
      }
    };
    ping.start(now);
    ping.stop(now + 0.11);

    // 2. Punchy airframe impact thud (185 -> 48 Hz)
    const thud = ctx.createOscillator();
    const tGain = ctx.createGain();
    thud.type = 'triangle';
    tGain.gain.value = 0.0;
    safeSetValue(thud.frequency, safeFreq(185, ctx), now);
    safeExpRamp(thud.frequency, safeFreq(48, ctx), now + 0.105);
    safeSetValue(tGain.gain, 0.0, now);
    safeLinearRamp(tGain.gain, 0.52, now + 0.003);
    safeExpRamp(tGain.gain, safeExpGain(0.001), now + 0.115);
    thud.connect(tGain);
    tGain.connect(dest);
    thud.onended = () => {
      try {
        thud.disconnect();
        tGain.disconnect();
      } catch {
        // Ignore
      }
    };
    thud.start(now);
    thud.stop(now + 0.125);

    // 3. Brief crunch noise burst (1400 -> 300 Hz)
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = safeFreq(1400, ctx);
    safeSetValue(lp.frequency, safeFreq(1400, ctx), now);
    safeExpRamp(lp.frequency, safeFreq(300, ctx), now + 0.085);
    const nGain = ctx.createGain();
    nGain.gain.value = 0.0;
    safeSetValue(nGain.gain, 0.0, now);
    safeLinearRamp(nGain.gain, 0.3, now + 0.003);
    safeExpRamp(nGain.gain, safeExpGain(0.001), now + 0.09);
    src.connect(lp);
    lp.connect(nGain);
    nGain.connect(dest);
    src.onended = () => {
      try {
        src.disconnect();
        lp.disconnect();
        nGain.disconnect();
      } catch {
        // Ignore
      }
    };
    src.start(now);
    src.stop(now + 0.1);
  }

  private playRwrChirp(isMissileLaunch: boolean): void {
    const ctx = this.audioCore.getContext();
    if (!ctx || ctx.state !== 'running' || !this.avionicsBusGain) return;
    const now = safeTime(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0;
    osc.type = isMissileLaunch ? 'square' : 'triangle';

    if (isMissileLaunch) {
      safeSetValue(osc.frequency, safeFreq(1480, ctx), now);
      safeSetValue(osc.frequency, safeFreq(1960, ctx), now + 0.036);
      safeSetValue(gain.gain, 0.0, now);
      safeLinearRamp(gain.gain, 0.09, now + 0.003);
      safeSetValue(gain.gain, 0.08, now + 0.062);
      safeExpRamp(gain.gain, safeExpGain(0.001), now + 0.075);
    } else {
      safeSetValue(osc.frequency, safeFreq(980, ctx), now);
      safeSetValue(gain.gain, 0.0, now);
      safeLinearRamp(gain.gain, 0.06, now + 0.004);
      safeExpRamp(gain.gain, safeExpGain(0.001), now + 0.095);
    }

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = safeFreq(isMissileLaunch ? 1750 : 1020, ctx);
    filter.Q.value = safeQ(2.0);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.avionicsBusGain);
    osc.onended = () => {
      try {
        osc.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubRunning();

    const stopSafe = (node: AudioScheduledSourceNode | null) => {
      if (!node) return;
      try {
        node.stop();
        node.disconnect();
      } catch {
        // Ignore already stopped oscillators
      }
    };

    stopSafe(this.turbineOsc1);
    stopSafe(this.turbineOsc2);
    stopSafe(this.roarSource);
    stopSafe(this.abSource);
    stopSafe(this.abLfo);
    stopSafe(this.cockpitHumOsc1);
    stopSafe(this.cockpitHumOsc2);
    stopSafe(this.cockpitHumNoise);
    stopSafe(this.vulcanOsc1);
    stopSafe(this.vulcanOsc2);
    stopSafe(this.vulcanSubOsc);
    stopSafe(this.vulcanNoise);
    stopSafe(this.vulcanLfo);
    stopSafe(this.seekerOsc1);
    stopSafe(this.seekerOsc2);
    stopSafe(this.seekerLfo);
    stopSafe(this.ciwsOsc1);
    stopSafe(this.ciwsOsc2);
    stopSafe(this.ciwsNoise);
    stopSafe(this.ciwsLfo);
    stopSafe(this.buffetSource);
    stopSafe(this.buffetLfo);
    stopSafe(this.gBreathSource);

    this.turbineOsc1 = null;
    this.turbineOsc2 = null;
    this.roarSource = null;
    this.abSource = null;
    this.abLfo = null;
    this.cockpitHumOsc1 = null;
    this.cockpitHumOsc2 = null;
    this.cockpitHumNoise = null;
    this.vulcanOsc1 = null;
    this.vulcanOsc2 = null;
    this.vulcanSubOsc = null;
    this.vulcanNoise = null;
    this.vulcanLfo = null;
    this.vulcanLfoGain = null;
    this.vulcanFilter = null;
    this.vulcanGain = null;
    this.seekerOsc1 = null;
    this.seekerOsc2 = null;
    this.seekerLfo = null;
    this.seekerLfoGain = null;
    this.seekerFilter = null;
    this.seekerGain = null;
    this.ciwsOsc1 = null;
    this.ciwsOsc2 = null;
    this.ciwsNoise = null;
    this.ciwsLfo = null;
    this.ciwsLfoGain = null;
    this.ciwsFilter = null;
    this.ciwsDistLp = null;
    this.ciwsGain = null;
    this.buffetSource = null;
    this.buffetFilter = null;
    this.buffetLfo = null;
    this.buffetLfoGain = null;
    this.buffetGain = null;
    this.gBreathSource = null;
    this.gBreathFilter = null;
    this.gBreathGain = null;
    this.brownNoiseBuffer = null;
    this.satCurve = null;

    const busesToClose = [this.busGain, this.combatBusGain, this.avionicsBusGain];
    for (let i = 0; i < busesToClose.length; i++) {
      const b = busesToClose[i];
      if (!b) continue;
      try {
        const ctx = this.audioCore.getContext();
        if (ctx) {
          const now = safeTime(ctx);
          b.gain.cancelScheduledValues(now);
          safeSetValue(b.gain, 0.0, now);
        }
        b.disconnect();
      } catch {
        // Ignore
      }
    }
    this.busGain = null;
    this.combatBusGain = null;
    this.avionicsBusGain = null;

    this.graphBuilt = false;
  }

  private handleContextRunning(ctx: AudioContext, masterBus: GainNode): void {
    if (this.disposed || this.graphBuilt) return;
    this.buildEngineGraph(ctx, masterBus);
    this.graphBuilt = true;
  }

  private playStallBeep(): void {
    const ctx = this.audioCore.getContext();
    if (!ctx || ctx.state !== 'running' || !this.avionicsBusGain) return;
    const now = safeTime(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0;

    osc.type = 'square';
    safeSetValue(osc.frequency, safeFreq(880, ctx), now);
    safeSetValue(osc.frequency, safeFreq(1040, ctx), now + 0.08);
    safeSetValue(gain.gain, 0.0, now);
    safeLinearRamp(gain.gain, 0.08, now + 0.005);
    safeSetValue(gain.gain, 0.08, now + 0.14);
    safeExpRamp(gain.gain, 0.001, now + 0.18);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = safeFreq(1100, ctx);
    filter.Q.value = safeQ(1.6);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.avionicsBusGain);
    osc.onended = () => {
      try {
        osc.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    };
    osc.start(now);
    osc.stop(now + 0.2);
  }

  private buildEngineGraph(ctx: AudioContext, masterBus: GainNode): void {
    const now = safeTime(ctx);

    // Strictly 0.0 before connecting to engineBus -> zero startup pop
    this.busGain = ctx.createGain();
    this.busGain.gain.value = 0.0;
    this.busGain.connect(this.audioCore.getEngineBus() ?? masterBus);

    this.combatBusGain = ctx.createGain();
    this.combatBusGain.gain.value = 0.78;
    this.combatBusGain.connect(this.audioCore.getCombatBus() ?? masterBus);

    this.avionicsBusGain = ctx.createGain();
    this.avionicsBusGain.gain.value = 0.85;
    this.avionicsBusGain.connect(this.audioCore.getAvionicsBus() ?? masterBus);

    this.canopyFilter = ctx.createBiquadFilter();
    this.canopyFilter.type = 'lowpass';
    this.canopyFilter.frequency.value = safeFreq(2400, ctx);
    this.canopyFilter.connect(this.busGain);

    // Build shared 4-second stereo pink/brown noise buffer for jet roar, AB & steam SFX
    const sampleRate = Math.max(8000, Math.floor(safeFinite(ctx.sampleRate, 48000)));
    const len = sampleRate * 4;
    const buf = ctx.createBuffer(2, len, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.996 * b0 + w * 0.032;
        b1 = 0.978 * b1 + w * 0.044;
        b2 = 0.91 * b2 + w * 0.068;
        data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + w * 0.14) * 0.85));
      }
    }
    this.noiseBuffer = buf;

    // Deep rolling brown noise buffer for organic explosions
    const brownBuf = ctx.createBuffer(2, len, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = brownBuf.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.028 * w) / 1.028;
        data[i] = Math.max(-1, Math.min(1, last * 3.1));
      }
    }
    this.brownNoiseBuffer = brownBuf;

    // Soft-saturation waveshaper curve for punchy sub-bass detonation warmth
    const curveLen = 256;
    const satData = new Float32Array(new ArrayBuffer(curveLen * 4));
    for (let i = 0; i < curveLen; i++) {
      const x = (i / (curveLen - 1)) * 2 - 1;
      satData[i] = Math.tanh(x * 1.9);
    }
    this.satCurve = satData;

    // 1. Twin-F414 Compressor Turbine Whine (initialized at 0.0 gain)
    this.turbineOsc1 = ctx.createOscillator();
    this.turbineOsc1.type = 'sawtooth';
    this.turbineOsc1.frequency.value = safeFreq(480, ctx);

    this.turbineOsc2 = ctx.createOscillator();
    this.turbineOsc2.type = 'triangle';
    this.turbineOsc2.frequency.value = safeFreq(489, ctx);

    this.turbineFilter = ctx.createBiquadFilter();
    this.turbineFilter.type = 'bandpass';
    this.turbineFilter.frequency.value = safeFreq(580, ctx);
    this.turbineFilter.Q.value = safeQ(2.8);

    this.turbineGain = ctx.createGain();
    this.turbineGain.gain.value = 0.0;

    this.turbineOsc1.connect(this.turbineFilter);
    this.turbineOsc2.connect(this.turbineFilter);
    this.turbineFilter.connect(this.turbineGain);
    this.turbineGain.connect(this.canopyFilter);
    this.turbineOsc1.start(now);
    this.turbineOsc2.start(now);

    // 2. Continuous Deep Jet Exhaust Roar (initialized at 0.0 gain)
    this.roarSource = ctx.createBufferSource();
    this.roarSource.buffer = buf;
    this.roarSource.loop = true;

    this.roarFilter = ctx.createBiquadFilter();
    this.roarFilter.type = 'lowpass';
    this.roarFilter.frequency.value = safeFreq(180, ctx);
    this.roarFilter.Q.value = safeQ(0.7);

    this.roarGain = ctx.createGain();
    this.roarGain.gain.value = 0.0;

    this.roarSource.connect(this.roarFilter);
    this.roarFilter.connect(this.roarGain);
    this.roarGain.connect(this.canopyFilter);
    this.roarSource.start(now);

    // 3. Dedicated Low-Frequency Afterburner Rumble & Crackle Chain (initialized at 0.0 gain)
    this.abSource = ctx.createBufferSource();
    this.abSource.buffer = buf;
    this.abSource.loop = true;

    this.abFilter = ctx.createBiquadFilter();
    this.abFilter.type = 'lowpass';
    this.abFilter.frequency.value = safeFreq(125, ctx);
    this.abFilter.Q.value = safeQ(1.9);

    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = Math.tanh(x * 2.8);
    }
    shaper.curve = curve;

    this.abGain = ctx.createGain();
    this.abGain.gain.value = 0.0;

    // LFO modulation starts strictly at 0.0 depth until AB ignites
    this.abLfo = ctx.createOscillator();
    this.abLfo.type = 'sawtooth';
    this.abLfo.frequency.value = 24;
    this.abLfoGain = ctx.createGain();
    this.abLfoGain.gain.value = 0.0;
    this.abLfo.connect(this.abLfoGain);
    this.abLfoGain.connect(this.abFilter.frequency);
    this.abLfo.start(now);

    this.abSource.connect(this.abFilter);
    this.abFilter.connect(shaper);
    shaper.connect(this.abGain);
    this.abGain.connect(this.canopyFilter);
    this.abSource.start(now);

    // 4. Quiet Deeply Muffled Structural Airframe / Cockpit Hum (initialized at 0.0 gain)
    this.cockpitHumOsc1 = ctx.createOscillator();
    this.cockpitHumOsc1.type = 'sine';
    this.cockpitHumOsc1.frequency.value = safeFreq(78, ctx);

    this.cockpitHumOsc2 = ctx.createOscillator();
    this.cockpitHumOsc2.type = 'triangle';
    this.cockpitHumOsc2.frequency.value = safeFreq(118, ctx);

    const humOscMix = ctx.createGain();
    humOscMix.gain.value = 0.0;
    safeSetValue(humOscMix.gain, 0.35, now);

    this.cockpitHumNoise = ctx.createBufferSource();
    this.cockpitHumNoise.buffer = buf;
    this.cockpitHumNoise.loop = true;

    this.cockpitHumFilter = ctx.createBiquadFilter();
    this.cockpitHumFilter.type = 'lowpass';
    this.cockpitHumFilter.frequency.value = safeFreq(150, ctx);
    this.cockpitHumFilter.Q.value = safeQ(0.8);

    this.cockpitHumGain = ctx.createGain();
    this.cockpitHumGain.gain.value = 0.0;

    this.cockpitHumOsc1.connect(humOscMix);
    this.cockpitHumOsc2.connect(humOscMix);
    humOscMix.connect(this.cockpitHumFilter);
    this.cockpitHumNoise.connect(this.cockpitHumFilter);
    this.cockpitHumFilter.connect(this.cockpitHumGain);
    this.cockpitHumGain.connect(this.busGain);

    this.cockpitHumOsc1.start(now);
    this.cockpitHumOsc2.start(now);
    this.cockpitHumNoise.start(now);

    // 5. Phase 3 M61A2 Vulcan 20mm Rotary Cannon "BRRRT" (~100 Hz mechanical buzz + sub thump)
    this.vulcanOsc1 = ctx.createOscillator();
    this.vulcanOsc1.type = 'sawtooth';
    this.vulcanOsc1.frequency.value = safeFreq(100, ctx);

    this.vulcanOsc2 = ctx.createOscillator();
    this.vulcanOsc2.type = 'square';
    this.vulcanOsc2.frequency.value = safeFreq(202, ctx);

    this.vulcanSubOsc = ctx.createOscillator();
    this.vulcanSubOsc.type = 'triangle';
    this.vulcanSubOsc.frequency.value = safeFreq(50, ctx);

    this.vulcanNoise = ctx.createBufferSource();
    this.vulcanNoise.buffer = buf;
    this.vulcanNoise.loop = true;

    this.vulcanFilter = ctx.createBiquadFilter();
    this.vulcanFilter.type = 'bandpass';
    this.vulcanFilter.frequency.value = safeFreq(440, ctx);
    this.vulcanFilter.Q.value = safeQ(1.3);

    const vulcanDrive = ctx.createWaveShaper();
    const vCurve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      vCurve[i] = Math.tanh(x * 2.2);
    }
    vulcanDrive.curve = vCurve;

    const vulcanSubMix = ctx.createGain();
    vulcanSubMix.gain.value = 0.0;
    safeSetValue(vulcanSubMix.gain, 0.55, now);

    const vulcanOscMix = ctx.createGain();
    vulcanOscMix.gain.value = 0.0;
    safeSetValue(vulcanOscMix.gain, 0.45, now);

    this.vulcanGain = ctx.createGain();
    this.vulcanGain.gain.value = 0.0;

    // 100 Hz rotary amplitude/filter chop for unmistakable mechanical "BRRRT" rattle
    this.vulcanLfo = ctx.createOscillator();
    this.vulcanLfo.type = 'square';
    this.vulcanLfo.frequency.value = 100;
    this.vulcanLfoGain = ctx.createGain();
    this.vulcanLfoGain.gain.value = 260;
    this.vulcanLfo.connect(this.vulcanLfoGain);
    this.vulcanLfoGain.connect(this.vulcanFilter.frequency);

    this.vulcanOsc1.connect(vulcanOscMix);
    this.vulcanOsc2.connect(vulcanOscMix);
    vulcanOscMix.connect(this.vulcanFilter);
    this.vulcanNoise.connect(this.vulcanFilter);
    this.vulcanFilter.connect(vulcanDrive);
    vulcanDrive.connect(this.vulcanGain);
    this.vulcanSubOsc.connect(vulcanSubMix);
    vulcanSubMix.connect(this.vulcanGain);
    this.vulcanGain.connect(this.combatBusGain);

    this.vulcanOsc1.start(now);
    this.vulcanOsc2.start(now);
    this.vulcanSubOsc.start(now);
    this.vulcanNoise.start(now);
    this.vulcanLfo.start(now);

    // 6. Phase 3 AIM-9X Sidewinder IR Seeker Tone (growl -> lock)
    this.seekerOsc1 = ctx.createOscillator();
    this.seekerOsc1.type = 'sawtooth';
    this.seekerOsc1.frequency.value = safeFreq(470, ctx);

    this.seekerOsc2 = ctx.createOscillator();
    this.seekerOsc2.type = 'triangle';
    this.seekerOsc2.frequency.value = safeFreq(505, ctx);

    this.seekerLfo = ctx.createOscillator();
    this.seekerLfo.type = 'triangle';
    this.seekerLfo.frequency.value = 36;
    this.seekerLfoGain = ctx.createGain();
    this.seekerLfoGain.gain.value = 0.0;
    this.seekerLfo.connect(this.seekerLfoGain);
    this.seekerLfoGain.connect(this.seekerOsc1.frequency);

    this.seekerFilter = ctx.createBiquadFilter();
    this.seekerFilter.type = 'bandpass';
    this.seekerFilter.frequency.value = safeFreq(780, ctx);
    this.seekerFilter.Q.value = safeQ(2.2);

    this.seekerGain = ctx.createGain();
    this.seekerGain.gain.value = 0.0;

    this.seekerOsc1.connect(this.seekerFilter);
    this.seekerOsc2.connect(this.seekerFilter);
    this.seekerFilter.connect(this.seekerGain);
    this.seekerGain.connect(this.avionicsBusGain);

    this.seekerOsc1.start(now);
    this.seekerOsc2.start(now);
    this.seekerLfo.start(now);

    // 7. Phase 4 Phalanx CIWS Rapid 20mm Rotary Buzz (~75 Hz chop, distance-attenuated)
    this.ciwsOsc1 = ctx.createOscillator();
    this.ciwsOsc1.type = 'sawtooth';
    this.ciwsOsc1.frequency.value = safeFreq(75, ctx);

    this.ciwsOsc2 = ctx.createOscillator();
    this.ciwsOsc2.type = 'square';
    this.ciwsOsc2.frequency.value = safeFreq(152, ctx);

    this.ciwsNoise = ctx.createBufferSource();
    this.ciwsNoise.buffer = buf;
    this.ciwsNoise.loop = true;

    this.ciwsFilter = ctx.createBiquadFilter();
    this.ciwsFilter.type = 'bandpass';
    this.ciwsFilter.frequency.value = safeFreq(680, ctx);
    this.ciwsFilter.Q.value = safeQ(1.4);

    this.ciwsDistLp = ctx.createBiquadFilter();
    this.ciwsDistLp.type = 'lowpass';
    this.ciwsDistLp.frequency.value = safeFreq(1400, ctx);

    this.ciwsLfo = ctx.createOscillator();
    this.ciwsLfo.type = 'square';
    this.ciwsLfo.frequency.value = 75;
    this.ciwsLfoGain = ctx.createGain();
    this.ciwsLfoGain.gain.value = 340;
    this.ciwsLfo.connect(this.ciwsLfoGain);
    this.ciwsLfoGain.connect(this.ciwsFilter.frequency);

    this.ciwsGain = ctx.createGain();
    this.ciwsGain.gain.value = 0.0;

    this.ciwsOsc1.connect(this.ciwsFilter);
    this.ciwsOsc2.connect(this.ciwsFilter);
    this.ciwsNoise.connect(this.ciwsFilter);
    this.ciwsFilter.connect(this.ciwsDistLp);
    this.ciwsDistLp.connect(this.ciwsGain);
    this.ciwsGain.connect(this.combatBusGain);

    this.ciwsOsc1.start(now);
    this.ciwsOsc2.start(now);
    this.ciwsNoise.start(now);
    this.ciwsLfo.start(now);

    // 8. Phase 6A High-AoA Aerodynamic Buffet Rumble + Canopy Airflow (initialized at 0.0 gain)
    this.buffetSource = ctx.createBufferSource();
    this.buffetSource.buffer = this.brownNoiseBuffer;
    this.buffetSource.loop = true;

    this.buffetFilter = ctx.createBiquadFilter();
    this.buffetFilter.type = 'bandpass';
    this.buffetFilter.frequency.value = safeFreq(96, ctx);
    this.buffetFilter.Q.value = safeQ(1.4);

    this.buffetLfo = ctx.createOscillator();
    this.buffetLfo.type = 'sine';
    this.buffetLfo.frequency.value = 12;
    this.buffetLfoGain = ctx.createGain();
    this.buffetLfoGain.gain.value = 0.0;
    this.buffetLfo.connect(this.buffetLfoGain);
    this.buffetLfoGain.connect(this.buffetFilter.frequency);

    this.buffetGain = ctx.createGain();
    this.buffetGain.gain.value = 0.0;

    this.buffetSource.connect(this.buffetFilter);
    this.buffetFilter.connect(this.buffetGain);
    this.buffetGain.connect(this.busGain);
    this.buffetSource.start(now);
    this.buffetLfo.start(now);

    // 9. Phase 6A Subtle Pilot Anti-G Straining / Breath Cue (initialized at 0.0 gain)
    this.gBreathSource = ctx.createBufferSource();
    this.gBreathSource.buffer = this.noiseBuffer;
    this.gBreathSource.loop = true;

    this.gBreathFilter = ctx.createBiquadFilter();
    this.gBreathFilter.type = 'bandpass';
    this.gBreathFilter.frequency.value = safeFreq(520, ctx);
    this.gBreathFilter.Q.value = safeQ(2.6);

    this.gBreathGain = ctx.createGain();
    this.gBreathGain.gain.value = 0.0;

    this.gBreathSource.connect(this.gBreathFilter);
    this.gBreathFilter.connect(this.gBreathGain);
    this.gBreathGain.connect(this.busGain);
    this.gBreathSource.start(now);
  }
}
