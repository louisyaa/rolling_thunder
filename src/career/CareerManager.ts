import {
  STORAGE_KEYS,
  type CareerSnapshot,
  type HornetSkinId,
  type LoadoutRackId,
  type MedalId,
  type MissionDifficulty,
  type MissionGrade,
  type MissionLoadoutCounts,
  type PilotRankId,
  type ShipClass,
  type ShipDamageWeapon,
  type WeatherPreset,
} from '../types';

export interface RankDef {
  id: PilotRankId;
  label: string;
  minXp: number;
  stripes: number;
}

export interface MedalDef {
  id: MedalId;
  label: string;
  hint: string;
  ribbonHex: string;
  stripeHex: string;
}

export interface SkinDef {
  id: HornetSkinId;
  label: string;
  shortLabel: string;
  hint: string;
  swatchPrimary: string;
  swatchAccent: string;
}

export interface RackDef {
  id: LoadoutRackId;
  label: string;
  shortLabel: string;
  desc: string;
  hint: string;
}

export const PILOT_RANKS: readonly RankDef[] = [
  { id: 'ENSIGN', label: 'ENSIGN', minXp: 0, stripes: 1 },
  { id: 'LIEUTENANT', label: 'LIEUTENANT', minXp: 500, stripes: 2 },
  { id: 'LT_COMMANDER', label: 'LT COMMANDER', minXp: 1400, stripes: 3 },
  { id: 'COMMANDER', label: 'COMMANDER', minXp: 2800, stripes: 4 },
  { id: 'CAPTAIN', label: 'CAPTAIN', minXp: 4800, stripes: 5 },
  { id: 'TOP_GUN_ACE', label: 'TOP GUN ACE', minXp: 7500, stripes: 6 },
];

export const MEDAL_DEFS: readonly MedalDef[] = [
  {
    id: 'TRAEGERJAEGER',
    label: 'TRÄGERJÄGER',
    hint: 'Feindträger versenken',
    ribbonHex: '#b91c1c',
    stripeHex: '#f0a528',
  },
  {
    id: 'EIN_TRIEBWERK',
    label: 'AUF EINEM TRIEBWERK',
    hint: 'Landung mit ≤50% HP',
    ribbonHex: '#9a3412',
    stripeHex: '#f8fafc',
  },
  {
    id: 'EISENBOMBER',
    label: 'EISENBOMBER',
    hint: 'Kriegsschiff mit MK-83',
    ribbonHex: '#3f6212',
    stripeHex: '#f0a528',
  },
  {
    id: 'NACHTEULE',
    label: 'NACHTEULE',
    hint: 'Nacht-Mission abschließen',
    ribbonHex: '#1e293b',
    stripeHex: '#38bdf8',
  },
  {
    id: 'ASS_AN_EINEM_TAG',
    label: 'ASS AN EINEM TAG',
    hint: '5+ Abschüsse in 1 Mission',
    ribbonHex: '#1d4ed8',
    stripeHex: '#f0a528',
  },
  {
    id: 'UNANTASTBAR',
    label: 'UNANTASTBAR',
    hint: 'SCHWER mit 100% HP',
    ribbonHex: '#713f12',
    stripeHex: '#fef08a',
  },
];

export const SKIN_DEFS: readonly SkinDef[] = [
  {
    id: 'vfa27',
    label: 'VFA-27 ROYAL MACES',
    shortLabel: 'VFA-27',
    hint: 'Standard',
    swatchPrimary: '#76828e',
    swatchAccent: '#3b444e',
  },
  {
    id: 'vfa103',
    label: 'VFA-103 JOLLY ROGERS',
    shortLabel: 'JOLLY ROGERS',
    hint: 'LIEUTENANT / 2 Einsätze',
    swatchPrimary: '#8a949e',
    swatchAccent: '#11151b',
  },
  {
    id: 'night_ops',
    label: 'NIGHT OPS STEALTH',
    shortLabel: 'NIGHT OPS',
    hint: 'NACHTEULE / LT CMDR',
    swatchPrimary: '#252b34',
    swatchAccent: '#f0a528',
  },
  {
    id: 'arctic',
    label: 'AGGRESSOR ARCTIC',
    shortLabel: 'ARCTIC',
    hint: 'COMMANDER / 5 Kills',
    swatchPrimary: '#dce6f0',
    swatchAccent: '#3d4e61',
  },
  {
    id: 'blue_angels',
    label: 'BLUE ANGELS',
    shortLabel: 'BLUE ANGELS',
    hint: 'TOP GUN ACE / Träger',
    swatchPrimary: '#0c3378',
    swatchAccent: '#f4be2c',
  },
];

export const RACK_DEFS: readonly RackDef[] = [
  {
    id: 'ALLROUND',
    label: 'ALLROUND',
    shortLabel: 'ALLROUND',
    desc: 'Ausgewogene Luft/See-Zuladung',
    hint: 'Standard',
  },
  {
    id: 'LUFTUEBERLEGENHEIT',
    label: 'LUFTÜBERLEGENHEIT',
    shortLabel: 'LUFTKAMPF',
    desc: '+2 AIM-120 · +2 AIM-9X · 120 FLR',
    hint: 'LIEUTENANT',
  },
  {
    id: 'SCHWERER_SCHLAG',
    label: 'SCHWERER SCHLAG',
    shortLabel: 'SCHWER',
    desc: '+2 HARPOON · +4 MK-83 · 32 ZUNI',
    hint: 'LT COMMANDER',
  },
];

interface StoredCareerData {
  xp: number;
  missionsCompleted: number;
  totalBanditKills: number;
  totalShipsSunk: number;
  carriersSunk: number;
  unlockedMedals: MedalId[];
  unlockedSkins: HornetSkinId[];
  unlockedRacks: LoadoutRackId[];
  activeSkin: HornetSkinId;
  activeRack: LoadoutRackId;
}

const DEFAULT_STORED: StoredCareerData = {
  xp: 0,
  missionsCompleted: 0,
  totalBanditKills: 0,
  totalShipsSunk: 0,
  carriersSunk: 0,
  unlockedMedals: [],
  unlockedSkins: ['vfa27'],
  unlockedRacks: ['ALLROUND'],
  activeSkin: 'vfa27',
  activeRack: 'ALLROUND',
};

/**
 * Pure-JS persistent Pilot Career Manager (`localStorage`: rolling_thunder_career_v1).
 * Tracks US Navy ranks (XP), 6 performance medals, 5 F/A-18E skins, and 3 role loadout racks.
 */
export class CareerManager {
  private data: StoredCareerData;
  private snapshot: CareerSnapshot;

  constructor() {
    this.data = this.load();
    this.evaluateUnlocks();
    this.snapshot = this.buildSnapshot();
  }

  public getSnapshot(): CareerSnapshot {
    return this.snapshot;
  }

  public setActiveSkin(skin: HornetSkinId): boolean {
    if (!this.data.unlockedSkins.includes(skin)) return false;
    this.data.activeSkin = skin;
    this.save();
    this.snapshot = this.buildSnapshot();
    return true;
  }

  public setActiveRack(rack: LoadoutRackId): boolean {
    if (!this.data.unlockedRacks.includes(rack)) return false;
    this.data.activeRack = rack;
    this.save();
    this.snapshot = this.buildSnapshot();
    return true;
  }

  public applyRoleRackToLoadout(
    base: MissionLoadoutCounts,
    rack?: LoadoutRackId
  ): MissionLoadoutCounts {
    const r = rack ?? this.data.activeRack;
    if (r === 'LUFTUEBERLEGENHEIT') {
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
    if (r === 'SCHWERER_SCHLAG') {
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

  public recordBanditKill(): { newSkins: HornetSkinId[] } {
    this.data.totalBanditKills += 1;
    const { newSkins } = this.evaluateUnlocks();
    this.save();
    this.snapshot = this.buildSnapshot();
    return { newSkins };
  }

  public recordShipSunk(
    shipClass: ShipClass,
    weapon: ShipDamageWeapon
  ): { newMedals: MedalId[]; newSkins: HornetSkinId[] } {
    this.data.totalShipsSunk += 1;
    const newMedals: MedalId[] = [];
    if (shipClass === 'CV') {
      this.data.carriersSunk += 1;
      if (this.awardMedal('TRAEGERJAEGER')) newMedals.push('TRAEGERJAEGER');
    }
    if (
      weapon === 'MK-83' &&
      (shipClass === 'DDG' || shipClass === 'FFG' || shipClass === 'CV')
    ) {
      if (this.awardMedal('EISENBOMBER')) newMedals.push('EISENBOMBER');
    }
    const { newSkins } = this.evaluateUnlocks();
    this.save();
    this.snapshot = this.buildSnapshot();
    return { newMedals, newSkins };
  }

  public recordWireTrap(playerHpPct: number): { newMedals: MedalId[]; newSkins: HornetSkinId[] } {
    const newMedals: MedalId[] = [];
    if (playerHpPct > 0 && playerHpPct <= 50) {
      if (this.awardMedal('EIN_TRIEBWERK')) newMedals.push('EIN_TRIEBWERK');
    }
    const { newSkins } = this.evaluateUnlocks();
    this.save();
    this.snapshot = this.buildSnapshot();
    return { newMedals, newSkins };
  }

  public recordMissionCompletion(params: {
    difficulty: MissionDifficulty;
    grade: MissionGrade;
    banditsDestroyed: number;
    shipsDestroyed: number;
    carrierSunk: boolean;
    weather: WeatherPreset;
    damageTakenPct: number;
    trappedOnCarrier: boolean;
  }): {
    xpEarned: number;
    rtbBonusXp: number;
    newMedals: MedalId[];
    newSkins: HornetSkinId[];
    rankUpLabel: string | null;
  } {
    const prevRankIdx = this.getRankIndex(this.data.xp);

    const baseXp =
      params.difficulty === 'SCHWER'
        ? 560
        : params.difficulty === 'MITTEL'
          ? 360
          : 220;
    const targetXp =
      params.banditsDestroyed * 35 +
      params.shipsDestroyed * 65 +
      (params.carrierSunk ? 180 : 0);
    const gradeXp =
      params.grade === 'S'
        ? 160
        : params.grade === 'A'
          ? 100
          : params.grade === 'B'
            ? 50
            : 0;
    const rtbBonusXp = params.trappedOnCarrier ? 150 : 0;
    const xpEarned = baseXp + targetXp + gradeXp + rtbBonusXp;

    this.data.xp += xpEarned;
    this.data.missionsCompleted += 1;

    const newMedals: MedalId[] = [];
    if (
      params.weather === 'NIGHT' ||
      params.weather === 'N-CLOUD' ||
      params.weather === 'N-STORM'
    ) {
      if (this.awardMedal('NACHTEULE')) newMedals.push('NACHTEULE');
    }
    if (params.banditsDestroyed >= 5) {
      if (this.awardMedal('ASS_AN_EINEM_TAG')) newMedals.push('ASS_AN_EINEM_TAG');
    }
    if (params.difficulty === 'SCHWER' && params.damageTakenPct === 0) {
      if (this.awardMedal('UNANTASTBAR')) newMedals.push('UNANTASTBAR');
    }

    const { newSkins } = this.evaluateUnlocks();
    const nextRankIdx = this.getRankIndex(this.data.xp);
    const rankUpLabel =
      nextRankIdx > prevRankIdx ? PILOT_RANKS[nextRankIdx].label : null;

    this.save();
    this.snapshot = this.buildSnapshot();

    return {
      xpEarned,
      rtbBonusXp,
      newMedals,
      newSkins,
      rankUpLabel,
    };
  }

  private awardMedal(id: MedalId): boolean {
    if (this.data.unlockedMedals.includes(id)) return false;
    this.data.unlockedMedals.push(id);
    return true;
  }

  private getRankIndex(xp: number): number {
    let idx = 0;
    for (let i = 0; i < PILOT_RANKS.length; i++) {
      if (xp >= PILOT_RANKS[i].minXp) idx = i;
    }
    return idx;
  }

  private evaluateUnlocks(): { newSkins: HornetSkinId[] } {
    const rankIndex = this.getRankIndex(this.data.xp);
    const hasMedal = (m: MedalId) => this.data.unlockedMedals.includes(m);
    const newSkins: HornetSkinId[] = [];

    const unlockSkin = (id: HornetSkinId) => {
      if (!this.data.unlockedSkins.includes(id)) {
        this.data.unlockedSkins.push(id);
        newSkins.push(id);
      }
    };
    const unlockRack = (id: LoadoutRackId) => {
      if (!this.data.unlockedRacks.includes(id)) {
        this.data.unlockedRacks.push(id);
      }
    };

    unlockSkin('vfa27');
    if (rankIndex >= 1 || this.data.missionsCompleted >= 2) unlockSkin('vfa103');
    if (hasMedal('NACHTEULE') || rankIndex >= 2) unlockSkin('night_ops');
    if (rankIndex >= 3 || this.data.totalBanditKills >= 5) unlockSkin('arctic');
    if (rankIndex >= 5 || hasMedal('TRAEGERJAEGER')) unlockSkin('blue_angels');

    unlockRack('ALLROUND');
    if (rankIndex >= 1) unlockRack('LUFTUEBERLEGENHEIT');
    if (rankIndex >= 2) unlockRack('SCHWERER_SCHLAG');

    if (!this.data.unlockedSkins.includes(this.data.activeSkin)) {
      this.data.activeSkin = 'vfa27';
    }
    if (!this.data.unlockedRacks.includes(this.data.activeRack)) {
      this.data.activeRack = 'ALLROUND';
    }

    return { newSkins };
  }

  private buildSnapshot(): CareerSnapshot {
    const rankIndex = this.getRankIndex(this.data.xp);
    const cur = PILOT_RANKS[rankIndex];
    const next = rankIndex + 1 < PILOT_RANKS.length ? PILOT_RANKS[rankIndex + 1] : null;
    const progressPct = next
      ? Math.max(0, Math.min(100, ((this.data.xp - cur.minXp) / (next.minXp - cur.minXp)) * 100))
      : 100;

    return {
      xp: this.data.xp,
      rankId: cur.id,
      rankLabel: cur.label,
      rankIndex,
      nextRankXp: next ? next.minXp : null,
      nextRankLabel: next ? next.label : null,
      progressPct,
      missionsCompleted: this.data.missionsCompleted,
      totalBanditKills: this.data.totalBanditKills,
      totalShipsSunk: this.data.totalShipsSunk,
      carriersSunk: this.data.carriersSunk,
      unlockedMedals: [...this.data.unlockedMedals],
      unlockedSkins: [...this.data.unlockedSkins],
      unlockedRacks: [...this.data.unlockedRacks],
      activeSkin: this.data.activeSkin,
      activeRack: this.data.activeRack,
    };
  }

  private load(): StoredCareerData {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEYS.CAREER);
      if (!raw) return { ...DEFAULT_STORED, unlockedMedals: [], unlockedSkins: ['vfa27'], unlockedRacks: ['ALLROUND'] };
      const parsed = JSON.parse(raw) as Partial<StoredCareerData>;
      return {
        xp: typeof parsed.xp === 'number' && Number.isFinite(parsed.xp) ? Math.max(0, parsed.xp) : 0,
        missionsCompleted: typeof parsed.missionsCompleted === 'number' ? Math.max(0, parsed.missionsCompleted) : 0,
        totalBanditKills: typeof parsed.totalBanditKills === 'number' ? Math.max(0, parsed.totalBanditKills) : 0,
        totalShipsSunk: typeof parsed.totalShipsSunk === 'number' ? Math.max(0, parsed.totalShipsSunk) : 0,
        carriersSunk: typeof parsed.carriersSunk === 'number' ? Math.max(0, parsed.carriersSunk) : 0,
        unlockedMedals: Array.isArray(parsed.unlockedMedals) ? parsed.unlockedMedals.filter((m): m is MedalId => typeof m === 'string') : [],
        unlockedSkins: Array.isArray(parsed.unlockedSkins) ? parsed.unlockedSkins.filter((s): s is HornetSkinId => typeof s === 'string') : ['vfa27'],
        unlockedRacks: Array.isArray(parsed.unlockedRacks) ? parsed.unlockedRacks.filter((r): r is LoadoutRackId => typeof r === 'string') : ['ALLROUND'],
        activeSkin: typeof parsed.activeSkin === 'string' ? (parsed.activeSkin as HornetSkinId) : 'vfa27',
        activeRack: typeof parsed.activeRack === 'string' ? (parsed.activeRack as LoadoutRackId) : 'ALLROUND',
      };
    } catch {
      return { ...DEFAULT_STORED, unlockedMedals: [], unlockedSkins: ['vfa27'], unlockedRacks: ['ALLROUND'] };
    }
  }

  private save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEYS.CAREER, JSON.stringify(this.data));
    } catch {
      // Ignore storage quota / privacy errors
    }
  }
}
