import assert from "node:assert/strict";
import test from "node:test";
import { americanToDecimal, rankPropPicks } from "../server/odds-api";

// Run with: npx tsx --test tests/prop-value-picks.test.ts

const book = (key: string, outcomes: Array<[string, string, number, number]>, market = "player_points") => ({
  key, title: key, last_update: "",
  markets: [{ key: market, last_update: "", outcomes: outcomes.map(([name, description, point, price]) => ({ name, description, point, price })) }],
});

test("american to decimal", () => {
  assert.equal(americanToDecimal(100), 2);
  assert.equal(americanToDecimal(-200), 1.5);
});

test("a book paying above the consensus is the pick, with positive EV", () => {
  const picks = rankPropPicks([
    book("DraftKings", [["Over", "Jalen Brunson", 26.5, -110], ["Under", "Jalen Brunson", 26.5, -110]]),
    book("FanDuel", [["Over", "Jalen Brunson", 26.5, -112], ["Under", "Jalen Brunson", 26.5, -108]]),
    book("BetMGM", [["Over", "Jalen Brunson", 26.5, -110], ["Under", "Jalen Brunson", 26.5, -110]]),
    book("Caesars", [["Over", "Jalen Brunson", 26.5, +115], ["Under", "Jalen Brunson", 26.5, -140]]),
  ]);
  assert.equal(picks.length, 1);
  const p = picks[0];
  assert.equal(p.pick, "Over");
  assert.equal(p.bestBook, "Caesars");
  assert.equal(p.bestPrice, 115);
  assert.equal(p.bookCount, 4);
  assert.ok(p.edge > 0.03, `edge ${p.edge}`); // about +4.7%
  assert.ok(p.fairProb > 0.47 && p.fairProb < 0.52);
});

test("a single book never shows positive EV (the vig)", () => {
  const [p] = rankPropPicks([book("DraftKings", [["Over", "A B", 0.5, -150], ["Under", "A B", 0.5, +120]])]);
  assert.ok(p.edge < 0);
  assert.equal(p.bookCount, 1);
});

test("uses the line most books quote and ignores one-sided alt lines", () => {
  const picks = rankPropPicks([
    book("DraftKings", [["Over", "C D", 5.5, -110], ["Under", "C D", 5.5, -110], ["Over", "C D", 7.5, +200]]),
    book("FanDuel", [["Over", "C D", 5.5, -105], ["Under", "C D", 5.5, -115]]),
    book("BetMGM", [["Over", "C D", 6.5, -110], ["Under", "C D", 6.5, -110]]),
  ]);
  assert.equal(picks.length, 1);
  assert.equal(picks[0].line, 5.5);
  assert.equal(picks[0].bookCount, 2);
});

test("one pick per player and market, sorted best value first", () => {
  const picks = rankPropPicks([
    book("DraftKings", [["Over", "E F", 3.5, -110], ["Under", "E F", 3.5, -110], ["Over", "G H", 1.5, -110], ["Under", "G H", 1.5, -110]]),
    book("FanDuel", [["Over", "E F", 3.5, -110], ["Under", "E F", 3.5, -110], ["Over", "G H", 1.5, +130], ["Under", "G H", 1.5, -160]]),
  ]);
  assert.equal(picks.length, 2);
  assert.equal(picks[0].playerName, "G H");
  assert.ok(picks[0].edge >= picks[1].edge);
});
