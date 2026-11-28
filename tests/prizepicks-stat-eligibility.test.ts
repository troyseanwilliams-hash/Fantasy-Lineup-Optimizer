import { test } from "node:test";
import assert from "node:assert/strict";
import { statAppliesToPosition as ok } from "../server/prizepicks-stat-eligibility";

test("NFL: no pass yards for running backs, receivers, tight ends or defenses", () => {
  assert.equal(ok("NFL", "Pass Yards", "QB"), true);
  for (const pos of ["RB", "WR", "TE", "DST"]) assert.equal(ok("NFL", "Pass Yards", pos), false, pos);
  assert.equal(ok("NFL", "Rush Yards", "RB"), true);
  assert.equal(ok("NFL", "Rec Yards", "QB"), false);
  assert.equal(ok("NFL", "Rec Yards", "WR"), true);
  assert.equal(ok("NFL", "Fantasy Score", "RB"), true);
});
test("NHL: saves only for goalies; goals/assists/shots only for skaters", () => {
  assert.equal(ok("NHL", "Saves", "G"), true);
  assert.equal(ok("NHL", "Saves", "C"), false);
  assert.equal(ok("NHL", "Goals", "G"), false);
  assert.equal(ok("NHL", "Shots on Goal", "W"), true);
});
test("MLB and soccer", () => {
  assert.equal(ok("MLB", "Strikeouts", "SP"), true);
  assert.equal(ok("MLB", "Strikeouts", "OF"), false);
  assert.equal(ok("MLB", "Total Bases", "SP"), false);
  assert.equal(ok("MLB", "Total Bases", "1B"), true);
  assert.equal(ok("SOCCER", "Shots", "GK"), false);
});
test("multi-position, unknown position, and unrestricted sports", () => {
  assert.equal(ok("NFL", "Rec Yards", "RB/WR"), true);
  assert.equal(ok("NFL", "Pass Yards", ""), false);
  assert.equal(ok("NBA", "Points", "PG"), true);
  assert.equal(ok("GOLF", "Fantasy Score", "G"), true);
});
