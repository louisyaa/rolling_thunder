import * as THREE from 'three';
import type {
  AlliedContactBlip,
  AlliedHudSnapshot,
  FlightPhase,
  WingmanOrder,
} from '../types';
import type { EnemyManager } from './EnemyManager';

export interface AlliedForcesCallbacks {
  onFireAlliedMissile: (
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3,
    targetBanditId: number,
    kind: 'AIM-120' | 'AIM-9X' | 'ALLIED_SAM'
  ) => void;
  onFireAlliedTracer: (
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    shooterVel: THREE.Vector3,
    speedMps?: number,
    damage?: number
  ) => void;
}

interface ColoredGeoPart {
  geo: THREE.BufferGeometry;
  color: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const M_TO_FT = 3.28084;
const GRAVITY = 9.81;

// Allied Aegis Escort Destroyer (USS BARRY · DDG-52) formation offset relative to CVN-76
// (~1.1 km off CVN-76 starboard bow: hypot(660, 880) = 1100 m)
const DDG_OFFSET_X = 660;
const DDG_OFFSET_Z = -880;
const DDG_CARRIER_DEFENSE_RANGE_M = 5500;
const DDG_SAM_MIN_RANGE_M = 1200;
const DDG_SAM_COOLDOWN_S = 7.5;
const DDG_CIWS_RANGE_M = 2200;
const DDG_CIWS_MUZZLE_VEL = 1150;

const VIPER_FORM_RIGHT_M = 45;
const VIPER_FORM_AFT_M = 18;
const VIPER_FORM_UP_M = 3;
const VIPER_MISSILE_COOLDOWN_S = 9.5;
const VIPER_GUN_RANGE_M = 1400;
const VIPER_GUN_MUZZLE_VEL = 1050;

function mergeColoredGeometries(parts: ColoredGeoPart[]): THREE.BufferGeometry {
  const prepared: Array<{ geo: THREE.BufferGeometry; r: number; g: number; b: number }> = [];
  let totalVerts = 0;
  const tmpColor = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geo;
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.attributes['normal']) {
      g.computeVertexNormals();
    }
    const pos = g.attributes['position'];
    if (pos) {
      totalVerts += pos.count;
      tmpColor.setHex(parts[i].color);
      prepared.push({ geo: g, r: tmpColor.r, g: tmpColor.g, b: tmpColor.b });
    }
    if (g !== src) {
      src.dispose();
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    const g = item.geo;
    const pos = g.attributes['position'] as THREE.BufferAttribute;
    const norm = g.attributes['normal'] as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, offset);
    normals.set(norm.array as Float32Array, offset);
    const vertCount = pos.count;
    for (let v = 0; v < vertCount; v++) {
      const ci = offset + v * 3;
      colors[ci + 0] = item.r;
      colors[ci + 1] = item.g;
      colors[ci + 2] = item.b;
    }
    offset += vertCount * 3;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Phase 5 Allied Carrier Strike Group & AI Wingman Manager:
 * - USS BARRY · DDG-52 (Arleigh Burke Aegis Escort Destroyer, < 6 draw calls, active SM-2 SAM & CIWS defense)
 * - VIPER 2 (Friendly F/A-18E Wingman, < 7 draw calls, [Y] FORM UP / ENGAGE TARGET AI with pooled missiles & cannon)
 *
 * Pure JS, 100% WASM-free, ZERO THREE.PointLights, zero per-frame GC allocations.
 * `group` holds hulls, masts, airframes & nav lights (reflected cleanly in ocean).
 * `vfxGroup` holds wake foam & afterburner cones (excluded from 256px Water reflection pass).
 */
export class AlliedForcesManager {
  public readonly group = new THREE.Group();
  public readonly vfxGroup = new THREE.Group();

  private readonly callbacks: AlliedForcesCallbacks;

  // Shared materials
  private readonly ddgHullMat: THREE.MeshStandardMaterial;
  private readonly ddgHotMat: THREE.MeshStandardMaterial;
  private readonly viperAirframeMat: THREE.MeshStandardMaterial;
  private readonly viperTrimMat: THREE.MeshStandardMaterial;
  private readonly viperAbMat: THREE.MeshBasicMaterial;
  private readonly ddgWakeMat: THREE.ShaderMaterial;

  // USS BARRY (DDG-52) nodes & combat state
  private readonly ddgRoot = new THREE.Group();
  private readonly ddgRadarMesh: THREE.Mesh;
  private readonly ddgCiwsPivot: THREE.Group;
  private readonly ddgWakeMesh: THREE.Mesh;
  private readonly ddgPos = new THREE.Vector3(DDG_OFFSET_X, 0, DDG_OFFSET_Z);
  private ddgSamCooldown = 4.0;
  private ddgSamNoticeCooldown = 0;
  private ddgCiwsBurstTimer = 0;
  private ddgCiwsBurstCooldown = 1.5;
  private ddgCiwsFireAccum = 0;
  private ddgEngaging = false;

  // VIPER 2 (Friendly F/A-18E Wingman) nodes & AI state
  private readonly viperRoot = new THREE.Group();
  private readonly viperAbMesh: THREE.Mesh;
  private readonly viperPos = new THREE.Vector3(1200, 340, -600);
  private readonly viperVel = new THREE.Vector3(0, 0, -195);
  private readonly viperDir = new THREE.Vector3(0, 0, -1);
  private readonly viperUp = new THREE.Vector3(0, 1, 0);
  private viperSpeed = 195;
  private viperOrbitAngle = -Math.PI * 0.25;
  private wingmanOrder: WingmanOrder = 'FORM_UP';
  private wingmanTargetBanditId: number | null = null;
  private viperMissileCooldown = 3.5;
  private viperGunAccum = 0;
  private viperThrottleVisual = 0.72;

  // Radio callout state
  private radioText: string | null = null;
  private radioTimer = 0;

  // Single pooled nav-light THREE.Points for BOTH DDG-52 (4 lights) and VIPER 2 (3 lights) = 1 draw call
  private readonly navPositions: Float32Array;
  private readonly navColors: Float32Array;
  private readonly navAlphas: Float32Array;
  private readonly navSizes: Float32Array;
  private readonly navGeo: THREE.BufferGeometry;
  private readonly navPoints: THREE.Points;

  // Reusable HUD contacts & snapshot (zero per-frame GC)
  private readonly ddgBlip: AlliedContactBlip = {
    id: 'DDG',
    label: 'ALLY DDG',
    kind: 'SHIP',
    active: true,
    x: DDG_OFFSET_X,
    y: 12,
    z: DDG_OFFSET_Z,
    vx: 0,
    vy: 0,
    vz: 0,
    headingDeg: 0,
    altitudeFt: 0,
  };
  private readonly viperBlip: AlliedContactBlip = {
    id: 'VIPER2',
    label: 'VIPER 2',
    kind: 'AIRCRAFT',
    active: true,
    x: 1200,
    y: 340,
    z: -600,
    vx: 0,
    vy: 0,
    vz: -195,
    headingDeg: 0,
    altitudeFt: 1115,
  };
  private readonly contacts: AlliedContactBlip[] = [this.ddgBlip, this.viperBlip];
  private readonly snapshot: AlliedHudSnapshot = {
    ddgActive: true,
    ddgEngaging: false,
    wingmanActive: true,
    wingmanOrder: 'FORM_UP',
    wingmanTargetBanditId: null,
    radioText: null,
    radioTimer: 0,
    contacts: this.contacts,
  };

  // Scratch vectors & matrices (zero per-frame allocations)
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpDesiredDir = new THREE.Vector3();
  private readonly tmpDesiredUp = new THREE.Vector3();
  private readonly tmpOldDir = new THREE.Vector3();
  private readonly tmpLatAcc = new THREE.Vector3();
  private readonly tmpBack = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpOrthoUp = new THREE.Vector3();
  private readonly tmpFwdHoriz = new THREE.Vector3();
  private readonly tmpRightHoriz = new THREE.Vector3();
  private readonly tmpTargetPt = new THREE.Vector3();
  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpLaunchVel = new THREE.Vector3();
  private readonly tmpLaunchDir = new THREE.Vector3();
  private readonly tmpAxis = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpLocalNav = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);

  private prewarmSavedDdgWake = true;
  private prewarmSavedNav = true;
  private prewarmSavedAb = true;

  constructor(callbacks: AlliedForcesCallbacks) {
    this.callbacks = callbacks;
    this.group.name = 'allied-strike-group';
    this.vfxGroup.name = 'allied-strike-group-vfx';

    // Materials (zero PointLights!)
    this.ddgHullMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.34,
    });
    this.ddgHotMat = new THREE.MeshStandardMaterial({
      color: 0x2c343d,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.62,
      metalness: 0.28,
    });
    this.viperAirframeMat = new THREE.MeshStandardMaterial({
      color: 0x8c98a5,
      roughness: 0.46,
      metalness: 0.36,
    });
    this.viperTrimMat = new THREE.MeshStandardMaterial({
      color: 0x1a232e,
      roughness: 0.22,
      metalness: 0.78,
    });
    this.viperAbMat = new THREE.MeshBasicMaterial({
      color: 0x52c8ff,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // 1. Build USS BARRY · DDG-52 (Arleigh Burke-class Aegis Escort Destroyer)
    this.ddgRoot.name = 'uss-barry-ddg52';
    const ddgHull = new THREE.Mesh(this.buildAegisDestroyerHull(), this.ddgHullMat);
    ddgHull.castShadow = false;
    ddgHull.receiveShadow = false;
    this.ddgRoot.add(ddgHull);

    const ddgThermal = new THREE.Mesh(this.buildDdgThermalParts(), this.ddgHotMat);
    ddgThermal.castShadow = false;
    ddgThermal.receiveShadow = false;
    this.ddgRoot.add(ddgThermal);

    this.ddgRadarMesh = new THREE.Mesh(this.buildRadarBar(), this.ddgHullMat);
    this.ddgRadarMesh.position.set(0, 27.6, -10);
    this.ddgRoot.add(this.ddgRadarMesh);

    this.ddgCiwsPivot = this.buildCiwsTurret();
    this.ddgCiwsPivot.position.set(0, 14.8, 12);
    this.ddgRoot.add(this.ddgCiwsPivot);

    this.ddgRoot.position.copy(this.ddgPos);
    this.group.add(this.ddgRoot);

    // DDG wake foam ribbon in vfxGroup (excluded from 256px Water reflection pass)
    this.ddgWakeMat = this.createWakeMaterial();
    const wakeGeo = new THREE.PlaneGeometry(28, 260, 1, 1);
    this.ddgWakeMesh = new THREE.Mesh(wakeGeo, this.ddgWakeMat);
    this.ddgWakeMesh.rotation.x = -Math.PI / 2;
    this.ddgWakeMesh.position.set(this.ddgPos.x, 0.14, this.ddgPos.z + 195);
    this.ddgWakeMesh.renderOrder = 2;
    this.vfxGroup.add(this.ddgWakeMesh);

    // 2. Build VIPER 2 (Allied AI F/A-18E Wingman)
    this.viperRoot.name = 'viper-2-wingman';
    const viperBody = new THREE.Mesh(this.buildHornetAirframe(), this.viperAirframeMat);
    viperBody.castShadow = false;
    viperBody.receiveShadow = false;
    this.viperRoot.add(viperBody);

    const viperTrim = new THREE.Mesh(this.buildHornetTrim(), this.viperTrimMat);
    viperTrim.castShadow = false;
    viperTrim.receiveShadow = false;
    this.viperRoot.add(viperTrim);

    this.viperRoot.position.copy(this.viperPos);
    this.group.add(this.viperRoot);

    // Afterburner cones live in vfxGroup (excluded from 256px Water reflection pass)
    this.viperAbMesh = new THREE.Mesh(this.buildAfterburnerGeometry(), this.viperAbMat);
    this.viperAbMesh.renderOrder = 11;
    this.vfxGroup.add(this.viperAbMesh);

    // 3. Single shared THREE.Points draw call for ALL allied nav lights (4 ship + 3 wingman = 7)
    const navCount = 7;
    this.navPositions = new Float32Array(navCount * 3);
    this.navColors = new Float32Array(navCount * 3);
    this.navAlphas = new Float32Array(navCount);
    this.navSizes = new Float32Array(navCount);

    // DDG: 0=Port Red, 1=Stbd Green, 2=Masthead White, 3=Aft Deck Amber
    this.setNavColor(0, 1.0, 0.18, 0.14);
    this.setNavColor(1, 0.16, 1.0, 0.36);
    this.setNavColor(2, 0.88, 0.96, 1.0);
    this.setNavColor(3, 1.0, 0.72, 0.25);
    // VIPER 2: 4=Port Red, 5=Stbd Green, 6=Dorsal Cyan-White Strobe
    this.setNavColor(4, 1.0, 0.18, 0.14);
    this.setNavColor(5, 0.16, 1.0, 0.36);
    this.setNavColor(6, 0.48, 0.94, 1.0);

    this.navGeo = new THREE.BufferGeometry();
    this.navGeo.setAttribute('position', new THREE.BufferAttribute(this.navPositions, 3));
    this.navGeo.setAttribute('aColor', new THREE.BufferAttribute(this.navColors, 3));
    this.navGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.navAlphas, 1));
    this.navGeo.setAttribute('aSize', new THREE.BufferAttribute(this.navSizes, 1));

    const navMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aAlpha;
        attribute float aSize;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (600.0 / max(-mvPos.z, 2.0)), 3.0, 24.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.01) discard;
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float glow = pow(1.0 - d, 1.7);
          gl_FragColor = vec4(vColor * (1.25 + glow * 0.55), glow * vAlpha);
        }
      `,
    });

    this.navPoints = new THREE.Points(this.navGeo, navMat);
    this.navPoints.frustumCulled = false;
    this.navPoints.renderOrder = 14;
    this.group.add(this.navPoints);

    this.orientViper();
  }

  public getSnapshot(): AlliedHudSnapshot {
    return this.snapshot;
  }

  public getWingmanOrder(): WingmanOrder {
    return this.wingmanOrder;
  }

  public cycleWingmanOrder(hasBandits: boolean): WingmanOrder {
    this.wingmanOrder = this.wingmanOrder === 'FORM_UP' ? 'ENGAGE' : 'FORM_UP';
    if (this.wingmanOrder === 'FORM_UP') {
      this.wingmanTargetBanditId = null;
      this.setRadioCallout('VIPER 2 — REJOINING', 3.4);
    } else {
      this.setRadioCallout(
        hasBandits ? 'VIPER 2 — FOX 3 / ENGAGING!' : 'VIPER 2 — WEAPONS FREE (NO BANDITS)',
        3.4
      );
    }
    this.snapshot.wingmanOrder = this.wingmanOrder;
    return this.wingmanOrder;
  }

  public setRadioCallout(text: string, duration = 3.2): void {
    this.radioText = text;
    this.radioTimer = duration;
    this.snapshot.radioText = text;
    this.snapshot.radioTimer = duration;
  }

  public resetForSortie(carrierPos: THREE.Vector3): void {
    this.wingmanOrder = 'FORM_UP';
    this.wingmanTargetBanditId = null;
    this.ddgSamCooldown = 4.0;
    this.ddgSamNoticeCooldown = 0;
    this.ddgCiwsBurstTimer = 0;
    this.ddgCiwsBurstCooldown = 1.5;
    this.ddgCiwsFireAccum = 0;
    this.ddgEngaging = false;
    this.viperMissileCooldown = 3.5;
    this.viperGunAccum = 0;
    this.viperOrbitAngle = -Math.PI * 0.25;
    this.viperPos.set(
      carrierPos.x + Math.cos(this.viperOrbitAngle) * 1350,
      340,
      carrierPos.z + Math.sin(this.viperOrbitAngle) * 1350
    );
    this.viperSpeed = 195;
    const tangAng = this.viperOrbitAngle + Math.PI * 0.5;
    this.viperDir.set(Math.cos(tangAng), 0, Math.sin(tangAng)).normalize();
    this.viperUp.set(0, 1, 0);
    this.viperVel.copy(this.viperDir).multiplyScalar(this.viperSpeed);
    this.viperRoot.position.copy(this.viperPos);
    this.orientViper();
    this.radioText = null;
    this.radioTimer = 0;
    this.snapshot.wingmanOrder = this.wingmanOrder;
    this.snapshot.wingmanTargetBanditId = null;
    this.snapshot.radioText = null;
    this.snapshot.radioTimer = 0;
  }

  public setFlirThermalBoost(active: boolean): void {
    if (active) {
      this.ddgHullMat.emissive.setHex(0x52606e);
      this.ddgHullMat.emissiveIntensity = 0.36;
      this.ddgHotMat.emissive.setHex(0xffffff);
      this.ddgHotMat.emissiveIntensity = 1.65;
      this.viperAirframeMat.emissive.setHex(0x98a8b8);
      this.viperAirframeMat.emissiveIntensity = 0.65;
      this.viperAbMat.color.setHex(0xffffff);
    } else {
      this.ddgHullMat.emissive.setHex(0x000000);
      this.ddgHullMat.emissiveIntensity = 0;
      this.ddgHotMat.emissive.setHex(0x000000);
      this.ddgHotMat.emissiveIntensity = 0;
      this.viperAirframeMat.emissive.setHex(0x000000);
      this.viperAirframeMat.emissiveIntensity = 0;
      this.viperAbMat.color.setHex(0x52c8ff);
    }
  }

  public setPrewarmState(prewarm: boolean): void {
    if (prewarm) {
      this.prewarmSavedDdgWake = this.ddgWakeMesh.visible;
      this.prewarmSavedNav = this.navPoints.visible;
      this.prewarmSavedAb = this.viperAbMesh.visible;
      this.ddgRoot.visible = true;
      this.ddgWakeMesh.visible = true;
      this.viperRoot.visible = true;
      this.viperAbMesh.visible = true;
      this.navPoints.visible = true;
    } else {
      this.ddgWakeMesh.visible = this.prewarmSavedDdgWake;
      this.navPoints.visible = this.prewarmSavedNav;
      this.viperAbMesh.visible = this.prewarmSavedAb;
    }
  }

  public update(
    dt: number,
    elapsed: number,
    carrierPos: THREE.Vector3,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerFwd: THREE.Vector3,
    playerPhase: FlightPhase,
    enemyManager: EnemyManager,
    lockedBanditId: number | null,
    darkFactor: number
  ): void {
    if (this.radioTimer > 0) {
      this.radioTimer = Math.max(0, this.radioTimer - dt);
      if (this.radioTimer === 0) {
        this.radioText = null;
      }
    }
    if (this.ddgSamNoticeCooldown > 0) {
      this.ddgSamNoticeCooldown = Math.max(0, this.ddgSamNoticeCooldown - dt);
    }

    this.updateDdgEscort(dt, elapsed, carrierPos, enemyManager, darkFactor);
    this.updateViperWingman(
      dt,
      elapsed,
      carrierPos,
      playerPos,
      playerVel,
      playerFwd,
      playerPhase,
      enemyManager,
      lockedBanditId,
      darkFactor
    );

    // Sync nav points GPU buffers
    (this.navGeo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
    (this.navGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
    (this.navGeo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;

    // Update reusable snapshot
    this.snapshot.ddgActive = true;
    this.snapshot.ddgEngaging = this.ddgEngaging;
    this.snapshot.wingmanActive = true;
    this.snapshot.wingmanOrder = this.wingmanOrder;
    this.snapshot.wingmanTargetBanditId = this.wingmanTargetBanditId;
    this.snapshot.radioText = this.radioText;
    this.snapshot.radioTimer = this.radioTimer;
  }

  private updateDdgEscort(
    dt: number,
    elapsed: number,
    carrierPos: THREE.Vector3,
    enemyManager: EnemyManager,
    darkFactor: number
  ): void {
    // Keep formation ~1.1 km off CVN-76's starboard bow matching heading 000° (-Z)
    this.ddgPos.set(carrierPos.x + DDG_OFFSET_X, 0, carrierPos.z + DDG_OFFSET_Z);
    const swellPitch = Math.sin(elapsed * 0.52 + 1.1) * 0.011;
    const swellRoll = Math.cos(elapsed * 0.44 + 0.7) * 0.018;
    const swellHeave = Math.sin(elapsed * 0.48 + 0.5) * 0.3;

    this.ddgRoot.position.set(this.ddgPos.x, swellHeave, this.ddgPos.z);
    this.ddgRoot.rotation.set(swellPitch, 0, swellRoll);
    this.ddgRadarMesh.rotation.y = elapsed * 1.4;

    this.ddgWakeMesh.position.set(this.ddgPos.x, 0.14, this.ddgPos.z + 195);
    this.ddgWakeMat.uniforms['uTime'].value = elapsed;
    this.ddgWakeMat.uniforms['uBrightness'].value = THREE.MathUtils.lerp(0.72, 0.18, darkFactor);

    // DDG nav lights (indices 0..3)
    const shipAlpha = 0.25 + darkFactor * 0.75;
    const shipSize = 2.4 + darkFactor * 2.2;
    this.updateDdgNavPoint(0, -10.8, 13.5, -16, shipAlpha, shipSize);
    this.updateDdgNavPoint(1, 10.8, 13.5, -16, shipAlpha, shipSize);
    this.updateDdgNavPoint(2, 0, 29.8, -10, shipAlpha * 0.95, shipSize * 1.15);
    this.updateDdgNavPoint(3, 0, 8.2, 62, shipAlpha * 0.85, shipSize * 0.95);

    // Active carrier airspace defense against bandits within 5.5 km of CVN-76
    this.ddgSamCooldown = Math.max(0, this.ddgSamCooldown - dt);
    this.ddgCiwsBurstCooldown = Math.max(0, this.ddgCiwsBurstCooldown - dt);
    this.ddgEngaging = false;

    const bandits = enemyManager.getBandits();
    let samTargetId = -1;
    let samTargetDist = Infinity;
    let ciwsTargetId = -1;
    let ciwsTargetDist = Infinity;

    for (let i = 0; i < bandits.length; i++) {
      const b = bandits[i];
      if (!b.active) continue;
      const dCarrier = b.pos.distanceTo(carrierPos);
      const dShip = b.pos.distanceTo(this.ddgPos);

      if (dCarrier <= DDG_CARRIER_DEFENSE_RANGE_M && dCarrier >= DDG_SAM_MIN_RANGE_M && dShip < samTargetDist) {
        samTargetDist = dShip;
        samTargetId = b.id;
      }
      if (dShip <= DDG_CIWS_RANGE_M && dShip < ciwsTargetDist) {
        ciwsTargetDist = dShip;
        ciwsTargetId = b.id;
      }
    }

    // Fire allied SM-2 defensive SAM from forward VLS cell
    if (samTargetId >= 0) {
      this.ddgEngaging = true;
      if (this.ddgSamCooldown <= 0) {
        this.ddgSamCooldown = DDG_SAM_COOLDOWN_S;
        this.tmpOrigin.set(this.ddgPos.x, 9.0, this.ddgPos.z - 44);
        this.tmpLaunchDir.set(0, 1, 0);
        this.tmpLaunchVel.set(0, 190, 0);
        this.callbacks.onFireAlliedMissile(
          this.tmpOrigin,
          this.tmpLaunchVel,
          this.tmpLaunchDir,
          samTargetId,
          'ALLIED_SAM'
        );
        if (this.ddgSamNoticeCooldown <= 0) {
          this.ddgSamNoticeCooldown = 14.0;
          this.setRadioCallout('USS BARRY — SM-2 LAUNCH', 3.0);
        }
      }
    }

    // Close-in Phalanx CIWS bursts against bandits within 2.2 km of USS BARRY
    if (ciwsTargetId >= 0) {
      this.ddgEngaging = true;
      const tgt = enemyManager.getBanditById(ciwsTargetId);
      if (tgt) {
        this.tmpOrigin.set(this.ddgPos.x, 15.6, this.ddgPos.z + 12);
        const tof = tgt.pos.distanceTo(this.tmpOrigin) / DDG_CIWS_MUZZLE_VEL;
        this.tmpTargetPt.copy(tgt.pos).addScaledVector(tgt.vel, tof * 0.85);
        this.tmpDesiredDir.subVectors(this.tmpTargetPt, this.tmpOrigin).normalize();

        // Rotate CIWS turret smoothly toward target azimuth
        const yaw = Math.atan2(-this.tmpDesiredDir.x, -this.tmpDesiredDir.z);
        this.ddgCiwsPivot.rotation.y = yaw;

        if (this.ddgCiwsBurstTimer > 0) {
          this.ddgCiwsBurstTimer -= dt;
          this.ddgCiwsFireAccum += dt * 16.0;
          while (this.ddgCiwsFireAccum >= 1) {
            this.ddgCiwsFireAccum -= 1;
            this.tmpLaunchDir
              .copy(this.tmpDesiredDir)
              .add(
                this.tmpVecA.set(
                  (Math.random() - 0.5) * 0.035,
                  (Math.random() - 0.5) * 0.035,
                  (Math.random() - 0.5) * 0.035
                )
              )
              .normalize();
            this.tmpLaunchVel.set(0, 0, 0);
            this.callbacks.onFireAlliedTracer(
              this.tmpOrigin,
              this.tmpLaunchDir,
              this.tmpLaunchVel,
              DDG_CIWS_MUZZLE_VEL,
              12
            );
          }
          if (this.ddgCiwsBurstTimer <= 0) {
            this.ddgCiwsBurstCooldown = 2.5;
          }
        } else if (this.ddgCiwsBurstCooldown <= 0) {
          this.ddgCiwsBurstTimer = 1.2;
          this.ddgCiwsFireAccum = 0;
        }
      }
    } else {
      this.ddgCiwsBurstTimer = 0;
      this.ddgCiwsFireAccum = 0;
    }

    // Sync HUD/MFD blip
    this.ddgBlip.x = this.ddgPos.x;
    this.ddgBlip.y = 12;
    this.ddgBlip.z = this.ddgPos.z;
    this.ddgBlip.headingDeg = 0;
  }

  private updateViperWingman(
    dt: number,
    elapsed: number,
    carrierPos: THREE.Vector3,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerFwd: THREE.Vector3,
    playerPhase: FlightPhase,
    enemyManager: EnemyManager,
    lockedBanditId: number | null,
    darkFactor: number
  ): void {
    this.viperMissileCooldown = Math.max(0, this.viperMissileCooldown - dt);

    let targetSpeed = 195;
    let maxG = 4.5;
    let activeTargetId: number | null = null;

    if (playerPhase !== 'AIRBORNE') {
      // Orbit smoothly around the Strike Group until player launches
      this.viperOrbitAngle += dt * 0.14;
      const ox = carrierPos.x + Math.cos(this.viperOrbitAngle) * 1350;
      const oz = carrierPos.z + Math.sin(this.viperOrbitAngle) * 1350;
      this.tmpDesiredDir.set(ox - this.viperPos.x, 340 - this.viperPos.y, oz - this.viperPos.z);
      targetSpeed = 195;
      maxG = 4.0;
      this.viperThrottleVisual = 0.65;
    } else if (this.wingmanOrder === 'ENGAGE') {
      // Pick player's locked bandit first, else nearest alive bandit
      let target = enemyManager.getBanditById(lockedBanditId);
      if (!target) {
        const bandits = enemyManager.getBandits();
        let bestD = Infinity;
        for (let i = 0; i < bandits.length; i++) {
          const b = bandits[i];
          if (!b.active) continue;
          const d = b.pos.distanceTo(this.viperPos);
          if (d < bestD) {
            bestD = d;
            target = b;
          }
        }
      }

      if (target) {
        activeTargetId = target.id;
        const dist = target.pos.distanceTo(this.viperPos);
        // Lead pursuit point
        const leadT = Math.min(2.0, dist / 600);
        this.tmpTargetPt.copy(target.pos).addScaledVector(target.vel, leadT * 0.55);
        this.tmpTargetPt.y = Math.max(220, this.tmpTargetPt.y);
        this.tmpDesiredDir.subVectors(this.tmpTargetPt, this.viperPos);
        targetSpeed = dist > 2000 ? 400 : 345;
        maxG = 7.0;
        this.viperThrottleVisual = 1.0;

        // Fire pooled AIM-120 or AIM-9X when within envelope
        if (this.viperMissileCooldown <= 0 && dist <= 11000 && dist >= 1200) {
          this.tmpVecA.subVectors(target.pos, this.viperPos).normalize();
          const offNoseDeg =
            Math.acos(THREE.MathUtils.clamp(this.viperDir.dot(this.tmpVecA), -1, 1)) * RAD_TO_DEG;
          if (offNoseDeg < 38) {
            this.viperMissileCooldown = VIPER_MISSILE_COOLDOWN_S;
            const kind = dist >= 3500 ? 'AIM-120' : 'AIM-9X';
            this.tmpOrigin.copy(this.viperPos).addScaledVector(this.viperDir, 6.0);
            this.tmpLaunchVel.copy(this.viperVel).addScaledVector(this.viperDir, 60);
            this.callbacks.onFireAlliedMissile(
              this.tmpOrigin,
              this.tmpLaunchVel,
              this.viperDir,
              target.id,
              kind
            );
          }
        }

        // Fire pooled 20mm cannon burst when inside 1.4 km & < 15° nose angle
        if (dist <= VIPER_GUN_RANGE_M) {
          const tof = dist / VIPER_GUN_MUZZLE_VEL;
          this.tmpTargetPt.copy(target.pos).addScaledVector(target.vel, tof * 0.8);
          this.tmpVecA.subVectors(this.tmpTargetPt, this.viperPos).normalize();
          const offNoseDeg =
            Math.acos(THREE.MathUtils.clamp(this.viperDir.dot(this.tmpVecA), -1, 1)) * RAD_TO_DEG;
          if (offNoseDeg < 15) {
            this.viperGunAccum += dt * 15.0;
            while (this.viperGunAccum >= 1) {
              this.viperGunAccum -= 1;
              this.tmpOrigin.copy(this.viperPos).addScaledVector(this.viperDir, 7.5);
              this.callbacks.onFireAlliedTracer(
                this.tmpOrigin,
                this.tmpVecA,
                this.viperVel,
                VIPER_GUN_MUZZLE_VEL,
                12
              );
            }
          } else {
            this.viperGunAccum = 0;
          }
        } else {
          this.viperGunAccum = 0;
        }
      } else {
        // No bandits alive: smoothly hold echelon formation off player starboard wing
        this.computeFormationSteer(playerPos, playerVel, playerFwd);
        const pSpd = Math.max(120, playerVel.length());
        targetSpeed = THREE.MathUtils.clamp(pSpd, 115, 520);
        maxG = 5.5;
        this.viperThrottleVisual = targetSpeed > 320 ? 0.95 : 0.72;
      }
    } else {
      // FORM_UP: smooth echelon formation ~45 m off player's starboard wing
      const alongErr = this.computeFormationSteer(playerPos, playerVel, playerFwd);
      const pSpd = Math.max(115, playerVel.length());
      targetSpeed = THREE.MathUtils.clamp(pSpd + alongErr * 1.6, 115, 520);
      maxG = 6.2;
      this.viperThrottleVisual = targetSpeed > pSpd + 35 || targetSpeed > 325 ? 0.95 : 0.72;
      this.viperGunAccum = 0;
    }

    this.wingmanTargetBanditId = activeTargetId;

    // Hard sea-level floor protection
    if (this.viperPos.y < 95) {
      this.tmpDesiredDir.y = Math.max(this.tmpDesiredDir.y, (130 - this.viperPos.y) * 5.0);
    }

    if (this.tmpDesiredDir.lengthSq() > 1e-4) {
      this.tmpDesiredDir.normalize();
    } else {
      this.tmpDesiredDir.copy(this.viperDir);
    }

    // Smooth speed & capped-G turn
    this.viperSpeed += (targetSpeed - this.viperSpeed) * Math.min(1, dt * 2.2);
    this.tmpOldDir.copy(this.viperDir);

    const dot = THREE.MathUtils.clamp(this.viperDir.dot(this.tmpDesiredDir), -1, 1);
    const ang = Math.acos(dot);
    const maxTurn = ((maxG * GRAVITY) / Math.max(this.viperSpeed, 115)) * dt;
    if (ang > 1e-4) {
      this.tmpAxis.crossVectors(this.viperDir, this.tmpDesiredDir);
      if (this.tmpAxis.lengthSq() > 1e-6) {
        this.tmpAxis.normalize();
        this.viperDir.applyAxisAngle(this.tmpAxis, Math.min(ang, maxTurn)).normalize();
      }
    }

    this.viperVel.copy(this.viperDir).multiplyScalar(this.viperSpeed);
    this.viperPos.addScaledVector(this.viperVel, dt);
    if (this.viperPos.y < 65) {
      this.viperPos.y = 65;
      if (this.viperDir.y < 0.05) {
        this.viperDir.y = 0.05;
        this.viperDir.normalize();
      }
    }

    // Lateral acceleration banking
    this.tmpLatAcc
      .subVectors(this.viperDir, this.tmpOldDir)
      .multiplyScalar(this.viperSpeed / Math.max(dt, 0.004));
    this.tmpDesiredUp.copy(this.worldUp).addScaledVector(this.tmpLatAcc, 0.042).normalize();
    this.viperUp.lerp(this.tmpDesiredUp, Math.min(1, dt * 5.5)).normalize();

    this.viperRoot.position.copy(this.viperPos);
    this.orientViper();

    // Update afterburner cone in vfxGroup anchored at exhaust nozzles
    this.tmpLocalNav.set(0, 0, 8.2).applyQuaternion(this.viperRoot.quaternion).add(this.viperPos);
    this.viperAbMesh.position.copy(this.tmpLocalNav);
    this.viperAbMesh.quaternion.copy(this.viperRoot.quaternion);
    const flick = 0.9 + 0.14 * Math.sin(elapsed * 42);
    const abLen = (2.4 + this.viperThrottleVisual * 4.8) * flick;
    this.viperAbMesh.scale.set(1.0, 1.0, abLen);
    this.viperAbMat.opacity = 0.48 + this.viperThrottleVisual * 0.42;

    // Update Viper 2 nav lights (indices 4..6)
    const airAlpha = 0.35 + darkFactor * 0.65;
    const airSize = 2.0 + darkFactor * 1.9;
    this.updateViperNavPoint(4, -6.8, 0.08, 2.2, airAlpha, airSize);
    this.updateViperNavPoint(5, 6.8, 0.08, 2.2, airAlpha, airSize);
    const strobe = (elapsed * 1.3) % 1.0;
    const strobeOn = strobe < 0.08 || (strobe > 0.16 && strobe < 0.24) ? 1.0 : 0.0;
    this.updateViperNavPoint(6, 0, 1.75, 4.8, strobeOn * (0.55 + darkFactor * 0.45), airSize * 1.35);

    // Sync HUD/MFD blip
    this.viperBlip.x = this.viperPos.x;
    this.viperBlip.y = this.viperPos.y;
    this.viperBlip.z = this.viperPos.z;
    this.viperBlip.vx = this.viperVel.x;
    this.viperBlip.vy = this.viperVel.y;
    this.viperBlip.vz = this.viperVel.z;
    this.viperBlip.headingDeg =
      (((Math.atan2(this.viperDir.x, -this.viperDir.z) * RAD_TO_DEG) % 360) + 360) % 360;
    this.viperBlip.altitudeFt = this.viperPos.y * M_TO_FT;
  }

  private computeFormationSteer(
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerFwd: THREE.Vector3
  ): number {
    this.tmpFwdHoriz.set(playerFwd.x, 0, playerFwd.z);
    if (this.tmpFwdHoriz.lengthSq() < 1e-4) {
      this.tmpFwdHoriz.set(0, 0, -1);
    } else {
      this.tmpFwdHoriz.normalize();
    }
    this.tmpRightHoriz.crossVectors(this.tmpFwdHoriz, this.worldUp).normalize();

    this.tmpTargetPt
      .copy(playerPos)
      .addScaledVector(this.tmpRightHoriz, VIPER_FORM_RIGHT_M)
      .addScaledVector(this.tmpFwdHoriz, -VIPER_FORM_AFT_M);
    this.tmpTargetPt.y = Math.max(68, playerPos.y + VIPER_FORM_UP_M);

    this.tmpVecB.subVectors(this.tmpTargetPt, this.viperPos);
    const dist = this.tmpVecB.length();
    const alongErr = this.tmpVecB.dot(this.tmpFwdHoriz);

    // Blend smoothly toward player velocity vector when close to formation slot
    const blend = THREE.MathUtils.clamp(dist / 220, 0.08, 1.0);
    this.tmpDesiredDir
      .copy(playerVel.lengthSq() > 100 ? playerVel : playerFwd)
      .normalize()
      .lerp(this.tmpVecB.divideScalar(Math.max(dist, 1)), blend);
    return alongErr;
  }

  private orientViper(): void {
    this.tmpBack.copy(this.viperDir).negate();
    this.tmpRight.crossVectors(this.viperDir, this.viperUp);
    if (this.tmpRight.lengthSq() < 1e-5) {
      this.tmpRight.set(1, 0, 0);
    } else {
      this.tmpRight.normalize();
    }
    this.tmpOrthoUp.crossVectors(this.tmpBack, this.tmpRight).normalize();
    this.tmpMat4.makeBasis(this.tmpRight, this.tmpOrthoUp, this.tmpBack);
    this.viperRoot.quaternion.setFromRotationMatrix(this.tmpMat4);
  }

  private setNavColor(idx: number, r: number, g: number, b: number): void {
    this.navColors[idx * 3 + 0] = r;
    this.navColors[idx * 3 + 1] = g;
    this.navColors[idx * 3 + 2] = b;
  }

  private updateDdgNavPoint(
    idx: number,
    lx: number,
    ly: number,
    lz: number,
    alpha: number,
    size: number
  ): void {
    this.tmpLocalNav.set(lx, ly, lz).applyQuaternion(this.ddgRoot.quaternion).add(this.ddgRoot.position);
    this.navPositions[idx * 3 + 0] = this.tmpLocalNav.x;
    this.navPositions[idx * 3 + 1] = this.tmpLocalNav.y;
    this.navPositions[idx * 3 + 2] = this.tmpLocalNav.z;
    this.navAlphas[idx] = alpha;
    this.navSizes[idx] = size;
  }

  private updateViperNavPoint(
    idx: number,
    lx: number,
    ly: number,
    lz: number,
    alpha: number,
    size: number
  ): void {
    this.tmpLocalNav.set(lx, ly, lz).applyQuaternion(this.viperRoot.quaternion).add(this.viperPos);
    this.navPositions[idx * 3 + 0] = this.tmpLocalNav.x;
    this.navPositions[idx * 3 + 1] = this.tmpLocalNav.y;
    this.navPositions[idx * 3 + 2] = this.tmpLocalNav.z;
    this.navAlphas[idx] = alpha;
    this.navSizes[idx] = size;
  }

  public dispose(): void {
    this.ddgHullMat.dispose();
    this.ddgHotMat.dispose();
    this.viperAirframeMat.dispose();
    this.viperTrimMat.dispose();
    this.viperAbMat.dispose();
    this.ddgWakeMat.dispose();
    this.navGeo.dispose();
    (this.navPoints.material as THREE.Material).dispose();
    this.ddgWakeMesh.geometry.dispose();
    this.viperAbMesh.geometry.dispose();
    this.ddgRoot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    });
    this.viperRoot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    });
  }

  private buildAegisDestroyerHull(): THREE.BufferGeometry {
    // US Navy Arleigh Burke Haze Gray livery
    const HULL_GRAY = 0x6b7785;
    const SUPER_GRAY = 0x7d8a98;
    const DECK_DARK = 0x363e47;
    const BOOT_DARK = 0x1d252e;
    const SPY_PANEL = 0x45515e;
    const PAD_MARK = 0xdcc048;

    const parts: ColoredGeoPart[] = [];

    // Boot stripe & hull (155m)
    const boot = new THREE.BoxGeometry(19.6, 4.0, 128);
    boot.translate(0, -1.0, 6);
    parts.push({ geo: boot, color: BOOT_DARK });

    const mainHull = new THREE.BoxGeometry(20.6, 6.2, 124);
    mainHull.translate(0, 3.4, 7);
    parts.push({ geo: mainHull, color: HULL_GRAY });

    // Pointed flared bow (-Z)
    const bow = new THREE.ConeGeometry(10.3, 34, 4);
    bow.rotateY(Math.PI * 0.25);
    bow.rotateX(-Math.PI / 2);
    bow.scale(1.0, 0.56, 1.0);
    bow.translate(0, 3.8, -68);
    parts.push({ geo: bow, color: HULL_GRAY });

    // Weather deck
    const deck = new THREE.BoxGeometry(19.2, 0.5, 120);
    deck.translate(0, 6.6, 7);
    parts.push({ geo: deck, color: DECK_DARK });

    // Helipad
    const pad = new THREE.CylinderGeometry(7.2, 7.2, 0.24, 16);
    pad.translate(0, 6.9, 57);
    parts.push({ geo: pad, color: PAD_MARK });
    const padIn = new THREE.CylinderGeometry(6.2, 6.2, 0.28, 16);
    padIn.translate(0, 6.93, 57);
    parts.push({ geo: padIn, color: DECK_DARK });

    // Forward 5-inch Mk 45 gun
    const turret = new THREE.BoxGeometry(4.2, 2.8, 5.0);
    turret.translate(0, 8.2, -52);
    parts.push({ geo: turret, color: SUPER_GRAY });
    const barrel = new THREE.CylinderGeometry(0.28, 0.34, 8.0, 6);
    barrel.rotateX(Math.PI / 2);
    barrel.translate(0, 8.4, -57.2);
    parts.push({ geo: barrel, color: BOOT_DARK });

    // Forward & Aft VLS decks
    const vlsFwd = new THREE.BoxGeometry(8.2, 1.4, 9.0);
    vlsFwd.translate(0, 7.3, -42);
    parts.push({ geo: vlsFwd, color: DECK_DARK });
    const vlsAft = new THREE.BoxGeometry(8.8, 1.4, 10.0);
    vlsAft.translate(0, 7.3, 39);
    parts.push({ geo: vlsAft, color: DECK_DARK });

    // Forward Aegis superstructure + SPY-1D octagonal panels
    const superFwd = new THREE.BoxGeometry(15.2, 8.4, 34);
    superFwd.translate(0, 10.8, -14);
    parts.push({ geo: superFwd, color: SUPER_GRAY });
    const spyFwd = new THREE.BoxGeometry(4.2, 3.8, 0.6);
    spyFwd.translate(-4.0, 12.8, -31.1);
    parts.push({ geo: spyFwd, color: SPY_PANEL });
    const spyFwd2 = new THREE.BoxGeometry(4.2, 3.8, 0.6);
    spyFwd2.translate(4.0, 12.8, -31.1);
    parts.push({ geo: spyFwd2, color: SPY_PANEL });

    // Bridge & window band
    const bridge = new THREE.BoxGeometry(11.8, 4.4, 14);
    bridge.translate(0, 17.0, -16);
    parts.push({ geo: bridge, color: SUPER_GRAY });
    const winBand = new THREE.BoxGeometry(12.0, 1.1, 4.0);
    winBand.translate(0, 17.6, -21.2);
    parts.push({ geo: winBand, color: BOOT_DARK });

    // Tall tripod Aegis mast
    const mast = new THREE.CylinderGeometry(1.0, 2.8, 11.4, 6);
    mast.translate(0, 22.8, -10);
    parts.push({ geo: mast, color: SUPER_GRAY });

    // Twin angled funnels & aft hangar deckhouse
    const stack1 = new THREE.BoxGeometry(5.8, 6.2, 7.4);
    stack1.translate(0, 16.5, -1);
    parts.push({ geo: stack1, color: HULL_GRAY });
    const stack2 = new THREE.BoxGeometry(5.8, 6.2, 7.4);
    stack2.translate(0, 16.5, 16);
    parts.push({ geo: stack2, color: HULL_GRAY });
    const hangar = new THREE.BoxGeometry(14.2, 7.0, 26);
    hangar.translate(0, 10.2, 22);
    parts.push({ geo: hangar, color: SUPER_GRAY });

    return mergeColoredGeometries(parts);
  }

  private buildDdgThermalParts(): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];
    for (const fz of [-1, 16]) {
      const cap = new THREE.BoxGeometry(5.2, 1.4, 6.4);
      cap.translate(0, 19.9, fz);
      parts.push({ geo: cap, color: 0xffffff });
    }
    return mergeColoredGeometries(parts);
  }

  private buildRadarBar(): THREE.BufferGeometry {
    const bar = new THREE.BoxGeometry(8.6, 0.9, 1.0);
    return mergeColoredGeometries([{ geo: bar, color: 0xd8e2ec }]);
  }

  private buildCiwsTurret(): THREE.Group {
    const g = new THREE.Group();
    const domeGeo = new THREE.CylinderGeometry(1.1, 1.35, 2.6, 8);
    domeGeo.translate(0, 1.3, 0);
    const capGeo = new THREE.SphereGeometry(1.1, 8, 6);
    capGeo.translate(0, 2.6, 0);
    const gunGeo = new THREE.BoxGeometry(0.45, 0.45, 3.0);
    gunGeo.translate(0, 1.4, -1.5);
    const mesh = new THREE.Mesh(
      mergeColoredGeometries([
        { geo: domeGeo, color: 0xe6ecf2 },
        { geo: capGeo, color: 0xe6ecf2 },
        { geo: gunGeo, color: 0x1d232b },
      ]),
      this.ddgHullMat
    );
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    g.add(mesh);
    return g;
  }

  private buildHornetAirframe(): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];

    // Fuselage spine
    const body = new THREE.BoxGeometry(1.9, 1.0, 11.4);
    body.translate(0, 0.05, 0.4);
    parts.push({ geo: body, color: 0xffffff });

    // Leading-edge extensions (LEX)
    for (const side of [-1, 1]) {
      const lex = new THREE.BoxGeometry(0.95, 0.22, 4.6);
      lex.translate(side * 1.15, 0.14, -2.6);
      parts.push({ geo: lex, color: 0xffffff });
    }

    // Forward fuselage & nose cone
    const fwd = new THREE.CylinderGeometry(0.44, 0.88, 4.4, 8);
    fwd.rotateX(Math.PI / 2);
    fwd.scale(1.05, 0.68, 1.0);
    fwd.translate(0, 0.02, -6.2);
    parts.push({ geo: fwd, color: 0xffffff });

    const nose = new THREE.ConeGeometry(0.44, 3.0, 8);
    nose.rotateX(-Math.PI / 2);
    nose.scale(1.0, 0.72, 1.0);
    nose.translate(0, -0.02, -9.8);
    parts.push({ geo: nose, color: 0xffffff });

    // Twin rectangular intakes
    for (const side of [-1, 1]) {
      const intake = new THREE.BoxGeometry(0.82, 0.78, 8.6);
      intake.translate(side * 0.88, -0.26, 2.8);
      parts.push({ geo: intake, color: 0xffffff });
    }

    // Main trapezoidal wings
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0.85, -1.6);
    wingShape.lineTo(6.9, 1.4);
    wingShape.lineTo(6.9, 2.9);
    wingShape.lineTo(1.15, 3.0);
    wingShape.closePath();

    for (const side of [-1, 1]) {
      const w = new THREE.ExtrudeGeometry(wingShape, { depth: 0.15, bevelEnabled: false });
      w.rotateX(Math.PI / 2);
      w.scale(side, 1, 1);
      w.translate(0, 0.04, 0);
      parts.push({ geo: w, color: 0xffffff });
    }

    // Outward-canted twin V-tails
    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0);
    finShape.lineTo(2.2, 2.75);
    finShape.lineTo(3.25, 2.75);
    finShape.lineTo(2.65, 0);
    finShape.closePath();

    for (const side of [-1, 1]) {
      const fin = new THREE.ExtrudeGeometry(finShape, { depth: 0.12, bevelEnabled: false });
      fin.rotateY(Math.PI / 2);
      fin.rotateZ(-side * 20 * DEG_TO_RAD);
      fin.translate(side * 1.18, 0.3, 4.7);
      parts.push({ geo: fin, color: 0xffffff });
    }

    // Horizontal stabilators
    const stabShape = new THREE.Shape();
    stabShape.moveTo(1.1, 5.2);
    stabShape.lineTo(4.2, 7.1);
    stabShape.lineTo(4.2, 8.2);
    stabShape.lineTo(1.2, 8.1);
    stabShape.closePath();

    for (const side of [-1, 1]) {
      const stab = new THREE.ExtrudeGeometry(stabShape, { depth: 0.12, bevelEnabled: false });
      stab.rotateX(Math.PI / 2);
      stab.scale(side, 1, 1);
      stab.translate(0, -0.04, 0);
      parts.push({ geo: stab, color: 0xffffff });
    }

    return mergeColoredGeometries(parts);
  }

  private buildHornetTrim(): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];
    const canopy = new THREE.SphereGeometry(0.54, 10, 8);
    canopy.scale(0.88, 0.72, 2.7);
    canopy.translate(0, 0.56, -4.4);
    parts.push({ geo: canopy, color: 0xffffff });

    const tip = new THREE.ConeGeometry(0.22, 1.2, 8);
    tip.rotateX(-Math.PI / 2);
    tip.translate(0, -0.02, -10.8);
    parts.push({ geo: tip, color: 0xffffff });

    for (const side of [-1, 1]) {
      const nozzle = new THREE.CylinderGeometry(0.4, 0.46, 1.1, 10);
      nozzle.rotateX(Math.PI / 2);
      nozzle.translate(side * 0.84, -0.22, 7.75);
      parts.push({ geo: nozzle, color: 0xffffff });
    }
    return mergeColoredGeometries(parts);
  }

  private buildAfterburnerGeometry(): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];
    for (const side of [-1, 1]) {
      const cone = new THREE.CylinderGeometry(0.06, 0.34, 1.0, 10, 1, true);
      cone.rotateX(Math.PI / 2);
      cone.translate(side * 0.84, -0.22, 0.5);
      parts.push({ geo: cone, color: 0xffffff });
    }
    return mergeColoredGeometries(parts);
  }

  private createWakeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uBrightness: { value: 0.72 },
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

        void main() {
          float along = 1.0 - vUv.y;
          float halfWidth = mix(0.22, 0.48, along);
          float dist = abs(vUv.x - 0.5);
          float edge = 1.0 - smoothstep(halfWidth * 0.45, halfWidth, dist);
          float fade = smoothstep(0.0, 0.08, along) * (1.0 - smoothstep(0.22, 1.0, along));
          float n = 0.55 + 0.45 * sin(vUv.y * 38.0 - uTime * 2.8 + hash(floor(vUv * 12.0)) * 3.0);
          float twin = exp(-pow((abs(dist - 0.12) / 0.085), 2.0));
          float alpha = edge * fade * (0.35 + twin * 0.4) * n * 0.46 * uBrightness;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(vec3(0.76, 0.87, 0.96), alpha);
        }
      `,
    });
  }
}
