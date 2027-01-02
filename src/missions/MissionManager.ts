import type {
  GeneratedMission,
  HornetSkinId,
  MedalId,
  MissionArchetype,
  MissionDebrief,
  MissionDifficulty,
  MissionFailReason,
  MissionGrade,
  MissionLoadoutCounts,
  MissionSnapshot,
  MissionStatus,
  SeaState,
  ShipClass,
  WeatherPreset,
} from '../types';

export const MISSION_DIFFICULTIES: readonly MissionDifficulty[] = ['LEICHT', 'MITTEL', 'SCHWER'];

export const MISSION_ARCHETYPES: readonly MissionArchetype[] = [
  'LUFTSCHLACHT',
  'FLOTTENSCHLAG',
  'STAFFELANGRIFF',
  'TRAEGERJAGD',
  'NACHT_EINSATZ',
];

const OP_PREFIXES = [
  'EISEN',
  'NACHT',
  'DONNER',
  'STAHL',
  'SEE',
  'KALT',
  'BLITZ',
  'NORD',
  'FEUER',
  'SCHATTEN',
];

const OP_SUFFIXES = [
  'FLUT',
  'FALKE',
  'KEIL',
  'STURM',
  'ADLER',
  'FRONT',
  'SPEER',
  'WIND',
  'SCHLAG',
  'JAGD',
];

const EASY_WEATHERS: WeatherPreset[] = ['NOON', 'GOLDEN', 'DAWN'];
const MED_WEATHERS: WeatherPreset[] = ['NOON', 'GOLDEN', 'DAWN', 'STORM', 'NIGHT', 'N-CLOUD'];
const HARD_WEATHERS: WeatherPreset[] = ['GOLDEN', 'DAWN', 'STORM', 'NIGHT', 'N-CLOUD', 'N-STORM'];
const NIGHT_WEATHERS: WeatherPreset[] = ['NIGHT', 'N-CLOUD', 'N-STORM'];
const ALL_SEAS: SeaState[] = ['CALM', 'MOD', 'ROUGH'];
const ROUGH_SEAS: SeaState[] = ['MOD', 'ROUGH'];

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

const EASY_ARCHETYPES: readonly MissionArchetype[] = [
  'LUFTSCHLACHT',
  'FLOTTENSCHLAG',
  'STAFFELANGRIFF',
  'NACHT_EINSATZ',
];

function getMissionLoadout(
  diff: MissionDifficulty,
  arch: MissionArchetype
): MissionLoadoutCounts {
  if (arch === 'LUFTSCHLACHT') {
    if (diff === 'LEICHT') {
      return { gun: 578, aim9x: 6, aim120: 6, harpoon: 0, mk83: 0, zuni: 0, flares: 120 };
    }
    return { gun: 578, aim9x: 4, aim120: 6, harpoon: 0, mk83: 0, zuni: 0, flares: 96 };
  }
  if (arch === 'FLOTTENSCHLAG' || arch === 'NACHT_EINSATZ') {
    if (diff === 'SCHWER') {
      return { gun: 578, aim9x: 2, aim120: 2, harpoon: 3, mk83: 6, zuni: 16, flares: 96 };
    }
    return { gun: 578, aim9x: 2, aim120: 2, harpoon: 4, mk83: 8, zuni: 16, flares: 96 };
  }
  if (arch === 'TRAEGERJAGD') {
    if (diff === 'SCHWER') {
      return { gun: 578, aim9x: 4, aim120: 4, harpoon: 3, mk83: 6, zuni: 16, flares: 96 };
    }
    return { gun: 578, aim9x: 4, aim120: 4, harpoon: 4, mk83: 8, zuni: 16, flares: 96 };
  }
  // STAFFELANGRIFF (combined-arms multi-role)
  if (diff === 'LEICHT') {
    return { gun: 578, aim9x: 4, aim120: 6, harpoon: 4, mk83: 8, zuni: 16, flares: 96 };
  }
  if (diff === 'SCHWER') {
    return { gun: 578, aim9x: 4, aim120: 4, harpoon: 3, mk83: 6, zuni: 16, flares: 96 };
  }
  return { gun: 578, aim9x: 4, aim120: 4, harpoon: 4, mk83: 8, zuni: 16, flares: 96 };
}

function formatLoadoutShort(l: MissionLoadoutCounts): string {
  const parts: string[] = [];
  if (l.aim120 > 0) parts.push(`${l.aim120}× AIM-120`);
  if (l.aim9x > 0) parts.push(`${l.aim9x}× AIM-9X`);
  if (l.harpoon > 0) parts.push(`${l.harpoon}× HARP`);
  if (l.mk83 > 0) parts.push(`${l.mk83}× MK-83`);
  if (l.zuni > 0) parts.push(`${l.zuni}× ZUNI`);
  parts.push(`${l.flares} FLR`);
  return parts.join(' · ');
}

export interface CareerCompletionResult {
  xpEarned: number;
  rtbBonusXp: number;
  newMedals: MedalId[];
  newSkins: HornetSkinId[];
  rankUpLabel: string | null;
}

/**
 * Phase 5B Procedural Mission Generator & Countdown Objective Tracker:
 * - 3 Difficulties: LEICHT / MITTEL / SCHWER
 * - 5 Archetypes: LUFTSCHLACHT, FLOTTENSCHLAG, STAFFELANGRIFF, TRAEGERJAGD, NACHT-EINSATZ
 * - Live countdown timer, hostile carrier objective, squadron sizing (2–8 friendly F/A-18Es),
 *   retry of exact generated mission, RTB bonus, and S/A/B/C debrief grading.
 */
export class MissionManager {
  private nextMissionId = 1;
  private status: MissionStatus = 'INACTIVE';
  private selectedDifficulty: MissionDifficulty = 'MITTEL';
  private selectedArchetype: MissionArchetype = 'STAFFELANGRIFF';
  private activeMission: GeneratedMission | null = null;
  private previewMissions: GeneratedMission[] = [];

  private elapsedSeconds = 0;
  private remainingSeconds = 0;
  private timeLimitSec = 0;
  private failReason: MissionFailReason | null = null;
  private shipsRemaining = 0;
  private shipsDestroyed = 0;
  private carrierSunk = false;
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
    selectedDifficulty: 'MITTEL',
    activeMission: null,
    previewMissions: [],
    selectedArchetype: 'STAFFELANGRIFF',
    elapsedSeconds: 0,
    remainingSeconds: 0,
    timeLimitSec: 0,
    failReason: null,
    shipsRemaining: 0,
    shipsDestroyed: 0,
    carrierSunk: false,
    ddgSunk: false,
    cargoSunkCount: 0,
    banditsRemaining: 0,
    banditsDestroyed: 0,
    currentWave: 0,
    totalWaves: 0,
    objectivesComplete: false,
    canQuickComplete: false,
    wingmanCount: 1,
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

  public setDifficulty(diff: MissionDifficulty): MissionSnapshot {
    this.selectedDifficulty = diff;
    return this.generateNewSet();
  }

  public selectArchetype(archetype: MissionArchetype): void {
    this.selectedArchetype = archetype;
  }

  public generateNewSet(): MissionSnapshot {
    const diff = this.selectedDifficulty;
    const usedNames = new Set<string>();
    const list: GeneratedMission[] = [];

    const samCadenceScale = diff === 'LEICHT' ? 1.45 : diff === 'SCHWER' ? 0.78 : 1.0;
    const banditAggroScale = diff === 'LEICHT' ? 1.4 : diff === 'SCHWER' ? 0.8 : 1.0;
    const eligibleArchetypes = diff === 'LEICHT' ? EASY_ARCHETYPES : MISSION_ARCHETYPES;

    for (const arch of eligibleArchetypes) {
      const baseLoadout = getMissionLoadout(diff, arch);
      let codeName = '';
      for (let attempt = 0; attempt < 20; attempt++) {
        const candidate = `OP ${pick(OP_PREFIXES)}${pick(OP_SUFFIXES)}`;
        if (!usedNames.has(candidate)) {
          codeName = candidate;
          usedNames.add(candidate);
          break;
        }
      }
      if (!codeName) codeName = `OP DONNER ${this.nextMissionId}`;

      const bearingDeg = Math.floor(Math.random() * 360);
      const distanceKm = Number((16.0 + Math.random() * 6.0).toFixed(1));
      const weatherPool =
        arch === 'NACHT_EINSATZ'
          ? NIGHT_WEATHERS
          : diff === 'LEICHT'
            ? EASY_WEATHERS
            : diff === 'SCHWER'
              ? HARD_WEATHERS
              : MED_WEATHERS;
      const weather = pick(weatherPool);
      const seaState =
        arch === 'NACHT_EINSATZ' || diff === 'SCHWER'
          ? pick(ROUGH_SEAS)
          : pick(ALL_SEAS);

      const timeLimitSec =
        diff === 'LEICHT'
          ? (Math.random() < 0.5 ? 11 : 12) * 60
          : diff === 'SCHWER'
            ? (Math.random() < 0.5 ? 7.5 : 9) * 60
            : (Math.random() < 0.5 ? 8.5 : 10) * 60;

      if (arch === 'LUFTSCHLACHT') {
        const w1 = diff === 'LEICHT' ? 3 : diff === 'SCHWER' ? 4 : 3;
        const w2 = diff === 'LEICHT' ? 0 : diff === 'SCHWER' ? 6 : 4;
        const waves = w2 > 0 ? 2 : 1;
        const wingmanCount = diff === 'LEICHT' ? 1 : diff === 'SCHWER' ? 7 : 3;
        list.push({
          id: this.nextMissionId++,
          codeName,
          difficulty: diff,
          archetype: arch,
          archetypeLabel: 'LUFTSCHLACHT',
          briefingText:
            `Reine Luftüberlegenheits-Mission gegen ${waves > 1 ? 'zwei Wellen' : 'eine Welle'} feindlicher Abfangjäger. Führe deine Staffel (${wingmanCount + 1} F/A-18E) per [Y].`,
          weather,
          seaState,
          timeLimitSec,
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: false,
          hasCarrier: false,
          shipClasses: [],
          hvtOnly: false,
          totalTargetShips: 0,
          banditWaves: waves,
          wave1Count: w1,
          wave2Count: w2,
          totalTargetBandits: w1 + w2,
          wingmanCount,
          samCadenceScale,
          banditAggroScale,
          baseLoadout,
          recommendedWeapons: formatLoadoutShort(baseLoadout),
        });
      } else if (arch === 'FLOTTENSCHLAG') {
        const shipClasses: ShipClass[] =
          diff === 'LEICHT'
            ? ['FFG', 'CARGO', 'CARGO']
            : diff === 'SCHWER'
              ? ['CV', 'DDG', 'FFG', 'CARGO']
              : ['DDG', 'FFG', 'CARGO', 'CARGO'];
        const hasCarrier = shipClasses.includes('CV');
        const wingmanCount = diff === 'LEICHT' ? 1 : diff === 'SCHWER' ? 3 : 2;
        list.push({
          id: this.nextMissionId++,
          codeName,
          difficulty: diff,
          archetype: arch,
          archetypeLabel: 'FLOTTENSCHLAG',
          briefingText:
            hasCarrier
              ? 'Versenke den feindlichen Flugzeugträger samt Eskorte vor Ablauf der Zeit. CIWS fängt Harpoons ab — koordiniere Salven & Staffel.'
              : `Ortungsziel Konvoi (${shipClasses.join(' · ')}). Versenke alle Feindschiffe mit Harpoon, MK-83 oder Zuni-Raketen.`,
          weather,
          seaState,
          timeLimitSec,
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: true,
          hasCarrier,
          shipClasses,
          hvtOnly: false,
          totalTargetShips: shipClasses.length,
          banditWaves: 0,
          wave1Count: 0,
          wave2Count: 0,
          totalTargetBandits: 0,
          wingmanCount,
          samCadenceScale,
          banditAggroScale,
          baseLoadout,
          recommendedWeapons: formatLoadoutShort(baseLoadout),
        });
      } else if (arch === 'STAFFELANGRIFF') {
        const shipClasses: ShipClass[] =
          diff === 'LEICHT'
            ? ['FFG', 'CARGO', 'CARGO']
            : diff === 'SCHWER'
              ? ['CV', 'DDG', 'FFG', 'CARGO']
              : ['DDG', 'FFG', 'CARGO', 'CARGO'];
        const hasCarrier = shipClasses.includes('CV');
        const w1 = diff === 'LEICHT' ? 2 : diff === 'SCHWER' ? 4 : 3;
        const w2 = diff === 'SCHWER' ? 4 : 0;
        const waves = w2 > 0 ? 2 : 1;
        const wingmanCount = diff === 'LEICHT' ? 3 : diff === 'SCHWER' ? 7 : 3;
        list.push({
          id: this.nextMissionId++,
          codeName,
          difficulty: diff,
          archetype: arch,
          archetypeLabel: 'STAFFELANGRIFF',
          briefingText:
            `Kommandiere ${wingmanCount + 1} F/A-18E Super Hornets gegen einen verteidigten Konvoi samt CAP-Jagdschutz. [Y] schaltet zwischen FORMATION & ANGRIFF.`,
          weather,
          seaState,
          timeLimitSec,
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: true,
          hasCarrier,
          shipClasses,
          hvtOnly: false,
          totalTargetShips: shipClasses.length,
          banditWaves: waves,
          wave1Count: w1,
          wave2Count: w2,
          totalTargetBandits: w1 + w2,
          wingmanCount,
          samCadenceScale,
          banditAggroScale,
          baseLoadout,
          recommendedWeapons: formatLoadoutShort(baseLoadout),
        });
      } else if (arch === 'TRAEGERJAGD') {
        const shipClasses: ShipClass[] =
          diff === 'SCHWER'
            ? ['CV', 'DDG', 'FFG', 'CARGO']
            : ['CV', 'DDG', 'FFG'];
        const w1 = diff === 'SCHWER' ? 3 : 2;
        const wingmanCount = diff === 'SCHWER' ? 5 : 3;
        list.push({
          id: this.nextMissionId++,
          codeName,
          difficulty: diff,
          archetype: arch,
          archetypeLabel: 'TRÄGERJAGD',
          briefingText:
            'Primärziel: Feindlicher Ski-Jump Flugzeugträger (550 HP). Solange er schwimmt, starten laufend neue Abfangjäger von seinem Deck!',
          weather,
          seaState,
          timeLimitSec,
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: true,
          hasCarrier: true,
          shipClasses,
          hvtOnly: false,
          totalTargetShips: shipClasses.length,
          banditWaves: 1,
          wave1Count: w1,
          wave2Count: 0,
          totalTargetBandits: w1,
          wingmanCount,
          samCadenceScale,
          banditAggroScale,
          baseLoadout,
          recommendedWeapons: formatLoadoutShort(baseLoadout),
        });
      } else {
        // NACHT_EINSATZ
        const shipClasses: ShipClass[] =
          diff === 'LEICHT'
            ? ['FFG', 'CARGO', 'CARGO']
            : diff === 'SCHWER'
              ? ['CV', 'DDG', 'CARGO', 'CARGO']
              : ['DDG', 'FFG', 'CARGO', 'CARGO'];
        const hasCarrier = shipClasses.includes('CV');
        const wingmanCount = diff === 'LEICHT' ? 1 : diff === 'SCHWER' ? 3 : 2;
        list.push({
          id: this.nextMissionId++,
          codeName,
          difficulty: diff,
          archetype: arch,
          archetypeLabel: 'NACHT-EINSATZ',
          briefingText:
            'Nachtangriff bei schlechter Sicht. Nutze den [5] LITENING FLIR-Pod (WHOT/BHOT) & [T] Aim-to-Lock, um die Flotte präzise auszuschalten.',
          weather,
          seaState,
          timeLimitSec,
          convoyBearingDeg: bearingDeg,
          convoyDistanceKm: distanceKm,
          hasFleet: true,
          hasCarrier,
          shipClasses,
          hvtOnly: false,
          totalTargetShips: shipClasses.length,
          banditWaves: diff === 'SCHWER' ? 1 : 0,
          wave1Count: diff === 'SCHWER' ? 2 : 0,
          wave2Count: 0,
          totalTargetBandits: diff === 'SCHWER' ? 2 : 0,
          wingmanCount,
          samCadenceScale,
          banditAggroScale,
          baseLoadout,
          recommendedWeapons: formatLoadoutShort(baseLoadout),
        });
      }
    }

    // Randomly roll the assigned military operation order, avoiding immediate repeat
    const choices = eligibleArchetypes.filter((a) => a !== this.selectedArchetype);
    this.selectedArchetype =
      choices.length > 0 ? pick(choices) : pick(eligibleArchetypes);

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
    return this.startGeneratedMission(found);
  }

  public restartCurrentMission(): GeneratedMission | null {
    if (!this.activeMission) return null;
    return this.startGeneratedMission(this.activeMission);
  }

  private startGeneratedMission(m: GeneratedMission): GeneratedMission {
    this.activeMission = m;
    this.status = 'ACTIVE';
    this.failReason = null;
    this.elapsedSeconds = 0;
    this.timeLimitSec = m.timeLimitSec;
    this.remainingSeconds = m.timeLimitSec;
    this.shipsRemaining = m.hasFleet ? m.totalTargetShips : 0;
    this.shipsDestroyed = 0;
    this.carrierSunk = false;
    this.ddgSunk = false;
    this.cargoSunkCount = 0;
    this.banditsRemaining = m.banditWaves > 0 ? m.wave1Count : 0;
    this.banditsDestroyed = 0;
    this.currentWave = m.banditWaves > 0 ? 1 : 0;
    this.totalWaves = m.banditWaves;
    this.damageTakenPct = 0;
    this.rearmsCount = 0;
    this.objectivesComplete = false;
    this.debrief = null;
    this.updateObjectiveStrings();
    this.syncSnapshot();
    return m;
  }

  public getNextArchetype(): MissionArchetype {
    const eligible = this.selectedDifficulty === 'LEICHT' ? EASY_ARCHETYPES : MISSION_ARCHETYPES;
    const choices = eligible.filter((a) => a !== this.selectedArchetype);
    return choices.length > 0 ? pick(choices) : eligible[0];
  }

  public abortToFreeFlight(): void {
    this.status = 'INACTIVE';
    this.activeMission = null;
    this.debrief = null;
    this.failReason = null;
    this.objectivesComplete = false;
    this.elapsedSeconds = 0;
    this.remainingSeconds = 0;
    this.timeLimitSec = 0;
    this.objectivePrimaryLine = '';
    this.objectiveDetailLine = '';
    this.syncSnapshot();
  }

  public recordShipSunk(shipClass: ShipClass): void {
    if (!this.isMissionActive()) return;
    this.shipsDestroyed += 1;
    if (shipClass === 'CV') this.carrierSunk = true;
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

  public failMission(reason: MissionFailReason): void {
    if (this.status !== 'ACTIVE' && this.status !== 'RTB') return;
    this.status = 'FAILED';
    this.failReason = reason;
    this.syncSnapshot();
  }

  public update(
    dt: number,
    aliveShips: number,
    aliveBandits: number,
    currentWave: number
  ): 'NONE' | 'COMPLETED_OBJECTIVES' | 'TIME_EXPIRED' {
    if (this.status !== 'ACTIVE' && this.status !== 'RTB') {
      return 'NONE';
    }

    this.elapsedSeconds += dt;
    this.remainingSeconds = Math.max(0, this.timeLimitSec - this.elapsedSeconds);
    this.shipsRemaining = aliveShips;
    this.banditsRemaining = aliveBandits;
    this.currentWave = currentWave;

    const m = this.activeMission;
    if (!m) return 'NONE';

    if (this.status === 'ACTIVE' && this.remainingSeconds <= 0) {
      this.status = 'FAILED';
      this.failReason = 'TIME_EXPIRED';
      this.updateObjectiveStrings();
      this.syncSnapshot();
      return 'TIME_EXPIRED';
    }

    if (this.status === 'ACTIVE') {
      const fleetDone = !m.hasFleet || (aliveShips === 0 && this.shipsDestroyed >= 1);
      const carrierDone = !m.hasCarrier || this.carrierSunk;
      const airDone =
        m.banditWaves === 0 ||
        (currentWave >= this.totalWaves && aliveBandits === 0 && this.banditsDestroyed >= 0);

      // For TRAEGERJAGD, sinking the hostile carrier + its escorts clears the primary strike
      const done =
        m.archetype === 'TRAEGERJAGD'
          ? this.carrierSunk && aliveShips === 0
          : fleetDone && carrierDone && airDone && (m.hasFleet || this.banditsDestroyed > 0);

      if (done) {
        this.status = 'RTB';
        this.objectivesComplete = true;
        this.updateObjectiveStrings();
        this.syncSnapshot();
        return 'COMPLETED_OBJECTIVES';
      }
    }

    this.updateObjectiveStrings();
    this.syncSnapshot();
    return 'NONE';
  }

  public handleWireTrap(_wireNumber: number): 'NONE' | 'REARMED' | 'READY_DEBRIEF' {
    if (this.status === 'ACTIVE') {
      this.rearmsCount += 1;
      return 'REARMED';
    }
    if (this.status === 'RTB' && this.activeMission) {
      return 'READY_DEBRIEF';
    }
    return 'NONE';
  }

  public completeMission(
    trappedOnCarrier: boolean,
    wireNumber: number,
    careerResult: CareerCompletionResult
  ): MissionDebrief | null {
    const m = this.activeMission;
    if (!m) return null;

    const timeFrac = m.timeLimitSec > 0 ? this.remainingSeconds / m.timeLimitSec : 0;
    const grade: MissionGrade =
      this.damageTakenPct === 0 && timeFrac >= 0.35
        ? 'S'
        : this.damageTakenPct <= 50 && timeFrac >= 0.15
          ? 'A'
          : this.damageTakenPct <= 100
            ? 'B'
            : 'C';

    this.debrief = {
      codeName: m.codeName,
      difficulty: m.difficulty,
      archetypeLabel: m.archetypeLabel,
      elapsedSeconds: this.elapsedSeconds,
      remainingSeconds: this.remainingSeconds,
      timeLimitSec: m.timeLimitSec,
      shipsDestroyed: this.shipsDestroyed,
      banditsDestroyed: this.banditsDestroyed,
      totalTargetsDestroyed: this.shipsDestroyed + this.banditsDestroyed,
      damageTakenPct: Math.round(this.damageTakenPct),
      trappedOnCarrier,
      trappedWire: wireNumber,
      rearmsCount: this.rearmsCount,
      grade,
      xpEarned: careerResult.xpEarned,
      rtbBonusXp: careerResult.rtbBonusXp,
      newMedals: careerResult.newMedals,
      newSkins: careerResult.newSkins,
      rankUpLabel: careerResult.rankUpLabel,
    };
    this.status = 'DEBRIEF';
    this.syncSnapshot();
    return this.debrief;
  }

  private updateObjectiveStrings(): void {
    const m = this.activeMission;
    if (!m) {
      this.objectivePrimaryLine = '';
      this.objectiveDetailLine = '';
      return;
    }

    if (this.status === 'RTB') {
      this.objectivePrimaryLine = 'EINSATZZIELE ERFÜLLT — CVN-76 LANDUNG';
      this.objectiveDetailLine = `[ENTER] ABSCHLIESSEN (+0) · LANDUNG (+150 XP)`;
      return;
    }

    if (this.status === 'FAILED') {
      this.objectivePrimaryLine =
        this.failReason === 'TIME_EXPIRED' ? 'ZEIT ABGELAUFEN' : 'MISSION GESCHEITERT';
      this.objectiveDetailLine = '[R] WIEDERHOLEN';
      return;
    }

    if (m.archetype === 'LUFTSCHLACHT') {
      this.objectivePrimaryLine = `ABFANGJÄGER — WELLE ${Math.max(1, this.currentWave)}/${this.totalWaves}`;
      this.objectiveDetailLine = `AKTIV: ${this.banditsRemaining} · ABSCHÜSSE: ${this.banditsDestroyed}`;
    } else if (m.archetype === 'TRAEGERJAGD') {
      const cvTag = this.carrierSunk ? 'CV ✓' : 'CV AKTIV';
      this.objectivePrimaryLine = `TRÄGERJAGD: ${cvTag} (${this.shipsRemaining} SCHIFFE)`;
      this.objectiveDetailLine = `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM`;
    } else if (m.hasFleet && m.banditWaves > 0) {
      this.objectivePrimaryLine = `FLOTTE ${this.shipsRemaining} · CAP ${this.banditsRemaining}`;
      this.objectiveDetailLine = `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM · SPL ${this.banditsDestroyed}`;
    } else if (m.archetype === 'NACHT_EINSATZ') {
      this.objectivePrimaryLine = `FLIR-SCHLAG: ${this.shipsRemaining} ZIELE`;
      this.objectiveDetailLine = `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM · [5] TGP`;
    } else {
      this.objectivePrimaryLine = `FLOTTE VERSENKEN (${this.shipsRemaining} VERBL.)`;
      this.objectiveDetailLine = `BRG ${String(m.convoyBearingDeg).padStart(3, '0')}° · ${m.convoyDistanceKm.toFixed(1)} KM · ${this.shipsDestroyed}/${m.totalTargetShips}`;
    }
  }

  private syncSnapshot(): void {
    const s = this.snapshot;
    s.status = this.status;
    s.selectedDifficulty = this.selectedDifficulty;
    s.activeMission = this.activeMission;
    s.previewMissions = this.previewMissions;
    s.selectedArchetype = this.selectedArchetype;
    s.elapsedSeconds = this.elapsedSeconds;
    s.remainingSeconds = this.remainingSeconds;
    s.timeLimitSec = this.timeLimitSec;
    s.failReason = this.failReason;
    s.shipsRemaining = this.shipsRemaining;
    s.shipsDestroyed = this.shipsDestroyed;
    s.carrierSunk = this.carrierSunk;
    s.ddgSunk = this.ddgSunk;
    s.cargoSunkCount = this.cargoSunkCount;
    s.banditsRemaining = this.banditsRemaining;
    s.banditsDestroyed = this.banditsDestroyed;
    s.currentWave = this.currentWave;
    s.totalWaves = this.totalWaves;
    s.objectivesComplete = this.objectivesComplete;
    s.canQuickComplete = this.status === 'RTB';
    s.wingmanCount = this.activeMission?.wingmanCount ?? 1;
    s.objectivePrimaryLine = this.objectivePrimaryLine;
    s.objectiveDetailLine = this.objectiveDetailLine;
    s.damageTakenPct = this.damageTakenPct;
    s.debrief = this.debrief;
  }
}
