// #3238: a bot's two-word reaction, shown in a small bubble under its own seat (BotReaction.tsx). Presentation only: this
// module reads two settled states, one after the other, and says which bot would react and with which line. It never
// dispatches, never touches GameState, saves, the log or messages, and no timer in play waits for it, so a bot's turn is as
// long with reactions as without. It reads only what every seat and watcher is sent (card counts, never kinds), so the
// same line shows in practice and at an online table.
import { cards, legalSettle, publicVP } from "./rules";
import type { GameState, PlayerState } from "./types";

// The six lines, in the owner's words (issue #3238). `close` is said by a bot that loses with this many points or more.
export const REACTIONS = {
  spot: "Nice spot.",
  blocked: "Blocked!",
  ouch: "Ouch.",
  thanks: "Thank you.",
  path: "Longest path!",
  close: "So close.",
} as const;
export const CLOSE_POINTS = 8;
export type ReactionKind = keyof typeof REACTIONS;
export interface BotReaction {
  seat: string;
  kind: ReactionKind;
  text: string;
}

const bot = (p: PlayerState | undefined): p is PlayerState => p?.kind === "bot";
const said = (p: PlayerState, kind: ReactionKind): BotReaction => ({ seat: p.id, kind, text: REACTIONS[kind] });

// The lines the log gained in this step. The log keeps its last 200 lines, so a full one is matched by its overlap.
function newLines(before: GameState, after: GameState) {
  for (let n = 0; n <= 6; n++) {
    const kept = after.log.length - n;
    if (kept < 0 || kept > before.log.length) continue;
    const from = before.log.length - kept;
    if (after.log.slice(0, kept).every((line, i) => line === before.log[from + i])) return after.log.slice(kept);
  }
  return [];
}

// The one reaction this step earns, or null. `before` and `after` are consecutive states of the same game. When a step
// earns more than one, the first of these wins: the end of the game, a theft or a discard, the wayfarer on its tile, a
// completed trade, the longest path, a spot it could have built on.
export function botReaction(before: GameState | null | undefined, after: GameState | null | undefined): BotReaction | null {
  if (!before || !after || before === after || before.seed !== after.seed || before.players.length !== after.players.length) return null;
  if (before.phase === "over" || before.phase === "rollOff" || before.phase.startsWith("setup")) return null;
  const was = (id: string) => before.players.find((p) => p.id === id);
  const bots = after.players.filter(bot);
  if (!bots.length) return null;

  // "So close.": the game ends and a bot that did not win has 8 points or more. The closest one says it.
  if (after.phase === "over") {
    const near = bots
      .filter((p) => p.id !== after.winner && publicVP(after, p.id) >= CLOSE_POINTS)
      .sort((a, b) => publicVP(after, b.id) - publicVP(after, a.id))[0];
    return near ? said(near, "close") : null;
  }

  const moved = before.robberHex !== after.robberHex;
  // "Ouch.": it is stolen from (the wayfarer moved and it holds one card fewer), or it discards on a seven.
  const robbed = moved ? bots.find((p) => p.id !== after.current && cards(p) === cards(was(p.id)!) - 1) : undefined;
  if (robbed) return said(robbed, "ouch");
  const discarded = bots.find((p) => (before.discardNeeded[p.id] ?? 0) > 0 && !(after.discardNeeded[p.id] ?? 0) && cards(p) < cards(was(p.id)!));
  if (discarded) return said(discarded, "ouch");

  // "Blocked!": someone else moves the wayfarer onto a tile it has a building on.
  if (moved) {
    const owners = new Set(after.vertices.filter((v) => v.building && v.hexes.includes(after.robberHex)).map((v) => v.building!.playerId));
    const blocked = bots.find((p) => p.id !== after.current && owners.has(p.id));
    if (blocked) return said(blocked, "blocked");
  }

  // "Thank you.": a table trade with it completes (rules.ts logs "<asker> traded <goods> to <taker> for <goods>.", the
  // same line in practice and from the host). The bot that asked says it; else the bot that accepted.
  for (const line of newLines(before, after)) {
    for (const taker of after.players) {
      for (const asker of after.players) {
        if (asker === taker || !line.startsWith(`${asker.name} traded `) || !line.includes(` to ${taker.name} for `)) continue;
        const thankful = bot(asker) ? asker : bot(taker) ? taker : undefined;
        if (thankful) return said(thankful, "thanks");
      }
    }
  }

  // "Longest path!": it takes the award.
  if (after.longestRoad !== before.longestRoad && bot(after.players.find((p) => p.id === after.longestRoad))) {
    return said(after.players.find((p) => p.id === after.longestRoad)!, "path");
  }

  // "Nice spot.": someone else founds an outpost on a corner it could have built on (free, a corner clear of every
  // building, and on one of its own paths).
  const founded = after.vertices.find((v) => v.building?.kind === "outpost" && !before.vertices.find((b) => b.id === v.id)?.building);
  if (founded) {
    const envious = bots.find((p) => p.id !== founded.building!.playerId && legalSettle(before, p.id, false).includes(founded.id));
    if (envious) return said(envious, "spot");
  }
  return null;
}
