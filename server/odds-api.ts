import { fetchSharpPropEvents, sharpApiEnabled } from "./sharpapi";

const ODDS_API_BASE = "https://api.the-odds-api.com/v4";

const SPORT_KEY_MAP: Record<string, string> = {
  NBA: "basketball_nba",
  NHL: "icehockey_nhl",
  MLB: "baseball_mlb",
  NFL: "americanfootball_nfl",
};

const PLAYER_PROP_MARKETS: Record<string, string[]> = {
  NBA: ["player_points", "player_rebounds", "player_assists", "player_threes", "player_points_rebounds_assists"],
  NHL: ["player_points", "player_shots_on_goal", "player_assists"],
  MLB: ["pitcher_strikeouts", "batter_hits", "batter_total_bases", "batter_home_runs"],
  NFL: ["player_pass_yds", "player_rush_yds", "player_receptions", "player_pass_tds", "player_reception_yds"],
};

const MARKET_DISPLAY_NAME: Record<string, string> = {
  player_points: "Points",
  player_rebounds: "Rebounds",
  player_assists: "Assists",
  player_threes: "3-Pointers",
  player_points_rebounds_assists: "Pts+Reb+Ast",
  player_points_rebounds: "Pts+Reb",
  player_points_assists: "Pts+Ast",
  player_rebounds_assists: "Reb+Ast",
  player_blocks: "Blocks",
  player_steals: "Steals",
  player_turnovers: "Turnovers",
  player_blocked_shots: "Blocked Shots",
  player_total_saves: "Saves",
  player_shots_on_goal: "Shots on Goal",
  pitcher_strikeouts: "Strikeouts",
  batter_hits: "Hits",
  batter_total_bases: "Total Bases",
  batter_home_runs: "Home Runs",
  player_pass_yds: "Pass Yards",
  player_rush_yds: "Rush Yards",
  player_receptions: "Receptions",
  player_pass_tds: "Pass TDs",
  player_reception_yds: "Rec Yards",
  player_shots: "Shots",
  player_shots_on_target: "Shots on Target",
};

interface OddsEvent {
  id: string;
  sport_key: string;
  sport_title: string;
  commence_time: string;
  home_team: string;
  away_team: string;
}

interface OddsOutcome {
  name: string;
  description: string;
  price: number;
  point: number;
}

interface OddsMarket {
  key: string;
  last_update: string;
  outcomes: OddsOutcome[];
}

interface OddsBookmaker {
  key: string;
  title: string;
  last_update: string;
  markets: OddsMarket[];
}

interface OddsEventWithOdds extends OddsEvent {
  bookmakers: OddsBookmaker[];
}

export interface ParsedProp {
  sport: string;
  playerName: string;
  team: string;
  opponent: string;
  propType: string;
  line: string;
  pick: string;
  confidence: string;
  gameInfo: string;
  commenceTime: string;
  americanOdds: number;
  /** Expected value (%) of betting `pick` at the best price, vs the consensus no-vig probability. */
  edge: number;
  /** Book offering the best price on `pick`. */
  bestBook: string;
  /** Number of books quoting both sides at this line (consensus size). */
  bookCount: number;
}

function getApiKey(): string {
  return process.env.ODDS_API_KEY || "";
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      const remaining = res.headers.get("x-requests-remaining");
      console.error(`[OddsAPI] Error ${res.status}: ${res.statusText} (remaining: ${remaining})`);
      return null;
    }
    const remaining = res.headers.get("x-requests-remaining");
    const used = res.headers.get("x-requests-used");
    console.log(`[OddsAPI] Quota — used: ${used}, remaining: ${remaining}`);
    return await res.json() as T;
  } catch (err) {
    console.error("[OddsAPI] Fetch error:", err);
    return null;
  }
}

export async function getEvents(sport: string): Promise<OddsEvent[]> {
  const sportKey = SPORT_KEY_MAP[sport];
  if (!sportKey) return [];
  const apiKey = getApiKey();
  if (!apiKey) return [];

  const url = `${ODDS_API_BASE}/sports/${sportKey}/events?apiKey=${apiKey}`;
  const data = await fetchJson<OddsEvent[]>(url);
  return data || [];
}

export async function getEventPlayerProps(
  sport: string,
  eventId: string,
  homeTeam: string,
  awayTeam: string,
  commenceTime: string = ""
): Promise<ParsedProp[]> {
  const sportKey = SPORT_KEY_MAP[sport];
  if (!sportKey) return [];
  const apiKey = getApiKey();
  if (!apiKey) return [];

  const markets = PLAYER_PROP_MARKETS[sport] || [];
  if (markets.length === 0) return [];

  const marketsParam = markets.join(",");
  // Credits are billed per market per region, not per bookmaker, so pulling
  // every US book costs the same as DraftKings alone and gives a consensus.
  const url = `${ODDS_API_BASE}/sports/${sportKey}/events/${eventId}/odds?apiKey=${apiKey}&regions=us&markets=${marketsParam}&oddsFormat=american`;

  const data = await fetchJson<OddsEventWithOdds>(url);
  if (!data || !data.bookmakers || data.bookmakers.length === 0) return [];
  return propsFromBookmakers(sport, data.bookmakers, homeTeam, awayTeam, commenceTime);
}

/** Ranks one event's bookmaker quotes into Prop Bets rows. Shared by The Odds API and SharpAPI paths. */
function propsFromBookmakers(
  sport: string,
  bookmakers: OddsBookmaker[],
  homeTeam: string,
  awayTeam: string,
  commenceTime: string,
): ParsedProp[] {
  const homeAbbr = abbreviateTeam(homeTeam);
  const awayAbbr = abbreviateTeam(awayTeam);
  return rankPropPicks(bookmakers).map(r => ({
    sport,
    playerName: r.playerName,
    // Team is unknown from the odds feed alone; fetchAllPropsForSport
    // resolves it from the DK player pool. Never guess the home team.
    team: "",
    opponent: "",
    propType: MARKET_DISPLAY_NAME[r.marketKey] || r.marketKey,
    line: r.line.toString(),
    pick: r.pick,
    confidence: (r.fairProb * 100).toFixed(1),
    gameInfo: `${awayAbbr} @ ${homeAbbr}`,
    commenceTime,
    americanOdds: r.bestPrice,
    edge: Math.round(r.edge * 1000) / 10,
    bestBook: r.bestBook,
    bookCount: r.bookCount,
  }));
}

export interface RankedPick {
  playerName: string;
  marketKey: string;
  line: number;
  pick: "Over" | "Under";
  /** Consensus no-vig probability of `pick` (0–1). */
  fairProb: number;
  bestPrice: number;
  bestBook: string;
  /** Expected value per unit staked at bestPrice (e.g. 0.031 = +3.1%). */
  edge: number;
  bookCount: number;
}

export function americanToDecimal(american: number): number {
  return american > 0 ? 1 + american / 100 : 1 + 100 / -american;
}

/** Multiplicative de-vig of one book's two-sided quote → P(over). */
function noVigOver(q: { over?: number; under?: number }): number | null {
  if (q.over == null || q.under == null) return null;
  const o = americanToImpliedProb(q.over);
  const u = americanToImpliedProb(q.under);
  return o + u > 0 ? o / (o + u) : null;
}

/**
 * One pick per player and market, at the line most books quote.
 *
 * - fairProb: average no-vig probability across every book quoting both sides.
 * - edge: expected value of betting the pick at the best available price,
 *   priced against the consensus of the OTHER books (leave-one-out). Comparing
 *   a price with an average that includes itself always flatters it; with two
 *   books it made every best price look like value. A line only one book
 *   quotes has no independent consensus, so its edge is 0.
 * - The pick is the side with the higher leave-one-out expected value.
 */
export function rankPropPicks(bookmakers: OddsBookmaker[]): RankedPick[] {
  type Quote = { book: string; over?: number; under?: number };
  // player|market -> point -> quotes
  const groups = new Map<string, { player: string; market: string; byPoint: Map<number, Quote[]> }>();
  for (const bm of bookmakers) {
    for (const market of bm.markets || []) {
      const perBook = new Map<string, Quote>();
      for (const o of market.outcomes || []) {
        if (!o.description || !Number.isFinite(o.point) || !Number.isFinite(o.price)) continue;
        const k = `${o.description}|${o.point}`;
        const q = perBook.get(k) ?? { book: bm.title || bm.key };
        if (o.name === "Over") q.over = o.price;
        else if (o.name === "Under") q.under = o.price;
        perBook.set(k, q);
      }
      perBook.forEach((q, k) => {
        const cut = k.lastIndexOf("|");
        const player = k.slice(0, cut);
        const point = Number(k.slice(cut + 1));
        const gk = `${player}|${market.key}`;
        const g = groups.get(gk) ?? { player, market: market.key, byPoint: new Map() };
        const list = g.byPoint.get(point) ?? [];
        list.push(q);
        g.byPoint.set(point, list);
        groups.set(gk, g);
      });
    }
  }

  const out: RankedPick[] = [];
  groups.forEach(g => {
    let best: { point: number; quotes: Quote[]; twoSided: number } | null = null;
    g.byPoint.forEach((quotes, point) => {
      const twoSided = quotes.filter(q => q.over != null && q.under != null).length;
      if (!best || twoSided > best.twoSided || (twoSided === best.twoSided && quotes.length > best.quotes.length)) {
        best = { point, quotes, twoSided };
      }
    });
    const chosen = best as { point: number; quotes: Quote[]; twoSided: number } | null;
    if (!chosen || chosen.twoSided === 0) return;

    const fairOf = (quotes: Quote[]): number | null => {
      let sum = 0, n = 0;
      for (const q of quotes) {
        const p = noVigOver(q);
        if (p != null) { sum += p; n++; }
      }
      return n > 0 ? sum / n : null;
    };
    const fairOver = fairOf(chosen.quotes);
    if (fairOver == null) return;

    const evaluate = (side: "over" | "under") => {
      let price: number | null = null;
      let book = "";
      for (const q of chosen.quotes) {
        const v = q[side];
        if (v == null) continue;
        if (price == null || americanToDecimal(v) > americanToDecimal(price)) { price = v; book = q.book; }
      }
      if (price == null) return null;
      // Single book: price it against its own no-vig line, which leaves the
      // bookmaker's margin as a negative edge (never a false value flag).
      const fair = fairOf(chosen.quotes.filter(q => q.book !== book)) ?? fairOver;
      const pSide = side === "over" ? fair : 1 - fair;
      return { price, book, ev: pSide * americanToDecimal(price) - 1 };
    };
    const o = evaluate("over");
    const u = evaluate("under");
    if (!o && !u) return;
    const over = !!o && (!u || o.ev >= u.ev);
    const side = (over ? o : u)!;
    out.push({
      playerName: g.player,
      marketKey: g.market,
      line: chosen.point,
      pick: over ? "Over" : "Under",
      fairProb: over ? fairOver : 1 - fairOver,
      bestPrice: side.price,
      bestBook: side.book,
      edge: side.ev,
      bookCount: chosen.twoSided,
    });
  });
  return out.sort((a, b) => b.edge - a.edge);
}

function americanToImpliedProb(american: number): number {
  if (american < 0) {
    return Math.abs(american) / (Math.abs(american) + 100);
  }
  return 100 / (american + 100);
}

const TEAM_ABBREV: Record<string, string> = {
  "Atlanta Hawks": "ATL", "Boston Celtics": "BOS", "Brooklyn Nets": "BKN",
  "Charlotte Hornets": "CHA", "Chicago Bulls": "CHI", "Cleveland Cavaliers": "CLE",
  "Dallas Mavericks": "DAL", "Denver Nuggets": "DEN", "Detroit Pistons": "DET",
  "Golden State Warriors": "GS", "Houston Rockets": "HOU", "Indiana Pacers": "IND",
  "Los Angeles Clippers": "LAC", "Los Angeles Lakers": "LAL", "Memphis Grizzlies": "MEM",
  "Miami Heat": "MIA", "Milwaukee Bucks": "MIL", "Minnesota Timberwolves": "MIN",
  "New Orleans Pelicans": "NOP", "New York Knicks": "NYK", "Oklahoma City Thunder": "OKC",
  "Orlando Magic": "ORL", "Philadelphia 76ers": "PHI", "Phoenix Suns": "PHX",
  "Portland Trail Blazers": "POR", "Sacramento Kings": "SAC", "San Antonio Spurs": "SAS",
  "Toronto Raptors": "TOR", "Utah Jazz": "UTA", "Washington Wizards": "WAS",
  "Anaheim Ducks": "ANA", "Arizona Coyotes": "ARI", "Boston Bruins": "BOS",
  "Buffalo Sabres": "BUF", "Calgary Flames": "CGY", "Carolina Hurricanes": "CAR",
  "Chicago Blackhawks": "CHI", "Colorado Avalanche": "COL", "Columbus Blue Jackets": "CBJ",
  "Dallas Stars": "DAL", "Detroit Red Wings": "DET", "Edmonton Oilers": "EDM",
  "Florida Panthers": "FLA", "Los Angeles Kings": "LAK", "Minnesota Wild": "MIN",
  "Montreal Canadiens": "MTL", "Nashville Predators": "NSH", "New Jersey Devils": "NJD",
  "New York Islanders": "NYI", "New York Rangers": "NYR", "Ottawa Senators": "OTT",
  "Philadelphia Flyers": "PHI", "Pittsburgh Penguins": "PIT", "San Jose Sharks": "SJS",
  "Seattle Kraken": "SEA", "St. Louis Blues": "STL", "Tampa Bay Lightning": "TBL",
  "Toronto Maple Leafs": "TOR", "Utah Hockey Club": "UTA", "Vancouver Canucks": "VAN",
  "Vegas Golden Knights": "VGK", "Washington Capitals": "WSH", "Winnipeg Jets": "WPG",
  "Arizona Diamondbacks": "ARI", "Atlanta Braves": "ATL", "Baltimore Orioles": "BAL",
  "Chicago Cubs": "CHC", "Chicago White Sox": "CWS", "Cincinnati Reds": "CIN",
  "Cleveland Guardians": "CLE", "Colorado Rockies": "COL", "Houston Astros": "HOU",
  "Kansas City Royals": "KC", "Los Angeles Angels": "LAA", "Los Angeles Dodgers": "LAD",
  "Miami Marlins": "MIA", "Milwaukee Brewers": "MIL", "Minnesota Twins": "MIN",
  "New York Mets": "NYM", "New York Yankees": "NYY", "Oakland Athletics": "OAK",
  "Philadelphia Phillies": "PHI", "Pittsburgh Pirates": "PIT", "San Diego Padres": "SD",
  "San Francisco Giants": "SF", "Seattle Mariners": "SEA", "St. Louis Cardinals": "STL",
  "Tampa Bay Rays": "TB", "Texas Rangers": "TEX", "Toronto Blue Jays": "TOR",
  "Washington Nationals": "WSH",
  "Arizona Cardinals": "ARI", "Atlanta Falcons": "ATL", "Baltimore Ravens": "BAL",
  "Buffalo Bills": "BUF", "Carolina Panthers": "CAR", "Cincinnati Bengals": "CIN",
  "Cleveland Browns": "CLE", "Denver Broncos": "DEN", "Green Bay Packers": "GB",
  "Indianapolis Colts": "IND", "Jacksonville Jaguars": "JAX", "Kansas City Chiefs": "KC",
  "Las Vegas Raiders": "LV", "Los Angeles Chargers": "LAC", "Los Angeles Rams": "LAR",
  "Miami Dolphins": "MIA", "Minnesota Vikings": "MIN", "New England Patriots": "NE",
  "New Orleans Saints": "NO", "New York Giants": "NYG", "New York Jets": "NYJ",
  "Pittsburgh Steelers": "PIT", "San Francisco 49ers": "SF", "Seattle Seahawks": "SEA",
  "Tampa Bay Buccaneers": "TB", "Tennessee Titans": "TEN", "Washington Commanders": "WAS",
};

function abbreviateTeam(fullName: string): string {
  return TEAM_ABBREV[fullName] || fullName;
}

/** Normalizes a player name for cross-source matching (Odds API <-> DK pool). */
export function normalizePropPlayerName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "")
    .replace(/[^a-z\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveTeams(props: ParsedProp[], homeTeam: string, awayTeam: string, playerTeamMap?: Map<string, string>): void {
  const homeAbbr = abbreviateTeam(homeTeam);
  const awayAbbr = abbreviateTeam(awayTeam);
  for (const prop of props) {
    const knownTeam = playerTeamMap?.get(normalizePropPlayerName(prop.playerName));
    if (knownTeam) {
      prop.team = knownTeam;
      prop.opponent = knownTeam === homeAbbr ? awayAbbr : knownTeam === awayAbbr ? homeAbbr : "";
    }
    // Unresolved players keep team "" and the matchup in gameInfo.
  }
}

/** SharpAPI path: one paged pull per league covers every upcoming game, at no per-event cost. */
async function fetchAllSharpPropsForSport(sport: string, maxEvents: number, playerTeamMap?: Map<string, string>): Promise<ParsedProp[]> {
  const events = (await fetchSharpPropEvents(sport))
    .sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time))
    .slice(0, Math.max(maxEvents, 15));
  const allProps: ParsedProp[] = [];
  for (const ev of events) {
    const props = propsFromBookmakers(sport, ev.bookmakers as OddsBookmaker[], ev.home_team, ev.away_team, ev.commence_time);
    resolveTeams(props, ev.home_team, ev.away_team, playerTeamMap);
    allProps.push(...props);
  }
  console.log(`[SharpAPI] ${sport}: ${allProps.length} props from ${events.length} event(s)`);
  return allProps;
}

export async function fetchAllPropsForSport(sport: string, maxEvents: number = 3, playerTeamMap?: Map<string, string>): Promise<ParsedProp[]> {
  if (sharpApiEnabled()) return fetchAllSharpPropsForSport(sport, maxEvents, playerTeamMap);
  const events = await getEvents(sport);
  if (events.length === 0) {
    console.log(`[OddsAPI] No events found for ${sport}`);
    return [];
  }

  const upcomingEvents = events
    .filter(e => new Date(e.commence_time) > new Date())
    .sort((a, b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime())
    .slice(0, maxEvents);

  if (upcomingEvents.length === 0) {
    console.log(`[OddsAPI] No upcoming events for ${sport}`);
    return [];
  }

  console.log(`[OddsAPI] Fetching props for ${upcomingEvents.length} ${sport} events`);

  const allProps: ParsedProp[] = [];
  for (const event of upcomingEvents) {
    try {
      const props = await getEventPlayerProps(sport, event.id, event.home_team, event.away_team, event.commence_time);
      resolveTeams(props, event.home_team, event.away_team, playerTeamMap);
      allProps.push(...props);
      console.log(`[OddsAPI] Got ${props.length} props from ${event.away_team} @ ${event.home_team}`);
      // The Odds API returns 429 when requests arrive too fast.
      await new Promise(r => setTimeout(r, 400));
    } catch (err) {
      console.error(`[OddsAPI] Error fetching props for event ${event.id}:`, err);
    }
  }

  return allProps;
}
