import assert from "node:assert/strict";
import test from "node:test";
import {
  NFL_STADIUMS,
  getStadium,
  halveEffect,
  parseWindSpeed,
  summarizeGameWindow,
  weatherMultiplier,
  windBucket,
} from "../server/weather";

// Run with: npx tsx --test tests/weather.test.ts

const open = (windMph: number, extra: Partial<{ precipProb: number; precipType: "rain" | "snow" | null }> = {}) => ({
  windMph,
  precipProb: extra.precipProb ?? 0,
  precipType: extra.precipType ?? null,
  roof: "open" as const,
});

test("all 32 teams have a stadium, with DK/alias abbreviations resolving", () => {
  const teams = new Set(Object.keys(NFL_STADIUMS));
  assert.equal(teams.size, 32);
  assert.equal(getStadium("JAC")?.team, "JAX");
  assert.equal(getStadium("WSH")?.team, "WAS");
  assert.equal(getStadium("LA")?.team, "LAR");
  assert.equal(getStadium("LAR")?.roof, "dome");
  assert.equal(getStadium("DET")?.roof, "dome");
  assert.equal(getStadium("ARI")?.roof, "retractable");
  assert.equal(getStadium("GB")?.roof, "open");
});

test("wind buckets", () => {
  assert.equal(windBucket(9), "calm");
  assert.equal(windBucket(10), "10-15");
  assert.equal(windBucket(15), "10-15");
  assert.equal(windBucket(16), "16-25");
  assert.equal(windBucket(25), "16-25");
  assert.equal(windBucket(26), "25+");
});

test("wind multipliers by position", () => {
  for (const pos of ["QB", "WR", "TE"]) {
    assert.equal(weatherMultiplier(pos, open(12)), 0.97);
    assert.equal(weatherMultiplier(pos, open(20)), 0.93);
    assert.equal(weatherMultiplier(pos, open(30)), 0.82);
  }
  assert.equal(weatherMultiplier("RB", open(12)), 1.0);
  assert.equal(weatherMultiplier("RB", open(20)), 0.98);
  assert.equal(weatherMultiplier("RB", open(30)), 0.95);
  assert.equal(weatherMultiplier("K", open(20)), 0.93);
  assert.equal(weatherMultiplier("K", open(30)), 0.86);
  assert.equal(weatherMultiplier("DST", open(12)), 1.01);
  assert.equal(weatherMultiplier("DST", open(20)), 1.03);
  assert.equal(weatherMultiplier("DST", open(30)), 1.06);
  assert.equal(weatherMultiplier("WR", open(5)), 1.0);
});

test("precipitation adjustments and clamp", () => {
  const rain = weatherMultiplier("QB", open(5, { precipProb: 70, precipType: "rain" }));
  assert.ok(Math.abs(rain - 0.97) < 1e-9);
  assert.equal(weatherMultiplier("RB", open(5, { precipProb: 70, precipType: "rain" })), 1.0);
  assert.ok(Math.abs(weatherMultiplier("WR", open(5, { precipProb: 80, precipType: "snow" })) - 0.96) < 1e-9);
  assert.ok(Math.abs(weatherMultiplier("TE", open(5, { precipProb: 80, precipType: "snow" })) - 1.02) < 1e-9);
  // Below 60% precip → no precip effect.
  assert.equal(weatherMultiplier("QB", open(5, { precipProb: 50, precipType: "rain" })), 1.0);
  // 25+ wind + snow for WR = 0.82 · 0.96 = 0.787 — inside the clamp.
  const extreme = weatherMultiplier("WR", open(35, { precipProb: 90, precipType: "snow" }));
  assert.ok(extreme >= 0.75 && extreme <= 1.1);
});

test("dome and retractable roofs are neutral", () => {
  assert.equal(weatherMultiplier("QB", { windMph: 40, precipProb: 100, precipType: "snow", roof: "dome" }), 1.0);
  assert.equal(weatherMultiplier("K", { windMph: 30, precipProb: 0, precipType: null, roof: "retractable" }), 1.0);
  assert.equal(weatherMultiplier("QB", null), 1.0);
});

test("double-count guard halves the effect", () => {
  assert.ok(Math.abs(halveEffect(0.93) - 0.965) < 1e-9);
  assert.ok(Math.abs(halveEffect(1.06) - 1.03) < 1e-9);
});

test("NWS parsing: wind ranges take the upper value; game-window summary", () => {
  assert.equal(parseWindSpeed("10 to 15 mph"), 15);
  assert.equal(parseWindSpeed("7 mph"), 7);
  assert.equal(parseWindSpeed(""), 0);
  const ko = new Date("2026-12-06T18:00:00Z");
  const hour = (h: number, wind: string, pop: number, text: string) => ({
    startTime: new Date(ko.getTime() + h * 3600e3).toISOString(),
    endTime: new Date(ko.getTime() + (h + 1) * 3600e3).toISOString(),
    windSpeed: wind,
    probabilityOfPrecipitation: { value: pop },
    shortForecast: text,
    temperature: 31,
  });
  const s = summarizeGameWindow([hour(-1, "5 mph", 0, "Cloudy"), hour(0, "15 to 20 mph", 30, "Cloudy"), hour(1, "20 mph", 70, "Snow Showers"), hour(2, "20 mph", 70, "Snow")], ko)!;
  assert.equal(s.windMph, 20);
  assert.equal(s.precipProb, 70);
  assert.equal(s.precipType, "snow");
  assert.equal(s.temperatureF, 31);
});
