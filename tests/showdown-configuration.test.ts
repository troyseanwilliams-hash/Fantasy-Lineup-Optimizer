import assert from "node:assert/strict";
import test from "node:test";
import { applyConfigurationToShowdown } from "../server/showdown-configuration";

const player = (id: number, proj: number) => ({ id, projectedPoints: String(proj) }) as any;
const override = (playerId: number, o: Record<string, unknown>) => ({ playerId, customProjection: null, boostPercent: 0, isLocked: false, isExcluded: false, minExposure: null, maxExposure: null, ...o }) as any;
const players = [player(1, 20), player(2, 10), player(3, 8), player(4, 5)];

test("saved excludes, locks, projections, boosts and caps reach a Showdown request", () => {
  const input = { lockedFlexIds: [] as number[], excludedPlayerIds: [] as number[] } as any;
  applyConfigurationToShowdown(input, [
    override(1, { boostPercent: 10 }), override(2, { customProjection: "12.5", maxExposure: 40 }),
    override(3, { isExcluded: true }), override(4, { isLocked: true }),
  ], players);
  assert.deepEqual(input.excludedPlayerIds, [3]);
  assert.deepEqual(input.lockedFlexIds, [4]);
  assert.deepEqual(input.playerProjections, { "1": 22, "2": 12.5 });
  assert.deepEqual(input.perPlayerMaxExposure, { "2": 40 });
});

test("what the request sets explicitly wins over the saved configuration", () => {
  const input = { lockedCaptainId: 3, lockedFlexIds: [], excludedPlayerIds: [4], playerProjections: { "1": 30 }, perPlayerMaxExposure: { "2": 25 } } as any;
  applyConfigurationToShowdown(input, [
    override(3, { isExcluded: true }), override(4, { isLocked: true }), override(1, { customProjection: "5" }), override(2, { maxExposure: 60 }),
  ], players);
  assert.deepEqual(input.excludedPlayerIds, [4]); // captain lock beats saved exclude; request exclude beats saved lock
  assert.deepEqual(input.lockedFlexIds, []);
  assert.equal(input.playerProjections["1"], 30);
  assert.equal(input.perPlayerMaxExposure["2"], 25); // the stricter cap wins
});
