// NFL game-weather adjustments.
//
// Forecasts come from the free National Weather Service API (api.weather.gov,
// US only, no key). Multipliers are derived from:
//   - Covers' study of 2,720 outdoor NFL games, by sustained wind bucket:
//       10–15 mph: game total −5%, pass yds −3%, FGs +1%
//       16–25 mph: −7% / −7% / −7%
//       25+ mph:   −15% / −19% / −14%
//   - 4for4: rain moves fantasy output < 5%; snow shifts volume toward RB/TE;
//     temperature alone is negligible (ignored here).
//
// Domes (and retractable roofs, whose state is unknown ahead of time) get 1.0.
// Everything here is best-effort: network failures return null and the
// projection chain continues untouched.

import { parseGameInfo, getDraftKingsStartMarker } from "@shared/game-info";
import { normalizeNFLTeam } from "./nfl-team";

export type RoofType = "dome" | "retractable" | "open";

export interface Stadium {
  team: string;
  name: string;
  lat: number;
  lon: number;
  roof: RoofType;
}

// Keyed by the canonical abbreviation produced by normalizeNFLTeam()
// (LA→LAR, WSH→WAS, JAC→JAX, OAK→LV, SD→LAC). DK uses these canonical forms.
export const NFL_STADIUMS: Record<string, Stadium> = {
  ARI: { team: "ARI", name: "State Farm Stadium", lat: 33.5276, lon: -112.2626, roof: "retractable" },
  ATL: { team: "ATL", name: "Mercedes-Benz Stadium", lat: 33.7554, lon: -84.4008, roof: "retractable" },
  BAL: { team: "BAL", name: "M&T Bank Stadium", lat: 39.2780, lon: -76.6227, roof: "open" },
  // New Highmark Stadium (opened 2026, open-air) sits across the street from the old one.
  BUF: { team: "BUF", name: "Highmark Stadium", lat: 42.7738, lon: -78.7870, roof: "open" },
  CAR: { team: "CAR", name: "Bank of America Stadium", lat: 35.2258, lon: -80.8528, roof: "open" },
  CHI: { team: "CHI", name: "Soldier Field", lat: 41.8623, lon: -87.6167, roof: "open" },
  CIN: { team: "CIN", name: "Paycor Stadium", lat: 39.0954, lon: -84.5160, roof: "open" },
  CLE: { team: "CLE", name: "Huntington Bank Field", lat: 41.5061, lon: -81.6995, roof: "open" },
  DAL: { team: "DAL", name: "AT&T Stadium", lat: 32.7473, lon: -97.0945, roof: "retractable" },
  DEN: { team: "DEN", name: "Empower Field at Mile High", lat: 39.7439, lon: -105.0201, roof: "open" },
  DET: { team: "DET", name: "Ford Field", lat: 42.3400, lon: -83.0456, roof: "dome" },
  GB: { team: "GB", name: "Lambeau Field", lat: 44.5013, lon: -88.0622, roof: "open" },
  HOU: { team: "HOU", name: "NRG Stadium", lat: 29.6847, lon: -95.4107, roof: "retractable" },
  IND: { team: "IND", name: "Lucas Oil Stadium", lat: 39.7601, lon: -86.1639, roof: "retractable" },
  JAX: { team: "JAX", name: "EverBank Stadium", lat: 30.3239, lon: -81.6373, roof: "open" },
  KC: { team: "KC", name: "GEHA Field at Arrowhead Stadium", lat: 39.0489, lon: -94.4839, roof: "open" },
  LV: { team: "LV", name: "Allegiant Stadium", lat: 36.0909, lon: -115.1833, roof: "dome" },
  // SoFi has a fixed translucent canopy over the field — plays like a dome.
  LAC: { team: "LAC", name: "SoFi Stadium", lat: 33.9535, lon: -118.3392, roof: "dome" },
  LAR: { team: "LAR", name: "SoFi Stadium", lat: 33.9535, lon: -118.3392, roof: "dome" },
  MIA: { team: "MIA", name: "Hard Rock Stadium", lat: 25.9580, lon: -80.2389, roof: "open" },
  MIN: { team: "MIN", name: "U.S. Bank Stadium", lat: 44.9737, lon: -93.2577, roof: "dome" },
  NE: { team: "NE", name: "Gillette Stadium", lat: 42.0909, lon: -71.2643, roof: "open" },
  NO: { team: "NO", name: "Caesars Superdome", lat: 29.9511, lon: -90.0812, roof: "dome" },
  NYG: { team: "NYG", name: "MetLife Stadium", lat: 40.8135, lon: -74.0745, roof: "open" },
  NYJ: { team: "NYJ", name: "MetLife Stadium", lat: 40.8135, lon: -74.0745, roof: "open" },
  PHI: { team: "PHI", name: "Lincoln Financial Field", lat: 39.9008, lon: -75.1675, roof: "open" },
  PIT: { team: "PIT", name: "Acrisure Stadium", lat: 40.4468, lon: -80.0158, roof: "open" },
  SF: { team: "SF", name: "Levi's Stadium", lat: 37.4030, lon: -121.9700, roof: "open" },
  SEA: { team: "SEA", name: "Lumen Field", lat: 47.5952, lon: -122.3316, roof: "open" },
  TB: { team: "TB", name: "Raymond James Stadium", lat: 27.9759, lon: -82.5033, roof: "open" },
  TEN: { team: "TEN", name: "Nissan Stadium", lat: 36.1665, lon: -86.7713, roof: "open" },
  WAS: { team: "WAS", name: "Northwest Stadium", lat: 38.9076, lon: -76.8645, roof: "open" },
};

export function getStadium(homeTeam: string | null | undefined): Stadium | null {
  const key = normalizeNFLTeam(homeTeam);
  return NFL_STADIUMS[key] ?? null;
}

/** Retractable roofs are treated as closed: their state isn't known pre-game. */
export function isIndoor(roof: RoofType): boolean {
  return roof !== "open";
}

export interface GameWeather {
  /** Sustained wind (mph) averaged over the game window. */
  windMph: number;
  /** Max probability of precipitation (0–100) over the game window. */
  precipProb: number;
  precipType: "rain" | "snow" | null;
  shortForecast: string;
  temperatureF: number | null;
  roof: RoofType;
  stadium: string;
  /** True when roof is dome/retractable — no weather adjustment applied. */
  indoor: boolean;
}

// ---------------------------------------------------------------------------
// Multipliers
// ---------------------------------------------------------------------------

export type WindBucket = "calm" | "10-15" | "16-25" | "25+";

export function windBucket(windMph: number): WindBucket {
  if (!Number.isFinite(windMph) || windMph < 10) return "calm";
  if (windMph < 15.5) return "10-15";
  if (windMph <= 25) return "16-25";
  return "25+";
}

const WIND_TABLE: Record<string, Record<Exclude<WindBucket, "calm">, number>> = {
  PASS: { "10-15": 0.97, "16-25": 0.93, "25+": 0.82 }, // QB / WR / TE
  RB: { "10-15": 1.0, "16-25": 0.98, "25+": 0.95 },
  K: { "10-15": 1.0, "16-25": 0.93, "25+": 0.86 },
  DST: { "10-15": 1.01, "16-25": 1.03, "25+": 1.06 },
};

const PRECIP_THRESHOLD = 60;

function primaryPosition(position: string): string {
  const pos = String(position || "").split("/")[0].trim().toUpperCase();
  if (pos === "D" || pos === "DEF" || pos === "D/ST") return "DST";
  return pos;
}

/**
 * Full (un-halved) weather multiplier for a DK NFL position. Dome/retractable → 1.0.
 * Clamped to [0.75, 1.10].
 */
export function weatherMultiplier(
  position: string,
  wx: Pick<GameWeather, "windMph" | "precipProb" | "precipType" | "roof"> | null | undefined,
): number {
  if (!wx || isIndoor(wx.roof)) return 1.0;
  const pos = primaryPosition(position);
  let m = 1.0;

  const bucket = windBucket(wx.windMph);
  if (bucket !== "calm") {
    const row = pos === "QB" || pos === "WR" || pos === "TE" ? WIND_TABLE.PASS : WIND_TABLE[pos];
    if (row) m *= row[bucket];
  }

  if (wx.precipProb >= PRECIP_THRESHOLD) {
    if (wx.precipType === "rain") {
      if (pos === "QB" || pos === "WR" || pos === "TE") m *= 0.97;
    } else if (wx.precipType === "snow") {
      if (pos === "QB" || pos === "WR") m *= 0.96;
      else if (pos === "RB" || pos === "TE") m *= 1.02;
    }
  }

  return Math.max(0.75, Math.min(1.1, m));
}

/** Halve an effect (books already move lines/props for weather). */
export function halveEffect(multiplier: number): number {
  return 1 + (multiplier - 1) / 2;
}

export function weatherNote(wx: GameWeather | null | undefined): string | null {
  if (!wx) return null;
  if (wx.indoor) return wx.roof === "dome" ? "Dome" : "Retractable roof";
  const parts: string[] = [];
  if (wx.windMph >= 10) parts.push(`Wind ${Math.round(wx.windMph)} mph`);
  if (wx.precipProb >= PRECIP_THRESHOLD && wx.precipType) {
    parts.push(`${wx.precipType === "snow" ? "Snow" : "Rain"} ${Math.round(wx.precipProb)}%`);
  }
  return parts.length ? parts.join(", ") : null;
}

// ---------------------------------------------------------------------------
// NWS fetch (cached, never throws)
// ---------------------------------------------------------------------------

const NWS_BASE = "https://api.weather.gov";
const NWS_HEADERS = {
  "User-Agent": "EliteLineup AI (support@elitelineup.com)",
  Accept: "application/geo+json",
};
const FETCH_TIMEOUT_MS = 8_000;
const FORECAST_TTL_MS = 60 * 60 * 1000;
const POINTS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface HourlyPeriod {
  startTime: string;
  endTime: string;
  temperature?: number;
  windSpeed?: string;
  probabilityOfPrecipitation?: { value: number | null } | null;
  shortForecast?: string;
}

const pointsCache = new Map<string, { url: string; expires: number }>();
const forecastCache = new Map<string, { periods: HourlyPeriod[]; expires: number }>();
const inflight = new Map<string, Promise<HourlyPeriod[] | null>>();

async function fetchJson(url: string): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: NWS_HEADERS, signal: ctrl.signal });
    if (!res.ok) {
      console.warn(`[Weather] NWS ${res.status} for ${url}`);
      return null;
    }
    return await res.json();
  } catch (err: any) {
    console.warn(`[Weather] NWS fetch failed (${url}): ${err?.message ?? err}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse "10 mph" / "10 to 15 mph" → upper value (15). */
export function parseWindSpeed(raw: string | null | undefined): number {
  const nums = String(raw ?? "").match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return 0;
  return Math.max(...nums.map(Number));
}

async function getHourlyPeriods(stadium: Stadium): Promise<HourlyPeriod[] | null> {
  const key = `${stadium.lat.toFixed(4)},${stadium.lon.toFixed(4)}`;
  const cached = forecastCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.periods;
  const pending = inflight.get(key);
  if (pending) return pending;

  const job = (async () => {
    let forecastUrl = pointsCache.get(key);
    if (!forecastUrl || forecastUrl.expires <= Date.now()) {
      const pts = await fetchJson(`${NWS_BASE}/points/${key}`);
      const url = pts?.properties?.forecastHourly;
      if (typeof url !== "string" || !url) return null;
      forecastUrl = { url, expires: Date.now() + POINTS_TTL_MS };
      pointsCache.set(key, forecastUrl);
    }
    const fc = await fetchJson(forecastUrl.url);
    const periods: HourlyPeriod[] | undefined = fc?.properties?.periods;
    if (!Array.isArray(periods) || periods.length === 0) return null;
    forecastCache.set(key, { periods, expires: Date.now() + FORECAST_TTL_MS });
    return periods;
  })().catch(() => null).finally(() => inflight.delete(key));

  inflight.set(key, job);
  return job;
}

/** Summarise the hourly periods overlapping [kickoff, kickoff+3h]. Exported for tests. */
export function summarizeGameWindow(periods: HourlyPeriod[], kickoff: Date): Omit<GameWeather, "roof" | "stadium" | "indoor"> | null {
  const start = kickoff.getTime();
  const end = start + 3 * 60 * 60 * 1000;
  const inWindow = periods.filter(p => {
    const s = Date.parse(p.startTime);
    const e = Date.parse(p.endTime);
    return Number.isFinite(s) && Number.isFinite(e) && e > start && s < end;
  });
  if (inWindow.length === 0) return null;
  const winds = inWindow.map(p => parseWindSpeed(p.windSpeed));
  const windMph = winds.reduce((a, b) => a + b, 0) / winds.length;
  const precipProb = Math.max(0, ...inWindow.map(p => Number(p.probabilityOfPrecipitation?.value ?? 0) || 0));
  const kickPeriod = inWindow[0];
  const text = inWindow.map(p => p.shortForecast ?? "").join(" | ");
  let precipType: "rain" | "snow" | null = null;
  if (/snow|flurr|sleet|wintry|blizzard/i.test(text)) precipType = "snow";
  else if (/rain|shower|storm|drizzle/i.test(text)) precipType = "rain";
  return {
    windMph: Math.round(windMph * 10) / 10,
    precipProb,
    precipType,
    shortForecast: kickPeriod.shortForecast ?? "",
    temperatureF: typeof kickPeriod.temperature === "number" ? kickPeriod.temperature : null,
  };
}

/**
 * Forecast for a game played at `homeTeam`'s stadium. Indoor stadiums return a
 * neutral record without any network call. Returns null when the stadium is
 * unknown, the kickoff is outside the NWS hourly horizon, or the API fails.
 */
export async function getGameWeather(homeTeam: string, kickoff: Date | string | null | undefined): Promise<GameWeather | null> {
  try {
    const stadium = getStadium(homeTeam);
    if (!stadium) return null;
    if (isIndoor(stadium.roof)) {
      return {
        windMph: 0, precipProb: 0, precipType: null, shortForecast: "Indoor",
        temperatureF: null, roof: stadium.roof, stadium: stadium.name, indoor: true,
      };
    }
    const ko = kickoff instanceof Date ? kickoff : kickoff ? new Date(kickoff) : null;
    if (!ko || Number.isNaN(ko.getTime())) return null;
    // Games already finished or > ~6.5 days away are outside the hourly feed.
    if (ko.getTime() < Date.now() - 4 * 60 * 60 * 1000) return null;
    const periods = await getHourlyPeriods(stadium);
    if (!periods) return null;
    const summary = summarizeGameWindow(periods, ko);
    if (!summary) return null;
    return { ...summary, roof: stadium.roof, stadium: stadium.name, indoor: false };
  } catch (err) {
    console.warn("[Weather] getGameWeather failed:", err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Slate helpers
// ---------------------------------------------------------------------------

export interface SlateGame {
  key: string;
  away: string;
  home: string;
  kickoff: Date | null;
}

/** Canonical AWAY/HOME abbreviations from a DK gameInfo string (tolerates trailing dates). */
export function gameTeams(gameInfo: string | null | undefined): { away: string; home: string } | null {
  const parsed = parseGameInfo(gameInfo);
  if (!parsed.away || !parsed.home) return null;
  const away = normalizeNFLTeam(parsed.away.split(/\s+/).pop());
  const home = normalizeNFLTeam(parsed.home.split(/\s+/)[0]);
  return away && home ? { away, home } : null;
}

/** Unique NFL games in a player pool, keyed AWAY@HOME (canonical abbreviations). */
export function extractSlateGames(
  pool: Array<{ team: string; opponent?: string | null; gameInfo?: string | null }>,
  fallbackStart?: Date | string | null,
): Map<string, SlateGame> {
  const games = new Map<string, SlateGame>();
  const fallback = fallbackStart ? new Date(fallbackStart) : null;
  for (const p of pool) {
    const teams = gameTeams(p.gameInfo);
    if (!teams) continue;
    const { away, home } = teams;
    const key = `${away}@${home}`;
    if (games.has(key)) continue;
    const marker = getDraftKingsStartMarker(p.gameInfo);
    let kickoff: Date | null = marker ? new Date(marker) : null;
    if (!kickoff || Number.isNaN(kickoff.getTime())) kickoff = fallback && !Number.isNaN(fallback.getTime()) ? fallback : null;
    games.set(key, { key, away, home, kickoff });
  }
  return games;
}

export interface WeatherApplyOptions {
  slateStart?: Date | string | null;
  /** The downstream path scales by Vegas implied totals (sim paths). */
  usesVegas?: boolean;
  /** Players with a user-set projection are left untouched. */
  isUserAdjusted?: (playerId: number) => boolean;
}

/**
 * Applies weather multipliers to an NFL pool. Players whose projection already
 * includes a sportsbook signal (market/prop blend, or Vegas-implied totals in
 * the sim path) receive half of the effect. Never throws.
 */
export async function applyNflWeather<T extends { team: string; position: string; projectedPoints: any; gameInfo?: string | null; opponent?: string | null }>(
  pool: T[],
  opts: WeatherApplyOptions = {},
): Promise<T[]> {
  try {
    if (process.env.NFL_WEATHER_DISABLED === "1" || pool.length === 0) return pool;
    const games = extractSlateGames(pool, opts.slateStart);
    if (games.size === 0) return pool;
    // Bound request-path latency: cached forecasts return immediately; cold
    // fetches that miss the deadline keep running and warm the cache for the
    // next request, while this request proceeds without them.
    const deadlineMs = Number(process.env.NFL_WEATHER_TIMEOUT_MS) || 2500;
    const weatherByGame = new Map<string, GameWeather | null>();
    const all = Promise.all([...games.values()].map(async g => {
      weatherByGame.set(g.key, await getGameWeather(g.home, g.kickoff));
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise<void>(r => { timer = setTimeout(r, deadlineMs); })]);
    if (timer) clearTimeout(timer);

    let adjusted = 0;
    const out = pool.map(p => {
      const pid = (p as any).id;
      if (opts.isUserAdjusted && typeof pid === "number" && opts.isUserAdjusted(pid)) return p;
      const teams = gameTeams(p.gameInfo);
      if (!teams) return p;
      const key = `${teams.away}@${teams.home}`;
      const wx = weatherByGame.get(key);
      if (!wx) return p;
      const note = weatherNote(wx);
      let m = weatherMultiplier(p.position, wx);
      const anyP = p as any;
      const marketApplied = Number(anyP.marketBlendWeight) > 0 || Number(anyP.propBlendWeight) > 0;
      if (m !== 1 && (marketApplied || opts.usesVegas)) m = halveEffect(m);
      const base = Number(p.projectedPoints);
      if (m === 1 || !Number.isFinite(base) || base <= 0) {
        return note ? ({ ...p, weatherNote: note } as T) : p;
      }
      adjusted++;
      return {
        ...p,
        projectedPoints: (Math.round(base * m * 100) / 100).toString(),
        weatherNote: note,
        weatherMultiplier: Math.round(m * 1000) / 1000,
      } as T;
    });
    if (adjusted > 0) console.log(`[Weather] NFL: adjusted ${adjusted} player projections across ${games.size} games`);
    return out;
  } catch (err) {
    console.warn("[Weather] applyNflWeather failed (non-fatal):", err);
    return pool;
  }
}
