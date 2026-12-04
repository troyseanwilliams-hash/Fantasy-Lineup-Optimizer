// Scores a projected (or actual) Sleeper stat line with a league's scoring
// settings. Sleeper stat keys and scoring keys share names (rec, pass_yd,
// fgm_40_49, bonus_rec_te, ...), so most of this is a dot product. Team
// defenses score points-allowed and yards-allowed in brackets; when a
// projection only gives the expected total we score its bracket.

import type { ScoringSettings } from "./types";

const PTS_ALLOW_BRACKETS: Array<[string, number, number]> = [
  ["pts_allow_0", 0, 0],
  ["pts_allow_1_6", 1, 6],
  ["pts_allow_7_13", 7, 13],
  ["pts_allow_14_20", 14, 20],
  ["pts_allow_21_27", 21, 27],
  ["pts_allow_28_34", 28, 34],
  ["pts_allow_35p", 35, Infinity],
];

const YDS_ALLOW_BRACKETS: Array<[string, number, number]> = [
  ["yds_allow_0_100", 0, 99.999],
  ["yds_allow_100_199", 100, 199.999],
  ["yds_allow_200_299", 200, 299.999],
  ["yds_allow_300_349", 300, 349.999],
  ["yds_allow_350_399", 350, 399.999],
  ["yds_allow_400_449", 400, 449.999],
  ["yds_allow_450_499", 450, 499.999],
  ["yds_allow_500_549", 500, 549.999],
  ["yds_allow_550p", 550, Infinity],
];

function bracketPoints(value: number, brackets: Array<[string, number, number]>, scoring: ScoringSettings): number {
  const v = Math.max(0, value);
  for (const [key, lo, hi] of brackets) {
    // Round to the nearest whole point/yard before bucketing (13.6 allowed -> 14).
    const r = Math.round(v);
    if (r >= lo && r <= hi) return scoring[key] ?? 0;
  }
  return 0;
}

/** Fallback when a league has no scoring map: Sleeper's own pre-scored totals. */
export function presetPoints(stats: Record<string, number>, format: "ppr" | "half" | "std" = "ppr"): number {
  const k = format === "ppr" ? "pts_ppr" : format === "half" ? "pts_half_ppr" : "pts_std";
  return Number(stats[k] ?? stats.pts_ppr ?? 0) || 0;
}

export function scoreStats(stats: Record<string, number>, scoring: ScoringSettings | null | undefined): number {
  if (!scoring || Object.keys(scoring).length === 0) return presetPoints(stats);
  let pts = 0;
  let hasPaBracket = false;
  let hasYaBracket = false;
  for (const [key, raw] of Object.entries(stats)) {
    const v = Number(raw);
    if (!Number.isFinite(v) || v === 0) continue;
    if (key.startsWith("pts_allow_")) hasPaBracket = true;
    if (key.startsWith("yds_allow_")) hasYaBracket = true;
    if (key.startsWith("adp_") || key.startsWith("pos_adp_") || key === "pts_ppr" || key === "pts_half_ppr" || key === "pts_std") continue;
    const mult = scoring[key];
    if (mult) pts += v * mult;
  }
  // Defense: projections give the expected points/yards allowed, not brackets.
  if (!hasPaBracket && stats.pts_allow != null && !scoring.pts_allow) pts += bracketPoints(Number(stats.pts_allow), PTS_ALLOW_BRACKETS, scoring);
  if (!hasYaBracket && stats.yds_allow != null && !scoring.yds_allow) pts += bracketPoints(Number(stats.yds_allow), YDS_ALLOW_BRACKETS, scoring);
  return Math.round(pts * 100) / 100;
}

/** Common scoring presets, used by the Draft Hub when no league is connected. */
export const PRESET_SCORING: Record<"ppr" | "half" | "std", ScoringSettings> = (() => {
  const base: ScoringSettings = {
    pass_yd: 0.04, pass_td: 4, pass_int: -2, pass_2pt: 2,
    rush_yd: 0.1, rush_td: 6, rush_2pt: 2,
    rec_yd: 0.1, rec_td: 6, rec_2pt: 2, fum_lost: -2,
    xpm: 1, xpmiss: -1, fgm_0_19: 3, fgm_20_29: 3, fgm_30_39: 3, fgm_40_49: 4, fgm_50p: 5, fgmiss: -1,
    sack: 1, int: 2, fum_rec: 2, safe: 2, blk_kick: 2, def_td: 6, st_td: 6,
    pts_allow_0: 10, pts_allow_1_6: 7, pts_allow_7_13: 4, pts_allow_14_20: 1, pts_allow_21_27: 0, pts_allow_28_34: -1, pts_allow_35p: -4,
  };
  return { ppr: { ...base, rec: 1 }, half: { ...base, rec: 0.5 }, std: { ...base } };
})();
