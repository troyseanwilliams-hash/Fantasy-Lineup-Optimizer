// Wide-coverage player-prop feed for projections (NBA / NHL / NFL).
//
// server/odds-api.ts feeds the Prop Bets page and only samples the first few
// events per sport. Projections need every game on the slate, so this module
// lists all events for a sport and pulls player-prop markets for those
// starting in the next 36 hours, into an in-memory cache.
//
// Budget controls (The Odds API bills each event-odds call by markets × regions):
//   - ODDS_PROPS_MAX_EVENTS_PER_RUN (default 10) events fetched per sport per run
//   - an event is re-fetched at most every ODDS_PROPS_REFRESH_MIN (default 60)
//     minutes, and only every 6h while it is more than 12h from tip/puck/kick
//   - refresh stops when x-requests-remaining drops below ODDS_PROPS_MIN_REMAINING (1000, so the
//     Prop Bets page keeps credits on small plans);
//     it probes again after 1 h or at the start of a new month
//   - scheduled runs are paced: (credits left − floor) ÷ days left in the month
//     per day (set ODDS_PROPS_PACING=0 to turn off)
//   - no-op when ODDS_API_KEY is missing. The /events listing is free.
//
// When SHARPAPI_KEY is set, SharpAPI (server/sharpapi.ts) is used instead: one
// paged pull per sport covers every game, with no credit budget to manage.

import { fetchSharpPropEvents, getSharpApiStatus, sharpApiEnabled } from "./sharpapi";

const ODDS_API_BASE = "https://api.the-odds-api.com/v4";
const FETCH_TIMEOUT_MS = 12_000;

export const PROP_SPORT_KEYS: Record<string, string> = {
  NBA: "basketball_nba",
  NHL: "icehockey_nhl",
  NFL: "americanfootball_nfl",
};

export const PROP_FEED_MARKETS: Record<string, string[]> = {
  NBA: [
    "player_points", "player_rebounds", "player_assists", "player_threes",
    "player_blocks", "player_steals", "player_turnovers",
  ],
  NHL: [
    "player_shots_on_goal", "player_points", "player_blocked_shots",
    "player_total_saves", "player_goal_scorer_anytime", "h2h",
  ],
  NFL: [
    "player_pass_yds", "player_pass_tds", "player_rush_yds",
    "player_receptions", "player_reception_yds", "player_anytime_td",
  ],
};

const BOOK_PRIORITY = ["draftkings", "fanduel"];

export interface MarketQuote {
  /** Over/under line (absent for yes/no markets such as anytime scorer). */
  line?: number;
  overPrice?: number;
  underPrice?: number;
  /** Price on "Yes"/single-sided anytime markets. */
  yesPrice?: number;
  book: string;
}

export interface PlayerPropLines {
  name: string;
  normName: string;
  eventId: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  markets: Record<string, MarketQuote>;
}

export interface EventMeta {
  id: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  /** De-vigged moneyline win probabilities (h2h), when requested. */
  homeWinProb?: number;
  awayWinProb?: number;
  fetchedAt: number;
}

interface SportFeed {
  players: Map<string, PlayerPropLines>;
  events: Map<string, EventMeta>;
  lastRunAt: number;
}

const feeds = new Map<string, SportFeed>();
let lastRemaining: number | null = null;
let lastRemainingAt = 0;
// Daily pacing: spread the credits left this month evenly over the days left.
let paceDay = "";
let paceDayStartRemaining: number | null = null;

function utcDay(t = Date.now()): string { return new Date(t).toISOString().slice(0, 10); }

function recordRemaining(remaining: number): void {
  const today = utcDay();
  if (paceDay !== today || paceDayStartRemaining == null) {
    paceDay = today;
    // The first reading of the day is taken after that request was charged;
    // close enough for pacing purposes.
    paceDayStartRemaining = remaining;
  }
  lastRemaining = remaining;
  lastRemainingAt = Date.now();
}

/** True when the last quota reading is too old to trust (> 1 h, or from a previous month). */
function quotaReadingStale(now = Date.now()): boolean {
  if (!lastRemainingAt) return true;
  if (now - lastRemainingAt > 60 * 60 * 1000) return true;
  return new Date(lastRemainingAt).getUTCMonth() !== new Date(now).getUTCMonth();
}

/** Credits this sport-agnostic feed may still spend today; Infinity when pacing is off or unknown. */
export function dailyCreditsLeft(minRemaining: number, now = Date.now()): number {
  if (process.env.ODDS_PROPS_PACING === "0") return Infinity;
  if (paceDayStartRemaining == null || lastRemaining == null || paceDay !== utcDay(now)) return Infinity;
  const d = new Date(now);
  const daysInMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const daysLeft = Math.max(1, daysInMonth - d.getUTCDate() + 1);
  const budget = Math.max(0, paceDayStartRemaining - minRemaining) / daysLeft;
  return budget - (paceDayStartRemaining - lastRemaining);
}

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Lowercase, strip accents/punctuation and Jr/Sr/II/III/IV/V suffixes. */
export function normalizePlayerName(name: string): string {
  return String(name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.'’`]/g, "")
    .replace(/-/g, " ")
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, " ")
    .replace(/[^a-z\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function americanToProb(price: number | undefined | null): number | null {
  if (price == null || !Number.isFinite(price) || price === 0) return null;
  return price > 0 ? 100 / (price + 100) : -price / (-price + 100);
}

async function fetchOdds(url: string): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const remaining = Number(res.headers.get("x-requests-remaining"));
    if (Number.isFinite(remaining) && res.headers.get("x-requests-remaining") != null) recordRemaining(remaining);
    if (!res.ok) {
      // 422 = market unsupported for this event; harmless.
      if (res.status !== 422) console.warn(`[PropFeed] HTTP ${res.status} (remaining: ${lastRemaining ?? "?"})`);
      return null;
    }
    return await res.json();
  } catch (err: any) {
    console.warn(`[PropFeed] fetch failed: ${err?.message ?? err}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pickBookmaker(bookmakers: any[]): any[] {
  // Priority books first, then any others — we take each market from the
  // first book (in this order) that offers it.
  const sorted = [...bookmakers];
  sorted.sort((a, b) => {
    const ia = BOOK_PRIORITY.indexOf(a.key);
    const ib = BOOK_PRIORITY.indexOf(b.key);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return sorted;
}

/** Parse one /events/{id}/odds payload into player lines + event meta. Exported for tests. */
export function parseEventOdds(data: any): { players: PlayerPropLines[]; meta: EventMeta } | null {
  if (!data || !data.id) return null;
  const meta: EventMeta = {
    id: data.id,
    homeTeam: data.home_team,
    awayTeam: data.away_team,
    commenceTime: data.commence_time,
    fetchedAt: Date.now(),
  };
  const byPlayer = new Map<string, PlayerPropLines>();
  const seenMarket = new Set<string>(); // `${normName}|${market}` already taken from a higher-priority book

  for (const bm of pickBookmaker(Array.isArray(data.bookmakers) ? data.bookmakers : [])) {
    for (const market of bm.markets ?? []) {
      const key: string = market.key;
      if (key === "h2h") {
        if (meta.homeWinProb != null) continue;
        const home = market.outcomes?.find((o: any) => o.name === data.home_team);
        const away = market.outcomes?.find((o: any) => o.name === data.away_team);
        const ph = americanToProb(home?.price);
        const pa = americanToProb(away?.price);
        if (ph != null && pa != null && ph + pa > 0) {
          meta.homeWinProb = ph / (ph + pa);
          meta.awayWinProb = pa / (ph + pa);
        }
        continue;
      }
      const local = new Map<string, MarketQuote>();
      for (const o of market.outcomes ?? []) {
        const playerName: string = o.description || "";
        if (!playerName) continue;
        const norm = normalizePlayerName(playerName);
        if (seenMarket.has(`${norm}|${key}`)) continue;
        const q: MarketQuote = local.get(norm) ?? { book: bm.key };
        const side = String(o.name || "").toLowerCase();
        if (side === "over") { q.overPrice = o.price; if (typeof o.point === "number") q.line = o.point; }
        else if (side === "under") { q.underPrice = o.price; if (typeof o.point === "number" && q.line == null) q.line = o.point; }
        else if (side === "yes") q.yesPrice = o.price;
        else if (side === "no") { /* ignored — we de-vig single-sided */ }
        else if (typeof o.point !== "number") q.yesPrice = o.price; // some anytime markets list the player as the outcome name
        local.set(norm, q);
        if (!byPlayer.has(norm)) {
          byPlayer.set(norm, {
            name: playerName, normName: norm, eventId: data.id,
            homeTeam: data.home_team, awayTeam: data.away_team, commenceTime: data.commence_time,
            markets: {},
          });
        }
      }
      for (const [norm, q] of local) {
        if (q.line == null && q.yesPrice == null) continue;
        byPlayer.get(norm)!.markets[key] = q;
        seenMarket.add(`${norm}|${key}`);
      }
    }
  }
  return { players: [...byPlayer.values()], meta };
}

export interface PropFeedRunResult {
  sport: string;
  eventsListed: number;
  eventsFetched: number;
  players: number;
  remaining: number | null;
  skipped?: string;
}

/**
 * Refresh one sport's prop feed. Never throws. `force` bypasses the per-sport
 * 60-minute gate (still honours per-event TTLs and the quota floor).
 */
/** SharpAPI path: one pull per sport, parsed with the same parser as The Odds API. */
async function refreshSharpPropFeed(S: string, opts: { force?: boolean }, result: PropFeedRunResult): Promise<PropFeedRunResult> {
  const refreshMs = envInt("ODDS_PROPS_REFRESH_MIN", 60) * 60 * 1000;
  const feed = feeds.get(S) ?? { players: new Map(), events: new Map(), lastRunAt: 0 };
  feeds.set(S, feed);
  // Forced pre-lock runs may refresh after 20 minutes; scheduled ones hourly.
  const gate = opts.force ? Math.min(refreshMs, 20 * 60 * 1000) : refreshMs;
  if (Date.now() - feed.lastRunAt < gate) {
    return { ...result, players: feed.players.size, skipped: "refreshed recently" };
  }
  feed.lastRunAt = Date.now();
  const now = Date.now();
  const horizon = now + 36 * 60 * 60 * 1000;
  const events = (await fetchSharpPropEvents(S)).filter(e => {
    const t = Date.parse(e.commence_time);
    return Number.isFinite(t) && t > now && t <= horizon;
  });
  result.eventsListed = events.length;
  for (const ev of events) {
    const parsed = parseEventOdds(ev);
    if (!parsed) continue;
    result.eventsFetched++;
    Array.from(feed.players.entries()).forEach(([k, v]) => { if (v.eventId === parsed.meta.id) feed.players.delete(k); });
    for (const pl of parsed.players) feed.players.set(pl.normName, pl);
    // Keep a moneyline win probability fetched earlier; SharpAPI pulls props only.
    const prev = feed.events.get(parsed.meta.id);
    feed.events.set(parsed.meta.id, prev?.homeWinProb != null
      ? { ...parsed.meta, homeWinProb: prev.homeWinProb, awayWinProb: prev.awayWinProb }
      : parsed.meta);
  }
  Array.from(feed.events.entries()).forEach(([id, ev]) => {
    if (Date.parse(ev.commenceTime) < now - 6 * 60 * 60 * 1000) {
      feed.events.delete(id);
      Array.from(feed.players.entries()).forEach(([k, v]) => { if (v.eventId === id) feed.players.delete(k); });
    }
  });
  result.players = feed.players.size;
  console.log(`[PropFeed] ${S} via SharpAPI: ${result.eventsFetched} events, ${result.players} players cached`);
  return result;
}

export async function refreshPropFeed(sport: string, opts: { force?: boolean } = {}): Promise<PropFeedRunResult> {
  const S = sport.toUpperCase();
  const result: PropFeedRunResult = { sport: S, eventsListed: 0, eventsFetched: 0, players: 0, remaining: lastRemaining };
  try {
    if (sharpApiEnabled() && PROP_SPORT_KEYS[S]) return await refreshSharpPropFeed(S, opts, result);
    const apiKey = process.env.ODDS_API_KEY;
    const sportKey = PROP_SPORT_KEYS[S];
    if (!apiKey) return { ...result, skipped: "no ODDS_API_KEY" };
    if (!sportKey) return { ...result, skipped: "unsupported sport" };

    const refreshMs = envInt("ODDS_PROPS_REFRESH_MIN", 60) * 60 * 1000;
    const maxEvents = envInt("ODDS_PROPS_MAX_EVENTS_PER_RUN", 10);
    const minRemaining = envInt("ODDS_PROPS_MIN_REMAINING", 1000);

    const feed = feeds.get(S) ?? { players: new Map(), events: new Map(), lastRunAt: 0 };
    feeds.set(S, feed);
    if (!opts.force && Date.now() - feed.lastRunAt < refreshMs) {
      return { ...result, players: feed.players.size, skipped: "refreshed recently" };
    }
    // Below the floor: wait until the reading is stale (1 h, or a new month)
    // before probing again. The events list below is free and refreshes it.
    if (lastRemaining != null && lastRemaining < minRemaining && !quotaReadingStale()) {
      return { ...result, skipped: `quota floor (${lastRemaining} < ${minRemaining})` };
    }
    feed.lastRunAt = Date.now();

    const events: any[] = (await fetchOdds(`${ODDS_API_BASE}/sports/${sportKey}/events?apiKey=${apiKey}`)) ?? [];
    result.eventsListed = events.length;
    const now = Date.now();
    const horizon = now + 36 * 60 * 60 * 1000;
    const candidates = events
      .filter(e => {
        const t = Date.parse(e.commence_time);
        return Number.isFinite(t) && t > now && t <= horizon;
      })
      .sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time))
      .filter(e => {
        const prev = feed.events.get(e.id);
        if (!prev) return true;
        const age = now - prev.fetchedAt;
        const farAway = Date.parse(e.commence_time) - now > 12 * 60 * 60 * 1000;
        // Pre-lock forced runs re-pull near events fetched > 20 min ago.
        const nearTtl = opts.force ? Math.min(refreshMs, 20 * 60 * 1000) : refreshMs;
        return age >= (farAway ? Math.max(refreshMs, 6 * 60 * 60 * 1000) : nearTtl);
      })
      .slice(0, maxEvents);

    const markets = PROP_FEED_MARKETS[S].join(",");
    for (const ev of candidates) {
      if (lastRemaining != null && lastRemaining < minRemaining) {
        result.skipped = `quota floor reached (${lastRemaining})`;
        break;
      }
      // Pre-lock forced runs may dip into tomorrow's share; scheduled runs may not.
      if (!opts.force && dailyCreditsLeft(minRemaining) <= 0) {
        result.skipped = "daily credit budget used";
        break;
      }
      const url = `${ODDS_API_BASE}/sports/${sportKey}/events/${ev.id}/odds?apiKey=${apiKey}` +
        `&regions=us&markets=${markets}&bookmakers=${BOOK_PRIORITY.join(",")}&oddsFormat=american`;
      const parsed = parseEventOdds(await fetchOdds(url));
      await new Promise(r => setTimeout(r, 400)); // avoid HTTP 429 (too many requests)
      if (!parsed) continue;
      result.eventsFetched++;
      // Replace this event's players.
      for (const [k, v] of feed.players) if (v.eventId === parsed.meta.id) feed.players.delete(k);
      for (const pl of parsed.players) feed.players.set(pl.normName, pl);
      feed.events.set(parsed.meta.id, parsed.meta);
    }

    // Drop events (and their players) that started > 6h ago.
    for (const [id, ev] of feed.events) {
      if (Date.parse(ev.commenceTime) < now - 6 * 60 * 60 * 1000) {
        feed.events.delete(id);
        for (const [k, v] of feed.players) if (v.eventId === id) feed.players.delete(k);
      }
    }
    result.players = feed.players.size;
    result.remaining = lastRemaining;
    console.log(`[PropFeed] ${S}: ${result.eventsFetched}/${candidates.length} events fetched, ${result.players} players cached, quota remaining ${lastRemaining ?? "?"}`);
    return result;
  } catch (err) {
    console.warn(`[PropFeed] ${S} refresh failed (non-fatal):`, err);
    return { ...result, skipped: "error" };
  }
}

export async function refreshAllPropFeeds(sports: string[] = Object.keys(PROP_SPORT_KEYS), opts: { force?: boolean } = {}): Promise<PropFeedRunResult[]> {
  const out: PropFeedRunResult[] = [];
  for (const s of sports) {
    if (!PROP_SPORT_KEYS[s.toUpperCase()]) continue;
    out.push(await refreshPropFeed(s, opts));
  }
  return out;
}

/** Track which slate locks already triggered a pre-lock refresh. */
const preLockDone = new Set<string>();

/**
 * Cron entry point (every 15 min): hourly refresh per sport, plus a forced
 * refresh once per slate in the 30–60 minute window before the earliest active
 * DK main slate locks. `slates` is the storage.getSlates() result.
 */
export async function runScheduledPropRefresh(
  slates: Array<{ id: number; sport: string; platform?: string | null; isMain?: boolean | null; isActive?: boolean | null; startTime: Date | string }>,
): Promise<PropFeedRunResult[]> {
  if (!process.env.ODDS_API_KEY && !sharpApiEnabled()) return [];
  const out: PropFeedRunResult[] = [];
  const now = Date.now();
  for (const sport of Object.keys(PROP_SPORT_KEYS)) {
    const upcoming = slates
      .filter(s => s.sport?.toUpperCase() === sport && s.isActive !== false && s.isMain !== false && (s.platform ?? "draftkings") === "draftkings")
      .map(s => ({ id: s.id, t: new Date(s.startTime).getTime() }))
      .filter(s => Number.isFinite(s.t) && s.t > now)
      .sort((a, b) => a.t - b.t);
    const next = upcoming[0];
    const minsToLock = next ? (next.t - now) / 60000 : Infinity;
    const preLockKey = next ? `${sport}:${next.id}:${next.t}` : "";
    const force = next != null && minsToLock <= 60 && minsToLock >= 30 && !preLockDone.has(preLockKey);
    if (force) preLockDone.add(preLockKey);
    out.push(await refreshPropFeed(sport, { force }));
  }
  return out;
}

export function getPropFeed(sport: string): { players: Map<string, PlayerPropLines>; events: Map<string, EventMeta> } | null {
  const f = feeds.get(sport.toUpperCase());
  return f ? { players: f.players, events: f.events } : null;
}

export function getPropFeedStatus() {
  return {
    source: sharpApiEnabled() ? "sharpapi" : "the-odds-api",
    sharpApi: getSharpApiStatus(),
    remaining: lastRemaining,
    sports: [...feeds.entries()].map(([sport, f]) => ({
      sport,
      players: f.players.size,
      events: f.events.size,
      lastRunAt: f.lastRunAt ? new Date(f.lastRunAt).toISOString() : null,
    })),
  };
}

/** Test hook: seed the in-memory feed. */
export function __setPropFeedForTests(sport: string, players: PlayerPropLines[], events: EventMeta[] = []): void {
  feeds.set(sport.toUpperCase(), {
    players: new Map(players.map(p => [p.normName, p])),
    events: new Map(events.map(e => [e.id, e])),
    lastRunAt: Date.now(),
  });
}
