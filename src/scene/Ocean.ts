import * as THREE from 'three';
import { Water } from 'three/examples/jsm/objects/Water.js';
import type { SeaState, WeatherPreset } from '../types';

interface OceanPresetStyle {
  waterColor: number;
  sunColor: number;
  baseDistortion: number;
}

interface SeaStateMotion {
  waveSize: number;
  distortionMultiplier: number;
  timeScale: number;
  pitchAmpDeg: number;
  rollAmpDeg: number;
  heaveAmpMeters: number;
  swellFreq: number;
}

const OCEAN_PRESETS: Record<WeatherPreset, OceanPresetStyle> = {
  NOON: {
    waterColor: 0x06233d,
    sunColor: 0xfff0d4,
    baseDistortion: 3.2,
  },
  GOLDEN: {
    waterColor: 0x081e33,
    sunColor: 0xffa64d,
    baseDistortion: 3.4,
  },
  DAWN: {
    waterColor: 0x071729,
    sunColor: 0xd99b66,
    baseDistortion: 3.0,
  },
  STORM: {
    waterColor: 0x050e17,
    sunColor: 0x5c728a,
    baseDistortion: 6.2,
  },
  NIGHT: {
    waterColor: 0x020812,
    sunColor: 0x1e324a,
    baseDistortion: 3.1,
  },
  'N-CLOUD': {
    waterColor: 0x01040a,
    sunColor: 0x111b29,
    baseDistortion: 4.5,
  },
  'N-STORM': {
    waterColor: 0x010409,
    sunColor: 0x182536,
    baseDistortion: 6.8,
  },
};

const SEA_STATE_CONFIG: Record<SeaState, SeaStateMotion> = {
  CALM: {
    waveSize: 2.35,
    distortionMultiplier: 0.72,
    timeScale: 0.55,
    pitchAmpDeg: 0.16,
    rollAmpDeg: 0.25,
    heaveAmpMeters: 0.14,
    swellFreq: 0.32,
  },
  MOD: {
    waveSize: 1.55,
    distortionMultiplier: 1.0,
    timeScale: 1.0,
    pitchAmpDeg: 0.42,
    rollAmpDeg: 0.68,
    heaveAmpMeters: 0.34,
    swellFreq: 0.46,
  },
  ROUGH: {
    waveSize: 0.92,
    distortionMultiplier: 1.38,
    timeScale: 1.58,
    pitchAmpDeg: 0.92,
    rollAmpDeg: 1.55,
    heaveAmpMeters: 0.72,
    swellFreq: 0.64,
  },
};

export interface CarrierSeaMotion {
  heave: number;
  pitchRad: number;
  rollRad: number;
}

/**
 * Official Three.js Water ocean surface (80,000m x 80,000m) with deep maritime
 * preset calibration, sea-state synchronized wave scale/speed, and carrier wake foam.
 */
export class Ocean {
  public readonly group = new THREE.Group();
  private readonly water: Water;
  private readonly wakeMaterial: THREE.ShaderMaterial;
  private readonly baseSunColor = new THREE.Color(0xfff0d4);
  private readonly lightningSunColor = new THREE.Color(0xd8ecff);
  private readonly carrierMotionOut: CarrierSeaMotion = { heave: 0, pitchRad: 0, rollRad: 0 };

  private weather: WeatherPreset = 'NOON';
  private seaState: SeaState = 'MOD';
  private reflectionExcluded: THREE.Object3D[] = [];
  private reflectionSavedVis: boolean[] = [];

  constructor(sunDirection: THREE.Vector3) {
    const waterGeometry = new THREE.PlaneGeometry(80000, 80000);

    const textureLoader = new THREE.TextureLoader();
    const waterNormals = textureLoader.load('/textures/waternormals.jpg');
    waterNormals.wrapS = THREE.RepeatWrapping;
    waterNormals.wrapT = THREE.RepeatWrapping;

    const initialStyle = OCEAN_PRESETS.NOON;
    this.water = new Water(waterGeometry, {
      textureWidth: 256,
      textureHeight: 256,
      waterNormals,
      sunDirection: sunDirection.clone().normalize(),
      sunColor: initialStyle.sunColor,
      waterColor: initialStyle.waterColor,
      distortionScale: initialStyle.baseDistortion,
      fog: true,
    });

    // Exclude heavy combat VFX, rain curtains, cockpit & steam from the planar mirror reflection pass
    const origOnBeforeRender = this.water.onBeforeRender;
    this.water.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
      const excluded = this.reflectionExcluded;
      const saved = this.reflectionSavedVis;
      for (let i = 0; i < excluded.length; i++) {
        saved[i] = excluded[i].visible;
        excluded[i].visible = false;
      }
      origOnBeforeRender.call(this.water, renderer, scene, camera, geometry, material, group);
      for (let i = 0; i < excluded.length; i++) {
        excluded[i].visible = saved[i];
      }
    };

    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = 0;
    this.water.receiveShadow = false;
    this.group.add(this.water);

    // Subtle stern wake ribbon trailing behind the carrier (carrier bow points -Z, stern +Z)
    this.wakeMaterial = this.createWakeMaterial();
    const wakeGeo = new THREE.PlaneGeometry(58, 520, 1, 1);
    const wakeMesh = new THREE.Mesh(wakeGeo, this.wakeMaterial);
    wakeMesh.rotation.x = -Math.PI / 2;
    wakeMesh.position.set(0, 0.14, 415);
    wakeMesh.renderOrder = 2;
    this.group.add(wakeMesh);

    this.applyUniforms();
  }

  public setReflectionExcludedObjects(objects: THREE.Object3D[]): void {
    this.reflectionExcluded = objects;
    this.reflectionSavedVis = new Array<boolean>(objects.length).fill(false);
  }

  public setWeather(preset: WeatherPreset, sunDirection: THREE.Vector3): void {
    this.weather = preset;
    this.water.material.uniforms['sunDirection'].value.copy(sunDirection).normalize();
    this.applyUniforms();
  }

  public setSeaState(seaState: SeaState): void {
    this.seaState = seaState;
    this.applyUniforms();
  }

  public getSeaState(): SeaState {
    return this.seaState;
  }

  /**
   * Smoothly recenters the 80,000m x 80,000m Three.js Water plane on the player's XZ position.
   * Three.js Water evaluates wave normals in worldPosition.xz space, so recentering preserves
   * 100% seamless wave/UV continuity while the carrier stern wake stays anchored at world origin.
   */
  public recenter(worldX: number, worldZ: number): void {
    this.water.position.x = worldX;
    this.water.position.z = worldZ;
  }

  public update(
    delta: number,
    elapsed: number,
    sunDirection: THREE.Vector3,
    lightningFlash = 0
  ): void {
    const sea = SEA_STATE_CONFIG[this.seaState];
    const isStorm = this.weather === 'STORM' || this.weather === 'N-STORM';
    const stormBoost = this.weather === 'N-STORM' ? 1.32 : isStorm ? 1.22 : 1.0;

    this.water.material.uniforms['time'].value += delta * 0.65 * sea.timeScale * stormBoost;
    this.water.material.uniforms['sunDirection'].value.copy(sunDirection).normalize();

    // Flash bright silvery-blue specular ocean highlights during lightning bolts
    const sunColUniform = this.water.material.uniforms['sunColor'].value as THREE.Color;
    if (lightningFlash > 0.01) {
      sunColUniform.copy(this.baseSunColor).lerp(
        this.lightningSunColor,
        Math.min(1, lightningFlash * 0.92)
      );
    } else {
      sunColUniform.copy(this.baseSunColor);
    }

    this.wakeMaterial.uniforms['uTime'].value = elapsed;
    const baseWake =
      this.weather === 'N-STORM'
        ? 0.14
        : this.weather === 'N-CLOUD'
          ? 0.13
          : this.weather === 'NIGHT'
          ? 0.24
          : this.weather === 'STORM'
            ? 0.36
            : this.weather === 'DAWN'
              ? 0.56
              : 0.72;
    this.wakeMaterial.uniforms['uBrightness'].value = Math.min(1.0, baseWake + lightningFlash * 0.58);
  }

  /**
   * Computes smooth, realistic carrier heave/pitch/roll motion for the current sea state.
   */
  public sampleCarrierMotion(elapsed: number): CarrierSeaMotion {
    const sea = SEA_STATE_CONFIG[this.seaState];
    const stormMult = this.weather === 'N-STORM' ? 1.32 : this.weather === 'STORM' ? 1.25 : 1.0;
    const f = sea.swellFreq;

    const pitchDeg =
      (Math.sin(elapsed * f * 1.15) * 0.72 + Math.sin(elapsed * f * 2.05 + 1.1) * 0.28) *
      sea.pitchAmpDeg *
      stormMult;

    const rollDeg =
      (Math.sin(elapsed * f * 0.85 + 0.6) * 0.78 + Math.cos(elapsed * f * 1.62 + 2.3) * 0.22) *
      sea.rollAmpDeg *
      stormMult;

    const heave =
      (Math.sin(elapsed * f * 1.05 + 0.35) * 0.75 + Math.cos(elapsed * f * 1.9) * 0.25) *
      sea.heaveAmpMeters *
      stormMult;

    this.carrierMotionOut.heave = heave;
    this.carrierMotionOut.pitchRad = THREE.MathUtils.degToRad(pitchDeg);
    this.carrierMotionOut.rollRad = THREE.MathUtils.degToRad(rollDeg);
    return this.carrierMotionOut;
  }

  private applyUniforms(): void {
    const style = OCEAN_PRESETS[this.weather];
    const sea = SEA_STATE_CONFIG[this.seaState];

    this.baseSunColor.setHex(style.sunColor);

    const uniforms = this.water.material.uniforms;
    uniforms['waterColor'].value.setHex(style.waterColor);
    uniforms['sunColor'].value.setHex(style.sunColor);
    uniforms['distortionScale'].value = style.baseDistortion * sea.distortionMultiplier;
    uniforms['size'].value = sea.waveSize;
  }

  private createWakeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uBrightness: { value: 0.7 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uBrightness;
        varying vec2 vUv;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        void main() {
          // vUv.y = 1 near stern, 0 far behind carrier
          float along = 1.0 - vUv.y;
          float halfWidth = mix(0.24, 0.49, along);
          float distFromCenter = abs(vUv.x - 0.5);

          float edge = 1.0 - smoothstep(halfWidth * 0.55, halfWidth, distFromCenter);
          float sternFade = smoothstep(0.0, 0.08, along) * (1.0 - smoothstep(0.25, 1.0, along));

          vec2 scrollUv = vec2(vUv.x * 7.5, vUv.y * 26.0 + uTime * 1.45);
          float n1 = noise(scrollUv);
          float n2 = noise(scrollUv * 2.3 - vec2(0.0, uTime * 0.8));
          float foam = smoothstep(0.32, 0.82, n1 * 0.65 + n2 * 0.35);

          // Twin propwash ribbons
          float twinTrack = exp(-pow((abs(distFromCenter - 0.11) / 0.075), 2.0));
          float alpha = edge * sternFade * (foam * 0.42 + twinTrack * foam * 0.35) * 0.48;
          if (alpha < 0.005) discard;

          vec3 col = vec3(0.76, 0.86, 0.94) * uBrightness;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }
}
