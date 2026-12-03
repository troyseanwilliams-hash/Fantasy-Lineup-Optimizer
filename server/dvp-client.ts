/**
 * dvp-client.ts
 *
 * Pulls defensive-versus-position (DvP) data from ESPN's public team stats API.
 * Applies a per-position multiplier to player projections before simulations run.
 *
 * Multiplier logic:
 *   rawScore = teamPtsAllowed / leagueAvgPtsAllowed
 *     > 1.0 = team allows more points than avg = weaker defense = DFS-friendly
 *     < 1.0 = team allows fewer points = elite defense = unfavorable matchup
 *
 *   posMultiplier = 1.0 + (rawScore - 1.0) * positionSensitivity
 *     clamped to [MULT_MIN, MULT_MAX]
 *
 * DST/DEF (NFL) and G (NHL) are the exception: their output depends on the
 * opposing OFFENSE, so they use the opponent's points SCORED, inverted
 * (stronger opposing offense → lower DST/G projection):
 *   posMultiplier = 1.0 − (oppPtsScored / avgPtsScored − 1.0) * sensitivity
 *
 * Overlap with Vegas: team-level DvP and Vegas implied totals both encode the
 * same matchup strength. When a Vegas implied total exists for the player's
 * team or opponent, applyDvPToProjections damps DvP by 50% to avoid double
 * counting.
 *
 * Applied as a pre-processing step in routes.ts BEFORE simulations run,
 * modifying projOverrides. This shifts the median the sims sample around.
 *
 * Cache: team IDs cached 7 days; defensive stats cached 6 hours.
 */

import { parseGameInfo } from "@shared/game-info";

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; EliteLineupBot/1.0; +https://elitelineup.com)",
  Accept: "application/json",
};

const ESPN_TEAMS_URL: Record<string, string> = {
  NBA:  "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams?limit=50",
  NFL:  "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams?limit=50",
  MLB:  "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/teams?limit=50",
  NHL:  "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/teams?limit=50",
};

const ESPN_TEAM_STATS_URL: Record<string, string> = {
  NBA:  "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/{id}/statistics",
  NFL:  "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/{id}/statistics",
  MLB:  "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/teams/{id}/statistics",
  NHL:  "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/teams/{id}/statistics",
};

const LEAGUE_AVG_PTS_ALLOWED: Record<string, number> = {
  NBA: 113.0,
  NFL:  23.0,
  MLB:   4.5,
  NHL:   3.1,
};

const MULT_MIN = 0.82;
const MULT_MAX = 1.20;

const POSITION_DvP_SENSITIVITY: Record<string, Record<string, number>> = {
  NBA: {
    PG:   1.0,
    SG:   1.0,
    G:    1.0,
    SF:   0.85,
    PF:   0.80,
    F:    0.82,
    C:    0.70,
    UTIL: 0.85,
  },
  NFL: {
    QB:   0.90,
    WR:   1.0,
    TE:   0.85,
    RB:   0.70,
    DST:  0.50,
    K:    0.30,
    DEF:  0.50,
  },
  MLB: {
    SP:   0.80,
    RP:   0.80,
    P:    0.80,
    OF:   1.0,
    SS:   1.0,
    C:    0.90,
    "1B": 0.90,
    "2B": 0.90,
    "3B": 0.90,
  },
  NHL: {
    C:      1.0,
    W:      1.0,
    LW:     1.0,
    RW:     1.0,
    SKATER: 1.0,
    D:      0.65,
    G:      0.40,
  },
};

function getPositionSensitivity(sport: string, position: string): number {
  const pos = position.split("/")[0].toUpperCase();
  return POSITION_DvP_SENSITIVITY[sport.toUpperCase()]?.[pos] ?? 0.80;
}

export type DvPContext = Map<string, number>;

/** Positions whose fantasy output is driven by the opposing OFFENSE (inverted DvP). */
const OFFENSE_DRIVEN_POSITIONS: Record<string, Set<string>> = {
  NFL: new Set(["DST", "DEF"]),
  NHL: new Set(["G"]),
};
function isOffenseDriven(sport: string, pos: string): boolean {
  return OFFENSE_DRIVEN_POSITIONS[sport.toUpperCase()]?.has(pos.toUpperCase()) ?? false;
}

/** DvP sensitivity multiplier when a Vegas implied total also covers the matchup. */
const VEGAS_OVERLAP_DAMPING = 0.5;

const _teamIdCache  = new Map<string, { map: Map<string, string>; expires: number }>();
const _statsCache   = new Map<string, { ptsAllowed: number | null; ptsScored: number | null; expires: number }>();

const TEAM_ID_TTL   = 7 * 24 * 60 * 60 * 1000;
const STATS_TTL     = 6  * 60 * 60 * 1000;

async function espnFetch(url: string): Promise<any | null> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 7000);
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getTeamIdMap(sport: string): Promise<Map<string, string>> {
  const ck = `${sport.toUpperCase()}:ids`;
  const cached = _teamIdCache.get(ck);
  if (cached && Date.now() < cached.expires) return cached.map;

  const url  = ESPN_TEAMS_URL[sport.toUpperCase()];
  if (!url) return new Map();

  const json = await espnFetch(url);
  if (!json) return new Map();

  const teamsArr: any[] =
    json.sports?.[0]?.leagues?.[0]?.teams ??
    json.leagues?.[0]?.teams ??
    json.teams ?? [];

  const map = new Map<string, string>();
  for (const entry of teamsArr) {
    const t   = entry.team ?? entry;
    const id  = String(t.id || "");
    const abbr = (t.abbreviation || t.shortDisplayName || "").toUpperCase();
    if (id && abbr) map.set(abbr, id);
  }

  _teamIdCache.set(ck, { map, expires: Date.now() + TEAM_ID_TTL });
  console.log(`[DvPClient] Loaded ${map.size} ESPN team IDs for ${sport}`);
  return map;
}

const PTS_ALLOWED_STATS = ["avgpointsallowed", "opponentpointspergame", "pointsallowed", "oppg"];
// Offense (points/goals/runs scored per game) — used for DST/G inverted DvP.
const PTS_SCORED_STATS = ["avgpoints", "pointspergame", "ppg", "totalpointspergame", "avggoals", "goalspergame", "avgruns", "runspergame"];

function findStat(json: any, names: string[]): number | null {
  const pick = (stats: any[] | undefined): number | null => {
    for (const stat of (stats || [])) {
      const n = (stat.name || "").toLowerCase();
      if (names.includes(n)) {
        const v = parseFloat(stat.value ?? stat.displayValue);
        return Number.isFinite(v) ? v : null;
      }
    }
    return null;
  };
  const splitsCategories = json.statistics?.splits?.categories as any[] | undefined;
  if (splitsCategories) {
    for (const cat of splitsCategories) {
      const v = pick(cat.stats);
      if (v !== null) return v;
    }
  }
  return Array.isArray(json.statistics) ? pick(json.statistics) : null;
}

async function fetchTeamScoring(sport: string, espnTeamId: string): Promise<{ ptsAllowed: number | null; ptsScored: number | null } | null> {
  const ck = `${sport}:${espnTeamId}`;
  const cached = _statsCache.get(ck);
  if (cached && Date.now() < cached.expires) return cached;

  const tmpl = ESPN_TEAM_STATS_URL[sport.toUpperCase()];
  if (!tmpl) return null;

  const url  = tmpl.replace("{id}", espnTeamId);
  const json = await espnFetch(url);
  if (!json) return null;

  const ptsAllowed = findStat(json, PTS_ALLOWED_STATS);
  const ptsScored  = findStat(json, PTS_SCORED_STATS);
  if (ptsAllowed === null && ptsScored === null) return null;

  _statsCache.set(ck, { ptsAllowed, ptsScored, expires: Date.now() + STATS_TTL });
  return { ptsAllowed, ptsScored };
}

export async function buildDvPContext(
  opponentMap: Map<string, string>,
  sport: string,
): Promise<DvPContext> {
  const ctx: DvPContext = new Map();
  const sportUpper = sport.toUpperCase();

  if (!["NBA","NFL","MLB","NHL"].includes(sportUpper)) return ctx;

  const leagueAvg   = LEAGUE_AVG_PTS_ALLOWED[sportUpper] ?? 100;
  const teamIdMap   = await getTeamIdMap(sportUpper);

  const opponents = new Set<string>(opponentMap.values());

  const statResults = await Promise.all(
    [...opponents].map(async (opp) => {
      const espnId = teamIdMap.get(opp.toUpperCase());
      if (!espnId) return { opp, ptsAllowed: null, ptsScored: null };
      const stats = await fetchTeamScoring(sportUpper, espnId);
      return { opp, ptsAllowed: stats?.ptsAllowed ?? null, ptsScored: stats?.ptsScored ?? null };
    })
  );

  const oppPts = new Map<string, number>();
  const oppScored = new Map<string, number>();
  let fetchedCount = 0;
  for (const { opp, ptsAllowed, ptsScored } of statResults) {
    if (ptsAllowed !== null) {
      oppPts.set(opp.toUpperCase(), ptsAllowed);
      fetchedCount++;
    }
    if (ptsScored !== null) oppScored.set(opp.toUpperCase(), ptsScored);
  }

  const fetchedVals  = [...oppPts.values()];
  const contextAvg   = fetchedVals.length >= 2
    ? fetchedVals.reduce((a, b) => a + b, 0) / fetchedVals.length
    : leagueAvg;
  // Scoring averages for the inverted DST/G adjustment; league scoring ≈ league
  // points allowed, so the same prior serves as fallback.
  const scoredVals   = [...oppScored.values()];
  const scoredAvg    = scoredVals.length >= 2
    ? scoredVals.reduce((a, b) => a + b, 0) / scoredVals.length
    : leagueAvg;

  console.log(`[DvPClient] ${sportUpper}: fetched ${fetchedCount}/${opponents.size} opponent defensive stats, context avg: ${contextAvg.toFixed(1)}`);

  const positions = Object.keys(POSITION_DvP_SENSITIVITY[sportUpper] || { UTIL: 1.0 });

  for (const oppTeam of opponents) {
    const pts      = oppPts.get(oppTeam.toUpperCase()) ?? contextAvg;
    const rawScore = pts / contextAvg;
    const clamped  = Math.max(MULT_MIN, Math.min(MULT_MAX, rawScore));

    for (const pos of positions) {
      const sensitivity = getPositionSensitivity(sportUpper, pos);
      if (isOffenseDriven(sportUpper, pos)) {
        // DST / goalie: opponent's OFFENSE matters, inverted. No scoring stat → no adjustment.
        const scored = oppScored.get(oppTeam.toUpperCase());
        if (scored === undefined || !(scoredAvg > 0)) continue;
        const offScore = Math.max(MULT_MIN, Math.min(MULT_MAX, scored / scoredAvg));
        const multiplier = Math.round((1.0 - (offScore - 1.0) * sensitivity) * 1000) / 1000;
        ctx.set(`${oppTeam.toUpperCase()}:${pos}`, multiplier);
        continue;
      }
      const multiplier  = Math.round((1.0 + (clamped - 1.0) * sensitivity) * 1000) / 1000;
      ctx.set(`${oppTeam.toUpperCase()}:${pos}`, multiplier);
    }
  }

  return ctx;
}

export function applyDvPToProjections(
  pool:          Array<{ id: number; position: string; opponent?: string | null; team?: string | null }>,
  projOverrides: Record<number, number>,
  opponentMap:   Map<string, string>,
  dvpCtx:        DvPContext,
  sport:         string,
  vegasCtx?:     { teamImplied: Map<string, number> } | null,
): Record<number, number> {
  const adjusted: Record<number, number> = { ...projOverrides };

  for (const player of pool) {
    const baseProj = projOverrides[player.id];
    if (!baseProj || baseProj <= 0) continue;

    const team     = (player.team || "").toUpperCase();
    const opponent = opponentMap.get(team) || (player.opponent || "").toUpperCase();
    if (!opponent) continue;

    const pos = (player.position || "UTIL").split("/")[0].toUpperCase();
    const key = `${opponent}:${pos}`;

    const rawMult = dvpCtx.get(key);
    if (!rawMult) continue;
    // Vegas implied totals already price this matchup (and the sim shifts team
    // baselines from them) — halve DvP sensitivity when they cover this game.
    const vegasCovers = !!vegasCtx && (vegasCtx.teamImplied.has(team) || vegasCtx.teamImplied.has(opponent));
    const mult = vegasCovers ? 1 + (rawMult - 1) * VEGAS_OVERLAP_DAMPING : rawMult;

    const newProj = Math.max(baseProj * 0.80, Math.min(baseProj * 1.20, baseProj * mult));
    adjusted[player.id] = Math.round(newProj * 100) / 100;
  }

  const adjustedCount = Object.entries(adjusted).filter(([id, v]) => v !== projOverrides[Number(id)]).length;
  if (adjustedCount > 0) {
    console.log(`[DvPClient] Adjusted ${adjustedCount} player projections via DvP`);
  }

  return adjusted;
}

export function buildOpponentMap(
  players: Array<{ team?: string | null; gameInfo?: string | null }>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of players) {
    if (!p.gameInfo) continue;
    const parsed = parseGameInfo(p.gameInfo);
    if (!parsed.away || !parsed.home) continue;
    const away = parsed.away.toUpperCase();
    const home = parsed.home.toUpperCase();
    map.set(away, home);
    map.set(home, away);
  }
  return map;
}
