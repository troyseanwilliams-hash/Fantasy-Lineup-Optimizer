import { db } from "./db";
import { eq, and, inArray, lt, gt, gte, desc, isNull, isNotNull, ne, sql } from "drizzle-orm";

function getTodayLineupCutoff(): Date {
  const now = new Date();
  const etStr = now.toLocaleString("en-US", { timeZone: "America/New_York" });
  const etDate = new Date(etStr);
  const etHour = etDate.getHours();

  const cutoff = new Date(etDate);
  if (etHour < 5) {
    cutoff.setDate(cutoff.getDate() - 1);
  }
  cutoff.setHours(5, 0, 0, 0);

  const offsetMs = now.getTime() - etDate.getTime();
  return new Date(cutoff.getTime() + offsetMs);
}
import {
  slates, players, lineups, subscriptions, props, alerts, playerHistory, winningLineups, playerOverrides,
  lineupScores, alertDeliveries, notificationPreferences, performanceSnapshots, favoriteStacks,
  type Slate, type InsertSlate,
  type Player, type InsertPlayer,
  type Lineup, type InsertLineup,
  type Subscription, type InsertSubscription,
  type Prop, type InsertProp,
  type Alert, type InsertAlert,
  type PlayerHistory, type InsertPlayerHistory,
  type WinningLineup, type InsertWinningLineup,
  type PlayerOverride, type InsertPlayerOverride,
  type LineupScore, type InsertLineupScore,
  type AlertDelivery, type InsertAlertDelivery,
  type NotificationPreference, type InsertNotificationPreference,
  type PerformanceSnapshot, type InsertPerformanceSnapshot,
  type FavoriteStack, type InsertFavoriteStack,
} from "@shared/schema";

import { authStorage, type IAuthStorage } from "./replit_integrations/auth/storage";
import { applyNFLRosterEligibility } from "./nfl-roster-eligibility";
import { applyGolfMissedCutEligibility } from "./golf-missed-cut";
import { applyUnprovenGuard, recoveryKey, unprovenCandidates } from "./unproven-players";

const unprovenRecoveryCache = new Map<number, { at: number; recovered: Map<string, number> }>();

const RETIRED_PLAYER_DETAIL = "No longer listed in the current contest player pool";

export interface IStorage extends IAuthStorage {
  getSlates(): Promise<Slate[]>;
  getSlate(id: number): Promise<Slate | undefined>;
  getSlateByDraftGroup(sport: string, platform: string, draftGroupId: number): Promise<Slate | undefined>;
  createSlate(slate: InsertSlate): Promise<Slate>;
  clearAllSlatesAndPlayers(): Promise<void>;
  deleteSlateAndPlayers(slateId: number): Promise<void>;
  deletePlayersBySlate(slateId: number): Promise<{ oldIdToDkId: Map<number, number> }>;
  migratePlayerOverrides(slateId: number, oldIdToDkId: Map<number, number>): Promise<number>;
  refreshPlayersByDraftKingsId(slateId: number, incomingPlayers: InsertPlayer[]): Promise<{ updated: number; inserted: number; retired: number }>;
  updateSlateDraftGroupId(slateId: number, draftGroupId: number): Promise<void>;
  updatePlayerDraftKingsId(playerId: number, draftKingsPlayerId: number): Promise<void>;

  getPlayersBySlate(slateId: number): Promise<Player[]>;
  getAllPlayers(): Promise<Player[]>;
  createPlayer(player: InsertPlayer): Promise<Player>;
  bulkCreatePlayers(players: InsertPlayer[]): Promise<Player[]>;
  updatePlayerBoosts(slateId: number, boosts: { playerId: number; boostScore: string; boostReason: string }[]): Promise<void>;
  updatePlayerInjuries(updates: { playerId: number; injuryStatus: string; injuryDetail: string }[]): Promise<void>;

  getLineups(userId: string): Promise<Lineup[]>;
  createLineup(lineup: InsertLineup): Promise<Lineup>;
  updateLineup(id: number, data: { playerIds: number[]; totalSalary: number; totalProjectedPoints: string; playerSnapshot?: any; slateId?: number }): Promise<Lineup>;
  deleteLineup(id: number): Promise<void>;
  getLineup(id: number): Promise<Lineup | undefined>;
  getLineupCount(userId: string): Promise<number>;
  getLineupCountBySport(userId: string, sport: string): Promise<number>;
  deleteExpiredLineups(): Promise<number>;
  getAllActiveLineups(): Promise<Lineup[]>;
  getLineupsForScoring(): Promise<Lineup[]>;

  getSubscription(userId: string): Promise<Subscription | undefined>;
  getSubscriptionByStripeCustomerId(customerId: string): Promise<Subscription | undefined>;
  upsertSubscription(sub: InsertSubscription): Promise<Subscription>;
  getExpiredGraceSubscriptions(): Promise<Subscription[]>;
  getUnpaidPremiumSubscriptions(): Promise<Subscription[]>;

  getPropsByDate(date: string, sport?: string): Promise<Prop[]>;
  bulkCreateProps(props: InsertProp[]): Promise<Prop[]>;
  clearPropsByDate(date: string): Promise<void>;
  getPropsFetchedAt(date: string): Promise<Date | null>;

  getReviewLineups(userId: string): Promise<Lineup[]>;
  moveLineupsToReview(slateIds: number[]): Promise<number>;
  backfillPlayerSnapshots(): Promise<number>;
  deleteOldReviewLineups(cutoffDate: Date): Promise<number>;

  getAlerts(userId: string): Promise<Alert[]>;
  getUnreadAlertCount(userId: string): Promise<number>;
  createAlert(alert: InsertAlert): Promise<Alert>;
  bulkCreateAlerts(alerts: InsertAlert[]): Promise<Alert[]>;
  getAlertKeysForLineups(lineupIds: number[]): Promise<Set<string>>;
  markAlertRead(id: number, userId: string): Promise<void>;
  markAllAlertsRead(userId: string): Promise<void>;

  bulkInsertPlayerHistory(records: InsertPlayerHistory[]): Promise<void>;
  getPlayerHistoryByName(playerName: string, sport: string, limit?: number): Promise<PlayerHistory[]>;
  getPlayerHistoryBySport(sport: string, limit?: number, windowDays?: number): Promise<PlayerHistory[]>;
  getPlayerHistoryByDate(sport: string, slateDate: string): Promise<PlayerHistory[]>;
  getRecentPlayerHistory(playerNames: string[]): Promise<PlayerHistory[]>;
  cleanOldPlayerHistory(daysToKeep: number): Promise<number>;
  updatePlayerHistoryActualPoints(sport: string, slateDate: string, playerName: string, actualPoints: string): Promise<void>;
  batchUpdatePlayerHistoryActualPoints(sport: string, slateDate: string, updates: Array<{ playerName: string; actualPoints: string }>): Promise<void>;
  getZeroPointPlayerNames(sport: string, minAppearances?: number): Promise<string[]>;

  createWinningLineup(data: InsertWinningLineup): Promise<WinningLineup>;
  getWinningLineups(sport?: string, limit?: number, platform?: string): Promise<WinningLineup[]>;
  getWinningLineupsBySport(sport: string): Promise<WinningLineup[]>;
  getWinningLineupBySlateDate(sport: string, slateDate: string, platform?: string): Promise<WinningLineup | undefined>;
  deleteWinningLineup(id: number): Promise<void>;

  getPlayerOverrides(userId: string, slateId: number): Promise<PlayerOverride[]>;
  upsertPlayerOverride(data: InsertPlayerOverride): Promise<PlayerOverride>;
  deletePlayerOverride(userId: string, slateId: number, playerId: number): Promise<void>;
  deletePlayerOverridesBySlate(slateId: number): Promise<void>;
  deletePlayerOverridesByUser(userId: string, slateId: number): Promise<void>;

  getFavoriteStacks(userId: string, slateId: number): Promise<FavoriteStack[]>;
  createFavoriteStack(data: InsertFavoriteStack): Promise<FavoriteStack>;
  deleteFavoriteStack(userId: string, slateId: number, id: number): Promise<boolean>;
  updateFavoriteStackPercent(userId: string, slateId: number, id: number, lineupPercent: number | null): Promise<FavoriteStack | undefined>;

  getAllLineups(userId: string): Promise<Lineup[]>;
  getLineupScores(userId: string): Promise<LineupScore[]>;
  getLineupScore(lineupId: number): Promise<LineupScore | undefined>;
  upsertLineupScore(data: InsertLineupScore): Promise<LineupScore>;

  getNotificationPreferences(userId: string): Promise<NotificationPreference | undefined>;
  upsertNotificationPreferences(data: InsertNotificationPreference): Promise<NotificationPreference>;

  createAlertDelivery(data: InsertAlertDelivery): Promise<AlertDelivery>;
  getAlertDeliveries(alertId: number): Promise<AlertDelivery[]>;

  getPerformanceSnapshots(userId: string, sport?: string): Promise<PerformanceSnapshot[]>;
  createPerformanceSnapshot(data: InsertPerformanceSnapshot): Promise<PerformanceSnapshot>;
  getPerformanceSnapshotBySlate(userId: string, slateId: number): Promise<PerformanceSnapshot | undefined>;
  getCompletedLineupScores(): Promise<LineupScore[]>;
  getAggregatePerformance(userId: string): Promise<{
    totalSlates: number;
    avgVsOptimal: number;
    avgVsField: number;
    avgAccuracy: number;
    sportBreakdown: Record<string, { slates: number; avgVsOptimal: number; avgVsField: number; avgAccuracy: number }>;
  }>;
}

export class DatabaseStorage implements IStorage {
  getUser = authStorage.getUser.bind(authStorage);
  upsertUser = authStorage.upsertUser.bind(authStorage);

  async getSlates(): Promise<Slate[]> {
    return await db.select().from(slates).orderBy(slates.startTime);
  }

  async getSlate(id: number): Promise<Slate | undefined> {
    const [slate] = await db.select().from(slates).where(eq(slates.id, id));
    return slate;
  }

  async getSlateByDraftGroup(
    sport: string,
    platform: string,
    draftGroupId: number,
  ): Promise<Slate | undefined> {
    const [slate] = await db.select().from(slates).where(and(
      eq(slates.sport, sport),
      eq(slates.platform, platform),
      eq(slates.draftGroupId, draftGroupId),
    )).orderBy(desc(slates.isActive), desc(slates.id)).limit(1);
    return slate;
  }

  async createSlate(insertSlate: InsertSlate): Promise<Slate> {
    const [slate] = await db.insert(slates).values(insertSlate).returning();
    return slate;
  }

  async clearAllSlatesAndPlayers(): Promise<void> {
    const allSlates = await db.select({ id: slates.id }).from(slates);
    for (const slate of allSlates) {
      await this.deleteSlateAndPlayers(slate.id);
    }
  }

  async deleteSlateAndPlayers(slateId: number): Promise<void> {
    const slateLineups = await db.select().from(lineups).where(eq(lineups.slateId, slateId));
    const slatePlayers = await db.select().from(players).where(eq(players.slateId, slateId));
    const referencedPlayerIds = new Set(
      slateLineups.flatMap(lineup => lineup.playerIds),
    );
    if (slateLineups.length > 0) {
      for (const lineup of slateLineups) {
        if (!lineup.playerSnapshot || (Array.isArray(lineup.playerSnapshot) && (lineup.playerSnapshot as any[]).length === 0)) {
          const rosterPlayers = slatePlayers.filter(p => lineup.playerIds.includes(p.id));
          if (rosterPlayers.length > 0) {
            const snapshot = rosterPlayers.map(p => ({
              id: p.id, name: p.name, team: p.team, position: p.position,
              salary: p.salary, fppg: p.fppg, projectedPoints: p.projectedPoints,
              opponent: p.opponent, gameInfo: p.gameInfo,
              draftKingsPlayerId: p.draftKingsPlayerId,
              boostScore: p.boostScore, boostReason: p.boostReason,
            }));
            await db.update(lineups).set({ playerSnapshot: snapshot, status: "review", reviewedAt: new Date() }).where(eq(lineups.id, lineup.id));
          } else {
            await db.update(lineups).set({ status: "review", reviewedAt: new Date() }).where(eq(lineups.id, lineup.id));
          }
        } else {
          await db.update(lineups).set({ status: "review", reviewedAt: new Date() }).where(eq(lineups.id, lineup.id));
        }
      }
      const lineupIds = slateLineups.map(l => l.id);
      await db.update(alerts).set({ lineupId: null }).where(inArray(alerts.lineupId, lineupIds));
    }
    const removablePlayers = slatePlayers.filter(player => !referencedPlayerIds.has(player.id));
    if (removablePlayers.length > 0) {
      const removablePlayerIds = removablePlayers.map(player => player.id);
      await db.update(props).set({ playerId: null }).where(inArray(props.playerId, removablePlayerIds));
      await db.update(alerts).set({ playerId: null }).where(inArray(alerts.playerId, removablePlayerIds));
      await db.delete(playerOverrides).where(inArray(playerOverrides.playerId, removablePlayerIds));
      await db.delete(players).where(inArray(players.id, removablePlayerIds));
    }
    if (slateLineups.length === 0) {
      await db.delete(playerOverrides).where(eq(playerOverrides.slateId, slateId));
    }
    const remainingLineups = await db.select({ id: lineups.id }).from(lineups).where(eq(lineups.slateId, slateId));
    if (remainingLineups.length === 0) {
      await db.delete(favoriteStacks).where(eq(favoriteStacks.slateId, slateId));
      await db.delete(slates).where(eq(slates.id, slateId));
    } else {
      console.log(`[Storage] Keeping slate ${slateId} — ${remainingLineups.length} review lineups still reference it`);
    }
  }

  async deletePlayersBySlate(slateId: number): Promise<{ oldIdToDkId: Map<number, number> }> {
    const slatePlayers = await db.select({ id: players.id, draftKingsPlayerId: players.draftKingsPlayerId }).from(players).where(eq(players.slateId, slateId));
    const oldIdToDkId = new Map<number, number>();
    if (slatePlayers.length > 0) {
      const playerIds = slatePlayers.map(p => p.id);
      for (const p of slatePlayers) {
        if (p.draftKingsPlayerId) oldIdToDkId.set(p.id, p.draftKingsPlayerId);
      }
      await db.update(props).set({ playerId: null }).where(inArray(props.playerId, playerIds));
      await db.update(alerts).set({ playerId: null }).where(inArray(alerts.playerId, playerIds));
    }
    await db.delete(players).where(eq(players.slateId, slateId));
    return { oldIdToDkId };
  }

  async migratePlayerOverrides(slateId: number, oldIdToDkId: Map<number, number>): Promise<number> {
    const overrides = await db.select().from(playerOverrides).where(eq(playerOverrides.slateId, slateId));
    if (overrides.length === 0) return 0;

    const currentPlayers = await db.select({ id: players.id, draftKingsPlayerId: players.draftKingsPlayerId })
      .from(players).where(eq(players.slateId, slateId));
    if (currentPlayers.length === 0) {
      await db.delete(playerOverrides).where(eq(playerOverrides.slateId, slateId));
      return 0;
    }

    const existingPlayerIds = new Set(currentPlayers.map(p => p.id));
    const staleOverrides = overrides.filter(o => !existingPlayerIds.has(o.playerId));
    if (staleOverrides.length === 0) return 0;

    const dkIdToNewPlayerId = new Map<number, number>();
    for (const p of currentPlayers) {
      if (p.draftKingsPlayerId) dkIdToNewPlayerId.set(p.draftKingsPlayerId, p.id);
    }

    let migrated = 0;
    const usedNewIds = new Set(overrides.filter(o => existingPlayerIds.has(o.playerId)).map(o => o.playerId));

    for (const override of staleOverrides) {
      const dkId = oldIdToDkId.get(override.playerId);
      if (!dkId) {
        await db.delete(playerOverrides).where(eq(playerOverrides.id, override.id));
        continue;
      }
      const newPlayerId = dkIdToNewPlayerId.get(dkId);
      if (!newPlayerId || usedNewIds.has(newPlayerId)) {
        await db.delete(playerOverrides).where(eq(playerOverrides.id, override.id));
        continue;
      }
      await db.update(playerOverrides).set({ playerId: newPlayerId })
        .where(eq(playerOverrides.id, override.id));
      usedNewIds.add(newPlayerId);
      migrated++;
    }

    return migrated;
  }

  async refreshPlayersByDraftKingsId(slateId: number, incomingPlayers: InsertPlayer[]): Promise<{ updated: number; inserted: number; retired: number }> {
    return db.transaction(async tx => {
      const existingPlayers = await tx.select({
        id: players.id,
        draftKingsPlayerId: players.draftKingsPlayerId,
        name: players.name,
        team: players.team,
        position: players.position,
      }).from(players).where(eq(players.slateId, slateId));
      const existingByDraftKingsId = new Map<number, number>();
      const existingByIdentity = new Map<string, number>();
      for (const player of existingPlayers) {
        if (player.draftKingsPlayerId) existingByDraftKingsId.set(player.draftKingsPlayerId, player.id);
        const identity = `${player.name.trim().toLowerCase()}|${player.team.trim().toLowerCase()}|${player.position.trim().toLowerCase()}`;
        if (!existingByIdentity.has(identity)) existingByIdentity.set(identity, player.id);
      }

      let updated = 0;
      const newPlayers: InsertPlayer[] = [];
      const matchedExistingIds = new Set<number>();
      for (const incoming of incomingPlayers) {
        const identity = `${incoming.name.trim().toLowerCase()}|${incoming.team.trim().toLowerCase()}|${incoming.position.trim().toLowerCase()}`;
        const existingId = (incoming.draftKingsPlayerId
          ? existingByDraftKingsId.get(incoming.draftKingsPlayerId)
          : undefined) || existingByIdentity.get(identity);
        if (existingId) {
          await tx.update(players)
            .set({ ...incoming, slateId })
            .where(eq(players.id, existingId));
          matchedExistingIds.add(existingId);
          updated++;
        } else {
          newPlayers.push({ ...incoming, slateId });
        }
      }

      if (newPlayers.length > 0) {
        await tx.insert(players).values(newPlayers);
      }

      let retired = 0;
      const feedLooksComplete = existingPlayers.length === 0 ||
        incomingPlayers.length >= Math.floor(existingPlayers.length * 0.75);
      if (feedLooksComplete) {
        const stalePlayerIds = existingPlayers
          .filter(player => !matchedExistingIds.has(player.id))
          .map(player => player.id);
        if (stalePlayerIds.length > 0) {
          const slateLineups = await tx.select({ playerIds: lineups.playerIds })
            .from(lineups)
            .where(eq(lineups.slateId, slateId));
          const referencedPlayerIds = new Set(slateLineups.flatMap(lineup => lineup.playerIds));
          // Configuration is historical data too. Retain its provider identity
          // so a returning draftable can reactivate the same row and settings.
          const configuredPlayers = await tx.select({ playerId: playerOverrides.playerId })
            .from(playerOverrides).where(eq(playerOverrides.slateId, slateId));
          for (const configured of configuredPlayers) referencedPlayerIds.add(configured.playerId);
          const referencedStaleIds = stalePlayerIds.filter(id => referencedPlayerIds.has(id));
          const unreferencedStaleIds = stalePlayerIds.filter(id => !referencedPlayerIds.has(id));

          if (referencedStaleIds.length > 0) {
            await tx.update(players)
              .set({
                injuryStatus: "OUT",
                injuryDetail: RETIRED_PLAYER_DETAIL,
                projectedPoints: "0",
                fppg: "0",
              })
              .where(inArray(players.id, referencedStaleIds));
          }
          if (unreferencedStaleIds.length > 0) {
            await tx.update(props).set({ playerId: null }).where(inArray(props.playerId, unreferencedStaleIds));
            await tx.update(alerts).set({ playerId: null }).where(inArray(alerts.playerId, unreferencedStaleIds));
            await tx.delete(playerOverrides).where(inArray(playerOverrides.playerId, unreferencedStaleIds));
            await tx.delete(players).where(inArray(players.id, unreferencedStaleIds));
          }
          retired = stalePlayerIds.length;
        }
      }

      return { updated, inserted: newPlayers.length, retired };
    });
  }

  async updateSlateDraftGroupId(slateId: number, draftGroupId: number): Promise<void> {
    await db.update(slates).set({ draftGroupId }).where(eq(slates.id, slateId));
  }

  async updateSlateData(slateId: number, data: {
    name?: string;
    startTime?: Date;
    draftGroupId?: number | null;
    label?: string | null;
    gameType?: string | null;
    gameCount?: number;
    contestCount?: number;
  }): Promise<void> {
    const update: any = {};
    if (data.name !== undefined) update.name = data.name;
    if (data.startTime !== undefined) update.startTime = data.startTime;
    if (data.draftGroupId !== undefined) update.draftGroupId = data.draftGroupId;
    if (data.label !== undefined) update.label = data.label;
    if (data.gameType !== undefined) update.gameType = data.gameType;
    if (data.gameCount !== undefined) update.gameCount = data.gameCount;
    if (data.contestCount !== undefined) update.contestCount = data.contestCount;
    await db.update(slates).set(update).where(eq(slates.id, slateId));
  }

  async updatePlayerDraftKingsId(playerId: number, draftKingsPlayerId: number): Promise<void> {
    await db.update(players).set({ draftKingsPlayerId }).where(eq(players.id, playerId));
  }

  async getPlayersBySlate(slateId: number): Promise<Player[]> {
    const slatePlayers = await db.select().from(players).where(eq(players.slateId, slateId));
    const [slate] = await db.select().from(slates).where(eq(slates.id, slateId));
    if (!slate) return slatePlayers;

    // Practice-squad status is a derived live overlay.  Never write it to
    // player rows: an elevated player must regain the stored baseline as soon
    // as ESPN reports an explicit active status.
    if (slate?.sport?.toUpperCase() === "GOLF") {
      // A missed-cut status is also a derived live overlay. Keep rows,
      // projections, history, and saved snapshots unchanged.
      return applyGolfMissedCutEligibility(slatePlayers, slate);
    }
    // Players with no DK season average keep a salary-guess projection in the
    // row; replace it (read-time only) so the optimizer doesn't roster players
    // who haven't played. See unproven-players.ts.
    const sport = String(slate.sport || "").toUpperCase();
    const guarded = await this.guardUnprovenPlayers(slatePlayers, sport, slateId);
    if (sport === "NFL") {
      return applyNFLRosterEligibility(guarded);
    }
    return guarded;
  }

  private async guardUnprovenPlayers(slatePlayers: Player[], sport: string, slateId: number): Promise<Player[]> {
    try {
      const candidates = unprovenCandidates(slatePlayers, sport);
      if (candidates.length === 0) return slatePlayers;
      // getPlayersBySlate runs on every optimize call; cache the cross-slate
      // lookup per slate for 10 minutes.
      const cached = unprovenRecoveryCache.get(slateId);
      if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
        return applyUnprovenGuard(slatePlayers, sport, cached.recovered);
      }
      const names = Array.from(new Set(candidates.map(p => p.name)));
      const recovered = new Map<string, number>();
      for (let i = 0; i < names.length; i += 500) {
        const rows = await db
          .select({ name: players.name, team: players.team, fppg: players.fppg })
          .from(players)
          .innerJoin(slates, eq(players.slateId, slates.id))
          .where(and(
            inArray(players.name, names.slice(i, i + 500)),
            ne(players.slateId, slateId),
            eq(slates.platform, "draftkings"),
            sql`upper(${slates.sport}) = ${sport}`,
            gt(players.fppg, "0"),
          ))
          .orderBy(desc(players.id))
          .limit(5000);
        for (const r of rows) {
          const key = recoveryKey(r.name, r.team);
          if (!recovered.has(key)) recovered.set(key, Number(r.fppg));
        }
      }
      unprovenRecoveryCache.set(slateId, { at: Date.now(), recovered });
      if (unprovenRecoveryCache.size > 200) {
        for (const [k, v] of unprovenRecoveryCache) if (Date.now() - v.at > 10 * 60 * 1000) unprovenRecoveryCache.delete(k);
      }
      return applyUnprovenGuard(slatePlayers, sport, recovered);
    } catch (err) {
      console.warn("[UnprovenGuard] lookup failed; zeroing salary guesses without recovery:", err);
      return applyUnprovenGuard(slatePlayers, sport);
    }
  }

  async getAllPlayers(): Promise<Player[]> {
    return await db.select().from(players);
  }

  async createPlayer(insertPlayer: InsertPlayer): Promise<Player> {
    const [player] = await db.insert(players).values(insertPlayer).returning();
    return player;
  }

  async bulkCreatePlayers(insertPlayers: InsertPlayer[]): Promise<Player[]> {
    return await db.insert(players).values(insertPlayers).returning();
  }

  async updatePlayerBoosts(slateId: number, boosts: { playerId: number; boostScore: string; boostReason: string }[]): Promise<void> {
    for (const boost of boosts) {
      await db.update(players)
        .set({ boostScore: boost.boostScore, boostReason: boost.boostReason })
        .where(and(eq(players.id, boost.playerId), eq(players.slateId, slateId)));
    }
  }

  async updatePlayerInjuries(updates: { playerId: number; injuryStatus: string; injuryDetail: string }[]): Promise<void> {
    for (const update of updates) {
      await db.update(players)
        .set({ injuryStatus: update.injuryStatus, injuryDetail: update.injuryDetail })
        .where(eq(players.id, update.playerId));
    }
  }

  async getLineups(userId: string): Promise<Lineup[]> {
    const cutoff = getTodayLineupCutoff();
    const activeSlateIds = await db.select({ id: slates.id }).from(slates).where(gte(slates.startTime, cutoff));
    if (activeSlateIds.length === 0) return [];
    const ids = activeSlateIds.map(s => s.id);
    return await db.select().from(lineups).where(
      and(eq(lineups.userId, userId), inArray(lineups.slateId, ids), eq(lineups.status, "active"))
    );
  }

  async createLineup(insertLineup: InsertLineup): Promise<Lineup> {
    const [lineup] = await db.insert(lineups).values(insertLineup).returning();
    return lineup;
  }

  async updateLineup(id: number, data: { playerIds: number[]; totalSalary: number; totalProjectedPoints: string; playerSnapshot?: any; slateId?: number }): Promise<Lineup> {
    const setData: any = { playerIds: data.playerIds, totalSalary: data.totalSalary, totalProjectedPoints: data.totalProjectedPoints, simData: null };
    if (data.playerSnapshot) setData.playerSnapshot = data.playerSnapshot;
    if (data.slateId) setData.slateId = data.slateId;
    const [updated] = await db.update(lineups)
      .set(setData)
      .where(eq(lineups.id, id))
      .returning();
    return updated;
  }

  async deleteLineup(id: number): Promise<void> {
    await db.delete(lineupScores).where(eq(lineupScores.lineupId, id));
    await db.delete(alerts).where(eq(alerts.lineupId, id));
    await db.delete(lineups).where(eq(lineups.id, id));
  }

  async getLineup(id: number): Promise<Lineup | undefined> {
    const [lineup] = await db.select().from(lineups).where(eq(lineups.id, id));
    return lineup;
  }

  async getLineupCount(userId: string): Promise<number> {
    const cutoff = getTodayLineupCutoff();
    const activeSlateIds = await db.select({ id: slates.id }).from(slates).where(gte(slates.startTime, cutoff));
    if (activeSlateIds.length === 0) return 0;
    const ids = activeSlateIds.map(s => s.id);
    const rows = await db.select().from(lineups).where(
      and(eq(lineups.userId, userId), inArray(lineups.slateId, ids))
    );
    return rows.length;
  }

  async getLineupCountBySport(userId: string, sport: string): Promise<number> {
    const cutoff = getTodayLineupCutoff();
    const activeSlateIds = await db.select({ id: slates.id }).from(slates).where(gte(slates.startTime, cutoff));
    if (activeSlateIds.length === 0) return 0;
    const ids = activeSlateIds.map(s => s.id);
    const rows = await db.select().from(lineups).where(
      and(eq(lineups.userId, userId), eq(lineups.sport, sport), inArray(lineups.slateId, ids))
    );
    return rows.length;
  }

  async deleteExpiredLineups(): Promise<number> {
    const now = new Date();
    const etHour = parseInt(new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: "America/New_York" }).format(now));
    if (etHour < 5 || etHour > 10) return 0;

    const cutoff = getTodayLineupCutoff();
    const expiredSlateIds = await db.select({ id: slates.id }).from(slates).where(lt(slates.startTime, cutoff));
    if (expiredSlateIds.length === 0) return 0;
    const ids = expiredSlateIds.map(s => s.id);
    const activeLineups = await db.select().from(lineups)
      .where(and(inArray(lineups.slateId, ids), eq(lineups.status, "active")));
    if (activeLineups.length === 0) return 0;

    for (const lineup of activeLineups) {
      const allPlayers = await db.select().from(players).where(eq(players.slateId, lineup.slateId));
      const rosterPlayers = allPlayers.filter(p => lineup.playerIds.includes(p.id));
      if (rosterPlayers.length > 0) {
        const snapshot = rosterPlayers.map(p => ({
          id: p.id, name: p.name, team: p.team, position: p.position,
          salary: p.salary, fppg: p.fppg, projectedPoints: p.projectedPoints,
          opponent: p.opponent, gameInfo: p.gameInfo,
          draftKingsPlayerId: p.draftKingsPlayerId,
          boostScore: p.boostScore, boostReason: p.boostReason,
        }));
        await db.update(lineups)
          .set({ status: "review", reviewedAt: now, playerSnapshot: snapshot })
          .where(eq(lineups.id, lineup.id));
      } else {
        await db.update(lineups)
          .set({ status: "review", reviewedAt: now })
          .where(eq(lineups.id, lineup.id));
      }
    }
    return activeLineups.length;
  }

  async getAllActiveLineups(): Promise<Lineup[]> {
    const cutoff = getTodayLineupCutoff();
    const activeSlateIds = await db.select({ id: slates.id }).from(slates).where(gte(slates.startTime, cutoff));
    if (activeSlateIds.length === 0) return [];
    const ids = activeSlateIds.map(s => s.id);
    return await db.select().from(lineups).where(inArray(lineups.slateId, ids));
  }

  async getReviewLineups(userId: string): Promise<Lineup[]> {
    return await db.select().from(lineups).where(
      and(eq(lineups.userId, userId), eq(lineups.status, "review"))
    ).orderBy(desc(lineups.createdAt));
  }

  async getLineupsForScoring(): Promise<Lineup[]> {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return await db.select().from(lineups).where(
      and(
        inArray(lineups.status, ["active", "review"]),
        sql`(${lineups.createdAt} >= ${cutoff} OR ${lineups.reviewedAt} >= ${cutoff})`
      )
    );
  }

  async moveLineupsToReview(slateIds: number[]): Promise<number> {
    if (slateIds.length === 0) return 0;
    const now = new Date();
    const activeLineups = await db.select().from(lineups)
      .where(and(inArray(lineups.slateId, slateIds), eq(lineups.status, "active")));
    if (activeLineups.length === 0) return 0;

    for (const lineup of activeLineups) {
      const allPlayers = await db.select().from(players).where(eq(players.slateId, lineup.slateId));
      const rosterPlayers = allPlayers.filter(p => lineup.playerIds.includes(p.id));
      if (rosterPlayers.length > 0) {
        const snapshot = rosterPlayers.map(p => ({
          id: p.id, name: p.name, team: p.team, position: p.position,
          salary: p.salary, fppg: p.fppg, projectedPoints: p.projectedPoints,
          opponent: p.opponent, gameInfo: p.gameInfo,
          draftKingsPlayerId: p.draftKingsPlayerId,
          boostScore: p.boostScore, boostReason: p.boostReason,
        }));
        await db.update(lineups)
          .set({ status: "review", reviewedAt: now, playerSnapshot: snapshot })
          .where(eq(lineups.id, lineup.id));
      } else {
        await db.update(lineups)
          .set({ status: "review", reviewedAt: now })
          .where(eq(lineups.id, lineup.id));
      }
    }
    return activeLineups.length;
  }

  async backfillPlayerSnapshots(): Promise<number> {
    const lineupsWithoutSnapshot = await db.select().from(lineups)
      .where(sql`${lineups.playerSnapshot} IS NULL`);
    if (lineupsWithoutSnapshot.length === 0) return 0;

    let count = 0;
    for (const lineup of lineupsWithoutSnapshot) {
      const allPlayers = await db.select().from(players).where(eq(players.slateId, lineup.slateId));
      const rosterPlayers = allPlayers.filter(p => lineup.playerIds.includes(p.id));
      if (rosterPlayers.length > 0) {
        const snapshot = rosterPlayers.map(p => ({
          id: p.id, name: p.name, team: p.team, position: p.position,
          salary: p.salary, fppg: p.fppg, projectedPoints: p.projectedPoints,
          opponent: p.opponent, gameInfo: p.gameInfo,
          draftKingsPlayerId: p.draftKingsPlayerId,
          boostScore: p.boostScore, boostReason: p.boostReason,
        }));
        await db.update(lineups).set({ playerSnapshot: snapshot }).where(eq(lineups.id, lineup.id));
        count++;
      }
    }
    return count;
  }

  async deleteOldReviewLineups(cutoffDate: Date): Promise<number> {
    const toDelete = await db.select({ id: lineups.id }).from(lineups)
      .where(and(eq(lineups.status, "review"), lt(lineups.reviewedAt, cutoffDate)));
    for (const row of toDelete) {
      await this.deleteLineup(row.id);
    }
    return toDelete.length;
  }

  async getSubscription(userId: string): Promise<Subscription | undefined> {
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId));
    if (sub && sub.passExpiresAt && sub.passExpiresAt.getTime() <= Date.now()) {
      // A one-time pass has run out. Anyone with a live Stripe subscription keeps their plan
      // and only loses the stale pass marker; everyone else drops back to the free tier.
      const hasLiveStripeSub = !!sub.stripeSubscriptionId &&
        (sub.status === "active" || sub.status === "trialing" || sub.status === "past_due");
      const [cleaned] = await db.update(subscriptions)
        .set(hasLiveStripeSub
          ? { passExpiresAt: null, updatedAt: new Date() }
          : { tier: "free", status: "active", passExpiresAt: null, sportScope: null, currentPeriodEnd: null, updatedAt: new Date() })
        .where(eq(subscriptions.userId, userId))
        .returning();
      return cleaned;
    }
    return sub;
  }

  async upsertSubscription(sub: InsertSubscription): Promise<Subscription> {
    const existing = await this.getSubscription(sub.userId);
    if (existing) {
      const [updated] = await db.update(subscriptions)
        .set({ ...sub, updatedAt: new Date() })
        .where(eq(subscriptions.userId, sub.userId))
        .returning();
      return updated;
    }
    const [created] = await db.insert(subscriptions).values(sub).returning();
    return created;
  }

  async getSubscriptionByStripeCustomerId(customerId: string): Promise<Subscription | undefined> {
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.stripeCustomerId, customerId));
    return sub;
  }

  async getExpiredGraceSubscriptions(): Promise<Subscription[]> {
    return await db.select().from(subscriptions).where(
      and(
        isNotNull(subscriptions.graceEndsAt),
        lt(subscriptions.graceEndsAt, new Date()),
        ne(subscriptions.tier, "free")
      )
    );
  }

  async getUnpaidPremiumSubscriptions(): Promise<Subscription[]> {
    return await db.select().from(subscriptions).where(
      and(
        ne(subscriptions.tier, "free"),
        isNull(subscriptions.stripeSubscriptionId),
        isNull(subscriptions.graceEndsAt)
      )
    );
  }

  async getPropsByDate(date: string, sport?: string): Promise<Prop[]> {
    if (sport) {
      return await db.select().from(props).where(
        and(eq(props.createdDate, date), eq(props.sport, sport))
      );
    }
    return await db.select().from(props).where(eq(props.createdDate, date));
  }

  async bulkCreateProps(insertProps: InsertProp[]): Promise<Prop[]> {
    if (insertProps.length === 0) return [];
    return await db.insert(props).values(insertProps).returning();
  }

  /** Latest time value-ranked props for this date were fetched (persists across restarts). Older rows without an edge count as stale. */
  async getPropsFetchedAt(date: string): Promise<Date | null> {
    const rows = await db.execute(sql`SELECT max(fetched_at) AS at FROM props WHERE created_date = ${date} AND edge IS NOT NULL`);
    const at = ((rows.rows || rows) as any[])[0]?.at;
    return at ? new Date(at) : null;
  }

  async clearPropsByDate(date: string): Promise<void> {
    await db.delete(props).where(eq(props.createdDate, date));
  }

  async getAlerts(userId: string): Promise<Alert[]> {
    return await db.select().from(alerts)
      .where(eq(alerts.userId, userId))
      .orderBy(desc(alerts.createdAt));
  }

  async getUnreadAlertCount(userId: string): Promise<number> {
    const rows = await db.select().from(alerts)
      .where(and(eq(alerts.userId, userId), eq(alerts.isRead, false)));
    return rows.length;
  }

  async createAlert(alert: InsertAlert): Promise<Alert> {
    const [created] = await db.insert(alerts).values(alert).returning();
    return created;
  }

  async bulkCreateAlerts(insertAlerts: InsertAlert[]): Promise<Alert[]> {
    if (insertAlerts.length === 0) return [];
    return await db.insert(alerts).values(insertAlerts).returning();
  }

  /** Keys `${lineupId}:${playerId}:${title}` of alerts already raised, used to avoid repeats. */
  async getAlertKeysForLineups(lineupIds: number[]): Promise<Set<string>> {
    if (lineupIds.length === 0) return new Set();
    const rows = await db.select({ lineupId: alerts.lineupId, playerId: alerts.playerId, title: alerts.title })
      .from(alerts)
      .where(inArray(alerts.lineupId, lineupIds));
    return new Set(rows.map((r) => `${r.lineupId}:${r.playerId}:${r.title}`));
  }

  async markAlertRead(id: number, userId: string): Promise<void> {
    await db.update(alerts)
      .set({ isRead: true })
      .where(and(eq(alerts.id, id), eq(alerts.userId, userId)));
  }

  async markAllAlertsRead(userId: string): Promise<void> {
    await db.update(alerts)
      .set({ isRead: true })
      .where(eq(alerts.userId, userId));
  }

  async bulkInsertPlayerHistory(records: InsertPlayerHistory[]): Promise<void> {
    if (records.length === 0) return;
    const batchSize = 500;
    for (let i = 0; i < records.length; i += batchSize) {
      const batch = records.slice(i, i + batchSize);
      await db.insert(playerHistory).values(batch);
    }
  }

  async getPlayerHistoryByName(playerName: string, sport: string, limit = 30): Promise<PlayerHistory[]> {
    const rows = await db.execute(sql`
      SELECT DISTINCT ON (slate_date)
        id, player_name AS "playerName", team, sport, position, salary,
        projected_points AS "projectedPoints", actual_points AS "actualPoints",
        slate_date AS "slateDate", slate_id AS "slateId",
        draftkings_player_id AS "draftKingsPlayerId", ownership,
        created_at AS "createdAt"
      FROM player_history
      WHERE player_name = ${playerName} AND sport = ${sport}
      ORDER BY slate_date DESC, id DESC
      LIMIT ${limit}
    `);
    return (rows.rows || rows) as unknown as PlayerHistory[];
  }

  async getRecentPlayerHistory(playerNames: string[]): Promise<PlayerHistory[]> {
    if (playerNames.length === 0) return [];
    const rows = await db.execute(sql`
      SELECT DISTINCT ON (player_name, slate_date)
        id, player_name AS "playerName", team, sport, position, salary,
        projected_points AS "projectedPoints", actual_points AS "actualPoints",
        slate_date AS "slateDate", slate_id AS "slateId",
        draftkings_player_id AS "draftKingsPlayerId", ownership,
        created_at AS "createdAt"
      FROM player_history
      WHERE player_name = ANY(${sql.raw(`ARRAY[${playerNames.map(n => `'${n.replace(/'/g, "''")}'`).join(",")}]`)}::text[])
        AND actual_points IS NOT NULL
        AND actual_points::numeric > 0
      ORDER BY player_name, slate_date DESC
    `);
    return (rows.rows || rows) as unknown as PlayerHistory[];
  }

  async getPlayerHistoryBySport(sport: string, limit = 500, windowDays = 60): Promise<PlayerHistory[]> {
    // Previously this ordered by player_name and applied LIMIT, so once the table
    // grew past `limit` rows the late-alphabet players silently got no history.
    // Now: restrict to a recent date window, dedupe per (player, slate_date) in a
    // subquery, then keep the MOST RECENT `limit` rows across all players.
    // Early in a season (or after a long break) the window can be empty; fall
    // back to the newest rows regardless of age so history isn't lost entirely.
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - Math.max(1, windowDays));
    let cutoffStr = cutoff.toISOString().split("T")[0];
    const windowed = await db.execute(sql`
      SELECT 1 FROM player_history WHERE sport = ${sport} AND slate_date >= ${cutoffStr} LIMIT 1
    `);
    if (((windowed.rows || windowed) as unknown as unknown[]).length === 0) cutoffStr = "1970-01-01";
    const rows = await db.execute(sql`
      SELECT * FROM (
        SELECT DISTINCT ON (player_name, slate_date)
          id, player_name AS "playerName", team, sport, position, salary,
          projected_points AS "projectedPoints", actual_points AS "actualPoints",
          slate_date AS "slateDate", slate_id AS "slateId",
          draftkings_player_id AS "draftKingsPlayerId", ownership,
          created_at AS "createdAt"
        FROM player_history
        WHERE sport = ${sport} AND slate_date >= ${cutoffStr}
        ORDER BY player_name, slate_date DESC, id DESC
      ) recent
      ORDER BY "slateDate" DESC, id DESC
      LIMIT ${limit}
    `);
    const result = (rows.rows || rows) as unknown as PlayerHistory[];
    // Preserve the historical contract callers rely on: grouped by player_name,
    // newest slate first within each player.
    result.sort((a, b) => {
      if (a.playerName !== b.playerName) return a.playerName < b.playerName ? -1 : 1;
      const d = String(b.slateDate ?? "").localeCompare(String(a.slateDate ?? ""));
      return d !== 0 ? d : (b.id ?? 0) - (a.id ?? 0);
    });
    return result;
  }

  async getPlayerHistoryByDate(sport: string, slateDate: string): Promise<PlayerHistory[]> {
    const rows = await db.execute(sql`
      SELECT DISTINCT ON (player_name)
        id, player_name AS "playerName", team, sport, position, salary,
        projected_points AS "projectedPoints", actual_points AS "actualPoints",
        slate_date AS "slateDate", slate_id AS "slateId",
        draftkings_player_id AS "draftKingsPlayerId", ownership,
        created_at AS "createdAt"
      FROM player_history
      WHERE sport = ${sport} AND slate_date = ${slateDate}
      ORDER BY player_name, id DESC
    `);
    return (rows.rows || rows) as unknown as PlayerHistory[];
  }

  async cleanOldPlayerHistory(daysToKeep: number): Promise<number> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - daysToKeep);
    const cutoffStr = cutoff.toISOString().split("T")[0];
    const deleted = await db.delete(playerHistory)
      .where(lt(playerHistory.slateDate, cutoffStr))
      .returning();
    return deleted.length;
  }

  async updatePlayerHistoryActualPoints(sport: string, slateDate: string, playerName: string, actualPoints: string): Promise<void> {
    await db.update(playerHistory)
      .set({ actualPoints })
      .where(and(
        eq(playerHistory.sport, sport),
        eq(playerHistory.slateDate, slateDate),
        eq(playerHistory.playerName, playerName)
      ));
  }

  async batchUpdatePlayerHistoryActualPoints(sport: string, slateDate: string, updates: Array<{ playerName: string; actualPoints: string }>): Promise<void> {
    const CHUNK_SIZE = 50;
    for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
      const chunk = updates.slice(i, i + CHUNK_SIZE);
      await Promise.all(chunk.map(u =>
        db.update(playerHistory)
          .set({ actualPoints: u.actualPoints })
          .where(and(
            eq(playerHistory.sport, sport),
            eq(playerHistory.slateDate, slateDate),
            eq(playerHistory.playerName, u.playerName)
          ))
      ));
    }
  }

  async getZeroPointPlayerNames(sport: string, minAppearances = 2): Promise<string[]> {
    const results = await db.execute(sql`
      WITH ranked AS (
        SELECT player_name, actual_points, projected_points,
          ROW_NUMBER() OVER (PARTITION BY player_name ORDER BY slate_date DESC) as rn
        FROM player_history
        WHERE sport = ${sport}
          AND CAST(projected_points AS NUMERIC) > 0
      )
      SELECT player_name
      FROM ranked
      WHERE rn <= 5
      GROUP BY player_name
      HAVING COUNT(*) >= ${minAppearances}
        AND SUM(CASE WHEN actual_points IS NOT NULL AND CAST(actual_points AS NUMERIC) > 1 THEN 1 ELSE 0 END) = 0
        AND SUM(CASE WHEN actual_points IS NOT NULL THEN 1 ELSE 0 END) >= 1
    `);
    return (results.rows as Array<{ player_name: string }>).map(r => r.player_name);
  }

  async createWinningLineup(data: InsertWinningLineup): Promise<WinningLineup> {
    const [result] = await db.insert(winningLineups).values(data).returning();
    return result;
  }

  async getWinningLineups(sport?: string, limit = 30, platform?: string): Promise<WinningLineup[]> {
    const conditions = [];
    if (sport) conditions.push(eq(winningLineups.sport, sport));
    if (platform) conditions.push(eq(winningLineups.platform, platform));
    return await db.select().from(winningLineups)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(winningLineups.slateDate))
      .limit(limit);
  }

  async getWinningLineupsBySport(sport: string): Promise<WinningLineup[]> {
    return await db.select().from(winningLineups)
      .where(eq(winningLineups.sport, sport))
      .orderBy(desc(winningLineups.slateDate));
  }

  async getWinningLineupBySlateDate(sport: string, slateDate: string, platform?: string): Promise<WinningLineup | undefined> {
    const conditions = [eq(winningLineups.sport, sport), eq(winningLineups.slateDate, slateDate)];
    if (platform) {
      conditions.push(eq(winningLineups.platform, platform));
    }
    const [result] = await db.select().from(winningLineups).where(and(...conditions));
    return result;
  }

  async deleteWinningLineup(id: number): Promise<void> {
    await db.delete(winningLineups).where(eq(winningLineups.id, id));
  }

  async getPlayerOverrides(userId: string, slateId: number): Promise<PlayerOverride[]> {
    return await db.select().from(playerOverrides)
      .where(and(eq(playerOverrides.userId, userId), eq(playerOverrides.slateId, slateId)));
  }

  async upsertPlayerOverride(data: InsertPlayerOverride): Promise<PlayerOverride> {
    const existing = await db.select().from(playerOverrides)
      .where(and(
        eq(playerOverrides.userId, data.userId),
        eq(playerOverrides.slateId, data.slateId),
        eq(playerOverrides.playerId, data.playerId)
      ));
    if (existing.length > 0) {
      const [updated] = await db.update(playerOverrides)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(playerOverrides.id, existing[0].id))
        .returning();
      return updated;
    }
    const [created] = await db.insert(playerOverrides).values(data).returning();
    return created;
  }

  async deletePlayerOverride(userId: string, slateId: number, playerId: number): Promise<void> {
    await db.delete(playerOverrides)
      .where(and(
        eq(playerOverrides.userId, userId),
        eq(playerOverrides.slateId, slateId),
        eq(playerOverrides.playerId, playerId)
      ));
  }

  async deletePlayerOverridesBySlate(slateId: number): Promise<void> {
    await db.delete(playerOverrides).where(eq(playerOverrides.slateId, slateId));
  }

  async deletePlayerOverridesByUser(userId: string, slateId: number): Promise<void> {
    await db.delete(playerOverrides)
      .where(and(eq(playerOverrides.userId, userId), eq(playerOverrides.slateId, slateId)));
  }

  async getFavoriteStacks(userId: string, slateId: number): Promise<FavoriteStack[]> {
    return await db.select().from(favoriteStacks)
      .where(and(eq(favoriteStacks.userId, userId), eq(favoriteStacks.slateId, slateId)))
      .orderBy(desc(favoriteStacks.id));
  }

  async createFavoriteStack(data: InsertFavoriteStack): Promise<FavoriteStack> {
    const [created] = await db.insert(favoriteStacks).values(data).returning();
    return created;
  }

  async deleteFavoriteStack(userId: string, slateId: number, id: number): Promise<boolean> {
    const deleted = await db.delete(favoriteStacks)
      .where(and(
        eq(favoriteStacks.id, id),
        eq(favoriteStacks.userId, userId),
        eq(favoriteStacks.slateId, slateId),
      ))
      .returning({ id: favoriteStacks.id });
    return deleted.length > 0;
  }

  async updateFavoriteStackPercent(userId: string, slateId: number, id: number, lineupPercent: number | null): Promise<FavoriteStack | undefined> {
    const [updated] = await db.update(favoriteStacks)
      .set({ lineupPercent })
      .where(and(
        eq(favoriteStacks.id, id),
        eq(favoriteStacks.userId, userId),
        eq(favoriteStacks.slateId, slateId),
      ))
      .returning();
    return updated;
  }

  async getAllLineups(userId: string): Promise<Lineup[]> {
    return await db.select().from(lineups)
      .where(eq(lineups.userId, userId))
      .orderBy(desc(lineups.id));
  }

  async getLineupScores(userId: string): Promise<LineupScore[]> {
    return await db.select().from(lineupScores)
      .where(eq(lineupScores.userId, userId))
      .orderBy(desc(lineupScores.lastUpdated));
  }

  async getLineupScore(lineupId: number): Promise<LineupScore | undefined> {
    const [result] = await db.select().from(lineupScores)
      .where(eq(lineupScores.lineupId, lineupId)).limit(1);
    return result;
  }

  async upsertLineupScore(data: InsertLineupScore): Promise<LineupScore> {
    const existing = await this.getLineupScore(data.lineupId);
    if (existing) {
      const [updated] = await db.update(lineupScores)
        .set({ ...data, lastUpdated: new Date() })
        .where(eq(lineupScores.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await db.insert(lineupScores).values(data).returning();
    return created;
  }

  async getNotificationPreferences(userId: string): Promise<NotificationPreference | undefined> {
    const [result] = await db.select().from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId)).limit(1);
    return result;
  }

  async upsertNotificationPreferences(data: InsertNotificationPreference): Promise<NotificationPreference> {
    const existing = await this.getNotificationPreferences(data.userId);
    if (existing) {
      const [updated] = await db.update(notificationPreferences)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(notificationPreferences.id, existing.id))
        .returning();
      return updated;
    }
    const [created] = await db.insert(notificationPreferences).values(data).returning();
    return created;
  }

  async createAlertDelivery(data: InsertAlertDelivery): Promise<AlertDelivery> {
    const [created] = await db.insert(alertDeliveries).values(data).returning();
    return created;
  }

  async getAlertDeliveries(alertId: number): Promise<AlertDelivery[]> {
    return await db.select().from(alertDeliveries)
      .where(eq(alertDeliveries.alertId, alertId));
  }

  async getPerformanceSnapshots(userId: string, sport?: string): Promise<PerformanceSnapshot[]> {
    if (sport) {
      return await db.select().from(performanceSnapshots)
        .where(and(eq(performanceSnapshots.userId, userId), eq(performanceSnapshots.sport, sport)))
        .orderBy(desc(performanceSnapshots.slateDate));
    }
    return await db.select().from(performanceSnapshots)
      .where(eq(performanceSnapshots.userId, userId))
      .orderBy(desc(performanceSnapshots.slateDate));
  }

  async createPerformanceSnapshot(data: InsertPerformanceSnapshot): Promise<PerformanceSnapshot> {
    const [created] = await db.insert(performanceSnapshots).values(data).returning();
    return created;
  }

  async getPerformanceSnapshotBySlate(userId: string, slateId: number): Promise<PerformanceSnapshot | undefined> {
    const [result] = await db.select().from(performanceSnapshots)
      .where(and(eq(performanceSnapshots.userId, userId), eq(performanceSnapshots.slateId, slateId)))
      .limit(1);
    return result;
  }

  async getCompletedLineupScores(): Promise<LineupScore[]> {
    return await db.select().from(lineupScores)
      .where(eq(lineupScores.percentComplete, 100));
  }

  async getAggregatePerformance(userId: string): Promise<{
    totalSlates: number;
    avgVsOptimal: number;
    avgVsField: number;
    avgAccuracy: number;
    sportBreakdown: Record<string, { slates: number; avgVsOptimal: number; avgVsField: number; avgAccuracy: number }>;
  }> {
    const snapshots = await this.getPerformanceSnapshots(userId);
    if (snapshots.length === 0) {
      return { totalSlates: 0, avgVsOptimal: 0, avgVsField: 0, avgAccuracy: 0, sportBreakdown: {} };
    }

    const toN = (v: string | null | undefined) => v != null && v !== "" ? parseFloat(v) : 0;
    let totalVsOpt = 0, totalVsField = 0, totalAcc = 0, accCount = 0;
    const bySport: Record<string, { slates: number; vsOpt: number; vsField: number; acc: number; accCount: number }> = {};

    for (const s of snapshots) {
      const optScore = toN(s.optimalScore);
      const vsOpt = optScore > 0 ? (toN(s.userScore) / optScore) * 100 : 0;
      const fieldAvg = toN(s.fieldAvgScore);
      const vsField = fieldAvg > 0 ? (toN(s.userScore) / fieldAvg) * 100 : 0;
      const acc = toN(s.projectionAccuracy);

      totalVsOpt += vsOpt;
      totalVsField += vsField;
      if (acc > 0) { totalAcc += acc; accCount++; }

      if (!bySport[s.sport]) bySport[s.sport] = { slates: 0, vsOpt: 0, vsField: 0, acc: 0, accCount: 0 };
      bySport[s.sport].slates++;
      bySport[s.sport].vsOpt += vsOpt;
      bySport[s.sport].vsField += vsField;
      if (acc > 0) { bySport[s.sport].acc += acc; bySport[s.sport].accCount++; }
    }

    const sportBreakdown: Record<string, { slates: number; avgVsOptimal: number; avgVsField: number; avgAccuracy: number }> = {};
    for (const [sport, d] of Object.entries(bySport)) {
      sportBreakdown[sport] = {
        slates: d.slates,
        avgVsOptimal: d.slates > 0 ? Math.round((d.vsOpt / d.slates) * 10) / 10 : 0,
        avgVsField: d.slates > 0 ? Math.round((d.vsField / d.slates) * 10) / 10 : 0,
        avgAccuracy: d.accCount > 0 ? Math.round((d.acc / d.accCount) * 10) / 10 : 0,
      };
    }

    return {
      totalSlates: snapshots.length,
      avgVsOptimal: Math.round((totalVsOpt / snapshots.length) * 10) / 10,
      avgVsField: Math.round((totalVsField / snapshots.length) * 10) / 10,
      avgAccuracy: accCount > 0 ? Math.round((totalAcc / accCount) * 10) / 10 : 0,
      sportBreakdown,
    };
  }
}

export const storage = new DatabaseStorage();
