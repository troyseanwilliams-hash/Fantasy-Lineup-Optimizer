// External projection signals applied in the shared projection chain:
//   1. Player-prop projections (NBA/NHL; NFL fallback for players the
//      market-projections.ts blend did not touch)  — prop-projections.ts
//   2. NFL weather (after all market blends, so the double-count guard can see
//      which players are market-backed)                — weather.ts
//
// routes.ts calls applyProjectionSignals() once per chain, right after
// applyMarketProjectionBlend(). Never throws.

import { Router } from "express";
import type { Player } from "@shared/schema";
import { applyPropProjections } from "./prop-projections";
import { applyNflWeather, extractSlateGames, getGameWeather, weatherNote } from "./weather";
import { getPropFeedStatus } from "./odds-props-feed";
import { storage } from "./storage";

export interface ProjectionSignalOptions {
  slateStart?: Date | string | null;
  /** The downstream path scales projections by Vegas implied totals (sim paths). */
  usesVegas?: boolean;
  /** Players with a user-set projection; signals never move these. */
  isUserAdjusted?: (playerId: number) => boolean;
}

export async function applyProjectionSignals(
  pool: Player[],
  sport: string,
  opts: ProjectionSignalOptions = {},
): Promise<Player[]> {
  try {
    const S = String(sport || "").toUpperCase();
    let out = pool;
    if (S === "NBA" || S === "NHL" || S === "NFL") out = applyPropProjections(out, S, opts.isUserAdjusted);
    if (S === "NFL") out = await applyNflWeather(out, opts);
    return out;
  } catch (err) {
    console.warn("[ProjectionSignals] failed (non-fatal):", err);
    return pool;
  }
}

// ---------------------------------------------------------------------------
// Public read-only endpoints
// ---------------------------------------------------------------------------

export const projectionDataRouter = Router();

const weatherResponseCache = new Map<number, { body: unknown; expires: number }>();

projectionDataRouter.get("/api/weather/nfl", async (req, res) => {
  try {
    const slateId = Number(req.query.slateId);
    if (!Number.isInteger(slateId) || slateId <= 0) {
      return res.status(400).json({ message: "slateId is required" });
    }
    const cached = weatherResponseCache.get(slateId);
    if (cached && cached.expires > Date.now()) return res.json(cached.body);

    const slate = await storage.getSlate(slateId);
    if (!slate) return res.status(404).json({ message: "Slate not found" });
    if (String(slate.sport).toUpperCase() !== "NFL") {
      return res.json({ slateId, sport: slate.sport, games: [] });
    }
    const players = await storage.getPlayersBySlate(slateId);
    const games = [...extractSlateGames(players, slate.startTime).values()];
    const rows = await Promise.all(games.map(async g => {
      const wx = await getGameWeather(g.home, g.kickoff);
      return {
        game: `${g.away} @ ${g.home}`,
        away: g.away,
        home: g.home,
        kickoff: g.kickoff ? g.kickoff.toISOString() : null,
        stadium: wx?.stadium ?? null,
        roof: wx?.roof ?? null,
        windMph: wx && !wx.indoor ? wx.windMph : null,
        precipProb: wx && !wx.indoor ? wx.precipProb : null,
        precipType: wx?.precipType ?? null,
        temperatureF: wx?.temperatureF ?? null,
        shortForecast: wx?.shortForecast ?? null,
        note: weatherNote(wx),
        available: wx != null,
      };
    }));
    const body = { slateId, sport: "NFL", source: "api.weather.gov", games: rows };
    weatherResponseCache.set(slateId, { body, expires: Date.now() + 15 * 60 * 1000 });
    res.set("Cache-Control", "public, max-age=900");
    return res.json(body);
  } catch (err) {
    console.warn("[Weather] /api/weather/nfl failed:", err);
    return res.status(500).json({ message: "Weather unavailable" });
  }
});

projectionDataRouter.get("/api/props/feed-status", (_req, res) => {
  res.json(getPropFeedStatus());
});
