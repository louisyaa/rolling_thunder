import * as THREE from 'three';
import type {
  AlliedContactBlip,
  AlliedHudSnapshot,
  FlightPhase,
  WingmanOrder,
} from '../types';
import type { EnemyFleetManager } from './EnemyFleetManager';
import type { EnemyManager } from './EnemyManager';

export interface AlliedForcesCallbacks {
  onFireAlliedMissile: (
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3,
    targetBanditId: number | null,
    kind: 'AIM-120' | 'AIM-9X' | 'ALLIED_SAM' | 'HARPOON',
    targetShipId?: number | null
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

interface WingmanEntity {
  index: number;
  callsign: string;
  id: string;
  active: boolean;
  root: THREE.Group;
  exteriorHolder: THREE.Group;
  abMesh: THREE.Mesh;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  dir: THREE.Vector3;
  up: THREE.Vector3;
  speed: number;
  orbitAngle: number;
  targetBanditId: number | null;
  targetShipId: number | null;
  missileCooldown: number;
  gunAccum: number;
  throttleVisual: number;
  formRightM: number;
  formAftM: number;
  formUpM: number;
  blip: AlliedContactBlip;
}

const RAD_TO_DEG = 180 / Math.PI;
const M_TO_FT = 3.28084;
const GRAVITY = 9.81;

const MAX_WINGMEN = 7; // VIPER 2..VIPER 8 => up to 8 friendly F/A-18Es including player

// Staggered echelon / finger-four formation offsets relative to player
const FORMATION_OFFSETS: ReadonlyArray<[number, number, number]> = [
  [45, 18, 3],
  [-45, 18, 3],
  [90, 38, 7],
  [-90, 38, 7],
  [135, 60, 11],
  [-135, 60, 11],
  [180, 82, 15],
];

// Allied Aegis Escort Destroyer (USS BARRY · DDG-52) formation offset relative to CVN-76
const DDG_OFFSET_X = 660;
const DDG_OFFSET_Z = -880;
const DDG_CARRIER_DEFENSE_RANGE_M = 5500;
const DDG_SAM_MIN_RANGE_M = 1200;
const DDG_SAM_COOLDOWN_S = 7.5;
const DDG_CIWS_RANGE_M = 2200;
const DDG_CIWS_MUZZLE_VEL = 1150;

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
 * Phase 5B Allied Carrier Strike Group & F/A-18E Squadron Manager:
 * - USS BARRY · DDG-52 (Arleigh Burke Aegis Escort Destroyer, < 6 draw calls, active SM-2 SAM & CIWS defense)
 * - VIPER 2..VIPER 8 (1–7 friendly F/A-18Es reusing the EXACT player exterior model, ZERO PointLights!)
 * - [Y] Squadron Command: FORMATION (finger-four / echelon) <-> ANGRIFF (engage bandits / ships)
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
  private readonly viperAbMat: THREE.MeshBasicMaterial;
  private readonly viperAbGeo: THREE.BufferGeometry;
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

  // VIPER 2..VIPER 8 Squadron pool
  private readonly wingmen: WingmanEntity[] = [];
  private activeWingmanCount = 1;
  private wingmanOrder: WingmanOrder = 'FORM_UP';

  // Radio callout state
  private radioText: string | null = null;
  private radioTimer = 0;

  // Single pooled nav-light THREE.Points: 4 (DDG) + 7*3 (VIPER 2..8) = 25 vertices (1 draw call)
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
  private readonly contacts: AlliedContactBlip[] = [this.ddgBlip];
  private readonly snapshot: AlliedHudSnapshot = {
    ddgActive: true,
    ddgEngaging: false,
    wingmanActive: true,
    squadronCount: 2,
    wingmanOrder: 'FORM_UP',
    wingmanTargetBanditId: null,
    radioText: null,
    radioTimer: 0,
    contacts: this.contacts,
  };

  // Scratch vectors & matrices (zero per-frame allocations)
  private readonly tmpVecA = new THREE.Vector3();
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
  private prewarmSavedAb: boolean[] = [];

  constructor(callbacks: AlliedForcesCallbacks, exteriorFactory: () => THREE.Group) {
    this.callbacks = callbacks;
    this.group.name = 'allied-strike-group';
    this.vfxGroup.name = 'allied-strike-group-vfx';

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
    this.viperAbMat = new THREE.MeshBasicMaterial({
      color: 0x52c8ff,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.viperAbGeo = this.buildAfterburnerGeometry();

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

    this.ddgWakeMat = this.createWakeMaterial();
    const wakeGeo = new THREE.PlaneGeometry(28, 260, 1, 1);
    this.ddgWakeMesh = new THREE.Mesh(wakeGeo, this.ddgWakeMat);
    this.ddgWakeMesh.rotation.x = -Math.PI / 2;
    this.ddgWakeMesh.position.set(this.ddgPos.x, 0.14, this.ddgPos.z + 195);
    this.ddgWakeMesh.renderOrder = 2;
    this.vfxGroup.add(this.ddgWakeMesh);

    // 2. Build pre-allocated pool of 7 allied F/A-18E wingmen (VIPER 2..VIPER 8)
    for (let i = 0; i < MAX_WINGMEN; i++) {
      const [formRightM, formAftM, formUpM] = FORMATION_OFFSETS[i];
      const num = i + 2;
      const root = new THREE.Group();
      root.name = `viper-${num}-wingman`;
      const exteriorHolder = new THREE.Group();
      exteriorHolder.add(exteriorFactory());
      root.add(exteriorHolder);

      const active = i < this.activeWingmanCount;
      root.visible = active;
      this.group.add(root);

      const abMesh = new THREE.Mesh(this.viperAbGeo, this.viperAbMat);
      abMesh.renderOrder = 11;
      abMesh.visible = active;
      this.vfxGroup.add(abMesh);

      const orbAngle = -Math.PI * 0.25 + (i * Math.PI * 2) / MAX_WINGMEN;
      const pos = new THREE.Vector3(Math.cos(orbAngle) * 1350, 340 + i * 24, Math.sin(orbAngle) * 1350);
      const blip: AlliedContactBlip = {
        id: `VIPER${num}`,
        label: `VIPER ${num}`,
        kind: 'AIRCRAFT',
        active,
        x: pos.x,
        y: pos.y,
        z: pos.z,
        vx: 0,
        vy: 0,
        vz: -195,
        headingDeg: 0,
        altitudeFt: 1115,
      };
      this.contacts.push(blip);

      const w: WingmanEntity = {
        index: i,
        callsign: `VIPER ${num}`,
        id: `VIPER${num}`,
        active,
        root,
        exteriorHolder,
        abMesh,
        pos,
        vel: new THREE.Vector3(0, 0, -195),
        dir: new THREE.Vector3(0, 0, -1),
        up: new THREE.Vector3(0, 1, 0),
        speed: 195,
        orbitAngle: orbAngle,
        targetBanditId: null,
        targetShipId: null,
        missileCooldown: 5.5 + i * 1.4,
        gunAccum: 0,
        throttleVisual: 0.72,
        formRightM,
        formAftM,
        formUpM,
        blip,
      };
      w.root.position.copy(w.pos);
      this.orientWingman(w);
      this.wingmen.push(w);
    }

    // 3. Single shared THREE.Points draw call for ALL allied nav lights
    const navCount = 4 + MAX_WINGMEN * 3;
    this.navPositions = new Float32Array(navCount * 3);
    this.navColors = new Float32Array(navCount * 3);
    this.navAlphas = new Float32Array(navCount);
    this.navSizes = new Float32Array(navCount);

    // DDG: 0..3
    this.setNavColor(0, 1.0, 0.18, 0.14);
    this.setNavColor(1, 0.16, 1.0, 0.36);
    this.setNavColor(2, 0.88, 0.96, 1.0);
    this.setNavColor(3, 1.0, 0.72, 0.25);
    // VIPER 2..8
    for (let i = 0; i < MAX_WINGMEN; i++) {
      const b = 4 + i * 3;
      this.setNavColor(b + 0, 1.0, 0.18, 0.14);
      this.setNavColor(b + 1, 0.16, 1.0, 0.36);
      this.setNavColor(b + 2, 0.48, 0.94, 1.0);
    }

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
  }

  public rebuildWingmanMeshes(exteriorFactory: () => THREE.Group): void {
    for (let i = 0; i < this.wingmen.length; i++) {
      const holder = this.wingmen[i].exteriorHolder;
      while (holder.children.length > 0) {
        holder.remove(holder.children[0]);
      }
      holder.add(exteriorFactory());
    }
  }

  public setSquadronCount(wingmanCount: number, carrierPos: THREE.Vector3): void {
    const clamped = Math.max(1, Math.min(MAX_WINGMEN, Math.round(wingmanCount)));
    this.activeWingmanCount = clamped;
    this.snapshot.squadronCount = clamped + 1;
    this.resetForSortie(carrierPos);
  }

  public getSnapshot(): AlliedHudSnapshot {
    return this.snapshot;
  }

  public getWingmanOrder(): WingmanOrder {
    return this.wingmanOrder;
  }

  public cycleWingmanOrder(hasHostiles: boolean): WingmanOrder {
    this.wingmanOrder = this.wingmanOrder === 'FORM_UP' ? 'ENGAGE' : 'FORM_UP';
    const label = this.activeWingmanCount > 1 ? 'VIPER FLIGHT' : 'VIPER 2';
    if (this.wingmanOrder === 'FORM_UP') {
      for (let i = 0; i < this.wingmen.length; i++) {
        this.wingmen[i].targetBanditId = null;
        this.wingmen[i].targetShipId = null;
      }
      this.setRadioCallout(`${label} — FORMATION`, 3.4);
    } else {
      this.setRadioCallout(
        hasHostiles
          ? `${label} — FOX 3 / ANGRIFF!`
          : `${label} — WAFFEN FREI (KEINE ZIELE)`,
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
    this.ddgSamCooldown = 4.0;
    this.ddgSamNoticeCooldown = 0;
    this.ddgCiwsBurstTimer = 0;
    this.ddgCiwsBurstCooldown = 1.5;
    this.ddgCiwsFireAccum = 0;
    this.ddgEngaging = false;

    for (let i = 0; i < this.wingmen.length; i++) {
      const w = this.wingmen[i];
      w.active = i < this.activeWingmanCount;
      w.root.visible = w.active;
      w.abMesh.visible = w.active;
      w.blip.active = w.active;
      w.targetBanditId = null;
      w.targetShipId = null;
      w.missileCooldown = 6.0 + i * 1.4;
      w.gunAccum = 0;
      w.orbitAngle = -Math.PI * 0.25 + (i * Math.PI * 2) / Math.max(1, this.activeWingmanCount);
      w.pos.set(
        carrierPos.x + Math.cos(w.orbitAngle) * (1350 + (i % 3) * 140),
        340 + i * 24,
        carrierPos.z + Math.sin(w.orbitAngle) * (1350 + (i % 3) * 140)
      );
      w.speed = 195;
      const tangAng = w.orbitAngle + Math.PI * 0.5;
      w.dir.set(Math.cos(tangAng), 0, Math.sin(tangAng)).normalize();
      w.up.set(0, 1, 0);
      w.vel.copy(w.dir).multiplyScalar(w.speed);
      w.root.position.copy(w.pos);
      this.orientWingman(w);

      if (!w.active) {
        const nb = 4 + i * 3;
        this.navAlphas[nb + 0] = 0;
        this.navAlphas[nb + 1] = 0;
        this.navAlphas[nb + 2] = 0;
      }
    }

    this.radioText = null;
    this.radioTimer = 0;
    this.snapshot.squadronCount = this.activeWingmanCount + 1;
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
      this.viperAbMat.color.setHex(0xffffff);
    } else {
      this.ddgHullMat.emissive.setHex(0x000000);
      this.ddgHullMat.emissiveIntensity = 0;
      this.ddgHotMat.emissive.setHex(0x000000);
      this.ddgHotMat.emissiveIntensity = 0;
      this.viperAbMat.color.setHex(0x52c8ff);
    }
  }

  public setPrewarmState(prewarm: boolean): void {
    if (prewarm) {
      this.prewarmSavedDdgWake = this.ddgWakeMesh.visible;
      this.prewarmSavedNav = this.navPoints.visible;
      this.prewarmSavedAb = this.wingmen.map((w) => w.abMesh.visible);
      this.ddgRoot.visible = true;
      this.ddgWakeMesh.visible = true;
      if (this.wingmen[0]) {
        this.wingmen[0].root.visible = true;
        this.wingmen[0].abMesh.visible = true;
      }
      this.navPoints.visible = true;
    } else {
      this.ddgWakeMesh.visible = this.prewarmSavedDdgWake;
      this.navPoints.visible = this.prewarmSavedNav;
      for (let i = 0; i < this.wingmen.length; i++) {
        this.wingmen[i].root.visible = this.wingmen[i].active;
        this.wingmen[i].abMesh.visible = this.prewarmSavedAb[i] ?? this.wingmen[i].active;
      }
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
    fleetManager: EnemyFleetManager,
    lockedBanditId: number | null,
    lockedShipId: number | null,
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
    this.updateSquadron(
      dt,
      elapsed,
      carrierPos,
      playerPos,
      playerVel,
      playerFwd,
      playerPhase,
      enemyManager,
      fleetManager,
      lockedBanditId,
      lockedShipId,
      darkFactor
    );

    (this.navGeo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
    (this.navGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
    (this.navGeo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;

    this.snapshot.ddgActive = true;
    this.snapshot.ddgEngaging = this.ddgEngaging;
    this.snapshot.wingmanActive = this.activeWingmanCount > 0;
    this.snapshot.squadronCount = this.activeWingmanCount + 1;
    this.snapshot.wingmanOrder = this.wingmanOrder;
    this.snapshot.wingmanTargetBanditId = this.wingmen[0]?.targetBanditId ?? null;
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

    const shipAlpha = 0.25 + darkFactor * 0.75;
    const shipSize = 2.4 + darkFactor * 2.2;
    this.updateDdgNavPoint(0, -10.8, 13.5, -16, shipAlpha, shipSize);
    this.updateDdgNavPoint(1, 10.8, 13.5, -16, shipAlpha, shipSize);
    this.updateDdgNavPoint(2, 0, 29.8, -10, shipAlpha * 0.95, shipSize * 1.15);
    this.updateDdgNavPoint(3, 0, 8.2, 62, shipAlpha * 0.85, shipSize * 0.95);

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
          this.setRadioCallout('USS BARRY — SM-2 START', 3.0);
        }
      }
    }

    if (ciwsTargetId >= 0) {
      this.ddgEngaging = true;
      const tgt = enemyManager.getBanditById(ciwsTargetId);
      if (tgt) {
        this.tmpOrigin.set(this.ddgPos.x, 15.6, this.ddgPos.z + 12);
        const tof = tgt.pos.distanceTo(this.tmpOrigin) / DDG_CIWS_MUZZLE_VEL;
        this.tmpTargetPt.copy(tgt.pos).addScaledVector(tgt.vel, tof * 0.85);
        this.tmpDesiredDir.subVectors(this.tmpTargetPt, this.tmpOrigin).normalize();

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
              10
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

    this.ddgBlip.x = this.ddgPos.x;
    this.ddgBlip.y = 12;
    this.ddgBlip.z = this.ddgPos.z;
    this.ddgBlip.headingDeg = 0;
  }

  private updateSquadron(
    dt: number,
    elapsed: number,
    carrierPos: THREE.Vector3,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerFwd: THREE.Vector3,
    playerPhase: FlightPhase,
    enemyManager: EnemyManager,
    fleetManager: EnemyFleetManager,
    lockedBanditId: number | null,
    lockedShipId: number | null,
    darkFactor: number
  ): void {
    const bandits = enemyManager.getBandits();
    const ships = fleetManager.getShips();
    const fleetOn = fleetManager.isFleetEnabled();

    for (let i = 0; i < this.wingmen.length; i++) {
      const w = this.wingmen[i];
      if (!w.active) continue;

      w.missileCooldown = Math.max(0, w.missileCooldown - dt);
      let targetSpeed = 195;
      let maxG = 4.5;
      w.targetBanditId = null;
      w.targetShipId = null;

      if (playerPhase !== 'AIRBORNE') {
        w.orbitAngle += dt * 0.14;
        const r = 1350 + (i % 3) * 140;
        const ox = carrierPos.x + Math.cos(w.orbitAngle) * r;
        const oz = carrierPos.z + Math.sin(w.orbitAngle) * r;
        this.tmpDesiredDir.set(ox - w.pos.x, 340 + i * 24 - w.pos.y, oz - w.pos.z);
        targetSpeed = 195;
        maxG = 4.0;
        w.throttleVisual = 0.65;
      } else if (this.wingmanOrder === 'ENGAGE') {
        // Prefer bandits first (spread targets across squadron)
        let tgtBandit = i === 0 ? enemyManager.getBanditById(lockedBanditId) : null;
        if (!tgtBandit) {
          let bestD = Infinity;
          for (let bi = 0; bi < bandits.length; bi++) {
            const b = bandits[(bi + i) % bandits.length];
            if (!b.active) continue;
            const d = b.pos.distanceTo(w.pos);
            if (d < bestD) {
              bestD = d;
              tgtBandit = b;
            }
          }
        }

        if (tgtBandit) {
          w.targetBanditId = tgtBandit.id;
          const dist = tgtBandit.pos.distanceTo(w.pos);
          const leadT = Math.min(2.0, dist / 600);
          this.tmpTargetPt.copy(tgtBandit.pos).addScaledVector(tgtBandit.vel, leadT * 0.55);
          this.tmpTargetPt.y = Math.max(220, this.tmpTargetPt.y);
          this.tmpDesiredDir.subVectors(this.tmpTargetPt, w.pos);
          targetSpeed = dist > 2000 ? 390 : 335;
          maxG = 6.8;
          w.throttleVisual = 1.0;

          if (w.missileCooldown <= 0 && dist <= 11500 && dist >= 1400) {
            this.tmpVecA.subVectors(tgtBandit.pos, w.pos).normalize();
            const offDeg = Math.acos(THREE.MathUtils.clamp(w.dir.dot(this.tmpVecA), -1, 1)) * RAD_TO_DEG;
            if (offDeg < 38) {
              w.missileCooldown = 13.5 + Math.random() * 4.0;
              const kind = dist >= 3600 ? 'AIM-120' : 'AIM-9X';
              this.tmpOrigin.copy(w.pos).addScaledVector(w.dir, 6.5);
              this.tmpLaunchVel.copy(w.vel).addScaledVector(w.dir, 55);
              this.callbacks.onFireAlliedMissile(this.tmpOrigin, this.tmpLaunchVel, w.dir, tgtBandit.id, kind);
            }
          }

          if (dist <= VIPER_GUN_RANGE_M) {
            const tof = dist / VIPER_GUN_MUZZLE_VEL;
            this.tmpTargetPt.copy(tgtBandit.pos).addScaledVector(tgtBandit.vel, tof * 0.78);
            this.tmpVecA.subVectors(this.tmpTargetPt, w.pos).normalize();
            const offDeg = Math.acos(THREE.MathUtils.clamp(w.dir.dot(this.tmpVecA), -1, 1)) * RAD_TO_DEG;
            if (offDeg < 14) {
              w.gunAccum += dt * 9.0;
              while (w.gunAccum >= 1) {
                w.gunAccum -= 1;
                this.tmpOrigin.copy(w.pos).addScaledVector(w.dir, 7.5);
                this.callbacks.onFireAlliedTracer(this.tmpOrigin, this.tmpVecA, w.vel, VIPER_GUN_MUZZLE_VEL, 6);
              }
            }
          } else {
            w.gunAccum = 0;
          }
        } else if (fleetOn) {
          // Engage hostile surface fleet with standoff Harpoons & passes
          let tgtShip = i === 0 ? fleetManager.getShipById(lockedShipId) : null;
          if (!tgtShip) {
            let bestD = Infinity;
            for (let si = 0; si < ships.length; si++) {
              const sh = ships[(si + i) % ships.length];
              if (!sh.active || sh.sinking) continue;
              const d = sh.pos.distanceTo(w.pos);
              if (d < bestD) {
                bestD = d;
                tgtShip = sh;
              }
            }
          }
          if (tgtShip) {
            w.targetShipId = tgtShip.id;
            const dist = tgtShip.pos.distanceTo(w.pos);
            this.tmpTargetPt.copy(tgtShip.pos);
            this.tmpTargetPt.y = dist > 2600 ? 480 : 280;
            this.tmpDesiredDir.subVectors(this.tmpTargetPt, w.pos);
            targetSpeed = 300;
            maxG = 5.0;
            w.throttleVisual = 0.88;

            if (w.missileCooldown <= 0 && dist <= 17000 && dist >= 2200) {
              this.tmpVecA.subVectors(tgtShip.pos, w.pos).normalize();
              const offDeg = Math.acos(THREE.MathUtils.clamp(w.dir.dot(this.tmpVecA), -1, 1)) * RAD_TO_DEG;
              if (offDeg < 45) {
                w.missileCooldown = 16.0 + Math.random() * 6.0;
                this.tmpOrigin.copy(w.pos).addScaledVector(w.dir, 6.5);
                this.tmpLaunchVel.copy(w.vel).addScaledVector(w.dir, 40);
                this.callbacks.onFireAlliedMissile(
                  this.tmpOrigin,
                  this.tmpLaunchVel,
                  w.dir,
                  null,
                  'HARPOON',
                  tgtShip.id
                );
              }
            }
          } else {
            this.setFormUpTarget(w, playerPos, playerVel, playerFwd);
            targetSpeed = Math.max(150, playerVel.length());
            maxG = 5.5;
          }
        } else {
          this.setFormUpTarget(w, playerPos, playerVel, playerFwd);
          targetSpeed = Math.max(150, playerVel.length());
          maxG = 5.5;
        }
      } else {
        const catchup = this.setFormUpTarget(w, playerPos, playerVel, playerFwd);
        const pSpd = Math.max(145, playerVel.length());
        targetSpeed = THREE.MathUtils.clamp(pSpd + catchup * 0.48, 145, 420);
        maxG = 6.2;
        w.throttleVisual = targetSpeed > 280 ? 0.92 : 0.65;
        w.gunAccum = 0;
      }

      if (w.pos.y < 110) {
        this.tmpDesiredDir.y = Math.max(this.tmpDesiredDir.y, 180);
      }

      this.tmpDesiredDir.normalize();
      this.tmpOldDir.copy(w.dir);
      const maxTurnRate = (maxG * GRAVITY) / Math.max(w.speed, 110);
      const maxAngle = maxTurnRate * dt;
      const dot = THREE.MathUtils.clamp(w.dir.dot(this.tmpDesiredDir), -1, 1);
      const angle = Math.acos(dot);
      if (angle > 1e-4) {
        const step = Math.min(angle, maxAngle);
        this.tmpAxis.crossVectors(w.dir, this.tmpDesiredDir);
        if (this.tmpAxis.lengthSq() > 1e-6) {
          this.tmpAxis.normalize();
          w.dir.applyAxisAngle(this.tmpAxis, step).normalize();
        }
      }

      w.speed += (targetSpeed - w.speed) * Math.min(1, dt * 1.9);
      w.vel.copy(w.dir).multiplyScalar(w.speed);
      w.pos.addScaledVector(w.vel, dt);
      if (w.pos.y < 65) {
        w.pos.y = 65;
        w.dir.y = Math.max(0.08, w.dir.y);
        w.dir.normalize();
      }

      this.tmpLatAcc.subVectors(w.dir, this.tmpOldDir).multiplyScalar(w.speed / Math.max(dt, 0.001));
      this.tmpDesiredUp.copy(this.worldUp).multiplyScalar(GRAVITY).addScaledVector(this.tmpLatAcc, 0.25).normalize();
      w.up.lerp(this.tmpDesiredUp, Math.min(1, dt * 5.2)).normalize();

      w.root.position.copy(w.pos);
      this.orientWingman(w);

      // Afterburner plumes in vfxGroup (excluded from 256px Water reflection pass)
      const abLen = 0.55 + w.throttleVisual * 0.95 + Math.sin(elapsed * 42 + i * 2.1) * 0.1;
      w.abMesh.position.copy(w.pos).addScaledVector(w.dir, -8.3);
      w.abMesh.quaternion.copy(w.root.quaternion);
      w.abMesh.scale.set(0.88, 0.88, abLen);

      const jetAlpha = 0.22 + darkFactor * 0.78;
      const jetSize = 2.0 + darkFactor * 2.0;
      const strobe = (elapsed + i * 0.19) % 1.1;
      const strobeOn = strobe < 0.07 || (strobe > 0.15 && strobe < 0.21) ? 1.0 : 0.0;
      const nb = 4 + i * 3;
      this.updateWingmanNavPoint(w, nb + 0, -6.8, 0.0, 2.0, jetAlpha, jetSize);
      this.updateWingmanNavPoint(w, nb + 1, 6.8, 0.0, 2.0, jetAlpha, jetSize);
      this.updateWingmanNavPoint(w, nb + 2, 0, 1.4, 2.0, strobeOn * (0.45 + darkFactor * 0.55), jetSize * 1.25);

      w.blip.x = w.pos.x;
      w.blip.y = w.pos.y;
      w.blip.z = w.pos.z;
      w.blip.vx = w.vel.x;
      w.blip.vy = w.vel.y;
      w.blip.vz = w.vel.z;
      w.blip.headingDeg = (Math.atan2(w.dir.x, -w.dir.z) * RAD_TO_DEG + 360) % 360;
      w.blip.altitudeFt = Math.max(0, w.pos.y * M_TO_FT);
    }
  }

  private setFormUpTarget(
    w: WingmanEntity,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerFwd: THREE.Vector3
  ): number {
    this.tmpFwdHoriz.set(playerFwd.x, 0, playerFwd.z);
    if (this.tmpFwdHoriz.lengthSq() < 1e-4) this.tmpFwdHoriz.set(0, 0, -1);
    this.tmpFwdHoriz.normalize();
    this.tmpRightHoriz.set(-this.tmpFwdHoriz.z, 0, this.tmpFwdHoriz.x);

    this.tmpTargetPt
      .copy(playerPos)
      .addScaledVector(this.tmpRightHoriz, w.formRightM)
      .addScaledVector(this.tmpFwdHoriz, -w.formAftM);
    this.tmpTargetPt.y = Math.max(120, playerPos.y + w.formUpM);

    const errDist = this.tmpTargetPt.distanceTo(w.pos);
    this.tmpDesiredDir
      .subVectors(this.tmpTargetPt, w.pos)
      .addScaledVector(playerVel.lengthSq() > 400 ? playerFwd : this.tmpFwdHoriz, Math.max(40, 180 - errDist * 0.35));
    return errDist;
  }

  private orientWingman(w: WingmanEntity): void {
    this.tmpBack.copy(w.dir).negate().normalize();
    this.tmpRight.crossVectors(w.up, this.tmpBack);
    if (this.tmpRight.lengthSq() < 1e-6) this.tmpRight.set(1, 0, 0);
    this.tmpRight.normalize();
    this.tmpOrthoUp.crossVectors(this.tmpBack, this.tmpRight).normalize();
    this.tmpMat4.makeBasis(this.tmpRight, this.tmpOrthoUp, this.tmpBack);
    w.root.quaternion.setFromRotationMatrix(this.tmpMat4);
  }

  private setNavColor(idx: number, r: number, g: number, b: number): void {
    this.navColors[idx * 3 + 0] = r;
    this.navColors[idx * 3 + 1] = g;
    this.navColors[idx * 3 + 2] = b;
  }

  private updateDdgNavPoint(idx: number, lx: number, ly: number, lz: number, alpha: number, size: number): void {
    this.tmpLocalNav.set(lx, ly, lz).applyEuler(this.ddgRoot.rotation).add(this.ddgRoot.position);
    this.navPositions[idx * 3 + 0] = this.tmpLocalNav.x;
    this.navPositions[idx * 3 + 1] = this.tmpLocalNav.y;
    this.navPositions[idx * 3 + 2] = this.tmpLocalNav.z;
    this.navAlphas[idx] = alpha;
    this.navSizes[idx] = size;
  }

  private updateWingmanNavPoint(
    w: WingmanEntity,
    idx: number,
    lx: number,
    ly: number,
    lz: number,
    alpha: number,
    size: number
  ): void {
    this.tmpLocalNav.set(lx, ly, lz).applyQuaternion(w.root.quaternion).add(w.pos);
    this.navPositions[idx * 3 + 0] = this.tmpLocalNav.x;
    this.navPositions[idx * 3 + 1] = this.tmpLocalNav.y;
    this.navPositions[idx * 3 + 2] = this.tmpLocalNav.z;
    this.navAlphas[idx] = alpha;
    this.navSizes[idx] = size;
  }

  private buildAegisDestroyerHull(): THREE.BufferGeometry {
    const HULL_GRAY = 0x556475;
    const HULL_DARK = 0x384350;
    const DECK_SLATE = 0x2c3540;
    const MARK_LIGHT = 0xdce6f0;
    const parts: ColoredGeoPart[] = [];

    const hull = new THREE.BoxGeometry(19.5, 9.2, 134);
    hull.translate(0, 4.6, 4);
    parts.push({ geo: hull, color: HULL_GRAY });

    const bow = new THREE.ConeGeometry(13.2, 42, 4);
    bow.rotateY(Math.PI / 4);
    bow.rotateX(-Math.PI / 2);
    bow.scale(1.04, 0.72, 1.0);
    bow.translate(0, 5.2, -84);
    parts.push({ geo: bow, color: HULL_GRAY });

    const deck = new THREE.BoxGeometry(18.0, 0.7, 132);
    deck.translate(0, 9.45, 4);
    parts.push({ geo: deck, color: DECK_SLATE });

    const fwdDeckhouse = new THREE.BoxGeometry(13.6, 9.2, 34);
    fwdDeckhouse.translate(0, 14.0, -16);
    parts.push({ geo: fwdDeckhouse, color: HULL_GRAY });

    const bridge = new THREE.BoxGeometry(14.8, 3.8, 12);
    bridge.translate(0, 20.0, -24);
    parts.push({ geo: bridge, color: HULL_DARK });

    const mast = new THREE.BoxGeometry(2.8, 11.0, 2.8);
    mast.translate(0, 23.0, -10);
    parts.push({ geo: mast, color: HULL_DARK });

    const aftHangar = new THREE.BoxGeometry(14.0, 7.2, 32);
    aftHangar.translate(0, 12.8, 22);
    parts.push({ geo: aftHangar, color: HULL_GRAY });

    const heloPad = new THREE.BoxGeometry(16.2, 0.25, 22);
    heloPad.translate(0, 9.88, 56);
    parts.push({ geo: heloPad, color: MARK_LIGHT });

    return mergeColoredGeometries(parts);
  }

  private buildDdgThermalParts(): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];
    for (const fz of [-2, 14]) {
      const cap = new THREE.BoxGeometry(5.8, 1.8, 7.2);
      cap.translate(0, 19.6, fz);
      parts.push({ geo: cap, color: 0xffffff });
    }
    const fwdVent = new THREE.BoxGeometry(6.8, 1.2, 6.2);
    fwdVent.translate(0, 7.6, -44);
    parts.push({ geo: fwdVent, color: 0xffffff });
    return mergeColoredGeometries(parts);
  }

  private buildRadarBar(): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];
    const bar = new THREE.BoxGeometry(11.0, 1.35, 0.9);
    parts.push({ geo: bar, color: 0xd0dae6 });
    return mergeColoredGeometries(parts);
  }

  private buildCiwsTurret(): THREE.Group {
    const g = new THREE.Group();
    const dome = new THREE.Mesh(
      new THREE.CylinderGeometry(0.95, 1.15, 2.4, 8),
      this.ddgHullMat
    );
    dome.position.y = 1.2;
    g.add(dome);
    const barrel = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.28, 2.1),
      this.ddgHullMat
    );
    barrel.position.set(0, 1.15, -1.2);
    g.add(barrel);
    return g;
  }

  private buildAfterburnerGeometry(): THREE.BufferGeometry {
    const parts: ColoredGeoPart[] = [];
    for (const sx of [-0.66, 0.66]) {
      const cone = new THREE.ConeGeometry(0.38, 3.8, 8, 1, true);
      cone.rotateX(Math.PI / 2);
      cone.translate(sx, 0, -1.9);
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
        uBrightness: { value: 0.65 },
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
        void main() {
          float dx = abs(vUv.x - 0.5) * 2.0;
          float trail = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));
          float width = mix(0.28, 0.96, vUv.y);
          float foam = (1.0 - smoothstep(width * 0.45, width, dx)) * trail;
          float ripple = 0.78 + 0.22 * sin(vUv.y * 44.0 - uTime * 4.5 + dx * 6.0);
          float alpha = foam * ripple * uBrightness * 0.55;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(vec3(0.76, 0.88, 0.96), alpha);
        }
      `,
    });
  }

  public dispose(): void {
    this.ddgWakeMat.dispose();
    this.ddgWakeMesh.geometry.dispose();
    this.navGeo.dispose();
    if (Array.isArray(this.navPoints.material)) {
      for (const m of this.navPoints.material) m.dispose();
    } else {
      this.navPoints.material.dispose();
    }
  }
}
