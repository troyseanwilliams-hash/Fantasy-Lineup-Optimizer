import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw, ShieldAlert, Sparkles } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";

type BookLine = { book: string; point: number; overPrice: number; underPrice: number };
type Edge = {
  type: "dfs" | "sportsbook"; site: string; sport: string; player: string; team: string; stat: string;
  ppLine: number; bookPoint: number; side: "Over" | "Under"; winChance: number; edgePts: number; evPct?: number;
  startTime: string; bookCount: number; bookSpread: number; books: BookLine[]; outliers: string[]; advice: string;
  alsoOn: Array<{ site: string; line: number; winChance: number }>;
};
type EdgeResponse = {
  beta: boolean; notice: string; sport: string; feedOk: boolean; lastUpdated: string | null;
  refreshesToday?: number; refreshCap?: number; pickemLines?: number; bookLines?: number; total: number; lockedCount: number; edges: Edge[];
};

const STAT: Record<string, string> = { points: "Points", rebounds: "Rebounds", assists: "Assists", threes: "3-Pointers", pra: "Pts+Reb+Ast", shots: "Shots" };
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const price = (n: number) => (n > 0 ? `+${n}` : `${n}`);

/** TEST MODE: admin only. The API also returns 404 to everyone else (ADMIN_ONLY_FEATURES.edgeFinder). */
export default function EdgeFinder() {
  const { user, isLoading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  const [sport, setSport] = useState<"NBA" | "NHL">("NBA");
  const [open, setOpen] = useState<string | null>(null);

  const { data, isLoading, error, isFetching } = useQuery<EdgeResponse>({
    queryKey: ["/api/edge-finder", sport],
    queryFn: async () => {
      const res = await fetch(`/api/edge-finder/${sport}`, { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
    enabled: !!user?.isAdmin,
    staleTime: 60_000,
  });

  const forceRefresh = async () => {
    const res = await fetch(`/api/edge-finder/${sport}?refresh=1`, { credentials: "include" });
    if (res.ok) queryClient.setQueryData(["/api/edge-finder", sport], await res.json());
  };

  if (authLoading) return <div className="flex min-h-[60vh] items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>;
  if (!user?.isAdmin) return <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-slate-400"><ShieldAlert className="h-10 w-10" /><p>Page not found.</p></div>;

  return <div className="min-h-[100dvh] bg-[#0F172A] text-slate-100">
    <div className="container mx-auto max-w-4xl px-4 py-8">
      <div className="mb-5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs font-bold text-amber-300">TEST MODE: visible to admins only. Not live for users.</div>
      <div className="mb-2 flex items-center gap-2 text-[11px] font-black uppercase tracking-[.22em] text-emerald-400"><Sparkles className="h-4 w-4" /> Beta</div>
      <h1 className="text-3xl font-black text-white md:text-4xl">Edge Finder</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">Plays where a DFS app's line looks off versus the sportsbook consensus, and sportsbook prices that beat the market. Win chances are model estimates, not guarantees.</p>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {(["NBA", "NHL"] as const).map((s) => <button key={s} onClick={() => { setSport(s); setOpen(null); }} className={`h-10 rounded-full border px-5 text-sm font-black ${sport === s ? "border-emerald-500 bg-emerald-500 text-slate-950" : "border-slate-700 bg-slate-900 text-slate-300"}`}>{s}</button>)}
        <button onClick={forceRefresh} disabled={isFetching} className="ml-auto inline-flex h-10 items-center gap-2 rounded-lg border border-slate-700 px-3 text-xs font-black text-slate-300 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} /> Refresh now</button>
      </div>
      {data && <p className="mt-2 text-xs text-slate-500">Updated {data.lastUpdated ? new Date(data.lastUpdated).toLocaleString() : "never"} · refreshes today {data.refreshesToday ?? 0}/{data.refreshCap ?? 0} · feed {data.feedOk ? "ok" : "unavailable"} · {data.pickemLines ?? 0} pick'em lines vs {data.bookLines ?? 0} sportsbook lines</p>}

      <div className="mt-6 space-y-3">
        {isLoading ? <div className="h-24 animate-pulse rounded-2xl bg-slate-800/60" /> : error ? <p className="text-sm text-rose-300">Could not load the Edge Finder.</p> : !data || data.edges.length === 0 ?
          <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/50 px-6 py-12 text-center text-sm text-slate-400">No edges right now. That is normal when games are more than a day and a half off or the pick'em lines match the books. Data: Underdog's board vs DraftKings and FanDuel (SharpAPI). Check back after the next refresh window (11:00, 15:00, 18:00 ET).</div> :
          data.edges.map((e) => { const k = `${e.type}-${e.site}-${e.player}-${e.stat}-${e.side}`; return <article key={k} className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0"><div className="text-[10px] font-black uppercase tracking-[.18em] text-emerald-400">{e.type === "dfs" ? `Play on ${e.site}` : `Sportsbook value: ${e.site}`}</div>
                <h2 className="mt-1 text-lg font-black text-white">{e.player} <span className="text-sm font-bold text-slate-500">{e.team}</span></h2>
                <div className="mt-1 text-sm font-bold text-slate-300"><span className={e.side === "Over" ? "text-emerald-400" : "text-rose-400"}>{e.side}</span> {e.ppLine} {STAT[e.stat] ?? e.stat}</div></div>
              <div className="text-right"><div className="text-2xl font-black text-emerald-400">{pct(e.winChance)}</div><div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{e.type === "dfs" ? "Est. win chance" : `Est. chance · EV ${e.evPct ?? 0}%`}</div></div>
            </div>
            <p className="mt-3 text-sm leading-6 text-slate-400">{e.advice}</p>
            {e.alsoOn.length > 0 && <p className="mt-2 text-xs text-slate-500">Also on: {e.alsoOn.map((a) => `${a.site} ${a.line}`).join(", ")}</p>}
            <button onClick={() => setOpen(open === k ? null : k)} className="mt-3 text-xs font-black text-emerald-300">{open === k ? "Hide" : "Show"} sportsbook lines ({e.bookCount})</button>
            {open === k && <div className="mt-2 grid gap-1 text-xs">{e.books.map((b) => <div key={b.book} className={`flex justify-between rounded bg-slate-800/60 px-3 py-1.5 ${e.outliers.includes(b.book) ? "text-amber-300" : "text-slate-300"}`}><span>{b.book}{e.outliers.includes(b.book) ? " (outlier)" : ""}</span><span className="font-mono">{b.point} · O {price(b.overPrice)} / U {price(b.underPrice)}</span></div>)}</div>}
          </article>; })}
      </div>
      {data && <p className="mt-8 text-center text-[11px] leading-relaxed text-slate-500">{data.notice}</p>}
    </div>
  </div>;
}
