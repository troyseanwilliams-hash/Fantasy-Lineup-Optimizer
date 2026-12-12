import type { PlatformConfig, StoredRosterConstruction } from "@shared/platform-config";

type ConstraintMap = Record<string, { min?: number; max?: number }>;

const CAPTAIN_WORDS = new Set(["CPT", "CAPTAIN", "MVP"]);

function stripSuffix(slot: string): string {
  return slot.toUpperCase().replace(/(\d+)$/, "");
}

function fixedSignature(slotName: string, basePositions: string[]): Set<string> {
  const all = new Set(basePositions);
  const pick = (ids: string[]) => new Set(ids.filter((id) => all.has(id)));
  switch (slotName.toUpperCase()) {
    case "G":
      return pick(["PG", "SG"]);
    case "F":
      return pick(["SF", "PF"]);
    case "UTIL":
      return new Set(all);
    case "FLEX": {
      const nfl = pick(["RB", "WR", "TE"]);
      return nfl.size > 0 ? nfl : new Set(all);
    }
    case "W":
      return pick(["LW", "RW"]);
    case "SKATER":
      return pick(["LW", "RW", "C", "D"]);
    default:
      return new Set<string>();
  }
}

export function deriveConstructionFromDraftables(
  rows: unknown,
  sport: string,
  base: PlatformConfig,
): { construction: StoredRosterConstruction | null; reason: string } {
  try {
    if (!Array.isArray(rows) || rows.length === 0 || !base || !Array.isArray(base.slots) || !Array.isArray(base.positionFilters)) {
      return { construction: null, reason: "insufficient draftables or base config" };
    }

    const list = rows as Array<Record<string, unknown>>;
    const slotKeyOf = (row: Record<string, unknown>): unknown => row.rosterSlotId ?? row.rosterSlot;
    const withSlot = list.filter((row) => {
      const key = slotKeyOf(row);
      return key !== null && key !== undefined && key !== "";
    });
    if (withSlot.length < Math.ceil(list.length * 0.5)) {
      return { construction: null, reason: "slot ids absent" };
    }

    const basePositions = base.positionFilters.map((p) => String(p).toUpperCase());
    const basePositionSet = new Set(basePositions);
    const baseSlotsUpper = base.slots.map((s) => String(s).toUpperCase());

    const flexSignatures = new Map<string, Set<string>>();
    for (const rawSlot of baseSlotsUpper) {
      const bare = stripSuffix(rawSlot);
      if (basePositionSet.has(bare) || CAPTAIN_WORDS.has(bare)) continue;
      const sig = fixedSignature(bare, basePositions);
      if (sig.size > 0) flexSignatures.set(bare, sig);
    }

    const groups = new Map<string, { keyText: string; positions: Set<string>; captainFlaggedOnly: boolean }>();
    for (const row of withSlot) {
      const key = slotKeyOf(row);
      const keyText = String(key).toUpperCase().trim();
      let group = groups.get(String(key));
      if (!group) {
        group = { keyText, positions: new Set<string>(), captainFlaggedOnly: true };
        groups.set(String(key), group);
      }
      const rawPosition = typeof row.position === "string" ? row.position : "";
      const parts = rawPosition.split("/").map((p) => p.trim().toUpperCase()).filter(Boolean);
      for (const part of parts) {
        if (CAPTAIN_WORDS.has(part)) continue;
        group.positions.add(part);
        group.captainFlaggedOnly = false;
      }
      if (parts.length > 0 && parts.every((p) => CAPTAIN_WORDS.has(p))) {
        group.captainFlaggedOnly = true;
      }
    }
    if (groups.size === 0) return { construction: null, reason: "slot ids absent" };

    let captainName: string | null = null;
    const dedicatedCounts = new Map<string, number>();
    const flexCounts = new Map<string, number>();
    const namedFlex: string[] = [];

    const matchFlex = (positions: Set<string>): string | null => {
      for (const [name, sig] of flexSignatures) {
        if (name === "UTIL") {
          if (positions.size >= 3 && [...positions].every((p) => sig.has(p))) return name;
          continue;
        }
        if (positions.size === sig.size && [...positions].every((p) => sig.has(p))) return name;
      }
      return null;
    };

    const flexSignatureFor = (name: string): Set<string> => flexSignatures.get(stripSuffix(name)) ?? new Set<string>();

    for (const group of groups.values()) {
      const isCaptainKey = CAPTAIN_WORDS.has(group.keyText);
      if (isCaptainKey || (group.captainFlaggedOnly && group.positions.size === 0)) {
        const name = group.keyText === "MVP" ? "MVP" : "CPT";
        if (captainName !== null) return { construction: null, reason: "multiple captain slots" };
        captainName = name;
        continue;
      }
      if (group.positions.size === 0) return { construction: null, reason: "unmatched slot signature" };
      if (group.positions.size === 1) {
        const only = [...group.positions][0];
        if (basePositionSet.has(only)) {
          dedicatedCounts.set(only, (dedicatedCounts.get(only) ?? 0) + 1);
          continue;
        }
        const flex = matchFlex(group.positions);
        if (!flex) return { construction: null, reason: "unmatched slot signature" };
        flexCounts.set(flex, (flexCounts.get(flex) ?? 0) + 1);
        namedFlex.push(flex);
        continue;
      }
      const flex = matchFlex(group.positions);
      if (!flex) return { construction: null, reason: "unmatched slot signature" };
      flexCounts.set(flex, (flexCounts.get(flex) ?? 0) + 1);
      namedFlex.push(flex);
    }

    const withSuffix = (name: string, occurrence: number): string => (occurrence <= 1 ? name : `${name}${occurrence}`);
    const dedicatedNamed: string[] = [];
    for (const rawSlot of baseSlotsUpper) {
      const bare = stripSuffix(rawSlot);
      if (!basePositionSet.has(bare)) continue;
      const total = dedicatedCounts.get(bare) ?? 0;
      for (let i = 1; i <= total; i++) {
        if (!dedicatedNamed.includes(withSuffix(bare, i))) dedicatedNamed.push(withSuffix(bare, i));
      }
      dedicatedCounts.set(bare, 0);
    }
    for (const [pos, total] of dedicatedCounts) {
      for (let i = 1; i <= total; i++) {
        const name = withSuffix(pos, i);
        if (!dedicatedNamed.includes(name)) dedicatedNamed.push(name);
      }
    }

    const orderedFlex: string[] = [];
    const seenFlex = new Set<string>();
    for (const rawSlot of baseSlotsUpper) {
      const bare = stripSuffix(rawSlot);
      if (basePositionSet.has(bare) || CAPTAIN_WORDS.has(bare)) continue;
      const total = flexCounts.get(bare) ?? 0;
      for (let i = 1; i <= total; i++) {
        const name = withSuffix(bare, i);
        if (!seenFlex.has(name)) {
          seenFlex.add(name);
          orderedFlex.push(name);
        }
      }
    }
    for (const name of namedFlex) {
      if (!seenFlex.has(name)) {
        seenFlex.add(name);
        orderedFlex.push(name);
      }
    }

    const slots: string[] = [...(captainName ? [captainName] : []), ...dedicatedNamed, ...orderedFlex];
    const rosterSize = slots.length;
    if (rosterSize !== base.rosterSize) {
      return { construction: null, reason: `rosterSize mismatch: derived ${rosterSize} vs base ${base.rosterSize}` };
    }

    const sortCopy = (arr: string[]) => [...arr].sort();
    const sameMultiset = JSON.stringify(sortCopy(slots)) === JSON.stringify(sortCopy(baseSlotsUpper));
    if (!sameMultiset) {
      const vocab = new Set(baseSlotsUpper);
      if (!slots.every((s) => vocab.has(s.toUpperCase()))) {
        return { construction: null, reason: "unmatched slot signature" };
      }
      const baseDedicated = new Map<string, number>();
      for (const s of baseSlotsUpper) {
        const bare = stripSuffix(s);
        if (basePositionSet.has(bare)) baseDedicated.set(bare, (baseDedicated.get(bare) ?? 0) + 1);
      }
      const derivedDedicatedBare = dedicatedNamed.map(stripSuffix);
      for (const pos of basePositions) {
        const derivedCount = derivedDedicatedBare.filter((p) => p === pos).length;
        if (derivedCount !== (baseDedicated.get(pos) ?? 0)) {
          return { construction: null, reason: "unmatched slot signature" };
        }
      }
    }

    const positionConstraints: ConstraintMap = {};
    for (const pos of basePositions) {
      const min = dedicatedNamed.filter((s) => stripSuffix(s) === pos).length;
      let max = 0;
      for (const slot of slots) {
        const bare = stripSuffix(slot);
        if (CAPTAIN_WORDS.has(bare)) continue;
        if (basePositionSet.has(bare)) {
          if (bare === pos) max++;
        } else if (flexSignatureFor(slot).has(pos)) {
          max++;
        }
      }
      positionConstraints[pos] = { min, max };
    }

    const basePc: ConstraintMap = (base.positionConstraints ?? {}) as ConstraintMap;
    for (const [pos, constraint] of Object.entries(basePc)) {
      const key = pos.toUpperCase();
      if (typeof constraint?.min === "number" && (positionConstraints[key]?.min ?? 0) < constraint.min) {
        return { construction: null, reason: "looser than config" };
      }
    }

    const aggregateConstraints: ConstraintMap = {};
    const baseAgg: ConstraintMap = (base.aggregateConstraints ?? {}) as ConstraintMap;
    const flexBarePresent = new Set(orderedFlex.map(stripSuffix));
    for (const [name, constraint] of Object.entries(baseAgg)) {
      if (flexBarePresent.has(name.toUpperCase())) aggregateConstraints[name] = { ...constraint };
    }

    void sport;
    return {
      construction: {
        slots,
        positionConstraints,
        aggregateConstraints,
        rosterSize,
        salaryCap: base.salaryCap,
        source: "dk-draftables",
        capturedAt: new Date().toISOString(),
      } as StoredRosterConstruction,
      reason: "derived from draftables",
    };
  } catch (err) {
    return { construction: null, reason: err instanceof Error ? err.message : String(err) };
  }
}
