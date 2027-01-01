import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import type { WeatherPreset } from '../types';

type HdriKey = 'day' | 'golden' | 'storm';

interface PresetConfig {
  hdri: HdriKey;
  exposure: number;
  backgroundIntensity: number;
  environmentIntensity: number;
  sunColor: number;
  sunIntensity: number;
  sunAzimuthDeg: number;
  sunElevationDeg: number;
  hemiSkyColor: number;
  hemiGroundColor: number;
  hemiIntensity: number;
  fogColor: number;
  fogDensity: number;
  fallbackBgColor: number;
}

interface LoadedHdri {
  background: THREE.DataTexture;
  environment: THREE.Texture;
  envRenderTarget: THREE.WebGLRenderTarget;
}

const HDRI_PATHS: Record<HdriKey, string> = {
  day: '/hdri/sky_day.hdr',
  golden: '/hdri/sky_golden.hdr',
  storm: '/hdri/sky_storm.hdr',
};

const PRESET_CONFIGS: Record<WeatherPreset, PresetConfig> = {
  NOON: {
    hdri: 'day',
    exposure: 0.85,
    backgroundIntensity: 0.92,
    environmentIntensity: 0.78,
    sunColor: 0xfff5e4,
    sunIntensity: 2.2,
    sunAzimuthDeg: 38,
    sunElevationDeg: 52,
    hemiSkyColor: 0xa6c8e8,
    hemiGroundColor: 0x1b2b3d,
    hemiIntensity: 0.42,
    fogColor: 0x89a8c9,
    fogDensity: 0.00005,
    fallbackBgColor: 0x3a6494,
  },
  GOLDEN: {
    hdri: 'golden',
    exposure: 0.78,
    backgroundIntensity: 0.9,
    environmentIntensity: 0.74,
    sunColor: 0xffae66,
    sunIntensity: 2.4,
    sunAzimuthDeg: -62,
    sunElevationDeg: 13,
    hemiSkyColor: 0xd9a074,
    hemiGroundColor: 0x1d2633,
    hemiIntensity: 0.38,
    fogColor: 0xb07d5b,
    fogDensity: 0.00007,
    fallbackBgColor: 0x8a644b,
  },
  DAWN: {
    hdri: 'golden',
    exposure: 0.62,
    backgroundIntensity: 0.65,
    environmentIntensity: 0.56,
    sunColor: 0xe8a87c,
    sunIntensity: 1.5,
    sunAzimuthDeg: 118,
    sunElevationDeg: 9,
    hemiSkyColor: 0x6d84a3,
    hemiGroundColor: 0x141d2b,
    hemiIntensity: 0.42,
    fogColor: 0x5c6f8a,
    fogDensity: 0.000085,
    fallbackBgColor: 0x45556e,
  },
  STORM: {
    hdri: 'storm',
    exposure: 0.75,
    backgroundIntensity: 0.16,
    environmentIntensity: 0.24,
    sunColor: 0x8ea6c2,
    sunIntensity: 0.48,
    sunAzimuthDeg: -24,
    sunElevationDeg: 28,
    hemiSkyColor: 0x2a3a4d,
    hemiGroundColor: 0x0c131c,
    hemiIntensity: 0.6,
    fogColor: 0x16202c,
    fogDensity: 0.00025,
    fallbackBgColor: 0x16202c,
  },
  NIGHT: {
    hdri: 'storm',
    exposure: 0.72,
    backgroundIntensity: 0.04,
    environmentIntensity: 0.09,
    sunColor: 0x7ea8dc,
    sunIntensity: 0.36,
    sunAzimuthDeg: -36,
    sunElevationDeg: 32,
    hemiSkyColor: 0x182a45,
    hemiGroundColor: 0x050a14,
    hemiIntensity: 0.36,
    fogColor: 0x050d1a,
    fogDensity: 0.000095,
    fallbackBgColor: 0x040b16,
  },
  'N-CLOUD': {
    hdri: 'storm',
    exposure: 0.62,
    backgroundIntensity: 0.015,
    environmentIntensity: 0.045,
    sunColor: 0x354861,
    sunIntensity: 0.055,
    sunAzimuthDeg: 215,
    sunElevationDeg: 28,
    hemiSkyColor: 0x131f33,
    hemiGroundColor: 0x020509,
    hemiIntensity: 0.15,
    fogColor: 0x040810,
    fogDensity: 0.00046,
    fallbackBgColor: 0x040810,
  },
  'N-STORM': {
    hdri: 'storm',
    exposure: 0.76,
    backgroundIntensity: 0.015,
    environmentIntensity: 0.04,
    sunColor: 0x4b6380,
    sunIntensity: 0.12,
    sunAzimuthDeg: -24,
    sunElevationDeg: 28,
    hemiSkyColor: 0x0d1826,
    hemiGroundColor: 0x03070d,
    hemiIntensity: 0.25,
    fogColor: 0x050a12,
    fogDensity: 0.00032,
    fallbackBgColor: 0x050a12,
  },
};

export interface AtmosphereCallbacks {
  onLightningStrike?: (distanceNormalized: number) => void;
}

/**
 * Manages real Poly Haven 2K HDRI skies, calibrated PBR lighting, NIGHT moonlit starfield dome,
 * exponential distance haze, dense dual-layer GPU wind-swept rain curtains (~12,000 streaks),
 * and dramatic STORM / N-STORM lightning illumination.
 */
export class Atmosphere {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly rgbeLoader: RGBELoader;
  private readonly callbacks: AtmosphereCallbacks;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly lightningLight: THREE.DirectionalLight;
  private readonly sunDirection = new THREE.Vector3(0.4, 0.7, 0.5).normalize();
  private readonly fog = new THREE.FogExp2(0x89a8c9, 0.00005);
  private readonly fallbackBgColor = new THREE.Color(0x3a6494);

  private readonly hdriCache = new Map<HdriKey, LoadedHdri>();
  private readonly hdriPending = new Map<HdriKey, Promise<LoadedHdri | null>>();

  private currentPreset: WeatherPreset = 'NOON';
  private baseBgIntensity = 0.92;
  private baseEnvIntensity = 0.78;
  private baseFogDensity = 0.00005;
  private flirMode = false;

  // Clear NIGHT starfield dome + moon disc
  private readonly nightSkyGroup = new THREE.Group();
  private readonly overcastDeckGroup = new THREE.Group();
  private readonly moonMesh: THREE.Mesh;

  // Upgraded ~3.5x denser dual-layer GPU rain curtain (6,500 close + 5,500 mid-distance)
  private readonly rainGroup = new THREE.Group();
  private readonly rainMaterials: THREE.ShaderMaterial[] = [];
  private readonly rainWindVec = new THREE.Vector3(-11.0, -38.0, -6.0);
  private rainOpacity = 0;

  // Pre-warm visibility save/restore
  private prewarmSavedRainVis = false;
  private prewarmSavedNightVis = false;
  private prewarmSavedOvercastVis = false;

  // Storm / Night-Storm lightning state
  private lightningCooldown = 5.5;
  private lightningFlashEnergy = 0;
  private lightningSecondPulseTimer = -1;
  private lightningSecondPulseStrength = 0;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    callbacks: AtmosphereCallbacks = {}
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.callbacks = callbacks;
    this.scene.fog = this.fog;

    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();

    this.rgbeLoader = new RGBELoader();
    this.rgbeLoader.setDataType(THREE.HalfFloatType);

    // Primary sun / moonlight key directional light with high-coverage carrier shadow frustum
    this.sunLight = new THREE.DirectionalLight(0xfff5e4, 2.2);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 900;
    this.sunLight.shadow.camera.left = -210;
    this.sunLight.shadow.camera.right = 210;
    this.sunLight.shadow.camera.top = 210;
    this.sunLight.shadow.camera.bottom = -210;
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Sky/sea bounce hemisphere fill
    this.hemiLight = new THREE.HemisphereLight(0xa6c8e8, 0x1b2b3d, 0.42);
    this.scene.add(this.hemiLight);

    // Storm & Night-Storm lightning transient directional flash
    this.lightningLight = new THREE.DirectionalLight(0xcce6ff, 0);
    this.lightningLight.position.set(160, 260, -180);
    this.scene.add(this.lightningLight);

    // Crisp upper-hemisphere starfield dome + moon disc for NIGHT mode
    this.moonMesh = this.buildNightSkyDome();
    this.nightSkyGroup.visible = false;
    this.scene.add(this.nightSkyGroup);

    // Thick dark overcast cloud deck for N-CLOUD (1 draw call, obscures stars & moon)
    this.overcastDeckGroup.visible = false;
    this.overcastDeckGroup.add(this.buildOvercastCloudDeck());
    this.scene.add(this.overcastDeckGroup);

    // Dual-layer high-density GPU storm rain (~12,000 streaks, 2 draw calls)
    this.rainMaterials.push(
      this.buildRainLayer({
        dropCount: 6500,
        spreadXZ: 58,
        spreadY: 42,
        minClearance: 2.6,
        streakWidth: 0.025,
        lengthMin: 1.35,
        lengthMax: 2.85,
        fadeNear: 2.4,
        fadeMid: 8.0,
        fadeFarStart: 22.0,
        fadeFarEnd: 36.0,
        alphaScale: 0.48,
      }),
      this.buildRainLayer({
        dropCount: 5500,
        spreadXZ: 168,
        spreadY: 94,
        minClearance: 16.0,
        streakWidth: 0.042,
        lengthMin: 2.0,
        lengthMax: 4.2,
        fadeNear: 12.0,
        fadeMid: 24.0,
        fadeFarStart: 62.0,
        fadeFarEnd: 112.0,
        alphaScale: 0.34,
      })
    );
    this.rainGroup.visible = false;
    this.scene.add(this.rainGroup);

    this.setPreset('NOON');

    // Warm-preload the remaining HDRIs in background so preset switching is instant
    void this.preloadAllHdris();
  }

  public getPreset(): WeatherPreset {
    return this.currentPreset;
  }

  public getRainGroup(): THREE.Group {
    return this.rainGroup;
  }

  public getNightSkyGroup(): THREE.Group {
    return this.nightSkyGroup;
  }

  public getOvercastDeckGroup(): THREE.Group {
    return this.overcastDeckGroup;
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDirection;
  }

  public isStormy(): boolean {
    return this.currentPreset === 'STORM' || this.currentPreset === 'N-STORM';
  }

  public isNight(): boolean {
    return (
      this.currentPreset === 'NIGHT' ||
      this.currentPreset === 'N-CLOUD' ||
      this.currentPreset === 'N-STORM'
    );
  }

  public getStormFactor(): number {
    return this.isStormy() ? 1 : 0;
  }

  public getLightningFlashEnergy(): number {
    return this.lightningFlashEnergy;
  }

  public setPrewarmState(prewarm: boolean): void {
    if (prewarm) {
      this.prewarmSavedRainVis = this.rainGroup.visible;
      this.prewarmSavedNightVis = this.nightSkyGroup.visible;
      this.prewarmSavedOvercastVis = this.overcastDeckGroup.visible;
      this.rainGroup.visible = true;
      this.nightSkyGroup.visible = true;
      this.overcastDeckGroup.visible = true;
    } else {
      this.rainGroup.visible = this.prewarmSavedRainVis;
      this.nightSkyGroup.visible = this.prewarmSavedNightVis;
      this.overcastDeckGroup.visible = this.prewarmSavedOvercastVis;
    }
  }

  public setFlirMode(active: boolean): void {
    this.flirMode = active;
    this.fog.density = active ? this.baseFogDensity * 0.25 : this.baseFogDensity;
  }

  public setPreset(preset: WeatherPreset): void {
    this.currentPreset = preset;
    const cfg = PRESET_CONFIGS[preset];

    this.renderer.toneMappingExposure = cfg.exposure;
    this.baseBgIntensity = cfg.backgroundIntensity;
    this.baseEnvIntensity = cfg.environmentIntensity;
    this.scene.backgroundIntensity = cfg.backgroundIntensity;
    this.scene.environmentIntensity = cfg.environmentIntensity;

    // Position sun / moon from azimuth & elevation
    const elev = THREE.MathUtils.degToRad(cfg.sunElevationDeg);
    const azim = THREE.MathUtils.degToRad(cfg.sunAzimuthDeg);
    this.sunDirection
      .set(Math.cos(elev) * Math.sin(azim), Math.sin(elev), Math.cos(elev) * Math.cos(azim))
      .normalize();

    this.sunLight.position.copy(this.sunDirection).multiplyScalar(420);
    this.sunLight.target.position.set(0, 18, 0);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.color.setHex(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;

    this.hemiLight.color.setHex(cfg.hemiSkyColor);
    this.hemiLight.groundColor.setHex(cfg.hemiGroundColor);
    this.hemiLight.intensity = cfg.hemiIntensity;

    this.baseFogDensity = cfg.fogDensity;
    this.fog.color.setHex(cfg.fogColor);
    this.fog.density = this.flirMode ? cfg.fogDensity * 0.25 : cfg.fogDensity;

    // Show crisp starfield & moon strictly in clear NIGHT mode; thick overcast deck in N-CLOUD
    this.nightSkyGroup.visible = preset === 'NIGHT';
    this.overcastDeckGroup.visible = preset === 'N-CLOUD';
    this.moonMesh.position.copy(this.sunDirection).multiplyScalar(13500);

    // Apply cached HDRI immediately or fall back cleanly while loading
    const cached = this.hdriCache.get(cfg.hdri);
    if (cached) {
      this.applyHdri(cached);
    } else {
      this.fallbackBgColor.setHex(cfg.fallbackBgColor);
      this.scene.background = this.fallbackBgColor;
      void this.loadHdri(cfg.hdri).then((loaded) => {
        if (loaded && PRESET_CONFIGS[this.currentPreset].hdri === cfg.hdri) {
          this.applyHdri(loaded);
        }
      });
    }

    if (this.isStormy()) {
      this.lightningCooldown =
        preset === 'N-STORM' ? 2.0 + Math.random() * 2.8 : 2.8 + Math.random() * 3.5;
    } else {
      this.lightningFlashEnergy = 0;
      this.lightningSecondPulseTimer = -1;
      this.lightningLight.intensity = 0;
    }
  }

  public update(
    delta: number,
    elapsed: number,
    cameraPos: THREE.Vector3,
    aircraftVel?: THREE.Vector3
  ): void {
    const isStorm = this.isStormy();
    const isNightStorm = this.currentPreset === 'N-STORM';

    // Keep night starfield dome centered on camera so stars sit cleanly at infinity
    if (this.nightSkyGroup.visible) {
      this.nightSkyGroup.position.set(cameraPos.x, Math.max(0, cameraPos.y * 0.2), cameraPos.z);
    }
    if (this.overcastDeckGroup.visible) {
      this.overcastDeckGroup.position.set(cameraPos.x, 0, cameraPos.z);
    }

    // Smooth rain curtain fade-in/out and follow camera + tilt streaks realistically with airspeed
    const targetRain = isStorm ? 1 : 0;
    this.rainOpacity += (targetRain - this.rainOpacity) * Math.min(1, delta * 3.4);
    this.rainGroup.visible = this.rainOpacity > 0.01;

    if (this.rainGroup.visible) {
      this.rainGroup.position.set(cameraPos.x, Math.max(cameraPos.y, 12), cameraPos.z);

      // Base storm wind vector + realistic relative airflow tilt from aircraft airspeed
      let wx = -11.5;
      let wy = -38.0;
      let wz = -6.0;
      if (aircraftVel) {
        const speed = aircraftVel.length();
        if (speed > 5) {
          // Clamp airflow streak contribution so high-speed rain stays taut & dramatic
          const factor = Math.min(speed * 0.28, 82) / speed;
          wx -= aircraftVel.x * factor;
          wy -= aircraftVel.y * factor * 0.55;
          wz -= aircraftVel.z * factor;
        }
      }
      this.rainWindVec.set(wx, wy, wz);

      // Subtle floodlight proximity boost near the CVN-76 flight deck in N-STORM
      const deckDist = Math.hypot(cameraPos.x, cameraPos.z);
      const deckGlow = isNightStorm ? THREE.MathUtils.clamp(1.0 - deckDist / 260, 0, 1) * 0.35 : 0;

      for (const mat of this.rainMaterials) {
        mat.uniforms['uTime'].value = elapsed;
        mat.uniforms['uOpacity'].value = this.rainOpacity * (this.flirMode ? 0.28 : 1.0);
        mat.uniforms['uFlash'].value = this.lightningFlashEnergy;
        mat.uniforms['uNight'].value = isNightStorm ? 1.0 : 0.0;
        mat.uniforms['uDeckGlow'].value = deckGlow;
        (mat.uniforms['uWindVec'].value as THREE.Vector3).copy(this.rainWindVec);
      }
    }

    // Storm / Night-Storm lightning simulation
    if (isStorm) {
      this.lightningCooldown -= delta;
      if (this.lightningCooldown <= 0) {
        this.triggerLightningStrike();
        this.lightningCooldown = isNightStorm
          ? 3.8 + Math.random() * 5.6
          : 4.8 + Math.random() * 7.2;
      }

      if (this.lightningSecondPulseTimer >= 0) {
        this.lightningSecondPulseTimer -= delta;
        if (this.lightningSecondPulseTimer <= 0) {
          this.lightningFlashEnergy = Math.max(
            this.lightningFlashEnergy,
            this.lightningSecondPulseStrength
          );
          this.lightningSecondPulseTimer = -1;
        }
      }

      if (this.lightningFlashEnergy > 0.001) {
        this.lightningFlashEnergy *= Math.exp(-delta * (isNightStorm ? 6.8 : 7.8));
      } else {
        this.lightningFlashEnergy = 0;
      }

      // Stark blue-white lightning flood in N-STORM vs dramatic storm flash in day STORM
      this.lightningLight.intensity = this.lightningFlashEnergy * (isNightStorm ? 6.8 : 4.4);
      this.scene.backgroundIntensity =
        this.baseBgIntensity + this.lightningFlashEnergy * (isNightStorm ? 0.56 : 0.42);
      this.scene.environmentIntensity =
        this.baseEnvIntensity + this.lightningFlashEnergy * (isNightStorm ? 0.48 : 0.34);
    }
  }

  public triggerLightningStrike(): void {
    const distanceNorm = Math.random(); // 0 = near overhead, 1 = distant squall
    const strength = THREE.MathUtils.lerp(1.0, 0.48, distanceNorm);

    const azimuth = Math.random() * Math.PI * 2;
    this.lightningLight.position.set(
      Math.cos(azimuth) * 280,
      220 + Math.random() * 140,
      Math.sin(azimuth) * 280
    );

    this.lightningFlashEnergy = strength;

    // 70% chance of realistic double-flicker restrike
    if (Math.random() < 0.7) {
      this.lightningSecondPulseTimer = 0.085 + Math.random() * 0.11;
      this.lightningSecondPulseStrength = strength * (0.58 + Math.random() * 0.36);
    }

    this.callbacks.onLightningStrike?.(distanceNorm);
  }

  private applyHdri(loaded: LoadedHdri): void {
    this.scene.background = loaded.background;
    this.scene.environment = loaded.environment;
  }

  private async preloadAllHdris(): Promise<void> {
    const keys: HdriKey[] = ['day', 'golden', 'storm'];
    for (const key of keys) {
      await this.loadHdri(key);
    }
  }

  private loadHdri(key: HdriKey): Promise<LoadedHdri | null> {
    const cached = this.hdriCache.get(key);
    if (cached) {
      return Promise.resolve(cached);
    }

    const pending = this.hdriPending.get(key);
    if (pending) {
      return pending;
    }

    const promise = new Promise<LoadedHdri | null>((resolve) => {
      this.rgbeLoader.load(
        HDRI_PATHS[key],
        (texture) => {
          texture.mapping = THREE.EquirectangularReflectionMapping;
          texture.colorSpace = THREE.LinearSRGBColorSpace;

          const envRenderTarget = this.pmremGenerator.fromEquirectangular(texture);
          const loaded: LoadedHdri = {
            background: texture,
            environment: envRenderTarget.texture,
            envRenderTarget,
          };

          this.hdriCache.set(key, loaded);
          this.hdriPending.delete(key);
          resolve(loaded);
        },
        undefined,
        (err) => {
          console.warn(`[Atmosphere] Failed to load HDRI ${HDRI_PATHS[key]}:`, err);
          this.hdriPending.delete(key);
          resolve(null);
        }
      );
    });

    this.hdriPending.set(key, promise);
    return promise;
  }

  /**
   * Builds a crisp upper-hemisphere starfield dome (1,600 stars, 1 draw call)
   * plus a subtle soft-glow moon disc aligned with the NIGHT moonlight key light.
   */
  /**
   * Builds a thick, dark procedural overcast cloud ceiling (1 draw call, pure GLSL noise)
   * used exclusively in N-CLOUD mode to obscure stars/moon and deepen night ambience.
   */
  private buildOvercastCloudDeck(): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(36000, 36000, 1, 1);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {},
      ]),
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        #include <fog_pars_vertex>
        void main() {
          vUv = uv;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        #include <fog_pars_fragment>

        float hash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash2(i);
          float b = hash2(i + vec2(1.0, 0.0));
          float c = hash2(i + vec2(0.0, 1.0));
          float d = hash2(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        void main() {
          vec2 p = vUv * 18.0;
          float n = noise2(p) * 0.55 + noise2(p * 2.1 + 3.7) * 0.30 + noise2(p * 4.3 - 1.4) * 0.15;
          float edgeFade = 1.0 - smoothstep(0.32, 0.49, length(vUv - vec2(0.5)));
          vec3 col = mix(vec3(0.015, 0.025, 0.045), vec3(0.055, 0.082, 0.125), n);
          gl_FragColor = vec4(col, edgeFade * 0.94);
          #include <fog_fragment>
        }
      `,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 1400;
    mesh.frustumCulled = false;
    mesh.renderOrder = -2;
    return mesh;
  }

  private buildNightSkyDome(): THREE.Mesh {
    const starCount = 1600;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const sizes = new Float32Array(starCount);

    let seed = 7618;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const radius = 14800;
    for (let i = 0; i < starCount; i++) {
      // Upper hemisphere cleanly above horizon (elevation 3°..89°)
      const u = rand();
      const sinEl = 0.055 + Math.pow(u, 0.78) * 0.945;
      const cosEl = Math.sqrt(Math.max(0, 1 - sinEl * sinEl));
      const az = rand() * Math.PI * 2;

      positions[i * 3 + 0] = Math.cos(az) * cosEl * radius;
      positions[i * 3 + 1] = sinEl * radius;
      positions[i * 3 + 2] = Math.sin(az) * cosEl * radius;

      // Natural stellar color variation (crisp blue-white, pure white, faint warm gold)
      const tint = rand();
      const bright = 0.45 + Math.pow(rand(), 2.2) * 0.55;
      if (tint < 0.35) {
        colors[i * 3 + 0] = 0.76 * bright;
        colors[i * 3 + 1] = 0.88 * bright;
        colors[i * 3 + 2] = 1.0 * bright;
      } else if (tint < 0.85) {
        colors[i * 3 + 0] = 0.94 * bright;
        colors[i * 3 + 1] = 0.96 * bright;
        colors[i * 3 + 2] = 1.0 * bright;
      } else {
        colors[i * 3 + 0] = 1.0 * bright;
        colors[i * 3 + 1] = 0.9 * bright;
        colors[i * 3 + 2] = 0.74 * bright;
      }

      sizes[i] = 1.2 + Math.pow(rand(), 3.0) * 2.8;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        varying vec3 vColor;
        void main() {
          vColor = aColor;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        void main() {
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float a = pow(1.0 - d, 1.8);
          gl_FragColor = vec4(vColor, a);
        }
      `,
    });

    const stars = new THREE.Points(starGeo, starMat);
    stars.frustumCulled = false;
    stars.renderOrder = -2;
    this.nightSkyGroup.add(stars);

    // Soft glowing moon disc aligned with NIGHT directional moonlight
    const moonCanvas = document.createElement('canvas');
    moonCanvas.width = 128;
    moonCanvas.height = 128;
    const mCtx = moonCanvas.getContext('2d');
    if (mCtx) {
      const halo = mCtx.createRadialGradient(64, 64, 14, 64, 64, 62);
      halo.addColorStop(0, 'rgba(232, 242, 255, 1.0)');
      halo.addColorStop(0.28, 'rgba(216, 232, 255, 0.92)');
      halo.addColorStop(0.42, 'rgba(135, 178, 235, 0.28)');
      halo.addColorStop(1, 'rgba(90, 140, 210, 0.0)');
      mCtx.fillStyle = halo;
      mCtx.fillRect(0, 0, 128, 128);
    }
    const moonTex = new THREE.CanvasTexture(moonCanvas);
    moonTex.colorSpace = THREE.SRGBColorSpace;
    const moonMat = new THREE.MeshBasicMaterial({
      map: moonTex,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const moonMesh = new THREE.Mesh(new THREE.PlaneGeometry(1150, 1150), moonMat);
    moonMesh.frustumCulled = false;
    moonMesh.renderOrder = -1;
    // Billboard orientation updated gently toward origin (sufficient at 13.5 km)
    moonMesh.lookAt(0, 0, 0);
    this.nightSkyGroup.add(moonMesh);

    return moonMesh;
  }

  /**
   * Builds one GPU-animated storm rain curtain layer with dynamic wind-velocity tilt,
   * floodlight catch in N-STORM, and electric blue-white lightning illumination.
   */
  private buildRainLayer(opts: {
    dropCount: number;
    spreadXZ: number;
    spreadY: number;
    minClearance: number;
    streakWidth: number;
    lengthMin: number;
    lengthMax: number;
    fadeNear: number;
    fadeMid: number;
    fadeFarStart: number;
    fadeFarEnd: number;
    alphaScale: number;
  }): THREE.ShaderMaterial {
    const { dropCount, spreadXZ, spreadY, minClearance } = opts;
    const positions = new Float32Array(dropCount * 4 * 3);
    const seeds = new Float32Array(dropCount * 4 * 4);
    const uvs = new Float32Array(dropCount * 4 * 2);
    const indices = new Uint32Array(dropCount * 6);

    for (let i = 0; i < dropCount; i++) {
      const rx = (Math.random() - 0.5) * spreadXZ;
      const ry = (Math.random() - 0.5) * spreadY;
      const rz = (Math.random() - 0.5) * spreadXZ;

      // Avoid streaks clipping right inside the camera lens
      const radialDist = Math.hypot(rx, rz);
      const scaleOut =
        radialDist < minClearance ? minClearance / Math.max(radialDist, 0.3) : 1.0;
      const x = rx * scaleOut;
      const z = rz * scaleOut;

      const phase = Math.random();
      const speed = 0.85 + Math.random() * 0.65;
      const length = opts.lengthMin + Math.random() * (opts.lengthMax - opts.lengthMin);
      const alphaVar = 0.42 + Math.random() * 0.58;

      const vBase = i * 4;
      const corners: [number, number][] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ];

      for (let c = 0; c < 4; c++) {
        const vi = vBase + c;
        positions[vi * 3 + 0] = x;
        positions[vi * 3 + 1] = ry;
        positions[vi * 3 + 2] = z;

        seeds[vi * 4 + 0] = phase;
        seeds[vi * 4 + 1] = speed;
        seeds[vi * 4 + 2] = length;
        seeds[vi * 4 + 3] = alphaVar;

        uvs[vi * 2 + 0] = corners[c][0];
        uvs[vi * 2 + 1] = corners[c][1];
      }

      const idxBase = i * 6;
      indices[idxBase + 0] = vBase + 0;
      indices[idxBase + 1] = vBase + 1;
      indices[idxBase + 2] = vBase + 2;
      indices[idxBase + 3] = vBase + 0;
      indices[idxBase + 4] = vBase + 2;
      indices[idxBase + 5] = vBase + 3;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uFlash: { value: 0 },
        uNight: { value: 0 },
        uDeckGlow: { value: 0 },
        uWindVec: { value: this.rainWindVec.clone() },
        uBoxXZ: { value: spreadXZ },
        uBoxY: { value: spreadY },
        uWidth: { value: opts.streakWidth },
        uFadeParams: {
          value: new THREE.Vector4(opts.fadeNear, opts.fadeMid, opts.fadeFarStart, opts.fadeFarEnd),
        },
        uAlphaScale: { value: opts.alphaScale },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform vec3 uWindVec;
        uniform float uBoxXZ;
        uniform float uBoxY;
        uniform float uWidth;
        uniform vec4 uFadeParams;
        varying vec2 vUv;
        varying float vAlpha;

        void main() {
          vUv = uv;
          float phase = aSeed.x;
          float speed = aSeed.y;
          float streakLen = aSeed.z;
          float alphaVar = aSeed.w;

          float windMag = max(length(uWindVec), 1.0);
          vec3 windDir = uWindVec / windMag;
          float speedBoost = clamp(windMag / 38.0, 1.0, 2.35);

          vec3 drift = uWindVec * (uTime * speed * 0.92) + vec3(0.0, -phase * uBoxY, 0.0);
          vec3 basePos = position;
          float halfXZ = uBoxXZ * 0.5;
          float halfY = uBoxY * 0.5;
          basePos.x = mod(basePos.x + drift.x + halfXZ, uBoxXZ) - halfXZ;
          basePos.y = mod(basePos.y + drift.y + halfY, uBoxY) - halfY;
          basePos.z = mod(basePos.z + drift.z + halfXZ, uBoxXZ) - halfXZ;

          // Billboard width perpendicular to camera & dynamic wind-tilted streak direction
          vec4 worldCenter = modelMatrix * vec4(basePos, 1.0);
          vec3 toCam = normalize(cameraPosition - worldCenter.xyz);
          vec3 rightVec = cross(toCam, windDir);
          float rLen = length(rightVec);
          rightVec = rLen > 0.001 ? rightVec / rLen : vec3(1.0, 0.0, 0.0);

          float lenFinal = streakLen * speedBoost;
          vec3 offset = rightVec * ((uv.x - 0.5) * uWidth) + windDir * ((uv.y - 0.5) * lenFinal);
          vec3 finalPos = basePos + offset;

          float dist = length(cameraPosition - (modelMatrix * vec4(finalPos, 1.0)).xyz);
          float distFade =
            smoothstep(uFadeParams.x, uFadeParams.y, dist) *
            (1.0 - smoothstep(uFadeParams.z, uFadeParams.w, dist));
          vAlpha = alphaVar * distFade;

          gl_Position = projectionMatrix * modelViewMatrix * vec4(finalPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform float uFlash;
        uniform float uNight;
        uniform float uDeckGlow;
        uniform float uAlphaScale;
        varying vec2 vUv;
        varying float vAlpha;

        void main() {
          float edgeX = 1.0 - abs(vUv.x * 2.0 - 1.0);
          float coreX = pow(clamp(edgeX, 0.0, 1.0), 1.45);
          float fadeY = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.62, vUv.y);

          float nightAlphaBoost = mix(1.0, 0.92 + uDeckGlow * 0.55 + uFlash * 0.95, uNight);
          float alpha = coreX * fadeY * vAlpha * uOpacity * (uAlphaScale * nightAlphaBoost + uFlash * 0.26);
          if (alpha < 0.004) discard;

          vec3 dayStormCol = vec3(0.68, 0.78, 0.88);
          vec3 nightStormCol = mix(vec3(0.32, 0.46, 0.64), vec3(0.76, 0.68, 0.56), uDeckGlow);
          vec3 baseCol = mix(dayStormCol, nightStormCol, uNight);
          vec3 flashCol = vec3(0.88, 0.95, 1.0);
          vec3 rainColor = mix(baseCol, flashCol, clamp(uFlash * 1.15, 0.0, 1.0));

          gl_FragColor = vec4(rainColor, min(alpha, 0.85));
        }
      `,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    this.rainGroup.add(mesh);

    return material;
  }

  public dispose(): void {
    this.overcastDeckGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
    this.pmremGenerator.dispose();
    for (const entry of this.hdriCache.values()) {
      entry.background.dispose();
      entry.envRenderTarget.dispose();
    }
    this.hdriCache.clear();
  }
}
