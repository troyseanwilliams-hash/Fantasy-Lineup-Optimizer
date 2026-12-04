// Sleeper's free public API (https://docs.sleeper.com). No key or login needed.
// Projections come from api.sleeper.com (undocumented, used by Sleeper's own
// app; RotoWire numbers): full stat lines we score with each league's rules.

import { cachedJson } from "./http";
import type { FantasyPos, LeagueSnapshot, LeagueTeam, PlayerInfo, ScoringSettings, SlotType } from "./types";

const API = "https://api.sleeper.app/v1";
const PROJ_API = "https://api.sleeper.com/projections/nfl";

const MIN = 60_000;
const HOUR = 60 * MIN;

// ── Raw shapes (only the fields we use) ──────────────────────────────────────

export interface SleeperState { week: number; season: string; season_type: string; display_week?: number; league_create_season?: string }
export interface SleeperUser { user_id: string; username?: string; display_name: string; metadata?: { team_name?: string } | null }
export interface SleeperLeague {
  league_id: string; name: string; season: string; status: string; total_rosters: number; draft_id: string | null;
  roster_positions: string[]; scoring_settings: Record<string, number>;
  settings: Record<string, number | null | undefined>;
}
export interface SleeperRoster {
  roster_id: number; owner_id: string | null; co_owners?: string[] | null;
  players: string[] | null; starters: string[] | null; reserve: string[] | null; taxi: string[] | null;
  settings: Record<string, number | undefined>;
}
export interface SleeperDraft {
  draft_id: string; league_id: string | null; status: string; type: string; season: string;
  settings: Record<string, number>; draft_order: Record<string, number> | null;
  slot_to_roster_id: Record<string, number> | null; metadata?: { scoring_type?: string; name?: string } | null;
  start_time?: number | null;
}
export interface SleeperPick {
  pick_no: number; round: number; draft_slot: number; roster_id: number | null; picked_by: string;
  player_id: string; is_keeper?: boolean | null;
  metadata: { first_name?: string; last_name?: string; position?: string; team?: string };
}
export interface SleeperProjection {
  player_id: string; week: number | null; team: string | null; opponent: string | null;
  stats: Record<string, number>;
  player?: { first_name?: string; last_name?: string; position?: string; fantasy_positions?: string[]; team?: string | null; injury_status?: string | null };
}

// ── Basic endpoints ──────────────────────────────────────────────────────────

export const getNflState = () => cachedJson<SleeperState>(`${API}/state/nfl`, { ttlMs: 15 * MIN });
export const getUser = (usernameOrId: string) =>
  cachedJson<SleeperUser | null>(`${API}/user/${encodeURIComponent(usernameOrId.trim())}`, { ttlMs: HOUR });
export const getUserLeagues = (userId: string, season: number) =>
  cachedJson<SleeperLeague[]>(`${API}/user/${userId}/leagues/nfl/${season}`, { ttlMs: 10 * MIN });
export const getUserDrafts = (userId: string, season: number) =>
  cachedJson<SleeperDraft[]>(`${API}/user/${userId}/drafts/nfl/${season}`, { ttlMs: MIN });
export const getLeague = (leagueId: string) => cachedJson<SleeperLeague | null>(`${API}/league/${leagueId}`, { ttlMs: 10 * MIN });
export const getRosters = (leagueId: string) => cachedJson<SleeperRoster[]>(`${API}/league/${leagueId}/rosters`, { ttlMs: 2 * MIN });
export const getLeagueUsers = (leagueId: string) => cachedJson<SleeperUser[]>(`${API}/league/${leagueId}/users`, { ttlMs: 30 * MIN });
export const getDraft = (draftId: string, ttlMs = 5_000) => cachedJson<SleeperDraft | null>(`${API}/draft/${draftId}`, { ttlMs });
export const getDraftPicks = (draftId: string, ttlMs = 3_000) => cachedJson<SleeperPick[]>(`${API}/draft/${draftId}/picks`, { ttlMs });
export const getTrending = (type: "add" | "drop", hours = 24, limit = 50) =>
  cachedJson<Array<{ player_id: string; count: number }>>(`${API}/players/nfl/trending/${type}?lookback_hours=${hours}&limit=${limit}`, { ttlMs: 30 * MIN });

// ── Player database (about 14 MB; kept slim in memory, refreshed daily) ─────

export interface SleeperPlayer extends PlayerInfo { espnId: number | null; status: string | null; searchRank: number | null }

const FANTASY_POS = new Set(["QB", "RB", "WR", "TE", "K", "DEF"]);
let playersCache: { at: number; byId: Map<string, SleeperPlayer>; byEspn: Map<number, string> } | null = null;
let playersInflight: Promise<NonNullable<typeof playersCache>> | null = null;

export function toFantasyPos(position: string | undefined, fantasyPositions?: string[] | null): FantasyPos | null {
  const cand = [position, ...(fantasyPositions ?? [])].map(p => (p === "DST" || p === "D/ST" ? "DEF" : p));
  for (const p of cand) if (p && FANTASY_POS.has(p)) return p as FantasyPos;
  return null;
}

export async function getPlayers(): Promise<NonNullable<typeof playersCache>> {
  if (playersCache && Date.now() - playersCache.at < 24 * HOUR) return playersCache;
  if (playersInflight) return playersInflight;
  playersInflight = (async () => {
    try {
      const res = await fetch(`${API}/players/nfl`, { signal: AbortSignal.timeout(60_000), headers: { "User-Agent": "EliteLineupAI/1.0" } });
      if (!res.ok) throw new Error(`Sleeper players ${res.status}`);
      const raw = (await res.json()) as Record<string, any>;
      const byId = new Map<string, SleeperPlayer>();
      const byEspn = new Map<number, string>();
      for (const [id, p] of Object.entries(raw)) {
        const pos = toFantasyPos(p.position, p.fantasy_positions);
        if (!pos) continue;
        const name = pos === "DEF"
          ? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || id
          : p.full_name || `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim();
        const espnId = Number(p.espn_id) || null;
        byId.set(id, {
          id, name, pos, team: p.team ?? (pos === "DEF" ? id : null), injury: p.injury_status ?? null,
          age: typeof p.age === "number" ? p.age : null, espnId, status: p.status ?? null,
          searchRank: typeof p.search_rank === "number" ? p.search_rank : null,
        });
        if (espnId) byEspn.set(espnId, id);
      }
      playersCache = { at: Date.now(), byId, byEspn };
      console.log(`[Fantasy] Loaded ${byId.size} Sleeper players`);
      return playersCache;
    } catch (err) {
      if (playersCache) return playersCache; // serve stale on failure
      throw err;
    } finally {
      playersInflight = null;
    }
  })();
  return playersInflight;
}

// ── Projections ──────────────────────────────────────────────────────────────

const PROJ_POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF"];

/** Weekly (week >= 1) or full-season (week null) projections. Only rows with real stats are kept. */
export async function getProjections(season: number, week: number | null): Promise<SleeperProjection[]> {
  const pos = PROJ_POSITIONS.map(p => `position%5B%5D=${p}`).join("&");
  const path = week == null ? `${season}` : `${season}/${week}`;
  const rows = await cachedJson<SleeperProjection[]>(`${PROJ_API}/${path}?season_type=regular&${pos}`, {
    ttlMs: week == null ? 12 * HOUR : 3 * HOUR,
    timeoutMs: 30_000,
  });
  return (rows ?? []).filter(r => r && r.stats && hasRealStats(r.stats));
}

/** Sleeper pads its projections with ADP-only rows; a row counts if it has any non-ADP stat. */
export function hasRealStats(stats: Record<string, number>): boolean {
  for (const [k, v] of Object.entries(stats)) {
    if (!k.startsWith("adp_") && !k.startsWith("pos_adp_") && k !== "gp" && typeof v === "number" && v !== 0) return true;
  }
  return false;
}

// ── League → snapshot ────────────────────────────────────────────────────────

const SLEEPER_SLOTS: Record<string, SlotType> = {
  QB: "QB", RB: "RB", WR: "WR", TE: "TE", K: "K", DEF: "DEF",
  FLEX: "FLEX", WRRB_FLEX: "WRRB_FLEX", REC_FLEX: "REC_FLEX", SUPER_FLEX: "SUPER_FLEX",
};

export function scoringLabel(s: ScoringSettings, slots: SlotType[]): string {
  const rec = s.rec ?? 0;
  const parts = [rec >= 1 ? "PPR" : rec >= 0.5 ? "Half PPR" : rec > 0 ? `${rec} PPR` : "Standard"];
  if ((s.pass_td ?? 4) >= 6) parts.push("6pt pass TD");
  if ((s.bonus_rec_te ?? 0) > 0) parts.push("TE premium");
  if (slots.includes("SUPER_FLEX") || slots.filter(x => x === "QB").length >= 2) parts.push("Superflex");
  return parts.join(" · ");
}

export function lastFantasyWeek(settings: Record<string, number | null | undefined>): number {
  const start = Number(settings.playoff_week_start) || 15;
  const teams = Number(settings.playoff_teams) || 6;
  const rounds = Math.max(1, Math.ceil(Math.log2(teams)));
  const type = Number(settings.playoff_round_type) || 0; // 0: 1 wk/round, 1: 2-wk final, 2: 2 wks/round
  const weeks = type === 2 ? rounds * 2 : type === 1 ? rounds + 1 : rounds;
  return Math.min(18, start + weeks - 1);
}

export function buildSleeperSnapshot(
  league: SleeperLeague,
  rosters: SleeperRoster[],
  users: SleeperUser[],
  week: number,
): LeagueSnapshot {
  const starterSlots: SlotType[] = [];
  const unsupported: string[] = [];
  let bench = 0;
  for (const p of league.roster_positions ?? []) {
    if (p === "BN") bench++;
    else if (SLEEPER_SLOTS[p]) starterSlots.push(SLEEPER_SLOTS[p]);
    else unsupported.push(p);
  }
  const usersById = new Map(users.map(u => [u.user_id, u]));
  const waiverType = Number(league.settings.waiver_type);
  const budget = Number(league.settings.waiver_budget) || 100;
  const teams: LeagueTeam[] = rosters.map(r => {
    const owner = r.owner_id ? usersById.get(r.owner_id) : undefined;
    const s = r.settings ?? {};
    return {
      teamId: String(r.roster_id),
      name: owner?.metadata?.team_name || owner?.display_name || `Team ${r.roster_id}`,
      ownerName: owner?.display_name ?? "Open team",
      ownerId: r.owner_id,
      playerIds: (r.players ?? []).filter(Boolean),
      starters: (r.starters ?? []).filter(id => id && id !== "0"),
      reserve: [...(r.reserve ?? []), ...(r.taxi ?? [])],
      wins: s.wins ?? 0, losses: s.losses ?? 0, ties: s.ties ?? 0,
      pointsFor: (s.fpts ?? 0) + (s.fpts_decimal ?? 0) / 100,
      faabRemaining: waiverType === 2 ? budget - (s.waiver_budget_used ?? 0) : null,
      waiverPosition: s.waiver_position ?? null,
    };
  });
  const status = (["pre_draft", "drafting", "in_season", "complete"].includes(league.status) ? league.status : "in_season") as LeagueSnapshot["status"];
  return {
    platform: "sleeper",
    leagueId: league.league_id,
    season: Number(league.season),
    name: league.name,
    numTeams: league.total_rosters || rosters.length,
    week,
    status,
    starterSlots,
    unsupportedSlots: unsupported,
    benchSize: bench,
    scoring: league.scoring_settings ?? {},
    scoringLabel: scoringLabel(league.scoring_settings ?? {}, starterSlots),
    waiverType: waiverType === 2 ? "faab" : waiverType === 1 ? "reverse_standings" : "rolling",
    faabBudget: waiverType === 2 ? budget : null,
    lastWeek: lastFantasyWeek(league.settings),
    tradeDeadlineWeek: Number(league.settings.trade_deadline) || null,
    draftId: league.draft_id,
    teams,
  };
}

export async function loadSleeperLeague(leagueId: string): Promise<LeagueSnapshot> {
  const [league, rosters, users, state] = await Promise.all([getLeague(leagueId), getRosters(leagueId), getLeagueUsers(leagueId), getNflState()]);
  if (!league) throw new Error("Sleeper league not found");
  const week = Number(league.season) === Number(state.season) && state.season_type === "regular" ? state.week : Number(league.season) > Number(state.season) ? 0 : 18;
  return buildSleeperSnapshot(league, rosters ?? [], users ?? [], week);
}
