import * as THREE from 'three';
import type { FlightPhase, RadarBanditBlip } from '../types';

export type BanditAiState =
  | 'PATROL'
  | 'INTERCEPT'
  | 'DOGFIGHT'
  | 'SUPERSONIC_PASS'
  | 'EXTEND'
  | 'EVADE';

export interface EnemyManagerCallbacks {
  onSonicBoom: (
    banditPos: THREE.Vector3,
    listenerPos: THREE.Vector3,
    intensity: number
  ) => void;
  onLaunchEnemyMissile: (
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    dir: THREE.Vector3,
    kind: 'BVR_AAM' | 'IR_AAM'
  ) => void;
  onFireEnemyCannon: (
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    banditVel: THREE.Vector3
  ) => void;
  onBanditDamaged: (hitPos: THREE.Vector3, vel: THREE.Vector3) => void;
  onBanditDestroyed: (pos: THREE.Vector3, vel: THREE.Vector3) => void;
  onEmitSmoke: (pos: THREE.Vector3, vel: THREE.Vector3, dark: boolean) => void;
}

export interface BanditEntity {
  id: number;
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  dir: THREE.Vector3;
  up: THREE.Vector3;
  speed: number;
  hp: number;
  maxHp: number;
  state: BanditAiState;
  stateTimer: number;
  supersonicTimer: number;
  smokeAccum: number;
  orbitAngle: number;
  orbitDir: number;
  orbitRadius: number;
  orbitAlt: number;
  flankSide: number;
  altBias: number;
  prevAheadOfMachCone: boolean;
  sonicBoomCooldown: number;
  isLockingPlayer: boolean;
  lockTimer: number;
  missileCooldown: number;
  gunBurstTimer: number;
  gunCooldownTimer: number;
  gunFireAccum: number;
  evadeDir: THREE.Vector3;
  evadeTimer: number;
  transonicFactor: number;
  flashPhase: number;
  root: THREE.Group;
  abMesh: THREE.Mesh;
  vaporMesh: THREE.Mesh;
  vaporMat: THREE.ShaderMaterial;
}

const MAX_BANDITS = 7;
const BANDIT_MAX_HP = 100;
const BANDIT_GLOBAL_STAGGER_S = 6.0;
const BANDIT_MISSILE_CD_MIN = 15.0;
const BANDIT_MISSILE_CD_MAX = 21.0;
const MAX_ACTIVE_BANDIT_MISSILES = 2;
const BVR_AAM_MIN_RANGE_M = 4800;
const BVR_AAM_MAX_RANGE_M = 13000;
const IR_AAM_MIN_RANGE_M = 800;
const ENEMY_CANNON_MUZZLE_VEL = 980;
const GRAVITY = 9.81;
const M_TO_FT = 3.28084;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Pure-JS geometry merger (zero WASM, zero external util imports).
 * Concatenates non-indexed position & normal arrays into a single BufferGeometry
 * and disposes the temporary source geometries.
 */
function mergeSolidGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i];
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.attributes['normal']) {
      g.computeVertexNormals();
    }
    const pos = g.attributes['position'];
    if (pos) {
      totalVerts += pos.count;
      nonIndexed.push(g);
    }
    if (g !== src) {
      src.dispose();
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (let i = 0; i < nonIndexed.length; i++) {
    const g = nonIndexed[i];
    const pos = g.attributes['position'] as THREE.BufferAttribute;
    const norm = g.attributes['normal'] as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, offset);
    normals.set(norm.array as Float32Array, offset);
    offset += pos.count * 3;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Lightweight procedural supersonic enemy fighter manager (Su-35 / MiG-29 twin-tail silhouette).
 * - Strictly < 8 draw calls per bandit (airframe, dark trim/canopy, AB cones, vapor cone)
 * - 1 single shared THREE.Points draw call for ALL nav lights & blinking strobes
 * - Pre-allocated pool of 4 bandits with tactical dogfight AI, supersonic passes,
 *   Mach-cone sonic boom triggers, enemy missile launches, damage smoke & endless waves.
 */
export class EnemyManager {
  public readonly group = new THREE.Group();

  private readonly callbacks: EnemyManagerCallbacks;
  private readonly bandits: BanditEntity[] = [];
  private readonly blips: RadarBanditBlip[] = [];

  // Shared materials & geometries
  private readonly airframeGeo: THREE.BufferGeometry;
  private readonly trimGeo: THREE.BufferGeometry;
  private readonly abGeo: THREE.BufferGeometry;
  private readonly vaporGeo: THREE.BufferGeometry;
  private readonly airframeMat: THREE.MeshStandardMaterial;
  private readonly trimMat: THREE.MeshStandardMaterial;
  private readonly abMat: THREE.MeshBasicMaterial;

  // Single pooled nav-light & double-blink strobe THREE.Points for all bandits
  private readonly navPositions: Float32Array;
  private readonly navColors: Float32Array;
  private readonly navAlphas: Float32Array;
  private readonly navSizes: Float32Array;
  private readonly navGeo: THREE.BufferGeometry;
  private readonly navPoints: THREE.Points;

  // Wave & combat state (default FREE FLIGHT — toggled via [K] or UI button)
  private combatEnabled = false;
  private autoRespawnWaves = true;
  private missionMaxWaves = 0;
  private missionWave2Count = 3;
  private banditAggroScale = 1.0;
  private waveNumber = 1;
  private splashCount = 0;
  private aliveCount = 0;
  private waveRespawnTimer = 0;
  private waveBannerText: string | null = null;
  private waveBannerTimer = 0;
  private playerLaunchGraceTimer = 0;
  private globalMissileCooldown = 8.5;
  private rwrLockedByEnemy = false;

  // Scratch math objects (zero per-frame heap allocations)
  private readonly tmpDesiredDir = new THREE.Vector3();
  private readonly tmpDesiredUp = new THREE.Vector3();
  private readonly tmpOldDir = new THREE.Vector3();
  private readonly tmpLatAcc = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpBack = new THREE.Vector3();
  private readonly tmpOrthoUp = new THREE.Vector3();
  private readonly tmpToTarget = new THREE.Vector3();
  private readonly tmpToListener = new THREE.Vector3();
  private readonly tmpNosePos = new THREE.Vector3();
  private readonly tmpLocalNav = new THREE.Vector3();
  private readonly tmpMslOrigin = new THREE.Vector3();
  private readonly tmpMslVel = new THREE.Vector3();
  private readonly tmpLeadDir = new THREE.Vector3();
  private readonly tmpGunOrigin = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpAxis = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);

  private prewarmSavedVis: boolean[] = [];

  constructor(callbacks: EnemyManagerCallbacks) {
    this.callbacks = callbacks;
    this.group.name = 'enemy-bandits';

    this.airframeMat = new THREE.MeshStandardMaterial({
      color: 0x35424f,
      roughness: 0.52,
      metalness: 0.28,
    });
    this.trimMat = new THREE.MeshStandardMaterial({
      color: 0x151c24,
      roughness: 0.22,
      metalness: 0.78,
    });
    this.abMat = new THREE.MeshBasicMaterial({
      color: 0xff8424,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.airframeGeo = this.buildAirframeGeometry();
    this.trimGeo = this.buildTrimGeometry();
    this.abGeo = this.buildAfterburnerGeometry();
    this.vaporGeo = new THREE.CylinderGeometry(0.6, 5.2, 4.4, 20, 1, true);
    this.vaporGeo.rotateX(-Math.PI / 2);

    // Pre-allocate 4 lightweight twin-tail bandits
    for (let i = 0; i < MAX_BANDITS; i++) {
      const root = new THREE.Group();
      root.name = `bandit-${i}`;
      root.visible = false;

      const airframe = new THREE.Mesh(this.airframeGeo, this.airframeMat);
      airframe.castShadow = false;
      airframe.receiveShadow = false;
      root.add(airframe);

      const trim = new THREE.Mesh(this.trimGeo, this.trimMat);
      trim.castShadow = false;
      trim.receiveShadow = false;
      root.add(trim);

      const abMesh = new THREE.Mesh(this.abGeo, this.abMat);
      abMesh.position.set(0, 0.0, 8.35);
      abMesh.renderOrder = 11;
      root.add(abMesh);

      const vaporMat = this.createVaporMaterial();
      const vaporMesh = new THREE.Mesh(this.vaporGeo, vaporMat);
      vaporMesh.position.set(0, 0.1, 0.8);
      vaporMesh.visible = false;
      vaporMesh.renderOrder = 13;
      root.add(vaporMesh);

      this.group.add(root);

      const bandit: BanditEntity = {
        id: i,
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(0, 0, -280),
        dir: new THREE.Vector3(0, 0, -1),
        up: new THREE.Vector3(0, 1, 0),
        speed: 280,
        hp: BANDIT_MAX_HP,
        maxHp: BANDIT_MAX_HP,
        state: 'PATROL',
        stateTimer: 0,
        supersonicTimer: 16 + i * 4.5,
        smokeAccum: 0,
        orbitAngle: (i * Math.PI * 2) / MAX_BANDITS,
        orbitDir: i % 2 === 0 ? 1 : -1,
        orbitRadius: 4200 + i * 650,
        orbitAlt: 780 + i * 320,
        flankSide: i % 2 === 0 ? -1 : 1,
        altBias: (i - 1.5) * 180,
        prevAheadOfMachCone: false,
        sonicBoomCooldown: 0,
        isLockingPlayer: false,
        lockTimer: 0,
        missileCooldown: 6.5 + i * 2.5,
        gunBurstTimer: 0,
        gunCooldownTimer: 1.5 + i * 0.5,
        gunFireAccum: 0,
        evadeDir: new THREE.Vector3(1, 0, 0),
        evadeTimer: 0,
        transonicFactor: 0,
        flashPhase: i * 0.37,
        root,
        abMesh,
        vaporMesh,
        vaporMat,
      };
      this.bandits.push(bandit);

      this.blips.push({
        id: i,
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        headingDeg: 0,
        altitudeFt: 0,
        speedMps: 0,
        hp: BANDIT_MAX_HP,
        maxHp: BANDIT_MAX_HP,
        locked: false,
        isFiring: false,
      });
    }

    // 1 single draw call for ALL bandits' wingtip nav lights & dorsal strobes
    const navVerts = MAX_BANDITS * 3;
    this.navPositions = new Float32Array(navVerts * 3);
    this.navColors = new Float32Array(navVerts * 3);
    this.navAlphas = new Float32Array(navVerts);
    this.navSizes = new Float32Array(navVerts);

    for (let i = 0; i < MAX_BANDITS; i++) {
      const base = i * 3;
      // Port Red
      this.navColors[(base + 0) * 3 + 0] = 1.0;
      this.navColors[(base + 0) * 3 + 1] = 0.16;
      this.navColors[(base + 0) * 3 + 2] = 0.14;
      // Starboard Green
      this.navColors[(base + 1) * 3 + 0] = 0.18;
      this.navColors[(base + 1) * 3 + 1] = 1.0;
      this.navColors[(base + 1) * 3 + 2] = 0.36;
      // Dorsal White Strobe
      this.navColors[(base + 2) * 3 + 0] = 0.96;
      this.navColors[(base + 2) * 3 + 1] = 0.98;
      this.navColors[(base + 2) * 3 + 2] = 1.0;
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
          gl_PointSize = clamp(aSize * (560.0 / max(-mvPos.z, 2.0)), 3.0, 26.0);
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
          float glow = pow(1.0 - d, 1.65);
          gl_FragColor = vec4(vColor * (1.2 + glow * 0.6), glow * vAlpha);
        }
      `,
    });

    this.navPoints = new THREE.Points(this.navGeo, navMat);
    this.navPoints.frustumCulled = false;
    this.navPoints.renderOrder = 14;
    this.navPoints.visible = false;
    this.group.add(this.navPoints);
  }

  public getBandits(): readonly BanditEntity[] {
    return this.bandits;
  }

  public getBanditById(id: number | null): BanditEntity | null {
    if (id === null || id < 0 || id >= this.bandits.length) return null;
    const b = this.bandits[id];
    return b.active ? b : null;
  }

  public getRadarBlips(): readonly RadarBanditBlip[] {
    return this.blips;
  }

  public getWaveNumber(): number {
    return this.waveNumber;
  }

  public getSplashCount(): number {
    return this.splashCount;
  }

  public getAliveCount(): number {
    return this.aliveCount;
  }

  public isCombatEnabled(): boolean {
    return this.combatEnabled;
  }

  public getWaveBannerText(): string | null {
    return this.waveBannerText;
  }

  public getWaveBannerTimer(): number {
    return this.waveBannerTimer;
  }

  public isRwrLockedByEnemy(): boolean {
    return this.rwrLockedByEnemy;
  }

  public setFlirThermalBoost(active: boolean): void {
    if (active) {
      this.airframeMat.emissive.setHex(0xb8c4d0);
      this.airframeMat.emissiveIntensity = 0.85;
      this.trimMat.emissive.setHex(0x8894a0);
      this.trimMat.emissiveIntensity = 0.55;
      this.abMat.color.setHex(0xffffff);
      this.abMat.opacity = 1.0;
    } else {
      this.airframeMat.emissive.setHex(0x000000);
      this.airframeMat.emissiveIntensity = 0;
      this.trimMat.emissive.setHex(0x000000);
      this.trimMat.emissiveIntensity = 0;
      this.abMat.color.setHex(0xff8424);
      this.abMat.opacity = 0.88;
    }
  }

  public setPrewarmState(prewarm: boolean): void {
    if (prewarm) {
      this.prewarmSavedVis = this.bandits.map((b) => b.root.visible);
      if (this.bandits[0]) {
        this.bandits[0].root.visible = true;
        this.bandits[0].vaporMesh.visible = true;
      }
      this.navPoints.visible = true;
    } else {
      for (let i = 0; i < this.bandits.length; i++) {
        this.bandits[i].root.visible = this.prewarmSavedVis[i] ?? this.bandits[i].active;
        this.bandits[i].vaporMesh.visible = this.bandits[i].transonicFactor > 0.02;
      }
      this.navPoints.visible = this.aliveCount > 0;
    }
  }

  public notifyPlayerLaunched(): void {
    this.playerLaunchGraceTimer = 9.0;
    this.globalMissileCooldown = Math.max(this.globalMissileCooldown, 9.5);
  }

  public clearThreatLocks(): void {
    this.rwrLockedByEnemy = false;
    this.playerLaunchGraceTimer = 0;
    this.globalMissileCooldown = 8.5;
    for (let i = 0; i < this.bandits.length; i++) {
      this.bandits[i].isLockingPlayer = false;
      this.bandits[i].lockTimer = 0;
      this.bandits[i].missileCooldown = 6.5 + i * 2.5;
      this.bandits[i].gunBurstTimer = 0;
      this.bandits[i].gunFireAccum = 0;
      this.bandits[i].gunCooldownTimer = 1.8;
      this.bandits[i].evadeTimer = 0;
      this.bandits[i].prevAheadOfMachCone = false;
    }
  }

  public notifyIncomingThreat(banditId: number, missilePos: THREE.Vector3): void {
    const b = this.getBanditById(banditId);
    if (!b || b.evadeTimer > 0.4) return;
    // Break hard laterally away from incoming missile line-of-sight
    this.tmpToTarget.subVectors(b.pos, missilePos).normalize();
    b.evadeDir.crossVectors(this.tmpToTarget, this.worldUp);
    if (b.evadeDir.lengthSq() < 0.01) {
      b.evadeDir.set(b.flankSide, 0.25, 0);
    } else {
      b.evadeDir.normalize().multiplyScalar(b.flankSide);
      b.evadeDir.y += 0.22;
      b.evadeDir.normalize();
    }
    b.state = 'EVADE';
    b.evadeTimer = 2.2;
  }

  public spawnWave(waveNum: number, carrierPos: THREE.Vector3, customCount?: number): void {
    this.waveNumber = Math.max(1, waveNum);
    this.waveRespawnTimer = 0;
    const count = Math.min(
      MAX_BANDITS,
      Math.max(1, customCount ?? (this.waveNumber === 1 ? 3 : MAX_BANDITS))
    );

    let active = 0;
    for (let i = 0; i < MAX_BANDITS; i++) {
      const b = this.bandits[i];
      if (i >= count) {
        b.active = false;
        b.root.visible = false;
        this.blips[i].active = false;
        continue;
      }

      // Spread bandits cleanly ahead/flanking CVN-76 bow (-Z) at 3.4-7.6 km, 550-2050 m alt
      const baseAngle = -Math.PI * 0.5 + (i - (count - 1) * 0.5) * 0.92;
      const dist = 3600 + ((i * 1150 + this.waveNumber * 500) % 3800);
      const alt = 620 + ((i * 410 + this.waveNumber * 180) % 1380);
      const sx = carrierPos.x + Math.cos(baseAngle) * dist;
      const sz = carrierPos.z + Math.sin(baseAngle) * dist;

      b.active = true;
      b.hp = BANDIT_MAX_HP;
      b.maxHp = BANDIT_MAX_HP;
      b.pos.set(sx, alt, sz);
      b.speed = 278 + i * 16;
      // Start heading roughly tangent/inbound toward carrier airspace
      const tangAng = baseAngle + (i % 2 === 0 ? 1.95 : -1.95);
      b.dir.set(Math.cos(tangAng), 0, Math.sin(tangAng)).normalize();
      b.up.set(0, 1, 0);
      b.vel.copy(b.dir).multiplyScalar(b.speed);
      b.state = 'PATROL';
      b.stateTimer = 0;
      b.supersonicTimer = 14 + i * 5.2;
      b.smokeAccum = 0;
      b.orbitAngle = baseAngle;
      b.orbitDir = i % 2 === 0 ? 1 : -1;
      b.orbitRadius = 3600 + i * 750;
      b.orbitAlt = alt;
      b.prevAheadOfMachCone = false;
      b.sonicBoomCooldown = 0;
      b.isLockingPlayer = false;
      b.lockTimer = 0;
      b.missileCooldown = 6.5 + i * 2.5;
      b.gunBurstTimer = 0;
      b.gunFireAccum = 0;
      b.gunCooldownTimer = 1.4 + i * 0.5;
      b.evadeTimer = 0;
      b.transonicFactor = 0;
      b.root.visible = true;
      b.root.position.copy(b.pos);
      this.orientBandit(b);
      active++;
    }
    this.aliveCount = active;
    this.navPoints.visible = active > 0;
  }

  public startMissionWaves(
    totalWaves: number,
    wave1Count: number,
    wave2Count: number,
    carrierPos: THREE.Vector3,
    aggroScale = 1.0
  ): void {
    this.combatEnabled = true;
    this.autoRespawnWaves = false;
    this.missionMaxWaves = Math.max(1, totalWaves);
    this.missionWave2Count = Math.max(1, Math.min(MAX_BANDITS, wave2Count));
    this.banditAggroScale = aggroScale;
    this.waveNumber = 1;
    this.waveRespawnTimer = 0;
    this.clearThreatLocks();
    this.spawnWave(1, carrierPos, Math.min(MAX_BANDITS, wave1Count));
    this.navPoints.visible = this.aliveCount > 0;
    this.waveBannerText = `WELLE 1 / ${this.missionMaxWaves} — ABFANGEN`;
    this.waveBannerTimer = 3.8;
  }

  public ensureMissionAirspaceActive(aggroScale = 1.0): void {
    this.combatEnabled = true;
    this.autoRespawnWaves = false;
    this.missionMaxWaves = 0;
    this.banditAggroScale = aggroScale;
    this.clearThreatLocks();
  }

  /**
   * Launches 1–2 hostile fighters straight off the enemy carrier's ski-jump deck,
   * strictly respecting the global MAX_BANDITS (7) cap for locked 60 FPS.
   */
  public spawnCarrierBandit(
    origin: THREE.Vector3,
    forwardDir: THREE.Vector3,
    count: number
  ): number {
    this.combatEnabled = true;
    let launched = 0;
    for (let i = 0; i < MAX_BANDITS && launched < count; i++) {
      const b = this.bandits[i];
      if (b.active) continue;
      b.active = true;
      b.hp = BANDIT_MAX_HP;
      b.smokeAccum = 0;
      b.isLockingPlayer = false;
      b.lockTimer = 0;
      b.missileCooldown = (6.5 + Math.random() * 4.5) * this.banditAggroScale;
      b.gunBurstTimer = 0;
      b.orbitAngle = Math.random() * Math.PI * 2;
      b.speed = 175;
      b.pos.copy(origin);
      b.pos.y += launched * 12;
      b.pos.x += (launched === 0 ? 0 : 18) * -forwardDir.z;
      b.pos.z += (launched === 0 ? 0 : 18) * forwardDir.x;
      b.dir.copy(forwardDir).normalize();
      b.up.set(0, 1, 0);
      b.vel.copy(b.dir).multiplyScalar(b.speed);
      b.root.visible = true;
      b.root.position.copy(b.pos);
      this.orientBandit(b);
      launched += 1;
      this.aliveCount += 1;
    }
    this.navPoints.visible = this.aliveCount > 0;
    return launched;
  }

  public stopAllSilent(): void {
    this.combatEnabled = false;
    this.autoRespawnWaves = true;
    this.missionMaxWaves = 0;
    this.banditAggroScale = 1.0;
    this.waveNumber = 1;
    this.waveRespawnTimer = 0;
    this.waveBannerText = null;
    this.waveBannerTimer = 0;
    this.clearThreatLocks();
    for (let i = 0; i < MAX_BANDITS; i++) {
      const b = this.bandits[i];
      b.active = false;
      b.root.visible = false;
      b.vaporMesh.visible = false;
      b.isLockingPlayer = false;
      this.blips[i].active = false;
      const navBase = i * 3;
      this.navAlphas[navBase + 0] = 0;
      this.navAlphas[navBase + 1] = 0;
      this.navAlphas[navBase + 2] = 0;
    }
    this.aliveCount = 0;
    this.navPoints.visible = false;
    (this.navGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
  }

  /**
   * Clean binary toggle for Combat Mode ([K] or top-left UI button):
   * - Turning ON: enables Combat Mode (infinite ammo), spawns Wave 1 immediately.
   * - Turning OFF: despawns all bandits, clears RWR/locks, resets wave counter to 1.
   * Returns true if Combat Mode is now ON.
   */
  public toggleCombat(carrierPos: THREE.Vector3): boolean {
    if (!this.combatEnabled) {
      this.combatEnabled = true;
      this.autoRespawnWaves = true;
      this.missionMaxWaves = 0;
      this.waveNumber = 1;
      this.waveRespawnTimer = 0;
      this.clearThreatLocks();
      this.spawnWave(1, carrierPos);
      this.navPoints.visible = this.aliveCount > 0;
      this.waveBannerText = 'COMBAT MODE — BANDITS INBOUND (∞ AMMO)';
      this.waveBannerTimer = 3.8;
      return true;
    }

    this.stopAllSilent();
    this.waveBannerText = 'FREE FLIGHT — AIRSPACE CLEAR';
    this.waveBannerTimer = 3.2;
    return false;
  }

  public toggleOrSpawnWave(carrierPos: THREE.Vector3): boolean {
    return !this.toggleCombat(carrierPos);
  }

  public applyDamage(banditId: number, damage: number, hitPos: THREE.Vector3): boolean {
    const b = this.getBanditById(banditId);
    if (!b) return false;

    b.hp -= damage;
    this.callbacks.onBanditDamaged(hitPos, b.vel);

    if (b.hp <= 0) {
      b.active = false;
      b.hp = 0;
      b.isLockingPlayer = false;
      b.root.visible = false;
      b.vaporMesh.visible = false;
      this.blips[b.id].active = false;
      this.splashCount += 1;
      this.recountAlive();
      this.callbacks.onBanditDestroyed(b.pos, b.vel);

      if (this.aliveCount === 0 && this.combatEnabled) {
        if (this.autoRespawnWaves) {
          this.waveRespawnTimer = 5.0;
          this.waveBannerText = 'WAVE CLEARED — NEW BOGEYS INBOUND';
          this.waveBannerTimer = 5.0;
        } else if (this.waveNumber < this.missionMaxWaves) {
          this.waveRespawnTimer = 4.5;
          this.waveBannerText = `WAVE ${this.waveNumber} CLEARED — WAVE ${this.waveNumber + 1} INBOUND`;
          this.waveBannerTimer = 4.5;
        } else {
          this.waveRespawnTimer = 0;
          this.waveBannerText = 'AIRSPACE CLEARED';
          this.waveBannerTimer = 3.2;
        }
      }
      return true;
    }
    return false;
  }

  public update(
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerPhase: FlightPhase,
    playerOnDeck: boolean,
    carrierPos: THREE.Vector3,
    listenerPos: THREE.Vector3,
    activeEnemyMissileCount: number,
    darkFactor: number,
    lockedBanditId: number | null
  ): void {
    if (this.waveBannerTimer > 0) {
      this.waveBannerTimer = Math.max(0, this.waveBannerTimer - dt);
      if (this.waveBannerTimer === 0) {
        this.waveBannerText = null;
      }
    }

    if (this.playerLaunchGraceTimer > 0) {
      this.playerLaunchGraceTimer = Math.max(0, this.playerLaunchGraceTimer - dt);
    }
    if (this.globalMissileCooldown > 0) {
      this.globalMissileCooldown = Math.max(0, this.globalMissileCooldown - dt);
    }

    if (!this.combatEnabled) {
      this.rwrLockedByEnemy = false;
      this.navPoints.visible = false;
      return;
    }

    // Endless wave auto-respawn (or mission wave 2) after clearing a wave
    if (this.aliveCount === 0 && this.waveRespawnTimer > 0) {
      this.waveRespawnTimer -= dt;
      if (this.waveRespawnTimer <= 0) {
        const nextWave = this.waveNumber + 1;
        this.spawnWave(
          nextWave,
          carrierPos,
          !this.autoRespawnWaves ? this.missionWave2Count : undefined
        );
        this.waveBannerText = !this.autoRespawnWaves
          ? `WAVE ${this.waveNumber} / ${this.missionMaxWaves} — BOGEYS INBOUND`
          : `WAVE ${this.waveNumber} — BOGEYS INBOUND`;
        this.waveBannerTimer = 3.0;
      }
    }

    this.navPoints.visible = this.aliveCount > 0;

    const engagePlayer = playerPhase === 'AIRBORNE' && !playerOnDeck;
    let anyLocking = false;

    for (let i = 0; i < MAX_BANDITS; i++) {
      const b = this.bandits[i];
      const navBase = i * 3;
      if (!b.active) {
        this.navAlphas[navBase + 0] = 0;
        this.navAlphas[navBase + 1] = 0;
        this.navAlphas[navBase + 2] = 0;
        this.blips[i].active = false;
        continue;
      }

      if (b.sonicBoomCooldown > 0) {
        b.sonicBoomCooldown = Math.max(0, b.sonicBoomCooldown - dt);
      }

      // 1. State transitions
      const distToPlayer = b.pos.distanceTo(playerPos);
      if (!engagePlayer) {
        b.state = 'PATROL';
        b.isLockingPlayer = false;
        b.lockTimer = 0;
      } else if (b.evadeTimer > 0) {
        b.evadeTimer -= dt;
        b.state = 'EVADE';
      } else if (b.state === 'EXTEND') {
        b.stateTimer -= dt;
        if (b.stateTimer <= 0 || distToPlayer > 2200) {
          b.state = 'INTERCEPT';
        }
      } else if (b.state === 'SUPERSONIC_PASS') {
        b.stateTimer -= dt;
        if (b.stateTimer <= 0) {
          b.state = 'DOGFIGHT';
          b.supersonicTimer = 17 + i * 4.0;
        }
      } else {
        b.supersonicTimer -= dt;
        if (distToPlayer < 480) {
          b.state = 'EXTEND';
          b.stateTimer = 4.5;
        } else if (b.supersonicTimer <= 0 && distToPlayer > 1400 && distToPlayer < 7500) {
          b.state = 'SUPERSONIC_PASS';
          b.stateTimer = 7.0;
        } else if (distToPlayer > 2600) {
          b.state = 'INTERCEPT';
        } else {
          b.state = 'DOGFIGHT';
        }
      }

      // 2. Desired steering vector & target speed
      let targetSpeed = 290;
      let maxG = 4.5;

      if (b.state === 'PATROL') {
        b.orbitAngle += b.orbitDir * dt * 0.065;
        const ox = carrierPos.x + Math.cos(b.orbitAngle) * b.orbitRadius;
        const oz = carrierPos.z + Math.sin(b.orbitAngle) * b.orbitRadius;
        this.tmpDesiredDir.set(ox - b.pos.x, b.orbitAlt - b.pos.y, oz - b.pos.z);
        targetSpeed = b.supersonicTimer < 4.5 ? 395 : 275;
        maxG = 3.5;
        b.supersonicTimer -= dt;
        if (b.supersonicTimer <= 0) b.supersonicTimer = 22 + i * 4;
      } else if (b.state === 'EVADE') {
        this.tmpDesiredDir.copy(b.evadeDir);
        targetSpeed = 385;
        maxG = 7.8;
      } else if (b.state === 'EXTEND') {
        this.tmpDesiredDir.subVectors(b.pos, playerPos);
        this.tmpDesiredDir.y = Math.max(120, b.pos.y - 900);
        targetSpeed = 395;
        maxG = 6.5;
      } else if (b.state === 'SUPERSONIC_PASS') {
        this.tmpDesiredDir.set(
          playerPos.x + b.flankSide * 180 - b.pos.x,
          Math.max(420, playerPos.y + 80) - b.pos.y,
          playerPos.z - b.pos.z
        );
        targetSpeed = 445 + i * 11; // Mach 1.32 - 1.42
        maxG = 5.4;
      } else if (b.state === 'INTERCEPT') {
        // Flank slightly so multiple bandits fan out tactically
        this.tmpDesiredDir.set(
          playerPos.x + b.flankSide * (360 + i * 90) - b.pos.x,
          Math.max(420, playerPos.y + b.altBias) - b.pos.y,
          playerPos.z - b.pos.z
        );
        targetSpeed = 355;
        maxG = 5.8;
      } else {
        // DOGFIGHT: sweeping lead pursuit around player
        const leadX = playerPos.x + Math.sin(elapsed * 0.65 + i * 1.9) * 320;
        const leadZ = playerPos.z + Math.cos(elapsed * 0.65 + i * 1.9) * 320;
        const leadY = Math.max(440, playerPos.y + Math.sin(elapsed * 0.4 + i) * 240);
        this.tmpDesiredDir.set(leadX - b.pos.x, leadY - b.pos.y, leadZ - b.pos.z);
        targetSpeed = 305 + Math.sin(elapsed * 0.5 + i) * 35;
        maxG = 6.8;
      }

      // Soft combat-area leash (keep bandits inside 11.5 km of CVN-76)
      const dxCarrier = b.pos.x - carrierPos.x;
      const dzCarrier = b.pos.z - carrierPos.z;
      const distCarrier = Math.hypot(dxCarrier, dzCarrier);
      if (distCarrier > 11000) {
        this.tmpDesiredDir.set(-dxCarrier, 1100 - b.pos.y, -dzCarrier);
      }

      // Hard terrain / ocean altitude floor avoidance
      if (b.pos.y < 360) {
        this.tmpDesiredDir.y = Math.max(this.tmpDesiredDir.y, (460 - b.pos.y) * 4.0);
      } else if (b.pos.y > 2900) {
        this.tmpDesiredDir.y = Math.min(this.tmpDesiredDir.y, -350);
      }

      if (this.tmpDesiredDir.lengthSq() > 1e-4) {
        this.tmpDesiredDir.normalize();
      } else {
        this.tmpDesiredDir.copy(b.dir);
      }

      // 3. Smooth speed & capped-G directional turn
      b.speed += (targetSpeed - b.speed) * Math.min(1, dt * 1.45);
      this.tmpOldDir.copy(b.dir);

      const dot = THREE.MathUtils.clamp(b.dir.dot(this.tmpDesiredDir), -1, 1);
      const ang = Math.acos(dot);
      const maxTurn = ((maxG * GRAVITY) / Math.max(b.speed, 120)) * dt;
      if (ang > 1e-4) {
        this.tmpAxis.crossVectors(b.dir, this.tmpDesiredDir);
        if (this.tmpAxis.lengthSq() > 1e-6) {
          this.tmpAxis.normalize();
          b.dir.applyAxisAngle(this.tmpAxis, Math.min(ang, maxTurn)).normalize();
        }
      }

      // 4. Advance position & compute realistic banked orientation (exact right-handed basis)
      b.vel.copy(b.dir).multiplyScalar(b.speed);
      b.pos.addScaledVector(b.vel, dt);
      if (b.pos.y < 180) {
        b.pos.y = 180;
        if (b.dir.y < 0.08) {
          b.dir.y = 0.14;
          b.dir.normalize();
        }
      }

      this.tmpLatAcc.subVectors(b.dir, this.tmpOldDir).multiplyScalar(b.speed / Math.max(dt, 0.004));
      this.tmpDesiredUp.copy(this.worldUp).addScaledVector(this.tmpLatAcc, 0.055);
      if (this.tmpDesiredUp.lengthSq() > 1e-4) {
        this.tmpDesiredUp.normalize();
      } else {
        this.tmpDesiredUp.copy(this.worldUp);
      }
      b.up.lerp(this.tmpDesiredUp, Math.min(1, dt * 5.2)).normalize();

      b.root.position.copy(b.pos);
      this.orientBandit(b);

      // 5. Afterburner plume & transonic Mach 1 vapor flash
      const abActive = b.speed > 265;
      b.abMesh.visible = abActive;
      if (abActive) {
        const abNorm = THREE.MathUtils.clamp((b.speed - 250) / 210, 0.25, 1.0);
        const flicker = 0.9 + 0.1 * Math.sin(elapsed * 52 + i * 2.1);
        const scaleZ = THREE.MathUtils.lerp(1.6, 5.2, abNorm) * flicker;
        const scaleXY = THREE.MathUtils.lerp(0.85, 1.12, abNorm);
        b.abMesh.scale.set(scaleXY, scaleXY, scaleZ);
      }

      const speedOfSound = Math.max(295, 340.29 - 0.004 * b.pos.y);
      const mach = b.speed / speedOfSound;
      if (mach > 0.94 && mach < 1.09) {
        const t = mach <= 1.0 ? (mach - 0.94) / 0.06 : (1.09 - mach) / 0.09;
        b.transonicFactor = THREE.MathUtils.clamp(t * t * (3 - 2 * t), 0, 1);
      } else {
        b.transonicFactor = 0;
      }
      b.vaporMesh.visible = b.transonicFactor > 0.02;
      if (b.vaporMesh.visible) {
        b.vaporMat.uniforms['uFactor'].value = b.transonicFactor;
        b.vaporMat.uniforms['uTime'].value = elapsed + i * 1.3;
      }

      // 6. Supersonic Mach-cone sonic boom trigger passing listener (camera)
      if (mach >= 1.01) {
        this.tmpNosePos.copy(b.pos).addScaledVector(b.dir, 8.5);
        this.tmpToListener.subVectors(listenerPos, this.tmpNosePos);
        const listenerDist = this.tmpToListener.length();
        if (listenerDist > 1e-2) {
          this.tmpToListener.divideScalar(listenerDist);
          const dotTail = THREE.MathUtils.clamp(-this.tmpToListener.dot(b.dir), -1, 1);
          const angleFromTail = Math.acos(dotTail);
          const machHalfAngle = Math.asin(1.0 / Math.max(1.001, mach));
          const aheadOfMachCone = angleFromTail > machHalfAngle;

          if (
            b.prevAheadOfMachCone &&
            !aheadOfMachCone &&
            listenerDist < 4600 &&
            b.sonicBoomCooldown <= 0
          ) {
            const intensity = THREE.MathUtils.clamp(1.0 - listenerDist / 5000, 0.35, 1.0);
            this.callbacks.onSonicBoom(b.pos, listenerPos, intensity);
            b.sonicBoomCooldown = 6.0;
          }
          b.prevAheadOfMachCone = aheadOfMachCone;
        }
      } else {
        b.prevAheadOfMachCone = false;
      }

      if (b.missileCooldown > 0) {
        b.missileCooldown = Math.max(0, b.missileCooldown - dt);
      }

      // 7. Occasional enemy missile launch with RWR radar-lock telegraph (BVR-AAM or IR-AAM)
      if (
        engagePlayer &&
        this.playerLaunchGraceTimer <= 0 &&
        this.globalMissileCooldown <= 0 &&
        b.missileCooldown <= 0 &&
        activeEnemyMissileCount < MAX_ACTIVE_BANDIT_MISSILES &&
        distToPlayer >= IR_AAM_MIN_RANGE_M &&
        distToPlayer <= BVR_AAM_MAX_RANGE_M
      ) {
        this.tmpToTarget.subVectors(playerPos, b.pos).divideScalar(Math.max(distToPlayer, 1));
        const offNoseDeg = Math.acos(THREE.MathUtils.clamp(b.dir.dot(this.tmpToTarget), -1, 1)) * RAD_TO_DEG;
        if (offNoseDeg < 26) {
          b.isLockingPlayer = true;
          b.lockTimer += dt;
          anyLocking = true;
          if (b.lockTimer >= 2.2) {
            b.lockTimer = 0;
            b.isLockingPlayer = false;
            const isBvr = distToPlayer >= BVR_AAM_MIN_RANGE_M;
            const kind = isBvr ? 'BVR_AAM' : 'IR_AAM';
            b.missileCooldown =
              BANDIT_MISSILE_CD_MIN +
              Math.random() * (BANDIT_MISSILE_CD_MAX - BANDIT_MISSILE_CD_MIN);
            this.globalMissileCooldown = BANDIT_GLOBAL_STAGGER_S;
            this.tmpMslOrigin.copy(b.pos).addScaledVector(b.dir, 6.0);
            this.tmpMslOrigin.y -= 1.2;
            this.tmpMslVel.copy(b.vel).addScaledVector(b.dir, 95);
            this.callbacks.onLaunchEnemyMissile(this.tmpMslOrigin, this.tmpMslVel, b.dir, kind);
            activeEnemyMissileCount += 1;
          }
        } else {
          b.isLockingPlayer = false;
          b.lockTimer = Math.max(0, b.lockTimer - dt * 1.5);
        }
      } else {
        b.isLockingPlayer = false;
        b.lockTimer = Math.max(0, b.lockTimer - dt * 2.0);
      }

      // 7b. Onboard 30mm cannon bursts (150-1400 m, ~18° lead cone, 0.75-1.35s bursts @ 11 rps)
      if (b.gunCooldownTimer > 0) {
        b.gunCooldownTimer = Math.max(0, b.gunCooldownTimer - dt);
      }
      if (engagePlayer && this.playerLaunchGraceTimer <= 0) {
        if (distToPlayer >= 130 && distToPlayer <= 1550) {
          const tof = THREE.MathUtils.clamp(distToPlayer / ENEMY_CANNON_MUZZLE_VEL, 0.05, 1.8);
          this.tmpLeadDir
            .set(
              playerPos.x + (playerVel.x - b.vel.x) * tof - b.pos.x,
              playerPos.y + (playerVel.y - b.vel.y) * tof + 0.5 * GRAVITY * tof * tof - b.pos.y,
              playerPos.z + (playerVel.z - b.vel.z) * tof - b.pos.z
            )
            .normalize();
          const offLeadDeg =
            Math.acos(THREE.MathUtils.clamp(b.dir.dot(this.tmpLeadDir), -1, 1)) * RAD_TO_DEG;

          if (b.gunBurstTimer > 0) {
            b.gunBurstTimer -= dt;
            if (
              b.gunBurstTimer <= 0 ||
              distToPlayer < 130 ||
              distToPlayer > 1520 ||
              offLeadDeg > 24.0
            ) {
              b.gunBurstTimer = 0;
              b.gunFireAccum = 0;
              b.gunCooldownTimer = 2.6 + Math.random() * 1.9;
            } else {
              b.gunFireAccum += dt * 11.0;
              while (b.gunFireAccum >= 1) {
                b.gunFireAccum -= 1;
                this.tmpGunOrigin.copy(b.pos).addScaledVector(b.dir, 5.8);
                this.tmpGunOrigin.y -= 0.35;
                this.callbacks.onFireEnemyCannon(this.tmpGunOrigin, this.tmpLeadDir, b.vel);
              }
            }
          } else if (
            b.gunCooldownTimer <= 0 &&
            distToPlayer >= 150 &&
            distToPlayer <= 1400 &&
            offLeadDeg <= 18.0
          ) {
            b.gunBurstTimer = 0.75 + Math.random() * 0.6;
            b.gunFireAccum = 1.0;
            this.tmpGunOrigin.copy(b.pos).addScaledVector(b.dir, 5.8);
            this.tmpGunOrigin.y -= 0.35;
            this.callbacks.onFireEnemyCannon(this.tmpGunOrigin, this.tmpLeadDir, b.vel);
            b.gunFireAccum = 0;
          }
        } else if (b.gunBurstTimer > 0) {
          b.gunBurstTimer = 0;
          b.gunFireAccum = 0;
          b.gunCooldownTimer = 2.6 + Math.random() * 1.9;
        }
      } else {
        b.gunBurstTimer = 0;
        b.gunFireAccum = 0;
      }

      // 8. Damaged bandit emits dark smoke trail
      if (b.hp < 60) {
        b.smokeAccum += dt * 18;
        while (b.smokeAccum >= 1) {
          b.smokeAccum -= 1;
          this.callbacks.onEmitSmoke(b.pos, b.vel, true);
        }
      }

      // 9. Update pooled nav lights & blinking strobes (prominent in NIGHT / N-STORM)
      const nightGlow = 0.65 + darkFactor * 0.35;
      const strobeCycle = (elapsed + b.flashPhase) % 1.4;
      const strobeOn =
        strobeCycle < 0.06 || (strobeCycle > 0.14 && strobeCycle < 0.2);

      // Port wingtip (-7.1, 0, 1.8)
      this.tmpLocalNav.set(-7.1, 0, 1.8).applyQuaternion(b.root.quaternion).add(b.pos);
      this.navPositions[(navBase + 0) * 3 + 0] = this.tmpLocalNav.x;
      this.navPositions[(navBase + 0) * 3 + 1] = this.tmpLocalNav.y;
      this.navPositions[(navBase + 0) * 3 + 2] = this.tmpLocalNav.z;
      this.navAlphas[navBase + 0] = 0.9 * nightGlow;
      this.navSizes[navBase + 0] = 3.2 + darkFactor * 2.6;

      // Starboard wingtip (+7.1, 0, 1.8)
      this.tmpLocalNav.set(7.1, 0, 1.8).applyQuaternion(b.root.quaternion).add(b.pos);
      this.navPositions[(navBase + 1) * 3 + 0] = this.tmpLocalNav.x;
      this.navPositions[(navBase + 1) * 3 + 1] = this.tmpLocalNav.y;
      this.navPositions[(navBase + 1) * 3 + 2] = this.tmpLocalNav.z;
      this.navAlphas[navBase + 1] = 0.9 * nightGlow;
      this.navSizes[navBase + 1] = 3.2 + darkFactor * 2.6;

      // Dorsal blinking strobe (0, 1.5, 2.2)
      this.tmpLocalNav.set(0, 1.5, 2.2).applyQuaternion(b.root.quaternion).add(b.pos);
      this.navPositions[(navBase + 2) * 3 + 0] = this.tmpLocalNav.x;
      this.navPositions[(navBase + 2) * 3 + 1] = this.tmpLocalNav.y;
      this.navPositions[(navBase + 2) * 3 + 2] = this.tmpLocalNav.z;
      this.navAlphas[navBase + 2] = strobeOn ? 1.0 : 0.0;
      this.navSizes[navBase + 2] = 4.8 + darkFactor * 3.8;

      // 10. Sync pre-allocated radar blip struct in-place
      const blip = this.blips[i];
      blip.active = true;
      blip.x = b.pos.x;
      blip.y = b.pos.y;
      blip.z = b.pos.z;
      blip.vx = b.vel.x;
      blip.vy = b.vel.y;
      blip.vz = b.vel.z;
      blip.headingDeg = (((Math.atan2(b.dir.x, -b.dir.z) * RAD_TO_DEG) % 360) + 360) % 360;
      blip.altitudeFt = b.pos.y * M_TO_FT;
      blip.speedMps = b.speed;
      blip.hp = b.hp;
      blip.maxHp = b.maxHp;
      blip.locked = lockedBanditId === b.id;
      blip.isFiring = b.isLockingPlayer;
    }

    this.rwrLockedByEnemy = anyLocking;

    (this.navGeo.attributes['position'] as THREE.BufferAttribute).needsUpdate = true;
    (this.navGeo.attributes['aAlpha'] as THREE.BufferAttribute).needsUpdate = true;
    (this.navGeo.attributes['aSize'] as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.airframeGeo.dispose();
    this.trimGeo.dispose();
    this.abGeo.dispose();
    this.vaporGeo.dispose();
    this.airframeMat.dispose();
    this.trimMat.dispose();
    this.abMat.dispose();
    this.navGeo.dispose();
    (this.navPoints.material as THREE.Material).dispose();
    for (let i = 0; i < this.bandits.length; i++) {
      this.bandits[i].vaporMat.dispose();
    }
  }

  private orientBandit(b: BanditEntity): void {
    // Nose points along -Z, up along +Y, right along +X
    this.tmpBack.copy(b.dir).negate();
    this.tmpRight.crossVectors(b.dir, b.up);
    if (this.tmpRight.lengthSq() < 1e-5) {
      this.tmpRight.set(1, 0, 0);
    } else {
      this.tmpRight.normalize();
    }
    this.tmpOrthoUp.crossVectors(this.tmpBack, this.tmpRight).normalize();
    this.tmpMat4.makeBasis(this.tmpRight, this.tmpOrthoUp, this.tmpBack);
    b.root.quaternion.setFromRotationMatrix(this.tmpMat4);
  }

  private recountAlive(): void {
    let n = 0;
    for (let i = 0; i < this.bandits.length; i++) {
      if (this.bandits[i].active) n++;
    }
    this.aliveCount = n;
  }

  private buildAirframeGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];

    // Central fuselage spine
    const body = new THREE.BoxGeometry(2.05, 1.05, 11.8);
    body.translate(0, 0.05, 0.6);
    parts.push(body);

    // Tapered forward fuselage & pointed radome cone (-Z)
    const fwd = new THREE.CylinderGeometry(0.45, 0.92, 4.6, 8);
    fwd.rotateX(Math.PI / 2);
    fwd.scale(1.05, 0.68, 1.0);
    fwd.translate(0, 0.02, -6.2);
    parts.push(fwd);

    const nose = new THREE.ConeGeometry(0.45, 3.2, 8);
    nose.rotateX(-Math.PI / 2);
    nose.scale(1.0, 0.72, 1.0);
    nose.translate(0, -0.02, -10.0);
    parts.push(nose);

    // Twin underslung engine nacelles
    for (const side of [-1, 1]) {
      const nacelle = new THREE.BoxGeometry(0.86, 0.88, 9.2);
      nacelle.translate(side * 0.84, -0.28, 3.1);
      parts.push(nacelle);
    }

    // Swept delta-trapezoidal main wings
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0.8, -2.6);
    wingShape.lineTo(7.1, 1.6);
    wingShape.lineTo(7.1, 2.8);
    wingShape.lineTo(1.1, 3.4);
    wingShape.closePath();

    for (const side of [-1, 1]) {
      const w = new THREE.ExtrudeGeometry(wingShape, { depth: 0.16, bevelEnabled: false });
      w.rotateX(Math.PI / 2);
      w.scale(side, 1, 1);
      w.translate(0, 0.04, 0);
      parts.push(w);
    }

    // Twin outward-canted Su-35 / MiG-29 vertical tail stabilizers
    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0);
    finShape.lineTo(2.4, 2.85);
    finShape.lineTo(3.55, 2.85);
    finShape.lineTo(2.9, 0);
    finShape.closePath();

    for (const side of [-1, 1]) {
      const fin = new THREE.ExtrudeGeometry(finShape, { depth: 0.12, bevelEnabled: false });
      fin.rotateY(Math.PI / 2);
      fin.rotateZ(-side * 12 * DEG_TO_RAD);
      fin.translate(side * 1.38, 0.3, 4.9);
      parts.push(fin);
    }

    // Swept horizontal stabilators
    const stabShape = new THREE.Shape();
    stabShape.moveTo(1.1, 5.2);
    stabShape.lineTo(4.35, 7.6);
    stabShape.lineTo(4.35, 8.6);
    stabShape.lineTo(1.25, 8.5);
    stabShape.closePath();

    for (const side of [-1, 1]) {
      const stab = new THREE.ExtrudeGeometry(stabShape, { depth: 0.12, bevelEnabled: false });
      stab.rotateX(Math.PI / 2);
      stab.scale(side, 1, 1);
      stab.translate(0, -0.05, 0);
      parts.push(stab);
    }

    return mergeSolidGeometries(parts);
  }

  private buildTrimGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];

    // Bubble canopy dome
    const canopy = new THREE.SphereGeometry(0.56, 10, 8);
    canopy.scale(0.9, 0.72, 2.8);
    canopy.translate(0, 0.56, -4.4);
    parts.push(canopy);

    // Nose radome tip
    const tip = new THREE.ConeGeometry(0.24, 1.3, 8);
    tip.rotateX(-Math.PI / 2);
    tip.translate(0, -0.02, -10.95);
    parts.push(tip);

    // Twin engine exhaust nozzle rings
    for (const side of [-1, 1]) {
      const nozzle = new THREE.CylinderGeometry(0.42, 0.48, 1.15, 10);
      nozzle.rotateX(Math.PI / 2);
      nozzle.translate(side * 0.84, -0.22, 8.05);
      parts.push(nozzle);
    }

    return mergeSolidGeometries(parts);
  }

  private buildAfterburnerGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const cone = new THREE.CylinderGeometry(0.06, 0.36, 1.0, 10, 1, true);
      cone.rotateX(Math.PI / 2);
      cone.translate(side * 0.84, -0.22, 0.5);
      parts.push(cone);
    }
    return mergeSolidGeometries(parts);
  }

  private createVaporMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uFactor: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uFactor;
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          float lead = smoothstep(1.0, 0.72, vUv.y);
          float trail = smoothstep(0.0, 0.45, vUv.y);
          float ndotv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
          float ripple = 0.75 + 0.25 * sin(vUv.x * 24.0 + uTime * 22.0);
          float alpha = lead * trail * smoothstep(0.08, 0.52, ndotv) * ripple * uFactor * 0.46;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(0.92, 0.96, 1.0, alpha);
        }
      `,
    });
  }
}
