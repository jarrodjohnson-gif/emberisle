// Rules-audit fixes (docs/design/rules-fixes.md): longest path as a real trail, ties, cuts, fortune timing, and paths past an outpost.
// Then one check per README "Rule set" line (#83).
import { createGame } from "../src/lib/game/board.ts";
import { applyAction, harborRate, legalRoads, legalSettle, publicVP, roadLength, stealTargets, validBag } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";
import { AXIAL_DIRS } from "../src/lib/game/hex.ts";
import { rollOffOrderOk } from "../scripts/roll-off-oracle.mjs";

function fail(why, extra) {
  console.log("FAIL", why, extra ?? "");
  process.exit(1);
}

const fresh = () => {
  const g = createGame({ humans: [{ name: "A" }, { name: "B" }, { name: "C" }], bots: 0, seed: 9 });
  g.phase = "main";
  g.current = "p0";
  return g;
};
const edgesAt = (g, v) => g.edges.filter((e) => e.va === v || e.vb === v);
const far = (e, v) => (e.va === v ? e.vb : e.va);

// A simple line of k segments (no corner visited twice), optionally avoiding corners, with a middle corner of degree 3.
function line(g, k, avoid = new Set()) {
  for (const start of g.vertices) {
    const path = [];
    const seen = new Set([start.id]);
    const go = (v) => {
      if (path.length === k) return true;
      for (const e of edgesAt(g, v)) {
        const n = far(e, v);
        if (seen.has(n) || avoid.has(n)) continue;
        seen.add(n);
        path.push(e);
        if (go(n)) return true;
        path.pop();
        seen.delete(n);
      }
      return false;
    };
    if (avoid.has(start.id) || !go(start.id)) continue;
    const corners = [start.id];
    for (const e of path) corners.push(far(e, corners[corners.length - 1]));
    if (edgesAt(g, corners[Math.floor(k / 2)]).length === 3) return { edges: path, corners };
  }
  fail(`no line of ${k}`);
}
const own = (g, edges, pid) => edges.forEach((e) => (g.edges.find((x) => x.id === e.id).path = pid));
const giveCards = (p, bag) => Object.assign(p.resources, { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 }, bag);
function build(g, pid, edgeId) {
  g.current = pid;
  giveCards(g.players.find((p) => p.id === pid), { timber: 1, clay: 1 });
  const r = applyAction(g, pid, { type: "buildPath", edgeId });
  if (r.error) fail(`build ${pid}`, r.error);
  return r.state;
}

// 1. A star of 6 (3 spokes plus an end on each) is a trail of 4, and earns nothing.
{
  let g = fresh();
  const v = g.vertices.find((x) => edgesAt(g, x.id).length === 3 && edgesAt(g, x.id).every((e) => edgesAt(g, far(e, x.id)).length >= 2)).id;
  const spokes = edgesAt(g, v);
  const ends = spokes.map((s) => edgesAt(g, far(s, v)).find((e) => e.id !== s.id));
  own(g, [...spokes, ends[0], ends[1]], "p0");
  g = build(g, "p0", ends[2].id);
  if (roadLength(g, "p0") !== 4 || g.longestRoad !== null) fail("star", { len: roadLength(g, "p0"), award: g.longestRoad });
  console.log("star of 6 segments: trail 4, no award");
}

// 2. A straight line of 5 earns it.
let lineA;
{
  let g = fresh();
  lineA = line(g, 5);
  own(g, lineA.edges.slice(0, 4), "p0");
  g = build(g, "p0", lineA.edges[4].id);
  if (roadLength(g, "p0") !== 5 || g.longestRoad !== "p0") fail("line of 5", { len: roadLength(g, "p0"), award: g.longestRoad });
  if (!g.log.some((l) => l === "A holds the longest path.")) fail("longest path log line (#188)", g.log.slice(-3));
  console.log("line of 5: award to p0, and the log says so");
}

// 3. Two players tie at 5 with no holder: nobody gets it (#97). 4. A holder keeps it on a tie.
{
  let g = fresh();
  const a = line(g, 5);
  const near = new Set(a.corners.flatMap((c) => [c, ...edgesAt(g, c).map((e) => far(e, c))]));
  const b = line(g, 5, near);
  own(g, a.edges, "p0");
  own(g, b.edges.slice(0, 4), "p1");
  g.longestRoad = null;
  // p0 already has 5 but nothing recomputed yet; p1 completes 5 → both at 5, no holder
  g = build(g, "p1", b.edges[4].id);
  if (g.longestRoad !== null) fail("tie with no holder", g.longestRoad);
  console.log("tie at 5 with no holder: nobody");

  let h = fresh();
  own(h, a.edges, "p0");
  own(h, b.edges.slice(0, 4), "p1");
  h.longestRoad = "p0";
  h = build(h, "p1", b.edges[4].id);
  if (h.longestRoad !== "p0") fail("holder on a tie", h.longestRoad);
  console.log("holder p0 tied at 5: keeps it");
}

// 5. An outpost in the middle of the holder's line cuts it (#95).
{
  let g = fresh();
  const a = line(g, 5);
  own(g, a.edges, "p0");
  g.longestRoad = "p0";
  const mid = a.corners[2];
  const side = edgesAt(g, mid).find((e) => !a.edges.some((x) => x.id === e.id));
  own(g, [side], "p1");
  g.current = "p1";
  giveCards(g.players[1], { timber: 1, clay: 1, wool: 1, grain: 1 });
  const r = applyAction(g, "p1", { type: "buildOutpost", vertexId: mid });
  if (r.error) fail("cut outpost", r.error);
  if (roadLength(r.state, "p0") >= 5 || r.state.longestRoad !== null) {
    fail("cut", { len: roadLength(r.state, "p0"), award: r.state.longestRoad });
  }
  if (!r.state.log.some((l) => l === "A loses the longest path.")) fail("lost longest path log line (#188)", r.state.log.slice(-3));
  console.log(`outpost at the middle of p0's line: p0 trail ${roadLength(r.state, "p0")}, award removed`);
}

// 6. A fortune bought this turn cannot be played this turn (#96). 7. It can be on the next turn, even before the roll.
{
  let g = fresh();
  g.deck = ["knight", ...g.deck];
  giveCards(g.players[0], { wool: 1, grain: 1, ore: 1 });
  let r = applyAction(g, "p0", { type: "buyCard" });
  if (r.error) fail("buy knight", r.error);
  g = r.state;
  const hexId = g.hexes.find((h) => h.id !== g.robberHex).id;
  r = applyAction(g, "p0", { type: "playKnight", hexId, stealFrom: null });
  if (!r.error) fail("knight played the turn it was bought");
  console.log(`buy a knight, play it the same turn: rejected ("${r.error}")`);

  while (g.current !== "p0" || g.phase !== "roll") {
    g.phase = "main";
    r = applyAction(g, g.current, { type: "endTurn" });
    if (r.error) fail("end turn", r.error);
    g = r.state;
  }
  if (g.players[0].hidden.knight !== 1) fail("knight kept across turns", g.players[0].hidden);
  r = applyAction(g, "p0", { type: "playKnight", hexId, stealFrom: null });
  if (r.error) fail("knight on the next turn", r.error);
  if (r.state.players[0].knightsPlayed !== 1) fail("knight counted", r.state.players[0].knightsPlayed);
  console.log("pass, then play it next turn before the roll: works");
}

// A path fortune with no paths left is refused and stays in hand (#201).
{
  const g = fresh();
  g.players[0].hidden.road = 1;
  g.players[0].pathsLeft = 0;
  const r = applyAction(g, "p0", { type: "playRoad", edgeIds: [g.edges[0].id] });
  if (!r.error) fail("path fortune played with no paths left");
  if (r.state.players[0].hidden.road !== 1 || r.state.playedCard) fail("path fortune spent with no paths left", r.state.players[0].hidden);
  console.log(`path fortune with no paths left: rejected ("${r.error}"), card kept`);
}

// A path fortune with paths in stock but no legal edge (no network yet) is refused up front and stays in hand (#212).
{
  const g = fresh();
  g.players[0].hidden.road = 1;
  if (legalRoads(g, "p0", false).length !== 0) fail("setup: p0 should have no legal edge", legalRoads(g, "p0", false).length);
  const r = applyAction(g, "p0", { type: "playRoad", edgeIds: [g.edges[0].id] });
  if (r.error !== "No place for a path.") fail("path fortune with no legal edge", r.error);
  if (r.state.players[0].hidden.road !== 1 || r.state.playedCard) fail("path fortune spent with no legal edge", r.state.players[0].hidden);
  console.log(`path fortune with no legal edge: rejected ("${r.error}"), card kept`);
}

// 8. A path cannot go on past an opponent's outpost (#100). 9. From your own building it still can.
{
  const g = fresh();
  const v = g.vertices.find((x) => edgesAt(g, x.id).length === 3).id;
  const [mine, beyond, other] = edgesAt(g, v);
  own(g, [mine], "p0");
  g.vertices.find((x) => x.id === v).building = { playerId: "p1", kind: "outpost" };
  giveCards(g.players[0], { timber: 1, clay: 1 });
  let r = applyAction(g, "p0", { type: "buildPath", edgeId: beyond.id });
  if (r.error !== "Path must connect to you.") fail("path past p1's outpost", r.error ?? "allowed");
  console.log(`path past an opponent's outpost: rejected ("${r.error}")`);

  g.vertices.find((x) => x.id === v).building = { playerId: "p0", kind: "outpost" };
  r = applyAction(g, "p0", { type: "buildPath", edgeId: other.id });
  if (r.error) fail("path from own outpost", r.error);
  console.log("path from your own outpost: works");
}

// README "Rule set", one check per line (#83). Lines already proved above, or elsewhere, say where.
const ok = (line, cond, extra) => (cond ? console.log(`README ${line}: ok`) : fail(`README ${line}`, extra));
const hand = (p) => RESOURCES.reduce((n, r) => n + p.resources[r], 0);
const other = (g, v, h) => g.vertices.find((x) => x.id === v).hexes.filter((id) => id !== h).map((id) => g.hexes.find((x) => x.id === id));
// Roll from `g` (phase roll) until the dice sum to `total`; the server's dice cannot be chosen, only waited for.
function rollTo(g, total) {
  for (let i = 0; i < 5000; i++) {
    const r = applyAction(g, g.current, { type: "roll" });
    if (r.error) fail("roll", r.error);
    if (r.state.dice[0] + r.state.dice[1] === total) return r.state;
  }
  fail(`no ${total} in 5000 rolls`);
}
// A land hex with a token, and a corner of it whose other hexes carry a different token.
function payingCorner(g) {
  for (const h of g.hexes) {
    if (h.terrain === "waste" || h.id === g.robberHex) continue;
    const v = g.vertices.find((x) => x.hexes.includes(h.id) && other(g, x.id, h.id).every((o) => o.pip !== h.pip));
    if (v) return { h, v: v.id };
  }
  fail("no paying corner");
}
const rollPhase = (g) => Object.assign(g, { phase: "roll", dice: null });

// Intro
{
  ok("three or four players", [createGame({ humans: [{ name: "A" }], bots: 0 }), createGame({ humans: [], bots: 9 })].map((g) => g.players.length).join() === "3,4");
  const g = fresh();
  const v = g.vertices.find((x) => x.id).id;
  g.vertices.find((x) => x.id === v).building = { playerId: "p0", kind: "outpost" };
  g.players[0].hidden.vp = 8;
  giveCards(g.players[0], { ore: 2, grain: 3 });
  const r = applyAction(g, "p0", { type: "buildStronghold", vertexId: v });
  ok("first to 10 points wins", !r.error && r.state.phase === "over" && r.state.winner === "p0", r.error ?? r.state.phase);

  // Points that arrive on someone else's turn (an award handed over by a cut) win as your own turn starts.
  const h = fresh();
  h.vertices.find((x) => x.id === v).building = { playerId: "p1", kind: "stronghold" };
  h.players[1].hidden.vp = 6;
  h.largestArmy = "p1";
  const w = applyAction(h, "p0", { type: "endTurn" });
  ok("10 points reached on another's turn win as your turn starts", !w.error && w.state.winner === "p1" && w.state.phase === "over", w.error ?? w.state.phase);
  ok("one island of 19 hexes", g.hexes.length === 19);
}

// Land (several seeds, since the island is shuffled)
for (const seed of [1, 2, 3, 4, 5]) {
  const g = createGame({ humans: [{ name: "A" }], bots: 2, seed });
  const count = (t) => g.hexes.filter((h) => h.terrain === t).length;
  const counts = ["timber", "clay", "wool", "grain", "ore", "waste"].map(count).join();
  if (counts !== "4,3,4,4,3,1") fail("terrain counts", counts);
  const land = g.hexes.filter((h) => h.terrain !== "waste");
  if (!land.every((h) => Number.isInteger(h.pip) && h.pip >= 2 && h.pip <= 12)) fail("token on every land hex", seed);
  if (g.hexes.find((h) => h.terrain === "waste").pip !== null) fail("waste has no token", seed);
  if (land.some((h) => h.pip === 7)) fail("no 7 token", seed);
}
// #182: the deal must never give up and leave a land hex without a token, and red tokens never touch.
{
  let empty = 0;
  let red = 0;
  for (let seed = 1; seed <= 20000; seed++) {
    const g = createGame({ humans: [{ name: "A" }], bots: 2, seed });
    if (g.hexes.some((h) => h.terrain !== "waste" && h.pip == null)) empty++;
    for (const h of g.hexes) {
      if (h.pip !== 6 && h.pip !== 8) continue;
      for (const [dq, dr] of AXIAL_DIRS) {
        const m = g.hexes.find((x) => x.q === h.q + dq && x.r === h.r + dr);
        if (m && (m.pip === 6 || m.pip === 8)) red++;
      }
    }
  }
  console.log(`20000 deals: ${empty} land hexes without a token, ${red} adjacent red tokens`);
  if (empty || red) fail("deal", { empty, red });
}
ok("forest, hills, pasture, fields, mountains, or the wastes", true);
ok("a token from 2 to 12 on every hex except the wastes", true);
ok("there is no 7 token", true);
{
  // Give the wastes a token and lift the wayfarer: it must still pay nothing.
  const g = fresh();
  const waste = g.hexes.find((h) => h.terrain === "waste");
  const v = g.vertices.find((x) => x.hexes.includes(waste.id) && other(g, x.id, waste.id).every((o) => o.pip !== 10)).id;
  waste.pip = 10;
  waste.blocked = false;
  g.robberHex = g.hexes.find((h) => h.terrain !== "waste").id;
  g.vertices.find((x) => x.id === v).building = { playerId: "p0", kind: "outpost" };
  const after = rollTo(rollPhase(g), 10);
  ok("the wastes produce nothing", hand(after.players[0]) === 0, after.players[0].resources);
}

// Pieces
{
  const g = fresh();
  const p = g.players[0];
  ok("stock: 15 paths, 5 outposts, 4 strongholds", p.pathsLeft === 15 && p.outpostsLeft === 5 && p.strongholdsLeft === 4);
  const [a, b] = line(g, 2).edges;
  own(g, [a], "p0");
  giveCards(p, { timber: 1 });
  const short = applyAction(g, "p0", { type: "buildPath", edgeId: b.id });
  giveCards(p, { timber: 1, clay: 1 });
  const r = applyAction(g, "p0", { type: "buildPath", edgeId: b.id });
  ok("path costs 1 wood, 1 brick", short.error && !r.error && hand(r.state.players[0]) === 0 && r.state.bank.timber === 20 && r.state.bank.clay === 20, short.error ?? r.error);
  p.pathsLeft = 0;
  ok("no path past the stock", applyAction(g, "p0", { type: "buildPath", edgeId: b.id }).error === "No paths left.");
}
{
  const g = fresh();
  const p = g.players[0];
  const { edges, corners } = line(g, 2);
  own(g, edges, "p0");
  const spot = corners[2];
  giveCards(p, { timber: 1, clay: 1, wool: 1 });
  const short = applyAction(g, "p0", { type: "buildOutpost", vertexId: spot });
  giveCards(p, { timber: 1, clay: 1, wool: 1, grain: 1 });
  const r = applyAction(g, "p0", { type: "buildOutpost", vertexId: spot });
  ok("outpost costs wood, brick, sheep, wheat", short.error && !r.error && hand(r.state.players[0]) === 0 && r.state.players[0].outpostsLeft === 4, short.error ?? r.error);
  p.outpostsLeft = 0;
  ok("no outpost past the stock", applyAction(g, "p0", { type: "buildOutpost", vertexId: spot }).error === "No outposts left.");
}
{
  const g = fresh();
  const [mine, theirs] = g.vertices;
  mine.building = { playerId: "p0", kind: "outpost" };
  theirs.building = { playerId: "p1", kind: "outpost" };
  giveCards(g.players[0], { ore: 2, grain: 2 });
  const short = applyAction(g, "p0", { type: "buildStronghold", vertexId: mine.id });
  giveCards(g.players[0], { ore: 2, grain: 3 });
  const onTheirs = applyAction(g, "p0", { type: "buildStronghold", vertexId: theirs.id });
  const r = applyAction(g, "p0", { type: "buildStronghold", vertexId: mine.id });
  const q = r.state?.players[0];
  ok(
    "stronghold costs 2 stone, 3 wheat, on an outpost you own",
    short.error && onTheirs.error && !r.error && hand(q) === 0 && q.strongholdsLeft === 3 && q.outpostsLeft === 6,
    short.error ?? onTheirs.error ?? r.error,
  );
}
{
  const g = fresh();
  const count = (k) => g.deck.filter((c) => c === k).length;
  ok("a shared deck of 25", g.deck.length === 25);
  ok("14 knights, 2 path-building, 2 plenty, 2 monopoly, 5 hidden points", ["knight", "road", "plenty", "monopoly", "vp"].map(count).join() === "14,2,2,2,5");
  giveCards(g.players[0], { wool: 1, grain: 1 });
  const short = applyAction(g, "p0", { type: "buyCard" });
  giveCards(g.players[0], { wool: 1, grain: 1, ore: 1 });
  const r = applyAction(g, "p0", { type: "buyCard" });
  ok("fortune costs sheep, wheat, stone", short.error && !r.error && hand(r.state.players[0]) === 0 && r.state.deck.length === 24, short.error ?? r.error);
}
ok("a fortune bought this turn cannot be played this turn (check 6 above)", true);
ok("a knight may be played before the roll (check 7 above)", true);
{
  // Every playable kind is held back the turn it is bought, not only the knight; an older copy of the same kind is not.
  const land = fresh().hexes.find((h) => h.id !== fresh().robberHex).id;
  const plays = {
    knight: { type: "playKnight", hexId: land, stealFrom: null },
    road: { type: "playRoad", edgeIds: [] },
    plenty: { type: "playPlenty", resources: ["grain", "ore"] },
    monopoly: { type: "playMonopoly", resource: "ore" },
  };
  const buy = (kind, held) => {
    const g = fresh();
    g.deck = [kind, ...g.deck];
    g.players[0].hidden[kind] = held;
    giveCards(g.players[0], { wool: 1, grain: 1, ore: 1 });
    const r = applyAction(g, "p0", { type: "buyCard" });
    if (r.error) fail(`buy ${kind}`, r.error);
    return r.state;
  };
  const sameTurn = Object.keys(plays).map((k) => applyAction(buy(k, 0), "p0", plays[k]).error);
  ok("every fortune kind bought this turn is refused this turn", sameTurn.every((e) => e === "A fortune cannot be played the turn it is bought."), sameTurn);
  const older = applyAction(buy("monopoly", 1), "p0", plays.monopoly);
  ok("an older fortune of the same kind can still be played the turn another is bought", !older.error && older.state.players[0].hidden.monopoly === 1, older.error);
}

// Points
{
  const g = fresh();
  const [a, b] = g.vertices;
  a.building = { playerId: "p0", kind: "outpost" };
  b.building = { playerId: "p0", kind: "stronghold" };
  ok("an outpost is 1, a stronghold is 2", publicVP(g, "p0") === 3);
}
ok("longest path is 2 and takes 5 segments in one unbroken line (checks 1, 2 above)", true);
ok("a tie with nobody holding the longest path gives it to nobody (check 3 above)", true);
{
  let g = fresh();
  g.players[0].hidden.knight = 4;
  g.players[1].hidden.knight = 4;
  const land = g.hexes.filter((h) => h.terrain !== "waste").map((h) => h.id);
  const knight = (pid, i) => {
    g.current = pid;
    g.phase = "main";
    g.playedCard = false;
    const r = applyAction(g, pid, { type: "playKnight", hexId: land[i % land.length], stealFrom: null });
    if (r.error) fail("knight", r.error);
    g = r.state;
  };
  knight("p0", 0);
  knight("p0", 1);
  const two = g.largestArmy;
  knight("p0", 2);
  ok("largest army is 2 and takes 3 knights", two === null && g.largestArmy === "p0" && publicVP(g, "p0") === 2, { two, now: g.largestArmy });
  ok("the log says who holds the largest army (#188)", g.log.some((l) => l === "A holds the largest army."), g.log.slice(-3));
  [3, 4, 5].forEach((i) => knight("p1", i));
  const tied = g.largestArmy;
  knight("p1", 6);
  ok("a tie does not take the award away (army; path is check 4 above)", tied === "p0" && g.largestArmy === "p1", { tied, now: g.largestArmy });
}
// table-prove checks the zero placeholder once; finish-prove checks nonzero host fixtures and every pre-win push.
ok("hidden points stay hidden until the end (server/table-prove.mjs, viewFor)", true);

// Roll-off (docs/design/first-player.md): roll as `current` until setup starts.
function rollOff(g) {
  for (let i = 0; i < 1000 && g.phase === "rollOff"; i++) {
    const r = applyAction(g, g.current, { type: "roll" });
    if (r.error) fail("roll-off roll", r.error);
    g = r.state;
  }
  if (g.phase !== "setupSettle") fail("roll-off never ended", g.phase);
  return g;
}
// The invariant wherever a roll-off ends: verified against the shared roll-off oracle (scripts/roll-off-oracle.mjs).
function orderOk(g) {
  return rollOffOrderOk(g);
}
{
  const three = () => createGame({ humans: [{ name: "A" }, { name: "B" }, { name: "C" }], bots: 0, seed: 9 });
  const g = three();
  const startOk = g.phase === "rollOff" && g.current === "p0" && g.rollOff.pending.join() === "p0,p1,p2" && g.dice === null && g.log.at(-1) === "The isle is dealt. Roll for first place.";
  const outOfTurn = applyAction(g, "p1", { type: "roll" }).error;
  const placeEarly = applyAction(g, "p0", { type: "setupSettle", vertexId: legalSettle(g, "p0", true)[0] }).error;
  const faces = Array.from({ length: 60 }, () => applyAction(three(), "p0", { type: "roll", dice: [6] }).state.rollOff?.rolls.p0);
  const facesOk = faces.every((f) => Number.isInteger(f) && f >= 1 && f <= 6) && faces.some((f) => f !== 6);
  const done = rollOff(g);
  if (!(startOk && outOfTurn === "Not your turn." && placeEarly === "Not placing outposts." && facesOk && orderOk(done) && done.dice === null)) {
    fail("roll-off basics", { startOk, outOfTurn, placeEarly, faces: faces.join(""), done: done.rollOff });
  }
  console.log('roll-off: starts with p0, "Not your turn." out of turn, "Not placing outposts." before it, a sent face is ignored, order ok');

  // A forced tie at 6: p2's roll closes the round, the leaders reroll in join order, p2 keeps a lower die.
  for (let i = 0; i < 50; i++) {
    const t = three();
    Object.assign(t, { rollOff: { rolls: { p0: 6, p1: 6 }, pending: ["p2"] }, current: "p2" });
    const r = applyAction(t, "p2", { type: "roll" });
    if (r.error) fail("tie roll", r.error);
    const s = r.state;
    const p2 = s.log.at(-2).match(/^C rolls a (\d)\.$/)?.[1];
    const all = p2 === "6";
    const tieOk =
      s.phase === "rollOff" && s.current === "p0" && s.rollOff.pending.join() === (all ? "p0,p1,p2" : "p0,p1") &&
      !("p0" in s.rollOff.rolls) && !("p1" in s.rollOff.rolls) && (all ? !("p2" in s.rollOff.rolls) : s.rollOff.rolls.p2 === Number(p2)) &&
      s.log.at(-1) === (all ? "A, B, and C tie at 6 and roll again." : "A and B tie at 6 and roll again.");
    if (!tieOk) fail("forced tie", { p2, rollOff: s.rollOff, log: s.log.slice(-2) });
    const end = rollOff(s);
    if (!orderOk(end)) fail("order after tie", end.rollOff);
  }
  console.log("roll-off: a forced tie at 6 rerolls only the leaders, in join order; order ok after it");

  function withDice(seq, fn) {
    const orig = crypto.getRandomValues.bind(crypto);
    const d = [...seq];
    crypto.getRandomValues = (buf) => {
      if (d.length) buf[0] = d.shift() - 1;
      else orig(buf);
      return buf;
    };
    try {
      return fn();
    } finally {
      crypto.getRandomValues = orig;
    }
  }

  // #1286: tiebreak rerolls compute leaders only from rerollers; eliminated players follow in round-1 order
  withDice([6, 6, 5, 2, 1], () => {
    let g = three();
    for (let i = 0; i < 5; i++) {
      const r = applyAction(g, g.current, { type: "roll" });
      if (r.error) fail("forced tiebreak roll", r.error);
      g = r.state;
    }
    const ids = g.players.map((p) => p.id).join();
    if (ids !== "p0,p1,p2" || g.phase !== "setupSettle" || g.current !== "p0") {
      fail("forced tiebreak order p0,p1,p2", { players: ids, phase: g.phase, current: g.current, rolls: g.rollOff?.rolls });
    }
  });

  // #1286: reroll matching an eliminated player's round-1 die does not pull them back in
  withDice([6, 6, 5, 5, 1], () => {
    let g = three();
    for (let i = 0; i < 5; i++) {
      const r = applyAction(g, g.current, { type: "roll" });
      if (r.error) fail("forced tiebreak reroll", r.error);
      g = r.state;
    }
    const ids = g.players.map((p) => p.id).join();
    const pulledP2 = g.log.some((l) => l.includes("C tie") || l.includes("and C tie"));
    if (ids !== "p0,p1,p2" || g.phase !== "setupSettle" || g.current !== "p0" || pulledP2) {
      fail("forced reroll p2 not pulled into reroll", { players: ids, phase: g.phase, current: g.current, rolls: g.rollOff?.rolls, log: g.log });
    }
  });
  console.log("roll-off: #1286 forced rerolls resolve leaders among rerollers and do not pull eliminated players back in");

  // 200 full roll-offs at 3 and 4 seats: order ok every time, ties happen, and state.rng is never touched.
  let ties = 0;
  for (const humans of [3, 4]) {
    for (let i = 0; i < 200; i++) {
      const s = createGame({ humans: Array.from({ length: humans }, (_, k) => ({ name: `P${k}` })), bots: 0, seed: 100 + i });
      const end = rollOff(s);
      if (!orderOk(end)) fail("order", { humans, rolls: end.rollOff.rolls, players: end.players.map((p) => p.id) });
      if (end.rng !== s.rng) fail("roll-off consumed rng", { before: s.rng, after: end.rng });
      if (end.log.some((l) => / tie at \d and roll again\.$/.test(l))) ties++;
      const names = end.players.slice(1).map((p) => p.name);
      const tail = names.length === 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
      if (end.log.at(-1) !== `${end.players[0].name} places first, then ${tail}.`) fail("places first line", end.log.at(-1));
    }
  }
  if (ties === 0) fail("no tie in 400 roll-offs");
  ok("before setup, each player rolls one die; the highest roll places first; tied players reroll among themselves", true);
  console.log(`roll-off: 400 full roll-offs (3 and 4 seats), ${ties} with a tie, order ok, rng untouched`);

  // A rematch (#266): p0, the last winner, places first without a die; the others roll off behind it by the same rule.
  let restTies = 0;
  for (const humans of [3, 4]) {
    for (let i = 0; i < 200; i++) {
      const s = createGame({ humans: Array.from({ length: humans }, (_, k) => ({ name: `P${k}` })), bots: 0, seed: 300 + i, winnerFirst: true });
      const ids = s.players.map((p) => p.id).slice(1).join();
      const startOk = s.phase === "rollOff" && s.current === "p1" && s.rollOff.first === "p0" && s.rollOff.pending.join() === ids && s.log.at(-1) === "The isle is dealt. P0 places first; the rest roll for their order.";
      if (!startOk) fail("rematch roll-off start", { current: s.current, rollOff: s.rollOff, log: s.log });
      if (applyAction(s, "p0", { type: "roll" }).error !== "Not your turn.") fail("the winner rolled");
      const end = rollOff(s);
      if (end.log.some((l) => / tie at \d and roll again\.$/.test(l))) restTies++;
      const rest = { ...end, players: end.players.slice(1), rollOff: { ...end.rollOff, first: undefined } };
      const tailOk = orderOk({ ...rest, current: rest.players[0].id });
      const names = end.players.slice(1).map((p) => p.name);
      const tail = names.length === 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
      if (!(end.players[0].id === "p0" && end.current === "p0" && !("p0" in end.rollOff.rolls) && tailOk && end.rng === s.rng && end.log.at(-1) === `P0 places first, then ${tail}.`)) {
        fail("rematch roll-off order", { humans, players: end.players.map((p) => p.id), rolls: end.rollOff.rolls, log: end.log.at(-1) });
      }
    }
  }
  if (restTies === 0) fail("no tie among the rest in 400 rematch roll-offs");
  ok("in a rematch at the same table, the last game's winner places first; the others roll off for the remaining order", true);
  console.log(`roll-off: 400 rematch roll-offs (3 and 4 seats), p0 first with no die, ${restTies} with a tie among the rest, rest ordered by the roll-off rule`);

  // Dice 1, 3, 6: seat order is p2, p1, p0, not a rotation of the order they sat down. Setup and every later turn follow it.
  withDice([1, 3, 6], () => {
    let g = rollOff(three());
    const ids = g.players.map((p) => p.id);
    if (ids.join() !== "p2,p1,p0") fail("forced seat order", { ids, rolls: g.rollOff?.rolls, log: g.log.slice(-3) });
    const placed = [];
    while (g.phase === "setupSettle" || g.phase === "setupRoad") {
      const pid = g.current;
      if (g.phase === "setupSettle") placed.push(pid);
      const action = g.phase === "setupSettle"
        ? { type: "setupSettle", vertexId: legalSettle(g, pid, true)[0] }
        : { type: "setupRoad", edgeId: legalRoads(g, pid, true)[0] };
      const r = applyAction(g, pid, action);
      if (r.error) fail("setup in rolled seat order", r.error);
      g = r.state;
    }
    const turns = [];
    for (let i = 0; i < ids.length; i++) {
      turns.push(g.current);
      g.phase = "main";
      const r = applyAction(g, g.current, { type: "endTurn" });
      if (r.error) fail("pass in rolled seat order", r.error);
      g = r.state;
    }
    ok(
      "that is the seat order for setup and for every turn after",
      placed.join() === ids.concat([...ids].reverse()).join() &&
        turns.join() === ids.join() &&
        g.phase === "roll" &&
        g.current === ids[0] &&
        g.turn === 2,
      { placed, turns, current: g.current, phase: g.phase, turn: g.turn },
    );
  });
}

// Setup
{
  let g = rollOff(createGame({ humans: [{ name: "A" }, { name: "B" }, { name: "C" }], bots: 0, seed: 9 }));
  const ids = g.players.map((p) => p.id);
  const order = [];
  let firstRoundEmpty = true;
  let secondPaid = true;
  let pathFromIt = true;
  let spacing = true;
  let opponentSpacing = true;
  while (g.phase === "setupSettle") {
    const pid = g.current;
    order.push(pid);
    const spots = legalSettle(g, pid, true);
    const mine = g.vertices.filter((v) => v.building?.playerId === pid).map((v) => v.id);
    if (spots.some((s) => mine.some((m) => edgesAt(g, m).some((e) => far(e, m) === s)))) spacing = false;
    const occupied = g.vertices.filter((v) => v.building).map((v) => v.id);
    if (spots.some((s) => occupied.some((m) => edgesAt(g, m).some((e) => far(e, m) === s)))) opponentSpacing = false;
    ok("each setup legal spot stays clear of all buildings", opponentSpacing);
    const spot = spots[0];
    const before = hand(g.players.find((p) => p.id === pid));
    let r = applyAction(g, pid, { type: "setupSettle", vertexId: spot });
    if (r.error) fail("setup settle", r.error);
    g = r.state;
    const got = hand(g.players.find((p) => p.id === pid)) - before;
    const land = g.vertices.find((v) => v.id === spot).hexes.filter((id) => g.hexes.find((h) => h.id === id).terrain !== "waste").length;
    if (order.length <= 3 && got !== 0) firstRoundEmpty = false;
    if (order.length > 3 && got !== land) secondPaid = false;
    if (applyAction(g, pid, { type: "setupSettle", vertexId: legalSettle(g, pid, true)[0] }).error === undefined) pathFromIt = false;
    const roads = legalRoads(g, pid, true);
    if (!roads.length || roads.some((id) => { const e = g.edges.find((x) => x.id === id); return e.va !== spot && e.vb !== spot; })) pathFromIt = false;
    r = applyAction(g, pid, { type: "setupRoad", edgeId: roads[0] });
    if (r.error) fail("setup road", r.error);
    g = r.state;
  }
  ok("seat order, then the reverse", order.join() === ids.concat([...ids].reverse()).join() && g.phase === "roll" && g.current === ids[0], { ids, order });
  ok("each setup turn is one outpost and one path from it", pathFromIt);
  ok("only the second outpost pays: one card per hex it touches", firstRoundEmpty && secondPaid);
  ok("an outpost must not touch another building, including your own", spacing);
  ok("setup legal spots stay clear of every seat’s buildings", opponentSpacing);

  const first = ids[0];
  const lone = g.vertices.find((v) => !v.building && legalSettle(g, first, true).includes(v.id) && !legalSettle(g, first, false).includes(v.id));
  g.phase = "main";
  giveCards(g.players[0], { timber: 1, clay: 1, wool: 1, grain: 1 });
  const r = applyAction(g, first, { type: "buildOutpost", vertexId: lone.id });
  ok("after setup, a new outpost must touch one of your paths", r.error === "Outpost must touch your path.", r.error);
  const island = g.edges.find((e) => !e.path && !legalRoads(g, first, false).includes(e.id));
  const p = applyAction(g, first, { type: "buildPath", edgeId: island.id });
  ok("a path must touch your own path or building", p.error === "Path must connect to you.", p.error);
}
ok("a path cannot continue past an opponent's building (check 8 above)", true);

// #558: a refused outpost, stronghold or path names the rule it broke, in the owner's wording from the issue, and changes nothing.
{
  const nb = (v) => edgesAt(g0, v).map((e) => far(e, v));
  const g0 = fresh();
  const vA = g0.vertices.find((x) => edgesAt(g0, x.id).length === 3 && nb(x.id).some((n) => edgesAt(g0, n).length >= 2)).id;
  const vN = nb(vA).find((n) => edgesAt(g0, n).length >= 2);
  const e1 = edgesAt(g0, vA).find((e) => far(e, vA) === vN);
  const e2 = edgesAt(g0, vN).find((e) => e.id !== e1.id);
  const vM = far(e2, vN);
  const near = new Set([vA, vN, vM, ...nb(vA), ...nb(vN), ...nb(vM)]);
  const vB = g0.vertices.find((x) => !near.has(x.id)).id;
  const vX = g0.vertices.find((x) => !near.has(x.id) && x.id !== vB && !nb(vB).includes(x.id)).id;
  const build = () => {
    const g = fresh();
    g.vertices.find((x) => x.id === vA).building = { playerId: "p0", kind: "outpost" };
    g.vertices.find((x) => x.id === vB).building = { playerId: "p1", kind: "outpost" };
    own(g, [e1, e2], "p0");
    giveCards(g.players[0], { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 });
    return g;
  };
  const refuses = (what, g, action, want) => {
    const before = JSON.stringify(g);
    const r = applyAction(g, "p0", action);
    ok(`${what} says "${want}" and changes nothing`, r.error === want && JSON.stringify(r.state) === before && JSON.stringify(g) === before, r.error ?? "allowed");
  };
  const main = build();
  refuses("an outpost next to a building", main, { type: "buildOutpost", vertexId: vN }, "Too close. Leave a corner between buildings.");
  refuses("an outpost on a built corner", main, { type: "buildOutpost", vertexId: vA }, "That corner is taken.");
  refuses("an outpost that touches no path of yours", main, { type: "buildOutpost", vertexId: vX }, "Outpost must touch your path.");
  refuses("a stronghold on another seat's outpost", main, { type: "buildStronghold", vertexId: vB }, "Upgrade one of your own outposts.");
  refuses("a stronghold on an empty corner", main, { type: "buildStronghold", vertexId: vX }, "Upgrade one of your own outposts.");
  refuses("a path on a built edge", main, { type: "buildPath", edgeId: e1.id }, "That edge already has a path.");
  const island = main.edges.find((e) => !e.path && !legalRoads(main, "p0", false).includes(e.id));
  refuses("a disconnected path", main, { type: "buildPath", edgeId: island.id }, "Path must connect to you.");
  const setupOutpost = build();
  setupOutpost.phase = "setupSettle";
  refuses("a setup outpost next to a building", setupOutpost, { type: "setupSettle", vertexId: vN }, "Too close. Leave a corner between buildings.");
  refuses("a setup outpost on a built corner", setupOutpost, { type: "setupSettle", vertexId: vA }, "That corner is taken.");
  for (const phase of ["main", "setupSettle"]) {
    const opponent = build();
    opponent.vertices.find((v) => v.id === vA).building.playerId = "p1";
    opponent.phase = phase;
    refuses(`${phase}: an outpost next to an opponent`, opponent,
      { type: phase === "main" ? "buildOutpost" : "setupSettle", vertexId: vN },
      "Too close. Leave a corner between buildings.");
    ok(`${phase}: legal spots exclude an opponent's adjacent corner`,
      !legalSettle(opponent, "p0", phase === "setupSettle").includes(vN));
  }
  const setupPath = build();
  setupPath.phase = "setupRoad";
  setupPath.lastSetupVertex = vA;
  refuses("a setup path on a built edge", setupPath, { type: "setupRoad", edgeId: e1.id }, "That edge already has a path.");
  // The legal placements still go through.
  let r = applyAction(build(), "p0", { type: "buildOutpost", vertexId: vM });
  ok("an outpost two corners on, touching your path, is built", !r.error && r.state.vertices.find((x) => x.id === vM).building?.playerId === "p0", r.error);
  r = applyAction(build(), "p0", { type: "buildStronghold", vertexId: vA });
  ok("a stronghold on your own outpost is built", !r.error && r.state.vertices.find((x) => x.id === vA).building?.kind === "stronghold", r.error);
  const ext = legalRoads(main, "p0", false).find((id) => id !== e1.id && id !== e2.id);
  r = applyAction(build(), "p0", { type: "buildPath", edgeId: ext });
  ok("a path joined to yours is built", !r.error && r.state.edges.find((x) => x.id === ext).path === "p0", r.error);
}

// A turn
{
  const g = rollPhase(fresh());
  const faces = new Set();
  for (let i = 0; i < 300; i++) {
    const r = applyAction(g, "p0", { type: "roll", dice: [6, 6] });
    faces.add(r.state.dice[0]).add(r.state.dice[1]);
  }
  ok("the server rolls (dice sent by a client are ignored)", [...faces].sort().join() === "1,2,3,4,5,6");
}
{
  const g = rollPhase(fresh());
  const { h, v } = payingCorner(g);
  g.vertices.find((x) => x.id === v).building = { playerId: "p0", kind: "outpost" };
  let s = rollTo(g, h.pip);
  ok("a matching token pays the building; an outpost takes 1", s.players[0].resources[h.terrain] === 1, s.players[0].resources);
  g.vertices.find((x) => x.id === v).building = { playerId: "p0", kind: "stronghold" };
  s = rollTo(g, h.pip);
  ok("a stronghold takes 2", s.players[0].resources[h.terrain] === 2, s.players[0].resources);
  g.hexes.forEach((x) => (x.blocked = x.id === h.id));
  g.robberHex = h.id;
  s = rollTo(g, h.pip);
  ok("unless the wayfarer is standing there", s.players[0].resources[h.terrain] === 0, s.players[0].resources);
}
{
  const g = rollPhase(fresh());
  const { h, v } = payingCorner(g);
  const w = g.vertices.find((x) => x.hexes.includes(h.id) && x.id !== v && other(g, x.id, h.id).every((o) => o.pip !== h.pip));
  g.vertices.find((x) => x.id === v).building = { playerId: "p0", kind: "outpost" };
  w.building = { playerId: "p1", kind: "outpost" };
  g.bank[h.terrain] = 1;
  const s = rollTo(g, h.pip);
  ok("if the bank cannot pay everyone for a resource, nobody gets it", s.players[0].resources[h.terrain] === 0 && s.players[1].resources[h.terrain] === 0 && s.bank[h.terrain] === 1);
}
{
  // #185: the one exception. A single player owed more than the bank has takes what is left.
  const g = rollPhase(fresh());
  const { h, v } = payingCorner(g);
  g.vertices.find((x) => x.id === v).building = { playerId: "p0", kind: "stronghold" };
  g.bank[h.terrain] = 1;
  const s = rollTo(g, h.pip);
  ok("unless only one player is owed it: then they take whatever is left", s.players[0].resources[h.terrain] === 1 && s.bank[h.terrain] === 0, { got: s.players[0].resources[h.terrain], bank: s.bank[h.terrain] });
  ok("and the bank is not reported short", !s.log.some((l) => l.startsWith("The bank is short")), s.log.slice(-3));
}
{
  const g = rollPhase(fresh());
  const early = applyAction(g, "p0", { type: "buyCard" });
  g.phase = "main";
  const r = applyAction(g, "p0", { type: "endTurn" });
  ok("trade, build, and buy after the roll; pass ends the turn", early.error && !r.error && r.state.current === "p1" && r.state.phase === "roll", early.error ?? r.error);
}

// #1287: otherwise-valid actions must be refused before rolling, without moving any state.
{
  const g = rollPhase(fresh());
  giveCards(g.players[0], { timber: 10, clay: 10, grain: 10, wool: 10, ore: 10 });
  g.vertices[0].building = { playerId: "p0", kind: "outpost" };
  const edgeId = legalRoads(g, "p0", false)[0];
  for (const [action, error] of [
    [{ type: "buildPath", edgeId }, "Cannot build now."],
    [{ type: "bankTrade", give: "timber", want: "ore" }, "Cannot trade now."],
    [{ type: "offerTrade", to: "p1", give: { timber: 1 }, want: { ore: 1 } }, "Cannot trade now."],
  ]) {
    const before = JSON.stringify(g);
    const r = applyAction(g, "p0", action);
    ok(`${action.type} before the roll is refused and changes nothing`,
      r.error === error && JSON.stringify(r.state) === before && JSON.stringify(g) === before,
      r.error ?? "allowed");
    const ready = structuredClone(g);
    ready.phase = "main";
    const allowed = applyAction(ready, "p0", action);
    ok(`${action.type} control succeeds after the roll`, !allowed.error, allowed.error);
  }
}

// #2333: validBag checks every goods bag a client sends (trades, discards, Plenty).
{
  const good = [{}, { timber: 0 }, { ore: 3, wool: 1 }];
  const bad = [null, undefined, [], "timber", { gold: 1 }, { timber: -1 }, { timber: 1.5 }, { timber: "1" }, { timber: NaN }, { timber: Infinity }, JSON.parse('{"__proto__":{"timber":1}}')];
  const goodMiss = good.filter((b) => validBag(b) !== true).map((b) => JSON.stringify(b));
  const badMiss = bad.filter((b) => validBag(b) !== false).map((b) => String(JSON.stringify(b)));
  ok("validBag accepts known goods with whole counts and refuses every other bag", goodMiss.length === 0 && badMiss.length === 0, { goodMiss, badMiss });
}

// A seven
{
  const g = rollPhase(fresh());
  giveCards(g.players[0], { timber: 8 });
  giveCards(g.players[1], { clay: 7 });
  giveCards(g.players[2], { wool: 9 });
  const s = rollTo(g, 7);
  ok("more than 7 cards discards half, rounded down", s.phase === "discard" && JSON.stringify(s.discardNeeded) === JSON.stringify({ p0: 4, p2: 4 }), s.discardNeeded);
}
// #1839: who the wayfarer may rob. A neighbour with an empty hand is never a target.
{
  const setup = () => {
    const g = fresh();
    g.phase = "robber";
    const target = g.hexes.find((h) => h.terrain !== "waste" && h.id !== g.robberHex);
    const corners = g.vertices.filter((v) => v.hexes.includes(target.id));
    return { g, target, corners };
  };
  const total = (g) => g.players.map(hand).join();
  {
    const { g, target, corners } = setup();
    corners[0].building = { playerId: "p1", kind: "outpost" };
    giveCards(g.players[1], {});
    ok("an empty-handed building owner is not a steal target", stealTargets(g, target.id, "p0").length === 0, stealTargets(g, target.id, "p0"));
    const named = applyAction(g, "p0", { type: "moveRobber", hexId: target.id, stealFrom: "p1" });
    ok("naming an empty-handed neighbour is refused", named.error === "Cannot steal from them.", named.error);
    const none = applyAction(g, "p0", { type: "moveRobber", hexId: target.id, stealFrom: null });
    ok(
      "with no victim the wayfarer still moves and no hand changes",
      !none.error && none.state.robberHex === target.id && none.state.phase !== "robber" && total(none.state) === total(g),
      none.error ?? none.state.phase,
    );
  }
  {
    const { g, target, corners } = setup();
    corners[0].building = { playerId: "p1", kind: "outpost" };
    corners[1].building = { playerId: "p2", kind: "outpost" };
    giveCards(g.players[1], {});
    giveCards(g.players[2], { ore: 2 });
    const auto = applyAction(g, "p0", { type: "moveRobber", hexId: target.id, stealFrom: null });
    ok(
      "only the neighbour with cards is listed, and a null steal takes from them",
      stealTargets(g, target.id, "p0").join() === "p2" && !auto.error && hand(auto.state.players[0]) === 1 && hand(auto.state.players[2]) === 1 && hand(auto.state.players[1]) === 0,
      auto.error ?? auto.state.players.map(hand),
    );
  }
  {
    const { g, target, corners } = setup();
    corners[0].building = { playerId: "p1", kind: "outpost" };
    corners[1].building = { playerId: "p1", kind: "stronghold" };
    giveCards(g.players[1], { ore: 2 });
    ok("one opponent with two buildings on the hex is listed once", stealTargets(g, target.id, "p0").join() === "p1", stealTargets(g, target.id, "p0"));
  }
  {
    const { g, target, corners } = setup();
    corners[0].building = { playerId: "p0", kind: "outpost" };
    giveCards(g.players[0], { ore: 2 });
    ok("the roller's own building never makes the roller a target", stealTargets(g, target.id, "p0").length === 0, stealTargets(g, target.id, "p0"));
  }
  {
    const { g, target, corners } = setup();
    corners[0].building = { playerId: "p1", kind: "outpost" };
    giveCards(g.players[1], { ore: 2 });
    g.wayfarerMode = "off";
    ok("wayfarer Off: no steal targets whatever the hands hold", stealTargets(g, target.id, "p0").length === 0);
  }
}
{
  const g = fresh();
  g.phase = "robber";
  const target = g.hexes.find((h) => h.terrain !== "waste");
  const a = g.vertices.find((v) => v.hexes.includes(target.id));
  const away = g.vertices.find((v) => !v.hexes.includes(target.id));
  a.building = { playerId: "p1", kind: "outpost" };
  away.building = { playerId: "p2", kind: "outpost" };
  giveCards(g.players[1], { ore: 3 });
  giveCards(g.players[2], { ore: 3 });
  const same = applyAction(g, "p0", { type: "moveRobber", hexId: g.robberHex, stealFrom: null });
  ok("the wayfarer moves onto a different hex", same.error === "The wayfarer must move.", same.error);
  const wrong = applyAction(g, "p0", { type: "moveRobber", hexId: target.id, stealFrom: "p2" });
  const r = applyAction(g, "p0", { type: "moveRobber", hexId: target.id, stealFrom: "p1" });
  ok(
    "steal one card from a player with a building there",
    wrong.error && !r.error && hand(r.state.players[0]) === 1 && hand(r.state.players[1]) === 2 && hand(r.state.players[2]) === 3 && stealTargets(g, target.id, "p0").join() === "p1",
    wrong.error ?? r.error,
  );
  // #187: the shared log says a card moved, never which one.
  const line = r.state.log.find((l) => l.includes("gains 1 good;"));
  ok("the stolen card stays between the two players", Boolean(line) && !RESOURCES.some((res) => line.includes(res)), line);
}

// Docks
{
  const docks = (g) => {
    const corners = g.vertices.filter((v) => v.harbor);
    const pairs = g.edges.filter((e) => {
      const [a, b] = [e.va, e.vb].map((id) => g.vertices.find((v) => v.id === id));
      const coast = g.hexes.filter((h) => a.hexes.includes(h.id) && b.hexes.includes(h.id)).length === 1;
      return coast && a.harbor && a.harbor === b.harbor;
    });
    return { corners, pairs };
  };
  const g = fresh();
  const { corners, pairs } = docks(g);
  ok("9 docks on the coast, each on two corners", corners.length === 18 && pairs.length === 9, { corners: corners.length, pairs: pairs.length });
  const kinds = pairs.map((e) => g.vertices.find((v) => v.id === e.va).harbor).sort().join();
  ok("5 are 2-for-1, one per resource; 4 are 3-for-1", kinds === "any,any,any,any,clay,grain,ore,timber,wool", kinds);
  ok("no dock for sitting down: the bank is 4 for 1", RESOURCES.every((r) => harborRate(g, "p0", r) === 4));
  const any = corners.find((v) => v.harbor === "any");
  const wool = corners.find((v) => v.harbor === "wool");
  any.building = { playerId: "p0", kind: "outpost" };
  ok("a 3-for-1 beats the bank", RESOURCES.every((r) => harborRate(g, "p0", r) === 3));
  wool.building = { playerId: "p0", kind: "outpost" };
  ok("a specific dock beats a 3-for-1, only for its resource", harborRate(g, "p0", "wool") === 2 && harborRate(g, "p0", "ore") === 3);
  giveCards(g.players[0], { wool: 2 });
  g.bank.ore = 0;
  const r = applyAction(g, "p0", { type: "bankTrade", give: "wool", want: "ore" });
  ok("the bank pays only if it still has the card", r.error === "Bank is empty.", r.error);
  const places = (x) => docks(x).corners.map((v) => v.id).sort().join();
  const others = [11, 12, 13].map((seed) => createGame({ humans: [{ name: "A" }], bots: 2, seed }));
  ok("a new game keeps the same nine docks and may rotate their types", others.every((x) => places(x) === places(g)) && new Set(others.map((x) => docks(x).corners.map((v) => v.harbor).join())).size > 1);
}

// Bank
ok("the bank starts with 19 of each resource", RESOURCES.every((r) => fresh().bank[r] === 19));

// Error messages a client can see (#256)
{
  const g = rollPhase(fresh());
  giveCards(g.players[0], { timber: 8 });
  const s = rollTo(g, 7);
  const r = applyAction(s, "p0", { type: "discard", resources: { timber: 3 } });
  ok("a discard must be exactly half", r.error === "Discard exactly 4.", r.error);
}
{
  const g = fresh();
  g.phase = "robber";
  const target = g.hexes.find((h) => h.terrain !== "waste" && h.id !== g.robberHex);
  const away = g.vertices.find((v) => !v.hexes.includes(target.id));
  away.building = { playerId: "p2", kind: "outpost" };
  giveCards(g.players[2], { ore: 3 });
  const r = applyAction(g, "p0", { type: "moveRobber", hexId: target.id, stealFrom: "p2" });
  ok("the wayfarer steals only from a player with a building there", r.error === "Cannot steal from them.", r.error);
}
{
  const g = fresh();
  g.phase = "over";
  const r = applyAction(g, "p0", { type: "endTurn" });
  ok("nothing happens once the game is over", r.error === "The game is over.", r.error);
}
{
  const g = fresh();
  giveCards(g.players[0], { ore: 8 });
  const r = applyAction(g, "p0", { type: "bankTrade", give: "ore", want: "ore" });
  ok("the bank is 4 of one resource for 1 of another", r.error === "Trade for a different resource." && r.state.players[0].resources.ore === 8 && r.state.bank.ore === 19, r.error ?? r.state.players[0].resources);
}

// What the plenty, monopoly and path fortunes do once played (#359).
const effect = (what, cond, extra) => (cond ? console.log(`fortune effect: ${what}`) : fail(`fortune effect: ${what}`, extra));
const total = (g, r) => g.bank[r] + g.players.reduce((n, p) => n + p.resources[r], 0);
{
  const g = fresh();
  giveCards(g.players[0], {});
  g.players[0].hidden.plenty = 1;
  g.players[0].hidden.monopoly = 1;
  const r = applyAction(g, "p0", { type: "playPlenty", resources: ["grain", "ore"] });
  if (r.error) fail("plenty", r.error);
  const s = r.state;
  const me = s.players[0];
  effect(
    "plenty puts two cards in hand, takes them from the bank, spends the card",
    me.resources.grain === 1 && me.resources.ore === 1 && hand(me) === 2 && s.bank.grain === 18 && s.bank.ore === 18 && s.bank.timber === 19 && me.hidden.plenty === 0,
    { resources: me.resources, bank: s.bank },
  );
  const again = applyAction(s, "p0", { type: "playMonopoly", resource: "ore" });
  effect("plenty sets playedCard so a second fortune that turn is refused", s.playedCard === true && again.error === "Cannot play that.", again.error);
}
// #410 (decision #360): a plenty may not name a card the bank cannot pay; the card stays in hand.
{
  const g = fresh();
  giveCards(g.players[0], {});
  g.players[0].hidden.plenty = 1;
  g.players[1].resources.ore += g.bank.ore;
  g.bank.ore = 0;
  g.bank.grain = 1;
  const kept = (r) => r.state.players[0].hidden.plenty === 1 && !r.state.playedCard && hand(r.state.players[0]) === 0 && r.state.bank.grain === 1;
  const empty = applyAction(g, "p0", { type: "playPlenty", resources: ["grain", "ore"] });
  effect("plenty naming a card the bank has none of is refused, card stays in hand", empty.error === "The bank has no stone." && kept(empty), { error: empty.error, bank: empty.state.bank });
  const twice = applyAction(g, "p0", { type: "playPlenty", resources: ["grain", "grain"] });
  effect("plenty naming grain twice with one grain in the bank is refused", twice.error === "The bank has only 1 wheat." && kept(twice), { error: twice.error, bank: twice.state.bank });
  const r = applyAction(g, "p0", { type: "playPlenty", resources: ["grain", "wool"] });
  effect("plenty naming cards the bank holds still pays them", !r.error && r.state.players[0].resources.grain === 1 && r.state.players[0].resources.wool === 1 && r.state.bank.grain === 0, r.error);
}
{
  const g = fresh();
  giveCards(g.players[0], { ore: 1, wool: 2 });
  giveCards(g.players[1], { ore: 3, grain: 2 });
  giveCards(g.players[2], { ore: 4, timber: 1 });
  for (const r of RESOURCES) g.bank[r] = 19 - g.players.reduce((n, p) => n + p.resources[r], 0);
  g.players[0].hidden.monopoly = 1;
  const r = applyAction(g, "p0", { type: "playMonopoly", resource: "ore" });
  if (r.error) fail("monopoly", r.error);
  const s = r.state;
  const [a, b, c] = s.players;
  effect(
    "monopoly takes every other hand's copies, adds the sum, leaves other resources alone",
    b.resources.ore === 0 && c.resources.ore === 0 && a.resources.ore === 8 && a.resources.wool === 2 && b.resources.grain === 2 && c.resources.timber === 1 && a.hidden.monopoly === 0,
    s.players.map((p) => p.resources),
  );
  effect("monopoly logs the total", s.log[s.log.length - 1] === "A plays Monopoly — A gains 7 stone; B loses 3 stone; C loses 4 stone.", s.log.slice(-2));
  effect("monopoly keeps 19 of each resource across hands and bank", RESOURCES.every((x) => total(s, x) === 19), s.bank);
}
{
  const g = fresh();
  const a = line(g, 5);
  own(g, a.edges.slice(0, 3), "p0");
  const [e4, e5] = a.edges.slice(3).map((e) => e.id);
  g.players[0].hidden.road = 1;
  g.players[0].pathsLeft = 10;
  if (legalRoads(g, "p0", false).includes(e5)) fail("setup: fifth edge should need the fourth first");
  const dup = applyAction(g, "p0", { type: "playRoad", edgeIds: [e4, e4] });
  effect("a duplicate path pair is refused and the card stays in hand", dup.error === "Illegal path." && dup.state.players[0].hidden.road === 1 && !dup.state.playedCard && dup.state.players[0].pathsLeft === 10, dup.error);
  const r = applyAction(g, "p0", { type: "playRoad", edgeIds: [e4, e5] });
  if (r.error) fail("two connected paths from one card", r.error);
  const s = r.state;
  effect(
    "a path fortune places two connected paths, the second legal only after the first, and drops pathsLeft by 2",
    s.edges.find((e) => e.id === e4).path === "p0" && s.edges.find((e) => e.id === e5).path === "p0" && s.players[0].pathsLeft === 8 && s.players[0].hidden.road === 0 && s.playedCard,
    { pathsLeft: s.players[0].pathsLeft },
  );
  effect(
    "the two free paths complete a 5-line and take the longest path, with a log line",
    roadLength(s, "p0") === 5 && s.longestRoad === "p0" && s.log.includes("A holds the longest path."),
    { len: roadLength(s, "p0"), award: s.longestRoad },
  );
}

// The five README lines #83 left without a check (#71).
{
  const pipsOf = (g) => g.hexes.map((h) => h.pip).join();
  const ring = (g, d) => g.hexes.filter((h) => Math.max(Math.abs(h.q), Math.abs(h.r), Math.abs(h.q + h.r)) === d).sort((a, b) => Math.atan2(a.r * 0.866, a.q + a.r / 2) - Math.atan2(b.r * 0.866, b.q + b.r / 2) || 0);
  const near = (a, b) => AXIAL_DIRS.some(([dq, dr]) => a.q + dq === b.q && a.r + dr === b.r);
  const OFFICIAL = [5, 2, 6, 3, 8, 10, 9, 12, 11, 4, 8, 10, 9, 4, 5, 6, 3, 11];
  // Every way to walk the spiral: any outer corner hex, either way round, then the inner ring from the hex beside the last outer one, then the middle.
  const walks = (g) => {
    const outer = ring(g, 2);
    const inner = ring(g, 1);
    const corners = outer.filter((h) => [h.q, h.r, -h.q - h.r].includes(0));
    const out = [];
    for (const c of corners) for (const dir of [1, -1]) {
      const i = outer.indexOf(c);
      const o = outer.map((_, k) => outer[(i + dir * k + 12) % 12]);
      for (const [j, idir] of inner.flatMap((h, k) => (near(h, o[11]) ? [[k, 1], [k, -1]] : []))) out.push({ corner: c.id, hexes: [...o, ...inner.map((_, k) => inner[(j + idir * k + 6) % 6]), g.hexes.find((h) => h.q === 0 && h.r === 0)] });
    }
    return out;
  };
  const spiralOf = (g) => walks(g).find((w) => w.hexes.filter((h) => h.terrain !== "waste").map((h) => h.pip).join() === OFFICIAL.join())?.corner;
  const starts = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const g = createGame({ humans: [{ name: "A" }], bots: 2, seed });
    const corner = spiralOf(g);
    if (!corner) fail("README new boards place the tokens in the official spiral order", { seed, pips: pipsOf(g) });
    starts.add(corner);
    if (pipsOf(createGame({ humans: [{ name: "A" }], bots: 2, seed })) !== pipsOf(g)) fail("README the spiral is seeded", seed);
  }
  ok("new boards place the tokens in the official spiral order, skipping the wastes, from a seeded corner", starts.size > 1, [...starts]);
  const sorted = (g) => g.hexes.map((h) => h.pip).filter((p) => p !== null).sort((a, b) => a - b).join();
  let apart = true;
  let differs = false;
  for (let seed = 1; seed <= 300; seed++) {
    const g = createGame({ humans: [{ name: "A" }], bots: 2, seed, numberTokens: "random" });
    const red = g.hexes.filter((h) => h.pip === 6 || h.pip === 8);
    if (red.some((a) => red.some((b) => near(a, b))) || sorted(g) !== OFFICIAL.slice().sort((a, b) => a - b).join()) apart = false;
    if (!spiralOf(g)) differs = true;
  }
  ok("the generator also supports a random deal that keeps 6 and 8 apart", apart && differs);

  const p = fresh();
  p.players[0].hidden.plenty = 1;
  p.bank.ore = 0;
  p.bank.grain = 1;
  const r = applyAction(p, "p0", { type: "playPlenty", resources: ["grain", "ore"] });
  ok("a plenty can name only cards the bank still has", r.error === "The bank has no stone." && r.state.players[0].hidden.plenty === 1, r.error);

  const target = (v) => createGame({ humans: [{ name: "A" }], bots: 2, seed: 3, ...(v === undefined ? {} : { victoryTarget: v }) });
  const strongholdWin = (g) => {
    const g2 = Object.assign(g, { phase: "main", current: "p0" });
    const v = g2.vertices[0];
    v.building = { playerId: "p0", kind: "outpost" };
    g2.players[0].hidden.vp = 5;
    giveCards(g2.players[0], { ore: 2, grain: 3 });
    return applyAction(g2, "p0", { type: "buildStronghold", vertexId: v.id }).state;
  };
  ok(
    "a lobby host can set the win line to 7 or 10 points; the default is 10",
    target().victoryTarget === 10 && target(10).victoryTarget === 10 && target(7).victoryTarget === 7 && strongholdWin(target(7)).winner === "p0" && strongholdWin(target(10)).phase !== "over",
  );

  const w = Object.assign(createGame({ humans: [{ name: "A" }], bots: 2, seed: 4, wayfarerMode: "off" }), { phase: "roll", current: "p0" });
  const home = w.robberHex;
  const seven = rollTo(w, 7);
  ok("in Wayfarer Off, a rolled 7 goes straight to main and the wayfarer stays", seven.phase === "main" && seven.robberHex === home && seven.hexes.every((h) => !h.blocked), seven.phase);
  const land = w.hexes.find((h) => h.id !== home && h.terrain !== "waste").id;
  const forced = Object.assign(structuredClone(w), { phase: "robber" });
  const move = applyAction(forced, "p0", { type: "moveRobber", hexId: land, stealFrom: null });
  ok("in Wayfarer Off, moveRobber is refused and the wayfarer stays", move.error === "The wayfarer is off at this table." && forced.robberHex === home && move.state.robberHex === home, move.error);
  const muster = Object.assign(structuredClone(w), { phase: "main" });
  muster.players[0].hidden.knight = 1;
  const named = applyAction(muster, "p0", { type: "playKnight", hexId: land, stealFrom: null });
  ok("in Wayfarer Off, a Muster that names land is refused", named.error === "Muster needs no land or target." && named.state.players[0].hidden.knight === 1, named.error);
  const played = applyAction(muster, "p0", { type: "playKnight", hexId: "", stealFrom: null });
  ok(
    "in Wayfarer Off, a Muster with no land succeeds and nothing moves",
    !played.error && played.state.robberHex === home && played.state.hexes.every((h) => !h.blocked) && played.state.players[0].knightsPlayed === 1,
    played.error,
  );
}

console.log("rules prove ok");
