/**
 * Projection & lineup backtest (read-only).
 *
 *   npx tsx scripts/backtest-projections.ts --sport NBA --days 30
 *   npm run backtest -- --sport NFL --days 60 --contests contests.csv
 *
 * Flags:
 *   --sport <NBA|NFL|NHL|MLB|...>   required
 *   --days <n>                      lookback window (default 30)
 *   --cash-line <pts>               cash line applied to every slate
 *   --gpp-win <pts>                 GPP winning score applied to every slate
 *   --contests <file.csv>           per-slate benchmarks: date,sport,cash_line,winning_score
 *   --exclude-zero                  drop players with actual = 0 (likely DNP) from accuracy stats
 *   --out <file.csv>                CSV path (default ./backtest-<sport>-<today>.csv)
 *
 * Sources: player_history (actual points + seed-time projection snapshot),
 * players (DK FPPG, current projection, gameInfo) when the slate's rows still
 * exist, slates (main/classic flags). Never writes to the database.
 */

import fs from "node:fs";
import path from "node:path";

type Num = number | null;

interface Args {
  sport: string;
  days: number;
  cashLine: Num;
  gppWin: Num;
  contests: string | null;
  excludeZero: boolean;
  out: string | null;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("*/")[0]);
    process.exit(0);
  }
  const sport = String(get("--sport") || "").toUpperCase();
  if (!sport) {
    console.error("Usage: npx tsx scripts/backtest-projections.ts --sport NBA [--days 30] [--cash-line N] [--gpp-win N] [--contests file.csv]");
    process.exit(1);
  }
  const num = (v: string | undefined): Num => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    sport,
    days: Math.max(1, Number(get("--days") ?? 30) || 30),
    cashLine: num(get("--cash-line")),
    gppWin: num(get("--gpp-win")),
    contests: get("--contests") ?? null,
    excludeZero: argv.includes("--exclude-zero"),
    out: get("--out") ?? null,
  };
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

interface Metrics { n: number; mae: Num; rmse: Num; r: Num; bias: Num; slope: Num }

export function computeMetrics(pairs: Array<[number, number]>): Metrics {
  const n = pairs.length;
  if (n === 0) return { n, mae: null, rmse: null, r: null, bias: null, slope: null };
  let sAbs = 0, sSq = 0, sErr = 0, sp = 0, sa = 0;
  for (const [p, a] of pairs) {
    const e = p - a;
    sAbs += Math.abs(e); sSq += e * e; sErr += e; sp += p; sa += a;
  }
  const mp = sp / n, ma = sa / n;
  let cov = 0, vp = 0, va = 0;
  for (const [p, a] of pairs) {
    cov += (p - mp) * (a - ma); vp += (p - mp) ** 2; va += (a - ma) ** 2;
  }
  return {
    n,
    mae: sAbs / n,
    rmse: Math.sqrt(sSq / n),
    r: vp > 0 && va > 0 ? cov / Math.sqrt(vp * va) : null,
    bias: sErr / n, // + = projections too high
    slope: vp > 0 ? cov / vp : null, // regress actual on projection; 1.0 = calibrated
  };
}

function salaryTier(salary: number): string {
  if (salary < 4000) return "<$4k";
  if (salary < 6000) return "$4-6k";
  if (salary < 8000) return "$6-8k";
  return "$8k+";
}

const fmt = (v: Num, d = 2) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));

function printTable(rows: Array<Record<string, string | number>>): void {
  if (rows.length === 0) { console.log("  (no rows)"); return; }
  const cols = Object.keys(rows[0]);
  const widths = cols.map(c => Math.max(c.length, ...rows.map(r => String(r[c]).length)));
  const line = (vals: string[]) => "  " + vals.map((v, i) => v.padEnd(widths[i])).join("  ");
  console.log(line(cols));
  console.log(line(widths.map(w => "-".repeat(w))));
  for (const r of rows) console.log(line(cols.map(c => String(r[c]))));
}

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function normName(n: string): string {
  return String(n || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[.'’`]/g, "").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, " ").replace(/[^a-z]+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Contest benchmarks
// ---------------------------------------------------------------------------

function loadContests(file: string | null, sport: string): Map<string, { cash: Num; win: Num }> {
  const out = new Map<string, { cash: Num; win: Num }>();
  if (!file) return out;
  try {
    const text = fs.readFileSync(file, "utf8");
    const [header, ...lines] = text.split(/\r?\n/).filter(l => l.trim());
    const cols = header.split(",").map(c => c.trim().toLowerCase());
    const idx = (n: string) => cols.indexOf(n);
    for (const l of lines) {
      const v = l.split(",").map(c => c.trim());
      if (idx("sport") >= 0 && v[idx("sport")]?.toUpperCase() !== sport) continue;
      const date = v[idx("date")];
      if (!date) continue;
      const n = (s: string | undefined): Num => (s && Number.isFinite(Number(s)) ? Number(s) : null);
      out.set(date, { cash: n(v[idx("cash_line")]), win: n(v[idx("winning_score")]) });
    }
  } catch (err: any) {
    console.warn(`[backtest] could not read contests file ${file}: ${err?.message ?? err}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

interface EvalPlayer {
  key: string;
  id: number;
  name: string;
  team: string;
  position: string;
  salary: number;
  fppg: Num;
  projected: Num; // players.projectedPoints (latest stored)
  snapshot: Num; // player_history.projectedPoints (seed-time)
  actual: Num;
  gameInfo: string | null;
  injuryStatus: string | null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { db, pool: pgPool } = await import("../server/db");
  const schema = await import("../shared/schema");
  const { and, eq, gte, lt, inArray } = await import("drizzle-orm");
  const { solveLineup } = await import("../server/routes");

  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const since = new Date(today.getTime() - args.days * 86400e3).toISOString().slice(0, 10);
  console.log(`\nBacktest ${args.sport} — slates from ${since} to ${todayStr} (exclusive)\n`);

  const hist = await db.select().from(schema.playerHistory).where(and(
    eq(schema.playerHistory.sport, args.sport),
    gte(schema.playerHistory.slateDate, since),
    lt(schema.playerHistory.slateDate, todayStr),
  ));
  if (hist.length === 0) {
    console.log("No player_history rows in the window — nothing to backtest.");
    await pgPool.end();
    process.exit(0);
  }

  // Group history by slate (or by date when slateId is missing).
  const groups = new Map<string, typeof hist>();
  for (const h of hist) {
    const key = h.slateId != null ? `s:${h.slateId}` : `d:${h.slateDate}`;
    const arr = groups.get(key) ?? [];
    arr.push(h);
    groups.set(key, arr);
  }

  const slateIds = [...new Set(hist.map(h => h.slateId).filter((v): v is number => v != null))];
  const slateRows = slateIds.length ? await db.select().from(schema.slates).where(inArray(schema.slates.id, slateIds)) : [];
  const slateById = new Map(slateRows.map(s => [s.id, s]));
  const playerRows = slateIds.length ? await db.select().from(schema.players).where(inArray(schema.players.slateId, slateIds)) : [];
  const playersBySlate = new Map<number, typeof playerRows>();
  for (const p of playerRows) {
    const arr = playersBySlate.get(p.slateId) ?? [];
    arr.push(p);
    playersBySlate.set(p.slateId, arr);
  }

  // Pick one DK classic main slate per date.
  interface Candidate { key: string; date: string; slateId: number | null; rows: typeof hist; withActual: number; isMain: boolean; name: string; cap: number }
  const byDate = new Map<string, Candidate[]>();
  for (const [key, rows] of groups) {
    const slateId = rows[0].slateId;
    const slate = slateId != null ? slateById.get(slateId) : undefined;
    if (slate && slate.platform && slate.platform !== "draftkings") continue;
    if (slate?.gameType && !/classic/i.test(slate.gameType)) continue;
    if (slate && /showdown|single game|tiers/i.test(`${slate.name} ${slate.label ?? ""}`)) continue;
    if (rows.some(r => /^(CPT|MVP|CAPT)/i.test(r.position))) continue;
    const withActual = rows.filter(r => r.actualPoints != null).length;
    if (withActual === 0) continue;
    const date = String(rows[0].slateDate);
    const c: Candidate = {
      key, date, slateId, rows, withActual,
      isMain: slate?.isMain ?? false,
      name: slate?.name ?? "(slate row deleted)",
      cap: slate?.salaryCap ?? 50_000,
    };
    const arr = byDate.get(date) ?? [];
    arr.push(c);
    byDate.set(date, arr);
  }
  const chosen = [...byDate.values()].map(cands =>
    cands.sort((a, b) => Number(b.isMain) - Number(a.isMain) || b.rows.length - a.rows.length)[0],
  ).sort((a, b) => a.date.localeCompare(b.date));

  if (chosen.length === 0) {
    console.log("No DK classic slates with actual points in the window.");
    await pgPool.end();
    process.exit(0);
  }

  const contests = loadContests(args.contests, args.sport);
  const csv: string[][] = [[
    "section", "slate_date", "slate_id", "source", "group", "n", "mae", "rmse", "r", "bias", "calib_slope",
    "mode", "lineup_actual", "lineup_projected", "optimal_actual", "pct_of_optimal", "cash_line", "cashed", "gpp_win", "gap_to_win",
  ]];
  const toNumOrNull = (v: unknown): Num => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

  const allEval: EvalPlayer[] = [];
  const lineupRows: Array<Record<string, string | number>> = [];
  const slateSummary: Array<Record<string, string | number>> = [];

  for (const c of chosen) {
    // Dedupe history per player: prefer rows with actuals, then latest id.
    const best = new Map<string, (typeof hist)[number]>();
    for (const h of c.rows) {
      const k = h.draftKingsPlayerId != null ? `dk:${h.draftKingsPlayerId}` : `n:${normName(h.playerName)}|${h.team}`;
      const prev = best.get(k);
      if (!prev || (prev.actualPoints == null && h.actualPoints != null) ||
        ((prev.actualPoints == null) === (h.actualPoints == null) && h.id > prev.id)) best.set(k, h);
    }
    const slatePlayers = c.slateId != null ? playersBySlate.get(c.slateId) ?? [] : [];
    const byDk = new Map(slatePlayers.filter(p => p.draftKingsPlayerId != null).map(p => [p.draftKingsPlayerId!, p]));
    const byName = new Map(slatePlayers.map(p => [`${normName(p.name)}|${p.team}`, p]));

    let synthId = 900_000_000;
    const usedIds = new Set<number>();
    const evalPlayers: EvalPlayer[] = [];
    for (const [k, h] of best) {
      const p = (h.draftKingsPlayerId != null ? byDk.get(h.draftKingsPlayerId) : undefined) ?? byName.get(`${normName(h.playerName)}|${h.team}`);
      if (p && usedIds.has(p.id)) continue; // two history keys resolved to one slate player
      if (p) usedIds.add(p.id);
      evalPlayers.push({
        key: k,
        id: p?.id ?? synthId++,
        name: h.playerName,
        team: h.team,
        position: p?.position ?? h.position,
        salary: p?.salary ?? h.salary,
        fppg: toNumOrNull(p?.fppg),
        projected: toNumOrNull(p?.projectedPoints),
        snapshot: toNumOrNull(h.projectedPoints),
        actual: toNumOrNull(h.actualPoints),
        gameInfo: p?.gameInfo ?? null,
        injuryStatus: p?.injuryStatus ?? null,
      });
    }
    const scored = evalPlayers.filter(e => e.actual != null && (!args.excludeZero || e.actual !== 0));
    allEval.push(...scored);

    const pm = computeMetrics(scored.filter(e => e.snapshot != null).map(e => [e.snapshot!, e.actual!]));
    const fm = computeMetrics(scored.filter(e => e.fppg != null).map(e => [e.fppg!, e.actual!]));
    slateSummary.push({
      date: c.date, slate: c.slateId ?? "—", main: c.isMain ? "Y" : "?", players: evalPlayers.length, withActual: scored.length,
      "snap MAE": fmt(pm.mae), "snap r": fmt(pm.r, 3), "fppg MAE": fmt(fm.mae), "fppg r": fmt(fm.r, 3),
    });

    // ---- Lineup test ----
    const projOf = (e: EvalPlayer) => e.projected ?? e.snapshot ?? e.fppg ?? 0;
    const isOut = (s: string | null) => !!s && ["OUT", "O", "IR", "DOUBTFUL"].includes(s.toUpperCase().trim());
    const basePool = evalPlayers.map(e => ({
      id: e.id, slateId: c.slateId ?? 0, name: e.name, team: e.team, position: e.position, salary: e.salary,
      fppg: String(e.fppg ?? projOf(e)), projectedPoints: String(isOut(e.injuryStatus) ? 0 : projOf(e)),
      opponent: null, gameInfo: e.gameInfo ?? "", injuryStatus: null, injuryDetail: null, boostScore: null, boostReason: null,
      draftKingsPlayerId: null, fanDuelPlayerId: null, yahooPlayerId: null, fanDuelSalary: null, yahooSalary: null, isConfirmedStarter: false,
    })) as any[];
    const actualById = new Map(evalPlayers.map(e => [e.id, e.actual ?? 0]));
    const scoreLineup = (lineup: any[]) => lineup.reduce((s, p) => s + (actualById.get(p.id) ?? 0), 0);
    const baseConstraints = {
      slateId: c.slateId ?? 0, lockedPlayerIds: [], excludedPlayerIds: [], lineupCount: 1,
      maxSalary: c.cap, deterministicObjective: true,
    };
    const run = (poolIn: any[], contestType: "cash" | "gpp") => {
      try {
        const r: any = solveLineup(poolIn, { ...baseConstraints, contestType } as any, args.sport, "draftkings", undefined, { timeoutMs: 8_000 });
        if (r?.error || !r?.lineup?.length) return { error: r?.error ?? "no lineup", lineup: [] as any[], proj: 0 };
        return { error: null, lineup: r.lineup as any[], proj: Number(r.totalProjectedPoints) || 0 };
      } catch (err: any) {
        return { error: err?.message ?? String(err), lineup: [] as any[], proj: 0 };
      }
    };
    const optimal = run(basePool.map(p => ({ ...p, projectedPoints: String(actualById.get(p.id) ?? 0) })), "cash");
    const optimalActual = optimal.error ? null : scoreLineup(optimal.lineup);
    const bench = contests.get(c.date) ?? { cash: null, win: null };
    const cashLine = bench.cash ?? args.cashLine;
    const gppWin = bench.win ?? args.gppWin;

    for (const mode of ["cash", "gpp"] as const) {
      const r = run(basePool, mode);
      const act = r.error ? null : scoreLineup(r.lineup);
      const pct = act != null && optimalActual ? (act / optimalActual) * 100 : null;
      const cashed = act != null && cashLine != null ? (act >= cashLine ? "Y" : "N") : "—";
      const gap = act != null && gppWin != null ? gppWin - act : null;
      lineupRows.push({
        date: c.date, slate: c.slateId ?? "—", mode,
        proj: r.error ? `ERR: ${String(r.error).slice(0, 40)}` : fmt(r.proj, 1),
        actual: fmt(act, 1), optimal: fmt(optimalActual, 1), "%opt": fmt(pct, 1),
        cashLine: fmt(cashLine, 1), cashed, gppWin: fmt(gppWin, 1), gap: fmt(gap, 1),
      });
      csv.push([
        "lineup", c.date, String(c.slateId ?? ""), "projected", "", "", "", "", "", "", "",
        mode, fmt(act), r.error ? "" : fmt(r.proj), fmt(optimalActual), fmt(pct), fmt(cashLine), cashed, fmt(gppWin), fmt(gap),
      ]);
    }

    for (const [source, m] of [["snapshot", pm], ["fppg", fm]] as const) {
      csv.push(["slate_accuracy", c.date, String(c.slateId ?? ""), source, "all", String(m.n), fmt(m.mae), fmt(m.rmse), fmt(m.r, 4), fmt(m.bias), fmt(m.slope, 4)]);
    }
  }

  // ---- Pooled accuracy ----
  console.log("Slates analysed:");
  printTable(slateSummary);

  const sources: Array<{ name: string; get: (e: EvalPlayer) => Num }> = [
    { name: "fppg (DK baseline)", get: e => e.fppg },
    { name: "projected (players table)", get: e => e.projected },
    { name: "snapshot (history)", get: e => e.snapshot },
  ];
  const groupings: Array<{ name: string; key: (e: EvalPlayer) => string }> = [
    { name: "all", key: () => "all" },
    { name: "tier", key: e => salaryTier(e.salary) },
    { name: "pos", key: e => String(e.position || "?").split("/")[0] },
  ];
  console.log(`\nProjection accuracy (pooled, ${allEval.length} player-games; bias + = too high; slope 1.0 = calibrated):`);
  const accRows: Array<Record<string, string | number>> = [];
  for (const src of sources) {
    for (const g of groupings) {
      const buckets = new Map<string, Array<[number, number]>>();
      for (const e of allEval) {
        const p = src.get(e);
        if (p == null) continue;
        const k = g.key(e);
        const arr = buckets.get(k) ?? [];
        arr.push([p, e.actual!]);
        buckets.set(k, arr);
      }
      for (const [k, pairs] of [...buckets.entries()].sort()) {
        const m = computeMetrics(pairs);
        accRows.push({ source: src.name, group: g.name === "all" ? "all" : `${g.name}:${k}`, n: m.n, MAE: fmt(m.mae), RMSE: fmt(m.rmse), r: fmt(m.r, 3), bias: fmt(m.bias), slope: fmt(m.slope, 3) });
        csv.push(["accuracy", "", "", src.name, g.name === "all" ? "all" : `${g.name}:${k}`, String(m.n), fmt(m.mae), fmt(m.rmse), fmt(m.r, 4), fmt(m.bias), fmt(m.slope, 4)]);
      }
    }
  }
  printTable(accRows);

  console.log("\nLineup test (deterministic solveLineup, no locks; optimal = hindsight lineup on actuals):");
  printTable(lineupRows);
  if (!args.contests && args.cashLine == null && args.gppWin == null) {
    console.log("  Tip: pass --cash-line/--gpp-win or --contests file.csv (date,sport,cash_line,winning_score) for contest benchmarks.");
  }

  const outFile = args.out ?? path.resolve(process.cwd(), `backtest-${args.sport.toLowerCase()}-${todayStr}.csv`);
  fs.writeFileSync(outFile, csv.map(r => r.map(csvEscape).join(",")).join("\n") + "\n");
  console.log(`\nCSV written to ${outFile}`);

  await pgPool.end().catch(() => {});
  process.exit(0);
}

main().catch(err => {
  console.error("[backtest] failed:", err);
  process.exit(1);
});
