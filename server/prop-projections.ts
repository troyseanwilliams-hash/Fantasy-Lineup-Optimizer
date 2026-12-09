// Player-prop → DraftKings fantasy point projections (NBA, NHL, NFL).
//
// Sportsbook player props are the sharpest public forecast of individual stat
// lines. This module converts the lines cached by odds-props-feed.ts into
// expected DK classic fantasy points and blends them into the model projection:
//
//   final = (1 − w) · model + w · propProjection,   w = PROP_BLEND_WEIGHT (0.5)
//
// NFL already gets a market blend from market-projections.ts (props table);
// here NFL is only a fallback for players that blend did not touch.
//
// Approximations (documented in replit.md):
//   - Lines are odds-aware. Continuous stats (NBA points/rebounds/assists, NFL
//     yards, goalie saves) use mean = line + sd·Φ⁻¹(P(over)); small counts (NBA
//     threes/steals/blocks/turnovers, NFL receptions, NHL counts, pass TDs) use
//     a Poisson mean solved from P(over). P(over) is de-vigged and clamped to
//     30–70%; with no prices the line is the mean (Dec 2026).
//   - Single-sided "Yes" prices (anytime TD / goal) are de-vigged with a flat
//     0.94 haircut; E[count] ≈ −ln(1 − P) (Poisson).
//   - Stats are treated as independent for DD/TD and bonus probabilities.
//   - Missing minor markets are imputed from league-typical ratios and the
//     blend weight is reduced when a major market is imputed.

import { parseGameInfo } from "@shared/game-info";
import { normalizeNFLTeam } from "./nfl-team";
import {
  americanToProb,
  getPropFeed,
  normalizePlayerName,
  type EventMeta,
  type MarketQuote,
  type PlayerPropLines,
} from "./odds-props-feed";

// ---------------------------------------------------------------------------
// Probability helpers
// ---------------------------------------------------------------------------

/** Standard normal CDF (Abramowitz–Stegun 7.1.26, |err| < 1.5e-7). */
export function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

/** P(X ≥ threshold) for X ~ Normal(mean, sd) with a 0.5 continuity correction for counts. */
export function probAtLeastNormal(mean: number, threshold: number, sd: number, continuity = true): number {
  if (!(sd > 0)) return mean >= threshold ? 1 : 0;
  const cut = continuity ? threshold - 0.5 : threshold;
  return 1 - normalCdf((cut - mean) / sd);
}

/** Inverse standard normal CDF (Acklam's rational approximation, |rel err| < 1.2e-9). */
export function normalInv(p: number): number {
  if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425, hi = 1 - lo;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > hi) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Most a single de-vigged price may move a projection: P(over) is clamped to this band. */
export const OVER_PROB_CLAMP: [number, number] = [0.3, 0.7];

function clampOver(p: number | null | undefined): number | null {
  if (p == null || !Number.isFinite(p)) return null;
  return Math.min(OVER_PROB_CLAMP[1], Math.max(OVER_PROB_CLAMP[0], p));
}

/**
 * Expected value of a continuous stat from its O/U line and the de-vigged
 * P(over): if X ~ Normal(mean, sd), P(X > line) = pOver gives
 * mean = line + sd · Φ⁻¹(pOver). Over −140 / Under +120 on 24.5 points means
 * the books expect more than 24.5. Without prices the line is the mean.
 */
export function normalMeanFromLine(line: number, pOver: number | null | undefined, sd: number): number {
  const p = clampOver(pOver);
  if (p == null || !(sd > 0)) return line;
  return Math.max(0, line + sd * normalInv(p));
}

export function poissonCdf(k: number, lambda: number): number {
  if (k < 0) return 0;
  let term = Math.exp(-lambda);
  let sum = term;
  for (let i = 1; i <= k; i++) {
    term *= lambda / i;
    sum += term;
  }
  return Math.min(1, sum);
}

export function poissonAtLeast(k: number, lambda: number): number {
  return 1 - poissonCdf(k - 1, lambda);
}

/** Two-sided de-vig → P(over). Single-sided over → implied × 0.94. */
export function overProbability(q: Pick<MarketQuote, "overPrice" | "underPrice"> | undefined): number | null {
  if (!q) return null;
  const po = americanToProb(q.overPrice);
  const pu = americanToProb(q.underPrice);
  if (po != null && pu != null && po + pu > 0) return po / (po + pu);
  if (po != null) return Math.min(0.99, po * 0.94);
  return null;
}

/** Single-sided "Yes" price → probability with a 6% vig haircut. */
export function yesProbability(price: number | undefined | null): number | null {
  const p = americanToProb(price);
  return p == null ? null : Math.max(0, Math.min(0.97, p * 0.94));
}

/** Expected count from P(at least one) under Poisson: −ln(1 − P). */
export function expectedCountFromAnytime(p: number): number {
  return -Math.log(1 - Math.min(0.97, Math.max(0, p)));
}

/**
 * Poisson mean consistent with a half-point O/U line. With a de-vigged over
 * probability we solve P(X > line) = pOver by bisection; without prices the
 * line is treated as the median (pOver = 0.5).
 */
export function poissonMeanFromLine(line: number, pOver?: number | null): number {
  if (!(line >= 0)) return 0;
  if (pOver == null || !(pOver > 0 && pOver < 1)) pOver = 0.5;
  const k = Math.floor(line) + 1; // X > line ⇔ X ≥ k
  let lo = 0.001, hi = Math.max(5, line * 4 + 5);
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (poissonAtLeast(k, mid) < pOver) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// ---------------------------------------------------------------------------
// NBA (DK classic): PTS 1, 3PM 0.5, REB 1.25, AST 1.5, STL 2, BLK 2, TO −0.5,
// double-double +1.5, triple-double +3.
// ---------------------------------------------------------------------------

export interface NbaLines {
  points?: number;
  rebounds?: number;
  assists?: number;
  threes?: number;
  blocks?: number;
  steals?: number;
  turnovers?: number;
}

export interface PropProjection {
  points: number;
  /** Markets that were imputed rather than read from a line. */
  imputed: string[];
  /** Number of real markets used. */
  markets: number;
}

function nbaP10(line: number): number {
  return probAtLeastNormal(line, 10, Math.max(1.5, 0.35 * line));
}

export function nbaDkPoints(l: NbaLines): PropProjection | null {
  if (!(l.points != null && l.points > 0) || (l.rebounds == null && l.assists == null)) return null;
  const imputed: string[] = [];
  const pts = l.points;
  // League-typical ratios for imputing missing markets.
  const reb = l.rebounds ?? (imputed.push("rebounds"), 0.35 * pts);
  const ast = l.assists ?? (imputed.push("assists"), 0.22 * pts);
  const pra = pts + reb + ast;
  const threes = l.threes ?? (imputed.push("threes"), 0.1 * pts);
  const stl = l.steals ?? (imputed.push("steals"), 0.035 * pra);
  const blk = l.blocks ?? (imputed.push("blocks"), 0.025 * pra);
  const tov = l.turnovers ?? (imputed.push("turnovers"), 0.06 * pra);

  const p1 = nbaP10(pts), p2 = nbaP10(reb), p3 = nbaP10(ast);
  const pTD = p1 * p2 * p3;
  const pDD = p1 * p2 + p1 * p3 + p2 * p3 - 2 * pTD; // P(at least two)

  const points =
    pts + 0.5 * threes + 1.25 * reb + 1.5 * ast + 2 * stl + 2 * blk - 0.5 * tov +
    1.5 * pDD + 3 * pTD;
  const markets = Object.values(l).filter(v => v != null).length;
  return { points, imputed, markets };
}

// ---------------------------------------------------------------------------
// NHL (DK classic): goal 8.5, assist 5, SOG 1.5, blocked shot 1.3,
// 5+ SOG +3, 3+ blocks +3, hat trick +3 (SH-point bonus ignored).
// Goalie: win 6, save 0.7, GA −3.5, shutout +4, OTL +2, 35+ saves +3.
// ---------------------------------------------------------------------------

export interface NhlSkaterInputs {
  position?: string;
  /** Shots-on-goal line and de-vigged P(over), if known. */
  sogLine?: number;
  sogOverProb?: number | null;
  pointsLine?: number;
  pointsOverProb?: number | null;
  /** Probability of scoring (de-vigged anytime goal scorer). */
  goalProb?: number | null;
  blocksLine?: number;
  blocksOverProb?: number | null;
  /** Fraction of the player's points that are goals (default 0.4). */
  goalShare?: number;
}

export function nhlSkaterDkPoints(i: NhlSkaterInputs): PropProjection | null {
  if (i.sogLine == null || (i.pointsLine == null && i.goalProb == null)) return null;
  const imputed: string[] = [];
  const share = i.goalShare ?? 0.4;
  const ePoints = i.pointsLine != null ? poissonMeanFromLine(i.pointsLine, i.pointsOverProb) : null;
  const eGoals = i.goalProb != null ? expectedCountFromAnytime(i.goalProb) : (imputed.push("goals"), ePoints! * share);
  const eAssists = ePoints != null
    ? Math.max(0, ePoints - eGoals)
    : (imputed.push("assists"), eGoals * (1 - share) / share);
  const eSog = poissonMeanFromLine(i.sogLine, i.sogOverProb);
  const isD = String(i.position || "").toUpperCase().startsWith("D");
  const eBlk = i.blocksLine != null ? poissonMeanFromLine(i.blocksLine, i.blocksOverProb) : (imputed.push("blocks"), isD ? 1.3 : 0.45);

  const points =
    8.5 * eGoals + 5 * eAssists + 1.5 * eSog + 1.3 * eBlk +
    3 * poissonAtLeast(5, eSog) + 3 * poissonAtLeast(3, eBlk) + 3 * poissonAtLeast(3, eGoals);
  const markets = [i.sogLine, i.pointsLine, i.goalProb, i.blocksLine].filter(v => v != null).length;
  return { points, imputed, markets };
}

export interface NhlGoalieInputs {
  savesLine?: number;
  winProb?: number | null;
}

export function nhlGoalieDkPoints(i: NhlGoalieInputs): PropProjection | null {
  if (i.savesLine == null || i.winProb == null) return null;
  const pW = Math.max(0.05, Math.min(0.95, i.winProb));
  const saves = i.savesLine;
  // Goals against scale with team strength (≈2.95 at a coin-flip).
  const ga = 2.95 * (1 - (pW - 0.5));
  const pShutout = Math.exp(-ga);
  const pOtl = 0.23 * (1 - pW);
  const p35 = probAtLeastNormal(saves, 35, Math.sqrt(Math.max(1, saves)));
  const points = 0.7 * saves + 6 * pW + 2 * pOtl - 3.5 * ga + 4 * pShutout + 3 * p35;
  return { points, imputed: ["goalsAgainst"], markets: 2 };
}

// ---------------------------------------------------------------------------
// NFL (DK classic): pass yd 0.04, pass TD 4, INT −1, 300+ pass yds +3,
// rush/rec yd 0.1, reception 1, TD 6, 100+ rush or rec yds +3 (each).
// ---------------------------------------------------------------------------

export interface NflInputs {
  position?: string;
  passYds?: number;
  passTdsLine?: number;
  passTdsOverProb?: number | null;
  rushYds?: number;
  recYds?: number;
  receptions?: number;
  /** De-vigged anytime TD probability. */
  tdProb?: number | null;
  interceptions?: number;
}

export function nflDkPoints(i: NflInputs): PropProjection | null {
  const pos = String(i.position || "").split("/")[0].toUpperCase();
  const hasYardage = i.passYds != null || i.rushYds != null || i.recYds != null;
  if (!hasYardage) return null;
  if (pos === "QB" && i.passYds == null) return null;
  const imputed: string[] = [];
  let pts = 0;

  if (i.passYds != null) {
    const py = i.passYds;
    const passTds = i.passTdsLine != null
      ? poissonMeanFromLine(i.passTdsLine, i.passTdsOverProb)
      : (imputed.push("passTds"), py / 165); // ≈1 pass TD per 165 yds league-wide
    const ints = i.interceptions ?? (imputed.push("interceptions"), py >= 150 ? 0.75 : 0.3);
    pts += 0.04 * py + 4 * passTds - ints + 3 * probAtLeastNormal(py, 300, 0.3 * py, false);
  }
  if (i.rushYds != null) {
    pts += 0.1 * i.rushYds + 3 * probAtLeastNormal(i.rushYds, 100, 0.3 * i.rushYds, false);
  }
  if (i.recYds != null) {
    pts += 0.1 * i.recYds + 3 * probAtLeastNormal(i.recYds, 100, 0.3 * i.recYds, false);
  }
  if (i.receptions != null) pts += i.receptions;
  else if (i.recYds != null && pos !== "QB") { imputed.push("receptions"); pts += i.recYds / 11; }

  const eTd = i.tdProb != null
    ? expectedCountFromAnytime(i.tdProb)
    : (imputed.push("td"), ((i.rushYds ?? 0) + (i.recYds ?? 0)) / 140);
  pts += 6 * eTd;

  const markets = [i.passYds, i.passTdsLine, i.rushYds, i.recYds, i.receptions, i.tdProb].filter(v => v != null).length;
  return { points: pts, imputed, markets };
}

// ---------------------------------------------------------------------------
// Feed lines → projection
// ---------------------------------------------------------------------------

function line(m: Record<string, MarketQuote>, key: string): number | undefined {
  const v = m[key]?.line;
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** Odds-aware mean for a continuous stat; sd scales with the line (with a floor). */
function normalMean(m: Record<string, MarketQuote>, key: string, sdFrac: number, sdMin: number): number | undefined {
  const l = line(m, key);
  if (l == null) return undefined;
  return normalMeanFromLine(l, overProbability(m[key]), Math.max(sdMin, sdFrac * l));
}

/** Odds-aware mean for a small count (threes, steals, receptions): Poisson. */
function countMean(m: Record<string, MarketQuote>, key: string): number | undefined {
  const l = line(m, key);
  if (l == null) return undefined;
  const p = clampOver(overProbability(m[key]));
  return p == null ? l : poissonMeanFromLine(l, p);
}

export function projectFromLines(
  sport: string,
  position: string,
  lines: PlayerPropLines,
  winProb?: number | null,
): PropProjection | null {
  const m = lines.markets;
  const S = sport.toUpperCase();
  if (S === "NBA") {
    // Odds-aware: each line is shifted by how lopsided its de-vigged prices are.
    return nbaDkPoints({
      points: normalMean(m, "player_points", 0.3, 2),
      rebounds: normalMean(m, "player_rebounds", 0.35, 1.2),
      assists: normalMean(m, "player_assists", 0.4, 1),
      threes: countMean(m, "player_threes"),
      blocks: countMean(m, "player_blocks"),
      steals: countMean(m, "player_steals"),
      turnovers: countMean(m, "player_turnovers"),
    });
  }
  if (S === "NHL") {
    if (position.toUpperCase().startsWith("G")) {
      return nhlGoalieDkPoints({ savesLine: normalMean(m, "player_total_saves", 0.18, 3), winProb });
    }
    const goal = m.player_goal_scorer_anytime;
    return nhlSkaterDkPoints({
      position,
      sogLine: line(m, "player_shots_on_goal"),
      sogOverProb: overProbability(m.player_shots_on_goal),
      pointsLine: line(m, "player_points"),
      pointsOverProb: overProbability(m.player_points),
      goalProb: goal ? (goal.yesPrice != null ? yesProbability(goal.yesPrice) : overProbability(goal)) : null,
      blocksLine: line(m, "player_blocked_shots"),
      blocksOverProb: overProbability(m.player_blocked_shots),
    });
  }
  if (S === "NFL") {
    const td = m.player_anytime_td;
    return nflDkPoints({
      position,
      passYds: normalMean(m, "player_pass_yds", 0.25, 30),
      passTdsLine: line(m, "player_pass_tds"),
      passTdsOverProb: overProbability(m.player_pass_tds),
      rushYds: normalMean(m, "player_rush_yds", 0.4, 10),
      recYds: normalMean(m, "player_reception_yds", 0.45, 10),
      receptions: countMean(m, "player_receptions"),
      tdProb: td ? (td.yesPrice != null ? yesProbability(td.yesPrice) : overProbability(td)) : null,
    });
  }
  return null;
}

export function propBlendWeight(): number {
  const v = Number(process.env.PROP_BLEND_WEIGHT);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.5;
}

/** Share of the prop-implied projection used for a player with no DK season average. */
export const NO_EVIDENCE_PROP_FACTOR = 0.85;

const MAJOR_IMPUTED = new Set(["rebounds", "assists", "goals", "receptions", "td"]);

/** Apply guard + blend. Exported for tests. Returns null when rejected. */
export function blendWithProp(model: number, prop: PropProjection, baseWeight = propBlendWeight()): { blended: number; weight: number } | null {
  if (!(model > 0) || !(prop.points > 0)) return null;
  if (prop.points < model * 0.5 || prop.points > model * 1.8) return null;
  const weight = prop.imputed.some(k => MAJOR_IMPUTED.has(k)) ? baseWeight * 0.7 : baseWeight;
  return { blended: (1 - weight) * model + weight * prop.points, weight };
}

function goalieWinProb(p: { team: string; gameInfo?: string | null }, ev: EventMeta | undefined, sport: string): number | null {
  if (!ev || ev.homeWinProb == null || ev.awayWinProb == null) return null;
  const g = parseGameInfo(p.gameInfo);
  if (!g.home || !g.away) return null;
  const norm = (t: string) => (sport === "NFL" ? normalizeNFLTeam(t) : t.trim().toUpperCase());
  const team = norm(p.team);
  if (team === norm(g.home)) return ev.homeWinProb;
  if (team === norm(g.away)) return ev.awayWinProb;
  return null;
}

/**
 * Blend prop-implied projections into an NBA/NHL/NFL pool. NFL players already
 * blended by market-projections.ts (marketBlendWeight > 0) are skipped.
 * Never throws; returns the pool untouched when the feed is empty.
 */
export function applyPropProjections<T extends { name: string; team: string; position: string; projectedPoints: any; gameInfo?: string | null }>(
  pool: T[],
  sport: string,
  isUserAdjusted?: (playerId: number) => boolean,
): T[] {
  try {
    const S = sport.toUpperCase();
    if (S !== "NBA" && S !== "NHL" && S !== "NFL") return pool;
    if (process.env.PROP_PROJECTIONS_DISABLED === "1") return pool;
    const feed = getPropFeed(S);
    if (!feed || feed.players.size === 0) return pool;

    // Ambiguous names inside the pool (two players normalise the same) are skipped.
    const nameCounts = new Map<string, number>();
    for (const p of pool) {
      const n = normalizePlayerName(p.name);
      nameCounts.set(n, (nameCounts.get(n) ?? 0) + 1);
    }

    let blendedCount = 0;
    const out = pool.map(p => {
      const anyP = p as any;
      if (isUserAdjusted && typeof anyP.id === "number" && isUserAdjusted(anyP.id)) return p;
      if (S === "NFL" && Number(anyP.marketBlendWeight) > 0) return p;
      const model = Number(p.projectedPoints);
      // No model projection and no DK season average (see unproven-players.ts):
      // posted sportsbook lines are the only evidence he plays, so use them.
      const noEvidence = !(model > 0) && !(Number(anyP.fppg) > 0);
      if (!(model > 0) && !noEvidence) return p;
      const norm = normalizePlayerName(p.name);
      if ((nameCounts.get(norm) ?? 0) > 1) return p;
      const lines = feed.players.get(norm);
      if (!lines) return p;
      const pos = String(p.position || "").split("/")[0];
      const winProb = S === "NHL" && pos.toUpperCase().startsWith("G")
        ? goalieWinProb(p, feed.events.get(lines.eventId), S)
        : null;
      const proj = projectFromLines(S, pos, lines, winProb);
      if (!proj) return p;
      if (noEvidence) {
        if (!(proj.points > 0)) return p;
        // Discounted: lines exist for him, but nothing on his own record backs them.
        const pts = Math.round(proj.points * NO_EVIDENCE_PROP_FACTOR * 100) / 100;
        blendedCount++;
        return {
          ...p,
          projectedPoints: pts.toString(),
          propProjection: Math.round(proj.points * 100) / 100,
          propBlendWeight: 1,
        } as T;
      }
      const b = blendWithProp(model, proj);
      if (!b) return p;
      blendedCount++;
      return {
        ...p,
        projectedPoints: (Math.round(b.blended * 100) / 100).toString(),
        propProjection: Math.round(proj.points * 100) / 100,
        propBlendWeight: Math.round(b.weight * 1000) / 1000,
      } as T;
    });
    if (blendedCount > 0) console.log(`[PropProjections] ${S}: blended prop-implied projections for ${blendedCount} players`);
    return out;
  } catch (err) {
    console.warn("[PropProjections] failed (non-fatal):", err);
    return pool;
  }
}
