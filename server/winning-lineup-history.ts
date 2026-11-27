/**
 * Picks the player-history rows that belong to a completed slate.
 *
 * History snapshots are stamped with the date the slate was LOADED, not the date the games were played.
 * NBA/NHL slates load the same day, so those match. NFL slates load days before Sunday kickoff, so a
 * strict slateDate match found nothing and the winning-lineup agent fell back to a thin ESPN-only pool
 * (default position WR for everyone), which cannot form a valid NFL lineup, so nothing was stored.
 * Here a row also matches when its slate's kickoff date (Eastern) is the game date.
 */
export interface HistoryRow { slateDate: string; slateId?: number | null; platform?: string | null }
export interface SlateRow { id: number; sport: string; platform: string; startTime: string | Date }

export const easternDay = (value: string | Date): string =>
  new Date(value).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

export function selectSlateHistory<H extends HistoryRow>(
  history: H[],
  slates: SlateRow[],
  sport: string,
  platform: string,
  gameDate: string,
): H[] {
  const slateIds = new Set(
    slates.filter((s) => s.sport === sport && s.platform === platform && easternDay(s.startTime) === gameDate).map((s) => s.id),
  );
  return history.filter(
    (h) => (h.slateDate === gameDate || (h.slateId != null && slateIds.has(h.slateId))) && (h.platform === platform || !h.platform),
  );
}
