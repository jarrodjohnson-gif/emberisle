// #2350: what each seat and watcher may see, moved unchanged out of server/host.mjs so a proof can import it without
// starting a server (server/views-prove.mjs). Pure functions of a game, a seat id and a fog reveal set.
import { RESOURCES } from "../src/lib/game/types.ts";
import { veil } from "./fog.mjs";

// Hidden fortunes and the deck order stay on the host until the game ends.
// `seen` is the table's revealed hexes at a fog table (#2124), or none at an Off table; the rest are veiled until the win.
export function viewFor(game, you, seen = null) {
  if (game.phase === "over") return { ...game, deckLeft: game.deck.length, players: game.players.map(revealLoss) };
  return veil(closedView(game, you), seen);
}

// Goods lost to successful steals (#550) stay on the host until the win: no view carries them, not even the seat's own.
// At the win every seat and watcher gets the count with the final state, a 0 for a seat that lost nothing.
// #1452: so do the results screen's award counts (`tally`); the final state carries each seat's, when it has any.
function withoutLoss({ goodsLost, tally, ...rest }) {
  return rest;
}

function revealLoss(p) {
  return { ...p, goodsLost: p.goodsLost ?? 0 };
}

// A watcher gets the opponent view, and at the win the same reveal as the seats minus the seed and rng (#347).
// At a fog table a watcher sees the same shared reveals as every seat until the win (#2124).
export function watchView(game, seen = null) {
  if (game.phase !== "over") return veil(closedView(game, null), seen);
  const { seed, rng, ...open } = game;
  return { ...open, deckLeft: game.deck.length, players: game.players.map(revealLoss) };
}

function closedView(game, you) {
  // The seed rebuilds the whole fortune deck, and rng predicts which card a steal takes (#111).
  // Other players' hands go out as a count only, like cards held face down (#186).
  const { seed, rng, winReason, ...open } = game;
  return {
    ...open,
    deck: [],
    deckLeft: game.deck.length,
    players: game.players.map((p) =>
      p.id === you
        ? withoutLoss(p)
        : {
            ...withoutHand(withoutLoss(p)),
            goods: RESOURCES.reduce((n, r) => n + p.resources[r], 0),
            hidden: { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 },
            boughtThisTurn: { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 },
            fortunes: Object.values(p.hidden).reduce((a, b) => a + b, 0),
          },
    ),
  };
}

function withoutHand({ resources, ...rest }) {
  return rest;
}
