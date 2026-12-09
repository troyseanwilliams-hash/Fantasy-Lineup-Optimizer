import { test } from "node:test";
import assert from "node:assert/strict";
import { latestWindowStart, findEdges, noVigOver, normalizeName, parseEventOdds, parseProjections, registerEdgeFinder, solveMean, poissonOverUnder, type BookProp, type PPLine, type EdgeTier } from "../server/edge-finder";

const now = new Date("2026-11-27T20:00:00Z");
const start = "2026-11-28T00:30:00Z";
const pp = (o: Partial<PPLine> = {}): PPLine => ({ id: "1", sport: "NBA", player: "Sample Guard", team: "AAA", stat: "points", line: 23.5, oddsType: "standard", startTime: start, ...o });
const bk = (o: Partial<BookProp> = {}): BookProp => ({ sport: "NBA", player: "Sample Guard", stat: "points", point: 25.5, overPrice: -110, underPrice: -110, startTime: start, ...o });

test("no-vig and solver", () => {
  assert.ok(Math.abs(noVigOver(-110, -110) - 0.5) < 1e-9);
  const m = solveMean(25.5, 0.5);
  const [o] = poissonOverUnder(25.5, m);
  assert.ok(Math.abs(o - 0.5) < 1e-6);
});
test("names", () => assert.equal(normalizeName("Nikola Jokić Jr."), "nikola jokic"));
test("edge found, none when level, filters apply", () => {
  assert.equal(findEdges([pp()], [bk()], now)[0]?.side, "Over");
  assert.equal(findEdges([pp({ line: 27.5 })], [bk()], now)[0]?.side, "Under");
  assert.equal(findEdges([pp({ line: 25.5 })], [bk()], now).length, 0);
  assert.equal(findEdges([pp({ oddsType: "goblin" })], [bk()], now).length, 0);
  assert.equal(findEdges([pp({ startTime: "2026-11-27T19:00:00Z" })], [bk()], now).length, 0);
  assert.equal(findEdges([pp({ line: 15.5 })], [bk()], now).length, 0);
});
test("parsers", () => {
  assert.equal(parseEventOdds("NBA", start, { bookmakers: [{ markets: [{ key: "player_points", outcomes: [
    { name: "Over", description: "A B", price: -120, point: 20.5 }, { name: "Under", description: "A B", price: 100, point: 20.5 }] }] }] }).length, 1);
  assert.equal(parseProjections("NBA", { data: [{ id: "1", attributes: { stat_type: "Points", line_score: "9.5", status: "pre_game", start_time: start }, relationships: { new_player: { data: { id: "p" } } } }], included: [{ type: "new_player", id: "p", attributes: { display_name: "X", team: "T" } }] }).length, 1);
});

function fakeApp() {
  const routes: Record<string, Function> = {};
  return { app: { get: (p: string, h: Function) => { routes[p] = h; } } as any, call: async (path: string, tier: EdgeTier = "free") => {
    let body: any; let status = 200;
    const res: any = { status(c: number) { status = c; return res; }, json(b: any) { body = b; return res; } };
    await routes["/api/edge-finder/:sport"]({ params: { sport: path } }, res);
    return { status, body };
  } };
}

test("route gates by tier, caches, and survives feed errors", async () => {
  let loads = 0;
  const { app, call } = fakeApp();
  let tier: EdgeTier = "free";
  registerEdgeFinder(app, { getTier: async () => tier, now: () => now, loadLines: async () => { loads++; return [pp(), pp({ id: "2", player: "Two", line: 23.5 })]; }, loadProps: async () => [bk(), bk({ player: "Two" })] });
  let r = await call("NBA");
  assert.equal(r.body.edges.length, 1); assert.equal(r.body.lockedCount, 1); assert.equal(r.body.beta, true);
  tier = "guest"; r = await call("NBA");
  assert.equal(r.body.edges.length, 0); assert.equal(loads, 1); // cached
  tier = "star"; r = await call("NBA");
  assert.equal(r.body.edges.length, 2);
  assert.equal((await call("MLB")).status, 400);
  const f = fakeApp();
  registerEdgeFinder(f.app, { getTier: async () => "pro", now: () => now, loadLines: async () => [], loadProps: async () => { throw new Error("quota exhausted"); } });
  const bad = await f.call("NHL");
  assert.equal(bad.body.feedOk, false); assert.equal(bad.body.edges.length, 0);
});

test("test mode: non-admins get 404 and no feed call; admins get data; fails closed", async () => {
  let loads = 0;
  const { app, call } = fakeApp();
  let admin = false;
  registerEdgeFinder(app, { adminOnly: true, isAdmin: async () => admin, getTier: async () => "pro", now: () => now,
    loadLines: async () => { loads++; return [pp()]; }, loadProps: async () => [bk()] });
  let r = await call("NBA");
  assert.equal(r.status, 404); assert.equal(loads, 0); assert.equal(r.body.edges, undefined);
  admin = true; r = await call("NBA");
  assert.equal(r.status, 200); assert.equal(r.body.edges.length, 1);
  const f = fakeApp();
  registerEdgeFinder(f.app, { adminOnly: true, getTier: async () => "pro", now: () => now, loadLines: async () => [pp()], loadProps: async () => [bk()] });
  assert.equal((await f.call("NBA")).status, 404); // no isAdmin supplied => closed
});

test("multi-book: consensus, best lines, outlier and advice", () => {
  const books = [
    bk({ book: "DraftKings", point: 25.5, overPrice: -110, underPrice: -110 }),
    bk({ book: "Caesars", point: 25.5, overPrice: -105, underPrice: -115 }),
    bk({ book: "FanDuel", point: 26.5, overPrice: -110, underPrice: -110 }),
    bk({ book: "BetMGM", point: 25.5, overPrice: -115, underPrice: -105 }),
    bk({ book: "StaleBook", point: 28.5, overPrice: -110, underPrice: -110 }),
  ];
  const r = findEdges([pp()], books, now).find((x) => x.type === "dfs")!;
  assert.equal(r.side, "Over");
  assert.equal(r.bookCount, 5);
  assert.equal(r.bookPoint, 25.5);                 // median, not dragged by the stale 28.5
  assert.deepEqual(r.outliers.sort(), ["FanDuel", "StaleBook"]);
  assert.equal(r.bestOver?.point, 25.5);
  assert.equal(r.bestOver?.book, "Caesars");       // lowest line, then best Over price (-105)
  assert.equal(r.bestUnder?.book, "StaleBook");    // highest line
  assert.match(r.advice, /Over 23\.5 Points on PrizePicks/);
  assert.match(r.advice, /Caesars/);
});

test("multi-book parse keeps one row per book", () => {
  const mk = (title: string, price: number) => ({ title, markets: [{ key: "player_points", outcomes: [
    { name: "Over", description: "A B", price, point: 20.5 }, { name: "Under", description: "A B", price: -110, point: 20.5 }] }] });
  const rows = parseEventOdds("NBA", start, { bookmakers: [mk("DraftKings", -110), mk("Caesars", -105)] });
  assert.deepEqual(rows.map((r) => r.book).sort(), ["Caesars", "DraftKings"]);
});

test("mixed sites: best DFS line wins, others listed; sportsbook value detected; DFS rows are never used as reference", () => {
  const sb = (book: string, point: number, o: number, u: number) => bk({ book, point, overPrice: o, underPrice: u, kind: "sportsbook" });
  const dfs = (book: string, point: number) => bk({ book, point, overPrice: 0, underPrice: 0, kind: "dfs" });
  const rows = [sb("DraftKings", 25.5, -110, -110), sb("Caesars", 25.5, -110, -110), sb("FanDuel", 25.5, -110, -110), sb("BetMGM", 25.5, -110, -110),
    sb("SoftBook", 25.5, 125, -145), dfs("Underdog", 24.5), dfs("PrizePicks", 23.5)];
  const res = findEdges([], rows, now);
  const play = res.find((r) => r.type === "dfs")!;
  assert.equal(play.site, "PrizePicks");                       // lowest Over line is best
  assert.equal(play.alsoOn[0].site, "Underdog");
  const value = res.find((r) => r.type === "sportsbook")!;
  assert.equal(value.site, "SoftBook"); assert.equal(value.side, "Over"); assert.ok((value.evPct ?? 0) > 3);
  assert.ok(res.every((r, i) => i === 0 || res[i - 1].edgePts >= r.edgePts)); // ranked on one yardstick
});

test("parse: DFS rows keep only the line and are tagged; alternates skipped", () => {
  const rows = parseEventOdds("NBA", start, { bookmakers: [
    { key: "prizepicks", title: "PrizePicks", markets: [{ key: "player_points", outcomes: [{ name: "Over", description: "A B", price: -110, point: 20.5 }] }, { key: "player_points_alternate", outcomes: [{ name: "Over", description: "A B", price: -110, point: 15.5 }] }] },
    { key: "draftkings", title: "DraftKings", markets: [{ key: "player_points", outcomes: [{ name: "Over", description: "A B", price: -110, point: 20.5 }] }] },
  ] });
  assert.equal(rows.length, 1); assert.equal(rows[0].kind, "dfs"); // one-sided sportsbook row dropped
});

test("schedule: windows resolve correctly in ET across DST", () => {
  // 2026-11-27 is EST (UTC-5): 15:00 ET = 20:00Z. 10:00 ET falls back to previous day's 18:00 ET (23:00Z).
  assert.equal(new Date(latestWindowStart(new Date("2026-11-27T20:30:00Z"))).toISOString(), "2026-11-27T20:00:00.000Z");
  assert.equal(new Date(latestWindowStart(new Date("2026-11-27T15:00:00Z"))).toISOString(), "2026-11-26T23:00:00.000Z");
  // 2026-07-01 is EDT (UTC-4): 11:00 ET = 15:00Z.
  assert.equal(new Date(latestWindowStart(new Date("2026-07-01T16:00:00Z"))).toISOString(), "2026-07-01T15:00:00.000Z");
});

test("schedule: one refresh per window, admin manual refresh honors gap and daily cap", async () => {
  let t = new Date("2026-11-27T20:05:00Z").getTime();
  let loads = 0;
  const { app } = fakeApp();
  const routes: Record<string, Function> = {};
  const capApp: any = { get: (p: string, h: Function) => { routes[p] = h; } };
  registerEdgeFinder(capApp, { adminOnly: false, isAdmin: async () => true, getTier: async () => "pro", now: () => new Date(t),
    loadLines: async () => { loads++; return [pp()]; }, loadProps: async () => [bk()] });
  const hit = async (q: any = {}) => { let body: any; await routes["/api/edge-finder/:sport"]({ params: { sport: "NBA" }, query: q }, { status() { return this; }, json(b: any) { body = b; } }); return body; };
  await hit(); await hit(); await hit();
  assert.equal(loads, 1);                              // many views, one refresh
  t += 5 * 60_000; await hit({ refresh: "1" });
  assert.equal(loads, 1);                              // manual blocked: under the 10 minute gap
  t += 6 * 60_000; await hit({ refresh: "1" });
  assert.equal(loads, 2);                              // manual allowed
  t += 25 * 60 * 60_000;                               // next ET day, past a window
  await hit(); assert.equal(loads, 3);                 // new window refreshes
  for (let i = 0; i < 5; i++) { t += 11 * 60_000; await hit({ refresh: "1" }); }
  const last = await hit({ refresh: "1" });
  assert.ok(last.refreshesToday <= last.refreshCap);   // cap holds
  assert.ok(loads <= 3 + 3);                           // 4/day cap minus the 1 already used today (+ rounding of window edge)
});

test("daily cap: never more than the cap in one ET day, even with repeated manual refreshes", async () => {
  let t = new Date("2026-11-27T16:05:00Z").getTime(); // 11:05 ET
  let loads = 0;
  const routes: Record<string, Function> = {};
  registerEdgeFinder({ get: (p: string, h: Function) => { routes[p] = h; } } as any, { isAdmin: async () => true, getTier: async () => "pro", now: () => new Date(t),
    loadLines: async () => { loads++; return [pp()]; }, loadProps: async () => [bk()] });
  for (let i = 0; i < 10; i++) {
    await routes["/api/edge-finder/:sport"]({ params: { sport: "NHL" }, query: { refresh: "1" } }, { status() { return this; }, json() {} });
    t += 11 * 60_000;
  }
  assert.equal(loads, 4);
});

test("a blocked direct PrizePicks feed (403) does not stop edges from the Odds API DFS rows", async () => {
  const { app, call } = fakeApp();
  const sb = (book: string) => bk({ book, kind: "sportsbook" });
  const rows = [sb("DraftKings"), sb("Caesars"), sb("FanDuel"), bk({ book: "PrizePicks", point: 23.5, overPrice: 0, underPrice: 0, kind: "dfs" })];
  registerEdgeFinder(app, { getTier: async () => "pro", now: () => now, loadLines: async () => { throw new Error("PrizePicks 403"); }, loadProps: async () => rows });
  const r = await call("NBA");
  assert.equal(r.body.feedOk, true);
  assert.equal(r.body.edges[0]?.site, "PrizePicks");
});

test("parseUnderdogLines keeps active, balanced, mapped NBA lines and tags the site", async () => {
  const { parseUnderdogLines } = await import("../server/edge-finder");
  const data = {
    players: [{ id: "p1", first_name: "Giannis", last_name: "Antetokounmpo", sport_id: "NBA" }, { id: "p2", first_name: "Connor", last_name: "McDavid", sport_id: "NHL" }],
    appearances: [{ id: "a1", player_id: "p1", match_id: 7 }, { id: "a2", player_id: "p2", match_id: 8 }],
    games: [{ id: 7, scheduled_at: "2026-12-10T00:30:00Z", status: "scheduled" }, { id: 8, scheduled_at: "2026-12-10T00:00:00Z", status: "scheduled" }],
    over_under_lines: [
      { id: "l1", status: "active", line_type: "balanced", stat_value: "27.5", over_under: { appearance_stat: { appearance_id: "a1", stat: "points" } } },
      { id: "l2", status: "active", line_type: "balanced", stat_value: "1.5", over_under: { appearance_stat: { appearance_id: "a1", stat: "three_points_made" } } },
      { id: "l3", status: "suspended", line_type: "balanced", stat_value: "11.5", over_under: { appearance_stat: { appearance_id: "a1", stat: "rebounds" } } },
      { id: "l4", status: "active", line_type: "balanced", stat_value: "2.5", over_under: { appearance_stat: { appearance_id: "a1", stat: "period_1_points" } } },
      { id: "l5", status: "active", line_type: "discounted", stat_value: "40.5", over_under: { appearance_stat: { appearance_id: "a1", stat: "pts_rebs_asts" } } },
      { id: "l6", status: "active", line_type: "balanced", stat_value: "3.5", over_under: { appearance_stat: { appearance_id: "a2", stat: "shots" } } },
    ],
  };
  const nba = parseUnderdogLines("NBA", data);
  assert.deepEqual(nba.map((l) => [l.stat, l.line, l.oddsType, l.site]), [["points", 27.5, "standard", "Underdog"], ["threes", 1.5, "standard", "Underdog"], ["pra", 40.5, "discounted", "Underdog"]]);
  assert.equal(nba[0].player, "Giannis Antetokounmpo");
  assert.deepEqual(parseUnderdogLines("NHL", data).map((l) => l.stat), ["shots"]);
});

test("Underdog targets are labeled with their site", () => {
  const r = findEdges([pp({ site: "Underdog" })], [bk()], now);
  assert.equal(r[0]?.site, "Underdog");
});
