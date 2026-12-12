import crypto from "crypto";
import bcrypt from "bcryptjs";
import type { Express } from "express";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "./db";
import { users, passwordResetTokens } from "@shared/models/auth";
import { isPlausibleEmail, normalizeEmail, rateLimit } from "./auth-guards";
import { APP_URL, passwordResetEmail, sendEmail } from "./email";

const TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;

const forgotIpLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 20 });
const forgotEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  key: (req) => `forgot:${normalizeEmail(req.body?.email) || req.ip}`,
});
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function ensurePasswordResetTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash varchar NOT NULL UNIQUE,
      expires_at timestamp NOT NULL,
      used_at timestamp,
      created_at timestamp DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "IDX_password_reset_user" ON password_reset_tokens (user_id)`);
}

export function registerPasswordResetRoutes(app: Express): void {
  // Always answers the same way whether or not the email has an account,
  // so the endpoint can't be used to discover who is registered.
  app.post("/api/auth/forgot-password", forgotIpLimiter, forgotEmailLimiter, async (req, res) => {
    const genericReply = {
      message: "If an account exists for that email, a reset link is on its way. Check your inbox and spam folder.",
    };
    try {
      const email = normalizeEmail(req.body?.email);
      if (!email || !isPlausibleEmail(email)) {
        return res.status(400).json({ message: "Please enter a valid email address." });
      }
      const [user] = await db.select().from(users).where(eq(users.email, email));
      if (!user) return res.json(genericReply);

      // Invalidate any earlier unused tokens for this user.
      await db.update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.usedAt)));

      const token = crypto.randomBytes(32).toString("base64url");
      await db.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
      });

      const resetUrl = `${APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
      const mail = passwordResetEmail(resetUrl);
      // Don't wait on Resend: a slower reply for real accounts would reveal who is registered.
      void sendEmail({ to: email, ...mail, tags: [{ name: "type", value: "password_reset" }] }).then((result) => {
        if (!result.ok && !result.skipped) {
          console.error(`[password-reset] Email send failed for user ${user.id}: ${result.error}`);
        }
      });
      return res.json(genericReply);
    } catch (error) {
      console.error("[password-reset] forgot-password error:", error);
      return res.json(genericReply);
    }
  });

  app.post("/api/auth/reset-password", resetLimiter, async (req, res) => {
    try {
      const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
      const password = req.body?.password;
      if (!token) return res.status(400).json({ message: "This reset link is missing its token. Request a new one." });
      if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
      }
      if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
        return res.status(400).json({ message: `Password must be at most ${MAX_PASSWORD_BYTES} bytes. Please choose a shorter password.` });
      }

      // Hash before opening the transaction: bcrypt is slow and must not
      // hold a transaction (or the token claim) open.
      const hashed = await bcrypt.hash(password, 10);

      // Claim the token, update the password, invalidate the user's other
      // reset tokens, and delete the user's other sessions atomically:
      // either all commit together or none do, so a failed password write
      // cannot burn the user's reset link.
      const claimedUserId = await db.transaction(async (tx) => {
        // Claim the token in one statement so it can't be used twice in parallel.
        const [row] = await tx.update(passwordResetTokens)
          .set({ usedAt: new Date() })
          .where(and(
            eq(passwordResetTokens.tokenHash, hashToken(token)),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, new Date()),
          ))
          .returning();
        if (!row) return null;

        await tx.update(users).set({ password: hashed, updatedAt: new Date() }).where(eq(users.id, row.userId));
        // Kill any other outstanding links for this user.
        await tx.update(passwordResetTokens)
          .set({ usedAt: new Date() })
          .where(and(eq(passwordResetTokens.userId, row.userId), isNull(passwordResetTokens.usedAt)));

        // Sign out every other session for this user (sessions store userId in JSON).
        await tx.execute(sql`DELETE FROM sessions WHERE sess->>'userId' = ${row.userId}`);

        return row.userId;
      });

      if (!claimedUserId) {
        return res.status(400).json({ message: "This reset link has expired or was already used. Request a new one." });
      }

      // Regenerate the session before attaching userId, so a pre-reset
      // session ID cannot become the authenticated one.
      await new Promise<void>((resolve, reject) => {
        (req.session as any).regenerate((err: unknown) => {
          if (err) reject(err);
          else resolve();
        });
      });
      (req.session as any).userId = claimedUserId;
      return res.json({ message: "Your password has been updated." });
    } catch (error) {
      console.error("[password-reset] reset-password error:", error);
      return res.status(500).json({ message: "Couldn't reset your password. Please try again." });
    }
  });
}
