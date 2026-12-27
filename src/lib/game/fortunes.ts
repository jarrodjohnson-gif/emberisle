// #423: the one set of fortune names the player sees, in the seat menu's breakdown and the fortune tray alike. They follow
// the README's Names section (wayfarer, fortune; #411), not the Rule set prose (knight, path-building).
import type { DevKind, PlayerState } from "@/lib/game/types";

export const FORTUNES: { kind: DevKind; name: string; effect: string }[] = [
  { kind: "knight", name: "wayfarer", effect: "Move and block a hex. The wayfarer takes a card." },
  { kind: "road", name: "path", effect: "Lay two paths for free" },
  { kind: "plenty", name: "plenty", effect: "Take two goods from the bank" },
  { kind: "monopoly", name: "monopoly", effect: "Take every other seat's goods of one kind" },
  { kind: "vp", name: "points", effect: "A hidden point toward the win" },
];

// Your own fortunes by kind, "wayfarer ×1 · points ×2 (1 new)"; "" while you hold none.
export function fortuneBreakdown(p: PlayerState) {
  return FORTUNES.filter(({ kind }) => p.hidden[kind] > 0)
    .map(({ kind, name }) => `${name} ×${p.hidden[kind]}${p.boughtThisTurn[kind] > 0 ? ` (${p.boughtThisTurn[kind]} new)` : ""}`)
    .join(" · ");
}

// One effect per creation rule, shared by the tray and contextual help.
export const WAYFARER_EFFECT = {
  on: FORTUNES[0]!.effect,
  off: "Muster: add 1 to your army. No target needed.",
};
export function wayfarerRules(mode: import("./types").WayfarerMode) {
  const discard = "Anyone with over 7 goods discards half.";
  return `${discard} ${mode === "off" ? "The wayfarer is off here, so nothing is blocked or taken." : "The roller moves the wayfarer: that hex pays nothing, and they take 1 good from a player on it."}`;
}
