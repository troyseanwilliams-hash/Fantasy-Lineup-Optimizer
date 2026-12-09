import { test } from "node:test";
import assert from "node:assert/strict";
import { isTopPick, normalizePropTier, selectPropsForTier } from "../shared/prop-picks";

test("Top Pick needs a bigger edge with two books than with three or more", () => {
  assert.equal(isTopPick("2.5", 2), false);
  assert.equal(isTopPick("3.1", 2), true);
  assert.equal(isTopPick("2.1", 3), true);
  assert.equal(isTopPick("9", 1), false, "a single book has no independent consensus");
  assert.equal(isTopPick(null, 4), false);
});

test("plan names map to tiers", () => {
  assert.equal(normalizePropTier("pro", false), "guest");
  assert.equal(normalizePropTier("pro", true), "pro");
  assert.equal(normalizePropTier("star", true), "star");
  assert.equal(normalizePropTier("trial", true), "free");
});

// Sorted best value first, two sports.
const nba = [
  { id: 1, sport: "NBA", edge: "8.0", bookCount: 2 },
  { id: 2, sport: "NBA", edge: "5.0", bookCount: 2 },
  { id: 3, sport: "NBA", edge: "4.0", bookCount: 2 },
  { id: 4, sport: "NBA", edge: "1.0", bookCount: 2 },
];
const nhl = [
  { id: 5, sport: "NHL", edge: "6.0", bookCount: 2 },
  { id: 6, sport: "NHL", edge: "-1.0", bookCount: 2 },
];
const all = [...nba, ...nhl];

test("guests get one Free Pick per sport and see how many Top Picks are locked", () => {
  const r = selectPropsForTier(all, "guest");
  assert.deepEqual(r.props.map(p => p.id), [1, 5]);
  assert.ok(r.props.every(p => p.isFreePick));
  assert.equal(r.lockedCount, 4);
  assert.equal(r.lockedTopPicks, 2); // NBA ids 2 and 3
});

test("free accounts get two lines per sport; only the first is the Free Pick", () => {
  const r = selectPropsForTier(all, "free");
  assert.deepEqual(r.props.map(p => p.id), [1, 2, 5, 6]);
  assert.deepEqual(r.props.filter(p => p.isFreePick).map(p => p.id), [1, 5]);
  assert.equal(r.lockedTopPicks, 1);
});

test("Sharpshooter always sees every Top Pick, even past the per-sport limit", () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ id: 100 + i, sport: "NBA", edge: String(20 - i), bookCount: 2 }));
  const r = selectPropsForTier(many, "star");
  // Edges 20..7 are all Top Picks (>= 3 with two books).
  assert.equal(r.props.length, 14);
  assert.equal(r.lockedTopPicks, 0);
  assert.ok(r.props.every(p => !p.isFreePick));
});

test("Champion sees everything", () => {
  const r = selectPropsForTier(all, "pro");
  assert.equal(r.props.length, all.length);
  assert.equal(r.lockedCount, 0);
  assert.deepEqual(r.props.filter(p => p.isTopPick).map(p => p.id), [1, 2, 3, 5]);
});
