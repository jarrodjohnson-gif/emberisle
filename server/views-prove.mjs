// #2350: what each seat and a watcher may see, over about 2,000 states from seeded bot games. Node only: it imports the
// state views from server/views.mjs, which starts no server, and the rules and bot directly.
// For every state and every seat `you`, before the win:
// 1. Other players carry no `resources`, `goodsLost` or `tally`; their `hidden` and `boughtThisTurn` are all zero;
//    `goods` is their real hand size and `fortunes` their real hidden-card count.
// 2. `you` keeps its own `resources` and `hidden`, but no `goodsLost` or `tally`.
// 3. `deck` is `[]` and `deckLeft` the real deck length; no `seed`, `rng` or `winReason`.
// 4. `watchView` gives the same as `viewFor(game, null)`.
// 5. The JSON of the view holds no other player's exact `resources` object.
// Once over: every player carries `goodsLost` (0 when none); `viewFor` keeps `seed` and `rng`, `watchView` drops them.
import assert from "node:assert/strict";
import { applyAction } from "../src/lib/game/rules.ts";
import { chooseBotAction, shouldAcceptTrade } from "../src/lib/game/ai.ts";
import { createAnyGame } from "../src/lib/game/expanded.ts";
import { RESOURCES } from "../src/lib/game/types.ts";
import { viewFor, watchView } from "./views.mjs";

let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = (a, b, msg) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

// Dice and steals read crypto.getRandomValues; a seeded xorshift keeps every run repeatable.
let s = 1;
const word = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
crypto.getRandomValues = (buf) => {
  for (let i = 0; i < buf.length; i++) buf[i] = word();
  return buf;
};
const reseed = (seed) => { s = (Math.imul(seed + 1, 2654435761) >>> 0) || 1; };

const ZERO = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
const handSize = (p) => RESOURCES.reduce((n, r) => n + p.resources[r], 0);
const sum = (bag) => Object.values(bag).reduce((a, b) => a + b, 0);

// One bot game, every seat a bot. An action the rules refuse becomes a pass; an offer is answered by its target.
function play(seats, seed, cap = 4000) {
  reseed(seed);
  let g = createAnyGame({ seed, humans: [], bots: seats, wayfarerMode: seed % 2 ? "on" : "off" });
  const states = [g];
  const step = (actor, action) => {
    const r = applyAction(g, actor, action);
    if (!r.error) {
      g = r.state;
      states.push(g);
    }
    return r;
  };
  for (let n = 0; n < cap && g.phase !== "over"; n++) {
    const actor = g.phase === "discard" ? Object.keys(g.discardNeeded)[0] : g.current;
    const action = chooseBotAction(g, actor) ?? { type: "endTurn" };
    const r = step(actor, action);
    if (!r.error && g.trade) step(g.trade.to, { type: "respondTrade", accept: shouldAcceptTrade(g, g.trade.to, g.trade) });
    else if (r.error) step(actor, { type: "endTurn" });
  }
  return states;
}

// Keep every state in a rare phase (the roll-off, a discard, a robbery, the win) and every third of the rest.
const rare = (g) => ["rollOff", "discard", "robber", "over"].includes(g.phase);

const states = [];
let games = 0;
for (const seats of [3, 4, 5, 6]) {
  for (let k = 0; k < 3; k++) {
    const seed = 2350 + seats * 10 + k;
    play(seats, seed).forEach((g, i) => (rare(g) || i % 3 === 0) && states.push({ g, tag: `${seats} seats, seed ${seed}, step ${i}` }));
    games++;
  }
}

const seen = { phases: new Set(), discards: 0, robberies: 0, bought: 0, stolen: 0, over: 0, unique: 0 };
for (const { g, tag } of states) {
  seen.phases.add(g.phase);
  if (g.phase === "discard") seen.discards++;
  if (g.phase === "robber") seen.robberies++;
  if (g.players.some((p) => sum(p.boughtThisTurn) > 0)) seen.bought++;
  if (g.players.some((p) => (p.goodsLost ?? 0) > 0)) seen.stolen++;
  const before = JSON.stringify(g);

  if (g.phase === "over") {
    seen.over++;
    const watched = watchView(g);
    for (const you of [...g.players.map((p) => p.id), null]) {
      const v = viewFor(g, you);
      v.players.forEach((q, i) => eq(q.goodsLost, g.players[i].goodsLost ?? 0, `${tag}: over, ${you} sees ${q.id}'s goodsLost`));
      eq(v.seed, g.seed, `${tag}: over, viewFor(${you}) keeps the seed`);
      eq(v.rng, g.rng, `${tag}: over, viewFor(${you}) keeps the rng`);
      eq(v.deckLeft, g.deck.length, `${tag}: over, deckLeft`);
    }
    watched.players.forEach((q, i) => eq(q.goodsLost, g.players[i].goodsLost ?? 0, `${tag}: over, a watcher sees ${q.id}'s goodsLost`));
    ok(!("seed" in watched) && !("rng" in watched), `${tag}: over, watchView drops the seed and rng`);
    eq(JSON.stringify(g), before, `${tag}: views leave the game unchanged`);
    continue;
  }

  eq(watchView(g), viewFor(g, null), `${tag}: watchView equals viewFor(game, null)`);
  for (const you of [...g.players.map((p) => p.id), null]) {
    const v = viewFor(g, you);
    const who = `${tag}: ${you ?? "watcher"}`;
    eq(v.deck, [], `${who}: deck is empty`);
    eq(v.deckLeft, g.deck.length, `${who}: deckLeft is the real deck length`);
    for (const key of ["seed", "rng", "winReason"]) ok(!(key in v), `${who}: no ${key}`);
    const text = JSON.stringify(v);
    v.players.forEach((q, i) => {
      const p = g.players[i];
      eq(q.id, p.id, `${who}: seat order kept`);
      ok(!("goodsLost" in q) && !("tally" in q), `${who}: ${q.id} carries no goodsLost or tally`);
      if (p.id === you) {
        eq(q.resources, p.resources, `${who}: keeps its own resources`);
        eq(q.hidden, p.hidden, `${who}: keeps its own hidden fortunes`);
        return;
      }
      ok(!("resources" in q), `${who}: ${q.id} carries no resources`);
      eq(q.hidden, ZERO, `${who}: ${q.id}'s hidden is all zero`);
      eq(q.boughtThisTurn, ZERO, `${who}: ${q.id}'s boughtThisTurn is all zero`);
      eq(q.goods, handSize(p), `${who}: ${q.id}'s goods is its real hand size`);
      eq(q.fortunes, sum(p.hidden), `${who}: ${q.id}'s fortunes is its real hidden-card count`);
      // Only a hand no other object in the real game spells out: then any copy in the view came from that hand.
      const hand = JSON.stringify(p.resources);
      const rest = JSON.stringify({ ...g, players: g.players.map((x) => (x === p ? { ...x, resources: null } : x)) });
      if (!rest.includes(hand)) {
        seen.unique++;
        ok(!text.includes(hand), `${who}: the view holds no copy of ${q.id}'s resources ${hand}`);
      }
    });
  }
  eq(JSON.stringify(g), before, `${tag}: views leave the game unchanged`);
}

const PHASES = ["rollOff", "setupSettle", "setupRoad", "roll", "discard", "robber", "main", "over"];
for (const phase of PHASES) ok(seen.phases.has(phase), `states include the ${phase} phase`);
ok(states.length >= 1800, `about 2,000 states (got ${states.length})`);
for (const key of ["discards", "robberies", "bought", "stolen", "over", "unique"]) ok(seen[key] > 0, `states include ${key}`);
console.log(
  `views-prove: ${states.length} states from ${games} bot games (3 to 6 seats): ${seen.discards} discard, ${seen.robberies} robber, ` +
    `${seen.bought} with a bought fortune, ${seen.stolen} after a steal, ${seen.over} over; ${seen.unique} unique-hand leak checks`,
);
console.log(`views-prove: ${checks} checks passed`);
