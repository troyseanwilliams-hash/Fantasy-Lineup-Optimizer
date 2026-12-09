import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "./auth-guards";

/**
 * Signed-out visitors can run the optimizer, which is CPU-heavy. Without a limit
 * anyone could call it in a loop. Signed-in users are not limited here; their
 * plan limits apply elsewhere.
 *
 * The app doesn't set Express "trust proxy", so req.ip is Replit's proxy for
 * every visitor. The per-visitor limit keys on the first X-Forwarded-For
 * address instead. That header can be faked, so a site-wide cap on guest
 * solves backs it up.
 */
export function guestClientKey(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  return first || req.ip || "unknown";
}

const GUEST_MESSAGE =
  "You've hit the free optimizer limit for now. Create a free account to keep building lineups, or try again in a few minutes.";

const perVisitor = rateLimit({ windowMs: 10 * 60 * 1000, max: 10, key: guestClientKey, message: GUEST_MESSAGE });
const allGuests = rateLimit({ windowMs: 10 * 60 * 1000, max: 300, key: () => "all-guests", message: GUEST_MESSAGE });

export function guestOptimizeLimit(isLoggedIn: (req: Request) => boolean) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (isLoggedIn(req)) return next();
    perVisitor(req, res, (err?: unknown) => {
      if (err) return next(err);
      allGuests(req, res, next);
    });
  };
}
