// bot-feed-online-prove's part-2 fixture, shared with bot-feed-online-fixture-prove (#2265). From a saved game at Ember's
// main phase: the bot is seated next and holds two paths' goods, Ember ends the turn, and the bot's roll and two paths A and
// B are chosen. The roll shows no 7 and pays Ember nothing, whose gain would take the centre (#721) in the push that brings
// the lines. A and B can be laid in either order, and the rules end both orders in the same board, hands, seq and log: when
// one path alone completes a longest path, "<bot> holds the longest path." lands after that path, so the two logs differ in
// order while both are right (#2265). Part 2 then holds the host to exactly that.
import { applyAction, legalRoads } from "../src/lib/game/rules.ts";

// Mutates `game`: the bot's goods, the bank and the seat order. `ended` is Ember's End turn; `dice` is null when no roll
// gives such a pair. The caller throws on either.
export function twoPathFixture(game, bot, emberId) {
  const botState = game.players.find((p) => p.id === bot);
  for (const r of ["timber", "clay"]) {
    const add = Math.max(0, 2 - botState.resources[r]);
    botState.resources[r] += add;
    game.bank[r] -= add;
  }
  const at = (id) => game.players.findIndex((p) => p.id === id);
  if (at(bot) !== (at(emberId) + 1) % 3) {
    const pineAt = game.players.findIndex((p) => p.id !== bot && p.id !== emberId);
    [game.players[at(bot)], game.players[pineAt]] = [game.players[pineAt], game.players[at(bot)]];
  }
  const nextId = game.players[(at(bot) + 1) % 3].id;
  const ended = applyAction(game, emberId, { type: "endTurn" });
  const out = { nextId, ended, dice: null, A: null, B: null, rolled: null };
  if (ended.error || ended.state.current !== bot) return out;
  const hand = (st) => Object.values(st.players.find((p) => p.id === emberId).resources).reduce((a, b) => a + b, 0);
  const lay = (s, a) => applyAction(s, bot, { type: "buildPath", edgeId: a }).state;
  const same = (s, a, b) => JSON.stringify(history(playOrder(s, bot, a, b))) === JSON.stringify(history(playOrder(s, bot, b, a)));
  for (let k = 0; k < 500; k++) {
    const rolled = applyAction(ended.state, bot, { type: "roll" });
    if (rolled.error || rolled.state.phase !== "main" || hand(rolled.state) !== hand(ended.state)) continue;
    const s = rolled.state;
    const roads = legalRoads(s, bot, false);
    const pair = roads.flatMap((a) => roads.map((b) => [a, b])).find(([a, b]) => a !== b && legalRoads(lay(s, a), bot, false).includes(b) && legalRoads(lay(s, b), bot, false).includes(a) && same(s, a, b));
    if (pair) return { ...out, dice: s.dice, A: pair[0], B: pair[1], rolled: s };
  }
  return out;
}

// The bot's turn from the roll on, by the rules alone: x, then y, then End turn.
export function playOrder(rolled, bot, x, y) {
  return [{ type: "buildPath", edgeId: x }, { type: "buildPath", edgeId: y }, { type: "endTurn" }].reduce((st, a) => applyAction(st, bot, a).state, rolled);
}

// What part 2 compares between the two orders.
export const history = (st) => ({ seq: st.seq, edges: st.edges, vertices: st.vertices, players: st.players, log: st.log.map((l) => (typeof l === "string" ? l : l.text)) });
