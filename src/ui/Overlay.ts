import { MEDAL_DEFS, PILOT_RANKS, RACK_DEFS, SKIN_DEFS } from '../career/CareerManager';
import type { Engine } from '../engine/Engine';
import { MISSION_ARCHETYPES, MISSION_DIFFICULTIES } from '../missions/MissionManager';
import type {
  AssetStatus,
  CameraMode,
  CareerSnapshot,
  DropInAssetKey,
  GeneratedMission,
  HornetSkinId,
  LoadoutRackId,
  MissionArchetype,
  MissionDifficulty,
  MissionLoadoutCounts,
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

const ARCHETYPE_SHORT_LABELS: Record<MissionArchetype, string> = {
  LUFTSCHLACHT: 'LUFTSCHLACHT',
  FLOTTENSCHLAG: 'FLOTTENSCHLAG',
  STAFFELANGRIFF: 'STAFFELANGRIFF',
  TRAEGERJAGD: 'TRÄGERJAGD',
  NACHT_EINSATZ: 'NACHT-EINSATZ',
};

type MenuScreen = 'HOME' | 'HANGAR' | 'MISSIONS' | 'CAREER';

function formatMissionTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function applyRackPreview(base: MissionLoadoutCounts, rack: LoadoutRackId): MissionLoadoutCounts {
  if (rack === 'LUFTUEBERLEGENHEIT') {
    return {
      gun: base.gun,
      aim9x: base.aim9x + 2,
      aim120: base.aim120 + 2,
      harpoon: Math.max(0, base.harpoon - 2),
      mk83: Math.max(0, base.mk83 - 4),
      zuni: base.zuni,
      flares: Math.max(base.flares, 120),
    };
  }
  if (rack === 'SCHWERER_SCHLAG') {
    return {
      gun: base.gun,
      aim9x: Math.max(2, base.aim9x - 2),
      aim120: Math.max(2, base.aim120 - 2),
      harpoon: base.harpoon + 2,
      mk83: base.mk83 + 4,
      zuni: Math.max(base.zuni, 32),
      flares: base.flares,
    };
  }
  return { ...base };
}

function formatShipComposition(m: GeneratedMission): string {
  if (!m.hasFleet || m.shipClasses.length === 0) return 'KEINE';
  const counts = new Map<string, number>();
  for (const c of m.shipClasses) {
    const label = c === 'CARGO' ? 'CRG' : c;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const order = ['CV', 'DDG', 'FFG', 'CRG'];
  const parts: string[] = [];
  for (const key of order) {
    const n = counts.get(key);
    if (!n) continue;
    parts.push(n > 1 ? `${n}× ${key}` : key);
  }
  return parts.join(' + ');
}

function renderRankStripesSvg(stripes: number): string {
  const count = Math.max(1, Math.min(6, stripes));
  const bars: string[] = [];
  const gap = 5;
  const w = 4;
  const totalW = count * w + (count - 1) * gap;
  const startX = Math.max(2, (56 - totalW) * 0.5);
  for (let i = 0; i < count; i++) {
    const x = startX + i * (w + gap);
    bars.push(`<rect x="${x}" y="3" width="${w}" height="18" fill="#f0a528" />`);
  }
  return `<svg viewBox="0 0 56 24" class="rt-rank-stripes-svg" aria-hidden="true">${bars.join('')}</svg>`;
}

function renderMedalRibbonSvg(ribbonHex: string, stripeHex: string, earned: boolean): string {
  const star = earned
    ? `<polygon points="22,6 23.2,9.2 26.6,9.2 23.8,11.1 24.8,14.2 22,12.3 19.2,14.2 20.2,11.1 17.4,9.2 20.8,9.2" fill="#f8fafc" />`
    : '';
  return `<svg viewBox="0 0 44 20" class="rt-medal-ribbon-svg" aria-hidden="true">
    <rect x="0" y="0" width="44" height="20" fill="${ribbonHex}" />
    <rect x="7" y="0" width="4" height="20" fill="${stripeHex}" opacity="0.9" />
    <rect x="33" y="0" width="4" height="20" fill="${stripeHex}" opacity="0.9" />
    <rect x="0" y="0" width="44" height="20" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="1" />
    ${star}
  </svg>`;
}

/**
 * Unified AAA military HUD & menu shell matching the ÜBUNGSPLATZ slate/amber design system:
 * - Single-row top-left command strip + collapsible [O] options drawer
 * - Sleek bottom-left camera strip & unified [?] STEUERUNG modal
 * - Top-right countdown Mission Objective Tracker & [F3] Telemetry
 * - 4-screen zero-scrollbar Main Menu (HOME, ÜBUNGSPLATZ, MISSIONEN, KARRIERE)
 * - Cinematic Destruction / MISSION GESCHEITERT overlay & EINSATZ-AUSWERTUNG debrief
 */
export class Overlay {
  private readonly root: HTMLElement;
  private readonly engine: Engine;

  private readonly weatherButtons = new Map<WeatherPreset, HTMLButtonElement>();
  private readonly seaButtons = new Map<SeaState, HTMLButtonElement>();
  private readonly cameraButtons = new Map<CameraMode, HTMLButtonElement>();
  private readonly assetBadgeEls = new Map<DropInAssetKey, HTMLElement>();

  private hudEl!: HTMLElement;
  private topLeftCmdStrip!: HTMLElement;
  private optionsToggleBtn!: HTMLButtonElement;
  private optionsDrawer!: HTMLElement;
  private bottomLeftBar!: HTMLElement;
  private topRightStack!: HTMLElement;

  private optionsModeEl!: HTMLElement;
  private audioButton!: HTMLButtonElement;
  private banditsButton!: HTMLButtonElement;
  private fleetButton!: HTMLButtonElement;
  private missionsButton!: HTMLButtonElement;
  private f3ToggleButton!: HTMLButtonElement;
  private telemetryPanel!: HTMLElement;
  private tgpZoomBtn!: HTMLButtonElement;
  private tgpFlirBtn!: HTMLButtonElement;

  // Top-right Mission Objective Tracker
  private missionTracker!: HTMLElement;
  private trackerOpEl!: HTMLElement;
  private trackerDiffEl!: HTMLElement;
  private trackerTimeEl!: HTMLElement;
  private trackerPrimaryEl!: HTMLElement;
  private trackerDetailEl!: HTMLElement;
  private trackerWingmanEl!: HTMLElement;
  private trackerRtbBtn!: HTMLButtonElement;

  // Mission Debrief Modal (EINSATZ-AUSWERTUNG)
  private debriefModal!: HTMLElement;
  private debriefGradeEl!: HTMLElement;
  private debriefKickerEl!: HTMLElement;
  private debriefOpEl!: HTMLElement;
  private debriefArchEl!: HTMLElement;
  private debriefTimeEl!: HTMLElement;
  private debriefKillsEl!: HTMLElement;
  private debriefShipsEl!: HTMLElement;
  private debriefDmgEl!: HTMLElement;
  private debriefLandEl!: HTMLElement;
  private debriefXpEl!: HTMLElement;
  private debriefRankLabelEl!: HTMLElement;
  private debriefXpBarFillEl!: HTMLElement;
  private debriefUnlocksEl!: HTMLElement;
  private debriefDismissed = false;

  // Main Menu (HOME | HANGAR | MISSIONS | CAREER) + unified STEUERUNG modal
  private activeMenuScreen: MenuScreen = 'HOME';
  private pendingMenuScreen: MenuScreen | null = null;
  private controlsModalOpen = false;
  private mainMenuEl!: HTMLElement;
  private menuHomeScreenEl!: HTMLElement;
  private menuHangarScreenEl!: HTMLElement;
  private menuMissionsScreenEl!: HTMLElement;
  private menuCareerScreenEl!: HTMLElement;
  private menuCareerLineEl!: HTMLElement;
  private menuResumeBtn!: HTMLButtonElement;
  private menuQuickStartBtn!: HTMLButtonElement;
  private menuRailButtons: HTMLElement[] = [];
  private menuDescEl!: HTMLElement;
  private menuEnvStripTextEl!: HTMLElement;
  private menuControlsModalEl!: HTMLElement;

  // Screen B: ÜBUNGSPLATZ state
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

  // Screen C: MISSIONEN // EINSATZBRIEFING elements
  private briefDiffBtns = new Map<MissionDifficulty, HTMLButtonElement>();
  private briefArchBtns = new Map<MissionArchetype, HTMLButtonElement>();
  private briefCodenameEl!: HTMLElement;
  private briefArchEl!: HTMLElement;
  private briefTimeEl!: HTMLElement;
  private briefEnvEl!: HTMLElement;
  private briefSquadEl!: HTMLElement;
  private briefSeaEl!: HTMLElement;
  private briefAirEl!: HTMLElement;
  private briefSectorEl!: HTMLElement;
  private briefTextEl!: HTMLElement;
  private briefLoadoutEl!: HTMLElement;
  private briefRackBtns = new Map<LoadoutRackId, HTMLButtonElement>();
  private briefSkinBtns = new Map<HornetSkinId, HTMLButtonElement>();
  private briefAbortBtn!: HTMLButtonElement;

  // Screen D: KARRIERE // PILOTENAKTE elements
  private careerStripesEl!: HTMLElement;
  private careerRankNameEl!: HTMLElement;
  private careerXpTextEl!: HTMLElement;
  private careerXpBarFillEl!: HTMLElement;
  private careerStatMissionsEl!: HTMLElement;
  private careerStatKillsEl!: HTMLElement;
  private careerStatShipsEl!: HTMLElement;
  private careerMedalGridEl!: HTMLElement;
  private careerSkinGridEl!: HTMLElement;
  private careerRackGridEl!: HTMLElement;
  private lastCareerSig = '';

  // Destruction / Mission Fail overlay
  private destroyOverlayEl!: HTMLElement;
  private destroySignalEl!: HTMLElement;
  private destroyTitleEl!: HTMLElement;
  private destroyCauseEl!: HTMLElement;
  private destroyStatsEl!: HTMLElement;
  private destroyRetryBtn!: HTMLButtonElement;
  private wasDestroyVisible = false;

  // [F3] Telemetry elements
  private fpsEl!: HTMLElement;
  private frameEl!: HTMLElement;
  private drawEl!: HTMLElement;
  private triEl!: HTMLElement;
  private deckEl!: HTMLElement;
  private hpEl!: HTMLElement;
  private flipJetBtn!: HTMLButtonElement;
  private stormFlashBtn!: HTMLButtonElement;
  private ctrlInvertPitchBtn!: HTMLButtonElement;

  private lastMenuOpen = false;
  private lastSessionStarted = false;
  private lastCanQuickComplete = false;
  private lastCrashedOrFailed = false;
  private telemetryVisible = false;
  private optionsDrawerOpen = false;
  private unsubscribeTelemetry: () => void;

  constructor(root: HTMLElement, engine: Engine) {
    this.root = root;
    this.engine = engine;

    this.renderShell();
    this.engine.registerControlsOpener(() => this.setControlsModalOpen(true));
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

    // ─── Top-Left Single-Row Command Strip (Unified AAA Slate + Amber Left Tick) ───
    const cmdStrip = document.createElement('nav');
    cmdStrip.className = 'rt-cmd-strip';
    this.topLeftCmdStrip = cmdStrip;

    this.optionsToggleBtn = document.createElement('button');
    this.optionsToggleBtn.type = 'button';
    this.optionsToggleBtn.className = 'rt-cmd-btn rt-cmd-opt';
    this.optionsToggleBtn.innerHTML = `[O] OPTIONEN <span class="rt-cmd-caret">&#9662;</span>`;
    this.optionsToggleBtn.title = 'Wetter, Seegang, Audio & [F3] Telemetrie umschalten ([O])';
    this.attachUiAudio(this.optionsToggleBtn);
    this.optionsToggleBtn.addEventListener('click', () => {
      this.optionsToggleBtn.blur();
      this.toggleOptionsDrawer();
    });

    this.banditsButton = document.createElement('button');
    this.banditsButton.type = 'button';
    this.banditsButton.className = 'rt-cmd-btn';
    this.banditsButton.textContent = '[K] BANDITS';
    this.banditsButton.title = 'Bandits umschalten ([K])';
    this.attachUiAudio(this.banditsButton);
    this.banditsButton.addEventListener('click', () => {
      this.banditsButton.blur();
      this.engine.toggleBandits();
    });

    this.fleetButton = document.createElement('button');
    this.fleetButton.type = 'button';
    this.fleetButton.className = 'rt-cmd-btn';
    this.fleetButton.textContent = '[N] FLEET';
    this.fleetButton.title = 'Feindflotte umschalten ([N])';
    this.attachUiAudio(this.fleetButton);
    this.fleetButton.addEventListener('click', () => {
      this.fleetButton.blur();
      this.engine.toggleFleet();
    });

    this.missionsButton = document.createElement('button');
    this.missionsButton.type = 'button';
    this.missionsButton.className = 'rt-cmd-btn';
    this.missionsButton.textContent = '[J] MISSIONEN';
    this.missionsButton.title = 'Einsatzbriefing öffnen ([J])';
    this.attachUiAudio(this.missionsButton);
    this.missionsButton.addEventListener('click', () => {
      this.missionsButton.blur();
      this.openMenuOn('MISSIONS');
    });

    const menuOpenBtn = document.createElement('button');
    menuOpenBtn.type = 'button';
    menuOpenBtn.className = 'rt-cmd-btn rt-cmd-menu';
    menuOpenBtn.textContent = 'MENÜ';
    menuOpenBtn.title = 'Hauptmenü öffnen ([Esc])';
    this.attachUiAudio(menuOpenBtn);
    menuOpenBtn.addEventListener('click', () => {
      menuOpenBtn.blur();
      this.openMenuOn('HOME');
    });

    cmdStrip.append(
      this.optionsToggleBtn,
      this.banditsButton,
      this.fleetButton,
      this.missionsButton,
      menuOpenBtn
    );

    // ─── Collapsible [O] Options Drawer ───
    const optDrawer = document.createElement('section');
    optDrawer.className = 'rt-options-drawer is-hidden';
    this.optionsDrawer = optDrawer;

    const skyRow = document.createElement('div');
    skyRow.className = 'rt-opt-row';
    const skyLbl = document.createElement('span');
    skyLbl.className = 'rt-opt-lbl';
    skyLbl.textContent = 'WETTER';
    const skyGrp = document.createElement('div');
    skyGrp.className = 'rt-opt-seg-row';
    for (const preset of WEATHER_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-seg-btn rt-opt-btn';
      btn.textContent = preset;
      this.attachUiAudio(btn);
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setWeather(preset);
      });
      this.weatherButtons.set(preset, btn);
      skyGrp.appendChild(btn);
    }
    const rndBtn = document.createElement('button');
    rndBtn.type = 'button';
    rndBtn.className = 'rt-seg-btn rt-opt-btn rt-opt-rnd';
    rndBtn.textContent = 'ZUFALL';
    rndBtn.title = 'Zufälliges Wetter & passenden Seegang wählen';
    this.attachUiAudio(rndBtn);
    rndBtn.addEventListener('click', () => {
      rndBtn.blur();
      this.engine.rollRandomWeather();
    });
    skyGrp.appendChild(rndBtn);
    skyRow.append(skyLbl, skyGrp);

    const seaRow = document.createElement('div');
    seaRow.className = 'rt-opt-row';
    const seaLbl = document.createElement('span');
    seaLbl.className = 'rt-opt-lbl';
    seaLbl.textContent = 'SEEGANG';
    const seaGrp = document.createElement('div');
    seaGrp.className = 'rt-opt-seg-row';
    for (const sea of SEA_STATES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-seg-btn rt-opt-btn';
      btn.textContent = sea;
      this.attachUiAudio(btn);
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setSeaState(sea);
      });
      this.seaButtons.set(sea, btn);
      seaGrp.appendChild(btn);
    }
    seaRow.append(seaLbl, seaGrp);

    const utilRow = document.createElement('div');
    utilRow.className = 'rt-opt-row rt-opt-util-row';
    const utilBtns = document.createElement('div');
    utilBtns.className = 'rt-opt-seg-row';

    this.audioButton = document.createElement('button');
    this.audioButton.type = 'button';
    this.audioButton.className = 'rt-seg-btn rt-opt-btn';
    this.audioButton.textContent = 'TON AKTIVIEREN';
    this.audioButton.addEventListener('click', () => {
      this.audioButton.blur();
      this.engine.handleAudioButtonClick();
    });

    this.f3ToggleButton = document.createElement('button');
    this.f3ToggleButton.type = 'button';
    this.f3ToggleButton.className = 'rt-seg-btn rt-opt-btn';
    this.f3ToggleButton.textContent = '[F3] TELEMETRIE';
    this.attachUiAudio(this.f3ToggleButton);
    this.f3ToggleButton.addEventListener('click', () => {
      this.f3ToggleButton.blur();
      this.toggleTelemetry();
    });

    utilBtns.append(this.audioButton, this.f3ToggleButton);

    this.optionsModeEl = document.createElement('span');
    this.optionsModeEl.className = 'rt-opt-mode';
    this.optionsModeEl.textContent = 'CVN-76 // FREIFLUG';

    utilRow.append(utilBtns, this.optionsModeEl);
    optDrawer.append(skyRow, seaRow, utilRow);

    // ─── Top-Right [F3] Telemetry Panel ───
    const telemetry = document.createElement('aside');
    telemetry.className = 'rt-aaa-box rt-telemetry is-hidden';
    this.telemetryPanel = telemetry;

    const telHeader = document.createElement('div');
    telHeader.className = 'rt-section-title';
    telHeader.innerHTML = `<span>TELEMETRIE</span><span class="rt-kbd">F3</span>`;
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

    const flipRow = document.createElement('div');
    flipRow.className = 'rt-flip-row';
    this.flipJetBtn = document.createElement('button');
    this.flipJetBtn.type = 'button';
    this.flipJetBtn.className = 'rt-seg-btn rt-btn-compact';
    this.flipJetBtn.addEventListener('click', () => {
      this.flipJetBtn.blur();
      this.engine.toggleFlipJet();
    });
    flipRow.appendChild(this.flipJetBtn);
    telemetry.appendChild(flipRow);

    // ─── Top-Right Stack: Mission Objective Tracker + [F3] Telemetry ───
    const topRightStack = document.createElement('div');
    topRightStack.className = 'rt-top-right-stack';
    this.topRightStack = topRightStack;

    const tracker = document.createElement('aside');
    tracker.className = 'rt-aaa-box rt-mission-tracker is-hidden';
    tracker.innerHTML = `
      <div class="rt-tracker-head">
        <div class="rt-tracker-op-wrap">
          <span class="rt-tracker-op" data-tr="op">OP EISENFLUT</span>
          <span class="rt-tracker-diff" data-tr="diff">MITTEL</span>
        </div>
        <span class="rt-tracker-time" data-tr="time">08:00</span>
      </div>
      <div class="rt-tracker-primary" data-tr="primary">FEINDFLOTTE VERSENKEN</div>
      <div class="rt-tracker-detail" data-tr="detail">BRG 000° · 18.0 KM</div>
      <div class="rt-tracker-wing" data-tr="wing">[Y] STAFFEL (2 JETS): FORMATION</div>
      <button type="button" class="rt-tracker-rtb-btn is-hidden" data-tr="rtb">[ENTER] ABSCHLIESSEN &middot; CVN-76 (+150 XP)</button>
    `;
    this.missionTracker = tracker;
    this.trackerOpEl = tracker.querySelector('[data-tr="op"]') as HTMLElement;
    this.trackerDiffEl = tracker.querySelector('[data-tr="diff"]') as HTMLElement;
    this.trackerTimeEl = tracker.querySelector('[data-tr="time"]') as HTMLElement;
    this.trackerPrimaryEl = tracker.querySelector('[data-tr="primary"]') as HTMLElement;
    this.trackerDetailEl = tracker.querySelector('[data-tr="detail"]') as HTMLElement;
    this.trackerWingmanEl = tracker.querySelector('[data-tr="wing"]') as HTMLElement;
    this.trackerRtbBtn = tracker.querySelector('[data-tr="rtb"]') as HTMLButtonElement;
    this.attachUiAudio(this.trackerRtbBtn);
    this.trackerRtbBtn.addEventListener('click', () => {
      this.trackerRtbBtn.blur();
      this.engine.completeMissionQuick();
    });

    topRightStack.append(tracker, telemetry);

    // ─── Bottom-Left Camera Strip (Flat Slate + 2px Amber Active Underline) ───
    const bottomLeft = document.createElement('section');
    bottomLeft.className = 'rt-bottom-left';
    this.bottomLeftBar = bottomLeft;

    const camGroup = document.createElement('div');
    camGroup.className = 'rt-cam-group';
    for (const cam of CAMERA_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-cam-btn';
      btn.textContent = `[${cam.key}] ${cam.label}`;
      this.attachUiAudio(btn);
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setCameraMode(cam.mode);
      });
      this.cameraButtons.set(cam.mode, btn);
      camGroup.appendChild(btn);
    }

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'rt-cam-btn';
    resetBtn.textContent = '[R] CAT 1';
    resetBtn.title = 'F/A-18E auf Katapult 1 zurücksetzen';
    this.attachUiAudio(resetBtn);
    resetBtn.addEventListener('click', () => {
      resetBtn.blur();
      this.engine.resetToCat1();
    });
    camGroup.appendChild(resetBtn);

    this.stormFlashBtn = document.createElement('button');
    this.stormFlashBtn.type = 'button';
    this.stormFlashBtn.className = 'rt-cam-btn';
    this.stormFlashBtn.textContent = '[L] BLITZ';
    this.stormFlashBtn.title = 'Blitz & verzögerten Donner auslösen (STORM / N-STORM)';
    this.stormFlashBtn.style.display = 'none';
    this.attachUiAudio(this.stormFlashBtn);
    this.stormFlashBtn.addEventListener('click', () => {
      this.stormFlashBtn.blur();
      this.engine.triggerLightningTest();
    });
    camGroup.appendChild(this.stormFlashBtn);

    this.tgpZoomBtn = document.createElement('button');
    this.tgpZoomBtn.type = 'button';
    this.tgpZoomBtn.className = 'rt-cam-btn';
    this.tgpZoomBtn.textContent = '[Z] WIDE 1X';
    this.tgpZoomBtn.title = 'LITENING TGP Zoom (1X / 4X / 10X / 22X)';
    this.tgpZoomBtn.style.display = 'none';
    this.attachUiAudio(this.tgpZoomBtn);
    this.tgpZoomBtn.addEventListener('click', () => {
      this.tgpZoomBtn.blur();
      this.engine.cycleTgpZoom();
    });
    camGroup.appendChild(this.tgpZoomBtn);

    this.tgpFlirBtn = document.createElement('button');
    this.tgpFlirBtn.type = 'button';
    this.tgpFlirBtn.className = 'rt-cam-btn';
    this.tgpFlirBtn.textContent = '[I] WHOT';
    this.tgpFlirBtn.title = 'FLIR Polarität umschalten (WHOT / BHOT)';
    this.tgpFlirBtn.style.display = 'none';
    this.attachUiAudio(this.tgpFlirBtn);
    this.tgpFlirBtn.addEventListener('click', () => {
      this.tgpFlirBtn.blur();
      this.engine.toggleTgpFlirMode();
    });
    camGroup.appendChild(this.tgpFlirBtn);

    bottomLeft.appendChild(camGroup);

    // ─── Mission Debrief Card (EINSATZ-AUSWERTUNG — exact ÜBUNGSPLATZ style) ───
    const dModal = document.createElement('div');
    dModal.className = 'rt-modal-backdrop is-hidden';
    dModal.innerHTML = `
      <section class="rt-debrief-modal" role="dialog" aria-label="Einsatz-Auswertung">
        <div class="rt-debrief-top">
          <div class="rt-debrief-grade" data-db="grade">S</div>
          <div class="rt-debrief-meta">
            <div class="rt-hangar-kicker" data-db="kicker">EINSATZ-AUSWERTUNG // MITTEL</div>
            <h2 class="rt-debrief-op" data-db="op">OP EISENFLUT</h2>
            <div class="rt-debrief-arch" data-db="arch">STAFFELANGRIFF</div>
          </div>
        </div>
        <div class="rt-debrief-stats">
          <div class="rt-debrief-stat"><span>RESTZEIT</span><strong data-db="time">04:12</strong></div>
          <div class="rt-debrief-stat"><span>ABSCHÜSSE</span><strong data-db="kills">0</strong></div>
          <div class="rt-debrief-stat"><span>SCHIFFE</span><strong data-db="ships">0</strong></div>
          <div class="rt-debrief-stat"><span>SCHADEN</span><strong data-db="dmg">0%</strong></div>
          <div class="rt-debrief-stat"><span>LANDUNG</span><strong data-db="land">3-WIRE</strong></div>
          <div class="rt-debrief-stat"><span>ERHALTENE XP</span><strong class="is-amber" data-db="xp">+400 XP</strong></div>
        </div>
        <div class="rt-debrief-career">
          <div class="rt-rank-bar-head">
            <span data-db="rank">ENSIGN</span>
            <span data-db="unlocks" class="rt-debrief-unlocks"></span>
          </div>
          <div class="rt-rank-bar"><div class="rt-rank-bar-fill" data-db="xpfill"></div></div>
        </div>
        <div class="rt-debrief-actions">
          <button type="button" class="rt-cta-amber rt-debrief-next" data-db="next">NÄCHSTE MISSION &#9656;</button>
          <button type="button" class="rt-hangar-back rt-debrief-menu" data-db="menu">HAUPTMENÜ</button>
        </div>
      </section>
    `;
    this.debriefModal = dModal;
    this.debriefGradeEl = dModal.querySelector('[data-db="grade"]') as HTMLElement;
    this.debriefKickerEl = dModal.querySelector('[data-db="kicker"]') as HTMLElement;
    this.debriefOpEl = dModal.querySelector('[data-db="op"]') as HTMLElement;
    this.debriefArchEl = dModal.querySelector('[data-db="arch"]') as HTMLElement;
    this.debriefTimeEl = dModal.querySelector('[data-db="time"]') as HTMLElement;
    this.debriefKillsEl = dModal.querySelector('[data-db="kills"]') as HTMLElement;
    this.debriefShipsEl = dModal.querySelector('[data-db="ships"]') as HTMLElement;
    this.debriefDmgEl = dModal.querySelector('[data-db="dmg"]') as HTMLElement;
    this.debriefLandEl = dModal.querySelector('[data-db="land"]') as HTMLElement;
    this.debriefXpEl = dModal.querySelector('[data-db="xp"]') as HTMLElement;
    this.debriefRankLabelEl = dModal.querySelector('[data-db="rank"]') as HTMLElement;
    this.debriefXpBarFillEl = dModal.querySelector('[data-db="xpfill"]') as HTMLElement;
    this.debriefUnlocksEl = dModal.querySelector('[data-db="unlocks"]') as HTMLElement;

    const dbNextBtn = dModal.querySelector('[data-db="next"]') as HTMLButtonElement;
    this.attachUiAudio(dbNextBtn);
    dbNextBtn.addEventListener('click', () => {
      dbNextBtn.blur();
      this.debriefDismissed = false;
      this.engine.launchNextMission();
    });
    const dbMenuBtn = dModal.querySelector('[data-db="menu"]') as HTMLButtonElement;
    this.attachUiAudio(dbMenuBtn);
    dbMenuBtn.addEventListener('click', () => {
      dbMenuBtn.blur();
      this.debriefDismissed = true;
      this.openMenuOn('HOME');
    });

    hud.append(cmdStrip, optDrawer, topRightStack, bottomLeft, dModal);
    this.buildMainMenu(hud);
    this.buildControlsModal(hud);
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
      <div class="rt-menu-career-line">RANG: ENSIGN &middot; 0 XP &middot; VFA-27</div>
    `;
    this.menuCareerLineEl = brand.querySelector('.rt-menu-career-line') as HTMLElement;
    home.appendChild(brand);

    const rail = document.createElement('nav');
    rail.className = 'rt-menu-rail';
    this.menuRailButtons = [];

    const setActiveRailItem = (el: HTMLElement | null, desc: string): void => {
      for (const item of this.menuRailButtons) {
        item.classList.toggle('is-active', item === el);
      }
      if (this.menuDescEl) {
        this.menuDescEl.textContent = desc;
      }
    };

    const descResume = 'Laufenden Einsatz auf CVN-76 ohne Unterbrechung fortsetzen.';
    const descQuick = 'Sofortstart auf Katapult 1 — ausgeglichene Allround-Bewaffnung.';
    const descHangar = 'Bewaffnung, Munitionsmodus und Startposition im Hangar konfigurieren.';
    const descMission = 'Prozedurale Einsätze (Leicht / Mittel / Schwer), Staffel-Kommando & Zeitlimit.';
    const descCareer = 'US-Navy-Ränge, Medaillen, F/A-18E Lackierungen & Rollen-Zuladungen.';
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

    const quickBtn = document.createElement('button');
    quickBtn.type = 'button';
    quickBtn.className = 'rt-rail-item is-active';
    quickBtn.innerHTML = `<span class="rt-rail-title">SCHNELLSTART</span>`;
    this.attachUiAudio(quickBtn);
    quickBtn.addEventListener('pointerenter', () => setActiveRailItem(quickBtn, descQuick));
    quickBtn.addEventListener('focus', () => setActiveRailItem(quickBtn, descQuick));
    quickBtn.addEventListener('click', () => {
      quickBtn.blur();
      this.debriefDismissed = false;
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

    const missionBtn = document.createElement('button');
    missionBtn.type = 'button';
    missionBtn.className = 'rt-rail-item';
    missionBtn.innerHTML = `<span class="rt-rail-title">MISSIONEN</span>`;
    this.attachUiAudio(missionBtn);
    missionBtn.addEventListener('pointerenter', () => setActiveRailItem(missionBtn, descMission));
    missionBtn.addEventListener('focus', () => setActiveRailItem(missionBtn, descMission));
    missionBtn.addEventListener('click', () => {
      missionBtn.blur();
      this.setMenuScreen('MISSIONS');
    });
    this.menuRailButtons.push(missionBtn);
    rail.appendChild(missionBtn);

    const careerBtn = document.createElement('button');
    careerBtn.type = 'button';
    careerBtn.className = 'rt-rail-item';
    careerBtn.innerHTML = `<span class="rt-rail-title">KARRIERE</span>`;
    this.attachUiAudio(careerBtn);
    careerBtn.addEventListener('pointerenter', () => setActiveRailItem(careerBtn, descCareer));
    careerBtn.addEventListener('focus', () => setActiveRailItem(careerBtn, descCareer));
    careerBtn.addEventListener('click', () => {
      careerBtn.blur();
      this.setMenuScreen('CAREER');
    });
    this.menuRailButtons.push(careerBtn);
    rail.appendChild(careerBtn);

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

    // ─── Screen B: ÜBUNGSPLATZ // BEWAFFNUNG ───
    overlay.appendChild(this.buildHangarScreen());

    // ─── Screen C: MISSIONEN // EINSATZBRIEFING ───
    overlay.appendChild(this.buildMissionsScreen());

    // ─── Screen D: KARRIERE // PILOTENAKTE ───
    overlay.appendChild(this.buildCareerScreen());

    hud.appendChild(overlay);
    this.setMenuScreen('HOME');
    this.syncMenuDraftUI();
  }

  private buildHangarScreen(): HTMLElement {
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
      'gun', 'M61A2 VULCAN', '20MM KANONE',
      () => this.menuDraftConfig.gunAmmo,
      () => { this.menuDraftConfig.gunAmmo = cycleVal([0, 578], this.menuDraftConfig.gunAmmo, -1); },
      () => { this.menuDraftConfig.gunAmmo = cycleVal([0, 578], this.menuDraftConfig.gunAmmo, 1); }
    );
    makeWeaponTile(
      'aim9x', 'AIM-9X', 'IR NAHKAMPF',
      () => this.menuDraftConfig.aim9xAmmo,
      () => { this.menuDraftConfig.aim9xAmmo = Math.max(0, this.menuDraftConfig.aim9xAmmo - 1); },
      () => { this.menuDraftConfig.aim9xAmmo = Math.min(8, this.menuDraftConfig.aim9xAmmo + 1); }
    );
    makeWeaponTile(
      'aim120', 'AIM-120', 'BVR RADAR',
      () => this.menuDraftConfig.aim120Ammo,
      () => { this.menuDraftConfig.aim120Ammo = Math.max(0, this.menuDraftConfig.aim120Ammo - 1); },
      () => { this.menuDraftConfig.aim120Ammo = Math.min(8, this.menuDraftConfig.aim120Ammo + 1); }
    );
    makeWeaponTile(
      'harpoon', 'AGM-84 HARPOON', 'ANTI-SCHIFF',
      () => this.menuDraftConfig.harpoonAmmo,
      () => { this.menuDraftConfig.harpoonAmmo = Math.max(0, this.menuDraftConfig.harpoonAmmo - 1); },
      () => { this.menuDraftConfig.harpoonAmmo = Math.min(6, this.menuDraftConfig.harpoonAmmo + 1); }
    );
    makeWeaponTile(
      'mk83', 'MK-83 BOMBEN', '1000 LB CCIP',
      () => this.menuDraftConfig.mk83Ammo,
      () => { this.menuDraftConfig.mk83Ammo = Math.max(0, this.menuDraftConfig.mk83Ammo - 1); },
      () => { this.menuDraftConfig.mk83Ammo = Math.min(12, this.menuDraftConfig.mk83Ammo + 1); }
    );
    makeWeaponTile(
      'zuni', 'ZUNI 127MM', 'RAKETEN-SALVE',
      () => this.menuDraftConfig.zuniAmmo,
      () => { this.menuDraftConfig.zuniAmmo = cycleVal([0, 8, 16, 32], this.menuDraftConfig.zuniAmmo, -1); },
      () => { this.menuDraftConfig.zuniAmmo = cycleVal([0, 8, 16, 32], this.menuDraftConfig.zuniAmmo, 1); }
    );
    makeWeaponTile(
      'flares', 'FLARES / CHAFF', 'TÄUSCHKÖRPER',
      () => this.menuDraftConfig.flares,
      () => { this.menuDraftConfig.flares = cycleVal([48, 96, 144], this.menuDraftConfig.flares, -1); },
      () => { this.menuDraftConfig.flares = cycleVal([48, 96, 144], this.menuDraftConfig.flares, 1); }
    );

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

    const hFoot = document.createElement('div');
    hFoot.className = 'rt-hangar-footer';
    const launchBtn = document.createElement('button');
    launchBtn.type = 'button';
    launchBtn.className = 'rt-cta-amber';
    launchBtn.textContent = 'EINSATZ STARTEN ▸';
    this.attachUiAudio(launchBtn);
    launchBtn.addEventListener('click', () => {
      launchBtn.blur();
      this.debriefDismissed = false;
      this.engine.startTrainingGround({ ...this.menuDraftConfig });
    });
    hFoot.appendChild(launchBtn);
    hangar.appendChild(hFoot);

    return hangar;
  }

  private buildMissionsScreen(): HTMLElement {
    const panel = document.createElement('section');
    panel.className = 'rt-hangar-panel rt-briefing-panel is-hidden';
    this.menuMissionsScreenEl = panel;

    const top = document.createElement('div');
    top.className = 'rt-hangar-top';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'rt-hangar-back';
    backBtn.textContent = '← ZURÜCK';
    this.attachUiAudio(backBtn);
    backBtn.addEventListener('click', () => {
      backBtn.blur();
      this.setMenuScreen('HOME');
    });
    const title = document.createElement('div');
    title.className = 'rt-hangar-title';
    title.innerHTML = `<span class="rt-hangar-kicker">MISSIONEN</span> // EINSATZBRIEFING`;
    const regenBtn = document.createElement('button');
    regenBtn.type = 'button';
    regenBtn.className = 'rt-hangar-back rt-btn-regen';
    regenBtn.textContent = 'NEUER EINSATZ ↻';
    this.attachUiAudio(regenBtn);
    regenBtn.addEventListener('click', () => {
      regenBtn.blur();
      this.engine.generateNewMissions();
    });
    top.append(backBtn, title, regenBtn);
    panel.appendChild(top);

    // Difficulty segmented tabs (LEICHT | MITTEL | SCHWER)
    const diffGrp = document.createElement('div');
    diffGrp.className = 'rt-seg-group rt-diff-group';
    for (const d of MISSION_DIFFICULTIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-seg-btn rt-diff-btn';
      btn.textContent = d;
      this.attachUiAudio(btn);
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setMissionDifficulty(d);
      });
      this.briefDiffBtns.set(d, btn);
      diffGrp.appendChild(btn);
    }
    panel.appendChild(diffGrp);

    // 5 Archetype selector pills
    const archRow = document.createElement('div');
    archRow.className = 'rt-arch-row';
    for (const a of MISSION_ARCHETYPES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-arch-pill';
      btn.textContent = ARCHETYPE_SHORT_LABELS[a];
      this.attachUiAudio(btn);
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.selectMissionArchetype(a);
      });
      this.briefArchBtns.set(a, btn);
      archRow.appendChild(btn);
    }
    panel.appendChild(archRow);

    // Active Mission Intel Card
    const intel = document.createElement('div');
    intel.className = 'rt-mission-intel';
    intel.innerHTML = `
      <div class="rt-intel-head">
        <div>
          <div class="rt-intel-arch" data-br="arch">STAFFELANGRIFF</div>
          <div class="rt-intel-code" data-br="code">OP EISENFLUT</div>
        </div>
        <div class="rt-intel-badges">
          <span class="rt-intel-badge" data-br="time">ZEITLIMIT 09:00</span>
          <span class="rt-intel-badge is-env" data-br="env">GOLDEN · MOD</span>
        </div>
      </div>
      <div class="rt-intel-grid">
        <div class="rt-intel-cell"><span>STAFFEL</span><strong data-br="squad">4× F/A-18E</strong></div>
        <div class="rt-intel-cell"><span>SEEZIELE</span><strong data-br="sea">DDG + FFG + 2× CRG</strong></div>
        <div class="rt-intel-cell"><span>LUFTBEDROHUNG</span><strong data-br="air">2 WELLEN · 4 JÄGER</strong></div>
        <div class="rt-intel-cell"><span>SEKTOR</span><strong data-br="sector">BRG 045° · 18.0 KM</strong></div>
      </div>
      <div class="rt-intel-brief" data-br="brief">Einsatzdaten werden geladen...</div>
      <div class="rt-intel-loadout">
        <span>BEWAFFNUNG</span>
        <strong data-br="loadout">4× AIM-120 · 4× AIM-9X · 4× HARP · 8× MK-83 · 16× ZUNI · 96 FLR</strong>
      </div>
    `;
    this.briefArchEl = intel.querySelector('[data-br="arch"]') as HTMLElement;
    this.briefCodenameEl = intel.querySelector('[data-br="code"]') as HTMLElement;
    this.briefTimeEl = intel.querySelector('[data-br="time"]') as HTMLElement;
    this.briefEnvEl = intel.querySelector('[data-br="env"]') as HTMLElement;
    this.briefSquadEl = intel.querySelector('[data-br="squad"]') as HTMLElement;
    this.briefSeaEl = intel.querySelector('[data-br="sea"]') as HTMLElement;
    this.briefAirEl = intel.querySelector('[data-br="air"]') as HTMLElement;
    this.briefSectorEl = intel.querySelector('[data-br="sector"]') as HTMLElement;
    this.briefTextEl = intel.querySelector('[data-br="brief"]') as HTMLElement;
    this.briefLoadoutEl = intel.querySelector('[data-br="loadout"]') as HTMLElement;
    panel.appendChild(intel);

    // Inline Role Loadout Rack & Skin selector
    const selPair = document.createElement('div');
    selPair.className = 'rt-hangar-seg-pair';

    const rackBlock = document.createElement('div');
    rackBlock.className = 'rt-seg-block';
    rackBlock.innerHTML = `<div class="rt-seg-lbl">ROLLEN-ZULADUNG</div>`;
    const rackGrp = document.createElement('div');
    rackGrp.className = 'rt-inline-rack-row';
    for (const r of RACK_DEFS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-seg-btn rt-mini-btn';
      btn.textContent = r.shortLabel;
      btn.title = `${r.label}: ${r.desc} (${r.hint})`;
      this.attachUiAudio(btn);
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setActiveRack(r.id);
      });
      this.briefRackBtns.set(r.id, btn);
      rackGrp.appendChild(btn);
    }
    rackBlock.appendChild(rackGrp);

    const skinBlock = document.createElement('div');
    skinBlock.className = 'rt-seg-block';
    skinBlock.innerHTML = `<div class="rt-seg-lbl">LACKIERUNG</div>`;
    const skinGrp = document.createElement('div');
    skinGrp.className = 'rt-skin-mini-row';
    for (const sk of SKIN_DEFS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rt-skin-mini-btn';
      btn.title = `${sk.label} (${sk.hint})`;
      btn.innerHTML = `<span class="rt-skin-swatch" style="background:linear-gradient(135deg, ${sk.swatchPrimary} 55%, ${sk.swatchAccent} 55%)"></span><span class="rt-skin-mini-lbl">${sk.shortLabel.slice(0, 6)}</span>`;
      this.attachUiAudio(btn);
      btn.addEventListener('click', () => {
        btn.blur();
        this.engine.setActiveSkin(sk.id);
      });
      this.briefSkinBtns.set(sk.id, btn);
      skinGrp.appendChild(btn);
    }
    skinBlock.appendChild(skinGrp);

    selPair.append(rackBlock, skinBlock);
    panel.appendChild(selPair);

    // Pinned Footer
    const foot = document.createElement('div');
    foot.className = 'rt-hangar-footer rt-brief-footer';
    const launchBtn = document.createElement('button');
    launchBtn.type = 'button';
    launchBtn.className = 'rt-cta-amber';
    launchBtn.textContent = 'EINSATZ STARTEN ▸';
    this.attachUiAudio(launchBtn);
    launchBtn.addEventListener('click', () => {
      launchBtn.blur();
      this.debriefDismissed = false;
      this.engine.launchMission();
    });
    this.briefAbortBtn = document.createElement('button');
    this.briefAbortBtn.type = 'button';
    this.briefAbortBtn.className = 'rt-hangar-back rt-brief-abort is-hidden';
    this.briefAbortBtn.textContent = 'FREIFLUG';
    this.attachUiAudio(this.briefAbortBtn);
    this.briefAbortBtn.addEventListener('click', () => {
      this.briefAbortBtn.blur();
      this.debriefDismissed = true;
      this.engine.returnToFreeFlight();
      this.engine.resumeFromMainMenu();
    });
    foot.append(launchBtn, this.briefAbortBtn);
    panel.appendChild(foot);

    return panel;
  }

  private buildCareerScreen(): HTMLElement {
    const panel = document.createElement('section');
    panel.className = 'rt-hangar-panel rt-career-panel is-hidden';
    this.menuCareerScreenEl = panel;

    const top = document.createElement('div');
    top.className = 'rt-hangar-top';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'rt-hangar-back';
    backBtn.textContent = '← ZURÜCK';
    this.attachUiAudio(backBtn);
    backBtn.addEventListener('click', () => {
      backBtn.blur();
      this.setMenuScreen('HOME');
    });
    const title = document.createElement('div');
    title.className = 'rt-hangar-title';
    title.innerHTML = `<span class="rt-hangar-kicker">KARRIERE</span> // PILOTENAKTE`;
    top.append(backBtn, title);
    panel.appendChild(top);

    // Rank & XP Header Card
    const rankCard = document.createElement('div');
    rankCard.className = 'rt-career-rank-card';
    rankCard.innerHTML = `
      <div class="rt-rank-top">
        <div class="rt-rank-left">
          <div data-cr="stripes"></div>
          <div>
            <div class="rt-seg-lbl">DIENSTGRAD</div>
            <div class="rt-rank-name" data-cr="rank">ENSIGN</div>
          </div>
        </div>
        <div class="rt-rank-stats">
          <div><span>EINSÄTZE</span><strong data-cr="missions">0</strong></div>
          <div><span>ABSCHÜSSE</span><strong data-cr="kills">0</strong></div>
          <div><span>SCHIFFE</span><strong data-cr="ships">0</strong></div>
        </div>
      </div>
      <div class="rt-rank-bar-head">
        <span data-cr="xp">0 / 500 XP</span>
        <span data-cr="next">NÄCHSTER RANG: LIEUTENANT</span>
      </div>
      <div class="rt-rank-bar"><div class="rt-rank-bar-fill" data-cr="xpfill"></div></div>
    `;
    this.careerStripesEl = rankCard.querySelector('[data-cr="stripes"]') as HTMLElement;
    this.careerRankNameEl = rankCard.querySelector('[data-cr="rank"]') as HTMLElement;
    this.careerXpTextEl = rankCard.querySelector('[data-cr="xp"]') as HTMLElement;
    this.careerXpBarFillEl = rankCard.querySelector('[data-cr="xpfill"]') as HTMLElement;
    this.careerStatMissionsEl = rankCard.querySelector('[data-cr="missions"]') as HTMLElement;
    this.careerStatKillsEl = rankCard.querySelector('[data-cr="kills"]') as HTMLElement;
    this.careerStatShipsEl = rankCard.querySelector('[data-cr="ships"]') as HTMLElement;
    panel.appendChild(rankCard);

    // 6 Medals (3×2 grid)
    const mHead = document.createElement('div');
    mHead.className = 'rt-seg-lbl';
    mHead.textContent = 'AUSZEICHNUNGEN & MEDAILLEN';
    panel.appendChild(mHead);
    const medalGrid = document.createElement('div');
    medalGrid.className = 'rt-medal-grid';
    this.careerMedalGridEl = medalGrid;
    panel.appendChild(medalGrid);

    // 5 F/A-18E Skins
    const sHead = document.createElement('div');
    sHead.className = 'rt-seg-lbl';
    sHead.textContent = 'F/A-18E LACKIERUNGEN (LIVE-VORSCHAU)';
    panel.appendChild(sHead);
    const skinGrid = document.createElement('div');
    skinGrid.className = 'rt-skin-grid';
    this.careerSkinGridEl = skinGrid;
    panel.appendChild(skinGrid);

    // 3 Role Loadout Racks
    const rHead = document.createElement('div');
    rHead.className = 'rt-seg-lbl';
    rHead.textContent = 'ROLLEN-ZULADUNGEN';
    panel.appendChild(rHead);
    const rackGrid = document.createElement('div');
    rackGrid.className = 'rt-rack-grid';
    this.careerRackGridEl = rackGrid;
    panel.appendChild(rackGrid);

    return panel;
  }

  private renderCareerContent(career: CareerSnapshot): void {
    const rankDef = PILOT_RANKS[career.rankIndex] ?? PILOT_RANKS[0];
    this.careerStripesEl.innerHTML = renderRankStripesSvg(rankDef.stripes);
    this.careerRankNameEl.textContent = career.rankLabel;
    this.careerXpTextEl.textContent =
      career.nextRankXp !== null
        ? `${career.xp} / ${career.nextRankXp} XP`
        : `${career.xp} XP · MAX`;
    const nextEl = this.menuCareerScreenEl.querySelector('[data-cr="next"]') as HTMLElement | null;
    if (nextEl) {
      nextEl.textContent = career.nextRankLabel
        ? `NÄCHSTER RANG: ${career.nextRankLabel}`
        : 'HÖCHSTER RANG ERREICHT';
    }
    this.careerXpBarFillEl.style.width = `${Math.max(0, Math.min(100, career.progressPct))}%`;
    this.careerStatMissionsEl.textContent = String(career.missionsCompleted);
    this.careerStatKillsEl.textContent = String(career.totalBanditKills);
    this.careerStatShipsEl.textContent = String(career.totalShipsSunk);

    // Medals
    this.careerMedalGridEl.innerHTML = '';
    for (const m of MEDAL_DEFS) {
      const earned = career.unlockedMedals.includes(m.id);
      const tile = document.createElement('div');
      tile.className = `rt-medal-tile${earned ? ' is-earned' : ''}`;
      tile.innerHTML = `
        ${renderMedalRibbonSvg(m.ribbonHex, m.stripeHex, earned)}
        <div class="rt-medal-info">
          <div class="rt-medal-name">${m.label}</div>
          <div class="rt-medal-hint">${earned ? 'VERLIEHEN' : m.hint}</div>
        </div>
      `;
      this.careerMedalGridEl.appendChild(tile);
    }

    // Skins
    this.careerSkinGridEl.innerHTML = '';
    for (const sk of SKIN_DEFS) {
      const unlocked = career.unlockedSkins.includes(sk.id);
      const active = career.activeSkin === sk.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `rt-skin-tile${active ? ' is-active' : ''}${unlocked ? '' : ' is-locked'}`;
      btn.disabled = !unlocked;
      btn.title = `${sk.label} (${unlocked ? 'Klicken zum Aktivieren' : sk.hint})`;
      btn.innerHTML = `
        <span class="rt-skin-tile-bar" style="background:linear-gradient(120deg, ${sk.swatchPrimary} 55%, ${sk.swatchAccent} 55%)"></span>
        <span class="rt-skin-tile-name">${sk.shortLabel}</span>
        <span class="rt-skin-tile-hint">${active ? 'AKTIV' : unlocked ? 'BEREIT' : sk.hint}</span>
      `;
      if (unlocked) {
        this.attachUiAudio(btn);
        btn.addEventListener('click', () => {
          btn.blur();
          this.engine.setActiveSkin(sk.id);
        });
      }
      this.careerSkinGridEl.appendChild(btn);
    }

    // Role Loadout Racks
    this.careerRackGridEl.innerHTML = '';
    for (const r of RACK_DEFS) {
      const unlocked = career.unlockedRacks.includes(r.id);
      const active = career.activeRack === r.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `rt-rack-tile${active ? ' is-active' : ''}${unlocked ? '' : ' is-locked'}`;
      btn.disabled = !unlocked;
      btn.innerHTML = `
        <div class="rt-rack-head">
          <span>${r.shortLabel}</span>
          <strong>${active ? 'AKTIV' : unlocked ? 'BEREIT' : r.hint}</strong>
        </div>
        <div class="rt-rack-desc">${r.desc}</div>
      `;
      if (unlocked) {
        this.attachUiAudio(btn);
        btn.addEventListener('click', () => {
          btn.blur();
          this.engine.setActiveRack(r.id);
        });
      }
      this.careerRackGridEl.appendChild(btn);
    }
  }

  private buildControlsModal(hud: HTMLElement): void {
    const ctrlModal = document.createElement('div');
    ctrlModal.className = 'rt-ctrl-modal-backdrop is-hidden';
    ctrlModal.innerHTML = `
      <div class="rt-ctrl-modal">
        <div class="rt-ctrl-modal-head">
          <div>
            <div class="rt-hangar-kicker">CVN-76 // REFERENZ</div>
            <h3>STEUERUNG &amp; TASTENBELEGUNG</h3>
          </div>
          <div class="rt-ctrl-head-actions">
            <button type="button" class="rt-hangar-back rt-ctrl-pitch">[I] PITCH: NORM</button>
            <button type="button" class="rt-hangar-back rt-ctrl-close">&larr; ZURÜCK [ESC]</button>
          </div>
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
            <div class="rt-km-row"><span>Optionen / Missionen</span><strong>O / J</strong></div>
            <div class="rt-km-row"><span>Neustart / Hauptmenü</span><strong>R / Esc</strong></div>
          </div>
          <div class="rt-ctrl-col">
            <div class="rt-ctrl-sec">WAFFEN, STAFFEL &amp; SENSOREN</div>
            <div class="rt-km-row"><span>Feuern / Salve</span><strong>Space</strong></div>
            <div class="rt-km-row"><span>6 Waffen (inkl. ZUNI)</span><strong>Tab / U</strong></div>
            <div class="rt-km-row"><span>Ziel-Lock / Unlock</span><strong>T</strong></div>
            <div class="rt-km-row"><span>Flares / Chaff (6er Burst)</span><strong>C</strong></div>
            <div class="rt-km-row"><span>Staffel (Formation / Angriff)</span><strong>Y</strong></div>
            <div class="rt-km-row"><span>Mission abschließen (RTB)</span><strong>Enter</strong></div>
            <div class="rt-km-row"><span>Bandits / Flotte umschalten</span><strong>K / N</strong></div>
            <div class="rt-km-row"><span>Schnellkamera (1 / 2 / 5)</span><strong>V</strong></div>
            <div class="rt-km-row"><span>TGP Zoom / FLIR</span><strong>Z / I (in TGP)</strong></div>
            <div class="rt-km-row"><span>Kopf-Drehung / Pointer-Lock</span><strong>Maus / X</strong></div>
          </div>
        </div>
      </div>
    `;
    this.ctrlInvertPitchBtn = ctrlModal.querySelector('.rt-ctrl-pitch') as HTMLButtonElement;
    this.attachUiAudio(this.ctrlInvertPitchBtn);
    this.ctrlInvertPitchBtn.addEventListener('click', () => {
      this.ctrlInvertPitchBtn.blur();
      const inv = this.engine.toggleInvertPitch();
      this.ctrlInvertPitchBtn.textContent = inv ? '[I] PITCH: INVERT' : '[I] PITCH: NORM';
      this.ctrlInvertPitchBtn.classList.toggle('is-active', inv);
    });
    const closeCtrlBtn = ctrlModal.querySelector('.rt-ctrl-close') as HTMLButtonElement;
    this.attachUiAudio(closeCtrlBtn);
    closeCtrlBtn.addEventListener('click', () => this.setControlsModalOpen(false));
    ctrlModal.addEventListener('click', (e) => {
      if (e.target === ctrlModal) this.setControlsModalOpen(false);
    });
    this.menuControlsModalEl = ctrlModal;
    hud.appendChild(ctrlModal);
  }

  private setMenuScreen(screen: MenuScreen): void {
    this.activeMenuScreen = screen;
    this.menuHomeScreenEl.classList.toggle('is-hidden', screen !== 'HOME');
    this.menuHangarScreenEl.classList.toggle('is-hidden', screen !== 'HANGAR');
    this.menuMissionsScreenEl.classList.toggle('is-hidden', screen !== 'MISSIONS');
    this.menuCareerScreenEl.classList.toggle('is-hidden', screen !== 'CAREER');
  }

  private openMenuOn(screen: MenuScreen): void {
    this.pendingMenuScreen = screen;
    this.setMenuScreen(screen);
    this.engine.openMainMenu();
  }

  private setControlsModalOpen(open: boolean): void {
    this.controlsModalOpen = open;
    this.menuControlsModalEl.classList.toggle('is-hidden', !open);
  }

  private toggleOptionsDrawer(): void {
    this.optionsDrawerOpen = !this.optionsDrawerOpen;
    this.optionsDrawer.classList.toggle('is-hidden', !this.optionsDrawerOpen);
    this.optionsToggleBtn.classList.toggle('is-active', this.optionsDrawerOpen);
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
    this.destroySignalEl = el.querySelector('.rt-destroy-signal') as HTMLElement;
    this.destroyTitleEl = el.querySelector('.rt-destroy-title') as HTMLElement;
    this.destroyCauseEl = el.querySelector('.rt-destroy-cause') as HTMLElement;
    this.destroyStatsEl = el.querySelector('.rt-destroy-stats') as HTMLElement;
    this.destroyRetryBtn = el.querySelector('.rt-destroy-retry') as HTMLButtonElement;
    this.attachUiAudio(this.destroyRetryBtn);
    this.destroyRetryBtn.addEventListener('click', () => {
      this.destroyRetryBtn.blur();
      this.engine.restartSortie();
    });
    const menuBtn = el.querySelector('.rt-destroy-menu') as HTMLButtonElement;
    this.attachUiAudio(menuBtn);
    menuBtn.addEventListener('click', () => {
      menuBtn.blur();
      this.openMenuOn('HOME');
    });
    this.destroyOverlayEl = el;
    hud.appendChild(el);
  }

  private toggleTelemetry(): void {
    this.telemetryVisible = !this.telemetryVisible;
    this.telemetryPanel.classList.toggle('is-hidden', !this.telemetryVisible);
    this.f3ToggleButton.classList.toggle('is-active', this.telemetryVisible);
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

    // Audio button state
    this.audioButton.classList.remove('is-active', 'is-audio-locked', 'is-audio-on');
    if (snap.audio.muted) {
      this.audioButton.textContent = '[M] STUMM';
      this.audioButton.title = 'Audio stumm — Klicken oder [M] zum Aktivieren';
    } else if (!snap.audio.unlocked) {
      this.audioButton.textContent = 'TON AKTIVIEREN';
      this.audioButton.title = 'Klicken oder beliebige Taste drücken für Audio';
      this.audioButton.classList.add('is-audio-locked');
    } else {
      this.audioButton.textContent = '[M] AUDIO AN';
      this.audioButton.title = 'Audio aktiv — [M] zum Stummschalten';
      this.audioButton.classList.add('is-audio-on', 'is-active');
    }

    const menuOpen = Boolean(snap.menuOpen);
    const sessionStarted = Boolean(snap.sessionStarted);
    const isCrashed = snap.flight.phase === 'CRASHED';
    const mission = snap.mission;
    const missionFailed = mission?.status === 'FAILED';
    const missionActive = mission?.status === 'ACTIVE' || mission?.status === 'RTB';
    const showDestroy = (isCrashed || missionFailed) && !menuOpen;
    const showDebrief =
      Boolean(mission) &&
      mission?.status === 'DEBRIEF' &&
      Boolean(mission.debrief) &&
      !this.debriefDismissed &&
      !menuOpen;

    this.lastCanQuickComplete = Boolean(mission?.canQuickComplete);
    this.lastCrashedOrFailed = isCrashed || missionFailed;

    if (menuOpen && !this.lastMenuOpen) {
      if (this.pendingMenuScreen) {
        this.setMenuScreen(this.pendingMenuScreen);
        this.pendingMenuScreen = null;
      } else {
        this.setMenuScreen('HOME');
      }
      this.setControlsModalOpen(false);
      const defaultItem =
        sessionStarted && !isCrashed && !missionFailed ? this.menuResumeBtn : this.menuQuickStartBtn;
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

    // Clean menu separation: hide ALL in-flight bars whenever menu, debrief or destroy screen is open
    const hideInFlightChrome = menuOpen || showDestroy || showDebrief;
    this.mainMenuEl.classList.toggle('is-hidden', !menuOpen);
    this.topLeftCmdStrip.classList.toggle('is-hidden', hideInFlightChrome);
    this.optionsDrawer.classList.toggle('is-hidden', hideInFlightChrome || !this.optionsDrawerOpen);
    this.bottomLeftBar.classList.toggle('is-hidden', hideInFlightChrome);
    this.topRightStack.classList.toggle('is-hidden', hideInFlightChrome);

    this.menuEnvStripTextEl.textContent = `WETTER: ${snap.weather} · SEE: ${snap.seaState}`;
    this.menuResumeBtn.classList.toggle('is-hidden', !sessionStarted || isCrashed || missionFailed);

    // Career summary line on HOME + full CAREER screen sync
    if (snap.career) {
      const skinDef = SKIN_DEFS.find((s) => s.id === snap.career!.activeSkin) ?? SKIN_DEFS[0];
      this.menuCareerLineEl.textContent = `RANG: ${snap.career.rankLabel} · ${snap.career.xp} XP · ${skinDef.shortLabel}`;
      const cSig = [
        snap.career.xp,
        snap.career.missionsCompleted,
        snap.career.totalBanditKills,
        snap.career.totalShipsSunk,
        snap.career.activeSkin,
        snap.career.activeRack,
        snap.career.unlockedMedals.join(','),
        snap.career.unlockedSkins.join(','),
        snap.career.unlockedRacks.join(','),
      ].join('|');
      if (cSig !== this.lastCareerSig) {
        this.lastCareerSig = cSig;
        this.renderCareerContent(snap.career);
      }
    }

    // Destruction / MISSION GESCHEITERT overlay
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
      const crashCause =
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

      if (missionFailed) {
        this.destroyTitleEl.textContent = 'MISSION GESCHEITERT';
        this.destroySignalEl.textContent =
          snap.missionFailReason === 'TIME_EXPIRED'
            ? 'EINSATZZEIT ABGELAUFEN // OPERATION ABGEBROCHEN'
            : 'SIGNAL VERLOREN // EINSATZ GESCHEITERT';
        this.destroyCauseEl.textContent =
          snap.missionFailReason === 'TIME_EXPIRED' ? 'URSACHE: ZEIT ABGELAUFEN' : crashCause;
        this.destroyRetryBtn.textContent = '[R] MISSION WIEDERHOLEN';
      } else {
        this.destroyTitleEl.textContent = 'FLUGZEUG ZERSTÖRT';
        this.destroySignalEl.textContent =
          'SIGNAL VERLOREN // VIPER 1 — TELEMETRIE ABGEBROCHEN';
        this.destroyCauseEl.textContent = crashCause;
        this.destroyRetryBtn.textContent = '[R] ERNEUT STARTEN';
      }
      const elapsedSec = Math.max(0, Math.floor(snap.sortieElapsedSec ?? 0));
      const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
      const ss = String(elapsedSec % 60).padStart(2, '0');
      const airKills = snap.combat?.splashCount ?? 0;
      const shipsSunk = snap.combat?.shipsSunkCount ?? 0;
      this.destroyStatsEl.textContent = `FLUGZEIT ${mm}:${ss} · ABSCHÜSSE ${airKills} · SCHIFFE ${shipsSunk}`;
    }

    // Mode states on top-left command strip
    const banditsOn = Boolean(snap.combat?.combatEnabled);
    const fleetOn = Boolean(snap.combat?.fleetEnabled);
    this.optionsModeEl.textContent =
      missionActive && mission?.activeMission
        ? `CVN-76 // ${mission.activeMission.codeName}`
        : banditsOn && fleetOn
          ? 'CVN-76 // LUFT + SEE'
          : banditsOn
            ? 'CVN-76 // LUFTKAMPF'
            : fleetOn
              ? 'CVN-76 // SEEZIEL'
              : 'CVN-76 // FREIFLUG';

    this.banditsButton.classList.toggle('is-active-alert', banditsOn);
    this.banditsButton.textContent = banditsOn ? '[K] BANDITS ●' : '[K] BANDITS';
    this.fleetButton.classList.toggle('is-active-amber', fleetOn);
    this.fleetButton.textContent = fleetOn ? '[N] FLEET ●' : '[N] FLEET';
    this.missionsButton.classList.toggle('is-active-amber', missionActive);

    // Sync Screen C: MISSIONEN // EINSATZBRIEFING
    if (mission) {
      for (const [d, btn] of this.briefDiffBtns) {
        btn.classList.toggle('is-active', d === mission.selectedDifficulty);
      }
      for (const [a, btn] of this.briefArchBtns) {
        btn.classList.toggle('is-active', a === mission.selectedArchetype);
      }
      const selected =
        mission.previewMissions.find((m) => m.archetype === mission.selectedArchetype) ??
        mission.previewMissions[0];
      if (selected) {
        this.briefArchEl.textContent = `${selected.archetypeLabel} · ${selected.difficulty}`;
        this.briefCodenameEl.textContent = selected.codeName;
        this.briefTimeEl.textContent = `ZEITLIMIT ${formatMissionTime(selected.timeLimitSec)}`;
        this.briefEnvEl.textContent = `${selected.weather} · ${selected.seaState}`;
        this.briefSquadEl.textContent = `${selected.wingmanCount + 1}× F/A-18E`;
        this.briefSeaEl.textContent = formatShipComposition(selected);
        this.briefAirEl.textContent =
          selected.banditWaves > 0
            ? `${selected.banditWaves} WELLEN · ${selected.totalTargetBandits} JÄGER`
            : selected.hasCarrier
              ? 'TRÄGER-DECK'
              : 'KEINE';
        this.briefSectorEl.textContent = selected.hasFleet
          ? `BRG ${String(selected.convoyBearingDeg).padStart(3, '0')}° · ${selected.convoyDistanceKm.toFixed(1)} KM`
          : 'CVN-76 LUFTRAUM';
        this.briefTextEl.textContent = selected.briefingText;
        const activeRack = snap.career?.activeRack ?? 'ALLROUND';
        const l = applyRackPreview(selected.baseLoadout, activeRack);
        this.briefLoadoutEl.textContent = `${l.aim120}× AIM-120 · ${l.aim9x}× AIM-9X · ${l.harpoon}× HARP · ${l.mk83}× MK-83 · ${l.zuni}× ZUNI · ${l.flares} FLR`;
      }
      this.briefAbortBtn.classList.toggle('is-hidden', !missionActive);

      if (snap.career) {
        for (const [rId, btn] of this.briefRackBtns) {
          const unlocked = snap.career.unlockedRacks.includes(rId);
          btn.disabled = !unlocked;
          btn.classList.toggle('is-active', unlocked && snap.career.activeRack === rId);
          btn.classList.toggle('is-locked', !unlocked);
          const def = RACK_DEFS.find((x) => x.id === rId);
          if (def) {
            btn.textContent = unlocked ? def.shortLabel : `🔒 ${rId === 'LUFTUEBERLEGENHEIT' ? 'LT' : 'LT CMDR'}`;
          }
        }
        for (const [sId, btn] of this.briefSkinBtns) {
          const unlocked = snap.career.unlockedSkins.includes(sId);
          btn.disabled = !unlocked;
          btn.classList.toggle('is-active', unlocked && snap.career.activeSkin === sId);
          btn.classList.toggle('is-locked', !unlocked);
        }
      }

      // Top-right Mission Objective Tracker
      if (missionActive && mission.activeMission) {
        this.missionTracker.classList.remove('is-hidden');
        this.missionTracker.classList.toggle('is-rtb', mission.status === 'RTB');
        const rem = mission.remainingSeconds;
        const urgent = mission.status === 'ACTIVE' && rem <= 30;
        const warn = mission.status === 'ACTIVE' && rem > 30 && rem <= 120;
        this.missionTracker.classList.toggle('is-urgent', urgent);
        this.trackerOpEl.textContent = mission.activeMission.codeName;
        this.trackerDiffEl.textContent = mission.activeMission.difficulty;
        this.trackerTimeEl.textContent = formatMissionTime(rem);
        this.trackerTimeEl.classList.toggle('is-warn', warn);
        this.trackerTimeEl.classList.toggle('is-urgent', urgent);
        this.trackerPrimaryEl.textContent = mission.objectivePrimaryLine;
        this.trackerDetailEl.textContent = mission.objectiveDetailLine;
        const jetCount = Math.max(2, snap.alliedCount ?? mission.wingmanCount + 1);
        const orderTxt = snap.wingmanOrder === 'ENGAGE' ? 'ANGRIFF' : 'FORMATION';
        this.trackerWingmanEl.textContent = `[Y] STAFFEL (${jetCount} JETS): ${orderTxt}`;
        this.trackerWingmanEl.classList.toggle('is-engage', snap.wingmanOrder === 'ENGAGE');
        this.trackerRtbBtn.classList.toggle('is-hidden', mission.status !== 'RTB');
      } else {
        this.missionTracker.classList.add('is-hidden');
      }

      // Debrief Modal (EINSATZ-AUSWERTUNG)
      this.debriefModal.classList.toggle('is-hidden', !showDebrief);
      if (showDebrief && mission.debrief) {
        const db = mission.debrief;
        this.debriefGradeEl.textContent = db.grade;
        this.debriefGradeEl.className = `rt-debrief-grade is-grade-${db.grade.toLowerCase()}`;
        this.debriefKickerEl.textContent = `EINSATZ-AUSWERTUNG // ${db.difficulty}`;
        this.debriefOpEl.textContent = db.codeName;
        this.debriefArchEl.textContent = db.archetypeLabel;
        this.debriefTimeEl.textContent = formatMissionTime(db.remainingSeconds);
        this.debriefKillsEl.textContent = String(db.banditsDestroyed);
        this.debriefShipsEl.textContent = String(db.shipsDestroyed);
        this.debriefDmgEl.textContent = `${db.damageTakenPct}%`;
        this.debriefLandEl.textContent = db.trappedOnCarrier
          ? `${db.trappedWire}-WIRE (+${db.rtbBonusXp} XP)`
          : 'SCHNELLABSCHLUSS';
        this.debriefXpEl.textContent = `+${db.xpEarned} XP`;
        if (snap.career) {
          this.debriefRankLabelEl.textContent = db.rankUpLabel
            ? `${db.rankUpLabel} · BEFÖRDERUNG!`
            : `${snap.career.rankLabel} · ${snap.career.xp} XP`;
          this.debriefXpBarFillEl.style.width = `${Math.max(0, Math.min(100, snap.career.progressPct))}%`;
        }
        const chips: string[] = [];
        for (const mId of db.newMedals) {
          const def = MEDAL_DEFS.find((x) => x.id === mId);
          if (def) chips.push(`+${def.label}`);
        }
        for (const sId of db.newSkins) {
          const def = SKIN_DEFS.find((x) => x.id === sId);
          if (def) chips.push(`+${def.shortLabel}`);
        }
        this.debriefUnlocksEl.textContent = chips.join(' · ');
      }
    }

    this.f3ToggleButton.classList.toggle('is-active', this.telemetryVisible);
    const invPitch = snap.flight.invertPitch;
    this.ctrlInvertPitchBtn.textContent = invPitch ? '[I] PITCH: INVERT' : '[I] PITCH: NORM';
    this.ctrlInvertPitchBtn.classList.toggle('is-active', invPitch);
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
      snap.flight.phase === 'CRASHED' || snap.flight.engineFire ? '#e03e3e' : '#f0a528';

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
      } else if (!this.debriefModal.classList.contains('is-hidden')) {
        this.debriefDismissed = true;
        this.openMenuOn('HOME');
      } else if (this.lastMenuOpen && this.activeMenuScreen !== 'HOME') {
        this.setMenuScreen('HOME');
      } else if (this.lastMenuOpen && this.lastSessionStarted && !this.lastCrashedOrFailed) {
        this.engine.resumeFromMainMenu();
      } else {
        this.openMenuOn('HOME');
      }
      return;
    }

    if (event.key === '?' || (event.key === '/' && !event.ctrlKey && !event.metaKey)) {
      event.preventDefault();
      this.setControlsModalOpen(!this.controlsModalOpen);
      return;
    }

    if (k === 'm') {
      this.engine.toggleAudioMute();
      return;
    }

    if (k === 'j') {
      event.preventDefault();
      if (!this.lastMenuOpen) {
        this.openMenuOn('MISSIONS');
      } else if (
        this.activeMenuScreen === 'MISSIONS' &&
        this.lastSessionStarted &&
        !this.lastCrashedOrFailed
      ) {
        this.engine.resumeFromMainMenu();
      } else {
        this.setMenuScreen('HOME');
      }
      return;
    }

    if (k === 'r' && this.wasDestroyVisible && !this.lastMenuOpen) {
      event.preventDefault();
      this.engine.restartSortie();
      return;
    }

    if (k === 'enter' && !this.lastMenuOpen && this.lastCanQuickComplete) {
      event.preventDefault();
      this.engine.completeMissionQuick();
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
        this.toggleOptionsDrawer();
        break;
      default:
        break;
    }
  };
}
