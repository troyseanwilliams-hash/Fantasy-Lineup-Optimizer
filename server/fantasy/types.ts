// Shared types for the season-long Fantasy Football tools (Team Manager and
// live draft sync). Sleeper player IDs are the common player key: Sleeper's
// player database carries each player's ESPN id, so ESPN leagues map onto it.
// Team defenses use the team abbreviation as their id ("SF"), like Sleeper.

export type FantasyPlatform = "sleeper" | "espn";

export type FantasyPos = "QB" | "RB" | "WR" | "TE" | "K" | "DEF";

/** Starting-lineup slot types the lineup optimizer understands. */
export type SlotType =
  | "QB" | "RB" | "WR" | "TE" | "K" | "DEF"
  | "FLEX"        // RB / WR / TE
  | "WRRB_FLEX"   // RB / WR
  | "REC_FLEX"    // WR / TE
  | "SUPER_FLEX"; // QB / RB / WR / TE

export const SLOT_ELIGIBILITY: Record<SlotType, FantasyPos[]> = {
  QB: ["QB"],
  RB: ["RB"],
  WR: ["WR"],
  TE: ["TE"],
  K: ["K"],
  DEF: ["DEF"],
  FLEX: ["RB", "WR", "TE"],
  WRRB_FLEX: ["RB", "WR"],
  REC_FLEX: ["WR", "TE"],
  SUPER_FLEX: ["QB", "RB", "WR", "TE"],
};

/** Sleeper-style scoring map, e.g. { rec: 1, pass_yd: 0.04, pass_td: 4 }. */
export type ScoringSettings = Record<string, number>;

export interface LeagueTeam {
  teamId: string;
  name: string;
  ownerName: string;
  /** Platform user id of the owner (Sleeper user_id or ESPN member id). */
  ownerId: string | null;
  playerIds: string[];
  starters: string[];
  /** Injured reserve / taxi players: rostered but not startable. */
  reserve: string[];
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
  faabRemaining: number | null;
  waiverPosition: number | null;
}

export interface LeagueSnapshot {
  platform: FantasyPlatform;
  leagueId: string;
  season: number;
  name: string;
  numTeams: number;
  /** Current NFL week (1-18); 0 before the season. */
  week: number;
  status: "pre_draft" | "drafting" | "in_season" | "complete";
  starterSlots: SlotType[];
  /** Slots we can't optimize (IDP etc.), kept so the UI can show them. */
  unsupportedSlots: string[];
  benchSize: number;
  /** Null for ESPN leagues, whose projections arrive already scored. */
  scoring: ScoringSettings | null;
  scoringLabel: string;
  waiverType: "faab" | "rolling" | "reverse_standings";
  faabBudget: number | null;
  /** Last week that counts (end of the fantasy playoffs). */
  lastWeek: number;
  tradeDeadlineWeek: number | null;
  draftId: string | null;
  teams: LeagueTeam[];
}

export interface PlayerInfo {
  id: string;
  name: string;
  pos: FantasyPos;
  team: string | null;
  injury: string | null;
  age: number | null;
}

/** Projected points per player per week, in this league's scoring. */
export interface ProjectionSet {
  /** Weeks covered, ascending; the first is the week being set. */
  weeks: number[];
  byWeek: Map<number, Map<string, number>>;
  /** Opponent by week, when known ("BYE" on a bye). */
  opponents: Map<number, Map<string, string>>;
  players: Map<string, PlayerInfo>;
  /** Where the numbers came from, shown to users. */
  source: string;
}
