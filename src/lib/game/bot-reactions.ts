// #3238: a bot's two-word reaction, shown in a small bubble under its own seat (BotReaction.tsx). Presentation only: this
// module reads two settled states, an earlier and a later one, and says which bot would react and with which line. It never
// dispatches, never touches GameState, saves, the log or messages, and no timer in play waits for it, so a bot's turn is as
// long with reactions as without. It reads only what every seat and watcher is sent (card counts, never kinds), so the
// same line shows in practice and at an online table.
import { legalSettle, publicVP, teamOf } from "./rules";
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

// The lines the public log gained between the two states, oldest first. The log keeps its last 200 lines, so a full one
// is matched by its overlap. Two states that share no line are too far apart to react to (a seat back after a long gap).
function newLines(before: GameState, after: GameState) {
  for (let n = 0; n <= after.log.length; n++) {
    const kept = after.log.length - n;
    if (kept > before.log.length) continue;
    if (!kept && before.log.length) return [];
    const from = before.log.length - kept;
    if (after.log.slice(0, kept).every((line, i) => line === before.log[from + i])) return after.log.slice(kept);
  }
  return [];
}

// The one reaction the step from `before` to `after` earns, or null. The two states need not be one action apart: an
// online host applies a person's move and every bot move after it and sends one state, and a seat that reconnects skips
// states too. So who was robbed, who discarded, who moved the wayfarer and who traded are read from the public log lines
// the step added (rules.ts `applyAction` writes one per action, in the same words in practice and from the host), never
// guessed from card counts, which a bank trade or a build changes as well. When a step earns more than one line, the
// first of these wins: the end of the game, a theft or a discard, the wayfarer on its tile, a completed trade, the
// longest path, a spot it could have built on.
export function botReaction(before: GameState | null | undefined, after: GameState | null | undefined): BotReaction | null {
  // An online seat's view carries the seed only once the game is over, so a seed that appears is the same game.
  if (!before || !after || before === after || (before.seed && after.seed && before.seed !== after.seed) || before.players.length !== after.players.length) return null;
  if (before.phase === "over" || before.phase === "rollOff" || before.phase.startsWith("setup")) return null;
  const bots = after.players.filter(bot);
  if (!bots.length) return null;
  // The log names players, so two seats with one name cannot be told apart: say nothing rather than guess.
  if (new Set(after.players.map((p) => p.name)).size !== after.players.length) return null;

  // "So close.": the game ends and a bot that did not win has 8 points or more. The closest one says it. The winner's
  // partner in two against two won as well, so it says nothing.
  if (after.phase === "over") {
    const won = teamOf(after, after.winner ?? "");
    const near = bots
      .filter((p) => !won.includes(p.id) && publicVP(after, p.id) >= CLOSE_POINTS)
      .sort((a, b) => publicVP(after, b.id) - publicVP(after, a.id))[0];
    return near ? said(near, "close") : null;
  }

  const lines = newLines(before, after).reverse();
  // Who moved the wayfarer in a line, and whom it cost a good: "<mover> moves the wayfarer — <mover> gains 1 good;
  // <victim> loses 1 good." (or "plays Wayfarer"; "no goods change hands" when nobody is robbed).
  const wayfarer = (line: string) => {
    for (const mover of after.players) {
      for (const verb of ["moves the wayfarer", "plays Wayfarer"]) {
        const head = `${mover.name} ${verb} — `;
        if (!line.startsWith(head)) continue;
        const rest = line.slice(head.length);
        const victim = after.players.find((p) => [".", ";"].some((end) => rest.startsWith(`${mover.name} gains 1 good; ${p.name} loses 1 good${end}`)));
        return { mover, victim };
      }
    }
    return null;
  };
  const moves = lines.map(wayfarer).filter((m) => !!m);

  // "Ouch.": it is stolen from, or it discards on a seven ("<name> discards <n> goods.").
  const robbed = moves.find((m) => bot(m.victim))?.victim;
  if (robbed) return said(robbed, "ouch");
  const discarded = bots.find((p) => lines.some((line) => line.startsWith(`${p.name} discards `) && line.endsWith(" goods.")));
  if (discarded) return said(discarded, "ouch");

  // "Blocked!": the wayfarer now stands on a tile it has a building on, and the last to move it was someone else.
  if (moves.length && before.robberHex !== after.robberHex) {
    const owners = new Set(after.vertices.filter((v) => v.building && v.hexes.includes(after.robberHex)).map((v) => v.building!.playerId));
    const blocked = bots.find((p) => p.id !== moves[0]!.mover.id && owners.has(p.id));
    if (blocked) return said(blocked, "blocked");
  }

  // "Thank you.": a table trade with it completes ("<asker> traded <goods> to <taker> for <goods>."; a bank trade ends
  // "to a dock" or "to the bank" instead of a seat's name). The bot that asked says it; else the bot that accepted.
  for (const line of lines) {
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
  for (const founded of after.vertices.filter((v) => v.building?.kind === "outpost" && !before.vertices.find((b) => b.id === v.id)?.building)) {
    const envious = bots.find((p) => p.id !== founded.building!.playerId && legalSettle(before, p.id, false).includes(founded.id));
    if (envious) return said(envious, "spot");
  }
  return null;
}
