// #725, leaf 1 of docs/design/bot-event-feed.md: the host's public bot event feed.
// Part 1 drives src/lib/game/feed.ts, the helper every host commit site calls: the envelope rules, the 64-event bound,
// a bot ask, a stale resend, the two-path order case and the privacy cases. Part 2 counts events per push over seeded
// games. Part 3 plays real games on a spawned host: seats and watchers with the `feed` capability get the same events in
// commit order, every baseline (first state, watcher join, rejoin, rematch, host restart) is silent, and a socket without
// the capability gets today's bytes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction, logBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { EVENT_KEYS, FEED_MAX, botEvent, createFeed, envelope, markAfter, record, recordAsk, recordCommit } from "../src/lib/game/feed.ts";
import { applyAction, legalRoads, legalSettle } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";
import { connectTable } from "../src/lib/net/table.ts";

const RESOURCE_SET = new Set(RESOURCES);

// Exactly the keys section 4 allows for the event's kind, and only plain public values under them.
function checkEvent(e, where) {
  assert.ok(e && typeof e === "object" && !Array.isArray(e), `${where}: an event is an object`);
  const keys = EVENT_KEYS[e.kind];
  assert.ok(keys, `${where}: unknown kind ${e.kind}`);
  assert.deepEqual(Object.keys(e).sort(), [...keys].sort(), `${where}: ${e.kind} carries exactly ${keys.join(", ")}`);
  assert.ok(Number.isSafeInteger(e.seq) && typeof e.actorId === "string", `${where}: seq and actorId`);
  for (const [k, v] of Object.entries(e)) {
    if (k === "gains" || (e.kind === "ask" && (k === "give" || k === "want"))) {
      for (const [r, n] of Object.entries(v)) assert.ok(RESOURCE_SET.has(r) && Number.isSafeInteger(n) && n > 0, `${where}: ${k} is a bag of public counts`);
    } else if (k === "edgeIds") {
      assert.ok(Array.isArray(v) && v.length >= 1 && v.length <= 2 && v.every((x) => typeof x === "string"), `${where}: edgeIds`);
    } else {
      assert.ok(v === null || ["string", "number"].includes(typeof v), `${where}: ${k} is a plain value`);
    }
  }
}

// --- Part 1: the module.
const ev = (seq, i = 0) => ({ kind: "path", seq, actorId: "p1", edgeId: `e${seq}-${i}` });
{
  // One slice with three commits: a baseline, then the three events in commit order for every recipient at that mark.
  const feed = createFeed("g1");
  const first = envelope(feed, null, 10);
  assert.deepEqual(first, { gameId: "g1", toSeq: 10, fromSeq: null, complete: false, events: [] });
  let seat = markAfter(feed, 10);
  let watcher = markAfter(feed, 10);
  for (const seq of [11, 12, 13]) record(feed, ev(seq));
  const a = envelope(feed, seat, 13);
  assert.deepEqual(a, envelope(feed, watcher, 13), "a seat and a watcher at one mark get one envelope");
  assert.deepEqual(a.events.map((e) => e.seq), [11, 12, 13]);
  assert.equal(a.fromSeq, 10);
  assert.equal(a.complete, true);
  seat = markAfter(feed, 13);
  // A push with no commits: fromSeq equals toSeq, no events.
  const idle = envelope(feed, seat, 13);
  assert.deepEqual(idle, { gameId: "g1", toSeq: 13, fromSeq: 13, complete: true, events: [] });
  // Two pushes in a row chain.
  record(feed, ev(14));
  const next = envelope(feed, seat, 14);
  assert.equal(next.fromSeq, a.toSeq);
  assert.deepEqual(next.events.map((e) => e.seq), [14]);
  // A mark from another game is a baseline.
  assert.equal(envelope(createFeed("g2"), seat, 14).fromSeq, null);
  console.log("envelope: baseline, three events in order, seat equals watcher, an idle push, two pushes chain, a new game is a baseline");
}
{
  // A forced 65-event gap: incomplete and empty. The next push is complete again.
  const feed = createFeed("g");
  let mark = markAfter(feed, 0);
  for (let i = 1; i <= FEED_MAX + 1; i++) record(feed, ev(i));
  assert.equal(feed.events.length, FEED_MAX, "the list holds 64");
  const gap = envelope(feed, mark, FEED_MAX + 1);
  assert.deepEqual(gap, { gameId: "g", toSeq: 65, fromSeq: 0, complete: false, events: [] });
  mark = markAfter(feed, FEED_MAX + 1);
  record(feed, ev(66));
  const again = envelope(feed, mark, 66);
  assert.equal(again.complete, true);
  assert.deepEqual(again.events.map((e) => e.seq), [66]);
  // Exactly 64 behind is still complete.
  const edge = createFeed("h");
  const m = markAfter(edge, 0);
  for (let i = 1; i <= FEED_MAX; i++) record(edge, ev(i));
  assert.equal(envelope(edge, m, FEED_MAX).complete, true);
  assert.equal(envelope(edge, m, FEED_MAX).events.length, FEED_MAX);
  console.log(`bound: 65 events behind is complete:false with no events, 64 behind is complete with 64, the next push is complete again`);
}
{
  // A bot ask right after a person's action: fromSeq equals toSeq and one ask event. Resending plays nothing.
  const feed = createFeed("g");
  let mark = markAfter(feed, 20);
  const give = { timber: 1 };
  recordAsk(feed, 20, "p2", "t20-1", give, { ore: 1 });
  give.timber = 9;
  const env = envelope(feed, mark, 20);
  assert.equal(env.fromSeq, 20);
  assert.equal(env.toSeq, 20);
  assert.deepEqual(env.events, [{ kind: "ask", seq: 20, actorId: "p2", tradeId: "t20-1", give: { timber: 1 }, want: { ore: 1 } }]);
  checkEvent(env.events[0], "ask");
  mark = markAfter(feed, 20);
  assert.deepEqual(envelope(feed, mark, 20).events, [], "a resend after the ask carries no ask");
  console.log("ask: fromSeq === toSeq with one ask event; its bags are copied; the next envelope does not repeat it");
}
{
  // A stale intent between two bot slices: the resend carries the missing events, the next push does not repeat them.
  const feed = createFeed("g");
  let a = markAfter(feed, 5);
  let b = markAfter(feed, 5);
  record(feed, ev(6));
  ({ a, b } = { a: markAfter(feed, 6), b: markAfter(feed, 6) });
  record(feed, ev(7));
  record(feed, ev(8));
  const resend = envelope(feed, a, 8);
  assert.deepEqual(resend.events.map((e) => e.seq), [7, 8]);
  a = markAfter(feed, 8);
  record(feed, ev(9));
  assert.deepEqual(envelope(feed, a, 9).events.map((e) => e.seq), [9], "the seat that had the resend");
  assert.deepEqual(envelope(feed, b, 9).events.map((e) => e.seq), [7, 8, 9], "a seat with no resend");
  console.log("stale resend: carries the two missing events; the next push gives that seat only the new one");
}

// A legal fixture on production rules, as bot-action-order-prove builds it: three seats after setup.
function settled(seed) {
  let g = createGame({ humans: [{ name: "Ember" }], bots: 2, seed });
  g.phase = "setupSettle";
  g.rollOff = null;
  while (g.phase === "setupSettle" || g.phase === "setupRoad") {
    const actor = g.current;
    const action = g.phase === "setupSettle" ? { type: "setupSettle", vertexId: legalSettle(g, actor, true)[0] } : { type: "setupRoad", edgeId: legalRoads(g, actor, true)[0] };
    const r = applyAction(g, actor, action);
    assert.ifError(r.error);
    g = r.state;
  }
  return g;
}
function hand(g, id, bag) {
  const p = g.players.find((x) => x.id === id);
  p.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0, ...bag };
}
function balance(g) {
  for (const r of RESOURCES) g.bank[r] = 19 - g.players.reduce((n, p) => n + p.resources[r], 0);
}

{
  // Section 5: the two-path order case. Both histories end in byte-identical states; only the envelopes differ.
  const initial = settled(608);
  const actor = initial.players.find((p) => p.kind === "bot").id;
  initial.current = actor;
  initial.phase = "main";
  initial.dice = [2, 3];
  initial.log = [];
  for (const p of initial.players) hand(initial, p.id, {});
  hand(initial, actor, { timber: 2, clay: 2 });
  balance(initial);
  const [A, B] = legalRoads(initial, actor, false);
  assert.ok(A && B && A !== B);
  const startSeq = initial.seq;
  const history = (order) => {
    const feed = createFeed("g");
    const mark = markAfter(feed, initial.seq);
    let g = structuredClone(initial);
    for (const edgeId of order) {
      const before = g;
      const r = applyAction(g, actor, { type: "buildPath", edgeId });
      assert.ifError(r.error);
      g = logBotAction(before, r.state, { type: "buildPath", edgeId }, actor, "Tide");
      recordCommit(feed, before, g, { type: "buildPath", edgeId }, actor);
    }
    return { g, env: envelope(feed, mark, g.seq) };
  };
  const ab = history([A, B]);
  const ba = history([B, A]);
  assert.equal(JSON.stringify(ab.g), JSON.stringify(ba.g), "the two final states are byte-identical");
  assert.deepEqual(ab.env.events, [
    { seq: startSeq + 1, actorId: actor, kind: "path", edgeId: A },
    { seq: startSeq + 2, actorId: actor, kind: "path", edgeId: B },
  ]);
  assert.deepEqual(ba.env.events.map((e) => e.edgeId), [B, A]);
  for (const e of [...ab.env.events, ...ba.env.events]) checkEvent(e, "two-path");
  console.log(`two-path order: from seq ${startSeq}, A then B gives [${ab.env.events.map((e) => `${e.seq}:${e.edgeId}`)}], B then A gives [${ba.env.events.map((e) => `${e.seq}:${e.edgeId}`)}]; final states identical`);
}
{
  // Privacy: steal each of the five goods in turn. The events are identical; the stolen good is nowhere in them.
  const base = settled(11);
  const actor = base.players.find((p) => p.kind === "bot").id;
  const victimVertex = base.vertices.find((v) => v.building && v.building.playerId !== actor && v.hexes.some((h) => h !== base.robberHex && base.hexes.find((x) => x.id === h)?.terrain !== "waste"));
  const victim = victimVertex.building.playerId;
  const hexId = victimVertex.hexes.find((h) => h !== base.robberHex && base.hexes.find((x) => x.id === h)?.terrain !== "waste");
  const seen = [];
  for (const r of RESOURCES) {
    const g = structuredClone(base);
    g.current = actor;
    g.phase = "robber";
    for (const p of g.players) hand(g, p.id, {});
    hand(g, victim, { [r]: 1 });
    balance(g);
    const out = applyAction(g, actor, { type: "moveRobber", hexId, stealFrom: victim });
    assert.ifError(out.error);
    assert.equal(out.state.players.find((p) => p.id === actor).resources[r], 1, `the ${r} was stolen`);
    const e = botEvent(g, out.state, { type: "moveRobber", hexId, stealFrom: victim }, actor);
    checkEvent(e, `steal ${r}`);
    assert.equal(e.victimId, victim);
    assert.ok(!JSON.stringify(e).includes(r), `no ${r} in the event`);
    seen.push(JSON.stringify(e));
  }
  assert.equal(new Set(seen).size, 1, "every steal makes the same event");
  // Buy each fortune type in turn: the fortune events are identical.
  const bought = [];
  for (const card of ["knight", "road", "plenty", "monopoly", "vp"]) {
    const g = structuredClone(base);
    g.current = actor;
    g.phase = "main";
    for (const p of g.players) hand(g, p.id, {});
    hand(g, actor, { wool: 1, grain: 1, ore: 1 });
    balance(g);
    g.deck = [card, ...g.deck.filter((c) => c !== card)];
    const out = applyAction(g, actor, { type: "buyCard" });
    assert.ifError(out.error);
    assert.equal(out.state.players.find((p) => p.id === actor).hidden[card], 1, `bought a ${card}`);
    const e = botEvent(g, out.state, { type: "buyCard" }, actor);
    checkEvent(e, `buy ${card}`);
    bought.push(JSON.stringify(e));
  }
  assert.equal(new Set(bought).size, 1, "every fortune buy makes the same event");
  console.log(`privacy: five steals give one event ${seen[0]}; five fortune buys give one event ${bought[0]}`);
}

// --- Part 2: the bound over seeded games (section 1, "The bound"). One step as runBots takes it; events per host push.
function slices(make, games, bots) {
  let max = 0;
  let pushes = 0;
  const kinds = new Set();
  for (let s = 1; s <= games; s++) {
    let g = make({ humans: [{ name: "H" }], bots, seed: s });
    const feed = createFeed("x");
    const human = g.players.find((p) => p.kind === "human").id;
    const step = (pid) => {
      const a = chooseBotAction(g, pid);
      const r = a && applyAction(g, pid, a);
      if (!r || r.error) {
        const p = applyAction(g, pid, { type: "endTurn" });
        if (p.error) return false;
        g = p.state;
        return true;
      }
      const before = g;
      g = r.state;
      if (before.players.find((p) => p.id === pid).kind === "bot") recordCommit(feed, before, g, a, pid);
      return true;
    };
    const runBots = () => {
      for (let i = 0; i < 500 && g.phase !== "over"; i++) {
        const w = g.phase === "discard" ? g.players.find((p) => p.kind === "bot" && (g.discardNeeded[p.id] ?? 0) > 0) : g.players.find((p) => p.kind === "bot" && p.id === g.current);
        if (!w || !step(w.id)) break;
      }
    };
    let at = feed.n;
    runBots();
    for (let guard = 0; g.phase !== "over" && guard < 5000; guard++) {
      pushes++;
      max = Math.max(max, feed.n - at);
      at = feed.n;
      const mine = g.phase === "discard" ? (g.discardNeeded[human] ?? 0) > 0 : g.current === human;
      if (!mine || !step(human)) break;
      runBots();
    }
    for (const { event } of feed.events) kinds.add(event.kind);
  }
  return { games, pushes, max, kinds: [...kinds].sort() };
}
{
  const classic = slices(createGame, 120, 3);
  const expanded = slices(createExpandedGame, 40, 5);
  console.log(`bound: classic ${JSON.stringify(classic)}`);
  console.log(`bound: expanded ${JSON.stringify(expanded)}`);
  assert.ok(classic.max > 0 && classic.max <= FEED_MAX, `the largest classic push (${classic.max}) fits ${FEED_MAX}`);
  assert.ok(expanded.max > 0 && expanded.max <= FEED_MAX, `the largest expanded push (${expanded.max}) fits ${FEED_MAX}`);
}

// --- Part 3: a spawned host.
const STEP_MS = 30_000;
const GRACE = 400;
let host;
let stage = "start";
function fail(why, extra) {
  console.log("FAIL", stage, why, extra === undefined ? "" : JSON.stringify(extra).slice(0, 2000));
  host?.kill("SIGKILL");
  process.exit(1);
}
setTimeout(() => fail("the proof ran past 240 s"), 240_000).unref();
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-feed-"));
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
async function startHost(env = {}) {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ACT_RATE: "1000", ACT_CAP: "1000", TURN_MS: "60000", GRACE_MS: String(GRACE), HOLD_MS: "60000", BOT_ANSWER_MS: "5", PEOPLE_FIRST_MS: "5", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results`, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
  return `ws://127.0.0.1:${port}`;
}
let url = await startHost();

const waiters = new Set();
function wake() {
  for (const w of waiters) {
    if (!w.cond()) continue;
    waiters.delete(w);
    clearTimeout(w.timer);
    w.resolve();
  }
}
function until(cond, what, ms = STEP_MS) {
  if (cond()) return Promise.resolve();
  return new Promise((resolve) => waiters.add({ cond, resolve, timer: setTimeout(() => fail(`timed out: ${typeof what === "function" ? what() : what}`), ms) }));
}

// A table.ts seat. With `feed`, its hello lists the capability; without it, the hello leaves it out.
function player(name, feed) {
  const p = { name, feed, state: null, legal: null, code: null, secret: null, you: null, seats: null, sessions: [], offers: [], pending: [], errors: [] };
  attach(p);
  return p;
}
// A person answers No to every ask, so a bot's ask closes without waiting out its run-out. The answer waits for a state at
// or past the ask's seq (its trade id is t<seq>-n): an ask that opens a bot's turn arrives before the state of that turn.
function decline(p) {
  p.pending = (p.pending ?? []).filter((id) => {
    if (!p.state || p.state.seq < Number(id.slice(1).split("-")[0])) return true;
    p.t.answer(id, false);
    return false;
  });
}
function attach(p) {
  const on = (fn) => (m) => {
    fn(m);
    wake();
  };
  const session = [];
  p.sessions.push(session);
  p.t = connectTable(url, {
    welcome: on((m) => ((p.code = m.code), (p.secret = m.secret))),
    seats: on((m) => (p.seats = m.seats)),
    state: on((m) => {
      p.state = m.game;
      p.legal = m.legal;
      p.you = m.you;
      session.push(m);
      decline(p);
    }),
    tradeOffer: on((m) => {
      p.offers.push(m);
      if (m.from !== p.you) p.pending.push(m.tradeId);
      decline(p);
    }),
    error: on((e) => p.errors.push(e)),
  }, class extends WebSocket {
    constructor(...args) {
      super(...args);
      p.socket = this;
    }
    send(data) {
      if (typeof data === "string" && data.includes('"hello"')) {
        const m = JSON.parse(data);
        // TABLE_CAPS lists `feed` since leaf 2: a seat without it takes it out again.
        const caps = (m.caps ?? []).filter((c) => c !== "feed");
        if (m.type === "hello") data = JSON.stringify({ ...m, caps: p.feed ? [...caps, "feed"] : caps });
      }
      super.send(data);
    }
  });
}

// A raw watcher socket that keeps every message and its exact bytes. With `first` false it waits for the welcome only.
async function watcher(name, caps, first = true) {
  const ws = new WebSocket(url);
  const w = { name, ws, raws: [], states: [], offers: [], logs: [], welcome: null };
  ws.on("message", (raw) => {
    const text = String(raw);
    const msg = JSON.parse(text);
    if (msg.type === "state") {
      w.raws.push(text);
      w.states.push(msg);
    }
    if (msg.type === "tradeOffer") w.offers.push({ msg, after: w.states.length });
    if (msg.type === "log") w.logs.push(msg.text);
    if (msg.type === "welcome") w.welcome = msg;
    wake();
  });
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "hello", code: h1.code, watch: true, caps }));
  await until(() => (first ? w.states.length >= 1 : w.welcome), `${name}'s ${first ? "first state" : "welcome"}`);
  return w;
}

const h1 = player("Ember", true);
const h2 = player("Tide", false);
const humans = [h1, h2];
h1.t.open({ name: "Ember" });
await until(() => h1.code, "welcome");
h2.t.join(h1.code, { name: "Tide" });
await until(() => h2.code, "join");
h1.t.addBot();
h1.t.addBot();
await until(() => h1.seats?.length === 4, "two bots");
for (const p of humans) p.t.ready(true);
await until(() => h1.seats.every((s) => s.ready), "ready");
h1.t.start();
await until(() => humans.every((p) => p.state), "start");
// W0 has no capability and joins first, so every push W1 gets, W0 gets too.
const w0 = await watcher("w0", ["expanded", "counter", "fog"]);
const w1 = await watcher("w1", ["expanded", "counter", "fog", "feed"]);
// W3 joins before any push, so W1 and W3 hold one mark and the host serializes their states once (#2204).
const w3 = await watcher("w3", ["expanded", "counter", "fog", "feed"]);
const w3From = w1.states.length - 1;
const live = () => humans.filter((p) => p.socket?.readyState === WebSocket.OPEN);
// The newest state any connected seat holds.
const ref = () => live().reduce((g, p) => (!g || p.state.seq > g.seq ? p.state : g), null) ?? h1.state;
const actor = () => {
  const g = ref();
  if (!g || g.phase === "over") return null;
  return live().find((p) => (g.phase === "discard" ? p.legal.discard > 0 : p.state.seq === g.seq && p.state.current === p.you && p.legal.actions.length + p.legal.path.length + p.legal.outpost.length + p.legal.wayfarer.length > 0)) ?? null;
};
let actions = 0;
async function act(p, action) {
  const seq = p.state.seq;
  const errs = p.errors.length;
  p.t.act(action);
  await until(() => p.state.seq > seq || p.errors.length > errs, `${action.type} by ${p.you} at ${seq}`);
  return p.errors.length > errs;
}
async function play(stop, by = live) {
  while (!stop()) {
    if (++actions > 6000) fail("no end after 6000 actions");
    await until(() => stop() || ref().phase === "over" || by().some((p) => p === actor()), "a person's move or the end");
    if (stop() || ref().phase === "over") return;
    const p = actor();
    const view = { ...p.state, deck: Array.from({ length: p.state.deckLeft }) };
    const action = chooseBotAction(view, p.you) ?? { type: "endTurn" };
    if ((await act(p, action)) && p.state.seq === view.seq) await act(p, { type: "endTurn" });
  }
}

stage = "play to main";
await play(() => h1.state.phase === "main" && h1.state.turn >= 3);
stage = "watcher join";
const w2 = await watcher("w2", ["feed"]);

stage = "stale intent";
{
  const before = h1.sessions.at(-1).length;
  const g = h1.state;
  h1.socket.send(JSON.stringify({ type: "roll", cid: "feed-stale-1", turn: g.turn + 99, baseSeq: g.seq, connection: "stale" }));
  await until(() => h1.sessions.at(-1).length > before, "the resend");
  const resend = h1.sessions.at(-1)[before];
  if (resend.actionStamp?.connection === "stale" || !resend.feed) fail("the stale resend carries an envelope", resend.feed);
  console.log(`stale intent: resend envelope fromSeq ${resend.feed.fromSeq}, toSeq ${resend.feed.toSeq}, ${resend.feed.events.length} events`);
}

stage = "drop and takeover";
await play(() => h1.state.turn >= 6);
h1.t.close();
await until(() => w1.states.at(-1).game.players.find((p) => p.id === h1.you)?.kind === "bot", "the bot taking Ember's seat", GRACE + 10_000);
// Tide plays on while the bot plays Ember's seat.
await play(() => w1.states.at(-1).game.turn >= h1.state.turn + 4, () => [h2]);
stage = "rejoin";
attach(h1);
h1.t.rejoin(h1.code, h1.secret);
await until(() => h1.sessions.at(-1).length >= 1, "Ember's rejoin state");
stage = "play to the win";
await play(() => h1.state.phase === "over");
await until(() => [w0, w1, w2, w3].every((w) => w.states.at(-1).game.phase === "over"), "the end at every watcher");
const firstGame = w1.states.at(-1).feed.gameId;
// #3318: when the bots finish the game while Ember is away, the rejoin sends the end a second time, and the host sends to the
// watchers after the seats. A pong comes behind everything already sent on its socket, so no watcher still has that copy on the
// way when the rematch is marked.
await Promise.all([w0, w1, w2, w3].map((w) => new Promise((r) => (w.ws.once("pong", r), w.ws.ping()))));

stage = "rematch";
const marks = { h1: h1.sessions.at(-1).length, w1: w1.states.length, w2: w2.states.length };
h1.t.again();
await until(() => w1.states.length > marks.w1 && w1.states.at(-1).game.phase !== "over" && h1.sessions.at(-1).length > marks.h1 && w2.states.length > marks.w2, "the rematch's first state");
const rematchFirst = { h1: h1.sessions.at(-1)[marks.h1], w1: w1.states[marks.w1], w2: w2.states[marks.w2] };
await play(() => h1.state.phase === "main");
// The host sends each push to the seats before the watchers (#2188): wait until W1, W2 and W3 hold Ember's last push.
const reached = (w, f) => w.states.some((m) => m.feed.gameId === f.gameId && m.feed.toSeq >= f.toSeq);
await until(() => [w1, w2, w3].every((w) => reached(w, h1.sessions.at(-1).at(-1).feed)), "W1, W2 and W3 catching up with Ember");

// --- Checks over everything the sockets received.
stage = "checks";
const feedSockets = [["w1", w1.states], ["w3", w3.states], ["w2", w2.states], ...h1.sessions.map((s, i) => [`h1#${i}`, s])];
const kindOf = (state, pid) => state.players.find((p) => p.id === pid)?.kind;
const keyOf = (gameId, e) => `${gameId}:${e.seq}:${e.kind}:${e.tradeId ?? ""}`;
let total = 0;
for (const [name, states] of feedSockets) {
  let prev = null;
  for (const [i, m] of states.entries()) {
    const f = m.feed;
    if (!f) fail(`${name} state ${i} has no feed`);
    if (f.toSeq !== m.game.seq || !/^[0-9a-f]{32}$/.test(f.gameId)) fail(`${name} state ${i}: toSeq or gameId`, f);
    if (!prev || prev.feed.gameId !== f.gameId) {
      // A socket's first state, and the first state of a new game, is a silent baseline.
      if (f.fromSeq !== null || f.complete !== false || f.events.length) fail(`${name} state ${i} is a baseline`, f);
    } else {
      if (f.fromSeq !== prev.feed.toSeq || f.complete !== true) fail(`${name} state ${i} chains from ${prev.feed.toSeq}`, f);
      let last = -1;
      for (const e of f.events) {
        try {
          checkEvent(e, `${name} state ${i}`);
        } catch (err) {
          fail(err.message, e);
        }
        const ok = e.kind === "ask" ? e.seq >= f.fromSeq && e.seq <= f.toSeq : e.seq > f.fromSeq && e.seq <= f.toSeq;
        if (!ok || e.seq < last) fail(`${name} state ${i}: event seq out of range or order`, { f });
        last = e.seq;
        if (e.kind !== "robbery" && kindOf(prev.game, e.actorId) !== "bot" && kindOf(m.game, e.actorId) !== "bot") fail(`${name}: an event for a person's seat`, e);
      }
    }
    total += f.events.length;
    prev = m;
  }
}
// One ordered list per game from W1, who watched every push of both games. Every other feed socket saw a subsequence.
const ordered = w1.states.flatMap((m) => m.feed.events.map((e) => keyOf(m.feed.gameId, e)));
if (new Set(ordered).size !== ordered.length) fail("an event reached W1 twice");
for (const [name, states] of feedSockets.slice(1)) {
  const got = states.flatMap((m) => m.feed.events.map((e) => keyOf(m.feed.gameId, e)));
  let j = 0;
  for (const k of got) {
    while (j < ordered.length && ordered[j] !== k) j++;
    if (j++ >= ordered.length) fail(`${name}'s events are not W1's, in W1's order`, k);
  }
  const same = states.flatMap((m) => m.feed.events).map((e) => JSON.stringify(e));
  const w1Same = new Set(w1.states.flatMap((m) => m.feed.events).map((e) => JSON.stringify(e)));
  if (!same.every((e) => w1Same.has(e))) fail(`${name}'s events equal W1's byte for byte`);
}
// W2 joined mid-game: from its baseline on it got every event W1 got.
const w2Keys = w2.states.flatMap((m) => m.feed.events.map((e) => keyOf(m.feed.gameId, e)));
const w2From = ordered.indexOf(w2Keys[0]);
if (w2From < 0 || ordered.slice(w2From).join() !== w2Keys.join()) fail("W2's events are W1's from its join on");

// W1 and W3 held one mark from their baselines on, so every push gave them the same bytes (design section 1, host rule 10).
const [w1Base, w3Base] = [w1.states[w3From].feed, w3.states[0].feed];
if (w1Base.gameId !== w3Base.gameId || w1Base.toSeq !== w3Base.toSeq || w1Base.fromSeq !== null || w3Base.fromSeq !== null) fail("W1 and W3 start at one mark", { w1Base, w3Base });
const shared = Math.min(w3.raws.length, w1.raws.length - w3From);
if (shared < 20) fail("too few pushes at one mark to mean anything", shared);
for (let i = 1; i < shared; i++) if (w3.raws[i] !== w1.raws[w3From + i]) fail(`W3 push ${i} is not W1's bytes at one mark`, { w1: w1.raws[w3From + i].slice(0, 300), w3: w3.raws[i].slice(0, 300) });

// The board agrees: per W1 push, the pieces bot seats gained are exactly the events' targets.
let piecesChecked = 0;
for (let i = 1; i < w1.states.length; i++) {
  const [a, b] = [w1.states[i - 1], w1.states[i]];
  if (a.feed.gameId !== b.feed.gameId) continue;
  const bots = new Set(b.game.players.filter((p) => p.kind === "bot" && kindOf(a.game, p.id) === "bot").map((p) => p.id));
  const edges = b.game.edges.filter((e) => bots.has(e.path) && a.game.edges.find((x) => x.id === e.id).path !== e.path).map((e) => e.id).sort();
  const verts = b.game.vertices.filter((v) => bots.has(v.building?.playerId) && JSON.stringify(a.game.vertices.find((x) => x.id === v.id).building) !== JSON.stringify(v.building)).map((v) => v.id).sort();
  const evs = b.feed.events.filter((e) => bots.has(e.actorId));
  const evEdges = evs.flatMap((e) => (e.kind === "path" ? [e.edgeId] : e.kind === "pathFortune" ? e.edgeIds : [])).sort();
  // An outpost and its stronghold in one push name one vertex twice.
  const evVerts = [...new Set(evs.flatMap((e) => (e.kind === "outpost" || e.kind === "stronghold" ? [e.vertexId] : [])))].sort();
  if (edges.join() !== evEdges.join() || verts.join() !== evVerts.join()) fail(`W1 push ${i}: board and events differ`, { edges, evEdges, verts, evVerts });
  for (const e of evs) if ((e.kind === "wayfarer" || e.hexId) && !b.game.hexes.some((h) => h.id === e.hexId)) fail(`W1 push ${i}: the wayfarer's hex`, e);
  piecesChecked += edges.length + verts.length;
}
// Every bot ask W1 saw is one ask event, in the next state that W1 got.
let asks = 0;
for (const { msg, after } of w1.offers) {
  const g = w1.states[after - 1]?.game;
  if (kindOf(g, msg.from) !== "bot") continue;
  const next = w1.states[after];
  if (!next) continue;
  const hits = w1.states.flatMap((m) => m.feed.events).filter((e) => e.kind === "ask" && e.tradeId === msg.tradeId);
  if (hits.length !== 1 || !next.feed.events.some((e) => e.tradeId === msg.tradeId)) fail("a bot ask is one event in the next state", { msg, hits });
  if (JSON.stringify(hits[0].give) !== JSON.stringify(msg.give) || JSON.stringify(hits[0].want) !== JSON.stringify(msg.want)) fail("the ask event matches the offer", { msg, hits });
  asks++;
}
// No capability, no change: W0's bytes are W1's without `feed`, and Tide's states have no feed.
// W0's copy of the last pushes rides its own socket, so wait for it to catch up first.
const stripped = w1.states.slice(1).map(({ feed, ...rest }) => JSON.stringify(rest));
await until(() => w0.raws.length >= stripped.length + 1 && w0.raws.at(-1) === stripped.at(-1), "W0 catching up with W1", 5000);
const w0Raw = new Set(w0.raws);
for (const [i, text] of stripped.entries()) if (!w0Raw.has(text)) fail(`W1 push ${i + 1} without feed is not a W0 message`);
if (w0.raws.some((r) => r.includes('"feed"')) || h2.sessions.flat().some((m) => "feed" in m)) fail("a socket without the capability got a feed");

const kinds = [...new Set(w1.states.flatMap((m) => m.feed.events.map((e) => e.kind)))].sort();
const rejoinFirst = h1.sessions[1][0].feed;
console.log(`host: ${w1.states.length} W1 states, ${total} events across ${feedSockets.length} feed sockets; kinds ${kinds.join(", ")}`);
console.log(`host: every feed socket chains fromSeq to its last toSeq, events in range and order, only bot seats; W2 and both of Ember's sessions saw W1's events in W1's order`);
console.log(`host: ${piecesChecked} bot pieces matched to events push by push; ${asks} bot asks each one ask event; W0 bytes equal W1's without feed; Tide got no feed`);
console.log(`shared mark: W1 and W3 joined at seq ${w3.states[0].game.seq}; ${shared - 1} pushes gave them byte-identical states`);
console.log(`baselines: W2 joined at seq ${w2.states[0].game.seq} (fromSeq ${w2.states[0].feed.fromSeq}); Ember rejoined at seq ${h1.sessions[1][0].game.seq} (fromSeq ${rejoinFirst.fromSeq}, ${rejoinFirst.events.length} events)`);
if (!kinds.includes("path") || !kinds.includes("outpost") || ordered.length < 20) fail("too few events to mean anything", { kinds, n: ordered.length });
for (const [k, m] of Object.entries(rematchFirst)) {
  if (m.feed.gameId === firstGame || m.feed.fromSeq !== null || m.feed.events.length) fail(`the rematch is a baseline for ${k}`, m.feed);
}
console.log(`rematch: a new gameId, and the first state is a baseline for Ember, W1 and W2 (the bots' setup moves before it stay silent)`);

// --- Host restart: the room comes back, and the rejoin is a baseline with a new gameId.
stage = "restart";
const beforeRestart = h1.sessions.at(-1).at(-1).feed.gameId;
for (const p of humans) p.t.close();
for (const w of [w0, w1, w2, w3]) w.ws.close();
await new Promise((r) => setTimeout(r, 1000));
host.removeAllListeners("exit");
host.kill("SIGKILL");
await new Promise((r) => host.once("exit", r));
url = await startHost();
attach(h1);
h1.t.rejoin(h1.code, h1.secret);
await until(() => h1.sessions.at(-1).length >= 1, "Ember's state after the restart");
const restarted = h1.sessions.at(-1)[0].feed;
if (restarted.gameId === beforeRestart || restarted.fromSeq !== null || restarted.events.length || restarted.complete) fail("a restart is a baseline with a new gameId", restarted);
console.log(`restart: Ember rejoined at seq ${restarted.toSeq} with a new gameId and a silent baseline`);

// --- A held final state moves no mark (design section 1, host rule 8). The result's room write fails twice, so the terminal
// gate (#889) holds the final state back for two retries. Ember, two bots and W1 play to the win; W4 joins while it is held.
stage = "held final state";
h1.t.close();
host.removeAllListeners("exit");
host.kill("SIGKILL");
await new Promise((r) => host.once("exit", r));
url = await startHost({ RESULT_FAULT: "room-before:fail:2", ROOMS_DIR: `${ROOMS_DIR}/held`, RESULTS_DIR: `${ROOMS_DIR}/held/results` });
Object.assign(h1, { code: null, secret: null, state: null, seats: null, pending: [] });
attach(h1);
h1.t.open({ name: "Ember" });
await until(() => h1.code, "the held table's welcome");
h1.t.addBot();
h1.t.addBot();
await until(() => h1.seats?.length === 3, "two bots at the held table");
h1.t.ready(true);
await until(() => h1.seats.every((s) => s.ready), "the held table ready");
h1.t.start();
await until(() => h1.state, "the held table's start");
const w4Caps = ["expanded", "counter", "fog", "feed"];
const hw1 = await watcher("w1", w4Caps);
const ember = h1.sessions.at(-1);
const NOTICE = "Couldn't save the result. Retrying…";
actions = 0;
const toWin = play(() => h1.state.phase === "over");
await until(() => hw1.logs.includes(NOTICE), "the retry notice");
const heldAt = Date.now();
const heldMarks = { ember: ember.length, w1: hw1.states.length };
if (ember.at(-1).game.phase === "over" || hw1.states.at(-1).game.phase === "over") fail("the final state went out before it was durable");
const w4 = await watcher("w4", w4Caps, false);
if (w4.states.length || ember.length !== heldMarks.ember || hw1.states.length !== heldMarks.w1) fail("a state went out while the final state was held", { w4: w4.states.length, ember: ember.length, w1: hw1.states.length, heldMarks });
await toWin;
await until(() => hw1.states.at(-1).game.phase === "over" && w4.states.length >= 1, "the final state at W1 and W4");
const heldMs = Date.now() - heldAt;
// The held time saw no state at all: the one state after the notice is the final one, at Ember and at W1.
for (const [name, states, at] of [["Ember", ember, heldMarks.ember], ["W1", hw1.states, heldMarks.w1]]) {
  if (states.length !== at + 1) fail(`${name} got ${states.length - at} states after the notice, not one`);
  const [prev, last] = [states[at - 1], states[at]];
  const f = last.feed;
  if (last.game.phase !== "over" || f.fromSeq !== prev.feed.toSeq || f.toSeq !== last.game.seq || f.complete !== true) fail(`${name}'s final envelope chains from its last toSeq`, { prev: prev.feed.toSeq, f });
  const earlier = new Set(states.slice(0, at).flatMap((m) => m.feed.events.map((e) => keyOf(m.feed.gameId, e))));
  const keys = f.events.map((e) => keyOf(f.gameId, e));
  let lastSeq = -1;
  for (const e of f.events) {
    const ok = e.kind === "ask" ? e.seq >= f.fromSeq && e.seq <= f.toSeq : e.seq > f.fromSeq && e.seq <= f.toSeq;
    if (!ok || e.seq < lastSeq) fail(`${name}'s final events are out of range or order`, f);
    lastSeq = e.seq;
  }
  if (new Set(keys).size !== keys.length || keys.some((k) => earlier.has(k))) fail(`${name}'s final events are each sent once`, f);
  // The board agrees: the pieces the bots gained since the last state are exactly the final events' targets.
  const bots = new Set(last.game.players.filter((p) => p.kind === "bot" && kindOf(prev.game, p.id) === "bot").map((p) => p.id));
  const edges = last.game.edges.filter((e) => bots.has(e.path) && prev.game.edges.find((x) => x.id === e.id).path !== e.path).map((e) => e.id).sort();
  const verts = last.game.vertices.filter((v) => bots.has(v.building?.playerId) && JSON.stringify(prev.game.vertices.find((x) => x.id === v.id).building) !== JSON.stringify(v.building)).map((v) => v.id).sort();
  const evs = f.events.filter((e) => bots.has(e.actorId));
  const evEdges = evs.flatMap((e) => (e.kind === "path" ? [e.edgeId] : e.kind === "pathFortune" ? e.edgeIds : [])).sort();
  const evVerts = [...new Set(evs.flatMap((e) => (e.kind === "outpost" || e.kind === "stronghold" ? [e.vertexId] : [])))].sort();
  if (edges.join() !== evEdges.join() || verts.join() !== evVerts.join()) fail(`${name}'s final push: board and events differ`, { edges, evEdges, verts, evVerts });
}
const [emberFinal, w1Final] = [ember.at(-1).feed, hw1.states.at(-1)];
if (JSON.stringify(emberFinal.events) !== JSON.stringify(w1Final.feed.events) || emberFinal.fromSeq !== w1Final.feed.fromSeq) fail("Ember and W1 got one final envelope", { emberFinal, w1: w1Final.feed });
// W4 joined while the state was held: a welcome, and its first state is the gate's final push, a silent baseline.
const w4First = w4.states[0];
if (!(w4.welcome.serverNow < w1Final.serverNow) || w4First.serverNow !== w1Final.serverNow || w4First.game.seq !== w1Final.game.seq) fail("W4's first state is the final push it was held for", { welcome: w4.welcome.serverNow, w4: w4First.serverNow, w1: w1Final.serverNow });
if (w4First.feed.fromSeq !== null || w4First.feed.complete !== false || w4First.feed.events.length) fail("W4's first state is a baseline", w4First.feed);
console.log(`held final state: held about ${heldMs} ms after the retry notice; Ember and W1 got no state meanwhile`);
console.log(`held final state: the final state reached Ember and W1 once, fromSeq ${emberFinal.fromSeq} (their last toSeq), toSeq ${emberFinal.toSeq}, complete, ${emberFinal.events.length} events each sent once and matching the board`);
console.log(`held final state: W4 joined while held, got a welcome and no state, then the final state as a baseline (fromSeq ${w4First.feed.fromSeq}, ${w4First.feed.events.length} events)`);
console.log("feed-prove: all checks passed");
process.exit(0);
