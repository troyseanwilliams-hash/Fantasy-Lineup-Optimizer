import assert from "node:assert/strict";
import test from "node:test";
import { PRESET_SCORING, scoreStats } from "../server/fantasy/scoring";
import { hasRealStats, lastFantasyWeek, scoringLabel } from "../server/fantasy/sleeper";

// Run with: npx tsx --test tests/fantasy-scoring.test.ts

// Jahmyr Gibbs' real 2026 Sleeper season projection; Sleeper's own totals are
// pts_ppr 331.4, pts_half_ppr 299.9, pts_std 268.4.
const gibbs = {
  gp: 18, rush_att: 255, rush_yd: 1251, rush_td: 12, rush_fd: 125.1, rush_2pt: 1,
  rec: 63, rec_yd: 533, rec_td: 3, rec_fd: 53.3, bonus_rec_rb: 63, fum_lost: 1,
  pts_std: 268.4, pts_half_ppr: 299.9, pts_ppr: 331.4, adp_ppr: 1.4,
};

test("league scoring reproduces Sleeper's PPR / half / standard totals", () => {
  assert.equal(scoreStats(gibbs, PRESET_SCORING.ppr), 331.4);
  assert.equal(scoreStats(gibbs, PRESET_SCORING.half), 299.9);
  assert.equal(scoreStats(gibbs, PRESET_SCORING.std), 268.4);
});

test("custom rules apply: first downs and RB reception bonus", () => {
  const s = { ...PRESET_SCORING.ppr, rush_fd: 0.5, bonus_rec_rb: 0.5 };
  assert.equal(scoreStats(gibbs, s), Math.round((331.4 + 125.1 * 0.5 + 63 * 0.5) * 100) / 100);
});

test("defense points-allowed brackets from an expected total", () => {
  const def = { sack: 3, int: 1, pts_allow: 13.4 };
  // 3 + 2 + bracket 7-13 (4)
  assert.equal(scoreStats(def, PRESET_SCORING.ppr), 9);
});

test("no scoring map falls back to Sleeper's PPR total", () => {
  assert.equal(scoreStats(gibbs, {}), 331.4);
});

test("ADP-only filler rows are ignored", () => {
  assert.equal(hasRealStats({ adp_ppr: 999, adp_std: 999, gp: 18 }), false);
  assert.equal(hasRealStats(gibbs), true);
});

test("league helpers", () => {
  assert.equal(lastFantasyWeek({ playoff_week_start: 15, playoff_teams: 6 }), 17);
  assert.equal(lastFantasyWeek({ playoff_week_start: 15, playoff_teams: 4, playoff_round_type: 1 }), 17);
  assert.equal(scoringLabel({ rec: 0.5, pass_td: 6 }, ["QB", "SUPER_FLEX"]), "Half PPR · 6pt pass TD · Superflex");
});
