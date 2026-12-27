// #3091: the rules engine refuses every illegal move, and a refused move changes nothing. The host trusts rules.ts for
// every online game, so this calls applyAction directly:
// 1. Every action in every phase, by the seat on turn, by another seat and, at five and six seats, by the partner.
//    Each table is stacked so that the move would go through but for the phase or the turn.
// 2. Each action's bad inputs: wrong types, bad amounts, unknown ids, missing fields.
// 3. The limits: empty deck, no pieces left, short bank, one fortune a turn, a fortune bought this turn, and a win
//    only as the winner's own turn comes.
// 4. The two moves of the table extras, opening a bottle and passing goods, at a table with both on: phases, seats, bad
//    inputs and limits. Every other table refuses both.
// A refusal must hand back the very state it was given, equal in full to a copy taken before the call.
// Run: npm run rules-refusals-prove
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inspect, isDeepStrictEqual } from "node:util";
import { createAnyGame } from "../src/lib/game/expanded.ts";
import { addExtras } from "../src/lib/game/extras.ts";
import { applyAction, legalCities, legalRoads, legalSettle, settleError } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";

const started = Date.now();
let refusals = 0;
let acceptances = 0;

function call(g, actor, action, where) {
  try {
    return applyAction(g, actor, action);
  } catch (error) {
    console.error(`threw: ${where}: ${actor} ${inspect(action)}`);
    throw error;
  }
}

function refused(g, actor, action, where, message) {
  const before = structuredClone(g);
  const { state, error } = call(g, actor, action, where);
  const what = `${where}: ${actor} ${inspect(action, { breakLength: Infinity })}`;
  assert.ok(error, `accepted, but must be refused: ${what}`);
  assert.equal(state, g, `a refusal returns the state it was given: ${what}`);
  if (!isDeepStrictEqual(g, before)) assert.deepEqual(g, before, `a refusal changed the state: ${what}`);
  if (message) assert.equal(error, message, what);
  refusals++;
}

function accepted(g, actor, action, where) {
  const before = structuredClone(g);
  const { state, error } = call(g, actor, action, where);
  assert.equal(error, undefined, `refused, but is legal: ${where}: ${actor} ${inspect(action)}`);
  if (!isDeepStrictEqual(g, before)) assert.deepEqual(g, before, `${where}: the state passed in changed`);
  acceptances++;
  return state;
}

const bag = (n) => Object.fromEntries(RESOURCES.map((r) => [r, n]));
const fortunes = (n) => ({ knight: n, road: n, plenty: n, monopoly: n, vp: 0 });
const ids = (g) => g.players.map((p) => p.id);
const seatOf = (g, id) => g.players.find((p) => p.id === id);
const corner = (g, id) => g.vertices.find((v) => v.id === id);
const sides = (g, vid) => g.edges.filter((e) => e.va === vid || e.vb === vid);
const far = (e, vid) => (e.va === vid ? e.vb : e.va);

// Each seat gets an outpost and two paths ending on a corner it could build on, clear of everyone else.
function settle(g) {
  const used = new Set();
  const near = (vid) => [vid, ...sides(g, vid).map((e) => far(e, vid))];
  const open = (vid) => !used.has(vid) && near(vid).every((n) => !corner(g, n).building);
  seats: for (const p of g.players) {
    for (const v of g.vertices) {
      if (!open(v.id)) continue;
      for (const a of sides(g, v.id)) {
        const mid = far(a, v.id);
        if (a.path || used.has(mid)) continue;
        for (const b of sides(g, mid)) {
          const end = far(b, mid);
          if (b === a || b.path || end === v.id || !open(end)) continue;
          v.building = { playerId: p.id, kind: "outpost" };
          a.path = b.path = p.id;
          p.outpostsLeft -= 1;
          p.pathsLeft -= 2;
          for (const id of [...near(v.id), mid, ...near(end)]) used.add(id);
          continue seats;
        }
      }
    }
    assert.fail(`no room to settle ${p.id}`);
  }
}

// A table mid-game where every seat holds goods, one of each playable fortune, pieces to spare and somewhere to put
// them, so only the phase, the turn or the one thing a case breaks can stop a move.
function table(seats, wayfarerMode = "on") {
  const g = createAnyGame({ humans: [], bots: seats, seed: 7 + seats, wayfarerMode });
  settle(g);
  for (const p of g.players) {
    p.resources = bag(4);
    p.hidden = fortunes(1);
    p.boughtThisTurn = fortunes(0);
  }
  Object.assign(g, {
    phase: "main",
    current: g.players[0].id,
    turn: 3,
    deck: ["plenty", "road", "vp"],
    discardNeeded: Object.fromEntries(ids(g).map((id) => [id, 10])),
    rollOff: { rolls: {}, pending: ids(g) },
  });
  if (g.variant) Object.assign(g, { primary: g.current, role: "primary", activation: 5 });
  for (const id of ids(g)) {
    assert.ok(legalRoads(g, id, false).length && legalSettle(g, id, false).length && legalCities(g, id).length, `${id} can build`);
  }
  return g;
}

const OFFER = { give: { timber: 1 }, want: { clay: 1 } };
const newLand = (g) => g.hexes.find((h) => h.id !== g.robberHex).id;

// Every action of the Action union, with fields `actor` could use if the table let them.
function moves(g, actor) {
  const off = g.wayfarerMode === "off";
  const mine = g.vertices.find((v) => v.building?.playerId === actor);
  const free = (list) => list.find((e) => !e.path).id;
  const road = legalRoads(g, actor, false)[0];
  return [
    { type: "setupSettle", vertexId: legalSettle(g, actor, true)[0] },
    { type: "setupRoad", edgeId: free(sides(g, g.lastSetupVertex ?? mine.id)) },
    { type: "roll" },
    { type: "discard", resources: { timber: 4, clay: 4, wool: 2 } },
    { type: "moveRobber", hexId: newLand(g), stealFrom: null },
    { type: "buildPath", edgeId: road },
    { type: "buildOutpost", vertexId: legalSettle(g, actor, false)[0] },
    { type: "buildStronghold", vertexId: legalCities(g, actor)[0] },
    { type: "buyCard" },
    { type: "playKnight", hexId: off ? "" : newLand(g), stealFrom: null },
    { type: "playRoad", edgeIds: [road] },
    { type: "playPlenty", resources: ["ore", "grain"] },
    { type: "playMonopoly", resource: "ore" },
    { type: "bankTrade", give: "timber", want: "clay" },
    { type: "offerTrade", to: ids(g).find((id) => id !== actor), ...OFFER },
    { type: "respondTrade", accept: true },
    { type: "respondTrade", accept: false },
    { type: "endTurn" },
    { type: "openBottle", resource: "ore" },
    { type: "passGoods", to: g.extras?.teams?.find((t) => t.includes(actor))?.find((id) => id !== actor) ?? ids(g).find((id) => id !== actor), resource: "ore" },
  ];
}

const union = /export type Action =([\s\S]*?);\n\n/.exec(readFileSync(new URL("../src/lib/game/types.ts", import.meta.url), "utf8"))[1];
const inUnion = [...union.matchAll(/\| \{ type: "(\w+)"/g)].map((m) => m[1]);
assert.deepEqual([...new Set(moves(table(4), "p0").map((a) => a.type))].sort(), inUnion.sort(), "every type in the Action union is tried");

// What the seat on turn may do in each phase. Everyone else may only discard (when they owe) and answer an offer to them.
const ON_TURN = {
  rollOff: ["roll"],
  setupSettle: ["setupSettle"],
  setupRoad: ["setupRoad"],
  roll: ["roll", "playKnight"],
  discard: ["discard"],
  robber: ["moveRobber"],
  main: ["buildPath", "buildOutpost", "buildStronghold", "buyCard", "playKnight", "playRoad", "playPlenty", "playMonopoly", "bankTrade", "offerTrade", "endTurn"],
  over: [],
};
const PHASES = Object.keys(ON_TURN);

function legal(g, actor, type) {
  if (g.phase === "over") return false;
  if (type === "respondTrade") return g.trade?.to === actor;
  if (type === "openBottle") return !!g.extras && g.phase !== "discard";
  if (type === "passGoods") return !!g.extras && g.phase === "main" && actor === g.current;
  if (g.wayfarerMode === "off" && type === "moveRobber") return false;
  if (g.phase === "discard") return type === "discard" && g.discardNeeded[actor] > 0;
  if (actor !== g.current) return false;
  return ON_TURN[g.phase].includes(type);
}

const PARTNER_REFUSED = (g, a) => g.role === "partner" && (a.type === "offerTrade" || (a.type === "respondTrade" && a.accept));

// 1. Phases and seats.
let tried = 0;
for (const seats of [3, 4, 5, 6]) {
  for (const wayfarer of ["on", "off"]) {
    const base = table(seats, wayfarer);
    const actors = [
      ["on turn", base, base.current],
      ["another seat", base, base.players[1].id],
    ];
    if (base.variant) {
      const partner = base.players[3].id;
      actors.push(["the waiting partner", base, partner]);
      const theirs = structuredClone(base);
      Object.assign(theirs, { current: partner, role: "partner" });
      actors.push(["the partner on turn", theirs, partner], ["the primary, waiting", theirs, base.players[0].id], ["a third seat on a partner turn", theirs, base.players[1].id]);
    }
    for (const [who, from, actor] of actors) {
      // A partner turn has no roll, so it is only ever in the action phase or over.
      for (const phase of from.role === "partner" ? ["main", "over"] : PHASES) {
        const g = structuredClone(from);
        g.phase = phase;
        g.lastSetupVertex = g.vertices.find((v) => v.building?.playerId === actor).id;
        // An offer only stands in the action phase (and may be left behind by a win). The seat on turn made it.
        if (phase === "main" || phase === "over") g.trade = { from: g.current, to: actor === g.current ? g.players.find((p) => p.id !== actor).id : actor, ...OFFER };
        for (const action of moves(g, actor)) {
          const where = `${seats} seats, wayfarer ${wayfarer}, ${phase}, ${who}`;
          if (legal(g, actor, action.type) && !PARTNER_REFUSED(g, action)) accepted(g, actor, action, where);
          else refused(g, actor, action, where);
          tried++;
        }
        // Nobody who is not at the table may do anything.
        for (const nobody of ["", "p99", "constructor", undefined, null]) {
          // The paired turns end a turn themselves, and turn away a partner's trades, before the seat is looked up.
          for (const action of moves(g, actor)) refused(g, nobody, action, `${seats} seats, ${phase}, unknown seat`, (g.role && action.type === "endTurn") || PARTNER_REFUSED(g, action) ? undefined : "Unknown player.");
        }
      }
    }
    // Ending a turn closes the offer, so none reaches a phase with no phase check on the answer.
    const g = structuredClone(base);
    g.trade = { from: g.current, to: g.players[1].id, ...OFFER };
    assert.equal(accepted(g, g.current, { type: "endTurn" }, "endTurn").trade, null, "endTurn closes the offer");
  }
}

// 2. Bad inputs, at a classic, a five seat and a six seat table.
const NOT_IDS = [undefined, null, "", "nowhere", 0, 1, -1, 0.5, NaN, true, false, {}, [], "constructor", "__proto__"];
const NOT_GOODS = [...NOT_IDS, "wood", "brick", "Timber", "waste", "any", ["timber"]];
const BAD_BAGS = [
  undefined,
  null,
  "timber",
  3,
  NaN,
  true,
  [],
  [1],
  { gold: 1 },
  { wood: 1 },
  { timber: -1 },
  { timber: 0.5 },
  { timber: NaN },
  { timber: Infinity },
  { timber: "1" },
  { timber: null },
  { timber: {} },
  JSON.parse('{"__proto__": 1}'),
];

for (const seats of [4, 5, 6]) {
  const g = table(seats);
  const [me, them, third] = ids(g);
  const at = (phase, extra = {}) => Object.assign(structuredClone(g), { phase }, extra);
  const where = (what) => `${seats} seats, ${what}`;
  const bad = (state, action, what, message) => refused(state, me, action, where(what), message);
  const badFields = (state, action, field, values, message) => {
    for (const value of values) bad(state, { ...action, [field]: value }, `bad ${field}`, message);
    const short = { ...action };
    delete short[field];
    bad(state, short, `missing ${field}`, message);
  };

  for (const type of [undefined, null, "", "nope", "ROLL", "constructor", 3]) bad(g, { type }, "unknown action", "Unknown action.");
  bad(g, {}, "no type", "Unknown action.");

  // Setup corners and paths.
  const settling = at("setupSettle");
  const taken = g.vertices.find((v) => v.building).id;
  const beside = sides(g, taken).map((e) => far(e, taken))[0];
  badFields(settling, { type: "setupSettle" }, "vertexId", [...NOT_IDS, taken, beside]);
  bad(settling, { type: "setupSettle", vertexId: taken }, "taken corner", "That corner is taken.");
  bad(settling, { type: "setupSettle", vertexId: beside }, "too close", "Too close. Leave a corner between buildings.");

  const mine = g.vertices.find((v) => v.building?.playerId === me).id;
  const paving = at("setupRoad", { lastSetupVertex: mine });
  const laid = g.edges.find((e) => e.path).id;
  const elsewhere = g.edges.find((e) => !e.path && e.va !== mine && e.vb !== mine).id;
  badFields(paving, { type: "setupRoad" }, "edgeId", [...NOT_IDS, laid, elsewhere]);
  bad(at("setupRoad", { lastSetupVertex: null }), { type: "setupRoad", edgeId: sides(g, mine).find((e) => !e.path).id }, "no setup corner");

  // Discard: exactly the number owed, from cards held.
  const seven = at("discard");
  badFields(seven, { type: "discard" }, "resources", [
    ...BAD_BAGS,
    {},
    bag(0),
    { timber: 4, clay: 4, wool: 1 },
    { timber: 4, clay: 4, wool: 3 },
    { timber: 10 },
    { timber: 5, clay: 4, wool: 1 },
    { timber: 14, clay: -4 },
    { timber: 4, clay: 4, wool: 1.5, grain: 0.5 },
    { timber: 4, clay: 4, gold: 2 },
  ]);
  const owes = { timber: 4, clay: 4, wool: 2 };
  for (const need of [0, -1, undefined]) {
    const none = structuredClone(seven);
    none.discardNeeded = need === undefined ? {} : { [me]: need };
    bad(none, { type: "discard", resources: {} }, `owes ${need}`, "No discard needed.");
    bad(none, { type: "discard", resources: owes }, `owes ${need}`, "No discard needed.");
  }
  const once = accepted(seven, me, { type: "discard", resources: owes }, where("discard"));
  bad(once, { type: "discard", resources: owes }, "a second discard", "No discard needed.");

  // The wayfarer, by a seven or by a card.
  const land = newLand(g);
  const adjacent = new Set(g.vertices.filter((v) => v.hexes.includes(land) && v.building).map((v) => v.building.playerId));
  const away = ids(g).find((id) => id !== me && !adjacent.has(id));
  assert.ok(away, "a seat with nothing on the new land");
  const near = g.vertices.find((v) => v.building?.playerId === them).hexes.find((h) => h !== g.robberHex);
  const empty = structuredClone(g);
  seatOf(empty, them).resources = bag(0);
  for (const [state, type] of [
    [at("robber"), "moveRobber"],
    [at("main"), "playKnight"],
    [at("roll"), "playKnight"],
  ]) {
    const move = { type, hexId: land, stealFrom: null };
    badFields(state, move, "hexId", [...NOT_IDS, g.robberHex]);
    for (const stealFrom of ["nowhere", "p99", "constructor", 1, true, {}, [], me, away]) bad(state, { ...move, stealFrom }, "bad stealFrom", "Cannot steal from them.");
    bad(Object.assign(structuredClone(empty), { phase: state.phase }), { type, hexId: near, stealFrom: them }, "steal from an empty hand", "Cannot steal from them.");
  }

  // Muster names no land and no seat.
  const off = table(seats, "off");
  const muster = { type: "playKnight", hexId: "", stealFrom: null };
  for (const hexId of [undefined, null, 0, newLand(off)]) refused(off, off.current, { ...muster, hexId }, where("muster"), "Muster needs no land or target.");
  for (const stealFrom of [undefined, "", 0, off.players[1].id]) refused(off, off.current, { ...muster, stealFrom }, where("muster"), "Muster needs no land or target.");

  // Building.
  badFields(g, { type: "buildPath" }, "edgeId", [...NOT_IDS, laid, g.edges.find((e) => !e.path && !legalRoads(g, me, false).includes(e.id)).id]);
  const unreached = g.vertices.find((v) => settleError(g, me, v.id, false) === "Outpost must touch your path.").id;
  badFields(g, { type: "buildOutpost" }, "vertexId", [...NOT_IDS, taken, beside, unreached]);
  const theirs = g.vertices.find((v) => v.building?.playerId === them).id;
  badFields(g, { type: "buildStronghold" }, "vertexId", [...NOT_IDS, theirs, legalSettle(g, me, false)[0]], "Upgrade one of your own outposts.");
  const raised = accepted(g, me, { type: "buildStronghold", vertexId: mine }, where("stronghold"));
  seatOf(raised, me).resources = bag(4);
  bad(raised, { type: "buildStronghold", vertexId: mine }, "a stronghold twice", "Upgrade one of your own outposts.");

  // One card short of each price.
  const price = {
    buildPath: [{ type: "buildPath", edgeId: legalRoads(g, me, false)[0] }, { timber: 1, clay: 1 }],
    buildOutpost: [{ type: "buildOutpost", vertexId: legalSettle(g, me, false)[0] }, { timber: 1, clay: 1, wool: 1, grain: 1 }],
    buildStronghold: [{ type: "buildStronghold", vertexId: mine }, { grain: 3, ore: 2 }],
    buyCard: [{ type: "buyCard" }, { wool: 1, grain: 1, ore: 1 }],
  };
  for (const [name, [action, cost]] of Object.entries(price)) {
    for (const [r, n] of Object.entries(cost)) {
      const poor = structuredClone(g);
      seatOf(poor, me).resources = { ...bag(4), [r]: n - 1 };
      bad(poor, action, `${name}, one ${r} short`);
    }
  }

  // Path fortune.
  const roads = legalRoads(g, me, false);
  assert.ok(roads.length >= 3 && seatOf(g, me).pathsLeft >= 3, "three open paths");
  const shut = g.edges.find((e) => !e.path && !roads.includes(e.id) && !sides(g, far(e, e.va)).some((x) => roads.includes(x.id)) && !sides(g, e.va).some((x) => roads.includes(x.id))).id;
  badFields(g, { type: "playRoad" }, "edgeIds", [
    undefined,
    null,
    roads[0],
    3,
    {},
    { length: 1, 0: roads[0] },
    [],
    [roads[0], roads[1], roads[0]],
    roads.slice(0, 3),
    ...NOT_IDS.map((x) => [x]),
    [laid],
    [shut],
    [roads[0], roads[0]],
    [roads[0], "nowhere"],
    [roads[0], laid],
    [roads[0], shut],
  ]);

  badFields(g, { type: "playPlenty" }, "resources", [undefined, null, "ore", 2, {}, { length: 2, 0: "ore", 1: "ore" }, [], ["ore"], ["ore", "ore", "ore"], ...NOT_GOODS.map((x) => ["ore", x]), ...NOT_GOODS.map((x) => [x, "ore"])], "Choose two resources.");
  badFields(g, { type: "playMonopoly" }, "resource", NOT_GOODS, "Choose a resource.");

  // Bank and dock trades.
  const trade = { type: "bankTrade", give: "timber", want: "clay" };
  badFields(g, trade, "give", NOT_GOODS, "Choose resources.");
  badFields(g, trade, "want", NOT_GOODS, "Choose resources.");
  bad(g, { ...trade, want: "timber" }, "same good", "Trade for a different resource.");
  for (const count of [0, -1, -4, 0.5, 1.5, NaN, Infinity, -Infinity, "1", null, true, {}, []]) bad(g, { ...trade, count }, "bad count", "Bad trade.");
  for (const count of [5, 100, 1e308]) bad(g, { ...trade, count }, "more than held");
  const thin = structuredClone(g);
  seatOf(thin, me).resources.timber = 1;
  bad(thin, trade, "one wood");

  // Table offers.
  const offer = { type: "offerTrade", to: them, ...OFFER };
  badFields(g, offer, "to", NOT_IDS, "Unknown player.");
  bad(g, { ...offer, to: me }, "to yourself", "Cannot trade with yourself.");
  badFields(g, offer, "give", BAD_BAGS, "Bad trade.");
  badFields(g, offer, "want", BAD_BAGS, "Bad trade.");
  bad(g, { ...offer, give: { timber: 5 } }, "more than held", "You lack those goods.");
  bad(g, { ...offer, give: {}, want: {} }, "nothing", "Offer something.");
  bad(g, { ...offer, give: bag(0), want: bag(0) }, "all zero", "Offer something.");

  // Answers: only the seat asked, and only while both sides still hold the goods.
  const open = at("main", { trade: { from: me, to: them, ...OFFER } });
  for (const id of [me, third]) {
    for (const accept of [true, false]) refused(open, id, { type: "respondTrade", accept }, where("not your offer"), "No offer for you.");
  }
  const answer = (change, message) => {
    const state = structuredClone(open);
    change(state);
    refused(state, them, { type: "respondTrade", accept: true }, where(message), message);
  };
  answer((s) => (seatOf(s, me).resources.timber = 0), "Offer stale.");
  answer((s) => (seatOf(s, them).resources.clay = 0), "You lack those goods.");
  answer((s) => (s.trade.from = "p99"), "Gone.");
  answer((s) => (s.trade = null), "No offer for you.");
  const done = accepted(open, them, { type: "respondTrade", accept: true }, where("accept"));
  refused(done, them, { type: "respondTrade", accept: true }, where("accept twice"), "No offer for you.");
}

// 3. Limits.
const PLAYS = {
  knight: (g) => moves(g, g.current).find((a) => a.type === "playKnight"),
  road: (g) => moves(g, g.current).find((a) => a.type === "playRoad"),
  plenty: () => ({ type: "playPlenty", resources: ["ore", "grain"] }),
  monopoly: () => ({ type: "playMonopoly", resource: "ore" }),
};
const NONE = { knight: "No wayfarer cards.", road: "No path fortune.", plenty: "No plenty fortune.", monopoly: "No monopoly." };
const BOUGHT = "A fortune cannot be played the turn it is bought.";

for (const seats of [4, 5, 6]) {
  const g = table(seats);
  const me = g.current;
  const them = g.players[1].id;
  const where = (what) => `${seats} seats, ${what}`;
  const withMe = (change) => {
    const state = structuredClone(g);
    change(seatOf(state, me), state);
    return state;
  };
  const build = Object.fromEntries(moves(g, me).map((a) => [a.type, a]));

  refused(withMe((p, s) => (s.deck = [])), me, build.buyCard, where("empty deck"), "The fortune deck is empty.");

  refused(withMe((p) => (p.pathsLeft = 0)), me, build.buildPath, where("no paths"), "No paths left.");
  refused(withMe((p) => (p.outpostsLeft = 0)), me, build.buildOutpost, where("no outposts"), "No outposts left.");
  refused(withMe((p) => (p.strongholdsLeft = 0)), me, build.buildStronghold, where("no strongholds"), "No strongholds left.");
  refused(withMe((p) => (p.pathsLeft = 0)), me, build.playRoad, where("no paths for the fortune"), "No paths left to place.");
  const boxed = withMe((p, s) => {
    for (const e of s.edges) e.path ??= them;
  });
  refused(boxed, me, build.playRoad, where("nowhere for a path"), "No place for a path.");
  const last = withMe((p) => (p.pathsLeft = 1));
  const two = accepted(last, me, { type: "playRoad", edgeIds: legalRoads(last, me, false).slice(0, 2) }, where("last path"));
  assert.equal(seatOf(two, me).pathsLeft, 0, "the last path is the only one placed");
  assert.equal(two.edges.filter((e) => e.path === me).length, last.edges.filter((e) => e.path === me).length + 1, "one path on the board");

  for (const r of RESOURCES) {
    const give = r === "timber" ? "clay" : "timber";
    const dry = withMe((p, s) => (s.bank[r] = 0));
    refused(dry, me, { type: "bankTrade", give, want: r }, where(`no ${r} in the bank`), "Bank is empty.");
    refused(dry, me, { type: "playPlenty", resources: [r, give] }, where(`plenty, no ${r}`));
    refused(dry, me, { type: "playPlenty", resources: [give, r] }, where(`plenty, no ${r}`));
    const one = withMe((p, s) => {
      s.bank[r] = 1;
      p.resources[give] = 8;
    });
    accepted(one, me, { type: "bankTrade", give, want: r }, where(`the last ${r} in the bank`));
    refused(one, me, { type: "bankTrade", give, want: r, count: 2 }, where(`one ${r} in the bank`), "Bank is empty.");
    refused(one, me, { type: "playPlenty", resources: [r, r] }, where(`plenty, one ${r}`));
  }

  // One fortune a turn: after any one of the four, none of the four.
  const full = withMe((p) => (p.hidden = fortunes(2)));
  for (const first of Object.keys(PLAYS)) {
    const used = accepted(full, me, PLAYS[first](full), where(`play ${first}`));
    for (const second of Object.keys(PLAYS)) refused(used, me, PLAYS[second](used), where(`${second} after ${first}`), second === "knight" ? "Already played a fortune." : "Cannot play that.");
  }

  // Not held, and bought this turn.
  for (const kind of Object.keys(PLAYS)) {
    refused(withMe((p) => (p.hidden[kind] = 0)), me, PLAYS[kind](g), where(`no ${kind}`), NONE[kind]);
    refused(withMe((p) => (p.boughtThisTurn[kind] = 1)), me, PLAYS[kind](g), where(`${kind} just bought`), BOUGHT);
    const drawn = accepted(
      withMe((p, s) => {
        p.hidden = fortunes(0);
        s.deck = [kind];
      }),
      me,
      { type: "buyCard" },
      where(`buy ${kind}`),
    );
    refused(drawn, me, PLAYS[kind](drawn), where(`${kind} bought by buyCard`), BOUGHT);
    let round = drawn;
    do {
      round = accepted(round, round.current, { type: "endTurn" }, where("pass"));
      round.phase = "main";
    } while (round.current !== me);
    accepted(round, me, PLAYS[kind](round), where(`${kind} a turn later`));
  }

  // A win only as the winner's own turn comes: points held by a waiting seat end nothing.
  const rich = structuredClone(g);
  seatOf(rich, them).hidden.vp = 10;
  const asked = Object.assign(structuredClone(rich), { trade: { from: me, to: them, ...OFFER } });
  for (const [actor, action] of [...["buildPath", "buildOutpost", "buildStronghold", "buyCard", "playKnight", "playRoad"].map((t) => [me, build[t]]), [them, { type: "respondTrade", accept: true }]]) {
    const after = accepted(asked, actor, action, where(`${action.type} while ${them} has the points`));
    assert.deepEqual([after.phase, after.winner], ["main", null], `${action.type}: nobody wins on another's turn`);
  }
  const theirs = accepted(rich, me, { type: "endTurn" }, where("pass to the winner"));
  if (rich.variant) {
    // At five and six seats the partner is next, so the second seat waits for its own activation.
    assert.equal(theirs.winner, null, "no win on the partner's turn");
    const next = accepted(theirs, theirs.current, { type: "endTurn" }, where("pass on"));
    assert.deepEqual([next.winner, next.winReason.trigger], [them, "turnStart"], "the win comes with their turn");
  } else {
    assert.deepEqual([theirs.winner, theirs.winReason.trigger], [them, "turnStart"], "the win comes with their turn");
  }

  // The same moves do end the game when the points are the mover's own.
  const winning = withMe((p, s) => {
    p.hidden.vp = 10;
    s.deck = ["vp"];
  });
  for (const type of ["buildPath", "buildOutpost", "buildStronghold", "buyCard", "playKnight", "playRoad"]) {
    const after = accepted(winning, me, build[type], where(`${type} with the points`));
    assert.deepEqual([after.phase, after.winner], ["over", me], `${type}: the mover wins`);
  }

  // The public line of a move that pays or costs goods says who gained or spent what.
  const fed = accepted(g, me, PLAYS.plenty(), where("plenty line"));
  assert.equal(fed.log.at(-1), `${seatOf(g, me).name} plays Plenty — ${seatOf(g, me).name} gains 1 wheat, 1 stone.`);
  const paid = accepted(g, me, build.buildPath, where("path line"));
  assert.equal(paid.log.at(-1), `${seatOf(g, me).name} spends 1 wood, 1 brick — path.`);
}

// 4. The extras' moves.
const both = addExtras(table(4), ["bottle", "teams"]);
for (const id of ids(both)) both.extras.bottles[id] = 1;
{
  const me = both.current;
  const [mate, ...others] = [...both.extras.teams].sort((a) => (a.includes(me) ? -1 : 1)).flat().filter((id) => id !== me);
  const where = (what) => `extras, ${what}`;
  const change = (fn) => {
    const state = structuredClone(both);
    fn(state);
    return state;
  };
  for (const phase of PHASES) {
    for (const actor of ids(both)) {
      const g = change((s) => {
        s.phase = phase;
        s.lastSetupVertex = s.vertices.find((v) => v.building?.playerId === actor).id;
      });
      for (const action of moves(g, actor)) {
        if (legal(g, actor, action.type)) accepted(g, actor, action, where(`${phase}, ${actor}`));
        else refused(g, actor, action, where(`${phase}, ${actor}`));
        tried++;
      }
      for (const nobody of ["", "p99", "constructor", undefined, null]) {
        for (const action of moves(g, actor)) refused(g, nobody, action, where(`${phase}, unknown seat`));
      }
    }
  }

  const open = { type: "openBottle", resource: "ore" };
  const pass = { type: "passGoods", to: mate, resource: "ore" };
  for (const action of [open, pass]) {
    for (const resource of NOT_GOODS) refused(both, me, { ...action, resource }, where("bad resource"), "Choose a resource.");
    const { resource: _, ...short } = action;
    refused(both, me, short, where("missing resource"), "Choose a resource.");
  }
  for (const to of [...NOT_IDS, "p99", me, ...others]) refused(both, me, { ...pass, to }, where("bad to"), "Pass goods only to your partner.");
  refused(both, me, { type: "passGoods", resource: "ore" }, where("missing to"), "Pass goods only to your partner.");

  for (const n of [0, undefined]) refused(change((s) => (s.extras.bottles[me] = n)), me, open, where("no bottle"), "No bottle to open.");
  refused(change((s) => (s.bank.ore = 0)), me, open, where("no stone in the bank"), "The bank has no stone.");
  refused(change((s) => (seatOf(s, me).resources.ore = 0)), me, pass, where("no stone to pass"), "You lack those goods.");

  const held = (g, id) => seatOf(g, id).resources.ore;
  const opened = accepted(both, others[0], open, where("open"));
  assert.deepEqual([held(opened, others[0]), opened.bank.ore], [held(both, others[0]) + 1, both.bank.ore - 1], "a bottle holds one good from the bank");
  refused(opened, others[0], open, where("open twice"), "No bottle to open.");
  const passed = accepted(both, me, pass, where("pass"));
  assert.deepEqual([held(passed, me), held(passed, mate)], [held(both, me) - 1, held(both, mate) + 1], "one good passes to the partner");

  // With only one of the two on, the other's move is refused.
  const bottleOnly = addExtras(table(4), ["bottle"]);
  refused(bottleOnly, me, pass, where("no pairs"), "Pass goods only to your partner.");
  refused(addExtras(table(4), ["teams"]), me, open, where("no bottles"), "No bottle to open.");
}

const seconds = (Date.now() - started) / 1000;
console.log(`${tried} phase and seat cases, ${refusals} refusals left the state untouched, ${acceptances} legal moves went through, ${seconds.toFixed(1)} s`);
console.log("rules-refusals-prove: ok");
