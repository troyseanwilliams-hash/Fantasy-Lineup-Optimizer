// Prop Bets: which lines count as Top Picks, and what each plan sees.
// Shared by the server (/api/props) and the Prop Bets page.

/**
 * A Top Pick beats the other books' no-vig consensus by enough to matter.
 * `edgePct` is expected value in percent (e.g. 3.2 = +3.2%). With only two
 * books the consensus is a single other price, so the bar is higher.
 */
export function isTopPick(edgePct: number | string | null | undefined, bookCount: number | null | undefined): boolean {
  const edge = edgePct == null ? NaN : Number(edgePct);
  const books = Number(bookCount ?? 0);
  if (!Number.isFinite(edge) || books < 2) return false;
  return edge >= (books >= 3 ? 2 : 3);
}

export type PropTier = "guest" | "free" | "star" | "pro";

/** Lines shown per sport. Sharpshooter (star) also always sees every Top Pick. */
export const PROP_LINES_PER_SPORT: Record<PropTier, number> = {
  guest: 1,
  free: 2,
  star: 10,
  pro: Number.POSITIVE_INFINITY,
};

export function normalizePropTier(tier: string | null | undefined, signedIn: boolean): PropTier {
  if (!signedIn) return "guest";
  return tier === "pro" || tier === "star" ? tier : "free";
}

export interface PickLike {
  sport: string;
  edge?: string | number | null;
  bookCount?: number | null;
}

export interface TieredProps<T> {
  props: Array<T & { isTopPick: boolean; isFreePick: boolean }>;
  /** Lines hidden from this plan. */
  lockedCount: number;
  /** Top Picks among the hidden lines (what upgrading unlocks). */
  lockedTopPicks: number;
  maxPerSport: number;
}

/**
 * Picks what a plan sees from props already sorted best value first.
 * - Guest and Free: the best line per sport is that sport's Free Pick
 *   (Free accounts get one more line); everything else is locked.
 * - Sharpshooter: every Top Pick, plus the next best lines up to 10 per sport.
 * - Champion: everything.
 */
export function selectPropsForTier<T extends PickLike>(sortedBestFirst: T[], tier: PropTier): TieredProps<T> {
  const limit = PROP_LINES_PER_SPORT[tier];
  const bySport = new Map<string, T[]>();
  for (const p of sortedBestFirst) {
    const list = bySport.get(p.sport) ?? [];
    list.push(p);
    bySport.set(p.sport, list);
  }

  const props: Array<T & { isTopPick: boolean; isFreePick: boolean }> = [];
  let lockedCount = 0;
  let lockedTopPicks = 0;
  bySport.forEach(list => {
    list.forEach((p, i) => {
      const top = isTopPick(p.edge, p.bookCount);
      const visible = i < limit || (tier === "star" && top);
      if (visible) {
        props.push({ ...p, isTopPick: top, isFreePick: (tier === "guest" || tier === "free") && i === 0 });
      } else {
        lockedCount++;
        if (top) lockedTopPicks++;
      }
    });
  });

  return {
    props,
    lockedCount,
    lockedTopPicks,
    maxPerSport: Number.isFinite(limit) ? limit : 999,
  };
}
