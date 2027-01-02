import * as THREE from 'three';
import type { AlliedHudSnapshot, CombatHudSnapshot, FlightStateSnapshot } from '../types';

export interface HudGlassScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
  /** Projected screen-space 4-corner polygon of the angled 3D HUD Combiner glass */
  quad: ReadonlyArray<[number, number]>;
  valid: boolean;
}

/**
 * Pilot eye offset inside normalized 18.3m F/A-18E local coordinates
 * (nose = -Z, tires flush at y = 0, cockpit canopy centered around z = -4.35, y = 2.95).
 */
const PILOT_EYE_LOCAL = new THREE.Vector3(0, 3.02, -4.35);

const MFD_FONTS = {
  b24: 'bold 24px "JetBrains Mono", monospace',
  b22: 'bold 22px "JetBrains Mono", monospace',
  b21: 'bold 21px "JetBrains Mono", monospace',
  b20: 'bold 20px "JetBrains Mono", monospace',
  b19: 'bold 19px "JetBrains Mono", monospace',
  b18: 'bold 18px "JetBrains Mono", monospace',
  b17: 'bold 17px "JetBrains Mono", monospace',
  b15: 'bold 15px "JetBrains Mono", monospace',
  b14: 'bold 14px "JetBrains Mono", monospace',
} as const;

const TACAN_RING_FRACS = [0.33, 0.66, 1.0] as const;

interface CompassTickEntry {
  cos: number;
  sin: number;
  isMajor: boolean;
  label: string;
}

const TACAN_COMPASS_TICKS: readonly CompassTickEntry[] = (() => {
  const ticks: CompassTickEntry[] = [];
  for (let deg = 0; deg < 360; deg += 10) {
    const a = THREE.MathUtils.degToRad(deg - 90);
    const isMajor = deg % 30 === 0;
    const label =
      deg === 0
        ? 'N'
        : deg === 90
          ? 'E'
          : deg === 180
            ? 'S'
            : deg === 270
              ? 'W'
              : String(deg / 10).padStart(2, '0');
    ticks.push({ cos: Math.cos(a), sin: Math.sin(a), isMajor, label });
  }
  return ticks;
})();

/**
 * Detailed procedural 360° 3D F/A-18E Super Hornet Cockpit for Camera [1]:
 * - Full enclosed matte charcoal cockpit tub, side consoles, rear pressure bulkhead & dorsal turtledeck collar
 * - Martin-Baker SJU-17 ejection seat (headbox, bolsters, harness, guide rails) cleanly behind eye clearance
 * - Continuous bubble canopy sill rails, forward & rear canopy bow arches, ultra-clear glass dome
 * - Angled optical glass HUD Combiner with screen-space bounds projection for collimated HUD
 * - Live AoA Indexer & Master Caution annunciators beside the HUD frame
 * - Center UFC (Up-Front Controller) keypad with glowing green LED windows & knobs
 * - Alternating ~18 Hz Left & Right Live Canvas MFDs (mipmaps disabled for zero-hitch uploads)
 * - Animated HOTAS throttle handle & flight stick + forward cheek fairings & LERX strake bridge
 */
export class Cockpit {
  public readonly group = new THREE.Group();

  // HUD Combiner glass corners in cockpit-local space for exact 2D HUD alignment
  private readonly hudGlassLocalCorners: THREE.Vector3[] = [];
  private readonly hudGlassCenterLocal = new THREE.Vector3(0, 0.032, -0.78);
  private readonly hudRectCache: HudGlassScreenRect = {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    cx: 0,
    cy: 0,
    width: 1,
    height: 1,
    quad: [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ],
    valid: false,
  };

  // Live MFD canvases & textures (alternating ~17.8 Hz per screen to prevent dual-upload hitches)
  private readonly leftMfdCanvas: HTMLCanvasElement;
  private readonly leftMfdCtx: CanvasRenderingContext2D | null;
  private readonly leftMfdTex: THREE.CanvasTexture;
  private readonly leftMfdBgGrad: CanvasGradient | null;

  private readonly rightMfdCanvas: HTMLCanvasElement;
  private readonly rightMfdCtx: CanvasRenderingContext2D | null;
  private readonly rightMfdTex: THREE.CanvasTexture;
  private readonly rightMfdBgGrad: CanvasGradient | null;

  private readonly ufcTex: THREE.CanvasTexture;

  // Dynamic cockpit indicators & moving HOTAS controls
  private aoaFastMat!: THREE.MeshBasicMaterial;
  private aoaOnSpeedMat!: THREE.MeshBasicMaterial;
  private aoaSlowMat!: THREE.MeshBasicMaterial;
  private masterCautionMat!: THREE.MeshBasicMaterial;
  private cockpitAmbientLight!: THREE.PointLight;
  private nightBacklightMat: THREE.MeshBasicMaterial | null = null;
  private throttleLeverPivot!: THREE.Group;
  private stickPivot!: THREE.Group;

  private mfdUpdateAccum = 0;
  private mfdNextLeft = true;
  private mfdInitialized = false;

  // Scratch vectors & rotations
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpOffset = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpCamLocal = new THREE.Vector3();
  private readonly tmpInvCamQuat = new THREE.Quaternion();
  private readonly tmpHeadEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpHeadQuat = new THREE.Quaternion();

  constructor() {
    this.group.name = 'fa18-cockpit';

    this.leftMfdCanvas = document.createElement('canvas');
    this.leftMfdCanvas.width = 512;
    this.leftMfdCanvas.height = 512;
    this.leftMfdCtx = this.leftMfdCanvas.getContext('2d');
    this.leftMfdBgGrad = this.createMfdBgGradient(this.leftMfdCtx);
    this.leftMfdTex = new THREE.CanvasTexture(this.leftMfdCanvas);
    this.leftMfdTex.colorSpace = THREE.SRGBColorSpace;
    this.leftMfdTex.generateMipmaps = false;
    this.leftMfdTex.minFilter = THREE.LinearFilter;
    this.leftMfdTex.magFilter = THREE.LinearFilter;

    this.rightMfdCanvas = document.createElement('canvas');
    this.rightMfdCanvas.width = 512;
    this.rightMfdCanvas.height = 512;
    this.rightMfdCtx = this.rightMfdCanvas.getContext('2d');
    this.rightMfdBgGrad = this.createMfdBgGradient(this.rightMfdCtx);
    this.rightMfdTex = new THREE.CanvasTexture(this.rightMfdCanvas);
    this.rightMfdTex.colorSpace = THREE.SRGBColorSpace;
    this.rightMfdTex.generateMipmaps = false;
    this.rightMfdTex.minFilter = THREE.LinearFilter;
    this.rightMfdTex.magFilter = THREE.LinearFilter;

    // Seed both canvases once so GPU textures are valid immediately during shader pre-warm
    this.seedMfdBackdrop(this.leftMfdCtx, this.leftMfdBgGrad);
    this.seedMfdBackdrop(this.rightMfdCtx, this.rightMfdBgGrad);

    this.ufcTex = this.createUfcTexture();

    this.buildCockpitStructure();
    this.buildEjectionSeat();
    this.buildHudCombiner();
    this.buildUfcAndMfds();
    this.buildAoAIndexerAndAnnunciators();
    this.buildCanopyBowAndGlass();
    this.buildHotasAndNoseCowling();
  }

  private createMfdBgGradient(ctx: CanvasRenderingContext2D | null): CanvasGradient | null {
    if (!ctx) return null;
    const grad = ctx.createRadialGradient(256, 256, 80, 256, 256, 360);
    grad.addColorStop(0, '#07150c');
    grad.addColorStop(1, '#020804');
    return grad;
  }

  private seedMfdBackdrop(ctx: CanvasRenderingContext2D | null, grad: CanvasGradient | null): void {
    if (!ctx) return;
    ctx.fillStyle = grad ?? '#040c07';
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = '#1b5e32';
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, 492, 492);
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  /**
   * Synchronizes the 3D cockpit origin & orientation to the player aircraft.
   * Must be called BEFORE Engine.updateActiveCamera() each frame so the pilot camera
   * and 3D cockpit / HUD combiner glass are strictly locked on the same frame.
   */
  public syncTransform(
    aircraftPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion
  ): void {
    this.tmpOffset.copy(PILOT_EYE_LOCAL).applyQuaternion(aircraftQuat);
    this.group.position.copy(aircraftPos).add(this.tmpOffset);
    this.group.quaternion.copy(aircraftQuat);
    this.group.updateMatrixWorld(true);
  }

  /**
   * Syncs the 3D cockpit to the player aircraft's world transform, animates HOTAS & AoA indexer,
   * and redraws the two live Canvas MFDs at ~18 Hz.
   */
  public update(
    delta: number,
    elapsed: number,
    aircraftPos: THREE.Vector3,
    aircraftQuat: THREE.Quaternion,
    flight: FlightStateSnapshot,
    darkFactor: number,
    combat?: CombatHudSnapshot
  ): void {
    this.syncTransform(aircraftPos, aircraftQuat);
    this.updateAvionics(delta, elapsed, aircraftPos, flight, darkFactor, combat);
  }

  /**
   * Animates HOTAS stick/throttle, AoA indexer, Master Caution blink, and alternating ~18 Hz MFD
   * canvases without modifying cockpit.group transform.
   */
  public updateAvionics(
    delta: number,
    elapsed: number,
    aircraftPos: THREE.Vector3,
    flight: FlightStateSnapshot,
    darkFactor: number,
    combat?: CombatHudSnapshot,
    allies?: AlliedHudSnapshot
  ): void {
    if (!this.group.visible) return;

    // Subtle interior emerald instrument floodlight & backlit console accents intensify at night/storm
    this.cockpitAmbientLight.intensity = 0.22 + darkFactor * 0.68;
    if (this.nightBacklightMat) {
      this.nightBacklightMat.opacity = THREE.MathUtils.clamp((darkFactor - 0.2) * 1.05, 0.06, 0.88);
    }

    // Animate physical left-sill throttle lever & center stick
    this.throttleLeverPivot.rotation.x = THREE.MathUtils.lerp(0.32, -0.45, flight.throttle);
    this.stickPivot.rotation.x = -flight.pitchInput * 0.24;
    this.stickPivot.rotation.z = -flight.rollInput * 0.26;

    // Live F/A-18E AoA Indexer lights (active when gear down or approaching carrier)
    const indexerActive = flight.gearDown && flight.phase === 'AIRBORNE' && !flight.onDeck;
    const onSpeed = indexerActive && flight.aoaDeg >= 6.8 && flight.aoaDeg <= 9.5;
    const fast = indexerActive && flight.aoaDeg < 6.8;
    const slow = indexerActive && flight.aoaDeg > 9.5;

    this.aoaFastMat.color.setHex(fast ? 0x2eff78 : 0x0c2414);
    this.aoaOnSpeedMat.color.setHex(onSpeed ? 0xffb830 : 0x261c0a);
    this.aoaSlowMat.color.setHex(slow ? 0xff3b3b : 0x260c0c);

    // Master Caution blink: bright red on incoming missile warning or right-engine fire, amber on stall/crash
    if ((combat?.missileWarning || flight.engineFire) && Math.sin(elapsed * 20) > -0.15) {
      this.masterCautionMat.color.setHex(0xff2a2a);
    } else if (flight.engineFire) {
      this.masterCautionMat.color.setHex(0xb81c1c);
    } else {
      const cautionBlink =
        (flight.stallWarning || flight.phase === 'CRASHED') && Math.sin(elapsed * 16) > 0;
      this.masterCautionMat.color.setHex(cautionBlink ? 0xffa61a : 0x2a1d08);
    }

    // Redraw Left & Right live Canvas MFDs on an alternating ~17.8 Hz per-screen cadence
    // (one 512x512 upload every ~28ms max, never both on the same frame)
    if (!this.mfdInitialized) {
      this.drawLeftEngineMfd(flight, combat);
      this.leftMfdTex.needsUpdate = true;
      this.mfdInitialized = true;
      this.mfdNextLeft = false;
      this.mfdUpdateAccum = 0;
    } else {
      this.mfdUpdateAccum += delta;
      if (this.mfdUpdateAccum >= 0.028) {
        this.mfdUpdateAccum = 0;
        if (this.mfdNextLeft) {
          this.drawLeftEngineMfd(flight, combat);
          this.leftMfdTex.needsUpdate = true;
        } else {
          this.drawRightTacanMfd(flight, aircraftPos, combat, allies);
          this.rightMfdTex.needsUpdate = true;
        }
        this.mfdNextLeft = !this.mfdNextLeft;
      }
    }
  }

  /**
   * Computes the Cockpit [1] camera world position & orientation with pilot head free-look
   * (±165° yaw, -35°..+85° pitch), smooth shoulder-check lateral lean to peek around the SJU-17
   * headrest when glancing aft, subtle engine rumble vibration, and dynamic catapult G-pushback.
   */
  public computeCameraTransform(
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion,
    gOffsetZ: number,
    shakeIntensity: number,
    elapsed: number,
    lookYawRad = 0,
    lookPitchRad = 0,
    headOffsetX = 0,
    headOffsetY = 0,
    headRollRad = 0
  ): void {
    const shakeX =
      shakeIntensity *
      0.0055 *
      (Math.sin(elapsed * 67.0) * 0.6 + Math.sin(elapsed * 113.0) * 0.4);
    const shakeY =
      shakeIntensity *
      0.0055 *
      (Math.cos(elapsed * 73.0) * 0.6 + Math.sin(elapsed * 129.0) * 0.4);

    // Subtle natural neck pivot + smooth shoulder-check lean around the headrest past ±66°
    const absYaw = Math.abs(lookYawRad);
    const sideSign = lookYawRad >= 0 ? 1 : -1;
    const shoulderLean = THREE.MathUtils.smoothstep(absYaw, 1.15, 2.55) * 0.135;
    const neckX = Math.sin(lookYawRad) * 0.045 + sideSign * shoulderLean;
    const neckZ = (1 - Math.cos(lookYawRad)) * 0.025;

    // Eye sits at cockpit origin + dynamic G-pushback (+Z back toward seat) + inertia + micro-rumble
    this.tmpOffset
      .set(shakeX + neckX + headOffsetX, shakeY + headOffsetY, gOffsetZ + neckZ)
      .applyQuaternion(this.group.quaternion);
    outPos.copy(this.group.position).add(this.tmpOffset);

    // Apply pilot head free-look in cockpit local frame (YXZ: yaw around canopy up, then pitch & subtle roll lag)
    this.tmpHeadEuler.set(lookPitchRad, -lookYawRad, headRollRad, 'YXZ');
    this.tmpHeadQuat.setFromEuler(this.tmpHeadEuler);
    outQuat.copy(this.group.quaternion).multiply(this.tmpHeadQuat);
  }

  /**
   * Projects the 3D HUD Combiner glass pane into 2D screen pixels using the active camera's
   * projection matrix so when the pilot looks sideways/upward, the green HUD stays physically
   * locked inside the 3D combiner glass and disappears cleanly when outside the front view.
   */
  public projectHudGlassRect(
    camera: THREE.PerspectiveCamera,
    viewportW: number,
    viewportH: number
  ): HudGlassScreenRect {
    this.group.updateMatrixWorld(true);
    this.tmpInvCamQuat.copy(camera.quaternion).invert();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let allInFront = true;
    const quad = this.hudRectCache.quad as Array<[number, number]>;

    for (let i = 0; i < this.hudGlassLocalCorners.length; i++) {
      const corner = this.hudGlassLocalCorners[i];
      this.tmpVec.copy(corner).applyMatrix4(this.group.matrixWorld);
      this.tmpCamLocal.copy(this.tmpVec).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
      if (this.tmpCamLocal.z >= -0.06) {
        allInFront = false;
      }
      this.tmpProj.copy(this.tmpVec).project(camera);
      const sx = (this.tmpProj.x * 0.5 + 0.5) * viewportW;
      const sy = (-this.tmpProj.y * 0.5 + 0.5) * viewportH;
      quad[i][0] = sx;
      quad[i][1] = sy;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }

    this.tmpVec.copy(this.hudGlassCenterLocal).applyMatrix4(this.group.matrixWorld);
    this.tmpCamLocal.copy(this.tmpVec).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
    const centerInFront = this.tmpCamLocal.z < -0.06;
    this.tmpProj.copy(this.tmpVec).project(camera);
    const cx = (this.tmpProj.x * 0.5 + 0.5) * viewportW;
    const cy = (-this.tmpProj.y * 0.5 + 0.5) * viewportH;

    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const onScreen = maxX > 0 && minX < viewportW && maxY > 0 && minY < viewportH;

    const out = this.hudRectCache;
    out.left = minX;
    out.top = minY;
    out.right = maxX;
    out.bottom = maxY;
    out.cx = cx;
    out.cy = cy;
    out.width = width;
    out.height = height;
    out.valid = allInFront && centerInFront && onScreen && width > 28 && height > 28;
    return out;
  }

  public dispose(): void {
    this.leftMfdTex.dispose();
    this.rightMfdTex.dispose();
    this.ufcTex.dispose();
  }

  /**
   * Full 360° enclosed matte charcoal glare shield, instrument coaming, extended side consoles,
   * rear pressure bulkhead, aft avionics shelf, and Haze-Gray dorsal turtledeck collar sealing
   * cleanly into the clipped real fa18.glb airframe at cz = +1.05 (hz = -3.30).
   */
  private buildCockpitStructure(): void {
    const glareMat = new THREE.MeshStandardMaterial({
      color: 0x171b21,
      roughness: 0.9,
      metalness: 0.12,
      envMapIntensity: 0.28,
    });
    const panelDarkMat = new THREE.MeshStandardMaterial({
      color: 0x1d232b,
      roughness: 0.78,
      metalness: 0.24,
      envMapIntensity: 0.35,
    });
    const tubMat = new THREE.MeshStandardMaterial({
      color: 0x262d36,
      roughness: 0.84,
      metalness: 0.18,
      envMapIntensity: 0.3,
    });
    const turtledeckGrayMat = new THREE.MeshStandardMaterial({
      color: 0x626e7a,
      roughness: 0.56,
      metalness: 0.24,
      envMapIntensity: 0.55,
    });

    // Main curved matte charcoal glare shield brow (cleanly below y = -0.175 so sky stays wide open)
    const glareTop = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.042, 0.36), glareMat);
    glareTop.position.set(0, -0.185, -0.84);
    glareTop.rotation.x = 0.08;
    this.group.add(glareTop);

    // Subtle emerald-green night backlighting accents along consoles, aft panels & lower bezel
    this.nightBacklightMat = new THREE.MeshBasicMaterial({
      color: 0x2dff7c,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });
    const stripGeo = new THREE.PlaneGeometry(0.14, 0.008);
    const knobGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.016, 8);
    const aftPanelGeo = new THREE.BoxGeometry(0.17, 0.018, 0.22);
    const aftPadGeo = new THREE.PlaneGeometry(0.085, 0.022);

    // Sculpted left & right glare shield wings + continuous extended sills & side consoles (z = -0.94..+0.98)
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.04, 0.38), glareMat);
      wing.position.set(side * 0.48, -0.22, -0.74);
      wing.rotation.z = -side * 0.24;
      wing.rotation.y = -side * 0.22;
      this.group.add(wing);

      // Extended cockpit side coaming sills wrapping continuously past hips to rear bulkhead
      const sill = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.26, 1.92), tubMat);
      sill.position.set(side * 0.52, -0.36, 0.02);
      this.group.add(sill);

      // Extended side console deck panels
      const sideConsole = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.09, 1.72), panelDarkMat);
      sideConsole.position.set(side * 0.42, -0.425, 0.08);
      this.group.add(sideConsole);

      // Raised avionics sub-panel blocks & rotary switch knobs along both consoles
      for (const pz of [-0.42, -0.02, 0.38, 0.68]) {
        const block = new THREE.Mesh(aftPanelGeo, glareMat);
        block.position.set(side * 0.415, -0.373, pz);
        this.group.add(block);

        const knob = new THREE.Mesh(knobGeo, tubMat);
        knob.position.set(side * 0.39, -0.358, pz - 0.055);
        this.group.add(knob);
      }

      // Continuous night-backlit switch-panel accent bars (z = -0.54..+0.74)
      for (let i = 0; i < 9; i++) {
        const bar = new THREE.Mesh(stripGeo, this.nightBacklightMat);
        bar.rotation.x = -Math.PI / 2;
        bar.position.set(side * 0.42, -0.362, -0.54 + i * 0.16);
        this.group.add(bar);
      }

      // Aft avionics illuminated indicator pads (visible when checking over either shoulder at night)
      for (const az of [0.48, 0.72]) {
        const pad = new THREE.Mesh(aftPadGeo, this.nightBacklightMat);
        pad.rotation.x = -Math.PI / 2;
        pad.position.set(side * 0.41, -0.361, az);
        this.group.add(pad);
      }

      // Subtle under-glare eyebrow accent strip illuminating left/right MFDs softly
      const browStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.005, 0.006),
        this.nightBacklightMat
      );
      browStrip.position.set(side * 0.255, -0.203, -0.71);
      this.group.add(browStrip);

      // Twin hydraulic canopy actuator cylinders mounted against rear bulkhead
      const actuator = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.44, 8), tubMat);
      actuator.position.set(side * 0.45, -0.1, 0.84);
      actuator.rotation.x = 0.25;
      this.group.add(actuator);

      // Subtle rear bulkhead night-backlit avionics status strips
      const rearStrip = new THREE.Mesh(
        new THREE.PlaneGeometry(0.11, 0.012),
        this.nightBacklightMat
      );
      rearStrip.rotation.y = Math.PI;
      rearStrip.position.set(side * 0.34, -0.18, 0.842);
      this.group.add(rearStrip);
    }

    // Main front instrument bulkhead backing behind UFC & MFDs
    const frontBulkhead = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.44, 0.06), panelDarkMat);
    frontBulkhead.position.set(0, -0.39, -0.78);
    frontBulkhead.rotation.x = -0.14;
    this.group.add(frontBulkhead);

    // Closed angled rear pressure bulkhead sealing cockpit cleanly behind ejection seat
    const rearBulkhead = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.84, 0.08), panelDarkMat);
    rearBulkhead.position.set(0, -0.24, 0.9);
    rearBulkhead.rotation.x = 0.14;
    this.group.add(rearBulkhead);

    // Central ECS / avionics bay louver panel on rear bulkhead
    const ecsPanel = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.32, 0.03), glareMat);
    ecsPanel.position.set(0, -0.18, 0.855);
    ecsPanel.rotation.x = 0.14;
    this.group.add(ecsPanel);

    // Upper rear bulkhead coaming / avionics shelf
    const rearShelf = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.07, 0.38), glareMat);
    rearShelf.position.set(0, 0.11, 0.96);
    rearShelf.rotation.x = -0.06;
    this.group.add(rearShelf);

    // Exterior Haze-Gray dorsal turtledeck transition collar sealing clipped real fa18.glb spine at hz=-2.60 (cz=+1.75)
    const turtledeckGeo = new THREE.CylinderGeometry(0.55, 0.56, 0.96, 18, 1, false, -Math.PI * 0.5, Math.PI);
    turtledeckGeo.rotateX(Math.PI / 2);
    const turtledeck = new THREE.Mesh(turtledeckGeo, turtledeckGrayMat);
    turtledeck.scale.set(1.03, 0.36, 1.0);
    turtledeck.position.set(0, -0.04, 1.3);
    this.group.add(turtledeck);

    // Extended cockpit floor pan sealing underside from nose bulkhead to rear bulkhead
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.06, 1.92), glareMat);
    floor.position.set(0, -0.62, 0.02);
    this.group.add(floor);

    // Lower center standby instrument emerald bezel ring
    const standbyRing = new THREE.Mesh(
      new THREE.RingGeometry(0.032, 0.037, 20),
      this.nightBacklightMat
    );
    standbyRing.position.set(0, -0.43, -0.72);
    standbyRing.rotation.x = -0.16;
    this.group.add(standbyRing);

    // Single soft cockpit emerald instrument floodlight (illuminates glare shield, HOTAS & rear tub)
    this.cockpitAmbientLight = new THREE.PointLight(0x52ff96, 0.25, 2.8, 2.0);
    this.cockpitAmbientLight.position.set(0, -0.06, -0.12);
    this.group.add(this.cockpitAmbientLight);
  }

  /**
   * Martin-Baker SJU-17 ejection seat positioned strictly behind camera eye clearance
   * (front of headrest cushion at cz = +0.43 vs worst-case eye cz = +0.189 -> >=24cm clearance).
   */
  private buildEjectionSeat(): void {
    const seatFrameMat = new THREE.MeshStandardMaterial({
      color: 0x1b2026,
      roughness: 0.65,
      metalness: 0.38,
      envMapIntensity: 0.32,
    });
    const cushionMat = new THREE.MeshStandardMaterial({
      color: 0x252b26,
      roughness: 0.92,
      metalness: 0.06,
      envMapIntensity: 0.2,
    });
    const harnessMat = new THREE.MeshStandardMaterial({
      color: 0x343c30,
      roughness: 0.88,
      metalness: 0.08,
      envMapIntensity: 0.22,
    });
    const buckleMat = new THREE.MeshStandardMaterial({
      color: 0x66707c,
      roughness: 0.38,
      metalness: 0.72,
    });
    const cautionYellowMat = new THREE.MeshStandardMaterial({
      color: 0xd6a622,
      roughness: 0.65,
      metalness: 0.1,
    });

    const seatGroup = new THREE.Group();
    seatGroup.name = 'sju17-ejection-seat';

    // Lower seat pan cushion + yellow ejection pull-handle loop
    const pan = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.08, 0.44), cushionMat);
    pan.position.set(0, -0.56, 0.18);
    seatGroup.add(pan);

    const pullHandle = new THREE.Mesh(
      new THREE.TorusGeometry(0.032, 0.008, 8, 16),
      cautionYellowMat
    );
    pullHandle.position.set(0, -0.53, -0.06);
    seatGroup.add(pullHandle);

    // Reclined seat backrest frame & cushion
    const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.48, 0.12), seatFrameMat);
    backrest.position.set(0, -0.35, 0.5);
    backrest.rotation.x = -0.14;
    seatGroup.add(backrest);

    const backCushion = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, 0.035), cushionMat);
    backCushion.position.set(0, -0.35, 0.435);
    backCushion.rotation.x = -0.14;
    seatGroup.add(backCushion);

    // Narrow sleek SJU-17 headbox / parachute pack & ribbed headrest cushion (front face at cz = +0.43)
    const headbox = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.28, 0.18), seatFrameMat);
    headbox.position.set(0, 0.0, 0.54);
    headbox.rotation.x = -0.12;
    seatGroup.add(headbox);

    const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.19, 0.03), cushionMat);
    headrest.position.set(0, 0.01, 0.445);
    headrest.rotation.x = -0.12;
    seatGroup.add(headrest);

    const bolsterGeo = new THREE.BoxGeometry(0.065, 0.36, 0.2);
    const strapGeo = new THREE.BoxGeometry(0.052, 0.3, 0.022);
    const buckleGeo = new THREE.BoxGeometry(0.056, 0.032, 0.018);
    const hornGeo = new THREE.BoxGeometry(0.024, 0.048, 0.09);
    const stripeGeo = new THREE.BoxGeometry(0.006, 0.08, 0.09);
    const railGeo = new THREE.BoxGeometry(0.036, 0.72, 0.045);

    for (const side of [-1, 1]) {
      // Angled side bolsters
      const bolster = new THREE.Mesh(bolsterGeo, seatFrameMat);
      bolster.position.set(side * 0.235, -0.36, 0.47);
      bolster.rotation.y = side * 0.22;
      bolster.rotation.x = -0.14;
      seatGroup.add(bolster);

      // Shoulder harness straps & metallic chest buckles
      const strap = new THREE.Mesh(strapGeo, harnessMat);
      strap.position.set(side * 0.115, -0.25, 0.42);
      strap.rotation.x = -0.14;
      seatGroup.add(strap);

      const buckle = new THREE.Mesh(buckleGeo, buckleMat);
      buckle.position.set(side * 0.115, -0.24, 0.405);
      buckle.rotation.x = -0.14;
      seatGroup.add(buckle);

      // Metallic canopy-breaker horns atop headbox
      const horn = new THREE.Mesh(hornGeo, buckleMat);
      horn.position.set(side * 0.088, 0.155, 0.53);
      seatGroup.add(horn);

      // Slim yellow caution placard stripes along headbox sides
      const stripe = new THREE.Mesh(stripeGeo, cautionYellowMat);
      stripe.position.set(side * 0.107, 0.02, 0.53);
      stripe.rotation.x = -0.12;
      seatGroup.add(stripe);

      // Twin ejection catapult guide rails anchoring seat to rear pressure bulkhead
      const rail = new THREE.Mesh(railGeo, buckleMat);
      rail.position.set(side * 0.135, -0.22, 0.68);
      rail.rotation.x = -0.12;
      seatGroup.add(rail);
    }

    this.group.add(seatGroup);
  }

  /**
   * Angled F/A-18E optical glass HUD Combiner mounted centrally on top of the glare shield.
   */
  private buildHudCombiner(): void {
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      roughness: 0.52,
      metalness: 0.62,
      envMapIntensity: 0.45,
    });
    const lensMat = new THREE.MeshBasicMaterial({
      color: 0x1bff6b,
      transparent: true,
      opacity: 0.26,
    });
    const combinerGlassMat = new THREE.MeshStandardMaterial({
      color: 0x7effb8,
      emissive: 0x124d28,
      emissiveIntensity: 0.35,
      roughness: 0.08,
      metalness: 0.2,
      transparent: true,
      opacity: 0.085,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const edgeGlowMat = new THREE.MeshBasicMaterial({
      color: 0x39ff80,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });

    const hudGroup = new THREE.Group();
    hudGroup.position.set(0, -0.165, -0.8);

    // Recessed HUD collimator projector housing & glowing green lens on glare shield
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.035, 0.14), frameMat);
    housing.position.set(0, 0.005, 0.02);
    hudGroup.add(housing);

    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.058, 20), lensMat);
    lens.rotation.x = -Math.PI / 2;
    lens.position.set(0, 0.024, 0.02);
    hudGroup.add(lens);

    // Twin sleek combiner side stanchion arms angled cleanly back
    const glassW = 0.42;
    const glassH = 0.34;
    const tiltRad = THREE.MathUtils.degToRad(-24);

    const glassPivot = new THREE.Group();
    glassPivot.position.set(0, 0.2, 0.02);
    glassPivot.rotation.x = tiltRad;

    const glassMesh = new THREE.Mesh(new THREE.PlaneGeometry(glassW, glassH), combinerGlassMat);
    glassMesh.renderOrder = 19;
    glassPivot.add(glassMesh);

    // Subtle edge-lit optical glass rim lines (zero central obstruction!)
    const sideRimGeo = new THREE.BoxGeometry(0.006, glassH, 0.007);
    const topRimGeo = new THREE.BoxGeometry(glassW, 0.005, 0.007);
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.011, glassH * 0.96, 0.016), frameMat);
      post.position.set(side * (glassW * 0.5 + 0.006), -0.01, 0);
      glassPivot.add(post);

      const rim = new THREE.Mesh(sideRimGeo, edgeGlowMat);
      rim.position.set(side * (glassW * 0.5 - 0.003), 0, 0);
      glassPivot.add(rim);
    }
    const topRim = new THREE.Mesh(topRimGeo, edgeGlowMat);
    topRim.position.set(0, glassH * 0.5, 0);
    glassPivot.add(topRim);

    hudGroup.add(glassPivot);
    this.group.add(hudGroup);

    // Cache exact 4 glass corners in cockpit-local coordinates for FlightHud screen projection
    this.group.updateMatrixWorld(true);
    const localCorners = [
      new THREE.Vector3(-glassW * 0.49, glassH * 0.49, 0),
      new THREE.Vector3(glassW * 0.49, glassH * 0.49, 0),
      new THREE.Vector3(glassW * 0.49, -glassH * 0.49, 0),
      new THREE.Vector3(-glassW * 0.49, -glassH * 0.49, 0),
    ];
    glassPivot.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(this.group.matrixWorld).invert();
    for (const c of localCorners) {
      c.applyMatrix4(glassPivot.matrixWorld).applyMatrix4(invRoot);
      this.hudGlassLocalCorners.push(c);
    }
    this.hudGlassCenterLocal
      .set(0, 0, 0)
      .applyMatrix4(glassPivot.matrixWorld)
      .applyMatrix4(invRoot);
  }

  /**
   * Center UFC (Up-Front Controller) keypad + Left & Right Live Canvas MFDs with 3D bezels & OSB keys.
   */
  private buildUfcAndMfds(): void {
    const bezelMat = new THREE.MeshStandardMaterial({
      color: 0x1a2027,
      roughness: 0.62,
      metalness: 0.42,
    });
    const knobMat = new THREE.MeshStandardMaterial({
      color: 0x2f3742,
      roughness: 0.45,
      metalness: 0.55,
    });

    // Center UFC Keypad right below HUD Combiner
    const ufcGroup = new THREE.Group();
    ufcGroup.position.set(0, -0.25, -0.745);
    ufcGroup.rotation.x = -0.14;

    const ufcBody = new THREE.Mesh(new THREE.BoxGeometry(0.215, 0.142, 0.032), bezelMat);
    ufcGroup.add(ufcBody);

    const ufcFaceMat = new THREE.MeshBasicMaterial({ map: this.ufcTex });
    const ufcFace = new THREE.Mesh(new THREE.PlaneGeometry(0.202, 0.13), ufcFaceMat);
    ufcFace.position.z = 0.017;
    ufcGroup.add(ufcFace);

    // Side brightness & COMM rotary knobs
    const knobGeo = new THREE.CylinderGeometry(0.011, 0.012, 0.018, 10);
    knobGeo.rotateX(Math.PI / 2);
    for (const [kx, ky] of [
      [-0.095, -0.052],
      [0.095, -0.052],
      [-0.095, 0.048],
      [0.095, 0.048],
    ]) {
      const knob = new THREE.Mesh(knobGeo, knobMat);
      knob.position.set(kx, ky, 0.02);
      ufcGroup.add(knob);
    }
    this.group.add(ufcGroup);

    // Helper to build a realistic 3D F/A-18E DDI (MFD) with 20 perimeter OSB buttons
    const buildMfdUnit = (
      x: number,
      y: number,
      z: number,
      rotY: number,
      tex: THREE.CanvasTexture
    ): void => {
      const mfd = new THREE.Group();
      mfd.position.set(x, y, z);
      mfd.rotation.y = rotY;
      mfd.rotation.x = -0.16;

      const outerSize = 0.238;
      const screenSize = 0.202;

      const frame = new THREE.Mesh(new THREE.BoxGeometry(outerSize, outerSize, 0.028), bezelMat);
      mfd.add(frame);

      const screenMat = new THREE.MeshBasicMaterial({ map: tex });
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(screenSize, screenSize), screenMat);
      screen.position.z = 0.015;
      mfd.add(screen);

      // 20 perimeter Option Select Buttons (5 per edge) in a single tiny InstancedMesh
      const osbGeo = new THREE.BoxGeometry(0.014, 0.009, 0.008);
      const osbInst = new THREE.InstancedMesh(osbGeo, knobMat, 20);
      const dummy = new THREE.Object3D();
      let idx = 0;
      const edgeOff = outerSize * 0.465;
      const offsets = [-0.072, -0.036, 0, 0.036, 0.072];
      for (const o of offsets) {
        // Top row
        dummy.position.set(o, edgeOff, 0.016);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        osbInst.setMatrixAt(idx++, dummy.matrix);
        // Bottom row
        dummy.position.set(o, -edgeOff, 0.016);
        dummy.updateMatrix();
        osbInst.setMatrixAt(idx++, dummy.matrix);
        // Left column
        dummy.position.set(-edgeOff, o, 0.016);
        dummy.rotation.set(0, 0, Math.PI / 2);
        dummy.updateMatrix();
        osbInst.setMatrixAt(idx++, dummy.matrix);
        // Right column
        dummy.position.set(edgeOff, o, 0.016);
        dummy.updateMatrix();
        osbInst.setMatrixAt(idx++, dummy.matrix);
      }
      osbInst.instanceMatrix.needsUpdate = true;
      mfd.add(osbInst);

      this.group.add(mfd);
    };

    // Left DDI (Engine / Fuel / Config / Flight Phase)
    buildMfdUnit(-0.255, -0.325, -0.74, 0.16, this.leftMfdTex);
    // Right DDI (Top-Down TACAN Carrier Approach Radar)
    buildMfdUnit(0.255, -0.325, -0.74, -0.16, this.rightMfdTex);

    // Lower Center Standby Attitude / AMPCD housing below UFC
    const lowerPanel = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.165, 0.025), bezelMat);
    lowerPanel.position.set(0, -0.43, -0.735);
    lowerPanel.rotation.x = -0.16;
    this.group.add(lowerPanel);
  }

  /**
   * Authentic F/A-18E AoA Indexer column (left of HUD glass) and Master Caution annunciator.
   */
  private buildAoAIndexerAndAnnunciators(): void {
    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x181d23,
      roughness: 0.72,
      metalness: 0.35,
    });

    const indexerBox = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.095, 0.024), housingMat);
    indexerBox.position.set(-0.248, -0.055, -0.77);
    indexerBox.rotation.y = 0.22;
    this.group.add(indexerBox);

    this.aoaSlowMat = new THREE.MeshBasicMaterial({ color: 0x260c0c });
    this.aoaOnSpeedMat = new THREE.MeshBasicMaterial({ color: 0x261c0a });
    this.aoaFastMat = new THREE.MeshBasicMaterial({ color: 0x0c2414 });

    const lampGeo = new THREE.PlaneGeometry(0.015, 0.018);
    const slowLamp = new THREE.Mesh(lampGeo, this.aoaSlowMat);
    slowLamp.position.set(0, 0.028, 0.013);
    indexerBox.add(slowLamp);

    const onSpeedLamp = new THREE.Mesh(new THREE.RingGeometry(0.0045, 0.0085, 14), this.aoaOnSpeedMat);
    onSpeedLamp.position.set(0, 0, 0.013);
    indexerBox.add(onSpeedLamp);

    const fastLamp = new THREE.Mesh(lampGeo, this.aoaFastMat);
    fastLamp.position.set(0, -0.028, 0.013);
    indexerBox.add(fastLamp);

    // Master Caution annunciator block on left glare brow
    this.masterCautionMat = new THREE.MeshBasicMaterial({ color: 0x2a1d08 });
    const cautionBtn = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.018, 0.014), this.masterCautionMat);
    cautionBtn.position.set(-0.24, -0.17, -0.74);
    this.group.add(cautionBtn);
  }

  /**
   * Sleek F/A-18E forward & rear canopy bow arches, continuous bubble canopy sill rails,
   * twin corner mirrors, rear hinge spine & ultra-subtle curved canopy glass dome.
   */
  private buildCanopyBowAndGlass(): void {
    const bowMat = new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      roughness: 0.56,
      metalness: 0.45,
      envMapIntensity: 0.45,
    });

    // Forward windscreen bow arch curving gracefully outside the forward sightline
    const archPoints: THREE.Vector3[] = [];
    const segs = 28;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const angle = THREE.MathUtils.lerp(-Math.PI * 0.08, Math.PI * 1.08, t);
      const x = Math.cos(angle) * 0.54;
      const y = Math.sin(angle) * 0.52 - 0.08;
      const z = -0.66 + Math.sin(angle) * 0.14;
      archPoints.push(new THREE.Vector3(x, y, z));
    }
    const archCurve = new THREE.CatmullRomCurve3(archPoints);
    const archGeo = new THREE.TubeGeometry(archCurve, 32, 0.022, 8, false);
    const archMesh = new THREE.Mesh(archGeo, bowMat);
    this.group.add(archMesh);

    // Rear bubble canopy bow arch sweeping cleanly behind the SJU-17 seat headbox
    const rearArchPoints: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const angle = THREE.MathUtils.lerp(-Math.PI * 0.08, Math.PI * 1.08, t);
      const x = Math.cos(angle) * 0.54;
      const y = Math.sin(angle) * 0.53 - 0.08;
      const z = 0.72 + Math.sin(angle) * 0.14;
      rearArchPoints.push(new THREE.Vector3(x, y, z));
    }
    const rearArchCurve = new THREE.CatmullRomCurve3(rearArchPoints);
    const rearArchGeo = new THREE.TubeGeometry(rearArchCurve, 32, 0.022, 8, false);
    const rearArchMesh = new THREE.Mesh(rearArchGeo, bowMat);
    this.group.add(rearArchMesh);

    // Central dorsal canopy hinge spine connecting rear arch crown down to turtledeck collar
    const spineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.44, 0.86),
      new THREE.Vector3(0, 0.3, 1.0),
      new THREE.Vector3(0, 0.14, 1.12),
    ]);
    const spineStrut = new THREE.Mesh(
      new THREE.TubeGeometry(spineCurve, 10, 0.022, 8, false),
      bowMat
    );
    this.group.add(spineStrut);

    // Continuous side canopy rail longerons sweeping from windscreen all the way to rear bulkhead
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.036, 1.72), bowMat);
      rail.position.set(side * 0.535, -0.13, 0.12);
      this.group.add(rail);

      // Curved rear sill-to-turtledeck framing rail closing the aft canopy corner
      const rearRailCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.535, -0.13, 0.72),
        new THREE.Vector3(side * 0.515, 0.0, 0.88),
        new THREE.Vector3(side * 0.48, 0.09, 1.02),
      ]);
      const rearRail = new THREE.Mesh(
        new THREE.TubeGeometry(rearRailCurve, 8, 0.02, 8, false),
        bowMat
      );
      this.group.add(rearRail);

      // Compact upper-corner rear-view canopy mirror tucked cleanly against bow arch
      const mirrorHousing = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.028, 0.016), bowMat);
      mirrorHousing.position.set(side * 0.34, 0.31, -0.56);
      mirrorHousing.rotation.z = -side * 0.42;
      mirrorHousing.rotation.y = -side * 0.3;
      this.group.add(mirrorHousing);
    }

    // Ultra-clear extended bubble canopy dome with subtle HDRI sky sheen (opacity 0.048, zero obstruction)
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xdaf0ff,
      roughness: 0.06,
      metalness: 0.05,
      transparent: true,
      opacity: 0.048,
      depthWrite: false,
      side: THREE.BackSide,
      envMapIntensity: 0.9,
    });
    const canopyDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.88, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.58),
      glassMat
    );
    canopyDome.scale.set(0.68, 0.62, 1.68);
    canopyDome.position.set(0, -0.04, -0.06);
    canopyDome.renderOrder = 18;
    this.group.add(canopyDome);
  }

  /**
   * Animated left-sill twin throttle quadrant, center control stick, subtle exterior nose radome,
   * flank cheek fairings, and swept forward LERX strake bridge flowing into the real fa18.glb wings.
   */
  private buildHotasAndNoseCowling(): void {
    const gripMat = new THREE.MeshStandardMaterial({
      color: 0x191e24,
      roughness: 0.72,
      metalness: 0.28,
    });
    const noseGrayMat = new THREE.MeshStandardMaterial({
      color: 0x626e7a,
      roughness: 0.56,
      metalness: 0.24,
      envMapIntensity: 0.55,
    });
    const antiGlareMat = new THREE.MeshStandardMaterial({
      color: 0x1c2128,
      roughness: 0.92,
      metalness: 0.08,
    });

    // Animated twin throttle lever on left console sill
    this.throttleLeverPivot = new THREE.Group();
    this.throttleLeverPivot.position.set(-0.4, -0.4, -0.48);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.14, 0.025), gripMat);
    arm.position.y = 0.07;
    this.throttleLeverPivot.add(arm);
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.095, 10), gripMat);
    handle.rotation.z = Math.PI / 2;
    handle.position.set(0.02, 0.135, 0);
    this.throttleLeverPivot.add(handle);
    this.group.add(this.throttleLeverPivot);

    // Animated center flight stick grip
    this.stickPivot = new THREE.Group();
    this.stickPivot.position.set(0, -0.62, -0.46);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.018, 0.22, 8), gripMat);
    shaft.position.y = 0.11;
    this.stickPivot.add(shaft);
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.095, 0.044), gripMat);
    grip.position.set(0, 0.22, 0.01);
    grip.rotation.x = 0.15;
    this.stickPivot.add(grip);
    this.group.add(this.stickPivot);

    // Sleek exterior forward nose cowling visible over the glare shield (spatial pitch/bank reference)
    const noseForward = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.56, 3.8, 12),
      noseGrayMat
    );
    noseForward.rotation.x = Math.PI / 2 + 0.085;
    noseForward.scale.set(1.05, 1.0, 0.62);
    noseForward.position.set(0, -0.56, -2.75);
    this.group.add(noseForward);

    // Matte black anti-glare strip directly ahead of the windscreen
    const antiGlare = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 1.65), antiGlareMat);
    antiGlare.rotation.x = -Math.PI / 2 + 0.11;
    antiGlare.position.set(0, -0.29, -1.68);
    this.group.add(antiGlare);

    // Left & right Haze-Gray fuselage cheek fairings + swept forward LERX strake bridge
    const cheekGeo = new THREE.BoxGeometry(0.14, 0.42, 2.55);
    const lerxShape = new THREE.Shape();
    lerxShape.moveTo(0.54, -1.15);
    lerxShape.quadraticCurveTo(0.72, -0.15, 1.24, 1.18);
    lerxShape.lineTo(0.54, 1.18);
    lerxShape.closePath();
    const lerxGeo = new THREE.ExtrudeGeometry(lerxShape, { depth: 0.1, bevelEnabled: false });

    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(cheekGeo, noseGrayMat);
      cheek.position.set(side * 0.59, -0.52, -0.12);
      this.group.add(cheek);

      const lerx = new THREE.Mesh(lerxGeo, noseGrayMat);
      lerx.rotation.x = Math.PI / 2;
      lerx.scale.x = side;
      lerx.position.set(0, -0.56, 0);
      this.group.add(lerx);
    }
  }

  /**
   * Generates a crisp procedural F/A-18E UFC keypad & glowing green LED display texture.
   */
  private createUfcTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 330;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#14191f';
      ctx.fillRect(0, 0, 512, 330);

      // Subtle bezel border
      ctx.strokeStyle = '#33404f';
      ctx.lineWidth = 4;
      ctx.strokeRect(6, 6, 500, 318);

      // Top green LED scratchpad display
      ctx.fillStyle = '#07160d';
      ctx.fillRect(24, 20, 260, 48);
      ctx.strokeStyle = '#1e5c34';
      ctx.lineWidth = 2;
      ctx.strokeRect(24, 20, 260, 48);

      ctx.fillStyle = '#2bff6e';
      ctx.font = 'bold 26px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('TCN  76X  CAT1', 36, 45);

      // 5 Right-side Option Windows (green LED boxes)
      const opts = ['T/R', 'A/P', 'IFF', 'ILS', 'DL'];
      opts.forEach((lbl, idx) => {
        const y = 20 + idx * 58;
        ctx.fillStyle = '#07160d';
        ctx.fillRect(340, y, 146, 44);
        ctx.strokeStyle = '#1e5c34';
        ctx.strokeRect(340, y, 146, 44);

        // Option select pushbutton
        ctx.fillStyle = '#2a333d';
        ctx.fillRect(302, y + 6, 28, 32);

        ctx.fillStyle = '#2bff6e';
        ctx.font = 'bold 21px "JetBrains Mono", monospace';
        ctx.fillText(idx === 0 ? ':CVN76' : `:${lbl}`, 352, y + 23);
      });

      // Tactile 3x4 UFC keypad buttons (1-9, CLR, 0, ENT)
      const keys = [
        ['1', '2', '3'],
        ['4', '5', '6'],
        ['7', '8', '9'],
        ['CLR', '0', 'ENT'],
      ];
      keys.forEach((row, r) => {
        row.forEach((label, c) => {
          const bx = 34 + c * 82;
          const by = 86 + r * 56;
          ctx.fillStyle = '#252d36';
          ctx.fillRect(bx, by, 68, 44);
          ctx.strokeStyle = '#475566';
          ctx.lineWidth = 2;
          ctx.strokeRect(bx, by, 68, 44);

          ctx.fillStyle = '#c8f7d6';
          ctx.font = 'bold 20px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(label, bx + 34, by + 23);
        });
      });
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Renders Left Live MFD (DDI): Twin F414 Engine RPM, Afterburner, Fuel, Gear/Flaps/Hook/Brk, Flight Phase.
   */
  private drawEngineBar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    label: string,
    rpm: number,
    rpmPct: number,
    jitter: number,
    barColor: string,
    textOverride?: string,
    borderColor = '#24753f'
  ): void {
    const bx = cx - 34;
    const by = 84;
    const bw = 68;
    const bh = 186;

    ctx.strokeStyle = borderColor;
    ctx.lineWidth = borderColor === '#ff3b3b' ? 3 : 2;
    ctx.strokeRect(bx, by, bw, bh);

    // 85% Afterburner threshold tick
    const abY = by + bh * (1 - 0.85);
    ctx.strokeStyle = '#ff9d2e';
    ctx.beginPath();
    ctx.moveTo(bx - 8, abY);
    ctx.lineTo(bx + bw + 8, abY);
    ctx.stroke();

    const fillFrac = THREE.MathUtils.clamp(rpm + jitter, 0, 1);
    const fh = bh * fillFrac;
    ctx.fillStyle = barColor;
    ctx.fillRect(bx + 3, by + bh - fh + 2, bw - 6, Math.max(0, fh - 4));

    ctx.fillStyle = textOverride ? '#ff4d4d' : '#2bff6e';
    ctx.font = MFD_FONTS.b18;
    ctx.textAlign = 'center';
    ctx.fillText(label, cx, by - 22);

    ctx.fillStyle = barColor;
    ctx.font = MFD_FONTS.b24;
    ctx.fillText(
      textOverride ?? `${Math.min(100, Math.max(0, rpmPct + Math.round(jitter * 100)))}%`,
      cx,
      by + bh + 10
    );
  }

  private drawConfigBlock(
    ctx: CanvasRenderingContext2D,
    idx: number,
    label: string,
    state: string,
    active: boolean,
    warn: boolean
  ): void {
    const bx = 28 + idx * 116;
    const by = 403;
    const col = warn ? '#ffb830' : active ? '#2bff6e' : '#1f5430';
    ctx.fillStyle = active ? 'rgba(43, 255, 110, 0.14)' : 'rgba(10, 26, 15, 0.5)';
    ctx.fillRect(bx, by, 108, 50);
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, by, 108, 50);

    ctx.fillStyle = '#7dffab';
    ctx.font = MFD_FONTS.b14;
    ctx.textAlign = 'center';
    ctx.fillText(label, bx + 54, by + 7);

    ctx.fillStyle = col;
    ctx.font = MFD_FONTS.b20;
    ctx.fillText(state, bx + 54, by + 26);
  }

  private drawCompactStoreCell(
    ctx: CanvasRenderingContext2D,
    colIdx: number,
    rowIdx: number,
    label: string,
    color: string,
    selected: boolean,
    empty: boolean,
    colsInRow: 3 | 4 = 3
  ): void {
    const gap = colsInRow === 4 ? 8 : 9;
    const cw = colsInRow === 4 ? 108 : 146;
    const ch = 23;
    const bx = 28 + colIdx * (cw + gap);
    const by = 345 + rowIdx * (ch + 4);
    const strokeCol = empty ? '#ff4d4d' : selected ? color : '#214d31';
    ctx.fillStyle = selected
      ? color === '#d9ff4d'
        ? 'rgba(217, 255, 77, 0.16)'
        : color === '#38e8ff'
          ? 'rgba(56, 232, 255, 0.16)'
          : color === '#ff9e2c'
            ? 'rgba(255, 158, 44, 0.18)'
            : color === '#ffd166'
              ? 'rgba(255, 209, 102, 0.18)'
              : color === '#39ff7a'
                ? 'rgba(57, 255, 122, 0.18)'
                : 'rgba(43, 255, 110, 0.16)'
      : 'rgba(10, 26, 15, 0.55)';
    ctx.fillRect(bx, by, cw, ch);
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = selected ? 2.2 : 1.4;
    ctx.strokeRect(bx, by, cw, ch);

    ctx.fillStyle = empty ? '#ff4d4d' : selected ? color : '#9ddbb2';
    ctx.font = MFD_FONTS.b14;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + cw * 0.5, by + ch * 0.5 + 1);
    ctx.textBaseline = 'top';
  }

  private drawLeftEngineMfd(flight: FlightStateSnapshot, combat?: CombatHudSnapshot): void {
    const ctx = this.leftMfdCtx;
    if (!ctx) return;
    const W = 512;
    const H = 512;

    ctx.fillStyle = this.leftMfdBgGrad ?? '#040c07';
    ctx.fillRect(0, 0, W, H);

    // Subtle phosphor vignette grid border
    ctx.strokeStyle = '#1b5e32';
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, W - 20, H - 20);

    // Header
    ctx.fillStyle = '#2bff6e';
    ctx.font = MFD_FONTS.b22;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('ENG / CONFIG', 26, 24);

    // Flight Phase Badge
    const phaseColor =
      flight.phase === 'CRASHED'
        ? '#ff4d4d'
        : flight.phase === 'TRAPPED'
          ? '#38e8ff'
          : flight.phase === 'CAT_LAUNCH'
            ? '#ffd040'
            : '#2bff6e';
    ctx.strokeStyle = phaseColor;
    ctx.lineWidth = 2;
    ctx.strokeRect(272, 20, 214, 34);
    ctx.fillStyle = phaseColor;
    ctx.font = MFD_FONTS.b20;
    ctx.textAlign = 'center';
    ctx.fillText(flight.phase.replace('_', ' '), 379, 27);

    // Twin F414-GE-400 Engine RPM vertical bar graphs
    const rpmPct = Math.round(flight.rpm * 100);
    const egtC = Math.round(310 + flight.rpm * 560 + (flight.afterburner ? 165 : 0));
    const ffPph = Math.round(850 + flight.throttle * 6800 + (flight.afterburner ? 9500 : 0));
    const barColor = flight.afterburner ? '#ff9d2e' : '#2bff6e';

    this.drawEngineBar(ctx, 92, 'L F414', flight.rpm, rpmPct, 0, barColor);
    if (flight.engineFire) {
      this.drawEngineBar(
        ctx,
        206,
        'R F414',
        Math.min(flight.rpm, 0.24),
        rpmPct,
        0,
        '#ff3b3b',
        'FIRE',
        '#ff3b3b'
      );
    } else {
      this.drawEngineBar(ctx, 206, 'R F414', flight.rpm, rpmPct, 0.004, barColor);
    }

    // Right column: EGT, Fuel Flow, Throttle Mode, Afterburner status
    ctx.textAlign = 'left';
    ctx.fillStyle = '#2bff6e';
    ctx.font = MFD_FONTS.b18;
    const thrPct = Math.round(flight.throttle * 100);
    ctx.fillText(`THR   ${String(thrPct).padStart(3, ' ')}%`, 284, 88);
    ctx.fillText(`EGT   ${egtC} C`, 284, 120);
    ctx.fillText(`FF    ${ffPph}`, 284, 152);
    ctx.fillText(`AOA   ${flight.aoaDeg.toFixed(1)}`, 284, 184);
    ctx.fillText(`G-LD  ${flight.gLoad.toFixed(1)} G`, 284, 216);

    // Afterburner / MIL / IDLE annunciator box with exact numeric percentage
    const thrMode = flight.afterburner
      ? `${thrPct}% AB`
      : thrPct >= 83
        ? `${thrPct}% MIL`
        : thrPct <= 1
          ? '0% IDLE'
          : `${thrPct}% THR`;
    ctx.fillStyle = flight.afterburner ? 'rgba(255, 157, 46, 0.25)' : 'rgba(43, 255, 110, 0.12)';
    ctx.fillRect(284, 248, 196, 36);
    ctx.strokeStyle = flight.afterburner ? '#ff9d2e' : '#2bff6e';
    ctx.strokeRect(284, 248, 196, 36);
    ctx.fillStyle = flight.afterburner ? '#ffb247' : '#2bff6e';
    ctx.font = MFD_FONTS.b21;
    ctx.textAlign = 'center';
    ctx.fillText(thrMode, 382, 256);

    // Fuel Totalizer Gauge
    const fuelLbs = Math.round((flight.fuelPct / 100) * 14400);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#2bff6e';
    ctx.font = MFD_FONTS.b18;
    ctx.fillText(`FUEL  ${String(fuelLbs).padStart(5, ' ')} LBS (${flight.fuelPct.toFixed(0)}%)`, 28, 302);
    ctx.strokeStyle = '#24753f';
    ctx.strokeRect(28, 324, 456, 18);
    ctx.fillStyle = flight.fuelPct < 20 ? '#ff4d4d' : '#2bff6e';
    ctx.fillRect(31, 327, Math.round(450 * (flight.fuelPct / 100)), 12);

    // Live Ordnance / Stores Strip (4+3 grid; honors infiniteAmmo across all stores)
    const inf = Boolean(combat?.infiniteAmmo);
    const wMode = combat?.weaponMode ?? 'GUN';
    const gunCount = inf ? '∞' : String(combat?.gunAmmo ?? 578);
    const a9Count = inf ? '∞' : String(combat?.aim9xAmmo ?? 4);
    const a120Count = inf ? '∞' : String(combat?.aim120Ammo ?? 4);
    const zuniCount = inf ? '∞' : String(combat?.zuniAmmo ?? 16);
    const harpCount = inf ? '∞' : String(combat?.harpoonAmmo ?? 4);
    const mk83Count = inf ? '∞' : String(combat?.mk83Ammo ?? 8);
    const flrCount = inf ? '∞' : String(combat?.flares ?? 96);
    this.drawCompactStoreCell(ctx, 0, 0, `GUN ${gunCount}`, '#2bff6e', wMode === 'GUN', !inf && (combat?.gunAmmo ?? 1) === 0, 4);
    this.drawCompactStoreCell(ctx, 1, 0, `9X ${a9Count}`, '#d9ff4d', wMode === 'AIM-9X', !inf && (combat?.aim9xAmmo ?? 1) === 0, 4);
    this.drawCompactStoreCell(ctx, 2, 0, `120 ${a120Count}`, '#38e8ff', wMode === 'AIM-120', !inf && (combat?.aim120Ammo ?? 1) === 0, 4);
    this.drawCompactStoreCell(ctx, 3, 0, `ZUNI ${zuniCount}`, '#39ff7a', wMode === 'ZUNI', !inf && (combat?.zuniAmmo ?? 1) === 0, 4);
    this.drawCompactStoreCell(ctx, 0, 1, `HARP ${harpCount}`, '#ff9e2c', wMode === 'HARPOON', !inf && (combat?.harpoonAmmo ?? 1) === 0, 3);
    this.drawCompactStoreCell(ctx, 1, 1, `MK83 ${mk83Count}`, '#ffd166', wMode === 'MK-83', !inf && (combat?.mk83Ammo ?? 1) === 0, 3);
    this.drawCompactStoreCell(ctx, 2, 1, `FLR ${flrCount}`, '#ffbe3b', false, !inf && (combat?.flares ?? 1) === 0, 3);

    // Configuration Status Blocks (GEAR TRANS/DN/UP, FLAPS, HOOK, SPDBRK)
    const gearState = flight.gearTransit
      ? 'TRANS'
      : flight.gearProgress >= 0.99
        ? 'DN'
        : 'UP';
    this.drawConfigBlock(ctx, 0, 'GEAR', gearState, flight.gearProgress >= 0.99 || flight.gearTransit, flight.gearTransit);
    this.drawConfigBlock(ctx, 1, 'FLAPS', flight.flapsDown ? 'FULL' : 'AUTO', flight.flapsDown, false);
    this.drawConfigBlock(ctx, 2, 'HOOK', flight.hookDown ? 'DOWN' : 'UP', flight.hookDown, flight.hookDown);
    this.drawConfigBlock(ctx, 3, 'SPDBRK', flight.airbrake ? 'OUT' : 'IN', flight.airbrake, flight.airbrake);

    // Footer status line
    const combatFooter = Boolean(
      !flight.stallWarning &&
      !flight.engineFire &&
      !flight.deckServiceActive &&
      !flight.aclsEngaged &&
      !flight.trappedWire &&
      !(flight.phase === 'DECK_READY' && flight.throttle >= 0.85) &&
      (combat?.combatEnabled || combat?.fleetEnabled)
    );
    ctx.fillStyle = flight.stallWarning || flight.engineFire
      ? '#ff4d4d'
      : flight.aclsEngaged || flight.deckServiceActive
        ? '#38e8ff'
        : combat?.fleetEnabled && !combat?.combatEnabled
          ? '#ff9e2c'
          : combatFooter
            ? '#d9ff4d'
            : '#2bff6e';
    ctx.font = MFD_FONTS.b17;
    ctx.textAlign = 'center';
    const footerMsg = flight.engineFire
      ? `!! R ENG FIRE — AIRFRAME ${Math.round(flight.playerHealth)}% !!`
      : flight.deckServiceActive
        ? `DECK SERVICE: REARM & REPAIR ${Math.ceil(flight.deckServiceTimer)}S`
        : flight.aclsEngaged
          ? 'ACLS MODE I AUTOLAND ENGAGED'
          : flight.stallWarning
            ? '!! STALL WARNING — ADD POWER !!'
            : flight.trappedWire
              ? `ARRESTED — WIRE ${flight.trappedWire} // PRESS [R] CAT 1`
              : flight.phase === 'DECK_READY' && flight.throttle >= 0.85
                ? 'CAT 1 ARMED — PRESS [SPACE] TO LAUNCH'
                : combat?.combatEnabled && combat?.fleetEnabled
                  ? `AIR+SEA OPS  |  SPL ${combat.splashCount}  |  SHIPS ${combat.shipsSunkCount}`
                  : combat?.fleetEnabled
                    ? `NAVAL STRIKE  |  SHIPS SUNK ${combat.shipsSunkCount}`
                    : combat?.combatEnabled
                      ? `COMBAT MODE  |  SPLASH ${combat.splashCount}`
                      : `PITCH: ${flight.invertPitch ? 'INVERTED [I]' : 'NORMAL [I]'}   |   [R] RESET CAT 1`;
    ctx.fillText(footerMsg, W * 0.5, 468);
  }

  /**
   * Renders Right Live MFD (DDI): Top-down Heading-Up TACAN Radar showing CVN-76 carrier
   * heading (000°), distance in NM, and 9.1° angled landing deck alignment corridor (BRC 351°)!
   */
  private drawRightTacanMfd(
    flight: FlightStateSnapshot,
    aircraftPos: THREE.Vector3,
    combat?: CombatHudSnapshot,
    allies?: AlliedHudSnapshot
  ): void {
    const ctx = this.rightMfdCtx;
    if (!ctx) return;
    const W = 512;
    const H = 512;
    const cx = W * 0.5;
    const cy = H * 0.52;
    const outerR = 178;

    ctx.fillStyle = this.rightMfdBgGrad ?? '#040c07';
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = combat?.missileWarning ? '#ff3b3b' : '#1b5e32';
    ctx.lineWidth = combat?.missileWarning ? 4 : 3;
    ctx.strokeRect(10, 10, W - 20, H - 20);

    // Dynamic radar range: keep CVN-76, nearby bandits, and naval flotilla comfortably on scope
    const distNm = flight.carrierDistanceNm;
    let rangeNm = distNm < 0.65 ? 1.0 : distNm < 2.2 ? 3.0 : distNm < 6.0 ? 8.0 : 20.0;
    if (combat && (combat.aliveBandits > 0 || combat.aliveShips > 0)) {
      let maxContactNm = 0;
      for (let i = 0; i < combat.bandits.length; i++) {
        const b = combat.bandits[i];
        if (!b.active) continue;
        const dNm = Math.hypot(b.x - aircraftPos.x, b.z - aircraftPos.z) / 1852;
        if (dNm > maxContactNm) maxContactNm = dNm;
      }
      if (combat.fleetEnabled) {
        for (let i = 0; i < combat.ships.length; i++) {
          const sh = combat.ships[i];
          if (!sh.active || sh.sinking) continue;
          const dNm = Math.hypot(sh.x - aircraftPos.x, sh.z - aircraftPos.z) / 1852;
          if (dNm > maxContactNm) maxContactNm = dNm;
        }
      }
      rangeNm =
        maxContactNm < 2.6 ? 3.0 : maxContactNm < 7.2 ? 8.0 : maxContactNm < 13.5 ? 15.0 : 20.0;
    }

    // Header telemetry
    ctx.fillStyle = '#2bff6e';
    ctx.font = MFD_FONTS.b19;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const rdrTitle =
      combat?.combatEnabled && combat?.fleetEnabled
        ? 'A/A + SEA RDR'
        : combat?.fleetEnabled
          ? 'SEA RDR · FLOTILLA'
          : combat?.combatEnabled
            ? 'A/A RDR · COMBAT'
            : 'TCN 76X  CVN-76';
    ctx.fillText(rdrTitle, 24, 20);
    ctx.textAlign = 'right';
    ctx.fillText(`RNG ${rangeNm.toFixed(0)} NM`, W - 24, 20);

    // Boxed ownship heading at top center
    const hdgStr = String(Math.round(flight.headingDeg) % 360).padStart(3, '0');
    ctx.strokeStyle = '#2bff6e';
    ctx.lineWidth = 2;
    ctx.strokeRect(cx - 38, 18, 76, 30);
    ctx.textAlign = 'center';
    ctx.font = MFD_FONTS.b21;
    ctx.fillText(hdgStr, cx, 23);

    // Concentric range rings
    ctx.strokeStyle = 'rgba(43, 255, 110, 0.24)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < TACAN_RING_FRACS.length; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, outerR * TACAN_RING_FRACS[i], 0, Math.PI * 2);
      ctx.stroke();
    }

    // Subtle ±35° forward radar scan boundary lines
    const scanRad = THREE.MathUtils.degToRad(35);
    ctx.save();
    ctx.strokeStyle = 'rgba(43, 255, 110, 0.22)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx - Math.sin(scanRad) * outerR, cy - Math.cos(scanRad) * outerR);
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.sin(scanRad) * outerR, cy - Math.cos(scanRad) * outerR);
    ctx.stroke();
    ctx.restore();

    // Rotating compass rose (Heading-Up!) using precomputed unit trig table
    const hdgRad = THREE.MathUtils.degToRad(flight.headingDeg);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-hdgRad);

    ctx.font = MFD_FONTS.b14;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tr = outerR + 16;

    for (let i = 0; i < TACAN_COMPASS_TICKS.length; i++) {
      const tick = TACAN_COMPASS_TICKS[i];
      const r0 = outerR - (tick.isMajor ? 14 : 7);
      ctx.strokeStyle = tick.isMajor ? '#2bff6e' : 'rgba(43, 255, 110, 0.45)';
      ctx.lineWidth = tick.isMajor ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(tick.cos * r0, tick.sin * r0);
      ctx.lineTo(tick.cos * outerR, tick.sin * outerR);
      ctx.stroke();

      if (tick.isMajor) {
        ctx.save();
        ctx.translate(tick.cos * tr, tick.sin * tr);
        ctx.rotate(hdgRad); // Keep compass labels upright!
        ctx.fillStyle = '#2bff6e';
        ctx.fillText(tick.label, 0, 0);
        ctx.restore();
      }
    }

    const pxPerNm = outerR / rangeNm;

    // Plot CVN-76 Carrier relative to ownship in world XZ (North = -Z = canvas -Y, East = +X = canvas +X)
    const relXNm = -aircraftPos.x / 1852;
    const relYNm = -aircraftPos.z / 1852;
    const rawCx = relXNm * pxPerNm;
    const rawCy = relYNm * pxPerNm;
    const rawDistPx = Math.hypot(rawCx, rawCy);
    const clamped = rawDistPx > outerR - 12;

    const plotX = clamped ? (rawCx / rawDistPx) * (outerR - 12) : rawCx;
    const plotY = clamped ? (rawCy / rawDistPx) * (outerR - 12) : rawCy;

    // Draw CVN-76 carrier & 9.1° angled landing deck approach corridor (BRC 351°)!
    ctx.save();
    ctx.translate(plotX, plotY);

    if (!clamped) {
      const angledRad = THREE.MathUtils.degToRad(-9.1);
      ctx.save();
      ctx.rotate(angledRad);

      ctx.strokeStyle = 'rgba(56, 232, 255, 0.72)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(0, -18);
      ctx.lineTo(0, 115);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = '#ffd040';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-2, -10);
      ctx.lineTo(-2, 12);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = 'rgba(43, 255, 110, 0.25)';
      ctx.strokeStyle = '#2bff6e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-5, -18);
      ctx.lineTo(5, -18);
      ctx.lineTo(8, 16);
      ctx.lineTo(-10, 16);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.strokeStyle = '#38e8ff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(10, 0);
      ctx.lineTo(0, 10);
      ctx.lineTo(-10, 0);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();

    // Bearing pointer needle to CVN-76 on compass ring
    const brgRad = THREE.MathUtils.degToRad(flight.carrierBearingDeg - 90);
    ctx.fillStyle = '#38e8ff';
    ctx.beginPath();
    ctx.arc(Math.cos(brgRad) * (outerR - 3), Math.sin(brgRad) * (outerR - 3), 5.5, 0, Math.PI * 2);
    ctx.fill();

    // Plot live hostile bandits (heading chevron + altitude in thousands of feet + locked box)
    if (combat) {
      for (let i = 0; i < combat.bandits.length; i++) {
        const b = combat.bandits[i];
        if (!b.active) continue;

        const bxNm = (b.x - aircraftPos.x) / 1852;
        const byNm = (b.z - aircraftPos.z) / 1852;
        const rx = bxNm * pxPerNm;
        const ry = byNm * pxPerNm;
        const rLen = Math.hypot(rx, ry);
        const clampB = rLen > outerR - 14;
        const px = clampB ? (rx / rLen) * (outerR - 14) : rx;
        const py = clampB ? (ry / rLen) * (outerR - 14) : ry;

        const col = b.locked || b.isFiring ? '#ff4d4d' : '#ffbe3b';
        ctx.save();
        ctx.translate(px, py);

        if (b.locked) {
          ctx.save();
          ctx.rotate(hdgRad);
          ctx.strokeStyle = '#ff4d4d';
          ctx.lineWidth = 2.2;
          ctx.strokeRect(-12, -12, 24, 24);
          ctx.restore();
        }

        // Heading-oriented hostile chevron
        ctx.save();
        ctx.rotate(THREE.MathUtils.degToRad(b.headingDeg));
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, -9);
        ctx.lineTo(7, 6);
        ctx.lineTo(0, 2);
        ctx.lineTo(-7, 6);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Upright altitude readout in thousands of feet (e.g. 4.2)
        ctx.rotate(hdgRad);
        ctx.fillStyle = col;
        ctx.font = MFD_FONTS.b14;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText((b.altitudeFt / 1000).toFixed(1), 15, 0);

        ctx.restore();
      }

      // Plot hostile naval surface ships with priority colors & distinct shapes (DDG / FFG / CRG)
      if (combat.fleetEnabled) {
        for (let i = 0; i < combat.ships.length; i++) {
          const sh = combat.ships[i];
          if (!sh.active || sh.sinking) continue;

          const sxNm = (sh.x - aircraftPos.x) / 1852;
          const syNm = (sh.z - aircraftPos.z) / 1852;
          const rx = sxNm * pxPerNm;
          const ry = syNm * pxPerNm;
          const rLen = Math.hypot(rx, ry);
          const clampS = rLen > outerR - 14;
          const px = clampS ? (rx / rLen) * (outerR - 14) : rx;
          const py = clampS ? (ry / rLen) * (outerR - 14) : ry;

          const pCol =
            sh.shipClass === 'CV'
              ? '#f0a528'
              : sh.shipClass === 'DDG'
                ? '#ff4d4d'
                : sh.shipClass === 'FFG'
                  ? '#ff9e2c'
                  : '#ffd166';

          ctx.save();
          ctx.translate(px, py);

          if (sh.locked) {
            ctx.save();
            ctx.rotate(hdgRad);
            ctx.strokeStyle = pCol;
            ctx.lineWidth = 2.2;
            ctx.strokeRect(-11, -11, 22, 22);
            ctx.restore();
          }

          // Heading vector stub
          ctx.save();
          ctx.rotate(THREE.MathUtils.degToRad(sh.headingDeg));
          ctx.strokeStyle = pCol;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(0, -5);
          ctx.lineTo(0, -14);
          ctx.stroke();
          ctx.restore();

          // Distinct class marker shape (upright)
          ctx.save();
          ctx.rotate(hdgRad);
          ctx.fillStyle = pCol;
          ctx.strokeStyle = pCol;
          ctx.lineWidth = 1.6;
          if (sh.shipClass === 'CV') {
            // Hostile Carrier: crimson/amber diamond-star
            ctx.strokeStyle = '#ff4d4d';
            ctx.fillStyle = '#f0a528';
            ctx.beginPath();
            ctx.moveTo(0, -9);
            ctx.lineTo(9, 0);
            ctx.lineTo(0, 9);
            ctx.lineTo(-9, 0);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.strokeStyle = '#fff3d6';
            ctx.beginPath();
            ctx.moveTo(0, -12);
            ctx.lineTo(0, -6);
            ctx.moveTo(0, 6);
            ctx.lineTo(0, 12);
            ctx.moveTo(-12, 0);
            ctx.lineTo(-6, 0);
            ctx.moveTo(6, 0);
            ctx.lineTo(12, 0);
            ctx.stroke();
          } else if (sh.shipClass === 'DDG') {
            // Priority 1: crimson diamond-square
            ctx.strokeRect(-5.5, -5.5, 11, 11);
            ctx.beginPath();
            ctx.moveTo(0, -5.5);
            ctx.lineTo(5.5, 0);
            ctx.lineTo(0, 5.5);
            ctx.lineTo(-5.5, 0);
            ctx.closePath();
            ctx.fill();
          } else if (sh.shipClass === 'FFG') {
            // Priority 2: orange square
            ctx.fillRect(-5.5, -5.5, 11, 11);
            ctx.strokeStyle = '#ffd166';
            ctx.lineWidth = 1.1;
            ctx.strokeRect(-5.5, -5.5, 11, 11);
          } else {
            // Priority 3: amber-yellow horizontal rectangle
            ctx.fillRect(-7, -4, 14, 8);
            ctx.strokeStyle = '#fef3c7';
            ctx.lineWidth = 1.0;
            ctx.strokeRect(-7, -4, 14, 8);
          }

          // Upright ship code label (DDG / FFG / CRG)
          ctx.fillStyle = pCol;
          ctx.font = MFD_FONTS.b14;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(sh.code, 11, 0);
          ctx.restore();

          ctx.restore();
        }
      }

      // Plot active missiles in flight (orange Harpoon darts, cyan A/A darts, red enemy/SAM diamonds)
      for (let i = 0; i < combat.missiles.length; i++) {
        const m = combat.missiles[i];
        if (!m.active) continue;
        const mx = ((m.x - aircraftPos.x) / 1852) * pxPerNm;
        const my = ((m.z - aircraftPos.z) / 1852) * pxPerNm;
        if (Math.hypot(mx, my) > outerR - 4) continue;

        ctx.save();
        ctx.translate(mx, my);
        if (m.friendly) {
          const mAng = Math.atan2(m.vx, -m.vz);
          ctx.rotate(mAng);
          ctx.strokeStyle = m.isHarpoon ? '#ff9e2c' : '#47f0ff';
          ctx.lineWidth = m.isHarpoon ? 2.6 : 2.2;
          ctx.beginPath();
          ctx.moveTo(0, -6);
          ctx.lineTo(0, 6);
          ctx.stroke();
        } else {
          ctx.fillStyle = '#ff3b3b';
          ctx.beginPath();
          ctx.moveTo(0, -6);
          ctx.lineTo(6, 0);
          ctx.lineTo(0, 6);
          ctx.lineTo(-6, 0);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // Plot friendly Allied Strike Group contacts (cyan-blue square ALLY DDG & diamond VIPER 2)
    if (allies) {
      for (let i = 0; i < allies.contacts.length; i++) {
        const ac = allies.contacts[i];
        if (!ac.active) continue;
        const axNm = (ac.x - aircraftPos.x) / 1852;
        const ayNm = (ac.z - aircraftPos.z) / 1852;
        const rx = axNm * pxPerNm;
        const ry = ayNm * pxPerNm;
        const rLen = Math.hypot(rx, ry);
        const clampA = rLen > outerR - 14;
        const px = clampA ? (rx / rLen) * (outerR - 14) : rx;
        const py = clampA ? (ry / rLen) * (outerR - 14) : ry;

        ctx.save();
        ctx.translate(px, py);

        // Heading vector stub
        ctx.save();
        ctx.rotate(THREE.MathUtils.degToRad(ac.headingDeg));
        ctx.strokeStyle = '#38e8ff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, -5);
        ctx.lineTo(0, -13);
        ctx.stroke();
        ctx.restore();

        ctx.rotate(hdgRad);
        ctx.strokeStyle = '#38e8ff';
        ctx.fillStyle = 'rgba(56, 232, 255, 0.28)';
        ctx.lineWidth = 2.0;
        if (ac.kind === 'SHIP') {
          ctx.fillRect(-5, -5, 10, 10);
          ctx.strokeRect(-5, -5, 10, 10);
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -7);
          ctx.lineTo(7, 0);
          ctx.lineTo(0, 7);
          ctx.lineTo(-7, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.fillStyle = '#47f0ff';
        ctx.font = MFD_FONTS.b14;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(ac.label, 10, 0);
        ctx.restore();
      }
    }

    ctx.restore();

    // Fixed ownship miniature F/A-18 chevron in radar center (always pointing up)
    ctx.strokeStyle = '#2bff6e';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 13);
    ctx.lineTo(cx, cy + 12);
    ctx.moveTo(cx - 13, cy + 1);
    ctx.lineTo(cx + 13, cy + 1);
    ctx.moveTo(cx - 6, cy + 10);
    ctx.lineTo(cx + 6, cy + 10);
    ctx.stroke();

    // Top lubber triangle
    ctx.fillStyle = '#2bff6e';
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerR + 2);
    ctx.lineTo(cx - 6, cy - outerR - 8);
    ctx.lineTo(cx + 6, cy - outerR - 8);
    ctx.closePath();
    ctx.fill();

    // Bottom corner readouts
    ctx.textBaseline = 'bottom';
    ctx.font = MFD_FONTS.b18;
    ctx.fillStyle = '#38e8ff';
    ctx.textAlign = 'left';
    ctx.fillText(`DIST ${distNm.toFixed(2)} NM`, 24, H - 42);
    ctx.fillStyle = '#2bff6e';
    ctx.fillText(`BRG  ${String(Math.round(flight.carrierBearingDeg) % 360).padStart(3, '0')}°`, 24, H - 18);

    ctx.textAlign = 'right';
    if (combat && !(flight.gearDown || flight.hookDown)) {
      const wLabel =
        combat.weaponMode === 'GUN'
          ? `GUN ${combat.infiniteAmmo ? '∞' : combat.gunAmmo}`
          : combat.weaponMode === 'AIM-9X'
            ? `9X ${combat.infiniteAmmo ? '∞' : combat.aim9xAmmo}`
            : combat.weaponMode === 'AIM-120'
              ? `120 ${combat.infiniteAmmo ? '∞' : combat.aim120Ammo}`
              : combat.weaponMode === 'HARPOON'
                ? `HARP ${combat.harpoonAmmo}`
                : combat.weaponMode === 'MK-83'
                  ? `MK83 ${combat.mk83Ammo}`
                  : `ZUNI ${combat.infiniteAmmo ? '∞' : combat.zuniAmmo}`;
      ctx.fillStyle =
        combat.weaponMode === 'AIM-9X'
          ? '#d9ff4d'
          : combat.weaponMode === 'AIM-120'
            ? '#38e8ff'
            : combat.weaponMode === 'HARPOON'
              ? '#ff9e2c'
              : combat.weaponMode === 'MK-83'
                ? '#ffd166'
                : combat.weaponMode === 'ZUNI'
                  ? '#39ff7a'
                  : '#2bff6e';
      ctx.fillText(wLabel, W - 24, H - 42);
      ctx.fillStyle = '#47f0ff';
      const scoreText =
        combat.fleetEnabled || combat.shipsSunkCount > 0
          ? `SPL ${combat.splashCount} SHP ${combat.shipsSunkCount}`
          : `SPLASH ${combat.splashCount}`;
      ctx.fillText(scoreText, W - 24, H - 18);
    } else {
      ctx.fillStyle = '#ffd040';
      ctx.fillText('DECK 351°', W - 24, H - 42);
      ctx.fillStyle = '#2bff6e';
      ctx.fillText('BRC  000°', W - 24, H - 18);
    }
  }
}
