import { test } from "node:test";
import assert from "node:assert/strict";
import { selectSlateHistory } from "../server/winning-lineup-history";

const slates = [
  { id: 1, sport: "NFL", platform: "draftkings", startTime: "2026-11-29T18:00:00Z" },   // Sunday 1pm ET
  { id: 2, sport: "NFL", platform: "draftkings", startTime: "2026-12-01T01:15:00Z" },   // Monday 8:15pm ET (Tuesday UTC)
  { id: 3, sport: "NBA", platform: "draftkings", startTime: "2026-11-29T23:00:00Z" },
];

test("NFL history stamped with the load date still matches the game date via its slate", () => {
  const history = [
    { slateDate: "2026-11-26", slateId: 1 }, // loaded Thursday for the Sunday slate
    { slateDate: "2026-11-27", slateId: 1 },
    { slateDate: "2026-11-26", slateId: 99 }, // some other slate
  ];
  assert.equal(selectSlateHistory(history, slates, "NFL", "draftkings", "2026-11-29").length, 2);
});

test("late kickoff uses the Eastern date, not UTC", () => {
  const history = [{ slateDate: "2026-11-27", slateId: 2 }]; // Monday night game: 8:15pm ET Nov 30 = 01:15Z Dec 1
  assert.equal(selectSlateHistory(history, slates, "NFL", "draftkings", "2026-11-30").length, 1);
  assert.equal(selectSlateHistory(history, slates, "NFL", "draftkings", "2026-12-01").length, 0);
});

test("same-day sports are unchanged, and other platforms or sports are excluded", () => {
  const history = [
    { slateDate: "2026-11-29", slateId: 3 },
    { slateDate: "2026-11-29", slateId: 3, platform: "fanduel" },
    { slateDate: "2026-11-28", slateId: 3 },
  ];
  assert.equal(selectSlateHistory(history, slates, "NBA", "draftkings", "2026-11-29").length, 2);
  assert.equal(selectSlateHistory(history, slates, "NFL", "draftkings", "2026-11-29").length, 1);
});
