// Short seat names for narrow seat cells (SeatRail). Kept apart from the component so a proof can run them in node.
import type { PlayerState } from "@/lib/game/types";

// A name with an emoji, or any character of two UTF-16 units, is cut by whole character: a plain slice counts units,
// so it can stop inside one and leave half of it on the seat (#3264). Every other name is cut exactly as before.
// The code-point fallback is for a browser without Intl.Segmenter.
const FANCY = /[\u{10000}-\u{10FFFF}\p{Extended_Pictographic}\u20E3]/u;
const WIDE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;
const seg = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const letters = (name: string) => (!FANCY.test(name) ? name.split("") : seg ? Array.from(seg.segment(name), (s) => s.segment) : Array.from(name));

// Hotseat's "Seat 2" .. "Seat 4" would all read "Sea", so a trailing number keeps the initial and the number ("S2").
export function shortName(name: string) {
  const n = /\d+$/.exec(name)?.[0];
  const all = letters(name);
  if (n) return `${all[0]}${n}`;
  // An emoji is about as wide as two letters, so it takes two of the cell's three places.
  let short = "";
  for (let i = 0, room = 3; i < all.length && (room -= WIDE.test(all[i]!) ? 2 : 1) >= 0; i++) short += all[i];
  return short;
}

// Three letters is what a narrow cell holds, so seats that still share a short form ("Ember", "Emberly") fall back to
// the initial and the seat number ("E1", "E2"): the cell's own number on a numbered table (#1608), else its place.
export function shortNames(players: Pick<PlayerState, "name" | "seat">[]) {
  const names = players.map((p) => p.name.replace(/ \(bot\)$/, ""));
  const short = names.map(shortName);
  return short.map((s, i) => (short.some((o, j) => j !== i && o === s) ? `${letters(names[i]!)[0]}${players[i]!.seat ?? i + 1}` : s));
}
