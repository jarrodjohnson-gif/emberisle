// #1924: the public record of one committed theft (docs/design/rat-robbery.md, "Committed capture contract"). It holds
// public ids and the committed sequence only, never a resource, a hand, a deck or a fortune.
import { cards } from "./rules";
import type { Action, GameState } from "./types";

export type PublicRobbery = { kind: "robbery"; gameId: string; seq: number; actorId: string; victimId: string; hexId: string; quantity: 1 };

// One rules transaction: the state before an action and the rules' result for it. Any mismatch is no record.
export function captureRobbery(gameId: string, before: GameState, after: GameState, actorId: string, action: Action): PublicRobbery | null {
  const hexId = after.robberHex;
  if ((action.type !== "moveRobber" && action.type !== "playKnight") || hexId === before.robberHex || hexId !== action.hexId) return null;
  // Two cards move in all, only the actor's hand grows and one other shrinks: one card, actor from victim. The rules keep
  // the seat order, so a missing or moved seat counts NaN and never matches.
  let victimId = "";
  let thief = "";
  let moved = after.players.length - before.players.length;
  before.players.forEach((p, i) => {
    const q = after.players[i];
    const d = q?.id === p.id ? cards(q) - cards(p) : NaN;
    moved += Math.abs(d);
    if (d < 0) victimId = p.id;
    if (d > 0) thief = p.id;
  });
  if (moved !== 2 || thief !== actorId) return null;
  // No victim ("") has no building, so a theft from nobody is no record.
  if (!after.vertices.some((v) => v.building?.playerId === victimId && v.hexes.includes(hexId))) return null;
  return { kind: "robbery", gameId, seq: after.seq, actorId, victimId, hexId, quantity: 1 };
}
