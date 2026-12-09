import { test } from "node:test";
import assert from "node:assert/strict";
import { attachLineupOwnership } from "../server/lineup-ownership";

test("copies slate ownership onto lineup players", () => {
  const results = [{ lineup: [{ id: 1, name: "A" }, { id: 2, name: "B" }] }];
  attachLineupOwnership(results, [
    { id: 1, ownershipProjection: 22.5 },
    { id: 2, ownershipProjection: 4 },
  ]);
  assert.deepEqual(
    results[0].lineup.map((p: any) => p.ownershipProjection),
    [22.5, 4],
  );
});

test("keeps ownership a player already carries", () => {
  const results = [{ lineup: [{ id: 1, ownershipProjection: 30 }] }];
  attachLineupOwnership(results, [{ id: 1, ownershipProjection: 5 }]);
  assert.equal((results[0].lineup[0] as any).ownershipProjection, 30);
});

test("leaves players with no known ownership alone", () => {
  const results = [{ lineup: [{ id: 9 }] }];
  attachLineupOwnership(results, [{ id: 1, ownershipProjection: 5 }]);
  assert.equal((results[0].lineup[0] as any).ownershipProjection, undefined);
});

test("ignores results without a lineup array", () => {
  const results: any[] = [{ lineup: null }, {}];
  assert.doesNotThrow(() => attachLineupOwnership(results, [{ id: 1, ownershipProjection: 5 }]));
});
