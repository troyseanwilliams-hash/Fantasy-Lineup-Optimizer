import type { Player } from "@shared/schema";
import { parseGameInfo } from "@shared/game-info";
import { nflGameKey } from "./nfl-team";

export function stackGameKey(gameInfo: string | null | undefined): string {
  const parsed = parseGameInfo(gameInfo);
  return nflGameKey(parsed.away, parsed.home);
}

export interface SimStackAlternative {
  kind: "game" | "players";
  /** Canonical sorted team-pair key for a game alternative. */
  gameKey?: string;
  /** Exact slate-local player IDs for a player alternative. */
  playerIds?: number[];
  /** Optional persistence metadata carried through to simulation results. */
  id?: number;
  name?: string;
}

/**
 * Add one-of-N stack alternatives to a lineup model.
 *
 * A selector is created for every game or exact-player favorite and the
 * aggregate `sim_stack_choice = 1` constraint means a lineup chooses exactly
 * one alternative.  Exact-player alternatives only require the IDs supplied
 * by the caller; no replacement player from the same game can satisfy them.
 */
export function addSimStackAlternatives(
  model: any,
  pool: Player[],
  alternatives: SimStackAlternative[],
  sport: string,
) {
  if (!alternatives.length) return;
  const available = pool.filter(p => model.variables[`p${p.id}`]);
  // Child requirements (catcher/bring-back) are conditional on both the
  // alternative selector and the triggering QB.  Keep this larger than any
  // possible lineup so an unselected alternative cannot constrain a lineup
  // that selected a different exact-player alternative.
  const selectorBigM = available.length + 1;
  model.constraints.sim_stack_choice = { equal: 1 };
  alternatives.forEach((alternative, index) => {
    const selector = `sim_stack_${index}`;
    model.variables[selector] = { sim_stack_choice: 1, [`${selector}_bound`]: 1 };
    model.ints[selector] = 1;
    model.constraints[`${selector}_bound`] = { max: 1 };
    const key = alternative.kind === "game" ? (alternative.gameKey || "") : "";
    const game = available.filter(p => stackGameKey(p.gameInfo) === key);
    const requirePlayers = (name: string, candidates: Player[], count: number, trigger = selector) => {
      const childRequirement = trigger !== selector;
      model.constraints[name] = { min: childRequirement ? -selectorBigM : 0 };
      model.variables[trigger][name] = -count;
      if (childRequirement) model.variables[selector][name] = -selectorBigM;
      for (const p of candidates) model.variables[`p${p.id}`][name] = 1;
    };
    if (alternative.kind === "players") {
      // Every selected player is represented exactly once in the pool.  If
      // one was excluded, ruled out, or otherwise removed before solving,
      // this constraint makes this selector infeasible rather than silently
      // substituting another player from the game.
      const playerIds = Array.from(new Set(alternative.playerIds || []));
      requirePlayers(`${selector}_players`, available.filter(p => playerIds.includes(p.id)), playerIds.length);
    } else if (sport.toUpperCase() === "NFL") {
      const qbs = game.filter(p => p.position.split("/").includes("QB"));
      requirePlayers(`${selector}_qb`, qbs, 1);
      for (const qb of qbs) {
        const trigger = `p${qb.id}`;
        // QB constraints are conditional on choosing that quarterback.
        requirePlayers(`${selector}_catch_${qb.id}`,
          game.filter(p => p.team === qb.team && /^(WR|TE)$/.test(p.position)), 1, trigger);
        requirePlayers(`${selector}_back_${qb.id}`,
          game.filter(p => p.team !== qb.team && /^(RB|WR|TE)$/.test(p.position)), 1, trigger);
      }
    } else {
      requirePlayers(`${selector}_size`, game, 3);
      for (const team of key.split("-")) {
        requirePlayers(`${selector}_team_${team}`, game.filter(p => p.team.toUpperCase() === team), 1);
      }
    }
  });
}

/** Require one selected game, never all selected games in the same roster. */
export function addSimGameStacks(
  model: any,
  pool: Player[],
  keys: string[] | SimStackAlternative[],
  sport: string,
) {
  const alternatives: SimStackAlternative[] = keys.map(key =>
    typeof key === "string" ? { kind: "game", gameKey: key } : key,
  );
  addSimStackAlternatives(model, pool, alternatives, sport);
}
/**
 * Round-robin which saved stack a simulation solve must use, so every selected
 * stack gets its own candidates. Without this the one-of-N selector lets the
 * highest-projected stack win nearly every solve. Alternatives listed in
 * `skip` (proven infeasible) are passed over. Returns null with one or no
 * usable alternative, meaning "solve with the full one-of-N list".
 */
export function rotateStackAlternative(
  alternatives: SimStackAlternative[],
  attempt: number,
  skip: ReadonlySet<number> = new Set(),
): { index: number; alternative: SimStackAlternative } | null {
  const usable = alternatives.map((_, index) => index).filter(index => !skip.has(index));
  if (alternatives.length < 2 || usable.length < 2) return null;
  const index = usable[((attempt % usable.length) + usable.length) % usable.length];
  return { index, alternative: alternatives[index] };
}

/**
 * Interleave ranked candidates by saved stack (best of stack A, best of B, ...,
 * second of A, ...), keeping each stack's internal order. Candidates with no
 * recorded stack keep their relative order at the end of each round.
 */
export function interleaveByStack<T>(ranked: T[], stackIndexOf: (candidate: T) => number | undefined): T[] {
  const groups = new Map<string, T[]>();
  const order: string[] = [];
  ranked.forEach(candidate => {
    const index = stackIndexOf(candidate);
    const key = index == null ? "none" : String(index);
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key)!.push(candidate);
  });
  if (order.filter(key => key !== "none").length < 2) return ranked;
  const keys = order.filter(key => key !== "none").concat(order.includes("none") ? ["none"] : []);
  const out: T[] = [];
  for (let round = 0; out.length < ranked.length; round++) {
    keys.forEach(key => { const item = groups.get(key)![round]; if (item !== undefined) out.push(item); });
  }
  return out;
}
