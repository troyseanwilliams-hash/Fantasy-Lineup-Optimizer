import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePageMeta } from "@/hooks/use-page-meta";
import { Eye, EyeOff, KeyRound, Loader2, MailCheck } from "lucide-react";
import { LogoBanner } from "@/components/Logo";

const inputClass =
  "mt-1 bg-slate-800/60 border-slate-700 text-white placeholder:text-slate-500 focus:border-emerald-500 focus:ring-emerald-500/20";

async function postJson(url: string, body: unknown): Promise<{ message: string }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || "Something went wrong. Please try again.");
  return data;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="flex justify-center mb-6">
          <LogoBanner height={56} />
        </div>
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-2xl">{children}</div>
        <p className="text-center text-sm text-slate-400 mt-5">
          Remembered it?{" "}
          <Link href="/login" className="text-emerald-400 hover:text-emerald-300 font-semibold">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}

export function ForgotPassword() {
  usePageMeta({
    title: "Forgot Password",
    description: "Reset the password for your EliteLineup AI account.",
    path: "/forgot-password",
  });
  const [email, setEmail] = useState("");
  const mutation = useMutation({
    mutationFn: () => postJson("/api/auth/forgot-password", { email: email.trim().toLowerCase() }),
  });

  if (mutation.isSuccess) {
    return (
      <Shell>
        <div className="text-center space-y-3" data-testid="forgot-password-sent">
          <MailCheck className="w-10 h-10 text-emerald-400 mx-auto" />
          <h1 className="text-xl font-black text-white">Check your email</h1>
          <p className="text-slate-400 text-sm">{mutation.data?.message}</p>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) mutation.mutate();
        }}
      >
        <div>
          <h1 className="text-xl font-black text-white">Forgot your password?</h1>
          <p className="text-slate-400 text-sm mt-1">Enter your account email and we'll send you a link to choose a new one.</p>
        </div>
        <div>
          <Label htmlFor="email" className="text-slate-300 text-sm font-medium">Email Address</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className={inputClass}
            data-testid="input-forgot-email"
          />
        </div>
        {mutation.isError && (
          <p className="text-sm text-red-400" role="alert">{(mutation.error as Error).message}</p>
        )}
        <Button
          type="submit"
          disabled={mutation.isPending || !email.trim()}
          className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold h-11 rounded-lg"
          data-testid="btn-send-reset"
        >
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <KeyRound className="w-4 h-4 mr-2" />}
          {mutation.isPending ? "Sending..." : "Send reset link"}
        </Button>
      </form>
    </Shell>
  );
}

export function ResetPassword() {
  usePageMeta({
    title: "Choose a New Password",
    description: "Choose a new password for your EliteLineup AI account.",
    path: "/reset-password",
  });
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const token = useMemo(() => new URLSearchParams(window.location.search).get("token") || "", []);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [localError, setLocalError] = useState("");

  const mutation = useMutation({
    mutationFn: () => postJson("/api/auth/reset-password", { token, password }),
    onSuccess: () => {
      queryClient.invalidateQueries();
      setTimeout(() => setLocation("/"), 1500);
    },
  });

  if (!token) {
    return (
      <Shell>
        <div className="text-center space-y-3">
          <h1 className="text-xl font-black text-white">This link isn't complete</h1>
          <p className="text-slate-400 text-sm">Open the link from your email again, or request a new one.</p>
          <Link href="/forgot-password" className="text-emerald-400 hover:text-emerald-300 font-semibold text-sm">
            Request a new link
          </Link>
        </div>
      </Shell>
    );
  }

  if (mutation.isSuccess) {
    return (
      <Shell>
        <div className="text-center space-y-3" data-testid="reset-password-done">
          <MailCheck className="w-10 h-10 text-emerald-400 mx-auto" />
          <h1 className="text-xl font-black text-white">Password updated</h1>
          <p className="text-slate-400 text-sm">You're signed in. Taking you to the home page...</p>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setLocalError("");
          if (password.length < 8) return setLocalError("Password must be at least 8 characters.");
          if (password !== confirm) return setLocalError("The two passwords don't match.");
          mutation.mutate();
        }}
      >
        <div>
          <h1 className="text-xl font-black text-white">Choose a new password</h1>
          <p className="text-slate-400 text-sm mt-1">At least 8 characters.</p>
        </div>
        <div>
          <Label htmlFor="new-password" className="text-slate-300 text-sm font-medium">New password</Label>
          <div className="relative">
            <Input
              id="new-password"
              type={show ? "text" : "password"}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={`${inputClass} pr-10`}
              data-testid="input-new-password"
            />
            <button
              type="button"
              onClick={() => setShow(!show)}
              className="absolute right-3 top-1/2 -translate-y-1/2 mt-0.5 text-slate-400 hover:text-slate-300"
              aria-label={show ? "Hide password" : "Show password"}
            >
              {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <div>
          <Label htmlFor="confirm-password" className="text-slate-300 text-sm font-medium">Confirm new password</Label>
          <Input
            id="confirm-password"
            type={show ? "text" : "password"}
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={inputClass}
            data-testid="input-confirm-password"
          />
        </div>
        {(localError || mutation.isError) && (
          <p className="text-sm text-red-400" role="alert">
            {localError || (mutation.error as Error).message}
          </p>
        )}
        {mutation.isError && (
          <Link href="/forgot-password" className="block text-sm text-emerald-400 hover:text-emerald-300 font-semibold">
            Request a new link
          </Link>
        )}
        <Button
          type="submit"
          disabled={mutation.isPending}
          className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold h-11 rounded-lg"
          data-testid="btn-reset-password"
        >
          {mutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <KeyRound className="w-4 h-4 mr-2" />}
          {mutation.isPending ? "Saving..." : "Save new password"}
        </Button>
      </form>
    </Shell>
  );
}
