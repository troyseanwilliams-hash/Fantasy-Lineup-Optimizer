// Email list for the site-wide Coming Soon page. Reuses the signup_events table (no migration):
// each row has eventType "coming_soon_signup". Public endpoint, so it is rate limited and validated.
import type { Express, Request, Response } from "express";
import { normalizeEmail } from "../shared/coming-soon";

export interface ComingSoonDeps {
  exists: (email: string) => Promise<boolean>;
  save: (email: string, req: Request) => Promise<void>;
  now?: () => number;
}

export const RATE = { max: 5, windowMs: 60 * 60 * 1000 };

function defaultDeps(): ComingSoonDeps {
  return {
    exists: async (email) => {
      const { db } = await import("./db");
      const { signupEvents } = await import("../shared/schema");
      const { and, eq } = await import("drizzle-orm");
      const rows = await db.select({ id: signupEvents.id }).from(signupEvents)
        .where(and(eq(signupEvents.eventType, "coming_soon_signup"), eq(signupEvents.email, email))).limit(1);
      return rows.length > 0;
    },
    save: async (email, req) => {
      const { db } = await import("./db");
      const { signupEvents } = await import("../shared/schema");
      await db.insert(signupEvents).values({
        email,
        eventType: "coming_soon_signup",
        ipAddress: (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || null,
        userAgent: (req.headers["user-agent"] as string)?.slice(0, 300) || null,
      });
    },
  };
}

export function registerComingSoon(app: Express, deps: ComingSoonDeps = defaultDeps()) {
  const hits = new Map<string, number[]>();
  const now = deps.now ?? Date.now;

  app.post("/api/coming-soon/subscribe", async (req: Request, res: Response) => {
    const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || "unknown";
    const t = now();
    const recent = (hits.get(ip) ?? []).filter((x) => t - x < RATE.windowMs);
    if (recent.length >= RATE.max) return res.status(429).json({ message: "Too many attempts. Please try again later." });
    recent.push(t);
    hits.set(ip, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < RATE.windowMs)) hits.delete(k);

    const email = normalizeEmail(req.body?.email);
    if (!email) return res.status(400).json({ message: "Please enter a valid email address." });
    try {
      // Same answer whether or not the address was already on the list (no enumeration).
      if (!(await deps.exists(email))) await deps.save(email, req);
      res.json({ ok: true });
    } catch (err) {
      console.error("coming-soon subscribe failed:", err);
      res.status(500).json({ message: "Something went wrong. Please try again." });
    }
  });
}
