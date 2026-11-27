import { test } from "node:test";
import assert from "node:assert/strict";
import { findEdges, noVigOver, normalizeName, parseEventOdds, parseProjections, registerEdgeFinder, solveMean, poissonOverUnder, type BookProp, type PPLine, type EdgeTier } from "../server/edge-finder";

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
  registerEdgeFinder(f.app, { getTier: async () => "pro", now: () => now, loadLines: async () => { throw new Error("blocked"); }, loadProps: async () => [] });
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
