import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link, useSearch } from "wouter";
import { Lock, Crown, ArrowUpRight, ArrowDownRight, Trophy, Activity, Target, Dribbble, Clock, Info, Scale, Star, Gift } from "lucide-react";
import { PROPS_ACTIVE_SPORTS } from "@shared/platform-config";
import { isTopPick } from "@shared/prop-picks";
import { parseGameInfo, sanitizeGameInfo } from "@/lib/game-info";
import { usePageMeta } from "@/hooks/use-page-meta";

const SPORT_LOGO_PATH: Record<string, string> = {
  NBA: "nba", NHL: "nhl", MLB: "mlb", NFL: "nfl",
};

const TEAM_ABBREV_MAP: Record<string, string> = {
  PHX: "phx", WSH: "wsh", WAS: "wsh", BKN: "bkn", NYK: "ny", NYM: "nym",
  NYY: "nyy", NYJ: "nyj", NYR: "nyr", NYI: "nyi", LAL: "lal", LAC: "lac",
  NOP: "no", SAS: "sa", GS: "gs", SA: "sa", NO: "no", TB: "tb", SF: "sf",
  GB: "gb", NE: "ne", KC: "kc", LV: "lv", JAX: "jax", IND: "ind",
};

function getTeamLogoUrl(team: string, sport: string): string {
  const sportPath = SPORT_LOGO_PATH[sport] || "nba";
  const abbrev = TEAM_ABBREV_MAP[team] || team.toLowerCase();
  return `https://a.espncdn.com/i/teamlogos/${sportPath}/500/${abbrev}.png`;
}

function TeamLogo({ team, sport, size = 20 }: { team: string; sport: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={getTeamLogoUrl(team, sport)}
      alt={team}
      className="rounded-full bg-slate-800/50 object-contain shrink-0"
      style={{ width: size, height: size }}
      onError={() => setFailed(true)}
      data-testid={`team-logo-${team.toLowerCase()}`}
    />
  );
}

interface PropBet {
  id: number;
  sport: string;
  playerName: string;
  team: string;
  opponent: string | null;
  propType: string;
  line: string;
  /** Side with the better expected value at the best available price ("Over" | "Under"). */
  pick: string;
  /** Consensus no-vig probability (%) of `pick` across US sportsbooks. */
  confidence: string;
  gameInfo: string | null;
  isLocked: boolean;
  /** Expected value (%) of `pick` at the best price; positive = the price beats the consensus. */
  edge?: string | null;
  bestOdds?: number | null;
  bestBook?: string | null;
  /** Set by the server (shared/prop-picks.ts). */
  isTopPick?: boolean;
  /** Today's free pick for this sport (guest and free plans). */
  isFreePick?: boolean;
  bookCount?: number | null;
}

function formatAmerican(odds: number): string {
  return odds > 0 ? `+${odds}` : `${odds}`;
}

interface PropsResponse {
  props: PropBet[];
  tier: string;
  totalCount: number;
  lockedCount?: number;
  /** Top Picks hidden from this plan. */
  lockedTopPicks?: number;
  topPickCount?: number;
  maxPerSport: number;
  /** True while the server is fetching today's lines. */
  refreshing?: boolean;
}

const SPORT_ICON_COMPONENTS: Record<string, typeof Trophy> = {
  NBA: Dribbble,
  NHL: Activity,
  MLB: Target,
  NFL: Trophy,
};

function getGameTime(gameInfo: string | null): { matchup: string; time: string | null } {
  if (!gameInfo) return { matchup: "", time: null };
  const display = sanitizeGameInfo(gameInfo);
  const dotMatch = display.match(/^(.*?)\s*·\s*(.+)$/);
  if (dotMatch) return { matchup: dotMatch[1].trim(), time: dotMatch[2].trim() };
  const parsed = parseGameInfo(display);
  return { matchup: display, time: parsed.time || null };
}

function PropCard({ prop }: { prop: PropBet }) {
  const prob = Number(prop.confidence);
  const hasProb = Number.isFinite(prob);
  const isOver = prop.pick === "Over";
  const edge = prop.edge != null ? Number(prop.edge) : null;
  const books = prop.bookCount ?? 0;
  const top = prop.isTopPick ?? isTopPick(edge, books);
  const { matchup, time } = getGameTime(prop.gameInfo);
  const hasTeams = Boolean(prop.team && prop.opponent);

  return (
    <Card className="bg-slate-800/30 border-border p-5 relative overflow-hidden" data-testid={`prop-card-${prop.id}`}>
      <div className="flex items-start justify-between mb-3 gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {hasTeams && (
            <div className="flex items-center gap-1 shrink-0" data-testid={`prop-teams-${prop.id}`}>
              <TeamLogo team={prop.team} sport={prop.sport} size={24} />
              <span className="text-[10px] font-black text-slate-500 mx-0.5">vs</span>
              <TeamLogo team={prop.opponent!} sport={prop.sport} size={24} />
            </div>
          )}
          <div className="min-w-0">
            <span className="text-[11px] font-bold text-slate-400 truncate block">
              {hasTeams ? `${prop.team} vs ${prop.opponent}` : matchup}
            </span>
            {time && (
              <div className="flex items-center gap-1 mt-0.5" data-testid={`prop-gametime-${prop.id}`}>
                <Clock className="w-3 h-3 text-emerald-400/70" />
                <span className="text-[11px] font-bold text-emerald-400/90">{time}</span>
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          {prop.isFreePick && (
            <Badge className="bg-sky-500/15 text-sky-300 border-sky-500/30 text-[10px] font-black" data-testid={`prop-free-${prop.id}`}>
              <Gift className="w-3 h-3 mr-1" /> FREE PICK
            </Badge>
          )}
          {top && edge != null && (
            <Badge className="bg-amber-500/15 text-amber-400 border-amber-500/30 text-[10px] font-black" data-testid={`prop-value-${prop.id}`}>
              <Star className="w-3 h-3 mr-1" /> TOP PICK +{edge.toFixed(1)}%
            </Badge>
          )}
        </div>
      </div>

      <h3 className="text-base font-bold text-white mb-2" data-testid={`prop-player-${prop.id}`}>{prop.playerName}</h3>

      <div className="flex items-center justify-between bg-slate-900/50 rounded-xl px-4 py-3 border border-slate-800/50">
        <div>
          <p className="text-[11px] font-bold text-slate-400 uppercase tracking-widest mb-0.5">{prop.propType}</p>
          <p className="text-lg font-black text-white">{prop.line}</p>
        </div>
        <div className="text-right">
          <div
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg font-black text-sm ${
              isOver ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"
            }`}
            data-testid={`prop-lean-${prop.id}`}
          >
            {isOver ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
            {prop.pick}
          </div>
          {hasProb && (
            <p className="text-[11px] text-slate-400 mt-1" data-testid={`prop-market-prob-${prop.id}`}>
              Market probability <span className="font-black text-white">{prob.toFixed(1)}%</span>
            </p>
          )}
        </div>
      </div>
      {prop.bestOdds != null && prop.bestBook ? (
        <p className="text-[11px] text-slate-400 mt-2" data-testid={`prop-best-price-${prop.id}`}>
          Best price <span className="font-black text-white">{formatAmerican(prop.bestOdds)}</span> at {prop.bestBook}
          {edge != null && <> · expected value <span className={`font-black ${edge > 0 ? "text-emerald-400" : "text-slate-300"}`}>{edge > 0 ? "+" : ""}{edge.toFixed(1)}%</span></>}
          {books > 0 && <span className="text-slate-500"> · {books} book{books !== 1 ? "s" : ""}</span>}
        </p>
      ) : (
        <p className="text-[10px] text-slate-500 mt-2">Market lean: the side the sportsbook prices as more likely, with the vig removed.</p>
      )}
    </Card>
  );
}

function LockedPropCard({ index, sport, tier, isTop }: { index: number; sport: string; tier: string; isTop: boolean }) {
  const isGuest = tier === "guest";
  const upgradeText = isGuest ? "Sign In to Unlock" : tier === "star" ? "Upgrade to Champion" : "Upgrade Plan";
  return (
    <Card className="bg-slate-800/20 border-slate-800/50 p-5 relative overflow-hidden min-h-[168px]" data-testid={`prop-locked-${sport.toLowerCase()}-${index}`}>
      <div className="absolute inset-0 backdrop-blur-sm bg-slate-900/60 z-10 flex flex-col items-center justify-center">
        <Lock className="w-7 h-7 text-amber-500/60 mb-2" />
        <p className="text-sm font-bold text-slate-300 mb-1">{isTop ? "Top Pick" : "More lines"}</p>
        <p className="text-[11px] text-slate-400 mb-2">
          {isTop
            ? (tier === "star" ? "Included with Champion" : "Every Top Pick is included with Sharpshooter")
            : isGuest ? "Create a free account to see more lines" : "Included in higher plans"}
        </p>
        {isGuest ? (
          <Button size="sm" className="text-xs" onClick={() => (window.location.href = "/login")}>
            <Lock className="w-3 h-3 mr-1" /> {upgradeText}
          </Button>
        ) : (
          <Link href="/pricing">
            <Button size="sm" className="text-xs">
              <Crown className="w-3 h-3 mr-1" /> {upgradeText}
            </Button>
          </Link>
        )}
      </div>
    </Card>
  );
}

export default function PropBets() {
  usePageMeta({
    title: "Prop Bets - Best Value Player Props",
    description: "Today's player props from US sportsbooks, ranked by expected value against the market's no-vig consensus.",
    path: "/props",
  });
  const searchString = useSearch();
  const sportParam = new URLSearchParams(searchString).get("sport")?.toUpperCase() || null;
  const defaultSport = sportParam && (PROPS_ACTIVE_SPORTS as string[]).includes(sportParam)
    ? sportParam
    : PROPS_ACTIVE_SPORTS[0] || "NBA";
  const [sport, setSport] = useState<string>(defaultSport);

  useEffect(() => {
    setSport(defaultSport);
  }, [defaultSport]);

  const { data, isLoading } = useQuery<PropsResponse>({
    queryKey: [`/api/props?sport=${sport}`],
    // Poll quickly while the server is fetching today's lines.
    refetchInterval: (query) => (query.state.data?.refreshing ? 20000 : 300000),
  });

  const tier = data?.tier || "guest";
  const isGuest = tier === "guest";
  const isPro = tier === "pro";
  const sportProps = (data?.props || []).filter(p => p.sport === sport);
  const totalCount = data?.totalCount ?? 0;
  const lockedCount = isPro ? 0 : (data?.lockedCount ?? Math.max(0, totalCount - sportProps.length));
  const lockedTopPicks = isPro ? 0 : (data?.lockedTopPicks ?? 0);
  const SportIcon = SPORT_ICON_COMPONENTS[sport];

  return (
    <div className="min-h-screen">
      <div className="relative overflow-hidden">
        <img src="/images/props-hero.png" alt="" className="absolute inset-0 w-full h-full object-cover opacity-10" />
        <div className="absolute inset-0 bg-gradient-to-b from-emerald-950/60 via-slate-950/90 to-[#0F172A]" />

        <div className="relative container mx-auto px-4 pt-12 pb-8">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-3 mb-2">
                <h1 className="text-4xl font-black text-white tracking-tight" data-testid="prop-bets-title">Prop Bets</h1>
                <Badge className="bg-emerald-500/10 text-emerald-400 border-emerald-500/20 text-xs font-black">SPORTSBOOK LINES</Badge>
              </div>
              <p className="text-slate-400 max-w-2xl">
                Today's player props from US sportsbooks, ranked by value: each book's price compared with the other books' consensus odds.
                {isGuest && <span className="text-amber-400 font-bold ml-1">Sign in to see more lines.</span>}
              </p>
            </div>
            {isGuest ? (
              <Button onClick={() => (window.location.href = "/login")} data-testid="signin-props-btn">
                <Lock className="w-4 h-4 mr-2" /> Sign In
              </Button>
            ) : !isPro && (
              <Link href="/pricing">
                <Button data-testid="upgrade-props-btn">
                  <Crown className="w-4 h-4 mr-2" /> {tier === "star" ? "Upgrade to Champion" : "See More Lines"}
                </Button>
              </Link>
            )}
          </div>
        </div>
      </div>

      <div className="container mx-auto px-4 pb-12">
        <div className="flex gap-2 mb-6 flex-wrap" role="tablist" aria-label="Sport">
          {PROPS_ACTIVE_SPORTS.map(s => (
            <Button
              key={s}
              size="sm"
              role="tab"
              aria-selected={sport === s}
              variant={sport === s ? "default" : "ghost"}
              className={sport === s ? "font-black text-xs" : "text-slate-400 font-bold text-xs border border-slate-700/50"}
              onClick={() => setSport(s)}
              data-testid={`props-sport-${s.toLowerCase()}`}
            >
              {s}
            </Button>
          ))}
        </div>

        <div className="bg-slate-800/30 border border-slate-800 rounded-xl p-4 mb-8 flex gap-3" data-testid="market-probability-explainer">
          <Scale className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-400 leading-relaxed">
            <span className="font-bold text-white">Market probability</span> is the consensus across US sportsbooks: each book's Over and Under prices are converted to probabilities with its margin removed, then averaged.
            {" "}<span className="font-bold text-white">Expected value</span> prices the best available bet against the other books' consensus, so a book can't vouch for itself.
            {" "}<span className="font-bold text-white">Top Picks</span> beat that consensus by at least 3% (2% when three or more books quote the line).
            These are market-based estimates, not guarantees.
          </div>
        </div>

        <section className="mb-12" data-testid={`sport-section-${sport.toLowerCase()}`}>
          <div className="flex items-center gap-3 mb-4">
            {SportIcon && <SportIcon className="w-6 h-6 text-emerald-400" />}
            <h2 className="text-2xl font-black text-white tracking-tight">{sport}</h2>
            {sportProps.length > 0 && (
              <Badge variant="outline" className="text-[11px] font-bold border-slate-700 text-slate-400">
                {totalCount} line{totalCount !== 1 ? "s" : ""}
              </Badge>
            )}
          </div>

          {isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3, 4, 5, 6].map(i => <Skeleton key={i} className="h-44 bg-slate-800 rounded-2xl" />)}
            </div>
          ) : totalCount === 0 ? (
            <div className="py-12 px-4 text-center bg-slate-800/20 rounded-2xl border border-dashed border-slate-800/50" data-testid="props-empty-state">
              <Info className="w-6 h-6 text-slate-500 mx-auto mb-3" />
              <p className="text-slate-300 text-sm font-bold">
                {data?.refreshing ? `Fetching today's ${sport} lines…` : `No sportsbook lines posted yet for ${sport}.`}
              </p>
              <p className="text-slate-500 text-xs mt-1">
                {data?.refreshing ? "This usually takes under a minute." : "Lines appear here when sportsbooks post them for today's games."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {lockedTopPicks > 0 && (
                <div className="md:col-span-2 lg:col-span-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3" data-testid="locked-top-picks">
                  <p className="text-sm text-amber-200">
                    <Star className="inline w-4 h-4 mr-1 -mt-0.5 text-amber-400" />
                    <span className="font-black">{lockedTopPicks} more Top Pick{lockedTopPicks !== 1 ? "s" : ""}</span> for {sport} today.
                  </p>
                  {isGuest ? (
                    <Button size="sm" className="text-xs" onClick={() => (window.location.href = "/login")}>Create free account</Button>
                  ) : (
                    <Link href="/pricing"><Button size="sm" className="text-xs"><Crown className="w-3 h-3 mr-1" /> {tier === "star" ? "Upgrade to Champion" : "Unlock with Sharpshooter"}</Button></Link>
                  )}
                </div>
              )}
              {sportProps.map(prop => <PropCard key={prop.id} prop={prop} />)}
              {lockedCount > 0 && Array.from({ length: Math.min(lockedCount, 3) }).map((_, i) => (
                <LockedPropCard key={`locked-${sport}-${i}`} index={i} sport={sport} tier={tier} isTop={i < lockedTopPicks} />
              ))}
            </div>
          )}
        </section>

        <div className="border-t border-slate-800 pt-8 mt-4">
          <p className="text-[11px] text-slate-400 text-center max-w-2xl mx-auto leading-relaxed" data-testid="props-disclaimer">
            Lines are from US sportsbooks via third-party odds feeds and are for informational purposes only; they can move or come down at any time.
            Must be 21+ and present in states where sports betting is legal. Please play responsibly.
            If you or someone you know has a gambling problem, call 1-800-GAMBLER.
          </p>
        </div>
      </div>
    </div>
  );
}
