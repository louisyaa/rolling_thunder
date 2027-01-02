import * as THREE from 'three';
import type { HudGlassScreenRect } from '../flight/Cockpit';
import {
  SettingsManager,
  type GEffectsLevel,
  type UnitSystem,
} from '../settings/SettingsManager';
import type {
  AlliedHudSnapshot,
  CameraMode,
  CombatHudSnapshot,
  EnemyMissileKind,
  FlightStateSnapshot,
  TgpHudState,
  WeatherPreset,
} from '../types';

const HUD_AMBER = '#ffbe3b';
const HUD_RED = '#ff4d4d';
const HUD_CYAN = '#47f0ff';
const HUD_AIM9X = '#d9ff4d';
const HUD_AIM120 = '#38e8ff';
const HUD_HARPOON = '#ff9e2c';
const HUD_MK83 = '#ffd166';
const HUD_CCIP_OUTLINE = 'rgba(0, 0, 0, 0.85)';
const JHMCS_ARC_ANGLES = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5] as const;

// Static normalized outer-corner canopy crack segments (strictly within outer ~14% corners)
const CANOPY_CORNER_CRACKS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  // Top-left corner stress web
  [[0.0, 0.06], [0.05, 0.09], [0.09, 0.14], [0.115, 0.19]],
  [[0.05, 0.09], [0.08, 0.04], [0.11, 0.0]],
  [[0.09, 0.14], [0.135, 0.125]],
  // Top-right corner stress web
  [[1.0, 0.08], [0.94, 0.11], [0.895, 0.16], [0.87, 0.21]],
  [[0.94, 0.11], [0.915, 0.055], [0.89, 0.0]],
  [[0.895, 0.16], [0.855, 0.145]],
  // Bottom-right corner stress crack
  [[1.0, 0.88], [0.945, 0.85], [0.91, 0.805]],
  [[0.945, 0.85], [0.93, 0.915]],
  // Bottom-left subtle stress crack
  [[0.0, 0.82], [0.048, 0.79], [0.082, 0.75]],
];

interface CanopyRainDrop {
  angle: number;
  baseRadius: number;
  phase: number;
  speedMul: number;
  thickness: number;
  alphaMul: number;
}

interface HudFrameRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
  scale: number;
}

export interface FlightHudActions {
  onToggleInvertPitch: () => boolean;
  onResetCat1: () => void;
  onOpenControls?: () => void;
}

export interface FreeLookHudContext {
  offBoresightDeg: number;
  isOffBoresight: boolean;
  lookHeadingDeg: number;
  pointerLocked: boolean;
  chaseFreeLookActive: boolean;
  weather: WeatherPreset;
  lightningFlash: number;
  mouseAimActive: boolean;
  mouseAimDirWorld: THREE.Vector3;
  freeLookHeld: boolean;
}

/**
 * Authentic F/A-18E Phosphor-Green Collimated Military HUD + Aiming-Ready JHMCS Helmet Sight:
 * - Camera [1] COCKPIT: projects & clips cleanly inside the 3D angled HUD Combiner glass quad
 *   so looking sideways keeps the HUD physically locked on the glass, fades in the circular
 *   phosphor-green JHMCS reticle whenever head-look exceeds 14° off-boresight, and renders
 *   airspeed-scaled translucent outer-canopy rain droplets & streaks in STORM / N-STORM.
 * - Camera [2] CHASE: sleek tactical HUD when flying centered; unobtrusive inspection mode when
 *   orbiting 360° around the F/A-18E.
 * - Camera [3] ORBIT / [4] PRI-FLY TOWER: minimal flight telemetry strip & phase callouts.
 */
export class FlightHud {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly actions: FlightHudActions;
  private readonly settings: SettingsManager;
  private readonly unsubSettings: () => void;
  private readonly canopyDrops: CanopyRainDrop[] = [];
  private readonly fontCache = new Map<number, string>();

  // Precomputed live HUD visual/unit/keybind caches (zero per-frame allocations)
  private colBase = '#39ff7a';
  private colBaseSoft = 'rgba(57, 255, 122, 0.65)';
  private colBaseDim = 'rgba(57, 255, 122, 0.38)';
  private colBaseShadow = 'rgba(57, 255, 122, 0.52)';
  private colCcip = '#39ff7a';
  private colLock = '#f0a528';
  private colLockShadow = 'rgba(240, 165, 40, 0.62)';
  private colEnemy = '#ff4242';
  private colEnemyShadow = 'rgba(255, 66, 66, 0.55)';
  private hudOpacity = 0.92;
  private contrastOutline = true;
  private units: UnitSystem = 'MILITARY';
  private gEffects: GEffectsLevel = 'ON';

  private kFire = 'SPACE';
  private kLock = 'T';
  private kFlares = 'X';
  private kCam = 'V';
  private kAcls = 'P';
  private kThrUp = 'SHIFT';
  private kThrIdle = 'BACKSPACE';
  private kSquad = 'Y';

  private readonly controlsDock: HTMLElement;
  private readonly controlsToggleBtn: HTMLButtonElement;

  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  // Reusable frame rects (zero per-frame heap allocations)
  private readonly hudFrameCache: HudFrameRect = {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    cx: 0,
    cy: 0,
    width: 1,
    height: 1,
    scale: 1,
  };
  private readonly fallbackCalloutFrame = { top: 76, bottom: 0, cx: 0, cy: 0, scale: 1 };
  private readonly visorFrameCache = { left: 36, top: 56, right: 0, bottom: 0, cx: 0, cy: 0, scale: 0.95 };

  // Scratch vectors for 3D->2D projections
  private readonly tmpWorldPt = new THREE.Vector3();
  private readonly tmpCamLocal = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpInvCamQuat = new THREE.Quaternion();
  private readonly tmpTargetProj = {
    drawX: 0,
    drawY: 0,
    sx: 0,
    sy: 0,
    offFrame: false,
  };
  private lastVelVecX = 0;
  private lastVelVecY = 0;

  constructor(hostRoot: HTMLElement, actions: FlightHudActions, settings?: SettingsManager) {
    this.actions = actions;
    this.settings = settings ?? new SettingsManager();
    this.unsubSettings = this.settings.subscribe((s) => {
      const baseRgb = SettingsManager.hexToRgb(s.hudBaseColor);
      this.colBase = s.hudBaseColor;
      this.colBaseSoft = `rgba(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b}, 0.65)`;
      this.colBaseDim = `rgba(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b}, 0.38)`;
      this.colBaseShadow = `rgba(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b}, 0.52)`;

      this.colCcip = s.ccipColor;

      const lockRgb = SettingsManager.hexToRgb(s.lockColor);
      this.colLock = s.lockColor;
      this.colLockShadow = `rgba(${lockRgb.r}, ${lockRgb.g}, ${lockRgb.b}, 0.65)`;

      const enemyRgb = SettingsManager.hexToRgb(s.enemyColor);
      this.colEnemy = s.enemyColor;
      this.colEnemyShadow = `rgba(${enemyRgb.r}, ${enemyRgb.g}, ${enemyRgb.b}, 0.55)`;

      this.hudOpacity = s.hudOpacity;
      this.contrastOutline = s.hudContrastOutline;
      this.units = s.units;
      this.gEffects = s.gEffects;

      this.kFire = this.settings.getKeyLabel('fireWeapon');
      this.kLock = this.settings.getKeyLabel('aimLock');
      this.kFlares = this.settings.getKeyLabel('flares');
      this.kCam = this.settings.getKeyLabel('cycleCamera');
      this.kAcls = this.settings.getKeyLabel('aclsAutoland');
      this.kThrUp = this.settings.getKeyLabel('throttleUp');
      this.kThrIdle = this.settings.getKeyLabel('throttleIdle');
      this.kSquad = this.settings.getKeyLabel('squadronCommand');
    });

    // Deterministic outer-canopy rain drop seeds (zero per-frame allocations)
    for (let i = 0; i < 84; i++) {
      const s1 = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
      const r1 = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 78.233 + 1.7321) * 28461.1234;
      const r2 = s2 - Math.floor(s2);
      const s3 = Math.sin(i * 39.425 + 9.2113) * 19384.6123;
      const r3 = s3 - Math.floor(s3);
      const s4 = Math.sin(i * 63.719 + 2.8172) * 35129.8741;
      const r4 = s4 - Math.floor(s4);

      this.canopyDrops.push({
        angle: r1 * Math.PI * 2,
        baseRadius: 0.34 + Math.pow(r2, 0.72) * 0.64,
        phase: r3,
        speedMul: 0.68 + r4 * 0.72,
        thickness: 1.05 + r2 * 1.45,
        alphaMul: 0.55 + r4 * 0.45,
      });
    }

    // Dedicated full-viewport transparent 2D HUD canvas (zero pointer interference)
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'rt-flight-hud-canvas';
    this.ctx = this.canvas.getContext('2d');
    hostRoot.appendChild(this.canvas);

    // Compact bottom-right dock for unified [?] EINSTELLUNGEN modal (owned by Overlay.ts)
    this.controlsDock = document.createElement('aside');
    this.controlsDock.className = 'rt-controls-dock';

    this.controlsToggleBtn = document.createElement('button');
    this.controlsToggleBtn.type = 'button';
    this.controlsToggleBtn.className = 'rt-cam-btn rt-controls-toggle';
    this.controlsToggleBtn.textContent = '[?] EINSTELLUNGEN';
    this.controlsToggleBtn.title = 'Einstellungen & Tastenbelegung öffnen ([?])';
    this.controlsToggleBtn.addEventListener('click', () => {
      this.controlsToggleBtn.blur();
      this.actions.onOpenControls?.();
    });
    this.controlsDock.appendChild(this.controlsToggleBtn);
    hostRoot.appendChild(this.controlsDock);

    this.resize(window.innerWidth, window.innerHeight);
  }

  public resize(width: number, height: number): void {
    this.cssW = Math.max(1, Math.floor(width));
    this.cssH = Math.max(1, Math.floor(height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.floor(this.cssW * this.dpr);
    this.canvas.height = Math.floor(this.cssH * this.dpr);
  }

  public setMenuHidden(hidden: boolean): void {
    this.canvas.style.display = hidden ? 'none' : '';
    this.controlsDock.classList.toggle('is-hidden', hidden);
  }

  private getFont(weight: 600 | 700, sizePx: number): string {
    // Round to nearest 0.5px for tight cache cardinality
    const rounded = Math.round(sizePx * 2) * 0.5;
    const key = weight * 10000 + Math.round(rounded * 10);
    let cached = this.fontCache.get(key);
    if (!cached) {
      cached = `${weight} ${rounded}px "JetBrains Mono", monospace`;
      this.fontCache.set(key, cached);
    }
    return cached;
  }

  private applyHudShadow(
    ctx: CanvasRenderingContext2D,
    glowColor = this.colBaseShadow,
    blur = 5
  ): void {
    if (this.contrastOutline) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.92)';
      ctx.shadowBlur = 3;
    } else {
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = blur;
    }
  }

  public dispose(): void {
    this.unsubSettings();
    this.canvas.remove();
    this.controlsDock.remove();
  }

  /**
   * Renders the green F/A-18E HUD and off-boresight JHMCS helmet sight for the current frame.
   */
  public render(
    camera: THREE.PerspectiveCamera,
    cameraMode: CameraMode,
    flight: FlightStateSnapshot,
    aircraftPos: THREE.Vector3,
    aircraftFwd: THREE.Vector3,
    aircraftVel: THREE.Vector3,
    carrierWorldPos: THREE.Vector3,
    glassRect: HudGlassScreenRect | null,
    elapsed: number,
    launchBlockedTimer: number,
    lookCtx: FreeLookHudContext,
    combat?: CombatHudSnapshot,
    tgp?: TgpHudState,
    allies?: AlliedHudSnapshot
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    // Subtle red edge vignette on incoming missile damage
    if (combat && combat.damageFlashTimer > 0) {
      this.drawDamageVignette(ctx, combat.damageFlashTimer);
    }

    // Peripheral G-tunnel blackout vignette on sustained high-G pulls
    if (flight.gTunnelFactor > 0.01 && this.gEffects !== 'OFF') {
      this.drawGTunnelVignette(ctx, flight.gTunnelFactor);
    }

    // Unobstructed cinematic view of explosion, water column & tumbling wreckage when CRASHED
    if (flight.phase === 'CRASHED') {
      this.fallbackCalloutFrame.top = 76;
      this.fallbackCalloutFrame.bottom = this.cssH - 70;
      this.fallbackCalloutFrame.cx = this.cssW * 0.5;
      this.fallbackCalloutFrame.cy = this.cssH * 0.45;
      this.fallbackCalloutFrame.scale = 1;
      this.drawPhaseCallouts(ctx, flight, this.fallbackCalloutFrame, elapsed, launchBlockedTimer, combat, allies);
      ctx.restore();
      return;
    }

    // Dynamic HUD glow or high-contrast dark backing outline
    this.applyHudShadow(ctx, this.colBaseShadow, 5);
    ctx.strokeStyle = this.colBase;
    ctx.fillStyle = this.colBase;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (cameraMode === 'COCKPIT') {
      // 0. Translucent canopy rain droplets & fast-streaming outer-edge streaks in STORM / N-STORM
      if (lookCtx.weather === 'STORM' || lookCtx.weather === 'N-STORM') {
        this.drawCanopyRainStreaks(
          ctx,
          flight,
          glassRect,
          elapsed,
          lookCtx.weather,
          lookCtx.lightningFlash
        );
      }

      // 0b. Subtle outer-corner canopy stress cracks & scorch accents on Hit 1 (engine fire)
      if (flight.engineFire) {
        this.drawCanopyDamageAccents(ctx);
      }

      // Optical exit-pupil fade as pilot glances far off-boresight from the fixed HUD Combiner
      const combinerAlpha = THREE.MathUtils.clamp(
        1.0 - (lookCtx.offBoresightDeg - 28.0) / 22.0,
        0,
        1
      );

      let boreX = this.cssW * 0.5;
      let boreY = this.cssH * 0.5;
      this.tmpWorldPt.copy(aircraftPos).addScaledVector(aircraftFwd, 12000);
      this.tmpProj.copy(this.tmpWorldPt).project(camera);
      if (this.tmpProj.z < 1) {
        boreX = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
        boreY = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
      }

      // 1. Render fixed HUD strictly projected & clipped inside the 3D Combiner Glass quad
      if (glassRect && glassRect.valid && combinerAlpha > 0.02) {
        const frame = this.computeHudFrame('COCKPIT', glassRect);

        ctx.save();
        ctx.globalAlpha = combinerAlpha * this.hudOpacity;

        if (glassRect.quad.length === 4) {
          ctx.beginPath();
          ctx.moveTo(glassRect.quad[0][0], glassRect.quad[0][1]);
          ctx.lineTo(glassRect.quad[1][0], glassRect.quad[1][1]);
          ctx.lineTo(glassRect.quad[2][0], glassRect.quad[2][1]);
          ctx.lineTo(glassRect.quad[3][0], glassRect.quad[3][1]);
          ctx.closePath();
          ctx.clip();
        } else {
          ctx.beginPath();
          ctx.rect(frame.left, frame.top, frame.width, frame.height);
          ctx.clip();
        }

        this.drawPitchLadder(ctx, camera, flight, frame, boreX, boreY);
        this.drawWaterline(ctx, boreX, boreY, frame.scale);
        this.drawVelocityVector(ctx, camera, flight, aircraftPos, aircraftVel, frame, boreX, boreY);
        this.drawAirspeedTape(ctx, flight, frame, true);
        this.drawAltitudeTape(ctx, flight, frame, true);
        this.drawHeadingTape(ctx, flight, frame, true);
        this.drawFlightDataCluster(ctx, flight, frame, true, elapsed, combat);
        this.drawCarrierWaypoint(ctx, camera, flight, carrierWorldPos, frame);
        if (combat) {
          this.drawWeaponReticle(ctx, camera, combat, frame, boreX, boreY, false, elapsed);
          this.drawCombatTargets(ctx, camera, combat, frame, elapsed, allies);
        }
        ctx.restore();
      }

      // 1b. Unclipped Hybrid Mouse-Aim aiming ring (auto-hides in Free-Look / CLASSIC_WASD)
      if (
        lookCtx.mouseAimActive &&
        !lookCtx.freeLookHeld &&
        !lookCtx.isOffBoresight &&
        flight.phase === 'AIRBORNE' &&
        !flight.onDeck
      ) {
        this.drawMouseAimReticle(ctx, camera, aircraftPos, lookCtx, boreX, boreY);
      }

      // 2. Fade in Aiming-Ready JHMCS Helmet Sight whenever pilot looks > 14° off-boresight!
      if (lookCtx.isOffBoresight) {
        const jhmcsAlpha = THREE.MathUtils.clamp((lookCtx.offBoresightDeg - 14.0) / 8.0, 0, 1);
        this.drawJhmcsHelmetSight(
          ctx,
          camera,
          flight,
          carrierWorldPos,
          lookCtx,
          jhmcsAlpha,
          elapsed,
          combat,
          allies
        );
      }

      // 3. Top-center phase & combat callouts (unclipped)
      let calloutFrame: { top: number; bottom: number; cx: number; cy: number; scale: number };
      if (glassRect && glassRect.valid && !lookCtx.isOffBoresight) {
        calloutFrame = this.computeHudFrame('COCKPIT', glassRect);
      } else {
        this.fallbackCalloutFrame.top = 76;
        this.fallbackCalloutFrame.bottom = this.cssH - 70;
        this.fallbackCalloutFrame.cx = this.cssW * 0.5;
        this.fallbackCalloutFrame.cy = this.cssH * 0.48;
        this.fallbackCalloutFrame.scale = 1;
        calloutFrame = this.fallbackCalloutFrame;
      }
      this.drawPhaseCallouts(ctx, flight, calloutFrame, elapsed, launchBlockedTimer, combat, allies);
      if (combat && combat.lockFeedbackTimer > 0 && combat.lockFeedbackText) {
        this.drawLockFeedbackCue(ctx, combat, this.cssW * 0.5, this.cssH * 0.5 + 118);
      }

      if (lookCtx.pointerLocked) {
        this.drawFreeLookPill(ctx, 'HEAD-LOOK LOCKED · [F2] / [ESC] UNLOCK · [0] CENTER');
      }
      if (combat) {
        this.drawWeaponModeBadge(ctx, combat, flight, allies);
      }
    } else if (cameraMode === 'CHASE') {
      if (lookCtx.chaseFreeLookActive) {
        this.drawExternalViewStrip(ctx, flight, elapsed, launchBlockedTimer, combat, allies);
        this.drawFreeLookPill(
          ctx,
          lookCtx.pointerLocked
            ? 'CHASE FREE-LOOK LOCKED · [F2] / [ESC] UNLOCK · [0] CENTER'
            : '360° FREE-LOOK · DBL-CLICK / MMB / [0] CENTER'
        );
      } else {
        const frame = this.computeHudFrame('CHASE', null);
        let boreX = frame.cx;
        let boreY = frame.cy;
        this.tmpWorldPt.copy(aircraftPos).addScaledVector(aircraftFwd, 12000);
        this.tmpProj.copy(this.tmpWorldPt).project(camera);
        if (this.tmpProj.z < 1) {
          const px = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
          const py = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
          boreX = THREE.MathUtils.clamp(px, frame.left + 20, frame.right - 20);
          boreY = THREE.MathUtils.clamp(py, frame.top + 20, frame.bottom - 20);
        }

        ctx.save();
        ctx.globalAlpha = this.hudOpacity;
        ctx.beginPath();
        ctx.rect(frame.left, frame.top, frame.width, frame.height);
        ctx.clip();

        this.drawPitchLadder(ctx, camera, flight, frame, boreX, boreY);
        this.drawWaterline(ctx, boreX, boreY, frame.scale);
        this.drawVelocityVector(ctx, camera, flight, aircraftPos, aircraftVel, frame, boreX, boreY);
        this.drawAirspeedTape(ctx, flight, frame, false);
        this.drawAltitudeTape(ctx, flight, frame, false);
        this.drawHeadingTape(ctx, flight, frame, false);
        this.drawFlightDataCluster(ctx, flight, frame, false, elapsed, combat);
        this.drawCarrierWaypoint(ctx, camera, flight, carrierWorldPos, frame);
        if (combat) {
          this.drawWeaponReticle(ctx, camera, combat, frame, boreX, boreY, false, elapsed);
          this.drawCombatTargets(ctx, camera, combat, frame, elapsed, allies);
        }
        ctx.restore();

        if (
          lookCtx.mouseAimActive &&
          !lookCtx.freeLookHeld &&
          flight.phase === 'AIRBORNE' &&
          !flight.onDeck
        ) {
          this.drawMouseAimReticle(ctx, camera, aircraftPos, lookCtx, boreX, boreY);
        }

        this.drawPhaseCallouts(ctx, flight, frame, elapsed, launchBlockedTimer, combat, allies);
        if (combat && combat.lockFeedbackTimer > 0 && combat.lockFeedbackText) {
          this.drawLockFeedbackCue(ctx, combat, boreX, boreY + 118);
        }
        if (combat) {
          this.drawWeaponModeBadge(ctx, combat, flight, allies);
        }
        if (lookCtx.pointerLocked) {
          this.drawFreeLookPill(ctx, 'CHASE FREE-LOOK LOCKED · [F2] / [ESC] UNLOCK · [0] CENTER');
        }
      }
    } else if (cameraMode === 'TGP' && tgp) {
      this.drawTgpFlirHud(ctx, camera, flight, elapsed, launchBlockedTimer, tgp, combat, allies);
    } else {
      this.drawExternalViewStrip(ctx, flight, elapsed, launchBlockedTimer, combat, allies);
    }

    ctx.restore();
  }

  /**
   * Renders subtle translucent rain droplets & fast-streaming water streaks around the
   * outer edges of the F/A-18E canopy in [1] COCKPIT during STORM and N-STORM,
   * masking cleanly outside the central HUD combiner glass and scaling streak length/speed with airspeed.
   */
  private drawCanopyRainStreaks(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot,
    glassRect: HudGlassScreenRect | null,
    elapsed: number,
    weather: WeatherPreset,
    lightningFlash: number
  ): void {
    const w = this.cssW;
    const h = this.cssH;
    const cx = w * 0.5;
    const cy = h * 0.44;
    const halfW = w * 0.52;
    const halfH = h * 0.56;

    // Exclude the central HUD Combiner glass area so forward vision & green HUD stay crystal clear
    const clearCx = glassRect && glassRect.valid ? glassRect.cx : cx;
    const clearCy = glassRect && glassRect.valid ? glassRect.cy : h * 0.46;
    const clearRx =
      glassRect && glassRect.valid ? Math.max(glassRect.width * 0.62, w * 0.2) : w * 0.24;
    const clearRy =
      glassRect && glassRect.valid ? Math.max(glassRect.height * 0.62, h * 0.24) : h * 0.26;

    const speedNorm = THREE.MathUtils.clamp(flight.airspeedKts / 340, 0, 1.5);
    const flowRate = 0.22 + speedNorm * 1.65;
    const isNightStorm = weather === 'N-STORM';
    const flashBoost = Math.min(1.0, lightningFlash * 0.85);

    const rCol = Math.round(THREE.MathUtils.lerp(isNightStorm ? 128 : 196, 232, flashBoost));
    const gCol = Math.round(THREE.MathUtils.lerp(isNightStorm ? 168 : 224, 246, flashBoost));
    const bCol = Math.round(THREE.MathUtils.lerp(isNightStorm ? 214 : 248, 255, flashBoost));
    const baseOpacity = (isNightStorm ? 0.26 : 0.34) + flashBoost * 0.26;

    ctx.save();
    ctx.shadowBlur = 0;
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgb(${rCol}, ${gCol}, ${bCol})`;
    ctx.fillStyle = `rgb(${Math.min(255, rCol + 22)}, ${Math.min(255, gCol + 16)}, 255)`;

    for (let i = 0; i < this.canopyDrops.length; i++) {
      const d = this.canopyDrops[i];
      const prog = (d.phase + elapsed * flowRate * d.speedMul) % 1.0;

      // Radial streaming from mid-canopy arch outward toward side/rear canopy edges
      const rad = d.baseRadius * 0.68 + prog * 0.64;
      const cosA = Math.cos(d.angle);
      const sinA = Math.sin(d.angle);

      // Slow gravity drip downward when parked/slow, whipping cleanly aft/outward at flight speed
      const gravityDrop = (1.0 - Math.min(1, speedNorm * 1.4)) * prog * 0.18;
      const x = cx + cosA * rad * halfW;
      const y = cy + (sinA * rad + gravityDrop) * halfH;

      // Skip droplets below the glare shield / instrument console
      if (y > h * 0.86 || x < -30 || x > w + 30 || y < -30) continue;

      // Smooth fade mask outside the central HUD combiner glass
      const normDx = (x - clearCx) / clearRx;
      const normDy = (y - clearCy) / clearRy;
      const ellipDist = Math.hypot(normDx, normDy);
      if (ellipDist < 1.02) continue;
      const centerMask = THREE.MathUtils.clamp((ellipDist - 1.02) / 0.38, 0, 1);

      // Smooth fade in & out over droplet lifetime
      const lifeAlpha = Math.sin(prog * Math.PI);
      const alpha = baseOpacity * d.alphaMul * centerMask * lifeAlpha;
      if (alpha < 0.015) continue;

      // Streak direction blends downward gravity trickling (0 KTS) into high-speed radial slipstream
      const dirX = cosA * (0.35 + speedNorm * 1.25);
      const dirY = sinA * (0.35 + speedNorm * 1.25) + (1.0 - Math.min(1, speedNorm * 1.5)) * 0.95;
      const dirLen = Math.hypot(dirX, dirY) || 1;
      const ux = dirX / dirLen;
      const uy = dirY / dirLen;
      const streakLen = (6.5 + speedNorm * 44.0) * d.speedMul;

      ctx.globalAlpha = Math.min(1, alpha);
      ctx.lineWidth = d.thickness * (1.0 - Math.min(0.32, speedNorm * 0.22));
      ctx.beginPath();
      ctx.moveTo(x - ux * streakLen, y - uy * streakLen);
      ctx.lineTo(x, y);
      ctx.stroke();

      // Tiny glossy water bead highlight at leading tip of each streak
      ctx.globalAlpha = Math.min(1, alpha * 1.15);
      ctx.beginPath();
      ctx.arc(x, y, d.thickness * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Renders the off-boresight F/A-18E JHMCS (Joint Helmet-Mounted Cueing System) reticle
   * in screen center whenever the pilot turns their head > 14° off-boresight in Cockpit [1].
   */
  private drawJhmcsHelmetSight(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    flight: FlightStateSnapshot,
    carrierWorldPos: THREE.Vector3,
    lookCtx: FreeLookHudContext,
    alpha: number,
    elapsed: number,
    combat?: CombatHudSnapshot,
    allies?: AlliedHudSnapshot
  ): void {
    const cx = this.cssW * 0.5;
    const cy = this.cssH * 0.5;
    const radius = Math.min(this.cssW, this.cssH) * 0.115;
    const r = THREE.MathUtils.clamp(radius, 52, 84);
    const hasLock = Boolean(combat && (combat.irSeekerLocked || combat.lockedBanditId !== null));
    const ringCol = hasLock ? this.colLock : this.colBase;
    const ringShadow = hasLock ? this.colLockShadow : this.colBaseShadow;

    ctx.save();
    ctx.globalAlpha = alpha * this.hudOpacity;
    ctx.strokeStyle = ringCol;
    ctx.fillStyle = ringCol;
    this.applyHudShadow(ctx, ringShadow, 7);

    // Outer segmented JHMCS circular aiming ring
    ctx.lineWidth = 1.65;
    for (let i = 0; i < JHMCS_ARC_ANGLES.length; i++) {
      const baseAng = JHMCS_ARC_ANGLES[i];
      ctx.beginPath();
      ctx.arc(cx, cy, r, baseAng + 0.16, baseAng + Math.PI * 0.5 - 0.16);
      ctx.stroke();
    }

    // Precision cardinal crosshair ticks & center aiming pipper (AIM-9X / gun ready)
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - r - 9, cy);
    ctx.lineTo(cx - r + 7, cy);
    ctx.moveTo(cx + r - 7, cy);
    ctx.lineTo(cx + r + 9, cy);
    ctx.moveTo(cx, cy - r - 9);
    ctx.lineTo(cx, cy - r + 7);
    ctx.moveTo(cx, cy + r - 7);
    ctx.lineTo(cx, cy + r + 9);
    ctx.stroke();

    // Inner center aiming dot
    ctx.beginPath();
    ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
    ctx.fill();

    // Top Helmet Look Heading Box
    const hdgStr = String(Math.round(lookCtx.lookHeadingDeg) % 360).padStart(3, '0');
    ctx.fillStyle = 'rgba(4, 16, 8, 0.65)';
    ctx.fillRect(cx - 24, cy - r - 32, 48, 20);
    ctx.strokeStyle = this.colBase;
    ctx.strokeRect(cx - 24, cy - r - 32, 48, 20);
    ctx.fillStyle = this.colBase;
    ctx.font = this.getFont(700, 12);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(hdgStr, cx, cy - r - 22);

    // Subtle JHMCS & off-boresight readout beneath reticle
    ctx.font = this.getFont(700, 10);
    ctx.fillStyle = this.colBaseSoft;
    ctx.fillText(`JHMCS · ${Math.round(lookCtx.offBoresightDeg)}° OFF`, cx, cy + r + 20);

    if (combat) {
      const inf = combat.infiniteAmmo;
      const wTag =
        combat.weaponMode === 'GUN'
          ? `GUN ${inf ? '∞' : combat.gunAmmo}`
          : combat.weaponMode === 'AIM-9X'
            ? `9X IR ${inf ? '∞' : combat.aim9xAmmo}`
            : combat.weaponMode === 'AIM-120'
              ? `120 BVR ${inf ? '∞' : combat.aim120Ammo}`
              : combat.weaponMode === 'HARPOON'
                ? `HARP ${inf ? '∞' : combat.harpoonAmmo}`
                : combat.weaponMode === 'MK-83'
                  ? `MK83 ${inf ? '∞' : combat.mk83Ammo}`
                  : `ZUNI ${inf ? '∞' : combat.zuniAmmo}`;
      const isEmpty =
        (combat.weaponMode === 'GUN' && !inf && combat.gunAmmo === 0) ||
        (combat.weaponMode === 'AIM-9X' && !inf && combat.aim9xAmmo === 0) ||
        (combat.weaponMode === 'AIM-120' && !inf && combat.aim120Ammo === 0) ||
        (combat.weaponMode === 'HARPOON' && !inf && combat.harpoonAmmo === 0) ||
        (combat.weaponMode === 'MK-83' && !inf && combat.mk83Ammo === 0) ||
        (combat.weaponMode === 'ZUNI' && !inf && combat.zuniAmmo === 0);
      ctx.fillStyle = isEmpty ? HUD_RED : this.getWeaponAccentColor(combat.weaponMode);
      const shipTag =
        combat.fleetEnabled || combat.shipsSunkCount > 0 ? `  ·  SHP ${combat.shipsSunkCount}` : '';
      ctx.fillText(
        `${wTag}  ·  FLR ${inf ? '∞' : combat.flares}  ·  SPL ${combat.splashCount}${shipTag}`,
        cx,
        cy + r + 36
      );
    }

    const isMetric = this.units === 'METRIC';
    // Left boxed Airspeed (KTS / KM/H)
    const spdVal = isMetric ? Math.round(flight.airspeedKts * 1.852) : Math.round(flight.airspeedKts);
    const spdUnit = isMetric ? 'KM/H' : 'KTS';
    ctx.fillStyle = 'rgba(4, 16, 8, 0.62)';
    ctx.fillRect(cx - r - 64, cy - 11, 46, 22);
    ctx.strokeStyle = flight.stallWarning ? HUD_RED : this.colBase;
    ctx.strokeRect(cx - r - 64, cy - 11, 46, 22);
    ctx.fillStyle = flight.stallWarning ? HUD_RED : this.colBase;
    ctx.font = this.getFont(700, 12);
    ctx.textAlign = 'right';
    ctx.fillText(String(spdVal), cx - r - 23, cy + 0.5);
    ctx.font = this.getFont(600, 9);
    ctx.fillStyle = this.colBaseSoft;
    ctx.fillText(spdUnit, cx - r - 23, cy - 18);

    // Right boxed Altitude (ALT FT / ALT M)
    const altVal = isMetric ? Math.round(flight.altitudeFt * 0.3048) : Math.round(flight.altitudeFt);
    const altUnit = isMetric ? 'ALT M' : 'ALT';
    ctx.fillStyle = 'rgba(4, 16, 8, 0.62)';
    ctx.fillRect(cx + r + 18, cy - 11, 52, 22);
    ctx.strokeStyle = this.colBase;
    ctx.strokeRect(cx + r + 18, cy - 11, 52, 22);
    ctx.fillStyle = this.colBase;
    ctx.font = this.getFont(700, 12);
    ctx.textAlign = 'left';
    ctx.fillText(String(altVal), cx + r + 23, cy + 0.5);
    ctx.font = this.getFont(600, 9);
    ctx.fillStyle = this.colBaseSoft;
    ctx.fillText(altUnit, cx + r + 23, cy - 18);

    // CVN-76 TACAN Waypoint Diamond & Combat Targets in JHMCS visor
    const visorFrame = this.visorFrameCache;
    visorFrame.left = 36;
    visorFrame.top = 56;
    visorFrame.right = this.cssW - 36;
    visorFrame.bottom = this.cssH - 56;
    visorFrame.cx = cx;
    visorFrame.cy = cy;
    visorFrame.scale = 0.95;
    this.drawCarrierWaypoint(ctx, camera, flight, carrierWorldPos, visorFrame);
    if (combat) {
      this.drawWeaponReticle(ctx, camera, combat, visorFrame, cx, cy, true, elapsed);
      this.drawCombatTargets(ctx, camera, combat, visorFrame, elapsed, allies);
    }

    ctx.restore();
  }

  private drawFreeLookPill(ctx: CanvasRenderingContext2D, text: string): void {
    ctx.save();
    ctx.font = this.getFont(700, 10.5);
    const w = ctx.measureText(text).width + 20;
    const x = this.cssW * 0.5 - w * 0.5;
    const y = this.cssH - 36;
    ctx.shadowBlur = 4;
    ctx.fillStyle = 'rgba(5, 16, 11, 0.78)';
    ctx.fillRect(x, y, w, 22);
    ctx.strokeStyle = this.colBaseSoft;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, 22);
    ctx.fillStyle = this.colBase;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.cssW * 0.5, y + 11);
    ctx.restore();
  }

  private getWeaponAccentColor(mode: CombatHudSnapshot['weaponMode']): string {
    if (mode === 'AIM-9X') return this.colLock;
    if (mode === 'AIM-120') return this.colLock;
    if (mode === 'HARPOON') return HUD_HARPOON;
    if (mode === 'MK-83') return this.colCcip;
    if (mode === 'ZUNI') return this.colCcip;
    return this.colBase;
  }

  /**
   * Authentic AN/AAQ-28 LITENING II/III FLIR Targeting Pod symbology overlay.
   * Drawn cleanly on the 2D HUD canvas (untouched by the WebGL canvas FLIR filter!).
   */
  private drawTgpFlirHud(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    flight: FlightStateSnapshot,
    elapsed: number,
    launchBlockedTimer: number,
    tgp: TgpHudState,
    combat?: CombatHudSnapshot,
    allies?: AlliedHudSnapshot
  ): void {
    const w = this.cssW;
    const h = this.cssH;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const fg = '#f1f5f9';
    const fgSoft = 'rgba(241, 245, 249, 0.72)';
    const bgHalo = 'rgba(4, 8, 12, 0.88)';
    const panelBg = 'rgba(6, 10, 16, 0.68)';

    ctx.save();
    ctx.shadowColor = bgHalo;
    ctx.shadowBlur = 4;
    ctx.strokeStyle = fg;
    ctx.fillStyle = fg;
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';

    // 1. Subtle outer optical sensor frame corner brackets
    const padX = Math.max(24, w * 0.045);
    const padY = Math.max(58, h * 0.09);
    const brk = 28;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(padX, padY + brk);
    ctx.lineTo(padX, padY);
    ctx.lineTo(padX + brk, padY);
    ctx.moveTo(w - padX - brk, padY);
    ctx.lineTo(w - padX, padY);
    ctx.lineTo(w - padX, padY + brk);
    ctx.moveTo(padX, h - padY - brk);
    ctx.lineTo(padX, h - padY);
    ctx.lineTo(padX + brk, h - padY);
    ctx.moveTo(w - padX - brk, h - padY);
    ctx.lineTo(w - padX, h - padY);
    ctx.lineTo(w - padX, h - padY - brk);
    ctx.stroke();

    // 2. Top pod gimbal heading tape & EL angle
    const tapeY = padY + 26;
    const tapeHalfW = Math.min(180, w * 0.22);
    const podHdg = tgp.podHeadingDeg;
    const pxPerDeg = 3.2;

    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - tapeHalfW, tapeY - 22, tapeHalfW * 2, 26);
    ctx.clip();
    ctx.strokeStyle = fgSoft;
    ctx.lineWidth = 1.1;
    ctx.font = this.getFont(600, 9.5);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const startDeg = Math.floor((podHdg - 45) / 5) * 5;
    const endDeg = Math.ceil((podHdg + 45) / 5) * 5;
    for (let d = startDeg; d <= endDeg; d += 5) {
      const x = cx + (d - podHdg) * pxPerDeg;
      const major = d % 10 === 0;
      const tickH = major ? 7 : 4;
      ctx.beginPath();
      ctx.moveTo(x, tapeY);
      ctx.lineTo(x, tapeY - tickH);
      ctx.stroke();
      if (major) {
        const norm = ((d % 360) + 360) % 360;
        const lbl = norm === 0 ? 'N' : norm === 90 ? 'E' : norm === 180 ? 'S' : norm === 270 ? 'W' : String(norm / 10).padStart(2, '0');
        ctx.fillText(lbl, x, tapeY - tickH - 2);
      }
    }
    ctx.restore();

    ctx.strokeStyle = fgSoft;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(cx - tapeHalfW, tapeY);
    ctx.lineTo(cx + tapeHalfW, tapeY);
    ctx.stroke();

    // Boxed pod heading readout
    ctx.fillStyle = panelBg;
    ctx.fillRect(cx - 24, tapeY - 22, 48, 19);
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(cx - 24, tapeY - 22, 48, 19);
    ctx.fillStyle = fg;
    ctx.font = this.getFont(700, 11);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(podHdg) % 360).padStart(3, '0'), cx, tapeY - 12);

    ctx.font = this.getFont(600, 10);
    ctx.fillStyle = fgSoft;
    ctx.fillText(`EL ${tgp.podElevDeg.toFixed(1)}°`, cx, tapeY + 11);

    // 3. Center LITENING reticle & tracking gate (tight POINT TRACK vs FREE SLEW acquisition ring)
    const isPointTrack = tgp.trackMode === 'POINT';
    const gateHalf = isPointTrack ? 22 : tgp.trackMode === 'AREA' ? 42 : 34;
    const armLen = Math.min(180, w * 0.16, h * 0.24);
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(cx - gateHalf - armLen, cy);
    ctx.lineTo(cx - gateHalf - 10, cy);
    ctx.moveTo(cx + gateHalf + 10, cy);
    ctx.lineTo(cx + gateHalf + armLen, cy);
    ctx.moveTo(cx, cy - gateHalf - armLen * 0.65);
    ctx.lineTo(cx, cy - gateHalf - 10);
    ctx.moveTo(cx, cy + gateHalf + 10);
    ctx.lineTo(cx, cy + gateHalf + armLen * 0.65);
    ctx.stroke();

    // Fine center dot
    ctx.beginPath();
    ctx.arc(cx, cy, 1.8, 0, Math.PI * 2);
    ctx.fill();

    if (isPointTrack) {
      const cLen = 9;
      ctx.strokeStyle = this.colLock;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(cx - gateHalf, cy - gateHalf + cLen);
      ctx.lineTo(cx - gateHalf, cy - gateHalf);
      ctx.lineTo(cx - gateHalf + cLen, cy - gateHalf);
      ctx.moveTo(cx + gateHalf - cLen, cy - gateHalf);
      ctx.lineTo(cx + gateHalf, cy - gateHalf);
      ctx.lineTo(cx + gateHalf, cy - gateHalf + cLen);
      ctx.moveTo(cx - gateHalf, cy + gateHalf - cLen);
      ctx.lineTo(cx - gateHalf, cy + gateHalf);
      ctx.lineTo(cx - gateHalf + cLen, cy + gateHalf);
      ctx.moveTo(cx + gateHalf - cLen, cy + gateHalf);
      ctx.lineTo(cx + gateHalf, cy + gateHalf);
      ctx.lineTo(cx + gateHalf, cy + gateHalf - cLen);
      ctx.stroke();
    } else {
      // Exact 11% viewport height acquisition ring matching [T] TGP Aim-to-Lock
      const acqR = h * 0.11;
      ctx.save();
      ctx.strokeStyle = 'rgba(241, 245, 249, 0.52)';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(cx, cy, acqR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (combat && combat.lockFeedbackTimer > 0 && combat.lockFeedbackText) {
      this.drawLockFeedbackCue(ctx, combat, cx, cy - (isPointTrack ? gateHalf + 26 : h * 0.11 + 22));
    }

    ctx.font = this.getFont(700, 10);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = isPointTrack ? this.colLock : fg;
    const modeTag = isPointTrack
      ? `POINT TRACK — [${this.kLock}] UNLOCK`
      : `FREE SLEW — AIM + [${this.kLock}] LOCK`;
    ctx.fillText(modeTag, cx, isPointTrack ? cy + gateHalf + 12 : cy + h * 0.11 + 10);

    // 4. Priority-colored ship markers, bandit diamonds & friendly allied markers inside TGP FOV
    this.tmpInvCamQuat.copy(camera.quaternion).invert();
    if (combat && combat.fleetEnabled) {
      for (let i = 0; i < combat.ships.length; i++) {
        const sh = combat.ships[i];
        if (!sh.active || sh.sinking) continue;
        this.tmpWorldPt.set(sh.x, sh.y, sh.z);
        this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
        if (this.tmpCamLocal.z >= -1.0) continue;
        this.tmpProj.copy(this.tmpWorldPt).project(camera);
        const sx = (this.tmpProj.x * 0.5 + 0.5) * w;
        const sy = (-this.tmpProj.y * 0.5 + 0.5) * h;
        if (sx < padX + 20 || sx > w - padX - 20 || sy < padY + 30 || sy > h - padY - 30) continue;
        if (Math.hypot(sx - cx, sy - cy) < 28 && combat.lockedShipId === sh.id) continue;

        const pCol = this.colEnemy;
        const r = 7;
        ctx.save();
        ctx.strokeStyle = pCol;
        ctx.fillStyle = pCol;
        ctx.lineWidth = 1.6;
        if (sh.shipClass === 'CV') {
          const rd = r * 1.25;
          const ri = r * 0.72;
          ctx.beginPath();
          ctx.moveTo(sx, sy - rd);
          ctx.lineTo(sx + rd, sy);
          ctx.lineTo(sx, sy + rd);
          ctx.lineTo(sx - rd, sy);
          ctx.closePath();
          ctx.stroke();
          ctx.strokeRect(sx - ri, sy - ri, ri * 2, ri * 2);
          ctx.beginPath();
          ctx.arc(sx, sy, 1.8, 0, Math.PI * 2);
          ctx.fill();
        } else if (sh.shipClass === 'DDG') {
          ctx.strokeRect(sx - r, sy - r, r * 2, r * 2);
          ctx.beginPath();
          ctx.moveTo(sx, sy - r);
          ctx.lineTo(sx + r, sy);
          ctx.lineTo(sx, sy + r);
          ctx.lineTo(sx - r, sy);
          ctx.closePath();
          ctx.stroke();
        } else if (sh.shipClass === 'FFG') {
          ctx.strokeRect(sx - r, sy - r, r * 2, r * 2);
        } else {
          ctx.strokeRect(sx - r * 1.4, sy - r * 0.75, r * 2.8, r * 1.5);
        }
        ctx.font = this.getFont(700, 9.5);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(sh.shipClass === 'CARGO' ? 'CARGO' : sh.code, sx, sy + (sh.shipClass === 'CV' ? r * 1.35 : r) + 3);
        ctx.restore();
      }
    }
    if (combat && combat.aliveBandits > 0) {
      for (let i = 0; i < combat.bandits.length; i++) {
        const b = combat.bandits[i];
        if (!b.active) continue;
        this.tmpWorldPt.set(b.x, b.y, b.z);
        this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
        if (this.tmpCamLocal.z >= -1.0) continue;
        this.tmpProj.copy(this.tmpWorldPt).project(camera);
        const sx = (this.tmpProj.x * 0.5 + 0.5) * w;
        const sy = (-this.tmpProj.y * 0.5 + 0.5) * h;
        if (sx < padX + 20 || sx > w - padX - 20 || sy < padY + 30 || sy > h - padY - 30) continue;
        if (Math.hypot(sx - cx, sy - cy) < 26 && combat.lockedBanditId === b.id) continue;

        const r = 7;
        ctx.save();
        ctx.strokeStyle = this.colEnemy;
        ctx.fillStyle = this.colEnemy;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(sx, sy - r);
        ctx.lineTo(sx + r, sy);
        ctx.lineTo(sx, sy + r);
        ctx.lineTo(sx - r, sy);
        ctx.closePath();
        ctx.stroke();
        ctx.font = this.getFont(700, 9);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('BND', sx, sy + r + 2);
        ctx.restore();
      }
    }
    if (allies) {
      for (let i = 0; i < allies.contacts.length; i++) {
        const ac = allies.contacts[i];
        if (!ac.active) continue;
        this.tmpWorldPt.set(ac.x, ac.y, ac.z);
        this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
        if (this.tmpCamLocal.z >= -1.0) continue;
        this.tmpProj.copy(this.tmpWorldPt).project(camera);
        const sx = (this.tmpProj.x * 0.5 + 0.5) * w;
        const sy = (-this.tmpProj.y * 0.5 + 0.5) * h;
        if (sx < padX + 20 || sx > w - padX - 20 || sy < padY + 30 || sy > h - padY - 30) continue;
        const r = 7;
        ctx.save();
        ctx.strokeStyle = HUD_CYAN;
        ctx.fillStyle = HUD_CYAN;
        ctx.lineWidth = 1.6;
        if (ac.kind === 'SHIP') {
          ctx.strokeRect(sx - r, sy - r, r * 2, r * 2);
        } else {
          ctx.beginPath();
          ctx.moveTo(sx, sy - r);
          ctx.lineTo(sx + r, sy);
          ctx.lineTo(sx, sy + r);
          ctx.lineTo(sx - r, sy);
          ctx.closePath();
          ctx.stroke();
        }
        ctx.font = this.getFont(700, 9);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(ac.label, sx, sy + r + 2);
        ctx.restore();
      }
    }

    // 5. Left telemetry column (Pod info, FLIR polarity, Zoom, ATTH, Flight strip)
    const lx = padX + 14;
    const ly = padY + 72;
    ctx.fillStyle = panelBg;
    ctx.fillRect(lx - 8, ly - 8, 178, 146);
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(lx - 8, ly - 8, 178, 146);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = fg;
    ctx.font = this.getFont(700, 10.5);
    ctx.fillText('AN/AAQ-28 LITENING', lx, ly);
    ctx.fillStyle = fgSoft;
    ctx.font = this.getFont(700, 11);
    ctx.fillText(`FLIR  ${tgp.flirMode}`, lx, ly + 20);
    ctx.fillStyle = fg;
    ctx.fillText(`FOV   ${tgp.zoomLabel}`, lx, ly + 38);

    ctx.fillStyle = flight.attitudeHold ? this.colBase : fgSoft;
    ctx.fillText(
      flight.attitudeHold ? 'AP    ATTH [LEVEL]' : 'AP    MAN OVERRIDE',
      lx,
      ly + 56
    );

    ctx.strokeStyle = 'rgba(241, 245, 249, 0.25)';
    ctx.beginPath();
    ctx.moveTo(lx, ly + 78);
    ctx.lineTo(lx + 160, ly + 78);
    ctx.stroke();

    const isMetric = this.units === 'METRIC';
    const spdDisp = isMetric ? Math.round(flight.airspeedKts * 1.852) : Math.round(flight.airspeedKts);
    const spdUnit = isMetric ? 'KM/H' : 'KTS';
    const altDisp = isMetric ? Math.round(flight.altitudeFt * 0.3048) : Math.round(flight.altitudeFt);
    const altUnit = isMetric ? 'M' : 'FT';
    const rngDisp = isMetric ? (tgp.targetRangeNm * 1.852).toFixed(1) : tgp.targetRangeNm.toFixed(1);
    const rngUnit = isMetric ? 'KM' : 'NM';

    ctx.fillStyle = fg;
    ctx.font = this.getFont(600, 10.5);
    ctx.fillText(`SPD   ${spdDisp} ${spdUnit}`, lx, ly + 86);
    ctx.fillText(`ALT   ${altDisp} ${altUnit}`, lx, ly + 102);
    ctx.fillText(
      `HDG   ${String(Math.round(flight.headingDeg) % 360).padStart(3, '0')}°   G ${flight.gLoad.toFixed(1)}`,
      lx,
      ly + 118
    );

    // 6. Right target telemetry & weapon readiness block
    const rw = 228;
    const rx = w - padX - rw - 6;
    const ry = padY + 72;
    ctx.fillStyle = panelBg;
    ctx.fillRect(rx - 8, ry - 8, rw, 146);
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(rx - 8, ry - 8, rw, 146);

    const prioCol =
      tgp.targetKind === 'SHIP'
        ? tgp.targetPriority === 1
          ? HUD_RED
          : tgp.targetPriority === 2
            ? HUD_HARPOON
            : HUD_MK83
        : tgp.targetKind === 'BANDIT'
          ? HUD_AIM120
          : fgSoft;

    ctx.fillStyle = prioCol;
    ctx.fillRect(rx - 8, ry - 8, 4, 146);

    if (tgp.targetKind !== 'NONE') {
      ctx.fillStyle = prioCol;
      ctx.font = this.getFont(700, 11.5);
      ctx.fillText(`CLASS:  ${tgp.targetClassLabel}`, rx + 4, ry);
      ctx.fillStyle = fg;
      ctx.font = this.getFont(700, 10.5);
      ctx.fillText(`THREAT: ${tgp.targetThreatLabel}`, rx + 4, ry + 20);
      ctx.fillText(`RNG:    ${rngDisp} ${rngUnit}`, rx + 4, ry + 38);
      ctx.fillStyle = tgp.targetCrippled ? HUD_RED : fg;
      ctx.fillText(
        `HP:     ${tgp.targetHpPct}%${tgp.targetCrippled ? ' (CRIPPLED)' : ''}`,
        rx + 4,
        ry + 56
      );
      ctx.fillStyle = fgSoft;
      ctx.fillText(`LSR     ${tgp.laserCode}`, rx + 4, ry + 74);
    } else {
      ctx.fillStyle = fgSoft;
      ctx.font = this.getFont(700, 10.5);
      ctx.fillText('NO TARGET DESIGNATED', rx + 4, ry + 14);
      ctx.font = this.getFont(600, 9.5);
      ctx.fillText(`SLEW ONTO TARGET + [${this.kLock}] LOCK`, rx + 4, ry + 36);
      ctx.fillText(`PRESS [${this.kLock}] TO UNLOCK TRACK`, rx + 4, ry + 52);
    }

    if (combat) {
      ctx.strokeStyle = 'rgba(241, 245, 249, 0.25)';
      ctx.beginPath();
      ctx.moveTo(rx + 2, ry + 96);
      ctx.lineTo(rx + rw - 16, ry + 96);
      ctx.stroke();

      const inf = combat.infiniteAmmo;
      let wText = '';
      let cue = '';
      if (combat.weaponMode === 'HARPOON') {
        wText = `HARPOON ${inf ? '∞' : combat.harpoonAmmo}`;
        cue = !inf && combat.harpoonAmmo === 0 ? 'EMPTY' : combat.shipShootCue ? 'SHOOT' : 'NO LOCK';
      } else if (combat.weaponMode === 'AIM-120') {
        wText = `AIM-120 ${inf ? '∞' : combat.aim120Ammo}`;
        cue = !inf && combat.aim120Ammo === 0 ? 'EMPTY' : combat.shootCue ? 'SHOOT' : 'SEARCH';
      } else if (combat.weaponMode === 'AIM-9X') {
        wText = `AIM-9X ${inf ? '∞' : combat.aim9xAmmo}`;
        cue = !inf && combat.aim9xAmmo === 0 ? 'EMPTY' : combat.shootCue ? 'SHOOT' : 'SLAVED';
      } else if (combat.weaponMode === 'MK-83') {
        wText = `MK-83 ${inf ? '∞' : combat.mk83Ammo}`;
        cue = !inf && combat.mk83Ammo === 0 ? 'EMPTY' : 'CCIP';
      } else if (combat.weaponMode === 'ZUNI') {
        wText = `ZUNI ${inf ? '∞' : combat.zuniAmmo}`;
        cue = !inf && combat.zuniAmmo === 0 ? 'EMPTY' : 'ROCKET CCIP';
      } else {
        wText = `GUN ${inf ? '∞' : combat.gunAmmo}`;
        cue = combat.shootCue ? 'IN RNG' : 'STBY';
      }
      ctx.fillStyle = this.getWeaponAccentColor(combat.weaponMode);
      ctx.font = this.getFont(700, 11);
      ctx.fillText(`${wText} — ${cue}`, rx + 4, ry + 106);
      ctx.fillStyle = fgSoft;
      ctx.font = this.getFont(600, 9.5);
      ctx.fillText(
        `FLR ${inf ? '∞' : combat.flares}  ·  SPL ${combat.splashCount}  ·  SHP ${combat.shipsSunkCount}`,
        rx + 4,
        ry + 123
      );
    }

    // 7. Compact bottom key hints bar (clears bottom camera dock)
    const hintText = `[Z] Zoom  ·  [I] WHOT/BHOT  ·  [${this.kLock}] Aim Lock/Unlock  ·  [${this.kCam}] Cycle View  ·  [${this.kFire}] Fire`;
    ctx.font = this.getFont(700, 10.5);
    const hw = ctx.measureText(hintText).width + 24;
    const hy = h - 76;
    ctx.fillStyle = 'rgba(6, 10, 16, 0.8)';
    ctx.fillRect(cx - hw * 0.5, hy, hw, 24);
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(cx - hw * 0.5, hy, hw, 24);
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(hintText, cx, hy + 12);

    ctx.restore();

    // 8. Always render MISSILE WARNING / SAM coaching / radio callouts unclipped in TGP!
    this.fallbackCalloutFrame.top = 74;
    this.fallbackCalloutFrame.bottom = h - 96;
    this.fallbackCalloutFrame.cx = cx;
    this.fallbackCalloutFrame.cy = cy;
    this.fallbackCalloutFrame.scale = 1;
    this.drawPhaseCallouts(ctx, flight, this.fallbackCalloutFrame, elapsed, launchBlockedTimer, combat, allies);
  }

  private drawCanopyDamageAccents(ctx: CanvasRenderingContext2D): void {
    const w = this.cssW;
    const h = this.cssH;
    const outerR = Math.hypot(w * 0.5, h * 0.5);

    ctx.save();
    ctx.shadowBlur = 0;

    // Subtle dark-amber scorch vignette strictly around outer viewport corners
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, outerR * 0.68, w * 0.5, h * 0.5, outerR);
    grad.addColorStop(0, 'rgba(20, 10, 4, 0)');
    grad.addColorStop(0.7, 'rgba(42, 16, 6, 0.14)');
    grad.addColorStop(1, 'rgba(28, 8, 4, 0.42)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Thin translucent glass stress cracks strictly in the outer 14% corners
    ctx.strokeStyle = 'rgba(220, 240, 255, 0.34)';
    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < CANOPY_CORNER_CRACKS.length; i++) {
      const poly = CANOPY_CORNER_CRACKS[i];
      ctx.beginPath();
      ctx.moveTo(poly[0][0] * w, poly[0][1] * h);
      for (let j = 1; j < poly.length; j++) {
        ctx.lineTo(poly[j][0] * w, poly[j][1] * h);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Unmistakable bottom-left HUD weapon mode badge showing active weapon class,
   * guidance type, max range, infinite/finite ammo count, airframe HP, flares & splash score.
   */
  private drawWeaponSilhouette(
    ctx: CanvasRenderingContext2D,
    mode: CombatHudSnapshot['weaponMode'],
    x: number,
    y: number,
    color: string
  ): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    if (mode === 'GUN') {
      ctx.globalAlpha = 0.65;
      ctx.fillRect(0, -3.5, 13, 7);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.moveTo(13, -2.5);
      ctx.lineTo(34, -2.5);
      ctx.moveTo(13, 0);
      ctx.lineTo(34, 0);
      ctx.moveTo(13, 2.5);
      ctx.lineTo(34, 2.5);
      ctx.stroke();
      ctx.fillRect(25, -3.5, 3, 7);
    } else if (mode === 'AIM-9X') {
      ctx.beginPath();
      ctx.moveTo(2, 0);
      ctx.lineTo(8, -2.5);
      ctx.lineTo(29, -2);
      ctx.lineTo(35, 0);
      ctx.lineTo(29, 2);
      ctx.lineTo(8, 2.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(5, -6, 3, 12);
      ctx.fillRect(26, -4.5, 2.5, 9);
    } else if (mode === 'AIM-120') {
      ctx.beginPath();
      ctx.moveTo(1, 0);
      ctx.lineTo(8, -2.2);
      ctx.lineTo(30, -2);
      ctx.lineTo(36, 0);
      ctx.lineTo(30, 2);
      ctx.lineTo(8, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(15, -6.5, 4, 13);
      ctx.fillRect(4, -5.5, 3.5, 11);
    } else if (mode === 'HARPOON') {
      ctx.beginPath();
      ctx.moveTo(1, 0);
      ctx.lineTo(6, -3);
      ctx.lineTo(28, -3);
      ctx.lineTo(36, 0);
      ctx.lineTo(28, 3);
      ctx.lineTo(6, 3);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(14, -7, 5, 14);
    } else if (mode === 'MK-83') {
      ctx.beginPath();
      ctx.ellipse(20, 0, 12, 4.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(4, -5.5, 5, 11);
    } else {
      // LAU-10 ZUNI 127MM rocket pod silhouette
      ctx.fillRect(4, -4, 24, 2.6);
      ctx.fillRect(4, 1.4, 24, 2.6);
      ctx.beginPath();
      ctx.moveTo(28, -4.5);
      ctx.lineTo(34, -2.7);
      ctx.lineTo(28, -0.9);
      ctx.moveTo(28, 0.9);
      ctx.lineTo(34, 2.7);
      ctx.lineTo(28, 4.5);
      ctx.fill();
      ctx.globalAlpha = 0.55;
      ctx.strokeRect(2, -5.5, 18, 11);
    }
    ctx.restore();
  }

  private drawWeaponModeBadge(
    ctx: CanvasRenderingContext2D,
    combat: CombatHudSnapshot,
    flight: FlightStateSnapshot,
    allies?: AlliedHudSnapshot
  ): void {
    const mode = combat.weaponMode;
    const inf = combat.infiniteAmmo;
    const flrStr = inf ? '∞' : String(combat.flares);
    const hpPct = Math.max(0, Math.min(100, Math.round(flight.playerHealth)));
    const sqCount = allies?.squadronCount ?? 2;
    const wmShort =
      allies?.wingmanOrder === 'ENGAGE'
        ? sqCount > 2
          ? `STAFFEL ${sqCount} [${this.kSquad}] ANG`
          : `VIPER [${this.kSquad}] ANG`
        : sqCount > 2
          ? `STAFFEL ${sqCount} [${this.kSquad}] FORM`
          : `VIPER [${this.kSquad}] FORM`;

    let title: string;
    let subtitle: string;
    let countVal: string;
    let isEmpty = false;

    if (mode === 'AIM-9X') {
      title = 'AIM-9X SIDEWINDER';
      subtitle = combat.irSeekerLocked ? `IR LOCK · [${this.kFire}]` : 'IR NAHKAMPF · 6 KM';
      countVal = inf ? '∞' : String(combat.aim9xAmmo);
      isEmpty = !inf && combat.aim9xAmmo === 0;
    } else if (mode === 'AIM-120') {
      title = 'AIM-120 AMRAAM';
      subtitle =
        combat.lockedBanditId !== null && combat.lockedInRange
          ? `RADAR LOCK · [${this.kFire}]`
          : 'BVR RADAR · 18 KM';
      countVal = inf ? '∞' : String(combat.aim120Ammo);
      isEmpty = !inf && combat.aim120Ammo === 0;
    } else if (mode === 'HARPOON') {
      title = 'AGM-84 HARPOON';
      subtitle =
        combat.lockedShipId !== null && combat.lockedShipInRange
          ? `LOCK ${combat.lockedShipCode ?? 'ZIEL'} · [${this.kFire}]`
          : combat.fleetEnabled
            ? `ANTI-SCHIFF · [${this.kLock}] LOCK`
            : 'ANTI-SCHIFF · [N] FLOTTE';
      countVal = inf ? '∞' : String(combat.harpoonAmmo);
      isEmpty = !inf && combat.harpoonAmmo === 0;
    } else if (mode === 'MK-83') {
      title = 'MK-83 BOMBEN';
      subtitle = '1000 LB · CCIP FREIFALL';
      countVal = inf ? '∞' : String(combat.mk83Ammo);
      isEmpty = !inf && combat.mk83Ammo === 0;
    } else if (mode === 'ZUNI') {
      title = 'LAU-10 ZUNI 127MM';
      subtitle = 'RAKETEN-SALVE · CCIP';
      countVal = inf ? '∞' : String(combat.zuniAmmo);
      isEmpty = !inf && combat.zuniAmmo === 0;
    } else {
      title = 'M61A2 VULCAN';
      subtitle = '20MM BORDKANONE · EEGS';
      countVal = inf ? '∞' : String(combat.gunAmmo);
      isEmpty = !inf && combat.gunAmmo === 0;
    }

    const amber = '#f0a528';
    const crimson = '#e03e3e';
    const accent = isEmpty || flight.engineFire ? crimson : amber;

    const x = 14;
    const w = 318;
    const h = 62;
    const y = this.cssH - (this.cssW < 640 ? 118 : 108);
    const ch = 10;

    ctx.save();
    ctx.shadowBlur = 0;

    // Chamfered matte slate glass matching ÜBUNGSPLATZ
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w - ch, y);
    ctx.lineTo(x + w, y + ch);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
    ctx.fillStyle = 'rgba(9, 13, 19, 0.86)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(226, 236, 248, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Sharp 3px left accent bar (amber or crimson)
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, 3, h);

    // Inline weapon silhouette
    this.drawWeaponSilhouette(ctx, mode, x + 12, y + 20, 'rgba(226, 236, 248, 0.52)');

    // Weapon Title & Subtitle (Barlow Condensed + Rajdhani)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 17px "Barlow Condensed", "Bahnschrift", sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(title, x + 56, y + 6);

    ctx.font = '600 10.5px "Rajdhani", system-ui, sans-serif';
    ctx.fillStyle =
      combat.irSeekerLocked && mode === 'AIM-9X' ? amber : '#8b9bb0';
    ctx.fillText(subtitle, x + 56, y + 24);

    // Right-aligned bold amber numeric ammo count
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = '700 22px "JetBrains Mono", monospace';
    ctx.fillStyle = accent;
    ctx.fillText(countVal, x + w - 12, y + 21);

    // Hairline divider
    ctx.strokeStyle = 'rgba(226, 236, 248, 0.11)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 10, y + 40);
    ctx.lineTo(x + w - 10, y + 40);
    ctx.stroke();

    // Bottom monospace telemetry strip (HP + bar · FLR · SPL · SHP · VIPER)
    const hpBarX = x + 31;
    const hpBarY = y + 49;
    const hpBarW = 38;
    const hpBarH = 4;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.fillStyle = hpPct <= 50 || flight.engineFire ? crimson : '#8b9bb0';
    ctx.fillText('HP', x + 12, y + 51);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fillRect(hpBarX, hpBarY, hpBarW, hpBarH);
    ctx.fillStyle = hpPct <= 50 || flight.engineFire ? crimson : '#f8fafc';
    ctx.fillRect(hpBarX, hpBarY, Math.round((hpBarW * hpPct) / 100), hpBarH);

    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(
      `FLR ${flrStr}  ·  SPL ${combat.splashCount}  ·  SHP ${combat.shipsSunkCount}`,
      hpBarX + hpBarW + 10,
      y + 51
    );

    ctx.textAlign = 'right';
    ctx.fillStyle = allies?.wingmanOrder === 'ENGAGE' ? amber : '#8b9bb0';
    ctx.fillText(wmShort, x + w - 10, y + 51);

    ctx.restore();
  }

  private computeHudFrame(
    cameraMode: CameraMode,
    glassRect: HudGlassScreenRect | null
  ): HudFrameRect {
    const out = this.hudFrameCache;
    if (cameraMode === 'COCKPIT' && glassRect && glassRect.valid) {
      // Pad slightly inside physical glass edges so tapes sit cleanly inside combiner frame
      const padX = glassRect.width * 0.03;
      const padY = glassRect.height * 0.03;
      const left = glassRect.left + padX;
      const top = glassRect.top + padY;
      const width = Math.max(150, glassRect.width - padX * 2);
      const height = Math.max(130, glassRect.height - padY * 2);
      out.left = left;
      out.top = top;
      out.right = left + width;
      out.bottom = top + height;
      out.cx = glassRect.cx;
      out.cy = glassRect.cy;
      out.width = width;
      out.height = height;
      out.scale = THREE.MathUtils.clamp(height / 340, 0.58, 1.15);
      return out;
    }

    // Sleek tactical HUD area for Chase view [2]
    const width = Math.min(this.cssW * 0.62, 700);
    const height = Math.min(this.cssH * 0.66, 520);
    const cx = this.cssW * 0.5;
    const cy = this.cssH * 0.48;
    out.left = cx - width * 0.5;
    out.top = cy - height * 0.5;
    out.right = cx + width * 0.5;
    out.bottom = cy + height * 0.5;
    out.cx = cx;
    out.cy = cy;
    out.width = width;
    out.height = height;
    out.scale = THREE.MathUtils.clamp(height / 430, 0.78, 1.15);
    return out;
  }

  private drawPitchLadder(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    flight: FlightStateSnapshot,
    frame: { cx: number; cy: number; width: number; height: number; scale: number },
    boreX: number,
    boreY: number
  ): void {
    // True optical collimation: pixels per degree matching active camera vertical FOV
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const pxPerRad = (this.cssH * 0.5) / Math.tan(fovRad * 0.5);
    const pxPerDeg = pxPerRad * (Math.PI / 180);

    const rollRad = THREE.MathUtils.degToRad(flight.rollDeg);
    const pitchDeg = flight.pitchDeg;

    ctx.save();
    // Clip pitch ladder to clean central column between airspeed & altitude tapes
    const colHalfW = frame.width * 0.27;
    const colTop = frame.cy - frame.height * 0.34;
    const colHeight = frame.height * 0.68;
    ctx.beginPath();
    ctx.rect(frame.cx - colHalfW, colTop, colHalfW * 2, colHeight);
    ctx.clip();

    ctx.translate(boreX, boreY);
    // Banking right (+roll) tilts artificial horizon counter-clockwise (-rollRad in canvas)
    ctx.rotate(-rollRad);

    const s = frame.scale;
    const gapHalf = 19 * s;
    const barLen = 36 * s;
    const horizonLen = 88 * s;
    const tickH = 7 * s;
    const fontSize = Math.max(9, Math.round(11 * s));
    ctx.font = `700 ${fontSize}px "JetBrains Mono", monospace`;
    ctx.textBaseline = 'middle';

    // Draw 5° rungs from -90° to +90° within visible vertical window
    const minDeg = Math.max(-90, Math.floor((pitchDeg - 32) / 5) * 5);
    const maxDeg = Math.min(90, Math.ceil((pitchDeg + 32) / 5) * 5);

    for (let deg = minDeg; deg <= maxDeg; deg += 5) {
      const y = (pitchDeg - deg) * pxPerDeg;
      if (Math.abs(y) > frame.height * 0.65) continue;

      if (deg === 0) {
        // Wide solid Artificial Horizon line
        ctx.strokeStyle = this.colBase;
        ctx.lineWidth = 1.6 * s;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(-horizonLen, y);
        ctx.lineTo(-gapHalf, y);
        ctx.moveTo(gapHalf, y);
        ctx.lineTo(horizonLen, y);
        ctx.stroke();
        continue;
      }

      const isNeg = deg < 0;
      const tickDir = isNeg ? -1 : 1; // Positive rungs tick downward toward horizon, negative upward
      ctx.strokeStyle = isNeg ? this.colBaseSoft : this.colBase;
      ctx.lineWidth = 1.35 * s;
      ctx.setLineDash(isNeg ? [5 * s, 4 * s] : []);

      // Left pitch bar + end tick
      ctx.beginPath();
      ctx.moveTo(-gapHalf - barLen, y);
      ctx.lineTo(-gapHalf, y);
      ctx.lineTo(-gapHalf, y + tickDir * tickH);
      ctx.stroke();

      // Right pitch bar + end tick
      ctx.beginPath();
      ctx.moveTo(gapHalf + barLen, y);
      ctx.lineTo(gapHalf, y);
      ctx.lineTo(gapHalf, y + tickDir * tickH);
      ctx.stroke();

      // Degree numerals on outer tips
      ctx.setLineDash([]);
      ctx.fillStyle = this.colBase;
      const label = String(Math.abs(deg)).padStart(2, '0');
      ctx.textAlign = 'right';
      ctx.fillText(label, -gapHalf - barLen - 4 * s, y);
      ctx.textAlign = 'left';
      ctx.fillText(label, gapHalf + barLen + 4 * s, y);
    }

    ctx.restore();
  }

  /**
   * Fixed aircraft waterline / nose boresight symbol (-v-).
   */
  private drawWaterline(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    s: number
  ): void {
    const drawPath = () => {
      ctx.beginPath();
      ctx.moveTo(cx - 14 * s, cy);
      ctx.lineTo(cx - 6 * s, cy);
      ctx.lineTo(cx - 3 * s, cy + 5 * s);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + 3 * s, cy + 5 * s);
      ctx.lineTo(cx + 6 * s, cy);
      ctx.lineTo(cx + 14 * s, cy);
      ctx.stroke();
    };
    if (this.contrastOutline) {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.82)';
      ctx.lineWidth = 3.6 * s;
      drawPath();
    }
    ctx.strokeStyle = this.colBase;
    ctx.lineWidth = 1.7 * s;
    drawPath();
  }

  /**
   * Live Flight Path Marker / Velocity Vector (-o-) projected from true 3D velocity.
   */
  private drawVelocityVector(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    flight: FlightStateSnapshot,
    aircraftPos: THREE.Vector3,
    aircraftVel: THREE.Vector3,
    frame: { left: number; top: number; right: number; bottom: number; cx: number; cy: number; scale: number },
    boreX: number,
    boreY: number
  ): void {
    let vx = boreX;
    let vy = boreY;
    let clamped = false;

    const speed = aircraftVel.length();
    if (speed > 6 && flight.phase !== 'DECK_READY') {
      // Project distant point along aircraft velocity vector
      this.tmpWorldPt.copy(aircraftPos).addScaledVector(aircraftVel, 1200 / speed);
      this.tmpProj.copy(this.tmpWorldPt).project(camera);
      if (this.tmpProj.z < 1) {
        vx = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
        vy = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
      } else {
        clamped = true;
      }

      const pad = 26 * frame.scale;
      const minX = frame.left + pad;
      const maxX = frame.right - pad;
      const minY = frame.top + pad;
      const maxY = frame.bottom - pad;
      if (vx < minX || vx > maxX || vy < minY || vy > maxY) {
        clamped = true;
        vx = THREE.MathUtils.clamp(vx, minX, maxX);
        vy = THREE.MathUtils.clamp(vy, minY, maxY);
      }
    }

    this.lastVelVecX = vx;
    this.lastVelVecY = vy;

    const s = frame.scale;
    const r = 6.5 * s;
    const drawVv = () => {
      if (clamped) ctx.setLineDash([3 * s, 3 * s]);
      ctx.beginPath();
      ctx.arc(vx, vy, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(vx - r, vy);
      ctx.lineTo(vx - r - 10 * s, vy);
      ctx.moveTo(vx + r, vy);
      ctx.lineTo(vx + r + 10 * s, vy);
      ctx.moveTo(vx, vy - r);
      ctx.lineTo(vx, vy - r - 7 * s);
      ctx.stroke();
    };
    ctx.save();
    if (this.contrastOutline) {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.82)';
      ctx.lineWidth = 3.7 * s;
      drawVv();
    }
    ctx.strokeStyle = clamped ? this.colBaseSoft : this.colBase;
    ctx.lineWidth = 1.75 * s;
    drawVv();
    ctx.restore();
  }

  private drawAirspeedTape(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot,
    frame: { left: number; cx: number; cy: number; width: number; height: number; scale: number },
    isCockpit: boolean
  ): void {
    const s = frame.scale;
    const tapeX = frame.left + frame.width * (isCockpit ? 0.2 : 0.16);
    const halfH = frame.height * 0.26;
    const isMetric = this.units === 'METRIC';
    const spd = isMetric ? flight.airspeedKts * 1.852 : flight.airspeedKts;
    const pxPerUnit = (isMetric ? 1.45 / 1.852 : 1.45) * s;
    const step = isMetric ? 20 : 10;
    const major = isMetric ? 100 : 50;
    const span = isMetric ? 165 : 90;

    // Sliding airspeed tick scale
    ctx.save();
    ctx.beginPath();
    ctx.rect(tapeX - 52 * s, frame.cy - halfH, 58 * s, halfH * 2);
    ctx.clip();

    ctx.strokeStyle = this.colBaseSoft;
    ctx.fillStyle = this.colBase;
    ctx.lineWidth = 1.2 * s;
    const tickFont = Math.max(8, Math.round(10 * s));
    ctx.font = `600 ${tickFont}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const minV = Math.max(0, Math.floor((spd - span) / step) * step);
    const maxV = Math.ceil((spd + span) / step) * step;
    for (let v = minV; v <= maxV; v += step) {
      const y = frame.cy + (spd - v) * pxPerUnit;
      const isMajor = v % major === 0;
      const tickW = isMajor ? 9 * s : 5 * s;
      ctx.beginPath();
      ctx.moveTo(tapeX, y);
      ctx.lineTo(tapeX - tickW, y);
      ctx.stroke();
      if (isMajor) {
        ctx.fillText(String(v), tapeX - tickW - 4 * s, y);
      }
    }
    ctx.restore();

    // Vertical tape spine
    ctx.strokeStyle = this.colBaseDim;
    ctx.lineWidth = 1.2 * s;
    ctx.beginPath();
    ctx.moveTo(tapeX, frame.cy - halfH);
    ctx.lineTo(tapeX, frame.cy + halfH);
    ctx.stroke();

    // Boxed Digital Airspeed Readout (KTS / KM/H)
    const boxW = (isMetric ? 52 : 48) * s;
    const boxH = 22 * s;
    const bx = tapeX - boxW - 2 * s;
    const by = frame.cy - boxH * 0.5;
    ctx.fillStyle = 'rgba(4, 16, 8, 0.65)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = flight.stallWarning ? HUD_RED : this.colBase;
    ctx.lineWidth = 1.6 * s;
    ctx.strokeRect(bx, by, boxW, boxH);

    ctx.fillStyle = flight.stallWarning ? HUD_RED : this.colBase;
    const valFont = Math.max(11, Math.round(14 * s));
    ctx.font = `700 ${valFont}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(spd)), bx + boxW - 5 * s, frame.cy + 0.5);

    // KTS / KM/H label above & MACH readout below
    const subFont = Math.max(8, Math.round(10 * s));
    ctx.font = `700 ${subFont}px "JetBrains Mono", monospace`;
    ctx.fillStyle = this.colBase;
    ctx.textAlign = 'right';
    ctx.fillText(isMetric ? 'KM/H' : 'KTS', tapeX - 4 * s, frame.cy - halfH - 8 * s);
    const isSupersonic = flight.machNumber >= 1.0;
    ctx.fillStyle = isSupersonic ? HUD_CYAN : this.colBase;
    ctx.fillText(
      isSupersonic ? `MACH ${flight.machNumber.toFixed(2)}` : `M ${flight.machNumber.toFixed(2)}`,
      tapeX - 2 * s,
      frame.cy + halfH + 12 * s
    );
  }

  private drawAltitudeTape(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot,
    frame: { right: number; cx: number; cy: number; width: number; height: number; scale: number },
    isCockpit: boolean
  ): void {
    const s = frame.scale;
    const tapeX = frame.right - frame.width * (isCockpit ? 0.2 : 0.16);
    const halfH = frame.height * 0.26;
    const isMetric = this.units === 'METRIC';
    const alt = isMetric ? flight.altitudeFt * 0.3048 : flight.altitudeFt;
    const pxPerUnit = (isMetric ? 0.145 / 0.3048 : 0.145) * s;
    const step = isMetric ? 50 : 100;
    const major = isMetric ? 200 : 500;
    const span = isMetric ? 280 : 900;

    // Sliding altitude scale
    ctx.save();
    ctx.beginPath();
    ctx.rect(tapeX - 4 * s, frame.cy - halfH, 62 * s, halfH * 2);
    ctx.clip();

    ctx.strokeStyle = this.colBaseSoft;
    ctx.fillStyle = this.colBase;
    ctx.lineWidth = 1.2 * s;
    const tickFont = Math.max(8, Math.round(10 * s));
    ctx.font = `600 ${tickFont}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const minAlt = Math.max(0, Math.floor((alt - span) / step) * step);
    const maxAlt = Math.ceil((alt + span) / step) * step;
    for (let a = minAlt; a <= maxAlt; a += step) {
      const y = frame.cy + (alt - a) * pxPerUnit;
      const isMajor = a % major === 0;
      const tickW = isMajor ? 9 * s : 5 * s;
      ctx.beginPath();
      ctx.moveTo(tapeX, y);
      ctx.lineTo(tapeX + tickW, y);
      ctx.stroke();
      if (isMajor) {
        const label = a >= 1000 ? `${(a / 1000).toFixed(1)}K` : String(a);
        ctx.fillText(label, tapeX + tickW + 4 * s, y);
      }
    }
    ctx.restore();

    // Vertical tape spine
    ctx.strokeStyle = this.colBaseDim;
    ctx.lineWidth = 1.2 * s;
    ctx.beginPath();
    ctx.moveTo(tapeX, frame.cy - halfH);
    ctx.lineTo(tapeX, frame.cy + halfH);
    ctx.stroke();

    // Boxed Digital Altitude Readout
    const boxW = 54 * s;
    const boxH = 22 * s;
    const bx = tapeX + 2 * s;
    const by = frame.cy - boxH * 0.5;
    ctx.fillStyle = 'rgba(4, 16, 8, 0.65)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = this.colBase;
    ctx.lineWidth = 1.6 * s;
    ctx.strokeRect(bx, by, boxW, boxH);

    ctx.fillStyle = this.colBase;
    const valFont = Math.max(11, Math.round(13.5 * s));
    ctx.font = `700 ${valFont}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(alt)), bx + 5 * s, frame.cy + 0.5);

    // ALT header & Vertical Speed (VSI)
    const subFont = Math.max(8, Math.round(10 * s));
    ctx.font = `700 ${subFont}px "JetBrains Mono", monospace`;
    ctx.fillText(isMetric ? 'ALT M' : 'ALT FT', tapeX + 4 * s, frame.cy - halfH - 8 * s);

    // Radar Altitude (RALT) shown below 5,000 ft (~1500m)
    if (flight.radarAltFt < 5000) {
      const lowAlt = flight.radarAltFt < 160 && !flight.onDeck && flight.gearProgress < 0.85;
      ctx.fillStyle = lowAlt ? HUD_AMBER : this.colBase;
      const rVal = isMetric ? Math.round(flight.radarAltFt * 0.3048) : Math.round(flight.radarAltFt);
      ctx.fillText(`R ${rVal} ${isMetric ? 'M' : 'FT'}`, tapeX + 2 * s, frame.cy + halfH + 12 * s);
    }

    // Subtle VSI climb/sink indicator next to altitude box
    if (isMetric) {
      const ms = Math.round(flight.verticalSpeedFpm * 0.00508);
      if (Math.abs(ms) >= 1) {
        ctx.fillStyle = this.colBaseSoft;
        ctx.font = `600 ${Math.max(8, Math.round(9.5 * s))}px "JetBrains Mono", monospace`;
        ctx.fillText(`${ms > 0 ? '+' : ''}${ms} M/S`, bx + 4 * s, by - 9 * s);
      }
    } else {
      const vsi = Math.round(flight.verticalSpeedFpm / 100) * 100;
      if (Math.abs(vsi) >= 200) {
        ctx.fillStyle = this.colBaseSoft;
        ctx.font = `600 ${Math.max(8, Math.round(9.5 * s))}px "JetBrains Mono", monospace`;
        ctx.fillText(`${vsi > 0 ? '+' : ''}${vsi}`, bx + 4 * s, by - 9 * s);
      }
    }
  }

  private drawHeadingTape(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot,
    frame: { top: number; cx: number; width: number; height: number; scale: number },
    isCockpit: boolean
  ): void {
    const s = frame.scale;
    const tapeY = frame.top + frame.height * (isCockpit ? 0.14 : 0.11);
    const halfW = frame.width * 0.25;
    const hdg = flight.headingDeg;
    const pxPerDeg = 3.2 * s;

    ctx.save();
    ctx.beginPath();
    ctx.rect(frame.cx - halfW, tapeY - 22 * s, halfW * 2, 28 * s);
    ctx.clip();

    ctx.strokeStyle = this.colBaseSoft;
    ctx.fillStyle = this.colBase;
    ctx.lineWidth = 1.2 * s;
    const tickFont = Math.max(8, Math.round(10 * s));
    ctx.font = `600 ${tickFont}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    const startDeg = Math.floor((hdg - 35) / 5) * 5;
    const endDeg = Math.ceil((hdg + 35) / 5) * 5;
    for (let d = startDeg; d <= endDeg; d += 5) {
      const x = frame.cx + (d - hdg) * pxPerDeg;
      const isMajor = d % 10 === 0;
      const tickH = isMajor ? 7 * s : 4 * s;
      ctx.beginPath();
      ctx.moveTo(x, tapeY);
      ctx.lineTo(x, tapeY - tickH);
      ctx.stroke();

      if (isMajor) {
        const norm = ((d % 360) + 360) % 360;
        const lbl = norm === 0 ? '36' : String(norm / 10).padStart(2, '0');
        ctx.fillText(lbl, x, tapeY - tickH - 2 * s);
      }
    }

    // Carrier TACAN heading bug caret on the compass tape
    const brgDelta = ((flight.carrierBearingDeg - hdg + 540) % 360) - 180;
    const bugX = frame.cx + THREE.MathUtils.clamp(brgDelta, -30, 30) * pxPerDeg;
    ctx.fillStyle = HUD_CYAN;
    ctx.beginPath();
    ctx.moveTo(bugX, tapeY + 1 * s);
    ctx.lineTo(bugX - 4 * s, tapeY + 6 * s);
    ctx.lineTo(bugX + 4 * s, tapeY + 6 * s);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Tape baseline
    ctx.strokeStyle = this.colBaseDim;
    ctx.lineWidth = 1.1 * s;
    ctx.beginPath();
    ctx.moveTo(frame.cx - halfW, tapeY);
    ctx.lineTo(frame.cx + halfW, tapeY);
    ctx.stroke();

    // Center boxed 3-digit HDG readout
    const boxW = 38 * s;
    const boxH = 18 * s;
    ctx.fillStyle = 'rgba(4, 16, 8, 0.72)';
    ctx.fillRect(frame.cx - boxW * 0.5, tapeY - 22 * s, boxW, boxH);
    ctx.strokeStyle = this.colBase;
    ctx.lineWidth = 1.5 * s;
    ctx.strokeRect(frame.cx - boxW * 0.5, tapeY - 22 * s, boxW, boxH);

    ctx.fillStyle = this.colBase;
    ctx.font = `700 ${Math.max(10, Math.round(12 * s))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const hdgText = String(Math.round(hdg) % 360).padStart(3, '0');
    ctx.fillText(hdgText, frame.cx, tapeY - 13 * s);
  }

  /**
   * Draws AoA (α), G-load, proportional Throttle bar (0%-100% + IDLE/MIL/AB),
   * and Gear (GEAR TRANS amber / GEAR DN green / off when up), Flaps, Hook, Airbrake status.
   */
  private drawFlightDataCluster(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot,
    frame: { left: number; right: number; bottom: number; cx: number; width: number; height: number; scale: number },
    isCockpit: boolean,
    elapsed: number,
    combat?: CombatHudSnapshot
  ): void {
    const s = frame.scale;
    const isMetric = this.units === 'METRIC';
    ctx.font = this.getFont(700, Math.max(8.5, Math.round(10.5 * s)));
    ctx.textBaseline = 'middle';

    // Lower-left block: Weapon, α AoA, G-load, and proportional Throttle bar
    const lx = frame.left + frame.width * (isCockpit ? 0.05 : 0.04);
    const by = frame.bottom - frame.height * (isCockpit ? 0.14 : 0.11);

    ctx.textAlign = 'left';
    if (combat) {
      const inf = combat.infiniteAmmo;
      const wAmmo =
        combat.weaponMode === 'GUN'
          ? combat.gunAmmo
          : combat.weaponMode === 'AIM-9X'
            ? combat.aim9xAmmo
            : combat.weaponMode === 'AIM-120'
              ? combat.aim120Ammo
              : combat.weaponMode === 'HARPOON'
                ? combat.harpoonAmmo
                : combat.weaponMode === 'MK-83'
                  ? combat.mk83Ammo
                  : combat.zuniAmmo;
      const wText =
        combat.weaponMode === 'GUN'
          ? `GUN ${inf ? '∞' : wAmmo}`
          : combat.weaponMode === 'AIM-9X'
            ? `9X IR ${inf ? '∞' : wAmmo}`
            : combat.weaponMode === 'AIM-120'
              ? `120 BVR ${inf ? '∞' : wAmmo}`
              : combat.weaponMode === 'HARPOON'
                ? `HARP ${inf ? '∞' : wAmmo}`
                : combat.weaponMode === 'MK-83'
                  ? `MK83 ${inf ? '∞' : wAmmo}`
                  : `ZUNI ${inf ? '∞' : wAmmo}`;
      ctx.fillStyle =
        !inf && wAmmo === 0
          ? HUD_RED
          : !inf && wAmmo <= 1 && combat.weaponMode !== 'GUN'
            ? HUD_AMBER
            : this.getWeaponAccentColor(combat.weaponMode);
      ctx.fillText(wText, lx, by - 40 * s);
    }

    ctx.fillStyle = flight.stallWarning ? HUD_RED : this.colBase;
    ctx.fillText(`α ${flight.aoaDeg.toFixed(1)}°`, lx, by - 26 * s);

    ctx.fillStyle = Math.abs(flight.gLoad) > 6.5 ? HUD_AMBER : this.colBase;
    ctx.fillText(`G ${flight.gLoad.toFixed(1)}`, lx, by - 12 * s);

    // Proportional Throttle bar with 84% MIL detent tick + exact numeric percentage
    const barW = 64 * s;
    const barH = 8 * s;
    const barY = by + 2 * s;
    const ab = flight.afterburner;
    const thrPct = Math.round(flight.throttle * 100);
    const thrLabel = ab
      ? `${thrPct}% AB`
      : thrPct >= 83
        ? `${thrPct}% MIL`
        : thrPct <= 1
          ? '0% IDLE'
          : `${thrPct}%`;

    ctx.strokeStyle = ab ? HUD_AMBER : this.colBase;
    ctx.lineWidth = 1.2 * s;
    ctx.strokeRect(lx, barY, barW, barH);

    // 84% MIL / 85% AB detent tick
    ctx.beginPath();
    ctx.moveTo(lx + barW * 0.84, barY - 2 * s);
    ctx.lineTo(lx + barW * 0.84, barY + barH + 2 * s);
    ctx.stroke();

    ctx.fillStyle = ab ? HUD_AMBER : this.colBase;
    ctx.fillRect(lx + 1, barY + 1, Math.max(0, (barW - 2) * flight.throttle), barH - 2);
    ctx.fillText(thrLabel, lx + barW + 5 * s, barY + barH * 0.5);

    // Lower-right block: SPLASH, FLR, TACAN, GEAR/FLAP/HOOK/BRK indicators
    const rx = frame.right - frame.width * (isCockpit ? 0.05 : 0.04);
    ctx.textAlign = 'right';
    let cursorX = rx;
    const tagY = by + 5 * s;

    if (flight.invertPitch) {
      cursorX = this.drawStatusTag(ctx, 'INV', true, HUD_CYAN, cursorX, tagY, s);
    }
    cursorX = this.drawStatusTag(ctx, 'BRK', flight.airbrake, HUD_AMBER, cursorX, tagY, s);
    cursorX = this.drawStatusTag(ctx, 'HOOK', flight.hookDown, HUD_AMBER, cursorX, tagY, s);
    cursorX = this.drawStatusTag(ctx, 'FLAP', flight.flapsDown, this.colBase, cursorX, tagY, s);
    if (flight.gearTransit) {
      const showBlink = Math.sin(elapsed * 12) > -0.2;
      this.drawStatusTag(ctx, 'GEAR TRANS', showBlink, HUD_AMBER, cursorX, tagY, s);
    } else if (flight.gearProgress >= 0.99) {
      this.drawStatusTag(ctx, 'GEAR DN', true, this.colBase, cursorX, tagY, s);
    }

    if (combat) {
      const inf = combat.infiniteAmmo;
      if (flight.engineFire) {
        ctx.fillStyle = HUD_RED;
        ctx.fillText(`ENG FIRE ${Math.round(flight.playerHealth)}%`, rx, by - 54 * s);
      }
      ctx.fillStyle =
        !inf && combat.flares === 0
          ? HUD_RED
          : !inf && combat.flares <= 18
            ? HUD_AMBER
            : this.colBase;
      ctx.fillText(`FLR ${inf ? '∞' : combat.flares}`, rx, by - 40 * s);
      ctx.fillStyle = combat.splashCount > 0 ? HUD_CYAN : this.colBaseSoft;
      const rightScore =
        combat.fleetEnabled || combat.shipsSunkCount > 0
          ? `SPL ${combat.splashCount} · SHP ${combat.shipsSunkCount}`
          : `SPLASH ${combat.splashCount}`;
      ctx.fillText(rightScore, rx, by - 26 * s);
    } else if (flight.engineFire) {
      ctx.fillStyle = HUD_RED;
      ctx.fillText(`ENG FIRE ${Math.round(flight.playerHealth)}%`, rx, by - 26 * s);
    }

    // TACAN distance summary above lower-right status strip
    const tcnDist = isMetric
      ? `${(flight.carrierDistanceNm * 1.852).toFixed(1)} KM`
      : `${flight.carrierDistanceNm.toFixed(1)} NM`;
    ctx.fillStyle = HUD_CYAN;
    ctx.fillText(`TCN 76X  ${tcnDist}`, rx, by - 12 * s);
  }

  private drawStatusTag(
    ctx: CanvasRenderingContext2D,
    text: string,
    active: boolean,
    color: string,
    cursorX: number,
    y: number,
    s: number
  ): number {
    ctx.fillStyle = active ? color : this.colBaseDim;
    ctx.fillText(text, cursorX, y);
    return cursorX - (text.length * 6.7 + 7) * s;
  }

  /**
   * Projects a crisp TACAN Waypoint Diamond onto CVN-76 (or clamps it to the HUD
   * frame edge with a direction arrow when off-screen) so the pilot can always fly home.
   */
  private drawCarrierWaypoint(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    flight: FlightStateSnapshot,
    carrierWorldPos: THREE.Vector3,
    frame: { left: number; top: number; right: number; bottom: number; cx: number; cy: number; scale: number }
  ): void {
    // Don't clutter HUD while sitting directly on the carrier deck (< 0.12 NM)
    if (flight.carrierDistanceNm < 0.12 && flight.onDeck) return;

    const s = frame.scale;

    // Transform carrier position into camera local space to reliably handle behind-camera cases
    this.tmpInvCamQuat.copy(camera.quaternion).invert();
    this.tmpCamLocal.copy(carrierWorldPos).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);

    let sx: number;
    let sy: number;
    const inFront = this.tmpCamLocal.z < -1.0;

    if (inFront) {
      this.tmpProj.copy(carrierWorldPos).project(camera);
      sx = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
      sy = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
    } else {
      // Carrier is behind camera: push vector cleanly toward the nearest HUD edge
      const dirX = this.tmpCamLocal.x;
      const dirY = -this.tmpCamLocal.y;
      const len = Math.hypot(dirX, dirY) || 1;
      sx = frame.cx + (dirX / len) * 2000;
      sy = frame.cy + (dirY / len) * 2000;
    }

    const margin = 20 * s;
    const minX = frame.left + margin;
    const maxX = frame.right - margin;
    const minY = frame.top + margin + 18 * s;
    const maxY = frame.bottom - margin - 20 * s;

    const isOffFrame = !inFront || sx < minX || sx > maxX || sy < minY || sy > maxY;
    let drawX = sx;
    let drawY = sy;

    if (isOffFrame) {
      // Ray-clamp cleanly from HUD center onto the HUD frame perimeter
      const dx = sx - frame.cx;
      const dy = sy - frame.cy;
      const halfW = (maxX - minX) * 0.5;
      const halfH = (maxY - minY) * 0.5;
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const scaleX = Math.abs(dx) > 1e-4 ? halfW / Math.abs(dx) : Infinity;
      const scaleY = Math.abs(dy) > 1e-4 ? halfH / Math.abs(dy) : Infinity;
      const t = Math.min(scaleX, scaleY);
      drawX = cx + dx * t;
      drawY = cy + dy * t;
    }

    ctx.save();
    ctx.strokeStyle = this.colBase;
    ctx.fillStyle = this.colBase;
    ctx.lineWidth = 1.6 * s;

    // TACAN Waypoint Diamond ◇
    const r = 7 * s;
    ctx.beginPath();
    ctx.moveTo(drawX, drawY - r);
    ctx.lineTo(drawX + r, drawY);
    ctx.lineTo(drawX, drawY + r);
    ctx.lineTo(drawX - r, drawY);
    ctx.closePath();
    ctx.stroke();

    // Directional arrow pointing off-frame when clamped
    if (isOffFrame) {
      const ang = Math.atan2(sy - frame.cy, sx - frame.cx);
      ctx.save();
      ctx.translate(drawX + Math.cos(ang) * (r + 5 * s), drawY + Math.sin(ang) * (r + 5 * s));
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(5 * s, 0);
      ctx.lineTo(-3 * s, -3.5 * s);
      ctx.lineTo(-3 * s, 3.5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Distance label (NM / KM)
    const isMetric = this.units === 'METRIC';
    const distLbl = isMetric
      ? `CVN ${(flight.carrierDistanceNm * 1.852).toFixed(1)}KM`
      : `CVN ${flight.carrierDistanceNm.toFixed(1)}NM`;
    ctx.font = this.getFont(700, Math.max(8, Math.round(9.5 * s)));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(distLbl, drawX, drawY + r + 3 * s);
    ctx.restore();
  }

  private drawAclsChecklist(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot
  ): void {
    const bw = 224;
    const bh = 98;
    const bx = this.cssW - bw - 16;
    const by = Math.max(156, Math.round(this.cssH * 0.44));
    const accent = flight.aclsEngaged ? this.colBase : '#f0a528';

    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(9, 13, 19, 0.86)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = 'rgba(226, 236, 248, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.fillStyle = accent;
    ctx.fillRect(bx, by, 2, bh);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 13px "Barlow Condensed", "Bahnschrift", sans-serif';
    ctx.fillStyle = flight.aclsEngaged ? this.colBase : flight.aclsReady ? '#f8fafc' : '#f0a528';
    ctx.fillText(
      flight.aclsEngaged ? 'ACLS MODE I · AKTIV' : 'ACLS MODE I CHECKLISTE',
      bx + 10,
      by + 8
    );

    const isMetric = this.units === 'METRIC';
    const rows: [boolean, string][] = isMetric
      ? [
          [flight.aclsGearHookOk, 'FAHRWERK + HAKEN'],
          [flight.aclsSpeedOk, 'SPEED < 407 KM/H'],
          [flight.aclsAltOk, 'HÖHE 45–760 M'],
          [flight.aclsCorridorOk, 'KORRIDOR 0.9–7.0 KM'],
        ]
      : [
          [flight.aclsGearHookOk, 'FAHRWERK + HAKEN'],
          [flight.aclsSpeedOk, 'SPEED < 220 KTS'],
          [flight.aclsAltOk, 'HÖHE 150–2500 FT'],
          [flight.aclsCorridorOk, 'KORRIDOR 0.5–3.8 NM'],
        ];
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    for (let i = 0; i < rows.length; i++) {
      const [ok, label] = rows[i];
      const ry = by + 29 + i * 16;
      ctx.fillStyle = ok ? this.colCcip : '#f0a528';
      ctx.fillText(ok ? '[OK]' : '[--]', bx + 10, ry);
      ctx.fillStyle = ok ? '#f8fafc' : '#8b9bb0';
      ctx.fillText(label, bx + 44, ry);
    }
    ctx.restore();
  }

  private drawDeckServiceBar(
    ctx: CanvasRenderingContext2D,
    y: number,
    remainingSec: number,
    progress: number
  ): void {
    const bw = 348;
    const bh = 34;
    const bx = this.cssW * 0.5 - bw * 0.5;
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(9, 13, 19, 0.88)';
    ctx.fillRect(bx, y, bw, bh);
    ctx.strokeStyle = 'rgba(226, 236, 248, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, y, bw, bh);
    ctx.fillStyle = '#f0a528';
    ctx.fillRect(bx, y, 2, bh);
    ctx.fillRect(bx + bw - 2, y, 2, bh);

    ctx.fillStyle = 'rgba(240, 165, 40, 0.22)';
    ctx.fillRect(bx + 2, y + bh - 4, Math.max(0, (bw - 4) * progress), 3);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 13.5px "Barlow Condensed", "Bahnschrift", sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(
      `DECK-SERVICE: AUFMUNITIONIERUNG & REPARATUR — ${Math.ceil(remainingSec)}S`,
      this.cssW * 0.5,
      y + 12
    );
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#8b9bb0';
    ctx.fillText('[R] ÜBERSPRINGEN AUF KATAPULT 1', this.cssW * 0.5, y + 23);
    ctx.restore();
  }

  private drawBanner(
    ctx: CanvasRenderingContext2D,
    text: string,
    subText: string | null,
    color: string,
    y: number,
    alpha: number
  ): void {
    const isUrgent = color === HUD_RED;
    const tickColor = isUrgent ? '#e03e3e' : '#f0a528';

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowBlur = 0;
    ctx.font = '700 16px "Barlow Condensed", "Bahnschrift", sans-serif';
    const tw = ctx.measureText(text).width;
    let sw = 0;
    if (subText) {
      ctx.font = '600 10px "JetBrains Mono", monospace';
      sw = ctx.measureText(subText).width;
    }
    const bw = Math.max(tw + 38, sw + 34, 240);
    const bh = subText ? 42 : 28;
    const bx = this.cssW * 0.5 - bw * 0.5;
    const by = y - bh * 0.5;

    ctx.fillStyle = 'rgba(9, 13, 19, 0.86)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = isUrgent ? 'rgba(224, 62, 62, 0.55)' : 'rgba(226, 236, 248, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, by, bw, bh);

    // Sharp 2px vertical edge ticks (amber default, crimson urgent)
    ctx.fillStyle = tickColor;
    ctx.fillRect(bx, by, 2, bh);
    ctx.fillRect(bx + bw - 2, by, 2, bh);

    ctx.font = '700 16px "Barlow Condensed", "Bahnschrift", sans-serif';
    ctx.fillStyle = isUrgent ? '#fecaca' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.cssW * 0.5, subText ? y - 7 : y + 0.5);
    if (subText) {
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = isUrgent ? '#fca5a5' : '#94a3b8';
      ctx.fillText(subText, this.cssW * 0.5, y + 11);
    }
    ctx.restore();
  }

  /**
   * Renders crisp phase prompts & combat warnings (CAT 1 READY, STALL, WIRE TRAP, BOLTER,
   * MISSILE WARNING, WAVE CLEARED, SHOT DOWN).
   */
  private drawPhaseCallouts(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot,
    frame: { top: number; bottom: number; cx: number; cy: number; scale: number },
    elapsed: number,
    launchBlockedTimer: number,
    combat?: CombatHudSnapshot,
    allies?: AlliedHudSnapshot
  ): void {
    const pulse = 0.7 + 0.3 * Math.sin(elapsed * 7.5);
    const fastPulse = 0.55 + 0.45 * Math.sin(elapsed * 18.0);
    const bannerY = Math.max(46, Math.min(frame.top - 22, 118));

    if (flight.phase === 'CRASHED') {
      // Replaced by animated GTA-style HTML/CSS destruction overlay in Overlay.ts
      return;
    }

    // Compact ACLS Mode I 4-item approach checklist (<= 4.0 NM from CVN-76)
    if (flight.aclsInRange && flight.phase === 'AIRBORNE' && !flight.onDeck) {
      this.drawAclsChecklist(ctx, flight);
    }

    const hpVal = Math.round(flight.playerHealth);
    const fireTitle =
      hpVal === 50
        ? 'ENGINE FIRE — AIRFRAME 50% (1 HIT LEFT)'
        : `ENGINE FIRE — AIRFRAME ${hpVal}%`;

    if (combat?.missileWarning) {
      const warnY = Math.max(66, bannerY);
      const isMetric = this.units === 'METRIC';
      const distVal = isMetric
        ? `${(combat.nearestThreatDistM / 1000).toFixed(1)} KM`
        : `${(combat.nearestThreatDistM / 1852).toFixed(1)} NM`;
      const windowLbl = isMetric ? '3.7 KM' : '2.0 NM';
      const tag = this.getEnemyMissileTag(combat.nearestThreatKind, combat.nearestThreatIsSam);
      const prefix = `${tag} INBOUND`;
      const inCmWindow = combat.nearestThreatDistM <= 3704;
      const title = inCmWindow
        ? `${prefix} — ${distVal} — POP FLARES [${this.kFlares}] + BREAK!`
        : `${prefix} — ${distVal} (HOLD FLARES UNTIL < ${windowLbl})`;
      const sub = inCmWindow
        ? combat.playerBreakingHard
          ? `EVASIVE BREAK DETECTED — POP [${this.kFlares}] NOW!`
          : `TURN / BANK TO SPOOF — PULL > 2.1G OR BANK + POP [${this.kFlares}]!`
        : combat.nearestThreatIsSam
          ? `WAIT FOR <= ${windowLbl} WINDOW  ·  OR DROP < 40M SEA-SKIM`
          : `WAIT FOR <= ${windowLbl} WINDOW  ·  PREPARE BREAK TURN + [${this.kFlares}]`;
      this.drawBanner(ctx, title, sub, HUD_RED, warnY, fastPulse);
      if (flight.engineFire) {
        this.drawBanner(
          ctx,
          fireTitle,
          'SINGLE ENGINE (74% THRUST)  ·  RTB CVN-76 FOR REPAIR',
          HUD_AMBER,
          warnY + 54,
          pulse
        );
      }
      if (combat.navalNoticeTimer > 0 && combat.navalNoticeText) {
        const nCol =
          combat.navalNoticeKind === 'SUCCESS'
            ? this.colBase
            : combat.navalNoticeKind === 'INTERCEPT' || combat.navalNoticeKind === 'ALERT'
              ? HUD_RED
              : combat.navalNoticeKind === 'SUNK'
                ? HUD_CYAN
                : HUD_HARPOON;
        this.drawBanner(
          ctx,
          combat.navalNoticeText,
          null,
          nCol,
          warnY + (flight.engineFire ? 98 : 54),
          Math.min(1, combat.navalNoticeTimer)
        );
      }
      return;
    }

    let drewPrimaryBanner = false;
    if (flight.engineFire) {
      drewPrimaryBanner = true;
      this.drawBanner(
        ctx,
        fireTitle,
        'SINGLE ENGINE (74% THRUST)  ·  RTB CVN-76 FOR REPAIR',
        HUD_RED,
        bannerY,
        pulse
      );
    } else if (flight.phase === 'DECK_READY') {
      drewPrimaryBanner = true;
      if (flight.throttle >= 0.85) {
        this.drawBanner(ctx, `CAT 1 READY — PRESS [${this.kFire}] TO LAUNCH`, null, this.colBase, bannerY, pulse);
      } else if (launchBlockedTimer > 0) {
        this.drawBanner(
          ctx,
          `HOLD [${this.kThrUp}] OR SCROLL WHEEL TO >=85% AB FIRST`,
          `CURRENT THROTTLE: ${Math.round(flight.throttle * 100)}%`,
          HUD_AMBER,
          bannerY,
          1
        );
      } else {
        this.drawBanner(
          ctx,
          `CAT 1 HOOKED — HOLD [${this.kThrUp}] / WHEEL TO >=85% AB`,
          `THROTTLE ${Math.round(flight.throttle * 100)}%  ·  [${this.kThrIdle}] IDLE  ·  [${this.kFire}] LAUNCH`,
          this.colBaseSoft,
          bannerY,
          0.92
        );
      }
    } else if (flight.phase === 'CAT_LAUNCH') {
      drewPrimaryBanner = true;
      const isMetric = this.units === 'METRIC';
      const catSpd = isMetric
        ? `${Math.round(flight.airspeedKts * 1.852)} KM/H`
        : `${Math.round(flight.airspeedKts)} KTS`;
      this.drawBanner(
        ctx,
        `CATAPULT 1 LAUNCH // ${catSpd}`,
        null,
        HUD_AMBER,
        bannerY,
        1
      );
    } else if (flight.phase === 'TRAPPED' && flight.trappedWire !== null) {
      drewPrimaryBanner = true;
      const grade =
        flight.trappedWire === 3
          ? 'OK 3-WIRE! PERFECT TRAP'
          : flight.trappedWire === 1
            ? '1-WIRE (LOW) — SAFE RECOVERY'
            : `${flight.trappedWire}-WIRE — GOOD RECOVERY`;
      if (flight.deckServiceActive && flight.deckServiceDuration > 0) {
        const rem = Math.max(0, flight.deckServiceTimer);
        const pct = THREE.MathUtils.clamp(1 - rem / flight.deckServiceDuration, 0, 1);
        this.drawBanner(
          ctx,
          `TRAPPED — ${flight.trappedWire} WIRE!  (${grade})`,
          null,
          HUD_CYAN,
          bannerY,
          1
        );
        this.drawDeckServiceBar(ctx, bannerY + 42, rem, pct);
      } else {
        this.drawBanner(
          ctx,
          `TRAPPED — ${flight.trappedWire} WIRE!`,
          `${grade}  ·  REARM & REPAIR COMPLETE  ·  [R] CAT 1`,
          HUD_CYAN,
          bannerY,
          1
        );
      }
    } else if (flight.bolterTimer > 0) {
      drewPrimaryBanner = true;
      this.drawBanner(ctx, 'BOLTER! BOLTER! — APPLY FULL POWER', null, HUD_AMBER, bannerY, pulse);
    } else if (flight.stallWarning) {
      drewPrimaryBanner = true;
      this.drawBanner(ctx, 'STALL WARNING — LOWER NOSE / ADD POWER', null, HUD_RED, bannerY, pulse);
    } else if (flight.aclsEngaged) {
      drewPrimaryBanner = true;
      this.drawBanner(
        ctx,
        'ACLS MODE I ENGAGED',
        `3.5° GLIDESLOPE TO WIRE #3  ·  [${this.kAcls}] OR STICK FOR WAVE-OFF`,
        HUD_CYAN,
        bannerY,
        1
      );
    } else if (flight.aclsReady) {
      drewPrimaryBanner = true;
      this.drawBanner(
        ctx,
        `ACLS READY — PRESS [${this.kAcls}] AUTOLAND`,
        'ALL 4 APPROACH CHECKS GREEN',
        this.colCcip,
        bannerY,
        pulse
      );
    }

    let bannerOffset = drewPrimaryBanner ? 54 : 0;
    if (combat && combat.waveBannerTimer > 0 && combat.waveBannerText) {
      const waveCol = combat.waveBannerText.startsWith('COMBAT MODE')
        ? HUD_AIM9X
        : HUD_AIM120;
      this.drawBanner(
        ctx,
        combat.waveBannerText,
        null,
        waveCol,
        bannerY + bannerOffset,
        Math.min(1, combat.waveBannerTimer)
      );
      bannerOffset += 40;
    }

    if (combat && combat.fleetEnabled && combat.aliveShips === 0 && combat.fleetRespawnTimer > 0) {
      this.drawBanner(
        ctx,
        `FLEET DESTROYED — NEW CONVOY INBOUND IN ${Math.ceil(combat.fleetRespawnTimer)}s`,
        null,
        HUD_CYAN,
        bannerY + bannerOffset,
        0.95
      );
      bannerOffset += 40;
    }

    if (combat && combat.navalNoticeTimer > 0 && combat.navalNoticeText) {
      const nCol =
        combat.navalNoticeKind === 'SUCCESS'
          ? this.colBase
          : combat.navalNoticeKind === 'INTERCEPT' || combat.navalNoticeKind === 'ALERT'
            ? HUD_RED
            : combat.navalNoticeKind === 'SUNK'
              ? HUD_CYAN
              : HUD_HARPOON;
      this.drawBanner(
        ctx,
        combat.navalNoticeText,
        null,
        nCol,
        bannerY + bannerOffset,
        Math.min(1, combat.navalNoticeTimer)
      );
      bannerOffset += 38;
    }

    if (allies && allies.radioTimer > 0 && allies.radioText) {
      this.drawBanner(
        ctx,
        allies.radioText,
        null,
        HUD_CYAN,
        bannerY + bannerOffset,
        Math.min(1, allies.radioTimer)
      );
    }
  }

  private drawDamageVignette(ctx: CanvasRenderingContext2D, timer: number): void {
    const a = THREE.MathUtils.clamp((timer / 0.75) * 0.42, 0, 0.45);
    const cx = this.cssW * 0.5;
    const cy = this.cssH * 0.5;
    const outerR = Math.hypot(cx, cy);
    const grad = ctx.createRadialGradient(cx, cy, outerR * 0.35, cx, cy, outerR);
    grad.addColorStop(0, 'rgba(255, 20, 20, 0)');
    grad.addColorStop(1, `rgba(255, 24, 24, ${a.toFixed(3)})`);
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.cssW, this.cssH);
    ctx.restore();
  }

  private drawGTunnelVignette(ctx: CanvasRenderingContext2D, gTunnelFactor: number): void {
    const gScale = this.gEffects === 'REDUCED' ? 0.45 : 1.0;
    const intensity = THREE.MathUtils.clamp(gTunnelFactor * gScale, 0, 1);
    if (intensity <= 0.01) return;
    const cx = this.cssW * 0.5;
    const cy = this.cssH * 0.5;
    const outerR = Math.hypot(cx, cy);
    const innerR = outerR * THREE.MathUtils.lerp(0.58, 0.24, intensity);
    const edgeAlpha = THREE.MathUtils.clamp(intensity * 0.92, 0, 0.92);
    const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
    grad.addColorStop(0, 'rgba(2, 4, 8, 0)');
    grad.addColorStop(0.62, `rgba(2, 4, 8, ${(edgeAlpha * 0.58).toFixed(3)})`);
    grad.addColorStop(1, `rgba(2, 4, 8, ${edgeAlpha.toFixed(3)})`);
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.cssW, this.cssH);
    ctx.restore();
  }

  private drawMouseAimReticle(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    aircraftPos: THREE.Vector3,
    lookCtx: FreeLookHudContext,
    boreX: number,
    boreY: number
  ): void {
    this.tmpWorldPt.copy(aircraftPos).addScaledVector(lookCtx.mouseAimDirWorld, 12000);
    this.tmpProj.copy(this.tmpWorldPt).project(camera);
    if (this.tmpProj.z >= 1) return;

    const mx = THREE.MathUtils.clamp((this.tmpProj.x * 0.5 + 0.5) * this.cssW, 24, this.cssW - 24);
    const my = THREE.MathUtils.clamp((-this.tmpProj.y * 0.5 + 0.5) * this.cssH, 24, this.cssH - 24);
    const r = 16;

    ctx.save();
    ctx.shadowBlur = 0;
    ctx.lineCap = 'round';

    const dx = mx - boreX;
    const dy = my - boreY;
    const dist = Math.hypot(dx, dy);
    if (dist > 24) {
      const ux = dx / dist;
      const uy = dy / dist;
      ctx.globalAlpha = 0.45 * this.hudOpacity;
      ctx.setLineDash([4, 5]);
      if (this.contrastOutline) {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(boreX + ux * 18, boreY + uy * 18);
        ctx.lineTo(mx - ux * 20, my - uy * 20);
        ctx.stroke();
      }
      ctx.strokeStyle = this.colBase;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(boreX + ux * 18, boreY + uy * 18);
      ctx.lineTo(mx - ux * 20, my - uy * 20);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.globalAlpha = this.hudOpacity;
    const drawRing = () => {
      for (let i = 0; i < 4; i++) {
        const a0 = i * Math.PI * 0.5 + 0.24;
        const a1 = (i + 1) * Math.PI * 0.5 - 0.24;
        ctx.beginPath();
        ctx.arc(mx, my, r, a0, a1);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(mx - r - 5, my);
      ctx.lineTo(mx - r, my);
      ctx.moveTo(mx + r, my);
      ctx.lineTo(mx + r + 5, my);
      ctx.moveTo(mx, my - r - 5);
      ctx.lineTo(mx, my - r);
      ctx.moveTo(mx, my + r);
      ctx.lineTo(mx, my + r + 5);
      ctx.stroke();
    };
    if (this.contrastOutline) {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.82)';
      ctx.lineWidth = 3.4;
      drawRing();
    }
    ctx.strokeStyle = this.colBase;
    ctx.lineWidth = 1.5;
    drawRing();

    ctx.beginPath();
    ctx.arc(mx, my, 2.0, 0, Math.PI * 2);
    ctx.fillStyle = this.colBase;
    ctx.fill();
    ctx.restore();
  }

  /**
   * Draws active weapon reticle:
   * - GUN: boresight cross + dynamic EEGS lead-computing pipper (<= 1.8 km)
   * - AIM-9X: true-angle IR seeker circle (JHMCS off-boresight & HUD) + lock state
   * - AIM-120: forward radar ASE circle + steering cue dot
   */
  private drawWeaponReticle(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    combat: CombatHudSnapshot,
    frame: { left: number; top: number; right: number; bottom: number; cx: number; cy: number; scale: number },
    boreX: number,
    boreY: number,
    isJhmcs: boolean,
    elapsed: number
  ): void {
    const s = frame.scale;
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const pxPerRad = (this.cssH * 0.5) / Math.tan(fovRad * 0.5);

    ctx.save();
    if (combat.weaponMode === 'GUN') {
      // Small fixed gun boresight cross on forward HUD
      if (!isJhmcs) {
        ctx.strokeStyle = this.colBaseSoft;
        ctx.lineWidth = 1.2 * s;
        ctx.beginPath();
        ctx.moveTo(boreX - 6 * s, boreY);
        ctx.lineTo(boreX + 6 * s, boreY);
        ctx.moveTo(boreX, boreY - 6 * s);
        ctx.lineTo(boreX, boreY + 6 * s);
        ctx.stroke();
      }

      // Dynamic EEGS lead-computing gun pipper when bandit locked <= 1.8 km
      if (combat.eegsValid) {
        this.tmpWorldPt.set(combat.eegsLeadPos.x, combat.eegsLeadPos.y, combat.eegsLeadPos.z);
        this.tmpInvCamQuat.copy(camera.quaternion).invert();
        this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
        if (this.tmpCamLocal.z < -1.0) {
          this.tmpProj.copy(this.tmpWorldPt).project(camera);
          const lx = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
          const ly = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;

          // Subtle dashed line connecting pipper to target
          this.tmpWorldPt.set(combat.lockedPos.x, combat.lockedPos.y, combat.lockedPos.z);
          this.tmpProj.copy(this.tmpWorldPt).project(camera);
          const tx = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
          const ty = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;

          const pipR = 14 * s;
          const rngFrac = THREE.MathUtils.clamp((combat.lockedDistanceM - 200) / 1600, 0, 1);
          const col = combat.shootCue ? this.colBase : this.colLock;

          ctx.strokeStyle = col;
          ctx.fillStyle = col;
          ctx.lineWidth = 1.4 * s;
          ctx.setLineDash([3 * s, 3 * s]);
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.setLineDash([]);

          // Pipper circle & shrinking range closure arc
          ctx.beginPath();
          ctx.arc(lx, ly, pipR, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * rngFrac);
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(lx, ly, 2.3 * s, 0, Math.PI * 2);
          ctx.fill();

          if (combat.shootCue) {
            ctx.font = this.getFont(700, Math.max(8, Math.round(9 * s)));
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.fillText('IN RNG', lx, ly - pipR - 3 * s);
          }
        }
      }
    } else if (combat.weaponMode === 'AIM-9X') {
      const sx = isJhmcs ? this.cssW * 0.5 : boreX;
      const sy = isJhmcs ? this.cssH * 0.5 : boreY;
      const locked = combat.irSeekerLocked && combat.lockedBanditId !== null;

      if (locked) {
        // Snap tight solid seeker circle directly onto the locked bandit diamond
        let lx = sx;
        let ly = sy;
        this.tmpWorldPt.set(combat.lockedPos.x, combat.lockedPos.y, combat.lockedPos.z);
        this.tmpInvCamQuat.copy(camera.quaternion).invert();
        this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
        if (this.tmpCamLocal.z < -1.0) {
          this.tmpProj.copy(this.tmpWorldPt).project(camera);
          lx = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
          ly = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
        }
        const lockR = 17 * s;
        const tickLen = 4.5 * s;
        const draw9xLock = () => {
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(lx, ly, lockR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(lx - lockR, ly);
          ctx.lineTo(lx - lockR + tickLen, ly);
          ctx.moveTo(lx + lockR, ly);
          ctx.lineTo(lx + lockR - tickLen, ly);
          ctx.moveTo(lx, ly - lockR);
          ctx.lineTo(lx, ly - lockR + tickLen);
          ctx.moveTo(lx, ly + lockR);
          ctx.lineTo(lx, ly + lockR - tickLen);
          ctx.stroke();
        };
        if (this.contrastOutline) {
          ctx.shadowBlur = 0;
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.82)';
          ctx.lineWidth = 4.1 * s;
          draw9xLock();
        }
        ctx.strokeStyle = this.colLock;
        ctx.fillStyle = this.colLock;
        this.applyHudShadow(ctx, this.colLockShadow, 7);
        ctx.lineWidth = 2.2 * s;
        draw9xLock();
      } else {
        // Compact dashed IR seeker circle (follows JHMCS head-look when off-boresight)
        const maxFrameR = Math.max(22 * s, (frame.bottom - frame.top) * 0.16);
        const seekerR = THREE.MathUtils.clamp(
          Math.tan(THREE.MathUtils.degToRad(6.5)) * pxPerRad,
          22 * s,
          Math.min(54 * s, maxFrameR)
        );
        const col = combat.irGimbalLimited ? HUD_AMBER : this.colLock;
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        this.applyHudShadow(ctx, this.colLockShadow, 5);
        ctx.lineWidth = 1.65 * s;
        ctx.setLineDash([5 * s, 4 * s]);
        ctx.beginPath();
        ctx.arc(sx, sy, seekerR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Center IR aiming dot
        ctx.beginPath();
        ctx.arc(sx, sy, 1.8 * s, 0, Math.PI * 2);
        ctx.fill();

        // Small IR tag underneath seeker circle
        ctx.font = this.getFont(700, Math.max(8, Math.round(9.5 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('IR', sx, sy + seekerR + 4 * s);

        if (combat.irGimbalLimited && isJhmcs) {
          ctx.textBaseline = 'bottom';
          ctx.fillText('GIMBAL >70°', sx, sy - seekerR - 5 * s);
        }
      }
    } else if (combat.weaponMode === 'AIM-120') {
      if (isJhmcs) {
        // Clear cue in helmet sight that AIM-120 uses forward nose boresight radar
        ctx.fillStyle = this.colLock;
        this.applyHudShadow(ctx, this.colLockShadow, 5);
        ctx.font = this.getFont(700, Math.max(8.5, Math.round(10 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('120 RDR BVR · LOOK FWD', this.cssW * 0.5, this.cssH * 0.5 + 108);
      } else {
        // Large solid BVR radar ASE circle centered on nose boresight
        const maxFrameR = Math.min(
          (frame.right - frame.left) * 0.235,
          (frame.bottom - frame.top) * 0.31
        );
        const aseR = THREE.MathUtils.clamp(
          Math.tan(THREE.MathUtils.degToRad(16.5)) * pxPerRad,
          48 * s,
          Math.min(138 * s, maxFrameR)
        );
        ctx.strokeStyle = this.colLock;
        ctx.fillStyle = this.colLock;
        this.applyHudShadow(ctx, this.colLockShadow, 6);
        ctx.lineWidth = (combat.lockedInRange ? 2.1 : 1.5) * s;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(boreX, boreY, aseR, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle cardinal ticks around the ASE circle rim
        ctx.lineWidth = 1.3 * s;
        ctx.beginPath();
        ctx.moveTo(boreX - aseR - 4 * s, boreY);
        ctx.lineTo(boreX - aseR + 3 * s, boreY);
        ctx.moveTo(boreX, boreY - aseR - 4 * s);
        ctx.lineTo(boreX, boreY - aseR + 3 * s);
        ctx.moveTo(boreX, boreY + aseR - 3 * s);
        ctx.lineTo(boreX, boreY + aseR + 4 * s);
        ctx.stroke();

        // RDR BVR tag below ASE circle
        ctx.font = this.getFont(700, Math.max(8, Math.round(9.5 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('RDR BVR', boreX, boreY + aseR + 5 * s);

        // Vertical max/min range bar (18 KM) on right edge of ASE circle
        const barX = boreX + aseR + 8 * s;
        const barHalfH = aseR * 0.72;
        const barTop = boreY - barHalfH;
        const barBot = boreY + barHalfH;
        const barH = barBot - barTop;

        ctx.strokeStyle = this.colLock;
        ctx.lineWidth = 1.3 * s;
        ctx.beginPath();
        ctx.moveTo(barX, barTop);
        ctx.lineTo(barX, barBot);
        // Top Rmax (18 KM) tick
        ctx.moveTo(barX - 3 * s, barTop);
        ctx.lineTo(barX + 6 * s, barTop);
        // Rne (~10 KM) tick
        const rneY = barBot - barH * (10 / 18);
        ctx.moveTo(barX, rneY);
        ctx.lineTo(barX + 5 * s, rneY);
        // Rmin (~1.5 KM) tick
        const rminY = barBot - barH * (1.5 / 18);
        ctx.moveTo(barX - 2 * s, rminY);
        ctx.lineTo(barX + 5 * s, rminY);
        ctx.stroke();

        // 18 KM scale label
        ctx.font = this.getFont(700, Math.max(7.5, Math.round(8.5 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText('18 KM', barX + 2 * s, barTop - 3 * s);

        if (combat.lockedBanditId !== null) {
          // Live target range caret along the 0-18 KM scale
          const rngFrac = THREE.MathUtils.clamp(combat.lockedDistanceM / 18000, 0, 1);
          const caretY = THREE.MathUtils.lerp(barBot, barTop, rngFrac);
          ctx.fillStyle = combat.lockedInRange ? this.colLock : HUD_AMBER;
          ctx.beginPath();
          ctx.moveTo(barX + 1 * s, caretY);
          ctx.lineTo(barX + 7 * s, caretY - 3.5 * s);
          ctx.lineTo(barX + 7 * s, caretY + 3.5 * s);
          ctx.closePath();
          ctx.fill();

          // Steering cue dot inside ASE circle when locked in front of camera
          if (combat.lockedInRange) {
            this.tmpWorldPt.set(combat.lockedPos.x, combat.lockedPos.y, combat.lockedPos.z);
            this.tmpInvCamQuat.copy(camera.quaternion).invert();
            this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
            if (this.tmpCamLocal.z < -1.0) {
              this.tmpProj.copy(this.tmpWorldPt).project(camera);
              const tx = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
              const ty = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
              const dx = tx - boreX;
              const dy = ty - boreY;
              const d = Math.hypot(dx, dy);
              const clampD = Math.min(d, aseR * 0.9);
              const dotX = d > 1 ? boreX + (dx / d) * clampD : boreX;
              const dotY = d > 1 ? boreY + (dy / d) * clampD : boreY;
              ctx.fillStyle = combat.shootCue ? this.colLock : HUD_AMBER;
              ctx.beginPath();
              ctx.arc(dotX, dotY, 4.0 * s, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
    } else if (combat.weaponMode === 'HARPOON') {
      if (isJhmcs) {
        ctx.fillStyle = this.colLock;
        this.applyHudShadow(ctx, this.colLockShadow, 5);
        ctx.font = this.getFont(700, Math.max(8.5, Math.round(10 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('HARPOON · LOOK FWD', this.cssW * 0.5, this.cssH * 0.5 + 108);
      } else {
        const br = Math.min(54 * s, (frame.right - frame.left) * 0.16);
        const corner = 12 * s;
        ctx.strokeStyle = this.colLock;
        ctx.fillStyle = this.colLock;
        this.applyHudShadow(ctx, this.colLockShadow, 6);
        ctx.lineWidth = (combat.lockedShipInRange ? 2.1 : 1.5) * s;
        ctx.setLineDash([]);
        // Corner anti-ship search brackets
        ctx.beginPath();
        ctx.moveTo(boreX - br, boreY - br + corner);
        ctx.lineTo(boreX - br, boreY - br);
        ctx.lineTo(boreX - br + corner, boreY - br);
        ctx.moveTo(boreX + br - corner, boreY - br);
        ctx.lineTo(boreX + br, boreY - br);
        ctx.lineTo(boreX + br, boreY - br + corner);
        ctx.moveTo(boreX - br, boreY + br - corner);
        ctx.lineTo(boreX - br, boreY + br);
        ctx.lineTo(boreX - br + corner, boreY + br);
        ctx.moveTo(boreX + br - corner, boreY + br);
        ctx.lineTo(boreX + br, boreY + br);
        ctx.lineTo(boreX + br, boreY + br - corner);
        ctx.stroke();

        ctx.font = this.getFont(700, Math.max(8, Math.round(9.5 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('24 KM SEA-SKIM', boreX, boreY + br + 5 * s);
      }
    } else if (combat.weaponMode === 'MK-83' && combat.ccipValid && !isJhmcs) {
      // Custom-colored CCIP Bomb Fall Line with optional dark contrast outline
      const fpmX = this.lastVelVecX;
      const fpmY = this.lastVelVecY;
      this.tmpWorldPt.set(combat.ccipImpactPos.x, combat.ccipImpactPos.y, combat.ccipImpactPos.z);
      this.tmpInvCamQuat.copy(camera.quaternion).invert();
      this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);

      let ix = fpmX;
      let iy = frame.bottom + 240;
      const inFront = this.tmpCamLocal.z < -1.0;
      if (inFront) {
        this.tmpProj.copy(this.tmpWorldPt).project(camera);
        ix = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
        iy = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
      }

      const pad = 14 * s;
      const onGlass =
        inFront &&
        ix >= frame.left + pad &&
        ix <= frame.right - pad &&
        iy >= frame.top + pad &&
        iy <= frame.bottom - pad;

      ctx.shadowBlur = 0;
      ctx.fillStyle = this.colCcip;

      if (onGlass) {
        const pr = 12 * s;
        const drawMk83Path = () => {
          ctx.beginPath();
          ctx.moveTo(fpmX, fpmY + 7 * s);
          ctx.lineTo(ix, iy);
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(ix, iy, pr, 0, Math.PI * 2);
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(ix - pr - 6 * s, iy);
          ctx.lineTo(ix - pr + 3 * s, iy);
          ctx.moveTo(ix + pr - 3 * s, iy);
          ctx.lineTo(ix + pr + 6 * s, iy);
          ctx.moveTo(ix, iy - pr - 6 * s);
          ctx.lineTo(ix, iy - pr + 3 * s);
          ctx.moveTo(ix, iy + pr - 3 * s);
          ctx.lineTo(ix, iy + pr + 6 * s);
          ctx.stroke();
        };

        ctx.setLineDash([]);
        if (this.contrastOutline) {
          ctx.strokeStyle = HUD_CCIP_OUTLINE;
          ctx.lineWidth = 3.85 * s;
          drawMk83Path();
        }
        ctx.strokeStyle = this.colCcip;
        ctx.lineWidth = 1.85 * s;
        drawMk83Path();

        if (this.contrastOutline) {
          ctx.beginPath();
          ctx.arc(ix, iy, 2.5 * s, 0, Math.PI * 2);
          ctx.fillStyle = HUD_CCIP_OUTLINE;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(ix, iy, 1.8 * s, 0, Math.PI * 2);
        ctx.fillStyle = this.colCcip;
        ctx.fill();

        const lbl = `CCIP ${combat.ccipTimeOfFlight.toFixed(1)}S`;
        ctx.font = this.getFont(700, Math.max(8, Math.round(9.5 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        if (this.contrastOutline) {
          ctx.strokeStyle = HUD_CCIP_OUTLINE;
          ctx.lineWidth = 3.0 * s;
          ctx.strokeText(lbl, ix, iy + pr + 7 * s);
        }
        ctx.fillStyle = this.colCcip;
        ctx.fillText(lbl, ix, iy + pr + 7 * s);
      } else {
        // Dashed Bomb Fall Line down toward bottom edge of HUD glass (pitch down onto target!)
        const dx = ix - fpmX;
        const dy = Math.max(20, iy - fpmY);
        const targetEdgeY = frame.bottom - 22 * s;
        const frac = THREE.MathUtils.clamp((targetEdgeY - fpmY) / dy, 0.1, 1.0);
        const ex = THREE.MathUtils.clamp(fpmX + dx * frac, frame.left + 20 * s, frame.right - 20 * s);
        const ey = fpmY + dy * frac;

        ctx.setLineDash([6 * s, 5 * s]);
        if (this.contrastOutline) {
          ctx.strokeStyle = HUD_CCIP_OUTLINE;
          ctx.lineWidth = 3.6 * s;
          ctx.beginPath();
          ctx.moveTo(fpmX, fpmY + 7 * s);
          ctx.lineTo(ex, ey);
          ctx.stroke();
        }
        ctx.strokeStyle = this.colCcip;
        ctx.lineWidth = 1.6 * s;
        ctx.beginPath();
        ctx.moveTo(fpmX, fpmY + 7 * s);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);

        if (this.contrastOutline) {
          ctx.strokeStyle = HUD_CCIP_OUTLINE;
          ctx.lineWidth = 4.0 * s;
          ctx.beginPath();
          ctx.moveTo(ex - 14 * s, ey);
          ctx.lineTo(ex + 14 * s, ey);
          ctx.stroke();
        }
        ctx.strokeStyle = this.colCcip;
        ctx.lineWidth = 2.0 * s;
        ctx.beginPath();
        ctx.moveTo(ex - 14 * s, ey);
        ctx.lineTo(ex + 14 * s, ey);
        ctx.stroke();

        ctx.font = this.getFont(700, Math.max(8, Math.round(9.5 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        if (this.contrastOutline) {
          ctx.strokeStyle = HUD_CCIP_OUTLINE;
          ctx.lineWidth = 3.0 * s;
          ctx.strokeText('CCIP ↓', ex, ey + 4 * s);
        }
        ctx.fillStyle = this.colCcip;
        ctx.fillText('CCIP ↓', ex, ey + 4 * s);
      }
    } else if (combat.weaponMode === 'ZUNI' && combat.zuniCcipValid && !isJhmcs) {
      // Custom-colored LAU-10 ZUNI 127mm Rocket CCIP Pipper
      this.tmpWorldPt.set(
        combat.zuniCcipImpactPos.x,
        combat.zuniCcipImpactPos.y,
        combat.zuniCcipImpactPos.z
      );
      this.tmpInvCamQuat.copy(camera.quaternion).invert();
      this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);

      if (this.tmpCamLocal.z < -1.0) {
        this.tmpProj.copy(this.tmpWorldPt).project(camera);
        let ix = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
        let iy = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
        const pad = 16 * s;
        ix = THREE.MathUtils.clamp(ix, frame.left + pad, frame.right - pad);
        iy = THREE.MathUtils.clamp(iy, frame.top + pad, frame.bottom - pad);

        const pr = 11 * s;
        const drawZuniPath = () => {
          ctx.beginPath();
          ctx.arc(ix, iy, pr, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(ix - pr - 5 * s, iy);
          ctx.lineTo(ix - pr + 3 * s, iy);
          ctx.moveTo(ix + pr - 3 * s, iy);
          ctx.lineTo(ix + pr + 5 * s, iy);
          ctx.moveTo(ix, iy - pr - 5 * s);
          ctx.lineTo(ix, iy - pr + 3 * s);
          ctx.moveTo(ix, iy + pr - 3 * s);
          ctx.lineTo(ix, iy + pr + 5 * s);
          ctx.stroke();
        };

        ctx.shadowBlur = 0;
        if (Math.hypot(ix - boreX, iy - boreY) > 18 * s) {
          ctx.setLineDash([4 * s, 4 * s]);
          if (this.contrastOutline) {
            ctx.strokeStyle = HUD_CCIP_OUTLINE;
            ctx.lineWidth = 3.0 * s;
            ctx.beginPath();
            ctx.moveTo(boreX, boreY);
            ctx.lineTo(ix, iy);
            ctx.stroke();
          }
          ctx.strokeStyle = this.colCcip;
          ctx.lineWidth = 1.15 * s;
          ctx.beginPath();
          ctx.moveTo(boreX, boreY);
          ctx.lineTo(ix, iy);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        if (this.contrastOutline) {
          ctx.strokeStyle = HUD_CCIP_OUTLINE;
          ctx.lineWidth = 3.85 * s;
          drawZuniPath();
        }
        ctx.strokeStyle = this.colCcip;
        ctx.lineWidth = 1.85 * s;
        drawZuniPath();

        if (this.contrastOutline) {
          ctx.beginPath();
          ctx.arc(ix, iy, 2.4 * s, 0, Math.PI * 2);
          ctx.fillStyle = HUD_CCIP_OUTLINE;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(ix, iy, 1.7 * s, 0, Math.PI * 2);
        ctx.fillStyle = this.colCcip;
        ctx.fill();

        const rngLabel = `ZUNI ${Math.round(combat.zuniCcipRangeM)}M`;
        ctx.font = this.getFont(700, Math.max(8, Math.round(9 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        if (this.contrastOutline) {
          ctx.strokeStyle = HUD_CCIP_OUTLINE;
          ctx.lineWidth = 3.0 * s;
          ctx.strokeText(rngLabel, ix, iy + pr + 6 * s);
        }
        ctx.fillStyle = this.colCcip;
        ctx.fillText(rngLabel, ix, iy + pr + 6 * s);
      }
    }
    ctx.restore();
    void elapsed;
  }

  /**
   * Projects live hostile bandits (diamond/locked target box with NM, Vc closure, SHOOT cue)
   * and incoming enemy missiles (flashing red threat triangle), clamping off-screen targets
   * to the HUD/JHMCS perimeter with a directional arrow.
   */
  private drawCombatTargets(
    ctx: CanvasRenderingContext2D,
    camera: THREE.PerspectiveCamera,
    combat: CombatHudSnapshot,
    frame: { left: number; top: number; right: number; bottom: number; cx: number; cy: number; scale: number },
    elapsed: number,
    allies?: AlliedHudSnapshot
  ): void {
    const s = frame.scale;
    const margin = 20 * s;
    const minX = frame.left + margin;
    const maxX = frame.right - margin;
    const minY = frame.top + margin + 16 * s;
    const maxY = frame.bottom - margin - 20 * s;
    const halfW = (maxX - minX) * 0.5;
    const halfH = (maxY - minY) * 0.5;
    const fcx = (minX + maxX) * 0.5;
    const fcy = (minY + maxY) * 0.5;

    this.tmpInvCamQuat.copy(camera.quaternion).invert();

    const p = this.tmpTargetProj;
    const isMetric = this.units === 'METRIC';
    const distUnit = isMetric ? 'KM' : 'NM';
    const distMul = isMetric ? 1.852 : 1.0;
    ctx.save();
    // 1. Hostile Bandits
    for (let i = 0; i < combat.bandits.length; i++) {
      const b = combat.bandits[i];
      if (!b.active) continue;
      this.projectTargetPoint(b.x, b.y, b.z, camera, frame, minX, maxX, minY, maxY, halfW, halfH, fcx, fcy);
      const distNm = camera.position.distanceTo(this.tmpWorldPt) / 1852;
      const isLocked = combat.lockedBanditId === b.id;

      if (isLocked) {
        const isAim9xLock = combat.weaponMode === 'AIM-9X' && combat.irSeekerLocked;
        const isAim120Lock = combat.weaponMode === 'AIM-120';
        const boxCol = isAim9xLock
          ? this.colLock
          : isAim120Lock
            ? this.colLock
            : combat.shootCue
              ? this.colBase
              : this.colLock;
        const r = isAim9xLock ? 10 * s : 12 * s;
        const labelPad = isAim9xLock ? 18 * s : r;
        ctx.strokeStyle = boxCol;
        ctx.fillStyle = boxCol;
        this.applyHudShadow(ctx, boxCol, isAim9xLock || isAim120Lock ? 6 : 4);
        ctx.lineWidth = (isAim9xLock || isAim120Lock ? 2.1 : 1.9) * s;

        if (isAim9xLock) {
          // Target diamond centered neatly inside the snapped IR seeker circle
          ctx.beginPath();
          ctx.moveTo(p.drawX, p.drawY - r);
          ctx.lineTo(p.drawX + r, p.drawY);
          ctx.lineTo(p.drawX, p.drawY + r);
          ctx.lineTo(p.drawX - r, p.drawY);
          ctx.closePath();
          ctx.stroke();
        } else {
          ctx.strokeRect(p.drawX - r, p.drawY - r, r * 2, r * 2);
          if (isAim120Lock) {
            // Subtle corner reinforcement ticks for BVR radar lock box
            const tick = 4.5 * s;
            ctx.beginPath();
            ctx.moveTo(p.drawX - r - 2 * s, p.drawY - r + tick);
            ctx.lineTo(p.drawX - r - 2 * s, p.drawY - r - 2 * s);
            ctx.lineTo(p.drawX - r + tick, p.drawY - r - 2 * s);
            ctx.moveTo(p.drawX + r + 2 * s, p.drawY - r + tick);
            ctx.lineTo(p.drawX + r + 2 * s, p.drawY - r - 2 * s);
            ctx.lineTo(p.drawX + r - tick, p.drawY - r - 2 * s);
            ctx.moveTo(p.drawX - r - 2 * s, p.drawY + r - tick);
            ctx.lineTo(p.drawX - r - 2 * s, p.drawY + r + 2 * s);
            ctx.lineTo(p.drawX - r + tick, p.drawY + r + 2 * s);
            ctx.moveTo(p.drawX + r + 2 * s, p.drawY + r - tick);
            ctx.lineTo(p.drawX + r + 2 * s, p.drawY + r + 2 * s);
            ctx.lineTo(p.drawX + r - tick, p.drawY + r + 2 * s);
            ctx.stroke();
          }
        }

        if (p.offFrame) {
          const ang = Math.atan2(p.sy - frame.cy, p.sx - frame.cx);
          ctx.save();
          ctx.translate(p.drawX + Math.cos(ang) * (labelPad + 6 * s), p.drawY + Math.sin(ang) * (labelPad + 6 * s));
          ctx.rotate(ang);
          ctx.beginPath();
          ctx.moveTo(6 * s, 0);
          ctx.lineTo(-3 * s, -4 * s);
          ctx.lineTo(-3 * s, 4 * s);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        ctx.font = this.getFont(700, Math.max(8, Math.round(9.5 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const vcSign = combat.lockedClosureKts >= 0 ? '+' : '';
        const vcVal = isMetric
          ? Math.round(combat.lockedClosureKts * 1.852)
          : Math.round(combat.lockedClosureKts);
        ctx.fillText(
          `${(combat.lockedDistanceNm * distMul).toFixed(1)}${distUnit}`,
          p.drawX,
          p.drawY + labelPad + 3 * s
        );
        if (!p.offFrame) {
          ctx.fillText(
            `Vc ${vcSign}${vcVal}`,
            p.drawX,
            p.drawY + labelPad + 14 * s
          );
        }

        ctx.textBaseline = 'bottom';
        const lockLabel = isAim9xLock ? 'IR LOCK' : isAim120Lock ? 'RDR LOCK' : null;
        if (lockLabel) {
          ctx.fillText(lockLabel, p.drawX, p.drawY - labelPad - 3 * s);
          if (combat.shootCue && Math.sin(elapsed * 16) > -0.3) {
            ctx.fillText('SHOOT', p.drawX, p.drawY - labelPad - 15 * s);
          }
        } else if (combat.shootCue && Math.sin(elapsed * 16) > -0.3) {
          ctx.fillText('SHOOT', p.drawX, p.drawY - labelPad - 3 * s);
        }
      } else {
        // Untracked / tracked hostile bandit diamond
        const r = 7 * s;
        ctx.strokeStyle = this.colEnemy;
        ctx.fillStyle = this.colEnemy;
        this.applyHudShadow(ctx, this.colEnemyShadow, 4);
        ctx.lineWidth = 1.45 * s;
        ctx.beginPath();
        ctx.moveTo(p.drawX, p.drawY - r);
        ctx.lineTo(p.drawX + r, p.drawY);
        ctx.lineTo(p.drawX, p.drawY + r);
        ctx.lineTo(p.drawX - r, p.drawY);
        ctx.closePath();
        ctx.stroke();

        if (p.offFrame) {
          const ang = Math.atan2(p.sy - frame.cy, p.sx - frame.cx);
          ctx.save();
          ctx.translate(p.drawX + Math.cos(ang) * (r + 5 * s), p.drawY + Math.sin(ang) * (r + 5 * s));
          ctx.rotate(ang);
          ctx.beginPath();
          ctx.moveTo(5 * s, 0);
          ctx.lineTo(-3 * s, -3 * s);
          ctx.lineTo(-3 * s, 3 * s);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        } else {
          ctx.font = this.getFont(600, Math.max(7.5, Math.round(8.5 * s)));
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(`${(distNm * distMul).toFixed(1)}`, p.drawX, p.drawY + r + 2 * s);
        }
      }
    }

    // 1b. Hostile Naval Surface Ships (distinct CV/DDG/FFG/CARGO shapes & custom enemy/lock color)
    if (combat.fleetEnabled) {
      for (let i = 0; i < combat.ships.length; i++) {
        const sh = combat.ships[i];
        if (!sh.active || sh.sinking) continue;
        this.projectTargetPoint(sh.x, sh.y, sh.z, camera, frame, minX, maxX, minY, maxY, halfW, halfH, fcx, fcy);
        const distNm = camera.position.distanceTo(this.tmpWorldPt) / 1852;
        const isLocked =
          (combat.weaponMode === 'HARPOON' || combat.weaponMode === 'MK-83' || combat.weaponMode === 'ZUNI') &&
          combat.lockedShipId === sh.id;
        const pCol = isLocked ? this.colLock : this.colEnemy;
        const dispCode = sh.shipClass === 'CARGO' ? 'CARGO' : sh.code;

        if (isLocked) {
          const r = 13 * s;
          const tick = 4.5 * s;
          ctx.strokeStyle = pCol;
          ctx.fillStyle = pCol;
          this.applyHudShadow(ctx, this.colLockShadow, 6);
          ctx.lineWidth = 2.1 * s;
          ctx.strokeRect(p.drawX - r, p.drawY - r, r * 2, r * 2);

          // Corner bracket reinforcement ticks
          ctx.beginPath();
          ctx.moveTo(p.drawX - r - 2.5 * s, p.drawY - r + tick);
          ctx.lineTo(p.drawX - r - 2.5 * s, p.drawY - r - 2.5 * s);
          ctx.lineTo(p.drawX - r + tick, p.drawY - r - 2.5 * s);
          ctx.moveTo(p.drawX + r + 2.5 * s, p.drawY - r + tick);
          ctx.lineTo(p.drawX + r + 2.5 * s, p.drawY - r - 2.5 * s);
          ctx.lineTo(p.drawX + r - tick, p.drawY - r - 2.5 * s);
          ctx.moveTo(p.drawX - r - 2.5 * s, p.drawY + r - tick);
          ctx.lineTo(p.drawX - r - 2.5 * s, p.drawY + r + 2.5 * s);
          ctx.lineTo(p.drawX - r + tick, p.drawY + r + 2.5 * s);
          ctx.moveTo(p.drawX + r + 2.5 * s, p.drawY + r - tick);
          ctx.lineTo(p.drawX + r + 2.5 * s, p.drawY + r + 2.5 * s);
          ctx.lineTo(p.drawX + r - tick, p.drawY + r + 2.5 * s);
          ctx.stroke();

          if (p.offFrame) {
            const ang = Math.atan2(p.sy - frame.cy, p.sx - frame.cx);
            ctx.save();
            ctx.translate(p.drawX + Math.cos(ang) * (r + 7 * s), p.drawY + Math.sin(ang) * (r + 7 * s));
            ctx.rotate(ang);
            ctx.beginPath();
            ctx.moveTo(6 * s, 0);
            ctx.lineTo(-3 * s, -4 * s);
            ctx.lineTo(-3 * s, 4 * s);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }

          ctx.font = this.getFont(700, Math.max(8, Math.round(9.2 * s)));
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(
            sh.shipClass === 'CV'
              ? `${dispCode} [TRÄGER · SAM+CIWS]`
              : `${dispCode} [${sh.threatTag}]`,
            p.drawX,
            p.drawY + r + 4 * s
          );
          ctx.fillText(
            `${(combat.lockedShipDistanceNm * distMul).toFixed(1)}${distUnit} · HP ${combat.lockedShipHpPct}%`,
            p.drawX,
            p.drawY + r + 15 * s
          );

          ctx.textBaseline = 'bottom';
          ctx.fillText('SHIP LOCK', p.drawX, p.drawY - r - 4 * s);
          if (combat.shipShootCue && Math.sin(elapsed * 16) > -0.3) {
            ctx.fillText('SHOOT', p.drawX, p.drawY - r - 16 * s);
          }
        } else {
          const r = 7.5 * s;
          ctx.strokeStyle = pCol;
          ctx.fillStyle = pCol;
          this.applyHudShadow(ctx, this.colEnemyShadow, 4);
          ctx.lineWidth = 1.5 * s;

          if (sh.shipClass === 'CV') {
            // Priority 0: hostile carrier diamond-star
            const rd = r * 1.25;
            const ri = r * 0.72;
            ctx.beginPath();
            ctx.moveTo(p.drawX, p.drawY - rd);
            ctx.lineTo(p.drawX + rd, p.drawY);
            ctx.lineTo(p.drawX, p.drawY + rd);
            ctx.lineTo(p.drawX - rd, p.drawY);
            ctx.closePath();
            ctx.stroke();
            ctx.strokeRect(p.drawX - ri, p.drawY - ri, ri * 2, ri * 2);
            ctx.beginPath();
            ctx.arc(p.drawX, p.drawY, 2.0 * s, 0, Math.PI * 2);
            ctx.fill();
          } else if (sh.shipClass === 'DDG') {
            // Priority 1: destroyer diamond-square
            ctx.strokeRect(p.drawX - r, p.drawY - r, r * 2, r * 2);
            ctx.beginPath();
            ctx.moveTo(p.drawX, p.drawY - r);
            ctx.lineTo(p.drawX + r, p.drawY);
            ctx.lineTo(p.drawX, p.drawY + r);
            ctx.lineTo(p.drawX - r, p.drawY);
            ctx.closePath();
            ctx.stroke();
          } else if (sh.shipClass === 'FFG') {
            // Priority 2: frigate square with center dot
            ctx.strokeRect(p.drawX - r, p.drawY - r, r * 2, r * 2);
            ctx.beginPath();
            ctx.arc(p.drawX, p.drawY, 2.0 * s, 0, Math.PI * 2);
            ctx.fill();
          } else {
            // Priority 3: cargo horizontal rectangle
            ctx.strokeRect(p.drawX - r * 1.2, p.drawY - r * 0.68, r * 2.4, r * 1.36);
          }

          if (p.offFrame) {
            const ang = Math.atan2(p.sy - frame.cy, p.sx - frame.cx);
            ctx.save();
            ctx.translate(p.drawX + Math.cos(ang) * (r + 5 * s), p.drawY + Math.sin(ang) * (r + 5 * s));
            ctx.rotate(ang);
            ctx.beginPath();
            ctx.moveTo(5 * s, 0);
            ctx.lineTo(-3 * s, -3 * s);
            ctx.lineTo(-3 * s, 3 * s);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          } else {
            ctx.font = this.getFont(600, Math.max(7.2, Math.round(8.2 * s)));
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(`${dispCode} [${sh.threatTag}]`, p.drawX, p.drawY + r + 2 * s);
            ctx.fillText(`${(distNm * distMul).toFixed(1)}${distUnit}`, p.drawX, p.drawY + r + 11.5 * s);
            if (sh.crippled) {
              ctx.fillStyle = HUD_RED;
              ctx.textBaseline = 'bottom';
              ctx.fillText('DMG', p.drawX, p.drawY - r - 2 * s);
            }
          }
        }
      }
    }

    // 2. Incoming Enemy Missiles (flashing red warning triangles)
    const mBlink = Math.sin(elapsed * 22) > -0.2;
    if (mBlink) {
      for (let i = 0; i < combat.missiles.length; i++) {
        const m = combat.missiles[i];
        if (!m.active || m.friendly) continue;
        this.projectTargetPoint(m.x, m.y, m.z, camera, frame, minX, maxX, minY, maxY, halfW, halfH, fcx, fcy);
        const r = 8.5 * s;
        ctx.strokeStyle = HUD_RED;
        ctx.fillStyle = HUD_RED;
        ctx.lineWidth = 2.0 * s;
        ctx.beginPath();
        ctx.moveTo(p.drawX, p.drawY - r);
        ctx.lineTo(p.drawX + r, p.drawY + r * 0.7);
        ctx.lineTo(p.drawX - r, p.drawY + r * 0.7);
        ctx.closePath();
        ctx.stroke();

        const mTag =
          m.enemyKind === 'LR_SAM'
            ? 'LR-SAM'
            : m.enemyKind === 'MR_SAM'
              ? 'MR-SAM'
              : m.enemyKind === 'BVR_AAM'
                ? 'BVR'
                : m.enemyKind === 'IR_AAM'
                  ? 'IR'
                  : 'MSL';
        ctx.font = this.getFont(700, Math.max(8, Math.round(9 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(mTag, p.drawX, p.drawY - r - 2 * s);
      }
    }

    // 3. Friendly Allied Contacts (strictly non-lockable cyan-blue symbols)
    if (allies) {
      for (let i = 0; i < allies.contacts.length; i++) {
        const ac = allies.contacts[i];
        if (!ac.active) continue;
        this.projectTargetPoint(ac.x, ac.y, ac.z, camera, frame, minX, maxX, minY, maxY, halfW, halfH, fcx, fcy);
        if (p.offFrame) continue;
        const distNm = camera.position.distanceTo(this.tmpWorldPt) / 1852;
        const r = 7 * s;
        ctx.strokeStyle = HUD_CYAN;
        ctx.fillStyle = HUD_CYAN;
        ctx.shadowColor = HUD_CYAN;
        ctx.shadowBlur = 4;
        ctx.lineWidth = 1.5 * s;
        if (ac.kind === 'SHIP') {
          ctx.strokeRect(p.drawX - r, p.drawY - r, r * 2, r * 2);
        } else {
          ctx.beginPath();
          ctx.moveTo(p.drawX, p.drawY - r);
          ctx.lineTo(p.drawX + r, p.drawY);
          ctx.lineTo(p.drawX, p.drawY + r);
          ctx.lineTo(p.drawX - r, p.drawY);
          ctx.closePath();
          ctx.stroke();
        }
        ctx.font = this.getFont(700, Math.max(7.2, Math.round(8.2 * s)));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(ac.label, p.drawX, p.drawY + r + 2 * s);
        if (distNm >= 0.15) {
          ctx.font = this.getFont(600, Math.max(7.0, Math.round(7.8 * s)));
          ctx.fillText(`${(distNm * distMul).toFixed(1)}${distUnit}`, p.drawX, p.drawY + r + 11 * s);
        }
      }
    }

    ctx.restore();
  }

  private drawLockFeedbackCue(
    ctx: CanvasRenderingContext2D,
    combat: CombatHudSnapshot,
    cx: number,
    y: number
  ): void {
    const text = combat.lockFeedbackText;
    if (!text) return;
    const alpha = Math.min(1, combat.lockFeedbackTimer * 1.4);
    const col =
      combat.lockFeedbackKind === 'LOCK'
        ? this.colLock
        : combat.lockFeedbackKind === 'DROP'
          ? HUD_AMBER
          : '#cbd5e1';
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = this.getFont(700, 10.5);
    const w = ctx.measureText(text).width + 18;
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(6, 12, 18, 0.78)';
    ctx.fillRect(cx - w * 0.5, y - 10, w, 20);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(cx - w * 0.5, y - 10, w, 20);
    ctx.fillStyle = col;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, y);
    ctx.restore();
  }

  private getEnemyMissileTag(kind: EnemyMissileKind | null, isSam: boolean): string {
    if (kind === 'LR_SAM') return 'LR-SAM';
    if (kind === 'MR_SAM') return 'MR-SAM';
    if (kind === 'BVR_AAM') return 'BVR-AAM';
    if (kind === 'IR_AAM') return 'IR-AAM';
    return isSam ? 'SAM' : 'MISSILE';
  }

  private projectTargetPoint(
    wx: number,
    wy: number,
    wz: number,
    camera: THREE.PerspectiveCamera,
    frame: { cx: number; cy: number },
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    halfW: number,
    halfH: number,
    fcx: number,
    fcy: number
  ): void {
    this.tmpWorldPt.set(wx, wy, wz);
    this.tmpCamLocal.copy(this.tmpWorldPt).sub(camera.position).applyQuaternion(this.tmpInvCamQuat);
    const inFront = this.tmpCamLocal.z < -1.0;
    let sx: number;
    let sy: number;
    if (inFront) {
      this.tmpProj.copy(this.tmpWorldPt).project(camera);
      sx = (this.tmpProj.x * 0.5 + 0.5) * this.cssW;
      sy = (-this.tmpProj.y * 0.5 + 0.5) * this.cssH;
    } else {
      const dirX = this.tmpCamLocal.x;
      const dirY = -this.tmpCamLocal.y;
      const len = Math.hypot(dirX, dirY) || 1;
      sx = frame.cx + (dirX / len) * 2000;
      sy = frame.cy + (dirY / len) * 2000;
    }
    const offFrame = !inFront || sx < minX || sx > maxX || sy < minY || sy > maxY;
    let drawX = sx;
    let drawY = sy;
    if (offFrame) {
      const dx = sx - frame.cx;
      const dy = sy - frame.cy;
      const tX = Math.abs(dx) > 1e-4 ? halfW / Math.abs(dx) : Infinity;
      const tY = Math.abs(dy) > 1e-4 ? halfH / Math.abs(dy) : Infinity;
      const t = Math.min(tX, tY);
      drawX = fcx + dx * t;
      drawY = fcy + dy * t;
    }
    const out = this.tmpTargetProj;
    out.drawX = drawX;
    out.drawY = drawY;
    out.sx = sx;
    out.sy = sy;
    out.offFrame = offFrame;
  }

  /**
   * Minimal unobtrusive status strip for Chase 360° Free-Look, Camera [3] ORBIT & [4] PRI-FLY TOWER.
   */
  private drawExternalViewStrip(
    ctx: CanvasRenderingContext2D,
    flight: FlightStateSnapshot,
    elapsed: number,
    launchBlockedTimer: number,
    combat?: CombatHudSnapshot,
    allies?: AlliedHudSnapshot
  ): void {
    const fakeFrame = this.fallbackCalloutFrame;
    fakeFrame.top = 76;
    fakeFrame.bottom = this.cssH - 70;
    fakeFrame.cx = this.cssW * 0.5;
    fakeFrame.cy = this.cssH * 0.45;
    fakeFrame.scale = 1;
    this.drawPhaseCallouts(ctx, flight, fakeFrame, elapsed, launchBlockedTimer, combat, allies);

    const thrPct = Math.round(flight.throttle * 100);
    const thrTag = flight.afterburner
      ? `${thrPct}% AB`
      : thrPct >= 83
        ? `${thrPct}% MIL`
        : thrPct <= 1
          ? '0% IDLE'
          : `${thrPct}%`;
    const gearTag = flight.gearTransit
      ? 'GEAR TRANS'
      : flight.gearProgress >= 0.99
        ? 'GEAR DN'
        : 'GEAR UP';
    const machTag =
      flight.machNumber >= 0.65 ? `  ·  MACH ${flight.machNumber.toFixed(2)}` : '';
    const combatTag = combat
      ? `  ·  ${
          combat.weaponMode === 'GUN'
            ? `GUN ${combat.infiniteAmmo ? '∞' : combat.gunAmmo}`
            : combat.weaponMode === 'AIM-9X'
              ? `9X IR ${combat.infiniteAmmo ? '∞' : combat.aim9xAmmo}`
              : combat.weaponMode === 'AIM-120'
                ? `120 BVR ${combat.infiniteAmmo ? '∞' : combat.aim120Ammo}`
                : combat.weaponMode === 'HARPOON'
                  ? `HARP ${combat.harpoonAmmo}`
                  : combat.weaponMode === 'MK-83'
                    ? `MK83 ${combat.mk83Ammo}`
                    : `ZUNI ${combat.infiniteAmmo ? '∞' : combat.zuniAmmo}`
        }  ·  FLR ${combat.infiniteAmmo ? '∞' : combat.flares}  ·  SPL ${combat.splashCount}${
          combat.fleetEnabled || combat.shipsSunkCount > 0 ? `  ·  SHP ${combat.shipsSunkCount}` : ''
        }`
      : '';

    const isMetric = this.units === 'METRIC';
    const spdStr = isMetric
      ? `${Math.round(flight.airspeedKts * 1.852)} KM/H`
      : `${Math.round(flight.airspeedKts)} KTS`;
    const altStr = isMetric
      ? `${Math.round(flight.altitudeFt * 0.3048)} M`
      : `${Math.round(flight.altitudeFt)} FT`;
    const cvnStr = isMetric
      ? `${(flight.carrierDistanceNm * 1.852).toFixed(1)} KM`
      : `${flight.carrierDistanceNm.toFixed(1)} NM`;
    const text = `IAS ${spdStr}${machTag}  ·  ALT ${altStr}  ·  HDG ${String(Math.round(flight.headingDeg) % 360).padStart(
      3,
      '0'
    )}°  ·  THR ${thrTag}  ·  ${gearTag}  ·  CVN ${cvnStr}${combatTag}`;
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.font = this.getFont(700, 11);
    const w = ctx.measureText(text).width + 26;
    const x = this.cssW * 0.5 - w * 0.5;
    const y = 14;
    ctx.fillStyle = 'rgba(9, 13, 19, 0.84)';
    ctx.fillRect(x, y, w, 24);
    ctx.strokeStyle = combat?.missileWarning
      ? 'rgba(224, 62, 62, 0.7)'
      : 'rgba(226, 236, 248, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, 24);
    ctx.fillStyle = combat?.missileWarning ? '#e03e3e' : '#f0a528';
    ctx.fillRect(x, y, 2, 24);
    ctx.fillRect(x + w - 2, y, 2, 24);
    ctx.fillStyle = combat?.missileWarning ? '#fecaca' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.cssW * 0.5, y + 12.5);
    ctx.restore();
  }
}
