import assert from "node:assert/strict";
import test from "node:test";
import { solveLineup } from "../server/routes";
import { assignPlayersToSlots, getPlatformConfig } from "../shared/platform-config";
import type { OptimizationConstraints, Player } from "../shared/schema";

// Run with: npx tsx --test tests/dk-classic-sports.test.ts

function player(id: number, position: string, team: string, gameInfo: string, projectedPoints: number, salary = 5_000): Player {
  return {
    id,
    slateId: 1,
    name: `Fixture ${id}`,
    position,
    team,
    salary,
    projectedPoints: String(projectedPoints),
    fppg: String(projectedPoints),
    opponent: "",
    gameInfo,
    injuryStatus: null,
  } as Player;
}

const constraints = {
  slateId: 1,
  lockedPlayerIds: [],
  excludedPlayerIds: [],
  lineupCount: 1,
  maxSalary: 50_000,
  deterministicObjective: true,
} as OptimizationConstraints & { deterministicObjective: boolean };

test("NBA: dual-position players that the LP double-counts are repaired into a valid DK lineup", () => {
  const g1 = "AAA @ BBB 7:00 PM ET";
  const g2 = "CCC @ DDD 7:30 PM ET";
  // The 8 highest projections (3 PG, 2 SG/SF, PF, 2 C) satisfy every LP total
  // (G>=3, F>=3, ...) but cannot fill the DK F slot, so the solver must re-solve.
  const pool = [
    player(1, "PG", "AAA", g1, 60),
    player(2, "PG", "BBB", g1, 59),
    player(3, "PG", "CCC", g2, 58),
    player(4, "SG/SF", "AAA", g1, 57),
    player(5, "SG/SF", "DDD", g2, 56),
    player(6, "PF", "BBB", g1, 55),
    player(7, "C", "CCC", g2, 54),
    player(8, "C", "DDD", g2, 53),
    player(9, "SF", "AAA", g1, 20),
    player(10, "SG", "BBB", g1, 19),
    player(11, "PF", "DDD", g2, 18),
  ];
  const result = solveLineup(pool, constraints, "NBA", "draftkings", undefined, { timeoutMs: 2_000 });
  assert.ok(!result.error, result.error);
  assert.equal(result.lineup.length, 8);
  const config = getPlatformConfig("NBA", "draftkings");
  const slots = assignPlayersToSlots(result.lineup, config.slots, "NBA");
  assert.equal(Object.values(slots).filter(Boolean).length, 8, "every DK slot must be filled");
  assert.ok(result.totalSalary <= 50_000);
});

test("NHL DraftKings: lineup uses players from at least 3 teams", () => {
  const g1 = "AAA @ BBB 7:00 PM ET";
  const g2 = "CCC @ DDD 7:30 PM ET";
  // AAA and CCC have the best players at every position; without the 3-team
  // rule the optimizer would build the whole lineup from those two teams.
  const strong = (id: number, pos: string, team: string, game: string) => player(id, pos, team, game, 30 - id * 0.1);
  const weak = (id: number, pos: string, team: string, game: string) => player(id, pos, team, game, 5);
  const pool = [
    strong(1, "C", "AAA", g1), strong(2, "C", "CCC", g2), strong(3, "C", "AAA", g1),
    strong(4, "W", "AAA", g1), strong(5, "W", "CCC", g2), strong(6, "W", "AAA", g1), strong(7, "W", "CCC", g2),
    strong(8, "D", "AAA", g1), strong(9, "D", "CCC", g2), strong(10, "D", "AAA", g1),
    strong(11, "G", "CCC", g2),
    weak(20, "C", "BBB", g1), weak(21, "W", "BBB", g1), weak(22, "D", "DDD", g2), weak(23, "G", "BBB", g1), weak(24, "W", "DDD", g2),
  ];
  const result = solveLineup(pool, constraints, "NHL", "draftkings", undefined, { timeoutMs: 2_000 });
  assert.ok(!result.error, result.error);
  assert.equal(result.lineup.length, 9);
  const teams = new Set(result.lineup.map(p => p.team));
  assert.ok(teams.size >= 3, `expected 3+ teams, got ${Array.from(teams).join(",")}`);
  assert.equal(result.lineup.filter(p => p.position === "G").length, 1, "exactly one goalie");
});

test("DK classic CSV headers match DraftKings upload order", () => {
  const header = (sport: string) => getPlatformConfig(sport, "draftkings").slots.map(s => s.replace(/\d+$/, "")).join(",");
  assert.equal(header("NBA"), "PG,SG,SF,PF,C,G,F,UTIL");
  assert.equal(header("NFL"), "QB,RB,RB,WR,WR,WR,TE,FLEX,DST");
  assert.equal(header("NHL"), "C,C,W,W,W,D,D,G,UTIL");
  assert.equal(header("GOLF"), "G,G,G,G,G,G");
  assert.equal(header("SOCCER"), "F,F,M,M,D,D,GK,UTIL");
});
