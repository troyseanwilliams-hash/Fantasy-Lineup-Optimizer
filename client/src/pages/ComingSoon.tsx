import { useState } from "react";
import { Link } from "wouter";
import { Loader2, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LogoBanner } from "@/components/Logo";
import { usePageMeta } from "@/hooks/use-page-meta";
import { useAuth } from "@/hooks/use-auth";

export default function ComingSoon() {
  usePageMeta({ title: "Coming Soon", description: "EliteLineup AI is getting an upgrade. Join the list to hear when we relaunch.", path: "/" });
  const { user, logout } = useAuth();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setState("sending");
    try {
      const res = await fetch("/api/coming-soon/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || "Something went wrong. Please try again.");
      }
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setState("idle");
    }
  }

  return (
    <div className="min-h-screen bg-[#0A0A0C] text-slate-200 flex flex-col items-center justify-center px-4 py-12" data-testid="page-coming-soon">
      <LogoBanner height={48} className="mb-10" />
      <h1 className="text-4xl sm:text-5xl font-bold text-white text-center mb-4" data-testid="text-coming-soon-title">Coming Soon</h1>
      <p className="text-slate-400 text-center max-w-md mb-8">
        We're rebuilding EliteLineup AI with sharper tools. Leave your email and we'll let you know the moment we relaunch.
      </p>

      {state === "done" ? (
        <div className="flex items-center gap-2 text-emerald-400" data-testid="text-coming-soon-success">
          <CheckCircle2 className="w-5 h-5" /> You're on the list. We'll be in touch.
        </div>
      ) : (
        <form onSubmit={submit} className="flex w-full max-w-md flex-col sm:flex-row gap-3" data-testid="form-coming-soon">
          <Input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            className="flex-1"
            data-testid="input-coming-soon-email"
          />
          <Button type="submit" disabled={state === "sending"} data-testid="button-coming-soon-submit">
            {state === "sending" ? <Loader2 className="w-4 h-4 animate-spin" /> : "Notify me"}
          </Button>
        </form>
      )}
      {error && <p className="text-red-400 text-sm mt-3" data-testid="text-coming-soon-error">{error}</p>}

      <div className="mt-12 text-sm text-slate-500 flex gap-4">
        {user ? (
          <button type="button" onClick={() => logout()} className="hover:text-slate-300" data-testid="link-coming-soon-logout">Sign out</button>
        ) : (
          <Link href="/login" className="hover:text-slate-300" data-testid="link-coming-soon-login">Member sign in</Link>
        )}
        <Link href="/terms" className="hover:text-slate-300">Terms</Link>
        <Link href="/privacy" className="hover:text-slate-300">Privacy</Link>
      </div>
    </div>
  );
}
