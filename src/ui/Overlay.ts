import type { Engine } from '../engine/Engine';
import type {
  AssetStatus,
  CameraMode,
  DropInAssetKey,
  SeaState,
  TelemetrySnapshot,
  WeatherPreset,
} from '../types';

const WEATHER_PRESETS: WeatherPreset[] = [
  'NOON',
  'GOLDEN',
  'DAWN',
  'STORM',
  'NIGHT',
  'N-STORM',
];
const SEA_STATES: SeaState[] = ['CALM', 'MOD', 'ROUGH'];
const CAMERA_MODES: { mode: CameraMode; key: string; label: string }[] = [
  { mode: 'COCKPIT', key: '1', label: 'COCKPIT' },
  { mode: 'CHASE', key: '2', label: 'CHASE' },
  { mode: 'ORBIT', key: '3', label: 'ORBIT' },
  { mode: 'TOWER', key: '4', label: 'PRI-FLY' },
  { mode: 'TGP', key: '5', label: 'TGP' },
];

const DROP_IN_ASSETS: { key: DropInAssetKey; folder: string }[] = [
  { key: 'CVN-76 STUDIO', folder: 'built-in' },
  { key: 'fa18.glb', folder: 'models/' },
  { key: 'crew.glb', folder: 'models/' },
  { key: 'rain_loop.mp3', folder: 'audio/' },
  { key: 'thunder.mp3', folder: 'audio/' },
];

/**
 * Responsive naval tactical HUD with 12px safe viewport margins,
 * weather/sea/camera/audio controls, and the [F3] Telemetry & Drop-In Assets panel.
 */
export class Overlay {
  private readonly root: HTMLElement;
  private readonly engine: Engine;

  private readonly weatherButtons = new Map<WeatherPreset, HTMLButtonElement>();
  private readonly seaButtons = new Map<SeaState, HTMLButtonElement>();
  private readonly cameraButtons = new Map<CameraMode, HTMLButtonElement>();
  private readonly assetBadgeEls = new Map<DropInAssetKey, HTMLElement>();

  private hudEl!: HTMLElement;
  private topLeftPanel!: HTMLElement;
  private menuCollapsedPill!: HTMLButtonElement;
  private menuPillDot!: HTMLElement;
  private phaseEl!: HTMLElement;
  private audioButton!: HTMLButtonElement;
  private banditsButton!: HTMLButtonElement;
  private fleetButton!: HTMLButtonElement;
  private f3ToggleButton!: HTMLButtonElement;
  private telemetryPanel!: HTMLElement;
  private tgpZoomBtn!: HTMLButtonElement;
  private tgpFlirBtn!: HTMLButtonElement;

  private fpsEl!: HTMLElement;
  private frameEl!: HTMLElement;
  private drawEl!: HTMLElement;
  private triEl!: HTMLElement;
  private deckEl!: HTMLElement;
  private hpEl!: HTMLElement;
  private flipJetBtn!: HTMLButtonElement;
  private stormFlashBtn!: HTMLButtonElement;

  private telemetryVisible = false;
  private topPanelCollapsed = false;
  private unsubscribeTelemetry: () => void;

  constructor(root: HTMLElement, engine: Engine) {
    this.root = root;
    this.engine = engine;

    this.renderShell();
    this.bindKeyboard();
    this.unsubscribeTelemetry = this.engine.subscribeTelemetry((snap) => {
      this.sync(snap);
    });
  }

  public dispose(): void {
    this.unsubscribeTelemetry();
    window.removeEventListener('keydown', this.handleKeyDown);
    this.hudEl.remove();
  }

  private renderShell(): void {
    const hud = document.createElement('div');
    hud.className = 'rt-hud';
    this.hudEl = hud;

    // Top-left control dock
    const topLeft = document.createElement('section');
    topLeft.className = 'rt-panel rt-top-left';
    this.topLeftPanel = topLeft;

    const header = document.createElement('div');
    header.className = 'rt-header';
    header.innerHTML = `
      <div class="rt-title-wrap">
        <span class="rt-dot"></span>
        <span class="rt-title">ROLLING THUNDER</span>
      </div>
      <div class="rt-header-right">
        <span class="rt-phase">CVN-76 // FREE FLIGHT</span>
        <button type="button" class="rt-btn-collapse" title="Hide top-left settings panel ([O])" aria-label="Hide top-left settings panel">&minus; [O]</button>
      </div>
    `;
    this.phaseEl = header.querySelector('.rt-phase') as HTMLElement;
    const collapseBtn = header.querySelector('.rt-btn-collapse') as HTMLButtonElement;
    collapseBtn.addEventListener('click', () => {
      collapseBtn.blur();
      this.toggleTopPanel();
    });
    topLeft.appendChild(header);

    // Floating collapsed pill shown when top-left panel is hidden ([O])
    const menuPill = document.createElement('button');
    menuPill.type = 'button';
    menuPill.className = 'rt-panel rt-menu-pill is-hidden';
    menuPill.title = 'Show settings panel ([O])';
    menuPill.innerHTML = `<span class="rt-menu-pill-dot"></span><span>[O] MENU</span>`;
    menuPill.addEventListener('click', () => {
      menuPill.blur();
      this.toggleTopPanel();
    });
    this.menuCollapsedPill = menuPill;
    this.menuPillDot = menuPill.querySelector('.rt-menu-pill-dot') as HTMLElement;

    // Weather preset row
    const weatherRow = document.createElement('div');
    weatherRow.className = 'rt-row';
    const weatherLabel = document.createElement('span');
    weatherLabel.className = 'rt-label';
    weatherLabel.textContent = 'SKY';
    weatherRow.appendChild(weatherLabel);

    const weatherGroup = document.createElement('div');
    weatherGroup.className = 'rt-btn-group';
    for (const preset of WEATHER_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-btn';
      btn.textContent = preset;
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setWeather(preset);
      });
      this.weatherButtons.set(preset, btn);
      weatherGroup.appendChild(btn);
    }
    weatherRow.appendChild(weatherGroup);
    topLeft.appendChild(weatherRow);

    // Sea state + audio + bandits + F3 row
    const seaRow = document.createElement('div');
    seaRow.className = 'rt-row';
    const seaLabel = document.createElement('span');
    seaLabel.className = 'rt-label';
    seaLabel.textContent = 'SEA';
    seaRow.appendChild(seaLabel);

    const seaGroup = document.createElement('div');
    seaGroup.className = 'rt-btn-group';
    for (const sea of SEA_STATES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-btn';
      btn.textContent = sea;
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setSeaState(sea);
      });
      this.seaButtons.set(sea, btn);
      seaGroup.appendChild(btn);
    }

    this.audioButton = document.createElement('button');
    this.audioButton.type = 'button';
    this.audioButton.className = 'rt-btn rt-btn-audio rt-btn-audio-locked';
    this.audioButton.textContent = 'CLICK FOR AUDIO';
    this.audioButton.title =
      'Click anywhere, press any key, or scroll to enable Jet & Storm Audio ([M] mute)';
    this.audioButton.addEventListener('click', () => {
      this.audioButton.blur();
      this.engine.handleAudioButtonClick();
    });
    seaGroup.appendChild(this.audioButton);

    this.banditsButton = document.createElement('button');
    this.banditsButton.type = 'button';
    this.banditsButton.className = 'rt-btn rt-btn-bandits rt-btn-bandits-off';
    this.banditsButton.textContent = '[K] BANDITS: OFF';
    this.banditsButton.title =
      'Free Flight — Click or press [K] to spawn Bandits (∞ Ammo)';
    this.banditsButton.addEventListener('click', () => {
      this.banditsButton.blur();
      this.engine.toggleBandits();
    });
    seaGroup.appendChild(this.banditsButton);

    this.fleetButton = document.createElement('button');
    this.fleetButton.type = 'button';
    this.fleetButton.className = 'rt-btn rt-btn-fleet rt-btn-fleet-off';
    this.fleetButton.textContent = '[N] FLEET: OFF';
    this.fleetButton.title =
      'Free Flight — Click or press [N] to spawn Enemy Naval Flotilla (DDG / FFG / 2× Cargo)';
    this.fleetButton.addEventListener('click', () => {
      this.fleetButton.blur();
      this.engine.toggleFleet();
    });
    seaGroup.appendChild(this.fleetButton);

    this.f3ToggleButton = document.createElement('button');
    this.f3ToggleButton.type = 'button';
    this.f3ToggleButton.className = 'rt-btn rt-btn-f3';
    this.f3ToggleButton.textContent = '[F3]';
    this.f3ToggleButton.title = 'Toggle Telemetry & Drop-In Assets';
    this.f3ToggleButton.addEventListener('click', () => {
      this.f3ToggleButton.blur();
      this.toggleTelemetry();
    });
    seaGroup.appendChild(this.f3ToggleButton);

    seaRow.appendChild(seaGroup);
    topLeft.appendChild(seaRow);

    // Top-right [F3] Telemetry & Drop-In Assets panel
    const telemetry = document.createElement('aside');
    telemetry.className = 'rt-panel rt-telemetry is-hidden';
    this.telemetryPanel = telemetry;

    const telHeader = document.createElement('div');
    telHeader.className = 'rt-section-title';
    telHeader.innerHTML = `<span>TELEMETRY</span><span class="rt-kbd">F3</span>`;
    telemetry.appendChild(telHeader);

    const metricsGrid = document.createElement('div');
    metricsGrid.className = 'rt-metrics';
    metricsGrid.innerHTML = `
      <div class="rt-metric"><span>FPS</span><strong data-m="fps">--</strong></div>
      <div class="rt-metric"><span>FRAME</span><strong data-m="frame">--</strong></div>
      <div class="rt-metric"><span>CALLS</span><strong data-m="draws">--</strong></div>
      <div class="rt-metric"><span>TRIS</span><strong data-m="tris">--</strong></div>
      <div class="rt-metric rt-metric-wide"><span>DECK ELEV</span><strong data-m="deck">20.00 m</strong></div>
      <div class="rt-metric rt-metric-wide"><span>AIRFRAME</span><strong data-m="hp">100%</strong></div>
    `;
    telemetry.appendChild(metricsGrid);

    this.fpsEl = metricsGrid.querySelector('[data-m="fps"]') as HTMLElement;
    this.frameEl = metricsGrid.querySelector('[data-m="frame"]') as HTMLElement;
    this.drawEl = metricsGrid.querySelector('[data-m="draws"]') as HTMLElement;
    this.triEl = metricsGrid.querySelector('[data-m="tris"]') as HTMLElement;
    this.deckEl = metricsGrid.querySelector('[data-m="deck"]') as HTMLElement;
    this.hpEl = metricsGrid.querySelector('[data-m="hp"]') as HTMLElement;

    const assetsHeader = document.createElement('div');
    assetsHeader.className = 'rt-section-title rt-assets-heading';
    assetsHeader.innerHTML = `<span>DROP-IN ASSETS</span><span class="rt-subhint">public/</span>`;
    telemetry.appendChild(assetsHeader);

    const assetList = document.createElement('ul');
    assetList.className = 'rt-asset-list';
    for (const item of DROP_IN_ASSETS) {
      const li = document.createElement('li');
      li.className = 'rt-asset-item';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'rt-asset-name';
      nameSpan.title =
        item.folder === 'built-in'
          ? 'Procedural Studio Nimitz CVN-76 Carrier'
          : `public/${item.folder}${item.key}`;
      nameSpan.textContent = item.key;

      const badge = document.createElement('span');
      badge.className = 'rt-badge rt-badge-checking';
      badge.textContent = 'CHECKING';

      li.appendChild(nameSpan);
      li.appendChild(badge);
      assetList.appendChild(li);
      this.assetBadgeEls.set(item.key, badge);
    }
    telemetry.appendChild(assetList);

    // GLB jet orientation toggle
    const flipRow = document.createElement('div');
    flipRow.className = 'rt-flip-row';

    this.flipJetBtn = document.createElement('button');
    this.flipJetBtn.type = 'button';
    this.flipJetBtn.className = 'rt-btn rt-btn-compact';
    this.flipJetBtn.addEventListener('click', () => {
      this.flipJetBtn.blur();
      this.engine.toggleFlipJet();
    });

    flipRow.appendChild(this.flipJetBtn);
    telemetry.appendChild(flipRow);

    // Bottom-left camera selector dock
    const bottomLeft = document.createElement('section');
    bottomLeft.className = 'rt-panel rt-bottom-left';

    const camGroup = document.createElement('div');
    camGroup.className = 'rt-btn-group';
    for (const cam of CAMERA_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-btn';
      btn.textContent = `[${cam.key}] ${cam.label}`;
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setCameraMode(cam.mode);
      });
      this.cameraButtons.set(cam.mode, btn);
      camGroup.appendChild(btn);
    }

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'rt-btn';
    resetBtn.textContent = '[R] CAT 1';
    resetBtn.title = 'Reset F/A-18E onto Catapult 1';
    resetBtn.addEventListener('click', () => {
      resetBtn.blur();
      this.engine.resetToCat1();
    });
    camGroup.appendChild(resetBtn);

    this.stormFlashBtn = document.createElement('button');
    this.stormFlashBtn.type = 'button';
    this.stormFlashBtn.className = 'rt-btn rt-btn-lightning';
    this.stormFlashBtn.textContent = '[L] BOLT';
    this.stormFlashBtn.title = 'Trigger Lightning & Delayed Thunder (STORM / N-STORM)';
    this.stormFlashBtn.addEventListener('click', () => {
      this.stormFlashBtn.blur();
      this.engine.triggerLightningTest();
    });
    camGroup.appendChild(this.stormFlashBtn);

    this.tgpZoomBtn = document.createElement('button');
    this.tgpZoomBtn.type = 'button';
    this.tgpZoomBtn.className = 'rt-btn rt-btn-tgp';
    this.tgpZoomBtn.textContent = '[Z] WIDE 1X';
    this.tgpZoomBtn.title = 'Cycle LITENING TGP Optical Zoom (1X / 4X / 10X / 22X)';
    this.tgpZoomBtn.style.display = 'none';
    this.tgpZoomBtn.addEventListener('click', () => {
      this.tgpZoomBtn.blur();
      this.engine.cycleTgpZoom();
    });
    camGroup.appendChild(this.tgpZoomBtn);

    this.tgpFlirBtn = document.createElement('button');
    this.tgpFlirBtn.type = 'button';
    this.tgpFlirBtn.className = 'rt-btn rt-btn-tgp';
    this.tgpFlirBtn.textContent = '[I] WHOT';
    this.tgpFlirBtn.title = 'Toggle FLIR Thermal Polarity (WHOT / BHOT)';
    this.tgpFlirBtn.style.display = 'none';
    this.tgpFlirBtn.addEventListener('click', () => {
      this.tgpFlirBtn.blur();
      this.engine.toggleTgpFlirMode();
    });
    camGroup.appendChild(this.tgpFlirBtn);

    bottomLeft.appendChild(camGroup);

    hud.appendChild(topLeft);
    hud.appendChild(this.menuCollapsedPill);
    hud.appendChild(telemetry);
    hud.appendChild(bottomLeft);
    this.root.appendChild(hud);
  }

  private toggleTelemetry(): void {
    this.telemetryVisible = !this.telemetryVisible;
    this.telemetryPanel.classList.toggle('is-hidden', !this.telemetryVisible);
    this.f3ToggleButton.classList.toggle('is-active', this.telemetryVisible);
  }

  private toggleTopPanel(): void {
    this.topPanelCollapsed = !this.topPanelCollapsed;
    this.topLeftPanel.classList.toggle('is-collapsed', this.topPanelCollapsed);
    this.menuCollapsedPill.classList.toggle('is-hidden', !this.topPanelCollapsed);
  }

  private sync(snap: TelemetrySnapshot): void {
    for (const [preset, btn] of this.weatherButtons) {
      btn.classList.toggle('is-active', snap.weather === preset);
    }
    for (const [sea, btn] of this.seaButtons) {
      btn.classList.toggle('is-active', snap.seaState === sea);
    }
    for (const [mode, btn] of this.cameraButtons) {
      btn.classList.toggle('is-active', snap.cameraMode === mode);
    }

    // Audio button state synced with unified AudioCore (JetAudio + StormAudio)
    this.audioButton.classList.remove(
      'is-active',
      'rt-btn-audio-locked',
      'rt-btn-audio-on',
      'rt-btn-audio-muted'
    );
    if (snap.audio.muted) {
      this.audioButton.textContent = '[M] MUTED';
      this.audioButton.title = 'Audio Muted — Click or press [M] to unmute Jet & Storm Audio';
      this.audioButton.classList.add('rt-btn-audio-muted');
    } else if (!snap.audio.unlocked) {
      this.audioButton.textContent = 'CLICK FOR AUDIO';
      this.audioButton.title =
        'Click anywhere, press any key, or scroll to enable Jet & Storm Audio ([M] mute)';
      this.audioButton.classList.add('rt-btn-audio-locked');
    } else {
      this.audioButton.textContent = '[M] AUDIO ON';
      this.audioButton.title = 'Jet & Storm Audio Active — Click or press [M] to mute';
      this.audioButton.classList.add('rt-btn-audio-on');
    }

    const banditsOn = Boolean(snap.combat?.combatEnabled);
    const fleetOn = Boolean(snap.combat?.fleetEnabled);
    this.phaseEl.textContent =
      banditsOn && fleetOn
        ? 'CVN-76 // AIR + SEA OPS'
        : banditsOn
          ? 'CVN-76 // COMBAT OPS'
          : fleetOn
            ? 'CVN-76 // NAVAL STRIKE'
            : 'CVN-76 // FREE FLIGHT';
    this.menuPillDot.classList.toggle('is-bandits', banditsOn);
    this.menuPillDot.classList.toggle('is-fleet', !banditsOn && fleetOn);
    this.menuPillDot.classList.toggle(
      'is-audio-locked',
      !banditsOn && !fleetOn && !snap.audio.muted && !snap.audio.unlocked
    );
    this.banditsButton.classList.remove('rt-btn-bandits-off', 'rt-btn-bandits-on');
    if (banditsOn) {
      this.banditsButton.textContent = '[K] BANDITS: ON';
      this.banditsButton.title =
        'Combat Mode Active (∞ Ammo) — Click or press [K] for Free Flight';
      this.banditsButton.classList.add('rt-btn-bandits-on');
    } else {
      this.banditsButton.textContent = '[K] BANDITS: OFF';
      this.banditsButton.title =
        'Free Flight — Click or press [K] to spawn Bandits (∞ Ammo)';
      this.banditsButton.classList.add('rt-btn-bandits-off');
    }

    this.fleetButton.classList.remove('rt-btn-fleet-off', 'rt-btn-fleet-on');
    if (fleetOn) {
      this.fleetButton.textContent = '[N] FLEET: ON';
      this.fleetButton.title =
        'Enemy Naval Flotilla Active (DDG / FFG / 2× Cargo) — Click or press [N] to remove';
      this.fleetButton.classList.add('rt-btn-fleet-on');
    } else {
      this.fleetButton.textContent = '[N] FLEET: OFF';
      this.fleetButton.title =
        'Sea Lanes Clear — Click or press [N] to spawn Enemy Naval Flotilla';
      this.fleetButton.classList.add('rt-btn-fleet-off');
    }

    this.f3ToggleButton.classList.toggle('is-active', this.telemetryVisible);
    this.stormFlashBtn.style.display =
      snap.weather === 'STORM' || snap.weather === 'N-STORM' ? 'inline-flex' : 'none';
    const isTgp = snap.cameraMode === 'TGP';
    this.tgpZoomBtn.style.display = isTgp ? 'inline-flex' : 'none';
    this.tgpFlirBtn.style.display = isTgp ? 'inline-flex' : 'none';
    if (isTgp && snap.tgp) {
      this.tgpZoomBtn.textContent = `[Z] ${snap.tgp.zoomLabel}`;
      this.tgpFlirBtn.textContent = `[I] ${snap.tgp.flirMode}`;
    }

    // Telemetry metrics
    this.fpsEl.textContent = String(snap.fps);
    this.frameEl.textContent = `${snap.frameTimeMs.toFixed(1)}ms`;
    this.drawEl.textContent = String(snap.drawCalls);
    this.triEl.textContent =
      snap.triangles >= 1000
        ? `${(snap.triangles / 1000).toFixed(1)}k`
        : String(snap.triangles);
    this.deckEl.textContent = `${snap.deckHeight.toFixed(2)} m`;
    const hp = Math.round(snap.flight.playerHealth);
    this.hpEl.textContent =
      snap.flight.phase === 'CRASHED'
        ? '0% · DESTROYED'
        : snap.flight.engineFire
          ? `${hp}% · ENG FIRE`
          : `${hp}%`;
    this.hpEl.style.color =
      snap.flight.phase === 'CRASHED' || snap.flight.engineFire ? '#ff5a5a' : '#6ee7b7';

    // Drop-in asset badges
    for (const item of DROP_IN_ASSETS) {
      const badge = this.assetBadgeEls.get(item.key);
      if (!badge) continue;
      if (item.key === 'CVN-76 STUDIO') {
        badge.textContent = 'ACTIVE';
        badge.title = 'Studio Nimitz-Class CVN-76 Carrier (333m x 77m)';
        badge.className = 'rt-badge rt-badge-loaded';
        continue;
      }
      const status: AssetStatus = snap.assets[item.key];
      const errReason = snap.assetErrors[item.key];
      if (status === 'FALLBACK' && errReason) {
        badge.textContent = `FALLBACK · ${errReason}`;
        badge.title = errReason;
        badge.className = 'rt-badge rt-badge-error';
      } else {
        badge.textContent = status;
        badge.title = `public/${item.folder}${item.key}`;
        badge.className = `rt-badge rt-badge-${status.toLowerCase()}`;
      }
    }

    // Flip Jet indicator
    this.flipJetBtn.textContent = `[J] Flip Jet ${snap.jetFlipped ? '180°' : '0°'}`;
    this.flipJetBtn.classList.toggle('is-active', snap.jetFlipped);
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }

    if (event.key === 'F3') {
      event.preventDefault();
      this.toggleTelemetry();
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }

    switch (event.key.toLowerCase()) {
      case '1':
        this.engine.setCameraMode('COCKPIT');
        break;
      case '2':
        this.engine.setCameraMode('CHASE');
        break;
      case '3':
        this.engine.setCameraMode('ORBIT');
        break;
      case '4':
        this.engine.setCameraMode('TOWER');
        break;
      case '5':
        this.engine.setCameraMode('TGP');
        break;
      case 'z':
        if (this.engine.getCameraMode() === 'TGP') {
          event.preventDefault();
          this.engine.cycleTgpZoom();
        }
        break;
      case 'i':
        if (this.engine.getCameraMode() === 'TGP') {
          event.preventDefault();
          this.engine.toggleTgpFlirMode();
        }
        break;
      case '0':
        this.engine.recenterFreeLook();
        break;
      case 'v':
        this.engine.togglePointerLock();
        break;
      case 'j':
        this.engine.toggleFlipJet();
        break;
      case 'm':
        this.engine.toggleAudioMute();
        break;
      case 'l':
        this.engine.triggerLightningTest();
        break;
      case 'o':
        event.preventDefault();
        this.toggleTopPanel();
        break;
      default:
        break;
    }
  };
}
