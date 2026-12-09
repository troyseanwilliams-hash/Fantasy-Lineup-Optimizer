import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sharpRowsToEvents, mapSharpMarket, fetchSharpPlayerProps, __resetSharpApiForTests, type SharpRow } from "../server/sharpapi";
import { rankPropPicks } from "../server/odds-api";
import { parseEventOdds } from "../server/odds-props-feed";

const base: SharpRow = {
  event_id: "ev1",
  league: "nba",
  home_team: "Dallas Mavericks",
  away_team: "Portland Trail Blazers",
  event_start_time: "2030-01-01T01:00:00Z",
  is_live: false,
  is_active: true,
};

function prop(book: string, player: string, market: string, side: "Over" | "Under", line: number, price: number, extra: Partial<SharpRow> = {}): SharpRow {
  return { ...base, sportsbook: book, player_name: player, market_type: market, selection: side, selection_type: side.toLowerCase(), line, odds_american: price, ...extra };
}

const rows: SharpRow[] = [
  prop("draftkings", "Cooper Flagg", "player_points", "Over", 24.5, -115),
  prop("draftkings", "Cooper Flagg", "player_points", "Under", 24.5, -105),
  prop("fanduel", "Cooper Flagg", "player_points", "Over", 24.5, -110),
  prop("fanduel", "Cooper Flagg", "player_points", "Under", 24.5, -110),
  prop("draftkings", "Cooper Flagg", "player_threes_made", "Over", 1.5, 120, { stat_category: "threes" }),
  prop("draftkings", "Cooper Flagg", "player_threes_made", "Under", 1.5, -150, { stat_category: "threes" }),
  // Live and unknown-market rows are dropped.
  prop("draftkings", "Live Guy", "player_points", "Over", 10.5, -110, { is_live: true }),
  prop("draftkings", "Odd Guy", "player_first_basket", "Over", 0.5, 900),
];

test("maps market slugs and stat categories onto Odds API keys", () => {
  assert.equal(mapSharpMarket({ market_type: "player_points" }), "player_points");
  assert.equal(mapSharpMarket({ market_type: "player_threes_made" }), "player_threes");
  assert.equal(mapSharpMarket({ market_type: "something_new", stat_category: "Passing Yards" }), "player_pass_yds");
  assert.equal(mapSharpMarket({ market_type: "anytime_touchdown_scorer" }), "player_anytime_td");
  assert.equal(mapSharpMarket({ market_type: "player_first_basket" }), null);
  assert.equal(mapSharpMarket({ market_type: "player_points_+_rebounds_+_assists" }), "player_points_rebounds_assists");
  assert.equal(mapSharpMarket({ market_type: "player_points_+_rebounds" }), "player_points_rebounds");
});

test("groups rows into one event with a bookmaker per sportsbook", () => {
  const events = sharpRowsToEvents(rows);
  assert.equal(events.length, 1);
  const ev = events[0];
  assert.equal(ev.id, "ev1");
  assert.equal(ev.home_team, "Dallas Mavericks");
  assert.deepEqual(ev.bookmakers.map(b => b.key).sort(), ["draftkings", "fanduel"]);
  const dk = ev.bookmakers.find(b => b.key === "draftkings")!;
  assert.deepEqual(dk.markets.map(m => m.key).sort(), ["player_points", "player_threes"]);
  const pts = dk.markets.find(m => m.key === "player_points")!;
  assert.deepEqual(pts.outcomes, [
    { name: "Over", description: "Cooper Flagg", price: -115, point: 24.5 },
    { name: "Under", description: "Cooper Flagg", price: -105, point: 24.5 },
  ]);
});

test("Prop Bets ranking reads the converted event unchanged", () => {
  const picks = rankPropPicks(sharpRowsToEvents(rows)[0].bookmakers as any);
  const pts = picks.find(p => p.marketKey === "player_points")!;
  assert.equal(pts.playerName, "Cooper Flagg");
  assert.equal(pts.line, 24.5);
  assert.equal(pts.bookCount, 2);
});

test("projection feed parser reads the converted event unchanged", () => {
  const parsed = parseEventOdds(sharpRowsToEvents(rows)[0])!;
  assert.equal(parsed.meta.id, "ev1");
  const flagg = parsed.players.find(p => p.normName === "cooper flagg")!;
  assert.equal(flagg.markets.player_points.line, 24.5);
  assert.equal(flagg.markets.player_points.book, "draftkings");
  assert.equal(flagg.markets.player_threes.overPrice, 120);
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  __resetSharpApiForTests();
  process.env.SHARPAPI_KEY = "sk_test";
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.SHARPAPI_KEY;
});

test("pages with the cursor, sends the key, and caches the pull", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    calls.push(url);
    assert.equal(init.headers["X-API-Key"], "sk_test");
    const u = new URL(url);
    assert.equal(u.searchParams.get("league"), "nba");
    // These filters returned no rows from SharpAPI, so they must not be sent.
    assert.equal(u.searchParams.get("is_live"), null);
    assert.equal(u.searchParams.get("market"), null);
    const second = u.searchParams.get("cursor") === "c2";
    const body = second
      ? { data: rows.slice(2, 4), pagination: { has_more: false } }
      : { data: rows.slice(0, 2), pagination: { has_more: true, next_cursor: "c2" } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "x-ratelimit-remaining": "10" } });
  }) as any;

  const got = await fetchSharpPlayerProps("NBA");
  assert.equal(got.length, 4);
  assert.equal(calls.length, 2);
  await fetchSharpPlayerProps("NBA");
  assert.equal(calls.length, 2, "second call is served from the cache");
});

test("keeps only pre-game, main-line player rows", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    data: [
      ...rows.slice(0, 2),
      { ...rows[0], player_name: undefined, market_type: "total_points" },
      { ...rows[0], is_alternate_line: true, line: 30.5 },
      { ...rows[0], is_live: true },
    ],
    pagination: { has_more: false },
  }), { status: 200 })) as any;
  const got = await fetchSharpPlayerProps("NBA");
  assert.equal(got.length, 2);
});

test("waits and retries once after a rate limit", async () => {
  let n = 0;
  globalThis.fetch = (async () => {
    n++;
    if (n === 1) return new Response(JSON.stringify({ code: "rate_limited" }), { status: 429, headers: { "retry-after": "0" } });
    return new Response(JSON.stringify({ data: rows.slice(0, 2), pagination: { has_more: false } }), { status: 200 });
  }) as any;
  const got = await fetchSharpPlayerProps("NBA");
  assert.equal(n, 2);
  assert.equal(got.length, 2);
});

test("returns nothing and caches nothing when the first request fails", async () => {
  let n = 0;
  globalThis.fetch = (async () => { n++; return new Response("{}", { status: 401 }); }) as any;
  assert.deepEqual(await fetchSharpPlayerProps("NBA"), []);
  assert.deepEqual(await fetchSharpPlayerProps("NBA"), []);
  assert.equal(n, 2, "a failed pull is retried rather than cached");
});

test("does nothing without a key", async () => {
  delete process.env.SHARPAPI_KEY;
  let n = 0;
  globalThis.fetch = (async () => { n++; return new Response("{}"); }) as any;
  assert.deepEqual(await fetchSharpPlayerProps("NBA"), []);
  assert.equal(n, 0);
});
