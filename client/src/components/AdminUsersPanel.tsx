// Admin "Users & Subscriptions" panel — search/filter users, view counts,
// and adjust tiers via the existing set-tier endpoint.

import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Users, ChevronLeft, ChevronRight } from "lucide-react";

interface Subscription {
  tier: string | null;
  status: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  sportScope: string | null;
  passExpiresAt: string | null;
  stripeSubscriptionId: string | null;
}

interface AdminUser {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  isAdmin: boolean;
  createdAt: string | null;
  subscription: Subscription | null;
}

interface UsersResponse {
  users: AdminUser[];
  total: number;
  limit: number;
  offset: number;
  counts: {
    totalUsers: number;
    byTier: Record<string, number>;
    byStatus: Record<string, number>;
    activePaid: number;
  };
}

const LIMIT = 50;

const TIER_LABELS: Record<string, string> = {
  free: "Free",
  star: "Sharpshooter",
  pro: "Champion",
};

const STATUS_OPTIONS = ["active", "trialing", "past_due", "canceled", "incomplete", "paused"];

const STATUS_STYLES: Record<string, string> = {
  active: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  trialing: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  past_due: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  canceled: "bg-red-500/15 text-red-300 border-red-500/30",
  incomplete: "bg-slate-500/15 text-slate-300 border-slate-500/30",
  paused: "bg-slate-500/15 text-slate-300 border-slate-500/30",
};

function fmtDate(d: string | null): string {
  return d ? new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
}

export function AdminUsersPanel() {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [tierFilter, setTierFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const queryClient = useQueryClient();

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const params = { q: debouncedQ, tier: tierFilter, status: statusFilter, limit: LIMIT, offset };

  const { data, isLoading } = useQuery<UsersResponse>({
    queryKey: ["/api/admin/users", params],
    queryFn: async () => {
      const sp = new URLSearchParams();
      if (params.q) sp.set("q", params.q);
      if (params.tier !== "all") sp.set("tier", params.tier);
      if (params.status !== "all") sp.set("status", params.status);
      sp.set("limit", String(params.limit));
      sp.set("offset", String(params.offset));
      const r = await fetch(`/api/admin/users?${sp.toString()}`, { credentials: "include" });
      if (!r.ok) throw new Error("Failed to load users");
      return r.json();
    },
    refetchInterval: 60_000,
  });

  const setTierMutation = useMutation({
    mutationFn: async ({ email, tier }: { email: string; tier: string }) => {
      const r = await fetch(`/api/admin/set-tier`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, tier }),
      });
      if (!r.ok) throw new Error("Failed to update tier");
      return r.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] }),
  });

  const users = data?.users ?? [];
  const total = data?.total ?? 0;
  const counts = data?.counts;
  const selectClass = "bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white";

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6" data-testid="admin-users-panel">
      <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
            <Users className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <h2 className="text-xl font-black text-white">Users &amp; Subscriptions</h2>
            <p className="text-slate-400 text-sm">
              {counts ? `${counts.totalUsers} users · ${counts.activePaid} active paid` : "Registered users and their subscriptions"}
            </p>
          </div>
        </div>
        {counts && (
          <div className="flex items-center gap-2 flex-wrap">
            {(["free", "star", "pro"] as const).map((t) => (
              <span key={t} className="text-xs font-bold px-3 py-1.5 rounded-lg border border-slate-800 text-slate-300">
                {TIER_LABELS[t]}: {counts.byTier[t] ?? 0}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 flex-wrap mb-4">
        <input
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search by email…"
          className="flex-1 min-w-[180px] bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
          data-testid="admin-users-search"
        />
        <select
          value={tierFilter}
          onChange={(e) => { setTierFilter(e.target.value); setOffset(0); }}
          className={selectClass}
          data-testid="admin-users-tier-filter"
        >
          <option value="all">All tiers</option>
          <option value="free">Free</option>
          <option value="star">Sharpshooter (star)</option>
          <option value="pro">Champion (pro)</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value); setOffset(0); }}
          className={selectClass}
          data-testid="admin-users-status-filter"
        >
          <option value="all">All statuses</option>
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>{s.replace("_", " ")}</option>
          ))}
        </select>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
        </div>
      ) : users.length === 0 ? (
        <p className="text-slate-500 text-sm py-6">No users match these filters.</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/50">
            <table className="data-table w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-[10px] font-bold uppercase text-slate-500">
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Joined</th>
                  <th className="px-4 py-3">Tier</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Period end</th>
                  <th className="px-4 py-3">Pass/Sport scope</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const sub = u.subscription;
                  const currentTier = sub?.tier ?? "free";
                  const name = [u.firstName, u.lastName].filter(Boolean).join(" ") || "—";
                  const passScope = sub?.passExpiresAt
                    ? `Pass expires ${fmtDate(sub.passExpiresAt)}${sub.sportScope ? ` · ${sub.sportScope}` : ""}`
                    : (sub?.sportScope ?? "—");
                  return (
                    <tr key={u.id} className="border-b border-slate-800/60" data-testid={`admin-user-row-${u.id}`}>
                      <td className="px-4 py-3 text-slate-300">
                        {u.email}
                        {u.isAdmin && <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-black border bg-amber-500/15 text-amber-300 border-amber-500/30">ADMIN</span>}
                      </td>
                      <td className="px-4 py-3 text-white font-semibold">{name}</td>
                      <td className="px-4 py-3 text-slate-500 text-xs whitespace-nowrap">{fmtDate(u.createdAt)}</td>
                      <td className="px-4 py-3">
                        <select
                          value={currentTier}
                          disabled={setTierMutation.isPending}
                          onChange={(e) => setTierMutation.mutate({ email: u.email, tier: e.target.value })}
                          className={selectClass}
                          data-testid={`admin-user-tier-${u.id}`}
                        >
                          <option value="free">Free</option>
                          <option value="star">Sharpshooter</option>
                          <option value="pro">Champion</option>
                        </select>
                      </td>
                      <td className="px-4 py-3">
                        {sub?.status ? (
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${STATUS_STYLES[sub.status] ?? "border-slate-700 text-slate-400"}`}>
                            {sub.status.replace("_", " ").toUpperCase()}
                          </span>
                        ) : "—"}
                      </td>
                      <td className="px-4 py-3 text-slate-500 text-xs whitespace-nowrap">{fmtDate(sub?.currentPeriodEnd ?? null)}</td>
                      <td className="px-4 py-3 text-slate-500 text-xs">{passScope}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between mt-4">
            <span className="text-slate-500 text-xs">
              {total === 0 ? "0" : `${offset + 1}–${Math.min(offset + LIMIT, total)}`} of {total}
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={offset <= 0}
                onClick={() => setOffset(Math.max(0, offset - LIMIT))}
                className="flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-white disabled:opacity-40 disabled:hover:text-slate-400"
                data-testid="admin-users-prev"
              >
                <ChevronLeft className="w-4 h-4" /> Prev
              </button>
              <button
                disabled={offset + LIMIT >= total}
                onClick={() => setOffset(offset + LIMIT)}
                className="flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-white disabled:opacity-40 disabled:hover:text-slate-400"
                data-testid="admin-users-next"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
