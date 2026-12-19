// #725, leaf 2 of docs/design/bot-event-feed.md: the client side of the host's bot event feed.
// Part 1 runs the real store and bot-moments.ts (only sound and the table socket are stubbed), with envelopes from leaf 1's
// real builder (src/lib/game/feed.ts) on states from the real rules:
//   - every hello asks for the feed, and store.ts passes each state's envelope on its note;
//   - the two-path order case (section 5): A then B plays A's line first, B then A plays B's first, from identical states;
//   - the same envelope twice, a gap, complete: false, a missing edge, a repeated key, an unknown field and a stale seq;
//   - a bot ask after two bot moves comes third, and its earlier tradeOffer makes no line; a rejoin while it is open and a
//     hidden page are silent baselines; a state with no feed keeps today's summary; 1,000 pushes keep 64 seen keys.
// Part 2 plays real games on leaf 1's spawned host. Each client is a real table.ts socket (so its hello lists TABLE_CAPS)
// whose messages reach its own bot moment feed the way store.ts sends them. Two seats and three watchers: every line is a
// host event in host order and matches the board, the seat and the watchers play the same lines, and a watcher join, a
// rejoin (one while a bot's ask is open), a hidden page, a rematch and a host restart are each silent.
// Run: npm run bot-feed-client-prove
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";

let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks++;
};
const eq = (a, b, msg) => {
  assert.deepEqual(a, b, msg);
  checks++;
};

// --- Part 1: the real store with a stubbed table socket.
let tableEvents = null;
globalThis.__tableSpy = { setEvents: (ev) => (tableEvents = ev) };
function makeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}
globalThis.window = {
  location: { href: "https://emberisle.example/" },
  matchMedia: () => ({ matches: false }),
  addEventListener() {},
  removeEventListener() {},
};
globalThis.document = { visibilityState: "visible", activeElement: null };
globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
  plugins: [
    {
      name: "bot-feed-client-mocks",
      enforce: "pre",
      resolveId(source) {
        if (source === "@/lib/sound" || source.endsWith("/sound") || source.endsWith("/sound.ts")) return "\0mock-sound";
        if (source === "@/lib/net/table" || source.endsWith("/net/table") || source.endsWith("/net/table.ts")) return "\0mock-table";
        return null;
      },
      load(id) {
        if (id === "\0mock-sound") {
          return `export const haptics = {}; export function play() {} export function playLater() {} export function playTradePlease() {}
            export function stop() {} export function resetTradePlease() {} export function yourTurn() {}
            export function playForeground() {} export function cancelForeground() {} export function afterOutcome() {} export const foregroundScope = 0;`;
        }
        if (id === "\0mock-table") {
          return `export function hostUrl() { return "wss://emberisle.example/"; }
            export function connectTable(_url, events) {
              globalThis.__tableSpy.setEvents(events);
              return { open() {}, join() {}, watch() {}, peek() {}, list() {}, rejoin() {}, ready() {}, start() {}, setVictoryTarget() {},
                rename() {}, addBot() {}, removeBot() {}, again() {}, wantAgain() {}, act() { return true; }, ask() {}, answer() {},
                need() {}, cancel() {}, say() {}, sound() {}, react() {}, ttt() {}, wake() {}, close() {} };
            }`;
        }
        return null;
      },
    },
  ],
});

let partOne;
try {
  await vite.ssrLoadModule("/src/lib/trade-sound.ts");
  const { useGame, commitTap } = await vite.ssrLoadModule("/src/lib/game/store.ts");
  const { createGame } = await vite.ssrLoadModule("/src/lib/game/board.ts");
  const { applyAction, legalRoads, legalSettle } = await vite.ssrLoadModule("/src/lib/game/rules.ts");
  const { createBotMomentFeed, listenBotMoments } = await vite.ssrLoadModule("/src/lib/game/bot-moments.ts");
  const { createFeed, envelope, markAfter, recordAsk, recordCommit, recordRobbery } = await vite.ssrLoadModule("/src/lib/game/feed.ts");
  const { PROTO, TABLE_CAPS } = await vite.ssrLoadModule("/src/lib/net/proto.ts");

  ok(TABLE_CAPS.includes("feed"), "every table hello lists the feed capability");

  const apply = (state, actor, action) => {
    const res = applyAction(state, actor, action);
    assert.ifError(res.error);
    return res.state;
  };
  // A legal classic game past setup, with p0 a person and p1..p3 bots, at p1's main phase with goods for paths.
  function midGame(seed) {
    let g = createGame({ humans: [{ name: "Ember" }], bots: 3, seed });
    g.phase = "setupSettle";
    g.rollOff = null;
    g.current = g.players[0].id;
    while (g.phase === "setupSettle" || g.phase === "setupRoad") {
      const a = g.current;
      g = apply(g, a, g.phase === "setupSettle" ? { type: "setupSettle", vertexId: legalSettle(g, a, true)[0] } : { type: "setupRoad", edgeId: legalRoads(g, a, true)[0] });
    }
    g = structuredClone(g);
    g.phase = "main";
    g.current = "p1";
    g.dice = [3, 4];
    g.players[1].resources = { timber: 6, clay: 6, wool: 2, grain: 2, ore: 2 };
    for (const p of g.players) p.fortunes = 0;
    return g;
  }
  // Two paths p1 can lay in either order.
  function twoPaths(g) {
    for (const a of legalRoads(g, "p1", false)) {
      for (const b of legalRoads(g, "p1", false)) {
        if (a !== b && legalRoads(apply(g, "p1", { type: "buildPath", edgeId: a }), "p1", false).includes(b)) return [a, b];
      }
    }
    throw new Error("no two independent paths");
  }

  // The store's tap, with a spy on every note.
  const moments = [];
  const notes = [];
  commitTap.on = undefined;
  const { feed: botFeed } = listenBotMoments((m) => moments.push(m), commitTap, () => 1000 + moments.length);
  const listener = commitTap.on;
  commitTap.on = (n) => {
    notes.push(n);
    listener(n);
  };
  const store = () => useGame.getState();
  store().joinTable("ABCD");
  for (let i = 0; i < 20 && !tableEvents; i++) await new Promise((r) => setTimeout(r, 0));
  if (!tableEvents?.state || !tableEvents?.welcome) throw new Error("the table stub did not connect; check how store.ts joins a table");

  // A stand-in for one host socket: leaf 1's feed and envelope builder, and this socket's mark.
  const msg = (game, feed) => ({ you: "p0", game, legal: null, turnDeadline: null, turnPlayer: null, serverNow: Date.now(), result: null, ...(feed ? { feed } : {}) });
  function session(g0, gameId = "g1") {
    const host = { feed: createFeed(gameId), mark: null, game: g0 };
    tableEvents.welcome({ proto: PROTO, code: "ABCD", you: "p0", host: false, chat: [], secret: "x", victoryTarget: 10 });
    host.send = (game = host.game, edit) => {
      let env = envelope(host.feed, host.mark, game.seq);
      host.mark = markAfter(host.feed, game.seq);
      if (edit) env = edit(structuredClone(env));
      tableEvents.state(msg(game, env));
      return env;
    };
    host.commit = (action, actor = "p1") => {
      const next = apply(host.game, actor, action);
      recordCommit(host.feed, host.game, next, action, actor);
      host.game = next;
      return next;
    };
    host.send(g0);
    return host;
  }
  const lines = (from = 0) => moments.slice(from).map((m) => [m.source, m.kind, m.text, m.targets]);

  // The baseline, and the note store.ts sends.
  {
    const g0 = midGame(725);
    const host = session(g0);
    eq(moments.length, 0, "a welcome's first state with fromSeq null is a silent baseline");
    const note = notes.at(-1);
    eq([note.first, note.feed?.fromSeq, note.feed?.toSeq, note.feed?.gameId], [true, null, g0.seq, "g1"], "store.ts passes the state's envelope on its note");
    host.send();
    eq(moments.length, 0, "a push with no commits (fromSeq === toSeq, no events) plays nothing");
  }

  // Section 5: the two-path order case. Both histories end in the same state; only the envelopes differ.
  const orders = {};
  for (const order of ["AB", "BA"]) {
    const g0 = midGame(725);
    const [A, B] = twoPaths(g0);
    const host = session(g0);
    const from = moments.length;
    for (const e of order === "AB" ? [A, B] : [B, A]) host.commit({ type: "buildPath", edgeId: e });
    const env = host.send();
    orders[order] = { A, B, final: host.game, env, got: lines(from) };
    // The same envelope again: nothing new.
    const n = moments.length;
    tableEvents.state(msg(host.game, env));
    eq(moments.length, n, `${order}: the same envelope twice adds nothing`);
  }
  {
    const { A, B } = orders.AB;
    const { final: fab, env: eab } = orders.AB;
    const { final: fba, env: eba } = orders.BA;
    const strip = (g) => ({ ...g, log: g.log.map((l) => (typeof l === "string" ? l : l.text)) });
    eq(JSON.stringify(strip(fab).edges), JSON.stringify(strip(fba).edges), "control: both histories end with the same edges");
    eq(fab.seq, fba.seq, "control: both histories end at the same seq");
    eq(eab.events.map((e) => e.edgeId), [A, B], "control: A then B gives the events A, B");
    eq(eba.events.map((e) => e.edgeId), [B, A], "control: B then A gives the events B, A");
    eq(orders.AB.got, [["host-event", "path", "Tide lays a path", [A]], ["host-event", "path", "Tide lays a path", [B]]], "A then B: A's line, then B's");
    eq(orders.BA.got, [["host-event", "path", "Tide lays a path", [B]], ["host-event", "path", "Tide lays a path", [A]]], "B then A: B's line, then A's");
    ok(moments.filter((m) => m.source === "host-event").every((m) => m.ordered === true), "a host-event line is ordered");
    console.log(`two-path order: from seq ${orders.AB.env.fromSeq}, A then B plays ${A} then ${B}; B then A plays ${B} then ${A}; final states identical`);
  }

  // Falls back: one push of two paths that the feed cannot vouch for is one unordered summary, as today.
  const summary = [["online-observation", "changes", "Tide makes 2 changes", []]];
  const fallback = (name, edit, { skip = false } = {}) => {
    const g0 = midGame(725);
    const [A, B] = twoPaths(g0);
    const host = session(g0);
    host.commit({ type: "buildPath", edgeId: A });
    // A push this client never got: the next envelope's fromSeq skips it.
    if (skip) {
      envelope(host.feed, host.mark, host.game.seq);
      host.mark = markAfter(host.feed, host.game.seq);
    }
    host.commit({ type: "buildPath", edgeId: B });
    const from = moments.length;
    host.send(host.game, edit);
    eq(lines(from), summary, `${name}: no host-event line, one summary instead`);
    return host;
  };
  fallback("a gap (fromSeq skips one push)", undefined, { skip: true });
  fallback("complete: false", (env) => ({ ...env, complete: false, events: [] }));
  fallback("an event naming a missing edge", (env) => ((env.events[1].edgeId = "e-nowhere"), env));
  fallback("a repeated key", (env) => ((env.events[1] = { ...env.events[1], seq: env.events[0].seq }), env));
  fallback("an unknown field", (env) => ((env.events[0].name = "Tide"), env));
  fallback("an unknown kind", (env) => ((env.events[0].kind = "teleport"), env));
  fallback("a commit at fromSeq", (env) => ((env.events[0].seq = env.fromSeq), env));
  fallback("events out of order", (env) => ((env.events = env.events.reverse()), env));
  fallback("toSeq not the state's seq", (env) => ((env.toSeq -= 1), env));
  fallback("more than 64 events", (env) => ((env.events = Array.from({ length: 65 }, (_, i) => ({ kind: "fortune", seq: env.fromSeq + 1 + i, actorId: "p1" }))), env));
  // #2206: one case for each admission rule the cases above leave out. `fallback` plays on midGame(725), so this board
  // has the same ids. Each edit puts one bad event first and keeps the second path, which alone would play its line.
  const board = midGame(725);
  const hexId = board.hexes.find((h) => h.id !== board.robberHex).id;
  const first = (event) => (env) => ((env.events[0] = { seq: env.events[0].seq, actorId: "p1", ...event }), env);
  const robbery = (event) => (env) => (env.events.splice(1, 0, { kind: "robbery", gameId: env.gameId, seq: env.events[0].seq, actorId: "p0", victimId: "p1", hexId, quantity: 1, ...event }), env);
  fallback("a robbery of 2 cards", robbery({ quantity: 2 }));
  fallback("a robbery with no victim", robbery({ victimId: null }));
  fallback("a pathFortune with no edges", first({ kind: "pathFortune", edgeIds: [] }));
  fallback("a pathFortune with 3 edges", (env) => first({ kind: "pathFortune", edgeIds: [env.events[0].edgeId, env.events[1].edgeId, board.edges.find((e) => !env.events.some((x) => x.edgeId === e.id)).id] })(env));
  fallback("an outpost on a missing vertex", first({ kind: "outpost", vertexId: "v-nowhere" }));
  fallback("a stronghold on a missing vertex", first({ kind: "stronghold", vertexId: "v-nowhere" }));
  fallback("a wayfarer on a missing hex", first({ kind: "wayfarer", hexId: "h-nowhere", victimId: null }));
  fallback("a wayfarer robbing no player", first({ kind: "wayfarer", hexId, victimId: "p9" }));
  fallback("an actor that names no player", (env) => ((env.events[0].actorId = "p9"), env));
  fallback("a commit above toSeq", (env) => ((env.events[1].seq = env.toSeq + 1), env));
  fallback("an ask below fromSeq", (env) => (env.events.unshift({ kind: "ask", seq: env.fromSeq - 1, actorId: "p1", tradeId: "t-early", give: { grain: 1 }, want: { clay: 1 } }), env));
  {
    // An ask at fromSeq, recorded after the last push and before any commit, is admitted and plays one line.
    const host = session(midGame(725));
    const tradeId = `t${host.game.seq}-2206`;
    recordAsk(host.feed, host.game.seq, "p1", tradeId, { grain: 1 }, { clay: 1 });
    const from = moments.length;
    const env = host.send();
    eq(env.events.map((e) => [e.kind, e.seq]), [["ask", env.fromSeq]], "control: the envelope holds one ask at fromSeq");
    eq(lines(from).map((l) => l.slice(0, 3)), [["host-event", "ask", "Tide offers 1 Wheat for 1 Brick"]], "an ask at fromSeq is admitted and plays one line");
  }
  // Robbery records (#725, leaf 3): they ride the envelope for the rat and never become a line or a fallback.
  // `thief` sets up a wayfarer move for `actor` onto a land beside a building of `victim`, who holds goods.
  const thief = (actor, victim) => {
    const g = midGame(725);
    const hexId = g.vertices.find((v) => v.building?.playerId === victim && v.hexes.some((h) => h !== g.robberHex && g.hexes.find((x) => x.id === h)?.terrain !== "waste"))
      .hexes.find((h) => h !== g.robberHex && g.hexes.find((x) => x.id === h)?.terrain !== "waste");
    g.phase = "robber";
    g.current = actor;
    g.players.find((p) => p.id === victim).resources.grain += 2;
    return { g, move: { type: "moveRobber", hexId, stealFrom: victim } };
  };
  {
    // A bot's theft: its wayfarer event and its robbery record share one seq. One wayfarer line, no robbery line.
    const { g, move } = thief("p1", "p0");
    const host = session(g);
    const before = host.game;
    host.commit(move, "p1");
    recordRobbery(host.feed, before, host.game, move, "p1");
    const from = moments.length;
    const env = host.send();
    eq(env.events.map((e) => [e.kind, e.seq]), [["wayfarer", host.game.seq], ["robbery", host.game.seq]], "control: a bot's theft is a wayfarer event, then a robbery record, at one seq");
    eq(lines(from).map((l) => l.slice(0, 2)), [["host-event", "wayfarer"]], "a bot's theft: one wayfarer line, no robbery line, no fallback");
    const n = moments.length;
    tableEvents.state(msg(host.game, env));
    eq(moments.length, n, "a bot's theft: the same envelope twice adds nothing");
  }
  const personTheft = (edit) => {
    // A person's theft, then a bot's path in the same push. The robbery makes no line; the path plays as a host event.
    const { g, move } = thief("p0", "p1");
    const host = session(g);
    const before = host.game;
    host.game = apply(before, "p0", move);
    recordRobbery(host.feed, before, host.game, move, "p0");
    host.game = { ...structuredClone(host.game), phase: "main", current: "p1" };
    const edgeId = legalRoads(host.game, "p1", false)[0];
    host.commit({ type: "buildPath", edgeId });
    const from = moments.length;
    const env = host.send(host.game, edit);
    return { env, edgeId, got: lines(from) };
  };
  {
    const { env, edgeId, got } = personTheft();
    eq(env.events.map((e) => [e.kind, e.actorId]), [["robbery", "p0"], ["path", "p1"]], "control: a person's theft is a robbery record before the bot's path");
    eq(got, [["host-event", "path", "Tide lays a path", [edgeId]]], "a person's theft: no robbery line and no fallback; the bot's path plays");
  }
  {
    // A robbery record under another gameId is malformed: the whole envelope falls back.
    const { got } = personTheft((env) => ((env.events[0].gameId = "elsewhere"), env));
    ok(got.length > 0 && got.every((l) => l[0] === "online-observation"), `a robbery under another gameId falls back: ${JSON.stringify(got)}`);
  }
  {
    // A state with no feed, from an old host: today's summary, unchanged.
    const g0 = midGame(725);
    const [A, B] = twoPaths(g0);
    tableEvents.welcome({ proto: PROTO, code: "ABCD", you: "p0", host: false, chat: [], secret: "x", victoryTarget: 10 });
    tableEvents.state(msg(g0));
    const g1 = apply(apply(g0, "p1", { type: "buildPath", edgeId: A }), "p1", { type: "buildPath", edgeId: B });
    const from = moments.length;
    tableEvents.state(msg(g1));
    eq(lines(from), summary, "no feed: today's summary");
    const g2 = apply(g1, "p1", { type: "buildPath", edgeId: legalRoads(g1, "p1", false)[0] });
    tableEvents.state(msg(g2));
    eq(lines(from + 1).map((l) => l.slice(0, 3)), [["online-observation", "path", "Tide lays a path"]], "no feed: one change is one observed line");
    tableEvents.tradeOffer({ tradeId: "t99-1", from: "p3", give: { grain: 1 }, want: { clay: 1 }, seconds: 20 });
    eq(lines(from + 2).map((l) => l.slice(0, 3)), [["online-observation", "ask", "Pine offers 1 Wheat for 1 Brick"]], "no feed: a bot's tradeOffer still makes its line");
  }
  {
    // A stale envelope (toSeq below the watermark) plays nothing, and the next real push still plays.
    const g0 = midGame(725);
    const [A, B] = twoPaths(g0);
    const host = session(g0);
    host.commit({ type: "buildPath", edgeId: A });
    host.send();
    const from = moments.length;
    tableEvents.state(msg(g0, { gameId: "g1", fromSeq: g0.seq - 1, toSeq: g0.seq, complete: true, events: [{ kind: "path", seq: g0.seq, actorId: "p1", edgeId: A }] }));
    eq(moments.length, from, "a stale envelope plays nothing");
    host.commit({ type: "buildPath", edgeId: B });
    host.send();
    eq(lines(from), [["host-event", "path", "Tide lays a path", [B]]], "after a stale state the next push still plays its line");
  }

  // A bot ask after two bot moves, then a rejoin while it is open, then a hidden page.
  {
    const g0 = midGame(725);
    const [A, B] = twoPaths(g0);
    const host = session(g0);
    const from = moments.length;
    host.commit({ type: "buildPath", edgeId: A });
    host.commit({ type: "buildPath", edgeId: B });
    const tradeId = `t${host.game.seq}-1`;
    recordAsk(host.feed, host.game.seq, "p1", tradeId, { grain: 1 }, { clay: 1 });
    // The host broadcasts the ask at once, before the slice's state.
    tableEvents.tradeOffer({ tradeId, from: "p1", give: { grain: 1 }, want: { clay: 1 }, seconds: 20 });
    eq(moments.length, from, "with the feed, the tradeOffer itself makes no line");
    const env = host.send();
    eq(env.events.map((e) => e.kind), ["path", "path", "ask"], "control: the envelope holds two paths, then the ask");
    eq(lines(from).map((l) => l.slice(0, 3)), [
      ["host-event", "path", "Tide lays a path"],
      ["host-event", "path", "Tide lays a path"],
      ["host-event", "ask", "Tide offers 1 Wheat for 1 Brick"],
    ], "the ask line comes third");
    eq(moments.at(-1).tradeId, tradeId, "the ask line carries its trade id");
    tableEvents.state(msg(host.game, env));
    eq(moments.length, from + 3, "a resend of the same envelope plays nothing");

    // Rejoin while the ask is open: a new socket (no mark), a welcome, a baseline, then the host resends the offer.
    const epoch = botFeed.epoch;
    const n = moments.length;
    host.mark = null;
    tableEvents.welcome({ proto: PROTO, code: "ABCD", you: "p0", host: false, chat: [], secret: "x", victoryTarget: 10 });
    host.send();
    tableEvents.tradeOffer({ tradeId, from: "p1", give: { grain: 1 }, want: { clay: 1 }, seconds: 20 });
    eq(store().offer?.tradeId, tradeId, "control: the resent offer card shows");
    eq(moments.length, n, "a rejoin while the bot's ask is open: no ask line");
    ok(botFeed.epoch > epoch, "a rejoin starts a new epoch");
    const g = host.commit({ type: "buildPath", edgeId: legalRoads(host.game, "p1", false)[0] });
    host.send();
    eq(lines(n).map((l) => l.slice(0, 3)), [["host-event", "path", "Tide lays a path"]], "after the rejoin, the bot's next move makes one line");

    // A hidden page: the feed resets, bots play, the page shows. The next state is a silent baseline.
    botFeed.reset();
    const m = moments.length;
    host.commit({ type: "buildPath", edgeId: legalRoads(g, "p1", false)[0] });
    host.send();
    eq(moments.length, m, "after a reset the next state is a silent baseline: no catch-up line");
    host.commit({ type: "buyCard" });
    host.send();
    eq(lines(m).map((l) => l.slice(0, 3)), [["host-event", "fortune", "Tide buys a fortune"]], "after the baseline, the next bot move makes one line");
  }
  {
    // A rematch with a new game id on an identical island: a silent baseline.
    const g0 = midGame(725);
    const host = session(g0, "g-old");
    const n = moments.length;
    const epoch = botFeed.epoch;
    host.feed = createFeed("g-new");
    host.commit({ type: "buildPath", edgeId: legalRoads(g0, "p1", false)[0] });
    host.send();
    eq(moments.length, n, "a new gameId is a silent baseline, even with a commit before it");
    ok(botFeed.epoch > epoch, "a new gameId starts a new epoch");
  }

  // 1,000 pushes with a line each: the seen set never holds more than 64 keys.
  {
    const RealSet = globalThis.Set;
    const sets = [];
    globalThis.Set = class extends RealSet {
      constructor(...a) {
        super(...a);
        sets.push(this);
      }
    };
    const got = [];
    let feed;
    try {
      feed = createBotMomentFeed((m) => got.push(m));
    } finally {
      globalThis.Set = RealSet;
    }
    eq(sets.length, 1, "control: the feed keeps one seen set");
    const [seen] = sets;
    let g = midGame(725);
    feed.note({ deal: 1, before: null, after: g, first: true, feed: { gameId: "g1", fromSeq: null, toSeq: g.seq, complete: false, events: [] } });
    let most = 0;
    for (let i = 0; i < 1000; i++) {
      const next = { ...g, seq: g.seq + 1 };
      feed.note({ deal: 1, before: g, after: next, first: false, feed: { gameId: "g1", fromSeq: g.seq, toSeq: next.seq, complete: true, events: [{ kind: "fortune", seq: next.seq, actorId: "p1" }] } });
      most = Math.max(most, seen.size);
      g = next;
    }
    eq(got.length, 1000, "1,000 pushes play 1,000 lines");
    ok(most <= 64, `the seen set never passes 64 keys (most ${most})`);
    console.log(`bound: 1,000 pushes, 1,000 lines, at most ${most} seen keys`);
  }
  partOne = checks;
  commitTap.on = undefined;
} finally {
  await vite.close();
}
console.log(`store: ${partOne} checks pass (baseline, two-path order, 21 fallbacks, an ask at fromSeq, a bot's and a person's theft, a robbery under another game, no feed, stale, ask, rejoin, hidden page, rematch, bound)`);

// --- Part 2: leaf 1's real host.
const { createBotMomentFeed } = await import("../src/lib/game/bot-moments.ts");
const { chooseBotAction } = await import("../src/lib/game/ai.ts");
const { connectTable } = await import("../src/lib/net/table.ts");
const { TABLE_CAPS } = await import("../src/lib/net/proto.ts");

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
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-feed-client-"));
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
async function startHost() {
  // People first for a whole minute, so a bot's ask stays open until both people answer.
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ACT_RATE: "1000", ACT_CAP: "1000", TURN_MS: "60000", GRACE_MS: String(GRACE), HOLD_MS: "60000", BOT_ANSWER_MS: "5", PEOPLE_FIRST_MS: "60000", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results` },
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

// A client: a real table.ts socket and its own bot moment feed, fed the way store.ts feeds it. Its hello lists
// TABLE_CAPS unchanged. `pushes` keeps, per state, the envelope and the lines that state played.
function client(name) {
  const c = { name, chats: [], state: null, legal: null, code: null, secret: null, you: null, seats: null, first: false, offers: [], pending: [], errors: [], pushes: [], lines: [], hold: false };
  c.feed = createBotMomentFeed((m) => c.lines.push(m));
  return c;
}
function connect(c) {
  const on = (fn) => (m) => {
    fn(m);
    wake();
  };
  c.t = connectTable(url, {
    welcome: on((m) => {
      c.code = m.code;
      c.secret = m.secret;
      c.first = true;
    }),
    seats: on((m) => (c.seats = m.seats)),
    state: on((m) => {
      const n = c.lines.length;
      c.feed.note({ deal: 1, before: c.state, after: m.game, first: c.first, feed: m.feed });
      c.first = false;
      c.pushes.push({ game: m.game, feed: m.feed, lines: c.lines.slice(n), session: c.session });
      c.state = m.game;
      c.legal = m.legal;
      c.you = m.you;
      decline(c);
    }),
    tradeOffer: on((m) => {
      const n = c.lines.length;
      const fromName = c.state?.players.find((p) => p.id === m.from)?.name ?? "Someone";
      c.feed.note({ deal: 1, offer: { tradeId: m.tradeId, from: m.from, fromName, give: m.give, want: m.want }, automated: null });
      c.offers.push({ ...m, lines: c.lines.length - n, at: c.pushes.length });
      if (c.you && m.from !== c.you) c.pending.push(m.tradeId);
      decline(c);
    }),
    chat: on((l) => c.chats.push(l.text)),
    error: on((e) => c.errors.push(e)),
  }, class extends WebSocket {
    constructor(...args) {
      super(...args);
      c.socket = this;
    }
  });
  c.session = (c.session ?? 0) + 1;
  return c;
}
// A person answers No to every ask once it has the ask's state (a trade id is t<seq>-n), unless told to hold.
function decline(c) {
  if (c.hold) return;
  c.pending = c.pending.filter((id) => {
    if (!c.state || c.state.seq < Number(id.slice(1).split("-")[0])) return true;
    c.t.answer(id, false);
    return false;
  });
}

const ember = connect(client("Ember"));
const tide = connect(client("Tide"));
const people = [ember, tide];
ember.t.open({ name: "Ember" });
await until(() => ember.code, "welcome");
tide.t.join(ember.code, { name: "Tide" });
await until(() => tide.code, "join");
ember.t.addBot();
ember.t.addBot();
await until(() => ember.seats?.length === 4, "two bots");
for (const p of people) p.t.ready(true);
await until(() => ember.seats.every((s) => s.ready), "ready");
ember.t.start();
await until(() => people.every((p) => p.state), "start");
async function watcher(name) {
  const w = connect(client(name));
  w.t.watch(ember.code);
  await until(() => w.pushes.length >= 1, `${name}'s first state`);
  return w;
}
const w1 = await watcher("W1");
const open = (c) => c.socket?.readyState === WebSocket.OPEN;
const live = () => people.filter(open);
const ref = () => live().reduce((g, p) => (!g || p.state.seq > g.seq ? p.state : g), null) ?? ember.state;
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
// A game can end before a stage gets what it waits for: the bots may not ask the table all game, or someone wins first.
// Then Ember starts a rematch and the stage carries on in the new game, so no stage depends on how long one game lasts.
async function playOn(stop) {
  await play(stop);
  while (!stop()) {
    await until(() => ember.state.phase === "over", "the end at Ember");
    const clients = [ember, tide, w1, w2, w3];
    const at = clients.map((c) => c.pushes.length);
    ember.t.again();
    await until(() => clients.every((c, i) => c.pushes.length > at[i] && c.state.phase !== "over"), "a rematch's first state");
    await play(stop);
  }
}
// Every client has every state the host has sent. The host is idle once it waits on a person, and it sends a chat line to
// every seat and watcher after the states before it, so each client has them all once that line arrives.
let syncs = 0;
async function settle() {
  await until(() => ref().phase === "over" || !!actor(), "the table waiting on a person");
  const text = `sync ${++syncs}`;
  ember.t.say(text);
  await until(() => [ember, tide, w1, w2, w3].every((c) => c.chats.includes(text)), `every client's ${text}`);
}

if (!TABLE_CAPS.includes("feed")) fail("TABLE_CAPS lists feed");
stage = "play to main";
await play(() => ember.state.phase === "main" && ember.state.turn >= 3);
if (!w1.pushes.at(-1).feed || !tide.pushes.at(-1).feed) fail("a plain table.ts hello now gets the feed");

stage = "watcher join";
const w2 = await watcher("W2");
if (w2.lines.length) fail("a watcher's join plays nothing", w2.lines);

stage = "hidden page";
const w3 = await watcher("W3");
await play(() => ember.state.turn >= 5);
const hiddenAt = w3.pushes.length;
w3.feed.reset();
await play(() => w3.pushes.length > hiddenAt + 1);
await until(() => w3.pushes.length > hiddenAt + 1, "two pushes after W3's reset");
if (w3.pushes[hiddenAt].lines.length) fail("after a hidden page the first state plays no catch-up line", w3.pushes[hiddenAt]);

// Early in the game, so the bots have moves left to play while Ember is away.
stage = "rejoin with bots playing";
await play(() => ember.state.turn >= 7);
ember.t.close();
await until(() => w1.state.players.find((p) => p.id === ember.you)?.kind === "bot", "the bot taking Ember's seat", GRACE + 10_000);
const awayFrom = w1.state.seq;
await play(() => w1.state.turn >= ember.state.turn + 3, () => [tide]);
const rejoinAt = ember.pushes.length;
connect(ember);
ember.t.rejoin(ember.code, ember.secret);
await until(() => ember.pushes.length > rejoinAt, "Ember's rejoin state");
const rejoined = ember.pushes[rejoinAt];
if (w1.state.seq - awayFrom < 3) fail("control: the bots played at least three moves while Ember was away", { awayFrom, now: w1.state.seq });
if (rejoined.lines.length || rejoined.feed.fromSeq !== null) fail("a rejoin after bots played is a silent baseline", rejoined);

stage = "rejoin with a bot's ask open";
// Both people hold their answer to the next bot ask; Ember drops and comes back while it is open. They start to hold
// only once the table waits on a person, so no ask that opened before (say, at Ember's rejoin just above) is answered.
await settle();
ember.hold = tide.hold = true;
const asksBefore = ember.offers.length;
let heldAsk = null;
await playOn(() => {
  heldAsk = ember.offers.slice(asksBefore).find((o) => w1.state.players.find((p) => p.id === o.from)?.kind === "bot") ?? null;
  return !!heldAsk;
});
if (!heldAsk) fail("control: a bot asked the table while both people held");
await until(() => ember.state.seq >= Number(heldAsk.tradeId.slice(1).split("-")[0]) && tide.state.seq >= ember.state.seq, "the ask's state");
const askRejoinAt = ember.pushes.length;
const askOffersAt = ember.offers.length;
ember.t.close();
await new Promise((r) => setTimeout(r, 50));
connect(ember);
ember.t.rejoin(ember.code, ember.secret);
await until(() => ember.pushes.length > askRejoinAt && ember.offers.length > askOffersAt, "the rejoin state and the resent offer");
const resent = ember.offers.slice(askOffersAt).find((o) => o.tradeId === heldAsk.tradeId);
if (!resent) fail("control: the host resent the open ask after the rejoin", ember.offers.slice(askOffersAt));
if (resent.lines || ember.pushes.slice(askRejoinAt).some((p) => p.lines.length)) fail("a rejoin while a bot's ask is open plays no ask line", { resent, pushes: ember.pushes.slice(askRejoinAt) });
const heldLines = ember.lines.length;
ember.hold = tide.hold = false;
decline(ember);
decline(tide);
await playOn(() => ember.lines.length > heldLines);
if (ember.lines.length <= heldLines) fail("after the ask closes, the bots' next move makes a line for Ember");

await play(() => ember.state.phase === "over");
await until(() => [w1, w2, w3].every((w) => w.state.phase === "over"), "the end at every watcher");
const gameOne = w1.pushes.at(-1).feed.gameId;

stage = "rematch";
const marks = Object.fromEntries([ember, tide, w1, w2, w3].map((c) => [c.name, c.pushes.length]));
ember.t.again();
await until(() => [ember, tide, w1, w2, w3].every((c) => c.pushes.length > marks[c.name] && c.state.phase !== "over"), "the rematch's first state");
await play(() => ember.state.phase === "main" && ember.state.turn >= 3);

// --- Checks over everything each client played, once every client has every state.
stage = "settle";
await settle();
stage = "checks";
const kindOf = (state, pid) => state?.players.find((p) => p.id === pid)?.kind;
const all = [ember, tide, w1, w2, w3];
let pushes = 0;
let robberies = 0;
for (const c of all) {
  for (const [i, p] of c.pushes.entries()) {
    pushes++;
    const prev = c.pushes[i - 1];
    // Every line is a host event: no state on a live connection fell back to a summary.
    for (const m of p.lines) if (m.source !== "host-event" || !m.ordered) fail(`${c.name} push ${i} played a line that is not a host event`, m);
    const baseline = !prev || p.feed.fromSeq === null || prev.feed.gameId !== p.feed.gameId || (c === w3 && i === hiddenAt);
    if (baseline) {
      if (p.lines.length) fail(`${c.name} push ${i} is a baseline and plays nothing`, p.lines);
      continue;
    }
    // One line per event, in host order, and the line's own words. A robbery record (leaf 3) is for the rat: it makes no line.
    robberies += p.feed.events.filter((e) => e.kind === "robbery").length;
    const want = p.feed.events.filter((e) => e.kind !== "robbery").map((e) => `${e.kind}:${e.actorId}:${e.kind === "ask" ? e.tradeId : e.seq}`);
    const got = p.lines.map((m) => `${m.kind}:${m.actor}:${m.kind === "ask" ? m.tradeId : ""}`);
    if (got.length !== want.length || got.some((g, j) => g !== want[j].replace(/:\d+$/, ":"))) fail(`${c.name} push ${i}: one line per event in host order`, { want, got });
    // The board agrees: the pieces bot seats gained are the lines' targets, in the lines' order.
    const bots = new Set(p.game.players.filter((x) => x.kind === "bot" && kindOf(prev.game, x.id) === "bot").map((x) => x.id));
    const edges = p.game.edges.filter((e) => bots.has(e.path) && prev.game.edges.find((x) => x.id === e.id).path !== e.path).map((e) => e.id).sort();
    const lineEdges = p.lines.filter((m) => m.kind === "path" || m.kind === "pathFortune").flatMap((m) => m.targets).sort();
    if (edges.join() !== lineEdges.join()) fail(`${c.name} push ${i}: the path lines name the new bot paths`, { edges, lineEdges });
  }
}
// The seat and every watcher play the same lines for the same pushes.
const lineKey = (p) => `${p.feed.gameId}:${p.feed.toSeq}:${p.lines.map((m) => `${m.text}|${m.targets.join(",")}`).join(";")}`;
const w1Keys = new Set(w1.pushes.map(lineKey));
for (const c of [tide, w2, w3, ember]) {
  for (const [i, p] of c.pushes.entries()) {
    if (!p.lines.length) continue;
    if (!w1Keys.has(lineKey(p))) fail(`${c.name} push ${i} plays what W1 played for the same push`, lineKey(p));
  }
}
const texts = (c) => c.lines.map((m) => m.text);
const lineKinds = [...new Set(w1.lines.map((m) => m.kind))].sort();
if (!lineKinds.includes("path") || !lineKinds.includes("outpost") || !lineKinds.includes("ask") || w1.lines.length < 20) fail("too few lines to mean anything", { lineKinds, n: w1.lines.length });
if (texts(tide).join("\n") !== texts(w1).join("\n")) fail("Tide, a seat from the start, plays exactly W1's lines in W1's order");
// Both watched to the end, so W2's lines are exactly the tail of W1's: nothing missed, nothing extra, the same order.
const w2Lines = texts(w2);
if (!w2Lines.length || texts(w1).slice(-w2Lines.length).join("\n") !== w2Lines.join("\n")) fail("W2 plays W1's lines from its join on");
for (const c of all) {
  // The explicit rematch's first state: the first push of a new game after the marks, whatever rematches playOn started.
  const rematch = c.pushes.findIndex((p, i) => i >= marks[c.name] && p.feed.gameId !== gameOne);
  if (rematch >= 0 && c.pushes[rematch - 1]?.feed.gameId !== gameOne) fail(`${c.name}: the rematch's first state follows a state of the game it replaces`, c.pushes[rematch - 1]?.feed);
  if (rematch < 0 || c.pushes[rematch].lines.length) fail(`${c.name}: the rematch's first state is a silent baseline`, c.pushes[rematch]);
}
const asks = w1.lines.filter((m) => m.kind === "ask").length;
const botAsks = w1.offers.filter((o) => kindOf(w1.pushes[o.at - 1]?.game, o.from) === "bot");
if (w1.offers.some((o) => o.lines)) fail("with the feed a tradeOffer itself never plays a line");
if (asks !== botAsks.length || !asks) fail("one ask line per bot ask", { asks, botAsks: botAsks.length });
console.log(`host: ${pushes} states over 5 clients; W1 played ${w1.lines.length} lines (kinds ${lineKinds.join(", ")}), every one a host event matching its envelope and the board`);
console.log(`host: ${robberies} robbery records across the clients, none played as a line and none made a fallback`);
console.log(`host: Tide and W1 played the same ${tide.lines.length} lines in the same order; W2 played W1's from its join on; ${asks} ask lines for ${botAsks.length} bot asks, none from tradeOffer`);
console.log(`baselines: W2's join, W3's hidden page, Ember's rejoin after ${rejoined.game.seq - awayFrom} commits without her, her rejoin with ${heldAsk.tradeId} open (offer resent, no line), and the rematch for all 5 clients played nothing`);

// --- Host restart: the room comes back, and Ember's rejoin is a silent baseline with a new gameId.
stage = "restart";
await play(() => ember.state.turn >= 5);
const lastGame = ember.pushes.at(-1).feed.gameId;
for (const c of all) c.t.close();
await new Promise((r) => setTimeout(r, 1000));
host.removeAllListeners("exit");
host.kill("SIGKILL");
await new Promise((r) => host.once("exit", r));
url = await startHost();
const restartAt = ember.pushes.length;
connect(ember);
ember.t.rejoin(ember.code, ember.secret);
await until(() => ember.pushes.length > restartAt, "Ember's state after the restart");
const restarted = ember.pushes[restartAt];
if (restarted.feed.gameId === lastGame || restarted.lines.length) fail("a restart is a silent baseline with a new gameId", restarted);
console.log(`restart: Ember rejoined at seq ${restarted.game.seq} with a new gameId and played nothing`);
console.log("bot-feed-client-prove: all checks passed");
process.exit(0);
