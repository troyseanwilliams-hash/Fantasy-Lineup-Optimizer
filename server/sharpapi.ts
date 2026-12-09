// SharpAPI (https://docs.sharpapi.io) player-prop source.
//
// Used in place of The Odds API when SHARPAPI_KEY is set. The free plan covers
// DraftKings and FanDuel, 12 requests a minute, with data 60 seconds behind,
// and does not bill per market, so it can feed both the Prop Bets page and the
// projection blend at no cost.
//
// Rows come back one per sportsbook × market × side × line. This module turns
// them into the same event/bookmaker/market/outcome shape The Odds API returns,
// so odds-api.ts (rankPropPicks) and odds-props-feed.ts (parseEventOdds) keep
// working unchanged.

const SHARPAPI_BASE = "https://api.sharpapi.io/api/v1";
const FETCH_TIMEOUT_MS = 15_000;
/** Free plan: 12 requests a minute. One request every 5.5 s stays under it. */
const MIN_REQUEST_GAP_MS = 5_500;
const PAGE_LIMIT = 200;
/** Hard stop per league so one refresh can't run for many minutes. */
const MAX_PAGES = 25;
/** Prop Bets page and projection feed share one pull per league. */
const CACHE_TTL_MS = 10 * 60 * 1000;

export const SHARP_LEAGUES: Record<string, string> = { NBA: "nba", NHL: "nhl", NFL: "nfl", MLB: "mlb" };

export function sharpApiKey(): string {
  return (process.env.SHARPAPI_KEY || "").trim();
}

export function sharpApiEnabled(): boolean {
  return sharpApiKey().length > 0;
}

export interface SharpRow {
  sportsbook?: string;
  event_id?: string;
  league?: string;
  home_team?: string;
  away_team?: string;
  market_type?: string;
  selection?: string;
  selection_type?: string;
  odds_american?: number;
  line?: number | null;
  event_start_time?: string;
  is_live?: boolean;
  is_player_prop?: boolean;
  is_alternate_line?: boolean;
  player_name?: string;
  stat_category?: string;
  is_active?: boolean;
}

/** The Odds API–shaped event that the existing parsers read. */
export interface OddsShapedEvent {
  id: string;
  home_team: string;
  away_team: string;
  commence_time: string;
  bookmakers: Array<{
    key: string;
    title: string;
    markets: Array<{ key: string; outcomes: Array<{ name: string; description: string; price: number; point?: number }> }>;
  }>;
}

// SharpAPI's own slugs are only partly documented, so map by market_type first
// and by stat_category second, onto the keys prop-projections.ts understands.
const MARKET_ALIASES: Record<string, string> = {
  player_points: "player_points",
  player_rebounds: "player_rebounds",
  player_assists: "player_assists",
  player_threes: "player_threes",
  player_threes_made: "player_threes",
  player_three_pointers_made: "player_threes",
  player_3pt_made: "player_threes",
  player_blocks: "player_blocks",
  player_steals: "player_steals",
  player_turnovers: "player_turnovers",
  player_points_rebounds_assists: "player_points_rebounds_assists",
  player_pra: "player_points_rebounds_assists",
  player_points_rebounds: "player_points_rebounds",
  player_points_assists: "player_points_assists",
  player_rebounds_assists: "player_rebounds_assists",
  player_shots_on_goal: "player_shots_on_goal",
  player_sog: "player_shots_on_goal",
  player_blocked_shots: "player_blocked_shots",
  player_saves: "player_total_saves",
  player_total_saves: "player_total_saves",
  player_goalie_saves: "player_total_saves",
  player_goals: "player_goal_scorer_anytime",
  anytime_goal_scorer: "player_goal_scorer_anytime",
  player_goal_scorer_anytime: "player_goal_scorer_anytime",
  player_pass_yds: "player_pass_yds",
  player_passing_yards: "player_pass_yds",
  player_pass_tds: "player_pass_tds",
  player_passing_touchdowns: "player_pass_tds",
  player_rush_yds: "player_rush_yds",
  player_rushing_yards: "player_rush_yds",
  player_receptions: "player_receptions",
  player_reception_yds: "player_reception_yds",
  player_receiving_yards: "player_reception_yds",
  anytime_touchdown_scorer: "player_anytime_td",
  player_anytime_td: "player_anytime_td",
  player_strikeouts: "pitcher_strikeouts",
  pitcher_strikeouts: "pitcher_strikeouts",
  player_hits: "batter_hits",
  player_total_bases: "batter_total_bases",
  player_home_runs: "batter_home_runs",
};

const STAT_ALIASES: Record<string, string> = {
  points: "player_points",
  rebounds: "player_rebounds",
  assists: "player_assists",
  threes: "player_threes",
  three_pointers_made: "player_threes",
  threes_made: "player_threes",
  blocks: "player_blocks",
  steals: "player_steals",
  turnovers: "player_turnovers",
  shots_on_goal: "player_shots_on_goal",
  blocked_shots: "player_blocked_shots",
  saves: "player_total_saves",
  passing_yards: "player_pass_yds",
  passing_touchdowns: "player_pass_tds",
  rushing_yards: "player_rush_yds",
  receptions: "player_receptions",
  receiving_yards: "player_reception_yds",
};

const unknownMarketsLogged = new Set<string>();

/** Maps a SharpAPI row to an Odds API market key, or null when it isn't a player stat we use. */
export function mapSharpMarket(row: Pick<SharpRow, "market_type" | "stat_category" | "league">): string | null {
  // SharpAPI joins combo stats with "_+_" (player_points_+_rebounds_+_assists).
  const mt = String(row.market_type || "").toLowerCase().replace(/_\+_/g, "_").replace(/\s+/g, "_");
  if (MARKET_ALIASES[mt]) return MARKET_ALIASES[mt];
  const stat = String(row.stat_category || "").toLowerCase().replace(/[\s-]+/g, "_");
  if (STAT_ALIASES[stat]) {
    // NHL "points" is goals + assists; same key name as NBA points, as in The Odds API.
    return STAT_ALIASES[stat];
  }
  if (mt && !unknownMarketsLogged.has(mt)) {
    unknownMarketsLogged.add(mt);
    console.log(`[SharpAPI] Unmapped market "${mt}" (stat "${row.stat_category ?? ""}", ${row.league ?? "?"}); add it to MARKET_ALIASES if needed.`);
  }
  return null;
}

/** Group SharpAPI rows into Odds API–shaped events. Pure; exported for tests. */
export function sharpRowsToEvents(rows: SharpRow[]): OddsShapedEvent[] {
  const events = new Map<string, OddsShapedEvent>();
  for (const r of rows) {
    if (!r || r.is_live || r.is_active === false) continue;
    if (!r.event_id || !r.player_name || typeof r.odds_american !== "number") continue;
    const marketKey = mapSharpMarket(r);
    if (!marketKey) continue;
    const side = String(r.selection_type || r.selection || "").toLowerCase();
    const name = side === "over" ? "Over" : side === "under" ? "Under" : side === "yes" ? "Yes" : side === "no" ? "No" : "";
    if (!name) continue;

    let ev = events.get(r.event_id);
    if (!ev) {
      ev = {
        id: r.event_id,
        home_team: r.home_team || "",
        away_team: r.away_team || "",
        commence_time: r.event_start_time || "",
        bookmakers: [],
      };
      events.set(r.event_id, ev);
    }
    const bookKey = String(r.sportsbook || "unknown").toLowerCase();
    let bm = ev.bookmakers.find(b => b.key === bookKey);
    if (!bm) {
      bm = { key: bookKey, title: r.sportsbook || bookKey, markets: [] };
      ev.bookmakers.push(bm);
    }
    let market = bm.markets.find(m => m.key === marketKey);
    if (!market) {
      market = { key: marketKey, outcomes: [] };
      bm.markets.push(market);
    }
    const outcome: { name: string; description: string; price: number; point?: number } = {
      name,
      description: r.player_name,
      price: r.odds_american,
    };
    if (typeof r.line === "number" && Number.isFinite(r.line)) outcome.point = r.line;
    market.outcomes.push(outcome);
  }
  return Array.from(events.values());
}

let lastRequestAt = 0;
let lastStatus: { at: string; league: string; rows: number; pages: number; error?: string; rateLimitRemaining?: string | null } | null = null;

async function paced(): Promise<void> {
  const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastRequestAt = Date.now();
}

async function getPage(params: URLSearchParams): Promise<{ data: SharpRow[]; next: { cursor?: string; offset?: number } | null; rateLeft: string | null } | { error: string; rateLimitedForMs?: number }> {
  await paced();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${SHARPAPI_BASE}/odds?${params.toString()}`, {
      headers: { "X-API-Key": sharpApiKey() },
      signal: ctrl.signal,
    });
    const rateLeft = res.headers.get("x-ratelimit-remaining");
    if (res.status === 429) {
      const retry = Number(res.headers.get("retry-after"));
      const waitMs = Number.isFinite(retry) && retry >= 0 ? retry * 1000 : 60_000;
      return { error: `rate limited, retry in ${Math.round(waitMs / 1000)}s`, rateLimitedForMs: waitMs };
    }
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const body: any = await res.json();
    const data: SharpRow[] = Array.isArray(body?.data) ? body.data : [];
    const p = body?.pagination ?? {};
    const next = p.has_more
      ? (p.next_cursor ? { cursor: String(p.next_cursor) } : typeof p.next_offset === "number" ? { offset: p.next_offset } : null)
      : null;
    return { data, next, rateLeft };
  } catch (err: any) {
    return { error: err?.name === "AbortError" ? "timeout" : String(err?.message ?? err) };
  } finally {
    clearTimeout(timer);
  }
}

const cache = new Map<string, { at: number; rows: SharpRow[] }>();
const inFlight = new Map<string, Promise<SharpRow[]>>();

/**
 * Main-line player props for one league from DraftKings and FanDuel. Cached for
 * 10 minutes and shared between callers. Never throws; returns [] on failure.
 */
export async function fetchSharpPlayerProps(sport: string): Promise<SharpRow[]> {
  const league = SHARP_LEAGUES[sport.toUpperCase()];
  if (!league || !sharpApiEnabled()) return [];
  const hit = cache.get(league);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.rows;
  const running = inFlight.get(league);
  if (running) return running;

  const job = (async () => {
    const rows: SharpRow[] = [];
    let pages = 0;
    let cursor: string | undefined;
    let offset: number | undefined;
    let error: string | undefined;
    let rateLeft: string | null = null;
    while (pages < MAX_PAGES) {
      // Only league, books and page size go to the server. Tested Dec 2026: adding
      // is_live=false returned no rows and market=props cut 35 rows to 1, so
      // live rows, non-player markets and alternates are filtered here instead.
      const params = new URLSearchParams({
        league,
        sportsbook: "draftkings,fanduel",
        limit: String(PAGE_LIMIT),
      });
      if (cursor) params.set("cursor", cursor);
      else if (offset != null) params.set("offset", String(offset));
      let page = await getPage(params);
      const waitMs = "error" in page ? page.rateLimitedForMs : undefined;
      if (waitMs != null && waitMs <= 65_000) {
        // Another caller (or the dev workspace on the same key) used this minute's requests.
        await new Promise(r => setTimeout(r, waitMs + 500));
        page = await getPage(params);
      }
      pages++;
      if ("error" in page) { error = page.error; break; }
      for (const r of page.data) {
        if (r && r.player_name && !r.is_live && r.is_alternate_line !== true) rows.push(r);
      }
      rateLeft = page.rateLeft;
      if (!page.next) break;
      if (page.next.cursor) { cursor = page.next.cursor; offset = undefined; }
      else if (page.next.offset != null) {
        if (page.next.offset > 500) break; // offset paging stops at 500; cursor is used when offered
        offset = page.next.offset;
      }
    }
    lastStatus = { at: new Date().toISOString(), league, rows: rows.length, pages, error, rateLimitRemaining: rateLeft };
    console.log(`[SharpAPI] ${league}: ${rows.length} rows in ${pages} page(s)${error ? `, stopped: ${error}` : ""}`);
    // Keep a failed pull out of the cache so the next caller retries.
    if (!error || rows.length > 0) cache.set(league, { at: Date.now(), rows });
    return rows;
  })();
  inFlight.set(league, job);
  try {
    return await job;
  } finally {
    inFlight.delete(league);
  }
}

/** Upcoming (not started) events with player props for one sport, in Odds API shape. */
export async function fetchSharpPropEvents(sport: string): Promise<OddsShapedEvent[]> {
  const now = Date.now();
  return sharpRowsToEvents(await fetchSharpPlayerProps(sport)).filter(e => {
    const t = Date.parse(e.commence_time);
    return !Number.isFinite(t) || t > now;
  });
}

export function getSharpApiStatus() {
  return { enabled: sharpApiEnabled(), last: lastStatus };
}

/** Test hook. */
export function __resetSharpApiForTests(): void {
  cache.clear();
  inFlight.clear();
  lastRequestAt = 0;
  lastStatus = null;
  unknownMarketsLogged.clear();
}
