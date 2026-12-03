// Players with no scoring evidence this season.
//
// When DraftKings publishes no FPPG for a player (he hasn't played: a deep
// bench player, a third goalie, a backup QB, a rookie still waiting), the DK
// import stores fppg = 0 and a projection guessed from salary
// (dk-projection-baseline.ts: salary / 250, or a capped salary / 500 for NFL).
// A $3,000 NBA player who never plays then projects 12 DK points, which the
// optimizer reads as elite value, and unused backup goalies project ~30.
//
// This read-time overlay replaces that salary guess, for team sports only:
//   1. with the same player's real FPPG from another DraftKings slate of the
//      same sport, when DK published it there (DK sometimes omits it on one
//      slate), otherwise
//   2. with 0, so the optimizer won't pick him.
// Real projections (lineups.com, a user's own number) are left alone because
// they don't equal the salary guess. Player props can still lift a 0 back up
// (prop-projections.ts) when sportsbooks post lines for him, which is a good
// sign he is expected to play.
//
// Golf (DK never publishes FPPG) and soccer keep the salary prior.
// Stored rows are never rewritten.

import { dkProjectionBaseline } from "./dk-projection-baseline";

export const UNPROVEN_GUARD_SPORTS = new Set(["NBA", "NHL", "NFL", "MLB"]);

type GuardPlayer = {
  name: string;
  team: string;
  position: string;
  salary: number;
  fppg: string | number | null;
  projectedPoints: string | number | null;
};

export function unprovenGuardDisabled(): boolean {
  return process.env.UNPROVEN_PLAYER_GUARD === "0";
}

export function recoveryKey(name: string, team: string): string {
  return `${String(name || "").trim().toLowerCase()}|${String(team || "").trim().toUpperCase()}`;
}

/**
 * True when the player has no DK season average and his projection is either
 * empty or exactly the salary-based guess the importer makes.
 */
export function hasNoScoringEvidence(sport: string, p: GuardPlayer): boolean {
  const S = String(sport || "").toUpperCase();
  if (!UNPROVEN_GUARD_SPORTS.has(S)) return false;
  if (Number(p.fppg) > 0) return false;
  const proj = Number(p.projectedPoints);
  if (!Number.isFinite(proj) || proj <= 0) return true;
  const salary = Number(p.salary) || 0;
  const positions = new Set<string>([String(p.position || ""), ...String(p.position || "").split("/")]);
  for (const pos of positions) {
    const prior = Number(dkProjectionBaseline(S, pos.trim(), salary, null).projectedPoints);
    if (Math.abs(proj - prior) <= 0.05) return true;
  }
  return false;
}

/** Players the overlay would touch; the caller looks these up on other slates. */
export function unprovenCandidates<T extends GuardPlayer>(players: T[], sport: string): T[] {
  if (unprovenGuardDisabled()) return [];
  return players.filter(p => hasNoScoringEvidence(sport, p));
}

/**
 * Replace salary-guess projections. `recovered` maps recoveryKey(name, team)
 * to a real FPPG from another slate.
 */
export function applyUnprovenGuard<T extends GuardPlayer>(
  players: T[],
  sport: string,
  recovered: Map<string, number> = new Map(),
): T[] {
  if (unprovenGuardDisabled()) return players;
  let zeroed = 0;
  let restored = 0;
  const out = players.map(p => {
    if (!hasNoScoringEvidence(sport, p)) return p;
    const real = recovered.get(recoveryKey(p.name, p.team));
    if (real !== undefined && real > 0) {
      restored++;
      const v = real.toFixed(1);
      return { ...p, fppg: v, projectedPoints: v } as T;
    }
    if (Number(p.projectedPoints) === 0) return p;
    zeroed++;
    return { ...p, projectedPoints: "0.0", noScoringEvidence: true } as T;
  });
  if (zeroed > 0 || restored > 0) {
    console.log(`[UnprovenGuard] ${sport}: ${zeroed} salary-guess projections set to 0, ${restored} restored from another slate`);
  }
  return out;
}
