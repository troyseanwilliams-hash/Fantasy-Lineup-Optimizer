import type { Express, Request } from "express";

/**
 * Edge Finder (beta): flags PrizePicks lines that look mispriced versus no-vig sportsbook prices.
 * Self-contained so a failure here can never affect the rest of the site.
 * Probabilities are a Poisson approximation and are NOT validated yet; the API labels results as beta.
 * Never return raw sportsbook odds (The Odds API terms forbid redistributing them); only derived values.
 */

export type EdgeSport = "NBA" | "NHL";
export type EdgeTier = "guest" | "free" | "star" | "pro";

export interface PPLine { id: string; sport: EdgeSport; player: string; team: string; stat: string; line: number; oddsType: string; startTime: string }
export interface BookProp { sport: EdgeSport; player: string; stat: string; point: number; overPrice: number; underPrice: number; startTime: string }
export interface EdgeResult { sport: EdgeSport; player: string; team: string; stat: string; ppLine: number; bookPoint: number; side: "Over" | "Under"; winChance: number; startTime: string }

const ODDS_BASE = "https://api.the-odds-api.com/v4";
const SPORT_KEY: Record<EdgeSport, string> = { NBA: "basketball_nba", NHL: "icehockey_nhl" };
const MARKETS: Record<EdgeSport, Record<string, string>> = {
  NBA: { player_points: "points", player_rebounds: "rebounds", player_assists: "assists", player_threes: "threes", player_points_rebounds_assists: "pra" },
  NHL: { player_points: "points", player_assists: "assists", player_shots_on_goal: "shots" },
};
const PP_STAT: Record<string, string> = { "points": "points", "rebounds": "rebounds", "assists": "assists", "3-pt made": "threes", "pts+rebs+asts": "pra", "shots on goal": "shots" };

export const EDGE_CONFIG = { minWinChance: 0.58, maxLineGap: 3, maxHoursAhead: 24, maxEvents: 8, cacheMs: 10 * 60 * 1000, creditReserve: 200, maxResults: 25 };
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

export function findEdges(pp: PPLine[], book: BookProp[], now: Date, cfg = EDGE_CONFIG): EdgeResult[] {
  const idx = new Map<string, BookProp>();
  for (const b of book) idx.set(`${b.sport}|${normalizeName(b.player)}|${b.stat}`, b);
  const out: EdgeResult[] = [];
  for (const l of pp) {
    if (l.oddsType !== "standard") continue;
    const hours = (new Date(l.startTime).getTime() - now.getTime()) / 3_600_000;
    if (!(hours > 0 && hours <= cfg.maxHoursAhead)) continue;
    const b = idx.get(`${l.sport}|${normalizeName(l.player)}|${l.stat}`);
    if (!b || Math.abs(l.line - b.point) > cfg.maxLineGap) continue;
    const mean = solveMean(b.point, noVigOver(b.overPrice, b.underPrice));
    const [o, u] = poissonOverUnder(l.line, mean);
    if (o + u <= 0) continue;
    const winOver = o / (o + u), winUnder = u / (o + u);
    const side = winOver >= winUnder ? "Over" : "Under";
    const winChance = Math.max(winOver, winUnder);
    if (winChance < cfg.minWinChance) continue;
    out.push({ sport: l.sport, player: l.player, team: l.team, stat: l.stat, ppLine: l.line, bookPoint: b.point, side, winChance: Math.round(winChance * 1000) / 1000, startTime: l.startTime });
  }
  return out.sort((a, z) => z.winChance - a.winChance).slice(0, cfg.maxResults);
}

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
    const stat = MARKETS[sport][m.key];
    if (!stat) continue;
    const slots = new Map<string, { over?: any; under?: any }>();
    for (const o of m.outcomes ?? []) {
      if (!o.description) continue;
      const s = slots.get(`${o.description}|${o.point}`) ?? {};
      if (o.name === "Over") s.over = o;
      if (o.name === "Under") s.under = o;
      slots.set(`${o.description}|${o.point}`, s);
    }
    for (const [k, v] of slots) {
      if (!v.over || !v.under) continue;
      const row: BookProp = { sport, player: k.split("|")[0], stat, point: Number(v.over.point), overPrice: v.over.price, underPrice: v.under.price, startTime };
      const key = `${normalizeName(row.player)}|${stat}`;
      const cur = best.get(key);
      const dist = (x: BookProp) => Math.abs(Math.abs(x.overPrice) - Math.abs(x.underPrice));
      if (!cur || dist(row) < dist(cur)) best.set(key, row);
    }
  }
  return [...best.values()];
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
    const res = await fetch(`${ODDS_BASE}/sports/${SPORT_KEY[sport]}/events/${ev.id}/odds?apiKey=${key}&regions=us&markets=${markets}&oddsFormat=american&bookmakers=draftkings`, { signal: AbortSignal.timeout(15000) });
    const rem = res.headers.get("x-requests-remaining");
    if (rem !== null) remaining = Number(rem);
    if (!res.ok) continue;
    out.push(...parseEventOdds(sport, ev.commence_time, await res.json()));
  }
  return out;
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

export function registerEdgeFinder(app: Express, deps: EdgeDeps): void {
  const loadLines = deps.loadLines ?? loadPPLines;
  const loadProps = deps.loadProps ?? loadBookProps;
  const now = deps.now ?? (() => new Date());
  const cache = new Map<EdgeSport, { at: number; edges: EdgeResult[]; ok: boolean }>();
  const inflight = new Map<EdgeSport, Promise<void>>();

  async function refresh(sport: EdgeSport): Promise<void> {
    try {
      const [lines, props] = await Promise.all([loadLines(sport), loadProps(sport)]);
      const edges = lines.length && props.length ? findEdges(lines, props, now()) : [];
      // Flood guard: this many hits at once means a matching or feed bug, so show nothing.
      const safe = edges.length >= EDGE_CONFIG.maxResults ? [] : edges;
      cache.set(sport, { at: Date.now(), edges: safe, ok: true });
    } catch (err) {
      console.error(`[EdgeFinder] ${sport} refresh failed: ${(err as Error).message}`);
      const prev = cache.get(sport);
      cache.set(sport, { at: Date.now(), edges: prev?.edges ?? [], ok: false });
    }
  }

  app.get("/api/edge-finder/:sport", async (req, res) => {
    const sport = String(req.params.sport).toUpperCase() as EdgeSport;
    if (sport !== "NBA" && sport !== "NHL") return res.status(400).json({ error: "Unsupported sport" });
    try {
      if (deps.adminOnly) {
        const admin = deps.isAdmin ? await deps.isAdmin(req) : false; // fail closed
        if (!admin) return res.status(404).json({ error: "Not found" });
      }
      const tier = await deps.getTier(req);
      const entry = cache.get(sport);
      if (!entry || Date.now() - entry.at > EDGE_CONFIG.cacheMs) {
        let p = inflight.get(sport);
        if (!p) { p = refresh(sport).finally(() => inflight.delete(sport)); inflight.set(sport, p); }
        await p;
      }
      const cur = cache.get(sport)!;
      const limit = TIER_LIMIT[tier];
      res.json({
        beta: true,
        notice: "Beta: win chances are model estimates, not guarantees. Informational only. 18+. Gamble responsibly.",
        sport, tier, feedOk: cur.ok,
        total: cur.edges.length, lockedCount: Math.max(0, cur.edges.length - limit),
        edges: cur.edges.slice(0, limit),
      });
    } catch (err) {
      console.error("[EdgeFinder] route error:", err);
      res.json({ beta: true, sport, tier: "guest", feedOk: false, total: 0, lockedCount: 0, edges: [] });
    }
  });
}
