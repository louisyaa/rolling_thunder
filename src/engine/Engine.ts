import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { AssetRegistry } from '../assets/AssetProbe';
import { StormAudio } from '../audio/StormAudio';
import { Atmosphere } from '../scene/Atmosphere';
import { Carrier } from '../scene/Carrier';
import { DeckCrew } from '../scene/DeckCrew';
import { HornetFleet } from '../scene/HornetModel';
import { Ocean } from '../scene/Ocean';
import type {
  CameraMode,
  SeaState,
  TelemetrySnapshot,
  WeatherPreset,
} from '../types';

const WEATHER_ORDER: WeatherPreset[] = ['NOON', 'GOLDEN', 'DAWN', 'STORM'];
const SEA_ORDER: SeaState[] = ['CALM', 'MOD', 'ROUGH'];

/**
 * Core direct-rendering Three.js engine for Rolling Thunder (Phase 1 Deck Ops).
 * Renders directly via WebGLRenderer (ACESFilmicToneMapping, SRGBColorSpace, antialias)
 * with zero bloom or post-processing passes so skies and ocean never blow out to white.
 */
export class Engine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly registry: AssetRegistry;
  private readonly atmosphere: Atmosphere;
  private readonly ocean: Ocean;
  private readonly carrierMotionGroup = new THREE.Group();
  private readonly carrier: Carrier;
  private readonly hornetFleet: HornetFleet;
  private readonly deckCrew: DeckCrew;
  private readonly stormAudio: StormAudio;

  private readonly telemetryListeners = new Set<(snap: TelemetrySnapshot) => void>();
  private readonly clock = new THREE.Clock();
  private readonly resizeObserver: ResizeObserver | null = null;
  private readonly canvasElement: HTMLCanvasElement;

  private cameraMode: CameraMode = 'CAT1';
  private animationFrameId = 0;
  private elapsed = 0;
  private fpsAccumTime = 0;
  private fpsFrameCount = 0;
  private currentFps = 60;
  private currentFrameMs = 16.6;
  private lastTelemetryEmit = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvasElement = canvas;

    // Direct WebGLRenderer — no UnrealBloomPass, no EffectComposer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const initW = Math.max(canvas.clientWidth || window.innerWidth || 1, 1);
    const initH = Math.max(canvas.clientHeight || window.innerHeight || 1, 1);
    this.renderer.setSize(initW, initH, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.85;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    // Immediate visible sky-blue fallback before HDRIs finish streaming
    this.scene.background = new THREE.Color(0x3a6494);

    this.camera = new THREE.PerspectiveCamera(52, initW / initH, 0.5, 26000);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxDistance = 820;
    this.controls.minDistance = 8;
    this.controls.maxPolarAngle = Math.PI * 0.492;

    this.registry = new AssetRegistry();
    this.stormAudio = new StormAudio(this.registry);

    this.atmosphere = new Atmosphere(this.scene, this.renderer, {
      onLightningStrike: (distanceNorm) => {
        this.stormAudio.triggerLightning(distanceNorm);
      },
    });

    this.ocean = new Ocean(this.atmosphere.getSunDirection());
    this.scene.add(this.ocean.group);

    const maxAnisotropy = Math.max(1, this.renderer.capabilities.getMaxAnisotropy() || 1);
    this.carrier = new Carrier(this.registry, maxAnisotropy, {
      onDeckHeightChange: (deckHeight) => {
        this.handleDeckHeightChange(deckHeight);
      },
    });

    this.hornetFleet = new HornetFleet(this.registry);
    this.deckCrew = new DeckCrew(this.registry);

    // Group carrier + jets + crew so ocean swell pitches/rolls them in perfect sync
    this.carrierMotionGroup.add(this.carrier.group);
    this.carrierMotionGroup.add(this.hornetFleet.group);
    this.carrierMotionGroup.add(this.deckCrew.group);
    this.scene.add(this.carrierMotionGroup);

    // Initial deck height sync & weather calibration
    this.handleDeckHeightChange(this.carrier.getDeckHeight());
    this.setWeather('NOON');
    this.setSeaState('MOD');
    this.setCameraMode('CAT1');

    // Subscribe to asset/audio updates to refresh HUD immediately
    this.registry.subscribe(() => this.emitTelemetryNow());
    this.stormAudio.subscribe(() => this.emitTelemetryNow());

    window.addEventListener('resize', this.handleResize);
    if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(canvas.parentElement);
    }

    // Start render loop immediately (never block frame 1 on async asset loads)
    this.startLoop();
  }

  public getTelemetrySnapshot(): TelemetrySnapshot {
    return {
      fps: this.currentFps,
      frameTimeMs: this.currentFrameMs,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      weather: this.atmosphere.getPreset(),
      seaState: this.ocean.getSeaState(),
      cameraMode: this.cameraMode,
      deckHeight: this.carrier.getDeckHeight(),
      jetFlipped: this.hornetFleet.isJetFlipped(),
      assets: this.registry.getSnapshot(),
      assetErrors: this.registry.getErrors(),
      audio: this.stormAudio.getSnapshot(),
    };
  }

  public subscribeTelemetry(listener: (snap: TelemetrySnapshot) => void): () => void {
    this.telemetryListeners.add(listener);
    listener(this.getTelemetrySnapshot());
    return () => {
      this.telemetryListeners.delete(listener);
    };
  }

  public setWeather(preset: WeatherPreset): void {
    this.atmosphere.setPreset(preset);
    this.ocean.setWeather(preset, this.atmosphere.getSunDirection());
    this.carrier.setWeather(preset);
    this.stormAudio.setWeather(preset);
    this.emitTelemetryNow();
  }

  public cycleWeather(): WeatherPreset {
    const idx = WEATHER_ORDER.indexOf(this.atmosphere.getPreset());
    const next = WEATHER_ORDER[(idx + 1) % WEATHER_ORDER.length];
    this.setWeather(next);
    return next;
  }

  public setSeaState(seaState: SeaState): void {
    this.ocean.setSeaState(seaState);
    this.emitTelemetryNow();
  }

  public cycleSeaState(): SeaState {
    const idx = SEA_ORDER.indexOf(this.ocean.getSeaState());
    const next = SEA_ORDER[(idx + 1) % SEA_ORDER.length];
    this.setSeaState(next);
    return next;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    const deckY = this.carrier.getDeckHeight();

    if (mode === 'CAT1') {
      // Dramatic rear-quarter deck view behind Catapult 1 Hornet looking down the bow
      this.camera.position.set(21.5, deckY + 6.2, -79.5);
      this.controls.target.set(6.8, deckY + 2.4, -104.5);
      this.controls.enableRotate = true;
      this.controls.enablePan = true;
      this.controls.minDistance = 8;
      this.controls.maxDistance = 140;
    } else if (mode === 'ORBIT') {
      // Full carrier strike group establishing shot
      this.camera.position.set(-155, deckY + 68, -195);
      this.controls.target.set(0, deckY + 2, -12);
      this.controls.enableRotate = true;
      this.controls.enablePan = true;
      this.controls.minDistance = 35;
      this.controls.maxDistance = 760;
    } else if (mode === 'ISLAND') {
      // Pri-Fly bridge wing view overlooking bow catapults and angled deck
      this.camera.position.set(21.5, deckY + 21.5, 10.5);
      this.controls.target.set(-2.5, deckY + 1.8, -94.0);
      this.controls.enableRotate = true;
      this.controls.enablePan = false;
      this.controls.minDistance = 10;
      this.controls.maxDistance = 260;
    } else if (mode === 'LOWPASS') {
      // Sweeping low cinematic maritime orbit around carrier bow
      this.controls.target.set(2, deckY + 3.5, -35);
      this.controls.enableRotate = false;
      this.controls.enablePan = false;
    }

    this.controls.update();
    this.emitTelemetryNow();
  }

  public toggleFlipJet(): boolean {
    const flipped = this.hornetFleet.toggleFlip();
    this.emitTelemetryNow();
    return flipped;
  }

  public toggleAudioMute(): boolean {
    const muted = this.stormAudio.toggleMute();
    this.emitTelemetryNow();
    return muted;
  }

  public triggerLightningTest(): void {
    if (this.atmosphere.getPreset() === 'STORM') {
      this.atmosphere.triggerLightningStrike();
    }
  }

  public dispose(): void {
    window.cancelAnimationFrame(this.animationFrameId);
    window.removeEventListener('resize', this.handleResize);
    this.resizeObserver?.disconnect();
    this.controls.dispose();
    this.atmosphere.dispose();
    this.stormAudio.dispose();
    this.renderer.dispose();
  }

  private handleDeckHeightChange(deckHeight: number): void {
    if (!this.hornetFleet || !this.deckCrew || !this.carrier) {
      return;
    }
    this.hornetFleet.setDeckHeight(deckHeight);
    this.deckCrew.setDeckHeight(deckHeight);

    if (this.cameraMode === 'CAT1' || this.cameraMode === 'ISLAND') {
      this.setCameraMode(this.cameraMode);
    }
    this.emitTelemetryNow();
  }

  private handleResize = (): void => {
    const parent = this.canvasElement.parentElement;
    const width = Math.max(parent?.clientWidth || window.innerWidth || 1, 1);
    const height = Math.max(parent?.clientHeight || window.innerHeight || 1, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  };

  private startLoop(): void {
    const tick = () => {
      this.animationFrameId = window.requestAnimationFrame(tick);

      const rawDelta = this.clock.getDelta();
      const delta = Math.min(rawDelta, 0.05);
      this.elapsed += delta;

      // Update ocean & carrier sea motion
      this.ocean.update(delta, this.elapsed, this.atmosphere.getSunDirection());
      const motion = this.ocean.sampleCarrierMotion(this.elapsed);
      this.carrierMotionGroup.position.y = motion.heave;
      this.carrierMotionGroup.rotation.x = motion.pitchRad;
      this.carrierMotionGroup.rotation.z = motion.rollRad;

      // Update lighting/weather/rain/lightning
      this.atmosphere.update(delta, this.elapsed, this.camera.position);

      const weather = this.atmosphere.getPreset();
      const darkFactor = weather === 'STORM' ? 1.0 : weather === 'DAWN' ? 0.65 : weather === 'GOLDEN' ? 0.35 : 0.0;

      // Update carrier radar, Hornets, and deck crew
      this.carrier.update(delta, this.elapsed);
      this.hornetFleet.update(this.elapsed, darkFactor);
      this.deckCrew.update(delta, this.elapsed, darkFactor);

      // Cinematic low-pass sweep camera mode
      if (this.cameraMode === 'LOWPASS') {
        const deckY = this.carrier.getDeckHeight();
        const angle = this.elapsed * 0.14 - 0.85;
        const rx = 178;
        const rz = 215;
        this.camera.position.set(
          Math.sin(angle) * rx,
          deckY + 11 + Math.sin(this.elapsed * 0.28) * 5.5,
          -25 + Math.cos(angle) * rz
        );
        this.controls.target.set(0, deckY + 2.5, -25);
      }

      // Clamp camera cleanly above ocean surface
      if (this.camera.position.y < 3.5) {
        this.camera.position.y = 3.5;
      }

      this.controls.update();

      // Direct render pass — zero post-processing or bloom blowouts
      this.renderer.render(this.scene, this.camera);

      // Track smoothed FPS & emit telemetry ~4 times per second
      this.fpsAccumTime += rawDelta;
      this.fpsFrameCount += 1;
      if (this.fpsAccumTime >= 0.35) {
        this.currentFps = Math.round(this.fpsFrameCount / Math.max(this.fpsAccumTime, 0.001));
        this.currentFrameMs = Number(((this.fpsAccumTime / this.fpsFrameCount) * 1000).toFixed(1));
        this.fpsAccumTime = 0;
        this.fpsFrameCount = 0;
      }

      if (this.elapsed - this.lastTelemetryEmit >= 0.25) {
        this.lastTelemetryEmit = this.elapsed;
        this.emitTelemetryNow();
      }
    };

    this.clock.start();
    tick();
  }

  private emitTelemetryNow(): void {
    const snap = this.getTelemetrySnapshot();
    for (const listener of this.telemetryListeners) {
      listener(snap);
    }
  }
}
