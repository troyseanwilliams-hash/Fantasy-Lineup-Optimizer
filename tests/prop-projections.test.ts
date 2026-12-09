import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPropProjections,
  blendWithProp,
  expectedCountFromAnytime,
  nbaDkPoints,
  nflDkPoints,
  nhlSkaterDkPoints,
  normalCdf,
  poissonAtLeast,
  poissonMeanFromLine,
  yesProbability,
} from "../server/prop-projections";
import { __setPropFeedForTests, normalizePlayerName, parseEventOdds } from "../server/odds-props-feed";

// Run with: npx tsx --test tests/prop-projections.test.ts

const close = (actual: number, expected: number, tol = 0.02) =>
  assert.ok(Math.abs(actual - expected) <= tol, `expected ${expected} ± ${tol}, got ${actual}`);

test("NBA: DK points from a full set of lines (incl. DD probability)", () => {
  const lines = { points: 24.5, rebounds: 6.5, assists: 5.5, threes: 2.5, blocks: 0.5, steals: 1.5, turnovers: 2.5 };
  const r = nbaDkPoints(lines)!;
  assert.ok(r);
  // Linear part: 24.5 + 0.5·2.5 + 1.25·6.5 + 1.5·5.5 + 2·1.5 + 2·0.5 − 0.5·2.5 = 44.875
  const linear = 44.875;
  const p = (line: number) => 1 - normalCdf((9.5 - line) / Math.max(1.5, 0.35 * line));
  const [p1, p2, p3] = [p(24.5), p(6.5), p(5.5)];
  const pTD = p1 * p2 * p3;
  const pDD = p1 * p2 + p1 * p3 + p2 * p3 - 2 * pTD;
  close(r.points, linear + 1.5 * pDD + 3 * pTD, 1e-9);
  close(r.points, 45.04, 0.01);
  assert.deepEqual(r.imputed, []);
});

test("NBA: requires points and (rebounds or assists)", () => {
  assert.equal(nbaDkPoints({ points: 20 }), null);
  assert.equal(nbaDkPoints({ rebounds: 8, assists: 4 }), null);
  const r = nbaDkPoints({ points: 20, rebounds: 8 })!;
  assert.ok(r.imputed.includes("assists"));
});

test("NHL skater: goals from anytime price, assists from points, SOG/blocks Poisson", () => {
  const r = nhlSkaterDkPoints({ position: "W", sogLine: 3.5, pointsLine: 0.5, goalProb: 0.4, blocksLine: 0.5 })!;
  const eGoals = -Math.log(0.6); // 0.511
  const ePoints = Math.LN2; // P(≥1 point) = 0.5 ⇒ λ = ln 2
  const eAst = ePoints - eGoals;
  const eSog = poissonMeanFromLine(3.5); // ≈ 3.672
  close(eSog, 3.672, 0.005);
  const eBlk = Math.LN2;
  const expected = 8.5 * eGoals + 5 * eAst + 1.5 * eSog + 1.3 * eBlk +
    3 * poissonAtLeast(5, eSog) + 3 * poissonAtLeast(3, eBlk) + 3 * poissonAtLeast(3, eGoals);
  close(r.points, expected, 1e-9);
  close(r.points, 12.73, 0.01);
});

test("NHL skater: requires SOG and (points or goal)", () => {
  assert.equal(nhlSkaterDkPoints({ pointsLine: 0.5, goalProb: 0.3 }), null);
  assert.equal(nhlSkaterDkPoints({ sogLine: 2.5 }), null);
});

test("NFL WR: rec yards + receptions + anytime TD + 100-yd bonus", () => {
  const r = nflDkPoints({ position: "WR", recYds: 72.5, receptions: 5.5, tdProb: 0.4 })!;
  const bonus = 1 - normalCdf((100 - 72.5) / (0.3 * 72.5)); // ≈ 0.103
  const expected = 0.1 * 72.5 + 5.5 + 3 * bonus + 6 * -Math.log(0.6);
  close(r.points, expected, 1e-9);
  close(r.points, 16.12, 0.01);
  assert.equal(nflDkPoints({ position: "WR", receptions: 5.5 }), null, "needs a yardage market");
});

test("single-sided Yes price de-vig and Poisson anytime conversion", () => {
  close(yesProbability(+150)!, 0.4 * 0.94, 1e-9);
  close(expectedCountFromAnytime(0.5), Math.LN2, 1e-9);
});

test("blend guard rejects props outside 0.5–1.8× model and blends at w=0.5", () => {
  assert.equal(blendWithProp(20, { points: 9, imputed: [], markets: 3 }, 0.5), null);
  assert.equal(blendWithProp(20, { points: 37, imputed: [], markets: 3 }, 0.5), null);
  const b = blendWithProp(20, { points: 30, imputed: [], markets: 3 }, 0.5)!;
  close(b.blended, 25, 1e-9);
  const reduced = blendWithProp(20, { points: 30, imputed: ["rebounds"], markets: 2 }, 0.5)!;
  close(reduced.weight, 0.35, 1e-9);
});

test("name normalisation strips accents, punctuation and suffixes", () => {
  assert.equal(normalizePlayerName("Nikola Jokić"), "nikola jokic");
  assert.equal(normalizePlayerName("Michael Porter Jr."), "michael porter");
  assert.equal(normalizePlayerName("D'Angelo Russell"), "dangelo russell");
  assert.equal(normalizePlayerName("P.J. Washington"), normalizePlayerName("PJ Washington"));
  assert.equal(normalizePlayerName("Marvin Harrison Jr"), normalizePlayerName("Marvin Harrison"));
});

test("applyPropProjections blends NBA players from the feed cache", () => {
  const parsed = parseEventOdds({
    id: "e1", home_team: "Denver Nuggets", away_team: "Utah Jazz", commence_time: new Date(Date.now() + 3600e3).toISOString(),
    bookmakers: [{
      key: "draftkings",
      markets: [
        { key: "player_points", outcomes: [
          { name: "Over", description: "Nikola Jokic", price: -110, point: 27.5 },
          { name: "Under", description: "Nikola Jokic", price: -110, point: 27.5 },
        ] },
        { key: "player_rebounds", outcomes: [{ name: "Over", description: "Nikola Jokic", price: -115, point: 12.5 }] },
        { key: "player_assists", outcomes: [{ name: "Over", description: "Nikola Jokic", price: -105, point: 9.5 }] },
      ],
    }],
  })!;
  __setPropFeedForTests("NBA", parsed.players, [parsed.meta]);
  const pool = [{ name: "Nikola Jokić", team: "DEN", position: "C", projectedPoints: "55" }];
  const out = applyPropProjections(pool, "NBA") as any[];
  assert.ok(out[0].propProjection > 0);
  assert.notEqual(out[0].projectedPoints, "55");
  close(Number(out[0].projectedPoints), 0.5 * 55 + 0.5 * out[0].propProjection, 0.01);
});

import { normalInv, normalMeanFromLine, projectFromLines } from "../server/prop-projections";

test("normalInv inverts the normal CDF", () => {
  assert.ok(Math.abs(normalInv(0.5)) < 1e-9);
  assert.ok(Math.abs(normalInv(0.8413447) - 1) < 1e-4);
  assert.ok(Math.abs(normalInv(0.0227501) + 2) < 1e-4);
});

test("odds move the expected stat off the line, capped at 30–70%", () => {
  assert.equal(normalMeanFromLine(24.5, null, 7), 24.5);
  assert.equal(normalMeanFromLine(24.5, 0.5, 7), 24.5);
  const fav = normalMeanFromLine(24.5, 0.58, 7.35); // Over about −140
  assert.ok(fav > 25.8 && fav < 26.0, `fav ${fav}`);
  const capped = normalMeanFromLine(24.5, 0.95, 7.35);
  assert.ok(Math.abs(capped - (24.5 + 7.35 * normalInv(0.7))) < 1e-9, "P(over) clamps at 70%");
});

test("an NBA projection rises when the books lean over", () => {
  const lines = (overPrice: number, underPrice: number) => ({
    name: "X", normName: "x", eventId: "e", homeTeam: "", awayTeam: "", commenceTime: "",
    markets: {
      player_points: { line: 24.5, overPrice, underPrice, book: "draftkings" },
      player_rebounds: { line: 6.5, overPrice: -110, underPrice: -110, book: "draftkings" },
      player_assists: { line: 5.5, overPrice: -110, underPrice: -110, book: "draftkings" },
    },
  });
  const even = projectFromLines("NBA", "SF", lines(-110, -110) as any)!.points;
  const over = projectFromLines("NBA", "SF", lines(-150, +125) as any)!.points;
  assert.ok(over > even + 1, `even ${even}, over ${over}`);
});
