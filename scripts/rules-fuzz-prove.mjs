// #2338: random and malformed actions never break the rules engine. 80 seeded games of 3 to 6 seats mix bot moves with
// random actions of every type, whose fields are real ids, ids from nowhere and junk. For every applyAction call:
// 1. It does not throw.
// 2. The state passed in is unchanged, whether the action is refused or accepted.
// 3. An accepted action keeps the books: goods, fortunes, pieces, `seq` and points.
// 20 more games play with every table extra on (docs/design/extras.md), under the same three rules.
// Limits come from the engine: the fresh deal's bank, deck and pieces, and EXPANDED_BANK. Every random number is seeded,
// so a failure's seed and step replay exactly.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inspect, isDeepStrictEqual } from "node:util";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { EXPANDED_BANK, createAnyGame } from "../src/lib/game/expanded.ts";
import { addExtras, EXTRAS } from "../src/lib/game/extras.ts";
import { mulberry32 } from "../src/lib/game/random.ts";
import { applyAction, playable, totalVP } from "../src/lib/game/rules.ts";
import { POINTS, RESOURCES } from "../src/lib/game/types.ts";

const GAMES = 80;
const EXTRA_GAMES = 20;
const MAX_STEPS = 3000;
const JUNK = ["", "nowhere", "p9", "constructor", null, undefined, -1, 0, 0.5, NaN, Infinity, 1e308, true, {}, []];
const COUNTS = [1, 2, 0, -1, 0.5, NaN, Infinity, 1e308, "1", null];
const BAD_BAGS = [null, undefined, "timber", 3, NaN, true, [], [1, 1]];

let rand; // picks actors and actions
let dice; // the engine's own dice
crypto.getRandomValues = (buf) => {
  for (let i = 0; i < buf.length; i++) buf[i] = dice() * 2 ** 32;
  return buf;
};
Math.random = () => assert.fail("the engine used Math.random, so a run cannot be replayed");

const pick = (list) => list[Math.floor(rand() * list.length)];
const orJunk = (list) => (rand() < 0.75 ? pick(list) : pick(JUNK));
const ids = (list) => list.map((x) => x.id);
const good = () => orJunk(RESOURCES);

// Half the bags are well formed, so that some random offers get through.
function bag() {
  const kind = rand();
  if (kind < 0.15) return pick(BAD_BAGS);
  const names = () => (kind < 0.65 ? pick(RESOURCES) : String(good()));
  const count = () => (kind < 0.65 ? Math.floor(rand() * 3) : pick(COUNTS));
  return Object.fromEntries(Array.from({ length: Math.floor(rand() * 4) }, () => [names(), count()]));
}

const list = (item) => (rand() < 0.15 ? pick(BAD_BAGS) : Array.from({ length: Math.floor(rand() * 4) }, item));
const corner = (g) => ({ vertexId: orJunk(ids(g.vertices)) });
const side = (g) => ({ edgeId: orJunk(ids(g.edges)) });
const land = (g) => ({ hexId: orJunk(ids(g.hexes)), stealFrom: rand() < 0.3 ? null : orJunk(ids(g.players)) });
const nothing = () => ({});
const FIELDS = {
  setupSettle: corner,
  setupRoad: side,
  roll: nothing,
  discard: () => ({ resources: bag() }),
  moveRobber: land,
  buildPath: side,
  buildOutpost: corner,
  buildStronghold: corner,
  buyCard: nothing,
  playKnight: land,
  playRoad: (g) => ({ edgeIds: list(() => orJunk(ids(g.edges))) }),
  playPlenty: () => ({ resources: list(good) }),
  playMonopoly: () => ({ resource: good() }),
  bankTrade: () => ({ give: good(), want: good(), ...(rand() < 0.5 ? {} : { count: pick(COUNTS) }) }),
  offerTrade: (g) => ({ to: orJunk(ids(g.players)), give: bag(), want: bag() }),
  respondTrade: () => ({ accept: rand() < 0.7 ? rand() < 0.5 : pick(JUNK) }),
  endTurn: nothing,
  openBottle: () => ({ resource: good() }),
  passGoods: (g) => ({ to: orJunk(ids(g.players)), resource: good() }),
};
const TYPES = Object.keys(FIELDS);
const source = readFileSync(new URL("../src/lib/game/types.ts", import.meta.url), "utf8");
const union = /export type Action =([\s\S]*?);\n\n/.exec(source)[1];
assert.deepEqual([...union.matchAll(/\| \{ type: "(\w+)"/g)].map((m) => m[1]).sort(), [...TYPES].sort(), "the fuzz covers every type in the Action union");

const CARD_OF = { playKnight: "knight", playRoad: "road", playPlenty: "plenty", playMonopoly: "monopoly" };

// Often a fortune the actor could play now, since otherwise its fields are rarely read before a refusal.
function randomAction(g, actor) {
  const me = g.players.find((p) => p.id === actor);
  const live = g.phase === "main" && g.current === actor && !g.playedCard ? Object.keys(CARD_OF).filter((t) => playable(me, CARD_OF[t]) > 0) : [];
  const type = live.length && rand() < 0.5 ? pick(live) : pick(TYPES);
  return { type, ...FIELDS[type](g) };
}

// Mostly the seat on turn, half bot moves and half random actions. Two extras make table trades happen: the seat asked
// often says Yes, and an offer sometimes names all the seat holds of a good, so it can go stale before the answer.
function nextMove(g) {
  if (g.trade && rand() < 0.3) return [g.trade.to, { type: "respondTrade", accept: true }];
  const actor = rand() < 0.7 ? g.current : pick(g.players).id;
  if (!g.trade && g.phase === "main" && rand() < 0.1) {
    const r = pick(RESOURCES);
    const held = g.players.find((p) => p.id === actor).resources[r];
    if (held) return [actor, { type: "offerTrade", to: pick(g.players).id, give: { [r]: held }, want: rand() < 0.5 ? {} : { [pick(RESOURCES)]: 1 } }];
  }
  // A bot with nothing to do here chooses null; a random action takes its place.
  return [actor, (rand() < 0.5 && chooseBotAction(g, actor)) || randomAction(g, actor)];
}

const PIECES = [["pathsLeft", (g, id) => g.edges.filter((e) => e.path === id).length]];
for (const kind of ["outpost", "stronghold"])
  PIECES.push([`${kind}sLeft`, (g, id) => g.vertices.filter((v) => v.building?.playerId === id && v.building.kind === kind).length]);

// A deep copy of plain game data, several times faster than structuredClone.
const copy = (x) => {
  if (x === null || typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map(copy);
  const out = {};
  for (const k of Object.keys(x)) out[k] = copy(x[k]);
  return out;
};
const whole = (n, what) => assert.ok(Number.isInteger(n) && n >= 0, `case 3: ${what} is ${n}`);
const deckOf = (g) => Object.fromEntries(Object.keys(g.players[0].hidden).map((k) => [k, g.deck.filter((c) => c === k).length]));
// Points apart from the two awards. They never go down, so a seat's total falls only when it loses an award.
const ownPoints = (g, id) =>
  totalVP(g, id) - (g.longestRoad === id ? POINTS.longestPath : 0) - (g.largestArmy === id ? POINTS.largestArmy : 0);

// `deal` is the fresh game and `played` counts the fortunes played so far, by kind.
function checkBooks(g, deal, played) {
  for (const r of RESOURCES) {
    whole(g.bank[r], `the bank's ${r}`);
    for (const p of g.players) whole(p.resources[r], `${p.id}'s ${r}`);
    assert.equal(g.players.reduce((n, p) => n + p.resources[r], g.bank[r]), deal.bank[r], `case 3: ${r} in the bank and every hand`);
  }
  const left = deckOf(g);
  for (const [k, dealt] of Object.entries(deckOf(deal))) {
    for (const p of g.players) whole(p.hidden[k], `${p.id}'s ${k} fortunes`);
    assert.equal(g.players.reduce((n, p) => n + p.hidden[k], left[k] + (played[k] ?? 0)), dealt, `case 3: ${k} fortunes in the deck, held and played`);
  }
  assert.equal(g.players.reduce((n, p) => n + p.knightsPlayed, 0), played.knight ?? 0, "case 3: wayfarers played, on the seats");
  for (const p of g.players)
    for (const [stock, placed] of PIECES) {
      whole(p[stock], `${p.id}'s ${stock}`);
      assert.equal(p[stock] + placed(g, p.id), deal.players[0][stock], `case 3: ${p.id}'s ${stock} plus those on the board`);
    }
}

const started = Date.now();
const accepted = Object.fromEntries(TYPES.map((t) => [t, 0]));
const refused = { ...accepted };
let calls = 0;
let wins = 0;
let trades = 0;
let stale = 0;
let offDiscards = 0;
for (let seed = 0; seed < GAMES + EXTRA_GAMES; seed++) {
  rand = mulberry32(seed);
  dice = mulberry32(seed + GAMES);
  const seats = 3 + (seed % 4);
  // With the extras on the seats are people, whose bottles wait to be opened; a bot's opens at once.
  const extras = seed >= GAMES;
  const people = extras ? Array.from({ length: seats }, (_, i) => ({ name: `Seat ${i}` })) : [];
  let g = createAnyGame({ humans: people, bots: seats - people.length, seed, wayfarerMode: seed % 5 ? "on" : "off" });
  if (extras) addExtras(g, [...EXTRAS]);
  const deal = structuredClone(g);
  const played = {};
  if (seats > 4) for (const r of RESOURCES) assert.equal(deal.bank[r], EXPANDED_BANK, `${seats} seats: the bank's ${r}`);
  checkBooks(g, deal, played);
  let before = copy(g);
  for (let step = 0; step < MAX_STEPS && g.phase !== "over"; step++) {
    let actor;
    let action;
    try {
      [actor, action] = nextMove(g);
      const { state: next, error } = applyAction(g, actor, action);
      calls++;
      if (!isDeepStrictEqual(g, before)) assert.deepEqual(g, before, "case 2: the state passed in changed");
      if (error) {
        refused[action.type]++;
        if (error === "Offer stale.") stale++;
        assert.equal(next, g, "case 2: a refusal returns the state it was given");
        continue;
      }
      accepted[action.type]++;
      const card = CARD_OF[action.type];
      if (card) played[card] = (played[card] ?? 0) + 1;
      assert.equal(next.seq, g.seq + 1, "case 3: seq grows by exactly 1");
      checkBooks(next, deal, played);
      if (action.type === "respondTrade" && action.accept) trades++;
      if (action.type === "discard" && g.wayfarerMode === "off") offDiscards++;
      for (const { id } of g.players) assert.ok(ownPoints(next, id) >= ownPoints(g, id), `case 3: ${id}'s points went down with no award lost`);
      g = next;
      before = copy(g); // a refusal needs no new copy: `g` was just checked against this one
    } catch (error) {
      console.error(`seed ${seed} (${seats} seats), step ${step}, phase ${before.phase}: ${action ? `${actor} ${inspect(action)}` : "choosing a move"}`);
      throw error;
    }
  }
  if (g.phase === "over") wins++;
}

const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`accepted: ${TYPES.map((t) => `${t} ${accepted[t]}`).join(", ")}`);
console.log(`refused: ${TYPES.map((t) => `${t} ${refused[t]}`).join(", ")}`);
console.log(`${GAMES} games and ${EXTRA_GAMES} with the extras on, ${calls} calls, ${sum(refused)} refused, ${trades} table trades, ${stale} stale offers, ${offDiscards} discards with the wayfarer off, ${wins} wins, ${((Date.now() - started) / 1000).toFixed(1)} s`);
for (const t of TYPES) assert.ok(accepted[t] && refused[t], `the run both accepts and refuses ${t}`);
assert.ok(trades && stale && offDiscards && wins, "the run reaches a trade, a stale offer, a discard with the wayfarer off and a win");
console.log("rules-fuzz-prove: ok");
