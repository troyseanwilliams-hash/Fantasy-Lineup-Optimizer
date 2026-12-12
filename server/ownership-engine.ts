import type { Player, PlayerHistory } from "@shared/schema";
import type { PlayerStatsMap } from "./balldontlie-stats";
import { normalizeName } from "./balldontlie-stats";
import { storage } from "./storage";
import { suppliedOwnershipForPool, SUPPLIED_OWNERSHIP_LABEL, type OwnershipScope } from "./supplied-nfl-ownership";
// Fitted weights live in ./ownership-weights (not written here). Imported as a
// namespace so a missing/renamed DEFAULT export cannot break compilation;
// every field is read defensively with fallbacks to SPORT_CONFIGS below.
import * as ownershipWeightsModule from "./ownership-weights";

// Cache metadata only, never ownership/player results: projections and overrides
// can change between optimizer, ReSim, EV and UI requests.
const ownershipScopeCache = new Map<number, { expires: number; scope: OwnershipScope }>();
async function getOwnershipScope(slateId: number): Promise<OwnershipScope | undefined> {
  const cached = ownershipScopeCache.get(slateId);
  if (cached && cached.expires > Date.now()) return cached.scope;
  const slate = await storage.getSlate(slateId);
  if (!slate) {
    ownershipScopeCache.delete(slateId);
    return undefined;
  }
  const { id, sport, platform, startTime, isMain, draftGroupId, gameType } = slate;
  const scope = { id, sport, platform, startTime, isMain, draftGroupId, gameType };
  if (ownershipScopeCache.size >= 500) ownershipScopeCache.clear();
  ownershipScopeCache.set(slateId, { expires: Date.now() + 30_000, scope });
  return scope;
}

export type ContestType = "gpp_large" | "gpp_small" | "cash";

interface SportConfig {
  projectionWeight: number;
  salaryWeight: number;
  valueWeight: number;
  recencyWeight: number;
  consistencyWeight: number;
  starPowerWeight: number;
  stackTendency: number;
  softmaxTemperature: Record<ContestType, number>;
  ownershipCeiling: Record<ContestType, number>;
  ownershipFloor: number;
  positionChalkMultipliers: Record<string, number>;
}

// Legacy per-sport constants. Retained for (a) ceilings/floors, which are not
// part of the fitted-weights module, and (b) the fallback weight mapping when
// ownership-weights has no entry for a sport.
const SPORT_CONFIGS: Record<string, SportConfig> = {
  NBA: {
    projectionWeight: 0.30, salaryWeight: 0.15, valueWeight: 0.20, recencyWeight: 0.15,
    consistencyWeight: 0.05, starPowerWeight: 0.15, stackTendency: 0.8,
    softmaxTemperature: { gpp_large: 1.8, gpp_small: 1.4, cash: 0.9 },
    ownershipCeiling: { gpp_large: 40, gpp_small: 45, cash: 55 },
    ownershipFloor: 0.3,
    positionChalkMultipliers: { PG: 1.0, SG: 0.95, SF: 0.95, PF: 1.0, C: 1.05 },
  },
  NHL: {
    projectionWeight: 0.30, salaryWeight: 0.12, valueWeight: 0.22, recencyWeight: 0.15,
    consistencyWeight: 0.06, starPowerWeight: 0.15, stackTendency: 0.9,
    softmaxTemperature: { gpp_large: 1.9, gpp_small: 1.5, cash: 1.0 },
    ownershipCeiling: { gpp_large: 38, gpp_small: 42, cash: 50 },
    ownershipFloor: 0.3,
    positionChalkMultipliers: { C: 1.05, W: 1.0, D: 0.90, G: 1.10, UTIL: 0.95 },
  },
  NFL: {
    projectionWeight: 0.32, salaryWeight: 0.10, valueWeight: 0.18, recencyWeight: 0.10,
    consistencyWeight: 0.10, starPowerWeight: 0.20, stackTendency: 0.95,
    softmaxTemperature: { gpp_large: 2.0, gpp_small: 1.6, cash: 0.8 },
    ownershipCeiling: { gpp_large: 45, gpp_small: 50, cash: 60 },
    ownershipFloor: 0.2,
    positionChalkMultipliers: { QB: 1.15, RB: 1.0, WR: 0.95, TE: 0.90, DST: 1.05, FLEX: 0.95 },
  },
  MLB: {
    projectionWeight: 0.28, salaryWeight: 0.12, valueWeight: 0.25, recencyWeight: 0.15,
    consistencyWeight: 0.05, starPowerWeight: 0.15, stackTendency: 0.85,
    softmaxTemperature: { gpp_large: 1.7, gpp_small: 1.3, cash: 0.9 },
    ownershipCeiling: { gpp_large: 35, gpp_small: 40, cash: 50 },
    ownershipFloor: 0.3,
    positionChalkMultipliers: { P: 1.10, C: 0.90, "1B": 1.0, "2B": 0.95, "3B": 0.95, SS: 0.95, OF: 0.90 },
  },
  GOLF: {
    projectionWeight: 0.35, salaryWeight: 0.10, valueWeight: 0.20, recencyWeight: 0.20,
    consistencyWeight: 0.10, starPowerWeight: 0.05, stackTendency: 0,
    softmaxTemperature: { gpp_large: 2.2, gpp_small: 1.8, cash: 1.2 },
    ownershipCeiling: { gpp_large: 30, gpp_small: 35, cash: 45 },
    ownershipFloor: 0.2,
    positionChalkMultipliers: { G: 1.0 },
  },
  SOCCER: {
    projectionWeight: 0.30, salaryWeight: 0.12, valueWeight: 0.22, recencyWeight: 0.15,
    consistencyWeight: 0.08, starPowerWeight: 0.13, stackTendency: 0.6,
    softmaxTemperature: { gpp_large: 1.8, gpp_small: 1.4, cash: 0.9 },
    ownershipCeiling: { gpp_large: 35, gpp_small: 40, cash: 50 },
    ownershipFloor: 0.3,
    positionChalkMultipliers: { F: 1.05, M: 1.0, D: 0.90, GK: 1.0 },
  },
};

function getConfig(sport: string): SportConfig {
  return SPORT_CONFIGS[sport.toUpperCase()] || SPORT_CONFIGS.NBA;
}

// ---------------------------------------------------------------------------
// Effective fitted weights (new model). OWNERSHIP_MODEL_WEIGHTS is
// Record<sport, { weights, temperature }> with a DEFAULT fallback export.
// Field names inside `weights` are read through several aliases so the
// fitting pipeline may use either w_* or long-form names; SPORT_CONFIGS is
// the final fallback, mapped onto the new feature names exactly.
// ---------------------------------------------------------------------------
export interface ModelWeights {
  w_proj: number; w_value: number; w_salary: number;
  w_recency: number; w_consistency: number; w_star: number; w_context: number;
}

interface EffectiveModel {
  weights: ModelWeights;
  temperature: Record<ContestType, number>;
}

function pickNum(obj: Record<string, unknown> | undefined, keys: string[], fallback: number): number {
  if (obj) {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
  }
  return fallback;
}

function resolveModel(sport: string): EffectiveModel {
  const cfg = getConfig(sport);
  const wm = ownershipWeightsModule as unknown as Record<string, unknown>;
  const all = (wm["OWNERSHIP_MODEL_WEIGHTS"] || {}) as Record<string, Record<string, unknown>>;
  const rawEntry =
    (all[sport.toUpperCase()] as Record<string, unknown> | undefined) ??
    (all[sport] as Record<string, unknown> | undefined) ??
    (wm["DEFAULT"] as Record<string, unknown> | undefined) ??
    (wm["DEFAULT_OWNERSHIP_MODEL_WEIGHTS"] as Record<string, unknown> | undefined) ??
    (wm["DEFAULT_WEIGHTS"] as Record<string, unknown> | undefined) ??
    (wm["default"] as Record<string, unknown> | undefined);

  // Entry may be { weights, temperature } or a flat weights object.
  const weightsObj = (rawEntry?.["weights"] ?? rawEntry) as Record<string, unknown> | undefined;
  const tempObj = (rawEntry?.["temperature"] ?? rawEntry?.["temperatures"] ?? rawEntry?.["softmaxTemperature"]) as
    Record<string, unknown> | undefined;

  const weights: ModelWeights = {
    w_proj: pickNum(weightsObj, ["w_proj", "wProj", "proj", "projection", "projectionWeight", "projPct"], cfg.projectionWeight),
    w_value: pickNum(weightsObj, ["w_value", "wValue", "value", "valueWeight", "valuePct"], cfg.valueWeight),
    w_salary: pickNum(weightsObj, ["w_salary", "wSalary", "salary", "salaryWeight", "salaryPct"], cfg.salaryWeight),
    w_recency: pickNum(weightsObj, ["w_recency", "wRecency", "recency", "recencyWeight"], cfg.recencyWeight),
    w_consistency: pickNum(weightsObj, ["w_consistency", "wConsistency", "consistency", "consistencyWeight"], cfg.consistencyWeight),
    w_star: pickNum(weightsObj, ["w_star", "wStar", "star", "starPower", "starPowerWeight"], cfg.starPowerWeight),
    w_context: pickNum(weightsObj, ["w_context", "wContext", "context", "contextWeight"], 0.10),
  };
  const temperature: Record<ContestType, number> = {
    gpp_large: pickNum(tempObj, ["gpp_large"], cfg.softmaxTemperature.gpp_large),
    gpp_small: pickNum(tempObj, ["gpp_small"], cfg.softmaxTemperature.gpp_small),
    cash: pickNum(tempObj, ["cash"], cfg.softmaxTemperature.cash),
  };
  return { weights, temperature };
}

const OUT_STATUSES = new Set(["OUT", "INJ", "O", "IR", "SUS", "NA"]);

// Typical main-slate game counts. Fewer games concentrates the field on fewer players.
const TYPICAL_GAMES: Record<string, number> = { NFL: 12, NBA: 8, NHL: 6, MLB: 10 };

function slateSizeFactor(players: Player[], sport: string): number {
  const base = TYPICAL_GAMES[sport.toUpperCase()];
  if (!base) return 1;
  const teams = new Set(players.map(p => p.team)).size;
  const games = Math.max(1, Math.round(teams / 2));
  return Math.max(0.8, Math.min(1.4, Math.sqrt(base / games)));
}

// ---------------------------------------------------------------------------
// Slot groups. DK is the reference construction for v1 where platforms
// differ (shared/platform-config.ts). Slot labels below are normalized:
// repeated suffixes (C2, W3, OF2, P2, ...) collapse to the base slot, so
// plain repeated slots form ONE group whose count c_g is the repetition
// count; distinct eligibility sets never merge (e.g. NFL WR vs FLEX).
// Eligibility: any of the player's positions (slash-separated) matches the
// slot's accepted set; UTIL accepts every position.
// ---------------------------------------------------------------------------
const DK_SLOTS: Record<string, string[]> = {
  NBA: ["PG", "SG", "SF", "PF", "C", "G", "F", "UTIL"],
  NFL: ["QB", "RB", "RB", "WR", "WR", "WR", "TE", "FLEX", "DST"],
  NHL: ["C", "C", "W", "W", "W", "D", "D", "G", "UTIL"],
  MLB: ["P", "P", "C", "1B", "2B", "3B", "SS", "OF", "OF", "OF"],
  GOLF: ["G", "G", "G", "G", "G", "G"],
  SOCCER: ["F", "F", "M", "M", "M", "D", "D", "GK"],
};

const ALL_POSITIONS = "*";

function acceptedPositions(slot: string, sport: string): string {
  const s = sport.toUpperCase();
  if (slot === "UTIL") return ALL_POSITIONS;
  if (slot === "FLEX") return "RB,WR,TE";
  if (slot === "G") {
    if (s === "NBA") return "PG,SG";
    if (s === "GOLF") return ALL_POSITIONS;
    return "G"; // NHL goalie
  }
  if (slot === "F" && s === "NBA") return "SF,PF";
  if (slot === "W" && s === "NHL") return "W,LW,RW";
  if (slot === "GK") return "GK,G";
  return slot;
}

interface SlotGroup { key: string; slots: string[]; count: number; accepted: Set<string> | null; }

function buildSlotGroups(sport: string): SlotGroup[] {
  const slots = DK_SLOTS[sport.toUpperCase()] || DK_SLOTS.NBA;
  const byKey = new Map<string, SlotGroup>();
  for (const slot of slots) {
    const acceptedStr = acceptedPositions(slot, sport.toUpperCase());
    const key = acceptedStr; // group by eligibility set
    const existing = byKey.get(key);
    if (existing) { existing.count += 1; existing.slots.push(slot); }
    else {
      byKey.set(key, {
        key, slots: [slot], count: 1,
        accepted: acceptedStr === ALL_POSITIONS ? null : new Set(acceptedStr.split(",")),
      });
    }
  }
  return Array.from(byKey.values());
}

function playerPositions(player: Player): string[] {
  return player.position.split("/").map(p => p.trim().toUpperCase()).filter(Boolean);
}

function primaryPosition(player: Player): string {
  return player.position.split("/")[0].trim().toUpperCase();
}

function isEligible(player: Player, group: SlotGroup): boolean {
  if (!group.accepted) return true;
  return playerPositions(player).some(pos => group.accepted!.has(pos));
}

// ---------------------------------------------------------------------------
// Per-player context features (computations carried over from the old
// model): injury factor, vacated-usage share, confirmed-starter bonus,
// hot-form-adjusted recency, consistency, star power. All are 0..1-ish
// features; injury enters the score as ln(factor) and factor 0 removes
// the player from every group (OUT zeroing).
// ---------------------------------------------------------------------------
interface PlayerContext {
  injuryFactor: number;
  recency: number;
  consistency: number;
  starPower: number;
  vacatedShare: number;
  starterBonus: number;
}

function injuryFactorFor(player: Player): number {
  const upperStatus = (player.injuryStatus || "").toUpperCase().trim();
  // OUT/IR: zeroed — excluded from ownership. Questionable: heavily
  // suppressed (0.15). Doubtful: near-zero (0.05). Probable: slight (0.90).
  return OUT_STATUSES.has(upperStatus) ? 0
    : upperStatus === "QUESTIONABLE" || upperStatus === "GTD" ? 0.15
    : upperStatus === "DOUBTFUL" ? 0.05
    : upperStatus === "PROBABLE" || upperStatus === "DTD" ? 0.90
    : 1.0;
}

function computeContexts(
  players: Player[],
  bdlStats?: PlayerStatsMap,
  historyMap?: Map<string, PlayerHistory[]>
): Map<number, PlayerContext> {
  const result = new Map<number, PlayerContext>();
  if (players.length === 0) return result;

  // Availability: production vacated by OUT teammates flows to the players left behind.
  const vacatedByTeam = new Map<string, number>();
  const teamTotals = new Map<string, number>();
  for (const p of players) {
    const pts = Number(p.fppg) || Number(p.projectedPoints) || 0;
    teamTotals.set(p.team, (teamTotals.get(p.team) || 0) + pts);
    if (OUT_STATUSES.has((p.injuryStatus || "").toUpperCase().trim())) {
      vacatedByTeam.set(p.team, (vacatedByTeam.get(p.team) || 0) + pts);
    }
  }
  const maxSalary = Math.max(...players.map(p => p.salary)) || 1;
  const anyConfirmed = players.some(p => p.isConfirmedStarter);
  const hasBDL = bdlStats && Object.keys(bdlStats).length > 0;
  const maxBDLFantasy = hasBDL ? Math.max(...Object.values(bdlStats!).map(s => s.fantasyScore), 1) : 1;

  for (const player of players) {
    const proj = Number(player.projectedPoints) || 0;
    let recencyScore = 0.5;
    let consistencyScore = 0.5;
    let hotFormMultiplier = 1;
    const key = normalizeName(player.name);
    if (historyMap) {
      const history = historyMap.get(key);
      if (history && history.length >= 2) {
        const recentProjs = history.slice(0, 5).map(h => Number(h.projectedPoints) || 0);
        const avg = recentProjs.reduce((a, b) => a + b, 0) / recentProjs.length;
        recencyScore = avg > 0 ? Math.min(1, proj / avg) : 0.5;
        // Past results: players who beat their projection lately draw extra attention.
        const scored = history.filter(h => h.actualPoints != null).slice(0, 3);
        if (scored.length >= 2) {
          const actualAvg = scored.reduce((a, h) => a + (Number(h.actualPoints) || 0), 0) / scored.length;
          const projAvg = scored.reduce((a, h) => a + (Number(h.projectedPoints) || 0), 0) / scored.length;
          if (projAvg > 0) {
            const hot = Math.max(0.7, Math.min(1.4, actualAvg / projAvg));
            hotFormMultiplier = 1 + (hot - 1) * 0.25;
          }
        }
        if (history.length >= 3) {
          const stdDev = Math.sqrt(recentProjs.reduce((sum, v) => sum + (v - avg) ** 2, 0) / recentProjs.length);
          const cv = avg > 0 ? stdDev / avg : 1;
          consistencyScore = Math.max(0, Math.min(1, 1 - cv));
        }
      }
    }

    let starPowerScore = 0;
    if (hasBDL) {
      const stats = bdlStats![key];
      if (stats) {
        starPowerScore = stats.fantasyScore / maxBDLFantasy * 0.5 + stats.starPower * 0.3 + stats.consistency * 0.2;
      }
    }

    const injuryFactor = injuryFactorFor(player);

    // Teammate-out bump: only players still active, cheaper players absorb more.
    const vacated = vacatedByTeam.get(player.team) || 0;
    const teamTotal = teamTotals.get(player.team) || 0;
    const rawVacatedShare = teamTotal > 0 ? vacated / teamTotal : 0;
    const cheapForTeam = player.salary <= maxSalary * 0.6 ? 1 : 0.4;
    const vacatedShare = injuryFactor === 0 ? 0 : rawVacatedShare * cheapForTeam;

    // Confirmed lineups: once any starters are confirmed, unconfirmed players
    // are less certain (old 1.05 / 0.93 multipliers, as additive bonuses).
    const starterBonus = player.isConfirmedStarter ? 0.05 : anyConfirmed ? -0.07 : 0;

    result.set(player.id, {
      injuryFactor,
      recency: Math.max(0, Math.min(1, recencyScore * hotFormMultiplier)),
      consistency: consistencyScore,
      starPower: Math.max(0, Math.min(1, starPowerScore)),
      vacatedShare: Math.max(0, Math.min(1, vacatedShare)),
      starterBonus,
    });
  }
  return result;
}

// Within-group percentile (0..1) with average ranks for ties.
function percentileMap(ids: number[], values: Map<number, number>): Map<number, number> {
  const out = new Map<number, number>();
  const n = ids.length;
  if (n === 0) return out;
  if (n === 1) { out.set(ids[0], 0.5); return out; }
  const sorted = [...ids].sort((a, b) => (values.get(a) || 0) - (values.get(b) || 0));
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && values.get(sorted[j + 1]) === values.get(sorted[i])) j++;
    const pct = ((i + j) / 2) / (n - 1);
    for (let k = i; k <= j; k++) out.set(sorted[k], pct);
    i = j + 1;
  }
  return out;
}

// Cap-and-redistribute (water-filling): cap over-ceiling players, spread the
// freed mass over uncapped players in proportion to their current values,
// repeat until stable (max 10 iterations). Preserves the group total.
function capAndRedistribute(values: Map<number, number>, ceiling: number): Map<number, number> {
  const out = new Map(values);
  for (let iter = 0; iter < 10; iter++) {
    let freed = 0;
    const capped = new Set<number>();
    for (const [id, v] of out) {
      if (v > ceiling) { freed += v - ceiling; out.set(id, ceiling); capped.add(id); }
    }
    if (freed <= 1e-9) break;
    const uncapped = Array.from(out.entries()).filter(([id]) => !capped.has(id));
    if (uncapped.length === 0) break;
    const uncappedTotal = uncapped.reduce((s, [, v]) => s + v, 0);
    for (const [id, v] of uncapped) {
      const add = uncappedTotal > 0 ? freed * (v / uncappedTotal) : freed / uncapped.length;
      out.set(id, v + add);
    }
  }
  return out;
}

// Floor pass in reverse: raise sub-floor players to the floor, taking the
// deficit from players above the floor in proportion to their excess, but
// never pushing a donor below the floor or above the ceiling. Best-effort:
// if the group cannot fund the floor, the shortfall is left as-is and the
// final per-player clamp decides.
function applyFloor(values: Map<number, number>, floor: number, ceiling: number, total: number): Map<number, number> {
  const out = new Map(values);
  for (let iter = 0; iter < 10; iter++) {
    let deficit = 0;
    for (const [id, v] of out) {
      if (v < floor) { deficit += floor - v; out.set(id, floor); }
    }
    if (deficit <= 1e-9) break;
    const donors = Array.from(out.entries()).filter(([, v]) => v > floor);
    const excessTotal = donors.reduce((s, [, v]) => s + (v - floor), 0);
    if (excessTotal <= 1e-9) break;
    const take = Math.min(deficit, excessTotal);
    let taken = 0;
    for (const [id, v] of donors) {
      const give = take * ((v - floor) / excessTotal);
      const nv = Math.max(floor, v - give);
      taken += v - nv;
      out.set(id, nv);
    }
    // Untaken deficit (rounding) is absorbed next iteration or by final clamp.
    if (taken <= 1e-9) break;
    void total; void ceiling;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Core per-group model (pre-calibration). Returns ownership per player id.
// Approximation note: for a group with c_g > 1 slots we use the standard
// industry approximation contribution_i = 100 * c_g * share_i (share_i from
// a single softmax draw). This is not sampling-without-replacement exact;
// the per-group ceiling cap step keeps any player at or under the ceiling.
// ---------------------------------------------------------------------------
export function predictOwnershipForPool(
  players: Player[],
  sport: string,
  contestType: ContestType,
  bdlStats?: PlayerStatsMap,
  historyMap?: Map<string, PlayerHistory[]>,
  opts?: { weights?: ModelWeights; temperature?: number }
): Map<number, number> {
  const totals = new Map<number, number>();
  const cfg = getConfig(sport);
  const model = resolveModel(sport);
  const w = opts?.weights ?? model.weights;
  const ceiling = cfg.ownershipCeiling[contestType];
  const floor = cfg.ownershipFloor;
  // Temperature convention kept from the old model (sharpness multiplier);
  // slateSizeFactor applies to it exactly as before.
  const temperature = (opts?.temperature ?? model.temperature[contestType]) * slateSizeFactor(players, sport);
  const contexts = computeContexts(players, bdlStats, historyMap);

  for (const p of players) totals.set(p.id, 0);

  for (const group of buildSlotGroups(sport)) {
    const eligible = players.filter(p =>
      isEligible(p, group) && (contexts.get(p.id)?.injuryFactor ?? 1) > 0);
    if (eligible.length === 0) continue;

    const ids = eligible.map(p => p.id);
    const projVals = new Map(eligible.map(p => [p.id, Number(p.projectedPoints) || 0]));
    const salaryVals = new Map(eligible.map(p => [p.id, p.salary]));
    const valueVals = new Map(eligible.map(p => [p.id, (Number(p.projectedPoints) || 0) / Math.max(p.salary / 1000, 0.1)]));
    const projPct = percentileMap(ids, projVals);
    const salaryPct = percentileMap(ids, salaryVals);
    const valuePct = percentileMap(ids, valueVals);

    const scores = new Map<number, number>();
    for (const p of eligible) {
      const ctx = contexts.get(p.id)!;
      const score = w.w_proj * (projPct.get(p.id) ?? 0.5)
        + w.w_value * (valuePct.get(p.id) ?? 0.5)
        + w.w_salary * (salaryPct.get(p.id) ?? 0.5)
        + w.w_recency * ctx.recency
        + w.w_consistency * ctx.consistency
        + w.w_star * ctx.starPower
        + w.w_context * (ctx.vacatedShare + ctx.starterBonus)
        + Math.log(ctx.injuryFactor);
      scores.set(p.id, score);
    }

    const maxScore = Math.max(...scores.values());
    const exps = new Map<number, number>();
    let expTotal = 0;
    for (const [id, s] of scores) {
      const e = Math.exp((s - maxScore) * temperature);
      exps.set(id, e); expTotal += e;
    }
    if (expTotal <= 0) continue;

    // Group contributions sum to exactly 100 * c_g before capping.
    const groupTotal = 100 * group.count;
    const raw = new Map<number, number>();
    for (const id of ids) raw.set(id, (exps.get(id)! / expTotal) * groupTotal);

    const capped = capAndRedistribute(raw, ceiling);
    const floored = applyFloor(capped, floor, ceiling, groupTotal);

    for (const [id, v] of floored) totals.set(id, (totals.get(id) ?? 0) + v);
  }

  // Final per-player clamp; OUT (injury factor 0) players stay exactly 0.
  for (const p of players) {
    const ctx = contexts.get(p.id);
    if (ctx && ctx.injuryFactor === 0) { totals.set(p.id, 0); continue; }
    const v = totals.get(p.id) ?? 0;
    totals.set(p.id, Math.max(floor, Math.min(100, v)));
  }
  return totals;
}

// ---------------------------------------------------------------------------
// Calibration against past results, grouped by primary POSITION (was salary
// tier). player_history.ownership holds actual field ownership; we replay
// the NEW model on those slates (pseudo-players, no history features so it
// cannot see its own answer), compare predicted vs actual per position,
// and nudge today's output by the shrunken ratio. Same shrinkage as before:
// MIN 15 samples per group, SHRINK_K 30, clamp [0.6, 1.6].
// ---------------------------------------------------------------------------
const CALIBRATION_TTL_MS = 6 * 60 * 60 * 1000;
const MIN_POSITION_SAMPLES = 15;
const SHRINK_K = 30;
const calibrationCache = new Map<string, { expires: number; factors: Map<string, number> }>();

function buildCalibration(history: PlayerHistory[], sport: string, contestType: ContestType): Map<string, number> {
  const factors = new Map<string, number>();
  const withOwn = history.filter(h => h.ownership != null && Number(h.ownership) > 0);
  if (withOwn.length < MIN_POSITION_SAMPLES) return factors;
  const scale = Math.max(...withOwn.map(h => Number(h.ownership))) <= 1 ? 100 : 1;

  const bySlate = new Map<string, PlayerHistory[]>();
  for (const h of withOwn) {
    const key = String(h.slateId ?? h.slateDate);
    if (!bySlate.has(key)) bySlate.set(key, []);
    bySlate.get(key)!.push(h);
  }

  const predicted = new Map<string, number>();
  const actual = new Map<string, number>();
  const counts = new Map<string, number>();

  for (const rows of Array.from(bySlate.values())) {
    if (rows.length < 12) continue;
    const pseudo = rows.map((h, i) => ({
      id: i + 1, slateId: 0, name: h.playerName, team: h.team, position: h.position,
      salary: h.salary, fppg: h.projectedPoints, projectedPoints: h.projectedPoints,
      opponent: null, gameInfo: null, injuryStatus: null, injuryDetail: null,
      boostScore: null, boostReason: null, draftKingsPlayerId: h.draftKingsPlayerId,
      fanDuelPlayerId: null, yahooPlayerId: null, fanDuelSalary: null, yahooSalary: null,
      isConfirmedStarter: false,
    })) as Player[];
    const pred = predictOwnershipForPool(pseudo, sport, contestType);
    pseudo.forEach((p, i) => {
      const pos = primaryPosition(p);
      predicted.set(pos, (predicted.get(pos) || 0) + (pred.get(p.id) ?? 0));
      actual.set(pos, (actual.get(pos) || 0) + Number(rows[i].ownership) * scale);
      counts.set(pos, (counts.get(pos) || 0) + 1);
    });
  }

  for (const [pos, count] of counts) {
    const pred = predicted.get(pos) || 0;
    if (count < MIN_POSITION_SAMPLES || pred <= 0) continue;
    const raw = (actual.get(pos) || 0) / pred;
    const shrunk = 1 + (raw - 1) * (count / (count + SHRINK_K));
    factors.set(pos, Math.max(0.6, Math.min(1.6, shrunk)));
  }
  return factors;
}

function getCalibration(history: PlayerHistory[], sport: string, contestType: ContestType): Map<string, number> {
  const key = `${sport.toUpperCase()}:${contestType}`;
  const hit = calibrationCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.factors;
  let factors = new Map<string, number>();
  try { factors = buildCalibration(history, sport, contestType); } catch { /* calibration is best-effort */ }
  calibrationCache.set(key, { expires: Date.now() + CALIBRATION_TTL_MS, factors });
  return factors;
}

export interface OwnershipResult {
  playerId: number;
  name: string;
  team: string;
  position: string;
  salary: number;
  projectedPoints: number;
  projectedOwnership: number;
  ownershipTier: "chalk" | "popular" | "mid" | "low" | "contrarian";
  ownershipSource?: "supplied" | "estimated";
  ownershipSourceLabel?: string;
}

function assignTier(ownership: number): OwnershipResult["ownershipTier"] {
  if (ownership >= 25) return "chalk";
  if (ownership >= 15) return "popular";
  if (ownership >= 5) return "mid";
  if (ownership >= 2) return "low";
  return "contrarian";
}

export async function calculateOwnership(
  players: Player[],
  sport: string,
  contestType: ContestType = "gpp_large",
  bdlStats?: PlayerStatsMap
): Promise<OwnershipResult[]> {
  if (players.length === 0) return [];

  const config = getConfig(sport);

  let historyMap: Map<string, PlayerHistory[]> | undefined;
  let historyRows: PlayerHistory[] = [];
  try {
    // Newest-first per player but ordered by name, so a small LIMIT drops late-alphabet players.
    const history = await storage.getPlayerHistoryBySport(sport, 8000);
    historyRows = history;
    if (history.length > 0) {
      historyMap = new Map();
      for (const h of history) {
        const key = normalizeName(h.playerName);
        if (!historyMap.has(key)) historyMap.set(key, []);
        historyMap.get(key)!.push(h);
      }
    }
  } catch {
  }

  const baseOwnership = predictOwnershipForPool(players, sport, contestType, bdlStats, historyMap);

  // Position calibration, applied after summing groups, then re-clamped to
  // the ceiling. OUT players (injury factor 0) stay at exactly 0.
  const calibration = getCalibration(historyRows, sport, contestType);
  const ceiling = config.ownershipCeiling[contestType];
  const contexts = computeContexts(players, bdlStats, historyMap);
  const calibrated = new Map<number, number>();
  for (const p of players) {
    if ((contexts.get(p.id)?.injuryFactor ?? 1) === 0) { calibrated.set(p.id, 0); continue; }
    const base = baseOwnership.get(p.id) ?? config.ownershipFloor;
    const adj = base * (calibration.get(primaryPosition(p)) ?? 1);
    calibrated.set(p.id, Math.round(Math.max(config.ownershipFloor, Math.min(ceiling, adj)) * 10) / 10);
  }

  const scopes = new Map<number, OwnershipScope | undefined>();
  if (["NFL", "NBA"].includes(sport.toUpperCase())) {
    await Promise.all(Array.from(new Set(players.map(p => p.slateId))).map(async id => {
      scopes.set(id, await getOwnershipScope(id));
    }));
  }
  const supplied = suppliedOwnershipForPool(players, scopes);
  // The audited NFL snapshot wins for its one slate; everything else is modeled.

  return players.map(player => {
    const source = supplied.has(player.id) ? "supplied" as const : "estimated" as const;
    const ownership = supplied.get(player.id) ?? calibrated.get(player.id) ?? config.ownershipFloor;
    return {
      playerId: player.id,
      name: player.name,
      team: player.team,
      position: player.position,
      salary: player.salary,
      projectedPoints: Number(player.projectedPoints) || 0,
      ownershipTier: assignTier(ownership),
      projectedOwnership: ownership,
      ownershipSource: source,
      ownershipSourceLabel: source === "supplied" ? SUPPLIED_OWNERSHIP_LABEL : "Modeled ownership estimate",
    };
  }).sort((a, b) => b.projectedOwnership - a.projectedOwnership);
}

export function computeOwnershipForPlayers(
  players: Player[],
  ownershipResults: OwnershipResult[]
): (Player & { ownershipProjection: number; ownershipSource: "supplied" | "estimated"; ownershipSourceLabel?: string })[] {
  const ownershipMap = new Map(ownershipResults.map(r => [r.playerId, r]));
  return players.map(p => ({
    ...p,
    ownershipProjection: ownershipMap.get(p.id)?.projectedOwnership ?? 0.5,
    ownershipSource: ownershipMap.get(p.id)?.ownershipSource ?? "estimated",
    ownershipSourceLabel: ownershipMap.get(p.id)?.ownershipSourceLabel ?? "Modeled ownership estimate",
  }));
}

// Compatible shape for existing display/debug callers: legacy fields are
// retained (temperature/weights reflect the effective fitted model), and the
// effective weights/temperature are exposed directly.
export function getOwnershipConfig(sport: string) {
  const cfg = getConfig(sport);
  const model = resolveModel(sport);
  return {
    ...cfg,
    projectionWeight: model.weights.w_proj,
    salaryWeight: model.weights.w_salary,
    valueWeight: model.weights.w_value,
    recencyWeight: model.weights.w_recency,
    consistencyWeight: model.weights.w_consistency,
    starPowerWeight: model.weights.w_star,
    contextWeight: model.weights.w_context,
    softmaxTemperature: model.temperature,
    temperature: model.temperature,
    weights: model.weights,
  };
}

export function getSupportedSports(): string[] {
  return Object.keys(SPORT_CONFIGS);
}
