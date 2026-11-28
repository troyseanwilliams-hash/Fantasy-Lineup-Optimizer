/**
 * Which stat types make sense for which positions. The estimate generator used to apply every stat to every
 * player, which produced lines such as "Pass Yards" for a running back or "Saves" for an NHL skater.
 * Stats not listed for a sport apply to everyone (for example Fantasy Score, NBA stats, golf).
 */
const PITCHERS = ["P", "SP", "RP"];
const NHL_SKATERS = ["C", "W", "LW", "RW", "D"];

const RULES: Record<string, Record<string, string[] | { not: string[] }>> = {
  NFL: {
    "Pass Yards": ["QB"],
    "Rush Yards": ["QB", "RB"],
    "Rec Yards": ["RB", "WR", "TE"],
    "TDs": ["QB", "RB", "WR", "TE"],
  },
  NHL: {
    "Goals": NHL_SKATERS,
    "Assists": NHL_SKATERS,
    "Shots on Goal": NHL_SKATERS,
    "Saves": ["G"],
  },
  MLB: {
    "Hits+Runs+RBIs": { not: PITCHERS },
    "Total Bases": { not: PITCHERS },
    "Strikeouts": PITCHERS,
  },
  SOCCER: {
    "Shots": { not: ["GK"] },
  },
};

export function statAppliesToPosition(sport: string, stat: string, position: string | null | undefined): boolean {
  const rule = RULES[sport.toUpperCase()]?.[stat];
  if (!rule) return true;
  const parts = String(position ?? "").toUpperCase().split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false; // unknown position: skip position-specific stats rather than guess
  return Array.isArray(rule) ? parts.some((p) => rule.includes(p)) : parts.every((p) => !rule.not.includes(p));
}
