import type { Player, PlayerOverride } from "@shared/schema";

/** Fields of a Showdown optimize/sim request that Player Configuration feeds into. */
export interface ShowdownConfigurable {
  lockedCaptainId?: number;
  lockedFlexIds: number[];
  excludedPlayerIds: number[];
  playerProjections?: Record<string, number>;
  perPlayerMaxExposure?: Record<string, number>;
}

/** Most flex spots a Showdown lineup has (DraftKings and FanDuel both use 5). */
export const SHOWDOWN_MAX_FLEX_LOCKS = 5;

/**
 * Applies a user's saved Player Configuration to a Showdown request, the same way the
 * classic optimizers do. Anything the request sets explicitly wins over the saved setting:
 * a player locked in the builder is never excluded by the saved config, and a projection
 * typed in the builder is never replaced. Min exposure has no Showdown equivalent (it is
 * split into captain and flex minimums there), so it is not carried over.
 */
export function applyConfigurationToShowdown(input: ShowdownConfigurable, overrides: PlayerOverride[], players: Player[]): void {
  if (!overrides.length) return;
  const byId = new Map(players.map(p => [p.id, p]));
  const requestLocked = new Set([...(input.lockedCaptainId !== undefined ? [input.lockedCaptainId] : []), ...input.lockedFlexIds]);
  const excluded = new Set(input.excludedPlayerIds);
  const projections: Record<string, number> = { ...(input.playerProjections ?? {}) };
  const maxExposure: Record<string, number> = { ...(input.perPlayerMaxExposure ?? {}) };

  for (const o of overrides) {
    const player = byId.get(o.playerId);
    if (!player) continue;
    const key = String(o.playerId);
    if (o.isExcluded && !requestLocked.has(o.playerId)) excluded.add(o.playerId);
    if (o.isLocked && !excluded.has(o.playerId) && !requestLocked.has(o.playerId) && input.lockedFlexIds.length < SHOWDOWN_MAX_FLEX_LOCKS) {
      input.lockedFlexIds.push(o.playerId);
      requestLocked.add(o.playerId);
    }
    if (projections[key] === undefined) {
      const base = o.customProjection != null ? Number(o.customProjection) : Number(player.projectedPoints);
      const boosted = (o.boostPercent ?? 0) > 0 ? Math.round(base * (1 + (o.boostPercent ?? 0) / 100) * 10) / 10 : base;
      if (o.customProjection != null || (o.boostPercent ?? 0) > 0) {
        if (Number.isFinite(boosted)) projections[key] = boosted;
      }
    }
    if (o.maxExposure != null) maxExposure[key] = Math.min(maxExposure[key] ?? 100, o.maxExposure);
  }
  input.excludedPlayerIds = Array.from(excluded);
  if (Object.keys(projections).length) input.playerProjections = projections;
  if (Object.keys(maxExposure).length) input.perPlayerMaxExposure = maxExposure;
}
