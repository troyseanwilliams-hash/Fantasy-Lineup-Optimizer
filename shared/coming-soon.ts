// Site-wide "Coming Soon" gate. Pure helpers so the rule is testable and shared by client + server.

/** Paths a gated visitor may still open: sign-in and password reset (so admins/subscribers can get in) and legal pages. */
export const COMING_SOON_OPEN_PATHS = ["/login", "/forgot-password", "/reset-password", "/terms", "/privacy"] as const;

export function isOpenPath(path: string): boolean {
  return COMING_SOON_OPEN_PATHS.some((p) => path === p || path.startsWith(p + "/"));
}

export interface GateInput {
  enabled: boolean;
  path: string;
  /** null = not signed in */
  user: { isAdmin?: boolean | null } | null;
  /** subscription tier from /api/subscription; undefined while unknown */
  tier?: string | null;
}

/** True when the visitor should see the Coming Soon page instead of the app. Fails closed. */
export function shouldShowComingSoon({ enabled, path, user, tier }: GateInput): boolean {
  if (!enabled) return false;
  if (isOpenPath(path)) return false;
  if (user?.isAdmin) return false;
  if (user && (tier === "star" || tier === "pro")) return false;
  return true;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/;
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  if (e.length > 254 || !EMAIL_RE.test(e)) return null;
  return e;
}
