import assert from "node:assert/strict";
import test from "node:test";
import { solveLineup } from "../server/routes";
import type { Player, OptimizationConstraints } from "../shared/schema";
import { stackGameKey, type SimStackAlternative } from "../server/sim-game-stacks";
import { addNFLQuarterbackStacks } from "../server/nfl-qb-stacks";
import solver from "javascript-lp-solver";

const pool = ["BUF", "HOU", "DET", "NO"].flatMap((team, ti) =>
  ["QB", "RB", "RB", "WR", "WR", "WR", "TE", "DST"].map((position, pi) => ({
    id: ti * 8 + pi + 1, slateId: 1, name: `${team} ${pi}`, team, position,
    opponent: ["HOU", "BUF", "NO", "DET"][ti],
    gameInfo: ti < 2 ? "BUF @ HOU 1:00 PM ET" : "NO @ DET 1:00 PM ET",
    salary: position === "DST" ? 2500 : 5000,
    projectedPoints: String(ti < 2 ? 12 : 20), fppg: "12",
  })),
) as Player[];
const base = { slateId: 1, lockedPlayerIds: [], excludedPlayerIds: [], maxSalary: 50000, lineupCount: 1 } as OptimizationConstraints;
for (const keys of [["BUF-HOU"], ["DET-NO"], ["BUF-HOU", "DET-NO"]]) {
  test(`requires QB + catcher + bring-back from one selected game: ${keys}`, () => {
    const result = solveLineup(pool, { ...base, stackGameKeys: keys }, "NFL", "draftkings");
    assert.ok(!result.error, result.error);
    const qb = result.lineup.find(p => p.position === "QB")!;
    assert.ok(keys.includes(stackGameKey(qb.gameInfo)));
    assert.ok(result.lineup.some(p => p.team === qb.team && ["WR", "TE"].includes(p.position)));
    assert.ok(result.lineup.some(p => p.team === qb.opponent && ["RB", "WR", "TE"].includes(p.position)));
    assert.equal(result.lineup.length, 9);
    assert.ok(result.totalSalary <= 50000);
  });
}
test("impossible selected stack does not silently become unrestricted", () => {
  const result = solveLineup(pool, {
    ...base, stackGameKeys: ["BUF-HOU"],
    excludedPlayerIds: pool.filter(p => p.position === "QB" && ["BUF", "HOU"].includes(p.team)).map(p => p.id),
  }, "NFL", "draftkings");
  assert.ok(result.error);
});
test("exact-player stack alternative keeps every selected player together", () => {
  const alternatives: SimStackAlternative[] = [
    { kind: "players", playerIds: [1, 4, 12] },
  ];
  const result = solveLineup(pool, { ...base, stackAlternatives: alternatives }, "NFL", "draftkings");
  assert.ok(!result.error, result.error);
  assert.equal(result.stackChoiceIndex, 0);
  for (const playerId of alternatives[0].playerIds!) {
    assert.ok(result.lineup.some(player => player.id === playerId), `missing exact player ${playerId}`);
  }
});
test("game and exact-player favorites share one alternative selector", () => {
  const alternatives: SimStackAlternative[] = [
    { kind: "players", id: 101, name: "BUF player stack", playerIds: [1, 4, 12] },
    { kind: "game", id: 102, name: "Detroit game", gameKey: "DET-NO" },
  ];
  const result = solveLineup(pool, { ...base, stackAlternatives: alternatives }, "NFL", "draftkings");
  assert.ok(!result.error, result.error);
  assert.ok(result.stackChoiceIndex === 0 || result.stackChoiceIndex === 1);
  if (result.stackChoiceIndex === 0) {
    assert.equal(
      alternatives[0].playerIds!.every(id => result.lineup.some(player => player.id === id)),
      true,
    );
  } else {
    const quarterback = result.lineup.find(player => player.position === "QB")!;
    assert.equal(stackGameKey(quarterback.gameInfo), "DET-NO");
    assert.ok(result.lineup.some(player => player.team === quarterback.team && ["WR", "TE"].includes(player.position)));
    assert.ok(result.lineup.some(player => player.team === quarterback.opponent && ["RB", "WR", "TE"].includes(player.position)));
  }
});
test("unselected game child requirements do not block a feasible exact QB favorite", () => {
  const alternatives: SimStackAlternative[] = [
    { kind: "game", gameKey: "BUF-HOU" },
    { kind: "players", id: 103, name: "BUF QB/catcher", playerIds: [1, 4] },
  ];
  const result = solveLineup(pool, {
    ...base,
    lockedPlayerIds: [1],
    excludedPlayerIds: pool
      .filter(player => player.team === "HOU" && ["RB", "WR", "TE"].includes(player.position))
      .map(player => player.id),
    stackAlternatives: alternatives,
  }, "NFL", "draftkings");
  assert.ok(!result.error, result.error);
  assert.equal(result.stackChoiceIndex, 1);
  assert.ok(result.lineup.some(player => player.id === 1));
  assert.ok(result.lineup.some(player => player.id === 4));
});
for (const contestType of ["cash", "gpp"]) {
  for (const platform of ["draftkings", "fanduel", "yahoo"] as const) {
    test(`no game selection still pairs a QB with a WR/TE: ${contestType}/${platform}`, () => {
      const adversarial = pool.map(p => ({
        ...p,
        salary: platform === "yahoo" ? 15 : p.salary,
        position: platform === "yahoo" && p.position === "DST" ? "K" : p.position,
        projectedPoints: p.id === 1 ? "100" : p.team === "BUF" ? "0.1" : "20",
      }));
      const result = solveLineup(adversarial, {
        ...base, maxSalary: platform === "yahoo" ? 200 : 50000,
        contestType, stackGameKeys: [],
      }, "NFL", platform);
      assert.ok(!result.error, result.error);
      const qb = result.lineup.find(p => p.position === "QB")!;
      assert.equal(qb.id, 1);
      assert.ok(result.lineup.some(p => p.team === qb.team && ["WR", "TE"].includes(p.position)));
      assert.equal(result.lineup.length, 9);
    });
  }
}
test("a locked QB with every same-team catcher excluded is infeasible", () => {
  const result = solveLineup(pool, {
    ...base, lockedPlayerIds: [1],
    excludedPlayerIds: pool.filter(p => p.team === "BUF" && ["WR", "TE"].includes(p.position)).map(p => p.id),
  }, "NFL", "draftkings");
  assert.ok(result.error);
});

// Both Showdown paths optimize FLEX with a preselected captain.
function showdownModel(captainId: number, lockedIds: number[] = [], excludedIds: number[] = []) {
  const captain = pool.find(p => p.id === captainId)!;
  const flexPool = pool.filter(p => p.id !== captainId && !excludedIds.includes(p.id));
  const model: any = {
    optimize: "points", opType: "max", constraints: { size: { equal: 5 } },
    variables: {}, ints: {},
  };
  for (const p of flexPool) {
    model.variables[`p${p.id}`] = { points: p.position === "QB" ? 100 : Number(p.projectedPoints), size: 1, [`bound${p.id}`]: 1 };
    model.constraints[`bound${p.id}`] = lockedIds.includes(p.id) ? { equal: 1 } : { max: 1 };
    model.ints[`p${p.id}`] = 1;
  }
  addNFLQuarterbackStacks(model, flexPool, "NFL", captain);
  return { result: solver.Solve(model) as any, captain, flexPool };
}
for (const captainId of [1, 4, 2]) {
  test(`Showdown pairs all QBs when captain is ${pool[captainId - 1].position}`, () => {
    const { result, captain, flexPool } = showdownModel(captainId, [9]);
    assert.ok(result.feasible);
    const lineup = [captain, ...flexPool.filter(p => result[`p${p.id}`] > 0.5)];
    for (const qb of lineup.filter(p => p.position === "QB")) {
      assert.ok(lineup.some(p => p.team === qb.team && ["WR", "TE"].includes(p.position)));
    }
  });
}
test("Showdown QB captain cannot bypass missing catchers", () => {
  const exclusions = pool.filter(p => p.team === "BUF" && ["WR", "TE"].includes(p.position)).map(p => p.id);
  assert.equal(showdownModel(1, [], exclusions).result.feasible, false);
});
test("Showdown never selects two QBs from the same team", () => {
  const captain = { id: 100, team: "HOU", position: "WR" } as Player;
  const players = [
    { id: 101, team: "BUF", position: "QB" },
    { id: 102, team: "BUF", position: "QB" },
    { id: 103, team: "BUF", position: "WR" },
    { id: 104, team: "BUF", position: "TE" },
    { id: 105, team: "HOU", position: "RB" },
    { id: 106, team: "HOU", position: "WR" },
  ] as Player[];
  const model: any = {
    optimize: "points", opType: "max", constraints: { size: { equal: 5 } },
    variables: {}, ints: {},
  };
  for (const player of players) {
    model.variables[`p${player.id}`] = {
      points: player.position === "QB" ? 100 : 1,
      size: 1,
      [`bound${player.id}`]: 1,
    };
    model.constraints[`bound${player.id}`] = { max: 1 };
    model.ints[`p${player.id}`] = 1;
  }
  addNFLQuarterbackStacks(model, players, "NFL", captain);
  const result = solver.Solve(model) as any;
  assert.ok(result.feasible);
  assert.equal(
    players.filter(player => player.position === "QB" && result[`p${player.id}`] > 0.5).length,
    1,
  );
});
test("a QB captain excludes another QB from the same team", () => {
  const sameTeamQuarterback = { id: 100, team: "BUF", position: "QB" } as Player;
  const flexPool = [
    { id: 101, team: "BUF", position: "QB" },
    { id: 102, team: "BUF", position: "WR" },
  ] as Player[];
  const model: any = {
    optimize: "points",
    opType: "max",
    constraints: { size: { equal: 1 } },
    variables: {
      p101: { points: 100, size: 1, bound101: 1 },
      p102: { points: 1, size: 1, bound102: 1 },
    },
    ints: { p101: 1, p102: 1 },
  };
  model.constraints.bound101 = { max: 1 };
  model.constraints.bound102 = { max: 1 };
  addNFLQuarterbackStacks(model, flexPool, "NFL", sameTeamQuarterback);
  const result = solver.Solve(model) as any;
  assert.ok(result.feasible);
  assert.ok(!(result.p101 > 0.5));
  assert.ok(result.p102 > 0.5);
});
test("distinct team names that sanitize alike keep separate QB caps", () => {
  const players = [
    { id: 201, team: "LA-R", position: "QB" },
    { id: 202, team: "LA R", position: "QB" },
    { id: 203, team: "LA-R", position: "WR" },
    { id: 204, team: "LA R", position: "WR" },
  ] as Player[];
  const model: any = {
    optimize: "points",
    opType: "max",
    constraints: { size: { equal: 4 } },
    variables: {},
    ints: {},
  };
  for (const player of players) {
    model.variables[`p${player.id}`] = { points: 1, size: 1, [`bound${player.id}`]: 1 };
    model.constraints[`bound${player.id}`] = { max: 1 };
    model.ints[`p${player.id}`] = 1;
  }
  addNFLQuarterbackStacks(model, players, "NFL");
  const result = solver.Solve(model) as any;
  assert.ok(result.feasible);
  assert.ok(result.p201 > 0.5);
  assert.ok(result.p202 > 0.5);
});
test("other sports do not receive NFL stacking constraints", () => {
  const model = { constraints: {}, variables: {} };
  addNFLQuarterbackStacks(model, pool, "NBA");
  assert.deepEqual(model.constraints, {});
});
for (const fixedCaptain of [false, true]) {
  test(`dual-position QB cannot count as their own catcher (captain=${fixedCaptain})`, () => {
    const qb = { id: 1, team: "BUF", position: "QB/TE" };
    const model: any = {
      optimize: "points", opType: "max",
      constraints: fixedCaptain ? {} : { locked: { equal: 1 } },
      variables: fixedCaptain ? {} : { p1: { points: 20, locked: 1 } },
      ints: fixedCaptain ? {} : { p1: 1 },
    };
    addNFLQuarterbackStacks(model, fixedCaptain ? [] : [qb], "NFL", fixedCaptain ? qb : undefined);
    assert.equal((solver.Solve(model) as any).feasible, false);
  });
}
test("rotateStackAlternative cycles through stacks and skips dead ones", async () => {
  const { rotateStackAlternative } = await import("../server/sim-game-stacks");
  const alts: SimStackAlternative[] = [{ kind: "game", gameKey: "BUF-HOU" }, { kind: "game", gameKey: "DET-NO" }, { kind: "players", playerIds: [1, 4] }];
  assert.deepEqual([0, 1, 2, 3].map(i => rotateStackAlternative(alts, i)!.index), [0, 1, 2, 0]);
  assert.deepEqual([0, 1, 2].map(i => rotateStackAlternative(alts, i, new Set([1]))!.index), [0, 2, 0]);
  assert.equal(rotateStackAlternative(alts, 0, new Set([0, 1])), null);
  assert.equal(rotateStackAlternative(alts.slice(0, 1), 0), null);
});

test("interleaveByStack spreads ranked candidates across stacks, keeping order within each", async () => {
  const { interleaveByStack } = await import("../server/sim-game-stacks");
  const ranked = [{ id: "a1", s: 0 }, { id: "a2", s: 0 }, { id: "a3", s: 0 }, { id: "b1", s: 1 }, { id: "x", s: undefined }, { id: "b2", s: 1 }];
  assert.deepEqual(interleaveByStack(ranked, c => c.s).map(c => c.id), ["a1", "b1", "x", "a2", "b2", "a3"]);
  const single = [{ id: "a1", s: 0 }, { id: "a2", s: 0 }];
  assert.deepEqual(interleaveByStack(single, c => c.s), single);
});

test("a rotated single stack still forces QB + catcher + bring-back from that game", () => {
  const result = solveLineup(pool, { ...base, stackGameKeys: ["BUF-HOU"], stackAlternatives: [{ kind: "game", gameKey: "BUF-HOU" }] } as any, "NFL", "draftkings");
  assert.ok(!result.error, result.error);
  const qb = result.lineup.find(p => p.position === "QB")!;
  assert.equal(stackGameKey(qb.gameInfo), "BUF-HOU"); // DET-NO projects higher, so only the forced stack explains this
});
