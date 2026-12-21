// #725, leaf 3 of docs/design/bot-event-feed.md: robbery records ride the feed envelope. docs/design/rat-robbery.md,
// "Online prerequisite and coalescing" and its online acceptance rows.
// Part 1 drives src/lib/game/feed.ts on production rules: a theft makes the #1924 record under the feed's gameId, with
// exactly its keys; thefts of each good and a Wayfarer fortune's theft make the same record; no theft, an empty victim, a
// rejected move and a fortune with the wayfarer off make none; the picked victim of two is the one named; a bot's theft
// follows its own wayfarer event; an overflow carries no record; capture changes no state.
// Part 2 plays real games on a spawned host with a person who acts, a person who never acts (the host's time-out moves),
// two bots, a seat and a watcher with the `feed` capability and two sockets without it. Every theft in the public log is
// one robbery record in the same push, for every actor; seats and watchers get the same records; a record that ends its
// envelope names the board's wayfarer hex; a rejoin and a rematch are silent; sockets without the capability get none;
// the timed-out person's moves make no feed event but a robbery (bot-event-feed.md, owner decision 1).
// Run: npm run robbery-prove
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction, logBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { EVENT_KEYS, FEED_MAX, createFeed, envelope, markAfter, record, recordCommit, recordRobbery } from "../src/lib/game/feed.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { RESOURCES, RESOURCE_LABEL } from "../src/lib/game/types.ts";
import { connectTable } from "../src/lib/net/table.ts";

const PRIVATE = new RegExp(RESOURCES.flatMap((r) => [r, RESOURCE_LABEL[r]]).join("|") + "|knight|plenty|monopoly|fortune|hidden|seed|rng|resources|hand|deck", "i");
// A robbery record: exactly its keys, public ids and numbers only, and no good, hand, deck or fortune.
function checkRobbery(e, where) {
  assert.deepEqual(Object.keys(e).sort(), [...EVENT_KEYS.robbery].sort(), `${where}: a robbery carries exactly ${EVENT_KEYS.robbery.join(", ")}`);
  assert.ok(Object.values(e).every((v) => typeof v === "string" || typeof v === "number"), `${where}: every value is plain`);
  assert.equal(e.kind, "robbery", `${where}: kind`);
  assert.equal(e.quantity, 1, `${where}: one card`);
  assert.ok(Number.isSafeInteger(e.seq) && e.actorId !== e.victimId, `${where}: seq, and a thief who is not the victim`);
  assert.ok(!PRIVATE.test(JSON.stringify(e)), `${where}: nothing private in ${JSON.stringify(e)}`);
}

// --- Part 1: the module, on production rules.
// One fixed island with every hand empty and no building; `fixture` puts the chosen buildings and cards on it. `hex` is a
// land away from the wayfarer, `away` a land no building here touches.
const zero = () => Object.fromEntries(RESOURCES.map((r) => [r, 0]));
const island = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 725 });
const hex = island.hexes.find((h) => h.id !== island.robberHex && h.terrain !== "waste").id;
const ring = island.vertices.filter((v) => v.hexes.includes(hex)).map((v) => v.id);
const away = island.hexes.find((h) => h.id !== island.robberHex && h.id !== hex && h.terrain !== "waste" && !island.vertices.some((v) => ring.includes(v.id) && v.hexes.includes(h.id))).id;
function fixture({ phase = "robber", current = "p0", buildings = { p1: 0 }, hands = { p1: { grain: 2 } }, wayfarerMode } = {}) {
  const g = structuredClone(island);
  g.rollOff = null;
  g.phase = phase;
  g.current = current;
  g.dice = [3, 4];
  g.turn = 9;
  if (wayfarerMode) g.wayfarerMode = wayfarerMode;
  for (const v of g.vertices) v.building = null;
  for (const [pid, i] of Object.entries(buildings)) g.vertices.find((v) => v.id === ring[i]).building = { playerId: pid, kind: "outpost" };
  for (const p of g.players) p.resources = { ...zero(), ...(hands[p.id] ?? {}) };
  return g;
}
// One action through the rules and the helper, as a host commit site runs it. Returns the feed's new events.
function commit(g, actor, action, { feed = createFeed("g725"), bot = false } = {}) {
  const mark = markAfter(feed, g.seq);
  const r = applyAction(g, actor, action);
  const after = r.error ? g : r.state;
  if (!r.error && bot) recordCommit(feed, g, after, action, actor);
  // A rejected action reaches no commit site; passing its unchanged state anyway shows the capture refuses it too.
  recordRobbery(feed, g, after, action, actor);
  return { r, after, events: envelope(feed, mark, after.seq).events };
}
{
  // A person's theft: one record under the feed's gameId, the committed seq, the actor, the victim and the hex.
  const g = fixture();
  const frozen = JSON.stringify(g);
  const { r, after, events } = commit(g, "p0", { type: "moveRobber", hexId: hex, stealFrom: null });
  assert.ifError(r.error);
  const resultJson = JSON.stringify(after);
  assert.deepEqual(events, [{ kind: "robbery", gameId: "g725", seq: g.seq + 1, actorId: "p0", victimId: "p1", hexId: hex, quantity: 1 }]);
  checkRobbery(events[0], "a person's theft");
  assert.equal(JSON.stringify(g), frozen, "capture leaves the state before unchanged");
  assert.equal(JSON.stringify(after), resultJson, "capture leaves the rules' result unchanged");
  const env = envelope(createFeed("g725"), null, after.seq);
  assert.equal(env.gameId, events[0].gameId, "the record's gameId is its envelope's");
  console.log(`theft: ${JSON.stringify(events[0])}; capture changes neither state`);
}
{
  // Thefts of each of the five goods make the same record; the good is nowhere in it.
  const seen = new Set();
  for (const good of RESOURCES) {
    const g = fixture({ hands: { p1: { [good]: 1 } } });
    const { r, after, events } = commit(g, "p0", { type: "moveRobber", hexId: hex, stealFrom: null });
    assert.ifError(r.error);
    assert.equal(after.players[0].resources[good], 1, `control: the ${good} was stolen`);
    assert.equal(events.length, 1, `stealing ${good} makes one record`);
    checkRobbery(events[0], `steal ${good}`);
    seen.add(JSON.stringify(events[0]));
  }
  assert.equal(seen.size, 1, "every good makes the same record");
  // A Wayfarer fortune's theft makes the same record too: the record does not name its cause.
  const k = fixture({ phase: "main" });
  k.players[0].hidden.knight = 1;
  const { r, events } = commit(k, "p0", { type: "playKnight", hexId: hex, stealFrom: null });
  assert.ifError(r.error);
  assert.equal(events.length, 1);
  assert.equal(JSON.stringify(events[0]), JSON.stringify(JSON.parse([...seen][0])), "a fortune's theft is the same record");
  console.log("privacy: five goods and a Wayfarer fortune make one identical record");
}
{
  // No theft, no record.
  const none = (label, g, action, expectError) => {
    const { r, events } = commit(g, "p0", action);
    assert.equal(Boolean(r.error), expectError, `control: ${label} ${expectError ? "is refused" : "commits"}`);
    assert.deepEqual(events, [], `${label} makes no record`);
  };
  none("a move beside nobody", fixture(), { type: "moveRobber", hexId: away, stealFrom: null }, false);
  none("a move beside an empty victim", fixture({ hands: {} }), { type: "moveRobber", hexId: hex, stealFrom: null }, false);
  none("an explicit empty victim", fixture({ hands: {} }), { type: "moveRobber", hexId: hex, stealFrom: "p1" }, true);
  none("two victims and no pick", fixture({ buildings: { p1: 0, p2: 1 }, hands: { p1: { wool: 1 }, p2: { clay: 1 } } }), { type: "moveRobber", hexId: hex, stealFrom: null }, false);
  none("a rejected move onto the same land", fixture(), { type: "moveRobber", hexId: island.robberHex, stealFrom: null }, true);
  none("a wayfarer move outside its phase", fixture({ phase: "main" }), { type: "moveRobber", hexId: hex, stealFrom: null }, true);
  const off = fixture({ phase: "main", wayfarerMode: "off" });
  off.players[0].hidden.knight = 1;
  none("a Wayfarer fortune with the wayfarer off", off, { type: "playKnight", hexId: "", stealFrom: null }, false);
  console.log("no record: a move beside nobody, an empty victim, two victims and no pick, a rejected move, the wrong phase, a fortune with the wayfarer off");
}
{
  // Two victims: only the one picked is named.
  const g = fixture({ buildings: { p1: 0, p2: 1 }, hands: { p1: { wool: 1 }, p2: { clay: 1 } } });
  const { r, events } = commit(g, "p0", { type: "moveRobber", hexId: hex, stealFrom: "p2" });
  assert.ifError(r.error);
  assert.deepEqual(events.map((e) => e.victimId), ["p2"], "the picked victim, not the other");
  console.log("two victims: the record names the one picked");
}
{
  // A bot's theft: its wayfarer event first, then the robbery record, both at the move's seq and naming one victim.
  const g = fixture({ current: "p1", buildings: { p2: 0 }, hands: { p2: { ore: 3 } } });
  const { r, events } = commit(g, "p1", { type: "moveRobber", hexId: hex, stealFrom: null }, { bot: true });
  assert.ifError(r.error);
  assert.deepEqual(events.map((e) => e.kind), ["wayfarer", "robbery"]);
  assert.deepEqual(events.map((e) => [e.seq, e.actorId, e.hexId, e.victimId]), [[g.seq + 1, "p1", hex, "p2"], [g.seq + 1, "p1", hex, "p2"]]);
  console.log(`bot theft: ${JSON.stringify(events)}`);
}
{
  // Overflow: 64 events and then a theft behind a socket's mark is complete:false with no events, record included.
  const feed = createFeed("g725");
  const g = fixture();
  const mark = markAfter(feed, g.seq);
  for (let i = 1; i <= FEED_MAX; i++) record(feed, { kind: "fortune", seq: g.seq, actorId: "p3" });
  const { after } = commit(g, "p0", { type: "moveRobber", hexId: hex, stealFrom: null }, { feed });
  assert.equal(feed.events.at(-1).event.kind, "robbery", "control: the theft was recorded");
  assert.deepEqual(envelope(feed, mark, after.seq), { gameId: "g725", toSeq: after.seq, fromSeq: g.seq, complete: false, events: [] });
  console.log("overflow: a robbery 65 events behind is complete:false with no events");
}

// --- Part 2: a spawned host.
const STEP_MS = 30_000;
const GAMES = 4;
let host;
let stage = "start";
function fail(why, extra) {
  console.log("FAIL", stage, why, extra === undefined ? "" : JSON.stringify(extra).slice(0, 2000));
  host?.kill("SIGKILL");
  process.exit(1);
}
setTimeout(() => fail("the proof ran past 420 s"), 420_000).unref();
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-robbery-"));
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
// TURN_MS is short so Tide, who never acts, gets the host's time-out moves; GRACE_MS is long so a rejoin keeps the seat.
host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: { ...process.env, PORT: "0", ACT_RATE: "1000", ACT_CAP: "1000", TURN_MS: "400", GRACE_MS: "60000", HOLD_MS: "60000", BOT_ANSWER_MS: "5", PEOPLE_FIRST_MS: "5", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results` },
  stdio: ["ignore", "pipe", "inherit"],
});
const url = await new Promise((resolve, reject) => {
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(`ws://127.0.0.1:${m[1]}`);
  });
  host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
});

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
  return new Promise((resolve) => waiters.add({ cond, resolve, timer: setTimeout(() => fail(`timed out: ${what}`), ms) }));
}

// A table.ts seat. Its hello lists `feed` exactly when `feed` is set, whatever TABLE_CAPS holds.
function player(name, feed) {
  const p = { name, feed, state: null, legal: null, code: null, secret: null, you: null, seats: null, sessions: [], pending: [], errors: [] };
  attach(p);
  return p;
}
// Both people answer No to every ask once their state reaches it, so no bot ask waits out its run-out.
function decline(p) {
  p.pending = p.pending.filter((id) => {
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
        const caps = (m.caps ?? []).filter((c) => c !== "feed");
        if (m.type === "hello") data = JSON.stringify({ ...m, caps: p.feed ? [...caps, "feed"] : caps });
      }
      super.send(data);
    }
  });
}
// A raw watcher socket that keeps every state and its exact bytes.
async function watcher(name, caps) {
  const ws = new WebSocket(url);
  const w = { name, ws, raws: [], states: [] };
  ws.on("message", (raw) => {
    const text = String(raw);
    const msg = JSON.parse(text);
    if (msg.type === "state") {
      w.raws.push(text);
      w.states.push(msg);
    }
    wake();
  });
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "hello", code: ember.code, watch: true, caps }));
  await until(() => w.states.length >= 1, `${name}'s first state`);
  return w;
}

// Ember acts; Tide never does, so every move of Tide's is the host's time-out move.
const ember = player("Ember", true);
const tide = player("Tide", false);
ember.t.open({ name: "Ember" });
await until(() => ember.code, "welcome");
tide.t.join(ember.code, { name: "Tide" });
await until(() => tide.code, "join");
ember.t.addBot();
ember.t.addBot();
await until(() => ember.seats?.length === 4, "two bots");
for (const p of [ember, tide]) p.t.ready(true);
await until(() => ember.seats.every((s) => s.ready), "ready");
ember.t.start();
await until(() => ember.state && tide.state, "start");
const w0 = await watcher("w0", ["expanded", "counter", "fog"]);
const w1 = await watcher("w1", ["expanded", "counter", "fog", "feed"]);

let actions = 0;
const mine = () => {
  const g = ember.state;
  if (!g || g.phase === "over" || ember.socket?.readyState !== WebSocket.OPEN) return false;
  if (g.phase === "discard") return ember.legal.discard > 0;
  return g.current === ember.you && ember.legal.actions.length + ember.legal.path.length + ember.legal.outpost.length + ember.legal.wayfarer.length > 0;
};
async function act(action) {
  const seq = ember.state.seq;
  const errs = ember.errors.length;
  ember.t.act(action);
  await until(() => ember.state.seq > seq || ember.errors.length > errs || ember.state.phase === "over", `${action.type} by Ember at ${seq}`);
  return ember.errors.length > errs;
}
async function play(stop) {
  while (!stop()) {
    if (++actions > 20_000) fail("no end after 20000 actions");
    await until(() => stop() || ember.state.phase === "over" || mine(), "Ember's move or the end");
    if (stop() || ember.state.phase === "over") return;
    const view = { ...ember.state, deck: Array.from({ length: ember.state.deckLeft }) };
    const action = chooseBotAction(view, ember.you) ?? { type: "endTurn" };
    if ((await act(action)) && ember.state.seq === view.seq && mine()) await act({ type: "endTurn" });
  }
}

// At least two games and up to GAMES, until a person, a timed-out person and a bot have each robbed. Ember rejoins once
// in the first; every rematch's first state is checked as a baseline.
// Seat ids change between games, so each robbery stays with its game (its gameId) and its thief is found by id in that
// game's own players, never by the last state's `you`. `thieves` maps each gameId to its thieves' names and kinds.
const thieves = new Map();
const robbedBy = () => {
  thieves.clear();
  for (const m of w1.states) {
    for (const e of m.feed?.events ?? []) {
      if (e.kind !== "robbery") continue;
      const p = m.game.players.find((q) => q.id === e.actorId);
      if (!thieves.has(e.gameId)) thieves.set(e.gameId, new Map());
      thieves.get(e.gameId).set(p?.name ?? e.actorId, p?.kind);
    }
  }
  const all = [...thieves.values()].flatMap((t) => [...t]);
  return { person: all.some(([n, k]) => n === "Ember" && k === "human"), timedOut: all.some(([n, k]) => n === "Tide" && k === "human"), bot: all.some(([, k]) => k === "bot") };
};
const thievesIn = (gameId) => [...(thieves.get(gameId) ?? [])].map(([n, k]) => (k === "bot" ? `${n} (bot)` : n)).join(", ") || "nobody";
const rematchFirsts = [];
let games = 0;
for (;;) {
  games++;
  stage = `game ${games}`;
  if (games === 1) {
    await play(() => ember.state.phase === "main" && ember.state.turn >= 6);
    stage = "rejoin";
    ember.t.close();
    await new Promise((r) => setTimeout(r, 200));
    attach(ember);
    ember.t.rejoin(ember.code, ember.secret);
    await until(() => ember.sessions.at(-1).length >= 1, "Ember's rejoin state");
    stage = `game ${games}`;
  }
  await play(() => ember.state.phase === "over");
  await until(() => [w0, w1].every((w) => w.states.at(-1).game.phase === "over"), "the end at both watchers");
  const seen = robbedBy();
  console.log(`game ${games}: robberies by ${thievesIn(w1.states.at(-1).feed.gameId)} (person ${seen.person}, timed-out person ${seen.timedOut}, bot ${seen.bot})`);
  if ((seen.person && seen.timedOut && seen.bot && games >= 2) || games >= GAMES) break;
  stage = `rematch ${games}`;
  const marks = { ember: ember.sessions.at(-1).length, w1: w1.states.length };
  ember.t.again();
  await until(() => w1.states.length > marks.w1 && w1.states.at(-1).game.phase !== "over" && ember.sessions.at(-1).length > marks.ember && ember.state.phase !== "over", "the rematch's first state");
  rematchFirsts.push(ember.sessions.at(-1)[marks.ember], w1.states[marks.w1]);
}

// --- Checks over everything the sockets received.
stage = "checks";
const THEFT = /^(.+) (?:moves the wayfarer|plays Wayfarer) — (.+) gains 1 good; (.+) loses 1 good/;
function newLog(before, after) {
  for (let k = Math.min(before.length, after.length); k > 0; k--) if (before.slice(-k).every((line, i) => line === after[i])) return after.slice(k);
  return after;
}
const nameOf = (g, id) => g.players.find((p) => p.id === id)?.name;
const robberies = (m) => (m.feed?.events ?? []).filter((e) => e.kind === "robbery");
// Every robbery any feed socket got is well formed, in its envelope's interval, under its envelope's gameId, and names a
// victim whose building stands beside the hex. Baselines carry nothing.
const feedSockets = [["w1", w1.states], ...ember.sessions.map((s, i) => [`ember#${i}`, s])];
let routes = 0;
let botPairs = 0;
for (const [name, states] of feedSockets) {
  for (const [i, m] of states.entries()) {
    const f = m.feed;
    if (!f) fail(`${name} state ${i} has no feed`);
    if (f.fromSeq === null && f.events.length) fail(`${name} state ${i}: a baseline carries events`, f);
    // Owner decision 1 in docs/design/bot-event-feed.md: a timed-out person's move makes no bot event, only a robbery.
    // Seat ids change between games, so Tide is found by name in each state.
    const tideId = m.game.players.find((p) => p.name === "Tide")?.id;
    if (!tideId) fail(`${name} state ${i}: no Tide`);
    for (const e of f.events) if (e.actorId === tideId && e.kind !== "robbery") fail(`${name} state ${i}: Tide's time-out move made a ${e.kind} event`, e);
    const rob = robberies(m);
    for (const e of rob) {
      try {
        checkRobbery(e, `${name} state ${i}`);
      } catch (err) {
        fail(err.message, e);
      }
      if (e.gameId !== f.gameId) fail(`${name} state ${i}: the record's gameId is its envelope's`, { e, gameId: f.gameId });
      if (!(e.seq > f.fromSeq && e.seq <= f.toSeq)) fail(`${name} state ${i}: the record's seq is in (fromSeq, toSeq]`, { e, f });
      if (!m.game.players.some((p) => p.id === e.actorId) || !m.game.players.some((p) => p.id === e.victimId)) fail(`${name} state ${i}: known players`, e);
      if (!m.game.vertices.some((v) => v.building?.playerId === e.victimId && v.hexes.includes(e.hexId))) fail(`${name} state ${i}: the victim's building beside the hex`, e);
      // A bot's theft follows its own wayfarer event, at the same seq and naming the same hex and victim.
      const at = f.events.indexOf(e);
      const prev = f.events[at - 1];
      const bot = m.game.players.find((p) => p.id === e.actorId)?.kind === "bot";
      if (bot) {
        if (!prev || !["wayfarer", "wayfarerFortune"].includes(prev.kind) || prev.seq !== e.seq || prev.actorId !== e.actorId || prev.hexId !== e.hexId || prev.victimId !== e.victimId) fail(`${name} state ${i}: a bot's theft follows its wayfarer event`, { prev, e });
        if (name === "w1") botPairs++;
      }
    }
    // The route rule's case: one record that ends its envelope names the board's wayfarer hex.
    if (rob.length === 1 && rob[0].seq === f.toSeq) {
      if (rob[0].hexId !== m.game.robberHex) fail(`${name} state ${i}: the last commit's theft names the wayfarer's hex`, { e: rob[0], robberHex: m.game.robberHex });
      if (name === "w1") routes++;
    }
  }
}
// The public log agrees: per W1 push, every theft line is one record, in order, with the same thief and victim.
let thefts = 0;
for (let i = 1; i < w1.states.length; i++) {
  const [a, b] = [w1.states[i - 1], w1.states[i]];
  const lines = a.feed.gameId === b.feed.gameId ? newLog(a.game.log, b.game.log).map((l) => l.match(THEFT)).filter(Boolean) : [];
  const rob = robberies(b);
  if (a.feed.gameId !== b.feed.gameId) {
    if (rob.length) fail(`W1 push ${i}: a new game's first state carries a record`, rob);
    continue;
  }
  const got = rob.map((e) => `${nameOf(b.game, e.actorId)} > ${nameOf(b.game, e.victimId)}`);
  const want = lines.map((l) => `${l[2]} > ${l[3]}`);
  if (got.join("|") !== want.join("|")) fail(`W1 push ${i}: theft lines and records differ`, { want, got, lines: newLog(a.game.log, b.game.log) });
  thefts += lines.length;
}
// Control for the check above: Tide's time-out moves landed. Setup pieces are Tide's new outposts and paths across a
// setup push; wayfarer moves are robberHex changes on Tide's turn.
let tideSetup = 0;
let tideWayfarer = 0;
const tidePieces = (g, id) => g.vertices.filter((v) => v.building?.playerId === id).length + g.edges.filter((e) => e.path === id).length;
for (let i = 1; i < w1.states.length; i++) {
  const [a, b] = [w1.states[i - 1].game, w1.states[i].game];
  if (w1.states[i - 1].feed.gameId !== w1.states[i].feed.gameId) continue;
  const id = a.players.find((p) => p.name === "Tide").id;
  if (a.phase.startsWith("setup")) tideSetup += tidePieces(b, id) - tidePieces(a, id);
  if (a.current === id && a.robberHex !== b.robberHex) tideWayfarer++;
}
// Seats and watchers get the same records: everything Ember got, W1 got byte for byte, and every W1 record inside an
// Ember session's span reached that session.
const w1Set = new Set(w1.states.flatMap((m) => robberies(m).map((e) => JSON.stringify(e))));
for (const [i, s] of ember.sessions.entries()) {
  const own = s.flatMap((m) => robberies(m).map((e) => JSON.stringify(e)));
  if (!own.every((e) => w1Set.has(e))) fail(`ember#${i}: its records are W1's`);
  const span = s.filter((m) => m.feed.fromSeq !== null);
  const inSpan = w1.states.flatMap((m) => robberies(m)).filter((e) => span.some((m) => m.feed.gameId === e.gameId && e.seq > m.feed.fromSeq && e.seq <= m.feed.toSeq)).map((e) => JSON.stringify(e));
  const mineSet = new Set(own);
  if (!inSpan.every((e) => mineSet.has(e))) fail(`ember#${i}: every W1 record in its span reached it`);
}
// The rejoin and every rematch are silent baselines.
const rejoinFirst = ember.sessions[1][0].feed;
if (rejoinFirst.fromSeq !== null || rejoinFirst.events.length) fail("the rejoin is a silent baseline", rejoinFirst);
for (const m of rematchFirsts) if (m.feed.fromSeq !== null || m.feed.events.length) fail("a rematch's first state is a silent baseline", m.feed);
// No capability, no record: W0 and Tide got no feed, and no robbery record in any byte.
await until(() => w0.raws.length >= w1.states.length, "W0 catching up with W1", 5000);
if (w0.raws.some((r) => r.includes('"feed"') || r.includes('"robbery"'))) fail("W0, without the capability, got a feed or a record");
if (tide.sessions.flat().some((m) => "feed" in m || JSON.stringify(m).includes('"robbery"'))) fail("Tide, without the capability, got a feed or a record");

const seen = robbedBy();
console.log(`host: ${games} games, ${w1.states.length} W1 states; ${thefts} theft lines in the public log, each one robbery record in the same push, same thief and victim, in order`);
console.log(`host: thieves ${[...new Set(w1.states.map((m) => m.feed.gameId))].map((id, i) => `game ${i + 1}: ${thievesIn(id)}`).join("; ")}: Ember (a person) ${seen.person}, Tide (time-out moves) ${seen.timedOut}, a bot ${seen.bot}; ${botPairs} bot thefts each after their own wayfarer event`);
console.log(`host: ${routes} W1 envelopes end in one theft that names the board's wayfarer hex; Ember's ${ember.sessions.length} sessions got W1's records byte for byte`);
console.log(`baselines: Ember's rejoin at seq ${ember.sessions[1][0].game.seq} and ${rematchFirsts.length} rematch first states carry no record; W0 and Tide got no feed and no record`);
console.log(`host: Tide's time-out moves: ${tideSetup} setup pieces, ${tideWayfarer} wayfarer moves; no feed event but a robbery names Tide`);
if (!tideSetup || !tideWayfarer) fail("Tide's time-out moves did not land", { tideSetup, tideWayfarer });
if (!seen.person || !seen.timedOut || !seen.bot) fail(`every kind of thief within ${GAMES} games`, seen);
if (routes < 1) fail("no envelope ended in a single theft");
if (rematchFirsts.length < 2) fail("no rematch was checked");
console.log("robbery-prove: all checks passed");
process.exit(0);
