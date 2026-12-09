/**
 * Lineup cards show each player's projected ownership from
 * `player.ownershipProjection`. The solver returns plain player rows without it,
 * so the cards showed 0% for everyone. This copies the slate's ownership onto
 * each lineup player, leaving any value a player already carries untouched.
 */
export function attachLineupOwnership<T extends { lineup?: unknown }>(
  results: T[],
  playersWithOwnership: ReadonlyArray<{ id: number; ownershipProjection?: number | null }>,
): T[] {
  const ownershipById = new Map<number, number>();
  for (const p of playersWithOwnership) {
    if (typeof p.ownershipProjection === "number" && Number.isFinite(p.ownershipProjection)) {
      ownershipById.set(p.id, p.ownershipProjection);
    }
  }
  if (ownershipById.size === 0) return results;

  for (const result of results) {
    if (!result || !Array.isArray(result.lineup)) continue;
    result.lineup = result.lineup.map((player: any) => {
      if (!player || player.ownershipProjection != null) return player;
      const own = ownershipById.get(player.id);
      return own === undefined ? player : { ...player, ownershipProjection: own };
    });
  }
  return results;
}
