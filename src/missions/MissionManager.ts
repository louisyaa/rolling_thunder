import type {
  GeneratedMission,
  MissionArchetype,
  MissionDebrief,
  MissionGrade,
  MissionSnapshot,
  MissionStatus,
  SeaState,
  ShipClass,
  WeatherPreset,
} from '../types';

const ARCHETYPES: MissionArchetype[] = [
  'FLEET_STRIKE',
  'CAP_SUPERIORITY',
  'COMBINED_ARMS',
  'NIGHT_STORM_STRIKE',
];

const OP_PREFIXES = [
  'IRON',
  'NIGHT',
  'CRIMSON',
  'TRIDENT',
  'STORM',
  'PHANTOM',
  'COBALT',
  'VALKYRIE',
  'THUNDER',
  'OBSIDIAN',
];

const OP_SUFFIXES = [
  'TIDE',
  'SPEAR',
  'HORIZON',
  'FURY',
  'TEMPEST',
  'LANCE',
  'AEGIS',
  'DAGGER',
  'VANGUARD',
  'ECLIPSE',
];

const DAY_WEATHERS: WeatherPreset[] = ['NOON', 'GOLDEN', 'DAWN', 'STORM'];
const CAP_WEATHERS: WeatherPreset[] = ['NOON', 'GOLDEN', 'DAWN', 'STORM', 'NIGHT'];
const NIGHT_WEATHERS: WeatherPreset[] = ['NIGHT', 'N-CLOUD', 'N-STORM'];
const ALL_SEAS: SeaState[] = ['CALM', 'MOD', 'ROUGH'];
const ROUGH_SEAS: SeaState[] = ['MOD', 'ROUGH'];

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Pure-JS Procedural Mission Generator & Live Objective/Debrief Tracker (Phase 5).
 * Manages 4 randomized mission archetypes, strict objective progression,
 * mid-mission rearm tracking, RTB wire-trap completion, and S/A/B/C debrief grading.
 */
export class MissionManager {
  private nextMissionId = 1;
  private status: MissionStatus = 'INACTIVE';
  private activeMission: GeneratedMission | null = null;
  private selectedArchetype: MissionArchetype = 'FLEET_STRIKE';
  private previewMissions: GeneratedMission[] = [];

  private elapsedSeconds = 0;
  private shipsRemaining = 0;
  private shipsDestroyed = 0;
  private ddgSunk = false;
  private cargoSunkCount = 0;
  private banditsRemaining = 0;
  private banditsDestroyed = 0;
  private currentWave = 0;
  private totalWaves = 0;
  private damageTakenPct = 0;
  private rearmsCount = 0;
  private objectivesComplete = false;
  private objectivePrimaryLine = '';
  private objectiveDetailLine = '';
  private debrief: MissionDebrief | null = null;

  private readonly snapshot: MissionSnapshot = {
    status: 'INACTIVE',
    activeMission: null,
    previewMissions: [],
    selectedArchetype: 'FLEET_STRIKE',
    elapsedSeconds: 0,
    shipsRemaining: 0,
    shipsDestroyed: 0,
    ddgSunk: false,
    cargoSunkCount: 0,
    banditsRemaining: 0,
    banditsDestroyed: 0,
    currentWave: 0,
    totalWaves: 0,
    objectivesComplete: false,
    objectivePrimaryLine: '',
    objectiveDetailLine: '',
    damageTakenPct: 0,
    debrief: null,
  };

  constructor() {
    this.generateNewSet();
  }

  public getSnapshot(): MissionSnapshot {
    this.syncSnapshot();
    return this.snapshot;
  }

  public isMissionActive(): boolean {
    return this.status === 'ACTIVE' || this.status === 'RTB';
  }

  public selectArchetype(archetype: MissionArchetype): void {
    this.selectedArchetype = archetype;
  }

  public generateNewSet(): MissionSnapshot {
    const usedNames = new Set<string>();
    const list: GeneratedMission[] = [];

    for (const arch of ARCHETYPES) {
      let codeName = '';
      for (let attempt = 0; attempt < 20; attempt++) {
        const candidate = `OP ${pick(OP_PREFIXES)} ${pick(OP_SUFFIXES)}`;
        if (!usedNames.has(candidate)) {
          codeName = candidate;
          usedNames.add(candidate);
          break;
        }
      }
      if (!codeName) codeName = `OP STRIKE ${this.nextMissionId}`;

      const bearingDeg = Math.floor(Math.random() * 360);
      const distanceKm = Number((16.0 + Math.random() * 6.0).toFixed(1));

      if (arch === 'FLEET_STRIKE') {
        list.push({
          id: this.nextMissionId++,
          codeName,
          archetype: arch,
          archetypeLabel: 'FLEET STRIKE',
          briefingText:
            'Locate and sink the hostile surface convoy (DDG, FFG, and 2× Cargo freighters) using Harpoons and Mk-83 dive-bombs. Return to CVN-76 for recovery.',
          weather: pick(DAY_WEATHERS),
          seaState: pick(ALL_SEAS),
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: true,
          hvtOnly: false,
          totalTargetShips: 4,
          banditWaves: 0,
          wave1Count: 0,
          wave2Count: 0,
          totalTargetBandits: 0,
          recommendedWeapons: '4× HARPOON · 8× MK-83 · 96 FLARES',
        });
      } else if (arch === 'CAP_SUPERIORITY') {
        const w1 = 3;
        const w2 = Math.random() < 0.5 ? 3 : 4;
        list.push({
          id: this.nextMissionId++,
          codeName,
          archetype: arch,
          archetypeLabel: 'CAP AIR SUPERIORITY',
          briefingText:
            'Defend the Carrier Strike Group against 2 incoming waves of supersonic fighters. Coordinate with USS BARRY and VIPER 2 wingman ([Y]).',
          weather: pick(CAP_WEATHERS),
          seaState: pick(ALL_SEAS),
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: false,
          hvtOnly: false,
          totalTargetShips: 0,
          banditWaves: 2,
          wave1Count: w1,
          wave2Count: w2,
          totalTargetBandits: w1 + w2,
          recommendedWeapons: '4× AIM-120 · 4× AIM-9X · 96 FLARES',
        });
      } else if (arch === 'COMBINED_ARMS') {
        const w1 = Math.random() < 0.5 ? 3 : 4;
        list.push({
          id: this.nextMissionId++,
          codeName,
          archetype: arch,
          archetypeLabel: 'COMBINED ARMS INTERDICTION',
          briefingText:
            'Multi-threat strike against a hostile naval convoy escorted by CAP fighter cover. Clear all surface vessels and enemy fighters before trapping aboard CVN-76.',
          weather: pick(DAY_WEATHERS),
          seaState: pick(ROUGH_SEAS),
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: true,
          hvtOnly: false,
          totalTargetShips: 4,
          banditWaves: 1,
          wave1Count: w1,
          wave2Count: 0,
          totalTargetBandits: w1,
          recommendedWeapons: '4× HARPOON · 4× AIM-120 · 8× MK-83',
        });
      } else {
        list.push({
          id: this.nextMissionId++,
          codeName,
          archetype: arch,
          archetypeLabel: 'NIGHT STORM STRIKE',
          briefingText:
            'Low-visibility nocturnal strike in rough seas. Use the [5] LITENING FLIR pod and [T] Aim-to-Lock to locate and sink the high-value DDG & 2× Cargo freighters.',
          weather: pick(NIGHT_WEATHERS),
          seaState: 'ROUGH',
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: true,
          hvtOnly: true,
          totalTargetShips: 3,
          banditWaves: 0,
          wave1Count: 0,
          wave2Count: 0,
          totalTargetBandits: 0,
          recommendedWeapons: '[5] FLIR POD · 4× HARPOON · 8× MK-83',
        });
      }
    }

    this.previewMissions = list;
    return this.getSnapshot();
  }

  public launchMission(archetype?: MissionArchetype): GeneratedMission {
    const targetArch = archetype ?? this.selectedArchetype;
    this.selectedArchetype = targetArch;
    let found = this.previewMissions.find((m) => m.archetype === targetArch);
    if (!found) {
      this.generateNewSet();
      found = this.previewMissions.find((m) => m.archetype === targetArch) ?? this.previewMissions[0];
    }

    this.activeMission = found;
    this.status = 'ACTIVE';
    this.elapsedSeconds = 0;
    this.shipsRemaining = found.hasFleet ? 4 : 0;
    this.shipsDestroyed = 0;
    this.ddgSunk = false;
    this.cargoSunkCount = 0;
    this.banditsRemaining = found.banditWaves > 0 ? found.wave1Count : 0;
    this.banditsDestroyed = 0;
    this.currentWave = found.banditWaves > 0 ? 1 : 0;
    this.totalWaves = found.banditWaves;
    this.damageTakenPct = 0;
    this.rearmsCount = 0;
    this.objectivesComplete = false;
    this.debrief = null;
    this.updateObjectiveStrings();
    this.syncSnapshot();
    return found;
  }

  public getNextArchetype(): MissionArchetype {
    const idx = ARCHETYPES.indexOf(this.selectedArchetype);
    return ARCHETYPES[(idx + 1) % ARCHETYPES.length];
  }

  public abortToFreeFlight(): void {
    this.status = 'INACTIVE';
    this.activeMission = null;
    this.debrief = null;
    this.objectivesComplete = false;
    this.elapsedSeconds = 0;
    this.objectivePrimaryLine = '';
    this.objectiveDetailLine = '';
    this.syncSnapshot();
  }

  public recordShipSunk(shipClass: ShipClass): void {
    if (!this.isMissionActive()) return;
    this.shipsDestroyed += 1;
    if (shipClass === 'DDG') this.ddgSunk = true;
    if (shipClass === 'CARGO') this.cargoSunkCount += 1;
    this.updateObjectiveStrings();
  }

  public recordBanditDestroyed(): void {
    if (!this.isMissionActive()) return;
    this.banditsDestroyed += 1;
    this.updateObjectiveStrings();
  }

  public recordDamage(damagePct: number): void {
    if (!this.isMissionActive()) return;
    this.damageTakenPct += damagePct;
  }

  public recordAirframeLoss(): void {
    if (!this.isMissionActive()) return;
    this.damageTakenPct += 100;
  }

  /**
   * Steps live mission clock & objective completion check.
   * Returns true on the single frame objectives transition to COMPLETE -> RTB.
   */
  public update(
    dt: number,
    aliveShips: number,
    aliveBandits: number,
    currentWave: number
  ): boolean {
    if (this.status !== 'ACTIVE' && this.status !== 'RTB') {
      return false;
    }

    this.elapsedSeconds += dt;
    this.shipsRemaining = aliveShips;
    this.banditsRemaining = aliveBandits;
    this.currentWave = currentWave;

    let justCompleted = false;
    const m = this.activeMission;
    if (this.status === 'ACTIVE' && m) {
      let done = false;
      if (m.archetype === 'FLEET_STRIKE') {
        done = aliveShips === 0 && this.shipsDestroyed >= 1;
      } else if (m.archetype === 'CAP_SUPERIORITY') {
        done = currentWave >= this.totalWaves && aliveBandits === 0 && this.banditsDestroyed > 0;
      } else if (m.archetype === 'COMBINED_ARMS') {
        done =
          aliveShips === 0 &&
          this.shipsDestroyed >= 1 &&
          currentWave >= this.totalWaves &&
          aliveBandits === 0;
      } else if (m.archetype === 'NIGHT_STORM_STRIKE') {
        done = this.ddgSunk && this.cargoSunkCount >= 2;
      }

      if (done) {
        this.status = 'RTB';
        this.objectivesComplete = true;
        justCompleted = true;
      }
    }

    this.updateObjectiveStrings();
    this.syncSnapshot();
    return justCompleted;
  }

  public handleWireTrap(wireNumber: number): 'NONE' | 'REARMED' | 'COMPLETED' {
    if (this.status === 'ACTIVE') {
      this.rearmsCount += 1;
      return 'REARMED';
    }
    if (this.status === 'RTB' && this.activeMission) {
      const grade: MissionGrade =
        this.damageTakenPct === 0 && this.elapsedSeconds <= 480
          ? 'S'
          : this.damageTakenPct <= 50 && this.elapsedSeconds <= 720
            ? 'A'
            : this.damageTakenPct <= 100
              ? 'B'
              : 'C';

      this.debrief = {
        codeName: this.activeMission.codeName,
        archetypeLabel: this.activeMission.archetypeLabel,
        elapsedSeconds: this.elapsedSeconds,
        shipsDestroyed: this.shipsDestroyed,
        banditsDestroyed: this.banditsDestroyed,
        totalTargetsDestroyed: this.shipsDestroyed + this.banditsDestroyed,
        damageTakenPct: Math.round(this.damageTakenPct),
        trappedWire: wireNumber,
        rearmsCount: this.rearmsCount,
        grade,
      };
      this.status = 'DEBRIEF';
      this.syncSnapshot();
      return 'COMPLETED';
    }
    return 'NONE';
  }

  private updateObjectiveStrings(): void {
    const m = this.activeMission;
    if (!m) {
      this.objectivePrimaryLine = '';
      this.objectiveDetailLine = '';
      return;
    }

    if (this.status === 'RTB') {
      this.objectivePrimaryLine = 'OBJECTIVES COMPLETE — RTB & TRAP CVN-76 (OR [J] NEW MISSION)';
      this.objectiveDetailLine = `SUNKS: ${this.shipsDestroyed}  ·  SPLASH: ${this.banditsDestroyed}  ·  DMG: ${Math.round(this.damageTakenPct)}%`;
      return;
    }

    if (m.archetype === 'FLEET_STRIKE') {
      this.objectivePrimaryLine = `SINK HOSTILE CONVOY (${this.shipsRemaining} REMAINING)`;
      this.objectiveDetailLine = `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM · SUNK ${this.shipsDestroyed}/4`;
    } else if (m.archetype === 'CAP_SUPERIORITY') {
      this.objectivePrimaryLine = `INTERCEPT BANDITS — WAVE ${Math.max(1, this.currentWave)}/${this.totalWaves}`;
      this.objectiveDetailLine = `ALIVE: ${this.banditsRemaining}  ·  SPLASH: ${this.banditsDestroyed}`;
    } else if (m.archetype === 'COMBINED_ARMS') {
      this.objectivePrimaryLine = `CONVOY ${this.shipsRemaining} LEFT · CAP ${this.banditsRemaining} LEFT`;
      this.objectiveDetailLine = `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM · SPL ${this.banditsDestroyed}`;
    } else {
      const ddgTag = this.ddgSunk ? 'DDG ✓' : 'DDG —';
      const crgTag = `CRG ${Math.min(2, this.cargoSunkCount)}/2`;
      this.objectivePrimaryLine = `FLIR STRIKE HVTs: ${ddgTag} · ${crgTag}`;
      this.objectiveDetailLine = `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM · [5] TGP`;
    }
  }

  private syncSnapshot(): void {
    const s = this.snapshot;
    s.status = this.status;
    s.activeMission = this.activeMission;
    s.previewMissions = this.previewMissions;
    s.selectedArchetype = this.selectedArchetype;
    s.elapsedSeconds = this.elapsedSeconds;
    s.shipsRemaining = this.shipsRemaining;
    s.shipsDestroyed = this.shipsDestroyed;
    s.ddgSunk = this.ddgSunk;
    s.cargoSunkCount = this.cargoSunkCount;
    s.banditsRemaining = this.banditsRemaining;
    s.banditsDestroyed = this.banditsDestroyed;
    s.currentWave = this.currentWave;
    s.totalWaves = this.totalWaves;
    s.objectivesComplete = this.objectivesComplete;
    s.objectivePrimaryLine = this.objectivePrimaryLine;
    s.objectiveDetailLine = this.objectiveDetailLine;
    s.damageTakenPct = this.damageTakenPct;
    s.debrief = this.debrief;
  }
}
