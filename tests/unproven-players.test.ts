import assert from "node:assert/strict";
import test from "node:test";
import { applyUnprovenGuard, hasNoScoringEvidence, recoveryKey, unprovenCandidates } from "../server/unproven-players";
import { __setPropFeedForTests, parseEventOdds } from "../server/odds-props-feed";
import { applyPropProjections } from "../server/prop-projections";

const p = (o: Partial<any>) => ({ name: "X", team: "CLE", position: "SF", salary: 3000, fppg: "0.0", projectedPoints: "12.0", ...o });

test("salary-guess projections with no DK average are zeroed (NBA, NHL, NFL)", () => {
  const out = applyUnprovenGuard([
    p({ name: "Zack Austin" }),                                                  // NBA $3,000 -> 12.0 guess
    p({ name: "Trent Miner", team: "COL", position: "G", salary: 8100, projectedPoints: "32.4" }),
  ], "NBA");
  assert.equal(out[0].projectedPoints, "0.0");
  const nhl = applyUnprovenGuard([p({ name: "Trent Miner", team: "COL", position: "G", salary: 8100, projectedPoints: "32.4" })], "NHL");
  assert.equal(nhl[0].projectedPoints, "0.0");
  const nfl = applyUnprovenGuard([p({ name: "Jake Browning", team: "LAC", position: "QB", salary: 4200, projectedPoints: "8.4" })], "NFL");
  assert.equal(nfl[0].projectedPoints, "0.0");
});

test("real FPPG from another slate replaces the guess", () => {
  const recovered = new Map([[recoveryKey("Frederik Andersen", "EDM"), 31.6]]);
  const out = applyUnprovenGuard([p({ name: "Frederik Andersen", team: "EDM", position: "G", salary: 7900, projectedPoints: "31.6" })], "NHL", recovered);
  assert.equal(out[0].projectedPoints, "31.6");
  assert.equal(out[0].fppg, "31.6");
});

test("players with a DK average, real projections, golf and soccer are untouched", () => {
  assert.equal(hasNoScoringEvidence("NBA", p({ fppg: "35.5", projectedPoints: "35.5" })), false);
  // lineups.com-style projection that is not the salary guess
  assert.equal(hasNoScoringEvidence("NBA", p({ projectedPoints: "18.3" })), false);
  assert.equal(hasNoScoringEvidence("GOLF", p({ position: "G", salary: 10800, projectedPoints: "43.2" })), false);
  assert.equal(hasNoScoringEvidence("SOCCER", p({ position: "F", salary: 8700, projectedPoints: "34.8" })), false);
  assert.equal(unprovenCandidates([p({ fppg: "20.1", projectedPoints: "20.1" })], "NBA").length, 0);
});

test("UNPROVEN_PLAYER_GUARD=0 turns the overlay off", () => {
  process.env.UNPROVEN_PLAYER_GUARD = "0";
  try {
    assert.equal(applyUnprovenGuard([p({})], "NBA")[0].projectedPoints, "12.0");
  } finally {
    delete process.env.UNPROVEN_PLAYER_GUARD;
  }
});

test("posted props lift a zeroed player back up, discounted", () => {
  const parsed = parseEventOdds({
    id: "e9", home_team: "Cleveland Cavaliers", away_team: "Utah Jazz", commence_time: new Date(Date.now() + 3600e3).toISOString(),
    bookmakers: [{
      key: "draftkings",
      markets: [
        { key: "player_points", outcomes: [
          { name: "Over", description: "Rookie Guard", price: -110, point: 9.5 },
          { name: "Under", description: "Rookie Guard", price: -110, point: 9.5 },
        ] },
        { key: "player_rebounds", outcomes: [{ name: "Over", description: "Rookie Guard", price: -110, point: 3.5 }] },
        { key: "player_assists", outcomes: [{ name: "Over", description: "Rookie Guard", price: -110, point: 2.5 }] },
      ],
    }],
  })!;
  __setPropFeedForTests("NBA", parsed.players, [parsed.meta]);
  const [zeroed] = applyUnprovenGuard([p({ name: "Rookie Guard" })], "NBA");
  assert.equal(zeroed.projectedPoints, "0.0");
  const [out] = applyPropProjections([zeroed as any], "NBA");
  assert.ok(Number(out.projectedPoints) > 0, "props should rescue the player");
  assert.equal((out as any).propBlendWeight, 1);
});
