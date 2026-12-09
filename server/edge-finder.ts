import type { Express, Request } from "express";
import { fetchSharpPlayerProps, sharpApiEnabled, sharpRowsToEvents } from "./sharpapi";

/**
 * Edge Finder (beta): flags pick'em lines (Underdog, optionally PrizePicks) that look mispriced versus no-vig sportsbook prices.
 * Self-contained so a failure here can never affect the rest of the site.
 * Probabilities are a Poisson approximation and are NOT validated yet; the API labels results as beta.
 * Odds API terms forbid redistributing raw odds as a data product. While in admin test mode the response includes per-book lines
 * for the few flagged edges only (display, not a feed). Before going public, confirm with The Odds API that this display is fine,
 * or strip `books`, `bestOver` and `bestUnder` from the response.
 */

export type EdgeSport = "NBA" | "NHL";
export type EdgeTier = "guest" | "free" | "star" | "pro";

export interface PPLine { id: string; sport: EdgeSport; player: string; team: string; stat: string; line: number; oddsType: string; startTime: string; /** Pick'em app; defaults to PrizePicks. */ site?: string }
export interface BookProp { sport: EdgeSport; player: string; stat: string; point: number; overPrice: number; underPrice: number; startTime: string; book?: string; kind?: "sportsbook" | "dfs" }
export interface BookLine { book: string; point: number; overPrice: number; underPrice: number }
export interface EdgeResult {
  sport: EdgeSport; player: string; team: string; stat: string; ppLine: number;
  bookPoint: number; // median line across books
  side: "Over" | "Under"; winChance: number; startTime: string;
  bookCount: number; bookSpread: number;
  books: BookLine[]; // admin test mode only; see note in registerEdgeFinder
  bestOver?: BookLine; bestUnder?: BookLine; outliers: string[];
  advice: string;
  /** "dfs" = play this line on a pick'em app; "sportsbook" = a sportsbook price that beats the market consensus. */
  type: "dfs" | "sportsbook";
  site: string;
  /** Probability points above break-even; the common yardstick for ranking mixed plays. */
  edgePts: number;
  alsoOn: Array<{ site: string; line: number; winChance: number }>;
  evPct?: number;
}

/** Odds API bookmaker keys for the US DFS pick'em apps (region us_dfs). */
const DFS_KEYS = new Set(["prizepicks", "underdog", "pick6", "parlayplay", "dabble_us_dfs"]);
export const DFS_BREAKEVEN = 0.5774; // 2-pick 3x power play
const ODDS_BASE = "https://api.the-odds-api.com/v4";
const SPORT_KEY: Record<EdgeSport, string> = { NBA: "basketball_nba", NHL: "icehockey_nhl" };
const MARKETS: Record<EdgeSport, Record<string, string>> = {
  NBA: { player_points: "points", player_rebounds: "rebounds", player_assists: "assists", player_threes: "threes", player_points_rebounds_assists: "pra" },
  NHL: { player_points: "points", player_assists: "assists", player_shots_on_goal: "shots" },
};
const PP_STAT: Record<string, string> = { "points": "points", "rebounds": "rebounds", "assists": "assists", "3-pt made": "threes", "pts+rebs+asts": "pra", "shots on goal": "shots" };

export const EDGE_CONFIG = { minWinChance: 0.58, minBookEv: 0.03, maxLineGap: 3, maxHoursAhead: 36, maxEvents: 8, windowsET: [11, 15, 18], maxRefreshesPerDay: 4, retryAfterFailMs: 30 * 60 * 1000, manualMinGapMs: 10 * 60 * 1000, creditReserve: 200, maxResults: 25 };
/** More raw hits than this in one refresh means a matching or feed bug. */
export const EDGE_FLOOD_LIMIT = 150;
export const TIER_LIMIT: Record<EdgeTier, number> = { guest: 0, free: 1, star: 5, pro: 25 };

export function normalizeName(name: string): string {
  return name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[.'’\-]/g, " ").replace(/\b(jr|sr|ii|iii|iv)\b/g, "").replace(/\s+/g, " ").trim();
}

export function impliedProb(american: number): number {
  if (!Number.isFinite(american) || american === 0) throw new Error("bad american odds");
  return american < 0 ? -american / (-american + 100) : 100 / (american + 100);
}
export function noVigOver(overAmerican: number, underAmerican: number): number {
  const o = impliedProb(overAmerican), u = impliedProb(underAmerican);
  return o / (o + u);
}
function poissonCdf(k: number, mean: number): number {
  if (k < 0) return 0;
  let term = Math.exp(-mean), sum = term;
  for (let i = 1; i <= k; i++) { term *= mean / i; sum += term; }
  return Math.min(1, sum);
}
export function poissonOverUnder(point: number, mean: number): [number, number] {
  if (Number.isInteger(point)) {
    const under = poissonCdf(point - 1, mean);
    return [1 - poissonCdf(point, mean), under];
  }
  const under = poissonCdf(Math.floor(point), mean);
  return [1 - under, under];
}
export function solveMean(bookPoint: number, targetOver: number): number {
  let lo = 0.01, hi = Math.max(5, bookPoint * 4 + 10);
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const [over, under] = poissonOverUnder(bookPoint, mid);
    const decided = over + under;
    const winOver = decided > 0 ? over / decided : 0;
    if (winOver < targetOver) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
const fmtPrice = (n: number) => (n > 0 ? `+${n}` : `${n}`);
const STAT_LABEL: Record<string, string> = { points: "Points", rebounds: "Rebounds", assists: "Assists", threes: "3-Pointers", pra: "Pts+Reb+Ast", shots: "Shots" };

/** Better Over = lower line, then better price. Better Under = higher line, then better price. */
function bestPrice(books: BookLine[], side: "Over" | "Under"): BookLine {
  return [...books].sort((a, z) => {
    if (a.point !== z.point) return side === "Over" ? a.point - z.point : z.point - a.point;
    return (side === "Over" ? z.overPrice - a.overPrice : z.underPrice - a.underPrice);
  })[0];
}

function decimalOdds(american: number): number {
  return american > 0 ? 1 + american / 100 : 1 + 100 / -american;
}

interface Target { site: string; player: string; team: string; stat: string; line: number; startTime: string; sport: EdgeSport }

/**
 * Mixed plays across every site. Sportsbooks are the reference market; DFS apps (PrizePicks, Underdog, Pick6...)
 * are where you play lines, and each sportsbook price is also checked against the rest of the market.
 */
export function findEdges(pp: PPLine[], book: BookProp[], now: Date, cfg = EDGE_CONFIG): EdgeResult[] {
  const isDfs = (b: BookProp) => b.kind === "dfs";
  const books = book.filter((b) => !isDfs(b));
  const dfsRows = book.filter(isDfs);

  const groups = new Map<string, BookProp[]>();
  for (const b of books) {
    const k = `${b.sport}|${normalizeName(b.player)}|${b.stat}`;
    const g = groups.get(k) ?? [];
    g.push(b);
    groups.set(k, g);
  }

  // Play targets: DFS rows from the API; our own PrizePicks feed fills in where the API has no PrizePicks row.
  const targets: Target[] = [];
  const have = new Set<string>();
  for (const r of dfsRows) {
    targets.push({ site: r.book ?? "DFS", player: r.player, team: "", stat: r.stat, line: r.point, startTime: r.startTime, sport: r.sport });
    have.add(`${r.sport}|${normalizeName(r.player)}|${r.stat}|${(r.book ?? "").toLowerCase()}`);
  }
  for (const l of pp) {
    if (l.oddsType !== "standard") continue;
    const site = l.site ?? "PrizePicks";
    if (have.has(`${l.sport}|${normalizeName(l.player)}|${l.stat}|${site.toLowerCase()}`)) continue;
    targets.push({ site, player: l.player, team: l.team, stat: l.stat, line: l.line, startTime: l.startTime, sport: l.sport });
  }
  const teamOf = new Map<string, string>();
  for (const l of pp) teamOf.set(`${l.sport}|${normalizeName(l.player)}`, l.team);

  const playsByKey = new Map<string, EdgeResult>();
  for (const t of targets) {
    if (!COUNT_STAT_SET.has(t.stat)) continue;
    const hours = (new Date(t.startTime).getTime() - now.getTime()) / 3_600_000;
    if (!(hours > 0 && hours <= cfg.maxHoursAhead)) continue;
    const g = groups.get(`${t.sport}|${normalizeName(t.player)}|${t.stat}`);
    if (!g || !g.length) continue;
    const medPoint = median(g.map((b) => b.point));
    if (Math.abs(t.line - medPoint) > cfg.maxLineGap) continue;
    const mean = median(g.map((b) => solveMean(b.point, noVigOver(b.overPrice, b.underPrice))));
    const [o, u] = poissonOverUnder(t.line, mean);
    if (o + u <= 0) continue;
    const winOver = o / (o + u), winUnder = u / (o + u);
    const side = winOver >= winUnder ? "Over" : "Under";
    const winChance = Math.max(winOver, winUnder); // below-threshold lines are still kept so they can be listed as alternatives

    const lines: BookLine[] = g.map((b) => ({ book: b.book ?? "Book", point: b.point, overPrice: b.overPrice, underPrice: b.underPrice }));
    const spread = Math.max(...lines.map((b) => b.point)) - Math.min(...lines.map((b) => b.point));
    const outliers = lines.length >= 3 ? lines.filter((b) => Math.abs(b.point - medPoint) >= 1).map((b) => b.book) : [];
    const label = STAT_LABEL[t.stat] ?? t.stat;
    const agree = lines.length >= 3 && spread <= 1 ? "books agree closely" : lines.length >= 3 ? "books disagree" : "few books available";
    const bestOver = bestPrice(lines, "Over"), bestUnder = bestPrice(lines, "Under");
    const advice =
      `${side} ${t.line} ${label} on ${t.site}. ${lines.length} sportsbook(s) center on ${medPoint} (spread ${spread}); ${agree}.` +
      (outliers.length ? ` Outlier line(s): ${outliers.join(", ")} (possibly stale).` : "") +
      ` Best sportsbook Over: ${bestOver.book} ${bestOver.point} (${fmtPrice(bestOver.overPrice)}); best Under: ${bestUnder.book} ${bestUnder.point} (${fmtPrice(bestUnder.underPrice)}).`;

    const res: EdgeResult = {
      sport: t.sport, player: t.player, team: t.team || teamOf.get(`${t.sport}|${normalizeName(t.player)}`) || "", stat: t.stat,
      ppLine: t.line, bookPoint: medPoint, side, winChance: Math.round(winChance * 1000) / 1000, startTime: t.startTime,
      bookCount: lines.length, bookSpread: spread, books: lines, bestOver, bestUnder, outliers, advice,
      type: "dfs", site: t.site, edgePts: Math.round((winChance - DFS_BREAKEVEN) * 1000) / 1000, alsoOn: [],
    };
    // One row per player/stat/side: keep the site with the best line, list the others.
    const key = `${t.sport}|${normalizeName(t.player)}|${t.stat}|${side}`;
    const cur = playsByKey.get(key);
    if (!cur) playsByKey.set(key, res);
    else if (res.winChance > cur.winChance) { res.alsoOn = [...cur.alsoOn, { site: cur.site, line: cur.ppLine, winChance: cur.winChance }]; playsByKey.set(key, res); }
    else cur.alsoOn.push({ site: t.site, line: t.line, winChance: res.winChance });
  }

  // Sportsbook price value: each book's price vs the consensus of the OTHER books.
  const value: EdgeResult[] = [];
  for (const g of Array.from(groups.values())) {
    if (g.length < 4) continue; // need 3+ other books for a meaningful consensus
    for (const b of g) {
      const hours = (new Date(b.startTime).getTime() - now.getTime()) / 3_600_000;
      if (!(hours > 0 && hours <= cfg.maxHoursAhead)) continue;
      const others = g.filter((x) => x !== b);
      const mean = median(others.map((x) => solveMean(x.point, noVigOver(x.overPrice, x.underPrice))));
      const [o, u] = poissonOverUnder(b.point, mean);
      if (o + u <= 0) continue;
      const pOver = o / (o + u), pUnder = u / (o + u);
      const evOver = pOver * (decimalOdds(b.overPrice) - 1) - (1 - pOver);
      const evUnder = pUnder * (decimalOdds(b.underPrice) - 1) - (1 - pUnder);
      const side = evOver >= evUnder ? "Over" : "Under";
      const ev = Math.max(evOver, evUnder);
      const p = side === "Over" ? pOver : pUnder;
      const price = side === "Over" ? b.overPrice : b.underPrice;
      if (ev < cfg.minBookEv) continue;
      const lines: BookLine[] = g.map((x) => ({ book: x.book ?? "Book", point: x.point, overPrice: x.overPrice, underPrice: x.underPrice }));
      const label = STAT_LABEL[b.stat] ?? b.stat;
      value.push({
        sport: b.sport, player: b.player, team: "", stat: b.stat, ppLine: b.point, bookPoint: median(g.map((x) => x.point)), side,
        winChance: Math.round(p * 1000) / 1000, startTime: b.startTime, bookCount: g.length,
        bookSpread: Math.max(...lines.map((x) => x.point)) - Math.min(...lines.map((x) => x.point)), books: lines,
        outliers: [], type: "sportsbook", site: b.book ?? "Book",
        edgePts: Math.round((p - impliedProb(price)) * 1000) / 1000, evPct: Math.round(ev * 1000) / 10, alsoOn: [],
        advice: `${side} ${b.point} ${label} at ${b.book} (${fmtPrice(price)}) beats the other ${others.length} books' consensus: est. ${(p * 100).toFixed(1)}% vs ${(impliedProb(price) * 100).toFixed(1)}% implied, about ${(ev * 100).toFixed(1)}% expected return. Check the line is not stale before acting.`,
      });
    }
  }
  const all = [...Array.from(playsByKey.values()).filter((r) => r.winChance >= cfg.minWinChance), ...value];
  return all.sort((a, z) => z.edgePts - a.edgePts).slice(0, cfg.maxResults);
}

const COUNT_STAT_SET = new Set(["points", "rebounds", "assists", "threes", "pra", "shots"]);

export function parseProjections(sport: EdgeSport, data: any): PPLine[] {
  const players = new Map<string, any>();
  for (const inc of data?.included ?? []) if (inc.type === "new_player") players.set(inc.id, inc.attributes);
  const out: PPLine[] = [];
  for (const p of data?.data ?? []) {
    const a = p.attributes, pl = players.get(p.relationships?.new_player?.data?.id);
    const stat = PP_STAT[String(a?.stat_type ?? "").trim().toLowerCase()];
    const line = parseFloat(a?.line_score);
    if (!a || !pl || !stat || !Number.isFinite(line)) continue;
    if (a.status && a.status !== "pre_game") continue;
    out.push({ id: String(p.id), sport, player: pl.display_name ?? pl.name, team: pl.team ?? "", stat, line, oddsType: a.odds_type ?? "standard", startTime: a.start_time });
  }
  return out;
}

export function parseEventOdds(sport: EdgeSport, startTime: string, payload: any): BookProp[] {
  const best = new Map<string, BookProp>();
  for (const bm of payload?.bookmakers ?? []) for (const m of bm.markets ?? []) {
    const stat = MARKETS[sport][m.key]; // "_alternate" markets (goblins/demons) are not in MARKETS, so they are skipped
    if (!stat) continue;
    const dfs = DFS_KEYS.has(String(bm.key));
    const slots = new Map<string, { over?: any; under?: any }>();
    for (const o of m.outcomes ?? []) {
      if (!o.description) continue;
      const s = slots.get(`${o.description}|${o.point}`) ?? {};
      if (o.name === "Over") s.over = o;
      if (o.name === "Under") s.under = o;
      slots.set(`${o.description}|${o.point}`, s);
    }
    const bookName = String(bm.title ?? bm.key ?? "Book");
    for (const [k, v] of Array.from(slots)) {
      const ref = v.over ?? v.under;
      if (!ref) continue;
      if (!dfs && !(v.over && v.under)) continue; // sportsbooks need a two-way price; DFS apps only need the line
      const row: BookProp = { sport, player: k.split("|")[0], stat, point: Number(ref.point), overPrice: v.over?.price ?? 0, underPrice: v.under?.price ?? 0, startTime, book: bookName, kind: dfs ? "dfs" : "sportsbook" };
      const key = `${bookName}|${normalizeName(row.player)}|${stat}`;
      const cur = best.get(key);
      const dist = (x: BookProp) => Math.abs(Math.abs(x.overPrice) - Math.abs(x.underPrice));
      if (!cur || dist(row) < dist(cur)) best.set(key, row);
    }
  }
  return Array.from(best.values());
}

/** Underdog stat keys we can price against sportsbooks. */
const UD_STAT: Record<string, string> = { points: "points", rebounds: "rebounds", assists: "assists", three_points_made: "threes", pts_rebs_asts: "pra", shots: "shots" };

/** Parses Underdog's public pick'em board (api.underdogfantasy.com/v1/over_under_lines). Pure; exported for tests. */
export function parseUnderdogLines(sport: EdgeSport, data: any): PPLine[] {
  const players = new Map<string, any>();
  for (const p of data?.players ?? []) players.set(p.id, p);
  const apps = new Map<string, any>();
  for (const a of data?.appearances ?? []) apps.set(a.id, a);
  const games = new Map<string, any>();
  for (const g of [...(data?.games ?? []), ...(data?.solo_games ?? [])]) games.set(String(g.id), g);
  const out: PPLine[] = [];
  for (const l of data?.over_under_lines ?? []) {
    if (l?.status !== "active" || l.live_event) continue;
    const as = l.over_under?.appearance_stat;
    const stat = UD_STAT[String(as?.stat ?? "")];
    const app = apps.get(as?.appearance_id);
    const pl = app && players.get(app.player_id);
    const game = app && games.get(String(app.match_id));
    const line = parseFloat(l.stat_value);
    if (!stat || !pl || pl.sport_id !== sport || !game?.scheduled_at || !Number.isFinite(line)) continue;
    if (game.status && game.status !== "scheduled") continue;
    out.push({
      id: `ud-${l.id}`, sport, player: `${pl.first_name ?? ""} ${pl.last_name ?? ""}`.trim(), team: "", stat, line,
      // Underdog marks boosted/discounted lines with a non-"balanced" type; treat only balanced ones as standard.
      oddsType: l.line_type === "balanced" ? "standard" : String(l.line_type ?? "other"),
      startTime: game.scheduled_at, site: "Underdog",
    });
  }
  return out;
}

let udCache: { at: number; data: any } | null = null;
let udInflight: Promise<any> | null = null;
async function loadUnderdogBoard(): Promise<any> {
  if (udCache && Date.now() - udCache.at < 5 * 60_000) return udCache.data;
  if (!udInflight) {
    udInflight = (async () => {
      const res = await fetch("https://api.underdogfantasy.com/v1/over_under_lines", {
        headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`Underdog ${res.status}`);
      const data = await res.json();
      udCache = { at: Date.now(), data };
      return data;
    })().finally(() => { udInflight = null; });
  }
  return udInflight;
}
async function loadUnderdogLines(sport: EdgeSport): Promise<PPLine[]> {
  return parseUnderdogLines(sport, await loadUnderdogBoard());
}

/** Sportsbook props from SharpAPI (DraftKings + FanDuel on the free plan), in the same shape as the Odds API path. */
async function loadSharpBookProps(sport: EdgeSport): Promise<BookProp[]> {
  const rows = await fetchSharpPlayerProps(sport);
  const out: BookProp[] = [];
  for (const ev of sharpRowsToEvents(rows)) {
    if (!ev.commence_time) continue;
    out.push(...parseEventOdds(sport, ev.commence_time, ev));
  }
  return out;
}

async function loadPPLines(sport: EdgeSport): Promise<PPLine[]> {
  const league = sport === "NBA" ? (process.env.PP_LEAGUE_NBA ?? "7") : (process.env.PP_LEAGUE_NHL ?? "8");
  const res = await fetch(`https://api.prizepicks.com/projections?league_id=${league}&per_page=250&single_stat=true`, {
    headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`PrizePicks ${res.status}`);
  return parseProjections(sport, await res.json());
}

async function loadBookProps(sport: EdgeSport): Promise<BookProp[]> {
  // SharpAPI first (free); The Odds API only when SharpAPI is not configured or returns nothing.
  if (sharpApiEnabled()) {
    try {
      const rows = await loadSharpBookProps(sport);
      if (rows.length) return rows;
    } catch (err) { console.warn(`[EdgeFinder] SharpAPI unavailable: ${(err as Error).message}`); }
  }
  const key = process.env.ODDS_API_KEY;
  if (!key) return [];
  const evRes = await fetch(`${ODDS_BASE}/sports/${SPORT_KEY[sport]}/events?apiKey=${key}`, { signal: AbortSignal.timeout(15000) });
  if (!evRes.ok) throw new Error(`Odds API events ${evRes.status}`);
  const events = (await evRes.json()) as Array<{ id: string; commence_time: string }>;
  const now = Date.now();
  const upcoming = events.filter((e) => { const h = (new Date(e.commence_time).getTime() - now) / 3_600_000; return h > 0 && h <= EDGE_CONFIG.maxHoursAhead; }).slice(0, EDGE_CONFIG.maxEvents);
  const markets = Object.keys(MARKETS[sport]).join(",");
  const out: BookProp[] = [];
  let remaining: number | null = null;
  for (const ev of upcoming) {
    if (remaining !== null && remaining < EDGE_CONFIG.creditReserve) break;
    const res = await fetch(`${ODDS_BASE}/sports/${SPORT_KEY[sport]}/events/${ev.id}/odds?apiKey=${key}&regions=us,us_dfs&markets=${markets}&oddsFormat=american`, { signal: AbortSignal.timeout(15000) });
    const rem = res.headers.get("x-requests-remaining");
    if (rem !== null) remaining = Number(rem);
    if (!res.ok) continue;
    out.push(...parseEventOdds(sport, ev.commence_time, await res.json()));
  }
  return out;
}

/** Eastern-time helpers (Intl, no dependencies). */
function etParts(d: Date): { y: number; m: number; day: number; h: number; key: string } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(d)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, day: +o.day, h: +o.hour, key: `${o.year}-${o.month}-${o.day}` };
}
/** UTC instant of a given ET wall-clock hour on a given ET date. */
function etWallToUtc(y: number, m: number, day: number, h: number): number {
  let guess = Date.UTC(y, m - 1, day, h);
  for (let i = 0; i < 2; i++) {
    const p = etParts(new Date(guess));
    const shown = Date.UTC(p.y, p.m - 1, p.day, p.h);
    guess += Date.UTC(y, m - 1, day, h) - shown;
  }
  return guess;
}
/** Start of the most recent refresh window (default 11:00, 15:00 and 18:00 ET). */
export function latestWindowStart(now: Date, windows = EDGE_CONFIG.windowsET): number {
  const p = etParts(now);
  const today = windows.map((h) => etWallToUtc(p.y, p.m, p.day, h)).filter((t) => t <= now.getTime());
  if (today.length) return Math.max(...today);
  const y = etParts(new Date(now.getTime() - 24 * 3_600_000));
  return etWallToUtc(y.y, y.m, y.day, Math.max(...windows));
}

export interface EdgeDeps {
  getTier: (req: Request) => Promise<EdgeTier>;
  /** Test mode: when true, only admins can reach the route; everyone else gets a plain 404. */
  adminOnly?: boolean;
  isAdmin?: (req: Request) => Promise<boolean>;
  loadLines?: (sport: EdgeSport) => Promise<PPLine[]>;
  loadProps?: (sport: EdgeSport) => Promise<BookProp[]>;
  now?: () => Date;
}

/**
 * Credit-safe by design: data refreshes lazily at most once per window (about 3 times a day), capped at
 * EDGE_CONFIG.maxRefreshesPerDay per sport per ET day, so visitors never trigger extra Odds API calls.
 * Admins can force a refresh with ?refresh=1 (counts toward the daily cap, 10 minute minimum gap).
 */
export function registerEdgeFinder(app: Express, deps: EdgeDeps): void {
  // PrizePicks lines come from The Odds API's DFS feed (us_dfs). Calling PrizePicks directly is off by default:
  // it is unofficial, rate limited and often blocks server IPs (403/429). Set EDGE_DIRECT_PRIZEPICKS=1 to add it
  // as an extra source. A failure there never fails a refresh.
  // Underdog's public board is on by default (EDGE_UNDERDOG=0 turns it off); it answers server requests, PrizePicks does not.
  const safe = (name: string, fn: (s: EdgeSport) => Promise<PPLine[]>) => async (sport: EdgeSport): Promise<PPLine[]> => {
    try { return await fn(sport); } catch (err) { console.warn(`[EdgeFinder] ${name} unavailable: ${(err as Error).message}`); return []; }
  };
  const sources: Array<(s: EdgeSport) => Promise<PPLine[]>> = deps.loadLines ? [safe("lines", deps.loadLines)] : [
    ...(process.env.EDGE_UNDERDOG === "0" ? [] : [safe("Underdog", loadUnderdogLines)]),
    ...(process.env.EDGE_DIRECT_PRIZEPICKS === "1" ? [safe("PrizePicks", loadPPLines)] : []),
  ];
  const loadLines = async (sport: EdgeSport): Promise<PPLine[]> => (await Promise.all(sources.map((f) => f(sport)))).flat();
  const loadProps = deps.loadProps ?? loadBookProps;
  const now = deps.now ?? (() => new Date());
  const cache = new Map<EdgeSport, { at: number; edges: EdgeResult[]; ok: boolean; lines?: number; props?: number }>();
  const inflight = new Map<EdgeSport, Promise<void>>();
  const used = new Map<string, number>(); // `${sport}|${ET date}` -> refreshes spent

  const usedToday = (sport: EdgeSport) => used.get(`${sport}|${etParts(now()).key}`) ?? 0;

  async function refresh(sport: EdgeSport): Promise<void> {
    const k = `${sport}|${etParts(now()).key}`;
    used.set(k, (used.get(k) ?? 0) + 1);
    try {
      const [lines, props] = await Promise.all([loadLines(sport), loadProps(sport)]);
      const all = props.length ? findEdges(lines, props, now(), { ...EDGE_CONFIG, maxResults: Number.POSITIVE_INFINITY }) : [];
      // Flood guard: this many hits at once means a matching or feed bug, so show nothing.
      const edges = all.length > EDGE_FLOOD_LIMIT ? [] : all.slice(0, EDGE_CONFIG.maxResults);
      if (all.length > EDGE_FLOOD_LIMIT) console.warn(`[EdgeFinder] ${sport}: ${all.length} edges looks like a feed bug; showing none`);
      cache.set(sport, { at: now().getTime(), edges, ok: true, lines: lines.length, props: props.length });
    } catch (err) {
      console.error(`[EdgeFinder] ${sport} refresh failed: ${(err as Error).message}`);
      const prev = cache.get(sport);
      cache.set(sport, { at: now().getTime(), edges: prev?.edges ?? [], ok: false });
    }
  }

  app.get("/api/edge-finder/:sport", async (req, res) => {
    const sport = String(req.params.sport).toUpperCase() as EdgeSport;
    if (sport !== "NBA" && sport !== "NHL") return res.status(400).json({ error: "Unsupported sport" });
    try {
      const admin = deps.isAdmin ? await deps.isAdmin(req) : false; // fail closed
      if (deps.adminOnly && !admin) return res.status(404).json({ error: "Not found" });
      const tier = await deps.getTier(req);
      const entry = cache.get(sport);
      const t = now().getTime();
      const stale = !entry || entry.at < latestWindowStart(now()) || (!entry.ok && t - entry.at > EDGE_CONFIG.retryAfterFailMs);
      const manual = admin && String(req.query?.refresh ?? "") === "1" && (!entry || t - entry.at >= EDGE_CONFIG.manualMinGapMs);
      const capReached = usedToday(sport) >= EDGE_CONFIG.maxRefreshesPerDay;
      if ((stale || manual) && !capReached) {
        let p = inflight.get(sport);
        if (!p) { p = refresh(sport).finally(() => inflight.delete(sport)); inflight.set(sport, p); }
        await p;
      }
      const cur = cache.get(sport);
      const edges = cur?.edges ?? [];
      const limit = TIER_LIMIT[tier];
      res.json({
        beta: true,
        notice: "Beta: win chances are model estimates, not guarantees. Informational only. 18+. Gamble responsibly.",
        sport, tier, feedOk: cur?.ok ?? false, pickemLines: cur?.lines ?? 0, bookLines: cur?.props ?? 0,
        lastUpdated: cur ? new Date(cur.at).toISOString() : null,
        refreshesToday: usedToday(sport), refreshCap: EDGE_CONFIG.maxRefreshesPerDay,
        total: edges.length, lockedCount: Math.max(0, edges.length - limit),
        edges: edges.slice(0, limit),
      });
    } catch (err) {
      console.error("[EdgeFinder] route error:", err);
      res.json({ beta: true, sport, tier: "guest", feedOk: false, total: 0, lockedCount: 0, edges: [] });
    }
  });
}
