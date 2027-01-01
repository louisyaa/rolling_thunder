import type { Engine } from '../engine/Engine';
import type {
  AssetStatus,
  CameraMode,
  DropInAssetKey,
  GeneratedMission,
  MissionArchetype,
  SeaState,
  TelemetrySnapshot,
  TrainingConfig,
  WeatherPreset,
} from '../types';

const WEATHER_PRESETS: WeatherPreset[] = [
  'NOON',
  'GOLDEN',
  'DAWN',
  'STORM',
  'NIGHT',
  'N-CLOUD',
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

function formatMissionTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Responsive naval tactical HUD with 12px safe viewport margins,
 * weather/sea/camera/audio controls, Mission Briefing & Debrief modals,
 * live Objective Tracker, and the [F3] Telemetry & Drop-In Assets panel.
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
  private missionsButton!: HTMLButtonElement;
  private f3ToggleButton!: HTMLButtonElement;
  private telemetryPanel!: HTMLElement;
  private tgpZoomBtn!: HTMLButtonElement;
  private tgpFlirBtn!: HTMLButtonElement;

  // Phase 5 Mission Tracker, Briefing Modal & Debrief Card
  private missionTracker!: HTMLElement;
  private trackerOpEl!: HTMLElement;
  private trackerTimeEl!: HTMLElement;
  private trackerPrimaryEl!: HTMLElement;
  private trackerDetailEl!: HTMLElement;
  private trackerWingmanEl!: HTMLElement;

  private missionModal!: HTMLElement;
  private missionGrid!: HTMLElement;
  private missionAbortBtn!: HTMLButtonElement;
  private missionBriefingOpen = false;
  private lastPreviewSignature = '';

  private debriefModal!: HTMLElement;
  private debriefGradeEl!: HTMLElement;
  private debriefOpEl!: HTMLElement;
  private debriefArchEl!: HTMLElement;
  private debriefTimeEl!: HTMLElement;
  private debriefWireEl!: HTMLElement;
  private debriefKillsEl!: HTMLElement;
  private debriefDmgEl!: HTMLElement;
  private debriefRearmsEl!: HTMLElement;
  private debriefDismissed = false;

  // AAA Military Main Menu (Screen A: HOME, Screen B: HANGAR), Controls Modal & Cinematic Destruction
  private activeMenuScreen: 'HOME' | 'HANGAR' = 'HOME';
  private controlsModalOpen = false;
  private mainMenuEl!: HTMLElement;
  private menuHomeScreenEl!: HTMLElement;
  private menuHangarScreenEl!: HTMLElement;
  private menuResumeBtn!: HTMLButtonElement;
  private menuQuickStartBtn!: HTMLButtonElement;
  private menuRailButtons: HTMLElement[] = [];
  private menuDescEl!: HTMLElement;
  private menuEnvStripTextEl!: HTMLElement;
  private menuControlsModalEl!: HTMLElement;
  private menuDraftConfig: TrainingConfig = {
    startMode: 'CAT1',
    gunAmmo: 578,
    aim9xAmmo: 4,
    aim120Ammo: 4,
    harpoonAmmo: 4,
    mk83Ammo: 8,
    zuniAmmo: 16,
    flares: 96,
    infiniteAmmo: false,
  };
  private menuPresetBtns = new Map<string, HTMLButtonElement>();
  private menuStartCat1Btn!: HTMLButtonElement;
  private menuStartAirBtn!: HTMLButtonElement;
  private menuAmmoRealBtn!: HTMLButtonElement;
  private menuAmmoInfBtn!: HTMLButtonElement;
  private menuStepValEls = new Map<string, HTMLElement>();
  private menuSummaryStartEl!: HTMLElement;
  private menuSummaryBurstsEl!: HTMLElement;
  private menuSummaryAmmoEl!: HTMLElement;
  private lastMenuOpen = false;
  private lastSessionStarted = false;

  private destroyOverlayEl!: HTMLElement;
  private destroyCauseEl!: HTMLElement;
  private destroyStatsEl!: HTMLElement;
  private wasDestroyVisible = false;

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
        <button type="button" class="rt-btn-collapse rt-btn-menu-open" title="Open Main Menu / Übungsplatz ([Esc])">MENU</button>
        <button type="button" class="rt-btn-collapse" title="Hide top-left settings panel ([O])" aria-label="Hide top-left settings panel">&minus; [O]</button>
      </div>
    `;
    this.phaseEl = header.querySelector('.rt-phase') as HTMLElement;
    const menuOpenBtn = header.querySelector('.rt-btn-menu-open') as HTMLButtonElement;
    menuOpenBtn.addEventListener('click', () => {
      menuOpenBtn.blur();
      this.engine.openMainMenu();
    });
    const collapseBtn = header.querySelectorAll('.rt-btn-collapse')[1] as HTMLButtonElement;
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
    const rndBtn = document.createElement('button');
    rndBtn.type = 'button';
    rndBtn.className = 'rt-btn rt-btn-rnd';
    rndBtn.textContent = 'RND';
    rndBtn.title = 'Roll random sky preset & matching sea state';
    rndBtn.addEventListener('click', () => {
      rndBtn.blur();
      this.engine.rollRandomWeather();
    });
    weatherGroup.appendChild(rndBtn);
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

    this.missionsButton = document.createElement('button');
    this.missionsButton.type = 'button';
    this.missionsButton.className = 'rt-btn rt-btn-missions';
    this.missionsButton.textContent = '[J] MISSIONS';
    this.missionsButton.title = 'Open Procedural Mission Generator & Briefing ([J])';
    this.missionsButton.addEventListener('click', () => {
      this.missionsButton.blur();
      this.toggleMissionBriefing();
    });
    seaGroup.appendChild(this.missionsButton);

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

    // Top-right stacked Mission Objective Tracker + [F3] Telemetry panel
    const topRightStack = document.createElement('div');
    topRightStack.className = 'rt-top-right-stack';

    const tracker = document.createElement('aside');
    tracker.className = 'rt-panel rt-mission-tracker is-hidden';
    tracker.innerHTML = `
      <div class="rt-tracker-head">
        <span class="rt-tracker-op" data-tr="op">OP IRON TIDE</span>
        <span class="rt-tracker-time" data-tr="time">00:00</span>
      </div>
      <div class="rt-tracker-primary" data-tr="primary">SINK HOSTILE CONVOY</div>
      <div class="rt-tracker-detail" data-tr="detail">BRG 000° · 18.0 KM</div>
      <div class="rt-tracker-wing" data-tr="wing">[Y] VIPER 2: FORM UP</div>
    `;
    this.missionTracker = tracker;
    this.trackerOpEl = tracker.querySelector('[data-tr="op"]') as HTMLElement;
    this.trackerTimeEl = tracker.querySelector('[data-tr="time"]') as HTMLElement;
    this.trackerPrimaryEl = tracker.querySelector('[data-tr="primary"]') as HTMLElement;
    this.trackerDetailEl = tracker.querySelector('[data-tr="detail"]') as HTMLElement;
    this.trackerWingmanEl = tracker.querySelector('[data-tr="wing"]') as HTMLElement;

    topRightStack.appendChild(tracker);
    topRightStack.appendChild(telemetry);

    // Procedural Mission Briefing Modal ([J])
    const mModal = document.createElement('div');
    mModal.className = 'rt-modal-backdrop is-hidden';
    mModal.innerHTML = `
      <section class="rt-panel rt-mission-modal" role="dialog" aria-label="Mission Briefing">
        <header class="rt-modal-header">
          <div>
            <div class="rt-modal-kicker">CARRIER AIR WING 5 // USS RONALD REAGAN (CVN-76)</div>
            <h2 class="rt-modal-title">PROCEDURAL MISSION GENERATOR</h2>
          </div>
          <div class="rt-modal-header-actions">
            <button type="button" class="rt-btn" data-mb="regen">GENERATE NEW</button>
            <button type="button" class="rt-btn rt-btn-danger is-hidden" data-mb="abort">FREE FLIGHT</button>
            <button type="button" class="rt-btn" data-mb="close">&times; [ESC]</button>
          </div>
        </header>
        <div class="rt-mission-grid" data-mb="grid"></div>
        <footer class="rt-modal-footer">
          <div class="rt-modal-note">FINITE LOADOUT: 578 VULCAN &middot; 4&times; AIM-9X &middot; 4&times; AIM-120 &middot; 4&times; HARPOON &middot; 8&times; MK-83 &middot; 96 FLARES (16 BURSTS)</div>
          <button type="button" class="rt-btn rt-btn-launch" data-mb="launch">LAUNCH MISSION</button>
        </footer>
      </section>
    `;
    this.missionModal = mModal;
    this.missionGrid = mModal.querySelector('[data-mb="grid"]') as HTMLElement;
    this.missionAbortBtn = mModal.querySelector('[data-mb="abort"]') as HTMLButtonElement;
    (mModal.querySelector('[data-mb="regen"]') as HTMLButtonElement).addEventListener('click', () => {
      this.engine.generateNewMissions();
    });
    this.missionAbortBtn.addEventListener('click', () => {
      this.closeMissionBriefing();
      this.debriefDismissed = true;
      this.engine.returnToFreeFlight();
    });
    (mModal.querySelector('[data-mb="close"]') as HTMLButtonElement).addEventListener('click', () => {
      this.closeMissionBriefing();
    });
    (mModal.querySelector('[data-mb="launch"]') as HTMLButtonElement).addEventListener('click', () => {
      this.closeMissionBriefing();
      this.debriefDismissed = false;
      this.engine.launchMission();
    });
    mModal.addEventListener('click', (e) => {
      if (e.target === mModal) this.closeMissionBriefing();
    });

    // Mission Debrief Card (shown on RTB wire trap after objectives complete)
    const dModal = document.createElement('div');
    dModal.className = 'rt-modal-backdrop is-hidden';
    dModal.innerHTML = `
      <section class="rt-panel rt-debrief-modal" role="dialog" aria-label="Mission Debrief">
        <div class="rt-debrief-top">
          <div class="rt-debrief-grade" data-db="grade">S</div>
          <div class="rt-debrief-meta">
            <div class="rt-modal-kicker">MISSION DEBRIEF // SORTIE COMPLETE</div>
            <h2 class="rt-modal-title" data-db="op">OP IRON TIDE</h2>
            <div class="rt-debrief-arch" data-db="arch">FLEET STRIKE</div>
          </div>
        </div>
        <div class="rt-debrief-stats">
          <div class="rt-debrief-stat"><span>ELAPSED</span><strong data-db="time">00:00</strong></div>
          <div class="rt-debrief-stat"><span>WIRE TRAP</span><strong data-db="wire">3-WIRE</strong></div>
          <div class="rt-debrief-stat"><span>TARGETS</span><strong data-db="kills">0</strong></div>
          <div class="rt-debrief-stat"><span>DAMAGE</span><strong data-db="dmg">0%</strong></div>
          <div class="rt-debrief-stat"><span>REARMS</span><strong data-db="rearms">0</strong></div>
        </div>
        <div class="rt-debrief-actions">
          <button type="button" class="rt-btn rt-btn-launch" data-db="next">NEXT MISSION</button>
          <button type="button" class="rt-btn" data-db="free">FREE FLIGHT</button>
        </div>
      </section>
    `;
    this.debriefModal = dModal;
    this.debriefGradeEl = dModal.querySelector('[data-db="grade"]') as HTMLElement;
    this.debriefOpEl = dModal.querySelector('[data-db="op"]') as HTMLElement;
    this.debriefArchEl = dModal.querySelector('[data-db="arch"]') as HTMLElement;
    this.debriefTimeEl = dModal.querySelector('[data-db="time"]') as HTMLElement;
    this.debriefWireEl = dModal.querySelector('[data-db="wire"]') as HTMLElement;
    this.debriefKillsEl = dModal.querySelector('[data-db="kills"]') as HTMLElement;
    this.debriefDmgEl = dModal.querySelector('[data-db="dmg"]') as HTMLElement;
    this.debriefRearmsEl = dModal.querySelector('[data-db="rearms"]') as HTMLElement;
    (dModal.querySelector('[data-db="next"]') as HTMLButtonElement).addEventListener('click', () => {
      this.debriefDismissed = false;
      this.engine.launchNextMission();
    });
    (dModal.querySelector('[data-db="free"]') as HTMLButtonElement).addEventListener('click', () => {
      this.debriefDismissed = true;
      this.engine.returnToFreeFlight();
    });

    hud.appendChild(topLeft);
    hud.appendChild(this.menuCollapsedPill);
    hud.appendChild(topRightStack);
    hud.appendChild(bottomLeft);
    hud.appendChild(mModal);
    hud.appendChild(dModal);
    this.buildMainMenu(hud);
    this.buildDestroyOverlay(hud);
    this.root.appendChild(hud);
  }

  private attachUiAudio(el: HTMLElement): void {
    el.addEventListener('pointerenter', () => this.engine.playUiHover());
    el.addEventListener('click', () => this.engine.playUiConfirm());
  }

  private getWeaponSilhouetteSvg(id: string): string {
    switch (id) {
      case 'gun':
        return `<svg viewBox="0 0 64 20" aria-hidden="true"><rect x="4" y="6" width="22" height="8" rx="1" fill="currentColor" opacity="0.45"/><line x1="26" y1="7" x2="60" y2="7" stroke="currentColor" stroke-width="1.6"/><line x1="26" y1="10" x2="60" y2="10" stroke="currentColor" stroke-width="1.6"/><line x1="26" y1="13" x2="60" y2="13" stroke="currentColor" stroke-width="1.6"/><rect x="46" y="5.5" width="4" height="9" fill="currentColor"/></svg>`;
      case 'aim9x':
        return `<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M6 10 L14 6 L48 8 L58 10 L48 12 L14 14 Z" fill="currentColor" opacity="0.85"/><path d="M12 6 L10 2 L18 7 Z M12 14 L10 18 L18 13 Z" fill="currentColor"/><path d="M44 8 L42 5 L49 8 Z M44 12 L42 15 L49 12 Z" fill="currentColor"/></svg>`;
      case 'aim120':
        return `<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M4 10 L12 7 L49 7.5 L60 10 L49 12.5 L12 13 Z" fill="currentColor" opacity="0.88"/><path d="M27 7 L24 2.5 L34 7.2 Z M27 13 L24 17.5 L34 12.8 Z" fill="currentColor"/><path d="M9 7 L6 3 L16 7 Z M9 13 L6 17 L16 13 Z" fill="currentColor"/></svg>`;
      case 'harpoon':
        return `<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M4 10 L10 6 L46 6 L59 10 L46 14 L10 14 Z" fill="currentColor" opacity="0.88"/><path d="M26 6 L22 1.5 L35 6 Z M26 14 L22 18.5 L35 14 Z" fill="currentColor"/><rect x="4" y="8" width="6" height="4" fill="currentColor" opacity="0.5"/></svg>`;
      case 'mk83':
        return `<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M10 10 L16 7 L26 6 C38 6 50 7.5 56 10 C50 12.5 38 14 26 14 L16 13 Z" fill="currentColor" opacity="0.88"/><path d="M10 7 L5 3 L15 7 Z M10 13 L5 17 L15 13 Z" fill="currentColor"/><line x1="30" y1="6.3" x2="30" y2="13.7" stroke="#0b0f16" stroke-width="1.2"/></svg>`;
      case 'zuni':
        return `<svg viewBox="0 0 64 20" aria-hidden="true"><path d="M6 6 L50 6 L58 7.5 L50 9 L6 9 Z" fill="currentColor" opacity="0.88"/><path d="M6 11 L50 11 L58 12.5 L50 14 L6 14 Z" fill="currentColor" opacity="0.7"/><rect x="10" y="4.5" width="22" height="11" fill="none" stroke="currentColor" stroke-width="1" opacity="0.55"/></svg>`;
      default:
        return `<svg viewBox="0 0 64 20" aria-hidden="true"><circle cx="16" cy="10" r="2.6" fill="currentColor"/><circle cx="28" cy="7" r="2" fill="currentColor" opacity="0.85"/><circle cx="30" cy="13" r="1.8" fill="currentColor" opacity="0.7"/><circle cx="42" cy="9" r="1.6" fill="currentColor" opacity="0.6"/><circle cx="52" cy="12" r="1.4" fill="currentColor" opacity="0.45"/><path d="M10 10 L20 6 M10 10 L22 14" stroke="currentColor" stroke-width="1.2" opacity="0.5"/></svg>`;
    }
  }

  private buildMainMenu(hud: HTMLElement): void {
    const overlay = document.createElement('div');
    overlay.className = 'rt-main-menu';
    this.mainMenuEl = overlay;

    // ─── Screen A: HAUPTMENÜ (Borderless Floating Ace Combat / CoD Rail) ───
    const home = document.createElement('div');
    home.className = 'rt-menu-home';
    this.menuHomeScreenEl = home;

    const brand = document.createElement('header');
    brand.className = 'rt-menu-brand-block';
    brand.innerHTML = `
      <div class="rt-menu-eyebrow">USS RONALD REAGAN &middot; CVN-76</div>
      <h1 class="rt-menu-display-title">ROLLING THUNDER</h1>
      <div class="rt-menu-accent-bar"></div>
      <div class="rt-menu-tagline">F/A-18E SUPER HORNET // CARRIER STRIKE SIM</div>
    `;
    home.appendChild(brand);

    const rail = document.createElement('nav');
    rail.className = 'rt-menu-rail';
    this.menuRailButtons = [];

    const setActiveRailItem = (el: HTMLElement | null, desc: string): void => {
      for (const item of this.menuRailButtons) {
        item.classList.toggle('is-active', item === el && !item.classList.contains('rt-rail-locked'));
      }
      if (this.menuDescEl) {
        this.menuDescEl.textContent = desc;
      }
    };

    const descResume = 'Laufenden Einsatz auf CVN-76 ohne Unterbrechung fortsetzen.';
    const descQuick = 'Sofortstart auf Katapult 1 — ausgeglichene Allround-Bewaffnung.';
    const descHangar = 'Bewaffnung, Munitionsmodus und Startposition im Hangar konfigurieren.';
    const descMission = 'Phase 5B — Kampfgruppen, KI-Flügelmann & prozedurale Einsätze.';
    const descCtrl = 'Kompakte Übersicht aller Flug-, Waffen-, TGP- und ACLS-Tasten.';

    this.menuResumeBtn = document.createElement('button');
    this.menuResumeBtn.type = 'button';
    this.menuResumeBtn.className = 'rt-rail-item is-hidden';
    this.menuResumeBtn.innerHTML = `
      <span class="rt-rail-title">WEITERFLIEGEN</span>
      <span class="rt-rail-micro">[ESC]</span>
    `;
    this.attachUiAudio(this.menuResumeBtn);
    this.menuResumeBtn.addEventListener('pointerenter', () => setActiveRailItem(this.menuResumeBtn, descResume));
    this.menuResumeBtn.addEventListener('focus', () => setActiveRailItem(this.menuResumeBtn, descResume));
    this.menuResumeBtn.addEventListener('click', () => {
      this.menuResumeBtn.blur();
      this.engine.resumeFromMainMenu();
    });
    this.menuRailButtons.push(this.menuResumeBtn);
    rail.appendChild(this.menuResumeBtn);

    // 1. SCHNELLSTART
    const quickBtn = document.createElement('button');
    quickBtn.type = 'button';
    quickBtn.className = 'rt-rail-item is-active';
    quickBtn.innerHTML = `<span class="rt-rail-title">SCHNELLSTART</span>`;
    this.attachUiAudio(quickBtn);
    quickBtn.addEventListener('pointerenter', () => setActiveRailItem(quickBtn, descQuick));
    quickBtn.addEventListener('focus', () => setActiveRailItem(quickBtn, descQuick));
    quickBtn.addEventListener('click', () => {
      quickBtn.blur();
      this.engine.startTrainingGround({
        startMode: 'CAT1',
        gunAmmo: 578,
        aim9xAmmo: 4,
        aim120Ammo: 4,
        harpoonAmmo: 4,
        mk83Ammo: 8,
        zuniAmmo: 16,
        flares: 96,
        infiniteAmmo: false,
      });
    });
    this.menuQuickStartBtn = quickBtn;
    this.menuRailButtons.push(quickBtn);
    rail.appendChild(quickBtn);

    // 2. ÜBUNGSPLATZ (Opens Screen B Hangar)
    const hangarBtn = document.createElement('button');
    hangarBtn.type = 'button';
    hangarBtn.className = 'rt-rail-item';
    hangarBtn.innerHTML = `<span class="rt-rail-title">&Uuml;BUNGSPLATZ</span>`;
    this.attachUiAudio(hangarBtn);
    hangarBtn.addEventListener('pointerenter', () => setActiveRailItem(hangarBtn, descHangar));
    hangarBtn.addEventListener('focus', () => setActiveRailItem(hangarBtn, descHangar));
    hangarBtn.addEventListener('click', () => {
      hangarBtn.blur();
      this.setMenuScreen('HANGAR');
    });
    this.menuRailButtons.push(hangarBtn);
    rail.appendChild(hangarBtn);

    // 3. MISSIONEN (Muted Phase 5B floating item)
    const missionItem = document.createElement('div');
    missionItem.className = 'rt-rail-item rt-rail-locked';
    missionItem.innerHTML = `
      <span class="rt-rail-title">MISSIONEN</span>
      <span class="rt-rail-micro rt-micro-muted">PHASE 5B</span>
    `;
    missionItem.addEventListener('pointerenter', () => setActiveRailItem(null, descMission));
    this.menuRailButtons.push(missionItem);
    rail.appendChild(missionItem);

    // 4. STEUERUNG (Opens compact keybind modal)
    const ctrlBtn = document.createElement('button');
    ctrlBtn.type = 'button';
    ctrlBtn.className = 'rt-rail-item';
    ctrlBtn.innerHTML = `<span class="rt-rail-title">STEUERUNG</span>`;
    this.attachUiAudio(ctrlBtn);
    ctrlBtn.addEventListener('pointerenter', () => setActiveRailItem(ctrlBtn, descCtrl));
    ctrlBtn.addEventListener('focus', () => setActiveRailItem(ctrlBtn, descCtrl));
    ctrlBtn.addEventListener('click', () => {
      ctrlBtn.blur();
      this.setControlsModalOpen(true);
    });
    this.menuRailButtons.push(ctrlBtn);
    rail.appendChild(ctrlBtn);

    home.appendChild(rail);

    // Bottom Safe-Area Row: Tactical Description (Left) + Minimalist Weather Status Strip (Right)
    const bottomBar = document.createElement('footer');
    bottomBar.className = 'rt-menu-bottom-bar';

    const descWrap = document.createElement('div');
    descWrap.className = 'rt-menu-desc-wrap';
    const descTick = document.createElement('span');
    descTick.className = 'rt-menu-desc-tick';
    const descEl = document.createElement('div');
    descEl.className = 'rt-menu-desc-line';
    descEl.textContent = descQuick;
    this.menuDescEl = descEl;
    descWrap.append(descTick, descEl);

    const envStrip = document.createElement('div');
    envStrip.className = 'rt-menu-envstrip';
    const envText = document.createElement('span');
    envText.className = 'rt-envstrip-text';
    envText.textContent = 'WETTER: CLEAR · SEE: MOD';
    this.menuEnvStripTextEl = envText;
    const envCycleBtn = document.createElement('button');
    envCycleBtn.type = 'button';
    envCycleBtn.className = 'rt-envstrip-btn';
    envCycleBtn.textContent = '[↻ WECHSELN]';
    this.attachUiAudio(envCycleBtn);
    envCycleBtn.addEventListener('click', () => {
      envCycleBtn.blur();
      this.engine.rollRandomWeather();
    });
    envStrip.append(envText, envCycleBtn);

    bottomBar.append(descWrap, envStrip);
    home.appendChild(bottomBar);
    overlay.appendChild(home);

    // ─── Screen B: ÜBUNGSPLATZ (Compact Hangar Panel ~560px, ZERO Scrollbars) ───
    const hangar = document.createElement('section');
    hangar.className = 'rt-hangar-panel is-hidden';
    this.menuHangarScreenEl = hangar;

    const hTop = document.createElement('div');
    hTop.className = 'rt-hangar-top';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'rt-hangar-back';
    backBtn.textContent = '← ZURÜCK';
    this.attachUiAudio(backBtn);
    backBtn.addEventListener('click', () => {
      backBtn.blur();
      this.setMenuScreen('HOME');
    });
    const hTitle = document.createElement('div');
    hTitle.className = 'rt-hangar-title';
    hTitle.innerHTML = `<span class="rt-hangar-kicker">&Uuml;BUNGSPLATZ</span> // BEWAFFNUNG`;
    hTop.append(backBtn, hTitle);
    hangar.appendChild(hTop);

    // 4 Quick Preset Pills
    const presetDefs: {
      id: string;
      label: string;
      vals: Pick<TrainingConfig, 'gunAmmo' | 'aim9xAmmo' | 'aim120Ammo' | 'harpoonAmmo' | 'mk83Ammo' | 'zuniAmmo' | 'flares'>;
    }[] = [
      { id: 'ALLROUND', label: 'ALLROUND', vals: { gunAmmo: 578, aim9xAmmo: 4, aim120Ammo: 4, harpoonAmmo: 4, mk83Ammo: 8, zuniAmmo: 16, flares: 96 } },
      { id: 'SEEZIEL', label: 'SEEZIEL', vals: { gunAmmo: 578, aim9xAmmo: 2, aim120Ammo: 2, harpoonAmmo: 6, mk83Ammo: 12, zuniAmmo: 16, flares: 96 } },
      { id: 'LUFTKAMPF', label: 'LUFTKAMPF', vals: { gunAmmo: 578, aim9xAmmo: 8, aim120Ammo: 8, harpoonAmmo: 0, mk83Ammo: 0, zuniAmmo: 0, flares: 144 } },
      { id: 'ZUNI', label: 'ZUNI-STURM', vals: { gunAmmo: 578, aim9xAmmo: 2, aim120Ammo: 2, harpoonAmmo: 2, mk83Ammo: 6, zuniAmmo: 32, flares: 96 } },
    ];
    const presetRow = document.createElement('div');
    presetRow.className = 'rt-preset-row';
    for (const p of presetDefs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rt-preset-pill';
      b.textContent = p.label;
      this.attachUiAudio(b);
      b.addEventListener('click', () => {
        Object.assign(this.menuDraftConfig, p.vals);
        this.syncMenuDraftUI();
      });
      this.menuPresetBtns.set(p.id, b);
      presetRow.appendChild(b);
    }
    hangar.appendChild(presetRow);

    // 2 Compact Segmented Toggles side-by-side
    const segPair = document.createElement('div');
    segPair.className = 'rt-hangar-seg-pair';

    const startBlock = document.createElement('div');
    startBlock.className = 'rt-seg-block';
    startBlock.innerHTML = `<div class="rt-seg-lbl">START</div>`;
    const startGrp = document.createElement('div');
    startGrp.className = 'rt-seg-group';
    this.menuStartCat1Btn = document.createElement('button');
    this.menuStartCat1Btn.type = 'button';
    this.menuStartCat1Btn.className = 'rt-seg-btn';
    this.menuStartCat1Btn.textContent = 'CAT 1 TRÄGER';
    this.attachUiAudio(this.menuStartCat1Btn);
    this.menuStartCat1Btn.addEventListener('click', () => {
      this.menuDraftConfig.startMode = 'CAT1';
      this.syncMenuDraftUI();
    });
    this.menuStartAirBtn = document.createElement('button');
    this.menuStartAirBtn.type = 'button';
    this.menuStartAirBtn.className = 'rt-seg-btn';
    this.menuStartAirBtn.textContent = 'LUFT +1 KM';
    this.attachUiAudio(this.menuStartAirBtn);
    this.menuStartAirBtn.addEventListener('click', () => {
      this.menuDraftConfig.startMode = 'AIRBORNE';
      this.syncMenuDraftUI();
    });
    startGrp.append(this.menuStartCat1Btn, this.menuStartAirBtn);
    startBlock.appendChild(startGrp);

    const ammoBlock = document.createElement('div');
    ammoBlock.className = 'rt-seg-block';
    ammoBlock.innerHTML = `<div class="rt-seg-lbl">MUNITION</div>`;
    const ammoGrp = document.createElement('div');
    ammoGrp.className = 'rt-seg-group';
    this.menuAmmoRealBtn = document.createElement('button');
    this.menuAmmoRealBtn.type = 'button';
    this.menuAmmoRealBtn.className = 'rt-seg-btn';
    this.menuAmmoRealBtn.textContent = 'REALISTISCH';
    this.attachUiAudio(this.menuAmmoRealBtn);
    this.menuAmmoRealBtn.addEventListener('click', () => {
      this.menuDraftConfig.infiniteAmmo = false;
      this.syncMenuDraftUI();
    });
    this.menuAmmoInfBtn = document.createElement('button');
    this.menuAmmoInfBtn.type = 'button';
    this.menuAmmoInfBtn.className = 'rt-seg-btn';
    this.menuAmmoInfBtn.textContent = 'UNBEGRENZT ∞';
    this.attachUiAudio(this.menuAmmoInfBtn);
    this.menuAmmoInfBtn.addEventListener('click', () => {
      this.menuDraftConfig.infiniteAmmo = true;
      this.syncMenuDraftUI();
    });
    ammoGrp.append(this.menuAmmoRealBtn, this.menuAmmoInfBtn);
    ammoBlock.appendChild(ammoGrp);

    segPair.append(startBlock, ammoBlock);
    hangar.appendChild(segPair);

    // 2-Column Compact Weapon Grid (7 SVG weapon tiles + 1 live summary tile)
    const wGrid = document.createElement('div');
    wGrid.className = 'rt-weapon-grid';

    const makeWeaponTile = (
      id: string,
      name: string,
      sub: string,
      getVal: () => number,
      stepDown: () => void,
      stepUp: () => void
    ) => {
      const card = document.createElement('div');
      card.className = 'rt-wpn-tile';
      card.innerHTML = `
        <div class="rt-wpn-head">
          <div class="rt-wpn-name">${name}</div>
          <div class="rt-wpn-sub">${sub}</div>
        </div>
        <div class="rt-wpn-svg">${this.getWeaponSilhouetteSvg(id)}</div>
      `;
      const st = document.createElement('div');
      st.className = 'rt-wpn-stepper';
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'rt-wpn-step-btn';
      minus.textContent = '−';
      this.attachUiAudio(minus);
      minus.addEventListener('click', () => {
        stepDown();
        this.syncMenuDraftUI();
      });
      const valEl = document.createElement('span');
      valEl.className = 'rt-wpn-val';
      valEl.textContent = String(getVal());
      this.menuStepValEls.set(id, valEl);
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'rt-wpn-step-btn';
      plus.textContent = '+';
      this.attachUiAudio(plus);
      plus.addEventListener('click', () => {
        stepUp();
        this.syncMenuDraftUI();
      });
      st.append(minus, valEl, plus);
      card.appendChild(st);
      wGrid.appendChild(card);
    };

    const cycleVal = (arr: number[], cur: number, dir: -1 | 1): number => {
      const idx = arr.indexOf(cur);
      if (idx === -1) return arr[0];
      return arr[Math.max(0, Math.min(arr.length - 1, idx + dir))];
    };

    makeWeaponTile(
      'gun',
      'M61A2 VULCAN',
      '20MM KANONE',
      () => this.menuDraftConfig.gunAmmo,
      () => { this.menuDraftConfig.gunAmmo = cycleVal([0, 578], this.menuDraftConfig.gunAmmo, -1); },
      () => { this.menuDraftConfig.gunAmmo = cycleVal([0, 578], this.menuDraftConfig.gunAmmo, 1); }
    );
    makeWeaponTile(
      'aim9x',
      'AIM-9X',
      'IR NAHKAMPF',
      () => this.menuDraftConfig.aim9xAmmo,
      () => { this.menuDraftConfig.aim9xAmmo = Math.max(0, this.menuDraftConfig.aim9xAmmo - 1); },
      () => { this.menuDraftConfig.aim9xAmmo = Math.min(8, this.menuDraftConfig.aim9xAmmo + 1); }
    );
    makeWeaponTile(
      'aim120',
      'AIM-120',
      'BVR RADAR',
      () => this.menuDraftConfig.aim120Ammo,
      () => { this.menuDraftConfig.aim120Ammo = Math.max(0, this.menuDraftConfig.aim120Ammo - 1); },
      () => { this.menuDraftConfig.aim120Ammo = Math.min(8, this.menuDraftConfig.aim120Ammo + 1); }
    );
    makeWeaponTile(
      'harpoon',
      'AGM-84 HARPOON',
      'ANTI-SCHIFF',
      () => this.menuDraftConfig.harpoonAmmo,
      () => { this.menuDraftConfig.harpoonAmmo = Math.max(0, this.menuDraftConfig.harpoonAmmo - 1); },
      () => { this.menuDraftConfig.harpoonAmmo = Math.min(6, this.menuDraftConfig.harpoonAmmo + 1); }
    );
    makeWeaponTile(
      'mk83',
      'MK-83 BOMBEN',
      '1000 LB CCIP',
      () => this.menuDraftConfig.mk83Ammo,
      () => { this.menuDraftConfig.mk83Ammo = Math.max(0, this.menuDraftConfig.mk83Ammo - 1); },
      () => { this.menuDraftConfig.mk83Ammo = Math.min(12, this.menuDraftConfig.mk83Ammo + 1); }
    );
    makeWeaponTile(
      'zuni',
      'ZUNI 127MM',
      'RAKETEN-SALVE',
      () => this.menuDraftConfig.zuniAmmo,
      () => { this.menuDraftConfig.zuniAmmo = cycleVal([0, 8, 16, 32], this.menuDraftConfig.zuniAmmo, -1); },
      () => { this.menuDraftConfig.zuniAmmo = cycleVal([0, 8, 16, 32], this.menuDraftConfig.zuniAmmo, 1); }
    );
    makeWeaponTile(
      'flares',
      'FLARES / CHAFF',
      'TÄUSCHKÖRPER',
      () => this.menuDraftConfig.flares,
      () => { this.menuDraftConfig.flares = cycleVal([48, 96, 144], this.menuDraftConfig.flares, -1); },
      () => { this.menuDraftConfig.flares = cycleVal([48, 96, 144], this.menuDraftConfig.flares, 1); }
    );

    // 8th balanced summary tile
    const sumTile = document.createElement('div');
    sumTile.className = 'rt-wpn-tile rt-wpn-summary';
    sumTile.innerHTML = `
      <div class="rt-wpn-name">KONFIGURATION</div>
      <div class="rt-sum-rows">
        <div><span>START</span><strong data-s="start">CAT 1</strong></div>
        <div><span>BURSTS</span><strong data-s="bursts">16×</strong></div>
        <div><span>MODUS</span><strong data-s="ammo">REAL</strong></div>
      </div>
      <div class="rt-sum-hint">[K] Bandits &middot; [N] Flotte im Flug</div>
    `;
    this.menuSummaryStartEl = sumTile.querySelector('[data-s="start"]') as HTMLElement;
    this.menuSummaryBurstsEl = sumTile.querySelector('[data-s="bursts"]') as HTMLElement;
    this.menuSummaryAmmoEl = sumTile.querySelector('[data-s="ammo"]') as HTMLElement;
    wGrid.appendChild(sumTile);

    hangar.appendChild(wGrid);

    // Pinned Footer CTA
    const hFoot = document.createElement('div');
    hFoot.className = 'rt-hangar-footer';
    const launchBtn = document.createElement('button');
    launchBtn.type = 'button';
    launchBtn.className = 'rt-cta-amber';
    launchBtn.textContent = 'EINSATZ STARTEN ▸';
    this.attachUiAudio(launchBtn);
    launchBtn.addEventListener('click', () => {
      launchBtn.blur();
      this.engine.startTrainingGround({ ...this.menuDraftConfig });
    });
    hFoot.appendChild(launchBtn);
    hangar.appendChild(hFoot);

    overlay.appendChild(hangar);

    // ─── Compact Tactical Keybind Modal (STEUERUNG) ───
    const ctrlModal = document.createElement('div');
    ctrlModal.className = 'rt-ctrl-modal-backdrop is-hidden';
    ctrlModal.innerHTML = `
      <div class="rt-ctrl-modal">
        <div class="rt-ctrl-modal-head">
          <div>
            <div class="rt-hangar-kicker">CVN-76 // REFERENZ</div>
            <h3>STEUERUNG &amp; TASTENBELEGUNG</h3>
          </div>
          <button type="button" class="rt-hangar-back rt-ctrl-close">SCHLIESSEN [ESC]</button>
        </div>
        <div class="rt-ctrl-modal-grid">
          <div class="rt-ctrl-col">
            <div class="rt-ctrl-sec">FLUG &amp; TRÄGER</div>
            <div class="rt-km-row"><span>Pitch / Roll / Yaw</span><strong>W S / A D / Q E</strong></div>
            <div class="rt-km-row"><span>Schub</span><strong>Mausrad / Shift / Strg</strong></div>
            <div class="rt-km-row"><span>Schub IDLE (0%)</span><strong>Backspace</strong></div>
            <div class="rt-km-row"><span>Katapult-Start (&ge;85% AB)</span><strong>Space</strong></div>
            <div class="rt-km-row"><span>Fahrwerk / Klappen</span><strong>G / F</strong></div>
            <div class="rt-km-row"><span>Fanghaken / Luftbremse</span><strong>H / B</strong></div>
            <div class="rt-km-row"><span>ACLS Autoland (&le;4 NM)</span><strong>P</strong></div>
            <div class="rt-km-row"><span>Neustart / Hauptmenü</span><strong>R / Esc</strong></div>
          </div>
          <div class="rt-ctrl-col">
            <div class="rt-ctrl-sec">WAFFEN &amp; SENSOREN</div>
            <div class="rt-km-row"><span>Feuern / Salve</span><strong>Space</strong></div>
            <div class="rt-km-row"><span>Waffe wechseln (6)</span><strong>Tab / U</strong></div>
            <div class="rt-km-row"><span>Ziel-Lock / Unlock</span><strong>T</strong></div>
            <div class="rt-km-row"><span>Flares / Chaff (6er Burst)</span><strong>C</strong></div>
            <div class="rt-km-row"><span>Bandits / Flotte umschalten</span><strong>K / N</strong></div>
            <div class="rt-km-row"><span>Schnellkamera (Cockpit/Chase/TGP)</span><strong>V</strong></div>
            <div class="rt-km-row"><span>TGP Zoom / FLIR WHOT-BHOT</span><strong>Z / I (in TGP)</strong></div>
            <div class="rt-km-row"><span>Kopf-Drehung / Pointer-Lock</span><strong>Maus / X</strong></div>
          </div>
        </div>
      </div>
    `;
    const closeCtrlBtn = ctrlModal.querySelector('.rt-ctrl-close') as HTMLButtonElement;
    this.attachUiAudio(closeCtrlBtn);
    closeCtrlBtn.addEventListener('click', () => this.setControlsModalOpen(false));
    ctrlModal.addEventListener('click', (e) => {
      if (e.target === ctrlModal) this.setControlsModalOpen(false);
    });
    this.menuControlsModalEl = ctrlModal;
    overlay.appendChild(ctrlModal);

    hud.appendChild(overlay);
    this.setMenuScreen('HOME');
    this.syncMenuDraftUI();
  }

  private setMenuScreen(screen: 'HOME' | 'HANGAR'): void {
    this.activeMenuScreen = screen;
    this.menuHomeScreenEl.classList.toggle('is-hidden', screen !== 'HOME');
    this.menuHangarScreenEl.classList.toggle('is-hidden', screen !== 'HANGAR');
  }

  private setControlsModalOpen(open: boolean): void {
    this.controlsModalOpen = open;
    this.menuControlsModalEl.classList.toggle('is-hidden', !open);
  }

  private syncMenuDraftUI(): void {
    const c = this.menuDraftConfig;
    this.menuStartCat1Btn.classList.toggle('is-active', c.startMode === 'CAT1');
    this.menuStartAirBtn.classList.toggle('is-active', c.startMode === 'AIRBORNE');
    this.menuAmmoRealBtn.classList.toggle('is-active', !c.infiniteAmmo);
    this.menuAmmoInfBtn.classList.toggle('is-active', c.infiniteAmmo);

    const setText = (k: string, v: number) => {
      const el = this.menuStepValEls.get(k);
      if (el) el.textContent = String(v);
    };
    setText('gun', c.gunAmmo);
    setText('aim9x', c.aim9xAmmo);
    setText('aim120', c.aim120Ammo);
    setText('harpoon', c.harpoonAmmo);
    setText('mk83', c.mk83Ammo);
    setText('zuni', c.zuniAmmo);
    setText('flares', c.flares);

    const presetMatch = (
      id: string,
      g: number, a9: number, a120: number, h: number, m: number, z: number, f: number
    ) => {
      const btn = this.menuPresetBtns.get(id);
      if (!btn) return;
      btn.classList.toggle(
        'is-active',
        c.gunAmmo === g &&
          c.aim9xAmmo === a9 &&
          c.aim120Ammo === a120 &&
          c.harpoonAmmo === h &&
          c.mk83Ammo === m &&
          c.zuniAmmo === z &&
          c.flares === f
      );
    };
    presetMatch('ALLROUND', 578, 4, 4, 4, 8, 16, 96);
    presetMatch('SEEZIEL', 578, 2, 2, 6, 12, 16, 96);
    presetMatch('LUFTKAMPF', 578, 8, 8, 0, 0, 0, 144);
    presetMatch('ZUNI', 578, 2, 2, 2, 6, 32, 96);

    this.menuSummaryStartEl.textContent = c.startMode === 'AIRBORNE' ? 'LUFT +1 KM' : 'CAT 1';
    this.menuSummaryBurstsEl.textContent = `${Math.floor(c.flares / 6)}×`;
    this.menuSummaryAmmoEl.textContent = c.infiniteAmmo ? '∞' : 'REAL';
  }

  private buildDestroyOverlay(hud: HTMLElement): void {
    const el = document.createElement('div');
    el.className = 'rt-destroy-overlay is-hidden';
    el.innerHTML = `
      <div class="rt-destroy-flash"></div>
      <div class="rt-destroy-vignette"></div>
      <div class="rt-letterbox rt-letterbox-top"></div>
      <div class="rt-letterbox rt-letterbox-bot"></div>
      <div class="rt-destroy-center">
        <div class="rt-destroy-rule"></div>
        <div class="rt-destroy-signal">SIGNAL VERLOREN // VIPER 1 &mdash; TELEMETRIE ABGEBROCHEN</div>
        <div class="rt-destroy-title">FLUGZEUG ZERST&Ouml;RT</div>
        <div class="rt-destroy-meta">
          <span class="rt-destroy-cause">URSACHE: TOTALVERLUST</span>
          <span class="rt-destroy-stats">FLUGZEIT 00:00 &middot; ABSCH&Uuml;SSE 0 &middot; SCHIFFE 0</span>
        </div>
        <div class="rt-destroy-rule"></div>
      </div>
      <div class="rt-destroy-actions">
        <button type="button" class="rt-destroy-btn rt-destroy-retry">[R] ERNEUT STARTEN</button>
        <button type="button" class="rt-destroy-btn rt-destroy-menu">HAUPTMEN&Uuml;</button>
      </div>
    `;
    this.destroyCauseEl = el.querySelector('.rt-destroy-cause') as HTMLElement;
    this.destroyStatsEl = el.querySelector('.rt-destroy-stats') as HTMLElement;
    const retryBtn = el.querySelector('.rt-destroy-retry') as HTMLButtonElement;
    this.attachUiAudio(retryBtn);
    retryBtn.addEventListener('click', () => {
      retryBtn.blur();
      this.engine.restartSortie();
    });
    const menuBtn = el.querySelector('.rt-destroy-menu') as HTMLButtonElement;
    this.attachUiAudio(menuBtn);
    menuBtn.addEventListener('click', () => {
      menuBtn.blur();
      this.setMenuScreen('HOME');
      this.engine.openMainMenu();
    });
    this.destroyOverlayEl = el;
    hud.appendChild(el);
  }

  private toggleMissionBriefing(): void {
    this.missionBriefingOpen = !this.missionBriefingOpen;
    this.missionModal.classList.toggle('is-hidden', !this.missionBriefingOpen);
    this.missionsButton.classList.toggle('is-active', this.missionBriefingOpen);
  }

  private closeMissionBriefing(): void {
    this.missionBriefingOpen = false;
    this.missionModal.classList.add('is-hidden');
    this.missionsButton.classList.remove('is-active');
  }

  private renderMissionCards(
    missions: readonly GeneratedMission[],
    selectedArchetype: MissionArchetype
  ): void {
    this.missionGrid.innerHTML = '';
    for (const m of missions) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `rt-mission-card${m.archetype === selectedArchetype ? ' is-selected' : ''}`;
      const threatLine =
        m.hasFleet && m.banditWaves > 0
          ? `4 Ships + ${m.wave1Count} Bandits`
          : m.hasFleet
            ? m.hvtOnly
              ? 'HVT: DDG + 2× Cargo'
              : 'DDG + FFG + 2× Cargo'
            : `${m.banditWaves} Waves (${m.totalTargetBandits} Bandits)`;
      card.innerHTML = `
        <div class="rt-mc-top">
          <span class="rt-mc-arch">${m.archetypeLabel}</span>
          <span class="rt-mc-env">${m.weather} · ${m.seaState}</span>
        </div>
        <div class="rt-mc-code">${m.codeName}</div>
        <div class="rt-mc-desc">${m.briefingText}</div>
        <div class="rt-mc-meta">
          <span>${threatLine}</span>
          <span>${m.hasFleet ? `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM` : 'CVN-76 AIRSPACE'}</span>
        </div>
        <div class="rt-mc-wpn">${m.recommendedWeapons}</div>
      `;
      card.addEventListener('click', () => {
        this.engine.selectMissionArchetype(m.archetype);
      });
      this.missionGrid.appendChild(card);
    }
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

    const menuOpen = Boolean(snap.menuOpen);
    const sessionStarted = Boolean(snap.sessionStarted);
    const isCrashed = snap.flight.phase === 'CRASHED';
    if (menuOpen && !this.lastMenuOpen) {
      this.setMenuScreen('HOME');
      this.setControlsModalOpen(false);
      const defaultItem = sessionStarted && !isCrashed ? this.menuResumeBtn : this.menuQuickStartBtn;
      for (const item of this.menuRailButtons) {
        item.classList.toggle('is-active', item === defaultItem);
      }
      this.menuDescEl.textContent =
        defaultItem === this.menuResumeBtn
          ? 'Laufenden Einsatz auf CVN-76 ohne Unterbrechung fortsetzen.'
          : 'Sofortstart auf Katapult 1 — ausgeglichene Allround-Bewaffnung.';
    }
    this.lastMenuOpen = menuOpen;
    this.lastSessionStarted = sessionStarted;

    this.mainMenuEl.classList.toggle('is-hidden', !menuOpen);
    this.menuEnvStripTextEl.textContent = `WETTER: ${snap.weather} · SEE: ${snap.seaState}`;
    this.menuResumeBtn.classList.toggle('is-hidden', !sessionStarted || isCrashed);
    this.topLeftPanel.classList.toggle('is-hidden', menuOpen || this.topPanelCollapsed);
    this.menuCollapsedPill.classList.toggle('is-hidden', menuOpen || !this.topPanelCollapsed);

    const showDestroy = isCrashed && !menuOpen;
    this.destroyOverlayEl.classList.toggle('is-hidden', !showDestroy);
    if (showDestroy && !this.wasDestroyVisible) {
      this.destroyOverlayEl.classList.remove('is-active');
      void this.destroyOverlayEl.offsetWidth;
      this.destroyOverlayEl.classList.add('is-active');
    } else if (!showDestroy && this.wasDestroyVisible) {
      this.destroyOverlayEl.classList.remove('is-active');
    }
    this.wasDestroyVisible = showDestroy;

    if (showDestroy) {
      const threatLabel =
        snap.fatalThreatKind === 'LR_SAM'
          ? 'LR-SAM'
          : snap.fatalThreatKind === 'MR_SAM'
            ? 'MR-SAM'
            : snap.fatalThreatKind === 'BVR_AAM'
              ? 'BVR-AAM'
              : snap.fatalThreatKind === 'IR_AAM'
                ? 'IR-AAM'
                : 'RAKETE';
      const causeText =
        snap.flight.crashReason === 'MISSILE'
          ? `URSACHE: ABGESCHOSSEN — ${threatLabel}`
          : snap.flight.crashReason === 'GUNFIRE'
            ? 'URSACHE: ABGESCHOSSEN — BORDKANONE'
            : snap.flight.crashReason === 'OCEAN'
              ? 'URSACHE: OZEAN-AUFPRALL'
              : snap.flight.crashReason === 'ISLAND'
                ? 'URSACHE: INSEL-KOLLISION'
                : snap.flight.crashReason === 'COLLISION'
                  ? 'URSACHE: LUFTKOLLISION'
                  : 'URSACHE: DECK-AUFPRALL';
      this.destroyCauseEl.textContent = causeText;
      const elapsedSec = Math.max(0, Math.floor(snap.sortieElapsedSec ?? 0));
      const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
      const ss = String(elapsedSec % 60).padStart(2, '0');
      const airKills = snap.combat?.splashCount ?? 0;
      const shipsSunk = snap.combat?.shipsSunkCount ?? 0;
      this.destroyStatsEl.textContent = `FLUGZEIT ${mm}:${ss} · ABSCHÜSSE ${airKills} · SCHIFFE ${shipsSunk}`;
    }

    const mission = snap.mission;
    const missionActive = mission?.status === 'ACTIVE' || mission?.status === 'RTB';
    const banditsOn = Boolean(snap.combat?.combatEnabled);
    const fleetOn = Boolean(snap.combat?.fleetEnabled);
    this.phaseEl.textContent = missionActive && mission?.activeMission
      ? `CVN-76 // ${mission.activeMission.codeName}`
      : banditsOn && fleetOn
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
        'Combat Mode Active (∞ Ammo in Free Flight) — Click or press [K] for Free Flight';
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

    // Mission button & top-right Objective Tracker
    this.missionsButton.classList.toggle('is-mission-live', missionActive);
    this.missionAbortBtn.classList.toggle('is-hidden', !missionActive);
    if (mission) {
      const sig = `${mission.selectedArchetype}|${mission.previewMissions.map((m) => m.id).join(',')}`;
      if (sig !== this.lastPreviewSignature) {
        this.lastPreviewSignature = sig;
        this.renderMissionCards(mission.previewMissions, mission.selectedArchetype);
      }

      if (missionActive && mission.activeMission) {
        this.missionTracker.classList.remove('is-hidden');
        this.missionTracker.classList.toggle('is-rtb', mission.status === 'RTB');
        this.trackerOpEl.textContent = mission.activeMission.codeName;
        this.trackerTimeEl.textContent = formatMissionTime(mission.elapsedSeconds);
        this.trackerPrimaryEl.textContent = mission.objectivePrimaryLine;
        this.trackerDetailEl.textContent = mission.objectiveDetailLine;
        this.trackerWingmanEl.textContent =
          snap.wingmanOrder === 'ENGAGE'
            ? '[Y] VIPER 2: ENGAGING'
            : '[Y] VIPER 2: FORM UP';
      } else {
        this.missionTracker.classList.add('is-hidden');
      }

      const showDebrief = mission.status === 'DEBRIEF' && Boolean(mission.debrief) && !this.debriefDismissed;
      this.debriefModal.classList.toggle('is-hidden', !showDebrief);
      if (showDebrief && mission.debrief) {
        const db = mission.debrief;
        this.debriefGradeEl.textContent = db.grade;
        this.debriefGradeEl.className = `rt-debrief-grade is-grade-${db.grade.toLowerCase()}`;
        this.debriefOpEl.textContent = db.codeName;
        this.debriefArchEl.textContent = db.archetypeLabel;
        this.debriefTimeEl.textContent = formatMissionTime(db.elapsedSeconds);
        this.debriefWireEl.textContent = `${db.trappedWire}-WIRE`;
        this.debriefKillsEl.textContent = `${db.totalTargetsDestroyed} (${db.shipsDestroyed}S / ${db.banditsDestroyed}A)`;
        this.debriefDmgEl.textContent = `${db.damageTakenPct}%`;
        this.debriefRearmsEl.textContent = String(db.rearmsCount);
      }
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

    // Flip Jet indicator (debug toggle inside [F3] Telemetry — [J] reassigned to Missions)
    this.flipJetBtn.textContent = `Flip Jet ${snap.jetFlipped ? '180°' : '0°'}`;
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

    const k = event.key.toLowerCase();
    if (k === 'escape') {
      event.preventDefault();
      if (this.controlsModalOpen) {
        this.setControlsModalOpen(false);
      } else if (this.missionBriefingOpen) {
        this.closeMissionBriefing();
      } else if (!this.debriefModal.classList.contains('is-hidden')) {
        this.debriefDismissed = true;
        this.debriefModal.classList.add('is-hidden');
      } else if (this.lastMenuOpen && this.activeMenuScreen === 'HANGAR') {
        this.setMenuScreen('HOME');
      } else if (this.lastMenuOpen && this.lastSessionStarted) {
        this.engine.resumeFromMainMenu();
      } else {
        this.setMenuScreen('HOME');
        this.engine.openMainMenu();
      }
      return;
    }

    if (k === 'm') {
      this.engine.toggleAudioMute();
      return;
    }

    // Ignore flight/camera hotkeys while Main Menu overlay is open
    if (this.lastMenuOpen) return;

    switch (event.code) {
      case 'Digit1':
        this.engine.setCameraMode('COCKPIT');
        return;
      case 'Digit2':
        this.engine.setCameraMode('CHASE');
        return;
      case 'Digit3':
        this.engine.setCameraMode('ORBIT');
        return;
      case 'Digit4':
        this.engine.setCameraMode('TOWER');
        return;
      case 'Digit5':
        this.engine.setCameraMode('TGP');
        return;
      default:
        break;
    }

    switch (k) {
      case 'v':
        event.preventDefault();
        this.engine.cycleQuickCamera();
        break;
      case 'x':
        this.engine.togglePointerLock();
        break;
      case 'p':
        event.preventDefault();
        this.engine.toggleAclsAutoland();
        break;
      case 'y':
        event.preventDefault();
        this.engine.cycleWingmanOrder();
        break;
      case 'j':
        event.preventDefault();
        this.toggleMissionBriefing();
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
