/**
 * vegas-client.ts
 *
 * Pulls game totals and team implied totals from The Odds API
 * (api.the-odds-api.com) with an ESPN scoreboard fallback.
 *
 * Quota strategy (The Odds API bills 1 credit per market per region, so
 * totals+h2h+spreads = 3 credits per fetch):
 *   - Cache keyed by {sport}:{YYYY-MM-DD-ET}, refreshed every 30 minutes so line
 *     moves (injury news, weather-driven total moves) are picked up.
 *   - Budget pacing: once x-requests-remaining is known, the refresh interval is
 *     stretched so the remaining credits last until month end assuming every
 *     sport refreshes at that interval (free 500/month tier => roughly the old
 *     once-a-day behaviour; paid tiers => 30 minutes). See oddsApiTtlMs().
 *   - ESPN fallback (free) if quota exhausted or the request fails.
 *
 * VegasContext flows into simulation-engine.ts where it:
 *   1. Widens game-level variance for high-total games
 *   2. Shifts team-level baselines for teams with above/below average implied totals
 */

import { parseGameInfo } from "@shared/game-info";
import { nflGameKey, normalizeNFLTeam } from "./nfl-team";

const ODDS_API_KEY = process.env.ODDS_API_KEY || "";
const ODDS_BASE    = "https://api.the-odds-api.com/v4/sports";

const ODDS_SPORT_KEYS: Record<string, string> = {
  NBA:  "basketball_nba",
  NFL:  "americanfootball_nfl",
  MLB:  "baseball_mlb",
  NHL:  "icehockey_nhl",
};

const ESPN_SCOREBOARD: Record<string, string> = {
  NBA:  "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard",
  NFL:  "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard",
  MLB:  "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard",
  NHL:  "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard",
};

const TEAM_NAME_TO_ABBR: Record<string, string> = {
  "Atlanta Hawks":"ATL","Boston Celtics":"BOS","Brooklyn Nets":"BKN",
  "Charlotte Hornets":"CHA","Chicago Bulls":"CHI","Cleveland Cavaliers":"CLE",
  "Dallas Mavericks":"DAL","Denver Nuggets":"DEN","Detroit Pistons":"DET",
  "Golden State Warriors":"GSW","Houston Rockets":"HOU","Indiana Pacers":"IND",
  "Los Angeles Clippers":"LAC","Los Angeles Lakers":"LAL","Memphis Grizzlies":"MEM",
  "Miami Heat":"MIA","Milwaukee Bucks":"MIL","Minnesota Timberwolves":"MIN",
  "New Orleans Pelicans":"NOP","New York Knicks":"NYK","Oklahoma City Thunder":"OKC",
  "Orlando Magic":"ORL","Philadelphia 76ers":"PHI","Philadelphia Sixers":"PHI",
  "Phoenix Suns":"PHX","Portland Trail Blazers":"POR","Sacramento Kings":"SAC",
  "San Antonio Spurs":"SAS","Toronto Raptors":"TOR","Utah Jazz":"UTA",
  "Washington Wizards":"WAS",
  "Arizona Cardinals":"ARI","Atlanta Falcons":"ATL","Baltimore Ravens":"BAL",
  "Buffalo Bills":"BUF","Carolina Panthers":"CAR","Chicago Bears":"CHI",
  "Cincinnati Bengals":"CIN","Cleveland Browns":"CLE","Dallas Cowboys":"DAL",
  "Denver Broncos":"DEN","Detroit Lions":"DET","Green Bay Packers":"GB",
  "Houston Texans":"HOU","Indianapolis Colts":"IND","Jacksonville Jaguars":"JAX",
  "Kansas City Chiefs":"KC","Las Vegas Raiders":"LV","Los Angeles Chargers":"LAC",
  "Los Angeles Rams":"LAR","Miami Dolphins":"MIA","Minnesota Vikings":"MIN",
  "New England Patriots":"NE","New Orleans Saints":"NO","New York Giants":"NYG",
  "New York Jets":"NYJ","Philadelphia Eagles":"PHI","Pittsburgh Steelers":"PIT",
  "San Francisco 49ers":"SF","Seattle Seahawks":"SEA","Tampa Bay Buccaneers":"TB",
  "Tennessee Titans":"TEN","Washington Commanders":"WAS","Washington Football Team":"WAS",
  "Arizona Diamondbacks":"ARI","Atlanta Braves":"ATL","Baltimore Orioles":"BAL",
  "Boston Red Sox":"BOS","Chicago Cubs":"CHC","Chicago White Sox":"CWS",
  "Cincinnati Reds":"CIN","Cleveland Guardians":"CLE","Colorado Rockies":"COL",
  "Detroit Tigers":"DET","Houston Astros":"HOU","Kansas City Royals":"KC",
  "Los Angeles Angels":"LAA","Los Angeles Dodgers":"LAD","Miami Marlins":"MIA",
  "Milwaukee Brewers":"MIL","Minnesota Twins":"MIN","New York Mets":"NYM",
  "New York Yankees":"NYY","Oakland Athletics":"OAK","Athletics":"OAK",
  "Philadelphia Phillies":"PHI","Pittsburgh Pirates":"PIT","San Diego Padres":"SD",
  "San Francisco Giants":"SF","Seattle Mariners":"SEA","St. Louis Cardinals":"STL",
  "Tampa Bay Rays":"TB","Texas Rangers":"TEX","Toronto Blue Jays":"TOR",
  "Washington Nationals":"WAS",
  "Anaheim Ducks":"ANA","Arizona Coyotes":"ARI","Boston Bruins":"BOS",
  "Buffalo Sabres":"BUF","Calgary Flames":"CGY","Carolina Hurricanes":"CAR",
  "Chicago Blackhawks":"CHI","Colorado Avalanche":"COL","Columbus Blue Jackets":"CBJ",
  "Dallas Stars":"DAL","Detroit Red Wings":"DET","Edmonton Oilers":"EDM",
  "Florida Panthers":"FLA","Los Angeles Kings":"LAK","Minnesota Wild":"MIN",
  "Montreal Canadiens":"MTL","Nashville Predators":"NSH","New Jersey Devils":"NJD",
  "New York Islanders":"NYI","New York Rangers":"NYR","Ottawa Senators":"OTT",
  "Philadelphia Flyers":"PHI","Pittsburgh Penguins":"PIT","San Jose Sharks":"SJS",
  "Seattle Kraken":"SEA","St. Louis Blues":"STL","Tampa Bay Lightning":"TBL",
  "Toronto Maple Leafs":"TOR","Utah Hockey Club":"UTA","Vancouver Canucks":"VAN",
  "Vegas Golden Knights":"VGK","Washington Capitals":"WSH","Winnipeg Jets":"WPG",
};

function teamNameToAbbr(fullName: string): string | null {
  return TEAM_NAME_TO_ABBR[fullName] ?? TEAM_NAME_TO_ABBR[fullName.trim()] ?? null;
}

export interface VegasGameOdds {
  gameKey:     string;
  homeTeam:    string;
  awayTeam:    string;
  total:       number;
  homeImplied: number;
  awayImplied: number;
  source:      "odds_api" | "espn" | "fallback";
  provider:    string;
  eventTime:   string;
  fetchedAt:   string;
  updatedAt:   string | null;
  favoriteTeam: string | null;
  spread:      number | null;
}

export interface VegasContext {
  games:           Map<string, VegasGameOdds>;
  teamImplied:     Map<string, number>;
  slateAvgTotal:   number;
  slateAvgImplied: number;
  sport:           string;
  source:          "odds_api" | "espn" | "none";
  provider:        string | null;
  fetchedAt:       string | null;
}

const _cache = new Map<string, { data: VegasGameOdds[]; expires: number }>();

function etDateStr(): string {
  const now = new Date();
  const et  = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  return et.toISOString().split("T")[0];
}

function cacheKey(sport: string): string {
  return `${sport.toUpperCase()}:${etDateStr()}`;
}

function americanToProb(price: number): number {
  if (price > 0) return 100 / (price + 100);
  return Math.abs(price) / (Math.abs(price) + 100);
}

/**
 * Typical standard deviation of the final scoring margin per sport. Used only to
 * turn a no-vig moneyline win probability into an approximate spread when no
 * usable spread market exists: margin ≈ σ · Φ⁻¹(p_home). (NBA −300 ≈ 7.4 pts,
 * NHL −200 ≈ 0.9 goals, MLB −200 ≈ 1.3 runs — in line with market spreads.)
 */
const MARGIN_SD: Record<string, number> = { NBA: 12, NFL: 13.5, MLB: 3.6, NHL: 2.4 };
/**
 * MLB run line / NHL puck line are (almost always) fixed at ±1.5 and price the
 * juice, not the expected margin — so for these sports the moneyline approximation
 * is used even when a "spreads" market is present.
 */
const FIXED_LINE_SPORTS = new Set(["MLB", "NHL"]);

/** Inverse standard normal CDF (Acklam's rational approximation, |err| < 1.2e-9). */
function inverseNormalCdf(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  const q0 = Math.min(Math.max(p, 1e-9), 1 - 1e-9);
  if (q0 < pl) {
    const q = Math.sqrt(-2 * Math.log(q0));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (q0 > 1 - pl) return -inverseNormalCdf(1 - q0);
  const q = q0 - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * Team implied totals from the game total and the expected margin:
 *   favorite = total/2 + |spread|/2, underdog = total/2 − |spread|/2.
 * (The previous version computed total × moneyline win probability, which turned
 * a −300 favourite in a 220 game into 165/55 instead of ~114/106.)
 *
 * Margin source, in order:
 *   1. the spread market (`homeSpread`, negative when home is favoured) — NBA/NFL;
 *   2. moneyline → margin approximation σ·Φ⁻¹(p) (always for MLB/NHL, see above);
 *   3. total/2 each when neither is available.
 */
export function impliedTeamTotals(
  sport: string,
  total: number,
  homeSpread: number | null,
  homePrice: number | null,
  awayPrice: number | null,
): { homeImplied: number; awayImplied: number; homeMargin: number | null; method: "spread" | "moneyline" | "even" } {
  const s = sport.toUpperCase();
  let homeMargin: number | null = null;
  let method: "spread" | "moneyline" | "even" = "even";
  if (!FIXED_LINE_SPORTS.has(s) && homeSpread !== null && Number.isFinite(homeSpread)) {
    homeMargin = -homeSpread;
    method = "spread";
  } else if (homePrice && awayPrice && Number.isFinite(homePrice) && Number.isFinite(awayPrice)) {
    const hp = americanToProb(homePrice);
    const ap = americanToProb(awayPrice);
    const pHome = hp / (hp + ap); // remove vig
    homeMargin = (MARGIN_SD[s] ?? total * 0.06) * inverseNormalCdf(pHome);
    method = "moneyline";
  }
  if (homeMargin === null) return { homeImplied: total / 2, awayImplied: total / 2, homeMargin: null, method };
  // Guard against absurd inputs producing a negative underdog total.
  const m = Math.max(-total * 0.8, Math.min(total * 0.8, homeMargin));
  const homeImplied = Math.round(((total + m) / 2) * 10) / 10;
  return { homeImplied, awayImplied: Math.round((total - homeImplied) * 10) / 10, homeMargin: m, method };
}

// ── Odds API budget pacing ──────────────────────────────────────────────────
const VEGAS_TTL_MS = 30 * 60 * 1000;
const ODDS_CREDITS_PER_FETCH = 3; // totals + h2h + spreads, one region
let _oddsRemaining: number | null = null;

/**
 * Refresh interval for an Odds API result: 30 minutes, stretched when the
 * remaining monthly credits can't sustain that rate for every sport until the
 * end of the calendar month (approximation of the provider's billing cycle).
 * The ET-date cache key still forces at least one refresh per day.
 */
export function oddsApiTtlMs(remaining: number | null = _oddsRemaining, now = new Date()): number {
  if (remaining === null || !Number.isFinite(remaining)) return VEGAS_TTL_MS;
  if (remaining <= 0) return 24 * 60 * 60 * 1000;
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const msLeft = Math.max(0, monthEnd.getTime() - now.getTime());
  const sports = Object.keys(ODDS_SPORT_KEYS).length;
  const paced = (msLeft * ODDS_CREDITS_PER_FETCH * sports) / remaining;
  return Math.max(VEGAS_TTL_MS, paced);
}

async function fetchOddsAPI(sport: string): Promise<VegasGameOdds[] | null> {
  if (!ODDS_API_KEY) return null;
  const sportKey = ODDS_SPORT_KEYS[sport.toUpperCase()];
  if (!sportKey) return null;

  const url = `${ODDS_BASE}/${sportKey}/odds/?apiKey=${ODDS_API_KEY}&regions=us&markets=totals,h2h,spreads&oddsFormat=american`;

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch(url, {
      headers: { "Accept": "application/json" },
      signal: ctrl.signal,
    });

    const remaining = res.headers.get("x-requests-remaining");
    const used      = res.headers.get("x-requests-used");
    if (remaining) {
      console.log(`[VegasClient] Odds API quota: ${used} used, ${remaining} remaining`);
      const parsedRemaining = Number(remaining);
      if (Number.isFinite(parsedRemaining)) _oddsRemaining = parsedRemaining;
    }

    if (res.status === 429) {
      console.warn("[VegasClient] Odds API quota exhausted — using ESPN fallback");
      return null;
    }
    if (!res.ok) {
      console.warn(`[VegasClient] Odds API HTTP ${res.status}`);
      return null;
    }

    const games: any[] = await res.json();
    const result: VegasGameOdds[] = [];
    const fetchedAt = new Date().toISOString();

    for (const g of games) {
      const homeAbbr = teamNameToAbbr(g.home_team);
      const awayAbbr = teamNameToAbbr(g.away_team);
      if (!homeAbbr || !awayAbbr) continue;

      const bm = g.bookmakers?.find((b: any) => b.key === "draftkings")
              ?? g.bookmakers?.[0];
      if (!bm) continue;

      const totalsMarket  = bm.markets?.find((m: any) => m.key === "totals");
      const h2hMarket     = bm.markets?.find((m: any) => m.key === "h2h");
      const spreadsMarket = bm.markets?.find((m: any) => m.key === "spreads");

      const total = totalsMarket?.outcomes?.find((o: any) => o.name === "Over")?.point;
      if (!total) continue;

      const homeML = h2hMarket?.outcomes?.find((o: any) => o.name === g.home_team)?.price ?? null;
      const awayML = h2hMarket?.outcomes?.find((o: any) => o.name === g.away_team)?.price ?? null;
      const rawHomeSpread = spreadsMarket?.outcomes?.find((o: any) => o.name === g.home_team)?.point;
      const homeSpread = Number.isFinite(Number(rawHomeSpread)) && rawHomeSpread !== null && rawHomeSpread !== undefined
        ? Number(rawHomeSpread) : null;
      const mlFavorite = homeML !== null && awayML !== null && Number.isFinite(Number(homeML)) && Number.isFinite(Number(awayML))
        ? Number(homeML) < Number(awayML) ? homeAbbr : Number(awayML) < Number(homeML) ? awayAbbr : null
        : null;
      const favoriteTeam = mlFavorite
        ?? (homeSpread !== null && homeSpread !== 0 ? (homeSpread < 0 ? homeAbbr : awayAbbr) : null);

      const { homeImplied, awayImplied, method } = impliedTeamTotals(sport, total, homeSpread, homeML, awayML);
      // `spread` reports the market spread only when it was used as the margin.
      const spread = method === "spread" && homeSpread !== null ? Math.abs(homeSpread) : null;
      const gameKey = [homeAbbr, awayAbbr].sort().join("-");

      result.push({
        gameKey, homeTeam: homeAbbr, awayTeam: awayAbbr, total, homeImplied, awayImplied,
        source: "odds_api", provider: bm.title || bm.key || "The Odds API",
        eventTime: new Date(g.commence_time).toISOString(), fetchedAt,
        updatedAt: bm.last_update && Number.isFinite(Date.parse(bm.last_update)) ? new Date(bm.last_update).toISOString() : null,
        favoriteTeam, spread,
      });
    }

    console.log(`[VegasClient] Odds API: ${result.length} games for ${sport}`);
    return result;
  } catch (err: any) {
    console.warn(`[VegasClient] Odds API fetch failed: ${err.message}`);
    return null;
  } finally {
    clearTimeout(t);
  }
}

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseESPNOdds(json: any, sport: string, fetchedAt = new Date().toISOString()): VegasGameOdds[] {
  const result: VegasGameOdds[] = [];
  const fetchedMs = Date.parse(fetchedAt);
  for (const event of (json?.events || [])) {
    const comp = event.competitions?.[0];
    const state = event.status?.type?.state ?? comp?.status?.type?.state;
    const eventMs = Date.parse(event.date ?? comp?.date ?? "");
    if (!comp || state !== "pre" || !Number.isFinite(eventMs) || eventMs <= fetchedMs) continue;

    const homeComp = comp.competitors?.find((c: any) => c.homeAway === "home");
    const awayComp = comp.competitors?.find((c: any) => c.homeAway === "away");
    const normalize = sport.toUpperCase() === "NFL" ? normalizeNFLTeam : (value: string) => String(value || "").trim().toUpperCase();
    const homeAbbr = normalize(homeComp?.team?.abbreviation);
    const awayAbbr = normalize(awayComp?.team?.abbreviation);
    if (!homeAbbr || !awayAbbr) continue;

    for (const odds of (comp.odds || [])) {
      const total = finiteNumber(odds?.overUnder);
      if (total === null || total <= 0) continue;
      const provider = String(odds.provider?.name || odds.provider?.displayName || odds.provider?.id || "").trim();
      if (!provider) continue;

      const details = String(odds.details || "").trim().toUpperCase();
      const detailMatch = details.match(/^([A-Z]{2,4})\s+([+-]?\d+(?:\.\d+)?)$/);
      const detailTeam = detailMatch ? normalize(detailMatch[1]) : null;
      const detailSpread = detailMatch ? finiteNumber(detailMatch[2]) : null;
      const homeFavorite = odds.homeTeamOdds?.favorite === true;
      const awayFavorite = odds.awayTeamOdds?.favorite === true;
      const favoriteTeam = homeFavorite !== awayFavorite
        ? (homeFavorite ? homeAbbr : awayAbbr)
        : detailTeam === homeAbbr || detailTeam === awayAbbr ? detailTeam : null;
      const spread = detailSpread !== null && favoriteTeam ? Math.abs(detailSpread) : null;
      const homeImplied = spread !== null && favoriteTeam
        ? Math.round(((total + (favoriteTeam === homeAbbr ? spread : -spread)) / 2) * 10) / 10
        : total / 2;
      const awayImplied = Math.round((total - homeImplied) * 10) / 10;
      const updatedRaw = odds.lastUpdated || odds.lastUpdate || odds.updatedAt;
      const updatedAt = updatedRaw && Number.isFinite(Date.parse(updatedRaw)) ? new Date(updatedRaw).toISOString() : null;

      result.push({
        gameKey: sport.toUpperCase() === "NFL" ? nflGameKey(awayAbbr, homeAbbr) : [homeAbbr, awayAbbr].sort().join("-"),
        homeTeam: homeAbbr, awayTeam: awayAbbr, total, homeImplied, awayImplied,
        source: "espn", provider, eventTime: new Date(eventMs).toISOString(),
        fetchedAt: new Date(fetchedMs).toISOString(), updatedAt, favoriteTeam, spread,
      });
      break;
    }
  }
  return result;
}

async function fetchESPNOdds(sport: string): Promise<VegasGameOdds[]> {
  const url = ESPN_SCOREBOARD[sport.toUpperCase()];
  if (!url) return [];

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; EliteLineupBot/1.0)" },
      signal: ctrl.signal,
    });
    if (!res.ok) return [];

    const json: any = await res.json();
    const result = parseESPNOdds(json, sport);

    console.log(`[VegasClient] ESPN fallback: ${result.length} games with odds for ${sport}`);
    return result;
  } catch (err: any) {
    console.warn(`[VegasClient] ESPN odds fetch failed: ${err.message}`);
    return [];
  } finally {
    clearTimeout(t);
  }
}

function extractGameKey(gameInfo: string): { home: string; away: string; key: string } | null {
  const parsed = parseGameInfo(gameInfo);
  if (!parsed.away || !parsed.home) return null;
  const away = normalizeNFLTeam(parsed.away);
  const home = normalizeNFLTeam(parsed.home);
  return { away, home, key: sportSafeGameKey(away, home) };
}

function sportSafeGameKey(away: string, home: string): string {
  return nflGameKey(away, home);
}

export async function buildVegasContext(
  players: Array<{ gameInfo?: string | null; team?: string | null }>,
  sport: string,
): Promise<VegasContext | null> {
  const ck = cacheKey(sport);

  const cached = _cache.get(ck);
  if (cached && Date.now() < cached.expires) {
    const rawSource = cached.data[0]?.source;
    const contextSource: VegasContext["source"] = rawSource === "odds_api" ? "odds_api" : rawSource === "espn" ? "espn" : "none";
    return assembleContext(cached.data, sport, contextSource);
  }

  // With a short TTL, concurrent optimizer requests could each spend Odds API
  // credits at expiry — share one in-flight refresh per cache key.
  let pending = _inflight.get(ck);
  if (!pending) {
    pending = refreshOdds(ck, sport).finally(() => _inflight.delete(ck));
    _inflight.set(ck, pending);
  }
  const fresh = await pending;
  return fresh ? assembleContext(fresh.data, sport, fresh.source) : null;
}

const _inflight = new Map<string, Promise<{ data: VegasGameOdds[]; source: VegasContext["source"] } | null>>();

async function refreshOdds(ck: string, sport: string): Promise<{ data: VegasGameOdds[]; source: VegasContext["source"] } | null> {
  let gameOdds = await fetchOddsAPI(sport);
  let source: VegasContext["source"] = "odds_api";

  if (!gameOdds || gameOdds.length === 0) {
    gameOdds = await fetchESPNOdds(sport);
    source = gameOdds.length > 0 ? "espn" : "none";
  }

  if (gameOdds.length === 0) {
    console.warn(`[VegasClient] No odds data available for ${sport}`);
    return null;
  }

  // 30-minute TTL (was: until midnight ET) so line/total moves are picked up.
  // Odds API results are budget-paced; ESPN is free so it always uses 30 min.
  // The ET-date cache key still rolls over at midnight.
  const ttl = source === "odds_api" ? oddsApiTtlMs() : VEGAS_TTL_MS;
  _cache.set(ck, { data: gameOdds, expires: Date.now() + ttl });

  return { data: gameOdds, source };
}

function assembleContext(
  gameOdds: VegasGameOdds[],
  sport: string,
  source: VegasContext["source"],
): VegasContext {
  const games      = new Map<string, VegasGameOdds>();
  const teamImplied = new Map<string, number>();

  for (const g of gameOdds) {
    games.set(g.gameKey, g);
    teamImplied.set(g.homeTeam, g.homeImplied);
    teamImplied.set(g.awayTeam, g.awayImplied);
  }

  const totals     = gameOdds.map(g => g.total);
  const implieds   = [...teamImplied.values()];
  const slateAvgTotal   = totals.length   > 0 ? totals.reduce((a, b) => a + b, 0)   / totals.length   : 0;
  const slateAvgImplied = implieds.length > 0 ? implieds.reduce((a, b) => a + b, 0) / implieds.length : 0;

  return {
    games, teamImplied, slateAvgTotal, slateAvgImplied, sport, source,
    provider: gameOdds[0]?.provider ?? null,
    fetchedAt: gameOdds.map(game => game.fetchedAt).filter(Boolean).sort().at(-1) ?? null,
  };
}

export function clearVegasCache(): void {
  _cache.clear();
  _inflight.clear();
}
