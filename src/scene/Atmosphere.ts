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
};

export interface AtmosphereCallbacks {
  onLightningStrike?: (distanceNormalized: number) => void;
}

/**
 * Manages real Poly Haven 2K HDRI skies, calibrated PBR lighting,
 * exponential distance haze, wind-swept rain curtain, and storm lightning.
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

  private readonly hdriCache = new Map<HdriKey, LoadedHdri>();
  private readonly hdriPending = new Map<HdriKey, Promise<LoadedHdri | null>>();

  private currentPreset: WeatherPreset = 'NOON';
  private baseBgIntensity = 0.92;
  private baseEnvIntensity = 0.78;

  // Upgraded soft wind-swept storm rain curtain
  private readonly rainGroup = new THREE.Group();
  private readonly rainMaterial: THREE.ShaderMaterial;
  private rainOpacity = 0;

  // Storm lightning state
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

    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();

    this.rgbeLoader = new RGBELoader();
    this.rgbeLoader.setDataType(THREE.HalfFloatType);

    // Primary sun / key directional light with high-coverage carrier shadow frustum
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

    // Storm lightning transient directional flash
    this.lightningLight = new THREE.DirectionalLight(0xcbe2ff, 0);
    this.lightningLight.position.set(160, 260, -180);
    this.scene.add(this.lightningLight);

    // Build fine, soft, wind-swept rain curtain mesh
    this.rainMaterial = this.buildRainCurtain();
    this.rainGroup.visible = false;
    this.scene.add(this.rainGroup);

    this.setPreset('NOON');

    // Warm-preload the remaining HDRIs in background so preset switching is instant
    void this.preloadAllHdris();
  }

  public getPreset(): WeatherPreset {
    return this.currentPreset;
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDirection;
  }

  public getStormFactor(): number {
    return this.currentPreset === 'STORM' ? 1 : 0;
  }

  public setPreset(preset: WeatherPreset): void {
    this.currentPreset = preset;
    const cfg = PRESET_CONFIGS[preset];

    this.renderer.toneMappingExposure = cfg.exposure;
    this.baseBgIntensity = cfg.backgroundIntensity;
    this.baseEnvIntensity = cfg.environmentIntensity;
    this.scene.backgroundIntensity = cfg.backgroundIntensity;
    this.scene.environmentIntensity = cfg.environmentIntensity;

    // Position sun from azimuth & elevation
    const elev = THREE.MathUtils.degToRad(cfg.sunElevationDeg);
    const azim = THREE.MathUtils.degToRad(cfg.sunAzimuthDeg);
    this.sunDirection.set(
      Math.cos(elev) * Math.sin(azim),
      Math.sin(elev),
      Math.cos(elev) * Math.cos(azim)
    ).normalize();

    this.sunLight.position.copy(this.sunDirection).multiplyScalar(420);
    this.sunLight.target.position.set(0, 18, 0);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.color.setHex(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;

    this.hemiLight.color.setHex(cfg.hemiSkyColor);
    this.hemiLight.groundColor.setHex(cfg.hemiGroundColor);
    this.hemiLight.intensity = cfg.hemiIntensity;

    this.scene.fog = new THREE.FogExp2(cfg.fogColor, cfg.fogDensity);

    // Apply cached HDRI immediately or fall back cleanly while loading
    const cached = this.hdriCache.get(cfg.hdri);
    if (cached) {
      this.applyHdri(cached);
    } else {
      this.scene.background = new THREE.Color(cfg.fallbackBgColor);
      void this.loadHdri(cfg.hdri).then((loaded) => {
        if (loaded && PRESET_CONFIGS[this.currentPreset].hdri === cfg.hdri) {
          this.applyHdri(loaded);
        }
      });
    }

    if (preset === 'STORM') {
      this.lightningCooldown = 2.8 + Math.random() * 3.5;
    } else {
      this.lightningFlashEnergy = 0;
      this.lightningSecondPulseTimer = -1;
      this.lightningLight.intensity = 0;
    }
  }

  public update(delta: number, elapsed: number, cameraPos: THREE.Vector3): void {
    const isStorm = this.currentPreset === 'STORM';

    // Smooth rain curtain fade-in/out and follow camera smoothly
    const targetRain = isStorm ? 1 : 0;
    this.rainOpacity += (targetRain - this.rainOpacity) * Math.min(1, delta * 3.2);
    this.rainGroup.visible = this.rainOpacity > 0.01;

    if (this.rainGroup.visible) {
      this.rainGroup.position.set(cameraPos.x, Math.max(cameraPos.y, 12), cameraPos.z);
      this.rainMaterial.uniforms['uTime'].value = elapsed;
      this.rainMaterial.uniforms['uOpacity'].value = this.rainOpacity;
      this.rainMaterial.uniforms['uFlash'].value = this.lightningFlashEnergy;
    }

    // Storm lightning simulation
    if (isStorm) {
      this.lightningCooldown -= delta;
      if (this.lightningCooldown <= 0) {
        this.triggerLightningStrike();
        this.lightningCooldown = 4.8 + Math.random() * 7.2;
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
        this.lightningFlashEnergy *= Math.exp(-delta * 7.8);
      } else {
        this.lightningFlashEnergy = 0;
      }

      this.lightningLight.intensity = this.lightningFlashEnergy * 4.4;
      this.scene.backgroundIntensity =
        this.baseBgIntensity + this.lightningFlashEnergy * 0.42;
      this.scene.environmentIntensity =
        this.baseEnvIntensity + this.lightningFlashEnergy * 0.34;
    }
  }

  public triggerLightningStrike(): void {
    const distanceNorm = Math.random(); // 0 = near overhead, 1 = distant squall
    const strength = THREE.MathUtils.lerp(1.0, 0.42, distanceNorm);

    const azimuth = Math.random() * Math.PI * 2;
    this.lightningLight.position.set(
      Math.cos(azimuth) * 280,
      220 + Math.random() * 140,
      Math.sin(azimuth) * 280
    );

    this.lightningFlashEnergy = strength;

    // 65% chance of realistic double-flicker restrike
    if (Math.random() < 0.65) {
      this.lightningSecondPulseTimer = 0.09 + Math.random() * 0.11;
      this.lightningSecondPulseStrength = strength * (0.55 + Math.random() * 0.35);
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
   * Builds a fine, soft, wind-swept rain curtain around the camera using
   * GPU-animated quads with tapered alpha so streaks feel atmospheric and cinematic.
   */
  private buildRainCurtain(): THREE.ShaderMaterial {
    const dropCount = 3400;
    const positions = new Float32Array(dropCount * 4 * 3);
    const seeds = new Float32Array(dropCount * 4 * 4);
    const uvs = new Float32Array(dropCount * 4 * 2);
    const indices = new Uint32Array(dropCount * 6);

    const spreadXZ = 115;
    const spreadY = 68;

    for (let i = 0; i < dropCount; i++) {
      const rx = (Math.random() - 0.5) * spreadXZ;
      const ry = (Math.random() - 0.5) * spreadY;
      const rz = (Math.random() - 0.5) * spreadXZ;

      // Avoid streaks clipping right inside the camera lens
      const radialDist = Math.hypot(rx, rz);
      const scaleOut = radialDist < 5.5 ? 5.5 / Math.max(radialDist, 0.4) : 1.0;
      const x = rx * scaleOut;
      const z = rz * scaleOut;

      const phase = Math.random();
      const speed = 0.8 + Math.random() * 0.55;
      const length = 1.15 + Math.random() * 1.45;
      const alphaVar = 0.35 + Math.random() * 0.65;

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
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime;
        varying vec2 vUv;
        varying float vAlpha;

        void main() {
          vUv = uv;
          float phase = aSeed.x;
          float speed = aSeed.y;
          float streakLen = aSeed.z;
          float alphaVar = aSeed.w;

          float boxH = 68.0;
          float fall = mod(phase * boxH + uTime * 34.0 * speed, boxH);
          vec3 wind = vec3(-10.5, -34.0, -5.2);
          vec3 windDir = normalize(wind);

          vec3 basePos = position;
          basePos.y = (boxH * 0.5) - fall;
          // Gentle horizontal wind drift wrapped smoothly
          basePos.x = mod(basePos.x + 57.5 - fall * 0.28, 115.0) - 57.5;
          basePos.z = mod(basePos.z + 57.5 - fall * 0.14, 115.0) - 57.5;

          // Billboard width perpendicular to camera & streak direction
          vec4 worldCenter = modelMatrix * vec4(basePos, 1.0);
          vec3 toCam = normalize(cameraPosition - worldCenter.xyz);
          vec3 rightVec = normalize(cross(toCam, windDir));

          float width = 0.024;
          vec3 offset = rightVec * ((uv.x - 0.5) * width) + windDir * ((uv.y - 0.5) * streakLen);
          vec3 finalPos = basePos + offset;

          float dist = length(cameraPosition - (modelMatrix * vec4(finalPos, 1.0)).xyz);
          float distFade = smoothstep(3.0, 12.0, dist) * (1.0 - smoothstep(42.0, 76.0, dist));
          vAlpha = alphaVar * distFade;

          gl_Position = projectionMatrix * modelViewMatrix * vec4(finalPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform float uFlash;
        varying vec2 vUv;
        varying float vAlpha;

        void main() {
          // Soft tapered streak profile (thin core, gentle vertical tail)
          float edgeX = 1.0 - abs(vUv.x * 2.0 - 1.0);
          float coreX = pow(clamp(edgeX, 0.0, 1.0), 1.6);
          float fadeY = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.65, vUv.y);
          float alpha = coreX * fadeY * vAlpha * uOpacity * (0.28 + uFlash * 0.18);
          if (alpha < 0.004) discard;

          vec3 rainColor = mix(vec3(0.56, 0.68, 0.80), vec3(0.86, 0.93, 1.0), clamp(uFlash, 0.0, 1.0));
          gl_FragColor = vec4(rainColor, alpha);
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
    this.pmremGenerator.dispose();
    for (const entry of this.hdriCache.values()) {
      entry.background.dispose();
      entry.envRenderTarget.dispose();
    }
    this.hdriCache.clear();
  }
}
