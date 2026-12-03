// Transactional email via Resend (https://resend.com), sent from elitelineup.com.
// Uses Resend's REST API directly so no extra npm package is required.
//
// Replit Secrets:
//   RESEND_API_KEY  - API key from the Resend dashboard (required to send)
//   EMAIL_FROM      - optional, defaults to "EliteLineup AI <noreply@elitelineup.com>"
//   EMAIL_REPLY_TO  - optional, defaults to support@elitelineup.com
//   APP_URL         - optional, defaults to https://elitelineup.com
//
// If RESEND_API_KEY is missing, sends are logged and skipped so the app keeps working.

export const APP_URL = (process.env.APP_URL || "https://elitelineup.com").replace(/\/+$/, "");
const EMAIL_FROM = process.env.EMAIL_FROM || "EliteLineup AI <noreply@elitelineup.com>";
const EMAIL_REPLY_TO = process.env.EMAIL_REPLY_TO || "support@elitelineup.com";

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  tags?: { name: string; value: string }[];
  /** Resend drops repeat sends with the same key for 24h (guards webhook retries). */
  idempotencyKey?: string;
}

export interface SendEmailResult {
  ok: boolean;
  id?: string;
  error?: string;
  skipped?: boolean;
}

export function isEmailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY;
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[email] RESEND_API_KEY not set; skipped "${input.subject}" to ${input.to}`);
    return { ok: false, skipped: true, error: "RESEND_API_KEY not set" };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey.slice(0, 256) } : {}),
      },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [input.to],
        reply_to: EMAIL_REPLY_TO,
        subject: input.subject,
        html: input.html,
        text: input.text,
        tags: input.tags,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) {
      const error = body?.message || `HTTP ${res.status}`;
      console.error(`[email] Resend rejected "${input.subject}" to ${input.to}: ${error}`);
      return { ok: false, error };
    }
    return { ok: true, id: body.id };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error(`[email] Failed to send "${input.subject}" to ${input.to}: ${error}`);
    return { ok: false, error };
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function layout(title: string, bodyHtml: string, cta?: { label: string; url: string }): string {
  const button = cta
    ? `<p style="margin:28px 0"><a href="${escapeHtml(cta.url)}" style="background:#c6f432;color:#0B0F14;font-weight:800;text-decoration:none;padding:14px 22px;border-radius:10px;display:inline-block">${escapeHtml(cta.label)}</a></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#0B0F14;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#e2e8f0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0B0F14;padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#121820;border:1px solid #1e293b;border-radius:16px;padding:32px">
<tr><td>
<div style="font-size:20px;font-weight:900;color:#ffffff;margin-bottom:20px">EliteLineup <span style="color:#c6f432">AI</span></div>
<h1 style="font-size:22px;color:#ffffff;margin:0 0 16px">${escapeHtml(title)}</h1>
<div style="font-size:15px;line-height:1.6;color:#cbd5e1">${bodyHtml}</div>
${button}
<p style="font-size:12px;color:#64748b;margin-top:32px;border-top:1px solid #1e293b;padding-top:16px">EliteLineup AI &middot; <a href="${APP_URL}" style="color:#64748b">elitelineup.com</a><br>Questions? Reply to this email or write to support@elitelineup.com.</p>
</td></tr></table></td></tr></table></body></html>`;
}

export function passwordResetEmail(resetUrl: string) {
  const title = "Reset your password";
  return {
    subject: "Reset your EliteLineup password",
    html: layout(
      title,
      `<p>We got a request to reset the password for your EliteLineup account. This link works for 1 hour and can be used once.</p><p>If you didn't ask for this, you can ignore this email and your password stays the same.</p>`,
      { label: "Choose a new password", url: resetUrl },
    ),
    text: `${title}\n\nUse this link within 1 hour to choose a new password:\n${resetUrl}\n\nIf you didn't ask for this, ignore this email.`,
  };
}

export function welcomeEmail(firstName: string | null | undefined) {
  // layout() escapes the title, so don't escape the name here too.
  const name = firstName?.trim() ? `, ${firstName.trim()}` : "";
  const url = `${APP_URL}/`;
  return {
    subject: "Welcome to EliteLineup AI",
    html: layout(
      `Welcome aboard${name}!`,
      `<p>Your account is ready. Pick a sport, choose a DraftKings slate and build optimized lineups in seconds. When you're happy with them, export the CSV and upload it straight to DraftKings.</p><p>Every paid plan comes with a 7-day free trial if you want the sim tools, AI Scout and more lineups.</p>`,
      { label: "Build my first lineup", url },
    ),
    text: `Welcome to EliteLineup AI!\n\nYour account is ready. Build optimized DraftKings lineups at ${url}\n`,
  };
}

export function receiptEmail(opts: { planName: string; amount?: string | null; trial?: boolean }) {
  const amountLine = opts.amount ? `<p>Amount: <strong>${escapeHtml(opts.amount)}</strong></p>` : "";
  const trialLine = opts.trial ? `<p>Your 7-day free trial has started. You won't be charged until it ends, and you can cancel any time from your account.</p>` : "";
  const url = `${APP_URL}/pricing`;
  return {
    subject: `Your EliteLineup ${opts.planName} purchase`,
    html: layout(
      "Thanks for your purchase",
      `<p>You're all set with <strong>${escapeHtml(opts.planName)}</strong>.</p>${amountLine}${trialLine}<p>Stripe will email you the official receipt. You can manage billing from the Pricing page.</p>`,
      { label: "Manage my plan", url },
    ),
    text: `Thanks for your purchase: ${opts.planName}${opts.amount ? ` (${opts.amount})` : ""}.${opts.trial ? " Your 7-day free trial has started." : ""}\nManage billing: ${url}`,
  };
}

export function injuryAlertEmail(alerts: { title: string; message: string; sport: string }[]) {
  const items = alerts
    .map((a) => `<li style="margin-bottom:10px"><strong>${escapeHtml(a.title)}</strong><br>${escapeHtml(a.message)}</li>`)
    .join("");
  const url = `${APP_URL}/lineups`;
  const subject = alerts.length === 1
    ? `Lineup alert: ${alerts[0].title}`
    : `Lineup alert: ${alerts.length} player status changes`;
  return {
    subject,
    html: layout(
      "A player in your lineup changed status",
      `<ul style="padding-left:18px">${items}</ul><p>Swap them out before lock so you don't start a zero.</p><p style="font-size:12px;color:#64748b">You can turn these emails off in Notification Preferences.</p>`,
      { label: "Review my lineups", url },
    ),
    text: `${alerts.map((a) => `- ${a.title}: ${a.message}`).join("\n")}\n\nReview your lineups: ${url}\nTurn these off in Notification Preferences.`,
  };
}
